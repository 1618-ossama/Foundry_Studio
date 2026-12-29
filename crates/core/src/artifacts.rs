//! Reads compiler artifacts from the project's `out` directory.

use crate::{Result, Studio};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

pub(crate) struct Artifact {
    name: String,
    pub source: String,
    pub json: Value,
    /// Compiler run that produced it, see [`Artifacts::builds`].
    pub build: String,
}

pub(crate) struct Artifacts {
    pub all: Vec<Artifact>,
    /// Per compiler run: source index -> path, and the rewrites forge made before compiling.
    /// Indices restart with every run, and an incremental build leaves artifacts from several, so
    /// an index means nothing without its run.
    pub builds: BTreeMap<String, Value>,
}

/// Artifact file (relative to `out`) -> id of the run that produced it, from forge's cache.
fn build_ids(cache: &Path) -> HashMap<String, String> {
    let cache = read_json(cache).unwrap_or(Value::Null);
    let mut ids = HashMap::new();
    // files > source > artifacts > contract > version > profile > { path, build_id }
    let values = |v: &Value| v.as_object().into_iter().flat_map(|o| o.values().cloned()).collect::<Vec<_>>();
    for artifacts in values(&cache["files"]).iter().map(|f| f["artifacts"].clone()) {
        for entry in values(&artifacts).iter().flat_map(values).flat_map(|v| values(&v)) {
            if let (Some(path), Some(id)) = (entry["path"].as_str(), entry["build_id"].as_str()) {
                ids.insert(path.to_string(), id.to_string());
            }
        }
    }
    ids
}

pub(crate) fn is_dependency(source: &str) -> bool {
    source.starts_with("lib/") || source.starts_with("node_modules/") || source.starts_with("dependencies/")
}

/// A project chooses where its artifacts are and what is there, and they are read as soon as it is
/// opened. So links are not followed, and depth, number and size have limits.
const MAX_ARTIFACT: u64 = 64 << 20;
const MAX_ENTRIES: usize = 50_000;

fn read_json(path: &Path) -> Option<Value> {
    let file = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(path).ok()?;
    file.metadata().ok().filter(|m| m.is_file() && m.len() <= MAX_ARTIFACT)?;
    let mut text = Vec::new();
    file.take(MAX_ARTIFACT).read_to_end(&mut text).ok()?;
    serde_json::from_slice(&text).ok()
}

fn walk(dir: &Path, depth: usize, left: &mut usize, out: &mut Vec<(PathBuf, Artifact)>) {
    let Ok(rd) = dir.read_dir() else { return };
    for e in rd.flatten() {
        if *left == 0 {
            return;
        }
        *left -= 1;
        let path = e.path();
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_dir() {
            if e.file_name() != "build-info" && depth < 16 {
                walk(&path, depth + 1, left, out);
            }
            continue;
        }
        if !kind.is_file() || path.extension().is_none_or(|x| x != "json") {
            continue;
        }
        let Some(json) = read_json(&path) else { continue };
        let Some(source) = json["ast"]["absolutePath"].as_str().map(String::from) else { continue };
        // Multi-compiler builds name files `Foo.0.8.20.json`.
        let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let name = stem.split('.').next().unwrap_or(&stem).to_string();
        out.push((path, Artifact { name, source, json, build: String::new() }));
    }
}

impl Studio {
    pub(crate) fn artifacts(&self) -> Result<Artifacts> {
        let root = self.project_root()?;
        let cfg = self.forge_config().unwrap_or(Value::Null);
        let out = root.join(cfg["out"].as_str().unwrap_or("out"));
        let ids = build_ids(&root.join(cfg["cache_path"].as_str().unwrap_or("cache")).join("solidity-files-cache.json"));
        let info_dir = cfg["build_info_path"].as_str().map_or_else(|| out.join("build-info"), |p| root.join(p));

        let mut found = vec![];
        walk(&out, 0, &mut MAX_ENTRIES.clone(), &mut found);
        let mut builds = BTreeMap::new();
        let mut all: Vec<Artifact> = found
            .into_iter()
            // Skip leftovers of files that have since been deleted or renamed.
            .filter(|(_, a)| root.join(&a.source).exists())
            .map(|(path, mut a)| {
                let rel = path.strip_prefix(&out).unwrap_or(&path).to_string_lossy().into_owned();
                a.build = ids.get(&rel).cloned().unwrap_or_default();
                let build = builds.entry(a.build.clone()).or_insert_with(|| {
                    let info = read_json(&info_dir.join(format!("{}.json", a.build))).unwrap_or(Value::Null);
                    let object = |v: &Value| if v.is_object() { v.clone() } else { json!({}) };
                    json!({ "files": object(&info["source_id_to_path"]), "edits": object(&info["source_edits"]) })
                });
                // Without a build info (older forge, or no cache) each artifact still knows its own index.
                if let Some(id) = a.json["id"].as_u64().map(|i| i.to_string()).filter(|i| build["files"][i].is_null()) {
                    build["files"][id] = json!(a.source);
                }
                a
            })
            .collect();
        all.sort_by(|a, b| (&a.source, &a.name).cmp(&(&b.source, &b.name)));
        Ok(Artifacts { all, builds })
    }

    pub(crate) fn contracts_list(&self) -> Result<Value> {
        let Artifacts { all, builds } = self.artifacts()?;
        let contracts: Vec<Value> = all
            .iter()
            .filter(|a| !is_dependency(&a.source))
            .map(|a| {
                let j = &a.json;
                json!({
                    "name": a.name,
                    "source": a.source,
                    "build": a.build,
                    "kind": definition(&a.json["ast"], &a.name).map(|d| d["contractKind"].clone()),
                    "test": a.source.ends_with(".t.sol") || a.source.ends_with(".s.sol"),
                    "abi": j["abi"],
                    "bytecode": j["bytecode"]["object"],
                    "linkReferences": j["bytecode"]["linkReferences"],
                    "deployedBytecode": j["deployedBytecode"]["object"],
                    "sourceMap": j["deployedBytecode"]["sourceMap"],
                    "creationSourceMap": j["bytecode"]["sourceMap"],
                    "immutables": j["deployedBytecode"]["immutableReferences"],
                    "methods": j["methodIdentifiers"],
                    "storageLayout": j["storageLayout"],
                })
            })
            .collect();
        // Lets the UI decode `vm.*` calls in test traces.
        let cheatcodes = all.iter().find(|a| a.name == "Vm" && a.source.ends_with("/Vm.sol")).map(|a| &a.json["abi"]);
        Ok(json!({ "contracts": contracts, "builds": builds, "cheatcodes": cheatcodes }))
    }

    pub(crate) fn contracts_graph(&self) -> Result<Value> {
        Ok(graph(self.artifacts()?.all.iter().map(|a| (&a.json["ast"], a.build.as_str()))))
    }
}

fn nodes(ast: &Value) -> impl Iterator<Item = &Value> {
    ast["nodes"].as_array().into_iter().flatten()
}

fn definition<'a>(ast: &'a Value, name: &str) -> Option<&'a Value> {
    nodes(ast).find(|n| n["nodeType"] == "ContractDefinition" && n["name"] == name)
}

/// Architecture graph from solc ASTs: contracts as nodes; inherits/uses/creates/references as edges.
fn graph<'a>(asts: impl Iterator<Item = (&'a Value, &'a str)>) -> Value {
    let mut defs: BTreeMap<String, (&Value, &str, &str)> = BTreeMap::new();
    let mut by_ast_id: HashMap<u64, String> = HashMap::new();
    for (ast, build) in asts {
        let source = ast["absolutePath"].as_str().unwrap_or_default();
        for d in nodes(ast).filter(|n| n["nodeType"] == "ContractDefinition") {
            // forge's dynamic test linking injects these and rewrites `new X()` in tests to use them,
            // which is why tests show up as "references" rather than "creates".
            if d["name"].as_str().is_some_and(|n| n.starts_with("VmContractHelper")) {
                continue;
            }
            let id = format!("{source}:{}", d["name"].as_str().unwrap_or_default());
            by_ast_id.insert(d["id"].as_u64().unwrap_or(0), id.clone());
            defs.insert(id, (d, source, build));
        }
    }
    let resolve = |ast_id: &Value, name: &str| -> Option<String> {
        // AST ids are only unique within one compiler run, so confirm by name before trusting them.
        let ends = |id: &String| id.rsplit(':').next() == Some(name);
        ast_id.as_u64().and_then(|i| by_ast_id.get(&i)).filter(|id| ends(id)).or_else(|| defs.keys().find(|id| ends(id))).cloned()
    };

    let mut edges: BTreeMap<(String, String), &'static str> = BTreeMap::new();
    let mut included: BTreeMap<String, bool> = BTreeMap::new();
    for (id, (d, source, _)) in &defs {
        if is_dependency(source) {
            continue;
        }
        included.insert(id.clone(), true);
        let mut refs = vec![];
        collect(d, "references", &mut refs);
        for (kind, ast_id, name) in refs {
            if let Some(to) = resolve(ast_id, name).filter(|to| to != id) {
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
            let (d, source, build) = defs[id];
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
                "id": id, "name": d["name"], "source": source, "src": d["src"], "build": build,
                "kind": if d["abstract"] == true { json!("abstract") } else { d["contractKind"].clone() },
                "dependency": is_dependency(source),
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

fn collect<'a>(n: &'a Value, ctx: &'static str, out: &mut Vec<(&'static str, &'a Value, &'a str)>) {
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
                // Only names that look like contracts; `resolve` drops everything else.
                if let Some(name) = n["name"].as_str().filter(|s| s.starts_with(|c: char| c.is_ascii_uppercase())) {
                    out.push((ctx, &n["referencedDeclaration"], name.rsplit('.').next().unwrap_or(name)));
                }
            }
            o.values().filter(|v| v.is_array() || v.is_object()).for_each(|v| collect(v, ctx, out));
        }
        _ => {}
    }
}
