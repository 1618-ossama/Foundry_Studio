//! Runs Medusa and reads what it reports.
//!
//! What it prints says which tests failed; the calls, exactly, are in the files it writes to
//! `<corpus>/test_results`. A printed sequence is matched to its file, and the arguments are decoded from the
//! call data, since both the printout and the JSON values lose bytes that are no text.

use crate::fuzzers::{signature, Built, Ended, Fuzzed, Mode, Progress, Reporter, Run, Status, Step, Tested, PREFIXES};
use crate::process::{cut, Gently, Output};
use crate::{Result, Studio, StudioError};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const SENDERS: [&str; 3] = ["0x10000", "0x20000", "0x30000"];
const OPTIMIZE: [&str; 1] = ["optimize_"];
/// What Medusa may take to start, and to notice by itself that its time is up.
const STARTUP: Duration = Duration::from_secs(60);
const LATE: Duration = Duration::from_secs(3);

impl Studio {
    pub(crate) fn medusa(&self, run: &Run, built: &Built) -> Result<Fuzzed> {
        let bin = self.fuzzer("medusa")?;
        let abi = built.contract(&run.contract, &run.source)?;
        let expected = expected(&abi, run.mode);
        if expected.is_empty() {
            let name = &run.contract;
            return Err(StudioError::BadRequest(match run.mode {
                Mode::Property => format!(
                    "`{name}` has no property to check: a function named property_… or echidna_…, without parameters, that returns a bool."
                ),
                Mode::Assertion => format!("`{name}` has no function to call"),
            }));
        }
        let corpus = if run.corpus { self.corpus_dir("medusa", &run.contract)? } else { built.dir.0.join("corpus") };
        let results = corpus.join("test_results");
        let older: HashSet<PathBuf> = listed(&results).collect();
        let [lcov, reverts, page] =
            ["lcov.info", "revert_report.json", "revert_report.html"].map(|f| corpus.join("coverage").join(f));
        // Ours from the last run, and not to be taken for this one's.
        for old in [&lcov, &reverts] {
            let _ = std::fs::remove_file(old);
        }
        std::fs::write(built.dir.0.join("medusa.json"), config(run, built, &corpus).to_string())?;

        let path = self.fuzzer_path()?;

        let start = Instant::now();
        let fuzzing = OnceLock::new();
        let seen = Mutex::new((Progress { seconds: 0.0, calls: 0, coverage: None, corpus: None, failed: 0 }, HashSet::new()));
        let reporter = Reporter::default();
        // Failures reported before the time was up. Medusa can cut a sequence short when it is ended while
        // shortening it, so later ones are only believed if they are whole.
        let (interrupted, sound) = (AtomicBool::new(false), AtomicUsize::new(0));
        let limit = Duration::from_secs(run.seconds.into());
        let until = || fuzzing.get().map_or(start + STARTUP + limit, |t: &Instant| *t + limit + LATE);
        let line = |l: &str| {
            if l.contains("Fuzzing with ") {
                let _ = fuzzing.set(Instant::now());
            }
            let mut seen = seen.lock().unwrap();
            let (progress, failed) = &mut *seen;
            if let Some(("FAILED", name)) = verdict(l) {
                let in_time = fuzzing.get().is_some_and(|t: &Instant| t.elapsed() + Duration::from_millis(500) < limit);
                if in_time && !interrupted.load(Ordering::SeqCst) {
                    sound.fetch_add(1, Ordering::SeqCst);
                }
                failed.insert(name.to_string());
                progress.failed = failed.len() as u64;
            } else if !read_progress(l, progress) {
                return;
            }
            reporter.report(self, progress);
        };
        let args = ["fuzz", "--config", "medusa.json", "--no-color"].map(String::from);
        let env = [("PATH", path)];
        let gently = Gently { until: &until, line: &line, interrupted: &interrupted, unset: &[] };
        let (o, stopped) = self.run_job(&bin, "medusa", &args, &env, Some(&built.dir.0), true, Some(gently))?;
        let seconds = fuzzing.get().unwrap_or(&start).elapsed().as_secs_f64();

        let records: Vec<Vec<Call>> =
            listed(&results).filter(|p| !older.contains(p)).filter_map(|p| read_record(&std::fs::read(p).ok()?)).collect();
        let sound = sound.load(Ordering::SeqCst);
        let tests = judge(&o, stopped, sound, &run.contract, &expected, &records, &abi)?;
        let progress = seen.into_inner().unwrap().0;
        let root = format!("SF:{}/", built.root.display());
        let functions = std::fs::read(&reverts).ok().and_then(|r| ended(&r, &run.contract, &abi));
        // The corpus is for sequences. What is in these is in the answer.
        for read in [reverts, page] {
            let _ = std::fs::remove_file(read);
        }
        Ok(Fuzzed {
            stopped,
            calls: progress.calls,
            seconds,
            coverage: progress.coverage,
            corpus: progress.corpus,
            tests,
            functions,
            lcov: std::fs::read_to_string(lcov).ok().map(|t| t.replace(&root, "SF:")),
        })
    }
}

fn listed(dir: &Path) -> impl Iterator<Item = PathBuf> {
    std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path())
}

/// Every choice is stated, so that a new release with other defaults changes nothing.
fn config(run: &Run, built: &Built, corpus: &Path) -> Value {
    let assertion = run.mode == Mode::Assertion;
    let panics: serde_json::Map<String, Value> = [
        "failOnCompilerInsertedPanic",
        "failOnAssertion",
        "failOnArithmeticUnderflow",
        "failOnDivideByZero",
        "failOnEnumTypeConversionOutOfBounds",
        "failOnIncorrectStorageAccess",
        "failOnPopEmptyArray",
        "failOnOutOfBoundsArrayAccess",
        "failOnAllocateTooMuchMemory",
        "failOnCallUninitializedVariable",
    ]
    .map(|k| (k.to_string(), json!(k == "failOnAssertion")))
    .into_iter()
    .collect();
    json!({
        "fuzzing": {
            "workers": run.workers,
            "workerResetLimit": 50,
            "timeout": run.seconds,
            "testLimit": 0,
            "shrinkLimit": 5000,
            "callSequenceLength": run.sequence,
            "pruneFrequency": 5,
            "corpusDirectory": corpus,
            "coverageEnabled": true,
            "coverageFormats": ["lcov"],
            "coverageExclusions": [],
            "revertReporterEnabled": true,
            "targetContracts": [run.contract],
            "predeployedContracts": {},
            "targetContractsBalances": [],
            "constructorArgs": {},
            "deployerAddress": "0x30000",
            "senderAddresses": SENDERS,
            "blockNumberDelayMax": 60480,
            "blockTimestampDelayMax": 604800,
            "transactionGasLimit": 12_500_000,
            "testing": {
                "stopOnFailedTest": false,
                "stopOnFailedContractMatching": false,
                "stopOnNoTests": true,
                "testAllContracts": false,
                // Views change nothing, but can fail an assertion.
                "testViewMethods": assertion,
                "verbosity": 0,
                "assertionTesting": { "enabled": assertion, "panicCodeConfig": panics },
                "propertyTesting": { "enabled": !assertion, "testPrefixes": PREFIXES },
                "optimizationTesting": { "enabled": false, "testPrefixes": OPTIMIZE },
                "targetFunctionSignatures": [],
                "excludeFunctionSignatures": [],
            },
            "chainConfig": {
                "codeSizeCheckDisabled": true,
                // Whatever the project says: a fuzzer makes up its inputs.
                "cheatCodes": { "cheatCodesEnabled": true, "enableFFI": false },
                "skipAccountChecks": true,
                "forkConfig": { "forkModeEnabled": false, "rpcUrl": "", "rpcBlock": 1, "poolSize": 20 },
            },
        },
        "compilation": {
            "platform": "crytic-compile",
            "platformConfig": { "target": built.root, "solcVersion": "", "exportDirectory": "", "args": built.crytic },
        },
        // It would otherwise run Slither, which writes into the project.
        "slither": { "useSlither": false, "cachePath": "", "args": [] },
        "logging": { "level": "info", "logDirectory": "", "noColor": true },
    })
}

/// Medusa's report of reverts. Nothing if it has a form this app does not know: then nobody can say what was tested.
fn ended(report: &[u8], contract: &str, abi: &[Value]) -> Option<Vec<Ended>> {
    let report: Value = serde_json::from_slice(report).ok()?;
    // It names functions as Go does: of several with one name, the second is `f0`, the third `f1`.
    let mut names: BTreeMap<String, String> = BTreeMap::new();
    for f in abi.iter().filter(|f| f["type"] == "function") {
        let name = f["name"].as_str()?;
        let free = std::iter::once(name.to_string()).chain((0..).map(|n| format!("{name}{n}"))).find(|n| !names.contains_key(n));
        names.insert(free?, signature(f));
    }
    let functions = report["contractRevertMetrics"][contract]["functionRevertMetrics"].as_object()?;
    let one = |(name, f): (&String, &Value)| {
        let reasons = f["revertReasonMetrics"].as_object().into_iter().flat_map(|r| r.values());
        let most = reasons.max_by_key(|r| r["count"].as_u64()).and_then(|r| r["reason"].as_str());
        Some(Ended {
            name: names.get(name).unwrap_or(name).clone(),
            calls: f["totalCalls"].as_u64()?,
            reverts: f["totalReverts"].as_u64()?,
            reason: most.filter(|r| *r != "unknown" && !r.is_empty()).map(|r| cut(r, 200)),
        })
    };
    functions.iter().map(one).collect()
}

/// The tests Medusa has to say something about.
fn expected(abi: &[Value], mode: Mode) -> Vec<String> {
    let judges = |f: &Value, prefixes: &[&str], gives: &str| {
        prefixes.iter().any(|p| f["name"].as_str().is_some_and(|n| n.starts_with(p)))
            && f["inputs"].as_array().is_some_and(Vec::is_empty)
            && f["outputs"].as_array().is_some_and(|o| o.len() == 1 && o[0]["type"] == gives)
    };
    let wanted = |f: &&Value| match mode {
        Mode::Property => judges(f, &PREFIXES, "bool"),
        // These it neither calls nor judges then.
        Mode::Assertion => !judges(f, &PREFIXES, "bool") && !judges(f, &OPTIMIZE, "int256"),
    };
    abi.iter().filter(|f| f["type"] == "function").filter(wanted).map(signature).collect()
}

/// `[FAILED] Property Test: C.property_a()` as `("FAILED", "C.property_a()")`.
fn verdict(line: &str) -> Option<(&str, &str)> {
    let (state, rest) = line.split_once('[')?.1.split_once("] ")?;
    let name = rest.strip_prefix("Property Test: ").or_else(|| rest.strip_prefix("Assertion Test: "))?;
    matches!(state, "PASSED" | "FAILED" | "NOT STARTED").then_some((state, name.trim()))
}

/// Go writes a duration as `1h2m3s`.
fn duration(text: &str) -> Option<f64> {
    let (mut total, mut number) = (0.0, 0.0);
    for c in text.chars() {
        match c {
            '0'..='9' => number = number * 10.0 + f64::from(c as u8 - b'0'),
            'h' | 'm' | 's' => {
                total += number
                    * if c == 'h' {
                        3600.0
                    } else if c == 'm' {
                        60.0
                    } else {
                        1.0
                    };
                number = 0.0;
            }
            _ => return None,
        }
    }
    Some(total)
}

fn read_progress(line: &str, p: &mut Progress) -> bool {
    let Some((_, rest)) = line.split_once("fuzz: elapsed:") else { return false };
    let field = |name: &str| {
        let value = rest.split_once(name)?.1.trim_start();
        value.split([' ', ',']).next()?.parse::<u64>().ok()
    };
    let (Some(seconds), Some(calls)) = (rest.split(',').next().and_then(|t| duration(t.trim())), field("calls:")) else {
        return false;
    };
    (p.seconds, p.calls, p.coverage, p.corpus) = (seconds, calls, field("branches:"), field("corpus:"));
    true
}

/// A call as Medusa prints it.
#[derive(Debug)]
struct Printed {
    function: String,
    args: String,
    sender: String,
    value: String,
}

/// `1) C.add(uint256)(5) (block=2, time=2, gas=…, gasprice=1, value=0, sender=0x20000)`
fn printed(line: &str) -> Option<Printed> {
    let (number, rest) = line.split_once(") ")?;
    number.parse::<u32>().ok()?;
    let (call, context) = rest.rsplit_once(" (block=")?;
    let call = &call[call.find('.')? + 1..];
    let mut depth = 0;
    let end = call.char_indices().find(|&(_, c)| {
        depth += i32::from(c == '(') - i32::from(c == ')');
        depth == 0 && c == ')'
    })?;
    let (function, args) = call.split_at(end.0 + 1);
    let field = |name: &str| Some(context.split_once(name)?.1.split([',', ')']).next()?.to_string());
    Some(Printed { function: function.into(), args: args.into(), sender: address(&field("sender=")?), value: field("value=")? })
}

/// A call as Medusa records it.
struct Call {
    step: Step,
    data: Vec<u8>,
    /// The values as it writes them.
    values: Value,
}

/// Lower-case and 20 bytes, from any form.
fn address(a: &str) -> String {
    format!("0x{:0>40}", a.trim_start_matches("0x").to_lowercase())
}

fn read_record(text: &[u8]) -> Option<Vec<Call>> {
    let calls: Vec<Value> = serde_json::from_slice(text).ok()?;
    let mut calls: Vec<Call> = calls
        .iter()
        .map(|c| {
            let call = &c["call"];
            let value = call["value"].as_str()?.strip_prefix("0x")?;
            let value = bytes(&format!("{}{value}", if value.len() % 2 == 1 { "0" } else { "" }))?;
            Some(Call {
                step: Step {
                    function: call["dataAbiValues"]["methodSignature"].as_str()?.into(),
                    args: vec![],
                    sender: address(call["from"].as_str()?),
                    value: decimal(&value),
                    blocks: c["blockNumberDelay"].as_u64()?,
                    time: c["blockTimestampDelay"].as_u64()?,
                },
                data: bytes(call["data"].as_str()?.strip_prefix("0x")?)?,
                values: call["dataAbiValues"]["inputValues"].clone(),
            })
        })
        .collect::<Option<_>>()?;
    // The delays as Medusa applies them: the first call is in a new block in any case, a later one without a
    // block delay joins the block before it, whatever its time delay says, and a new block has a new time.
    for (i, c) in calls.iter_mut().enumerate() {
        let s = &mut c.step;
        s.blocks = s.blocks.max(u64::from(i == 0));
        s.time = if s.blocks == 0 { 0 } else { s.time.max(1) };
    }
    Some(calls)
}

/// How much of what was recorded shows in what was printed. Tells apart records of the same calls.
fn likeness(values: &Value, printed: &str) -> usize {
    match values {
        Value::Array(a) => a.iter().map(|v| likeness(v, printed)).sum(),
        Value::Object(o) => o.values().map(|v| likeness(v, printed)).sum(),
        Value::String(s) if printed.contains(s.as_str()) => s.len(),
        _ => 0,
    }
}

fn record_of<'a>(sequence: &[Printed], records: &'a [Vec<Call>]) -> Option<&'a Vec<Call>> {
    let same = |r: &&Vec<Call>| {
        r.len() == sequence.len()
            && r.iter()
                .zip(sequence)
                .all(|(c, p)| c.step.function == p.function && c.step.sender == p.sender && c.step.value == p.value)
    };
    records.iter().filter(same).max_by_key(|r| r.iter().zip(sequence).map(|(c, p)| likeness(&c.values, &p.args)).sum::<usize>())
}

#[derive(Default)]
struct Report<'a> {
    /// The last word on each test.
    verdicts: BTreeMap<&'a str, &'a str>,
    /// Every sequence printed for a test that failed, with the number of the report it is in.
    sequences: BTreeMap<&'a str, Vec<(usize, Vec<Printed>)>>,
    /// Tests for which a failing sequence was found, whether or not it was ever printed, with the lengths
    /// Medusa set out to shorten.
    shrinking: BTreeMap<&'a str, Vec<usize>>,
    finished: bool,
}

fn read_report(out: &str) -> Report<'_> {
    let mut r = Report::default();
    let (mut test, mut listing, mut failures) = (None, false, 0);
    for line in out.lines() {
        if let Some((state, name)) = verdict(line) {
            r.verdicts.insert(name, state);
            test = (state == "FAILED").then_some(name);
            failures += usize::from(state == "FAILED");
            listing = false;
        } else if let Some((_, name)) = line.split_once("Shrinking call sequence for ").and_then(|(_, t)| t.split_once(" Test: "))
        {
            if let Some((name, calls)) = name.split_once(" with ") {
                r.shrinking.entry(name).or_default().extend(calls.split(' ').next().and_then(|n| n.parse::<usize>().ok()));
            }
        } else if line.contains("Fuzzer stopped, test results follow") {
            r.finished = true;
            // Only the summary's word counts from here.
            r.verdicts.clear();
        } else if line.starts_with("[Call Sequence]") {
            if let Some(t) = test {
                r.sequences.entry(t).or_default().push((failures - 1, vec![]));
                listing = true;
            }
        } else if line.starts_with('[') {
            listing = false;
        } else if listing {
            if let (Some(call), Some(all)) = (printed(line), test.and_then(|t| r.sequences.get_mut(t))) {
                if let Some((_, sequence)) = all.last_mut() {
                    sequence.push(call);
                }
            }
        }
    }
    r
}

fn unknown(o: &Output) -> StudioError {
    let text = format!("{}{}", o.stdout, o.stderr);
    let lines: Vec<&str> = text.lines().collect();
    StudioError::Tool {
        message:
            "The answer of Medusa has a form this app does not know, so it is not shown. The app was tested with Medusa 1.5.1 and 1.6.0."
                .into(),
        detail: lines[lines.len().saturating_sub(30)..].join("\n"),
    }
}

/// Why Medusa gave up before it had anything to report.
fn failure(o: &Output, contract: &str) -> StudioError {
    let text = format!("{}{}", o.stdout, o.stderr);
    let Some(reason) = text.lines().find_map(|l| l.strip_prefix('‣')).map(str::trim) else { return unknown(o) };
    let message = if reason.starts_with("deploying ") && reason.contains("failed status") {
        format!("The constructor of `{contract}` reverts, so it cannot be deployed")
    } else {
        format!("Medusa stopped: {reason}")
    };
    let lines: Vec<&str> = text.lines().skip_while(|l| !l.starts_with("error")).take(30).collect();
    StudioError::Tool { message, detail: lines.join("\n") }
}

/// What is to be said of each test. Nothing that Medusa did not say is taken for good news.
fn judge(
    o: &Output,
    stopped: bool,
    sound: usize,
    contract: &str,
    expected: &[String],
    records: &[Vec<Call>],
    abi: &[Value],
) -> Result<Vec<Tested>> {
    let report = read_report(&o.stdout);
    // Killed for taking too long over its end, or cancelled: then it may well not have finished.
    let cut = stopped || o.code < 0;
    if !report.finished && !cut {
        return Err(failure(o, contract));
    }
    let prefix = format!("{contract}.");
    let mut names: Vec<&str> = report.verdicts.keys().filter_map(|n| n.strip_prefix(&prefix)).collect();
    if report.finished && expected.iter().any(|e| !names.contains(&e.as_str())) {
        return Err(unknown(o));
    }
    names.extend(expected.iter().map(String::as_str).filter(|e| !report.verdicts.contains_key(format!("{prefix}{e}").as_str())));
    names.sort_unstable();
    let mut tests = vec![];
    for name in names {
        let full = format!("{prefix}{name}");
        let full = full.as_str();
        let (mut status, mut reason, mut sequence) = (Status::Passed, None, vec![]);
        match report.verdicts.get(full).copied() {
            Some("FAILED") => {
                status = Status::Failed;
                // Several workers may have found it: the shortest is the one to show.
                let shortest = report
                    .sequences
                    .get(full)
                    .into_iter()
                    .flatten()
                    .filter(|(at, s)| {
                        !s.is_empty() && (*at < sound || report.shrinking.get(full).is_some_and(|n| n.contains(&s.len())))
                    })
                    .filter_map(|(_, s)| record_of(s, records))
                    // Of equals the last, which is the summary's.
                    .rev()
                    .min_by_key(|r| r.len());
                match shortest {
                    Some(calls) => {
                        sequence = calls.iter().map(|c| step(c, abi)).collect::<Option<_>>().ok_or_else(|| unknown(o))?
                    }
                    None => reason = Some("Medusa was ended while it shortened the calls, or reported them in a form this app cannot read. Run it again, with shorter sequences if it takes long."),
                }
            }
            _ if report.shrinking.contains_key(full) => {
                status = Status::Error;
                reason = Some("Medusa found calls that break this, but was ended before it had shortened them. Run it again with shorter sequences.");
            }
            Some("PASSED") if report.finished => {}
            _ => {
                status = Status::Error;
                reason = Some("The run ended before Medusa judged this");
            }
        }
        tests.push(Tested { name: name.into(), status, reason: reason.map(String::from), sequence });
    }
    Ok(tests)
}

fn step(call: &Call, abi: &[Value]) -> Option<Step> {
    let f = abi.iter().find(|f| f["type"] == "function" && signature(f) == call.step.function)?;
    let inputs: Vec<Param> = f["inputs"].as_array()?.iter().map(Param::new).collect();
    Some(Step { args: decode(&inputs, call.data.get(4..)?)?, ..call.step.clone() })
}

/// An ABI parameter, or an element of one.
#[derive(Clone)]
struct Param<'a> {
    ty: &'a str,
    components: &'a [Value],
}

impl<'a> Param<'a> {
    fn new(p: &'a Value) -> Self {
        Self {
            ty: p["type"].as_str().unwrap_or_default(),
            components: p["components"].as_array().map(Vec::as_slice).unwrap_or_default(),
        }
    }
    /// Of an array: what it holds, and how many if that is fixed.
    fn element(&self) -> Option<(Self, Option<usize>)> {
        let (ty, count) = self.ty.strip_suffix(']')?.rsplit_once('[')?;
        Some((Self { ty, ..self.clone() }, count.parse().ok()))
    }
    fn members(&self) -> impl Iterator<Item = Param<'a>> {
        self.components.iter().map(Param::new)
    }
    fn dynamic(&self) -> bool {
        match self.element() {
            Some((e, count)) => count.is_none() || e.dynamic(),
            None => matches!(self.ty, "bytes" | "string") || self.members().any(|m| m.dynamic()),
        }
    }
    /// Bytes it takes where it stands.
    fn size(&self) -> usize {
        match self.element() {
            _ if self.dynamic() => 32,
            Some((e, count)) => e.size().saturating_mul(count.unwrap_or(0)),
            None if self.ty == "tuple" => self.members().map(|m| m.size()).sum(),
            None => 32,
        }
    }
}

fn length(data: &[u8]) -> Option<usize> {
    let word = data.get(..32)?;
    word[..24].iter().all(|b| *b == 0).then(|| u64::from_be_bytes(word[24..].try_into().unwrap()) as usize)
}

/// The values of consecutive ABI-encoded parameters, as Solidity literals.
fn decode(params: &[Param], data: &[u8]) -> Option<Vec<String>> {
    let mut at = 0usize;
    params
        .iter()
        .map(|p| {
            let start = if p.dynamic() { length(data.get(at..)?)? } else { at };
            at = at.checked_add(p.size())?;
            literal(p, data.get(start..)?)
        })
        .collect()
}

fn literal(p: &Param, data: &[u8]) -> Option<String> {
    if let Some((element, count)) = p.element() {
        let (count, body) = match count {
            Some(n) => (n, data),
            None => (length(data)?, data.get(32..)?),
        };
        // No more elements than the data has room for.
        if count > data.len() / 32 {
            return None;
        }
        if count == 0 {
            return Some("[]".into());
        }
        let mut all = decode(&vec![element.clone(); count], body)?;
        // Solidity takes the type of a written array from its first element.
        if element.element().is_none() && !matches!(element.ty, "address" | "bool" | "tuple") {
            all[0] = format!("{}({})", element.ty, all[0]);
        }
        return Some(format!("[{}]", all.join(", ")));
    }
    if p.ty == "tuple" {
        let members: Vec<Param> = p.members().collect();
        return Some(format!("({})", decode(&members, data)?.join(", ")));
    }
    if matches!(p.ty, "bytes" | "string") {
        let text = data.get(32..)?.get(..length(data)?)?;
        return Some(if p.ty == "bytes" { format!("hex\"{}\"", hex(text)) } else { string(text) });
    }
    let word = data.get(..32)?;
    let value = match p.ty {
        "bool" => (word[31] != 0).to_string(),
        "address" => checksummed(&word[12..]),
        "function" => format!("hex\"{}\"", hex(&word[..24])),
        t if t.starts_with("uint") => decimal(word),
        t if t.starts_with("int") && word[0] < 0x80 => decimal(word),
        t if t.starts_with("int") => {
            // Two's complement.
            let mut n: Vec<u8> = word.iter().map(|b| !b).collect();
            for b in n.iter_mut().rev() {
                *b = b.wrapping_add(1);
                if *b != 0 {
                    break;
                }
            }
            format!("-{}", decimal(&n))
        }
        t => {
            let size: usize = t.strip_prefix("bytes")?.parse().ok()?;
            format!("hex\"{}\"", hex(word.get(..size)?))
        }
    };
    Some(value)
}

fn hex(b: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    b.iter().flat_map(|b| [b >> 4, b & 15]).map(|d| char::from(DIGITS[usize::from(d)])).collect()
}

fn bytes(hex: &str) -> Option<Vec<u8>> {
    let digit = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    let pairs = hex.as_bytes().chunks(2);
    pairs.map(|p| Some(digit(p[0])? * 16 + digit(*p.get(1)?)?)).collect()
}

/// A big-endian number of any size.
fn decimal(b: &[u8]) -> String {
    let mut n = b.to_vec();
    let mut digits = vec![];
    loop {
        let mut rest = 0u32;
        for byte in n.iter_mut() {
            let v = rest * 256 + u32::from(*byte);
            (*byte, rest) = ((v / 10) as u8, v % 10);
        }
        digits.push(char::from(b'0' + rest as u8));
        if n.iter().all(|b| *b == 0) {
            return digits.iter().rev().collect();
        }
    }
}

/// A literal that gives exactly these bytes: quoted, unless they are no text.
fn string(b: &[u8]) -> String {
    let Ok(text) = std::str::from_utf8(b) else { return format!("string(bytes(hex\"{}\"))", hex(b)) };
    let mut out = String::from("\"");
    for c in text.bytes() {
        match c {
            b'"' | b'\\' => out.extend(['\\', c as char]),
            b'\n' => out.push_str("\\n"),
            b'\r' => out.push_str("\\r"),
            b'\t' => out.push_str("\\t"),
            b' '..=b'~' => out.push(c as char),
            c => out.push_str(&format!("\\x{c:02x}")),
        }
    }
    out + "\""
}

/// Solidity only takes an address literal with the capitals of EIP-55.
fn checksummed(a: &[u8]) -> String {
    let lower = hex(a);
    let hash = keccak(lower.as_bytes());
    let digit = |(i, c): (usize, char)| {
        let nibble = (hash[i / 2] >> if i % 2 == 0 { 4 } else { 0 }) & 15;
        if nibble >= 8 {
            c.to_ascii_uppercase()
        } else {
            c
        }
    };
    format!("0x{}", lower.chars().enumerate().map(digit).collect::<String>())
}

/// Keccak-256 of less than one block, which is all a checksum needs.
fn keccak(input: &[u8]) -> [u8; 32] {
    const RATE: usize = 136;
    let mut block = [0u8; 200];
    block[..input.len()].copy_from_slice(input);
    block[input.len()] ^= 1;
    block[RATE - 1] ^= 0x80;
    let mut a: [u64; 25] = std::array::from_fn(|i| u64::from_le_bytes(block[i * 8..i * 8 + 8].try_into().unwrap()));
    let mut lfsr = 1u8;
    for _ in 0..24 {
        let c: [u64; 5] = std::array::from_fn(|x| a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20]);
        for i in 0..25 {
            a[i] ^= c[(i + 4) % 5] ^ c[(i + 1) % 5].rotate_left(1);
        }
        let (mut x, mut y, mut lane) = (1, 0, a[1]);
        for t in 0..24u32 {
            (x, y) = (y, (2 * x + 3 * y) % 5);
            let next = a[x + 5 * y];
            a[x + 5 * y] = lane.rotate_left((t + 1) * (t + 2) / 2 % 64);
            lane = next;
        }
        for row in a.chunks_mut(5) {
            let r: [u64; 5] = row.try_into().unwrap();
            for x in 0..5 {
                row[x] = r[x] ^ (!r[(x + 1) % 5] & r[(x + 2) % 5]);
            }
        }
        for j in 0..7 {
            if lfsr & 1 != 0 {
                a[0] ^= 1 << ((1 << j) - 1);
            }
            lfsr = (lfsr << 1) ^ if lfsr & 0x80 != 0 { 0x71 } else { 0 };
        }
    }
    std::array::from_fn(|i| a[i / 8].to_le_bytes()[i % 8])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Recorded from Medusa 1.5.1: its output, and the two records it wrote.
    const OUT: &str = include_str!("../tests/fixtures/medusa.txt");

    fn records() -> Vec<Vec<Call>> {
        let all: Vec<Value> = serde_json::from_str(include_str!("../tests/fixtures/medusa-records.json")).unwrap();
        all.iter().map(|r| read_record(r.to_string().as_bytes()).unwrap()).collect()
    }
    fn abi() -> Vec<Value> {
        let add = json!({ "type": "function", "name": "add", "inputs": [{ "type": "uint256" }], "outputs": [] });
        vec![add]
    }
    fn judged(out: &str, stopped: bool, code: i32) -> Result<Vec<Tested>> {
        let o = Output { code, stdout: out.into(), stderr: String::new() };
        let expected = ["property_fine()".to_string(), "property_small()".into()];
        judge(&o, stopped, usize::MAX, "R", &expected, &records(), &abi())
    }

    #[test]
    fn reads_a_recorded_run() {
        let tests = judged(OUT, false, 7).unwrap();
        let seen: Vec<_> = tests.iter().map(|t| (t.name.as_str(), t.status, t.sequence.len())).collect();
        assert_eq!(seen, [("property_fine()", Status::Passed, 0), ("property_small()", Status::Failed, 2)]);
        // Two records have the same calls by the same senders: the arguments tell which is meant.
        let step = &tests[1].sequence[0];
        assert_eq!(
            (step.function.as_str(), step.sender.as_str()),
            ("add(uint256)", "0x0000000000000000000000000000000000020000")
        );
        assert_eq!(step.args, ["12388176923202319427847238480842747330935292421658478350996"]);
        // It printed block=2, time=2 for both calls, counting from block 1 and time 1.
        let delays: Vec<_> = tests[1].sequence.iter().map(|s| (s.blocks, s.time)).collect();
        assert_eq!(delays, [(1, 1), (0, 0)]);

        let mut p = Progress { seconds: 0.0, calls: 0, coverage: None, corpus: None, failed: 0 };
        assert_eq!(OUT.lines().filter(|l| read_progress(l, &mut p)).count(), 2);
        assert_eq!((p.seconds, p.calls, p.coverage, p.corpus), (3.0, 82839, Some(34), Some(1)));
        assert_eq!((duration("1h2m3s"), duration("soon")), (Some(3723.0), None));
    }

    #[test]
    fn what_was_not_said_is_no_good_news() {
        let summary = OUT.find("⇾ Fuzzer stopped").unwrap();
        // Cut off before the summary: by the user, or killed.
        let tests = judged(&OUT[..summary], true, 0).unwrap();
        assert_eq!(tests.iter().map(|t| t.status).collect::<Vec<_>>(), [Status::Error, Status::Failed]);
        // Killed while it was still shortening.
        let shrinking = &OUT[..OUT.find("⇾ [FAILED]").unwrap()];
        let tests = judged(shrinking, false, -1).unwrap();
        assert!(tests[1].status == Status::Error && tests[1].reason.as_deref().unwrap().contains("break this"));
        // Ended on its own without a summary, or with one that leaves a test out or words it otherwise.
        for out in [&OUT[..summary], "all good\n", &OUT.replace("[PASSED]", "[OK]")] {
            let e = judged(out, false, 0).err().unwrap().to_string();
            assert!(e.contains("does not know"), "{e}");
        }
        // A sequence that cannot be read is not an empty one.
        let tests = judged(&OUT.replace("sender=0x", "from=0x"), false, 7).unwrap();
        assert!(tests[1].status == Status::Failed && tests[1].reason.is_some());
        // Printed after the time was up, and shorter than what Medusa started from: it may be cut short.
        let o = Output { code: 7, stdout: OUT.into(), stderr: String::new() };
        let expected = ["property_fine()".to_string(), "property_small()".into()];
        let late = |sound| judge(&o, false, sound, "R", &expected, &records(), &abi()).unwrap().remove(1).sequence;
        assert_eq!((late(0).len(), late(1).len()), (0, 2));
        assert_eq!(late(1)[0].args, ["48069069135995927386126184478707658970207236714344230999"]);
        let gave_up = "error Failed to initialize the test chain\n‣ deploying R returned a failed status: execution reverted\n";
        assert!(judged(gave_up, false, 6).err().unwrap().to_string().contains("constructor of `R` reverts"));
    }

    #[test]
    fn how_calls_ended() {
        let f = |name: &str, types: &[&str]| {
            let inputs: Vec<Value> = types.iter().map(|t| json!({ "type": t })).collect();
            json!({ "type": "function", "name": name, "inputs": inputs })
        };
        // The order solc gives two functions of one name, and by which Medusa numbers them.
        let abi = [f("bare", &["uint256"]), f("pay", &[]), f("twice", &["uint256", "uint256"]), f("twice", &["uint256"])];
        let report = include_bytes!("../tests/fixtures/medusa-reverts.json");
        let all = ended(report, "Kinds", &abi).unwrap();
        let of = |name: &str| {
            let e = all.iter().find(|e| e.name == name).unwrap_or_else(|| panic!("{name}: {all:?}"));
            (e.calls, e.reverts, e.reason.as_deref())
        };
        assert_eq!(all.len(), 8);
        // It gave no reason. Medusa says "unknown".
        assert_eq!(of("bare(uint256)"), (9308, 9308, None));
        assert_eq!(of("pay()"), (12740, 11350, Some("no")));
        assert_eq!(of("twice(uint256,uint256)"), (17678, 0, None));
        assert_eq!(of("twice(uint256)"), (16885, 16885, Some("first")));
        // Not in the interface given here, and still said.
        assert_eq!(of("custom"), (14497, 14497, Some("Locked")));
        assert_eq!(of("overflows").2, Some("panic: arithmetic underflow/overflow"));

        for unknown in ["", "[]", "{}", r#"{"contractRevertMetrics":{"Kinds":{"functionRevertMetrics":{"bare":{"calls":1}}}}}"#] {
            assert_eq!(ended(unknown.as_bytes(), "Kinds", &abi), None, "{unknown}");
        }
        assert_eq!(ended(report, "Other", &abi), None);
    }

    #[test]
    fn writes_literals() {
        assert_eq!(string(b"a\"\\\n\x01"), "\"a\\\"\\\\\\n\\x01\"");
        assert_eq!(string("é".as_bytes()), "\"\\xc3\\xa9\"");
        assert_eq!(string(&[0xff, 0x41]), "string(bytes(hex\"ff41\"))");
        assert_eq!(decimal(&[0xff; 32]), "115792089237316195423570985008687907853269984665640564039457584007913129639935");
        // A vector of EIP-55.
        let a = bytes("5aaeb6053f3e94c9b9a09f33669435e7ef1beaed").unwrap();
        assert_eq!(checksummed(&a), "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
        let ty = |t| Param { ty: t, components: &[] };
        let word = |n: u8| {
            let mut w = [0; 32];
            w[31] = n;
            w
        };
        assert_eq!(decode(&[ty("int8")], &[0xff; 32]).unwrap(), ["-1"]);
        assert_eq!(decode(&[ty("uint8[]")], &[word(32), word(0)].concat()).unwrap(), ["[]"]);
        // Lengths and offsets come from the fuzzer's data, and may be anything.
        assert_eq!(decode(&[ty("uint256[]")], &[word(32), [0xff; 32]].concat()), None);
        assert_eq!(decode(&[ty("bytes")], &word(200)), None);
    }
}
