//! The private Bitcoin chain, against a real Bitcoin Core. `BITCOIN_BIN` names the folder with bitcoind if it
//! is not installed. Without one, everything but the refusals is skipped, and says so.

use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use studio_core::{Config, Studio};

fn studio(dir: &tempfile::TempDir) -> Arc<Studio> {
    let s = Studio::new(Config { data_dir: dir.path().into(), bundled_tools: None }, Arc::new(|_: &str, _: Value| {})).unwrap();
    if let Some(bin) = std::env::var_os("BITCOIN_BIN").map(PathBuf::from) {
        s.call("store.set", json!({ "key": "settings", "value": { "bitcoinDir": bin } })).unwrap();
    }
    s
}

#[test]
fn without_a_node_it_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let s = studio(&dir);
    let refuse = |p: Value| s.call("bitcoin.call", p).unwrap_err().to_string();
    assert!(refuse(json!({ "method": "getblockcount" })).contains("not running"));
    for method in ["stop", "dumptxoutset", "backupwallet", "addnode", "setnetworkactive", "loadwallet", ""] {
        assert!(refuse(json!({ "method": method })).contains("not available"), "{method}");
    }
    assert!(refuse(json!({ "method": "getbalance", "wallet": "../x" })).contains("no such wallet"));
}

#[test]
fn a_private_chain_with_three_wallets() {
    let dir = tempfile::tempdir().unwrap();
    let s = studio(&dir);
    if s.call("bitcoin.status", Value::Null).unwrap()["path"].is_null() {
        println!("SKIPPED: Bitcoin Core is not installed");
        return;
    }
    let status = s.call("bitcoin.start", json!({})).unwrap();
    assert_eq!((&status["running"], &status["people"]), (&json!(true), &json!(["Alice", "Bob", "Miner"])), "{status}");
    let ask = |wallet: Option<&str>, method: &str, params: Value| {
        s.call("bitcoin.call", json!({ "wallet": wallet, "method": method, "params": params }))
    };
    assert_eq!(ask(None, "getblockchaininfo", json!([])).unwrap()["chain"], "regtest");
    assert_eq!(ask(None, "getblockcount", json!([])).unwrap(), 105);
    assert_eq!(ask(Some("Alice"), "getbalance", json!([])).unwrap(), 15.0);
    assert_eq!(ask(Some("Bob"), "listunspent", json!([])).unwrap().as_array().unwrap().len(), 2);
    // Its reasons reach the reader.
    let e = ask(None, "sendrawtransaction", json!(["00"])).unwrap_err().to_json();
    assert_eq!((&e["kind"], &e["code"]), (&json!("rpc"), &json!(-22)), "{e}");

    // The chain is kept, and a second start replaces the first node.
    ask(None, "generatetoaddress", json!([1, ask(Some("Miner"), "getnewaddress", json!([])).unwrap()])).unwrap();
    s.call("bitcoin.start", json!({})).unwrap();
    assert_eq!(ask(None, "getblockcount", json!([])).unwrap(), 106);
    s.call("bitcoin.start", json!({ "fresh": true })).unwrap();
    assert_eq!(ask(None, "getblockcount", json!([])).unwrap(), 105);
    assert_eq!(ask(Some("Alice"), "getbalance", json!([])).unwrap(), 15.0);

    let stopped = s.call("bitcoin.stop", Value::Null).unwrap();
    assert_eq!((&stopped["running"], &stopped["kept"]), (&json!(false), &json!(true)));
    let of_ours = |line: &str| line.contains("bitcoind") && line.contains(dir.path().to_str().unwrap());
    let ps = String::from_utf8(std::process::Command::new("ps").args(["-eo", "args"]).output().unwrap().stdout).unwrap();
    assert!(!ps.lines().any(of_ours), "bitcoind is still running");
}

/// A node as a killed app leaves it behind, or, without the login file the app names, as a user starts one.
fn node(bin: &std::path::Path, dir: &std::path::Path, of_the_app: bool) -> std::process::Child {
    std::fs::create_dir_all(dir).unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut cmd = std::process::Command::new(bin);
    cmd.args(["-regtest", "-server", "-listen=0", "-connect=0", "-dnsseed=0", "-noconf"])
        .arg(format!("-rpcport={port}"))
        .arg(format!("-datadir={}", dir.display()))
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if of_the_app {
        cmd.arg(format!("-rpccookiefile={}", dir.join("rpc-login").display()));
    }
    let mut child = cmd.spawn().unwrap();
    let login = dir.join(if of_the_app { "rpc-login" } else { "regtest/.cookie" });
    for _ in 0..600 {
        if login.exists() && dir.join("regtest/bitcoind.pid").exists() {
            return child;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    child.kill().unwrap();
    child.wait().unwrap();
    panic!("bitcoind did not start");
}

#[test]
fn a_node_left_behind_is_ended_and_no_other() {
    let dir = tempfile::tempdir().unwrap();
    let s = studio(&dir);
    let status = s.call("bitcoin.status", Value::Null).unwrap();
    let Some(bin) = status["path"].as_str().map(PathBuf::from) else {
        println!("SKIPPED: Bitcoin Core is not installed");
        return;
    };
    let chain = dir.path().join("bitcoin");
    let blocks = |s: &Arc<Studio>| s.call("bitcoin.call", json!({ "method": "getblockcount" })).unwrap();

    let mut left = node(&bin, &chain, true);
    s.call("bitcoin.start", json!({})).unwrap();
    assert!(left.try_wait().unwrap().is_some_and(|end| end.success()), "asked to stop, not killed");
    assert_eq!(blocks(&s), 105);

    // A second window on the same data neither ends the first one's node nor throws its chain away.
    let second = studio(&dir);
    for fresh in [false, true] {
        let e = second.call("bitcoin.start", json!({ "fresh": fresh })).unwrap_err().to_string();
        assert!(e.contains("Another window"), "{e}");
    }
    assert_eq!(blocks(&s), 105);
    s.call("bitcoin.stop", Value::Null).unwrap();

    // The number of a node that is gone now belongs to the user's own.
    let own = tempfile::tempdir().unwrap();
    let mut other = node(&bin, own.path(), false);
    let pid_file = chain.join("regtest/bitcoind.pid");
    std::fs::write(&pid_file, format!("{}\n", other.id())).unwrap();
    s.call("bitcoin.start", json!({})).unwrap();
    assert_eq!(other.try_wait().unwrap(), None, "a foreign process is never ended");
    s.call("bitcoin.stop", Value::Null).unwrap();
    other.kill().unwrap();
    other.wait().unwrap();

    // One the app did not start, in the app's own folder: it is left, and the message says what to do.
    let mut by_hand = node(&bin, &chain, false);
    let e = s.call("bitcoin.start", json!({})).unwrap_err().to_string();
    assert!(e.contains("end that bitcoind process"), "{e}");
    assert_eq!(by_hand.try_wait().unwrap(), None);
    by_hand.kill().unwrap();
    by_hand.wait().unwrap();
}
