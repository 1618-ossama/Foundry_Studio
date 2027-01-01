//! Runs Echidna and reads what it reports.
//!
//! Its JSON output calls every test `name` and leaves out senders and delays, so the names and sequences are
//! read from the text summary, and the exact arguments and senders from the sequences it saves to its corpus.

use crate::fuzzers::{abi_types, signature, Built, Fuzzed, Mode, Progress, Reporter, Run, Status, Step, Tested, PREFIXES};
use crate::process::{strip_ansi, Gently, Output};
use crate::{Result, Studio, StudioError};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Its own time limit does not stop the shrinking of what was found, and interrupted after that limit it dies
/// without a report. So it is this app that ends a run, by interrupting it: at the time limit, or, while it is
/// shrinking, when that is done, but no later than this long after. It is killed if it has not reported after
/// as long again. Its own limit is set beyond all that.
const RESERVE: Duration = Duration::from_secs(10);
/// It would ask a node about contracts, or fail on an empty one.
const UNSET: [&str; 3] = ["ECHIDNA_RPC_URL", "ECHIDNA_RPC_BLOCK", "ETHERSCAN_API_KEY"];

/// What the build says about the contract that is run.
struct Contract {
    /// Signatures, with whether it takes nothing and returns a bool.
    functions: Vec<(String, bool)>,
}

impl Studio {
    pub(crate) fn echidna(&self, run: &Run, built: &Built) -> Result<Fuzzed> {
        let bin = self.fuzzer("echidna")?;
        let contract = prepare_build(built, &run.source, &run.contract)?;
        let groups = groups(run, &contract)?;

        let work = built.dir.0.join("echidna");
        let corpus = work.join("corpus");
        fs::create_dir_all(corpus.join("coverage"))?;
        let kept = || Ok::<_, StudioError>(self.corpus_dir("echidna", &run.contract)?.join("coverage"));
        if run.corpus {
            copy_entries(&kept()?, &corpus.join("coverage"))?;
        }

        let path = self.fuzzer_path()?;
        let env = [("PATH", path), ("LC_ALL", "C.UTF-8".to_string())];
        let seconds = (run.seconds / groups.len() as u32).max(1);
        let backstop = u64::from(seconds) + 3 * RESERVE.as_secs();
        let target = format!("{}:{}", built.root.join(&run.source).display(), run.contract);
        let args: Vec<String> =
            [&*built.root.to_string_lossy(), "--contract", &target, "--config", "config.yaml"].map(String::from).into();

        let start = Instant::now();
        let mut out = Fuzzed::default();
        let mut lcov = Lcov::default();
        for (i, group) in groups.iter().enumerate() {
            if out.stopped {
                out.tests.extend(group.tests.iter().map(|t| unjudged(t)));
                continue;
            }
            // What an earlier run or session saved is replayed, but must not be taken for what this run found.
            let reproducers = corpus.join("reproducers");
            copy_entries(&reproducers, &corpus.join("coverage"))?;
            let _ = fs::remove_dir_all(&reproducers);
            fs::write(work.join("config.yaml"), config(run, &group.prefix, &group.excluded, backstop, &built.crytic))?;

            let failed = out.tests.iter().filter(|t| t.status == Status::Failed).count() as u64;
            let reporter = Reporter::default();
            let watch = Mutex::new(Watch { calls: 0, shrinking: None, before: (out.calls, failed), start });
            let line = |line: &str| {
                if let Some(p) = watch.lock().unwrap().read(line) {
                    reporter.report(self, &p);
                }
            };
            let limit = Instant::now() + Duration::from_secs(seconds.into());
            // Until it has said that it is shrinking nothing, it gets the reserve.
            let until = || if watch.lock().unwrap().shrinking == Some(false) { limit } else { limit + RESERVE };
            let gently = Gently { until: &until, line: &line, interrupted: &AtomicBool::new(false), unset: &UNSET };
            let (o, cancelled) = self.run_job(&bin, "echidna", &args, &env, Some(&work), true, Some(gently))?;
            out.stopped = cancelled;
            let text = strip_ansi(&o.stdout);
            let Some(summary) = summary(&text, &group.tests, run.mode)? else {
                if !cancelled {
                    return Err(explain(&o));
                }
                if i == 0 {
                    return Err(StudioError::Cancelled);
                }
                out.tests.extend(group.tests.iter().map(|t| unjudged(t)));
                continue;
            };
            let found = reproducers_in(&reproducers)?;
            for t in summary.tests {
                out.tests.push(tested(t, &found, run.mode)?);
            }
            out.calls += summary.calls.max(watch.lock().unwrap().calls);
            out.coverage = out.coverage.max(Some(summary.coverage));
            out.corpus = Some(summary.corpus);
            for e in fs::read_dir(work.join("cov")).into_iter().flatten().flatten() {
                if e.path().extension().is_some_and(|x| x == "lcov") {
                    lcov.add(&fs::read_to_string(e.path())?, &built.root);
                }
            }
            let _ = fs::remove_dir_all(work.join("cov"));
        }
        out.seconds = start.elapsed().as_secs_f64();
        out.lcov = lcov.text();
        if run.corpus {
            let to = kept()?;
            fs::create_dir_all(&to)?;
            copy_entries(&corpus.join("coverage"), &to)?;
            copy_entries(&corpus.join("reproducers"), &to)?;
        }
        Ok(out)
    }
}

fn refuse<T>(message: String) -> Result<T> {
    Err(StudioError::BadRequest(message))
}

/// The functions of the contract. Takes out of the build what Echidna would choke on: it refuses everything
/// if any contract there has an unlinked library, whether that one is run or not.
fn prepare_build(built: &Built, source: &str, name: &str) -> Result<Contract> {
    let abi = built.contract(name, source)?;
    let unlinked = |c: &Value| {
        ["bytecode", "deployedBytecode"].iter().any(|k| c["evm"][k]["object"].as_str().is_some_and(|o| o.contains("__$")))
    };
    for file in fs::read_dir(built.dir.0.join("build-info"))?.flatten() {
        let mut build: Value = serde_json::from_slice(&fs::read(file.path())?)?;
        let mut changed = false;
        for contracts in build["output"]["contracts"].as_object_mut().into_iter().flat_map(|s| s.values_mut()) {
            let Some(contracts) = contracts.as_object_mut() else { continue };
            // Namesakes in other files are gone by now.
            if contracts.get(name).is_some_and(unlinked) {
                return refuse(format!(
                    "{name} uses a library that is not linked, which Echidna cannot deploy. Give the library an \
                     address under `libraries` in foundry.toml, or make its functions internal."
                ));
            }
            let before = contracts.len();
            contracts.retain(|_, c| !unlinked(c));
            changed |= contracts.len() != before;
        }
        if changed {
            fs::write(file.path(), serde_json::to_vec(&build)?)?;
        }
    }
    let functions = abi
        .iter()
        .filter(|f| f["type"] == "function")
        .map(|f| {
            let returns_bool = f["inputs"].as_array().is_some_and(Vec::is_empty) && abi_types(&f["outputs"]) == "bool";
            (signature(f), returns_bool)
        })
        .collect();
    Ok(Contract { functions })
}

/// One run of Echidna.
struct Group {
    prefix: String,
    /// The tests it reports, as it names them.
    tests: Vec<String>,
    /// Functions it must not call, as `Contract.signature`.
    excluded: Vec<String>,
}

/// Echidna knows one prefix at a time, so each that the contract uses gets a run of its own.
fn groups(run: &Run, contract: &Contract) -> Result<Vec<Group>> {
    if run.mode == Mode::Assertion {
        let property = |f: &&(String, bool)| f.1 && PREFIXES.iter().any(|p| f.0.starts_with(p));
        let (excluded, tests): (Vec<_>, Vec<_>) = contract.functions.iter().partition(property);
        if tests.is_empty() {
            return refuse(format!("{} has no function to call", run.contract));
        }
        // Whatever has the prefix is left out, also what is no property. So it is one that nothing has.
        let prefix = "no_function_starts_like_this_".into();
        let tests = tests.iter().map(|f| f.0.clone()).collect();
        let excluded = excluded.iter().map(|f| format!("{}.{}", run.contract, f.0)).collect();
        return Ok(vec![Group { prefix, tests, excluded }]);
    }
    let with = |prefix: &str| {
        let named = contract.functions.iter().filter(|f| f.1 && f.0.starts_with(prefix));
        named.map(|f| f.0.clone()).collect::<Vec<_>>()
    };
    let groups: Vec<Group> = PREFIXES
        .iter()
        .map(|prefix| Group {
            prefix: prefix.to_string(),
            tests: with(prefix),
            // The other tests are not operations on the contract.
            excluded: PREFIXES
                .iter()
                .filter(|p| *p != prefix)
                .flat_map(|p| with(p))
                .map(|f| format!("{}.{f}", run.contract))
                .collect(),
        })
        .filter(|g| !g.tests.is_empty())
        .collect();
    if groups.is_empty() {
        return refuse(format!(
            "{} has no property: a function named property_… or echidna_… that takes nothing and returns a bool",
            run.contract
        ));
    }
    Ok(groups)
}

/// Every choice is stated: its defaults may change, and some would reach the network.
fn config(run: &Run, prefix: &str, excluded: &[String], timeout: u64, crytic: &[String]) -> String {
    let mode = if run.mode == Mode::Property { "property" } else { "assertion" };
    format!(
        r#"testMode: {mode}
prefix: "{prefix}"
format: text
quiet: false
timeout: {timeout}
testLimit: 1000000000000
seqLen: {sequence}
shrinkLimit: 5000
stopOnFail: false
workers: {workers}
contractAddr: "0x00a329c0648769A73afAc7F9381E08FB43dBEA72"
deployer: "0x0000000000000000000000000000000000030000"
sender: ["0x0000000000000000000000000000000000010000", "0x0000000000000000000000000000000000020000", "0x0000000000000000000000000000000000030000"]
psender: "0x0000000000000000000000000000000000010000"
balanceAddr: 0xffffffff
balanceContract: 0
codeSize: 0xffffffff
maxTimeDelay: 604800
maxBlockDelay: 60480
propMaxGas: 12500000
testMaxGas: 12500000
maxGasprice: 0
maxValue: 100000000000000000000
mutConsts: [1, 1, 1, 1]
dictFreq: 0.4
filterBlacklist: true
filterFunctions: {excluded}
allContracts: false
allEvents: false
testDestruction: false
symExec: false
allowFFI: false
rpcUrl: null
rpcBlock: null
etherscanApiKey: null
disableOnchainSources: true
server: null
disableSlither: true
cryticArgs: {crytic}
coverage: true
corpusDir: "corpus"
coverageDir: "cov"
coverageFormats: ["lcov"]
coverageExcludes: []
"#,
        sequence = run.sequence,
        workers = run.workers,
        excluded = json!(excluded),
        crytic = json!(crytic),
    )
}

/// Copies the sequences that are not there yet. Links are neither followed nor written through.
fn copy_entries(from: &Path, to: &Path) -> Result<()> {
    for e in fs::read_dir(from).into_iter().flatten().flatten() {
        let path = e.path();
        if e.file_type()?.is_file() && path.extension().is_some_and(|x| x == "txt") {
            if let Ok(mut file) = fs::OpenOptions::new().write(true).create_new(true).open(to.join(e.file_name())) {
                file.write_all(&fs::read(&path)?)?;
            }
        }
    }
    Ok(())
}

/// Follows the status lines, which come every few seconds.
struct Watch {
    /// The most calls it has reported: at the time limit the count starts again.
    calls: u64,
    /// As of the last status line; not known before the first, when it may still be loading.
    shrinking: Option<bool>,
    /// Calls and failures of the runs before this one.
    before: (u64, u64),
    start: Instant,
}

impl Watch {
    fn read(&mut self, line: &str) -> Option<Progress> {
        let (_, status) = line.split_once("] [status] ")?;
        self.calls = self.calls.max(number(status, "fuzzing: ").unwrap_or(0));
        self.shrinking = Some(status.contains("shrinking: "));
        Some(Progress {
            seconds: self.start.elapsed().as_secs_f64(),
            calls: self.before.0 + self.calls,
            coverage: number(status, "cov: "),
            corpus: number(status, "corpus: "),
            failed: self.before.1 + number(status, "tests: ").unwrap_or(0),
        })
    }
}

/// The number that follows `key`.
fn number(text: &str, key: &str) -> Option<u64> {
    let rest = &text[text.find(key)? + key.len()..];
    rest[..rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len())].parse().ok()
}

fn unknown(what: &str) -> StudioError {
    StudioError::Tool {
        message: "Echidna reported in a form this version of the app does not know".into(),
        detail: what.chars().take(4000).collect(),
    }
}

/// One line of a printed sequence.
#[derive(Debug)]
struct Line {
    /// Name and arguments as printed; absent for a step that only lets time pass.
    call: Option<(String, String)>,
    from: Option<String>,
    value: u128,
    time: u64,
    blocks: u64,
}

fn line(text: &str) -> Option<Line> {
    // What follows the call, from the end, as an argument may hold any text.
    fn cut<'a, T>(text: &mut &'a str, key: &str, read: impl Fn(&'a str) -> Option<T>) -> Option<T> {
        let (head, tail) = text.rsplit_once(key)?;
        let found = read(tail)?;
        *text = head;
        Some(found)
    }
    let mut rest = text.trim();
    let blocks = cut(&mut rest, " Block delay: ", |t| t.parse().ok()).unwrap_or(0);
    let time = cut(&mut rest, " Time delay: ", |t| t.strip_suffix(" seconds")?.parse().ok()).unwrap_or(0);
    let value = cut(&mut rest, " Value: 0x", |t| u128::from_str_radix(t, 16).ok()).unwrap_or(0);
    let from = cut(&mut rest, " from: ", |t| (t.len() == 42 && t.starts_with("0x")).then(|| t.to_lowercase()));
    let call = if rest == "*wait*" {
        None
    } else {
        let (head, args) = rest.strip_suffix(')')?.split_once('(')?;
        Some((head.rsplit_once('.')?.1.to_string(), args.to_string()))
    };
    Some(Line { call, from, value, time, blocks })
}

#[derive(Debug)]
struct Reported {
    name: String,
    status: Status,
    reason: Option<String>,
    /// Still being shrunk when it stopped.
    partial: bool,
    sequence: Vec<Line>,
}

#[derive(Debug)]
struct Summary {
    tests: Vec<Reported>,
    calls: u64,
    coverage: u64,
    corpus: u64,
}

/// What it prints at the end, if it got that far. Every test that was asked for has to be in it, so that
/// nothing that is not understood passes for nothing found.
fn summary(text: &str, expected: &[String], mode: Mode) -> Result<Option<Summary>> {
    let lines: Vec<&str> = text.lines().collect();
    let Some(end) = lines.iter().rposition(|l| l.starts_with("Unique instructions: ")) else { return Ok(None) };
    let start = lines[..end].iter().rposition(|l| l.contains("] [status] ")).ok_or_else(|| unknown(text))?;
    // Echidna drops the parentheses of the names of properties.
    let named = |s: &str| match mode {
        Mode::Property => expected.iter().find(|e| e.strip_suffix("()") == Some(s)).cloned(),
        Mode::Assertion => (s == "AssertionFailed(..)" || expected.iter().any(|e| e == s)).then(|| s.to_string()),
    };
    let mut tests: Vec<Reported> = vec![];
    // Whether the lines belong to the last test, rather than to a trace that follows it.
    let mut inside = false;
    for text in &lines[start + 1..end] {
        if let Some((name, state)) = text.split_once(": ").and_then(|(n, state)| Some((named(n)?, state))) {
            let status = match state.split([' ', '!']).next() {
                Some("failed") => Status::Failed,
                Some("passing" | "passed") => Status::Passed,
                Some("could") => Status::Error,
                _ => return Err(unknown(text)),
            };
            tests.push(Reported { name, status, reason: None, partial: false, sequence: vec![] });
            inside = true;
            continue;
        }
        if text.starts_with("Traces:") {
            inside = false;
        }
        let Some(t) = tests.last_mut().filter(|_| inside) else { continue };
        if let Some(reason) = text.strip_prefix("  Reason: ") {
            t.reason = Some(reason.trim().to_string());
        } else if text.starts_with("  Call sequence") {
            t.partial = text.contains("shrinking");
        } else if let Some(step) = text.strip_prefix("    ") {
            t.sequence.push(line(step).ok_or_else(|| unknown(text))?);
        } else if text.starts_with("  No transactions") {
            t.reason = Some(format!("{}, without any call", t.reason.as_deref().unwrap_or("Fails")));
        } else if t.status == Status::Error && !text.trim().is_empty() {
            t.reason = Some(text.trim().to_string());
        } else if !text.trim().is_empty() {
            return Err(unknown(text));
        }
    }
    let missing = expected.iter().any(|e| {
        let name = if mode == Mode::Property { e.strip_suffix("()").unwrap_or(e) } else { e };
        !tests.iter().any(|t| t.name == *e || t.name == name)
    });
    let total = |key: &str| lines[end..].iter().find_map(|l| l.strip_prefix(key)?.trim().parse().ok());
    let (Some(coverage), Some(corpus), Some(calls)) =
        (total("Unique instructions: "), total("Corpus size: "), total("Total calls: "))
    else {
        return Err(unknown(text));
    };
    if missing {
        return Err(unknown(&lines[start..].join("\n")));
    }
    // The events it watches for are no function, so they are only of interest if one was seen.
    tests.retain(|t| t.name != "AssertionFailed(..)" || t.status != Status::Passed);
    Ok(Some(Summary { tests, calls, coverage, corpus }))
}

fn unjudged(name: &str) -> Tested {
    let reason = Some("Not run: the run was stopped first".to_string());
    Tested { name: name.into(), status: Status::Error, reason, sequence: vec![] }
}

fn tested(t: Reported, found: &[Vec<Saved>], mode: Mode) -> Result<Tested> {
    let mut status = t.status;
    let mut reason = t.reason.map(|r| match r.split(',').next().unwrap_or_default() {
        "ReturnFalse" => r.replacen("ReturnFalse", "Returned false", 1),
        "ErrorRevert" if mode == Mode::Assertion => r.replacen("ErrorRevert", "Assertion failed", 1),
        "ErrorRevert" => r.replacen("ErrorRevert", "Reverted", 1),
        // Not the contract's doing: its machine lacks what the code asked for.
        "ErrorUnrecognizedOpcode" => {
            status = Status::Error;
            "Echidna does not know an instruction the code uses. Set an older `evm_version` in foundry.toml.".into()
        }
        "ErrorBadCheatCode" | "ErrorFFI" => {
            status = Status::Error;
            "The code uses a cheatcode that Echidna does not have, or FFI, which is off".into()
        }
        _ => r,
    });
    if t.partial {
        let note = "the sequence was not shrunk to the end";
        reason = Some(reason.map_or_else(|| note.into(), |r| format!("{r}; {note}")));
    }
    let sequence = if status == Status::Failed { saved_as(&t.sequence, found)? } else { vec![] };
    Ok(Tested { name: t.name, status, reason, sequence })
}

/// A step as it was saved: exact, and with its arguments as Echidna prints them.
struct Saved {
    step: Step,
    shown: String,
}

/// The saved sequence that a printed one is. The print leaves out the sender if all steps have the same.
fn saved_as(printed: &[Line], found: &[Vec<Saved>]) -> Result<Vec<Step>> {
    if printed.is_empty() {
        return Ok(vec![]);
    }
    let same = |a: &Line, b: &Saved| {
        a.call.as_ref().map_or("", |c| &c.0) == b.step.function.split('(').next().unwrap_or_default()
            && a.from.as_ref().is_none_or(|f| *f == b.step.sender)
            && b.step.value == a.value.to_string()
            && (a.time, a.blocks) == (b.step.time, b.step.blocks)
    };
    let mut like: Vec<&Vec<Saved>> =
        found.iter().filter(|s| s.len() == printed.len() && printed.iter().zip(*s).all(|(a, b)| same(a, b))).collect();
    if like.len() > 1 {
        let bare = |s: &str| s.to_lowercase().replace(' ', "");
        like.retain(|s| printed.iter().zip(*s).all(|(a, b)| a.call.as_ref().is_none_or(|c| bare(&c.1) == bare(&b.shown))));
    }
    let steps = |s: &[Saved]| s.iter().map(|s| s.step.clone()).collect::<Vec<_>>();
    match like.first() {
        // Of several that look alike, none may be chosen unless they are the same.
        Some(first) if like.iter().all(|s| json!(steps(s)) == json!(steps(first))) => Ok(steps(first)),
        _ => Err(unknown(&format!("A failing sequence was not among those it saved: {printed:?}"))),
    }
}

fn reproducers_in(dir: &Path) -> Result<Vec<Vec<Saved>>> {
    let mut all = vec![];
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let text = fs::read_to_string(e.path())?;
        all.push(saved(&text).ok_or_else(|| unknown(&text))?);
    }
    Ok(all)
}

/// A sequence as Echidna writes it into its corpus.
fn saved(text: &str) -> Option<Vec<Saved>> {
    let number = |v: &Value| {
        let digits = v.as_str()?.strip_prefix("0x")?;
        // Sixty-four digits, of which the numbers here need far fewer.
        u128::from_str_radix(&format!("0{}", digits.trim_start_matches('0')), 16).ok()
    };
    serde_json::from_str::<Vec<Value>>(text)
        .ok()?
        .iter()
        .map(|tx| {
            let (function, args) = match tx["call"]["tag"].as_str()? {
                "NoCall" => (String::new(), vec![]),
                "SolCall" => {
                    let call = &tx["call"]["contents"];
                    let args = call[1].as_array()?.iter().map(argument).collect::<Option<Vec<_>>>()?;
                    let types: Vec<&str> = args.iter().map(|a| a.kind.as_str()).collect();
                    (format!("{}({})", call[0].as_str()?, types.join(",")), args)
                }
                _ => return None,
            };
            let step = Step {
                function,
                args: args.iter().map(|a| a.literal.clone()).collect(),
                sender: tx["src"].as_str()?.to_lowercase(),
                value: number(&tx["value"])?.to_string(),
                time: number(&tx["delay"][0])?.try_into().ok()?,
                blocks: number(&tx["delay"][1])?.try_into().ok()?,
            };
            Some(Saved { step, shown: args.iter().map(|a| a.shown.as_str()).collect::<Vec<_>>().join(",") })
        })
        .collect()
}

struct Argument {
    kind: String,
    literal: String,
    shown: String,
}

fn type_name(t: &Value) -> Option<String> {
    let c = &t["contents"];
    Some(match t["tag"].as_str()? {
        "AbiUIntType" => format!("uint{}", c.as_u64()?),
        "AbiIntType" => format!("int{}", c.as_u64()?),
        "AbiBytesType" => format!("bytes{}", c.as_u64()?),
        "AbiAddressType" => "address".into(),
        "AbiBoolType" => "bool".into(),
        "AbiBytesDynamicType" => "bytes".into(),
        "AbiStringType" => "string".into(),
        "AbiArrayDynamicType" => format!("{}[]", type_name(c)?),
        "AbiArrayType" => format!("{}[{}]", type_name(&c[1])?, c[0].as_u64()?),
        "AbiTupleType" => format!("({})", c.as_array()?.iter().map(type_name).collect::<Option<Vec<_>>>()?.join(",")),
        _ => return None,
    })
}

fn argument(v: &Value) -> Option<Argument> {
    let c = &v["contents"];
    let plain = |kind: String, text: &str| Some(Argument { kind, literal: text.into(), shown: text.into() });
    let list = |items: &Value| items.as_array()?.iter().map(argument).collect::<Option<Vec<_>>>();
    let joined = |items: &[Argument], f: fn(&Argument) -> &str| items.iter().map(f).collect::<Vec<_>>().join(", ");
    let array = |kind: String, items: Vec<Argument>| {
        let literal = format!("[{}]", joined(&items, |a| &a.literal));
        Some(Argument { kind, literal, shown: format!("[{}]", joined(&items, |a| &a.shown)) })
    };
    match v["tag"].as_str()? {
        "AbiUInt" => plain(format!("uint{}", c[0].as_u64()?), c[1].as_str()?),
        "AbiInt" => plain(format!("int{}", c[0].as_u64()?), c[1].as_str()?),
        "AbiBool" => plain("bool".into(), if c.as_bool()? { "true" } else { "false" }),
        "AbiAddress" => {
            let address = c.as_str()?;
            let short = address.strip_prefix("0x")?.trim_start_matches('0');
            let shown = format!("0x{}", if short.is_empty() { "0" } else { short });
            Some(Argument { kind: "address".into(), literal: address.into(), shown })
        }
        "AbiBytes" => {
            let shown = c[1].as_str()?;
            let digits = hex(&haskell_bytes(shown)?);
            // Twenty bytes written out would be read as an address.
            let literal = if c[0] == 20 { format!("bytes20(hex\"{digits}\")") } else { format!("0x{digits}") };
            Some(Argument { kind: format!("bytes{}", c[0].as_u64()?), literal, shown: shown.into() })
        }
        "AbiBytesDynamic" => {
            let literal = format!("hex\"{}\"", hex(&haskell_bytes(c.as_str()?)?));
            Some(Argument { kind: "bytes".into(), literal, shown: c.as_str()?.into() })
        }
        "AbiString" => {
            let literal = string_literal(haskell_bytes(c.as_str()?)?);
            Some(Argument { kind: "string".into(), literal, shown: c.as_str()?.into() })
        }
        "AbiArray" => array(format!("{}[{}]", type_name(&c[1])?, c[0].as_u64()?), list(&c[2])?),
        "AbiArrayDynamic" => array(format!("{}[]", type_name(&c[0])?), list(&c[1])?),
        "AbiTuple" => {
            let items = list(c)?;
            Some(Argument {
                kind: format!("({})", items.iter().map(|a| a.kind.as_str()).collect::<Vec<_>>().join(",")),
                literal: format!("({})", joined(&items, |a| &a.literal)),
                shown: format!("({})", joined(&items, |a| &a.shown)),
            })
        }
        _ => None,
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

/// The bytes behind a string as Haskell shows it, quotes included.
fn haskell_bytes(shown: &str) -> Option<Vec<u8>> {
    const CONTROL: [&str; 33] = [
        "NUL", "SOH", "STX", "ETX", "EOT", "ENQ", "ACK", "a", "b", "t", "n", "v", "f", "r", "SO", "SI", "DLE", "DC1", "DC2",
        "DC3", "DC4", "NAK", "SYN", "ETB", "CAN", "EM", "SUB", "ESC", "FS", "GS", "RS", "US", "DEL",
    ];
    let mut rest = shown.strip_prefix('"')?.strip_suffix('"')?;
    let mut bytes = vec![];
    while let Some(c) = rest.chars().next() {
        rest = &rest[c.len_utf8()..];
        if c != '\\' {
            bytes.push(u8::try_from(c).ok()?);
            continue;
        }
        let digits = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
        if digits > 0 {
            bytes.push(rest[..digits].parse().ok()?);
            rest = &rest[digits..];
        } else if let Some(after) = rest.strip_prefix('&') {
            // It only ends the escape before it.
            rest = after;
        } else if let Some(c) = rest.chars().next().filter(|c| matches!(c, '\\' | '"')) {
            bytes.push(c as u8);
            rest = &rest[1..];
        } else {
            // The longest name, as SO begins SOH.
            let (i, name) = CONTROL.iter().enumerate().filter(|(_, n)| rest.starts_with(**n)).max_by_key(|(_, n)| n.len())?;
            bytes.push(if *name == "DEL" { 127 } else { i as u8 });
            rest = &rest[name.len()..];
        }
    }
    Some(bytes)
}

/// A quoted string, everything beyond printable ASCII escaped. Bytes that are no UTF-8 take a cast.
fn string_literal(bytes: Vec<u8>) -> String {
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(e) => return format!("string(hex\"{}\")", hex(e.as_bytes())),
    };
    let mut quoted = String::from("\"");
    for b in text.bytes() {
        match b {
            b'"' | b'\\' => quoted.extend(['\\', b as char]),
            b'\n' => quoted.push_str("\\n"),
            b'\r' => quoted.push_str("\\r"),
            b'\t' => quoted.push_str("\\t"),
            b' '..=b'~' => quoted.push(b as char),
            _ => {
                let _ = write!(quoted, "\\x{b:02x}");
            }
        }
    }
    quoted.push('"');
    quoted
}

/// Lines that ran in any of the runs.
#[derive(Default)]
struct Lcov(BTreeMap<String, BTreeMap<u64, u64>>);

impl Lcov {
    fn add(&mut self, text: &str, root: &Path) {
        let mut file = None;
        for line in text.lines() {
            if let Some(path) = line.strip_prefix("SF:") {
                file = Path::new(path).strip_prefix(root).ok().map(|p| p.to_string_lossy().into_owned());
            } else if let (Some(file), Some((at, hits))) = (&file, line.strip_prefix("DA:").and_then(|d| d.split_once(','))) {
                if let (Ok(at), Ok(hits)) = (at.parse(), hits.parse::<u64>()) {
                    *self.0.entry(file.clone()).or_default().entry(at).or_default() += hits;
                }
            }
        }
    }

    fn text(&self) -> Option<String> {
        let mut out = String::new();
        for (file, lines) in &self.0 {
            out.push_str(&format!("SF:{file}\n"));
            lines.iter().for_each(|(at, hits)| out.push_str(&format!("DA:{at},{hits}\n")));
            out.push_str("end_of_record\n");
        }
        (!out.is_empty()).then_some(out)
    }
}

/// Why it ended without a report, in plain words.
fn explain(o: &Output) -> StudioError {
    let text = strip_ansi(&format!("{}\n{}", o.stdout, o.stderr));
    let has = |s: &str| text.contains(s);
    let message = if has("Unlinked libraries") {
        "Echidna cannot deploy a contract with a library that is not linked".to_string()
    } else if has("Constructor arguments are required") {
        "The constructor needs arguments, which Echidna cannot be given".into()
    } else if has("Deploying the contract") {
        "Echidna could not deploy the contract: its constructor reverts, runs out of gas, is sent value it does not \
         accept or uses what Echidna does not have"
            .into()
    } else if has("not found in given file") {
        "Echidna did not find the contract in the build".into()
    } else if has("No tests found") {
        "Echidna found nothing to test in this contract".into()
    } else if has("Couldn't compile") || has("crytic-compile:") {
        "Echidna could not read the build through crytic-compile. Its version of Solidity may be one that they cannot \
         handle."
            .into()
    } else {
        let how = if o.code < 0 { "It did not finish in time and was killed".into() } else { format!("Exit {}", o.code) };
        format!("Echidna stopped without a report. {how}.")
    };
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    StudioError::Tool { message, detail: lines[lines.len().saturating_sub(30)..].join("\n") }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(n: &[&str]) -> Vec<String> {
        n.iter().map(|s| s.to_string()).collect()
    }

    /// As Echidna 2.4.0 printed them, the long sequences cut short.
    const PROPERTY: &str = r#"[2026-12-27 22:56:02.73] [Worker 0] Test echidna_nopay falsified!
  Call sequence:
Prop.pay() from: 0x0000000000000000000000000000000000010000 Time delay: 115085 seconds Block delay: 12338

[2026-12-27 22:56:02.78] [status] tests: 1/2, fuzzing: 5610/1000000000, values: [], cov: 1570, corpus: 6, gas/s: 147249287
echidna_nopay: failed!💥
  Reason: ReturnFalse
  Call sequence:
    Prop.pay() Value: 0x210

Traces:

echidna_fine: passing

Unique instructions: 1570
Unique codehashes: 1
Corpus size: 6
Seed: 4956776203941078826
Total calls: 5610
"#;

    const AT_DEPLOYMENT: &str = r#"[2026-12-27 22:58:59.40] [status] tests: 2/2, fuzzing: 200/1000000000000, values: [], cov: 727, corpus: 2, gas/s: 0
property_rev: failed!💥
  Reason: ErrorRevert
  Call sequence:
    C.add([])

Traces:

property_bad: failed!💥
  Reason: ReturnFalse
  No transactions were needed to reach the failure.

Unique instructions: 727
Unique codehashes: 1
Corpus size: 2
Seed: 1921075500674425344
Total calls: 200
"#;

    const INTERRUPTED: &str = r#"[2026-12-27 22:57:45.98] [status] tests: 1/2, fuzzing: 17000/1000000000, values: [], cov: 756, corpus: 4, shrinking: W1:215/1000000000(41), gas/s: 107217084
echidna_ok: passing
echidna_n: failed!💥
  Reason: ReturnFalse
  Call sequence, shrinking 215/1000000000:
    *wait* Time delay: 3171 seconds Block delay: 211068
    C.add([]) from: 0x0000000000000000000000000000000000020000 Value: 0x1806a79933cb640c1 Time delay: 3138 seconds Block delay: 2442
    C.xs(0)

Traces:

Unique instructions: 756
Unique codehashes: 1
Corpus size: 4
Seed: 3672557528144358580
Total calls: 17000
"#;

    #[test]
    fn reads_the_summary() {
        let s = summary(PROPERTY, &names(&["echidna_nopay()", "echidna_fine()"]), Mode::Property).unwrap().unwrap();
        assert_eq!((s.calls, s.coverage, s.corpus), (5610, 1570, 6));
        let [a, b] = &s.tests[..] else { panic!("{s:?}") };
        assert_eq!((a.name.as_str(), a.status, a.reason.as_deref()), ("echidna_nopay()", Status::Failed, Some("ReturnFalse")));
        assert_eq!((a.sequence.len(), a.sequence[0].value, a.partial), (1, 0x210, false));
        assert_eq!((b.status, b.sequence.len()), (Status::Passed, 0));

        let s = summary(AT_DEPLOYMENT, &names(&["property_bad()", "property_rev()"]), Mode::Property).unwrap().unwrap();
        assert_eq!(s.tests[1].reason.as_deref(), Some("ReturnFalse, without any call"));
        assert!(s.tests[1].sequence.is_empty());

        let s = summary(INTERRUPTED, &names(&["echidna_n()", "echidna_ok()"]), Mode::Property).unwrap().unwrap();
        let t = &s.tests[1];
        assert!(t.partial);
        assert!(t.sequence[0].call.is_none());
        assert_eq!((t.sequence[0].time, t.sequence[0].blocks), (3171, 211068));
        assert_eq!(t.sequence[1].from.as_deref(), Some("0x0000000000000000000000000000000000020000"));
        assert_eq!(t.sequence[1].value, 0x1806a79933cb640c1);
        assert_eq!(t.sequence[2].call, Some(("xs".into(), "0".into())));
    }

    #[test]
    fn what_is_not_understood_is_not_nothing_found() {
        let expected = names(&["echidna_nopay()", "echidna_fine()"]);
        for bad in [
            PROPERTY.replace("echidna_fine: passing", "echidna_fine: wondering"),
            PROPERTY.replace("echidna_fine: passing\n", ""),
            PROPERTY.replace("Prop.pay() Value: 0x210", "something else"),
            PROPERTY.replace("Total calls: 5610", ""),
        ] {
            assert!(summary(&bad, &expected, Mode::Property).is_err(), "{bad}");
        }
        assert!(summary("Constructor arguments are required", &expected, Mode::Property).unwrap().is_none());
    }

    #[test]
    fn reads_a_saved_sequence() {
        let tx = |call: &str| {
            format!(
                r#"[{{"call":{call},"delay":["0x0000000000000000000000000000000000000000000000000000000000001637","0x0000000000000000000000000000000000000000000000000000000000000000"],"dst":"0x00a329c0648769A73afAc7F9381E08FB43dBEA72","gas":12500000,"gasprice":"0x00","src":"0x0000000000000000000000000000000000010000","value":"0x0000000000000000000000000000000000000000000000000000000000000210"}}]"#
            )
        };
        // The values are as Echidna 2.4.0 wrote them.
        let call = r#"{"tag":"SolCall","contents":["kinds",[
            {"contents":[64,"-4370001"],"tag":"AbiInt"},
            {"contents":"\"\\ESC\\146e\\184\"","tag":"AbiBytesDynamic"},
            {"contents":[4,"\"?\\234\\143l\""],"tag":"AbiBytes"},
            {"contents":"\"a\\\"b\\SO\\&H\\SOH\\n\"","tag":"AbiString"},
            {"contents":"0x00000000000000000000000000000001fffffffE","tag":"AbiAddress"},
            {"contents":[2,{"contents":8,"tag":"AbiUIntType"},[{"contents":[8,"172"],"tag":"AbiUInt"},{"contents":[8,"146"],"tag":"AbiUInt"}]],"tag":"AbiArray"},
            {"contents":[{"contents":16,"tag":"AbiUIntType"},[]],"tag":"AbiArrayDynamic"},
            {"contents":[{"contents":[8,"64"],"tag":"AbiUInt"},{"contents":"\"\\195\\169\"","tag":"AbiString"}],"tag":"AbiTuple"},
            {"contents":false,"tag":"AbiBool"}]]}"#;
        let s = saved(&tx(call)).unwrap();
        let step = &s[0].step;
        assert_eq!(step.function, "kinds(int64,bytes,bytes4,string,address,uint8[2],uint16[],(uint8,string),bool)");
        assert_eq!(
            step.args,
            [
                "-4370001",
                "hex\"1b9265b8\"",
                "0x3fea8f6c",
                "\"a\\\"b\\x0eH\\x01\\n\"",
                "0x00000000000000000000000000000001fffffffE",
                "[172, 146]",
                "[]",
                "(64, \"\\xc3\\xa9\")",
                "false",
            ]
        );
        assert_eq!((step.value.as_str(), step.time, step.blocks), ("528", 0x1637, 0));
        assert!(s[0].shown.contains("0x1fffffffE,[172, 146],[]"), "{}", s[0].shown);

        let wait = saved(&tx(r#"{"tag":"NoCall"}"#)).unwrap();
        assert_eq!((wait[0].step.function.as_str(), wait[0].step.args.len()), ("", 0));
        assert!(saved(&tx(r#"{"tag":"SolCreate","contents":"x"}"#)).is_none());
        assert_eq!(string_literal(vec![0xf0]), "string(hex\"f0\")");
        let twenty = json!({ "tag": "AbiBytes", "contents": [20, format!("\"{}\"", "a".repeat(20))] });
        assert_eq!(argument(&twenty).unwrap().literal, format!("bytes20(hex\"{}\")", "61".repeat(20)));
    }

    #[test]
    fn the_printed_sequence_picks_the_saved_one() {
        let saved = |sender: &str, arg: &str| {
            let step = Step {
                function: "f(uint8)".into(),
                args: vec![arg.into()],
                sender: sender.into(),
                value: "0".into(),
                time: 0,
                blocks: 0,
            };
            vec![Saved { step, shown: arg.into() }]
        };
        let found = [saved("0x01", "1"), saved("0x02", "2")];
        let printed = [line("C.f(2)").unwrap()];
        assert_eq!(saved_as(&printed, &found).unwrap()[0].sender, "0x02");
        // The same call by two senders cannot be told apart.
        assert!(saved_as(&printed, &[saved("0x01", "2"), saved("0x02", "2")]).is_err());
        assert!(saved_as(&[line("C.g(2)").unwrap()], &found).is_err());
    }

    #[test]
    fn says_why_there_is_no_report() {
        let why = |code, stdout: &str| match explain(&Output { code, stdout: stdout.into(), stderr: String::new() }) {
            StudioError::Tool { message, .. } => message,
            e => panic!("{e:?}"),
        };
        for (printed, words) in [
            (r#"Constructor arguments are required: [("a",uint256)]"#, "needs arguments"),
            ("Deploying the contract 0x00a329c0648769A73afAc7F9381E08FB43dBEA72 failed (revert, out-of-gas", "could not deploy"),
            ("Error: Unlinked libraries detected in bytecode of contract /p/test/A.sol:Lib", "not linked"),
            (r#"Given contract "Nothere" not found in given file"#, "did not find"),
            ("No tests found in ABI. If you are using assert(), use --test-mode assertion", "nothing to test"),
            ("thread blocked indefinitely in an MVar operation", "stopped without a report. Exit 1"),
        ] {
            assert!(why(1, printed).contains(words), "{printed}: {}", why(1, printed));
        }
        assert!(why(-1, "").contains("killed"));
    }

    #[test]
    fn follows_the_status_lines() {
        let mut w = Watch { calls: 0, shrinking: None, before: (100, 1), start: Instant::now() };
        assert!(w.read("  Call sequence:").is_none());
        let p = w.read("[t] [status] tests: 2/3, fuzzing: 413370/1000000000, values: [], cov: 252, corpus: 4, gas/s: 1").unwrap();
        assert_eq!((p.calls, p.coverage, p.corpus, p.failed), (413470, Some(252), Some(4), 3));
        // At the time limit it starts counting again.
        let p = w.read("[t] [status] tests: 2/3, fuzzing: 0/1000000000, values: [], cov: 252, corpus: 4").unwrap();
        assert_eq!((p.calls, w.shrinking), (413470, Some(false)));
        w.read("[t] [status] tests: 1/2, fuzzing: 1/9, cov: 1, corpus: 1, shrinking: W1:107/5000(52), gas/s: 1");
        assert_eq!(w.shrinking, Some(true));
    }
}
