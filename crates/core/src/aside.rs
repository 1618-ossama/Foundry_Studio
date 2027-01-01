//! Folders of the app's own for runs that would spoil the project's build.
//!
//! Forge's debugger needs tests as the compiler saw them, which is not as they are written, and a normal build does not
//! note that. So `forge test --debug` makes Forge forget every test it has built, and the next build compiles them
//! all again. Under other compiler settings it is the whole project. Such runs therefore compile in a place of their
//! own. It begins as a copy of what the project has built, so that there is hardly anything to compile there, either.

use crate::artifacts::{artifacts_of, read_json, Kept, Output};
use crate::debug::PREFIX;
use crate::forge::{Env, TestOpts, OUTPUTS};
use crate::{Result, Studio};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::sync::{MutexGuard, PoisonError, TryLockError};
use std::time::{SystemTime, UNIX_EPOCH};

/// Forge's cache file of the build that a place was filled from, by size and time.
type Stamp = (u64, SystemTime);
/// The places of debug runs, by name, and when the project itself was last built for one. Whoever holds it has them for
/// itself.
pub(crate) type Filled = HashMap<String, Stamp>;
/// Those for other compiler settings, in the order in which they were last used.
pub(crate) type Settings = VecDeque<String>;

impl Output {
    pub(crate) fn env(&self) -> Env {
        let text = |p: &Path| p.to_string_lossy().into_owned();
        vec![
            ("FOUNDRY_OUT", text(&self.out)),
            ("FOUNDRY_CACHE_PATH", text(self.cache.parent().unwrap_or(&self.cache))),
            ("FOUNDRY_BUILD_INFO_PATH", text(&self.infos)),
        ]
    }
}

fn changed(path: &Path) -> Option<SystemTime> {
    path.metadata().ok()?.modified().ok()
}

/// What a build was made from: each source as Forge saw it, and the files that settings come from.
pub(crate) struct Inputs {
    /// By the time of the last change, in milliseconds, which is what Forge notes.
    sources: Vec<(PathBuf, Option<u64>)>,
    settings: Vec<(PathBuf, Option<SystemTime>)>,
}

impl Inputs {
    pub(crate) fn of(root: &Path, build: &Output) -> Self {
        let cache = read_json(&build.cache).unwrap_or_default();
        let files = cache["files"].as_object().into_iter().flatten();
        let settings = ["foundry.toml", "remappings.txt", ".env"].map(|f| root.join(f));
        Self {
            sources: files.map(|(path, f)| (root.join(path), f["lastModificationDate"].as_u64())).collect(),
            settings: settings.map(|f| (f.clone(), changed(&f))).into(),
        }
    }
    fn sources_are_unchanged(&self) -> bool {
        let millis = |t: SystemTime| t.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        !self.sources.is_empty() && self.sources.iter().all(|(f, at)| at.is_some() && changed(f).map(millis) == *at)
    }
    pub(crate) fn are_unchanged(&self) -> bool {
        self.sources_are_unchanged() && self.settings.iter().all(|(f, at)| changed(f) == *at)
    }
    /// Nothing is newer than the build, which was written `at` that time.
    fn are_built(&self, at: SystemTime) -> bool {
        self.sources_are_unchanged() && self.settings.iter().all(|(_, changed)| changed.is_none_or(|t| t <= at))
    }
}

/// Copies a file, unless the same is there. Keeps its time, by which the two are compared.
fn bring(from: &Path, to: &Path) -> std::io::Result<()> {
    let m = from.symlink_metadata()?;
    if !m.is_file() || to.metadata().is_ok_and(|t| t.len() == m.len() && t.modified().ok() == m.modified().ok()) {
        return Ok(());
    }
    std::fs::create_dir_all(to.parent().unwrap_or(to))?;
    std::fs::copy(from, to)?;
    std::fs::File::options().write(true).open(to)?.set_modified(m.modified()?)
}

fn clear(dir: &Path, keep: &HashSet<PathBuf>) {
    for e in dir.read_dir().into_iter().flatten().flatten() {
        let path = e.path();
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            clear(&path, keep);
        } else if !keep.contains(&path) {
            let _ = std::fs::remove_file(path);
        }
    }
}

impl Studio {
    /// Of this project, as a run of the last one may not be over when the next is opened.
    fn aside_dir(&self) -> PathBuf {
        let mut hash = DefaultHasher::new();
        self.project_root().ok().hash(&mut hash);
        self.cfg.data_dir.join(format!("{PREFIX}{}-aside", std::process::id())).join(format!("{:x}", hash.finish()))
    }

    /// A place to compile in that lasts until the project is closed.
    pub(crate) fn aside(&self, name: &str) -> Output {
        let dir = self.aside_dir().join(name);
        let out = dir.join("out");
        Output { cache: dir.join("cache/solidity-files-cache.json"), infos: out.join("build-info"), out, aside: true }
    }

    pub(crate) fn forget_aside(&self) {
        let _ = std::fs::remove_dir_all(self.cfg.data_dir.join(format!("{PREFIX}{}-aside", std::process::id())));
        self.settings.lock().unwrap().clear();
        // Whoever is at it has lost its folder. Waiting for that would hold up the next project, and a place that is gone
        // is filled again whatever is noted here.
        if let Ok(mut filled) = self.filled.try_lock() {
            filled.clear();
        }
    }

    /// Waits until no other debug run is going on. Variables that are only being read for the run before are in the way:
    /// whoever wants to see another run does not need them any more.
    pub(crate) fn debug_turn(&self) -> MutexGuard<'_, Filled> {
        match self.filled.try_lock() {
            Ok(turn) => return turn,
            Err(TryLockError::WouldBlock) => self.vars.stop(),
            Err(TryLockError::Poisoned(_)) => {}
        }
        self.filled.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Where a run under these settings compiles. Nothing if that is where the project does.
    fn place_of(&self, p: &TestOpts) -> Result<Option<Output>> {
        let Some(settings) = p.compiler().filter(|_| !self.reads_its_build()) else { return Ok(None) };
        let mut hash = DefaultHasher::new();
        settings.hash(&mut hash);
        let name = format!("settings-{:x}", hash.finish());
        let mut used = self.settings.lock().unwrap();
        used.retain(|n| *n != name);
        used.push_back(name.clone());
        // Each is as large as the project's own build, and so is its copy for the debugger.
        if let Some(old) = (used.len() > 4).then(|| used.pop_front()).flatten() {
            let dir = self.aside_dir();
            let _ = std::fs::remove_dir_all(dir.join(format!("debug-{old}")));
            let _ = std::fs::remove_dir_all(dir.join(old));
        }
        Ok(Some(self.aside(&name)))
    }

    /// What Forge has to be told so that a run under these settings compiles in its place.
    pub(crate) fn beside(&self, p: &TestOpts) -> Result<Env> {
        self.place_of(p)?.map_or(Ok(vec![]), |place| self.told(&place))
    }

    fn told(&self, place: &Output) -> Result<Env> {
        let (root, config) = (self.project_root()?, self.known_config());
        let mut env = place.env();
        // What random tests failed on is kept in the cache folder, and tried first.
        for (kind, name) in [("fuzz", "FOUNDRY_FUZZ_FAILURE_PERSIST_DIR"), ("invariant", "FOUNDRY_INVARIANT_FAILURE_PERSIST_DIR")]
        {
            if let Some(dir) = config[kind]["failure_persist_dir"].as_str() {
                env.push((name, root.join(dir).to_string_lossy().into_owned()));
            }
        }
        Ok(env)
    }

    /// Whether a test might look into the folder of artifacts, and would find there what other settings have made.
    fn reads_its_build(&self) -> bool {
        fn any(dir: &Path, depth: usize, name: &[u8]) -> bool {
            dir.read_dir().into_iter().flatten().flatten().any(|e| match e.file_type() {
                Ok(t) if t.is_dir() => depth < 16 && any(&e.path(), depth + 1, name),
                Ok(t) if t.is_file() && e.path().extension().is_some_and(|x| x == "sol") => {
                    std::fs::read(e.path()).is_ok_and(|text| memchr::memmem::find(&text, name).is_some())
                }
                _ => false,
            })
        }
        let config = self.known_config();
        let out = Path::new(config["out"].as_str().unwrap_or("out")).file_name().unwrap_or_default();
        let name = format!("{}/", out.to_string_lossy());
        let folders = ["src", "test", "script"].map(|k| self.resolve(config[k].as_str().unwrap_or(k)));
        // A program that a test starts can read anything.
        config["ffi"] != false || folders.iter().flatten().any(|d| any(d, 0, name.as_bytes()))
    }

    /// Where a debug run compiles, and what Forge has to be told for it.
    pub(crate) fn for_debugger(&self, turn: &mut Filled, p: &TestOpts) -> Result<(Output, Env)> {
        let (own, beside) = (self.output()?, self.place_of(p)?);
        let from = match &beside {
            // It can only be compiled where the project is, and the next build has to do that again.
            None if p.compiler().is_some() => return Ok((own, vec![])),
            None => {
                self.bring_up_to_date(turn, &own)?;
                own
            }
            Some(place) => place.clone(),
        };
        let name = beside.as_ref().and_then(|p| p.out.parent()?.file_name()).map_or("own".into(), |n| n.to_string_lossy());
        let place = self.aside(&format!("debug-{name}"));
        fill(turn, &mut self.kept.lock().unwrap(), &from, &place)?;
        let env = self.told(&place)?;
        Ok((place, env))
    }

    /// Builds the project if something has changed since it was built. That has to be done soon anyway, and a test that
    /// reads its artifacts finds the right ones.
    fn bring_up_to_date(&self, turn: &mut Filled, own: &Output) -> Result<()> {
        // Forge leaves its cache as it is if a change in the settings made no difference.
        let name = own.out.to_string_lossy().into_owned();
        let at = changed(&own.cache).max(turn.get(&name).map(|s| s.1));
        let built = at.is_some_and(|at| self.project_root().is_ok_and(|root| Inputs::of(&root, own).are_built(at)));
        // Without a cache every run compiles everything, wherever it is.
        if !built && self.known_config()["cache"] != false {
            let mut args = vec!["build".to_string()];
            args.extend(OUTPUTS.map(String::from));
            let now = SystemTime::now();
            // It may fail because of a file that the test does not need.
            self.forge(args, &[("FOUNDRY_LINT_LINT_ON_BUILD", "false".into())])?;
            turn.insert(name, (0, now));
        }
        Ok(())
    }
}

/// Copies a build, if it is another one than last time.
fn fill(turn: &mut Filled, kept: &mut Kept, from: &Output, to: &Output) -> Result<()> {
    let Ok(m) = from.cache.metadata() else { return Ok(()) };
    let (stamp, name) = ((m.len(), m.modified()?), to.out.to_string_lossy().into_owned());
    if turn.get(&name) == Some(&stamp) && to.cache.is_file() {
        return Ok(());
    }
    // Before the artifacts: if Forge writes some of them meanwhile, this one does not know them yet, and they are
    // compiled again. Forge only uses what was made for the folders it is told, and starts anew if it is not.
    let Some(mut cache) = read_json(&from.cache).filter(|c| c["paths"]["artifacts"].is_string()) else { return Ok(()) };
    turn.remove(&name);
    let _ = std::fs::remove_file(&to.cache);
    // The names are the project's, and must not lead out of the folder.
    let plain = |p: &&str| Path::new(p).components().all(|c| matches!(c, Component::Normal(_)));
    let artifacts = artifacts_of(&cache).map(|a| a.path).filter(plain).map(|p| (from.out.join(p), to.out.join(p)));
    let builds = cache["builds"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(plain);
    let infos = builds.map(|b| format!("{b}.json")).map(|b| (from.infos.join(&b), to.infos.join(&b)));
    let wanted: Vec<(PathBuf, PathBuf)> = artifacts.chain(infos).collect();
    clear(&to.out, &wanted.iter().map(|w| w.1.clone()).collect());
    for (from, to) in wanted {
        // What is missing is compiled again.
        if from.is_file() {
            bring(&from, &to)?;
            kept.copied(&from, to);
        }
    }
    cache["paths"]["artifacts"] = json!(to.out);
    cache["paths"]["build_infos"] = json!(to.infos);
    std::fs::create_dir_all(to.cache.parent().unwrap_or(&to.cache))?;
    std::fs::write(&to.cache, cache.to_string())?;
    turn.insert(name, stamp);
    Ok(())
}
