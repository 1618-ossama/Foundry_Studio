//! Variables from Foundry's own debugger, held against the app's recording of the same run.

use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use studio_core::{Config, Studio};

const SOURCE: &str = r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Lab {
    struct Point { uint128 x; string name; }
    uint256 public total;
    mapping(address => uint256) balanceOf;
    mapping(string => uint256) named;
    function work(uint256 amount, string calldata note) external returns (uint256 sum) {
        address who = msg.sender;
        Point memory p = Point({x: uint128(amount), name: "a = [slot 1]\n"});
        for (uint256 i = 0; i < 3; i++) {
            sum += twice(p.x) + i;
        }
        balanceOf[who] += amount;
        named["a = b"] = bytes(note).length;
        total = sum;
    }
    function twice(uint256 v) internal pure returns (uint256 r) { r = v * 2; }
}
"#;
const TEST: &str = r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "forge-std/Test.sol";
import "../src/Lab.sol";
contract LabTest is Test {
    Lab lab;
    function setUp() public { lab = new Lab(); }
    function test_work() public { lab.work(5, "hello"); }
    function testFuzz_work(uint96 amount) public { lab.work(amount, "fuzz"); }
}
"#;

fn world() -> (Arc<Studio>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let s =
        Studio::new(Config { data_dir: dir.path().join("data"), bundled_tools: None }, Arc::new(|_: &str, _: Value| {})).unwrap();
    s.call("project.create", json!({ "sample": "starter", "parent": dir.path(), "name": "p" })).unwrap();
    std::fs::write(dir.path().join("p/src/Lab.sol"), SOURCE).unwrap();
    std::fs::write(dir.path().join("p/test/Lab.t.sol"), TEST).unwrap();
    (s, dir)
}

/// The recorded steps with the numbers they have in the whole run.
fn numbered(debug: &Value) -> Vec<(u64, u64, u64)> {
    let mut at = debug["first"].as_u64().unwrap();
    let steps = debug["trace"]["structLogs"].as_array().unwrap();
    let mut out = vec![];
    for s in steps {
        at += s["gap"].as_u64().unwrap_or(0);
        out.push((at, s["pc"].as_u64().unwrap(), s["gas"].as_u64().unwrap()));
        at += 1;
    }
    out
}

fn at(s: &Arc<Studio>, id: u64, step: u64, print: Value) -> Value {
    s.call("vars.at", json!({ "id": id, "step": step, "print": print })).unwrap()
}

fn value(list: &Value, name: &str) -> String {
    let found = list.as_array().unwrap().iter().find(|v| v["name"] == name);
    found.map_or("-".into(), |v| v["value"].as_str().unwrap().into())
}

/// What a session has to say of recorded steps: where each is, and what is on top of its stack.
fn listed(logs: &Value) -> String {
    let word = |v: &Value| match v.as_str().unwrap().trim_start_matches("0x").trim_start_matches('0') {
        "" => "0".to_string(),
        digits => digits.to_string(),
    };
    let line =
        |s: &Value| format!("{} {}\n", s["pc"], s["stack"].as_array().and_then(|l| l.last()).map(word).unwrap_or_default());
    logs.as_array().unwrap().iter().map(line).collect()
}

/// The run of a test, with a session for it. Every step has to be the one recorded.
fn debugged(s: &Arc<Studio>, id: u64, mut opts: Value) -> Vec<(u64, u64, u64)> {
    let d = s.call("forge.debug", opts.clone()).unwrap();
    let steps = numbered(&d);
    opts["fuzzSeed"] = d["fuzzSeed"].clone();
    opts["id"] = json!(id);
    // Each on its own here; the page joins those in a row.
    opts["shown"] = json!(steps.iter().map(|(n, ..)| (n, n)).collect::<Vec<_>>());
    let started = s.call("vars.start", opts).unwrap();
    assert_eq!(started["compiled"], d["compiled"]);
    assert!(started["last"].as_u64().unwrap() >= steps.last().unwrap().0);
    assert_eq!(started["steps"], listed(&d["trace"]["structLogs"]));
    for (n, pc, gas) in &steps {
        let a = at(s, id, *n, json!([]));
        assert_eq!((&a["at"]["pc"], &a["at"]["gas"]), (&json!(pc), &json!(gas)), "step {n}: {a}");
        assert_eq!(a["seen"]["notes"], json!([]), "step {n}");
    }
    steps
}

/// The first step at which `function` has a local of that name with that value.
fn when(s: &Arc<Studio>, id: u64, steps: &[(u64, u64, u64)], function: &str, name: &str, wanted: &str) -> Option<Value> {
    steps
        .iter()
        .map(|(n, ..)| at(s, id, *n, json!([])))
        .find(|a| a["at"]["function"] == function && value(&a["seen"]["locals"], name) == wanted)
}

#[test]
fn variables_of_a_test_belong_to_the_recorded_steps() {
    let (s, _dir) = world();
    let only = |name: &str| json!({ "matchContract": "^LabTest$", "matchTest": format!("^{name}\\(") });
    let mut plain = only("test_work");
    plain["plain"] = json!(true);
    let steps = debugged(&s, 1, plain);
    // Three rounds of 10 + i.
    let end = when(&s, 1, &steps, "work", "sum", "33").expect("the sum");
    let locals = &end["seen"]["locals"];
    assert_eq!((value(locals, "amount"), value(locals, "note")), ("5".into(), "\"hello\"".into()));
    assert_eq!(value(locals, "p"), r#"{ x: 5, name: "a = [slot 1]\n" }"#);
    assert_eq!(locals[0]["type"], "uint256");
    assert!(when(&s, 1, &steps, "twice", "r", "10").is_some());

    // What a mapping holds is looked up by key.
    let last = steps.iter().rev().map(|(n, ..)| *n).find(|n| at(&s, 1, *n, json!([]))["at"]["function"] == "work").unwrap();
    let a = at(&s, 1, last, json!(["named[\"a = b\"]", "nothing", "total["]));
    assert_eq!((&a["printed"][0]["found"]["value"], &a["printed"][0]["found"]["type"]), (&json!("5"), &json!("uint256")));
    assert!(a["printed"][1]["found"].is_null() && a["printed"][1]["why"].is_string());
    assert!(a["printed"][2]["found"].is_null());
    assert!(s.call("vars.at", json!({ "id": 1, "step": 0, "print": ["x\nquit"] })).is_err(), "one command only");
    assert!(at(&s, 1, 10_000_000, json!([]))["at"].is_null());

    // Random inputs come again: a different one would take other steps, or gas.
    debugged(&s, 2, only("testFuzz_work"));
    assert!(s.call("vars.at", json!({ "id": 1, "step": 0 })).unwrap().is_null(), "it has ended");

    let mut ir = only("test_work");
    ir["viaIr"] = json!(true);
    let steps = debugged(&s, 3, ir);
    let why = at(&s, 3, steps[steps.len() / 2].0, json!([]))["seen"]["why"].clone();
    assert!(why.as_str().unwrap().contains("via-IR") || why.as_str().unwrap().contains("no function"), "{why}");
}

#[test]
fn variables_of_a_transaction_leave_the_project_alone() {
    let (s, dir) = world();
    s.call("forge.build", json!({})).unwrap();
    let root = dir.path().join("p");
    s.call("anvil.start", json!({})).unwrap();
    let rpc = |method: &str, params: Value| s.call("rpc.call", json!({ "method": method, "params": params })).unwrap();
    let from = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
    let send = |tx: Value| {
        let hash = rpc("eth_sendTransaction", json!([tx]));
        let end = Instant::now() + Duration::from_secs(10);
        while rpc("eth_getTransactionReceipt", json!([hash])).is_null() {
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(20));
        }
        hash
    };
    let artifact: Value = serde_json::from_slice(&std::fs::read(root.join("out/Lab.sol/Lab.json")).unwrap()).unwrap();
    let deployed = send(json!({ "from": from, "data": artifact["bytecode"]["object"] }));
    let lab = rpc("eth_getTransactionReceipt", json!([deployed]))["contractAddress"].clone();
    // work(7, "hi")
    let word = |n: u64| format!("{n:064x}");
    let selector = artifact["methodIdentifiers"]["work(uint256,string)"].as_str().unwrap();
    let data = format!("0x{selector}{}{}{}6869{}", word(7), word(64), word(2), "0".repeat(60));
    let hash = send(json!({ "from": from, "to": lab, "data": data }));

    let before = files(&root);
    let trace = rpc("debug_traceTransaction", json!([hash, {}]));
    let steps = trace["structLogs"].as_array().unwrap();
    let started = s.call("vars.start", json!({ "id": 1, "hash": hash, "shown": [[0, steps.len() - 1]] })).unwrap();
    assert_eq!(started["steps"], listed(&trace["structLogs"]));
    let mut sums = vec![];
    for (n, step) in steps.iter().enumerate() {
        let a = at(&s, 1, n as u64, json!([]));
        assert_eq!((&a["at"]["pc"], &a["at"]["gas"]), (&step["pc"], &step["gas"]), "step {n}");
        if a["at"]["function"] == "work" {
            sums.push(value(&a["seen"]["locals"], "sum"));
        }
    }
    // Three rounds of 14 + i. After that its place on the stack is used for something else, and what is read
    // there is nonsense: the UI asks only at steps that belong to a line.
    let grown: Vec<&String> = sums.iter().take_while(|v| *v != "45").collect();
    assert!(grown.len() < sums.len() && ["0", "14", "29"].iter().all(|v| grown.iter().any(|g| g == v)), "{sums:?}");
    let key = format!("balanceOf[{from}]");
    let a = at(&s, 1, steps.len() as u64 - 1, json!([key]));
    assert_eq!(a["printed"][0]["found"]["value"], "7");
    assert_eq!(value(&a["seen"]["state"], "total"), "45");
    assert_eq!(files(&root), before, "cast builds elsewhere");

    assert!(s.call("vars.start", json!({ "id": 2, "hash": "0x12; ls" })).is_err());
    let missing = s.call("vars.start", json!({ "id": 3, "hash": format!("0x{}", word(1)) })).unwrap_err().to_string();
    assert!(missing.contains("did not open this run"), "{missing}");
    s.call("anvil.stop", Value::Null).unwrap();
    assert_eq!(s.call("vars.start", json!({ "id": 4, "hash": hash })).unwrap_err().kind(), "no_node");
}

const TOLD: &str = r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Told {
    uint256 public total;
    constructor(uint256 first) payable { total = first; }
    function next() external payable returns (uint256 sum) {
        uint256 price = tx.gasprice;
        uint256 fee = block.basefee;
        uint256 rich = address(this).balance;
        uint256 number = block.number;
        sum = total + 1;
        total = sum;
    }
}
contract Other { uint256 total; function next() external { total += 100; } }
"#;

/// A call that is not mined: on the last block, where some accounts have other things than they have, and a deployment.
#[test]
fn variables_of_a_call_are_those_of_what_the_node_ran() {
    let (s, dir) = world();
    let root = dir.path().join("p");
    std::fs::write(root.join("src/Told.sol"), TOLD).unwrap();
    s.call("forge.build", json!({})).unwrap();
    s.call("anvil.start", json!({})).unwrap();
    let rpc = |method: &str, params: Value| s.call("rpc.call", json!({ "method": method, "params": params })).unwrap();
    let from = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
    let artifact = |name: &str| {
        serde_json::from_slice::<Value>(&std::fs::read(root.join(format!("out/Told.sol/{name}.json"))).unwrap()).unwrap()
    };
    let init = format!("{}{:064x}", artifact("Told")["bytecode"]["object"].as_str().unwrap(), 5);
    let hash = rpc("eth_sendTransaction", json!([{ "from": from, "data": init }]));
    let end = Instant::now() + Duration::from_secs(10);
    while rpc("eth_getTransactionReceipt", json!([hash])).is_null() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(20));
    }
    let told = rpc("eth_getTransactionReceipt", json!([hash]))["contractAddress"].clone();
    rpc("anvil_mine", json!(["0x3"]));
    let (data, block, before) = ("0x4c8fe526", 4, files(&root));
    assert_eq!(artifact("Told")["methodIdentifiers"]["next()"], data[2..]);

    // Every step is the one that the node ran. What is told is the total at the end.
    let run = |id: u64, tx: Value, overrides: Value, call: Value| {
        let trace = rpc("debug_traceCall", json!([tx, "latest", { "stateOverrides": overrides }]));
        assert_eq!(trace["failed"], false);
        let last = trace["structLogs"].as_array().unwrap().len() - 1;
        let started = s.call("vars.start", json!({ "id": id, "call": call, "shown": [[0, last]] })).unwrap();
        assert_eq!((&started["last"], &started["steps"]), (&json!(last), &json!(listed(&trace["structLogs"]))), "{call}");
        value(&at(&s, id, last as u64, json!([]))["seen"]["state"], "total")
    };
    let call = json!({ "from": from, "to": told, "data": data, "block": block, "value": "0" });
    let tx = json!({ "from": from, "to": told, "data": data });
    assert_eq!(run(1, tx.clone(), json!({}), call.clone()), "6");

    // As it is put in the place of a transaction: with its fees, and with what came after it undone.
    let with = |base: &Value, more: Value| {
        let mut all = base.clone();
        all.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        all
    };
    let (slot, was) = (format!("0x{:064x}", 0), format!("0x{:064x}", 41));
    let fees = json!({ "gas": "0x1c9c380", "maxFeePerGas": "0x77359400", "maxPriorityFeePerGas": "0x3b9aca00", "value": "0x9" });
    let other = json!({ "address": told, "balance": "100", "nonce": "1", "storage": [[slot, was]] });
    let there = json!({ "gas": "30000000", "fees": ["2000000000", "1000000000"], "value": "9", "accounts": [other] });
    let overrides = json!({ told.as_str().unwrap(): { "balance": "0x64", "stateDiff": { &slot: &was } } });
    assert_eq!(run(2, with(&tx, fees), overrides, with(&call, there)), "42");

    let code = artifact("Other")["deployedBytecode"]["object"].clone();
    let replaced = with(&call, json!({ "accounts": [{ "address": told, "code": code }] }));
    assert_eq!(run(3, tx, json!({ told.as_str().unwrap(): { "code": code } }), replaced), "105");

    let deploy = json!({ "from": from, "data": init });
    assert_eq!(run(4, deploy.clone(), json!({}), with(&deploy, json!({ "block": block, "value": "0" }))), "5");
    assert_eq!(files(&root), before, "cast builds elsewhere");
    assert!(s.call("vars.start", json!({ "id": 5, "call": with(&call, json!({ "from": "--help" })) })).is_err());
}

fn files(root: &Path) -> Vec<(String, u64)> {
    let mut out = vec![];
    let mut dirs = vec![root.to_path_buf()];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            let m = e.metadata().unwrap();
            if m.is_dir() {
                dirs.push(e.path());
            } else {
                let changed = m.modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos() as u64;
                out.push((e.path().display().to_string(), changed));
            }
        }
    }
    out.sort();
    out
}

/// Processes whose arguments hold `mark`.
fn running(mark: &str) -> usize {
    let all = std::fs::read_dir("/proc").unwrap().flatten();
    all.filter(|e| std::fs::read(e.path().join("cmdline")).is_ok_and(|c| String::from_utf8_lossy(&c).contains(mark))).count()
}

#[test]
fn a_session_ends_when_it_is_stopped_replaced_or_the_project_closed() {
    let (s, dir) = world();
    // A name that nobody else has in a command.
    let name = format!("test_only{}", std::process::id());
    let test = std::fs::read_to_string(dir.path().join("p/test/Lab.t.sol")).unwrap().replace("test_work", &name);
    std::fs::write(dir.path().join("p/test/Lab.t.sol"), test).unwrap();
    let opts = |id: u64| json!({ "id": id, "matchContract": "^LabTest$", "matchTest": format!("^{name}\\(") });
    let gone = || {
        let end = Instant::now() + Duration::from_secs(10);
        while running(&name) > 0 {
            assert!(Instant::now() < end, "it goes on");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    s.call("vars.start", opts(1)).unwrap();
    s.call("vars.start", opts(2)).unwrap();
    let end = Instant::now() + Duration::from_secs(10);
    while running(&name) != 1 {
        assert!(Instant::now() < end, "one at a time, not {}", running(&name));
        std::thread::sleep(Duration::from_millis(20));
    }
    // One that is long gone stops nothing.
    s.call("vars.stop", json!({ "id": 1 })).unwrap();
    at(&s, 2, 0, json!([]));
    s.call("vars.stop", json!({ "id": 2 })).unwrap();
    gone();

    // While it compiles or runs.
    let (other, wanted) = (s.clone(), opts(3));
    let starting = std::thread::spawn(move || other.call("vars.start", wanted));
    while running(&name) == 0 {
        assert!(!starting.is_finished());
    }
    s.call("vars.stop", json!({ "id": 3 })).unwrap();
    let e = starting.join().unwrap();
    assert!(e.is_err_and(|e| e.kind() == "cancelled"));
    gone();

    s.call("vars.start", opts(4)).unwrap();
    s.call("project.close", Value::Null).unwrap();
    gone();
    s.call("project.open", json!({ "path": dir.path().join("p") })).unwrap();

    // Before there is anything to end: a stop can even overtake its start.
    s.call("vars.stop", json!({ "id": 5 })).unwrap();
    assert!(s.call("vars.start", opts(5)).is_err_and(|e| e.kind() == "cancelled"));
    assert_eq!(running(&name), 0);
    // And at any time on the way to it, by a stop, by another project, and by one that takes its place.
    for n in 0..30 {
        let id = 10 + 2 * n;
        let (other, wanted) = (s.clone(), opts(id));
        let starting = std::thread::spawn(move || other.call("vars.start", wanted));
        std::thread::sleep(Duration::from_millis(2 * n));
        let early = starting.is_finished();
        let cancelled = |r: studio_core::Result<Value>| match r {
            Ok(_) => false,
            Err(e) if e.kind() == "cancelled" => true,
            Err(e) => panic!("round {n}: {e}"),
        };
        match n % 3 {
            0 => {
                s.call("vars.stop", json!({ "id": id })).unwrap();
                assert!(cancelled(starting.join().unwrap()) || early, "round {n}: it was stopped before it was open");
            }
            1 => {
                // Opened before the start has even begun, it ends nothing.
                s.call("project.open", json!({ "path": dir.path().join("p") })).unwrap();
                cancelled(starting.join().unwrap());
            }
            _ => {
                // The later one has the turn. Which of them that is, is up to the machine.
                let second = cancelled(s.call("vars.start", opts(id + 1)));
                assert!(!(cancelled(starting.join().unwrap()) && second), "round {n}: one of them is open");
            }
        }
        s.call("vars.stop", json!({ "id": id })).unwrap();
        s.call("vars.stop", json!({ "id": id + 1 })).unwrap();
        gone();
    }
}

/// A test that the app writes for the occasion is in the project while Forge compiles it, for the recording and
/// for the variables. Neither may take it from under the other.
#[test]
fn a_test_written_for_the_occasion_serves_both_runs() {
    let (s, dir) = world();
    let code = TEST.replace("LabTest", "StudioReplay").replace("test_work", "test_replay");
    let opts = |id: u64| json!({ "id": id, "matchContract": "^StudioReplay$", "matchTest": "^test_replay\\(", "replay": { "path": "test/StudioReplay.t.sol", "code": code } });
    let runs: Vec<_> = (1..=2)
        .flat_map(|id| ["vars.start", "forge.debug"].map(|m| (m, opts(id))))
        .map(|(method, p)| {
            let s = s.clone();
            std::thread::spawn(move || (method, s.call(method, p)))
        })
        .collect();
    for run in runs {
        match run.join().unwrap() {
            ("forge.debug", r) => assert!(!r.unwrap()["trace"]["structLogs"].as_array().unwrap().is_empty()),
            // Another one took its place.
            (_, Err(e)) => assert_eq!(e.kind(), "cancelled", "{e}"),
            (_, Ok(_)) => {}
        }
    }
    assert!(!dir.path().join("p/test/StudioReplay.t.sol").exists());
    let steps = debugged(&s, 3, opts(3));
    assert!(when(&s, 3, &steps, "work", "amount", "5").is_some());
}

#[test]
fn a_project_that_does_not_compile_says_so() {
    let (s, dir) = world();
    std::fs::write(dir.path().join("p/src/Lab.sol"), "contract Lab { oops }").unwrap();
    let e = s.call("vars.start", json!({ "id": 1, "matchTest": "^test_work\\(" })).unwrap_err();
    let studio_core::StudioError::Tool { message, detail } = e else { panic!("{e}") };
    assert!(message.contains("did not open this run") && detail.contains("oops"), "{message}: {detail}");
}
