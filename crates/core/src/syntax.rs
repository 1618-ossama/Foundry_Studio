//! Syntax trees of the project's sources, and the diagram of its contracts that is drawn from them.
//!
//! Forge can put the trees into every artifact, but then a build takes several times as long and leaves several times
//! as much. Two views need them, so they are asked for when one of these is looked at: from the compiler itself, which
//! answers in a moment if it does not have to make any code.

use crate::artifacts::{artifacts_of, is_dependency, number, read_json};
use crate::process::{command, spawn_tied};
use crate::{Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;

/// Source files by the compiler's index, with their text.
pub(crate) type Files = BTreeMap<u64, (String, String)>;

pub(crate) struct Tree {
    pub source: String,
    /// Which run of the compiler it is from: its ids and file numbers mean nothing in another.
    pub run: usize,
    pub ast: Value,
}

#[derive(Default)]
pub(crate) struct Trees {
    pub all: Vec<Tree>,
    /// By run.
    pub files: Vec<Files>,
}

/// The newest of some versions, such as `0.8.9` and `0.8.30`.
fn newest<'a>(versions: impl Iterator<Item = &'a str>) -> Option<&'a str> {
    versions.max_by_key(|v| number(v))
}

/// Tests and scripts, which neither view is about unless it is asked for them.
pub(crate) fn is_test(config: &Value) -> impl Fn(&str) -> bool {
    let folder = |k: &str| PathBuf::from(config[k].as_str().unwrap_or(k));
    // Some projects keep tests and contracts in one folder.
    let aside: Vec<PathBuf> = ["test", "script"].map(folder).into_iter().filter(|d| !folder("src").starts_with(d)).collect();
    move |s| s.ends_with(".t.sol") || s.ends_with(".s.sol") || aside.iter().any(|d| Path::new(s).starts_with(d))
}

/// Where Forge keeps the compilers it has downloaded.
fn downloaded(version: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    let data = std::env::var_os("XDG_DATA_HOME").map_or_else(|| home.join(".local/share"), PathBuf::from);
    let places = [home.join(".svm"), data.join("svm")];
    places.into_iter().map(|d| d.join(version).join(format!("solc-{version}"))).find(|p| p.is_file())
}

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    errors: Vec<Problem>,
    #[serde(default)]
    sources: BTreeMap<String, Parsed>,
}
#[derive(Deserialize)]
struct Problem {
    severity: String,
}
#[derive(Deserialize)]
struct Parsed {
    id: u64,
    ast: Option<Value>,
}

/// Runs something where there is room to go down a tree of any depth. An expression of a thousand parts is as many levels
/// deep, and so is a chain of as many `else if`. The compiler itself gives up not far beyond that.
pub(crate) fn with_room<T: Send>(f: impl FnOnce() -> T + Send) -> T {
    std::thread::scope(|s| {
        let thread = std::thread::Builder::new().stack_size(512 << 20).spawn_scoped(s, f).expect("a thread");
        thread.join().unwrap_or_else(|e| std::panic::resume_unwind(e))
    })
}

/// Reads a tree, which may have more levels than are usually allowed.
fn read_deep<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> serde_json::Result<T> {
    let mut json = serde_json::Deserializer::from_slice(bytes);
    json.disable_recursion_limit();
    T::deserialize(&mut json)
}

/// Gives the compiler its input, and reads what it says about it.
fn compile(solc: &Path, root: &Path, input: &Value) -> Result<Answer> {
    let mut cmd = command(solc);
    cmd.arg("--standard-json").current_dir(root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = spawn_tied(cmd)?;
    let mut stdin = child.stdin.take().unwrap();
    let text = input.to_string();
    // It may begin to answer before it has read everything.
    let writing = std::thread::spawn(move || stdin.write_all(text.as_bytes()));
    let o = child.wait_with_output()?;
    let _ = writing.join();
    Ok(read_deep(&o.stdout)?)
}

impl Studio {
    /// The trees of the project's own files that `wanted` picks by path, and of all they import.
    pub(crate) fn trees(&self, wanted: impl Fn(&str) -> bool) -> Result<Trees> {
        let (root, config, output) = (self.project_root()?, self.known_config(), self.output()?);
        // Forge knows which compiler each file needs, and what it imports.
        let Some(cache) = read_json(&output.cache) else { return Ok(Trees::default()) };
        let mut versions: HashMap<&str, BTreeSet<&str>> = HashMap::new();
        for a in artifacts_of(&cache).filter(|a| !is_dependency(a.source) && wanted(a.source)) {
            versions.entry(a.source).or_default().insert(a.version);
        }
        let mut runs: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
        // Files that are gone stay in there until the next build.
        for (source, of) in versions.iter().filter(|(s, _)| root.join(s).is_file()) {
            runs.entry(newest(of.iter().copied()).unwrap_or_default()).or_default().insert(source);
        }
        let mut trees = Trees::default();
        for (version, sources) in &runs {
            let all = with_imports(&cache, sources);
            let straight = self.straight(&root, &config, &cache, version, &all);
            let Some((files, asts)) = straight else { return self.trees_by_forge(&wanted) };
            let run = trees.files.len();
            trees.all.extend(asts.into_iter().map(|(source, ast)| Tree { source, run, ast }));
            trees.files.push(files);
        }
        Ok(trees)
    }

    /// Asks the compiler itself. Nothing if it cannot be asked this way: its place is not known, a file is outside of the
    /// project, or it does not accept what it is given.
    fn straight(
        &self,
        root: &Path,
        config: &Value,
        cache: &Value,
        version: &str,
        sources: &BTreeSet<&str>,
    ) -> Option<(Files, Vec<(String, Value)>)> {
        let chosen = config["solc"].as_str().filter(|s| s.contains('/')).map(|s| root.join(s));
        let solc = chosen.or_else(|| downloaded(version))?;
        let mut texts = BTreeMap::new();
        for s in sources {
            texts.insert(*s, std::fs::read_to_string(self.resolve(s).ok()?).ok()?);
        }
        let given: Map<String, Value> = texts.iter().map(|(s, t)| (s.to_string(), json!({ "content": t }))).collect();
        let remappings = if cache["remappings"].is_array() { &cache["remappings"] } else { &config["remappings"] };
        let mut settings = json!({ "remappings": remappings, "outputSelection": { "*": { "": ["ast"] } } });
        settings["evmVersion"] = config["evm_version"].clone();
        let mut input = json!({ "language": "Solidity", "sources": given, "settings": settings });
        let failed = |a: &Answer| a.errors.iter().any(|e| e.severity == "error");
        let mut answer = compile(&solc, root, &input).ok()?;
        if failed(&answer) {
            // An older compiler does not know the newest upgrades. Forge then names one that it does know.
            input["settings"].as_object_mut()?.remove("evmVersion");
            answer = compile(&solc, root, &input).ok()?;
        }
        if failed(&answer) {
            return None;
        }
        let mut files = Files::new();
        let mut asts = vec![];
        for (path, parsed) in answer.sources {
            files.insert(parsed.id, (path.clone(), texts.remove(path.as_str())?));
            asts.push((path, parsed.ast?));
        }
        Some((files, asts))
    }

    /// The slow way, which knows whatever Forge can build.
    fn trees_by_forge(&self, wanted: &impl Fn(&str) -> bool) -> Result<Trees> {
        #[derive(Deserialize)]
        struct Leaf {
            ast: Value,
        }
        let to = self.aside("syntax");
        let mut env = to.env();
        // Forge would otherwise rewrite tests before it compiles them, and every place in them would be off.
        env.push(("FOUNDRY_DYNAMIC_TEST_LINKING", "false".into()));
        env.push(("FOUNDRY_LINT_LINT_ON_BUILD", "false".into()));
        let o = self.forge(vec!["build".into(), "--ast".into()], &env)?;
        if o.code != 0 {
            return Err(o.failure("forge build"));
        }
        let cache = read_json(&to.cache).unwrap_or_default();
        let mut found: Vec<_> = artifacts_of(&cache).collect();
        // Every contract of a file carries the tree of the whole file, and some files have been compiled twice.
        found.sort_by(|a, b| (a.build, a.source).cmp(&(b.build, b.source)));
        found.dedup_by(|a, b| (a.build, a.source) == (b.build, b.source));
        let mut best: HashMap<&str, &str> = HashMap::new();
        for a in &found {
            let v = best.entry(a.source).or_insert(a.version);
            *v = newest([*v, a.version].into_iter()).unwrap_or(a.version);
        }
        let mut trees = Trees::default();
        let mut runs: HashMap<&str, usize> = HashMap::new();
        for a in &found {
            let own = !is_dependency(a.source);
            if own && (!wanted(a.source) || best[a.source] != a.version) {
                continue;
            }
            let run = *runs.entry(a.build).or_insert_with(|| {
                let info = read_json(&to.infos.join(format!("{}.json", a.build))).unwrap_or_default();
                let files = info["source_id_to_path"].as_object().into_iter().flatten().filter_map(|(id, path)| {
                    let path = path.as_str()?;
                    Some((id.parse().ok()?, (path.to_string(), std::fs::read_to_string(self.resolve(path).ok()?).ok()?)))
                });
                trees.files.push(files.collect());
                trees.files.len() - 1
            });
            let leaf = std::fs::read(to.out.join(a.path)).ok().and_then(|t| read_deep::<Leaf>(&t).ok());
            let Leaf { ast } = leaf.ok_or_else(|| StudioError::Tool {
                message: format!("The syntax tree of {} cannot be read", a.source),
                detail: "Build the project, then try again. Without this file the answer would be incomplete.".into(),
            })?;
            trees.all.push(Tree { source: a.source.into(), run, ast });
        }
        Ok(trees)
    }

    pub(crate) fn contracts_graph(&self, p: Diagram) -> Result<Value> {
        let test = is_test(&self.known_config());
        let root = self.project_root()?;
        with_room(|| {
            let _held = crate::project::hold(root);
            Ok(graph(&self.trees(|s| p.tests || !test(s))?.all))
        })
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Diagram {
    /// With tests and scripts.
    tests: bool,
}

/// `sources` and everything that they import.
fn with_imports<'a>(cache: &'a Value, sources: &BTreeSet<&'a str>) -> BTreeSet<&'a str> {
    let (mut all, mut next) = (sources.clone(), sources.iter().copied().collect::<Vec<_>>());
    while let Some(s) = next.pop() {
        for i in cache["files"][s]["imports"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            if all.insert(i) {
                next.push(i);
            }
        }
    }
    all
}

fn nodes(ast: &Value) -> impl Iterator<Item = &Value> {
    ast["nodes"].as_array().into_iter().flatten()
}

/// Architecture graph from solc ASTs: contracts as nodes; inherits/uses/creates/references as edges.
fn graph(trees: &[Tree]) -> Value {
    let mut defs: BTreeMap<String, (&Value, &Tree)> = BTreeMap::new();
    let mut by_ast_id: HashMap<(usize, u64), String> = HashMap::new();
    for tree in trees {
        for d in nodes(&tree.ast).filter(|n| n["nodeType"] == "ContractDefinition") {
            let id = format!("{}:{}", tree.source, d["name"].as_str().unwrap_or_default());
            by_ast_id.insert((tree.run, d["id"].as_u64().unwrap_or(0)), id.clone());
            defs.insert(id, (d, tree));
        }
    }

    let mut edges: BTreeMap<(String, String), &'static str> = BTreeMap::new();
    let mut included: BTreeMap<String, bool> = BTreeMap::new();
    for (id, (d, tree)) in &defs {
        if is_dependency(&tree.source) {
            continue;
        }
        included.insert(id.clone(), true);
        let mut refs = vec![];
        collect(d, "references", &mut refs);
        for (kind, ast_id) in refs {
            // Most names stand for something else than a contract.
            if let Some(to) = by_ast_id.get(&(tree.run, ast_id)).filter(|to| *to != id).cloned() {
                included.entry(to.clone()).or_insert(true);
                let slot = edges.entry((id.clone(), to)).or_insert(kind);
                if rank(kind) < rank(slot) {
                    *slot = kind;
                }
            }
        }
    }

    let nodes: Vec<Value> = included
        .keys()
        .map(|id| {
            let (d, tree) = defs[id];
            let members = |t: &str| -> Vec<Value> {
                nodes(d)
                    .filter(|n| n["nodeType"] == t)
                    .map(|n| {
                        let name = n["name"].as_str().filter(|s| !s.is_empty()).or(n["kind"].as_str()).unwrap_or("");
                        json!({
                            "name": name, "visibility": n["visibility"], "mutability": n["stateMutability"],
                            "type": n["typeDescriptions"]["typeString"], "src": n["src"],
                        })
                    })
                    .collect()
            };
            json!({
                "id": id, "name": d["name"], "source": tree.source, "src": d["src"],
                "kind": if d["abstract"] == true { json!("abstract") } else { d["contractKind"].clone() },
                "dependency": is_dependency(&tree.source),
                "functions": members("FunctionDefinition"),
                "variables": members("VariableDeclaration"),
                "events": members("EventDefinition"),
                "errors": members("ErrorDefinition"),
                "modifiers": members("ModifierDefinition"),
            })
        })
        .collect();
    let edges: Vec<Value> = edges.into_iter().map(|((from, to), kind)| json!({ "from": from, "to": to, "kind": kind })).collect();
    json!({ "nodes": nodes, "edges": edges })
}

fn rank(kind: &str) -> u8 {
    ["inherits", "creates", "uses", "references"].iter().position(|k| *k == kind).unwrap_or(9) as u8
}

fn collect(n: &Value, ctx: &'static str, out: &mut Vec<(&'static str, u64)>) {
    match n {
        Value::Array(a) => a.iter().for_each(|x| collect(x, ctx, out)),
        Value::Object(o) => {
            let ctx = match n["nodeType"].as_str() {
                Some("InheritanceSpecifier") => "inherits",
                Some("UsingForDirective") => "uses",
                Some("NewExpression") => "creates",
                _ => ctx,
            };
            if matches!(n["nodeType"].as_str(), Some("IdentifierPath" | "Identifier" | "UserDefinedTypeName")) {
                out.extend(n["referencedDeclaration"].as_u64().map(|id| (ctx, id)));
            }
            o.values().filter(|v| v.is_array() || v.is_object()).for_each(|v| collect(v, ctx, out));
        }
        _ => {}
    }
}
