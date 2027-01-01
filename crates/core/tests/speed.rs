//! The app must not make anybody wait longer than Foundry does. Both are timed here in turns, on the same project and the
//! same machine, as machines differ. The limits are far from what is usual, so that only a real fault goes beyond them.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};
use studio_core::{Config, Studio};

const CONTRACTS: usize = 50;

fn contract(i: usize) -> String {
    format!(
        r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Pool{i} {{
    error NotEnough(uint256 asked, uint256 has);
    event Deposited(address indexed who, uint256 amount, uint256 shares);
    uint256 public totalShares;
    uint256 public totalAssets;
    uint256 public feeBps = {i};
    mapping(address => uint256) public shares;
    address[] public holders;
    function toShares(uint256 assets) public view returns (uint256) {{ return totalShares == 0 ? assets : assets * totalShares / totalAssets; }}
    function deposit(uint256 amount) external returns (uint256 got) {{
        require(amount > 0, "nothing");
        got = toShares(amount - amount * feeBps / 10_000);
        if (shares[msg.sender] == 0) holders.push(msg.sender);
        shares[msg.sender] += got;
        totalShares += got;
        totalAssets += amount;
        emit Deposited(msg.sender, amount, got);
    }}
    function withdraw(uint256 asked) external returns (uint256 amount) {{
        if (asked > shares[msg.sender]) revert NotEnough(asked, shares[msg.sender]);
        amount = asked * totalAssets / totalShares;
        shares[msg.sender] -= asked;
        totalShares -= asked;
        totalAssets -= amount;
    }}
}}
"#
    )
}
fn tests(i: usize) -> String {
    format!(
        r#"// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {{Test}} from "forge-std/Test.sol";
import {{Pool{i}}} from "../src/Pool{i}.sol";
contract Pool{i}Test is Test {{
    Pool{i} pool;
    address alice = makeAddr("alice");
    function setUp() public {{ pool = new Pool{i}(); }}
    function test_deposit() public {{ vm.prank(alice); assertEq(pool.deposit(10_000), pool.totalShares()); }}
    function test_withdraw() public {{ vm.startPrank(alice); assertEq(pool.withdraw(pool.deposit(10_000)), 10_000); }}
    function test_tooMuch() public {{ vm.expectRevert(); pool.withdraw(1); }}
    function test_twice() public {{ vm.prank(alice); pool.deposit(10_000); pool.deposit(50_000); assertEq(pool.totalAssets(), 60_000); }}
}}
"#
    )
}

struct Bench {
    _dir: tempfile::TempDir,
    root: PathBuf,
    s: Arc<Studio>,
    have: Value,
}

fn middle(mut all: Vec<Duration>) -> Duration {
    all.sort();
    all[all.len() / 2]
}
fn written(dir: &Path) -> Vec<(PathBuf, std::time::SystemTime)> {
    let mut all = vec![];
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        match e.file_type().unwrap().is_dir() {
            true => all.extend(written(&e.path())),
            false => all.push((e.path(), e.metadata().unwrap().modified().unwrap())),
        }
    }
    all.sort();
    all
}

impl Bench {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let cfg = Config { data_dir: dir.path().join("data"), bundled_tools: None };
        let s = Studio::new(cfg, Arc::new(|_: &str, _: Value| {})).unwrap();
        s.call("project.create", json!({ "sample": "starter", "parent": dir.path(), "name": "p" })).unwrap();
        let root = dir.path().join("p").canonicalize().unwrap();
        for i in 0..CONTRACTS {
            std::fs::write(root.join(format!("src/Pool{i}.sol")), contract(i)).unwrap();
            std::fs::write(root.join(format!("test/Pool{i}.t.sol")), tests(i)).unwrap();
        }
        Self { _dir: dir, root, s, have: json!({}) }
    }

    /// A request, and then the list of contracts, as the page asks for it after every build and every run.
    fn app(&mut self, method: &str, params: Value) -> (Value, Duration) {
        let start = Instant::now();
        let v = self.s.call(method, params).unwrap();
        let list = self.s.call("contracts.list", json!({ "have": self.have })).unwrap();
        let took = start.elapsed();
        let keys = list["contracts"].as_array().unwrap().iter().chain([&list["cheatcodes"]]);
        let keys: Vec<Value> = keys.map(|c| if c.is_string() { c.clone() } else { c["key"].clone() }).collect();
        self.have = json!({ "contracts": keys, "builds": list["builds"].as_object().unwrap().keys().collect::<Vec<_>>() });
        (v, took)
    }

    /// The same by Forge alone.
    fn forge(&self, args: &[&str]) -> Duration {
        let start = Instant::now();
        let mut cmd = Command::new("forge");
        cmd.args(args).args(["--extra-output", "storageLayout"]).current_dir(&self.root);
        cmd.env("FOUNDRY_LINT_LINT_ON_BUILD", "false").stdin(Stdio::null());
        assert!(cmd.output().unwrap().status.success());
        start.elapsed()
    }

    fn change(&self, i: usize, round: usize) {
        let path = self.root.join(format!("src/Pool{i}.sol"));
        let text = contract(i).replace("\"nothing\"", &format!("\"nothing {round}\""));
        std::fs::write(path, text).unwrap();
    }
}

#[test]
fn the_app_keeps_up_with_forge() {
    let mut b = Bench::new();
    b.app("forge.build", json!({}));
    let all = json!({ "traces": 1 });
    b.app("forge.test", all.clone());
    let debug = |b: &mut Bench| {
        let one = json!({ "matchPath": "test/Pool3.t.sol", "matchContract": "^Pool3Test$", "matchTest": "^test_twice\\(", "have": b.have });
        b.app("forge.debug", one)
    };
    debug(&mut b);
    let mut times: [Vec<Duration>; 5] = Default::default();
    for round in 0..5 {
        times[0].push(b.app("forge.test", all.clone()).1);
        times[1].push(b.forge(&["test", "--json", "-vvvv"]));

        // After a look into the debugger, a repair has to be built, and nothing else.
        let out = b.root.join("out");
        debug(&mut b);
        let before = written(&out);
        b.change(3, 2 * round);
        times[2].push(b.app("forge.build", json!({})).1);
        let new: Vec<_> = written(&out).into_iter().filter(|f| !before.contains(f)).map(|f| f.0).collect();
        let foreign = |p: &PathBuf| !p.starts_with(out.join("Pool3.sol")) && !p.starts_with(out.join("build-info"));
        assert!(!new.is_empty() && !new.iter().any(foreign), "{new:#?}");
        b.change(5, 2 * round + 1);
        times[3].push(b.forge(&["build", "--json"]));
        times[4].push(debug(&mut b).1);
    }
    let [tests, tests_alone, build, build_alone, debug] = times.map(middle);
    println!("all tests: {tests:?}, Forge alone {tests_alone:?}; a change built: {build:?}, Forge alone {build_alone:?}; debugger {debug:?}");
    let allowed = |alone: Duration| alone * 2 + Duration::from_millis(500);
    assert!(tests < allowed(tests_alone), "all tests take {tests:?}, with Forge alone {tests_alone:?}");
    assert!(build < allowed(build_alone), "a build takes {build:?}, with Forge alone {build_alone:?}");

    // What has not changed is only named.
    let again = b.s.call("contracts.list", json!({ "have": b.have })).unwrap().to_string();
    assert!(again.len() < 30_000, "{} bytes", again.len());
}
