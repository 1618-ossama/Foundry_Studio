//! Against a real Echidna and crytic-compile. Each test passes with a notice where they are not installed.

use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use studio_core::{Config, Studio, StudioError};

type Events = Arc<Mutex<Vec<(String, Value)>>>;

const CONTRACTS: &str = r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// Breaks after `first` and then `second` with more than 10, and no sooner.
contract Sequence {
    uint8 stage;
    function first() public { if (stage == 0) stage = 1; }
    function second(uint8 a) public { if (stage == 1 && a > 10) stage = 2; }
    function echidna_low() public view returns (bool) { return stage < 2; }
    function property_holds() public pure returns (bool) { return true; }
}

contract Asserting {
    uint8 count;
    function step(uint8 a) public { if (a > 200) count++; assert(count < 2); }
    function harmless(uint8) public pure {}
}

contract Both {
    uint8 n;
    function set(uint8 a) public { n = a; }
    function property_of(uint8 a) public pure returns (bool) { assert(a < 100); return true; }
    function property_low() public view returns (bool) { return n < 10; }
    function echidna_low() public view returns (bool) { return n < 10; }
}

contract Payable {
    bool paid;
    function pay() public payable { if (msg.value >= 1000) paid = true; }
    function property_unpaid() public view returns (bool) { return !paid; }
}

contract Senders {
    address owner;
    bool taken;
    function claim() public { if (owner == address(0)) owner = msg.sender; }
    function take() public { if (owner != address(0) && msg.sender != owner) taken = true; }
    function property_kept() public view returns (bool) { return !taken; }
}

contract Timed {
    uint256 immutable born = block.timestamp;
    uint256 immutable first = block.number;
    bool late;
    function go() public { if (block.timestamp > born + 2 weeks && block.number > first + 100) late = true; }
    function property_early() public view returns (bool) { return !late; }
}

struct Pair { uint8 a; string b; }

contract Kinds {
    bool hit;
    function kinds(
        int64 i, bytes memory b, bytes4 f, string memory s, address who, uint8[2] memory arr,
        uint16[] memory dyn, Pair memory pair, bool q
    ) public {
        if (i < -3 && b.length > 1 && bytes(s).length > 1 && dyn.length > 0 && pair.a > 1) hit = true;
    }
    function property_miss() public view returns (bool) { return !hit; }
}

/// Every array it is given is counted, so shrinking a failure takes long.
contract Slow {
    uint256 n;
    uint256[] seen;
    function add(uint256[] memory a) public { n++; seen.push(a.length); }
    function noop(uint256, bytes memory) public {}
    function property_few() public view returns (bool) { return n < 60; }
}

contract Fine {
    uint256 x;
    function set(uint256 a) public { x = a; }
    function property_fine() public pure returns (bool) { return true; }
}

contract Born {
    function property_false() public pure returns (bool) { return false; }
}

interface Cheats { function ffi(string[] calldata) external returns (bytes memory); }

/// Writes a file if FFI is allowed.
contract Outsider {
    function property_outside() public returns (bool) {
        string[] memory command = new string[](2);
        command[0] = "touch";
        command[1] = "MARKER";
        Cheats(address(uint160(uint256(keccak256("hevm cheat code"))))).ffi(command);
        return true;
    }
}

/// Holds as long as a run starts from what the interface's generated test sets up.
contract Start {
    address deployer = msg.sender;
    uint256 number = block.number;
    uint256 time = block.timestamp;
    function poke() public {}
    function property_start() public view returns (bool) {
        return block.chainid == 1 && number == 4370000 && time == 1524785992 && deployer == address(0x30000)
            && address(this) == 0x00a329c0648769A73afAc7F9381E08FB43dBEA72 && msg.sender == address(0x10000)
            && address(this).balance == 0 && deployer.balance == 0xffffffff && address(0x20000).balance == 0xffffffff;
    }
}

contract Silent { function set(uint256) public {} }
contract Needs { constructor(uint256) {} function property_a() public pure returns (bool) { return true; } }
contract Refuses { constructor() { require(false); } function property_a() public pure returns (bool) { return true; } }
library Outside { function one() external pure returns (uint256) { return 1; } }
contract Linked { function property_a() public pure returns (bool) { return Outside.one() == 1; } }
abstract contract Half { function property_a() public virtual returns (bool); }
"#;

struct Project {
    s: Arc<Studio>,
    events: Events,
    root: PathBuf,
    data: PathBuf,
    _dir: tempfile::TempDir,
}

/// `None`, with a notice, if the fuzzer is not there.
fn project() -> Option<Project> {
    let dir = tempfile::tempdir().unwrap();
    let events: Events = Default::default();
    let e = events.clone();
    let sink = Arc::new(move |t: &str, v: Value| e.lock().unwrap().push((t.into(), v)));
    let data = dir.path().join("data");
    let s = Studio::new(Config { data_dir: data.clone(), bundled_tools: None }, sink).unwrap();
    let status = s.call("fuzzers.status", Value::Null).unwrap();
    let missing = |name: &str| status.as_array().unwrap().iter().any(|t| t["name"] == name && t["path"].is_null());
    if missing("echidna") || missing("crytic-compile") {
        println!("SKIPPED: echidna is not installed");
        return None;
    }
    // A space, as Echidna is told where the build is.
    let root = dir.path().join("a project");
    std::fs::create_dir_all(root.join("test")).unwrap();
    std::fs::write(root.join("foundry.toml"), "[profile.default]\nsrc = \"src\"\ntest = \"test\"\nffi = true\n").unwrap();
    let marker = dir.path().join("ran");
    std::fs::write(root.join("test/C.sol"), CONTRACTS.replace("MARKER", marker.to_str().unwrap())).unwrap();
    let opened = s.call("project.open", json!({ "path": root })).unwrap();
    let root = PathBuf::from(opened["root"].as_str().unwrap_or(root.to_str().unwrap()));
    let p = s.call("project.powers", Value::Null).unwrap();
    s.call("project.trust", json!({ "root": p["root"], "powers": p["powers"] })).unwrap();
    Some(Project { s, events, root, data, _dir: dir })
}

fn request(contract: &str) -> Value {
    json!({
        "tool": "echidna", "contract": contract, "source": "test/C.sol", "mode": "property",
        "seconds": 6, "workers": 2, "sequence": 30, "corpus": false,
    })
}

impl Project {
    fn run(&self, contract: &str, change: Value) -> Value {
        self.try_run(contract, change).unwrap_or_else(|e| panic!("{contract}: {e:?}"))
    }

    fn try_run(&self, contract: &str, change: Value) -> Result<Value, StudioError> {
        let mut p = request(contract);
        for (k, v) in change.as_object().unwrap() {
            p[k] = v.clone();
        }
        self.s.call("fuzzers.run", p)
    }

    /// Everything in the project, to see that nothing was written there.
    fn files(&self) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut all = BTreeMap::new();
        walk(&self.root, &mut all);
        all
    }

    fn printed(&self, what: &str) -> Vec<String> {
        let events = self.events.lock().unwrap();
        let lines = events.iter().filter(|e| e.0 == "job:lines").flat_map(|e| e.1["lines"].as_array().unwrap());
        lines.filter_map(Value::as_str).filter(|l| l.contains(what)).map(String::from).collect()
    }

    /// What the contract with FFI would write.
    fn marker(&self) -> PathBuf {
        self.data.with_file_name("ran")
    }

    fn nothing_is_left(&self) {
        let scratch: Vec<_> = std::fs::read_dir(&self.data)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("scratch-"))
            .collect();
        assert!(scratch.is_empty(), "{scratch:?}");
        let running: Vec<_> = std::fs::read_dir("/proc")
            .unwrap()
            .flatten()
            .filter(|e| std::fs::read_link(e.path().join("cwd")).is_ok_and(|d| d.starts_with(&self.data)))
            .map(|e| e.file_name())
            .collect();
        assert!(running.is_empty(), "still running: {running:?}");
    }
}

fn walk(dir: &Path, all: &mut BTreeMap<PathBuf, Vec<u8>>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if e.path().is_dir() {
            walk(&e.path(), all);
        } else {
            all.insert(e.path(), std::fs::read(e.path()).unwrap_or_default());
        }
    }
}

fn test<'a>(result: &'a Value, name: &str) -> &'a Value {
    let found = result["tests"].as_array().unwrap().iter().find(|t| t["name"] == name);
    found.unwrap_or_else(|| panic!("no {name} in {result:#}"))
}

fn calls(test: &Value) -> Vec<&str> {
    test["sequence"].as_array().unwrap().iter().map(|s| s["function"].as_str().unwrap()).filter(|f| !f.is_empty()).collect()
}

fn number(v: &Value) -> u128 {
    v.as_str().map_or_else(|| v.as_u64().unwrap().into(), |s| s.parse().unwrap())
}

fn account(n: u32) -> String {
    format!("0x{n:040x}")
}

#[test]
fn a_sequence_both_prefixes_and_nothing_left_behind() {
    let Some(p) = project() else { return };
    let before = p.files();
    let r = p.run("Sequence", json!({}));
    println!("{r:#}");

    let broken = test(&r, "echidna_low()");
    assert_eq!(broken["status"], "failed");
    assert_eq!(broken["reason"], "Returned false");
    assert_eq!(calls(broken), ["first()", "second(uint8)"], "{broken:#}");
    let second = broken["sequence"].as_array().unwrap().iter().find(|s| s["function"] == "second(uint8)").unwrap();
    assert!(number(&second["args"][0]) > 10);
    assert!([0x10000, 0x20000, 0x30000].map(account).contains(&second["sender"].as_str().unwrap().to_string()));
    assert_eq!(test(&r, "property_holds()")["status"], "passed");
    assert_eq!(test(&r, "property_holds()")["sequence"], json!([]));
    assert_eq!(r["tests"].as_array().unwrap().len(), 2);

    assert_eq!(r["stopped"], false);
    assert!(r["calls"].as_u64().unwrap() > 100 && r["coverage"].as_u64().unwrap() > 0 && r["corpus"].as_u64().unwrap() > 0);
    let lcov = r["lcov"].as_str().unwrap();
    assert!(lcov.contains("SF:test/C.sol\n") && lcov.contains("DA:"), "{lcov}");
    // With nothing to shrink, the time limit is the end.
    assert!(r["seconds"].as_f64().unwrap() < 11.0, "{r:#}");
    assert_eq!(p.files(), before);
    p.nothing_is_left();
}

#[test]
fn assertions_value_senders_and_time() {
    let Some(p) = project() else { return };
    let r = p.run("Asserting", json!({ "mode": "assertion" }));
    let step = test(&r, "step(uint8)");
    assert_eq!((&step["status"], &step["reason"]), (&json!("failed"), &json!("Assertion failed")), "{r:#}");
    assert_eq!(calls(step), ["step(uint8)", "step(uint8)"]);
    assert!(step["sequence"].as_array().unwrap().iter().filter(|s| s["function"] != "").all(|s| number(&s["args"][0]) > 200));
    assert_eq!(test(&r, "harmless(uint8)")["status"], "passed");
    assert_eq!(r["tests"].as_array().unwrap().len(), 2);
    // Echidna cannot say how its calls ended.
    assert!(r["functions"].is_null(), "{r:#}");

    // Properties are for the other mode. What only has such a name is a function like any other.
    let r = p.run("Both", json!({ "mode": "assertion" }));
    let mut seen: Vec<(&str, &str)> =
        r["tests"].as_array().unwrap().iter().map(|t| (t["name"].as_str().unwrap(), t["status"].as_str().unwrap())).collect();
    seen.sort_unstable();
    assert_eq!(seen, [("property_of(uint8)", "failed"), ("set(uint8)", "passed")], "{r:#}");

    let r = p.run("Payable", json!({}));
    let t = test(&r, "property_unpaid()");
    assert_eq!(calls(t), ["pay()"], "{r:#}");
    assert!(number(&t["sequence"].as_array().unwrap().last().unwrap()["value"]) >= 1000, "{r:#}");

    let r = p.run("Senders", json!({}));
    let t = test(&r, "property_kept()");
    assert_eq!(calls(t), ["claim()", "take()"], "{r:#}");
    let by: Vec<&str> =
        t["sequence"].as_array().unwrap().iter().filter(|s| s["function"] != "").map(|s| s["sender"].as_str().unwrap()).collect();
    assert_ne!(by[0], by[1], "{r:#}");

    let r = p.run("Timed", json!({}));
    let t = test(&r, "property_early()");
    let steps = t["sequence"].as_array().unwrap();
    let passed = |key: &str| steps.iter().map(|s| number(&s[key])).sum::<u128>();
    assert!(passed("time") > 14 * 86400 && passed("blocks") > 100, "{r:#}");
    // One step cannot wait that long, so some of it passes in steps of its own or between calls.
    assert!(steps.len() > 1 && steps.iter().all(|s| number(&s["time"]) <= 3 * 604800), "{r:#}");

    let r = p.run("Born", json!({}));
    let t = test(&r, "property_false()");
    assert_eq!((&t["status"], &t["sequence"]), (&json!("failed"), &json!([])), "{r:#}");
    assert!(t["reason"].as_str().unwrap().contains("without any call"), "{r:#}");
    p.nothing_is_left();
}

/// The literals are put into Solidity and compiled: called with them, the contract does what Echidna saw.
#[test]
fn arguments_are_solidity_literals() {
    let Some(p) = project() else { return };
    let r = p.run("Kinds", json!({ "seconds": 12 }));
    let t = test(&r, "property_miss()");
    assert_eq!(t["status"], "failed", "{r:#}");
    let call = t["sequence"].as_array().unwrap().iter().find(|s| s["function"] != "").unwrap();
    assert_eq!(call["function"], "kinds(int64,bytes,bytes4,string,address,uint8[2],uint16[],(uint8,string),bool)", "{r:#}");
    let a: Vec<&str> = call["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
    println!("{a:#?}");
    let items = |list: &str| list[1..list.len() - 1].split(", ").map(String::from).collect::<Vec<_>>();
    let arr = items(a[5]);
    let dynamic = items(a[6]);
    let (number_of, text_of) = a[7][1..a[7].len() - 1].split_once(", ").unwrap();
    let pushes: Vec<String> = dynamic.iter().enumerate().map(|(i, v)| format!("dyn[{i}] = {v};")).collect();
    let replay = format!(
        r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "./C.sol";
contract Replay {{
    function test_replay() public {{
        Kinds k = new Kinds();
        uint16[] memory dyn = new uint16[]({n});
        {pushes}
        k.kinds({i}, {b}, {f}, {s}, {who}, [uint8({x}), {y}], dyn, Pair({number_of}, {text_of}), {q});
        require(!k.property_miss(), "not reproduced");
    }}
}}
"#,
        n = dynamic.len(),
        pushes = pushes.join("\n        "),
        i = a[0],
        b = a[1],
        f = a[2],
        s = a[3],
        who = a[4],
        x = arr[0],
        y = arr[1],
        q = a[8],
    );
    std::fs::write(p.root.join("test/Replay.t.sol"), &replay).unwrap();
    let out = p.s.call("forge.test", json!({ "matchContract": "Replay" })).unwrap();
    assert_eq!(out["test/Replay.t.sol:Replay"]["test_results"]["test_replay()"]["status"], "Success", "{replay}\n{out:#}");
}

#[test]
fn a_corpus_is_kept_and_replayed_but_old_failures_are_not_reported() {
    let Some(p) = project() else { return };
    let kept = p.root.join("cache/studio-fuzz/echidna/Sequence/coverage");
    let before = p.files();
    p.run("Sequence", json!({ "corpus": true }));
    let entries = std::fs::read_dir(&kept).unwrap().count();
    assert!(entries > 0);
    // Only the corpus is new in the project.
    let added: Vec<PathBuf> = p.files().keys().filter(|f| !before.contains_key(*f)).cloned().collect();
    assert!(added.iter().all(|f| f.starts_with(&kept)), "{added:?}");

    p.events.lock().unwrap().clear();
    let again = p.run("Sequence", json!({ "corpus": true }));
    let loaded = p.printed("transaction sequences from corpus/coverage");
    assert!(loaded[0].contains(&format!("Loaded {entries} ")), "{loaded:?}");
    assert_eq!(calls(test(&again, "echidna_low()")), ["first()", "second(uint8)"]);

    // Fixed: what the corpus holds no longer breaks anything.
    let fixed = CONTRACTS.replace("return stage < 2;", "return stage < 3;");
    std::fs::write(p.root.join("test/C.sol"), fixed).unwrap();
    let r = p.run("Sequence", json!({ "corpus": true, "seconds": 3 }));
    assert!(r["tests"].as_array().unwrap().iter().all(|t| t["status"] == "passed"), "{r:#}");

    // A link would lead the writes elsewhere.
    let elsewhere = tempfile::tempdir().unwrap();
    std::fs::remove_dir_all(p.root.join("cache/studio-fuzz")).unwrap();
    std::os::unix::fs::symlink(elsewhere.path(), p.root.join("cache/studio-fuzz")).unwrap();
    let e = p.try_run("Sequence", json!({ "corpus": true })).unwrap_err();
    assert!(e.to_string().contains("holds a link"), "{e}");
    assert_eq!(std::fs::read_dir(elsewhere.path()).unwrap().count(), 0);
    p.nothing_is_left();
}

/// Cancels the Echidna job as soon as `when` says so of the progress.
fn cancel_when(p: &Project, when: impl Fn(&Value) -> bool + Send + 'static) -> std::thread::JoinHandle<Instant> {
    let (s, events) = (p.s.clone(), p.events.clone());
    std::thread::spawn(move || {
        let end = Instant::now() + Duration::from_secs(60);
        loop {
            assert!(Instant::now() < end, "no such progress");
            let id = {
                let events = events.lock().unwrap();
                let seen = events.iter().any(|e| e.0 == "fuzzer:progress" && when(&e.1));
                seen.then(|| {
                    events.iter().rev().find(|e| e.0 == "job:start" && e.1["tool"] == "echidna").unwrap().1["id"].clone()
                })
            };
            if let Some(id) = id {
                s.call("job.cancel", json!({ "id": id })).unwrap();
                return Instant::now();
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    })
}

#[test]
fn a_cancelled_run_keeps_what_it_found() {
    let Some(p) = project() else { return };
    let cancel = cancel_when(&p, |v| v["calls"].as_u64() > Some(0));
    let r = p.run("Fine", json!({ "seconds": 120 }));
    assert!(cancel.join().unwrap().elapsed() < Duration::from_secs(8));
    assert_eq!(r["stopped"], true, "{r:#}");
    assert_eq!(test(&r, "property_fine()")["status"], "passed");
    assert!(r["calls"].as_u64().unwrap() > 0 && r["seconds"].as_f64().unwrap() < 30.0, "{r:#}");

    // While it is still shrinking.
    p.events.lock().unwrap().clear();
    let cancel = cancel_when(&p, |v| v["failed"].as_u64() > Some(0));
    let r = p.run("Slow", json!({ "seconds": 120, "sequence": 300 }));
    cancel.join().unwrap();
    let t = test(&r, "property_few()");
    assert_eq!((&r["stopped"], &t["status"]), (&json!(true), &json!("failed")), "{r:#}");
    assert!(t["reason"].as_str().unwrap().contains("not shrunk to the end"), "{t:#}");
    assert!(calls(t).iter().filter(|f| **f == "add(uint256[])").count() >= 60);
    p.nothing_is_left();
}

#[test]
fn the_time_limit_holds_while_it_shrinks() {
    let Some(p) = project() else { return };
    let start = Instant::now();
    let r = p.run("Slow", json!({ "seconds": 4, "sequence": 300 }));
    // Four seconds, ten in reserve, and building the project.
    assert!(start.elapsed() < Duration::from_secs(30), "{:?}", start.elapsed());
    assert!(r["seconds"].as_f64().unwrap() < 20.0, "{r:#}");
    let t = test(&r, "property_few()");
    assert_eq!((&r["stopped"], &t["status"]), (&json!(false), &json!("failed")), "{r:#}");
    assert!(t["reason"].as_str().unwrap().contains("not shrunk to the end"), "{t:#}");
    assert!(r["calls"].as_u64().unwrap() > 0, "{r:#}");
    p.nothing_is_left();
}

/// The project's foundry.toml allows FFI, which is not the fuzzer's business.
#[test]
fn ffi_is_off() {
    let Some(p) = project() else { return };
    let r = p.run("Outsider", json!({ "seconds": 3 }));
    let t = test(&r, "property_outside()");
    assert!(!p.marker().exists(), "a program ran: {r:#}");
    assert_ne!(t["status"], "passed", "{r:#}");
    println!("{t:#}");
}

#[test]
fn a_run_starts_where_the_generated_test_does() {
    let Some(p) = project() else { return };
    let r = p.run("Start", json!({ "seconds": 3 }));
    assert_eq!(test(&r, "property_start()")["status"], "passed", "{r:#}");
    // Every setting of ours is one that it knows.
    assert_eq!(p.printed("unused option"), Vec::<String>::new());
}

#[test]
fn what_cannot_be_run_is_said_in_words() {
    let Some(p) = project() else { return };
    let before = p.files();
    for (contract, change, words) in [
        ("Nothing", json!({}), "No contract `Nothing`"),
        ("Fine", json!({ "source": "test/Other.sol" }), "`Fine` is not in `test/Other.sol`"),
        ("Silent", json!({}), "no property"),
        ("Needs", json!({}), "needs arguments"),
        ("Refuses", json!({}), "could not deploy"),
        ("Linked", json!({}), "library that is not linked"),
        ("Half", json!({}), "cannot be deployed"),
    ] {
        let e = p.try_run(contract, change).unwrap_err().to_string();
        assert!(e.contains(words), "{contract}: {e}");
    }
    // The unlinked library of another contract is no obstacle.
    let r = p.run("Born", json!({}));
    assert_eq!(test(&r, "property_false()")["status"], "failed");
    assert_eq!(p.files(), before);
    p.nothing_is_left();
}
