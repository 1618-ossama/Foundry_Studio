//! Extra local chains beside the main node, for simulations that need more than one. Each is an Anvil
//! of its own, started and waited for like the main one, and addressed by id.

use crate::anvil::{retry_port, terminate, AnvilConfig, Node, Starting};
use crate::process::kill_group;
use crate::{rpc, Result, Studio, StudioError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const MAX: usize = 6;

#[derive(Default)]
pub struct Networks {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    next: u64,
    nodes: BTreeMap<u64, Extra>,
    /// Set on shutdown: nothing may be spawned after the last chance to stop it.
    closed: bool,
}

struct Extra {
    name: String,
    chain_id: u64,
    node: Node,
}

impl Networks {
    pub(crate) fn with<R>(&self, id: u64, f: impl FnOnce(&mut Node) -> R) -> Option<R> {
        self.inner.lock().unwrap().nodes.get_mut(&id).map(|e| f(&mut e.node))
    }

    pub(crate) fn remove(&self, id: u64) -> Result<()> {
        let extra = self.inner.lock().unwrap().nodes.remove(&id);
        extra.map_or(Ok(()), |e| terminate(e.node))
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Start {
    name: Option<String>,
    chain_id: Option<u64>,
    port: Option<u16>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Stop {
    /// Absent stops every extra node.
    id: Option<u64>,
}

#[derive(Deserialize)]
pub struct NodeRpc {
    id: u64,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    id: u64,
    name: String,
    chain_id: u64,
    /// Absent while the node is still starting.
    pub(crate) url: Option<String>,
}

impl Studio {
    pub(crate) fn networks_start(self: &Arc<Self>, p: Start) -> Result<Value> {
        let (bin, _) = self.resolve_tool("anvil")?;
        let id = retry_port(p.port.is_none(), || {
            // Never 8545: that is where the main node expects to be.
            let port = match p.port {
                Some(port) => TcpListener::bind(("127.0.0.1", port))
                    .map(|_| port)
                    .map_err(|_| StudioError::BadRequest(format!("Port {port} is already in use. Pick another port.")))?,
                None => TcpListener::bind("127.0.0.1:0")?.local_addr()?.port(),
            };
            let (id, starting, cfg) = {
                // Held across the spawn, so that shutdown either sees the child or prevents it.
                let mut inner = self.networks.inner.lock().unwrap();
                if inner.closed {
                    return Err(StudioError::BadRequest("The app is closing.".into()));
                }
                if inner.nodes.len() >= MAX {
                    return Err(StudioError::BadRequest(format!("{MAX} extra chains are running. Stop one first.")));
                }
                let taken = |c: u64| inner.nodes.values().any(|e| e.chain_id == c);
                let chain_id = p.chain_id.unwrap_or_else(|| (31338..).find(|c| !taken(*c)).unwrap());
                if chain_id == 0 || taken(chain_id) {
                    return Err(StudioError::BadRequest(format!("Chain id {chain_id} is not free. Pick another one.")));
                }
                let cfg = AnvilConfig::local(p.port, chain_id);
                let mut starting = Starting::spawn(&bin, &cfg, port, self.scratch_dir())?;
                inner.next += 1;
                let id = inner.next;
                let name = p.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| format!("Chain {chain_id}"));
                let node = Node::starting(starting.child.take());
                inner.nodes.insert(id, Extra { name, chain_id, node });
                (id, starting, cfg)
            };
            if let Err(e) = self.await_ready(Some(id), starting, cfg) {
                self.networks.remove(id)?;
                return Err(e);
            }
            Ok(id)
        })?;
        self.networks_changed();
        let started = self.networks_status().into_iter().find(|n| n.id == id);
        Ok(json!(started.ok_or_else(|| StudioError::BadRequest("The chain was stopped while it was starting.".into()))?))
    }

    pub(crate) fn networks_stop(&self, p: Stop) -> Result<Value> {
        match p.id {
            Some(id) => self.networks.remove(id)?,
            None => self.stop_extras()?,
        }
        Ok(self.networks_changed())
    }

    fn stop_extras(&self) -> Result<()> {
        let mut nodes = std::mem::take(&mut self.networks.inner.lock().unwrap().nodes);
        // Ask all of them first, so that several slow ones do not add up.
        for e in nodes.values_mut() {
            if let Some(c) = e.node.child_mut() {
                kill_group(c.id() as i32, libc::SIGTERM);
            }
        }
        nodes.into_values().try_for_each(|e| terminate(e.node))
    }

    pub(crate) fn networks_shutdown(&self) {
        self.networks.inner.lock().unwrap().closed = true;
        let _ = self.stop_extras();
    }

    /// Also forgets nodes whose process has died.
    pub(crate) fn networks_status(&self) -> Vec<Info> {
        let mut inner = self.networks.inner.lock().unwrap();
        // One without a URL is still starting, and `await_ready` reports how that goes.
        inner.nodes.retain(|_, e| e.node.url().is_none() || e.node.child_mut().is_none_or(|c| matches!(c.try_wait(), Ok(None))));
        inner.nodes.iter().map(|(&id, e)| Info { id, name: e.name.clone(), chain_id: e.chain_id, url: e.node.url() }).collect()
    }

    fn networks_changed(&self) -> Value {
        let status = json!(self.networks_status());
        self.emit("networks:changed", status.clone());
        status
    }

    pub(crate) fn networks_rpc(&self, p: NodeRpc) -> Result<Value> {
        let url = self.networks.with(p.id, |n| n.url()).flatten();
        let url = url.ok_or_else(|| StudioError::BadRequest("That chain is not running. Start it again.".into()))?;
        rpc::request(&url, &p.method, p.params, Duration::from_secs(90))
    }
}
