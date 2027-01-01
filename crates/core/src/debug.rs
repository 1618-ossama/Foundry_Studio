//! Opcode-level traces of a Forge test, read from what `forge test --debug --dump` writes, and the
//! end of a transaction's trace that is too long to show whole.

use crate::artifacts::Output;
use crate::aside::Inputs;
use crate::forge::{Env, TestOpts};
use crate::{rpc, Result, Studio, StudioError};
use serde::de::{DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::fs;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

/// Forge writes about 700 bytes a step, and more with memory in use. This stops a runaway test
/// from filling the disk; it is around 1.5 million steps.
const MAX_DUMP: u64 = 1 << 30;
/// The same for a run that nobody has asked for yet: around 50,000 steps.
const MAX_EARLY: u64 = 32 << 20;
/// What the UI is given, in bytes of JSON: the same as for transactions.
const WITH_MEMORY: usize = 24 << 20;
const WITHOUT_MEMORY: usize = 48 << 20;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Debug {
    #[serde(flatten)]
    pub(crate) opts: TestOpts,
    /// Which of the outermost calls to show; the last one, which is where a test fails, if absent.
    phase: Option<usize>,
    /// Set for symbolic tests: the counterexample this solver finds is what runs.
    solver: Option<String>,
    invariant_symbolic_depth: Option<u32>,
    /// A test that exists only while it is debugged.
    pub(crate) replay: Option<crate::campaign::Replay>,
    /// What the page has of the project's contracts.
    #[serde(default)]
    have: crate::artifacts::Have,
    /// Nobody has asked for it yet: it is kept until somebody does. It does not wait for its turn, and is refused if it
    /// would use a node.
    #[serde(default)]
    early: bool,
}

/// A run that was recorded before anybody asked for it.
pub struct Early {
    /// The project, and what was asked for.
    of: String,
    /// The answer, as text: taken apart it would need many times as much memory.
    answer: String,
    place: Output,
    inputs: Inputs,
}

/// One call. Those at depth 1 are setUp, the calls of an invariant sequence, and the test.
#[derive(Deserialize, Default, Clone)]
#[serde(default)]
struct Call {
    depth: u64,
    entry_step: usize,
    /// Exclusive.
    exit_step: usize,
    from: String,
    to: String,
    value: String,
    input: String,
    gas_limit: u64,
    gas_used: u64,
    output: String,
    success: bool,
}

#[derive(Deserialize)]
struct Artifacts {
    calls: Vec<Call>,
}

#[derive(Deserialize)]
struct RawStep {
    pc: u64,
    op: String,
    gas: u64,
    #[serde(alias = "gasCost")]
    gas_cost: u64,
    /// Since Glamsterdam: what the step pays for new state or gets back for it, and what the transaction has apart for that.
    #[serde(alias = "stateGasCost")]
    state_gas_cost: Option<i64>,
    #[serde(alias = "stateGasReservoir")]
    state_gas_reservoir: Option<u64>,
    depth: u64,
    stack: Vec<String>,
    memory: Option<String>,
    error: Option<String>,
}

/// Gas left before a step, in its frame and apart for new state.
fn left(step: &Value) -> i64 {
    ["gas", "stateGasReservoir"].iter().filter_map(|key| step[key].as_i64()).sum()
}

/// What a frame has left while the one it called runs. What a call hands on is in its cost; of a creation, only Forge has it there.
fn kept(step: &Value) -> i64 {
    let number = |key: &str| step[key].as_i64().unwrap_or(0);
    let (rest, entered) = (number("gas") - number("gasCost"), number("entered"));
    let creates = step["op"].as_str().is_some_and(|op| op.starts_with("CREATE"));
    // A creation hands on all but a 64th of what is left when its account is paid for.
    if creates && rest >= entered {
        entered / 63
    } else {
        rest.max(0)
    }
}

/// The end of a trace, within a budget, and the calls that led there.
struct Tail {
    steps: VecDeque<(Value, usize)>,
    /// The calls that entered the frames still open where `steps` begins, with their places in the trace.
    open: Vec<(Value, usize, usize)>,
    /// Gas the outermost frame started with.
    entry_gas: i64,
    bytes: usize,
    memory: Option<Vec<String>>,
    memory_bytes: usize,
    budget: (usize, usize),
    /// Steps no longer in `steps`, those kept in `open` included.
    dropped: usize,
}

impl Tail {
    fn new(with_memory: usize, without: usize) -> Self {
        Self {
            steps: VecDeque::new(),
            open: vec![],
            entry_gas: 0,
            bytes: 0,
            memory: Some(vec![]),
            memory_bytes: 0,
            budget: (with_memory, without),
            dropped: 0,
        }
    }

    fn push(&mut self, s: RawStep) {
        let size = 90 + s.op.len() + s.stack.iter().map(|w| w.len() + 3).sum::<usize>();
        // A REVERT that did what it says is not an error of the opcode.
        let error = s.error.filter(|e| !(s.op == "REVERT" && e == "Revert"));
        let mut step = json!({ "pc": s.pc, "op": s.op, "gas": s.gas, "gasCost": s.gas_cost, "depth": s.depth, "stack": s.stack, "error": error });
        for (key, value) in
            [("stateGasCost", s.state_gas_cost.map(Value::from)), ("stateGasReservoir", s.state_gas_reservoir.map(Value::from))]
        {
            if let Some(value) = value.filter(|v| *v != 0) {
                step[key] = value;
            }
        }
        if self.steps.is_empty() && self.dropped == 0 {
            self.entry_gas = left(&step);
        }
        self.steps.push_back((step, size));
        self.bytes += size;
        if let Some(all) = &mut self.memory {
            let memory = s.memory.unwrap_or_default();
            self.memory_bytes += memory.len();
            all.push(memory);
            // Memory goes before any step does, so the calls in `open` never have it.
            if self.memory_bytes + self.bytes > self.budget.0 {
                self.memory = None;
            }
        }
        while self.bytes > self.budget.1 && self.steps.len() > 1 {
            self.drop_first();
        }
    }

    fn drop_first(&mut self) {
        let Some((mut step, size)) = self.steps.pop_front() else { return };
        let Some((next, _)) = self.steps.front() else { return };
        let depth = next["depth"].as_u64();
        // A call has returned once execution is no deeper than the step that made it.
        while self.open.last().is_some_and(|(call, ..)| call["depth"].as_u64() >= depth) {
            self.bytes -= self.open.pop().map_or(0, |(_, size, _)| size);
        }
        if step["depth"].as_u64() < depth {
            step["entered"] = next["gas"].clone();
            if let Some(apart) = next.get("stateGasReservoir") {
                step["apart"] = apart.clone();
            }
            self.open.push((step, size, self.dropped));
        } else {
            self.bytes -= size;
        }
        self.dropped += 1;
    }

    /// The steps, whether they carry memory, and how many are missing among them.
    ///
    /// A step with steps missing before it says how many (`gap`), and each step up to the first of the
    /// end says what gas had been used before it (`usedBefore`): the steps shown no longer add up to it.
    /// Forge loses count of a call's cost in a frame that has paid for new state, which is then too little here as well.
    fn finish(self) -> (Vec<Value>, bool, usize) {
        let skipped = self.dropped - self.open.len();
        let mut steps = Vec::with_capacity(self.open.len() + self.steps.len());
        let has_memory = self.memory.is_some();
        if self.dropped > 0 {
            // What the frames further out have left.
            let (mut waiting, mut at) = (0, 0);
            let mut place = |step: &mut Value, index: usize| {
                step["usedBefore"] = json!(self.entry_gas - left(step) - waiting);
                if index > at {
                    step["gap"] = json!(index - at);
                }
                at = index + 1;
                if step.get("entered").is_some() {
                    step["kept"] = json!(kept(step));
                    waiting += kept(step);
                }
            };
            for (mut call, _, index) in self.open {
                place(&mut call, index);
                steps.push(call);
            }
            let first = steps.len();
            steps.extend(self.steps.into_iter().map(|(s, _)| s));
            if let Some(step) = steps.get_mut(first) {
                place(step, self.dropped);
            }
        } else {
            steps.extend(self.steps.into_iter().map(|(s, _)| s));
        }
        for (step, memory) in steps.iter_mut().zip(self.memory.unwrap_or_default()) {
            step["memory"] = json!([memory]);
        }
        (steps, has_memory, skipped)
    }
}

/// A list of steps, of which only the end is held.
impl<'de> Deserialize<'de> for Tail {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct All;
        impl<'de> Visitor<'de> for All {
            type Value = Tail;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a list of steps")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Tail, A::Error> {
                // The node was asked for steps without memory.
                let mut tail = Tail { memory: None, ..Tail::new(WITH_MEMORY, WITHOUT_MEMORY) };
                while let Some(step) = seq.next_element()? {
                    tail.push(step);
                }
                Ok(tail)
            }
        }
        d.deserialize_seq(All)
    }
}

/// A node's answer to `debug_traceTransaction` or `debug_traceCall`.
#[derive(Deserialize)]
struct Answer {
    result: Option<Traced>,
    error: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Traced {
    gas: u64,
    failed: bool,
    return_value: String,
    struct_logs: Tail,
}

impl Traced {
    fn shown(self) -> Value {
        let (steps, memory, skipped) = self.struct_logs.finish();
        json!({
            "gas": self.gas, "failed": self.failed, "returnValue": self.return_value, "structLogs": steps,
            "memory": memory, "truncated": false, "skipped": skipped,
        })
    }
}

#[derive(Deserialize)]
pub struct End {
    method: String,
    params: Vec<Value>,
    options: Value,
}

struct Dump {
    phases: Vec<Call>,
    phase: usize,
    tail: Tail,
}

/// Reads trace.json without holding it in memory: it can be hundreds of megabytes.
struct ReadDump {
    phase: Option<usize>,
}

impl<'de> Visitor<'de> for ReadDump {
    type Value = Dump;
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("a trace written by forge")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> std::result::Result<Dump, A::Error> {
        let mut dump: Option<Dump> = None;
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "artifacts" => {
                    let phases: Vec<Call> = map.next_value::<Artifacts>()?.calls.into_iter().filter(|c| c.depth == 1).collect();
                    let last = phases.len().saturating_sub(1);
                    dump = Some(Dump {
                        phase: self.phase.unwrap_or(last).min(last),
                        phases,
                        tail: Tail::new(WITH_MEMORY, WITHOUT_MEMORY),
                    });
                }
                "steps" => {
                    let d = dump.as_mut().ok_or_else(|| serde::de::Error::custom("the steps come before the calls"))?;
                    map.next_value_seed(Steps(d))?;
                }
                _ => {
                    map.next_value::<IgnoredAny>()?;
                }
            }
        }
        dump.ok_or_else(|| serde::de::Error::missing_field("artifacts"))
    }
}

struct Steps<'a>(&'a mut Dump);

impl<'de> DeserializeSeed<'de> for Steps<'_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> std::result::Result<(), D::Error> {
        d.deserialize_seq(self)
    }
}

impl<'de> Visitor<'de> for Steps<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("a list of steps")
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<(), A::Error> {
        let range = self.0.phases.get(self.0.phase).map_or(0..0, |c| c.entry_step..c.exit_step);
        for i in 0.. {
            if range.contains(&i) {
                let Some(step) = seq.next_element::<RawStep>()? else { break };
                self.0.tail.push(step);
            } else if seq.next_element::<IgnoredAny>()?.is_none() {
                break;
            }
        }
        Ok(())
    }
}

/// Removes the directory however the call ends.
pub(crate) struct TempDir(pub PathBuf);
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(crate) const PREFIX: &str = "scratch-";

impl Studio {
    /// A name for a temporary directory, in the data directory rather than /tmp, which is often in RAM.
    pub(crate) fn scratch_dir(&self) -> TempDir {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        // An app that was killed could not clean up after itself.
        for e in fs::read_dir(&self.cfg.data_dir).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let owner = name.strip_prefix(PREFIX).and_then(|n| n.split('-').next()?.parse::<u32>().ok());
            if owner.is_some_and(|pid| !Path::new(&format!("/proc/{pid}")).exists()) {
                let _ = fs::remove_dir_all(e.path());
            }
        }
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        TempDir(self.cfg.data_dir.join(format!("{PREFIX}{}-{n}", std::process::id())))
    }

    /// The end of the trace of a transaction or a simulated call, without memory: the node is asked for all
    /// of it, and only what is shown is held here.
    pub(crate) fn trace_end(&self, p: End) -> Result<Value> {
        let method = p.method.as_str();
        if !matches!(method, "debug_traceTransaction" | "debug_traceCall") {
            return Err(StudioError::BadRequest(format!("`{method}` traces nothing")));
        }
        let url = self.anvil.lock().unwrap().url().ok_or(StudioError::NoNode)?;
        let mut options = p.options;
        options["enableMemory"] = json!(false);
        options["disableStorage"] = json!(true);
        let params = json!([p.params, vec![options]].concat());
        let mut body = BufReader::with_capacity(1 << 20, rpc::answer(&url, method, params, Duration::from_secs(90))?);
        let answer: Answer = match serde_json::from_reader(&mut body) {
            Ok(a) => a,
            Err(_) if body.get_ref().limit() == 0 => return Err(rpc::too_large(method)),
            Err(e) => return Err(e.into()),
        };
        if let Some(e) = answer.error.filter(|e| !e.is_null()) {
            return Err(rpc::node_error(&e));
        }
        let trace = answer.result.ok_or_else(|| StudioError::BadRequest("The node returned no trace".into()))?;
        Ok(trace.shown())
    }

    /// What `forge test --debug` needs beyond the options of any test run. Names a test if none is. `place` says where
    /// it compiles.
    pub(crate) fn debug_args(&self, p: &mut Debug, place: &Env) -> Result<Vec<String>> {
        if p.opts.match_test.is_none() {
            // setUp failed, so there is no test to name; forge needs exactly one, and any will do.
            p.opts.match_test = Some(self.first_test(&p.opts, place)?);
        }
        let mut args = vec![];
        if let Some(solver) = &p.solver {
            args.extend(self.solver_args(solver)?);
            args.extend(p.invariant_symbolic_depth.map(|n| format!("--symbolic-invariant-depth={n}")));
        }
        Ok(args)
    }

    /// Runs one test again with every step recorded, unless just that has been done already.
    pub(crate) fn forge_debug(&self, asked: Value) -> Result<Value> {
        let mut p: Debug = crate::args(asked.clone())?;
        let mut of = asked;
        if let Some(o) = of.as_object_mut() {
            o.remove("have");
            o.remove("early");
        }
        // Another project may be open by the time that an early run is over, and have a test of the same name.
        let of = format!("{} {of}", self.project_root()?.display());
        let config = self.known_config();
        let free = || p.opts.env().iter().all(|(k, _)| *k != "FOUNDRY_ETH_RPC_URL") && config["eth_rpc_url"].is_null();
        let mut turn = match self.filled.try_lock() {
            Ok(turn) if p.early && free() => turn,
            _ if p.early => return Err(StudioError::Cancelled),
            Ok(turn) => turn,
            Err(_) => self.debug_turn(),
        };
        if let Some(e) = self.early.lock().unwrap().as_ref().filter(|e| e.of == of && e.inputs.are_unchanged()) {
            let mut answer: Value = serde_json::from_str(&e.answer)?;
            answer["artifacts"] = self.artifacts(&e.place)?.shown(&p.have);
            return Ok(if p.early { Value::Null } else { answer });
        }
        // The same inputs have to come again when the variables are read, in a second run.
        if p.opts.fuzz_seed.as_ref().is_none_or(|s| s.is_empty()) && config["fuzz"]["seed"].is_null() {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(1, |d| d.as_nanos());
            p.opts.fuzz_seed = Some(format!("{now:#x}"));
        }
        let (place, mut env) = self.for_debugger(&mut turn, &p.opts)?;
        if p.early {
            env.push(("STUDIO_EARLY", "1".into())); // by which the page knows it
        }
        // Only now, as it is no part of the project's build.
        let replay = p.replay.as_ref().map(|r| self.replay_file(r)).transpose()?;
        let dir = self.scratch_dir();
        let more = self.debug_args(&mut p, &env)?;
        let mut args: Vec<String> = ["test", "--debug", "--dump"].map(String::from).into();
        args.push(dir.0.to_string_lossy().into_owned());
        args.extend(more);
        let o = self.forge_test_run(args, &p.opts, &env, Some(if p.early { MAX_EARLY } else { MAX_DUMP }))?;
        let file = fs::File::open(dir.0.join("trace.json"));
        let whole = o.code == 0;
        let Ok(file) = file else { return Err(o.failure("forge test --debug")) };
        let too_long =
            || StudioError::BadRequest("This test runs too many steps to record. Try fewer iterations or smaller inputs.".into());
        if !whole {
            let full = file.metadata().is_ok_and(|m| m.len() >= MAX_DUMP);
            return Err(if full { too_long() } else { o.failure("forge test --debug") });
        }
        let mut json = serde_json::Deserializer::from_reader(BufReader::with_capacity(1 << 20, file));
        let dump = json.deserialize_map(ReadDump { phase: p.phase }).map_err(|e| {
            StudioError::BadRequest(format!("This version of Forge writes traces in a form the app cannot read ({e})"))
        })?;
        let Some(call) = dump.phases.get(dump.phase).cloned() else {
            return Err(StudioError::BadRequest("No test ran: the test contract could not be deployed".into()));
        };
        let (steps, memory, skipped) = dump.tail.finish();
        let phases: Vec<Value> =
            dump.phases.iter().map(|c| json!({ "to": c.to, "input": c.input, "failed": !c.success })).collect();
        let mut answer = json!({
            "first": call.entry_step, "fuzzSeed": p.opts.fuzz_seed, "compiled": p.opts.compiled(&config), "rules": p.opts.rules(&config),
            "phases": phases, "phase": dump.phase, "contracts": contracts(&dir.0),
            "from": call.from, "to": call.to, "input": call.input, "value": call.value, "gasLimit": call.gas_limit,
            "trace": {
                "gas": call.gas_used, "failed": !call.success, "returnValue": call.output, "structLogs": steps,
                "memory": memory, "truncated": false, "skipped": skipped,
            },
        });
        if p.early {
            let inputs = Inputs::of(&self.project_root()?, &place);
            *self.early.lock().unwrap() = Some(Early { of, answer: answer.to_string(), place, inputs });
            return Ok(Value::Null);
        }
        // As they were compiled for this run, but for what was only written for it: that has no source any more.
        drop(replay);
        answer["artifacts"] = self.artifacts(&place)?.shown(&p.have);
        Ok(answer)
    }
}

/// `path:Name` of every contract forge could identify, by address.
fn contracts(dir: &Path) -> Value {
    let read = |p: PathBuf| serde_json::from_slice::<Value>(&fs::read(p).ok()?).ok();
    let list = read(dir.join("contracts.json")).unwrap_or_default();
    let named = list["contracts"].as_array().into_iter().flatten().filter_map(|c| {
        let combined = read(dir.join(c["debug_dir"].as_str()?).join("combined.json"))?;
        let name = combined["contracts"].as_object()?.keys().next()?.clone();
        Some((c["address"].as_str()?.to_lowercase(), json!(name)))
    });
    Value::Object(named.collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(i: u64, depth: u64, memory: usize) -> RawStep {
        RawStep {
            pc: i,
            op: "ADD".into(),
            gas: 9,
            gas_cost: 3,
            state_gas_cost: None,
            state_gas_reservoir: None,
            depth,
            stack: vec!["0x1".into()],
            memory: Some("ab".repeat(memory)),
            error: None,
        }
    }

    /// Builds a trace whose gas adds up, as an EVM would record it.
    #[derive(Default)]
    struct Script {
        steps: Vec<RawStep>,
        /// Gas left in each open frame.
        left: Vec<u64>,
        /// Gas apart for new state, and all that was used before each step.
        apart: u64,
        used: Vec<i64>,
    }

    impl Script {
        fn op(&mut self, op: &str, cost: u64) {
            let (pc, depth, gas) = (self.steps.len() as u64, self.left.len() as u64, *self.left.last().unwrap());
            *self.left.last_mut().unwrap() -= cost;
            let mut s = step(pc, depth, 0);
            (s.op, s.gas, s.gas_cost) = (op.into(), gas, cost);
            s.state_gas_reservoir = Some(self.apart);
            self.used.push((1 << 40) + APART - (self.left.iter().sum::<u64>() + cost + self.apart) as i64);
            self.steps.push(s);
        }
        /// A write to a new slot, or with `back` the undoing of one.
        fn store(&mut self, back: bool) {
            self.op("SSTORE", 100);
            self.steps.last_mut().unwrap().state_gas_cost = Some(if back { -97_920 } else { 97_920 });
            if back {
                self.apart += 97_920;
                return;
            }
            let from_gas = 97_920u64.saturating_sub(self.apart);
            self.apart = self.apart.saturating_sub(97_920);
            *self.left.last_mut().unwrap() -= from_gas;
        }
        /// A creation as nodes record it: its cost does not include what it hands on.
        fn create(&mut self, inside: impl FnOnce(&mut Self)) {
            self.op("CREATE", 32_000);
            let rest = self.left.last_mut().unwrap();
            let entry = *rest - *rest / 64;
            *rest -= entry;
            self.left.push(entry);
            inside(self);
            self.op("RETURN", 0);
            let unspent = self.left.pop().unwrap();
            *self.left.last_mut().unwrap() += unspent;
        }
        fn work(&mut self, n: usize) {
            (0..n).for_each(|_| self.op("ADD", 3));
        }
        /// A call that runs `inside` in a frame of its own.
        fn call(&mut self, op: &str, inside: impl FnOnce(&mut Self)) {
            let entry = self.left.last().unwrap() / 2;
            self.op(op, entry + 100);
            self.left.push(entry);
            inside(self);
            self.op("RETURN", 0);
            let unspent = self.left.pop().unwrap();
            *self.left.last_mut().unwrap() += unspent;
        }
    }

    const APART: i64 = 150_000;
    /// What is left of `script` after trimming it, checked against the whole.
    fn trimmed(script: impl FnOnce(&mut Script), budget: usize) -> (Vec<Value>, usize) {
        let mut s = Script { left: vec![1 << 40], apart: APART as u64, ..Script::default() };
        script(&mut s);
        let (total, used) = (s.steps.len(), std::mem::take(&mut s.used));
        let mut t = Tail::new(budget, budget);
        s.steps.into_iter().for_each(|s| t.push(s));
        let (steps, memory, skipped) = t.finish();
        assert!(!memory);
        assert_eq!(steps.len() + skipped, total);
        assert_eq!(steps.last().unwrap()["pc"], total - 1);
        let mut next = 0;
        for (i, step) in steps.iter().enumerate() {
            let pc = step["pc"].as_u64().unwrap() as usize;
            // The gaps are where steps are missing, and as long as what is missing.
            assert_eq!(step["gap"].as_u64().unwrap_or(0) as usize, pc - next, "gap before step {i}");
            next = pc + 1;
            if let Some(before) = step["usedBefore"].as_i64() {
                assert!((before - used[pc]).abs() <= 1, "gas used before step {i}: {before}, and not {}", used[pc]);
            }
        }
        (steps, skipped)
    }

    /// The opcodes and depths of the calls kept in front of the end.
    fn calls(steps: &[Value]) -> Vec<(&str, u64)> {
        steps
            .iter()
            .filter(|s| s.get("entered").is_some())
            .map(|s| (s["op"].as_str().unwrap(), s["depth"].as_u64().unwrap()))
            .collect()
    }

    #[test]
    fn a_long_trace_keeps_its_end() {
        // Calls that all returned leave nothing but the end.
        let (steps, skipped) = trimmed(|s| (0..100).for_each(|_| s.call("CALL", |s| s.work(6))), 10_000);
        assert!(skipped > 0 && steps.len() > 50);
        assert!(calls(&steps).iter().all(|(_, depth)| *depth == 1));

        // A long call that has not returned where the end begins: the call that entered it is kept.
        let (steps, skipped) = trimmed(
            |s| {
                s.work(5);
                s.call("CALL", |s| s.work(1000));
                s.work(2);
            },
            10_000,
        );
        assert_eq!(calls(&steps), [("CALL", 1)]);
        assert!(skipped > 800);
        assert_eq!(
            (steps[0]["op"].as_str(), steps[0]["gap"].as_u64(), steps[1]["depth"].as_u64()),
            (Some("CALL"), Some(5), Some(2))
        );

        // Nested, through a creation and a delegated call, after calls that returned earlier.
        let (steps, _) = trimmed(
            |s| {
                s.call("STATICCALL", |s| s.work(10));
                s.call("CALL", |s| {
                    s.work(3);
                    s.call("CALL", |s| s.work(10));
                    s.call("CREATE", |s| {
                        s.work(4);
                        s.call("DELEGATECALL", |s| s.work(1000));
                    });
                });
                s.work(1);
            },
            10_000,
        );
        assert_eq!(calls(&steps), [("CALL", 1), ("CREATE", 2), ("DELEGATECALL", 3)]);
        assert_eq!(steps[3]["depth"], 4);
        // The four frames close one by one in the end that is kept.
        assert_eq!(steps.last().unwrap()["depth"], 1);

        // Gas for new state, first from what is apart and then from the frame's own, and some of it back.
        let (steps, _) = trimmed(
            |s| {
                s.store(false);
                s.create(|s| {
                    s.store(false);
                    s.store(true);
                    s.call("CALL", |s| {
                        s.store(false);
                        s.work(1000);
                        s.store(true);
                    });
                });
            },
            10_000,
        );
        assert_eq!(calls(&steps), [("CREATE", 1), ("CALL", 2)]);
        assert_eq!(steps[0]["kept"], (((1u64 << 40) - 100 - 32_000) / 64));
        assert_eq!((&steps[0]["stateGasReservoir"], &steps[0]["apart"]), (&json!(APART - 97_920), &json!(APART - 97_920)));
        assert!(steps.iter().any(|s| s["stateGasCost"] == -97_920));

        // A call that returned before the end is not kept, however deep it went.
        let (steps, _) = trimmed(
            |s| {
                s.call("CALL", |s| s.call("CALL", |s| s.work(500)));
                s.work(10);
                s.call("CALL", |s| s.work(1000));
            },
            10_000,
        );
        assert_eq!(calls(&steps), [("CALL", 1)]);
        assert_eq!(steps[0]["pc"], 514);
    }

    #[test]
    fn a_node_answer_is_read_to_its_end() {
        let answer = r#"{"jsonrpc":"2.0","id":1,"result":{"gas":21009,"failed":true,"returnValue":"0x","structLogs":[
            {"pc":0,"op":"REVERT","gas":9,"gasCost":0,"stateGasCost":-5,"depth":1,"stack":["0x0","0x0"],"error":"Some(Revert)"}]}}"#;
        let shown = serde_json::from_str::<Answer>(answer).unwrap().result.unwrap().shown();
        assert_eq!((shown["failed"].as_bool(), shown["skipped"].as_u64()), (Some(true), Some(0)));
        assert_eq!((&shown["structLogs"][0]["gasCost"], &shown["structLogs"][0]["stateGasCost"]), (&json!(0), &json!(-5)));
        // It was asked for without memory, which is not the same as memory that is empty.
        assert_eq!((&shown["memory"], shown["structLogs"][0].get("memory")), (&json!(false), None));
    }

    #[test]
    fn memory_goes_before_steps_do() {
        let run = |memory| {
            let mut t = Tail::new(10_000, 20_000);
            (0..50).for_each(|i| t.push(step(i, 1, memory)));
            t.finish()
        };
        let (steps, memory, skipped) = run(8);
        assert_eq!((steps.len(), memory, skipped), (50, true, 0));
        assert_eq!(steps[7]["memory"], json!(["ab".repeat(8)]));
        let (steps, memory, skipped) = run(500);
        assert_eq!((steps.len(), memory, skipped), (50, false, 0));
        assert!(steps[0].get("memory").is_none());
    }
}
