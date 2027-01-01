//! Child processes: no shell is ever involved, output is streamed as events, and each child gets
//! its own process group so cancelling also stops grandchildren (e.g. solc).

use crate::attached::Consent;
use crate::{Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Jobs {
    next: AtomicU64,
    /// job id -> (process group, cancelled, ends by itself once asked)
    running: Mutex<HashMap<u64, (i32, bool, bool)>>,
}

impl Jobs {
    pub fn busy(&self) -> bool {
        !self.running.lock().unwrap().is_empty()
    }

    pub fn kill_all(&self) {
        for (pgid, cancelled, _) in self.running.lock().unwrap().values_mut() {
            *cancelled = true;
            kill_group(*pgid, libc::SIGKILL);
        }
    }
}

pub fn kill_group(pgid: i32, signal: i32) {
    // Guard against 0/1/-1, which would address our own group or everything.
    if pgid > 1 {
        unsafe { libc::kill(-pgid, signal) };
    }
}

pub struct Output {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl Output {
    pub fn failure(&self, what: &str) -> StudioError {
        let detail = strip_ansi(if self.stderr.trim().is_empty() { &self.stdout } else { &self.stderr });
        let first = detail.lines().find(|l| !l.trim().is_empty()).unwrap_or("no output").to_string();
        StudioError::Tool { message: format!("{what} failed (exit {}): {first}", self.code), detail }
    }
}

pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\u{1b}' {
            if it.peek() == Some(&'[') {
                it.next();
                for c in it.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// AppRun points library, GTK and PATH variables into the mounted image. Foundry, solc and the
/// user's shell must not inherit those, or they load our bundled libraries and crash.
/// Returns the variables to override: `None` removes, `Some` replaces.
pub fn scrub_appimage_env(vars: impl Iterator<Item = (String, String)>, appdir: Option<&str>) -> Vec<(String, Option<String>)> {
    let Some(appdir) = appdir.filter(|d| d.len() > 1) else { return vec![] };
    const ALWAYS: [&str; 8] = [
        "APPDIR",
        "APPIMAGE",
        "ARGV0",
        "OWD",
        "GDK_BACKEND",
        "GTK_THEME",
        "WEBKIT_DISABLE_DMABUF_RENDERER",
        "WEBKIT_DISABLE_COMPOSITING_MODE",
    ];
    vars.filter_map(|(k, v)| {
        if ALWAYS.contains(&k.as_str()) {
            return Some((k, None));
        }
        if !v.contains(appdir) {
            return None;
        }
        let kept: Vec<&str> = v.split(':').filter(|p| !p.is_empty() && !p.contains(appdir)).collect();
        Some((k, (!kept.is_empty()).then(|| kept.join(":"))))
    })
    .collect()
}

/// More than any report the app reads. Going on would only use up the memory.
const MAX_OUTPUT: usize = 512 << 20;
/// How long a stream may go on after its program has ended.
const AFTER_END: Duration = Duration::from_secs(2);
/// How often output is passed on, and how much of it at a time. Only its end is ever looked at, and a page
/// that has to draw thousands of lines one by one does nothing else meanwhile.
const PACE: Duration = Duration::from_millis(60);
const SHOWN_LINES: usize = 2000;
const SHOWN_LINE: usize = 2000;
/// How long a program that was asked to finish may take over it.
const GRACE: Duration = Duration::from_secs(15);

/// For a program whose work so far is worth keeping: it is interrupted rather than killed, and killed only
/// if it then takes longer than `GRACE`.
pub(crate) struct Gently<'a> {
    /// When to interrupt it if the user does not.
    pub(crate) until: &'a (dyn Fn() -> Instant + Sync),
    /// Sees every line as it comes.
    pub(crate) line: &'a (dyn Fn(&str) + Sync),
    /// Set before it is interrupted: what it says from then on may be cut short.
    pub(crate) interrupted: &'a AtomicBool,
    /// Variables of ours that it must not see.
    pub(crate) unset: &'a [&'a str],
}

/// Foundry asks Git about the project. A repository's own settings can name programs for Git to run while
/// it answers, and nobody building a project expects that.
pub(crate) const QUIET_GIT: [(&str, &str); 6] = [
    ("GIT_CONFIG_COUNT", "2"),
    ("GIT_CONFIG_KEY_0", "core.fsmonitor"),
    ("GIT_CONFIG_VALUE_0", "false"),
    ("GIT_CONFIG_KEY_1", "core.hooksPath"),
    ("GIT_CONFIG_VALUE_1", "/dev/null"),
    ("GIT_OPTIONAL_LOCKS", "0"),
];

/// The text of the `.env` in `dir`, which Foundry loads when it runs there.
pub(crate) fn dotenv(dir: &Path) -> Option<String> {
    let path = dir.join(".env");
    // Reading a pipe would wait for ever.
    path.metadata().ok().filter(|m| m.is_file())?;
    Some(String::from_utf8_lossy(&std::fs::read(path).ok()?).into_owned())
}

fn variable(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '.'
}

/// The names that the lines of a `.env` set.
pub(crate) fn dotenv_names(text: &str) -> impl Iterator<Item = &str> {
    text.lines().filter_map(|line| {
        let line = line.trim_start_matches('\u{feff}').trim_start();
        let line = line.strip_prefix("export").filter(|rest| rest.starts_with(char::is_whitespace)).map_or(line, str::trim_start);
        let name = line.split_once('=')?.0.trim_end();
        (!name.is_empty() && name.chars().all(variable)).then_some(name)
    })
}

/// Variables that decide how a program is started: which libraries or modules it loads, where programs and
/// their settings are found, and what Git or a shell runs on the way.
pub(crate) fn starts_programs(name: &str) -> bool {
    const FAMILIES: [&str; 4] = ["LD_", "GIT_", "PYTHON", "XDG_"];
    const NAMES: [&str; 20] = [
        "PATH",
        "HOME",
        "SHELL",
        "BASH_ENV",
        "ENV",
        "SHELLOPTS",
        "BASHOPTS",
        "EDITOR",
        "VISUAL",
        "PAGER",
        "SSH_ASKPASS",
        "NODE_OPTIONS",
        "NODE_PATH",
        "PERL5LIB",
        "PERL5OPT",
        "RUBYLIB",
        "RUBYOPT",
        "GCONV_PATH",
        "GLIBC_TUNABLES",
        "LOCPATH",
    ];
    // Git only records these.
    let recorded = name.starts_with("GIT_AUTHOR_") || name.starts_with("GIT_COMMITTER_");
    !recorded && (NAMES.contains(&name) || FAMILIES.iter().any(|f| name.starts_with(f)))
}

/// What such a variable is set to when the app has none of its own. For most, empty is the same as unset, or
/// makes what would use it fail. `None`: setting it at all is what does harm.
fn harmless(name: &str, home: &Path) -> Option<String> {
    Some(match name {
        // Git no longer checks certificates once it is there, whatever it says.
        "GIT_SSL_NO_VERIFY" => return None,
        "PATH" => "/usr/local/bin:/usr/bin:/bin".into(),
        "HOME" => "/nonexistent".into(),
        "SHELL" => "/bin/sh".into(),
        "GIT_SSH" | "GIT_SSH_COMMAND" => "ssh".into(),
        "GIT_PAGER" | "PAGER" => "cat".into(),
        "GIT_EDITOR" | "GIT_SEQUENCE_EDITOR" | "EDITOR" | "VISUAL" => "true".into(),
        "GIT_CONFIG_COUNT" | "GIT_CONFIG_NOSYSTEM" => "0".into(),
        "GIT_CONFIG_SYSTEM" => "/etc/gitconfig".into(),
        // Empty would have Git read no settings of the user at all.
        "GIT_CONFIG_GLOBAL" => {
            let own = [".gitconfig", ".config/git/config"].map(|f| home.join(f)).into_iter().find(|f| f.is_file());
            own.map_or("/dev/null".into(), |f| f.display().to_string())
        }
        _ => String::new(),
    })
}

/// Foundry loads the `.env` of a project into its own environment before it starts other programs, and leaves
/// alone what is set already. So whatever it names that could change how one starts is set first. Every word
/// of it counts, so that no difference in how lines are read lets a name through.
pub(crate) fn env_guard(dir: &Path) -> Vec<(String, String)> {
    let Some(text) = dotenv(dir) else { return vec![] };
    let own = child_env();
    let set = |name: &str| match own.iter().find(|(k, _)| k == name) {
        Some((_, v)) => v.is_some(),
        // One that is not text counts as missing to Foundry.
        None => std::env::var(name).is_ok(),
    };
    let home = std::env::var_os("HOME").unwrap_or_default();
    let lines = text.lines().filter(|l| !l.trim_start().starts_with('#'));
    let words = lines.flat_map(|l| l.split(|c| !variable(c)));
    let mut found: Vec<(String, String)> = words
        .filter(|w| starts_programs(w) && !set(w))
        .filter_map(|w| Some((w.to_string(), harmless(w, Path::new(&home))?)))
        .collect();
    found.sort();
    found.dedup();
    found
}

/// A line of at most `most` characters, and how many more there are: one line of JSON can be longer than a
/// whole screen, and a value can have megabytes.
pub(crate) fn cut(line: &str, most: usize) -> String {
    match line.char_indices().nth(most) {
        Some((at, _)) => {
            let more = line[at..].chars().count().to_string();
            let grouped: Vec<&str> =
                more.as_bytes().rchunks(3).rev().map(|c| std::str::from_utf8(c).unwrap_or_default()).collect();
            format!("{}… ({} more characters)", &line[..at], grouped.join(","))
        }
        None => line.into(),
    }
}

/// Whether there is something to read, or the other side has closed, within `ms`.
fn readable(fd: RawFd, ms: i32) -> bool {
    let mut p = libc::pollfd { fd, events: libc::POLLIN, revents: 0 };
    unsafe { libc::poll(&mut p, 1, ms) > 0 }
}

/// `PATH` with the folders of these programs in front, for one that calls them by name: a desktop launcher
/// may not have them there.
pub(crate) fn path_with(tools: &[std::path::PathBuf]) -> Result<String> {
    let inherited = child_env().into_iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.unwrap_or_default());
    let inherited = inherited.unwrap_or_else(|| std::env::var("PATH").unwrap_or_default());
    let dirs = tools.iter().filter_map(|t| t.parent().map(Path::to_path_buf)).chain(std::env::split_paths(&inherited));
    let joined = std::env::join_paths(dirs).map_err(|e| StudioError::BadRequest(e.to_string()))?;
    Ok(joined.to_string_lossy().into_owned())
}

/// The first line a program prints about itself, if it does so in time and succeeds. A program that
/// hangs must not take the app's list of tools with it.
pub fn first_line(program: &Path, args: &[&str]) -> Option<String> {
    // Not in whatever folder the app was started from: Foundry would load a `.env` there.
    let mut child = command(program).args(args).current_dir("/").stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut out = child.stdout.take()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(5)),
            _ => {
                kill_group(child.id() as i32, libc::SIGKILL);
                let _ = child.wait();
                break None;
            }
        }
    };
    status.filter(|s| s.success())?;
    let mut buf = [0; 4096];
    let n = if readable(out.as_raw_fd(), 100) { out.read(&mut buf).ok()? } else { 0 };
    String::from_utf8_lossy(&buf[..n]).lines().next().map(|l| l.trim().to_string())
}

pub fn child_env() -> Vec<(String, Option<String>)> {
    let vars = std::env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)));
    scrub_appimage_env(vars, std::env::var("APPDIR").ok().as_deref())
}

pub fn command(program: &Path) -> Command {
    let mut c = Command::new(program);
    for (k, v) in child_env() {
        match v {
            Some(v) => c.env(k, v),
            None => c.env_remove(k),
        };
    }
    c.stdin(Stdio::null()).process_group(0);
    c
}

/// Starts a program that is asked to end if the app ends without seeing to it, as when it is killed. The
/// system sends that signal when the *thread* that started the program ends, and requests run on threads that
/// come and go, so all such programs are started by one thread that lasts as long as the app.
pub(crate) fn spawn_tied(mut cmd: Command) -> std::io::Result<Child> {
    type Ask = (Command, Sender<std::io::Result<Child>>);
    static STARTER: OnceLock<Sender<Ask>> = OnceLock::new();
    let starter = STARTER.get_or_init(|| {
        let (ask, asked) = channel::<Ask>();
        std::thread::spawn(move || {
            asked.into_iter().for_each(|(mut cmd, answer)| drop(answer.send(cmd.spawn())));
        });
        ask
    });
    let app = std::process::id() as i32;
    // SAFETY: `prctl` and `getppid` may be called between fork and exec.
    unsafe {
        cmd.pre_exec(move || {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
            // The app may have ended before the signal was asked for.
            if libc::getppid() != app {
                return Err(std::io::Error::from_raw_os_error(libc::ESRCH));
            }
            Ok(())
        });
    }
    let (answer, answered) = channel();
    let gone = || std::io::Error::other("the thread that starts programs has ended");
    starter.send((cmd, answer)).map_err(|_| gone())?;
    answered.recv().map_err(|_| gone())?
}

#[derive(Deserialize)]
pub struct ToolRun {
    tool: String,
    args: Vec<String>,
    #[serde(flatten)]
    consent: Consent,
}

#[derive(Deserialize)]
pub struct JobId {
    id: u64,
}

impl Studio {
    /// Runs a program to completion. stderr (and stdout, if `echo`) stream as `job:lines`.
    /// `env` is for what must not be in the arguments, which every user of the machine can read.
    pub(crate) fn run_bin(
        &self,
        bin: &Path,
        tool: &str,
        args: &[String],
        env: &[(&'static str, String)],
        cwd: Option<&Path>,
        echo: bool,
    ) -> Result<Output> {
        match self.run_job(bin, tool, args, env, cwd, echo, None)? {
            (_, true) => Err(StudioError::Cancelled),
            (o, false) => Ok(o),
        }
    }

    /// Like `run_bin`, but says what was printed even when the user cancelled: `true` then.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn run_job(
        &self,
        bin: &Path,
        tool: &str,
        args: &[String],
        env: &[(&'static str, String)],
        cwd: Option<&Path>,
        echo: bool,
        gently: Option<Gently>,
    ) -> Result<(Output, bool)> {
        let id = self.jobs.next.fetch_add(1, Ordering::Relaxed) + 1;
        let mut cmd = command(bin);
        cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped()).env("NO_COLOR", "1");
        if let Some(d) = cwd {
            cmd.current_dir(d).envs(env_guard(d));
        }
        cmd.envs(QUIET_GIT).envs(env.iter().map(|(k, v)| (k, v)));
        for name in gently.as_ref().map_or(&[][..], |g| g.unset) {
            cmd.env_remove(name);
        }
        if gently.is_some() {
            // Whatever started this app in the background may have made it ignore interrupts, and that is
            // inherited: the program would never hear that it should finish.
            // SAFETY: `signal` may be called between fork and exec.
            unsafe {
                cmd.pre_exec(|| {
                    libc::signal(libc::SIGINT, libc::SIG_DFL);
                    Ok(())
                });
            }
        }
        let start = Instant::now();
        let mut child = cmd.spawn()?;
        let pgid = child.id() as i32;
        self.jobs.running.lock().unwrap().insert(id, (pgid, false, gently.is_some()));
        // Of the environment only the names: the values are not for a log.
        let set: Vec<&str> = env.iter().map(|(k, _)| *k).collect();
        self.emit("job:start", json!({ "id": id, "tool": tool, "args": redact(args), "set": set }));

        let so = child.stdout.take().unwrap();
        let se = child.stderr.take().unwrap();
        let (ended, flood) = (AtomicBool::new(false), AtomicBool::new(false));
        let stop = || {
            flood.store(true, Ordering::Relaxed);
            kill_group(pgid, libc::SIGKILL);
        };
        let line: &(dyn Fn(&str) + Sync) = gently.as_ref().map_or(&|_: &str| {}, |g| g.line);
        let (stdout, stderr, status) = std::thread::scope(|s| {
            let e = s.spawn(|| self.pump(id, "stderr", se, true, &ended, &stop, line));
            let o = s.spawn(|| self.pump(id, "stdout", so, echo, &ended, &stop, line));
            if let Some(g) = &gently {
                let ended = &ended;
                s.spawn(move || self.end_gently(id, pgid, g, ended));
            }
            let status = child.wait();
            ended.store(true, Ordering::Relaxed);
            (o.join().unwrap_or_default(), e.join().unwrap_or_default(), status)
        });
        let cancelled = self.jobs.running.lock().unwrap().remove(&id).is_some_and(|j| j.1);
        let code = status?.code().unwrap_or(-1);
        self.emit(
            "job:exit",
            json!({ "id": id, "code": code, "cancelled": cancelled, "ms": start.elapsed().as_millis() as u64 }),
        );
        if flood.load(Ordering::Relaxed) {
            let message = format!("{tool} was stopped: it printed more than {} MB. Run less at once.", MAX_OUTPUT >> 20);
            return Err(StudioError::Tool { message, detail: String::new() });
        }
        Ok((Output { code, stdout, stderr }, cancelled))
    }

    fn end_gently(&self, id: u64, pgid: i32, g: &Gently, ended: &AtomicBool) {
        let mut asked: Option<Instant> = None;
        while !ended.load(Ordering::Relaxed) {
            match asked {
                None if Instant::now() >= (g.until)() || self.jobs.running.lock().unwrap().get(&id).is_some_and(|j| j.1) => {
                    g.interrupted.store(true, Ordering::SeqCst);
                    kill_group(pgid, libc::SIGINT);
                    asked = Some(Instant::now());
                }
                Some(t) if t.elapsed() > GRACE => kill_group(pgid, libc::SIGKILL),
                _ => {}
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Collects a stream, reporting it as it arrives: at most once in `PACE`, and of a flood only the end,
    /// with how many lines were left out. What is returned is always whole.
    ///
    /// A program that was started by the child and has left its group can hold the stream open for as long
    /// as it likes, so after the child has `ended` only what is already there is read.
    #[allow(clippy::too_many_arguments)]
    fn pump(
        &self,
        id: u64,
        stream: &str,
        mut r: impl Read + AsRawFd,
        echo: bool,
        ended: &AtomicBool,
        flood: &dyn Fn(),
        seen: &dyn Fn(&str),
    ) -> String {
        let mut all = Vec::new();
        let mut buf = vec![0; 64 * 1024];
        // Up to where there are whole lines, where these have been handed to `seen`, and where to the page.
        let (mut whole, mut read, mut reported) = (0, 0, 0);
        let (mut last, mut sent) = (None, None::<Instant>);
        loop {
            let over = ended.load(Ordering::Relaxed) && last.get_or_insert_with(Instant::now).elapsed() > AFTER_END;
            let waiting = read > reported;
            let n = match readable(r.as_raw_fd(), if waiting { PACE.as_millis() as i32 } else { 100 }) {
                _ if over => 0,
                false if ended.load(Ordering::Relaxed) => 0,
                false if waiting => {
                    self.report(id, stream, &all[reported..read]);
                    (reported, sent) = (read, Some(Instant::now()));
                    continue;
                }
                false => continue,
                true => r.read(&mut buf).unwrap_or(0),
            };
            all.extend_from_slice(&buf[..n]);
            if all.len() > MAX_OUTPUT {
                flood();
                return String::new();
            }
            // Looked for only in what is new: the results of tests are one line of many megabytes.
            whole = if n == 0 { all.len() } else { memchr::memrchr(b'\n', &buf[..n]).map_or(whole, |i| all.len() - n + i + 1) };
            if echo && whole > read {
                strip_ansi(&String::from_utf8_lossy(&all[read..whole])).lines().for_each(|l| seen(l.trim_end()));
                read = whole;
            }
            if read > reported && (n == 0 || sent.is_none_or(|t| t.elapsed() >= PACE)) {
                self.report(id, stream, &all[reported..read]);
                (reported, sent) = (read, Some(Instant::now()));
            }
            if n == 0 {
                return String::from_utf8_lossy(&all).into_owned();
            }
        }
    }

    fn report(&self, id: u64, stream: &str, bytes: &[u8]) {
        // The last lines, found from the end: a flood is not worth reading through.
        let body = bytes.strip_suffix(b"\n").unwrap_or(bytes);
        let from = body.iter().enumerate().rev().filter(|(_, b)| **b == b'\n').nth(SHOWN_LINES - 1).map_or(0, |(i, _)| i + 1);
        let skipped = bytes[..from].iter().filter(|b| **b == b'\n').count();
        let text = strip_ansi(&String::from_utf8_lossy(&bytes[from..]));
        let lines: Vec<String> = text.lines().map(|l| cut(l.trim_end(), SHOWN_LINE)).collect();
        self.emit("job:lines", json!({ "id": id, "stream": stream, "lines": lines, "skipped": skipped }));
    }

    pub(crate) fn tool_run(&self, p: ToolRun) -> Result<Value> {
        if p.tool == "forge" && empties_folders(&p.args) && self.project_root().is_ok() {
            self.refuse_to_empty()?;
        }
        let mut cwd = self.project_root().ok();
        let elsewhere = self.scratch_dir();
        // Cast compiles the project it is in for some commands, such as `cast storage`.
        if p.tool == "cast" && cwd.is_some() && self.require_trust().is_err() {
            std::fs::create_dir_all(&elsewhere.0)?;
            cwd = Some(elsewhere.0.clone());
        }
        let (bin, _) = self.resolve_tool(&p.tool)?;
        let node = self.may_run(&p.tool, &p.args, &p.consent)?;
        let (args, mut env) = if p.tool == "cast" { endpoint_aside(&p.args) } else { (p.args, vec![]) };
        env.extend(node);
        let o = self.run_bin(&bin, &p.tool, &args, &env, cwd.as_deref(), true)?;
        Ok(json!({ "code": o.code, "stdout": strip_ansi(&o.stdout), "stderr": strip_ansi(&o.stderr) }))
    }

    pub(crate) fn job_cancel(&self, p: JobId) -> Result<Value> {
        if let Some((pgid, cancelled, gentle)) = self.jobs.running.lock().unwrap().get_mut(&p.id) {
            *cancelled = true;
            // Otherwise `end_gently` sees to it.
            if !*gentle {
                kill_group(*pgid, libc::SIGKILL);
            }
        }
        Ok(Value::Null)
    }
}

/// Whether Forge starts by deleting what the project's settings name as its output.
fn empties_folders(args: &[String]) -> bool {
    // Wherever it stands, since options with a value may come first. A test that is named "clean" is no loss:
    // only projects with such settings are refused.
    args.iter().any(|a| matches!(a.as_str(), "--force" | "clean" | "cl"))
}

/// Takes the address of the node out of Cast's arguments, as it often holds a key. Cast reads it from its
/// environment as well.
fn endpoint_aside(args: &[String]) -> (Vec<String>, Vec<(&'static str, String)>) {
    let (mut rest, mut env) = (vec![], vec![]);
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let url = match a.strip_prefix("--rpc-url=") {
            Some(u) => Some(u.to_string()),
            None if a == "--rpc-url" => it.clone().next().filter(|u| u.contains("://")).cloned().inspect(|_| {
                it.next();
            }),
            None => None,
        };
        match url {
            Some(u) => env = vec![("ETH_RPC_URL", u)],
            None => rest.push(a.clone()),
        }
    }
    (rest, env)
}

/// Keeps secrets out of the job log.
pub(crate) fn redact(args: &[String]) -> Vec<String> {
    let mut hide = false;
    // `cast wallet` also accepts keys as bare arguments.
    let wallet = args.first().is_some_and(|a| a == "wallet" || a == "w");
    let is_key = |a: &str| {
        let h = a.strip_prefix("0x").unwrap_or(a);
        h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())
    };
    args.iter()
        .map(|a| {
            if wallet && is_key(a) {
                return "•••".into();
            }
            let a = &without_url_secrets(a);
            if std::mem::take(&mut hide) {
                return "•••".into();
            }
            if let Some((flag, _)) = a.split_once('=').filter(|(f, _)| SECRET_FLAGS.contains(f)) {
                return format!("{flag}=•••");
            }
            hide = SECRET_FLAGS.contains(&a.as_str());
            a.clone()
        })
        .collect()
}

/// Keeps the host of a URL. What follows, or precedes it, is where RPC providers put the key.
fn without_url_secrets(a: &str) -> String {
    let Some((before, after)) = a.split_once("://") else { return a.into() };
    let (host, rest) = after.split_at(after.find(['/', '?', '#']).unwrap_or(after.len()));
    let (user, host) = host.rsplit_once('@').map_or(("", host), |(_, h)| ("•••@", h));
    let rest = if rest.len() > 1 { "/•••" } else { rest };
    format!("{before}://{user}{host}{rest}")
}

const SECRET_FLAGS: [&str; 7] = [
    "--private-key",
    "--private-keys",
    "--mnemonic",
    "--password",
    "--etherscan-api-key",
    "--jwt-secret",
    "--mnemonic-passphrase",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_only_appimage_paths() {
        let vars = [
            ("PATH", "/tmp/.mount_x/usr/bin:/usr/bin"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_x/usr/lib"),
            ("GDK_BACKEND", "x11"),
            ("HOME", "/home/u"),
        ]
        .map(|(a, b)| (a.to_string(), b.to_string()));
        let got = scrub_appimage_env(vars.clone().into_iter(), Some("/tmp/.mount_x"));
        assert_eq!(
            got,
            vec![("PATH".into(), Some("/usr/bin".into())), ("LD_LIBRARY_PATH".into(), None), ("GDK_BACKEND".into(), None),]
        );
        assert!(scrub_appimage_env(vars.into_iter(), None).is_empty());
    }

    #[test]
    fn redacts_secrets() {
        let a = ["send", "--private-key", "0xabc", "--mnemonic=foo bar"].map(String::from);
        assert_eq!(redact(&a), ["send", "--private-key", "•••", "--mnemonic=•••"]);
        let a = ["--fork-url=https://eth.example/v2/KEY?x=1", "--rpc-url", "https://me:pw@rpc.example", "http://127.0.0.1:8545"]
            .map(String::from);
        assert_eq!(
            redact(&a),
            ["--fork-url=https://eth.example/•••", "--rpc-url", "https://•••@rpc.example", "http://127.0.0.1:8545"]
        );
        let key = "ab".repeat(32);
        let a = ["wallet".to_string(), "address".into(), format!("0x{key}")];
        assert_eq!(redact(&a), ["wallet", "address", "•••"]);
        // The same shape elsewhere is a transaction hash and worth showing.
        assert_eq!(redact(&["receipt".to_string(), key.clone()])[1], key);
    }

    /// Hands out the given pieces, one per read, like a pipe.
    struct Pieces(std::collections::VecDeque<Vec<u8>>, std::fs::File);
    impl AsRawFd for Pieces {
        fn as_raw_fd(&self) -> RawFd {
            self.1.as_raw_fd() // /dev/null, which can always be read
        }
    }
    impl Read for Pieces {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let Some(p) = self.0.pop_front() else { return Ok(0) };
            buf[..p.len()].copy_from_slice(&p);
            Ok(p.len())
        }
    }

    type Events = std::sync::Arc<Mutex<Vec<Value>>>;
    /// With what it reports as `job:lines`.
    fn listening(dir: &tempfile::TempDir) -> (std::sync::Arc<Studio>, Events) {
        let events = Events::default();
        let e = events.clone();
        let sink = std::sync::Arc::new(move |topic: &str, v: Value| {
            if topic == "job:lines" {
                e.lock().unwrap().push(v);
            }
        });
        (Studio::new(crate::Config { data_dir: dir.path().into(), bundled_tools: None }, sink).unwrap(), events)
    }

    #[test]
    fn output_comes_in_batches_of_complete_lines() {
        let dir = tempfile::tempdir().unwrap();
        let (s, events) = listening(&dir);
        let seen = Mutex::new(0);
        let many = "a line\n".repeat(1000);
        let pieces = [many.as_bytes(), b"ha", b"lf\nnext", b" one"].map(|p| p.to_vec());
        let all = s.pump(
            1,
            "stdout",
            Pieces(pieces.into(), std::fs::File::open("/dev/null").unwrap()),
            true,
            &AtomicBool::new(false),
            &|| {},
            &|_| *seen.lock().unwrap() += 1,
        );
        assert_eq!(all, format!("{many}half\nnext one"));
        let events = events.lock().unwrap();
        // The first at once, and what came right after it together.
        assert_eq!(events.iter().map(|e| e["lines"].as_array().unwrap().len()).collect::<Vec<_>>(), [1000, 2]);
        assert_eq!(events[1]["lines"], json!(["half", "next one"]));
        assert_eq!(*seen.lock().unwrap(), 1002);
    }

    /// The results of tests are one line. Looking through all of it again for each piece took longer than the tests.
    #[test]
    fn a_line_of_many_megabytes_is_read_once() {
        let dir = tempfile::tempdir().unwrap();
        let (s, _) = listening(&dir);
        let time = |pieces: usize| {
            let all = vec![vec![b'x'; 64 * 1024]; pieces];
            let from = Pieces(all.into(), std::fs::File::open("/dev/null").unwrap());
            let start = Instant::now();
            let read = s.pump(1, "stdout", from, false, &AtomicBool::new(false), &|| {}, &|_| {});
            assert_eq!(read.len(), pieces * 64 * 1024);
            start.elapsed()
        };
        time(100);
        // Eight times as much. Read anew each time, it would take 64 times as long.
        let (some, more) = (time(100), time(800));
        assert!(more < some * 24 + Duration::from_millis(50), "6 MB in {some:?}, 52 MB in {more:?}");
    }

    #[test]
    fn a_flood_is_passed_on_by_its_end_and_not_line_by_line() {
        let dir = tempfile::tempdir().unwrap();
        let (s, events) = listening(&dir);
        // One write for each line, as Forge prints its findings; then a pause, and a line that must not wait.
        let script = "i=0; while [ $i -lt 6000 ]; do echo \"line $i\"; i=$((i+1)); done; sleep 0.4; echo last; sleep 0.4; head -c 9000 /dev/zero | tr '\\0' x";
        let start = Instant::now();
        let at = Mutex::new(None);
        let o = std::thread::scope(|t| {
            t.spawn(|| {
                while start.elapsed() < Duration::from_secs(20) {
                    if events.lock().unwrap().iter().any(|e| e["lines"].as_array().unwrap().contains(&json!("last"))) {
                        *at.lock().unwrap() = Some(start.elapsed());
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
            });
            s.run_bin(Path::new("/bin/sh"), "sh", &["-c".into(), script.into()], &[], None, true).unwrap()
        });
        let took = start.elapsed();
        assert_eq!(o.stdout.lines().count(), 6002, "the caller gets all of it");
        assert!(o.stdout.ends_with(&"x".repeat(9000)));
        let events = events.lock().unwrap();
        let most = took.as_millis() / PACE.as_millis() + 4;
        assert!(events.len() as u128 <= most, "{} events in {took:?}", events.len());
        let lines = |e: &Value| e["lines"].as_array().unwrap().len();
        let skipped: u64 = events.iter().map(|e| e["skipped"].as_u64().unwrap()).sum();
        assert_eq!(events.iter().map(lines).sum::<usize>() as u64 + skipped, 6002);
        assert!(events.iter().all(|e| lines(e) <= SHOWN_LINES));
        let end = events.last().unwrap()["lines"][0].as_str().unwrap();
        assert!(end.len() < SHOWN_LINE + 60 && end.ends_with("(7,000 more characters)"), "{}", &end[SHOWN_LINE - 5..]);
        // Shown while the program still ran, not when it ended.
        assert!(at.lock().unwrap().unwrap() + Duration::from_millis(200) < took);
    }

    #[test]
    fn of_very_many_lines_the_last_are_shown() {
        let dir = tempfile::tempdir().unwrap();
        let (s, events) = listening(&dir);
        let text = (0..5000).map(|i| i.to_string()).collect::<Vec<_>>().join("\n") + "\n";
        s.report(1, "stdout", text.as_bytes());
        s.report(1, "stdout", b"a\n\nb");
        let e = events.lock().unwrap();
        assert_eq!((e[0]["lines"].as_array().unwrap().len(), &e[0]["skipped"]), (2000, &json!(3000)));
        assert_eq!((&e[0]["lines"][0], &e[0]["lines"][1999]), (&json!("3000"), &json!("4999")));
        assert_eq!((&e[1]["lines"], &e[1]["skipped"]), (&json!(["a", "", "b"]), &json!(0)));
    }

    fn studio(dir: &tempfile::TempDir) -> std::sync::Arc<Studio> {
        Studio::new(
            crate::Config { data_dir: dir.path().into(), bundled_tools: None },
            std::sync::Arc::new(|_: &str, _: Value| {}),
        )
        .unwrap()
    }
    fn sh(s: &Studio, script: &str, env: &[(&'static str, String)]) -> Result<Output> {
        s.run_bin(Path::new("/bin/sh"), "sh", &["-c".into(), script.into()], env, None, false)
    }

    #[test]
    fn a_node_address_is_no_argument() {
        let split = |a: &[&str]| endpoint_aside(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        let env = vec![("ETH_RPC_URL", "https://x/KEY".to_string())];
        assert_eq!(split(&["call", "--rpc-url", "https://x/KEY", "0x1"]), (vec!["call".into(), "0x1".into()], env.clone()));
        assert_eq!(split(&["call", "--rpc-url=https://x/KEY"]), (vec!["call".into()], env));
        // A name from foundry.toml only works as an argument, and gives nothing away.
        assert_eq!(
            split(&["call", "--rpc-url", "mainnet"]),
            (["call", "--rpc-url", "mainnet"].map(String::from).to_vec(), vec![])
        );
        assert_eq!(split(&["call", "--rpc-url"]).0.len(), 2);
    }

    #[test]
    fn a_detached_program_does_not_hold_up_the_end() {
        let (dir, start) = (tempfile::tempdir().unwrap(), Instant::now());
        let s = studio(&dir);
        // It inherits both streams and leaves the group.
        let o = sh(&s, "echo done; setsid sleep 8 &", &[]).unwrap();
        assert_eq!((o.stdout.as_str(), o.code), ("done\n", 0));
        // One that goes on printing does not hold it up, either.
        let o = sh(&s, "setsid sh -c 'for i in $(seq 80); do echo x; sleep 0.05; done' & echo done", &[]).unwrap();
        assert!(o.stdout.contains("done"));
        assert!(start.elapsed() < Duration::from_secs(6), "{:?}", start.elapsed());
    }

    #[test]
    fn a_program_asked_to_finish_gets_time_and_no_more() {
        let dir = tempfile::tempdir().unwrap();
        let s = studio(&dir);
        let run = |script: &str| {
            let start = Instant::now();
            let soon = start + Duration::from_millis(300);
            let gently = Gently { until: &|| soon, line: &|_| {}, interrupted: &AtomicBool::new(false), unset: &["HOME"] };
            let args = ["-c".into(), script.into()];
            let o = s.run_job(Path::new("/bin/sh"), "sh", &args, &[], None, false, Some(gently)).unwrap().0;
            (o.stdout, start.elapsed())
        };
        let (out, _) = run("echo home=$HOME; trap 'echo bye; exit 0' INT; while :; do sleep 0.05; done");
        assert_eq!(out, "home=\nbye\n");
        let (_, took) = run("trap '' INT; sleep 60");
        assert!(took >= GRACE && took < GRACE + Duration::from_secs(5), "{took:?}");
    }

    #[test]
    fn a_program_that_hangs_has_no_version() {
        let start = Instant::now();
        assert_eq!(first_line(Path::new("/bin/sh"), &["-c", "sleep 30"]), None);
        assert!(start.elapsed() < Duration::from_secs(8));
        assert_eq!(first_line(Path::new("/bin/sh"), &["-c", "echo ' v1 '; echo more; setsid sleep 9 &"]).as_deref(), Some("v1"));
        assert_eq!(first_line(Path::new("/bin/sh"), &["-c", "echo v1; exit 3"]), None);
        assert!(start.elapsed() < Duration::from_secs(8));
    }

    #[test]
    fn settings_reach_a_program_unseen() {
        let dir = tempfile::tempdir().unwrap();
        let env = [("FOUNDRY_ETH_RPC_URL", "https://x/KEY".to_string())];
        let o = sh(&studio(&dir), "echo $FOUNDRY_ETH_RPC_URL; tr '\\0' ' ' < /proc/$$/cmdline; git config core.fsmonitor", &env)
            .unwrap();
        assert!(o.stdout.starts_with("https://x/KEY\n") && o.stdout.ends_with("false\n"), "{}", o.stdout);
        assert_eq!(o.stdout.matches("KEY").count(), 1);
    }

    #[test]
    fn a_tied_program_outlives_the_thread_that_asked_for_it() {
        let mut child = std::thread::spawn(|| {
            let mut cmd = command(Path::new("/bin/sleep"));
            cmd.arg("20");
            spawn_tied(cmd).unwrap()
        })
        .join()
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(child.try_wait().unwrap(), None);
        child.kill().unwrap();
        child.wait().unwrap();
    }

    #[test]
    fn what_changes_how_programs_start() {
        for name in ["LD_PRELOAD", "LD_AUDIT", "PATH", "GIT_SSH_COMMAND", "GIT_DIR", "PYTHONPATH", "XDG_DATA_HOME", "BASH_ENV"] {
            assert!(starts_programs(name), "{name}");
        }
        for name in
            ["PRIVATE_KEY", "ETH_RPC_URL", "FOUNDRY_PROFILE", "GIT_AUTHOR_NAME", "GIT_COMMITTER_EMAIL", "OLD_PATH", "path"]
        {
            assert!(!starts_programs(name), "{name}");
        }
    }

    #[test]
    fn names_of_a_dotenv() {
        let text = "\u{feff}A=1\nexport B = 'x' # c\n  export\tC=\n# D=1\nexport=2\nexporter=3\nno equals\nE F=1\nG=\"a=b\"\r\n";
        assert_eq!(dotenv_names(text).collect::<Vec<_>>(), ["A", "B", "C", "export", "exporter", "G"]);
    }

    #[test]
    fn harmless_values() {
        let home = tempfile::tempdir().unwrap();
        let value = |name| harmless(name, home.path());
        for name in ["LD_PRELOAD", "LD_LIBRARY_PATH", "GIT_DIR", "GIT_EXEC_PATH", "XDG_DATA_HOME", "PYTHONPATH", "BASH_ENV"] {
            assert_eq!(value(name).as_deref(), Some(""), "{name}");
        }
        // Where empty would break what works, or does not mean "none".
        for (name, want) in [("GIT_SSH_COMMAND", "ssh"), ("GIT_PAGER", "cat"), ("GIT_EDITOR", "true"), ("GIT_CONFIG_COUNT", "0")]
        {
            assert_eq!(value(name).as_deref(), Some(want), "{name}");
        }
        assert_eq!(value("GIT_CONFIG_SYSTEM").as_deref(), Some("/etc/gitconfig"));
        assert_eq!(value("GIT_SSL_NO_VERIFY"), None);
        // The user's own settings of Git go on being read.
        assert_eq!(value("GIT_CONFIG_GLOBAL").as_deref(), Some("/dev/null"));
        let xdg = home.path().join(".config/git/config");
        std::fs::create_dir_all(xdg.parent().unwrap()).unwrap();
        std::fs::write(&xdg, "").unwrap();
        assert_eq!(value("GIT_CONFIG_GLOBAL"), Some(xdg.display().to_string()));
        std::fs::write(home.path().join(".gitconfig"), "").unwrap();
        assert_eq!(value("GIT_CONFIG_GLOBAL"), Some(home.path().join(".gitconfig").display().to_string()));
    }

    #[test]
    fn what_a_dotenv_could_change_is_set_first() {
        let dir = tempfile::tempdir().unwrap();
        assert!(env_guard(dir.path()).is_empty());
        // A name counts wherever it stands but in a comment, and what the app has already stays.
        let text = "PATH=/x\nexport LD_STUDIO_TEST=y\nNOTE=\"GIT_STUDIO_TEST\"\n# LD_IN_A_COMMENT=1\nPRIVATE_KEY=z\n";
        std::fs::write(dir.path().join(".env"), text).unwrap();
        assert_eq!(env_guard(dir.path()), [("GIT_STUDIO_TEST", ""), ("LD_STUDIO_TEST", "")].map(|(k, v)| (k.into(), v.into())));
    }

    #[test]
    fn strips_ansi() {
        assert_eq!(strip_ansi("\u{1b}[31mred\u{1b}[0m ok"), "red ok");
    }
}
