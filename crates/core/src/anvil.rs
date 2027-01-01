//! Local node lifecycle and a head poller that turns chain progress into `chain:head` events.

use crate::attached::Attached;
use crate::debug::TempDir;
use crate::process::{command, kill_group, spawn_tied, strip_ansi};
use crate::{fork, rpc, Result, Studio, StudioError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::Path;
use std::process::{Child, ChildStderr, ChildStdout, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What the fork is called in the settings Anvil is given.
const ENDPOINT: &str = "studio";

#[derive(Default)]
pub struct Node {
    child: Option<Child>,
    url: Option<String>,
    config: Option<AnvilConfig>,
    /// Set for a node the app did not start.
    pub(crate) attached: Option<Attached>,
}

impl Node {
    pub(crate) fn starting(child: Option<Child>) -> Self {
        Self { child, ..Default::default() }
    }

    pub(crate) fn child_mut(&mut self) -> Option<&mut Child> {
        self.child.as_mut()
    }

    pub fn url(&self) -> Option<String> {
        self.url.clone()
    }
}

#[derive(Deserialize, Serialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AnvilConfig {
    port: Option<u16>,
    chain_id: Option<u64>,
    accounts: Option<u32>,
    balance: Option<u64>,
    /// Seconds between blocks; absent means mine on every transaction.
    block_time: Option<f64>,
    gas_limit: Option<u64>,
    base_fee: Option<u64>,
    hardfork: Option<String>,
    fork_url: Option<String>,
    fork_block: Option<u64>,
    mnemonic: Option<String>,
    /// State to start from. Set only by loading an experiment, never by the page.
    #[serde(skip)]
    load_state: Option<std::path::PathBuf>,
}

impl AnvilConfig {
    /// Defaults for everything but where it listens and which chain it is.
    pub(crate) fn local(port: Option<u16>, chain_id: u64) -> Self {
        Self { port, chain_id: Some(chain_id), ..Default::default() }
    }

    fn args(&self, port: u16) -> Vec<String> {
        // Before Anvil 1.11, only steps-tracing makes debug_traceTransaction return opcode-level structLogs. Later
        // ones replay without it, in the same memory, so it stays. From 1.11 on, only -v logs the requests.
        let mut a: Vec<String> = ["-v", "--host", "127.0.0.1", "--steps-tracing", "--port"].map(String::from).to_vec();
        a.push(port.to_string());
        let mut opt = |flag: &str, v: Option<String>| {
            if let Some(v) = v.filter(|v| !v.is_empty()) {
                a.push(format!("{flag}={v}"));
            }
        };
        opt("--chain-id", self.chain_id.map(|v| v.to_string()));
        opt("--accounts", self.accounts.map(|v| v.to_string()));
        opt("--balance", self.balance.map(|v| v.to_string()));
        opt("--block-time", self.block_time.map(|v| v.to_string()));
        opt("--gas-limit", self.gas_limit.map(|v| v.to_string()));
        opt("--block-base-fee-per-gas", self.base_fee.map(|v| v.to_string()));
        opt("--hardfork", self.hardfork.clone());
        opt("--fork-url", self.fork_url.as_ref().filter(|u| !u.is_empty()).map(|_| ENDPOINT.into()));
        if self.fork_url.as_ref().is_some_and(|u| !u.is_empty()) {
            opt("--fork-block-number", self.fork_block.map(|v| v.to_string()));
        }
        opt("--mnemonic", self.mnemonic.clone());
        opt("--load-state", self.load_state.as_ref().map(|p| p.display().to_string()));
        a
    }

    pub(crate) fn replay(
        chain_id: u64,
        hardfork: Option<String>,
        gas_limit: Option<u64>,
        fork_url: Option<String>,
        fork_block: Option<u64>,
        state: std::path::PathBuf,
    ) -> Self {
        let chain_id = Some(chain_id);
        Self { chain_id, hardfork, gas_limit, fork_url, fork_block, load_state: Some(state), ..Self::default() }
    }
}

#[derive(Deserialize)]
pub struct Attach {
    url: String,
}

#[derive(Serialize)]
pub struct Status {
    running: bool,
    managed: bool,
    url: Option<String>,
    config: Option<AnvilConfig>,
    attached: Option<Attached>,
}

impl Status {
    pub(crate) fn managed(&self) -> bool {
        self.managed
    }
}

/// Ends our own process; an attached node has none and is left alone.
pub(crate) fn terminate(node: Node) -> Result<()> {
    let Some(mut c) = node.child else { return Ok(()) };
    kill_group(c.id() as i32, libc::SIGTERM);
    let deadline = Instant::now() + Duration::from_secs(2);
    while c.try_wait()?.is_none() {
        if Instant::now() > deadline {
            kill_group(c.id() as i32, libc::SIGKILL);
            c.wait()?;
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Ok(())
}

fn free_port(wanted: Option<u16>) -> Result<u16> {
    match wanted {
        Some(p) => TcpListener::bind(("127.0.0.1", p)).map(|_| p).map_err(|_| {
            StudioError::BadRequest(format!(
                "Port {p} is already in use. Pick another port, or attach to the node running there."
            ))
        }),
        None => TcpListener::bind("127.0.0.1:8545")
            .or_else(|_| TcpListener::bind("127.0.0.1:0"))
            .and_then(|l| l.local_addr())
            .map(|a| a.port())
            .map_err(Into::into),
    }
}

impl Studio {
    /// Values of the running node that must never be written into a file meant for others.
    pub(crate) fn node_secrets(&self) -> Vec<String> {
        let config = self.anvil.lock().unwrap().config.clone().unwrap_or_default();
        [config.fork_url, config.mnemonic].into_iter().flatten().collect()
    }

    pub(crate) fn anvil_start(self: &Arc<Self>, cfg: AnvilConfig) -> Result<Value> {
        retry_port(cfg.port.is_none(), || self.try_start(cfg.clone()))
    }

    fn try_start(self: &Arc<Self>, cfg: AnvilConfig) -> Result<Value> {
        if let Some(u) = cfg.fork_url.as_ref().filter(|u| !u.is_empty()) {
            check_url(u)?;
        }
        let (bin, _) = self.resolve_tool("anvil")?;
        self.anvil_stop()?;
        let port = free_port(cfg.port)?;
        // Asked while Anvil starts. It knows the dates of upgrades only as of its release.
        let rules = cfg.fork_url.clone().filter(|u| !u.is_empty() && cfg.hardfork.as_deref().unwrap_or_default().is_empty());
        let rules = rules.map(|url| std::thread::spawn(move || fork::rules_at(&url, cfg.fork_block)));
        let mut starting = Starting::spawn(&bin, &cfg, port, self.scratch_dir())?;
        // Registered before it is ready, so that a stop, another start or quitting can end it.
        let child = starting.child.take();
        terminate(std::mem::replace(&mut *self.anvil.lock().unwrap(), Node::starting(child)))?;
        self.await_ready(None, starting, cfg.clone())?;
        if let Some(rules) = rules.and_then(|r| r.join().ok()?).filter(|r| self.runs_older(r)) {
            self.emit("anvil:log", json!({ "line": format!("— This Anvil does not know that the forked chain has the rules of {rules}. Starting again with them. —") }));
            return self.try_start(AnvilConfig { hardfork: Some(rules), ..cfg });
        }
        self.node_changed()
    }

    fn runs_older(&self, rules: &str) -> bool {
        let url = self.anvil.lock().unwrap().url();
        let info = url.and_then(|u| rpc::request(&u, "anvil_nodeInfo", Value::Null, Duration::from_secs(5)).ok());
        info.as_ref().and_then(|i| i["hardFork"].as_str()).is_some_and(|runs| fork::older(runs, rules))
    }

    /// Runs `f` on the main node (`None`) or an extra one; `None` if that one is gone.
    fn with_node<R>(&self, id: Option<u64>, f: impl FnOnce(&mut Node) -> R) -> Option<R> {
        match id {
            None => Some(f(&mut self.anvil.lock().unwrap())),
            Some(id) => self.networks.with(id, f),
        }
    }

    /// Waits until a child already registered under `id` listens, then records its URL.
    pub(crate) fn await_ready(self: &Arc<Self>, id: Option<u64>, starting: Starting, cfg: AnvilConfig) -> Result<()> {
        let forking = cfg.fork_url.as_ref().is_some_and(|u| !u.is_empty());
        let report = |e| if forking { fork::explain("Anvil", e) } else { e };
        let Starting { pid, port, stdout, stderr, _home, .. } = starting;
        let tail = Arc::new(Mutex::new(Vec::<String>::new()));
        // Only the main node's lines belong in the Node panel's log.
        self.stream_log(stdout, tail.clone(), id.is_none());
        self.stream_log(stderr, tail.clone(), id.is_none());

        let url = format!("http://127.0.0.1:{port}");
        // Longer than anvil's own 45 s for one request, so that its reason is the one reported.
        let limit = if forking {
            60
        } else if cfg.load_state.is_some() {
            45
        } else {
            15
        };
        let deadline = Instant::now() + Duration::from_secs(limit);
        let superseded = || StudioError::BadRequest("The node was stopped or restarted while it was starting.".into());
        loop {
            let exited = self
                .with_node(id, |n| {
                    let ours = n.child.as_mut().filter(|c| c.id() == pid).ok_or_else(superseded)?;
                    let status = ours.try_wait()?;
                    if status.is_some() {
                        *n = Node::default();
                    }
                    Ok::<_, StudioError>(status)
                })
                .ok_or_else(superseded)??;
            if let Some(st) = exited {
                std::thread::sleep(Duration::from_millis(50)); // let the log readers drain
                let detail = tail.lock().unwrap().join("\n");
                let line = detail.lines().rev().find(|l| l.to_lowercase().contains("error")).unwrap_or("see log").to_string();
                return Err(report(StudioError::Tool { message: format!("Anvil exited during startup ({st}): {line}"), detail }));
            }
            // Our own child must say it is listening: another node could be answering on this port.
            let listening = tail.lock().unwrap().iter().any(|l| l.starts_with("Listening on"));
            if listening && rpc::request(&url, "eth_chainId", Value::Null, Duration::from_secs(1)).is_ok() {
                return self
                    .with_node(id, |n| {
                        n.child.as_ref().filter(|c| c.id() == pid).ok_or_else(superseded)?;
                        n.url = Some(url);
                        n.config = Some(cfg);
                        Ok(())
                    })
                    .ok_or_else(superseded)?;
            }
            if Instant::now() > deadline {
                match id {
                    None => drop(self.anvil_stop()?),
                    Some(id) => self.networks.remove(id)?,
                }
                return Err(report(StudioError::Tool {
                    message: "Anvil did not become ready in time".into(),
                    detail: tail.lock().unwrap().join("\n"),
                }));
            }
            std::thread::sleep(Duration::from_millis(60));
        }
    }

    fn stream_log(self: &Arc<Self>, r: impl std::io::Read + Send + 'static, tail: Arc<Mutex<Vec<String>>>, emit: bool) {
        let weak = Arc::downgrade(self);
        std::thread::spawn(move || {
            for line in BufReader::new(r).lines().map_while(|l| l.ok()) {
                let line = strip_ansi(&line);
                // Our own polling would otherwise drown the log.
                if matches!(line.trim(), "eth_blockNumber" | "eth_getBlockByNumber" | "eth_chainId") {
                    continue;
                }
                {
                    let mut t = tail.lock().unwrap();
                    if t.len() < 5000 {
                        t.push(line.clone());
                    }
                }
                match weak.upgrade() {
                    Some(s) if emit => s.emit("anvil:log", json!({ "line": line })),
                    Some(_) => {}
                    None => break,
                }
            }
        });
    }

    pub(crate) fn anvil_attach(&self, p: Attach) -> Result<Value> {
        check_url(&p.url)?;
        rpc::request(&p.url, "eth_chainId", Value::Null, Duration::from_secs(8))?;
        self.anvil_stop()?;
        let attached = Some(Attached::new(&p.url));
        *self.anvil.lock().unwrap() = Node { child: None, url: Some(p.url), config: None, attached };
        self.node_changed()
    }

    pub(crate) fn anvil_stop(&self) -> Result<Value> {
        let node = std::mem::take(&mut *self.anvil.lock().unwrap());
        let was_up = node.url.is_some();
        terminate(node)?;
        if was_up {
            return self.node_changed();
        }
        Ok(json!(self.anvil_status()))
    }

    pub(crate) fn node_changed(&self) -> Result<Value> {
        let status = json!(self.anvil_status());
        self.emit("anvil:status", status.clone());
        Ok(status)
    }

    pub(crate) fn anvil_status(&self) -> Status {
        let n = self.anvil.lock().unwrap();
        Status {
            running: n.url.is_some(),
            managed: n.child.is_some(),
            url: n.url.clone(),
            config: n.config.clone(),
            attached: n.attached.clone(),
        }
    }

    /// If our child died, clear state and report it once.
    fn reap_dead_node(&self) {
        let died = {
            let mut n = self.anvil.lock().unwrap();
            // While it has no URL it is still starting, and `try_start` reports how that went.
            let dead = n.url.is_some() && n.child.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(Some(_))));
            if dead {
                *n = Node::default();
            }
            dead
        };
        if died {
            self.emit("anvil:log", json!({ "line": "— Anvil exited unexpectedly —" }));
            let _ = self.node_changed();
        }
    }
}

/// A port we picked can be taken before Anvil binds it; one the user picked is theirs to fix.
pub(crate) fn retry_port<T>(ours: bool, mut start: impl FnMut() -> Result<T>) -> Result<T> {
    for _ in 0..3 {
        match start() {
            Err(StudioError::Tool { detail, .. }) if ours && detail.contains("Address already in use") => {}
            other => return other,
        }
    }
    start()
}

/// An Anvil just spawned, not yet known to be listening.
pub(crate) struct Starting {
    pub(crate) child: Option<Child>,
    pid: u32,
    port: u16,
    /// Gone once the node is ready.
    _home: TempDir,
    stdout: ChildStdout,
    stderr: ChildStderr,
}

impl Starting {
    /// Runs in a folder of its own, `home`, so that no project's settings reach the node. The address of a
    /// fork often holds a key, and arguments can be read by everybody, so Anvil gets it from a file there.
    pub(crate) fn spawn(bin: &Path, cfg: &AnvilConfig, port: u16, home: TempDir) -> Result<Self> {
        std::fs::create_dir_all(&home.0)?;
        let mut settings = "[profile.default]\n".to_string();
        if let Some(url) = cfg.fork_url.as_ref().filter(|u| !u.is_empty()) {
            // A JSON string is a TOML string.
            settings += &format!("[rpc_endpoints]\n{ENDPOINT} = {}\n", json!(url));
        }
        std::fs::write(home.0.join("foundry.toml"), settings)?;
        let mut cmd = command(bin);
        cmd.args(cfg.args(port)).current_dir(&home.0).env("NO_COLOR", "1").stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = spawn_tied(cmd)?;
        let (stdout, stderr) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
        Ok(Self { pid: child.id(), child: Some(child), port, stdout, stderr, _home: home })
    }
}

pub fn check_url(url: &str) -> Result<()> {
    if ["http://", "https://"].iter().any(|s| url.starts_with(s)) && !url.contains(char::is_whitespace) {
        return Ok(());
    }
    Err(StudioError::BadRequest("RPC URL must start with http:// or https://".into()))
}

pub fn spawn_head_poller(studio: &Arc<Studio>) {
    let weak = Arc::downgrade(studio);
    std::thread::spawn(move || {
        let mut last = Value::Null;
        loop {
            let Some(s) = weak.upgrade() else { break };
            s.reap_dead_node();
            let (url, managed) = {
                let n = s.anvil.lock().unwrap();
                (n.url(), n.child.is_some())
            };
            if let Some(url) = &url {
                let head = rpc::request(url, "eth_getBlockByNumber", json!(["latest", false]), Duration::from_secs(5));
                if let Ok(b) = head {
                    // Hash, not number: reorgs and snapshots change history at equal height.
                    let id = json!([url, b["hash"]]);
                    if id != last {
                        last = id;
                        s.emit("chain:head", json!({ "number": b["number"], "hash": b["hash"], "timestamp": b["timestamp"] }));
                    }
                }
            } else {
                last = Value::Null;
            }
            drop(s);
            // Go easy on remote endpoints.
            std::thread::sleep(Duration::from_millis(if managed || url.is_none() { 400 } else { 4000 }));
        }
    });
}
