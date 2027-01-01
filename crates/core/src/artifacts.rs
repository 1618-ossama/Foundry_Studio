//! Reads compiler artifacts from a build's `out` directory.
//!
//! They are asked for after every build and every test run, and hardly any has changed then. So what was read is
//! kept as long as its file stays the same, and the page says what it has: only the rest is sent.

use crate::{Result, Studio};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

/// Where a build is: the artifacts, Forge's cache file, and what it noted about each compiler run.
#[derive(Clone)]
pub(crate) struct Output {
    pub out: PathBuf,
    pub cache: PathBuf,
    pub infos: PathBuf,
    /// The app's own, for some runs. What Forge's cache does not list there is no part of the last one.
    pub aside: bool,
}

/// One compiled contract, without the compiler run it comes from, which its file does not say.
pub(crate) struct Artifact {
    name: String,
    pub source: String,
    /// Of its source, within its compiler run.
    id: Option<u64>,
    pub compiler: Option<String>,
    /// Another one if anything in the file is different.
    hash: u64,
    /// For the page. Of dependencies only the interface of the cheatcodes is needed.
    json: Value,
}

/// A file as it was when it was read.
type Seen<T> = (u64, SystemTime, T);

/// What has been read, by file. Of files that are no artifacts it is known that they are none.
#[derive(Default)]
pub struct Kept {
    artifacts: HashMap<PathBuf, Seen<Option<Arc<Artifact>>>>,
    infos: HashMap<PathBuf, Seen<Arc<Value>>>,
    runs: HashMap<PathBuf, Seen<Arc<HashMap<String, Origin>>>>,
}

impl Kept {
    /// A copy need not be read, if the original was.
    pub(crate) fn copied(&mut self, from: &Path, to: PathBuf) {
        if let Some(seen) = self.artifacts.get(from).cloned() {
            self.artifacts.insert(to, seen);
        }
    }
}

/// How an artifact came about.
#[derive(Default, Clone)]
struct Origin {
    /// The id of the compiler run that produced it.
    build: String,
    /// With what belongs to every contract, and not with settings that are only for some. Then the compiler's version.
    /// A contract that was compiled more than once is the one for which this is the greatest.
    rank: (bool, Vec<u64>),
}

/// By artifact file, relative to `out`, from Forge's cache.
fn origins(cache: &Path) -> HashMap<String, Origin> {
    let cache = read_json(cache).unwrap_or(Value::Null);
    let of = |a: Entry| Origin { build: a.build.to_string(), rank: (a.profile == "default", number(a.version)) };
    artifacts_of(&cache).map(|a| (a.path.to_string(), of(a))).collect()
}

/// `0.8.30` is newer than `0.8.9`.
pub(crate) fn number(version: &str) -> Vec<u64> {
    version.split(['.', '+', '-']).map_while(|n| n.parse::<u64>().ok()).collect()
}

/// What Forge's cache says about one artifact.
pub(crate) struct Entry<'a> {
    pub source: &'a str,
    pub version: &'a str,
    pub profile: &'a str,
    /// Relative to `out`.
    pub path: &'a str,
    pub build: &'a str,
}

pub(crate) fn artifacts_of(cache: &Value) -> impl Iterator<Item = Entry<'_>> {
    fn each(v: &Value) -> impl Iterator<Item = (&String, &Value)> {
        v.as_object().into_iter().flatten()
    }
    // files > source > artifacts > contract > version > profile > { path, build_id }
    each(&cache["files"]).flat_map(|(source, f)| {
        each(&f["artifacts"]).flat_map(|(_, versions)| each(versions)).flat_map(move |(version, profiles)| {
            each(profiles).filter_map(move |(profile, a)| {
                Some(Entry { source, version, profile, path: a["path"].as_str()?, build: a["build_id"].as_str()? })
            })
        })
    })
}

pub(crate) fn is_dependency(source: &str) -> bool {
    source.starts_with("lib/") || source.starts_with("node_modules/") || source.starts_with("dependencies/")
}

/// A project chooses where its artifacts are and what is there, and they are read as soon as it is
/// opened. So links are not followed, and depth, number and size have limits.
const MAX_ARTIFACT: u64 = 64 << 20;
const MAX_ENTRIES: usize = 50_000;

fn read(path: &Path) -> Option<Vec<u8>> {
    let file = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(path).ok()?;
    file.metadata().ok().filter(|m| m.is_file() && m.len() <= MAX_ARTIFACT)?;
    let mut text = Vec::new();
    file.take(MAX_ARTIFACT).read_to_end(&mut text).ok()?;
    Some(text)
}

pub(crate) fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&read(path)?).ok()
}

/// Every JSON file below `dir`, but for what Forge notes about compiler runs.
fn walk(dir: &Path, depth: usize, left: &mut usize, found: &mut Vec<(PathBuf, u64, SystemTime)>) {
    for e in dir.read_dir().into_iter().flatten().flatten() {
        if *left == 0 {
            return;
        }
        *left -= 1;
        let path = e.path();
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_dir() {
            if e.file_name() != "build-info" && depth < 16 {
                walk(&path, depth + 1, left, found);
            }
        } else if kind.is_file() && path.extension().is_some_and(|x| x == "json") {
            if let Ok(m) = e.metadata() {
                found.push((path, m.len(), m.modified().unwrap_or(SystemTime::UNIX_EPOCH)));
            }
        }
    }
}

/// The parts of an artifact that are used. The rest is passed over without being built up in memory.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Parts {
    id: Option<u64>,
    abi: Value,
    bytecode: Code,
    deployed_bytecode: Code,
    method_identifiers: Value,
    storage_layout: Value,
    metadata: Metadata,
    /// Only there if the project's settings ask for it.
    ast: Root,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Root {
    absolute_path: Option<String>,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Code {
    object: Value,
    source_map: Value,
    link_references: Value,
    immutable_references: Value,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct Metadata {
    compiler: Compiler,
    settings: Settings,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct Compiler {
    version: Option<String>,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    /// The source and the name of the contract.
    compilation_target: BTreeMap<String, String>,
}

/// What stands before each name that a source declares: `contract`, `interface` or `library`. Artifacts do not say it.
fn kinds(text: &str) -> HashMap<&str, &'static str> {
    const WORDS: [&str; 3] = ["contract", "interface", "library"];
    let (b, mut out, mut before, mut i) = (text.as_bytes(), HashMap::new(), None, 0);
    let after = |from: usize, mark: &[u8]| memchr::memmem::find(&b[from..], mark).map_or(b.len(), |n| from + n + mark.len());
    while i < b.len() {
        match b[i] {
            b'/' if b.get(i + 1) == Some(&b'/') => i = after(i, b"\n"),
            b'/' if b.get(i + 1) == Some(&b'*') => i = after(i + 2, b"*/"),
            quote @ (b'"' | b'\'') => {
                i += 1;
                while i < b.len() && b[i] != quote && b[i] != b'\n' {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
                i += 1;
                before = None;
            }
            c if c.is_ascii_alphanumeric() || c == b'_' || c == b'$' => {
                let start = i;
                while b.get(i).is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'$') {
                    i += 1;
                }
                let word = &text[start..i];
                if let Some(kind) = before.take() {
                    out.insert(word, kind);
                }
                before = WORDS.into_iter().find(|w| *w == word);
            }
            c => {
                if !c.is_ascii_whitespace() {
                    before = None;
                }
                i += 1;
            }
        }
    }
    out
}

fn read_artifact(path: &Path, root: &Path) -> Option<Artifact> {
    let text = read(path)?;
    let p: Parts = serde_json::from_slice(&text).ok()?;
    // In sparse mode, Forge asks for nothing but the tree of a file it does not need. Several compilers name files
    // `Foo.0.8.20.json`.
    let bare = || Some((p.ast.absolute_path?, path.file_stem()?.to_str()?.split('.').next()?.to_string()));
    let (source, name) = p.metadata.settings.compilation_target.into_iter().next().or_else(bare)?;
    let mut hash = DefaultHasher::new();
    text.hash(&mut hash);
    let compiler = p.metadata.compiler.version;
    let json = if !is_dependency(&source) {
        let text = read(&root.join(&source)).unwrap_or_default();
        json!({
            "name": name,
            "source": source,
            "kind": std::str::from_utf8(&text).ok().and_then(|t| kinds(t).get(name.as_str()).copied()),
            "test": source.ends_with(".t.sol") || source.ends_with(".s.sol"),
            "abi": p.abi,
            "bytecode": p.bytecode.object,
            "linkReferences": p.bytecode.link_references,
            "deployedBytecode": p.deployed_bytecode.object,
            "sourceMap": p.deployed_bytecode.source_map,
            "creationSourceMap": p.bytecode.source_map,
            "immutables": p.deployed_bytecode.immutable_references,
            "methods": p.method_identifiers,
            "storageLayout": p.storage_layout,
        })
    } else if name == "Vm" && source.ends_with("/Vm.sol") {
        json!({ "name": "vm", "abi": p.abi })
    } else {
        Value::Null
    };
    Some(Artifact { name, source, id: p.id, compiler, hash: hash.finish(), json })
}

/// Reads on several processors what has to be read: the first time, that is everything.
fn read_all(paths: &[PathBuf], root: &Path) -> Vec<Option<Arc<Artifact>>> {
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(8);
    let share = paths.len().div_ceil(threads).max(16);
    std::thread::scope(|s| {
        let parts: Vec<_> = paths
            .chunks(share)
            .map(|part| s.spawn(move || part.iter().map(|p| read_artifact(p, root).map(Arc::new)).collect::<Vec<_>>()))
            .collect();
        parts.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    })
}

/// What the page already has, by key.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Have {
    contracts: HashSet<String>,
    builds: HashSet<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct List {
    have: Have,
}

/// The contracts of a build, with the run that each comes from.
pub(crate) struct Artifacts {
    /// Each once.
    pub all: Vec<(Arc<Artifact>, String)>,
    /// What else some of them were compiled to: by another compiler, or with settings that the project has for some files.
    pub others: Vec<(Arc<Artifact>, String)>,
    /// Per compiler run: source index -> path, and the rewrites forge made before compiling.
    /// Indices restart with every run, and an incremental build leaves artifacts from several, so
    /// an index means nothing without its run.
    builds: BTreeMap<String, Value>,
}

impl Artifacts {
    /// For the page: what it has is only named.
    pub(crate) fn shown(&self, have: &Have) -> Value {
        let one = |a: &Artifact, build: &str| {
            let key = format!("{:016x}{build}", a.hash);
            if have.contracts.contains(&key) {
                return json!(key);
            }
            let mut v = a.json.clone();
            v["build"] = json!(build);
            v["key"] = json!(key);
            v
        };
        let own = |of: &[(Arc<Artifact>, String)]| -> Vec<Value> {
            of.iter().filter(|(a, _)| !is_dependency(&a.source)).map(|(a, build)| one(a, build)).collect()
        };
        // Lets the UI decode `vm.*` calls in test traces.
        let cheatcodes = self.all.iter().find(|(a, _)| is_dependency(&a.source) && !a.json.is_null());
        // An unnamed run is not always the same one.
        let known = |id: &String| !id.is_empty() && have.builds.contains(id);
        json!({
            "contracts": own(&self.all),
            "others": own(&self.others),
            "builds": self.builds.iter().map(|(id, b)| (id.clone(), if known(id) { Value::Null } else { b.clone() })).collect::<serde_json::Map<_, _>>(),
            "cheatcodes": cheatcodes.map(|(a, build)| one(a, build)),
        })
    }
}

impl Studio {
    /// The project's own build.
    pub(crate) fn output(&self) -> Result<Output> {
        let root = self.project_root()?;
        let cfg = self.known_config();
        let out = root.join(cfg["out"].as_str().unwrap_or("out"));
        Ok(Output {
            cache: root.join(cfg["cache_path"].as_str().unwrap_or("cache")).join("solidity-files-cache.json"),
            infos: cfg["build_info_path"].as_str().map_or_else(|| out.join("build-info"), |p| root.join(p)),
            out,
            aside: false,
        })
    }

    pub(crate) fn artifacts(&self, of: &Output) -> Result<Artifacts> {
        let root = self.project_root()?;
        let mut kept = self.kept.lock().unwrap();
        let kept = &mut *kept;
        let mut found = vec![];
        walk(&of.out, 0, &mut MAX_ENTRIES.clone(), &mut found);

        let same = |seen: &Seen<Option<Arc<Artifact>>>, len, at| seen.0 == len && seen.1 == at;
        let (new, rest): (Vec<_>, Vec<_>) =
            found.into_iter().partition(|(p, len, at)| !kept.artifacts.get(p).is_some_and(|k| same(k, *len, *at)));
        let here: HashSet<&PathBuf> = rest.iter().map(|f| &f.0).collect();
        kept.artifacts.retain(|p, _| !p.starts_with(&of.out) || here.contains(p));
        let paths: Vec<PathBuf> = new.iter().map(|f| f.0.clone()).collect();
        for ((path, len, at), a) in new.into_iter().zip(read_all(&paths, &root)) {
            kept.artifacts.insert(path, (len, at, a));
        }

        let runs = remember(&mut kept.runs, &of.cache, origins).unwrap_or_default();
        let mut builds = BTreeMap::new();
        let mut all = vec![];
        let mut exists: HashMap<&str, bool> = HashMap::new();
        for (path, (_, _, a)) in kept.artifacts.iter().filter(|(p, _)| p.starts_with(&of.out)) {
            let Some(a) = a else { continue };
            // Skip leftovers of files that have since been deleted or renamed.
            if !*exists.entry(&a.source).or_insert_with(|| root.join(&a.source).exists()) {
                continue;
            }
            let rel = path.strip_prefix(&of.out).unwrap_or(path).to_string_lossy();
            let Origin { build, rank } = match runs.get(rel.as_ref()) {
                None if of.aside => continue,
                b => b.cloned().unwrap_or_default(),
            };
            let info = builds.entry(build.clone()).or_insert_with(|| {
                let noted = remember(&mut kept.infos, &of.infos.join(format!("{build}.json")), build_info);
                noted.map_or_else(|| json!({ "files": {}, "edits": {} }), |i| (*i).clone())
            });
            // Without a build info (older forge, or no cache) each artifact still knows its own index.
            if let Some(id) = a.id.map(|i| i.to_string()).filter(|i| info["files"][i].is_null()) {
                info["files"][id] = json!(a.source);
            }
            all.push((a.clone(), build, rank));
        }
        all.sort_by(|(a, x, r), (b, y, s)| (&a.source, &a.name, s, x).cmp(&(&b.source, &b.name, r, y)));
        let (mut first, mut others): (Vec<(Arc<Artifact>, String)>, Vec<_>) = (vec![], vec![]);
        for (a, build, _) in all {
            let again = first.last().is_some_and(|(b, _)| (&a.source, &a.name) == (&b.source, &b.name));
            if again { &mut others } else { &mut first }.push((a, build));
        }
        Ok(Artifacts { all: first, others, builds })
    }

    pub(crate) fn contracts_list(&self, p: List) -> Result<Value> {
        Ok(self.artifacts(&self.output()?)?.shown(&p.have))
    }
}

/// What `read` makes of a file, made again only when the file has changed.
fn remember<T>(kept: &mut HashMap<PathBuf, Seen<Arc<T>>>, path: &Path, read: impl Fn(&Path) -> T) -> Option<Arc<T>> {
    let m = path.metadata().ok()?;
    let (len, at) = (m.len(), m.modified().ok()?);
    let known = kept.get(path).filter(|k| k.0 == len && k.1 == at).map(|k| k.2.clone());
    Some(known.unwrap_or_else(|| {
        let v = Arc::new(read(path));
        kept.insert(path.to_path_buf(), (len, at, v.clone()));
        v
    }))
}

fn build_info(path: &Path) -> Value {
    // With `build_info` switched on it also holds everything the compiler was given and said.
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Info {
        source_id_to_path: Value,
        source_edits: Value,
    }
    let info: Info = read(path).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default();
    let object = |v: Value| if v.is_object() { v } else { json!({}) };
    json!({ "files": object(info.source_id_to_path), "edits": object(info.source_edits) })
}
