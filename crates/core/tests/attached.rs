//! A node the app did not start gets nothing to send or sign without the user's word. The node here is a
//! fake one that only writes down what it is asked.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use studio_core::{Config, Studio};

type Seen = Arc<Mutex<Vec<String>>>;

/// A JSON-RPC endpoint with chain id 1 that calls itself `client`, or does not say if that is empty.
fn fake(client: &'static str) -> (String, Seen) {
    changing(Arc::new(Mutex::new(client)))
}

fn changing(client: Arc<Mutex<&'static str>>) -> (String, Seen) {
    let seen = Seen::default();
    let log = seen.clone();
    let url = endpoint(move |method, _| {
        let client = *client.lock().unwrap();
        match method {
            "web3_clientVersion" if client.is_empty() => json!({ "error": { "code": -32601, "message": "no" } }),
            "web3_clientVersion" => json!({ "result": client }),
            "eth_chainId" => json!({ "result": "0x1" }),
            "eth_getBlockByNumber" => json!({ "result": null }),
            _ => {
                log.lock().unwrap().push(method.to_string());
                json!({ "result": "0x" })
            }
        }
    });
    (url, seen)
}

/// Answers each request with what `answer` gives for its method and parameters.
fn endpoint(answer: impl Fn(&str, &Value) -> Value + Send + Sync + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v2/SECRET", listener.local_addr().unwrap());
    let answer = Arc::new(answer);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let answer = answer.clone();
            std::thread::spawn(move || {
                let mut r = BufReader::new(stream.unwrap());
                loop {
                    let mut length = 0;
                    loop {
                        let mut line = String::new();
                        if r.read_line(&mut line).unwrap_or(0) == 0 {
                            return;
                        }
                        if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                            length = n.trim().parse().unwrap();
                        }
                        if line == "\r\n" {
                            break;
                        }
                    }
                    let mut body = vec![0; length];
                    r.read_exact(&mut body).unwrap();
                    let q: Value = serde_json::from_slice(&body).unwrap();
                    let one = |q: &Value| {
                        let mut a = json!({ "jsonrpc": "2.0", "id": q["id"] });
                        let said = answer(q["method"].as_str().unwrap(), &q["params"]);
                        a.as_object_mut().unwrap().extend(said.as_object().unwrap().clone());
                        a
                    };
                    let a = q.as_array().map_or_else(|| one(&q), |all| all.iter().map(one).collect()).to_string();
                    let head =
                        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n", a.len());
                    if r.get_mut().write_all((head + &a).as_bytes()).is_err() {
                        return;
                    }
                }
            });
        }
    });
    url
}

fn studio() -> (tempfile::TempDir, Arc<Studio>) {
    let dir = tempfile::tempdir().unwrap();
    let s =
        Studio::new(Config { data_dir: dir.path().join("data"), bundled_tools: None }, Arc::new(|_: &str, _: Value| {})).unwrap();
    (dir, s)
}

/// The data of a refusal for want of a confirmation; anything else fails the test.
fn question(s: &Arc<Studio>, method: &str, p: Value) -> Value {
    let e = s.call(method, p.clone()).expect_err(&format!("{method} {p} was let through")).to_json();
    assert_eq!(e["kind"], "unconfirmed", "{method} {p}: {e}");
    e["data"].clone()
}

const TX: &str = "eth_sendTransaction";

fn send(extra: Value) -> Value {
    let from = "0x1111111111111111111111111111111111111111";
    let mut p = json!({ "method": TX, "params": [{ "from": from, "to": from, "value": "0x5", "data": "0x12345678" }] });
    p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    p
}

#[test]
fn nothing_is_sent_or_signed_without_a_confirmation() {
    let (url, seen) = fake("Geth/v1.16.0");
    let (_dir, s) = studio();
    let status = s.call("anvil.attach", json!({ "url": url })).unwrap();
    assert_eq!((&status["attached"]["test"], &status["attached"]["chainId"]), (&json!(false), &json!(1)), "{status}");

    let q = question(&s, "rpc.call", send(json!({})));
    assert_eq!((q["client"].as_str(), q["chainId"].as_u64(), q["method"].as_str()), (Some("Geth/v1.16.0"), Some(1), Some(TX)));
    assert_eq!(
        (q["value"].as_str(), q["data"].as_str(), q["rememberable"].as_bool()),
        (Some("0x5"), Some("0x12345678"), Some(false))
    );
    assert!(url.contains(q["host"].as_str().unwrap()) && !q.to_string().contains("SECRET"), "{q}");
    for method in [
        "eth_sendRawTransaction",
        "eth_sendTransactionSync",
        "eth_sign",
        "eth_signTransaction",
        "eth_signTypedData_v4",
        "personal_sign",
        "personal_sendTransaction",
        "wallet_sendCalls",
        "eth_sendBundle",
        "eth_resend",
    ] {
        question(&s, "rpc.call", json!({ "method": method, "params": ["0x00"] }));
    }
    for args in [
        vec!["send", "0x1111111111111111111111111111111111111111", "--value", "1ether"],
        vec!["rpc", "eth_sendTransaction", "{}"],
        vec!["publish", "0x02", "--rpc-url", &url],
    ] {
        let q = question(&s, "tool.run", json!({ "tool": "cast", "args": args }));
        assert!(!q.to_string().contains("SECRET"), "{q}");
    }
    question(&s, "tool.run", json!({ "tool": "forge", "args": ["create", "A", "--broadcast"] }));
    assert!(seen.lock().unwrap().is_empty(), "{:?}", seen.lock().unwrap());

    // A yes is good for one request, on this attachment.
    let id = q["attachment"].clone();
    s.call("rpc.call", send(json!({ "confirmed": id, "remember": true }))).unwrap();
    assert_eq!(*seen.lock().unwrap(), [TX]);
    question(&s, "rpc.call", send(json!({})));
    // A command that names no endpoint goes where the question said.
    let ran = s.call("tool.run", json!({ "tool": "cast", "args": ["rpc", TX, "{}"], "confirmed": id })).unwrap();
    assert_eq!((ran["code"].as_i64(), seen.lock().unwrap().len()), (Some(0), 2), "{ran}");
    // Reading asks nothing.
    s.call("rpc.call", json!({ "method": "eth_accounts" })).unwrap();

    s.call("anvil.attach", json!({ "url": url })).unwrap();
    question(&s, "rpc.call", send(json!({ "confirmed": id })));
}

#[test]
fn a_test_node_can_be_allowed_until_it_is_left() {
    for client in ["anvil/v1.5.0", "HardhatNetwork/2.22.0/@nomicfoundation/edr/0.3.0", "Ganache/v7.9.2/EthereumJS TestRPC"] {
        let (url, seen) = fake(client);
        let (_dir, s) = studio();
        let attach = || s.call("anvil.attach", json!({ "url": url })).unwrap();
        assert_eq!(attach()["attached"]["test"], true, "{client}");
        let q = question(&s, "rpc.call", send(json!({})));
        assert_eq!(q["rememberable"], true);
        s.call("rpc.call", send(json!({ "confirmed": q["attachment"], "remember": true }))).unwrap();
        s.call("rpc.call", send(json!({}))).unwrap();
        assert_eq!(seen.lock().unwrap().len(), 2);
        // Somewhere else is not this node.
        let (other, _) = fake(client);
        let elsewhere = question(&s, "tool.run", json!({ "tool": "cast", "args": ["send", "0x1", "-r", other] }));
        assert_eq!(elsewhere["rememberable"], false);
        // A script chooses chains of its own.
        let script = question(&s, "tool.run", json!({ "tool": "forge", "args": ["script", "S", "--broadcast"] }));
        assert_eq!(script["rememberable"], false);

        attach();
        question(&s, "rpc.call", send(json!({})));
        s.call("anvil.stop", Value::Null).unwrap();
        attach();
        question(&s, "rpc.call", send(json!({})));
    }
    // One that does not say what it is, is none.
    let (url, _) = fake("");
    let (_dir, s) = studio();
    assert_eq!(s.call("anvil.attach", json!({ "url": url })).unwrap()["attached"]["test"], false);
}

#[test]
fn a_view_cannot_confirm_anything() {
    let (url, seen) = fake("Geth/v1.16.0");
    let (dir, s) = studio();
    let plugin = dir.path().join("data/plugins/v");
    std::fs::create_dir_all(&plugin).unwrap();
    std::fs::write(plugin.join("plugin.json"), r#"{ "name": "V", "views": [{ "id": "a", "title": "A", "file": "a.html" }] }"#)
        .unwrap();
    std::fs::write(plugin.join("a.html"), "<p>").unwrap();
    let list = s.call("plugins.list", Value::Null).unwrap();
    s.call("plugins.enable", json!({ "id": "v", "hash": list[0]["hash"] })).unwrap();
    s.call("anvil.attach", json!({ "url": url })).unwrap();
    let id = question(&s, "rpc.call", send(json!({})))["attachment"].clone();
    let mut p = send(json!({ "id": "v", "confirmed": id }));
    let e = s.call("plugins.rpc", p.clone()).unwrap_err().to_json();
    assert_eq!(e["kind"], "bad_request", "{e}");
    p["params"] = json!([{ "confirmed": id }]);
    s.call("plugins.rpc", p).unwrap_err();
    assert!(seen.lock().unwrap().is_empty());
}

#[test]
fn the_apps_own_nodes_are_never_asked_about() {
    let (_dir, s) = studio();
    let upstream = s.call("networks.start", json!({ "chainId": 1 })).unwrap();
    // A fork of a chain with id 1, with that id.
    let status = s.call("anvil.start", json!({ "chainId": 1, "forkUrl": upstream["url"] })).unwrap();
    assert!(status["attached"].is_null(), "{status}");
    let from = s.call("rpc.call", json!({ "method": "eth_accounts" })).unwrap()[0].clone();
    let tx = json!({ "method": TX, "params": [{ "from": from, "to": from }] });
    s.call("rpc.call", tx.clone()).unwrap();
    let args = ["send", from.as_str().unwrap(), "--from", from.as_str().unwrap(), "--unlocked"];
    let mut to_node = args.to_vec();
    to_node.extend(["--rpc-url", status["url"].as_str().unwrap()]);
    let ran = s.call("tool.run", json!({ "tool": "cast", "args": to_node })).unwrap();
    assert_eq!(ran["code"], 0, "{ran}");
    s.call("networks.rpc", json!({ "id": upstream["id"], "method": TX, "params": [{ "from": from, "to": from }] })).unwrap();

    // Attached elsewhere, the app's extra chain stays its own.
    let (url, _) = fake("Geth/v1.16.0");
    s.call("anvil.attach", json!({ "url": url })).unwrap();
    let mut to_extra = args.to_vec();
    to_extra.extend(["--rpc-url", upstream["url"].as_str().unwrap()]);
    let ran = s.call("tool.run", json!({ "tool": "cast", "args": to_extra })).unwrap();
    assert_eq!(ran["code"], 0, "{ran}");
}

/// A release of Foundry knows the dates of upgrades only as they were when it was made.
#[test]
fn a_fork_runs_under_the_rules_its_chain_has_at_that_block() {
    const GLAMSTERDAM: u64 = 1_800_974_423;
    let (_up, upstream) = studio();
    let node = upstream.call("anvil.start", json!({ "chainId": 1 })).unwrap()["url"].as_str().unwrap().to_string();
    upstream.call("rpc.call", json!({ "method": "anvil_mine", "params": ["0x3"] })).unwrap();
    // As a public endpoint would show it: no word of Anvil, and blocks around the upgrade.
    let url = endpoint(move |method, params| {
        if method.starts_with("anvil_") || method == "web3_clientVersion" {
            return json!({ "error": { "code": -32601, "message": "the method does not exist" } });
        }
        let ask = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let mut a: Value = ureq::post(&node).send_json(ask).unwrap().into_json().unwrap();
        if let Some(block) = a["result"].as_object_mut().filter(|b| b.contains_key("timestamp") && b.contains_key("number")) {
            let number = u64::from_str_radix(&block["number"].as_str().unwrap()[2..], 16).unwrap();
            block["timestamp"] = json!(format!("{:#x}", GLAMSTERDAM - 24 + 12 * number));
        }
        let key = if a.get("error").is_some() { "error" } else { "result" };
        json!({ key: a[key] })
    });
    let (_dir, s) = studio();
    let rules = |config: Value| {
        s.call("anvil.start", config).unwrap();
        s.call("rpc.call", json!({ "method": "anvil_nodeInfo" })).unwrap()["hardFork"].as_str().unwrap().to_string()
    };
    assert_ne!(rules(json!({ "forkUrl": url, "forkBlock": 1 })), "Amsterdam", "the block before the upgrade");
    assert_eq!(rules(json!({ "forkUrl": url, "forkBlock": 2 })), "Amsterdam", "the first block of the upgrade");
    assert_eq!(rules(json!({ "forkUrl": url })), "Amsterdam", "the newest block");
    assert_eq!(rules(json!({ "forkUrl": url, "hardfork": "cancun" })), "Cancun", "what was chosen stays");

    // Tests go by the project, whatever they fork, so that is only said.
    let said = |of: Value| {
        let mut p = json!({ "forkUrl": url });
        p.as_object_mut().unwrap().extend(of.as_object().unwrap().clone());
        s.call("fork.rules", p).unwrap()
    };
    assert_eq!(said(json!({ "evmVersion": "osaka" })), json!({ "chain": "amsterdam", "run": "osaka" }));
    for same in [json!({ "evmVersion": "osaka", "hardfork": "amsterdam" }), json!({ "evmVersion": "osaka", "forkBlock": 1 })] {
        assert_eq!(said(same.clone()), Value::Null, "{same}");
    }
    // Another Anvil says itself what it runs. Of rules the app has no word for, such as Optimism's, nothing is said.
    for (chain, run) in [(31338, json!("london")), (10, Value::Null)] {
        let other = upstream.call("networks.start", json!({ "chainId": chain })).unwrap();
        assert_eq!(
            s.call("fork.rules", json!({ "forkUrl": other["url"], "evmVersion": "london" })).unwrap()["run"],
            run,
            "{chain}"
        );
    }
    assert_eq!(s.call("fork.rules", json!({ "evmVersion": "london" })).unwrap(), Value::Null);
}

/// "Do not ask again" was said about one node, not about whatever answers at its address later.
#[test]
fn a_permission_does_not_pass_to_another_node() {
    let client = Arc::new(Mutex::new("anvil/v1.10.1"));
    let (url, seen) = changing(client.clone());
    let (_dir, s) = studio();
    s.call("anvil.attach", json!({ "url": url })).unwrap();
    let id = question(&s, "rpc.call", send(json!({})))["attachment"].clone();
    s.call("rpc.call", send(json!({ "confirmed": id, "remember": true }))).unwrap();
    s.call("rpc.call", send(json!({}))).unwrap();
    assert_eq!(seen.lock().unwrap().len(), 2);

    *client.lock().unwrap() = "Geth/v1.16.0";
    let q = question(&s, "rpc.call", send(json!({})));
    assert_eq!((&q["client"], &q["test"], &q["rememberable"]), (&json!("Geth/v1.16.0"), &json!(false), &json!(false)), "{q}");
    assert_eq!(s.call("anvil.status", json!({})).unwrap()["attached"]["client"], "Geth/v1.16.0");
    // Nor does the answer that was given for the first.
    question(&s, "rpc.call", send(json!({ "confirmed": id })));
    question(&s, "tool.run", json!({ "tool": "cast", "args": ["send", "0x1"], "confirmed": id }));
    assert_eq!(seen.lock().unwrap().len(), 2);
}

/// Behind one address there may be several nodes of a provider, and not every question is answered.
#[test]
fn an_answer_holds_when_the_client_name_does_not() {
    let client = Arc::new(Mutex::new("Geth/v1.16.0"));
    let (url, seen) = changing(client.clone());
    let (_dir, s) = studio();
    s.call("anvil.attach", json!({ "url": url })).unwrap();
    for name in ["erigon/3.0", "", "Geth/v1.16.1"] {
        let id = question(&s, "rpc.call", send(json!({})))["attachment"].clone();
        *client.lock().unwrap() = name;
        s.call("rpc.call", send(json!({ "confirmed": id }))).unwrap();
    }
    assert_eq!(seen.lock().unwrap().len(), 3);

    // A permission not to ask is for a test node, and one that does not say what it is may not be one.
    *client.lock().unwrap() = "anvil/v1.10.1";
    s.call("anvil.attach", json!({ "url": url })).unwrap();
    let id = question(&s, "rpc.call", send(json!({})))["attachment"].clone();
    s.call("rpc.call", send(json!({ "confirmed": id, "remember": true }))).unwrap();
    s.call("rpc.call", send(json!({}))).unwrap();
    *client.lock().unwrap() = "";
    let q = question(&s, "rpc.call", send(json!({})));
    assert_eq!((&q["test"], &q["rememberable"]), (&json!(false), &json!(false)), "{q}");
}
