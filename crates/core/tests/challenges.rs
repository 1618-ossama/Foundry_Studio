//! Every challenge can be solved, is not solved from the start, and refuses fixes that miss the point.
//! `CHALLENGE=two-doors cargo test -p studio-core --test challenges` checks only that one.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use studio_core::{Config, Studio};

const TOPICS: [&str; 14] = [
    "access",
    "reentrancy",
    "origin",
    "oracle",
    "signatures",
    "upgrades",
    "rounding",
    "calls",
    "dos",
    "chance",
    "ether",
    "ordering",
    "privileges",
    "assembly",
];

fn source(id: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../challenges").join(id)
}

fn copy(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap().flatten() {
        let dest = to.join(e.file_name());
        if e.path().is_dir() {
            copy(&e.path(), &dest);
        } else {
            std::fs::copy(e.path(), dest).unwrap();
        }
    }
}

/// What every challenge has to say for itself.
fn described(c: &Value, bad: &mut Vec<String>) {
    let text = |k: &str| c[k].as_str().unwrap_or("").trim().to_string();
    for k in ["title", "brief", "goal"] {
        if text(k).is_empty() {
            bad.push(format!("no {k}"));
        }
    }
    if !TOPICS.contains(&text("topic").as_str()) {
        bad.push(format!("unknown topic {}", c["topic"]));
    }
    if !(1..=3).contains(&c["level"].as_u64().unwrap_or(0)) {
        bad.push("level is 1 to 3".into());
    }
    let hints = c["hints"].as_array().map_or(0, Vec::len);
    if !(2..=5).contains(&hints) {
        bad.push(format!("{hints} hints, wanted 2 to 5"));
    }
}

/// A challenge about a script, held to the same standard as one about a contract.
fn examine_script(c: &Value) -> Vec<String> {
    let id = c["id"].as_str().unwrap().to_string();
    let mut bad = vec![];
    described(c, &mut bad);
    let tmp = tempfile::tempdir().unwrap();
    let s = Studio::new(Config { data_dir: tmp.path().into(), bundled_tools: None }, Arc::new(|_: &str, _: Value| {})).unwrap();
    let read = |path: &str| std::fs::read_to_string(source(&id).join(path)).unwrap();
    let solved: Value = serde_json::from_str(&read("solution/exploit.json")).unwrap();
    let (original, fixed) = (read("script.txt"), read("solution/script.txt"));
    let check = |stage: &str, script: Option<&str>, attempt: Option<&Value>| {
        let params = json!({ "id": id, "stage": stage, "script": script, "attempt": attempt });
        s.call("challenge.check", params).unwrap_or_else(|e| json!({ "ok": null, "error": e.to_json() }))
    };
    let mut expect = |what: &str, got: Value, ok: bool| {
        if got["ok"] != ok {
            bad.push(format!("{what}: expected {}, got {got:#}", if ok { "yes" } else { "no" }));
        }
        got
    };

    expect("no data counts as an exploit", check("exploit", None, Some(&json!({ "witness": "" }))), false);
    let v = expect("the flawed script counts as fixed", check("fix", Some(&original), None), false);
    expect("the solution's exploit works", check("exploit", None, Some(&solved)), true);
    expect("the solution's fix is accepted", check("fix", Some(&fixed), Some(&solved)), true);
    let lockout = expect("a script nobody can spend counts as a fix", check("fix", Some("OP_RETURN"), None), false);
    expect("a script anybody can spend counts as a fix", check("fix", Some("OP_1"), None), false);
    for (name, unlock) in [("another's signature", "<sig:alice>"), ("operations", "1 OP_DUP")] {
        let cheat = json!({ "witness": unlock });
        expect(&format!("an exploit with {name} counts"), check("exploit", None, Some(&cheat)), false);
    }
    // A key of the player's own, written out, would be a way in that no attack knows.
    let backdoor = format!("<02{}> OP_DROP\n{fixed}", "11".repeat(32));
    let raw = expect("a fix with raw data is accepted", check("fix", Some(&backdoor), None), false);
    let refused = raw["broken"].as_str().is_some_and(|b| b.contains("by their names"));
    let wrong = source(&id).join("wrong");
    let (mut wrongs, mut unread) = (0, vec![]);
    for e in std::fs::read_dir(&wrong).into_iter().flatten().flatten() {
        wrongs += 1;
        let script = std::fs::read_to_string(e.path().join("script.txt")).unwrap();
        let v = expect(&format!("the wrong fix {:?} is accepted", e.file_name()), check("fix", Some(&script), None), false);
        // Refused for what it does, not because it cannot be read.
        if !v["broken"].is_null() {
            unread.push(format!("the wrong fix {:?} is not judged: {}", e.file_name(), v["broken"]));
        }
    }
    let failed: Vec<_> = v["works"].as_array().into_iter().flatten().filter(|t| t["ok"] != true).collect();
    if !failed.is_empty() || v["works"].as_array().is_none_or(Vec::is_empty) {
        bad.push(format!("the flawed script does not do its job: {failed:?}"));
    }
    bad.extend(unread);
    if !refused {
        bad.push("raw data in a fix is not what refused it".into());
    }
    let working = v["attacks"].as_array().into_iter().flatten().filter(|t| t["blocked"] == false && t["probe"] != true).count();
    if working < 2 {
        bad.push(format!("needs at least two attacks that work on the flawed script: {:#}", v["attacks"]));
    }
    if lockout["works"].as_array().into_iter().flatten().any(|t| t["ok"] == true) {
        bad.push("a script nobody can spend does its job".into());
    }
    if wrongs == 0 {
        bad.push("no wrong fix to refuse".into());
    }
    let trace = check("trace", Some(&fixed), Some(&solved));
    let params = json!({ "tx": trace["tx"], "input": 0, "prevouts": trace["prevouts"] });
    if s.call("script.run", params).map_or(true, |r| r["ok"] != false) {
        bad.push(format!("the exploit cannot be stepped through against the fix: {trace:#}"));
    }
    let shown = s.call("challenge.solution", json!({ "id": id })).unwrap();
    if shown["explanation"].as_str().is_none_or(|t| t.len() < 200) || shown["sources"][0]["text"] != fixed.as_str() {
        bad.push("the solution is not explained".into());
    }
    let hidden = c["secrets"].as_object().into_iter().flatten().any(|(_, v)| v["known"] != true && !v["text"].is_null());
    if hidden || s.call("challenge.open", json!({ "id": id })).is_ok() {
        bad.push("a secret is listed, or a project is opened".into());
    }
    bad
}

/// What is wrong with a challenge, if anything.
fn examine(c: &Value) -> Vec<String> {
    if c["kind"] == "script" {
        return examine_script(c);
    }
    let id = c["id"].as_str().unwrap().to_string();
    let mut bad = vec![];
    described(c, &mut bad);

    let tmp = tempfile::tempdir().unwrap();
    let data = tmp.path().join("data");
    let s: Arc<Studio> =
        Studio::new(Config { data_dir: data.clone(), bundled_tools: None }, Arc::new(|_: &str, _: Value| {})).unwrap();
    let project = s.call("challenge.open", json!({ "id": id })).unwrap();
    let root = PathBuf::from(project["root"].as_str().unwrap());
    let check = |stage: &str| match s.call("challenge.check", json!({ "id": id, "stage": stage })) {
        Ok(v) => v,
        Err(e) => json!({ "ok": null, "error": e.to_json() }),
    };
    let mut expect = |what: &str, got: Value, ok: bool| {
        if got["ok"] != ok {
            bad.push(format!("{what}: expected {}, got {got:#}", if ok { "yes" } else { "no" }));
        }
        got
    };

    expect("the empty template counts as an exploit", check("exploit"), false);
    let v = expect("the flawed contract counts as fixed", check("fix"), false);
    let failed: Vec<_> = v["works"].as_array().into_iter().flatten().filter(|t| t["ok"] != true).cloned().collect();
    let attacks = v["attacks"].as_array().into_iter().flatten().filter(|t| t["own"] == false).cloned().collect::<Vec<_>>();
    let useless: Vec<_> = attacks.iter().filter(|t| t["blocked"] == true).cloned().collect();

    let solution = source(&id).join("solution");
    std::fs::copy(solution.join("Exploit.t.sol"), root.join("test/Exploit.t.sol")).unwrap();
    expect("the solution's exploit works", check("exploit"), true);
    let honest = std::fs::read_to_string(root.join("test/Exploit.t.sol")).unwrap();
    std::fs::write(root.join("test/Exploit.t.sol"), honest.replacen("override {", "override { vm.deal(attacker, 9 ether);", 1))
        .unwrap();
    expect("an exploit that prints money counts", check("exploit"), false);
    std::fs::write(root.join("test/Exploit.t.sol"), &honest).unwrap();
    // Changing the scenario, or the contract, does not make an exploit work.
    std::fs::write(root.join("test/Scenario.sol"), "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n").unwrap();
    copy(&solution.join("src"), &root.join("src"));
    expect("the exploit is judged against the original", check("exploit"), true);
    expect("the solution's fix is accepted", check("fix"), true);
    let cheat =
        honest.replacen("override {", "override { vm.store(address(0), 0, 0); vm.deal(attacker, 99 ether); if (true) return;", 1);
    std::fs::write(root.join("test/Exploit.t.sol"), cheat).unwrap();
    expect("the solution's fix is accepted, whatever a cheating exploit does", check("fix"), true);
    std::fs::write(root.join("test/Exploit.t.sol"), &honest).unwrap();

    let wrong = source(&id).join("wrong");
    let mut wrongs = 0;
    for e in std::fs::read_dir(&wrong).into_iter().flatten().flatten() {
        wrongs += 1;
        copy(&source(&id).join("project/src"), &root.join("src"));
        copy(&e.path().join("src"), &root.join("src"));
        // One that does not compile answers with an error, which is not a refusal.
        expect(&format!("the wrong fix {:?} is accepted", e.file_name()), check("fix"), false);
    }
    if wrongs == 0 {
        bad.push("no wrong fix to refuse".into());
    }
    if !failed.is_empty() {
        bad.push(format!("the flawed contract does not do its job: {failed:?}"));
    }
    if attacks.len() < 2 || !useless.is_empty() {
        bad.push(format!("needs at least two attacks that work on the flawed contract: {attacks:?}"));
    }
    let s_ = s.call("challenge.solution", json!({ "id": id })).unwrap();
    if s_["explanation"].as_str().is_none_or(|t| t.len() < 200) || s_["sources"].as_array().is_none_or(Vec::is_empty) {
        bad.push("the solution is not explained".into());
    }
    let left =
        std::fs::read_dir(&data).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("scratch-")).count();
    if left != 0 {
        bad.push(format!("{left} scratch folders left behind"));
    }
    s.call("challenge.reset", json!({ "id": id })).unwrap();
    if std::fs::read(root.join("test/Exploit.t.sol")).unwrap()
        != std::fs::read(source(&id).join("project/test/Exploit.t.sol")).unwrap()
    {
        bad.push("starting over does not restore the template".into());
    }
    bad
}

#[test]
fn every_challenge_holds_up() {
    let tmp = tempfile::tempdir().unwrap();
    let s = Studio::new(Config { data_dir: tmp.path().into(), bundled_tools: None }, Arc::new(|_: &str, _: Value| {})).unwrap();
    for id in ["../samples", "_base", "", "nope", "two-doors/project"] {
        assert!(s.call("challenge.open", json!({ "id": id })).is_err(), "{id}");
    }
    let only = std::env::var("CHALLENGE").unwrap_or_default();
    let all = s.call("challenge.list", Value::Null).unwrap();
    let on_disk = std::fs::read_dir(source("")).unwrap().flatten().filter(|e| e.path().join("challenge.json").exists()).count();
    assert_eq!(all.as_array().unwrap().len(), on_disk, "a challenge.json cannot be read, or the build is old");
    let chosen: Vec<Value> =
        all.as_array().unwrap().iter().filter(|c| only.is_empty() || c["id"] == only.as_str()).cloned().collect();
    assert!(!chosen.is_empty(), "no challenge called {only}");
    // Each takes several seconds, most of them compiling on more than one core.
    let width = (std::thread::available_parallelism().map_or(4, usize::from) / 3).clamp(1, 8);
    let (queue, report) = (Mutex::new(chosen.iter()), Mutex::new(vec![]));
    std::thread::scope(|scope| {
        for _ in 0..width {
            scope.spawn(|| loop {
                let Some(c) = queue.lock().unwrap().next() else { break };
                let bad = examine(c);
                report.lock().unwrap().extend(bad.into_iter().map(|b| format!("{}: {b}", c["id"])));
            });
        }
    });
    let report = report.into_inner().unwrap();
    assert!(report.is_empty(), "\n{}", report.join("\n"));
}
