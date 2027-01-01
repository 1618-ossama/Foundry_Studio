//! End-to-end tests against real Foundry binaries. They fail (not skip) if Foundry is missing.

use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use studio_core::{Config, Studio, StudioError};

type Events = Arc<Mutex<Vec<(String, Value)>>>;

fn studio() -> (Arc<Studio>, Events, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let events: Events = Default::default();
    let e = events.clone();
    let sink = Arc::new(move |t: &str, v: Value| e.lock().unwrap().push((t.into(), v)));
    (Studio::new(Config { data_dir: dir.path().join("data"), bundled_tools: None }, sink).unwrap(), events, dir)
}

fn open(s: &Arc<Studio>, dir: &tempfile::TempDir, sample: &str) {
    s.call("project.create", json!({ "sample": sample, "parent": dir.path(), "name": "p" })).unwrap();
}

fn wait_for(events: &Events, what: &str, f: impl Fn(&(String, Value)) -> bool) {
    // Generous: every test starts programs, and all of them run at once.
    let end = Instant::now() + Duration::from_secs(30);
    while !events.lock().unwrap().iter().any(&f) {
        // What did arrive tells a silent program from a slow or a failed one.
        assert!(
            Instant::now() < end,
            "timed out waiting for {what}; the last events: {:?}",
            events.lock().unwrap().iter().rev().take(5).collect::<Vec<_>>()
        );
        std::thread::sleep(Duration::from_millis(25));
    }
}

const FROM: &str = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

#[test]
fn toolchain_is_detected() {
    let (s, ..) = studio();
    let v = s.call("toolchain.status", Value::Null).unwrap();
    for t in v["tools"].as_array().unwrap() {
        assert!(t["version"].is_string(), "{t}");
    }
}

#[test]
fn build_test_and_inspect() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let b = s.call("forge.build", json!({})).unwrap();
    assert_eq!(b["ok"], true, "{b}");

    let list = s.call("contracts.list", Value::Null).unwrap();
    let vault = list["contracts"].as_array().unwrap().iter().find(|c| c["name"] == "Vault").unwrap();
    assert_eq!(vault["storageLayout"]["storage"][0]["label"], "balanceOf");
    assert!(!vault["sourceMap"].as_str().unwrap().is_empty());
    // The debugger's source for constructors.
    assert!(!vault["creationSourceMap"].as_str().unwrap().is_empty());
    assert!(list["cheatcodes"]["abi"].as_array().unwrap().iter().any(|f| f["name"] == "prank"));

    let g = s.call("contracts.graph", json!({ "tests": true })).unwrap();
    let has =
        |from: &str, to: &str, kind: &str| {
            g["edges"].as_array().unwrap().iter().any(|e| {
                e["from"].as_str().unwrap().ends_with(from) && e["to"].as_str().unwrap().ends_with(to) && e["kind"] == kind
            })
        };
    assert!(has(":VaultTest", ":Test", "inherits"), "{:#}", g["edges"]);
    // As it is written, though Forge puts a helper in place of `new Vault()` in a test.
    assert!(has(":Deploy", ":Vault", "creates") && has(":VaultTest", ":Vault", "creates"), "{:#}", g["edges"]);
    assert!(!g.to_string().contains("VmContractHelper"));
    let ids =
        |g: &Value| g["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(ids(&s.call("contracts.graph", Value::Null).unwrap()), ["src/Vault.sol:Vault"]);

    let t = s.call("forge.test", json!({ "invariantRuns": 4, "invariantDepth": 8, "fuzzRuns": 32 })).unwrap();
    let suite = &t["test/Vault.t.sol:VaultTest"]["test_results"];
    assert_eq!(suite["testFuzz_DepositThenWithdraw(uint96,uint96)"]["kind"]["Fuzz"]["runs"], 32);
    let inv = &t["test/Vault.t.sol:VaultInvariants"]["test_results"]["invariant_Solvent()"];
    assert_eq!(inv["status"], "Success");
    assert_eq!(inv["kind"]["Invariant"]["runs"], 4, "{}", inv["kind"]);
}

#[test]
fn compile_errors_become_diagnostics() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    s.call("project.write", json!({ "path": "src/Bad.sol", "content": "contract X { uint a = ; }" })).unwrap();
    let b = s.call("forge.build", json!({})).unwrap();
    assert_eq!(b["ok"], false);
    let d = b["diagnostics"].as_array().unwrap().iter().find(|d| d["severity"] == "error").unwrap().clone();
    assert_eq!((&d["file"], &d["line"], &d["column"]), (&json!("src/Bad.sol"), &json!(1), &json!(23)));
}

#[test]
fn errors_in_rewritten_tests_point_at_the_real_line() {
    let (s, _, dir) = studio();
    open(&s, &dir, "defi-lab");
    let path = dir.path().join("p/test/Defi.t.sol");
    let src = std::fs::read_to_string(&path).unwrap();
    let end = src.rfind('}').unwrap();
    std::fs::write(&path, format!("{}    function broken() public {{ uint256 bad = \"x\"; }}\n}}\n", &src[..end])).unwrap();
    let b = s.call("forge.build", json!({})).unwrap();
    let d = b["diagnostics"].as_array().unwrap().iter().find(|d| d["severity"] == "error").unwrap().clone();
    let line = src[..end].lines().count() as u64 + 1;
    assert_eq!((&d["line"], &d["column"]), (&json!(line), &json!(32)), "{d}");
}

#[test]
fn source_indices_survive_incremental_builds() {
    let (s, _, dir) = studio();
    open(&s, &dir, "defi-lab");
    s.call("forge.build", json!({})).unwrap();
    // A new first file shifts every index in the next compiler run, which does not redo Amm.sol.
    let root = dir.path().join("p/src");
    std::fs::write(root.join("AAA.sol"), "contract AAA { uint256 public v; }").unwrap();
    let lending = std::fs::read_to_string(root.join("Lending.sol")).unwrap();
    std::fs::write(root.join("Lending.sol"), format!("{lending}\n// edited\n")).unwrap();
    s.call("forge.build", json!({})).unwrap();

    let list = s.call("contracts.list", Value::Null).unwrap();
    let mut runs = std::collections::HashSet::new();
    for c in list["contracts"].as_array().unwrap().iter().filter(|c| c["test"] == false) {
        runs.insert(c["build"].clone());
        let files = &list["builds"][c["build"].as_str().unwrap()]["files"];
        // Third field of the first source-map entry: the file the contract's code comes from.
        let index = c["sourceMap"].as_str().unwrap().split(';').next().unwrap().split(':').nth(2).unwrap();
        assert_eq!(files[index], c["source"], "{} of {}", index, c["name"]);
    }
    assert_eq!(runs.len(), 2, "expected artifacts from two compiler runs");
}

#[test]
fn gas_and_coverage() {
    let (s, _, dir) = studio();
    open(&s, &dir, "evm-lab");
    let g = s.call("forge.gas", json!({ "matchContract": "GasPatternsTest" })).unwrap();
    let mean = |n: &str| {
        let c = g.as_array().unwrap().iter().find(|c| c["contract"].as_str().unwrap().ends_with(n)).unwrap();
        c["functions"]["add(uint256[])"]["mean"].as_u64().unwrap()
    };
    assert!(mean(":SumNaive") > mean(":SumCached"));
    assert!(mean(":SumCached") > mean(":SumUnchecked"));
    let c = s.call("forge.coverage", json!({})).unwrap();
    let files = c["files"].as_array().unwrap();
    assert!(files.iter().any(|f| f["file"] == "src/Layout.sol" && !f["lines"].as_array().unwrap().is_empty()));
    let arms: usize = files.iter().map(|f| f["arms"].as_array().unwrap().len()).sum();
    let branches: u64 = files.iter().map(|f| f["branches"].as_u64().unwrap()).sum();
    assert_eq!(arms as u64, branches, "every branch forge counts has a BRDA line");

    // Saved as forge wrote it; a second time it goes next to the first.
    let root = dir.path().join("p").canonicalize().unwrap();
    let save = |root: &std::path::Path, kind: &str, content: Value| {
        s.call("report.save", json!({ "root": root, "kind": kind, "stamp": "2026-01-02_03-04-05", "content": content }))
    };
    let first = save(&root, "coverage", c["lcov"].clone()).unwrap();
    assert_eq!(first["path"], "reports/coverage-2026-01-02_03-04-05.lcov");
    assert_eq!(
        std::fs::read_to_string(root.join("reports/coverage-2026-01-02_03-04-05.lcov")).unwrap(),
        c["lcov"].as_str().unwrap()
    );
    assert_eq!(save(&root, "coverage", c["lcov"].clone()).unwrap()["path"], "reports/coverage-2026-01-02_03-04-05-2.lcov");
    assert!(save(dir.path(), "coverage", json!("x")).unwrap_err().to_string().contains("Another project"));
    for (kind, content) in [("../x", json!({})), ("tests", json!("text")), ("coverage", json!({}))] {
        assert!(save(&root, kind, content).is_err(), "{kind}");
    }

    // What `.env` holds and what the run was given do not get into a file.
    std::fs::write(root.join(".env"), "PRIVATE=not-for-the-report\n").unwrap();
    let content =
        json!({ "reason": format!("not-for-the-report given-by-the-run {}/src https://rpc.example/key", root.display()) });
    let saved = s
        .call(
            "report.save",
            json!({ "root": root, "kind": "tests", "stamp": "1", "content": content, "secrets": ["given-by-the-run"] }),
        )
        .unwrap();
    let text = std::fs::read_to_string(root.join(saved["path"].as_str().unwrap())).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["reason"], "<removed> <removed> src <removed>");
}

#[test]
fn lint_reports_findings_by_severity() {
    let (s, _, dir) = studio();
    open(&s, &dir, "security-lab");
    let v = s.call("forge.lint", Value::Null).unwrap();
    let at =
        |id: &str| v["found"].as_array().unwrap().iter().find(|f| f["id"] == id).unwrap_or_else(|| panic!("no {id} in {v:#}"));
    assert!(v["found"].as_array().unwrap().iter().all(|f| f["silenced"] == false) && v["unread"] == 0);
    let reentrancy = at("reentrancy-eth");
    assert_eq!((&reentrancy["severity"], &reentrancy["file"]), (&json!("high"), &json!("src/Reentrancy.sol")));
    let line = reentrancy["line"].as_u64().unwrap() as usize;
    let source = std::fs::read_to_string(dir.path().join("p/src/Reentrancy.sol")).unwrap();
    assert!(source.lines().nth(line - 1).unwrap().contains("msg.sender.call{value: amount}"));
    assert_eq!(at("tx-origin")["severity"], "medium");
    assert_eq!(at("missing-zero-check")["severity"], "low");

    s.call("project.write", json!({ "path": "src/Bad.sol", "content": "contract { nope" })).unwrap();
    let e = s.call("forge.lint", Value::Null).unwrap_err();
    assert!(e.to_string().contains("does not compile"), "a syntax error is not a finding: {e}");
    assert!(e.to_json()["detail"].as_str().unwrap().contains("Bad.sol"));
}

/// What the settings or comments of a project switch off is found and marked, with every place as it is in the project.
#[test]
fn what_a_project_silences_is_not_lost() {
    let (s, _, dir) = studio();
    open(&s, &dir, "security-lab");
    let p = dir.path().join("p");
    let scan = || {
        let v = s.call("forge.lint", Value::Null).unwrap();
        let place =
            |f: &Value| (f["id"].as_str().unwrap().to_string(), f["file"].as_str().unwrap_or("").to_string(), f["line"].as_u64());
        let (mut heard, mut silenced) = (vec![], vec![]);
        for f in v["found"].as_array().unwrap() {
            if f["silenced"] == true { &mut silenced } else { &mut heard }.push(place(f));
        }
        heard.sort();
        silenced.sort();
        (heard, silenced, v["unread"].as_u64().unwrap())
    };
    let (all, none, _) = scan();
    assert!(none.is_empty() && all.iter().any(|f| f.0 == "reentrancy-eth"));

    let toml = std::fs::read_to_string(p.join("foundry.toml")).unwrap();
    let with = |more: &str| std::fs::write(p.join("foundry.toml"), format!("{toml}\n[lint]\n{more}\n")).unwrap();
    with("exclude_lints = [\"reentrancy-eth\", \"tx-origin\"]\nignore = [\"src/SpotOracle.sol\"]");
    let (heard, silenced, unread) = scan();
    assert!(silenced.iter().any(|f| f.0 == "reentrancy-eth") && silenced.iter().any(|f| f.0 == "tx-origin"));
    assert!(silenced.iter().any(|f| f.1 == "src/SpotOracle.sol") && !heard.iter().any(|f| f.1 == "src/SpotOracle.sol"));
    let mut both = [heard, silenced].concat();
    both.sort();
    assert_eq!((both, unread), (all.clone(), 0), "nothing is lost, and nothing is there twice");

    // By a comment in the code, which takes a line, and by one in front of the whole file.
    std::fs::write(p.join("foundry.toml"), &toml).unwrap();
    let file = p.join("src/TxOrigin.sol");
    let text = std::fs::read_to_string(&file).unwrap();
    let at = all.iter().find(|f| f.0 == "tx-origin").unwrap().2.unwrap() as usize;
    let mut lines: Vec<&str> = text.lines().collect();
    lines.insert(at - 1, "        // forge-lint: disable-next-line(tx-origin)");
    std::fs::write(&file, lines.join("\n")).unwrap();
    let (heard, silenced, unread) = scan();
    assert_eq!((silenced, unread), (vec![("tx-origin".into(), "src/TxOrigin.sol".into(), Some(at as u64 + 1))], 0));
    assert_eq!(heard.len(), all.len() - 1);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), lines.join("\n"), "the project is left alone");

    // A project that reaches out of its folder cannot be copied. Then it is said how many comments there are.
    std::fs::create_dir(dir.path().join("shared")).unwrap();
    let head = "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n";
    std::fs::write(dir.path().join("shared/Out.sol"), format!("{head}contract Out {{}}\n")).unwrap();
    std::fs::write(
        p.join("src/Reach.sol"),
        format!("{head}import {{Out}} from \"shared/Out.sol\";\ncontract Reach is Out {{}}\n"),
    )
    .unwrap();
    with("");
    let text = std::fs::read_to_string(p.join("foundry.toml")).unwrap();
    std::fs::write(
        p.join("foundry.toml"),
        text.replacen("[profile.default]", "[profile.default]\nallow_paths = [\"..\"]\nremappings = [\"shared/=../shared/\"]", 1),
    )
    .unwrap();
    let (heard, silenced, unread) = scan();
    assert_eq!((silenced.len(), unread), (0, 1), "{heard:?}");
    assert!(heard.iter().any(|f| f.0 == "reentrancy-eth"));
    let left = std::fs::read_dir(dir.path().join("data")).unwrap().flatten().filter(|e| e.path().join("foundry.toml").exists());
    assert_eq!(left.count(), 0, "no copy stays");
}

#[test]
fn anvil_lifecycle_and_opcode_traces() {
    let (s, events, _dir) = studio();
    assert!(matches!(s.call("rpc.call", json!({ "method": "eth_chainId" })), Err(StudioError::NoNode)));
    let st = s.call("anvil.start", json!({ "chainId": 4242, "accounts": 3 })).unwrap();
    assert_eq!(st["managed"], true);
    let rpc = |m: &str, p: Value| s.call("rpc.call", json!({ "method": m, "params": p })).unwrap();
    assert_eq!(rpc("eth_chainId", json!([])), "0x1092");
    assert_eq!(rpc("eth_accounts", json!([])).as_array().unwrap().len(), 3);

    // init code: SSTORE(0, 42) then return empty runtime
    let h = rpc("eth_sendTransaction", json!([{ "from": FROM, "data": "0x602a5f5500" }]));
    // Anvil returns the hash before the transaction is mined.
    while rpc("eth_getTransactionReceipt", json!([h])).is_null() {
        std::thread::sleep(Duration::from_millis(10));
    }
    let t = rpc("debug_traceTransaction", json!([h, { "enableMemory": true }]));
    let ops: Vec<&str> = t["structLogs"].as_array().unwrap().iter().map(|l| l["op"].as_str().unwrap()).collect();
    assert_eq!(ops, ["PUSH1", "PUSH0", "SSTORE", "STOP"]);
    wait_for(&events, "new head", |(t, v)| t == "chain:head" && v["number"] == "0x1");

    let url = st["url"].as_str().unwrap().to_string();
    s.call("anvil.stop", Value::Null).unwrap();
    assert!(std::net::TcpStream::connect(url.trim_start_matches("http://")).is_err(), "anvil survived stop");
}

#[test]
fn startup_failures_are_reported() {
    let (s, ..) = studio();
    let e = s.call("anvil.start", json!({ "hardfork": "nonsense" })).unwrap_err();
    assert_eq!(e.kind(), "tool");
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let e = s.call("anvil.start", json!({ "port": l.local_addr().unwrap().port() })).unwrap_err();
    assert!(e.to_string().contains("already in use"), "{e}");
}

#[test]
fn paths_cannot_escape_the_project() {
    let (s, _, dir) = studio();
    assert!(matches!(s.call("project.tree", Value::Null), Err(StudioError::NoProject)));
    open(&s, &dir, "starter");
    std::os::unix::fs::symlink("/etc", dir.path().join("p/link")).unwrap();
    for p in ["../x", "/etc/passwd", "src/../../x", "link/passwd", ""] {
        let e = s.call("project.read", json!({ "path": p })).unwrap_err();
        assert_eq!(e.kind(), "path_escape", "{p}");
        assert!(s.call("project.write", json!({ "path": p, "content": "x" })).is_err());
    }
}

#[test]
fn only_foundry_tools_run() {
    let (s, ..) = studio();
    assert!(s.call("tool.run", json!({ "tool": "bash", "args": ["-c", "id"] })).is_err());
    let o = s.call("tool.run", json!({ "tool": "cast", "args": ["to-wei", "1"] })).unwrap();
    assert_eq!(o["stdout"].as_str().unwrap().trim(), "1000000000000000000");
}

#[test]
fn terminals_stream_and_close() {
    let (s, events, _dir) = studio();
    let id = s.call("pty.open", json!({ "kind": "chisel", "cols": 80, "rows": 24 })).unwrap()["id"].clone();
    wait_for(&events, "chisel output", |(t, v)| t == "pty:data" && v["id"] == id);
    s.call("pty.close", json!({ "id": id })).unwrap();
    wait_for(&events, "pty exit", |(t, _)| t == "pty:exit");
}

#[test]
fn jobs_can_be_cancelled() {
    let (s, events, dir) = studio();
    open(&s, &dir, "starter");
    let (s2, e2) = (s.clone(), events.clone());
    let t = std::thread::spawn(move || s2.call("forge.test", json!({ "fuzzRuns": 50_000_000 })));
    wait_for(&e2, "job", |(t, v)| t == "job:start" && v["args"].to_string().contains("fuzz-runs"));
    let id = events.lock().unwrap().iter().rev().find(|(t, _)| t == "job:start").unwrap().1["id"].clone();
    s.call("job.cancel", json!({ "id": id })).unwrap();
    assert!(matches!(t.join().unwrap(), Err(StudioError::Cancelled)));
}

#[test]
fn store_and_plugins() {
    let (s, _, dir) = studio();
    s.call("store.set", json!({ "key": "sim-1", "value": { "a": 1 } })).unwrap();
    assert_eq!(s.call("store.get", json!({ "key": "sim-1" })).unwrap()["a"], 1);
    assert!(s.call("store.set", json!({ "key": "../x", "value": 1 })).is_err());
    for (n, tool) in [("good", "cast"), ("evil", "sh")] {
        let d = dir.path().join("data/plugins").join(n);
        std::fs::create_dir_all(&d).unwrap();
        let p = json!({ "name": n, "version": "1", "commands": [{ "title": "t", "tool": tool, "args": [] }] });
        std::fs::write(d.join("plugin.json"), p.to_string()).unwrap();
    }
    let v = s.call("plugins.list", Value::Null).unwrap();
    assert!(v[0]["error"].is_string() && v[0]["id"] == "evil");
    assert_eq!(v[1]["commands"][0]["tool"], "cast");

    // A plugin without code of its own is off, too, until it is enabled as it is.
    assert_eq!((&v[0]["state"], &v[1]["state"], &v[0]["hash"]), (&json!("off"), &json!("off"), &Value::Null));
    s.call("plugins.enable", json!({ "id": "good", "hash": v[1]["hash"] })).unwrap();
    assert_eq!(listed(&s, "good")["state"], "on");
    let file = dir.path().join("data/plugins/good/plugin.json");
    std::fs::write(&file, std::fs::read_to_string(&file).unwrap().replace("\"args\":[]", "\"args\":[\"send\"]")).unwrap();
    assert_eq!(listed(&s, "good")["state"], "changed");
}

#[test]
fn concurrent_nodes_do_not_adopt_each_other() {
    let nodes: Vec<_> = (0..4)
        .map(|_| {
            std::thread::spawn(|| {
                let (s, _, dir) = studio();
                let st = s.call("anvil.start", json!({}));
                (s, dir, st)
            })
        })
        .collect();
    let nodes: Vec<_> = nodes.into_iter().map(|t| t.join().unwrap()).collect();
    let mut urls: Vec<_> = nodes.iter().map(|(_, _, st)| st.as_ref().unwrap()["url"].to_string()).collect();
    urls.sort();
    urls.dedup();
    assert_eq!(urls.len(), 4);
}

#[test]
fn output_arrives_whole_and_in_order() {
    let (s, events, _dir) = studio();
    let o = s.call("tool.run", json!({ "tool": "cast", "args": ["--help"] })).unwrap();
    let e = events.lock().unwrap();
    let batches: Vec<_> = e.iter().filter(|(t, v)| t == "job:lines" && v["stream"] == "stdout").collect();
    let lines: Vec<&str> =
        batches.iter().flat_map(|(_, v)| v["lines"].as_array().unwrap()).map(|l| l.as_str().unwrap()).collect();
    let expected: Vec<&str> = o["stdout"].as_str().unwrap().lines().map(str::trim_end).collect();
    assert_eq!(lines, expected);
    assert!(lines.len() > 50);
}

#[test]
fn closing_a_terminal_ends_what_runs_in_it() {
    let (s, events, _dir) = studio();
    let open = || s.call("pty.open", json!({ "kind": "shell", "cols": 80, "rows": 24 })).unwrap()["id"].as_u64().unwrap();
    let write = |id: u64, data: &str| s.call("pty.write", json!({ "id": id, "data": data })).unwrap();
    let (stuck, other) = (open(), open());
    // A program that never reads its input, sent more than the kernel will buffer.
    let marker = format!("60.{}", std::process::id());
    write(stuck, &format!("stty raw -echo; sleep {marker}\n"));
    let running = || {
        let ps = std::process::Command::new("pgrep").args(["-f", &format!("^sleep {marker}$")]).output().unwrap();
        !ps.stdout.is_empty()
    };
    let until = |want: bool| {
        let end = Instant::now() + Duration::from_secs(8);
        while running() != want {
            assert!(Instant::now() < end, "sleep running: {}, wanted {want}", !want);
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    until(true);
    let start = Instant::now();
    write(stuck, &"x".repeat(1 << 20));
    write(other, "exit 7\n");
    s.call("pty.close", json!({ "id": stuck })).unwrap();
    assert!(start.elapsed() < Duration::from_secs(1), "blocked for {:?}", start.elapsed());
    until(false);
    wait_for(&events, "closed terminal to be reaped", |(t, v)| t == "pty:exit" && v["id"] == stuck);
    wait_for(&events, "exit code of the other", |(t, v)| t == "pty:exit" && v["id"] == other && v["code"] == 7);
}

#[test]
fn null_documents() {
    let (s, _, dir) = studio();
    s.call("store.set", json!({ "key": "gone", "value": 1 })).unwrap();
    s.call("store.set", json!({ "key": "gone", "value": null })).unwrap();
    s.call("store.set", json!({ "key": "gone", "value": null })).unwrap();
    assert!(!dir.path().join("data/gone.json").exists());
}

#[test]
fn overlapping_starts_leave_one_node() {
    let (s, _, _dir) = studio();
    let marker = 700_000 + u64::from(std::process::id()) % 90_000;
    let alive = || {
        let o = std::process::Command::new("pgrep").args(["-f", &format!("anvil .*--chain-id={marker}")]).output().unwrap();
        String::from_utf8(o.stdout).unwrap().lines().count()
    };
    let starts: Vec<_> = (0..5)
        .map(|i| {
            let s = s.clone();
            std::thread::sleep(Duration::from_millis(i * 15));
            std::thread::spawn(move || s.call("anvil.start", json!({ "chainId": marker })).is_ok())
        })
        .collect();
    let succeeded = starts.into_iter().map(|t| t.join().unwrap()).filter(|ok| *ok).count();
    assert!(succeeded >= 1, "every start failed");
    assert_eq!(alive(), 1, "exactly one node may survive");
    assert_eq!(s.call("anvil.status", Value::Null).unwrap()["running"], true);

    // Quitting in the middle of a start must not leave it behind either.
    let starting = s.clone();
    let t = std::thread::spawn(move || starting.call("anvil.start", json!({ "chainId": marker })));
    std::thread::sleep(Duration::from_millis(30));
    s.shutdown();
    let _ = t.join().unwrap();
    s.shutdown();
    assert_eq!(alive(), 0);
}

const KINDS: &str = r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Test} from "forge-std/Test.sol";
contract Count { uint256 public n; function inc(uint256 by) external { require(by < 10, "too big"); n += by; } }
contract KindsTest is Test {
    Count c;
    function setUp() public { c = new Count(); targetContract(address(c)); }
    function test_Revert() public { c.inc(3); c.inc(42); }
    function test_Same(uint256 x) public { c.inc(x); }
    function test_Same() public {}
    function test_Loop() public { uint256 s; for (uint256 i; i < 12000; i++) s += i; assertEq(s, 1); }
}
contract SetupTest is Test {
    function setUp() public { require(block.number == 99, "setup broke"); }
    function test_A() public {}
    function test_B() public {}
}
"#;

#[test]
fn debugs_a_failing_test() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    s.call("project.write", json!({ "path": "test/Kinds.t.sol", "content": KINDS })).unwrap();
    let debug = |contract: &str, test: Option<&str>, phase: Option<u32>| {
        s.call(
            "forge.debug",
            json!({ "matchContract": format!("^{contract}$"), "matchTest": test, "phase": phase, "fuzzSeed": "1" }),
        )
    };
    let revert = r"^test_Revert\(\)$";
    let v = debug("KindsTest", Some(revert), None).unwrap();
    assert_eq!(v["phases"].as_array().unwrap().len(), 2, "setUp and the test: {}", v["phases"]);
    let t = &v["trace"];
    assert_eq!((&t["failed"], &t["memory"], &t["skipped"]), (&json!(true), &json!(true), &json!(0)));
    let steps = t["structLogs"].as_array().unwrap();
    assert_eq!((&steps[0]["pc"], &steps.last().unwrap()["op"]), (&json!(0), &json!("REVERT")));
    // Count is called twice, and only the second call reverts.
    let inside: Vec<_> = steps
        .iter()
        .filter(|s| s["depth"] == 2)
        .map(|s| s["op"].as_str().unwrap())
        .filter(|o| ["STOP", "REVERT"].contains(o))
        .collect();
    assert_eq!(inside, ["STOP", "REVERT"]);
    assert!(v["contracts"].as_object().unwrap().values().any(|c| c == "test/Kinds.t.sol:Count"), "{}", v["contracts"]);
    assert_eq!(v["contracts"][v["to"].as_str().unwrap()], "test/Kinds.t.sol:KindsTest");

    let setup = debug("KindsTest", Some(revert), Some(0)).unwrap();
    assert_eq!((&setup["phase"], &setup["input"], &setup["trace"]["failed"]), (&json!(0), &json!("0x0a9254e4"), &json!(false)));

    // The parameters tell overloads apart, and the counterexample is what runs.
    let fuzz = debug("KindsTest", Some(r"^test_Same\(uint256\)$"), None).unwrap();
    let input = fuzz["input"].as_str().unwrap();
    assert!(input.len() == 10 + 64 && fuzz["trace"]["failed"] == true, "{input}");

    // Without a test to name, any of them shows why setUp failed.
    let broken = debug("SetupTest", None, None).unwrap();
    assert_eq!((&broken["input"], &broken["trace"]["failed"]), (&json!("0x0a9254e4"), &json!(true)));

    let e = debug("KindsTest", Some("^nope$"), None).unwrap_err();
    assert!(e.to_string().contains("no tests match"), "{e}");
    let left = || {
        let names = std::fs::read_dir(dir.path().join("data")).unwrap().flatten().map(|e| e.file_name().into_string().unwrap());
        names.filter(|n| n.starts_with("scratch-")).collect::<Vec<_>>()
    };
    assert!(left().len() == 1 && left()[0].ends_with("-aside"), "dumps are removed: {:?}", left());
    s.call("project.close", Value::Null).unwrap();
    assert!(left().is_empty(), "what was compiled for the debugger goes with the project");
}

/// Compilers do not build for an upgrade before it comes, but what they built can run under its rules.
#[test]
fn the_same_code_runs_under_other_rules() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let debug = |rules: &str| {
        let p = json!({ "matchContract": "^VaultTest$", "matchTest": r"^test_DepositUpdatesBalance\(", "hardfork": rules });
        s.call("forge.debug", p).unwrap()
    };
    let (old, new) = (debug("osaka"), debug("amsterdam"));
    assert_eq!((&old["rules"], &new["rules"]), (&json!("osaka"), &json!("amsterdam")));
    assert_eq!(old["artifacts"], new["artifacts"]);
    // The first deposit fills two slots, each for 97,920 gas more.
    let gas = |d: &Value| d["trace"]["gas"].as_u64().unwrap();
    assert!(gas(&new) > gas(&old) + 150_000, "{} and {}", gas(&old), gas(&new));
}

#[test]
fn debugging_a_long_test_keeps_its_end() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    s.call("project.write", json!({ "path": "test/Kinds.t.sol", "content": KINDS })).unwrap();
    // About 420,000 steps, more than the UI is given.
    let v = s.call("forge.debug", json!({ "matchContract": "^KindsTest$", "matchTest": r"^test_Loop\(\)$" })).unwrap();
    let t = &v["trace"];
    assert_eq!((&t["memory"], &t["failed"]), (&json!(false), &json!(true)));
    assert!(t["skipped"].as_u64().unwrap() > 0);
    assert_eq!(t["structLogs"].as_array().unwrap().last().unwrap()["op"], "REVERT");
}

fn scratch_dirs(dir: &tempfile::TempDir) -> usize {
    let entries = std::fs::read_dir(dir.path().join("data")).unwrap().flatten();
    entries.filter(|e| e.file_name().to_string_lossy().starts_with("scratch-")).count()
}

#[test]
fn mutation_testing_finds_what_tests_miss() {
    let (s, events, dir) = studio();
    open(&s, &dir, "starter");
    let write = |path: &str, content: &str| s.call("project.write", json!({ "path": path, "content": content })).unwrap();
    // Nothing checks the boundary, so `>=` survives. Everything else about `over` is tested.
    let source = "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Limit {\n    function over(uint256 a) external pure returns (bool) {\n        return a > 10;\n    }\n}\n";
    write("src/Limit.sol", source);
    let test = |body: &str| {
        format!("// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\nimport {{Limit}} from \"../src/Limit.sol\";\ncontract LimitTest {{ function test_Over() public {{ Limit l = new Limit(); {body} }} }}\n")
    };
    write("test/Limit.t.sol", &test("require(l.over(11)); require(!l.over(9));"));
    let run = || s.call("forge.mutate", json!({ "files": ["src/Limit.sol"], "matchContract": "^LimitTest$" }));
    let v = run().unwrap();
    let survivors = v["survivors"].as_array().unwrap();
    assert!(
        survivors.iter().any(|m| m["mutant"] == "a >= 10" && m["line"] == 5 && m["column"] == 16 && m["file"] == "src/Limit.sol"),
        "{v:#}"
    );
    let line = v["lines"].as_array().expect("forge's records add up").iter().find(|l| l["line"] == 5).unwrap();
    assert_eq!(line["survived"].as_u64().unwrap() as usize, survivors.iter().filter(|m| m["line"] == 5).count());
    assert!(line["caught"].as_u64().unwrap() > 0);

    // The fast compiler finds the same. Each installation of Foundry has its own.
    assert_eq!(s.call("toolchain.status", Value::Null).unwrap()["solar"], true);
    let fast =
        s.call("forge.mutate", json!({ "files": ["src/Limit.sol"], "matchContract": "^LimitTest$", "solar": true })).unwrap();
    assert_eq!((&fast["survivors"], &fast["summary"]["total"]), (&v["survivors"], &v["summary"]["total"]));

    // Testing the boundary catches it.
    write("test/Limit.t.sol", &test("require(l.over(11)); require(!l.over(10)); require(!l.over(9));"));
    let v = run().unwrap();
    assert!(v["survivors"].as_array().unwrap().iter().all(|m| m["mutant"] != "a >= 10"), "{v:#}");
    assert_eq!(std::fs::read_to_string(dir.path().join("p/src/Limit.sol")).unwrap(), source, "the source is untouched");

    write("test/Limit.t.sol", &test("require(l.over(1));"));
    assert!(run().unwrap_err().to_string().contains("have to pass"));
    assert!(s.call("forge.mutate", json!({ "files": ["--help"] })).is_err());

    // Cancelling must not leave the workers' copies of the project behind.
    write("test/Limit.t.sol", &test("require(l.over(11));"));
    let s2 = s.clone();
    let t = std::thread::spawn(move || s2.call("forge.mutate", json!({ "files": ["src/Vault.sol"] })));
    let end = Instant::now() + Duration::from_secs(20);
    let copies = || {
        std::fs::read_dir(dir.path().join("data"))
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("scratch-"))
            .any(|e| std::fs::read_dir(e.path()).is_ok_and(|mut d| d.next().is_some()))
    };
    while !copies() {
        assert!(Instant::now() < end && !t.is_finished(), "no worker started");
        std::thread::sleep(Duration::from_millis(5));
    }
    let id = events.lock().unwrap().iter().rev().find(|(t, _)| t == "job:start").unwrap().1["id"].clone();
    s.call("job.cancel", json!({ "id": id })).unwrap();
    assert!(matches!(t.join().unwrap(), Err(StudioError::Cancelled)));
    assert_eq!(scratch_dirs(&dir), 0);
}

#[test]
fn symbolic_testing_finds_the_one_bad_input() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    assert!(s.call("forge.symbolic", json!({ "solver": "/bin/sh" })).unwrap_err().to_string().contains("not installed"));
    let solvers = s.call("symbolic.solvers", Value::Null).unwrap();
    let Some(solver) = solvers[0]["name"].as_str() else {
        return eprintln!("SKIPPED: no SMT solver is installed (for example z3)");
    };
    let source = "pragma solidity ^0.8.20;\nimport {Test} from \"forge-std/Test.sol\";\ncontract P is Test {\n function check_Not(uint256 a) public pure { assertTrue(a != 123456789); }\n}\n";
    s.call("project.write", json!({ "path": "test/P.t.sol", "content": source })).unwrap();
    let v = s.call("forge.symbolic", json!({ "solver": solver, "matchTest": "^check_", "timeout": 20, "maxPaths": 64 })).unwrap();
    let status = |suite: &str, test: &str| v[suite]["test_results"][test]["symbolic"]["status"].clone();
    assert_eq!(status("test/VaultProperties.t.sol:VaultProperties", "check_CannotOverdraw(uint128,uint256)"), "pass");
    assert_eq!(status("test/P.t.sol:P", "check_Not(uint256)"), "fail_counterexample");
    let found = &v["test/P.t.sol:P"]["test_results"]["check_Not(uint256)"]["symbolic"];
    assert!(found["counterexample"]["args"].as_str().unwrap().starts_with("123456789"));
    assert_eq!(found["bounds"]["max_paths"], 64);

    let d = s.call("forge.debug", json!({ "solver": solver, "matchContract": "^P$", "matchTest": r"^check_Not\(" })).unwrap();
    assert!(d["input"].as_str().unwrap().ends_with("075bcd15"), "{}", d["input"]);
}

/// Processes of an Anvil with this chain id.
fn anvils(chain_id: u64) -> Vec<String> {
    let o = std::process::Command::new("pgrep").args(["-f", &format!("anvil .*--chain-id={chain_id}( |$)")]).output().unwrap();
    String::from_utf8(o.stdout).unwrap().lines().map(String::from).collect()
}

#[test]
fn extra_chains_run_beside_the_main_node() {
    let (s, _, _dir) = studio();
    // Two for each run, as another may go on beside this one.
    let base = 800_000 + u64::from(std::process::id()) % 45_000 * 2;
    let main = s.call("anvil.start", json!({})).unwrap();
    let a = s.call("networks.start", json!({ "name": "A", "chainId": base })).unwrap();
    let b = s.call("networks.start", json!({ "chainId": base + 1 })).unwrap();
    assert_eq!(b["name"], format!("Chain {}", base + 1));
    assert!(a["url"] != b["url"] && a["url"] != main["url"] && a["id"] != b["id"]);
    assert!(s.call("networks.start", json!({ "chainId": base })).unwrap_err().to_string().contains("not free"));
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let e = s.call("networks.start", json!({ "port": l.local_addr().unwrap().port() })).unwrap_err();
    assert!(e.to_string().contains("already in use"), "{e}");

    let rpc = |n: &Value, m: &str, p: Value| s.call("networks.rpc", json!({ "id": n["id"], "method": m, "params": p })).unwrap();
    assert_eq!(rpc(&a, "eth_chainId", json!([])), format!("{base:#x}"));
    assert_eq!(rpc(&b, "eth_chainId", json!([])), format!("{:#x}", base + 1));
    rpc(&a, "anvil_mine", json!(["0x3"]));
    assert_eq!(rpc(&a, "eth_blockNumber", json!([])), "0x3");
    assert_eq!(rpc(&b, "eth_blockNumber", json!([])), "0x0");
    // The main node is not one of them.
    assert_eq!(s.call("rpc.call", json!({ "method": "eth_blockNumber" })).unwrap(), "0x0");

    s.call("networks.stop", json!({ "id": a["id"] })).unwrap();
    assert_eq!((anvils(base).len(), anvils(base + 1).len()), (0, 1));
    assert!(s.call("networks.rpc", json!({ "id": a["id"], "method": "eth_chainId" })).is_err());
    assert_eq!(s.call("anvil.status", Value::Null).unwrap()["running"], true);
    // Stopping the main node leaves the others alone.
    s.call("anvil.stop", Value::Null).unwrap();
    assert_eq!(s.call("networks.status", Value::Null).unwrap().as_array().unwrap().len(), 1);

    s.shutdown();
    assert!(anvils(base + 1).is_empty(), "an extra chain survived shutdown");
    assert!(s.call("networks.start", json!({ "chainId": base })).is_err(), "started after shutdown");
    assert!(anvils(base).is_empty());
}

#[test]
fn extra_chains_die_with_the_backend() {
    let base = 900_000 + u64::from(std::process::id()) % 90_000;
    let (s, _, _dir) = studio();
    s.call("networks.start", json!({ "chainId": base })).unwrap();
    // One that ends on its own is forgotten. It is our child, found by its unique chain id.
    for pid in anvils(base) {
        assert!(std::process::Command::new("kill").args(["-9", &pid]).status().unwrap().success());
    }
    let end = Instant::now() + Duration::from_secs(5);
    while !s.call("networks.status", Value::Null).unwrap().as_array().unwrap().is_empty() {
        assert!(Instant::now() < end, "a dead chain is still listed");
        std::thread::sleep(Duration::from_millis(25));
    }

    // Quitting in the middle of a start must not leave it behind.
    let starting = s.clone();
    let t = std::thread::spawn(move || starting.call("networks.start", json!({ "chainId": base + 1 })));
    std::thread::sleep(Duration::from_millis(30));
    s.shutdown();
    let _ = t.join().unwrap();
    assert!(anvils(base + 1).is_empty());

    let (s, _, _dir) = studio();
    s.call("networks.start", json!({ "chainId": base + 2 })).unwrap();
    assert_eq!(anvils(base + 2).len(), 1);
    drop(s);
    let end = Instant::now() + Duration::from_secs(5);
    while !anvils(base + 2).is_empty() {
        assert!(Instant::now() < end, "an extra chain survived the backend");
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// A plugin folder with one view, inside the data directory.
fn plugin_with_view(dir: &tempfile::TempDir, id: &str, file: &str) -> std::path::PathBuf {
    let p = dir.path().join("data/plugins").join(id);
    std::fs::create_dir_all(&p).unwrap();
    let manifest = json!({ "name": id, "views": [{ "id": "main", "title": "Main", "file": file }] });
    std::fs::write(p.join("plugin.json"), manifest.to_string()).unwrap();
    p
}

fn listed(s: &Arc<Studio>, id: &str) -> Value {
    s.call("plugins.list", Value::Null).unwrap().as_array().unwrap().iter().find(|p| p["id"] == id).unwrap().clone()
}

#[test]
fn plugin_views_are_served_only_as_approved() {
    let (s, _, dir) = studio();
    let p = plugin_with_view(&dir, "v", "view.html");
    std::fs::write(p.join("view.html"), "<p>first</p>").unwrap();
    let hash = listed(&s, "v")["hash"].as_str().unwrap().to_string();
    assert_eq!((hash.len(), listed(&s, "v")["state"].as_str()), (64, Some("off")));

    let (status, body) = s.plugin_view("/v/main");
    assert_eq!(status, 403, "{body}");
    assert!(!body.contains("first"));
    assert!(s.call("plugins.enable", json!({ "id": "v", "hash": "0".repeat(64) })).is_err(), "a hash the user never saw");

    s.call("plugins.enable", json!({ "id": "v", "hash": hash })).unwrap();
    let (status, body) = s.plugin_view("/v/main");
    assert_eq!(status, 200);
    let (policy, view) = (body.find("Content-Security-Policy").unwrap(), body.find("<p>first</p>").unwrap());
    assert!(policy < view && body.contains("default-src 'none'"));
    let csp = studio_core::VIEW_HEADERS.iter().find(|h| h.0 == "Content-Security-Policy").unwrap().1;
    for part in ["sandbox allow-scripts;", "default-src 'none'", "connect-src 'none'", "form-action 'none'", "frame-src 'none'"] {
        assert!(csp.contains(part), "{csp}");
    }
    assert!(!csp.contains("allow-same-origin") && !csp.contains("http"));

    // Any change to what runs needs a new approval: the view file, or the manifest.
    std::fs::write(p.join("view.html"), "<p>second</p>").unwrap();
    assert_eq!(listed(&s, "v")["state"], "changed");
    assert_eq!(s.plugin_view("/v/main").0, 403);
    std::fs::write(p.join("view.html"), "<p>first</p>").unwrap();
    assert_eq!(listed(&s, "v")["state"], "on");
    let manifest = std::fs::read_to_string(p.join("plugin.json")).unwrap();
    std::fs::write(p.join("plugin.json"), format!("{manifest} ")).unwrap();
    assert_eq!(listed(&s, "v")["state"], "changed");

    s.call("plugins.disable", json!({ "id": "v" })).unwrap();
    assert_eq!(listed(&s, "v")["state"], "off");
    // The record of approvals is out of reach of the UI's document store.
    assert!(s.call("store.set", json!({ "key": "plugins.enabled", "value": { "v": hash } })).is_err());
}

#[test]
fn plugin_views_cannot_read_outside_their_folder() {
    use std::os::unix::fs::symlink;
    let (s, _, dir) = studio();
    let secret = dir.path().join("secret.txt");
    std::fs::write(&secret, "TOP SECRET").unwrap();
    let refused = |id: &str, why: &str| {
        let p = listed(&s, id);
        let error = p["view_error"].as_str().or(p["error"].as_str()).unwrap_or("").to_string();
        assert!(error.contains(why), "{id}: {p}");
        assert!(s.call("plugins.enable", json!({ "id": id, "hash": "" })).is_err());
        // The rest of a plugin with a bad view can be enabled, and its view is not served even then.
        if p["error"].is_null() {
            s.call("plugins.enable", json!({ "id": id, "hash": p["hash"] })).unwrap();
            assert_eq!((listed(&s, id)["state"].as_str(), s.plugin_view(&format!("/{id}/main")).0), (Some("on"), 403));
        } else {
            assert!(p["hash"].is_null());
        }
        assert!(!s.plugin_view(&format!("/{id}/main")).1.contains("TOP SECRET"));
    };

    plugin_with_view(&dir, "dots", "../../../secret.txt");
    refused("dots", "not a path inside");
    plugin_with_view(&dir, "absolute", secret.to_str().unwrap());
    refused("absolute", "not a path inside");
    let p = plugin_with_view(&dir, "link", "view.html");
    symlink(&secret, p.join("view.html")).unwrap();
    refused("link", "symbolic links");
    let p = plugin_with_view(&dir, "linkdir", "sub/secret.txt");
    symlink(dir.path(), p.join("sub")).unwrap();
    refused("linkdir", "symbolic links");
    let p = plugin_with_view(&dir, "pipe", "view.html");
    assert!(std::process::Command::new("mkfifo").arg(p.join("view.html")).status().unwrap().success());
    refused("pipe", "not a file");
    let p = plugin_with_view(&dir, "big", "view.html");
    std::fs::write(p.join("view.html"), "x".repeat((2 << 20) + 1)).unwrap();
    refused("big", "larger than 2048 KB");
    let p = plugin_with_view(&dir, "manifest", "view.html");
    std::fs::remove_file(p.join("plugin.json")).unwrap();
    symlink(&secret, p.join("plugin.json")).unwrap();
    refused("manifest", "symbolic links");

    for path in ["/../main", "/..%2f..%2fsecret.txt/main", "/dots/../../secret.txt", "//main", "/nope/main", ""] {
        let (status, body) = s.plugin_view(path);
        assert!(status == 403 && !body.contains("TOP SECRET"), "{path}: {body}");
    }
}

#[test]
fn plugin_decoders_are_checked() {
    let (s, _, dir) = studio();
    let write = |id: &str, decoder: Value| {
        let p = dir.path().join("data/plugins").join(id);
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("plugin.json"), json!({ "decoders": [decoder] }).to_string()).unwrap();
    };
    write(
        "good",
        json!({ "name": "WETH9", "addresses": ["0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"], "abi": ["function deposit()"] }),
    );
    write("short", json!({ "name": "x", "addresses": ["0x1234"] }));
    write("sneaky", json!({ "name": "Alice\u{202e}" }));
    assert!(listed(&s, "good")["error"].is_null());
    assert_eq!(listed(&s, "good")["decoders"][0]["name"], "WETH9");
    assert!(listed(&s, "short")["error"].as_str().unwrap().contains("not an address"));
    assert!(listed(&s, "sneaky")["error"].as_str().unwrap().contains("plain characters"));
}

#[test]
fn plugin_texts_cannot_reorder_or_hide_what_surrounds_them() {
    let (s, _, dir) = studio();
    let write = |id: &str, manifest: Value| {
        let p = dir.path().join("data/plugins").join(id);
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("plugin.json"), manifest.to_string()).unwrap();
        listed(&s, id)["error"].as_str().unwrap_or_default().to_string()
    };
    let command = |title: &str, arg: &str, input: Value| json!({ "commands": [{ "title": title, "tool": "cast", "args": [arg], "inputs": [input] }] });
    let input = json!({ "name": "a", "label": "Amount", "default": "1" });
    assert_eq!(write("good", command("Balance", "balance", input.clone())), "");
    assert_eq!(write("lines", json!({ "description": "One.\nTwo." })), "");
    let bad = [
        ("title", command("a\u{202e}b", "balance", input.clone())),
        ("arg", command("t", "a\u{2066}b", input.clone())),
        ("name", command("t", "x", json!({ "name": "a\u{200b}" }))),
        ("label", command("t", "x", json!({ "name": "a", "label": "a\u{61c}" }))),
        ("default", command("t", "x", json!({ "name": "a", "default": "a\u{2060}" }))),
        ("plugin-name", json!({ "name": "a\u{202e}" })),
        ("description", json!({ "description": "a\u{ad}" })),
    ];
    for (id, manifest) in bad {
        let error = write(id, manifest);
        assert!(error.contains("invisible or direction-changing"), "{id}: {error}");
        assert!(!error.contains('\u{202e}'), "{id}: {error}");
    }
}

#[test]
fn plugin_views_can_only_read_the_chain() {
    let (s, _, dir) = studio();
    let p = plugin_with_view(&dir, "v", "view.html");
    std::fs::write(p.join("view.html"), "").unwrap();
    s.call("anvil.start", json!({})).unwrap();
    let ask = |method: &str, params: Value| s.call("plugins.rpc", json!({ "id": "v", "method": method, "params": params }));
    let not_enabled = ask("eth_blockNumber", json!([])).unwrap_err().to_string();
    assert!(not_enabled.contains("not enabled"), "{not_enabled}");
    s.call("plugins.enable", json!({ "id": "v", "hash": listed(&s, "v")["hash"] })).unwrap();

    assert_eq!(ask("eth_blockNumber", json!([])).unwrap(), "0x0");
    assert_eq!(ask("eth_getBalance", json!([FROM, "latest"])).unwrap(), "0x21e19e0c9bab2400000");
    for method in [
        "eth_sendTransaction",
        "eth_sendRawTransaction",
        "eth_sign",
        "eth_signTransaction",
        "personal_sign",
        "eth_signTypedData_v4",
        "anvil_setBalance",
        "anvil_impersonateAccount",
        "evm_mine",
        "hardhat_setCode",
        "debug_traceCall",
        "ETH_SENDTRANSACTION",
        "eth_call ",
    ] {
        let e = ask(method, json!([{ "from": FROM, "to": FROM, "value": "0x1" }])).unwrap_err().to_string();
        assert!(e.contains("may not call"), "{method}: {e}");
    }
    assert_eq!(ask("eth_blockNumber", json!([])).unwrap(), "0x0", "nothing was mined");
}

/// `inc` three times, and only that, breaks `invariant_Under3`; `noise` changes nothing.
const COUNT: &str = "pragma solidity ^0.8.20;
import {Test} from \"forge-std/Test.sol\";
contract Count { uint256 public n; uint256 public other;
  function inc() external { n++; }
  function noise(uint8 x) external { if (x > 100) other += x; } }
contract CountTest is Test { Count c;
  function setUp() public { c = new Count(); targetContract(address(c)); }
  function invariant_Under3() public view { assertLt(c.n(), 3); }
  function invariant_Never() public view { assertLt(c.n(), type(uint256).max); } }
";

#[test]
fn a_campaign_keeps_a_corpus_that_can_be_replayed_and_minimised() {
    let (s, events, dir) = studio();
    open(&s, &dir, "starter");
    let root = dir.path().join("p");
    s.call("project.write", json!({ "path": "test/Count.t.sol", "content": COUNT })).unwrap();
    let target = json!({ "kind": "invariant", "contract": "CountTest", "test": "invariant_Under3",
        "matchContract": "^CountTest$", "matchTest": "^invariant_" });
    let with = |more: Value| {
        let mut p = target.clone();
        p.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        p
    };
    // Forge keeps what reaches new code, which need not include a sequence that breaks the invariant.
    // With this seed it does.
    // One of the two invariants never breaks, so the campaign lasts its seven seconds: forge reports after five.
    let v = s.call("campaign.run", with(json!({ "seconds": 7, "workers": 1, "corpus": true, "fuzzSeed": "0x1" }))).unwrap();
    let results = &v["test/Count.t.sol:CountTest"]["test_results"];
    assert!(results.to_string().contains("assertion failed: 3 >= 3"), "{results:#}");
    let said = |what: &str| {
        events
            .lock()
            .unwrap()
            .iter()
            .any(|(t, v)| t == "job:lines" && v["stream"] == "stderr" && v["lines"].to_string().contains(what))
    };
    assert!(said(r#"\"event\":\"pulse\""#) && said("cumulative_edges_seen") && said("corpus_count"));

    let c = s.call("campaign.corpus", target.clone()).unwrap();
    assert_eq!(c["configured"], false);
    assert!(c["dir"].as_str().unwrap().ends_with("cache/studio-corpus/invariant/CountTest"), "{}", c["dir"]);
    assert!(!c["saved"].as_array().unwrap().is_empty());
    let entries = c["entries"].as_array().unwrap();
    assert_eq!(c["total"].as_u64().unwrap() as usize, entries.len());
    let incs = |e: &Value| e["sequence"].as_array().unwrap().iter().filter(|c| c["decoded"]["call"] == "Count.inc()").count();
    let breaking = entries.iter().find(|e| incs(e) >= 3).expect("an entry that breaks the invariant");
    // The conditions of the campaign come along, though `forge fuzz` has no flags for some of them.
    let one =
        |e: &Value| with(json!({ "entry": e["path"], "matchTest": r"^invariant_Under3\(", "fuzzSeed": "0x1", "fuzzRuns": 5 }));
    let mut forked = one(breaking);
    forked["forkUrl"] = json!("http://127.0.0.1:1");
    let e = s.call("campaign.replay", forked).map_or_else(|e| e.to_json().to_string(), |v| v.to_string());
    assert!(e.contains("127.0.0.1:1") || e.to_lowercase().contains("connect"), "the fork must not be left out silently: {e}");

    let r = s.call("campaign.replay", one(breaking)).unwrap();
    assert_eq!(r["status"], "Failure", "{r}");
    assert!(r["reason"].as_str().unwrap().contains("invariant_Under3"), "{r}");
    let short = s.call("campaign.tmin", one(breaking)).unwrap();
    assert_eq!((short["sequence"].as_array().unwrap().len(), incs(&short)), (3, 3), "{short:#}");
    assert_eq!(s.call("campaign.replay", one(&short)).unwrap()["status"], "Failure");

    let m = s.call("campaign.cmin", target.clone()).unwrap();
    assert!(m["after"].as_u64().unwrap() >= 1 && m["after"].as_u64() <= m["before"].as_u64(), "{m}");
    assert_eq!(s.call("campaign.corpus", target.clone()).unwrap()["total"], m["after"]);

    for bad in ["/etc/hostname", "foundry.toml"] {
        let e = s.call("campaign.replay", with(json!({ "entry": root.join(bad) }))).unwrap_err();
        assert!(e.to_string().contains("gone"), "{e}");
    }
    assert!(s.call("campaign.corpus", json!({ "kind": "fuzz", "contract": "..", "test": "x" })).is_err());

    s.call("campaign.forget", target.clone()).unwrap();
    s.call("campaign.clear", target.clone()).unwrap();
    let c = s.call("campaign.corpus", target.clone()).unwrap();
    assert_eq!((c["total"].as_u64(), c["saved"].as_array().unwrap().len()), (Some(0), 0));

    // A directory chosen in foundry.toml is the one that is read.
    let config = std::fs::read_to_string(root.join("foundry.toml")).unwrap();
    std::fs::write(root.join("foundry.toml"), config.replace("[invariant]", "[invariant]\ncorpus_dir = \"my-corpus\"")).unwrap();
    let c = s.call("campaign.corpus", target.clone()).unwrap();
    assert_eq!(c["configured"], true);
    assert!(c["dir"].as_str().unwrap().ends_with("p/my-corpus/CountTest"), "{}", c["dir"]);
    std::fs::write(root.join("foundry.toml"), config).unwrap();

    // Stopping.
    let s2 = s.clone();
    let p = with(json!({ "seconds": 120, "workers": 1, "corpus": false, "matchTest": "^invariant_Never" }));
    let before = events.lock().unwrap().len();
    let t = std::thread::spawn(move || s2.call("campaign.run", p));
    let job = |e: &(String, Value)| e.0 == "job:start" && e.1["set"].to_string().contains("STUDIO_CAMPAIGN");
    let end = Instant::now() + Duration::from_secs(20);
    let id = loop {
        if let Some(e) = events.lock().unwrap().iter().skip(before).find(|e| job(e)) {
            break e.1["id"].clone();
        }
        assert!(Instant::now() < end && !t.is_finished(), "no campaign started");
        std::thread::sleep(Duration::from_millis(10));
    };
    s.call("job.cancel", json!({ "id": id })).unwrap();
    assert!(matches!(t.join().unwrap(), Err(StudioError::Cancelled)));
    assert_eq!(s.call("campaign.corpus", target).unwrap()["total"], 0, "no corpus was asked for");
}

#[test]
fn a_replay_for_the_debugger_leaves_nothing_behind() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let file = dir.path().join("p/test/StudioReplay.t.sol");
    let code = "pragma solidity ^0.8.20;\ncontract StudioReplay { function test_regression_x() public pure {} }\n";
    let debug = || {
        s.call(
            "forge.debug",
            json!({ "matchContract": "^StudioReplay$", "matchTest": "^test_regression_x",
                "replay": { "path": "test/StudioReplay.t.sol", "code": code } }),
        )
    };
    let d = debug().unwrap();
    assert!(d["trace"]["structLogs"].as_array().unwrap().len() > 5);
    assert!(!file.exists());
    // Without its source there is nothing to show of it, neither in this run nor in the project's build.
    assert!(!d["artifacts"].to_string().contains("StudioReplay") && !dir.path().join("p/out/StudioReplay.t.sol").exists());
    // A file of the user's by that name is left alone.
    std::fs::write(&file, "// mine\n").unwrap();
    assert!(debug().unwrap_err().to_string().contains("exists"));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "// mine\n");
    let elsewhere = json!({ "replay": { "path": "src/Vault.sol", "code": "" }, "matchTest": "x" });
    assert!(s.call("forge.debug", elsewhere).unwrap_err().to_string().contains("its own file"));
}

#[test]
fn symbolic_testing_follows_invariant_call_sequences() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let solvers = s.call("symbolic.solvers", Value::Null).unwrap();
    let Some(solver) = solvers[0]["name"].as_str() else {
        return eprintln!("SKIPPED: no SMT solver is installed (for example z3)");
    };
    // Open only after `a` with the one right key, then `b`.
    let source = "pragma solidity ^0.8.20;\nimport {Test} from \"forge-std/Test.sol\";
contract Gate { uint256 public stage;
  function a(uint256 k) external { if (k == 0xdeadbeef1234 && stage == 0) stage = 1; }
  function b() external { if (stage == 1) stage = 2; } }
contract GateTest is Test { Gate g;
  function setUp() public { g = new Gate(); targetContract(address(g)); targetSender(address(0xB0B)); }
  function invariant_NeverOpen() public view { assertLt(g.stage(), 2); } }\n";
    s.call("project.write", json!({ "path": "test/G.t.sol", "content": source })).unwrap();
    let run = |depth: u32| {
        let p = json!({ "solver": solver, "matchContract": "^GateTest$", "matchTest": "^invariant_", "invariantSymbolicDepth": depth,
            "invariantRuns": 1, "invariantDepth": 1 });
        s.call("forge.symbolic", p).unwrap()["test/G.t.sol:GateTest"]["test_results"]["invariant_NeverOpen()"].clone()
    };
    // One call cannot open it.
    let one = run(1);
    assert_eq!(
        (&one["symbolic"]["status"], &one["symbolic"]["bounds"]["invariant_depth"]),
        (&json!("pass"), &json!(1)),
        "{one:#}"
    );
    let two = run(2);
    assert_eq!(two["symbolic"]["status"], "fail_counterexample", "{two:#}");
    let calls = two["invariant_failures"][0]["counterexample"]["Sequence"][1].as_array().unwrap();
    assert_eq!(calls.iter().map(|c| c["signature"].as_str().unwrap()).collect::<Vec<_>>(), ["a(uint256)", "b()"]);
    assert_eq!(calls[0]["raw_args"], "244837814047284"); // 0xdeadbeef1234

    let d = s.call("forge.debug", json!({ "solver": solver, "invariantSymbolicDepth": 2, "matchContract": "^GateTest$", "matchTest": r"^invariant_NeverOpen\(" }))
        .unwrap();
    // setUp, the two calls, then the check.
    assert_eq!(d["phases"].as_array().unwrap().len(), 4, "{}", d["phases"]);
}

#[test]
fn a_project_cannot_have_other_folders_deleted() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let keep = |path: &str| {
        let f = dir.path().join(path);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(&f, "mine").unwrap();
        f
    };
    let kept = [
        keep("Documents/letter.txt"),
        keep("Documents/worker0/corpus/a.json"),
        keep("failures/Documents/x"),
        keep("p/notes/a.txt"),
    ];
    let target = |contract: &str| json!({ "kind": "invariant", "contract": contract, "test": "invariant_A" });
    let config = |corpus: &str, failures: &str| {
        let text = format!("[profile.default]\n[invariant]\ncorpus_dir = \"{corpus}\"\nfailure_persist_dir = \"{failures}\"\n");
        std::fs::write(dir.path().join("p/foundry.toml"), text).unwrap();
    };
    config("..", "..");
    assert!(s.call("campaign.clear", target("Documents")).unwrap_err().to_string().contains("left alone"));
    assert!(s.call("campaign.forget", target("Documents")).unwrap_err().to_string().contains("left alone"));
    config(&dir.path().display().to_string(), ".");
    assert!(s.call("campaign.clear", target("Documents")).is_err());
    // Inside the project, but not a corpus.
    config(".", ".");
    assert!(s.call("campaign.clear", target("notes")).is_err());
    std::os::unix::fs::symlink(dir.path().join("Documents"), dir.path().join("p/Linked")).unwrap();
    assert!(s.call("campaign.clear", target("Linked")).is_err());
    assert!(kept.iter().all(|f| f.exists()));
    // A link to something else of the project, where forge would keep saved failures.
    std::fs::create_dir_all(dir.path().join("p/failures")).unwrap();
    std::os::unix::fs::symlink("../src", dir.path().join("p/failures/Saved")).unwrap();
    assert!(s.call("campaign.forget", target("Saved")).unwrap_err().to_string().contains("left alone"));
    assert!(dir.path().join("p/src/Vault.sol").exists());
    // A real one goes.
    let entry = keep("p/Vaults/worker0/corpus/a.json");
    s.call("campaign.clear", target("Vaults")).unwrap();
    assert!(!entry.exists());
}

fn call_rpc(s: &Arc<Studio>, method: &str, params: Value) -> Value {
    s.call("rpc.call", json!({ "method": method, "params": params })).unwrap_or_else(|e| panic!("{method}: {e}"))
}

/// Runtime code that adds the first word of calldata to slot 0, preceded by its constructor.
const ADDER: &str = "0x600e600c600039600e6000f3600035600054018060005560005260206000f3";

fn wait_for_receipt(s: &Arc<Studio>, hash: &str) -> Value {
    let end = Instant::now() + Duration::from_secs(10);
    loop {
        let r = call_rpc(s, "eth_getTransactionReceipt", json!([hash]));
        if !r.is_null() {
            return r;
        }
        assert!(Instant::now() < end, "not mined");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Deploys the adder and calls it with 5 then 7. Returns its address and the three hashes.
fn add_5_and_7(s: &Arc<Studio>) -> (String, Vec<String>) {
    let send = |tx: Value| call_rpc(s, "eth_sendTransaction", json!([tx])).as_str().unwrap().to_string();
    let mut hashes = vec![send(json!({ "from": FROM, "data": ADDER }))];
    let address = wait_for_receipt(s, &hashes[0])["contractAddress"].as_str().unwrap().to_string();
    for n in [5, 7] {
        hashes.push(send(json!({ "from": FROM, "to": address, "data": format!("0x{n:064x}") })));
        wait_for_receipt(s, hashes.last().unwrap());
    }
    (address, hashes)
}

fn export_request(path: &std::path::Path, hashes: &[&String]) -> Value {
    json!({
        "path": path, "title": "Adder", "notes": "# Why\nTwo calls.", "labels": [], "contracts": [],
        "allHistory": false, "includeSources": true,
        "transactions": hashes.iter().map(|h| json!({ "hash": h, "note": "look" })).collect::<Vec<_>>(),
    })
}

fn gunzip_file(path: &std::path::Path) -> Value {
    serde_json::from_reader(flate2::read::GzDecoder::new(std::fs::File::open(path).unwrap())).unwrap()
}

fn gzip_file(path: &std::path::Path, content: &[u8]) {
    let mut gz = flate2::write::GzEncoder::new(std::fs::File::create(path).unwrap(), Default::default());
    std::io::Write::write_all(&mut gz, content).unwrap();
    gz.finish().unwrap();
}

#[test]
fn experiment_round_trip_between_two_studios() {
    let (a, _, dir_a) = studio();
    a.call("anvil.start", json!({ "chainId": 4242, "mnemonic": "test test test test test test test test test test test junk" }))
        .unwrap();
    let (address, hashes) = add_5_and_7(&a);
    let file = dir_a.path().join("adder.experiment.json.gz");
    let out = a.call("experiment.export", export_request(&file, &[&hashes[2], &hashes[1]])).unwrap();
    assert_eq!(out["warnings"], json!([]));
    assert!(a.call("experiment.export", export_request(&file, &[])).unwrap_err().to_string().contains("already exists"));

    let doc = gunzip_file(&file);
    let text = doc.to_string();
    for secret in [std::env::var("HOME").unwrap().as_str(), dir_a.path().to_str().unwrap(), "test junk", "http://"] {
        assert!(!text.contains(secret), "the export contains {secret}");
    }
    assert_eq!(doc["node"]["chainId"], 4242);
    // Blocks 2 and 3 hold the listed calls, so the states before them are kept: not the genesis one.
    assert_eq!(doc["state"]["historical_states"].as_array().unwrap().len(), 2);

    let (b, _, dir_b) = studio();
    b.call("anvil.start", json!({})).unwrap();
    let seen = b.call("experiment.inspect", json!({ "path": file })).unwrap();
    assert_eq!(seen["transactions"][0], json!({ "hash": hashes[2], "note": "look", "block": 3 }));
    assert_eq!(call_rpc(&b, "eth_blockNumber", json!([])), "0x0", "looking must not load");
    let loaded = b.call("experiment.load", json!({ "path": file, "stamp": seen["stamp"] })).unwrap();
    assert_eq!(loaded["notes"], "# Why\nTwo calls.");
    assert_eq!(call_rpc(&b, "eth_chainId", json!([])), "0x1092");
    assert_eq!(call_rpc(&b, "eth_getStorageAt", json!([address, "0x0", "latest"])), format!("0x{:064x}", 12));
    for (hash, sum) in [(&hashes[1], 5), (&hashes[2], 12)] {
        let t = call_rpc(&b, "debug_traceTransaction", json!([hash, {}]));
        // What the replayed call stores: SSTORE takes the slot from the top, the value from below it.
        let store = t["structLogs"].as_array().unwrap().iter().find(|l| l["op"] == "SSTORE").unwrap();
        let stack = store["stack"].as_array().unwrap();
        assert_eq!(stack[stack.len() - 2].as_str().unwrap(), format!("0x{sum:x}"));
    }
    // The deployment was not listed, so its history was left behind, but it is still there to read.
    assert!(!call_rpc(&b, "eth_getTransactionReceipt", json!([hashes[0]])).is_null());
    assert!(b.call("rpc.call", json!({ "method": "debug_traceTransaction", "params": [hashes[0], {}] })).is_err());
    let left = std::fs::read_dir(dir_b.path().join("data/experiments")).unwrap().count();
    assert_eq!(left, 0, "the state handed to Anvil is removed");
    // A loaded experiment can be passed on.
    let again = dir_b.path().join("again.experiment.json.gz");
    let mut all = export_request(&again, &[&hashes[1], &hashes[2]]);
    all["allHistory"] = json!(true);
    b.call("experiment.export", all).unwrap();
    // Everything this node has: still only the two states the first file brought.
    assert_eq!(gunzip_file(&again)["state"]["historical_states"].as_array().unwrap().len(), 2);
    let full = dir_a.path().join("full.experiment.json.gz");
    let mut all = export_request(&full, &[&hashes[1]]);
    all["allHistory"] = json!(true);
    a.call("experiment.export", all).unwrap();
    // The source node has all three: before blocks 1, 2 and 3.
    assert_eq!(gunzip_file(&full)["state"]["historical_states"].as_array().unwrap().len(), 3);
}

#[test]
fn experiment_files_are_not_trusted() {
    let (s, _, dir) = studio();
    s.call("anvil.start", json!({})).unwrap();
    let (address, hashes) = add_5_and_7(&s);
    let file = dir.path().join("good.experiment.json.gz");
    let mut leaky = export_request(&file, &[&hashes[1]]);
    leaky["notes"] = json!("RPC is https://user:secret@node.example");
    let e = s.call("experiment.export", leaky).unwrap_err().to_string();
    assert!(e.contains("the notes contains an RPC URL with credentials") && !file.exists(), "{e}");
    assert!(s.call("experiment.export", export_request(&dir.path().join("foundry.toml"), &[])).is_err());
    s.call("experiment.export", export_request(&file, &[&hashes[1]])).unwrap();
    let good = gunzip_file(&file);
    s.call("anvil.stop", Value::Null).unwrap();

    let bad = dir.path().join("bad.experiment.json.gz");
    let refused = |content: &[u8], expect: &str| {
        gzip_file(&bad, content);
        let e = s.call("experiment.inspect", json!({ "path": bad })).unwrap_err().to_string();
        assert!(e.contains(expect), "expected “{expect}”, got “{e}”");
    };
    let changed = |f: &dyn Fn(&mut Value)| {
        let mut v = good.clone();
        f(&mut v);
        v.to_string().into_bytes()
    };
    refused(b"[1]", "not an experiment file");
    refused(&changed(&|v| v["version"] = json!(2)), "format version 2");
    refused(&changed(&|v| v["extra"] = json!(1)), "unknown field");
    refused(&changed(&|v| v["sources"] = json!({ "../../.bashrc": "x" })), "source path is unsafe");
    refused(&changed(&|v| v["labels"] = json!([{ "address": "0x1", "name": "x" }])), "label is malformed");
    refused(&changed(&|v| v["transactions"][0]["hash"] = json!(format!("0x{:064x}", 1))), "not in the chain state");
    refused(&changed(&|v| v["state"]["accounts"][address.to_lowercase()]["code"] = json!("zz")), "account code");
    refused(&changed(&|v| v["state"]["shell"] = json!("x")), "unknown section");
    refused(&vec![b' '; (256 << 20) + 1], "more than 256 MB");

    std::fs::write(&bad, "plain text").unwrap();
    assert!(s.call("experiment.inspect", json!({ "path": bad })).unwrap_err().to_string().contains("gzip"));
    assert!(s.call("experiment.inspect", json!({ "path": "relative" })).is_err());
    assert!(s.call("experiment.inspect", json!({ "path": "/dev/null" })).unwrap_err().to_string().contains("not a file"));
    // The file that was looked at is the one that gets loaded.
    let seen = s.call("experiment.inspect", json!({ "path": file })).unwrap();
    gzip_file(&file, &changed(&|v| v["title"] = json!("Swapped")));
    assert!(s.call("experiment.load", json!({ "path": file, "stamp": seen["stamp"] })).is_err());
    assert_eq!(s.call("anvil.status", Value::Null).unwrap()["running"], false);
}

#[test]
fn experiment_recorded_on_a_fork_replays_without_it() {
    let (up, ..) = studio();
    let upstream = up.call("anvil.start", json!({})).unwrap()["url"].as_str().unwrap().to_string();
    let (address, deployed) = add_5_and_7(&up);
    let (s, _, dir) = studio();
    s.call("anvil.start", json!({ "forkUrl": upstream })).unwrap();
    let call = json!([{ "from": FROM, "to": address, "data": format!("0x{:064x}", 30) }]);
    let hash = call_rpc(&s, "eth_sendTransaction", call).as_str().unwrap().to_string();
    wait_for_receipt(&s, &hash);
    let file = dir.path().join("fork.experiment.json.gz");
    let e = s.call("experiment.export", export_request(&file, &[&deployed[2]])).unwrap_err().to_string();
    assert!(e.contains("before the fork"), "{e}");
    s.call("experiment.export", export_request(&file, &[&hash])).unwrap();
    assert!(!gunzip_file(&file).to_string().contains(upstream.trim_start_matches("http://")));

    // With an endpoint for the forked chain, what happened before the fork is there too.
    let (b, ..) = studio();
    let seen = b.call("experiment.inspect", json!({ "path": file })).unwrap();
    b.call("experiment.load", json!({ "path": file, "stamp": seen["stamp"], "forkUrl": upstream })).unwrap();
    assert!(!call_rpc(&b, "eth_getTransactionByHash", json!([deployed[0]])).is_null());
    assert_eq!(call_rpc(&b, "eth_getStorageAt", json!([address, "0x0", "latest"])), format!("0x{:064x}", 42));
    drop(up);

    let seen = b.call("experiment.inspect", json!({ "path": file })).unwrap();
    assert_eq!(seen["fork"], json!({ "block": 3 }));
    b.call("experiment.load", json!({ "path": file, "stamp": seen["stamp"] })).unwrap();
    // 5 + 7 came from the forked chain, and are in the file because the call read them.
    let t = call_rpc(&b, "debug_traceTransaction", json!([hash, { "tracer": "prestateTracer" }]));
    assert_eq!(t[address.to_lowercase()]["storage"][format!("0x{:064x}", 0)], format!("0x{:064x}", 12));
    assert_eq!(call_rpc(&b, "eth_getStorageAt", json!([address, "0x0", "latest"])), format!("0x{:064x}", 42));
}

/// Slither is optional. Its test runs it for real, where it is installed.
fn analyser(s: &Arc<Studio>, name: &str) -> bool {
    let status = s.call("analysers.status", Value::Null).unwrap();
    let tool = status.as_array().unwrap().iter().find(|t| t["name"] == name).unwrap().clone();
    assert!(tool["install"].as_str().unwrap().contains(name), "{tool}");
    let installed = tool["version"].is_string();
    if !installed {
        eprintln!("SKIPPED: {name} is not installed");
    }
    installed
}

/// `(detector, file, line)` of every finding, sorted.
fn places(found: &Value) -> Vec<(String, String, u64)> {
    let mut places: Vec<_> = found
        .as_array()
        .unwrap()
        .iter()
        .map(|f| (f["id"].as_str().unwrap().into(), f["file"].as_str().unwrap().into(), f["line"].as_u64().unwrap()))
        .collect();
    places.sort();
    places
}

#[test]
fn only_known_analysers_run() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    for tool in ["forge", "aderyn"] {
        let e = s.call("analysers.run", json!({ "tool": tool })).unwrap_err();
        assert!(matches!(e, StudioError::BadRequest(_)), "{e}");
    }
}

#[test]
fn slither_reports_the_flaws_of_the_security_lab() {
    let (s, events, dir) = studio();
    open(&s, &dir, "security-lab");
    if !analyser(&s, "slither") {
        return;
    }
    s.call("forge.build", json!({})).unwrap();
    let artifact = dir.path().join("p/out/Reentrancy.sol/VulnerableBank.json");
    let before = std::fs::read(&artifact).unwrap();

    let found = s.call("analysers.run", json!({ "tool": "slither" })).unwrap();
    let at = |id: &str, file: &str, line| (id.to_string(), format!("src/{file}.sol"), line);
    assert_eq!(
        places(&found),
        [
            at("arbitrary-send-eth", "TxOrigin", 12),
            at("divide-before-multiply", "SpotOracle", 29),
            at("divide-before-multiply", "SpotOracle", 49),
            at("low-level-calls", "Reentrancy", 19),
            at("low-level-calls", "Reentrancy", 36),
            at("missing-zero-check", "TxOrigin", 12),
            at("missing-zero-check", "TxOrigin", 24),
            at("reentrancy-eth", "Reentrancy", 19),
            at("solc-version", "Reentrancy", 2),
            at("tx-origin", "TxOrigin", 11),
        ]
    );
    // It neither cleans nor rebuilds what the app reads.
    assert_eq!(std::fs::read(&artifact).unwrap(), before);
    wait_for(&events, "the job to end", |(t, v)| t == "job:exit" && v["code"] == 0);
    assert!(std::fs::read_dir(dir.path().join("data"))
        .unwrap()
        .flatten()
        .all(|e| { !e.file_name().to_string_lossy().starts_with("analyse-") }));

    // What the project silences comes as well, and is marked: by its settings, by a file, and by a comment.
    assert!(found.as_array().unwrap().iter().all(|f| f["silenced"] == false));
    let p = dir.path().join("p");
    let settings = r#"{ "detectors_to_exclude": "reentrancy-eth", "filter_paths": "SpotOracle" }"#;
    std::fs::write(p.join("slither.config.json"), settings).unwrap();
    let file = p.join("src/TxOrigin.sol");
    let text = std::fs::read_to_string(&file).unwrap();
    let mut lines: Vec<&str> = text.lines().collect();
    lines.insert(10, "        // slither-disable-next-line tx-origin");
    std::fs::write(&file, lines.join("\n")).unwrap();
    let again = s.call("analysers.run", json!({ "tool": "slither" })).unwrap();
    assert_eq!(again.as_array().unwrap().len(), found.as_array().unwrap().len());
    let silenced: Value = again.as_array().unwrap().iter().filter(|f| f["silenced"] == true).cloned().collect();
    assert_eq!(
        places(&silenced),
        [
            at("divide-before-multiply", "SpotOracle", 29),
            at("divide-before-multiply", "SpotOracle", 49),
            at("reentrancy-eth", "Reentrancy", 19),
            // It names every file, so the one that is filtered takes it along.
            at("solc-version", "Reentrancy", 2),
            at("tx-origin", "TxOrigin", 12),
        ]
    );

    // It would run a program that the settings name, and trusting this project did not say so.
    let (program, ran) = (dir.path().join("program"), dir.path().join("ran"));
    std::fs::write(&program, format!("#!/bin/sh\ntouch '{}'\n", ran.display())).unwrap();
    std::fs::set_permissions(&program, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    std::fs::write(p.join("slither.config.json"), json!({ "compile_custom_build": program, "solc": program }).to_string())
        .unwrap();
    let third = s.call("analysers.run", json!({ "tool": "slither" })).unwrap();
    assert!(!ran.exists() && third.as_array().unwrap().len() == found.as_array().unwrap().len());

    s.call("project.write", json!({ "path": "src/Bad.sol", "content": "contract { nope" })).unwrap();
    let e = s.call("analysers.run", json!({ "tool": "slither" })).unwrap_err();
    assert!(e.to_string().starts_with("Slither could not analyse the project"), "{e}");
}

#[test]
fn language_server_sees_unsaved_text_and_ends_with_the_project() {
    let (s, events, dir) = studio();
    open(&s, &dir, "starter");
    let root = dir.path().join("p").canonicalize().unwrap();
    // A project that names its own compiler: nothing the editor does may run it.
    let marker = dir.path().join("compiler-ran");
    let solc = dir.path().join("solc");
    std::fs::write(&solc, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
    std::fs::set_permissions(&solc, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let toml = std::fs::read_to_string(root.join("foundry.toml")).unwrap();
    let toml = toml.replace("src = ", &format!("solc = \"{}\"\nsrc = ", solc.display()));
    std::fs::write(root.join("foundry.toml"), toml).unwrap();
    let started = s.call("lsp.start", json!({ "id": 7 })).unwrap();
    assert_eq!(started["root"], json!(root));
    let pid = started["pid"].as_u64().unwrap();
    let alive = |pid: u64| std::path::Path::new(&format!("/proc/{pid}")).exists();
    let send = |m: Value| s.call("lsp.send", json!({ "id": 7, "message": m })).unwrap();
    let reply = |id: u64| {
        let of =
            |e: &(String, Value)| e.0 == "lsp:message" && e.1["message"]["id"] == id && e.1["message"].get("method").is_none();
        wait_for(&events, "a reply", of);
        events.lock().unwrap().iter().find(|e| of(e)).unwrap().1["message"]["result"].clone()
    };
    let root_uri = format!("file://{}", root.display());
    send(
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "rootUri": root_uri, "capabilities": {}, "workspaceFolders": [{ "uri": root_uri, "name": "p" }] } }),
    );
    assert_eq!(reply(1)["capabilities"]["definitionProvider"], true);
    send(json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} }));
    // Unsaved: two lines above the declaration that are not on disk.
    let vault = std::fs::read_to_string(root.join("src/Vault.sol")).unwrap();
    let text = format!("\n\n{vault}");
    let uri = format!("{root_uri}/src/Vault.sol");
    send(
        json!({ "jsonrpc": "2.0", "method": "textDocument/didOpen", "params": { "textDocument": { "uri": uri, "languageId": "solidity", "version": 1, "text": text } } }),
    );
    // `totalDeposits += msg.value;` is on line 17 of the file, so index 18 here.
    send(
        json!({ "jsonrpc": "2.0", "id": 2, "method": "textDocument/definition", "params": { "textDocument": { "uri": uri }, "position": { "line": 18, "character": 10 } } }),
    );
    // Declared on line 7 of the file.
    assert_eq!(reply(2)[0]["range"]["start"], json!({ "line": 8, "character": 19 }));

    send(json!({ "jsonrpc": "2.0", "method": "textDocument/didSave", "params": { "textDocument": { "uri": uri } } }));
    send(
        json!({ "jsonrpc": "2.0", "id": 3, "method": "workspace/executeCommand", "params": { "command": "solar.reindex", "arguments": [] } }),
    );
    assert_eq!(reply(3)["success"], true);
    std::thread::sleep(Duration::from_secs(2));
    assert!(!marker.exists(), "the project's compiler was run");

    s.call("project.close", Value::Null).unwrap();
    wait_for(&events, "the server to be stopped", |e| e.0 == "lsp:exit" && e.1["id"] == 7 && e.1["stopped"] == true);
    assert!(!alive(pid));
    assert!(s.call("lsp.send", json!({ "id": 7, "message": {} })).is_err());
    assert!(matches!(s.call("lsp.start", json!({ "id": 8 })), Err(StudioError::NoProject)));

    // A server that dies on its own is reported as such.
    s.call("project.open", json!({ "path": root })).unwrap();
    let pid = s.call("lsp.start", json!({ "id": 9 })).unwrap()["pid"].as_u64().unwrap();
    assert!(std::process::Command::new("kill").args(["-9", &pid.to_string()]).status().unwrap().success());
    wait_for(&events, "the death to be reported", |e| e.0 == "lsp:exit" && e.1["id"] == 9 && e.1["stopped"] == false);
}

#[test]
fn a_hostile_project_can_be_opened_and_searched() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let p = dir.path().join("p");
    std::fs::write(dir.path().join("private.txt"), "needle outside").unwrap();
    std::fs::write(p.join("src/note.txt"), "needle inside").unwrap();
    std::fs::create_dir_all(p.join("out/deep")).unwrap();
    let link = |to: &str, at: &str| std::os::unix::fs::symlink(to, p.join(at)).unwrap();
    link("../../private.txt", "src/leak.txt");
    link("/dev/zero", "src/endless.txt");
    // Read when the project opens: without end, and in circles.
    link("/dev/zero", "out/endless.json");
    link(".", "out/loop");
    link("..", "out/deep/up");
    assert!(std::process::Command::new("mkfifo").arg(p.join("src/pipe.txt")).status().unwrap().success());
    let started = Instant::now();
    s.call("contracts.list", Value::Null).unwrap();
    let hits = s.call("project.search", json!({ "query": "needle" })).unwrap();
    assert_eq!(
        hits.as_array().unwrap().iter().map(|h| h["path"].as_str().unwrap()).collect::<Vec<_>>(),
        ["src/note.txt"],
        "{hits}"
    );
    assert!(s.call("project.read", json!({ "path": "src/pipe.txt" })).is_err());
    assert!(started.elapsed() < Duration::from_secs(5));
}

/// Every file below `dir`, with the time it was written.
fn written(dir: &std::path::Path, out: &mut std::collections::BTreeMap<PathBuf, std::time::SystemTime>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        match e.file_type().unwrap().is_dir() {
            true => written(&e.path(), out),
            false => drop(out.insert(e.path(), e.metadata().unwrap().modified().unwrap())),
        }
    }
}

/// Whichever command compiled a file last, the next build has nothing to do, and the app finds all that it needs.
fn leaves_no_work(runs: &[(&str, Value)]) {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    s.call("forge.build", json!({})).unwrap();
    let (vault, out) = (dir.path().join("p/src/Vault.sol"), dir.path().join("p/out"));
    for (method, params) in runs {
        // Once with everything built, and once with a change that the run is the first to compile.
        for change in [false, true] {
            if change {
                let text = std::fs::read_to_string(&vault).unwrap();
                std::fs::write(&vault, format!("{text}// {method}\n")).unwrap();
            }
            s.call(method, params.clone()).unwrap();
            let v: Value = serde_json::from_slice(&std::fs::read(out.join("Vault.sol/Vault.json")).unwrap()).unwrap();
            assert!(v["storageLayout"].is_object() && v.get("ast").is_none(), "after {method} {params}");
            let (mut before, mut now) = Default::default();
            written(&out, &mut before);
            assert_eq!(s.call("forge.build", json!({})).unwrap()["ok"], true);
            written(&out, &mut now);
            let new: Vec<_> = now.iter().filter(|(p, at)| before.get(*p) != Some(at)).collect();
            // A run of some tests leaves the files it does not need to the next build, if what they use has changed.
            assert!(change || new.is_empty() && before.len() == now.len(), "after {method} {params}: {new:#?}");
        }
    }
}

#[test]
fn no_run_gives_the_next_build_work() {
    let one = json!({ "matchContract": "^VaultTest$", "matchTest": "^test_DepositUpdatesBalance" });
    let with = |k: &str, v: Value| {
        let mut o = one.clone();
        o[k] = v;
        o
    };
    leaves_no_work(&[
        ("forge.test", json!({ "matchContract": "^VaultTest$" })),
        ("forge.test", json!({ "optimizerRuns": 1, "evmVersion": "paris" })),
        ("forge.debug", one.clone()),
        ("forge.debug", with("plain", json!(true))),
        ("vars.start", with("id", json!(1))),
        ("forge.gas", json!({})),
        ("forge.gas", json!({ "hardfork": "amsterdam" })),
        ("forge.gas", json!({ "viaIr": true })),
        ("forge.coverage", json!({})),
    ]);
}

#[test]
fn no_longer_run_does_either() {
    let (s, ..) = studio();
    let mut runs = vec![
        ("forge.mutate", json!({ "files": ["script/Deploy.s.sol"], "matchContract": "^VaultTest$" })),
        (
            "campaign.run",
            json!({ "kind": "invariant", "contract": "VaultInvariants", "test": "invariant_Solvent", "matchContract": "^VaultInvariants$",
                "matchTest": "^invariant_", "seconds": 6, "runs": 3, "workers": 1, "corpus": true }),
        ),
    ];
    if let Some(solver) = s.call("symbolic.solvers", Value::Null).unwrap()[0]["name"].as_str() {
        runs.push(("forge.symbolic", json!({ "solver": solver, "matchTest": "^check_" })));
    }
    leaves_no_work(&runs);
}

/// What a debug run has to compile: only the test, which is needed as the compiler sees it.
#[test]
fn a_debug_run_begins_with_what_is_built() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let p = dir.path().join("p");
    s.call("forge.build", json!({})).unwrap();
    let debug = |extra: Value| {
        let mut o = json!({ "matchContract": "^VaultTest$", "matchTest": "^test_DepositUpdatesBalance" });
        o.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        s.call("forge.debug", o).unwrap()
    };
    let place = |name: &str| {
        let below = |d: PathBuf| std::fs::read_dir(d).unwrap().flatten().map(|e| e.path());
        let named = |p: &PathBuf, part: &str| p.file_name().unwrap().to_string_lossy().contains(part);
        let aside = below(dir.path().join("data")).find(|p| named(p, "-aside")).unwrap();
        below(aside).flat_map(below).find(|p| named(p, name)).unwrap()
    };
    let compiled = |name: &str, like: &std::path::Path| {
        let place = place(name);
        let (mut ours, mut there) = Default::default();
        written(&place.join("out"), &mut there);
        written(like, &mut ours);
        let at = |f: &PathBuf| ours.get(&like.join(f.strip_prefix(place.join("out")).unwrap()));
        let new = there.iter().filter(|(f, when)| at(f) != Some(when)).map(|(f, _)| f.strip_prefix(place.join("out")).unwrap());
        let mut folders: Vec<_> =
            new.map(|f| f.components().next().unwrap().as_os_str().to_string_lossy().into_owned()).collect();
        folders.dedup();
        folders
    };
    let first = debug(json!({}));
    assert_eq!(compiled("debug-own", &p.join("out")), ["Vault.t.sol", "build-info"]);

    // What the page has is only named, and what it has of the project's build is the same here but for the test.
    let list = s.call("contracts.list", json!({})).unwrap();
    let keys =
        |v: &Value| v["contracts"].as_array().unwrap().iter().map(|c| c["key"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let have = json!({ "contracts": keys(&list), "builds": list["builds"].as_object().unwrap().keys().collect::<Vec<_>>() });
    let again = s.call("contracts.list", json!({ "have": have })).unwrap();
    assert!(again["contracts"].as_array().unwrap().iter().eq(keys(&list).iter()), "{again:#}");
    assert!(again["builds"].as_object().unwrap().values().all(Value::is_null), "{again:#}");
    let run = debug(json!({ "have": have }));
    let sent: Vec<_> = run["artifacts"]["contracts"].as_array().unwrap().iter().filter(|c| c.is_object()).collect();
    assert!(!sent.is_empty() && sent.iter().all(|c| c["source"] == "test/Vault.t.sol"), "{sent:#?}");
    // Nor are the tests and scripts that it has nothing to do with.
    let names = |v: &Value| {
        v["contracts"].as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>()
    };
    assert!(names(&first["artifacts"]).contains(&"Vault".into()) && !names(&first["artifacts"]).contains(&"Deploy".into()));

    // Under other settings, from the run of the tests under the same ones.
    s.call("forge.test", json!({ "optimizerRuns": 7 })).unwrap();
    debug(json!({ "optimizerRuns": 7 }));
    let settings = place("debug-settings-").file_name().unwrap().to_string_lossy().replace("debug-", "");
    let of = place("debug-settings-").with_file_name(settings);
    assert_eq!(compiled("debug-settings-", &of.join("out")), ["Vault.t.sol", "build-info"]);
}

#[test]
fn another_project_does_not_wait_for_a_debug_run() {
    let (s, events, dir) = studio();
    s.call("project.create", json!({ "sample": "starter", "parent": dir.path(), "name": "other" })).unwrap();
    open(&s, &dir, "starter");
    let slow = "pragma solidity ^0.8.20;\ncontract SlowTest { function test_Slow() public pure { for (uint256 i; i < 700_000; i++) {} } }\n";
    s.call("project.write", json!({ "path": "test/Slow.t.sol", "content": slow })).unwrap();
    let at_work = || events.lock().unwrap().iter().any(|(t, v)| t == "job:start" && v["args"].to_string().contains("--dump"));
    let (s2, start) = (s.clone(), Instant::now());
    let run = std::thread::spawn(move || {
        (s2.call("forge.debug", json!({ "matchContract": "^SlowTest$", "matchTest": "^test_Slow" })), start.elapsed())
    });
    while !at_work() {
        std::thread::sleep(Duration::from_millis(5));
    }
    let start = Instant::now();
    s.call("project.open", json!({ "path": dir.path().join("other") })).unwrap();
    s.call("contracts.list", json!({})).unwrap();
    let opened = start.elapsed();
    let other =
        s.call("forge.debug", json!({ "matchContract": "^VaultTest$", "matchTest": "^test_DepositUpdatesBalance" })).unwrap();
    assert!(other["artifacts"].to_string().contains("VaultTest"));
    let (_, took) = run.join().unwrap();
    assert!(opened < took / 2, "opened after {opened:?}, the run took {took:?}");
}

/// A run that was still being recorded when another project was opened says nothing about that one.
#[test]
fn a_run_recorded_early_belongs_to_its_project() {
    let (s, events, dir) = studio();
    s.call("project.create", json!({ "sample": "starter", "parent": dir.path(), "name": "other" })).unwrap();
    open(&s, &dir, "starter");
    for (project, sum) in [("p", 2), ("other", 3)] {
        let code = format!("pragma solidity ^0.8.20;\ncontract SumTest {{ function test_Sum() public pure {{ assert(uint256(1) + 1 == {sum}); }} }}\n");
        std::fs::write(dir.path().join(project).join("test/Sum.t.sol"), code).unwrap();
    }
    let ask = json!({ "matchContract": "^SumTest$", "matchTest": "^test_Sum" });
    let (s2, mut early) = (s.clone(), ask.clone());
    early["early"] = json!(true);
    let run = std::thread::spawn(move || s2.call("forge.debug", early));
    while !events.lock().unwrap().iter().any(|(t, v)| t == "job:start" && v["args"].to_string().contains("--dump")) {
        std::thread::sleep(Duration::from_millis(5));
    }
    s.call("project.open", json!({ "path": dir.path().join("other") })).unwrap();
    let _ = run.join().unwrap();
    assert_eq!(s.call("forge.debug", ask).unwrap()["trace"]["failed"], true);
}

/// The debugger can have a run recorded before anybody asks for it. It is only used if the same would happen again.
#[test]
fn a_run_recorded_early_is_used_unless_something_has_changed() {
    let (s, events, dir) = studio();
    open(&s, &dir, "starter");
    let test = |sum: u32| {
        let code = format!("// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\nimport {{Test}} from \"forge-std/Test.sol\";\ncontract SumTest is Test {{ function test_Sum() public pure {{ assertEq(uint256(1) + 1, {sum}); }} }}\n");
        std::fs::write(dir.path().join("p/test/Sum.t.sol"), code).unwrap();
    };
    test(3);
    let ask = |more: Value| {
        let mut o = json!({ "matchContract": "^SumTest$", "matchTest": r"^test_Sum\(" });
        o.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        s.call("forge.debug", o)
    };
    let runs = || {
        let all = events.lock().unwrap();
        all.iter().filter(|(t, v)| t == "job:start" && v["args"].as_array().unwrap().contains(&json!("--debug"))).count()
    };
    assert_eq!(ask(json!({ "early": true })).unwrap(), Value::Null);
    assert_eq!(runs(), 1);
    let early = events
        .lock()
        .unwrap()
        .iter()
        .filter(|(t, v)| t == "job:start" && v["set"].as_array().unwrap().contains(&json!("STUDIO_EARLY")))
        .count();
    assert_eq!(early, 1, "the page can tell it from others, to stop it");
    let first = ask(json!({})).unwrap();
    assert_eq!((runs(), &first["trace"]["failed"]), (1, &json!(true)), "nothing had to run again");
    assert!(first["artifacts"]["contracts"].as_array().unwrap().iter().any(|c| c["name"] == "SumTest"));
    // Another run of the same test is another question.
    ask(json!({ "phase": 0 })).unwrap();
    assert_eq!(runs(), 2);

    // Changed by another program, of which the app has not heard.
    std::thread::sleep(Duration::from_millis(5));
    test(2);
    assert_eq!((&ask(json!({})).unwrap()["trace"]["failed"], runs()), (&json!(false), 3));
    ask(json!({ "early": true })).unwrap();
    let config = dir.path().join("p/foundry.toml");
    std::fs::write(&config, format!("{}\n# changed\n", std::fs::read_to_string(&config).unwrap())).unwrap();
    ask(json!({})).unwrap();
    assert_eq!(runs(), 5, "the settings may mean something else now");

    // Nobody has asked for it, so it does not ask a node for anything, either.
    assert_eq!(ask(json!({ "early": true, "forkUrl": "http://127.0.0.1:1" })).unwrap_err().kind(), "cancelled");
    assert_eq!(runs(), 5);
}

/// A test that looks into `out` has to find what the run was compiled to, as it would with Forge alone.
#[test]
fn a_test_that_reads_artifacts_finds_those_of_its_run() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let test = r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Test} from "forge-std/Test.sol";
contract ReadsTest is Test {
    function test_Runs() public view {
        string memory json = vm.readFile(string.concat(vm.projectRoot(), "/out/Vault.sol/Vault.json"));
        assertEq(vm.parseJsonUint(json, ".metadata.settings.optimizer.runs"), 7);
    }
}
"#;
    s.call("project.write", json!({ "path": "test/Reads.t.sol", "content": test })).unwrap();
    s.call("forge.build", json!({})).unwrap();
    let only = json!({ "matchContract": "^ReadsTest$", "optimizerRuns": 7 });
    let r = s.call("forge.test", only.clone()).unwrap();
    assert_eq!(r["test/Reads.t.sol:ReadsTest"]["test_results"]["test_Runs()"]["status"], "Success", "{r:#}");
    assert_eq!(s.call("forge.debug", only).unwrap()["trace"]["failed"], false);
    // With the project's own settings, also if it was not built since the last change.
    let vault = dir.path().join("p/src/Vault.sol");
    std::fs::write(&vault, format!("{}// changed\n", std::fs::read_to_string(&vault).unwrap())).unwrap();
    let d = s.call("forge.debug", json!({ "matchContract": "^ReadsTest$" })).unwrap();
    assert_eq!(d["trace"]["failed"], true, "the setting of the project is not 7");
}

const SURFACE: &str = r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
interface IERC20 { function transfer(address, uint256) external returns (bool); function transferFrom(address, address, uint256) external returns (bool); function balanceOf(address) external view returns (uint256); }
library Ledger { struct Book { mapping(address => uint256) held; } function add(Book storage b, address a, uint256 x) internal { b.held[a] += x; } }
abstract contract Roles {
    address public owner = msg.sender;
    mapping(address => bool) public isAdmin;
    mapping(bytes32 => mapping(address => bool)) roles;
    mapping(address => bool) banned;
    error No();
    modifier onlyOwner() virtual { if (msg.sender != owner) revert No(); _; }
    modifier onlyRole(bytes32 r) { _check(r, msg.sender); _; }
    function _check(bytes32 r, address who) internal view { if (!has(r, who)) revert No(); }
    function has(bytes32 r, address who) public view returns (bool) { return roles[r][who]; }
    function _hook() internal virtual {}
    function hidden() external virtual { owner = address(0); }
}
contract Bank is Roles {
    using Ledger for Ledger.Book;
    Ledger.Book book;
    uint256 public total;
    uint256[] list;
    IERC20 token;
    function anyone(uint256 x) external payable { book.add(msg.sender, x); list.push(x); }
    function byOwner(address a) external onlyOwner { owner = a; }
    function byRole() external onlyRole("x") { delete total; }
    function byAdmin() external { require(isAdmin[msg.sender], "no"); total++; }
    function byOrigin() external { require(tx.origin == owner); total = 1; }
    function notGuarded(uint256 x) external { require(book.held[msg.sender] >= x); total -= x; }
    function late(address payable to) external { (bool ok,) = to.call{value: 1}(""); require(ok); total = 0; }
    function early(address payable to) external { total = 0; to.transfer(1); token.transfer(to, token.balanceOf(address(this))); }
    function local() external view returns (uint256) { uint256 a = total; a += 1; return a; }
    function hooked() external { _hook(); }
    function _hook() internal override { total = 7; }
    function hidden() external override {}
    function many(address[] calldata a) external { for (uint256 i; i < a.length; i++) token.transfer(a[i], 1); }
    function raw() external { assembly { sstore(0, 1) } }
    function paid() external { require(token.transferFrom(msg.sender, address(this), 1)); total = 1; }
    function notZero() external { require(msg.sender != address(0)); total = 1; }
    function notBanned() external { if (banned[msg.sender]) revert No(); total = 1; }
    function humans() external { require(msg.sender == tx.origin); total = 1; }
    function elseWay() external { if (owner == msg.sender) total = 1; else revert No(); }
    receive() external payable { total += msg.value; }
}
"#;

#[test]
fn the_attack_surface_follows_what_functions_do() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    s.call("project.write", json!({ "path": "src/Bank.sol", "content": SURFACE })).unwrap();
    let built = s.call("forge.build", json!({})).unwrap();
    assert_eq!(built["ok"], true, "{built:#}");
    let v = s.call("audit.surface", Value::Null).unwrap();
    let ids: Vec<_> = v.as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap()).collect();
    assert_eq!(
        ids,
        ["src/Bank.sol:Ledger", "src/Bank.sol:Roles", "src/Bank.sol:Bank", "src/Vault.sol:Vault"],
        "no interfaces, tests or lib/"
    );
    let bank = &v[2];
    let f = |sig: &str| {
        bank["entries"].as_array().unwrap().iter().find(|e| e["signature"] == sig).unwrap_or_else(|| panic!("no {sig}: {bank:#}"))
    };
    let names = |sig: &str, key: &str| {
        f(sig)[key].as_array().unwrap().iter().map(|w| w["name"].as_str().or(w.as_str()).unwrap().to_string()).collect::<Vec<_>>()
    };
    let guards = |sig: &str| {
        f(sig)["guards"].as_array().unwrap().iter().map(|g| g["text"].as_str().unwrap().to_string()).collect::<Vec<_>>()
    };

    // Through a library that is handed a storage reference.
    assert_eq!((names("anyone(uint256)", "writes"), guards("anyone(uint256)")), (vec!["book".into(), "list".into()], vec![]));
    assert_eq!(f("anyone(uint256)")["mutability"], "payable");
    assert_eq!(guards("byOwner(address)"), ["msg.sender != owner"]);
    // The caller arrives there as a parameter.
    assert_eq!(guards("byRole()"), ["!has(r, who)"]);
    assert_eq!(names("byRole()", "writes"), ["total"]);
    assert_eq!(guards("byAdmin()"), ["isAdmin[msg.sender]"]);
    assert_eq!(
        (guards("byOrigin()"), &f("byOrigin()")["guards"][0]["how"]),
        (vec!["tx.origin == owner".to_string()], &json!("origin"))
    );
    assert_eq!(guards("notGuarded(uint256)"), Vec::<String>::new(), "a balance check is not access control");
    for open_to_all in ["paid()", "notZero()", "notBanned()", "humans()"] {
        assert_eq!(guards(open_to_all), Vec::<String>::new(), "{open_to_all} restricts nobody in particular");
    }
    assert_eq!(guards("elseWay()"), ["owner == msg.sender"]);
    assert_eq!(names("late(address)", "lateWrites"), ["total"]);
    assert_eq!(
        (&f("late(address)")["calls"][0]["kind"], &f("late(address)")["calls"][0]["value"]),
        (&json!("call"), &json!(true))
    );
    assert!(names("early(address)", "lateWrites").is_empty());
    assert_eq!(
        f("early(address)")["calls"].as_array().unwrap().iter().map(|c| c["kind"].as_str().unwrap()).collect::<Vec<_>>(),
        ["transfer", "view", "function"]
    );
    assert!(names("local()", "writes").is_empty());
    assert_eq!(names("hooked()", "writes"), ["total"], "the override runs, not the empty base");
    assert!(names("hidden()", "writes").is_empty(), "the replaced function cannot be called");
    assert!(names("many(address[])", "flags").contains(&"callInLoop".to_string()));
    assert!(names("raw()", "flags").contains(&"assembly".to_string()));
    assert_eq!(names("receive()", "writes"), ["total"]);
    assert_eq!(f("has(bytes32,address)")["declaredIn"], "Roles");
    let line = f("late(address)")["line"].as_u64().unwrap() as usize;
    assert!(SURFACE.lines().nth(line - 1).unwrap().contains("function late"));
    // Everything that runs, by the line on which it begins.
    let reach = |sig: &str| {
        let mut all: Vec<_> = names(sig, "reach");
        all.sort_by_key(|p| p.split(':').nth(1).unwrap().parse::<usize>().unwrap());
        all.iter()
            .map(|p| {
                let (file, line) = p.split_once(':').unwrap();
                assert_eq!(file, "src/Bank.sol");
                let text = SURFACE.lines().nth(line.parse::<usize>().unwrap() - 1).unwrap();
                text.trim().split(['(', ' ']).nth(1).unwrap().to_string()
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(reach("byRole()"), ["onlyRole", "_check", "has", "byRole"]);
    assert_eq!(reach("hooked()"), ["hooked", "_hook"]);
}

/// What an audit keeps, and what it reads to compare versions of the code.
#[test]
fn an_audit_keeps_a_version_of_the_code() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let p = dir.path().join("p");
    let vault = std::fs::read_to_string(p.join("src/Vault.sol")).unwrap();
    let texts = |args: Value| s.call("audit.texts", args);
    let now = texts(json!({ "files": ["test/Vault.t.sol", "foundry.toml", "../secret.sol", "test"] })).unwrap();
    assert_eq!(now.as_object().unwrap().keys().collect::<Vec<_>>(), ["src/Vault.sol", "test/Vault.t.sol"]);
    assert_eq!(now["src/Vault.sol"], vault);

    // Another version, which had its sources elsewhere.
    let old = dir.path().join("old");
    std::fs::create_dir_all(old.join("contracts/deep")).unwrap();
    std::fs::write(old.join("contracts/deep/A.sol"), b"contract A {} // \xff").unwrap();
    std::fs::write(old.join("contracts/notes.md"), "no").unwrap();
    std::os::unix::fs::symlink(&p, old.join("contracts/link")).unwrap();
    assert_eq!(texts(json!({ "from": old })).unwrap(), json!({ "contracts/deep/A.sol": "contract A {} // \u{fffd}" }));
    for (from, why) in
        [(json!("old"), "full path"), (json!(old.join("nowhere")), "full path"), (json!(dir.path()), "There is no folder")]
    {
        assert!(texts(json!({ "from": from })).unwrap_err().to_string().contains(why), "{from}");
    }

    let save = |args: Value| s.call("audit.save", args);
    let root = p.canonicalize().unwrap();
    assert_eq!(s.call("audit.kept", Value::Null).unwrap(), Value::Null);
    save(json!({ "root": root, "text": "{}" })).unwrap();
    save(json!({ "root": root, "text": "kept", "kept": true })).unwrap();
    assert_eq!(s.call("audit.kept", Value::Null).unwrap(), "kept");
    assert_eq!(std::fs::read_to_string(p.join("audit/audit.json")).unwrap(), "{}");
    assert!(save(json!({ "root": dir.path(), "text": "x", "kept": true })).unwrap_err().to_string().contains("Another project"));
    for _ in 0..2 {
        save(json!({ "root": root, "text": "", "kept": true })).unwrap();
        assert_eq!(s.call("audit.kept", Value::Null).unwrap(), Value::Null);
    }
    let left: Vec<_> = p.join("audit").read_dir().unwrap().flatten().map(|e| e.file_name()).collect();
    assert_eq!(left, ["audit.json"], "nothing half written stays");
}

/// It is read from the files of Git, which is never run.
#[test]
fn the_commit_under_review_is_known() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let p = dir.path().join("p");
    let commit = || s.call("audit.commit", Value::Null).unwrap();
    assert_eq!(commit(), Value::Null);
    let git = |at: &std::path::Path, args: &[&str]| {
        let o = std::process::Command::new("git")
            .args([
                "-c",
                "user.name=a",
                "-c",
                "user.email=a@example.com",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=/dev/null",
            ])
            .args(args)
            .current_dir(at)
            .output()
            .unwrap();
        assert!(o.status.success(), "{args:?}: {}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8(o.stdout).unwrap().trim().to_string()
    };
    // The project is a folder of a repository, as in many that hold more than contracts.
    git(dir.path(), &["init", "-q", "-b", "feature/main"]);
    assert_eq!(commit(), Value::Null, "nothing is committed yet");
    git(dir.path(), &["commit", "-q", "--allow-empty", "-m", "one"]);
    let first = git(dir.path(), &["rev-parse", "HEAD"]);
    assert_eq!(commit(), *first);
    git(dir.path(), &["pack-refs", "--all"]);
    assert!(!dir.path().join(".git/refs/heads/feature/main").exists());
    assert_eq!(commit(), *first, "from the packed ones");
    git(dir.path(), &["commit", "-q", "--allow-empty", "-m", "two"]);
    let second = git(dir.path(), &["rev-parse", "HEAD"]);
    assert!(commit() == *second && first != second);
    git(dir.path(), &["checkout", "-q", "--detach", &first]);
    assert_eq!(commit(), *first);
    // A second working copy has a file where others have the folder.
    git(dir.path(), &["worktree", "add", "-q", "p/copy", "feature/main"]);
    std::fs::copy(p.join("copy/.git"), p.join(".git")).unwrap();
    assert_eq!(commit(), *second);
    for (head, what) in
        [("ref: ../../../../etc/passwd", "leads out"), ("ref: refs/heads/gone", "no such branch"), ("nonsense", "no hash")]
    {
        std::fs::write(dir.path().join(".git/worktrees/copy/HEAD"), head).unwrap();
        assert_eq!(commit(), Value::Null, "{what}");
    }
}

/// What reads trees gave up beyond 128 levels, and so does Forge. Then nothing at all was shown.
#[test]
fn a_deep_expression_can_be_read() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let chain: Vec<String> = (0..300).map(|k| format!("if (x == {k}) total = {k};")).collect();
    let deep = format!(
        "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Deep {{ uint256 public total; function pick(uint256 x) external {{ {} }} }}",
        chain.join(" else ")
    );
    s.call("project.write", json!({ "path": "src/Deep.sol", "content": deep })).unwrap();
    assert_eq!(s.call("forge.build", json!({})).unwrap()["ok"], true);
    let v = s.call("audit.surface", Value::Null).unwrap();
    let ids: Vec<_> = v.as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["src/Deep.sol:Deep", "src/Vault.sol:Vault"]);
    assert_eq!(v[0]["entries"][0]["writes"][0]["name"], "total");
    let graph = s.call("contracts.graph", json!({})).unwrap();
    assert!(graph["nodes"].as_array().unwrap().iter().any(|n| n["id"] == "src/Deep.sol:Deep"));
}

/// Forge writes a contract down once for each compiler and each group of settings that needed it.
#[test]
fn a_contract_compiled_more_than_once_is_listed_once() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let p = dir.path().join("p");
    let head = "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n";
    let write = |path: &str, text: &str| std::fs::write(p.join(path), format!("{head}{text}")).unwrap();
    write("src/Shared.sol", "library Shared { function one() external pure returns (uint256) { return 1; } }");
    write("src/Old.sol", "import {Shared} from \"./Shared.sol\";\ncontract Old { function a() external pure returns (uint256) { return Shared.one(); } }");
    write("src/New.sol", "import {Shared} from \"./Shared.sol\";\ncontract New { function b() external pure returns (uint256) { return Shared.one() + 1; } }");
    let toml = std::fs::read_to_string(p.join("foundry.toml")).unwrap().replacen(
        "[profile.default]",
        "[profile.default]\nevm_version = \"cancun\"\nadditional_compiler_profiles = [{ name = \"before\", evm_version = \"paris\" }]\ncompilation_restrictions = [{ paths = \"src/Old.sol\", evm_version = \"paris\" }]",
        1,
    );
    std::fs::write(p.join("foundry.toml"), toml).unwrap();
    let built = s.call("forge.build", json!({})).unwrap();
    assert_eq!(built["ok"], true, "{built:#}");
    let list = s.call("contracts.list", json!({})).unwrap();
    let ids = |key: &str| -> Vec<String> {
        let all = list[key].as_array().unwrap().iter().filter(|c| c["test"] == false);
        all.map(|c| format!("{}:{}", c["source"].as_str().unwrap(), c["name"].as_str().unwrap())).collect()
    };
    assert_eq!(ids("contracts"), ["src/New.sol:New", "src/Old.sol:Old", "src/Shared.sol:Shared", "src/Vault.sol:Vault"]);
    assert_eq!(ids("others"), ["src/Shared.sol:Shared"]);
    let code = |key: &str| {
        let all = list[key].as_array().unwrap();
        all.iter().find(|c| c["name"] == "Shared").unwrap()["deployedBytecode"].as_str().unwrap().to_string()
    };
    // PUSH0 came after Paris. The one in the list has the settings that hold for everything.
    assert!(code("contracts").starts_with("0x73") && code("contracts").contains("5f") && !code("others").contains("5f80fd"));
    assert_ne!(code("contracts"), code("others"));
    // What the page has is only named, in both lists.
    let key = |k: &str, n: &str| list[k].as_array().unwrap().iter().find(|c| c["name"] == n).unwrap()["key"].clone();
    let again = s
        .call("contracts.list", json!({ "have": { "contracts": [key("contracts", "Shared"), key("others", "Shared")] } }))
        .unwrap();
    assert!(again["contracts"].as_array().unwrap().contains(&key("contracts", "Shared")));
    assert_eq!(again["others"], json!([key("others", "Shared")]));
    let surface = s.call("audit.surface", Value::Null).unwrap();
    let shared = surface.as_array().unwrap().iter().filter(|c| c["name"] == "Shared").count();
    assert_eq!(shared, 1);
}

const HELPERS: &str = r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
interface IOracle { function price() external view returns (uint256); }
library Who { function isBoss(address a, address boss) internal pure returns (bool) { return a == boss; } }
abstract contract Base { function _allowed() internal view virtual returns (bool) { return true; } }
contract Pool is Base {
    mapping(address => mapping(address => bool)) isAuthorized;
    mapping(address => bool) banned; mapping(address => uint256) rank;
    address owner = msg.sender; address[] bosses; bool paused; bool openToAll;
    uint256 n; IOracle oracle;
    error No();
    modifier auth(address of_) { require(_may(of_), "no"); _; }
    function _may(address of_) internal view returns (bool) { return msg.sender == of_ || isAuthorized[of_][msg.sender]; }
    function _isOwner() internal view returns (bool) { return msg.sender == owner; }
    function _named() internal view returns (bool ok) { ok = msg.sender == owner; }
    function _steps() private view returns (bool) { address who = msg.sender; if (who == address(0)) return false; if (who == owner) return true; return isAuthorized[owner][who]; }
    function _orOpen() internal view returns (bool) { if (openToAll) return true; return _isOwner(); }
    function _andReady() internal view returns (bool) { if (paused) revert No(); bool mine = _isOwner(); return mine && !paused; }
    function _oneOf() internal view returns (bool) { for (uint256 i; i < bosses.length; i++) { if (bosses[i] == msg.sender) return true; } return false; }
    function _notBanned(address a) internal view returns (bool) { return !banned[a]; }
    function _ranked(address a) internal view returns (bool) { return rank[a] > 2; }
    function _ready() internal view returns (bool) { return !paused; }
    function _loop(uint256 i) internal view returns (bool) { return i == 0 ? _isOwner() : _loop(i - 1); }
    function _same() internal view returns (bool) { if (msg.sender == owner) { uint256 x = 1; x; } return true; }
    function _tangled(uint256 i) internal view returns (bool) { if (_tangled(i + 1)) return _tangled(i); if (_tangled(i + 2)) return _tangled(i); if (_tangled(i + 3)) return true; return _tangled(i); }
    function _allowed() internal view override returns (bool) { return _isOwner(); }
    function asIs(address of_) external { require(msg.sender == of_ || isAuthorized[of_][msg.sender]); n = 1; }
    function helped(address of_) external { require(_may(of_), "no"); n = 1; }
    function turned(address of_) external { if (!_may(of_)) revert No(); n = 1; }
    function modified(address of_) external auth(of_) { n = 1; }
    function byOwner() external { require(_isOwner()); n = 1; }
    function byName() external { require(_named()); n = 1; }
    function bySteps() external { require(_steps()); n = 1; }
    function byOpen() external { require(_orOpen()); n = 1; }
    function byReady() external { require(_andReady()); n = 1; }
    function byList() external { require(_oneOf()); n = 1; }
    function byOverride() external { require(_allowed()); n = 1; }
    function byLibrary() external { require(Who.isBoss(msg.sender, owner)); n = 1; }
    function kept() external { bool may = _isOwner(); if (!may) revert No(); n = 1; }
    function byRank() external { require(_ranked(msg.sender)); n = 1; }
    function forAnyone() external { require(_notBanned(msg.sender)); n = 1; }
    function whenReady() external { require(_ready()); n = 1; }
    function endless() external { require(_loop(3)); n = 1; }
    function sameForAll() external { require(_same()); n = 1; }
    function tangled() external { require(_tangled(0)); n = 1; }
    function priced() external { n = oracle.price(); }
}
"#;

/// Helpers that answer yes or no are how many protocols say who may do something. The price oracle is a call like others.
#[test]
fn the_attack_surface_asks_helpers_whom_they_let_in() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    s.call("project.write", json!({ "path": "src/Pool.sol", "content": HELPERS })).unwrap();
    let built = s.call("forge.build", json!({})).unwrap();
    assert_eq!(built["ok"], true, "{built:#}");
    let v = s.call("audit.surface", Value::Null).unwrap();
    let pool = v.as_array().unwrap().iter().find(|c| c["name"] == "Pool").unwrap();
    let f = |name: &str| {
        let all = pool["entries"].as_array().unwrap().iter();
        all.clone().find(|e| e["signature"].as_str().unwrap().starts_with(&format!("{name}("))).unwrap()
    };
    let how = |name: &str| {
        let all: Vec<_> = f(name)["guards"].as_array().unwrap().iter().map(|g| g["how"].as_str().unwrap()).collect();
        all.join(" ")
    };
    for (name, wanted) in [
        ("asIs", "own"),
        ("helped", "own"),
        ("turned", "own"),
        ("modified", "own"),
        ("byOwner", "caller"),
        ("byName", "caller"),
        ("bySteps", "caller"),
        ("byOpen", "partly"),
        ("byReady", "caller"),
        ("byList", "caller"),
        ("byOverride", "caller"),
        ("byLibrary", "caller"),
        ("kept", "caller"),
        ("byRank", "caller"),
        ("forAnyone", ""),
        ("whenReady", ""),
        ("endless", ""),
        ("sameForAll", ""),
        ("tangled", ""),
        ("priced", ""),
    ] {
        assert_eq!(how(name), wanted, "{name}: {:#}", f(name));
    }
    let guard = &f("turned")["guards"][0];
    assert_eq!(
        (&guard["text"], &guard["means"]),
        (&json!("!_may(of_)"), &json!("msg.sender == of_ || isAuthorized[of_][msg.sender]"))
    );
    assert!(f("asIs")["guards"][0]["means"].is_null() && f("bySteps")["guards"][0]["means"].is_null());
    let price = &f("priced")["calls"][0];
    assert_eq!((&price["kind"], &price["to"], &price["name"]), (&json!("view"), &json!("oracle"), &json!("price")));
}

/// Patterns of OpenZeppelin's contracts that once were judged wrongly, reduced to their core. The
/// library file stands for a dependency.
/// The compiler is asked directly, and Forge where that is not possible: both see the same.
#[test]
fn the_diagram_and_the_surface_know_unusual_projects() {
    let (s, events, dir) = studio();
    open(&s, &dir, "starter");
    let p = dir.path().join("p");
    let write = |path: &str, text: &str| s.call("project.write", json!({ "path": path, "content": text })).unwrap();
    let head = "// SPDX-License-Identifier: MIT\n";
    let slow = || {
        let all = events.lock().unwrap();
        all.iter().filter(|(t, v)| t == "job:start" && v["args"].as_array().unwrap().contains(&json!("--ast"))).count()
    };
    let edges = |tests: bool| {
        let g = s.call("contracts.graph", json!({ "tests": tests })).unwrap();
        let name = |v: &Value| v.as_str().unwrap().rsplit(':').next().unwrap().to_string();
        let mut all: Vec<String> = g["edges"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| format!("{} {} {}", name(&e["from"]), e["kind"].as_str().unwrap(), name(&e["to"])))
            .collect();
        all.sort();
        all
    };
    // Nothing is built yet.
    assert_eq!(s.call("contracts.graph", json!({})).unwrap()["nodes"], json!([]));

    // Names that are the same, or stand for something else, in files that no compiler can take together.
    let old =
        std::process::Command::new("forge").args(["build", "--offline", "--use", "0.8.30"]).current_dir(&p).output().unwrap();
    let versions = if old.status.success() { ["=0.8.30", ">0.8.30"] } else { ["^0.8.20", "^0.8.20"] };
    write("src/Old.sol", &format!("{head}pragma solidity {};\ncontract Store {{ uint256 public x; function set(uint256 v) external {{ x = v; }} }}\ncontract Keeper {{ Store public s = new Store(); }}\n", versions[0]));
    write("src/New.sol", &format!("{head}pragma solidity {};\nimport {{Vault as Safe}} from \"./Vault.sol\";\ncontract store {{ struct Keeper {{ uint256 a; }} Keeper k; Safe safe; }}\ncontract Other is store {{ function go() external {{ k.a = 1; }} }}\n", versions[1]));
    assert_eq!(s.call("forge.build", json!({})).unwrap()["ok"], true);
    assert_eq!(edges(false), ["Keeper creates Store", "Other inherits store", "store references Vault"]);
    assert!(edges(true).contains(&"VaultTest creates Vault".into()));
    let surface = s.call("audit.surface", Value::Null).unwrap();
    let set = surface.as_array().unwrap().iter().find(|c| c["name"] == "Store").unwrap()["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["signature"] == "set(uint256)")
        .unwrap()
        .clone();
    assert_eq!((&set["line"], &set["writes"][0]["name"]), (&json!(3), &json!("x")));
    assert_eq!(slow(), 0, "the compiler was asked directly");

    // A library that is a link to somewhere else. The app does not read there, but Forge may.
    let shared = dir.path().join("shared");
    std::fs::create_dir_all(&shared).unwrap();
    std::fs::write(
        shared.join("S.sol"),
        format!("{head}pragma solidity ^0.8.20;\nabstract contract Shared {{ uint256 y; function up() external {{ y++; }} }}\n"),
    )
    .unwrap();
    std::os::unix::fs::symlink(&shared, p.join("lib/shared")).unwrap();
    write("src/Uses.sol", &format!("{head}pragma solidity ^0.8.20;\nimport {{Shared}} from \"../lib/shared/S.sol\";\n\ncontract Uses is Shared {{\n    uint256 z;\n    function down() external {{ z--; }}\n}}\n"));
    assert_eq!(s.call("forge.build", json!({})).unwrap()["ok"], true);
    assert_eq!(edges(false), ["Keeper creates Store", "Other inherits store", "Uses inherits Shared", "store references Vault"]);
    assert!(slow() > 0 && edges(true).contains(&"VaultTest creates Vault".into()));
    let surface = s.call("audit.surface", Value::Null).unwrap();
    let uses = surface.as_array().unwrap().iter().find(|c| c["name"] == "Uses").unwrap();
    let down = uses["entries"].as_array().unwrap().iter().find(|e| e["signature"] == "down()").unwrap();
    assert_eq!((&down["file"], &down["line"], &down["writes"][0]["name"]), (&json!("src/Uses.sol"), &json!(7), &json!("z")));

    // What does not compile has no trees, and the reason is said.
    write("src/Uses.sol", "contract Broken {");
    let e = s.call("contracts.graph", json!({})).unwrap_err();
    assert!(e.to_json().to_string().contains("src/Uses.sol"), "{e:?}");
}

const PATTERNS_LIB: &str = r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
library Pay {
    function safeTransfer(address token, address to, uint256 x) internal { if (!_send(token, to, x)) revert(); }
    function _send(address token, address to, uint256 x) private returns (bool ok) {
        bytes4 s = 0xa9059cbb;
        assembly ("memory-safe") { let m := mload(0x40) mstore(0, s) mstore(4, to) mstore(0x24, x) ok := call(gas(), token, 0, 0, 0x44, 0, 0x20) mstore(0x40, m) }
    }
    function upgrade(address to, bytes memory d) internal { assembly { if iszero(delegatecall(gas(), to, add(d, 0x20), mload(d), 0, 0)) { revert(0, 0) } } }
}
abstract contract Base {
    struct BaseStorage { address owner; }
    mapping(bytes32 => mapping(address => bool)) internal roles;
    mapping(address => uint256) internal balances;
    uint256 internal supply;
    error No();
    function _store() private pure returns (BaseStorage storage $) { assembly { $.slot := 0x1234 } }
    function owner() public view returns (address) { return _store().owner; }
    function _msgSender() internal view virtual returns (address) { return msg.sender; }
    modifier onlyOwner() { if (owner() != _msgSender()) revert No(); _; }
    modifier onlyRole(bytes32 r) { _checkRole(r, _msgSender()); _; }
    modifier openRole(bytes32 r) { if (!hasRole(r, address(0))) { _checkRole(r, _msgSender()); } _; }
    function hasRole(bytes32 r, address a) public view returns (bool) { return roles[r][a]; }
    function _checkRole(bytes32 r, address a) internal view { if (!hasRole(r, a)) revert No(); }
    function transferOwnership(address to) public onlyOwner { _store().owner = to; }
    function renounceRole(bytes32 r, address confirm) public { if (confirm != _msgSender()) revert No(); roles[r][confirm] = false; }
    function transfer(address to, uint256 x) public { _update(_msgSender(), to, x); }
    function _update(address from, address to, uint256 x) internal { if (from == address(0)) { supply += x; } else { if (balances[from] < x) revert No(); balances[from] -= x; } balances[to] += x; }
    function _authorizeUpgrade() internal virtual;
    function upgradeTo(address to) public { _authorizeUpgrade(); Pay.upgrade(to, ""); }
}
"#;
const PATTERNS: &str = r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Base, Pay} from "pat/Lib.sol";
contract Safe is Base {
    using Pay for address;
    bytes32 constant OPS = keccak256("OPS");
    mapping(address => uint256) staked;
    mapping(uint256 => address) holder;
    address token; bool open; uint256 n;
    function late(uint256 x) external { token.safeTransfer(msg.sender, x); staked[msg.sender] -= x; }
    function ops() external onlyRole(OPS) { n = 1; }
    function maybe() external openRole(OPS) { n = 1; }
    function either() external { require(msg.sender == token || open); n = 1; }
    function both() external { require(msg.sender == token && open); n = 1; }
    function early() external { if (open) { n = 2; return; } require(msg.sender == token); n = 1; }
    function mine(address who) external { require(msg.sender == who); staked[who] = 0; }
    function held(uint256 id) external { address a = msg.sender; if (a != address(0)) { _held(id, a); } delete holder[id]; }
    function _held(uint256 id, address a) internal view { if (holder[id] != a && !hasRole(OPS, a)) revert No(); }
    function _authorizeUpgrade() internal override onlyOwner {}
}
contract Unsafe is Base { function _authorizeUpgrade() internal override {} }
"#;

#[test]
fn the_attack_surface_understands_library_patterns() {
    let (s, _, dir) = studio();
    open(&s, &dir, "starter");
    let write = |path: &str, text: &str| s.call("project.write", json!({ "path": path, "content": text })).unwrap();
    write("lib/pat/Lib.sol", PATTERNS_LIB);
    write("src/Safe.sol", PATTERNS);
    write("test/helpers/Helper.sol", "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Helper { uint256 public n; function set() external { n = 1; } }\n");
    let config = std::fs::read_to_string(dir.path().join("p/foundry.toml")).unwrap();
    write("foundry.toml", &config.replace("[profile.default]", "[profile.default]\nremappings = [\"pat/=lib/pat/\"]"));
    let built = s.call("forge.build", json!({})).unwrap();
    assert_eq!(built["ok"], true, "{built:#}");
    let v = s.call("audit.surface", Value::Null).unwrap();
    let names: Vec<_> = v.as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap()).collect();
    assert!(names.contains(&"Safe") && !names.contains(&"Helper"), "helpers of tests are not in scope: {names:?}");
    let f = |contract: &str, sig: &str| {
        let c = v.as_array().unwrap().iter().find(|c| c["name"] == contract).unwrap();
        c["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["signature"] == sig)
            .unwrap_or_else(|| panic!("no {sig}: {c:#}"))
            .clone()
    };
    let how = |sig: &str| {
        f("Safe", sig)["guards"]
            .as_array()
            .unwrap()
            .iter()
            .map(|g| g["how"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
            .join(",")
    };
    let expected = [
        ("transfer(address,uint256)", ""),
        ("renounceRole(bytes32,address)", "own"),
        ("mine(address)", "own"),
        ("ops()", "caller"),
        ("maybe()", "partly"),
        ("either()", "partly"),
        ("both()", "caller"),
        ("early()", "partly"),
        ("held(uint256)", "caller"),
        ("transferOwnership(address)", "caller"),
        ("upgradeTo(address)", "caller"),
    ];
    assert_eq!(expected.map(|(sig, _)| (sig, how(sig))), expected.map(|(sig, h)| (sig, h.to_string())));
    assert_eq!(f("Safe", "ops()")["modifiers"], json!(["onlyRole(OPS)"]));

    // The library sends in assembly. The reader is told what their own line asked for.
    let late = f("Safe", "late(uint256)");
    assert_eq!(late["lateWrites"], json!(["staked"]));
    let call = &late["calls"][0];
    assert_eq!(
        (&call["to"], &call["name"], &call["kind"], &call["file"]),
        (&json!("token"), &json!("safeTransfer"), &json!("call"), &json!("src/Safe.sol"))
    );
    let line = call["line"].as_u64().unwrap() as usize;
    assert!(PATTERNS.lines().nth(line - 1).unwrap().contains("function late"));

    let upgrade = f("Unsafe", "upgradeTo(address)");
    assert_eq!(
        (&upgrade["guards"], &upgrade["calls"][0]["kind"]),
        (&json!([]), &json!("delegatecall")),
        "anyone can replace the code"
    );
    // An inherited function is where it was written, and its state has the name of its struct.
    assert_eq!(upgrade["file"], "lib/pat/Lib.sol");
    assert_eq!(f("Safe", "transferOwnership(address)")["writes"][0]["name"], "BaseStorage");
}
