//! `forge lsp` as a child process. The core only frames JSON-RPC and owns the process; the protocol
//! is spoken by the UI (`ui/src/lib/lsp.ts`), so requests and replies pass through unchanged.
//!
//! It must never hear that a file was saved: it answers by linting, which runs the compiler that
//! the project's foundry.toml names. Everything else it does only reads the project.

use crate::process::{command, env_guard, kill_group, strip_ansi};
use crate::{Result, Sink, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::Stdio;
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex};

/// Larger than any reply a project small enough to edit can produce.
const MAX_MESSAGE: usize = 64 << 20;

struct Session {
    /// Chosen by the client, so that it can tell its server's events from an earlier one's.
    id: u64,
    pgid: i32,
    /// Feeds a writer thread: a server that stops reading must not block the caller.
    input: SyncSender<Vec<u8>>,
}

#[derive(Default)]
pub struct Lsp(Arc<Mutex<Option<Session>>>);

impl Lsp {
    pub fn stop(&self) {
        if let Some(s) = self.0.lock().unwrap().take() {
            kill_group(s.pgid, libc::SIGKILL);
        }
    }
}

#[derive(Deserialize)]
pub struct Start {
    id: u64,
}

#[derive(Deserialize)]
pub struct Send {
    id: u64,
    message: Value,
}

impl Studio {
    /// Replaces any running server with one for the open project.
    pub(crate) fn lsp_start(&self, p: Start) -> Result<Value> {
        if self.updating.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(StudioError::BadRequest("Foundry is being updated.".into()));
        }
        let (bin, _) = self.resolve_tool("forge")?;
        // Held across the spawn, so a project switch cannot slip between reading the root and storing.
        let mut slot = self.lsp.0.lock().unwrap();
        let root = self.project_root()?;
        if let Some(old) = slot.take() {
            kill_group(old.pgid, libc::SIGKILL);
        }
        let mut child = command(&bin)
            .args(["lsp", "--stdio"])
            .current_dir(&root)
            .envs(env_guard(&root))
            .env("NO_COLOR", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let (pid, pgid) = (child.id(), child.id() as i32);
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let (input, queue) = sync_channel::<Vec<u8>>(512);
        *slot = Some(Session { id: p.id, pgid, input });
        std::thread::spawn(move || {
            for m in queue {
                if write!(stdin, "Content-Length: {}\r\n\r\n", m.len()).and_then(|_| stdin.write_all(&m)).is_err() {
                    break;
                }
            }
        });
        let errors = std::thread::spawn(move || tail(stderr));
        let (sink, sessions, id): (Sink, _, _) = (self.sink.clone(), self.lsp.0.clone(), p.id);
        std::thread::spawn(move || {
            pump(stdout, |message| sink("lsp:message", json!({ "id": id, "message": message })));
            // Unless we ended it, it died or stopped talking: take what is left of it down.
            let stopped = {
                let mut s = sessions.lock().unwrap();
                let ours = s.as_ref().is_some_and(|s| s.id == id && s.pgid == pgid);
                if ours {
                    *s = None;
                }
                !ours
            };
            // Before the wait, while the process group id cannot have been reused.
            kill_group(pgid, libc::SIGKILL);
            let code = child.wait().ok().and_then(|s| s.code());
            let error = errors.join().unwrap_or_default();
            sink("lsp:exit", json!({ "id": id, "stopped": stopped, "code": code, "error": error }));
        });
        Ok(json!({ "root": root, "pid": pid }))
    }

    pub(crate) fn lsp_send(&self, p: Send) -> Result<Value> {
        let slot = self.lsp.0.lock().unwrap();
        let s = slot
            .as_ref()
            .filter(|s| s.id == p.id)
            .ok_or_else(|| StudioError::BadRequest("The language server is not running.".into()))?;
        // See the module comment.
        if p.message["method"].as_str().is_some_and(|m| m.ends_with("Save") || m.contains("willSave")) {
            return Ok(Value::Null);
        }
        s.input
            .try_send(serde_json::to_vec(&p.message)?)
            .map_err(|_| StudioError::BadRequest("The language server is not keeping up. Restart it from the editor.".into()))?;
        Ok(Value::Null)
    }

    pub(crate) fn lsp_stop(&self, p: Start) -> Result<Value> {
        let mut slot = self.lsp.0.lock().unwrap();
        if let Some(s) = slot.take_if(|s| s.id == p.id) {
            kill_group(s.pgid, libc::SIGKILL);
        }
        Ok(Value::Null)
    }
}

/// Reads `Content-Length` framed messages until the stream ends or stops making sense.
fn pump(out: impl Read, mut on: impl FnMut(Value)) {
    let mut out = BufReader::new(out);
    loop {
        let mut length = None;
        loop {
            let mut line = String::new();
            if (&mut out).take(1024).read_line(&mut line).unwrap_or(0) == 0 {
                return;
            }
            let line = line.trim_end();
            if line.is_empty() {
                break;
            }
            if let Some((name, value)) = line.split_once(':') {
                if name.eq_ignore_ascii_case("content-length") {
                    length = value.trim().parse::<usize>().ok();
                }
            }
        }
        let Some(n) = length.filter(|n| *n <= MAX_MESSAGE) else { return };
        let mut body = vec![0; n];
        if out.read_exact(&mut body).is_err() {
            return;
        }
        let Ok(message) = serde_json::from_slice(&body) else { return };
        on(message);
    }
}

/// The last few lines of stderr, which say why a server gave up.
fn tail(r: impl Read) -> String {
    let mut last = Vec::<String>::new();
    for line in BufReader::new(r).split(b'\n').map_while(std::result::Result::ok) {
        let line = strip_ansi(String::from_utf8_lossy(&line).trim_end());
        if !line.is_empty() {
            last.push(line.chars().take(300).collect());
            if last.len() > 8 {
                last.remove(0);
            }
        }
    }
    last.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_framed_messages_and_stops_at_garbage() {
        let frame = |body: &str| format!("Content-Length: {}\r\nContent-Type: x\r\n\r\n{body}", body.len());
        let stream = format!("{}{}error: not a protocol message\n\n{}", frame(r#"{"a":"é"}"#), frame("[2]"), frame("3"));
        let mut got = vec![];
        pump(stream.as_bytes(), |m| got.push(m));
        assert_eq!(got, [json!({ "a": "é" }), json!([2])]);
        pump("Content-Length: 99999999999\r\n\r\n".as_bytes(), |_| panic!("too large to read"));
    }

    #[test]
    fn keeps_the_end_of_stderr() {
        let log: String = (1..=20).map(|i| "\u{1b}[31mline ".to_string() + &i.to_string() + "\u{1b}[0m\n").collect();
        assert_eq!(tail(log.as_bytes()), (13..=20).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\n"));
    }
}
