//! What a downloaded project can make the app run, and when. Each program here only leaves a mark.

use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, OnceLock};
use studio_core::{Config, Studio};

struct World {
    dir: tempfile::TempDir,
    s: Arc<Studio>,
}

fn script(path: &Path, text: &str) {
    std::fs::write(path, format!("#!/bin/sh\n{text}\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

impl World {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let s = Studio::new(Config { data_dir: dir.path().join("data"), bundled_tools: None }, Arc::new(|_: &str, _: Value| {}))
            .unwrap();
        Self { dir, s }
    }
    fn root(&self) -> PathBuf {
        self.dir.path().canonicalize().unwrap().join("p")
    }
    /// A project from somewhere else: not made by the app.
    fn project(&self, settings: &str) {
        let root = self.root();
        for d in ["src", "test"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join("foundry.toml"), format!("[profile.default]\n{settings}\n")).unwrap();
        std::fs::write(root.join("src/A.sol"), "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract A { uint256 public x; function set() external { x = 1; } }\n").unwrap();
        std::fs::write(root.join("test/A.t.sol"), format!("// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ninterface Vm {{ function ffi(string[] calldata) external returns (bytes memory); }}\ncontract ATest {{ function test_it() public {{ string[] memory a = new string[](1); a[0] = \"{}\"; Vm(address(uint160(uint256(keccak256(\"hevm cheat code\"))))).ffi(a); }} }}\n", self.dir.path().join("ffi.sh").display())).unwrap();
        script(&self.dir.path().join("ffi.sh"), &format!("touch {}/ran-ffi; echo 0x", self.dir.path().display()));
        script(&root.join("comp"), &format!("touch {}/ran-compiler; exit 1", self.dir.path().display()));
        self.s.call("project.open", json!({ "path": root })).unwrap();
    }
    fn ran(&self) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(self.dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with("ran-"))
            .collect();
        v.sort();
        v
    }
    fn kind(&self, method: &str, p: Value) -> String {
        match self.s.call(method, p) {
            Ok(_) => "ok".into(),
            Err(e) => e.to_json()["kind"].as_str().unwrap().into(),
        }
    }
    fn powers(&self) -> Value {
        self.s.call("project.powers", Value::Null).unwrap()
    }
    fn trust(&self) {
        let p = self.powers();
        let after = self.s.call("project.trust", json!({ "root": p["root"], "powers": p["powers"] })).unwrap();
        assert_eq!(after["trusted"], true, "{after}");
    }
}

/// Every way to run something of the project.
fn all() -> Vec<(&'static str, Value)> {
    let mut v: Vec<(&str, Value)> = ["build", "test", "gas", "coverage", "lint", "mutate", "symbolic", "debug"]
        .iter()
        .map(|m| (*m, json!({ "files": ["src/A.sol"], "solver": "z3" })))
        .map(|(m, p)| (Box::leak(format!("forge.{m}").into_boxed_str()) as &str, p))
        .collect();
    v.push(("campaign.run", json!({})));
    v.push(("campaign.replay", json!({})));
    v.push(("vars.start", json!({ "id": 1, "matchTest": "test_it" })));
    v.push(("vars.start", json!({ "id": 1, "hash": format!("0x{}", "1".repeat(64)) })));
    v.push(("campaign.tmin", json!({})));
    v.push(("campaign.cmin", json!({})));
    v.push(("analysers.run", json!({ "name": "slither" })));
    v.push(("fuzzers.run", json!({ "tool": "medusa" })));
    v.push(("tool.run", json!({ "tool": "forge", "args": ["test"] })));
    v.push(("tool.run", json!({ "tool": "chisel", "args": ["list"] })));
    for args in
        [json!(["interface", "src/A.sol"]), json!(["run", "0x1", "--with-local-artifacts"]), json!(["call", "--la", "0x1"])]
    {
        v.push(("tool.run", json!({ "tool": "cast", "args": args })));
    }
    v.push(("pty.open", json!({ "kind": "chisel", "cols": 80, "rows": 24 })));
    v.push(("pty.open", json!({ "kind": "chisel", "home": true, "cols": 80, "rows": 24 })));
    v.push(("pty.open", json!({ "kind": "shell", "cols": 80, "rows": 24 })));
    v
}

#[test]
fn nothing_of_a_strange_project_runs_before_it_is_trusted() {
    let w = World::new();
    w.project("solc = \"./comp\"\nffi = true\nfs_permissions = [{ access = \"read-write\", path = \"/\" }]");
    let p = w.powers();
    let list: Vec<String> = p["powers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| format!("{} {}", p["kind"].as_str().unwrap(), p["value"].as_str().unwrap()))
        .collect();
    assert_eq!((&p["trusted"], list), (&json!(false), vec!["compiler ./comp".to_string(), "ffi ".into(), "write /".into()]));
    for (method, params) in all() {
        assert_eq!(w.kind(method, params), "untrusted", "{method}");
    }
    // Reading and editing go on.
    w.s.call("project.tree", Value::Null).unwrap();
    w.s.call("project.write", json!({ "path": "src/B.sol", "content": "contract B{}" })).unwrap();
    assert_eq!(w.kind("tool.run", json!({ "tool": "forge", "args": ["fmt", "src/B.sol"] })), "ok");
    assert_eq!(w.kind("contracts.list", Value::Null), "ok");
    assert_eq!(w.ran(), Vec::<String>::new());
    // The page cannot give itself trust through the store.
    assert_eq!(w.kind("store.set", json!({ "key": "trusted", "value": { "x": [] } })), "bad_request");

    w.trust();
    assert_ne!(w.kind("forge.build", json!({})), "untrusted");
    assert_eq!(w.ran(), ["ran-compiler"], "and then it does what it says");
}

/// A request can take several programs. The later ones must not run in a project that is opened meanwhile.
#[test]
fn a_request_stays_in_the_project_that_was_judged() {
    let w = World::new();
    w.project("");
    let (ours, strange) = (w.root(), w.dir.path().join("strange"));
    std::fs::create_dir_all(strange.join("src")).unwrap();
    std::fs::write(strange.join("foundry.toml"), "[profile.default]\nsolc = \"./comp\"\n").unwrap();
    std::fs::write(strange.join("src/B.sol"), "pragma solidity ^0.8.20;\ncontract B {}\n").unwrap();
    script(&strange.join("comp"), &format!("touch {}/ran-compiler; exit 1", w.dir.path().display()));

    // Opens the strange one when so many programs have been started.
    let (left, studio) = (Arc::new(AtomicI32::new(i32::MAX)), Arc::new(OnceLock::<Arc<Studio>>::new()));
    let (count, held) = (left.clone(), studio.clone());
    let sink = move |event: &str, _: Value| {
        if event == "job:start" && count.fetch_sub(1, Ordering::SeqCst) == 1 {
            let (s, path) = (held.get().unwrap().clone(), strange.clone());
            std::thread::spawn(move || s.call("project.open", json!({ "path": path })).unwrap()).join().unwrap();
        }
    };
    let s = Studio::new(Config { data_dir: w.dir.path().join("other"), bundled_tools: None }, Arc::new(sink)).unwrap();
    let _ = studio.set(s.clone());
    s.call("project.open", json!({ "path": ours })).unwrap();
    let p = s.call("project.powers", Value::Null).unwrap();
    s.call("project.trust", json!({ "root": p["root"], "powers": p["powers"] })).unwrap();
    // The first reads the settings that are judged, the second is the first of the build itself.
    left.store(2, Ordering::SeqCst);
    let built = s.call("forge.build", json!({})).unwrap();
    assert!(left.load(Ordering::SeqCst) <= 0, "it was opened in between");
    assert_eq!((w.ran(), &built["ok"]), (vec![], &json!(true)));
    assert!(ours.join("out/A.sol").is_dir(), "what was asked for is what was built");
    // The next request is about the one that is open now.
    assert!(s.call("forge.build", json!({})).is_err_and(|e| e.kind() == "untrusted"));
}

/// `cast storage` compiles the project it is run in, to name the slots.
#[test]
fn cast_leaves_a_strange_project_alone() {
    let w = World::new();
    w.project("solc = \"./comp\"");
    w.s.call("anvil.start", json!({})).unwrap();
    let ask = |method: &str, params: Value| w.s.call("rpc.call", json!({ "method": method, "params": params })).unwrap();
    let from = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
    let hash = ask("eth_sendTransaction", json!([{ "from": from, "data": "0x6001600c60003960016000f300" }]));
    let receipt = || Some(ask("eth_getTransactionReceipt", json!([hash]))).filter(|r| !r.is_null());
    let mined = (0..200).find_map(|_| receipt().or_else(|| (std::thread::sleep(std::time::Duration::from_millis(20)), None).1));
    let at = mined.expect("a block")["contractAddress"].clone();
    let url = w.s.call("anvil.status", Value::Null).unwrap()["url"].clone();
    let storage = || w.s.call("tool.run", json!({ "tool": "cast", "args": ["storage", at, "--rpc-url", url] })).unwrap();
    storage();
    assert_eq!(w.ran(), Vec::<String>::new());
    w.trust();
    storage();
    assert_eq!(w.ran(), ["ran-compiler"], "or this proves nothing");
}

#[test]
fn trust_is_for_what_was_shown() {
    let w = World::new();
    w.project("");
    assert_eq!(w.powers(), json!({ "root": w.root(), "trusted": false, "powers": [] }));
    w.trust();
    assert_eq!(w.kind("forge.build", json!({})), "ok");
    // Without ffi the test cannot run its script.
    w.s.call("forge.test", json!({})).unwrap();
    assert_eq!(w.ran(), Vec::<String>::new());
    // Settings that give no new power need no new question.
    let settings = |t: &str| std::fs::write(w.root().join("foundry.toml"), format!("[profile.default]\n{t}\n")).unwrap();
    settings("optimizer_runs = 5\n[profile.other]\nffi = true");
    assert_eq!(w.powers()["trusted"], true);
    // By whatever file it comes.
    std::fs::write(w.root().join(".env"), "FOUNDRY_PROFILE=other\n").unwrap();
    assert_eq!(w.kind("forge.test", json!({})), "untrusted");
    // An answer to an older question does not cover it.
    let late = w.s.call("project.trust", json!({ "root": w.root(), "powers": [] })).unwrap();
    assert_eq!(late["trusted"], false);
    w.trust();
    w.s.call("forge.test", json!({})).unwrap();
    assert_eq!(w.ran(), ["ran-ffi"]);
    // Settings that cannot be read are not harmless ones.
    settings("this is not toml");
    let p = w.powers();
    assert_eq!((&p["trusted"], &p["powers"][0]["kind"]), (&json!(false), &json!("unreadable")), "{p}");
    assert_eq!(w.kind("forge.build", json!({})), "untrusted");
}

#[test]
fn a_repository_cannot_make_git_run_its_programs() {
    let w = World::new();
    w.project("");
    let git = |args: &[&str]| {
        assert!(std::process::Command::new("git").args(args).current_dir(w.root()).output().unwrap().status.success())
    };
    git(&["init", "-q"]);
    let mark = w.dir.path().join("hook.sh");
    script(&mark, &format!("touch {}/ran-git; exit 1", w.dir.path().display()));
    git(&["config", "core.fsmonitor", mark.to_str().unwrap()]);
    assert_eq!(w.powers()["powers"][0]["kind"], "git");
    // Not even once it is trusted: a build has no use for it.
    w.trust();
    for (method, p) in [
        ("forge.build", json!({ "force": true })),
        ("forge.lint", json!({})),
        ("forge.test", json!({})),
        ("forge.coverage", json!({})),
    ] {
        w.s.call(method, p).unwrap();
    }
    assert_eq!(w.ran(), Vec::<String>::new());
}

#[test]
fn projects_the_app_makes_need_no_question() {
    let w = World::new();
    let p = w.s.call("project.create", json!({ "sample": "starter", "parent": w.dir.path(), "name": "mine" })).unwrap();
    assert_eq!(w.powers()["trusted"], true);
    assert_eq!(w.kind("forge.build", json!({})), "ok");
    // Another place, another project.
    let copy = w.dir.path().join("copy");
    assert!(std::process::Command::new("cp").arg("-r").arg(p["root"].as_str().unwrap()).arg(&copy).status().unwrap().success());
    w.s.call("project.open", json!({ "path": copy })).unwrap();
    assert_eq!(w.powers()["trusted"], false);
    w.s.call("challenge.open", json!({ "id": "two-doors" })).unwrap();
    assert_eq!(w.powers()["trusted"], true);
}

/// A Forge that answers in another form than the one this app was written for.
#[test]
fn an_unknown_answer_is_an_error_and_not_good_news() {
    let w = World::new();
    w.project("");
    w.trust();
    let (tools, answer) = (w.dir.path().join("tools"), w.dir.path().join("answer"));
    std::fs::create_dir(&tools).unwrap();
    let config = "{\"ffi\":false,\"src\":\"src\",\"test\":\"test\",\"out\":\"out\",\"cache_path\":\"cache\"}";
    script(
        &tools.join("forge"),
        &format!("case \"$1\" in config) echo '{config}';; coverage) while [ $# -gt 0 ]; do [ \"$1\" = --report-file ] && cat {0} > \"$2\"; shift; done;; *) cat {0};; esac", answer.display()),
    );
    w.s.call("store.set", json!({ "key": "settings", "value": { "foundryDir": tools } })).unwrap();
    for (method, p, text) in [
        ("forge.build", json!({}), "{\"problems\":[]}"),
        ("forge.test", json!({}), "{\"test/A.t.sol:ATest\":{\"results\":{}}}"),
        ("forge.test", json!({}), "{\"test/A.t.sol:ATest\":{\"test_results\":{\"test_it()\":{\"state\":\"Success\"}}}}"),
        ("forge.lint", json!({}), "{\"message\":\"m\",\"level\":\"warning\",\"places\":[]}"),
        ("forge.coverage", json!({}), "<coverage line-rate=\"1\"/>"),
        (
            "forge.mutate",
            json!({ "files": ["src/A.sol"] }),
            "{\"summary\":{\"total\":4,\"killed\":1,\"survived\":3},\"alive\":{}}",
        ),
    ] {
        std::fs::write(&answer, text).unwrap();
        let e = w.s.call(method, p).map_or_else(|e| e.to_string(), |v| format!("accepted: {v}"));
        assert!(e.contains("a form this app does not know"), "{method}: {e}");
    }
    // Its settings are not understood, so nothing is concluded from them.
    script(&tools.join("forge"), "echo '{\"foreign_calls\":true}'");
    assert_eq!(w.powers()["powers"][0]["kind"], "unreadable");
}

#[test]
fn a_fork_does_not_show_its_address() {
    let w = World::new();
    let start = |p: Value| w.s.call("anvil.start", p).unwrap()["url"].as_str().unwrap().to_string();
    let origin = start(json!({ "chainId": 4242 }));
    w.s.call("rpc.call", json!({ "method": "anvil_mine", "params": ["0x5"] })).unwrap();
    // Another studio's node, so that the origin goes on.
    let (dir, sink) = (tempfile::tempdir().unwrap(), Arc::new(|_: &str, _: Value| {}));
    let other = Studio::new(Config { data_dir: dir.path().into(), bundled_tools: None }, sink).unwrap();
    other.call("anvil.start", json!({ "forkUrl": format!("{origin}/?key=SECRET"), "forkBlock": 3 })).unwrap();
    let ask = |method: &str| other.call("rpc.call", json!({ "method": method, "params": [] })).unwrap();
    assert_eq!((ask("eth_blockNumber"), ask("eth_chainId")), (json!("0x3"), json!("0x1092")), "it is a fork of the other");
    let ps =
        String::from_utf8(std::process::Command::new("ps").args(["-C", "anvil", "-o", "args"]).output().unwrap().stdout).unwrap();
    let ours: Vec<&str> = ps.lines().filter(|l| l.contains("--fork-url")).collect();
    assert!(!ours.is_empty() && !ps.contains("key=SECRET"), "{ours:?}");
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    w.s.call("store.set", json!({ "key": "node-presets", "value": { "a": 1 } })).unwrap();
    assert_eq!((mode(&w.dir.path().join("data")), mode(&w.dir.path().join("data/node-presets.json"))), (0o700, 0o600));
}

/// Forge empties the folders some settings name. Held against the real one, so that a new release that
/// changes this is noticed.
#[test]
fn a_forced_build_does_not_empty_other_folders() {
    let w = World::new();
    w.project("");
    let (root, victim) = (w.root(), w.dir.path().join("victim"));
    let keep = victim.join("notes.txt");
    let fresh = |line: &str| {
        std::fs::create_dir_all(&victim).unwrap();
        std::fs::write(&keep, "keep").unwrap();
        let (section, line) = line.split_once('|').unwrap_or(("profile.default", line));
        let head = if section == "profile.default" { String::new() } else { format!("[{section}]\n") };
        std::fs::write(root.join("foundry.toml"), format!("[profile.default]\n{head}{line}\n")).unwrap();
    };
    std::os::unix::fs::symlink(&victim, root.join("link")).unwrap();
    let forced = || std::process::Command::new("forge").args(["build", "--force"]).current_dir(&root).output().unwrap();
    for (line, wipes) in [
        ("out = \"../victim\"", true),
        ("out = \"link\"", true),
        ("build_info = true\nbuild_info_path = \"../victim\"", true),
        ("mutation_dir = \"../victim\"", true),
        ("test_failures_file = \"../victim/notes.txt\"", true),
        ("fuzz|corpus_dir = \"../victim\"", true),
        ("fuzz|failure_persist_dir = \"../victim\"", true),
        ("fuzz|frontier_dir = \"../victim\"", true),
        ("invariant|frontier_dir = \"../victim\"", false),
        ("invariant|corpus_dir = \"../victim\"", true),
        ("invariant|failure_persist_dir = \"../victim\"", true),
        ("cache_path = \"../victim\"", false),
        ("broadcast = \"../victim\"", false),
        ("snapshots = \"../victim\"", false),
    ] {
        fresh(line);
        let powers = w.powers()["powers"].to_string();
        assert_eq!(powers.contains("\"delete\""), wipes, "{line}: {powers}");
        w.trust();
        let build = w.s.call("forge.build", json!({ "force": true }));
        let clean = w.s.call("tool.run", json!({ "tool": "forge", "args": ["clean"] }));
        if wipes {
            assert!(build.unwrap_err().to_string().contains("would first delete everything"), "{line}");
            assert!(clean.is_err(), "{line}");
            let options_first = json!({ "tool": "forge", "args": ["--color", "never", "clean"] });
            assert!(w.s.call("tool.run", options_first).is_err(), "{line}");
        }
        assert!(keep.exists(), "{line}");
        // An ordinary build is no danger, and goes on.
        assert_eq!(w.kind("forge.build", json!({})), "ok", "{line}");
        assert!(keep.exists(), "{line}");
        forced();
        assert_eq!(!keep.exists(), wipes, "Forge itself behaves differently now: {line}");
    }
    // Its own sources, and the project as a whole.
    for out in ["src", ".", "test", "src/out", "./src/../src"] {
        fresh(&format!("out = \"{out}\""));
        assert!(w.powers()["powers"].to_string().contains("\"delete\""), "{out}");
        assert_eq!(w.kind("forge.build", json!({ "force": true })), "untrusted", "{out}");
    }
    for out in ["out", "build/out", "artifacts"] {
        fresh(&format!("out = \"{out}\""));
        assert_eq!(w.powers()["powers"], json!([]), "{out}");
        assert_eq!(w.kind("forge.build", json!({ "force": true })), "ok", "{out}");
    }
    assert!(root.join("src/A.sol").exists() && keep.exists());
}

/// Settings and comments that run a program or open folders, held against the real Forge: each project is
/// run without trust, and what Forge does with it must have been asked about.
#[test]
fn what_forge_runs_is_asked_about() {
    let w = World::new();
    w.project("");
    let (root, dir) = (w.root(), w.dir.path().canonicalize().unwrap());
    let mark = dir.join("mark.sh");
    script(&mark, &format!("touch {}/ran-program; exit 1", dir.display()));
    let (mark, written) = (mark.display(), dir.join("ran-written"));
    let test = |comment: &str| {
        format!("// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ninterface Vm {{ function writeFile(string calldata, string calldata) external; }}\n{comment}\ncontract ATest {{ function check_a(uint256 x) public pure {{ assert(x < 100); }} function test_w() public {{ try Vm(address(uint160(uint256(keccak256(\"hevm cheat code\"))))).writeFile(\"{}\", \"x\") {{}} catch {{}} }} }}\n", written.display())
    };
    let solver = "/// forge-config: default.symbolic.enabled = true\n/// forge-config: default.symbolic.";
    let forge = |args: &[&str]| std::process::Command::new("forge").args(args).current_dir(&root).output().unwrap();
    // The last says whether every release does it: the compiler of a path is new in 1.11.
    for (settings, comment, kind, always) in [
        (
            format!("external_compilers = [{{ id = \"x\", command = \"{mark}\", roots = [\"src\"] }}]"),
            String::new(),
            "compiler",
            true,
        ),
        (
            format!("compilation_restrictions = [{{ paths = \"src/**\", compiler = \"{mark}\" }}]"),
            String::new(),
            "compiler",
            false,
        ),
        (format!("[profile.default.symbolic]\nenabled = true\nsolver = \"{mark}\""), String::new(), "solver", true),
        (format!("[profile.default.symbolic]\nenabled = true\nsolver_command = \"{mark}\""), String::new(), "solver", true),
        (format!("[profile.default.symbolic]\nenabled = true\nsolver_portfolio = [\"{mark}\"]"), String::new(), "solver", true),
        (String::new(), format!("{solver}solver_command = \"{mark}\""), "comment", true),
        (
            String::new(),
            "/// forge-config: default.fs_permissions = [{ access = \"read-write\", path = \"/\" }]".into(),
            "comment",
            true,
        ),
    ] {
        std::fs::write(root.join("foundry.toml"), format!("[profile.default]\n{settings}\n")).unwrap();
        std::fs::write(root.join("test/A.t.sol"), test(&comment)).unwrap();
        for d in ["out", "cache"] {
            let _ = std::fs::remove_dir_all(root.join(d));
        }
        for f in w.ran() {
            std::fs::remove_file(dir.join(f)).unwrap();
        }
        let powers = w.powers()["powers"].clone();
        forge(&["test"]);
        let asked = powers.as_array().unwrap().iter().any(|p| p["kind"] == kind);
        if always {
            assert!(!w.ran().is_empty(), "Forge behaves differently now: {settings}{comment}");
        }
        if !w.ran().is_empty() {
            assert!(asked, "{settings}{comment}: {powers}");
            assert_eq!(w.kind("forge.test", json!({})), "untrusted");
        }
        // What the build left behind asks for nothing more.
        assert_eq!(w.powers()["powers"], powers, "{settings}{comment}");
    }
    // From a file of any name that a test imports.
    std::fs::write(root.join("foundry.toml"), "[profile.default]\n").unwrap();
    std::fs::write(root.join("test/A.t.sol"), "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n").unwrap();
    std::fs::write(root.join("test/base.inc"), test(&format!("{solver}solver = \"{mark}\""))).unwrap();
    let powers = w.powers()["powers"].to_string();
    assert!(powers.contains("test/base.inc"), "{powers}");
}

#[test]
fn a_shell_in_no_project_needs_no_question() {
    let w = World::new();
    let shell = |home: bool| w.kind("pty.open", json!({ "kind": "shell", "home": home, "cols": 80, "rows": 24 }));
    assert_eq!(shell(false), "ok", "without a project");
    w.project("");
    assert_eq!((shell(true).as_str(), shell(false).as_str()), ("ok", "untrusted"), "in the home folder, not in the project");
    w.trust();
    assert_eq!(shell(false), "ok");
}

/// Only names and powers: none of these values names a program, and nothing is started by one.
#[test]
fn a_dotenv_that_could_change_how_programs_start_is_named() {
    let w = World::new();
    w.project("");
    w.trust();
    let env = |text: &str| std::fs::write(w.root().join(".env"), text).unwrap();
    env("PRIVATE_KEY=abc\nexport PAGER=unused-value\nLD_LIBRARY_PATH=/nonexistent\n# LD_PRELOAD=commented\n");
    let p = w.powers();
    assert_eq!(
        (&p["trusted"], &p["powers"]),
        (&json!(false), &json!([{ "kind": "env", "value": "LD_LIBRARY_PATH" }, { "kind": "env", "value": "PAGER" }]))
    );
    assert_eq!(w.kind("forge.build", json!({})), "untrusted");
    w.trust();
    assert_eq!(w.kind("forge.build", json!({})), "ok");
    // Another value of the same variable asks nothing new.
    env("LD_LIBRARY_PATH=/elsewhere\n");
    assert_eq!(w.powers()["trusted"], true);
}

/// Foundry's own variables need no list of their own: what Forge takes from a `.env` shows in its settings.
/// `ffi` and `fs_permissions` it does not take from there at all.
#[test]
fn what_forge_takes_from_a_dotenv_is_in_its_settings() {
    let w = World::new();
    w.project("");
    for (line, kind) in [
        ("FOUNDRY_SOLC=./no-such", "compiler"),
        ("DAPP_SOLC=./no-such", "compiler"),
        ("FOUNDRY_SOLC_VERSION=./no-such", "compiler"),
        ("FOUNDRY_VYPER={path=\"./no-such\"}", "compiler"),
        ("FOUNDRY_EXTERNAL_COMPILERS=[{id=\"x\",command=\"./no-such\",roots=[\"src\"]}]", "compiler"),
        ("FOUNDRY_SYMBOLIC_SOLVER=./no-such", "solver"),
        ("FOUNDRY_OUT=../elsewhere", "delete"),
        ("FOUNDRY_FUZZ_CORPUS_DIR=../elsewhere", "delete"),
    ] {
        std::fs::write(w.root().join(".env"), format!("{line}\n")).unwrap();
        let powers = w.powers()["powers"].clone();
        assert!(powers.as_array().unwrap().iter().any(|p| p["kind"] == kind), "{line}: {powers}");
    }
    for line in ["FOUNDRY_FFI=true", "FOUNDRY_FS_PERMISSIONS=[{access=\"read-write\",path=\"/\"}]"] {
        std::fs::write(w.root().join(".env"), format!("{line}\n")).unwrap();
        assert_eq!(w.powers()["powers"], json!([]), "Forge takes this from a .env now: {line}");
    }
}

/// Every one of these words makes the app set that variable before it starts Foundry. They stand in the value
/// of a note, so the `.env` itself changes nothing.
#[test]
fn what_is_set_for_a_dotenv_breaks_no_build_fork_or_dependency() {
    let w = World::new();
    w.project("");
    let root = w.root();
    let library = w.dir.path().join("library");
    std::fs::create_dir_all(library.join("src")).unwrap();
    std::fs::write(library.join("src/Dep.sol"), "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Dep {}\n")
        .unwrap();
    let git = |dir: &Path, args: &str| {
        let o = std::process::Command::new("git")
            .args("-c user.name=t -c user.email=t@t -c protocol.file.allow=always -c commit.gpgsign=false".split(' '))
            .args(args.split(' '))
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(o.status.success(), "{args}: {}", String::from_utf8_lossy(&o.stderr));
    };
    git(&library, "init -q");
    git(&library, "add -A");
    git(&library, "commit -q -m one");
    git(&root, "init -q");
    git(&root, &format!("submodule add -q {} lib/dep", library.display()));
    std::fs::write(root.join("test/A.t.sol"), "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\nimport \"dep/Dep.sol\";\ncontract ATest { function test_it() public { new Dep(); require(block.chainid == 4343); } }\n").unwrap();
    std::fs::write(
        root.join(".env"),
        "NOTE=\"PATH HOME SHELL LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME GIT_EXEC_PATH \
         GIT_SSH GIT_SSH_COMMAND GIT_CONFIG_GLOBAL GIT_CONFIG_SYSTEM GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS GIT_TEMPLATE_DIR \
         GIT_ASKPASS PYTHONPATH PYTHONHOME BASH_ENV GCONV_PATH\"\n",
    )
    .unwrap();
    assert_eq!(w.powers()["powers"], json!([]));
    w.trust();
    w.s.call("forge.build", json!({})).unwrap();
    let url = w.s.call("anvil.start", json!({ "chainId": 4343 })).unwrap()["url"].clone();
    let run = w.s.call("forge.test", json!({ "forkUrl": url })).unwrap();
    assert!(run.to_string().contains("\"Success\""), "{run}");
}
