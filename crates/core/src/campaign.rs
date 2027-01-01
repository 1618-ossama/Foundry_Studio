//! Fuzz and invariant campaigns that keep a corpus: forge's own `fuzz show`, `replay`, `tmin` and
//! `cmin` read and change it, and a run reports its coverage on stderr while it goes.

use crate::forge::{json_from, TestOpts, OUTPUTS, OUTPUTS_ENV};
use crate::{Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::MutexGuard;

/// The most entries listed at once.
const LISTED: usize = 200;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Fuzz,
    Invariant,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Fuzz => "fuzz",
            Self::Invariant => "invariant",
        }
    }
}

/// The test a campaign belongs to. Forge keeps an invariant corpus for the whole contract.
#[derive(Deserialize)]
pub struct Target {
    kind: Kind,
    contract: String,
    test: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    #[serde(flatten)]
    target: Target,
    #[serde(flatten)]
    opts: TestOpts,
    seconds: u32,
    /// The time limit alone ends the campaign if absent.
    runs: Option<u32>,
    workers: u32,
    corpus: bool,
}

#[derive(Deserialize)]
pub struct Entry {
    #[serde(flatten)]
    target: Target,
    #[serde(flatten)]
    opts: TestOpts,
    entry: PathBuf,
}

#[derive(Deserialize)]
pub struct Whole {
    #[serde(flatten)]
    target: Target,
    #[serde(flatten)]
    opts: TestOpts,
}

/// A test written for the debugger, next to the one it inherits from, and gone afterwards.
#[derive(Deserialize)]
pub struct Replay {
    path: String,
    code: String,
}

const REPLAY_FILE: &str = "StudioReplay.t.sol";
const REPLAY_MARK: &str = "// Written by Foundry Studio to step through a corpus entry. Safe to delete.\n";

/// Every replay goes into a file of the same name, so there is one at a time.
pub(crate) struct ReplayFile<'a>(PathBuf, #[allow(dead_code)] MutexGuard<'a, ()>);
impl Drop for ReplayFile<'_> {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Names end up in paths and filters, so only Solidity identifiers are accepted.
fn check(t: &Target) -> Result<()> {
    let identifier = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$');
    if identifier(&t.contract) && identifier(&t.test) {
        Ok(())
    } else {
        Err(StudioError::BadRequest("Choose a test of this project".into()))
    }
}

fn files(dir: &Path, found: &mut Vec<PathBuf>) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        match e.file_type() {
            Ok(t) if t.is_dir() => files(&e.path(), found),
            Ok(t) if t.is_file() => found.push(e.path()),
            _ => {}
        }
    }
}

/// Corpus entries are under `worker<n>/corpus`; the rest is forge's bookkeeping.
fn entries(dir: &Path) -> Vec<PathBuf> {
    let mut all = vec![];
    files(dir, &mut all);
    all.retain(|p| p.parent().and_then(|d| d.file_name()).is_some_and(|n| n == "corpus"));
    all
}

/// Forge keeps one directory for each worker.
fn is_worker(name: &str) -> bool {
    name.strip_prefix("worker").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

struct Places {
    /// The corpus directory forge is given.
    base: PathBuf,
    /// Where this target's entries are inside it.
    own: PathBuf,
    /// Set if foundry.toml chose the directory, not this app.
    configured: bool,
    minimised: PathBuf,
    saved: PathBuf,
}

impl Studio {
    fn places(&self, t: &Target) -> Result<Places> {
        check(t)?;
        let root = self.project_root()?;
        let config = self.forge_config()?;
        let section = &config[t.kind.name()];
        let cache = root.join(config["cache_path"].as_str().unwrap_or("cache"));
        let chosen = section["corpus_dir"].as_str();
        let base = chosen.map_or_else(|| cache.join("studio-corpus").join(t.kind.name()), |d| root.join(d));
        let below = |p: &Path| match t.kind {
            Kind::Fuzz => p.join(&t.contract).join(&t.test),
            Kind::Invariant => p.join(&t.contract),
        };
        let failures = section["failure_persist_dir"].as_str().map_or_else(|| cache.join(t.kind.name()), |d| root.join(d));
        Ok(Places {
            own: below(&base),
            configured: chosen.is_some(),
            minimised: below(&cache.join("studio-corpus/minimised").join(t.kind.name())),
            saved: below(&failures.join("failures")),
            base,
        })
    }

    /// An entry file of this target's corpus, or one `tmin` wrote. Nothing else may be named.
    fn entry(&self, places: &Places, path: &Path) -> Result<PathBuf> {
        let inside = |dir: &Path, p: &Path| dir.canonicalize().is_ok_and(|d| p.starts_with(d));
        path.canonicalize()
            .ok()
            .filter(|p| p.is_file() && (inside(&places.own, p) || inside(&places.minimised, p)))
            .ok_or_else(|| StudioError::BadRequest("This corpus entry is gone. Refresh the list.".into()))
    }

    /// The project's own foundry.toml says where these directories are, and a project may come from
    /// anyone. So nothing outside it is deleted, and nothing in it that is not forge's.
    fn delete(&self, dir: &Path, ours: impl Fn(&str) -> bool) -> Result<()> {
        if !dir.exists() {
            return Ok(());
        }
        let (root, full) = (self.project_root()?, dir.canonicalize()?);
        // Reached without `..` or links, which could lead to anything else in the project.
        let direct = dir.strip_prefix(&root).is_ok_and(|rel| {
            rel.components().next().is_some()
                && rel.components().all(|c| matches!(c, Component::Normal(_)))
                && root.join(rel) == full
        });
        let foreign = || fs::read_dir(&full).into_iter().flatten().flatten().any(|e| !ours(&e.file_name().to_string_lossy()));
        if !direct || foreign() {
            return Err(StudioError::BadRequest(format!(
                "{} is outside the project, a link, or holds other files, so it was left alone. Delete it yourself if you want it gone.",
                dir.display()
            )));
        }
        if full.is_dir() {
            fs::remove_dir_all(full)?;
        } else {
            fs::remove_file(full)?;
        }
        Ok(())
    }

    fn show(&self, path: &Path) -> Result<Vec<Value>> {
        let args = ["fuzz", "show", "--format", "json", "--limit"].map(String::from);
        let mut args = args.to_vec();
        args.push(LISTED.to_string());
        args.push(path.to_string_lossy().into_owned());
        let o = self.forge(args, &[])?;
        match json_from(&o.stdout) {
            Some(Value::Array(found)) => Ok(found),
            _ => Err(o.failure("forge fuzz show")),
        }
    }

    pub(crate) fn campaign_corpus(&self, t: Target) -> Result<Value> {
        let places = self.places(&t)?;
        let total = entries(&places.own).len();
        let listed = if total > 0 { self.show(&places.own)? } else { vec![] };
        let mut saved = vec![];
        files(&places.saved, &mut saved);
        // A fuzz test's saved failure is a file, not a directory.
        if places.saved.is_file() {
            saved.push(places.saved.clone());
        }
        saved.sort();
        Ok(json!({
            "dir": places.own, "configured": places.configured, "total": total, "entries": listed, "saved": saved,
        }))
    }

    /// Runs one test with coverage feedback until the time is up. Stopping is `job.cancel`.
    pub(crate) fn campaign_run(&self, p: Run) -> Result<Value> {
        let places = self.places(&p.target)?;
        if p.seconds == 0 || p.workers == 0 {
            return Err(StudioError::BadRequest("The time limit and the number of workers start at 1".into()));
        }
        // The names of `TestOpts::env` are fixed strings, and so are these.
        let [timeout, runs, coverage, corpus] = match p.target.kind {
            Kind::Fuzz => {
                ["FOUNDRY_FUZZ_TIMEOUT", "FOUNDRY_FUZZ_RUNS", "FOUNDRY_FUZZ_SHOW_EDGE_COVERAGE", "FOUNDRY_FUZZ_CORPUS_DIR"]
            }
            Kind::Invariant => [
                "FOUNDRY_INVARIANT_TIMEOUT",
                "FOUNDRY_INVARIANT_RUNS",
                "FOUNDRY_INVARIANT_SHOW_EDGE_COVERAGE",
                "FOUNDRY_INVARIANT_CORPUS_DIR",
            ],
        };
        let mut env = [p.opts.env(), self.beside(&p.opts)?].concat();
        // Marks the job, so that it can be found again and stopped.
        env.push(("STUDIO_CAMPAIGN", "1".into()));
        env.push((timeout, p.seconds.to_string()));
        env.push((runs, p.runs.unwrap_or(u32::MAX).to_string()));
        env.push((coverage, "true".into()));
        if p.corpus {
            env.push((corpus, places.base.to_string_lossy().into_owned()));
        }
        let mut args: Vec<String> = ["test", "--json", "--allow-failure"].map(String::from).into();
        args.extend(OUTPUTS.map(String::from));
        match p.target.kind {
            Kind::Fuzz => args.push(format!("--threads={}", p.workers)),
            Kind::Invariant => env.push(("FOUNDRY_INVARIANT_WORKERS", p.workers.to_string())),
        }
        args.extend(p.opts.args()?);
        let o = self.forge(args, &env)?;
        json_from(&o.stdout).filter(Value::is_object).ok_or_else(|| o.failure("forge test"))
    }

    fn fuzz_command(&self, command: &str, input: &Path, out: Option<&Path>, opts: &TestOpts) -> Result<crate::process::Output> {
        let mut args = vec!["fuzz".to_string(), command.into()];
        if command == "replay" {
            args.extend(["--json".to_string(), "--corpus-dir".into()]);
        }
        args.push(input.to_string_lossy().into_owned());
        if let Some(out) = out {
            args.push(format!("--corpus-out={}", out.display()));
        }
        let (conditions, mut env) = opts.for_corpus()?;
        args.extend(conditions);
        env.extend(self.beside(opts)?);
        env.extend(OUTPUTS_ENV.map(|(k, v)| (k, v.to_string())));
        self.forge(args, &env)
    }

    /// Whether the test still holds when this one entry is run.
    pub(crate) fn campaign_replay(&self, p: Entry) -> Result<Value> {
        let places = self.places(&p.target)?;
        let entry = self.entry(&places, &p.entry)?;
        let o = self.fuzz_command("replay", &entry, None, &p.opts)?;
        let v = json_from(&o.stdout).filter(Value::is_object).ok_or_else(|| o.failure("forge fuzz replay"))?;
        let mut results = v.as_object().into_iter().flat_map(|s| s.values()).filter_map(|s| s["test_results"].as_object());
        let r = results.find_map(|t| t.values().next()).ok_or_else(|| o.failure("forge fuzz replay"))?;
        Ok(json!({ "status": r["status"], "reason": r["reason"] }))
    }

    /// The shortest entry forge finds that fails, or covers, the same.
    pub(crate) fn campaign_tmin(&self, p: Entry) -> Result<Value> {
        let places = self.places(&p.target)?;
        let entry = self.entry(&places, &p.entry)?;
        let name = entry.file_name().unwrap_or_default().to_string_lossy();
        let stem = name.split('.').next().unwrap_or("entry");
        fs::create_dir_all(&places.minimised)?;
        let out = places.minimised.join(format!("{stem}.json"));
        // Minimising a minimised entry writes over its own input, which is fine once read.
        let part = places.minimised.join(format!("{stem}.part.json"));
        let o = self.fuzz_command("tmin", &entry, Some(&part), &p.opts)?;
        if o.code != 0 || !part.is_file() {
            return Err(o.failure("forge fuzz tmin"));
        }
        fs::rename(&part, &out)?;
        self.show(&out)?.into_iter().next().ok_or_else(|| o.failure("forge fuzz tmin"))
    }

    /// Drops the entries that add no coverage.
    pub(crate) fn campaign_cmin(&self, p: Whole) -> Result<Value> {
        let places = self.places(&p.target)?;
        let before = entries(&places.own).len();
        if before == 0 {
            return Err(StudioError::BadRequest("The corpus is empty. Run a campaign first.".into()));
        }
        let scratch = self.scratch_dir();
        let o = self.fuzz_command("cmin", &places.base, Some(&scratch.0), &p.opts)?;
        let kept = scratch.0.join(places.own.strip_prefix(&places.base).unwrap_or(Path::new("")));
        let after = entries(&kept).len();
        if o.code != 0 || after == 0 {
            return Err(o.failure("forge fuzz cmin"));
        }
        // Copy next to the old corpus first: the data directory may be on another file system.
        let next = places.own.with_extension("cmin");
        self.delete(&next, is_worker)?;
        let mut all = vec![];
        files(&kept, &mut all);
        for file in all {
            let to = next.join(file.strip_prefix(&kept).unwrap_or(&file));
            fs::create_dir_all(to.parent().unwrap_or(&next))?;
            fs::copy(&file, &to)?;
        }
        self.delete(&places.own, is_worker).inspect_err(|_| drop(self.delete(&next, is_worker)))?;
        fs::rename(&next, &places.own)?;
        Ok(json!({ "before": before, "after": after }))
    }

    pub(crate) fn campaign_clear(&self, t: Target) -> Result<Value> {
        let places = self.places(&t)?;
        self.delete(&places.own, is_worker)?;
        self.delete(&places.minimised, |n| n.ends_with(".json"))?;
        Ok(Value::Null)
    }

    /// Deletes the failures forge saved, which it would otherwise replay before searching.
    pub(crate) fn campaign_forget(&self, t: Target) -> Result<Value> {
        // Always below a directory called `failures`.
        self.delete(&self.places(&t)?.saved, |_| true)?;
        Ok(Value::Null)
    }

    pub(crate) fn replay_file(&self, r: &Replay) -> Result<ReplayFile<'_>> {
        if self.replaying.try_lock().is_err() {
            // Whoever wants to see another run needs no variables of the last.
            self.vars.stop();
        }
        self.replay_file_in_turn(r)
    }

    /// The same, but waits for whoever has it.
    pub(crate) fn replay_file_in_turn(&self, r: &Replay) -> Result<ReplayFile<'_>> {
        let path = Path::new(&r.path);
        let named =
            path.file_name().is_some_and(|n| n == REPLAY_FILE) && path.components().all(|c| matches!(c, Component::Normal(_)));
        if !named {
            return Err(StudioError::BadRequest("A replay goes into its own file".into()));
        }
        let full = self.resolve(&r.path)?;
        let alone = self.replaying.lock().unwrap_or_else(|e| e.into_inner());
        // One left behind by an app that was killed may be replaced, anything else may not.
        if fs::read_to_string(&full).is_ok_and(|s| s.starts_with(REPLAY_MARK)) {
            fs::remove_file(&full)?;
        }
        let file = fs::OpenOptions::new().write(true).create_new(true).open(&full);
        let mut file = file.map_err(|_| StudioError::BadRequest(format!("{} exists. Rename or delete it first.", r.path)))?;
        let guard = ReplayFile(full, alone);
        file.write_all(REPLAY_MARK.as_bytes())?;
        file.write_all(r.code.as_bytes())?;
        Ok(guard)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_identifiers_name_a_corpus() {
        let target = |contract: &str, test: &str| Target { kind: Kind::Fuzz, contract: contract.into(), test: test.into() };
        assert!(check(&target("VaultTest", "testFuzz_A1$")).is_ok());
        for bad in ["..", "a/b", "", "A.t.sol"] {
            assert!(check(&target(bad, "t")).is_err() && check(&target("C", bad)).is_err(), "{bad}");
        }
    }
}
