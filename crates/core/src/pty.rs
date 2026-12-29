//! Terminals. All I/O on the pty is non-blocking: a blocking write to a program that ignores its
//! input can sleep forever, even after the program is gone.

use crate::process::{child_env, env_guard, kill_group, QUIET_GIT};
use crate::toolchain::executable;
use crate::{Result, Studio, StudioError};
use base64::Engine;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{ErrorKind, Read, Write};
use std::os::fd::{AsRawFd, BorrowedFd};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Session {
    master: Box<dyn MasterPty + Send>,
    input: Sender<Vec<u8>>,
    closed: Arc<AtomicBool>,
    shell: i32,
}

impl Session {
    /// Hangs up the shell and whatever it runs in the foreground, as closing a terminal does.
    fn hang_up(&self) {
        self.closed.store(true, Ordering::Relaxed);
        if let Some(foreground) = self.master.process_group_leader() {
            kill_group(foreground, libc::SIGHUP);
        }
        kill_group(self.shell, libc::SIGHUP);
    }
}

#[derive(Default)]
pub struct Ptys {
    next: AtomicU64,
    open: Mutex<HashMap<u64, Session>>,
}

impl Ptys {
    pub fn kill_all(&self) {
        for (_, s) in self.open.lock().unwrap().drain() {
            s.hang_up();
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Shell,
    Chisel,
}

#[derive(Deserialize)]
pub struct Open {
    kind: Kind,
    cols: u16,
    rows: u16,
    /// A shell in the home folder rather than in the project.
    #[serde(default)]
    home: bool,
}

#[derive(Deserialize)]
pub struct WriteReq {
    id: u64,
    data: String,
}

#[derive(Deserialize)]
pub struct Resize {
    id: u64,
    cols: u16,
    rows: u16,
}

#[derive(Deserialize)]
pub struct Id {
    id: u64,
}

fn pty_err(e: impl std::fmt::Display) -> StudioError {
    StudioError::Tool { message: format!("Terminal error: {e}"), detail: String::new() }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(2), rows: rows.max(2), pixel_width: 0, pixel_height: 0 }
}

/// Two independent handles on the pty, switched to non-blocking.
fn handles(master: &dyn MasterPty) -> std::io::Result<(File, File)> {
    let fd = master.as_raw_fd().ok_or_else(|| std::io::Error::other("the terminal has no file descriptor"))?;
    // SAFETY: `master` keeps the descriptor open for the duration of the borrow.
    let fd = unsafe { BorrowedFd::borrow_raw(fd) };
    // The flag belongs to the open file, so setting it once covers both duplicates.
    let set =
        unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFL, libc::fcntl(fd.as_raw_fd(), libc::F_GETFL) | libc::O_NONBLOCK) };
    if set < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok((fd.try_clone_to_owned()?.into(), fd.try_clone_to_owned()?.into()))
}

/// Waits briefly for `events`; callers re-check whether the terminal was closed in between.
fn poll(file: &File, events: i16) {
    let mut p = libc::pollfd { fd: file.as_raw_fd(), events, revents: 0 };
    unsafe { libc::poll(&mut p, 1, 200) };
}

fn feed(mut pty: File, input: Receiver<Vec<u8>>, closed: &AtomicBool) {
    for data in input {
        let mut rest = &data[..];
        while !rest.is_empty() {
            match pty.write(rest) {
                _ if closed.load(Ordering::Relaxed) => return,
                Ok(n) => rest = &rest[n..],
                Err(e) if e.kind() == ErrorKind::WouldBlock => poll(&pty, libc::POLLOUT),
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(_) => return,
            }
        }
    }
}

/// Reads until the terminal is closed or every process on it has gone.
fn drain(mut pty: File, closed: &AtomicBool, mut on_data: impl FnMut(&[u8])) {
    let mut buf = [0u8; 16384];
    while !closed.load(Ordering::Relaxed) {
        match pty.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => on_data(&buf[..n]),
            Err(e) if e.kind() == ErrorKind::WouldBlock => poll(&pty, libc::POLLIN),
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            // EIO: the last process holding the terminal exited.
            Err(_) => break,
        }
    }
}

/// Waits for the shell; one that ignores the hang-up is killed after a grace period.
fn reap(child: &mut (dyn Child + Send + Sync), shell: i32, closed: &AtomicBool) -> u32 {
    let mut deadline = None;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return status.exit_code();
        }
        if closed.load(Ordering::Relaxed)
            && Instant::now() > *deadline.get_or_insert_with(|| Instant::now() + Duration::from_secs(1))
        {
            kill_group(shell, libc::SIGKILL);
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

/// `path`, changed so that `forge` is the one it finds: the terminal uses the Foundry the app uses. If it does
/// already, nothing is moved: the folder may be /usr/bin, and that in front would hide the user's own programs.
fn path_to(path: &str, forge: &Path) -> String {
    let first = std::env::split_paths(path).map(|d| d.join("forge")).find(|p| executable(p));
    match forge.parent() {
        Some(dir) if first.as_deref() != Some(forge) => format!("{}:{path}", dir.display()),
        _ => path.to_string(),
    }
}

impl Studio {
    pub(crate) fn pty_open(self: &Arc<Self>, p: Open) -> Result<Value> {
        let mut cmd = match p.kind {
            Kind::Shell => CommandBuilder::new(std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())),
            Kind::Chisel => CommandBuilder::new(self.resolve_tool("chisel")?.0),
        };
        for (k, v) in child_env() {
            match v {
                Some(v) => cmd.env(k, v),
                None => cmd.env_remove(k),
            }
        }
        if let Ok((forge, _)) = self.resolve_tool("forge") {
            let path = cmd.get_env("PATH").map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
            cmd.env("PATH", path_to(&path, &forge));
        }
        cmd.env("TERM", "xterm-256color");
        if matches!(p.kind, Kind::Chisel) {
            if let Ok(root) = self.project_root() {
                env_guard(&root).iter().for_each(|(k, v)| cmd.env(k, v));
            }
            QUIET_GIT.iter().for_each(|(k, v)| cmd.env(k, v));
        }
        if let Some(url) = self.anvil.lock().unwrap().url() {
            cmd.env("ETH_RPC_URL", url);
        }
        let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
        // Chisel is the project's: trust was asked for it, wherever it is said to start.
        let project = self.project_root().ok().filter(|_| !p.home || matches!(p.kind, Kind::Chisel));
        cmd.cwd(project.unwrap_or_else(|| home.into()));

        let pair = native_pty_system().openpty(size(p.cols, p.rows)).map_err(pty_err)?;
        let (reader, writer) = handles(&*pair.master)?;
        let mut child = pair.slave.spawn_command(cmd).map_err(pty_err)?;
        drop(pair.slave);
        // The shell leads its own session, so its pid is also its process group.
        let shell = child.process_id().map_or(0, |p| p as i32);
        let closed = Arc::new(AtomicBool::new(false));
        let (input, queue) = channel();
        let id = self.ptys.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.ptys.open.lock().unwrap().insert(id, Session { master: pair.master, input, closed: closed.clone(), shell });

        let flag = closed.clone();
        std::thread::spawn(move || feed(writer, queue, &flag));
        let weak = Arc::downgrade(self);
        std::thread::spawn(move || {
            drain(reader, &closed, |bytes| {
                if let Some(s) = weak.upgrade() {
                    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
                    s.emit("pty:data", json!({ "id": id, "data": data }));
                }
            });
            let code = reap(&mut *child, shell, &closed);
            if let Some(s) = weak.upgrade() {
                s.ptys.open.lock().unwrap().remove(&id);
                s.emit("pty:exit", json!({ "id": id, "code": code }));
            }
        });
        Ok(json!({ "id": id }))
    }

    /// Queues input and returns; the terminal takes it as fast as the program reads.
    pub(crate) fn pty_write(&self, p: WriteReq) -> Result<Value> {
        if let Some(s) = self.ptys.open.lock().unwrap().get(&p.id) {
            let _ = s.input.send(p.data.into_bytes());
        }
        Ok(Value::Null)
    }

    pub(crate) fn pty_resize(&self, p: Resize) -> Result<Value> {
        if let Some(s) = self.ptys.open.lock().unwrap().get(&p.id) {
            s.master.resize(size(p.cols, p.rows)).map_err(pty_err)?;
        }
        Ok(Value::Null)
    }

    pub(crate) fn pty_close(&self, p: Id) -> Result<Value> {
        if let Some(s) = self.ptys.open.lock().unwrap().remove(&p.id) {
            s.hang_up();
        }
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_terminal_finds_the_same_forge() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let [chosen, other, empty] = ["chosen", "other", "empty"].map(|n| dir.path().join(n));
        for d in [&chosen, &other, &empty] {
            std::fs::create_dir(d).unwrap();
        }
        for d in [&chosen, &other] {
            std::fs::write(d.join("forge"), "").unwrap();
            std::fs::set_permissions(d.join("forge"), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let forge = chosen.join("forge");
        let join = |dirs: &[&std::path::PathBuf]| std::env::join_paths(dirs).unwrap().into_string().unwrap();
        // Another one would be found first, or none.
        assert_eq!(path_to(&join(&[&empty, &other]), &forge), join(&[&chosen, &empty, &other]));
        assert_eq!(path_to(&join(&[&other, &chosen]), &forge), join(&[&chosen, &other, &chosen]));
        assert_eq!(path_to(&join(&[&empty]), &forge), join(&[&chosen, &empty]));
        // Found already: nothing is moved.
        let good = join(&[&empty, &chosen, &other]);
        assert_eq!(path_to(&good, &forge), good);
    }
}
