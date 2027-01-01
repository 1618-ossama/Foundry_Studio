//! Variables by name, read from Foundry's own debugger (`forge test --debug`, `cast run --debug`, `cast call --debug`),
//! which takes commands on standard input. One session stays open while a run is on screen: it needs about 100 MB,
//! and answers at once where starting it again would take a second each time.
//!
//! It runs the test, transaction or call a second time, and that may not be the same run: a fork moves on, and some of
//! a block cannot be told to `cast call`. So it begins with where each step is and what is on top of its stack. All that
//! a run reads from outside passes there, and the UI shows no value from where that differs from the recording.

use crate::debug::Debug;
use crate::forge::{unfamiliar, Env, OUTPUTS, OUTPUTS_ENV};
use crate::process::{command, cut, env_guard, kill_group, spawn_tied, strip_ansi, QUIET_GIT};
use crate::{Result, Studio, StudioError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, PoisonError};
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
    /// A mined transaction. Without it and `call`, the test that the other fields select, as for `forge.debug`.
    hash: Option<String>,
    call: Option<Simulated>,
    /// The steps that are to be compared, counted over the whole run: the first and last of each stretch.
    #[serde(default)]
    shown: Vec<(u64, u64)>,
    #[serde(flatten)]
    test: Debug,
}

/// A call that nobody has mined: on the state at the end of a block, but for what `accounts` say. Numbers are decimal.
#[derive(Deserialize)]
struct Simulated {
    from: String,
    /// Without it, `data` is deployed.
    to: Option<String>,
    data: String,
    block: u64,
    value: String,
    gas: Option<String>,
    /// The most that is paid for gas, and what of it is beyond the base fee.
    fees: Option<(String, String)>,
    #[serde(default)]
    accounts: Vec<Account>,
}

/// What an account has there that it does not have at the end of the block.
#[derive(Deserialize)]
struct Account {
    address: String,
    balance: Option<String>,
    nonce: Option<String>,
    code: Option<String>,
    #[serde(default)]
    storage: Vec<(String, String)>,
}

impl Simulated {
    /// What `cast call` is told. Each part is looked at, so that none of them is an option.
    fn args(&self) -> Result<Vec<String>> {
        let checked = |s: &str, ok: bool| match ok {
            true => Ok(s.to_string()),
            false => Err(StudioError::BadRequest(format!("Not part of a call: {}", cut(s, 80)))),
        };
        let hex = |s: &str| s.strip_prefix("0x").is_some_and(|h| h.len() % 2 == 0 && h.bytes().all(|b| b.is_ascii_hexdigit()));
        let bytes = |s: &str| checked(s, hex(s));
        let sized = |s: &str, n: usize| checked(s, hex(s) && s.len() == 2 + 2 * n);
        let number = |s: &str| checked(s, (1..80).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()));

        let mut set =
            vec![("--from", sized(&self.from, 20)?), ("--block", self.block.to_string()), ("--value", number(&self.value)?)];
        if let Some(gas) = &self.gas {
            set.push(("--gas-limit", number(gas)?));
        }
        if let Some((most, tip)) = &self.fees {
            set.extend([("--gas-price", number(most)?), ("--priority-gas-price", number(tip)?)]);
        }
        for a in &self.accounts {
            let who = sized(&a.address, 20)?;
            if let Some(v) = &a.balance {
                set.push(("--override-balance", format!("{who}:{}", number(v)?)));
            }
            if let Some(v) = &a.nonce {
                set.push(("--override-nonce", format!("{who}:{}", number(v)?)));
            }
            if let Some(v) = &a.code {
                set.push(("--override-code", format!("{who}:{}", bytes(v)?)));
            }
            for (slot, v) in &a.storage {
                set.push(("--override-state-diff", format!("{who}:{}:{}", sized(slot, 32)?, sized(v, 32)?)));
            }
        }
        // `--create` is a command of its own, and takes nothing after the code.
        match &self.to {
            Some(to) => set.extend([("--data", bytes(&self.data)?), ("--", sized(to, 20)?)]),
            None => set.push(("--create", bytes(&self.data)?)),
        }
        // What Linux takes: 128 KB for one of them, and 2 MB for all.
        if set.iter().any(|(_, v)| v.len() >= 1 << 17) || set.iter().map(|(n, v)| n.len() + v.len() + 20).sum::<usize>() > 3 << 19
        {
            return Err(StudioError::BadRequest("Foundry cannot be given a call as large as this one".into()));
        }
        Ok(set.into_iter().flat_map(|(name, value)| [name.to_string(), value]).collect())
    }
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

/// Where each of these steps is and the word on top of its stack, a line for each. One that the run does not have is empty.
fn listed(mut ask: impl FnMut(&str) -> Result<Vec<String>>, shown: &[(u64, u64)]) -> Result<String> {
    if shown.iter().map(|(from, to)| to.saturating_sub(*from)).fold(0, u64::saturating_add) > 2_000_000 {
        return Err(StudioError::BadRequest("Too many steps".into()));
    }
    let steps: Vec<u64> = shown.iter().flat_map(|(from, to)| *from..=*to).collect();
    let mut out = String::new();
    // Five lines are printed for each, and an answer keeps 5000.
    for some in steps.chunks(800) {
        let asked: Vec<String> = some.iter().map(|n| format!("goto {n}\nstack 1")).collect();
        let mut found: Vec<(u64, Option<String>)> = vec![];
        for line in ask(&asked.join("\n"))? {
            if let Some(at) = position(&line).filter(|at| some.get(found.len()) == Some(&at.step)) {
                found.push((at.pc, None));
            } else if let (Some((_, top @ None)), Some((_, word))) =
                (found.last_mut(), line.strip_prefix("  [").and_then(|l| l.split_once("] 0x")))
            {
                *top = Some(word.trim().into());
            }
        }
        for k in 0..some.len() {
            if let Some((pc, top)) = found.get(k) {
                out += &format!("{pc} {}", top.as_deref().unwrap_or_default());
            }
            out.push('\n');
        }
    }
    Ok(out)
}

impl Studio {
    /// `place` is where a test compiles.
    fn vars_command(&self, p: &mut Start, place: &Env) -> Result<(Command, &'static str)> {
        let root = self.project_root()?;
        let of_node = match (&p.hash, &p.call) {
            (Some(hash), _)
                if hash.len() != 66 || !hash.starts_with("0x") || !hash[2..].bytes().all(|b| b.is_ascii_hexdigit()) =>
            {
                return Err(StudioError::BadRequest("Not the hash of a transaction".into()));
            }
            (Some(hash), _) => Some(("run", vec![hash.clone()])),
            (_, Some(call)) => Some(("call", call.args()?)),
            _ => None,
        };
        let tool = if of_node.is_some() { "cast" } else { "forge" };
        let mut cmd = command(&self.resolve_tool(tool)?.0);
        cmd.current_dir(&root).envs(env_guard(&root)).envs(QUIET_GIT).env("NO_COLOR", "1");
        if let Some((verb, args)) = of_node {
            let url = self.anvil.lock().unwrap().url().ok_or(StudioError::NoNode)?;
            // On a chain that it knows, it would ask Sourcify about each contract that is not in the project.
            let alone = ["--debug", "--with-local-artifacts", "--disable-external-identification"];
            cmd.arg(verb).args((verb == "call").then_some("--trace")).args(alone).args(args);
            cmd.env("ETH_RPC_URL", url).envs(OUTPUTS_ENV);
            // It asks the compiler for other things than the app does, and would leave them in the project's folders.
            cmd.envs(self.aside("variables").env());
        } else {
            let args = self.debug_args(&mut p.test, place)?;
            let env = [p.test.opts.env(), place.clone()].concat();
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
        // A test is compiled where its debug run was, and nobody else may be at it meanwhile.
        let mut turn = (p.hash.is_none() && p.call.is_none()).then(|| self.filled.lock().unwrap_or_else(PoisonError::into_inner));
        let place = turn.as_mut().map(|t| self.for_debugger(t, &p.test.opts)).transpose()?.map(|p| p.1).unwrap_or_default();
        // Only there while Forge compiles it.
        let _replay = p.test.replay.as_ref().map(|r| self.replay_file_in_turn(r)).transpose()?;
        // A transaction was compiled as the project says, or its code is not found.
        let compiled = p.test.opts.compiled(&self.known_config());
        let (mut cmd, tool) = self.vars_command(&mut p, &place)?;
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
        let mut talk = session.talk.lock().unwrap();
        let answer = talk.ask("goto 0", None);
        if !self.vars.is_open(p.id) {
            return Err(StudioError::Cancelled);
        }
        let said = match answer {
            Ok(lines) => match lines.iter().rev().find_map(|l| position(l)) {
                Some(at) => {
                    let steps = listed(|command| self.ask_vars(p.id, &mut talk, command), &p.shown)?;
                    return Ok(json!({ "last": at.last, "compiled": compiled, "steps": steps }));
                }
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

    fn ask_vars(&self, id: u64, talk: &mut Talk, command: &str) -> Result<Vec<String>> {
        talk.ask(command, Some(PATIENCE)).map_err(|_| {
            // Stopped meanwhile, or it no longer answers.
            if !self.vars.end(id) {
                return StudioError::Cancelled;
            }
            StudioError::BadRequest("Foundry's debugger has stopped answering.".into())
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
        let mut ask = |command: &str| self.ask_vars(p.id, &mut talk, command);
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

    /// What is told to `cast` comes from the page, and must not become an option of its own.
    #[test]
    fn a_call_is_told_part_by_part() {
        let (from, to) = ("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", "0x5FbDB2315678afecb367f032d93F642f64180aa3");
        let args = |more: Value| {
            let mut call = json!({ "from": from, "to": to, "data": "0x1234", "block": 7, "value": "5" });
            call.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            serde_json::from_value::<Simulated>(call).unwrap().args().map(|a| a.join(" ").replace(from, "ME").replace(to, "IT"))
        };
        assert_eq!(args(json!({})).unwrap(), "--from ME --block 7 --value 5 --data 0x1234 -- IT");
        assert_eq!(
            args(json!({ "to": null, "gas": "9", "fees": ["3", "1"] })).unwrap(),
            "--from ME --block 7 --value 5 --gas-limit 9 --gas-price 3 --priority-gas-price 1 --create 0x1234"
        );
        let (slot, v) = (format!("0x{}", "0".repeat(64)), format!("0x{}", "1".repeat(64)));
        let it = json!({ "address": to, "balance": "1", "nonce": "2", "code": "0x", "storage": [[slot, v]] });
        assert_eq!(
            args(json!({ "accounts": [it, { "address": from, "balance": "4" }] })).unwrap(),
            format!("--from ME --block 7 --value 5 --override-balance IT:1 --override-nonce IT:2 --override-code IT:0x --override-state-diff IT:{slot}:{v} --override-balance ME:4 --data 0x1234 -- IT")
        );
        for wrong in [
            json!({ "from": "--help" }),
            json!({ "from": "0x12" }),
            json!({ "to": "-h" }),
            json!({ "to": format!("{to}00") }),
            json!({ "data": "0x123" }),
            json!({ "data": "--json" }),
            json!({ "data": "1234" }),
            json!({ "value": "" }),
            json!({ "value": "-1" }),
            json!({ "value": "0x5" }),
            json!({ "gas": "1 2" }),
            json!({ "fees": ["1", "x"] }),
            json!({ "accounts": [{ "address": "x" }] }),
            json!({ "accounts": [{ "address": to, "code": "0x1" }] }),
            json!({ "accounts": [{ "address": to, "storage": [["0x0", v]] }] }),
            json!({ "accounts": [{ "address": to, "nonce": "1:2" }] }),
            // Longer than Linux takes as one argument, and as all of them.
            json!({ "data": format!("0x{}", "00".repeat(1 << 16)) }),
            json!({ "accounts": vec![json!({ "address": to, "code": format!("0x{}", "00".repeat(60_000)) }); 14] }),
        ] {
            assert!(args(wrong.clone()).is_err(), "{}", cut(&wrong.to_string(), 200));
        }
    }

    #[test]
    fn steps_are_listed_with_what_is_on_top_of_their_stack() {
        let mut asked = vec![];
        let said = [
            "src/A.sol:5  (step 0/3, pc 0, PUSH1, gas 9)",
            "    5 | contract A {",
            "Stack: empty",
            "src/A.sol:6 in f  (step 1/3, pc 2, ADD, gas 8)",
            "    6 | // x  (step 9/9, pc 9, ADD, gas 9)",
            "Stack: 2 words, top first",
            "  [1] 0x40",
            "  ... 1 more below",
            "no source for this step in 0x5f  (step 3/3, pc 7, STOP, gas 1)",
            "Stack: 1 words, top first",
            "  [0] 0x1",
            "Invalid step 4; max step is 3",
            "Stack: 1 words, top first",
            "  [0] 0x1",
        ];
        let ask = |command: &str| {
            asked.push(command.to_string());
            Ok(said.map(String::from).to_vec())
        };
        assert_eq!(listed(ask, &[(0, 1), (3, 4)]).unwrap(), "0 \n2 40\n7 1\n\n");
        assert_eq!(asked, ["goto 0\nstack 1\ngoto 1\nstack 1\ngoto 3\nstack 1\ngoto 4\nstack 1"]);
        assert_eq!(listed(|_| panic!(), &[]).unwrap(), "");
        assert!(listed(|_| panic!(), &[(0, u64::MAX), (0, 9)]).is_err());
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
