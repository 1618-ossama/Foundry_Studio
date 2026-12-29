//! A private Bitcoin chain. Runs the user's own Bitcoin Core in regtest mode, with its data in this
//! app's folder and no connection to any other node, and prepares a few wallets to work with.

use crate::anvil::terminate;
use crate::process::{command, first_line, spawn_tied};
use crate::{Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::net::TcpListener;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Whose wallets there are. The miner gets the first coins; the others get theirs from the miner.
const PEOPLE: [&str; 3] = ["Alice", "Bob", "Miner"];
/// What the page may ask the node for. Left out is whatever writes files, stops the node or lets it talk to
/// others.
const METHODS: [&str; 62] = [
    "analyzepsbt",
    "combinepsbt",
    "combinerawtransaction",
    "converttopsbt",
    "createmultisig",
    "createpsbt",
    "createrawtransaction",
    "decodepsbt",
    "decoderawtransaction",
    "decodescript",
    "deriveaddresses",
    "descriptorprocesspsbt",
    "estimaterawfee",
    "estimatesmartfee",
    "finalizepsbt",
    "generateblock",
    "generatetoaddress",
    "generatetodescriptor",
    "getaddressinfo",
    "getbalance",
    "getbalances",
    "getbestblockhash",
    "getblock",
    "getblockchaininfo",
    "getblockcount",
    "getblockhash",
    "getblockheader",
    "getblockstats",
    "getblocktemplate",
    "getchaintips",
    "getdeploymentinfo",
    "getdescriptorinfo",
    "getdifficulty",
    "getmempoolancestors",
    "getmempooldescendants",
    "getmempoolentry",
    "getmempoolinfo",
    "getmininginfo",
    "getnewaddress",
    "getrawchangeaddress",
    "getrawmempool",
    "getrawtransaction",
    "gettransaction",
    "gettxout",
    "gettxoutproof",
    "gettxoutsetinfo",
    "gettxspendingprevout",
    "help",
    "importdescriptors",
    "invalidateblock",
    "listtransactions",
    "listunspent",
    "reconsiderblock",
    "sendrawtransaction",
    "sendtoaddress",
    "setmocktime",
    "signmessagewithprivkey",
    "signrawtransactionwithkey",
    "signrawtransactionwithwallet",
    "testmempoolaccept",
    "validateaddress",
    "verifymessage",
];

const HELD: &str = "Another Bitcoin node is using the app's chain folder: end that bitcoind process, then start again.";

#[derive(Default)]
pub struct Bitcoin {
    child: Option<Child>,
    /// Address and `user:password` of its RPC server, once it answers.
    at: Option<(String, String)>,
    /// Locked while this app runs the node. The system lets go of it when the app ends, however it ends.
    _lock: Option<File>,
}

#[derive(Deserialize)]
pub struct Start {
    /// Throws the old chain away first.
    #[serde(default)]
    fresh: bool,
}

#[derive(Deserialize)]
pub struct Call {
    method: String,
    #[serde(default)]
    params: Value,
    wallet: Option<String>,
}

fn request(at: &(String, String), wallet: Option<&str>, method: &str, params: Value, timeout: Duration) -> Result<Value> {
    use base64::Engine;
    let (url, login) = at;
    let url = wallet.map_or(url.clone(), |w| format!("{url}/wallet/{w}"));
    let fail = |code: i64, message: String| StudioError::Rpc { code, message, data: Value::Null };
    let params = if params.is_null() { json!([]) } else { params };
    let sent = ureq::post(&url)
        .timeout(timeout)
        .set("Authorization", &format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(login)))
        .send_json(json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }));
    let answer = match sent {
        // Bitcoin Core sends its reason with an HTTP error for some failures.
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(e) => return Err(fail(0, format!("Bitcoin Core does not answer: {e}"))),
    };
    let status = answer.status();
    let mut bytes = vec![];
    answer.into_reader().take(64 << 20).read_to_end(&mut bytes)?;
    let mut body: Value =
        serde_json::from_slice(&bytes).map_err(|_| fail(0, format!("Bitcoin Core answered with HTTP {status}")))?;
    match body.get("error").filter(|e| !e.is_null()) {
        Some(e) => Err(fail(e["code"].as_i64().unwrap_or(0), e["message"].as_str().unwrap_or("Unknown error").to_string())),
        None => Ok(body["result"].take()),
    }
}

impl Studio {
    fn bitcoin_dir(&self) -> PathBuf {
        self.cfg.data_dir.join("bitcoin")
    }

    fn bitcoind(&self) -> Option<PathBuf> {
        // Releases are archives with a `bin` folder; either may be the one chosen in Settings.
        let own = self.setting("bitcoinDir").as_str().filter(|s| !s.is_empty()).map(PathBuf::from);
        let own = own.into_iter().flat_map(|d| [d.join("bitcoind"), d.join("bin/bitcoind")]).find(|p| p.is_file());
        own.or_else(|| self.find_helper("bitcoind"))
    }

    pub(crate) fn bitcoin_status(&self) -> Value {
        let path = self.bitcoind();
        let version = path.as_ref().and_then(|p| {
            let line = first_line(p, &["--version"])?;
            Some(line.split("version").last().unwrap_or(&line).trim().trim_end_matches("bitcoind").trim().to_string())
        });
        let running = {
            let mut b = self.bitcoin.lock().unwrap();
            if b.at.is_some() && b.child.as_mut().is_none_or(|c| !matches!(c.try_wait(), Ok(None))) {
                *b = Bitcoin::default();
            }
            b.at.is_some()
        };
        json!({ "path": path, "version": version, "running": running, "people": PEOPLE, "kept": self.bitcoin_dir().join("regtest/blocks").is_dir() })
    }

    pub(crate) fn bitcoin_start(self: &Arc<Self>, p: Start) -> Result<Value> {
        let bin = self.bitcoind().ok_or_else(|| {
            StudioError::BadRequest("Bitcoin Core was not found. Install it, or choose its folder in Bitcoin chain.".into())
        })?;
        self.bitcoin_stop()?;
        let lock = self.lock_bitcoin()?;
        let dir = self.bitcoin_dir();
        end_left_over(&dir)?;
        if p.fresh && dir.exists() {
            std::fs::remove_dir_all(&dir)?;
        }
        std::fs::create_dir_all(&dir)?;
        let port = TcpListener::bind("127.0.0.1:0")?.local_addr()?.port();
        let cookie = dir.join("rpc-login");
        let _ = std::fs::remove_file(&cookie);
        let mut cmd = command(&bin);
        cmd.args(["-regtest", "-server", "-daemon=0", "-printtoconsole=1", "-txindex=1", "-fallbackfee=0.00002"])
            // Alone: nobody can connect to it, and it looks for nobody.
            .args(["-listen=0", "-connect=0", "-dnsseed=0", "-fixedseeds=0", "-natpmp=0", "-networkactive=0"])
            .args(["-rpcbind=127.0.0.1", "-rpcallowip=127.0.0.1", "-dbcache=32"])
            .arg(format!("-rpcport={port}"))
            .arg(format!("-rpccookiefile={}", cookie.display()))
            .arg(format!("-datadir={}", dir.display()))
            // Settings the user has for a real node have no business here.
            .arg("-noconf")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = spawn_tied(cmd)?;
        let tail = Arc::new(Mutex::new(Vec::<String>::new()));
        for r in [Box::new(child.stdout.take().unwrap()) as Box<dyn Read + Send>, Box::new(child.stderr.take().unwrap())] {
            let tail = tail.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(r).lines().map_while(|l| l.ok()) {
                    let mut t = tail.lock().unwrap();
                    if t.len() == 200 {
                        t.remove(0);
                    }
                    t.push(line);
                }
            });
        }
        let pid = child.id();
        // Registered at once, so that a stop or quitting ends it even while it starts.
        self.end_bitcoin(Bitcoin { child: Some(child), at: None, _lock: Some(lock) })?;
        let fail = |message: &str| {
            let detail = tail.lock().unwrap().join("\n");
            let message = if detail.contains("Cannot obtain a lock") { HELD } else { message };
            StudioError::Tool { message: message.into(), detail }
        };
        let at = match self.bitcoin_ready(pid, port, &cookie, &fail) {
            Ok(at) => at,
            Err(e) => {
                self.bitcoin_stop()?;
                return Err(e);
            }
        };
        if let Err(e) = prepare(&at) {
            self.bitcoin_stop()?;
            return Err(e);
        }
        let mut b = self.bitcoin.lock().unwrap();
        if b.child.as_ref().is_none_or(|c| c.id() != pid) {
            return Err(StudioError::Cancelled);
        }
        b.at = Some(at);
        drop(b);
        Ok(self.bitcoin_status())
    }

    /// Only one running app at a time has the chain: a second one must not take it from under the first.
    fn lock_bitcoin(&self) -> Result<File> {
        let file = File::options().create(true).append(true).open(self.cfg.data_dir.join("bitcoin.lock"))?;
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            return Ok(file);
        }
        Err(StudioError::BadRequest("Another window of the app runs the Bitcoin chain. Stop it there first.".into()))
    }

    fn bitcoin_ready(&self, pid: u32, port: u16, cookie: &Path, fail: &dyn Fn(&str) -> StudioError) -> Result<(String, String)> {
        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline {
            let ended = match self.bitcoin.lock().unwrap().child.as_mut().filter(|c| c.id() == pid) {
                None => return Err(StudioError::Cancelled),
                Some(c) => c.try_wait()?.is_some(),
            };
            if ended {
                std::thread::sleep(Duration::from_millis(50)); // for the last lines
                return Err(fail("Bitcoin Core ended while it was starting"));
            }
            // The login is written by our own process, so whoever accepts it is that process.
            if let Ok(login) = std::fs::read_to_string(cookie) {
                let at = (format!("http://127.0.0.1:{port}"), login.trim().to_string());
                if request(&at, None, "getblockcount", Value::Null, Duration::from_secs(2)).is_ok() {
                    return Ok(at);
                }
            }
            std::thread::sleep(Duration::from_millis(80));
        }
        Err(fail("Bitcoin Core did not become ready in time"))
    }

    /// Puts `new` in place and ends what was there.
    fn end_bitcoin(&self, new: Bitcoin) -> Result<()> {
        let old = std::mem::replace(&mut *self.bitcoin.lock().unwrap(), new);
        if let Some(at) = &old.at {
            // It then writes out its state, which being killed would lose.
            let _ = request(at, None, "stop", Value::Null, Duration::from_secs(3));
        }
        let Some(mut child) = old.child else { return Ok(()) };
        let deadline = Instant::now() + Duration::from_secs(if old.at.is_some() { 8 } else { 0 });
        while Instant::now() < deadline {
            if child.try_wait()?.is_some() {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        terminate(crate::anvil::Node::starting(Some(child)))
    }

    pub(crate) fn bitcoin_stop(&self) -> Result<Value> {
        self.end_bitcoin(Bitcoin::default())?;
        Ok(self.bitcoin_status())
    }

    pub(crate) fn bitcoin_call(&self, p: Call) -> Result<Value> {
        if !METHODS.contains(&p.method.as_str()) {
            return Err(StudioError::BadRequest(format!("`{}` is not available here", p.method)));
        }
        if p.wallet.as_ref().is_some_and(|w| !PEOPLE.contains(&w.as_str())) {
            return Err(StudioError::BadRequest("There is no such wallet".into()));
        }
        let at = self.bitcoin.lock().unwrap().at.clone();
        let at = at.ok_or_else(|| StudioError::BadRequest("The Bitcoin node is not running. Start it first.".into()))?;
        request(&at, p.wallet.as_deref(), &p.method, p.params, Duration::from_secs(60))
    }
}

/// Whether a process was started by this app for the chain in `dir`: nobody else names a login file there.
fn started_by_us(cmdline: &[u8], dir: &Path) -> bool {
    let args: Vec<&[u8]> = cmdline.split(|b| *b == 0).collect();
    let has = |arg: String| args.contains(&arg.as_bytes());
    args[0].rsplit(|b| *b == b'/').next() == Some(b"bitcoind")
        && has("-regtest".into())
        && has(format!("-datadir={}", dir.display()))
        && has(format!("-rpccookiefile={}", dir.join("rpc-login").display()))
}

/// Ends the node an app that was killed left behind, which would keep the folder to itself. The caller holds
/// the lock, so no running app owns it.
fn end_left_over(dir: &Path) -> Result<()> {
    let pid = std::fs::read_to_string(dir.join("regtest/bitcoind.pid")).ok().and_then(|p| p.trim().parse::<i32>().ok());
    let Some(pid) = pid.filter(|p| *p > 1) else { return Ok(()) };
    // A handle to the process itself: its number cannot pass to another one between the look and the signal.
    let handle = unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0) };
    if handle < 0 {
        return Ok(());
    }
    let handle = unsafe { OwnedFd::from_raw_fd(handle as i32) };
    if !started_by_us(&std::fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default(), dir) {
        return Ok(());
    }
    // It writes out its state when asked to stop, which being killed would lose.
    for (signal, wait) in [(libc::SIGTERM, 30_000), (libc::SIGKILL, 5_000)] {
        unsafe { libc::syscall(libc::SYS_pidfd_send_signal, handle.as_raw_fd(), signal, 0, 0) };
        let mut ended = libc::pollfd { fd: handle.as_raw_fd(), events: libc::POLLIN, revents: 0 };
        if unsafe { libc::poll(&mut ended, 1, wait) } > 0 {
            return Ok(());
        }
    }
    Err(StudioError::BadRequest(format!(
        "A Bitcoin node left behind by this app does not end: end process {pid}, then start again."
    )))
}

/// Opens the wallets, and on a new chain gives everybody something to spend.
fn prepare(at: &(String, String)) -> Result<()> {
    let ask = |wallet: Option<&str>, method: &str, params: Value| request(at, wallet, method, params, Duration::from_secs(60));
    let there = ask(None, "listwalletdir", Value::Null)?;
    let there: Vec<&str> = there["wallets"].as_array().into_iter().flatten().filter_map(|w| w["name"].as_str()).collect();
    let open = ask(None, "listwallets", Value::Null)?;
    for name in PEOPLE {
        if !there.contains(&name) {
            ask(None, "createwallet", json!([name]))?;
        } else if !open.as_array().is_some_and(|o| o.iter().any(|w| w == name)) {
            ask(None, "loadwallet", json!([name]))?;
        }
    }
    if ask(None, "getblockcount", Value::Null)? != 0 {
        return Ok(());
    }
    let address = |who: &str| ask(Some(who), "getnewaddress", Value::Null);
    let miner = address("Miner")?;
    // A block reward can be spent after 100 more blocks. These make the first four spendable.
    ask(None, "generatetoaddress", json!([104, miner]))?;
    // One transaction with everybody's coins, which is also the first thing to see on the chain.
    let mut coins = serde_json::Map::new();
    for (who, amount) in [("Alice", 10), ("Alice", 5), ("Bob", 3), ("Bob", 1)] {
        coins.insert(address(who)?.as_str().unwrap_or_default().into(), json!(amount));
    }
    ask(Some("Miner"), "sendmany", json!(["", coins]))?;
    ask(None, "generatetoaddress", json!([1, miner]))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_node_this_app_started_is_taken_for_its_own() {
        let dir = Path::new("/data/bitcoin");
        let ours = "/opt/bitcoind\0-regtest\0-rpccookiefile=/data/bitcoin/rpc-login\0-datadir=/data/bitcoin\0";
        assert!(started_by_us(ours.as_bytes(), dir));
        for other in [
            "",
            "sleep\x0060\0",
            // The user's own nodes, also one that was pointed at this folder by hand.
            "bitcoind\0",
            "bitcoind\0-regtest\0-datadir=/data/bitcoin\0",
            &ours.replace("-datadir=/data/bitcoin\0", "-datadir=/data/bitcoin2\0"),
            &ours.replace("-regtest", "-testnet"),
            &ours.replace("/opt/bitcoind", "/usr/bin/vim"),
        ] {
            assert!(!started_by_us(other.as_bytes(), dir), "{other:?}");
        }
    }
}
