//! Variables by name, read from Foundry's own debugger (`forge test --debug`, `cast run --debug`), which
//! takes commands on standard input. One session stays open while a run is on screen: it needs about 100 MB,
//! and answers at once where starting it again would take a second each time.
//!
//! It runs the test or transaction a second time. So every answer comes with the pc and the gas of its step,
//! and the UI compares them with the recording before it shows a value.

use crate::debug::{Debug, PREFIX};
use crate::forge::{unfamiliar, OUTPUTS, OUTPUTS_ENV};
use crate::process::{command, cut, env_guard, kill_group, spawn_tied, strip_ansi, QUIET_GIT};
use crate::{Result, Studio, StudioError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// For one answer. They take less than a millisecond.
const PATIENCE: Duration = Duration::from_secs(15);
/// Of one line, so that a value of megabytes does not have to be shown.
const LONGEST: usize = 20_000;

struct Session {
    /// Chosen by the client, so that it cannot be answered by the session of another run.
    id: u64,
    pgid: i32,
    talk: Mutex<Talk>,
}

struct Talk {
    input: ChildStdin,
    lines: Receiver<String>,
    /// Asked for after each command: the reply that there is no such variable marks the end of the answer.
    mark: String,
    asked: u64,
}

/// Whose turn it is. Claimed before the program is started, which can take a while: a stop, another start or
/// another project must end also what is only on its way.
#[derive(Default)]
struct Turn {
    id: Option<u64>,
    session: Option<Arc<Session>>,
    /// Stopped ones, the last few: requests run side by side, and a stop can overtake its start.
    ended: VecDeque<u64>,
}

impl Turn {
    fn end(&mut self) {
        self.id = None;
        if let Some(s) = self.session.take() {
            kill_group(s.pgid, libc::SIGKILL);
        }
    }
}

#[derive(Default)]
pub struct Vars(Mutex<Turn>);

impl Vars {
    pub fn stop(&self) {
        self.0.lock().unwrap().end();
    }
    fn is_open(&self, id: u64) -> bool {
        self.0.lock().unwrap().id == Some(id)
    }
    /// Ends this one, and no other that has taken its place. Says whether it still had its turn.
    fn end(&self, id: u64) -> bool {
        let mut turn = self.0.lock().unwrap();
        let ours = turn.id == Some(id);
        if ours {
            turn.end();
        }
        ours
    }
    fn claim(&self, id: u64) -> Result<()> {
        let mut turn = self.0.lock().unwrap();
        if turn.ended.contains(&id) {
            return Err(StudioError::Cancelled);
        }
        turn.end();
        turn.id = Some(id);
        Ok(())
    }
}

#[derive(Deserialize)]
pub struct Start {
    id: u64,
    /// A mined transaction. Without it, the test that the other fields select, as for `forge.debug`.
    hash: Option<String>,
    #[serde(flatten)]
    test: Debug,
}

#[derive(Deserialize)]
pub struct Stop {
    id: u64,
}

#[derive(Deserialize)]
pub struct At {
    id: u64,
    /// Counted over the whole run, `setUp` included.
    step: u64,
    /// Further ones to look up, such as `balanceOf[0x…]`.
    #[serde(default)]
    print: Vec<String>,
}

#[derive(Serialize, PartialEq, Debug)]
struct Variable {
    name: String,
    #[serde(rename = "type")]
    kind: String,
    value: String,
    /// The stack or storage slot it was read from.
    place: Option<String>,
}

/// `uint256 total = 5 [slot 0x0]`. Neither a type nor a name contains ` = `, and a value is on one line.
fn variable(line: &str) -> Option<Variable> {
    let (left, value) = line.split_once(" = ")?;
    let (kind, name) = left.trim().rsplit_once(' ')?;
    Some(valued(kind, name, value))
}

/// The same for something that was asked for, whose key may contain anything.
fn looked_up(line: &str, name: &str) -> Option<Variable> {
    let (kind, value) = line.split_once(&format!(" {name} = "))?;
    Some(valued(kind, name, value))
}

fn valued(kind: &str, name: &str, text: &str) -> Variable {
    let place = text.strip_suffix(']').and_then(|t| t.rsplit_once(" [")).filter(|(_, p)| {
        let first = p.split([' ', '+']).next().unwrap_or_default();
        ["stack", "slot", "memory", "calldata", "transient", "storage"].contains(&first)
    });
    let (value, place) = place.map_or((text, None), |(v, p)| (v, Some(p.to_string())));
    Variable { name: name.into(), kind: kind.trim().into(), value: value.into(), place }
}

#[derive(Serialize, Default, PartialEq, Debug)]
struct Position {
    step: u64,
    last: u64,
    pc: u64,
    gas: u64,
    function: Option<String>,
}

/// `src/A.sol:23 in work  (step 778/1706, pc 259, PUSH2, gas 1056935825)`
fn position(line: &str) -> Option<Position> {
    let (at, rest) = line.strip_suffix(')')?.rsplit_once("  (step ")?;
    let mut parts = rest.split(", ");
    let (step, last) = parts.next()?.split_once('/')?;
    let pc = parts.next()?.strip_prefix("pc ")?;
    let gas = parts.last()?.strip_prefix("gas ")?;
    let function = at.rsplit_once(" in ").filter(|_| !at.starts_with("no source")).map(|(_, f)| f.trim().to_string());
    Some(Position { step: step.parse().ok()?, last: last.parse().ok()?, pc: pc.parse().ok()?, gas: gas.parse().ok()?, function })
}

#[derive(Serialize, Default, Debug)]
struct Seen {
    locals: Vec<Variable>,
    state: Vec<Variable>,
    /// Why there are no local variables.
    why: Option<String>,
    /// What it said beyond that, as it said it.
    notes: Vec<String>,
}

fn seen(lines: &[String]) -> Seen {
    let mut out = Seen::default();
    let mut state = false;
    for line in lines.iter().map(|l| l.trim_end()).filter(|l| !l.is_empty()) {
        if line == "State:" {
            state = true;
        } else if let Some(why) = line.strip_prefix("Variables: ") {
            let why = why.strip_prefix("locals are unavailable here: ").unwrap_or(why);
            // At which pc is no news to somebody who looks at it.
            out.why = Some(why.split(" at PC ").next().unwrap_or(why).into());
        } else if line.starts_with("warning: local variables are inferred") {
            // True of every release of the compiler so far. The guide says what follows from it.
        } else if let Some(v) = variable(line) {
            if state { &mut out.state } else { &mut out.locals }.push(v);
        } else {
            out.notes.push(line.into());
        }
    }
    out
}

impl Talk {
    /// What `command` prints. Several lines are several commands.
    fn ask(&mut self, command: &str, patience: Option<Duration>) -> std::result::Result<Vec<String>, Vec<String>> {
        self.asked += 1;
        let end = format!("No such variable: `{}{}`", self.mark, self.asked);
        let sent = writeln!(self.input, "{command}\nprint {}{}", self.mark, self.asked).and_then(|_| self.input.flush());
        let deadline = patience.map(|p| Instant::now() + p);
        let mut answer = VecDeque::new();
        if sent.is_ok() {
            loop {
                let next = match deadline {
                    None => self.lines.recv().map_err(|_| RecvTimeoutError::Disconnected),
                    Some(d) => self.lines.recv_timeout(d.saturating_duration_since(Instant::now())),
                };
                match next {
                    Ok(line) if line.starts_with(&end) => return Ok(answer.into()),
                    // Said of the mark, too.
                    Ok(line) if line.starts_with("note: ") && line.ends_with("cannot be looked up") => {}
                    Ok(line) => {
                        // A test may print whatever it likes before the session begins.
                        if answer.len() == 5000 {
                            answer.pop_front();
                        }
                        answer.push_back(line);
                    }
                    Err(_) => break,
                }
            }
        }
        answer.extend(self.lines.try_iter());
        Err(answer.into())
    }
}

impl Studio {
    /// Where `cast` compiles the project for itself: it asks the compiler for other things than the app does,
    /// and would leave them in the project's own folders.
    fn vars_dir(&self) -> PathBuf {
        self.cfg.data_dir.join(format!("{PREFIX}{}-variables", std::process::id()))
    }

    pub(crate) fn vars_forget(&self) {
        self.vars.stop();
        let _ = std::fs::remove_dir_all(self.vars_dir());
    }

    fn vars_command(&self, p: &mut Start) -> Result<(Command, &'static str)> {
        let root = self.project_root()?;
        let tool = if p.hash.is_some() { "cast" } else { "forge" };
        let mut cmd = command(&self.resolve_tool(tool)?.0);
        cmd.current_dir(&root).envs(env_guard(&root)).envs(QUIET_GIT).env("NO_COLOR", "1");
        if let Some(hash) = &p.hash {
            if hash.len() != 66 || !hash.starts_with("0x") || !hash[2..].bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(StudioError::BadRequest("Not the hash of a transaction".into()));
            }
            let url = self.anvil.lock().unwrap().url().ok_or(StudioError::NoNode)?;
            let dir = self.vars_dir();
            cmd.args(["run", hash, "--debug", "--with-local-artifacts"]).env("ETH_RPC_URL", url).envs(OUTPUTS_ENV);
            cmd.env("FOUNDRY_OUT", dir.join("out")).env("FOUNDRY_CACHE_PATH", dir.join("cache"));
            cmd.env("FOUNDRY_BUILD_INFO_PATH", dir.join("out/build-info"));
        } else {
            let (args, env) = self.debug_args(&mut p.test)?;
            cmd.args(["test", "--debug"]).args(args).args(OUTPUTS).args(p.test.opts.args()?).envs(env);
        }
        Ok((cmd, tool))
    }

    /// Opens a session for a run, in place of any other. Returns once commands are heard.
    pub(crate) fn vars_start(&self, mut p: Start) -> Result<Value> {
        self.vars.claim(p.id)?;
        // Looked at after the claim: whoever changes these ends every claim afterwards.
        if self.updating.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(StudioError::BadRequest("Foundry is being updated.".into()));
        }
        if self.open_root()? != self.project_root()? {
            return Err(StudioError::Cancelled);
        }
        // Only there while Forge compiles it.
        let _replay = p.test.replay.as_ref().map(|r| self.replay_file_in_turn(r)).transpose()?;
        // A transaction was compiled as the project says, or its code is not found.
        let compiled = p.test.opts.compiled(&self.forge_config()?);
        let (mut cmd, tool) = self.vars_command(&mut p)?;
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if !self.vars.is_open(p.id) {
            return Err(StudioError::Cancelled);
        }
        let mut child = spawn_tied(cmd)?;
        let pgid = child.id() as i32;
        let (input, stdout, stderr) = (child.stdin.take().unwrap(), child.stdout.take().unwrap(), child.stderr.take().unwrap());
        let (send, lines) = channel();
        let errors = std::thread::spawn(move || tail(stderr));
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).split(b'\n').map_while(std::result::Result::ok) {
                if send.send(cut(&strip_ansi(&String::from_utf8_lossy(&line)), LONGEST)).is_err() {
                    break;
                }
            }
            // Before the wait, while the process group id cannot have been reused.
            kill_group(pgid, libc::SIGKILL);
            let _ = child.wait();
        });
        // Not to be guessed by a test that prints something.
        let clock = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.subsec_nanos());
        let talk = Mutex::new(Talk { input, lines, mark: format!("studio_{pgid}_{clock}_"), asked: 0 });
        let session = Arc::new(Session { id: p.id, pgid, talk });
        // Before it is ready, so that it can be ended while it compiles.
        {
            let mut turn = self.vars.0.lock().unwrap();
            if turn.id != Some(p.id) {
                kill_group(pgid, libc::SIGKILL);
                return Err(StudioError::Cancelled);
            }
            turn.session = Some(session.clone());
        }
        // However long the project takes to compile and the test to run: whoever looks elsewhere stops it.
        let answer = session.talk.lock().unwrap().ask("goto 0", None);
        if !self.vars.is_open(p.id) {
            return Err(StudioError::Cancelled);
        }
        let said = match answer {
            Ok(lines) => match lines.iter().rev().find_map(|l| position(l)) {
                Some(at) => return Ok(json!({ "last": at.last, "compiled": compiled })),
                None => lines,
            },
            Err(lines) => lines,
        };
        if !self.vars.end(p.id) {
            return Err(StudioError::Cancelled);
        }
        let (errors, said) = (errors.join().unwrap_or_default(), said[said.len().saturating_sub(30)..].join("\n"));
        Err(StudioError::Tool {
            message: format!("Foundry's debugger ({tool}) did not open this run"),
            detail: [errors, said].iter().map(|t| t.trim()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n\n"),
        })
    }

    pub(crate) fn vars_at(&self, p: At) -> Result<Value> {
        if p.print.len() > 200 || p.print.iter().any(|e| e.is_empty() || e.len() > 500 || e.contains(char::is_control)) {
            return Err(StudioError::BadRequest("This cannot be looked up".into()));
        }
        let session = self.vars.0.lock().unwrap().session.clone().filter(|s| s.id == p.id);
        // Replaced by that of another run, such as in a second window. It can be opened again.
        let Some(session) = session else { return Ok(Value::Null) };
        let mut talk = session.talk.lock().unwrap();
        let mut ask = |command: &str| {
            talk.ask(command, Some(PATIENCE)).map_err(|_| {
                // Stopped meanwhile, or it no longer answers.
                if !self.vars.end(p.id) {
                    return StudioError::Cancelled;
                }
                StudioError::BadRequest("Foundry's debugger has stopped answering.".into())
            })
        };
        let went = ask(&format!("goto {}", p.step))?;
        let at = went.iter().find_map(|l| position(l)).filter(|at| at.step == p.step);
        // The recording and this run are of different lengths.
        let Some(at) = at else { return Ok(json!({ "at": null })) };
        let seen = seen(&ask("vars")?);
        let printed = p.print.iter().map(|name| {
            let lines = ask(&format!("print {name}"))?;
            let found = lines.iter().find_map(|l| looked_up(l, name));
            // `No such variable: `x` is not in scope at PC 5; no state variable named …`
            let why = found.is_none().then(|| lines.last().map(|l| l.rsplit("; ").next().unwrap_or(l).to_string()));
            Ok(json!({ "name": name, "found": found, "why": why.flatten() }))
        });
        let printed = printed.collect::<Result<Vec<_>>>()?;
        if seen.locals.is_empty() && seen.state.is_empty() && seen.why.is_none() && !seen.notes.is_empty() {
            return Err(unfamiliar("Foundry's debugger"));
        }
        Ok(json!({ "at": at, "seen": seen, "printed": printed }))
    }

    pub(crate) fn vars_stop(&self, p: Stop) -> Result<Value> {
        {
            let mut turn = self.vars.0.lock().unwrap();
            if turn.ended.len() == 50 {
                turn.ended.pop_front();
            }
            turn.ended.push_back(p.id);
        }
        self.vars.end(p.id);
        Ok(Value::Null)
    }
}

/// The end of what a program complained about. It is read to the end, or the program would wait.
fn tail(r: impl Read) -> String {
    let mut last = VecDeque::new();
    for line in BufReader::new(r).split(b'\n').map_while(std::result::Result::ok) {
        if last.len() == 30 {
            last.pop_front();
        }
        last.push_back(cut(&strip_ansi(&String::from_utf8_lossy(&line)), LONGEST));
    }
    last.make_contiguous().join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(kind: &str, name: &str, value: &str, place: Option<&str>) -> Option<Variable> {
        Some(Variable { name: name.into(), kind: kind.into(), value: value.into(), place: place.map(String::from) })
    }

    /// Lines as Forge 1.10.1 and 1.11.0 print them.
    #[test]
    fn variables_are_read_with_type_value_and_place() {
        assert_eq!(variable("uint256 total = 5 [slot 0x0]"), v("uint256", "total", "5", Some("slot 0x0")));
        assert_eq!(variable("bool open = true [slot 0x1 + 20]"), v("bool", "open", "true", Some("slot 0x1 + 20")));
        assert_eq!(variable("uint256 i = <unavailable>"), v("uint256", "i", "<unavailable>", None));
        assert_eq!(
            variable("mapping(address => uint256) balanceOf = <mapping; index it with [key]> [slot 0x2]"),
            v("mapping(address => uint256)", "balanceOf", "<mapping; index it with [key]>", Some("slot 0x2"))
        );
        // Brackets and equals signs inside a value are part of it.
        assert_eq!(
            variable(r#"string memory s = "a = b [slot 1]" [stack+7]"#),
            v("string memory", "s", r#""a = b [slot 1]""#, Some("stack+7"))
        );
        assert_eq!(
            variable("uint256[] memory many = [0, 5, 10, 15] [stack+9]"),
            v("uint256[] memory", "many", "[0, 5, 10, 15]", Some("stack+9"))
        );
        assert_eq!(variable("uint8[2] pair = [1, 2]"), v("uint8[2]", "pair", "[1, 2]", None));
        assert_eq!(variable("Breakpoint #1 set at src/A.sol:3"), None);
        let key = r#"names["a = b"]"#;
        assert_eq!(looked_up(&format!("uint256 {key} = 3 [slot 0xdf]"), key), v("uint256", key, "3", Some("slot 0xdf")));
    }

    #[test]
    fn positions_are_read_with_and_without_source() {
        let at = position("src/Lab.sol:23 in work  (step 778/1706, pc 259, PUSH2, gas 1056935825)").unwrap();
        assert_eq!((at.step, at.last, at.pc, at.gas, at.function.as_deref()), (778, 1706, 259, 1056935825, Some("work")));
        let at = position(
            "no source for this step in 0x5fbdb2315678afecb367f032d93f642f64180aa3  (step 50/240, pc 418, AND, gas 221667)",
        );
        assert_eq!(at.map(|a| (a.step, a.function)), Some((50, None)));
        assert_eq!(position("test/Lab.t.sol:5  (step 0/1706, pc 0, PUSH1, gas 9)").unwrap().function, None);
        assert_eq!(position("Invalid step 99999; max step is 1537"), None);
    }

    #[test]
    fn what_is_said_beside_the_variables_is_kept_apart() {
        let read = |text: &str| seen(&text.lines().map(String::from).collect::<Vec<_>>());
        let s = read("warning: local variables are inferred from the legacy source map\nuint256 a = 1 [stack+2]\nState:\nuint256 b = 2 [slot 0x0]\n");
        assert_eq!((s.locals.len(), s.state.len(), s.why, s.notes.len()), (1, 1, None, 0));
        let s = read("Variables: no variables in scope at PC 265\nState:\n");
        assert_eq!(s.why.as_deref(), Some("no variables in scope"));
        let s = read("Variables: locals are unavailable here: no function is executing at this step");
        assert_eq!(s.why.as_deref(), Some("no function is executing at this step"));
        assert_eq!(read("Something new").notes, ["Something new"]);
    }
}
