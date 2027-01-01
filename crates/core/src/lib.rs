//! Foundry Studio backend. UI-agnostic: a single `Studio::call(method, params)` entry point plus
//! an event sink. The Tauri shell and the development HTTP bridge are both thin adapters over it.

mod analysers;
mod anvil;
mod artifacts;
mod aside;
mod attached;
mod audit;
mod bitcoin;
mod campaign;
mod challenge;
mod debug;
mod echidna;
mod error;
mod experiment;
mod forge;
mod fork;
mod fuzzers;
mod lint;
mod lsp;
mod medusa;
mod mutate;
mod networks;
mod notices;
mod plugins;
mod process;
mod project;
mod pty;
mod report;
mod results;
mod rpc;
mod script;
mod store;
mod surface;
mod symbolic;
mod syntax;
mod toolchain;
mod trust;
mod vars;
mod zone;

pub use error::{Result, StudioError};
pub use plugins::{VIEW_HEADERS, VIEW_RPC};
pub use process::scrub_appimage_env;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// Receives `(topic, payload)`; must not block.
pub type Sink = Arc<dyn Fn(&str, Value) + Send + Sync>;

pub struct Config {
    /// Settings, plugins and saved simulations.
    pub data_dir: PathBuf,
    /// Directory holding bundled forge/cast/anvil/chisel, if this build ships them.
    pub bundled_tools: Option<PathBuf>,
}

pub struct Studio {
    pub(crate) cfg: Config,
    pub(crate) sink: Sink,
    pub(crate) jobs: process::Jobs,
    pub(crate) ptys: pty::Ptys,
    pub(crate) lsp: lsp::Lsp,
    pub(crate) vars: vars::Vars,
    pub(crate) replaying: Mutex<()>,
    /// The open project's settings, as Forge last gave them.
    pub(crate) config: Mutex<Option<(PathBuf, Arc<Value>)>>,
    /// What has been read of its build.
    pub(crate) kept: Mutex<artifacts::Kept>,
    /// Of the last test run.
    pub(crate) traces: Mutex<results::Traces>,
    pub(crate) early: Mutex<Option<debug::Early>>,
    pub(crate) filled: Mutex<aside::Filled>,
    pub(crate) settings: Mutex<aside::Settings>,
    pub(crate) anvil: Mutex<anvil::Node>,
    pub(crate) networks: networks::Networks,
    pub(crate) bitcoin: Mutex<bitcoin::Bitcoin>,
    /// foundryup is replacing the tools.
    pub(crate) updating: std::sync::atomic::AtomicBool,
    pub(crate) project: Mutex<Option<PathBuf>>,
    pub(crate) store_lock: Mutex<()>,
}

pub(crate) fn args<T: DeserializeOwned>(v: Value) -> Result<T> {
    let v = if v.is_null() { json!({}) } else { v };
    serde_json::from_value(v).map_err(|e| StudioError::BadRequest(e.to_string()))
}

fn out<T: Serialize>(v: T) -> Result<Value> {
    Ok(serde_json::to_value(v)?)
}

impl Studio {
    pub fn new(cfg: Config, sink: Sink) -> Result<Arc<Self>> {
        std::fs::create_dir_all(cfg.data_dir.join("plugins"))?;
        // Best effort: it may be somebody else's on purpose.
        let _ = std::fs::set_permissions(&cfg.data_dir, std::fs::Permissions::from_mode(0o700));
        let studio = Arc::new(Self {
            cfg,
            sink,
            jobs: Default::default(),
            ptys: Default::default(),
            lsp: Default::default(),
            vars: Default::default(),
            replaying: Default::default(),
            config: Default::default(),
            kept: Default::default(),
            traces: Default::default(),
            early: Default::default(),
            filled: Default::default(),
            settings: Default::default(),
            anvil: Default::default(),
            networks: Default::default(),
            bitcoin: Default::default(),
            updating: Default::default(),
            project: Mutex::new(None),
            store_lock: Mutex::new(()),
        });
        anvil::spawn_head_poller(&studio);
        Ok(studio)
    }

    pub(crate) fn emit(&self, topic: &str, payload: Value) {
        (self.sink)(topic, payload)
    }

    /// Dispatches one request. Blocking: callers run it off the UI thread.
    pub fn call(self: &Arc<Self>, method: &str, p: Value) -> Result<Value> {
        let _held;
        if trust::runs_project(method, &p) {
            // What is judged here is what runs, also if another project is opened before it is over.
            _held = self.open_root().ok().map(project::hold);
            self.require_trust()?;
        }
        match method {
            "toolchain.status" => out(self.toolchain_status()),
            "toolchain.update" => self.toolchain_update(),

            "store.get" => self.store_get(args(p)?),
            "store.set" => self.store_set(args(p)?),

            "project.samples" => out(project::samples()),
            "project.create" => self.project_create(args(p)?),
            "project.open" => self.project_open(args(p)?),
            "project.powers" => self.trust_status(),
            "project.trust" => self.trust_project(args(p)?),
            "project.close" => self.project_close(),
            "project.tree" => self.project_tree(),
            "project.read" => self.project_read(args(p)?),
            "project.write" => self.project_write(args(p)?),
            "project.mkdir" => self.project_mkdir(args(p)?),
            "project.rename" => self.project_rename(args(p)?),
            "project.delete" => self.project_delete(args(p)?),
            "project.search" => self.project_search(args(p)?),

            "forge.build" => self.forge_build(args(p)?),
            "forge.test" => self.forge_test(args(p)?),
            "forge.traces" => self.forge_traces(args(p)?),
            "forge.gas" => self.forge_gas(args(p)?),
            "forge.coverage" => self.forge_coverage(args(p)?),
            "forge.lint" => self.forge_lint(),
            "forge.mutate" => self.forge_mutate(args(p)?),
            "forge.symbolic" => self.forge_symbolic(args(p)?),
            "symbolic.solvers" => Ok(self.symbolic_solvers()),
            "script.run" => script::run(args(p)?),
            "forge.debug" => self.forge_debug(p),
            "vars.start" => self.vars_start(args(p)?),
            "vars.at" => self.vars_at(args(p)?),
            "vars.stop" => self.vars_stop(args(p)?),
            "campaign.corpus" => self.campaign_corpus(args(p)?),
            "campaign.run" => self.campaign_run(args(p)?),
            "campaign.replay" => self.campaign_replay(args(p)?),
            "campaign.tmin" => self.campaign_tmin(args(p)?),
            "campaign.cmin" => self.campaign_cmin(args(p)?),
            "campaign.clear" => self.campaign_clear(args(p)?),
            "campaign.forget" => self.campaign_forget(args(p)?),
            "fuzzers.status" => Ok(self.fuzzers_status()),
            "fuzzers.run" => self.fuzzers_run(args(p)?),
            "analysers.status" => out(self.analysers_status()),
            "analysers.run" => self.analysers_run(args(p)?),
            "contracts.list" => self.contracts_list(args(p)?),
            "contracts.graph" => self.contracts_graph(args(p)?),
            "challenge.list" => out(challenge::list()),
            "challenge.open" => self.challenge_open(args(p)?),
            "challenge.reset" => self.challenge_reset(args(p)?),
            "challenge.check" => self.challenge_check(args(p)?),
            "challenge.solution" => challenge::solution(args(p)?),
            "audit.surface" => self.audit_surface(),
            "audit.sources" => self.audit_sources(),
            "audit.texts" => self.audit_texts(args(p)?),
            "audit.kept" => self.audit_kept(),
            "audit.commit" => self.audit_commit(),
            "audit.save" => self.audit_save(args(p)?),
            "report.save" => self.report_save(args(p)?),
            "report.clean" => self.report_clean(args(p)?),

            "tool.run" => self.tool_run(args(p)?),
            "job.cancel" => self.job_cancel(args(p)?),

            "anvil.start" => self.anvil_start(args(p)?),
            "anvil.attach" => self.anvil_attach(args(p)?),
            "anvil.stop" => self.anvil_stop(),
            "fork.rules" => self.fork_rules(args(p)?),
            "anvil.status" => out(self.anvil_status()),
            "rpc.call" => self.rpc_call(args(p)?),
            "trace.end" => self.trace_end(args(p)?),

            "bitcoin.status" => Ok(self.bitcoin_status()),
            "bitcoin.start" => self.bitcoin_start(args(p)?),
            "bitcoin.stop" => self.bitcoin_stop(),
            "bitcoin.call" => self.bitcoin_call(args(p)?),

            "networks.start" => self.networks_start(args(p)?),
            "networks.stop" => self.networks_stop(args(p)?),
            "networks.status" => out(self.networks_status()),
            "networks.rpc" => self.networks_rpc(args(p)?),
            "experiment.export" => self.experiment_export(args(p)?),
            "experiment.inspect" => self.experiment_inspect(args(p)?),
            "experiment.load" => self.experiment_load(args(p)?),

            "pty.open" => self.pty_open(args(p)?),
            "pty.write" => self.pty_write(args(p)?),
            "pty.resize" => self.pty_resize(args(p)?),
            "pty.close" => self.pty_close(args(p)?),

            "lsp.start" => self.lsp_start(args(p)?),
            "lsp.send" => self.lsp_send(args(p)?),
            "lsp.stop" => self.lsp_stop(args(p)?),

            "plugins.list" => out(self.plugins_list()),
            "plugins.enable" => self.plugins_enable(args(p)?),
            "plugins.disable" => self.plugins_disable(args(p)?),
            "plugins.rpc" => self.plugins_rpc(args(p)?),
            "app.notices" => notices::read(std::env::var_os("APPDIR").as_deref().map(std::path::Path::new)),
            "app.zone" => out(zone::zone()),
            "app.projects" => out(toolchain::projects_dir()),
            _ => Err(StudioError::BadRequest(format!("unknown method `{method}`"))),
        }
    }

    /// Stops every child process. Call before exit.
    pub fn shutdown(&self) {
        let _ = self.anvil_stop();
        self.networks_shutdown();
        let _ = self.bitcoin_stop();
        self.jobs.kill_all();
        self.ptys.kill_all();
        self.lsp.stop();
        self.forget_project();
    }

    /// What belongs to the project that was open. Another may have the same names.
    pub(crate) fn forget_project(&self) {
        self.vars.stop();
        self.forget_aside();
        *self.kept.lock().unwrap() = Default::default();
        *self.config.lock().unwrap() = None;
        *self.traces.lock().unwrap() = Default::default();
        *self.early.lock().unwrap() = None;
    }
}

impl Drop for Studio {
    fn drop(&mut self) {
        self.shutdown();
    }
}
