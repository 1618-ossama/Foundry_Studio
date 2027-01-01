//! Fuzzers that are not part of Foundry: Medusa and Echidna. They are used only if the user installed
//! them, with `crytic-compile`, through which both read a project. What they share is here; how each is
//! started and read is in `medusa.rs` and `echidna.rs`.
//!
//! They never compile, and never write into the project except for a corpus that was asked for. Forge
//! builds into a scratch folder first, so the rules for untrusted projects and for folders that Forge
//! empties stay in our hands.

use crate::debug::TempDir;
use crate::process::{first_line, path_with};
use crate::{Result, Studio, StudioError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Medusa,
    Echidna,
}

/// What counts as a failure.
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// Functions named `property_…` or `echidna_…` that return a bool, which must stay true.
    Property,
    /// `assert` in any function.
    Assertion,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub(crate) tool: Tool,
    /// The contract that is deployed and called, by name, and the file it is in.
    pub(crate) contract: String,
    pub(crate) source: String,
    pub(crate) mode: Mode,
    pub(crate) seconds: u32,
    pub(crate) workers: u32,
    /// The most calls in one sequence.
    pub(crate) sequence: u32,
    /// Keep inputs that reach new code in `cache/studio-fuzz/<tool>/<contract>` for the next run.
    pub(crate) corpus: bool,
}

/// A finished run, whichever tool it was.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Fuzzed {
    /// Ended by the user before its time.
    pub(crate) stopped: bool,
    pub(crate) calls: u64,
    pub(crate) seconds: f64,
    /// Coverage points as the tool counts them. Only runs of the same tool can be compared.
    pub(crate) coverage: Option<u64>,
    /// Entries in the corpus.
    pub(crate) corpus: Option<u64>,
    pub(crate) tests: Vec<Tested>,
    /// How the calls of each function ended, if the tool says so. Without that, a rule can hold because every call
    /// reverted.
    pub(crate) functions: Option<Vec<Ended>>,
    /// Lines that ran, if the tool says so, with paths from the project.
    pub(crate) lcov: Option<String>,
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Passed,
    Failed,
    /// The tool could not judge it; `reason` says why.
    Error,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tested {
    /// With parameter types: `property_small()`, `add(uint256)`.
    pub(crate) name: String,
    pub(crate) status: Status,
    pub(crate) reason: Option<String>,
    /// The shortest sequence found that breaks it, in order. Empty if the test holds.
    pub(crate) sequence: Vec<Step>,
}

#[derive(Serialize, PartialEq, Debug)]
pub struct Ended {
    /// With parameter types, as for a test.
    pub(crate) name: String,
    pub(crate) calls: u64,
    pub(crate) reverts: u64,
    /// What most of them reverted with.
    pub(crate) reason: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    /// `add(uint256)`. Empty for a step that only lets time pass.
    pub(crate) function: String,
    /// As Solidity literals, one for each parameter.
    pub(crate) args: Vec<String>,
    /// Lower-case, 20 bytes.
    pub(crate) sender: String,
    /// In wei, decimal.
    pub(crate) value: String,
    /// Before this call.
    pub(crate) blocks: u64,
    pub(crate) time: u64,
}

/// Sent as `fuzzer:progress` while a run goes, at most a few times a second.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub(crate) seconds: f64,
    pub(crate) calls: u64,
    pub(crate) coverage: Option<u64>,
    pub(crate) corpus: Option<u64>,
    pub(crate) failed: u64,
}

/// A project compiled for a fuzzer. Everything is in `dir`, which goes with this value.
pub(crate) struct Built {
    pub(crate) dir: TempDir,
    pub(crate) root: PathBuf,
    /// Arguments that make crytic-compile read this build instead of making one.
    pub(crate) crytic: Vec<String>,
}

/// Sends `fuzzer:progress`, but not for every line.
#[derive(Default)]
pub(crate) struct Reporter(Mutex<Option<Instant>>);

impl Reporter {
    pub(crate) fn report(&self, studio: &Studio, progress: &Progress) {
        let mut last = self.0.lock().unwrap();
        if last.is_none_or(|t| t.elapsed() >= Duration::from_millis(250)) {
            studio.emit("fuzzer:progress", json!(progress));
            *last = Some(Instant::now());
        }
    }
}

impl Built {
    /// The ABI of the contract to fuzz. The fuzzers go by name alone, so contracts of the same name in
    /// other files are taken out of the build they read.
    pub(crate) fn contract(&self, name: &str, source: &str) -> Result<Vec<Value>> {
        let mut builds = vec![];
        for e in std::fs::read_dir(self.dir.0.join("build-info"))? {
            let path = e?.path();
            let build: Value = serde_json::from_slice(&std::fs::read(&path)?)?;
            builds.push((path, build));
        }
        let files: Vec<String> = builds
            .iter()
            .flat_map(|(_, b)| b["output"]["contracts"].as_object().into_iter().flatten())
            .filter(|(_, contracts)| contracts.get(name).is_some())
            .map(|(file, _)| file.clone())
            .collect();
        let refuse = |m: String| Err(StudioError::BadRequest(m));
        if files.is_empty() {
            return refuse(format!("No contract `{name}` was compiled from this project"));
        }
        if !files.iter().any(|f| f == source) {
            return refuse(format!("`{name}` is not in `{source}`. It is in {}", files.join(", ")));
        }
        let mut found = Value::Null;
        for (path, mut build) in builds {
            let mut others = false;
            for (file, contracts) in build["output"]["contracts"].as_object_mut().into_iter().flatten() {
                match contracts.as_object_mut() {
                    Some(c) if file != source => others |= c.remove(name).is_some(),
                    Some(c) => found = c.get(name).cloned().unwrap_or(found),
                    None => {}
                }
            }
            if others {
                std::fs::write(path, serde_json::to_vec(&build)?)?;
            }
        }
        let abi = found["abi"].as_array().cloned().unwrap_or_default();
        if found["evm"]["bytecode"]["object"].as_str().is_none_or(str::is_empty) {
            return refuse(format!("`{name}` is abstract or an interface, so it cannot be deployed"));
        }
        if abi.iter().any(|f| f["type"] == "constructor" && f["inputs"].as_array().is_some_and(|i| !i.is_empty())) {
            return refuse(format!(
                "The constructor of `{name}` needs arguments, which a fuzzer is not given. Fuzz a contract that sets everything up in a constructor without parameters."
            ));
        }
        Ok(abi)
    }
}

const TOOLS: [(&str, &str); 3] = [
    ("medusa", "https://github.com/crytic/medusa/releases"),
    ("echidna", "https://github.com/crytic/echidna/releases"),
    ("crytic-compile", "pipx install crytic-compile"),
];

/// What the name of a property begins with. Each tool takes both.
pub(crate) const PREFIXES: [&str; 2] = ["property_", "echidna_"];

/// A canonical ABI type, tuples spelled out.
fn abi_type(p: &Value) -> String {
    let kind = p["type"].as_str().unwrap_or_default();
    match kind.strip_prefix("tuple") {
        Some(suffix) => format!("({}){suffix}", abi_types(&p["components"])),
        None => kind.into(),
    }
}

pub(crate) fn abi_types(list: &Value) -> String {
    list.as_array().into_iter().flatten().map(abi_type).collect::<Vec<_>>().join(",")
}

/// `f(uint256,(address,bool)[])`
pub(crate) fn signature(f: &Value) -> String {
    format!("{}({})", f["name"].as_str().unwrap_or_default(), abi_types(&f["inputs"]))
}

impl Studio {
    /// Which of the programs are there: `[{ name, path, version, install }]`.
    pub(crate) fn fuzzers_status(&self) -> Value {
        let found = std::thread::scope(|s| {
            let look = TOOLS.map(|(name, install)| {
                s.spawn(move || {
                    let path = self.find_helper(name);
                    let version = path.as_deref().and_then(|p| first_line(p, &["--version"]));
                    json!({ "name": name, "path": path, "version": version, "install": install })
                })
            });
            look.map(|h| h.join().unwrap())
        });
        json!(found)
    }

    pub(crate) fn fuzzer(&self, name: &str) -> Result<PathBuf> {
        self.find_helper(name).ok_or_else(|| StudioError::BadRequest(format!("{name} is not installed, or not found in PATH")))
    }

    /// Both call `crytic-compile` by name, and that calls `forge`.
    pub(crate) fn fuzzer_path(&self) -> Result<String> {
        path_with(&[self.fuzzer("crytic-compile")?, self.resolve_tool("forge")?.0])
    }

    pub(crate) fn fuzzers_run(&self, p: Run) -> Result<Value> {
        let identifier = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$');
        if !identifier(&p.contract) {
            return Err(StudioError::BadRequest(format!("`{}` is not the name of a contract", p.contract)));
        }
        if p.seconds == 0 || p.workers == 0 || p.sequence == 0 {
            return Err(StudioError::BadRequest("The time limit, the workers and the calls in a sequence start at 1".into()));
        }
        // What is certain to fail is said before the wait for a build.
        self.fuzzer(match p.tool {
            Tool::Medusa => "medusa",
            Tool::Echidna => "echidna",
        })?;
        self.fuzzer("crytic-compile")?;
        let built = self.build_for_fuzzer()?;
        Ok(json!(match p.tool {
            Tool::Medusa => self.medusa(&p, &built)?,
            Tool::Echidna => self.echidna(&p, &built)?,
        }))
    }

    /// `cache/studio-fuzz/<tool>/<contract>` in the project, made if need be. The project may come from
    /// anyone and the fuzzer writes there, so neither the way to it nor anything in it may be a link.
    pub(crate) fn corpus_dir(&self, tool: &str, contract: &str) -> Result<PathBuf> {
        fn plain(dir: &Path) -> bool {
            std::fs::read_dir(dir).is_ok_and(|entries| {
                entries.flatten().all(|e| e.file_type().is_ok_and(|t| t.is_file() || t.is_dir() && plain(&e.path())))
            })
        }
        let refuse = |dir: &Path| {
            Err(StudioError::BadRequest(format!(
                "{} is or holds a link or another special file, so no corpus is kept there. Delete it, or run without a corpus.",
                dir.display()
            )))
        };
        let mut dir = self.project_root()?;
        for part in ["cache", "studio-fuzz", tool, contract] {
            dir.push(part);
            if std::fs::symlink_metadata(&dir).is_err() {
                std::fs::create_dir(&dir)?;
            }
            // Before the next part is made, which would be made behind the link.
            if !std::fs::symlink_metadata(&dir)?.is_dir() {
                return refuse(&dir);
            }
        }
        if !plain(&dir) {
            return refuse(&dir);
        }
        Ok(dir)
    }

    /// Compiles the project, tests included, without touching its own output.
    fn build_for_fuzzer(&self) -> Result<Built> {
        let root = self.project_root()?;
        let dir = self.scratch_dir();
        std::fs::create_dir_all(&dir.0)?;
        let at = |name: &str| dir.0.join(name).to_string_lossy().into_owned();
        let env = [
            ("FOUNDRY_OUT", at("out")),
            ("FOUNDRY_CACHE_PATH", at("cache")),
            ("FOUNDRY_BUILD_INFO", "true".into()),
            ("FOUNDRY_BUILD_INFO_PATH", at("build-info")),
            // In test files Forge would put a cheatcode in place of `new X()`, which no fuzzer knows.
            ("FOUNDRY_DYNAMIC_TEST_LINKING", "false".into()),
        ];
        let o = self.forge(vec!["build".into()], &env)?;
        if o.code != 0 {
            return Err(o.failure("forge build"));
        }
        let crytic = [
            "--foundry-ignore-compile",
            "--foundry-build-info-directory",
            &at("build-info"),
            "--foundry-out-directory",
            &at("out"),
        ];
        Ok(Built { crytic: crytic.map(String::from).into(), dir, root })
    }
}
