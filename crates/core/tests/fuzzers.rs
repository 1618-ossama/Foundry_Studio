//! Runs the optional fuzzers for real, where they are installed.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use studio_core::{Config, Studio, StudioError};

/// A fuzzer takes the processors it is given: one run at a time.
static ONE: Mutex<()> = Mutex::new(());

type Events = Arc<Mutex<Vec<(String, Value)>>>;

struct World {
    dir: tempfile::TempDir,
    s: Arc<Studio>,
    events: Events,
    _one: MutexGuard<'static, ()>,
}

/// A trusted project with these sources, or nothing if the tool is missing.
fn world(tool: &str, sources: &[(&str, &str)]) -> Option<World> {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let events: Events = Default::default();
    let e = events.clone();
    let sink = Arc::new(move |t: &str, v: Value| e.lock().unwrap().push((t.into(), v)));
    let s = Studio::new(Config { data_dir: dir.path().join("data"), bundled_tools: None }, sink).unwrap();
    let status = s.call("fuzzers.status", Value::Null).unwrap();
    for name in [tool, "crytic-compile"] {
        if !status.as_array().unwrap().iter().any(|t| t["name"] == name && t["version"].is_string()) {
            eprintln!("SKIPPED: {name} is not installed");
            return None;
        }
    }
    let w = World { dir, s, events, _one };
    std::fs::create_dir_all(w.root().join("src")).unwrap();
    std::fs::write(w.root().join("foundry.toml"), "[profile.default]\nvia_ir = true\nffi = true\n").unwrap();
    for (path, code) in sources {
        w.write(path, code);
    }
    w.s.call("project.open", json!({ "path": w.root() })).unwrap();
    let p = w.s.call("project.powers", Value::Null).unwrap();
    w.s.call("project.trust", json!({ "root": p["root"], "powers": p["powers"] })).unwrap();
    Some(w)
}

impl World {
    fn root(&self) -> PathBuf {
        self.dir.path().canonicalize().unwrap().join("p")
    }
    fn write(&self, path: &str, code: &str) {
        let full = self.root().join(path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(full, format!("// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n{code}\n")).unwrap();
    }
    /// Nothing may be left of a run: no scratch folder, no process working in one.
    fn run(&self, params: Value) -> Result<Value, StudioError> {
        let mut p = json!({ "tool": "medusa", "source": "src/A.sol", "mode": "property", "seconds": 6, "workers": 2, "sequence": 20, "corpus": false });
        p.as_object_mut().unwrap().extend(params.as_object().unwrap().clone());
        let out = self.s.call("fuzzers.run", p);
        let data = self.dir.path().canonicalize().unwrap().join("data");
        let left: Vec<String> =
            std::fs::read_dir(&data).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(!left.iter().any(|n| n.starts_with("scratch-")), "{left:?}");
        let running = std::fs::read_dir("/proc").unwrap().flatten().filter_map(|p| std::fs::read_link(p.path().join("cwd")).ok());
        assert_eq!(running.filter(|cwd| cwd.starts_with(&data)).count(), 0);
        out
    }
    fn error(&self, params: Value) -> String {
        self.run(params).unwrap_err().to_string()
    }
    fn files(&self) -> Vec<PathBuf> {
        fn walk(d: &Path, all: &mut Vec<PathBuf>) {
            for e in std::fs::read_dir(d).unwrap().flatten() {
                match e.file_type().unwrap().is_dir() {
                    true => walk(&e.path(), all),
                    false => all.push(e.path()),
                }
            }
        }
        let mut all = vec![];
        walk(&self.root(), &mut all);
        all.sort();
        all
    }
}

fn test<'a>(result: &'a Value, name: &str) -> &'a Value {
    result["tests"].as_array().unwrap().iter().find(|t| t["name"] == name).unwrap_or_else(|| panic!("{name}: {result:#}"))
}

fn address(n: u32) -> String {
    format!("0x{n:040x}")
}

const PROPS: &str = r#"
contract Props {
    uint256 public total; uint256 public paid; bool claimed; bool late_; uint256 start = block.timestamp;
    function add(uint256 a) public { total += a % 1000; }
    function pay() public payable { paid += msg.value; }
    function claim() public { if (msg.sender == address(0x20000)) claimed = true; }
    function late() public { if (block.timestamp > start + 1000) late_ = true; }
    function property_small() public view returns (bool) { return total < 1500; }
    function property_unpaid() public view returns (bool) { return paid == 0; }
    function property_unclaimed() public view returns (bool) { return !claimed; }
    function property_early() public view returns (bool) { return !late_; }
    function echidna_holds() public view returns (bool) { return total >= 0; }
}"#;

#[test]
fn medusa_finds_the_shortest_sequences() {
    let Some(w) = world("medusa", &[("src/A.sol", PROPS)]) else { return };
    let before = w.files();
    let r = w.run(json!({ "contract": "Props" })).unwrap();
    assert_eq!(w.files(), before, "nothing is written into the project");
    assert_eq!(r["stopped"], false);
    assert!(r["calls"].as_u64().unwrap() > 0 && r["coverage"].as_u64().unwrap() > 0, "{r:#}");
    assert!(r["lcov"].as_str().unwrap().contains("SF:src/A.sol\n"), "{}", r["lcov"]);
    assert_eq!(test(&r, "echidna_holds()")["status"], "passed");
    let steps = |name: &str| {
        let t = test(&r, name);
        assert_eq!(t["status"], "failed", "{t}");
        t["sequence"].as_array().unwrap().clone()
    };
    let small = steps("property_small()");
    let sum: u64 = small
        .iter()
        .map(|s| {
            assert_eq!(s["function"], "add(uint256)");
            // The remainder by 1000 of a number too large for any type here.
            s["args"][0].as_str().unwrap().bytes().fold(0, |m, d| (m * 10 + u64::from(d - b'0')) % 1000)
        })
        .sum();
    assert!(small.len() == 2 && sum >= 1500, "{small:?}");
    let paid = steps("property_unpaid()");
    assert!(paid.len() == 1 && paid[0]["function"] == "pay()" && paid[0]["value"] != "0", "{paid:?}");
    let claimed = steps("property_unclaimed()");
    assert_eq!((claimed.len(), &claimed[0]["sender"]), (1, &json!(address(0x20000))), "{claimed:?}");
    let late = steps("property_early()");
    // Medusa leaves out calls that are not needed. One that only waits is needed if the others do not wait long enough,
    // and the last one is the call itself.
    let waits: Vec<u64> = late.iter().map(|s| s["time"].as_u64().unwrap()).collect();
    let all: u64 = waits.iter().sum();
    assert!(late.last().unwrap()["function"] == "late()" && all > 1000, "{late:?}");
    assert!(waits[..waits.len() - 1].iter().all(|t| all - t <= 1000), "{late:?}");
    let events = w.events.lock().unwrap();
    let progress: Vec<&Value> = events.iter().filter(|e| e.0 == "fuzzer:progress").map(|e| &e.1).collect();
    assert!(progress.iter().any(|p| p["calls"].as_u64().unwrap() > 0 && p["failed"] == 4), "{progress:?}");
}

#[test]
fn medusa_checks_assertions() {
    let code = "contract Asserts { uint256 public seen; function low(uint8 x) public pure { assert(x < 200); } function fine() public { seen++; } }";
    let Some(w) = world("medusa", &[("src/A.sol", code)]) else { return };
    let r = w.run(json!({ "contract": "Asserts", "mode": "assertion" })).unwrap();
    let low = test(&r, "low(uint8)");
    assert_eq!((&low["status"], low["sequence"].as_array().unwrap().len()), (&json!("failed"), 1), "{r:#}");
    assert!(low["sequence"][0]["args"][0].as_str().unwrap().parse::<u8>().unwrap() >= 200);
    assert_eq!((&test(&r, "fine()")["status"], &test(&r, "seen()")["status"]), (&json!("passed"), &json!("passed")));
}

const KINDS: &str = r#"
enum Color { Red, Green, Blue }
interface IThing { function x() external; }
contract Kinds {
    struct S { uint8 a; bytes b; string c; int16[2] d; }
    bool a_; bool b_; bool c_; bool d_; bool e_; bool f_; bool g_; bool h_; bool i_;
    function who(address x, IThing y) public { if (uint160(x) > 0 && address(y) != address(0)) a_ = true; }
    function sel(bytes4 x, bytes2[2] memory y) public { if (x != 0 && y[0] != y[1]) b_ = true; }
    function raw(bytes memory x) public { if (x.length > 3) c_ = true; }
    function text(string memory x, string[2] memory y) public { if (bytes(x).length > 3 && bytes(y[1]).length > 1) d_ = true; }
    function neg(int256 n, int8 m) public { if (n < -5 && m < 0) e_ = true; }
    function many(uint256[] memory xs) public { if (xs.length > 1) f_ = true; }
    function record(S memory s) public { if (s.b.length > 0 && s.d[0] < 0) g_ = true; }
    function color(Color c) public { if (c == Color.Blue) h_ = true; }
    function flag(bool y) public { if (y) i_ = true; }
    function property_who() public view returns (bool) { return !a_; }
    function property_sel() public view returns (bool) { return !b_; }
    function property_raw() public view returns (bool) { return !c_; }
    function property_text() public view returns (bool) { return !d_; }
    function property_neg() public view returns (bool) { return !e_; }
    function property_many() public view returns (bool) { return !f_; }
    function property_record() public view returns (bool) { return !g_; }
    function property_color() public view returns (bool) { return !h_; }
    function property_flag() public view returns (bool) { return !i_; }
}"#;

/// The arguments are right if a Forge test written from them breaks the same properties.
#[test]
fn medusa_arguments_are_solidity() {
    let Some(w) = world("medusa", &[("src/A.sol", KINDS)]) else { return };
    let r = w.run(json!({ "contract": "Kinds", "seconds": 8 })).unwrap();
    let mut replay = String::from("import \"../src/A.sol\";\ncontract ReplayTest {\n");
    for t in r["tests"].as_array().unwrap() {
        assert_eq!(t["status"], "failed", "{t}");
        let name = t["name"].as_str().unwrap().trim_end_matches("()");
        replay.push_str(&format!("function test_{name}() public {{ Kinds k = new Kinds();\n"));
        for s in t["sequence"].as_array().unwrap() {
            let function = s["function"].as_str().unwrap().split('(').next().unwrap();
            let mut args: Vec<String> = s["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().into()).collect();
            // Solidity cannot write an enum's value that it does not have. The call reverted, and Medusa had no time left to
            // drop it.
            if function == "color" && args[0].parse::<u8>().unwrap() > 2 {
                continue;
            }
            // The arguments are plain values: the test has to name the types of the project's own.
            match function {
                "who" => args[1] = format!("IThing({})", args[1]),
                "color" => args[0] = format!("Color({})", args[0]),
                "record" => args[0] = format!("Kinds.S{}", args[0]),
                _ => {}
            }
            // There is no way to write a dynamic array in place.
            if function == "many" {
                let n = args[0].split(", ").count();
                replay.push_str(&format!("uint256[{n}] memory f = {}; uint256[] memory d = new uint256[]({n}); for (uint256 i; i < {n}; i++) d[i] = f[i];\n", args[0]));
                args[0] = "d".into();
            }
            replay.push_str(&format!("k.{function}({});\n", args.join(", ")));
        }
        replay.push_str(&format!("assert(!k.{name}()); }}\n"));
    }
    replay.push('}');
    w.write("test/Replay.t.sol", &replay);
    let out = w.s.call("forge.test", json!({})).unwrap_or_else(|e| {
        panic!(
            "{}",
            e.to_json()["detail"].as_str().unwrap_or_default().chars().filter(|c| *c != 0 as char).take(1500).collect::<String>()
        )
    });
    let results = out["test/Replay.t.sol:ReplayTest"]["test_results"].as_object().unwrap_or_else(|| panic!("{out:#}\n{replay}"));
    assert_eq!(results.len(), 9, "{replay}");
    assert!(results.values().all(|r| r["status"] == "Success"), "{out:#}\n{replay}");
}

#[test]
fn medusa_keeps_a_corpus_and_reports_only_what_still_fails() {
    let flip = |limit: u32| {
        format!("contract Flip {{ uint256 n; function up() public {{ n++; }} function property_low() public view returns (bool) {{ return n < {limit}; }} }}")
    };
    let Some(w) = world("medusa", &[("src/A.sol", &flip(3))]) else { return };
    let run = || w.run(json!({ "contract": "Flip", "corpus": true, "seconds": 3 })).unwrap();
    assert_eq!(test(&run(), "property_low()")["status"], "failed");
    let corpus = w.root().join("cache/studio-fuzz/medusa/Flip");
    let count = |d: &str| std::fs::read_dir(corpus.join(d)).map_or(0, |e| e.count());
    let (sequences, failures) = (count("call_sequences"), count("test_results"));
    assert!(sequences > 0 && failures > 0);
    w.write("src/A.sol", &flip(1000));
    let r = run();
    assert_eq!(test(&r, "property_low()")["status"], "passed", "{r:#}");
    assert!(count("call_sequences") >= sequences && count("test_results") == failures, "kept");
    assert_eq!(r["functions"][0]["name"], "up()", "{r:#}");
    let left = ["revert_report.json", "revert_report.html"].map(|f| corpus.join("coverage").join(f).exists());
    assert_eq!(left, [false; 2], "what is in the answer is not kept with the corpus");

    // A link in it could lead a write anywhere.
    let victim = w.dir.path().join("victim");
    std::fs::write(&victim, "keep").unwrap();
    std::fs::remove_file(corpus.join("coverage/lcov.info")).unwrap();
    std::os::unix::fs::symlink(&victim, corpus.join("coverage/lcov.info")).unwrap();
    let linked = || w.error(json!({ "contract": "Flip", "corpus": true }));
    assert!(linked().contains("link"));
    std::fs::remove_dir_all(w.root().join("cache/studio-fuzz")).unwrap();
    std::fs::create_dir(w.dir.path().join("elsewhere")).unwrap();
    std::os::unix::fs::symlink(w.dir.path().join("elsewhere"), w.root().join("cache/studio-fuzz")).unwrap();
    assert!(linked().contains("link"));
    assert_eq!(std::fs::read_dir(w.dir.path().join("elsewhere")).unwrap().count(), 0, "nothing is made behind the link");
    assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep");
}

#[test]
fn medusa_says_how_the_calls_ended() {
    let code = r#"
contract Shut {
    error Closed(uint256 until);
    bool open; uint256 public n;
    function put(uint256 x) public { if (!open) revert Closed(7); n = x; }
    function put(uint256 x, bool) public { if (x % 2 == 1) n = 0; }
    function take() public { require(n > 0); n--; }
    function property_small() public view returns (bool) { return n < 5; }
    function optimize_n() public view returns (int256) { return int256(n); }
    function property_of(uint256 x) public view returns (bool) { return x != n; }
    function check() public view { assert(n < 5); }
}"#;
    let Some(w) = world("medusa", &[("src/A.sol", code)]) else { return };
    let ended = |mode: &str| {
        let r = w.run(json!({ "contract": "Shut", "mode": mode, "seconds": 3 })).unwrap();
        let tests: Vec<&str> = r["tests"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        match mode {
            "property" => assert_eq!(tests, ["property_small()"]),
            // What judges is not itself looked at for failed assertions.
            _ => assert_eq!(tests, ["check()", "n()", "property_of(uint256)", "put(uint256)", "put(uint256,bool)", "take()"]),
        }
        assert!(r["tests"].as_array().unwrap().iter().all(|t| t["status"] == "passed"), "{r:#}");
        let of = |name: &str| {
            let f = r["functions"].as_array().unwrap().iter().find(|f| f["name"] == name);
            f.map(|f| (f["calls"].as_u64().unwrap(), f["reverts"].as_u64().unwrap(), f["reason"].clone()))
        };
        let (calls, reverts, reason) = of("put(uint256)").unwrap();
        assert!(calls > 0 && calls == reverts && reason == "Closed", "{r:#}");
        let (calls, reverts, reason) = of("take()").unwrap();
        assert!(calls > 0 && calls == reverts && reason.is_null(), "{r:#}");
        let (calls, reverts, _) = of("put(uint256,bool)").unwrap();
        assert!(calls > 0 && reverts == 0, "{r:#}");
        of("check()").map(|(calls, reverts, _)| calls > 0 && reverts == 0)
    };
    // Views are only called where they can fail an assertion.
    assert_eq!((ended("property"), ended("assertion")), (None, Some(true)));
}

/// Each call is slow, so shortening a long failing sequence takes minutes.
const SLOW: &str = r#"
contract Slow {
    uint256 n; uint256 acc;
    function work(uint256 x) public { for (uint256 i; i < 2000; i++) acc = uint256(keccak256(abi.encode(acc, x))); n++; }
    function property_few() public view returns (bool) { return n < 15; }
    function property_one() public view returns (bool) { return n < 1; }
}"#;

#[test]
fn medusa_holds_the_time_limit_while_it_shrinks() {
    let Some(w) = world("medusa", &[("src/A.sol", SLOW)]) else { return };
    let start = Instant::now();
    let r = w.run(json!({ "contract": "Slow", "seconds": 8, "sequence": 100 })).unwrap();
    // The limit, the reserve to finish in, and the build and start.
    assert!(start.elapsed() < Duration::from_secs(8 + 18 + 20), "{:?}", start.elapsed());
    assert_eq!(r["stopped"], false);
    assert_eq!(test(&r, "property_one()")["status"], "failed", "{r:#}");
    let few = test(&r, "property_few()");
    assert_ne!(few["status"], "passed", "{r:#}");
    // Fifteen calls are needed: fewer would be a sequence Medusa cut short.
    let calls = few["sequence"].as_array().unwrap().len();
    assert!(calls == 0 && few["reason"].is_string() || calls >= 15, "{few}");
    for t in r["tests"].as_array().unwrap() {
        eprintln!("L RESULT {} {} {}", t["name"], t["status"], t["sequence"].as_array().unwrap().len());
    }
    let ev = w.events.lock().unwrap();
    for e in ev.iter().filter(|e| e.0 == "job:lines") {
        for l in e.1["lines"].as_array().unwrap() {
            let l = l.as_str().unwrap();
            eprintln!("L {}", l.chars().take(150).collect::<String>());
        }
    }
}

#[test]
fn medusa_cancelled_keeps_what_it_found() {
    let Some(w) = world("medusa", &[("src/A.sol", SLOW)]) else { return };
    let start = Instant::now();
    let r = std::thread::scope(|scope| {
        let run = scope.spawn(|| w.run(json!({ "contract": "Slow", "seconds": 600, "sequence": 100 })));
        let found = |e: &(String, Value)| e.0 == "job:lines" && e.1.to_string().contains("Shrinking call sequence");
        while !w.events.lock().unwrap().iter().any(found) {
            assert!(!run.is_finished() && start.elapsed() < Duration::from_secs(60));
            std::thread::sleep(Duration::from_millis(50));
        }
        let id = w.events.lock().unwrap().iter().rev().find(|e| e.0 == "job:start" && e.1["tool"] == "medusa").unwrap().1["id"]
            .clone();
        w.s.call("job.cancel", json!({ "id": id })).unwrap();
        run.join().unwrap().unwrap()
    });
    assert!(start.elapsed() < Duration::from_secs(60), "{:?}", start.elapsed());
    assert_eq!(r["stopped"], true);
    let one = test(&r, "property_one()");
    assert_eq!(one["status"], "failed", "{r:#}");
    assert!(!one["sequence"].as_array().unwrap().is_empty(), "{one}");
}

#[test]
fn medusa_says_what_is_wrong() {
    let code = r#"
contract Dup { function f() public {} function property_first() public pure returns (bool) { return true; } }
contract None_ { function f() public {} function property_takes(uint256) public pure returns (bool) { return true; } }
contract Args { constructor(uint256) {} function property_a() public pure returns (bool) { return true; } }
contract Boom { constructor() { revert("no"); } function f() public {} function property_a() public pure returns (bool) { return true; } }
abstract contract Half { function property_a() public pure virtual returns (bool); }"#;
    let other = "contract Dup { function f() public {} function property_second() public pure returns (bool) { return true; } }";
    let Some(w) = world("medusa", &[("src/A.sol", code), ("src/B.sol", other)]) else { return };
    for (contract, source, says) in [
        ("Nothing", "src/A.sol", "No contract `Nothing`"),
        ("Args", "src/B.sol", "It is in src/A.sol"),
        ("Dup", "src/C.sol", "It is in src/A.sol, src/B.sol"),
        ("None_", "src/A.sol", "no property"),
        ("Args", "src/A.sol", "needs arguments"),
        ("Boom", "src/A.sol", "reverts"),
        ("Half", "src/A.sol", "abstract"),
    ] {
        let e = w.error(json!({ "contract": contract, "source": source }));
        assert!(e.contains(says), "{contract} {source}: {e}");
    }
    // The file decides between two contracts of one name, every time.
    for (source, property) in
        [("src/A.sol", "property_first()"), ("src/B.sol", "property_second()"), ("src/A.sol", "property_first()")]
    {
        let r = w.run(json!({ "contract": "Dup", "source": source, "seconds": 1 })).unwrap();
        let names: Vec<_> = r["tests"].as_array().unwrap().iter().map(|t| (t["name"].clone(), t["status"].clone())).collect();
        assert_eq!(names, [(json!(property), json!("passed"))]);
    }
    w.write("src/C.sol", "contract Broken { uint a = ; }");
    assert!(w.error(json!({ "contract": "Dup" })).contains("forge build failed"));
}

/// The interface writes Forge tests that assume this about Medusa's chain.
#[test]
fn medusa_runs_in_the_world_a_replay_assumes() {
    let code = r#"
contract World {
    uint256 n = block.number; uint256 t = block.timestamp; address who = msg.sender; uint256 last; uint256 lastTime;
    bool poor; bool stranger;
    function probe() public {
        last = block.number; lastTime = block.timestamp;
        if (msg.sender.balance < type(uint128).max - 1 ether || msg.sender.balance > type(uint128).max) poor = true;
        if (msg.sender != address(0x10000) && msg.sender != address(0x20000) && msg.sender != address(0x30000)) stranger = true;
    }
    function property_start() public view returns (bool) { return n == 1 && t == 1 && who == address(0x30000) && block.chainid == 1; }
    function property_caller() public view returns (bool) { return msg.sender == address(0x10000); }
    function echidna_block() public view returns (bool) { return last == 0 || (block.number == last && block.timestamp == lastTime); }
    function property_balance() public view returns (bool) { return !poor; }
    function property_senders() public view returns (bool) { return !stranger; }
}"#;
    let Some(w) = world("medusa", &[("src/A.sol", code)]) else { return };
    let r = w.run(json!({ "contract": "World", "seconds": 4 })).unwrap();
    for t in r["tests"].as_array().unwrap() {
        assert_eq!(t["status"], "passed", "{r:#}");
    }
    assert_eq!(r["tests"].as_array().unwrap().len(), 5);
}

/// The usual way to write properties: a contract in test/ that creates the one it is about. Forge puts a
/// cheatcode of its own in place of `new` there, which no fuzzer knows.
const CREATES: &str = r#"
import {Tally} from "../src/A.sol";
contract Harness {
    Tally tally = new Tally();
    function add(uint8 amount) public { tally.add(amount); }
    function property_small() public view returns (bool) { return tally.total() < 1000; }
}"#;

#[test]
fn a_contract_in_test_can_create_others() {
    const TALLY: &str = "contract Tally { uint256 public total; function add(uint8 amount) external { total += amount; } }";
    for tool in ["medusa", "echidna"] {
        let Some(w) = world(tool, &[("src/A.sol", TALLY), ("test/Harness.sol", CREATES)]) else { continue };
        let r = w.run(json!({ "tool": tool, "contract": "Harness", "source": "test/Harness.sol", "sequence": 50 })).unwrap();
        let t = &r["tests"][0];
        assert_eq!((t["name"].as_str(), t["status"].as_str()), (Some("property_small()"), Some("failed")), "{tool}: {r:#}");
        assert!(t["sequence"].as_array().unwrap().len() >= 4, "{tool}: {t:#}");
    }
}
