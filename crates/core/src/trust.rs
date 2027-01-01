//! Which projects may run programs. Building, testing and scanning run what a folder contains: its
//! tests, and whatever its settings name. A downloaded folder does none of that until the user has said
//! that they trust it, and it has to be trusted again when it gains a power it did not have.

use crate::process::{dotenv, dotenv_names, starts_programs};
use crate::{symbolic::SOLVERS, Result, Studio, StudioError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

const STORE: &str = "trusted";

/// Something a project may do beyond what every Solidity project does.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Power {
    /// `compiler`, `solver`, `ffi`, `write`, `read`, `delete`, `comment`, `git`, `env` or `unreadable`.
    kind: String,
    /// Which program or folder.
    #[serde(default)]
    value: String,
}

#[derive(Deserialize)]
pub struct Trust {
    root: PathBuf,
    /// Those the user was shown. Another that appeared meanwhile is not agreed to.
    powers: Vec<Power>,
}

fn power(kind: &str, value: impl Into<String>) -> Power {
    Power { kind: kind.into(), value: value.into() }
}

/// Methods that run what the open project contains. `pty.open` and `tool.run` do so for some programs.
pub(crate) fn runs_project(method: &str, p: &Value) -> bool {
    match method {
        "forge.build" | "forge.test" | "forge.gas" | "forge.coverage" | "forge.lint" | "forge.mutate" | "forge.symbolic"
        | "forge.debug" | "vars.start" | "campaign.run" | "campaign.replay" | "campaign.tmin" | "campaign.cmin"
        | "analysers.run" | "fuzzers.run" | "contracts.graph" | "audit.surface" => true,
        // Chisel compiles with the project's settings as soon as it starts, and whoever types in a shell that
        // opens in the project runs its files. One in the home folder does not.
        "pty.open" => p["kind"] == "chisel" || p["home"] != true,
        // Formatting reads settings and rewrites a file; it runs nothing.
        "tool.run" => match p["tool"].as_str() {
            Some("forge") => p["args"][0] != "fmt",
            Some("chisel") => true,
            // These compile the project. Whatever else Cast may do with one, it is not run in its folder
            // before it is trusted: see `tool_run`.
            Some("cast") => {
                let args = p["args"].as_array().into_iter().flatten().filter_map(Value::as_str);
                let mut args = args.peekable();
                matches!(args.peek(), Some(&("interface" | "i" | "bind" | "bi")))
                    || args.any(|a| a.starts_with("--with-local-artifacts") || a == "--la")
            }
            _ => false,
        },
        _ => false,
    }
}

/// Where a path from the settings leads, without following links or needing it to exist.
fn leads(root: &Path, path: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for c in root.join(path).components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            c => out.push(c),
        }
    }
    out
}

/// Settings that name what `forge clean`, and any command with `--force`, deletes with everything in it.
/// Forge does not ask, does not look at what is there, and follows links.
const EMPTIED: [&[&str]; 9] = [
    &["out"],
    &["build_info_path"],
    &["mutation_dir"],
    &["test_failures_file"],
    &["fuzz", "corpus_dir"],
    &["fuzz", "failure_persist_dir"],
    &["fuzz", "frontier_dir"],
    &["invariant", "corpus_dir"],
    &["invariant", "failure_persist_dir"],
];

/// Where a path really is: links are followed as far as it exists.
fn really(root: &Path, path: &str) -> PathBuf {
    let whole = root.join(path);
    if let Ok(p) = whole.canonicalize() {
        return p;
    }
    let mut missing = vec![];
    let lexical = leads(root, path);
    let mut at = lexical.as_path();
    while let (Some(parent), Some(name)) = (at.parent(), at.file_name()) {
        missing.push(name);
        if let Ok(p) = parent.canonicalize() {
            return missing.iter().rev().fold(p, |p, n| p.join(n));
        }
        at = parent;
    }
    lexical
}

/// Of the settings in `EMPTIED`, as `name = path`, those that lead out of the project or to its own files.
fn endangered(root: &Path, config: &Value) -> Vec<String> {
    let home = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let mut own: Vec<PathBuf> = ["src", "test", "script"].iter().map(|k| really(root, config[k].as_str().unwrap_or(k))).collect();
    own.extend(config["libs"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|l| really(root, l)));
    own.extend([".git", "foundry.toml", ".env"].map(|f| home.join(f)));
    // A project without a source folder of its own says so with ".", which would make everything its source.
    own.retain(|p| *p != home);
    let named = EMPTIED.iter().filter_map(|keys| Some((keys.join("."), keys.iter().fold(config, |c, k| &c[*k]).as_str()?)));
    named
        .filter(|(_, path)| {
            let at = really(root, path);
            at == home || !at.starts_with(&home) || own.iter().any(|o| o.starts_with(&at) || at.starts_with(o))
        })
        .map(|(name, path)| format!("{name} = {path}"))
        .collect()
}

/// What the settings, as `forge config` resolves them, let the project do.
fn powers_of(root: &Path, config: Option<&Value>) -> Vec<Power> {
    // Every version of Forge that has been seen says whether ffi is on. If one does not, its answer is
    // not understood, and nothing may be concluded from what it lacks.
    let Some(config) = config.filter(|c| c["ffi"].is_boolean()) else { return vec![power("unreadable", "")] };
    let mut found = vec![];
    if let Some(solc) = config["solc"].as_str().filter(|s| !version(s)) {
        found.push(power("compiler", solc));
    }
    // Forge 1.11 can name a compiler for some paths only. `solc` there means its releases.
    for r in config["compilation_restrictions"].as_array().into_iter().flatten() {
        if let Some(c) = r["compiler"].as_str().filter(|c| *c != "solc" && !version(c)) {
            found.push(power("compiler", c));
        }
    }
    // Adapters for other languages are programs that run whenever Forge compiles.
    for adapter in config["external_compilers"].as_array().into_iter().flatten() {
        found.push(power("compiler", adapter["command"].as_str().unwrap_or("?")));
    }
    // A solver that is not one of those Forge knows by name is a program it starts, also instead of the one
    // the app asks for.
    let symbolic = &config["symbolic"];
    let listed = symbolic["solver_portfolio"].as_array().into_iter().flatten();
    let named = std::iter::once(&symbolic["solver"]).chain(listed).filter_map(Value::as_str);
    let own = named.filter(|s| !s.is_empty() && !SOLVERS.contains(s));
    found.extend(own.chain(symbolic["solver_command"].as_str().filter(|c| !c.is_empty())).map(|s| power("solver", s)));
    if let Some(vyper) = config["vyper"]["path"].as_str() {
        found.push(power("compiler", vyper));
    }
    if config["ffi"] == true {
        found.push(power("ffi", ""));
    }
    for p in config["fs_permissions"].as_array().into_iter().flatten() {
        let path = p["path"].as_str().unwrap_or("?");
        match p["access"].as_str().unwrap_or(if p["access"] == false { "none" } else { "read-write" }) {
            "none" => {}
            "read" if leads(root, path).starts_with(root) => {}
            "read" => found.push(power("read", path)),
            _ => found.push(power("write", path)),
        }
    }
    // Runs on a fork are cached there.
    if let Some(path) = config["rpc_storage_caching"]["path"].as_str() {
        if !really(root, path).starts_with(really(root, ".")) {
            found.push(power("write", path));
        }
    }
    found.extend(endangered(root, config).into_iter().map(|e| power("delete", e)));
    found
}

/// Whether Forge takes what `solc` names for a release rather than for a program.
fn version(solc: &str) -> bool {
    let v = solc.trim_start_matches("solc:").trim_start_matches(['^', '=', '>', '<', '~', ' ', 'v']);
    let (numbers, rest) = v.split_at(v.find(['-', '+']).unwrap_or(v.len()));
    let number = |n: &str| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit());
    numbers.split('.').count() == 3
        && numbers.split('.').all(number)
        && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
}

/// How much is looked through for comments before giving up, which counts as a power. A link in the project may
/// lead to a whole home folder.
const MOST_FILES: usize = 200_000;
const MOST_BYTES: u64 = 2 << 30;
/// Reading more at once would take the memory; no source is this large.
const LARGEST: u64 = 64 << 20;

/// What a line gives a test beyond the settings, if it is a comment that Forge reads as settings. Forge
/// lets these add folders to write to and name a solver to run; `forge config` shows neither.
fn inline_right(line: &str) -> Option<&str> {
    if let Some((_, set)) = line.split_once("forge-config:") {
        let key = set.replace('-', "_").replace("max_solver_queries", "");
        // An escape could spell either word.
        let gives = key.contains("solver") || key.contains("fs_permissions") || key.contains('\\');
        return gives.then(|| line[line.find("forge-config:").unwrap_or_default()..].trim_end());
    }
    let (_, args) = line.split_once("@custom:halmos")?;
    // Read as a shell reads words, so quotes and backslashes do not hide a flag.
    let flags = args.replace(['"', '\'', '\\'], "").replace("--solver-timeout", "");
    flags.contains("--solver").then(|| line[line.find("@custom:halmos").unwrap_or_default()..].trim_end())
}

/// Device, inode, size, and when it last changed. Unlike the time of modification, that cannot be set.
type Seen = (u64, u64, u64, i64, i64);

/// Whether a file that starts like this can be Solidity at all: a word, a comment or space comes first, and
/// no control character outside a comment. Artifacts and caches, which repeat the comments they were made
/// from, are not, nor are Git's objects, programs and pictures.
fn may_be_source(start: &[u8]) -> bool {
    let space = |b: u8| matches!(b, b' ' | 0x09..=0x0d);
    // 0xef begins a byte order mark.
    let first = start.first().is_some_and(|b| space(*b) || b.is_ascii_alphabetic() || b"_$/\xef".contains(b));
    first && !start.iter().take_while(|b| **b != b'/').any(|b| *b < b' ' && !space(*b))
}

/// The comments of one file that give tests more. Large libraries have tens of thousands of files, and this
/// is asked before every build, so what was found is kept until the file changes. `None` for what is
/// no source, however large.
fn rights_in(path: &Path, m: &std::fs::Metadata) -> Option<Vec<String>> {
    static KNOWN: Mutex<Option<HashMap<Seen, Option<Vec<String>>>>> = Mutex::new(None);
    let key = (m.dev(), m.ino(), m.len(), m.ctime(), m.ctime_nsec());
    if let Some(known) = KNOWN.lock().unwrap().as_ref().and_then(|k| k.get(&key)) {
        return known.clone();
    }
    let read = || {
        let mut file = std::fs::File::open(path).ok()?;
        let mut bytes = vec![];
        file.by_ref().take(5).read_to_end(&mut bytes).ok()?;
        if !may_be_source(&bytes) {
            return Some(None);
        }
        if m.len() > LARGEST {
            return Some(Some(vec!["too large to look through".into()]));
        }
        file.read_to_end(&mut bytes).ok()?;
        let holds = |word: &str| memchr::memmem::find(&bytes, word.as_bytes()).is_some();
        if !holds("forge-config:") && !holds("@custom:halmos") {
            return Some(Some(vec![]));
        }
        let text = String::from_utf8_lossy(&bytes);
        Some(Some(text.lines().filter_map(inline_right).map(String::from).collect()))
    };
    let Some(found): Option<Option<Vec<String>>> = read() else { return Some(vec![]) };
    // A file changed in the last moment may change again within the same tick of the clock.
    let settled =
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).is_ok_and(|now| now.as_secs() as i64 - m.ctime() > 2);
    if settled {
        let mut known = KNOWN.lock().unwrap();
        let known = known.get_or_insert_with(HashMap::new);
        if known.len() > 2 * MOST_FILES {
            known.clear();
        }
        known.insert(key, found.clone());
    }
    found
}

/// The comments in the project's files that give tests more than its settings do. Any file may be
/// imported, whatever its name and also from `node_modules`, a build folder or `.git`, so none is left out by
/// its place. 100,000 files take about 0.3 seconds.
fn inline_powers(root: &Path, config: Option<&Value>) -> Vec<Power> {
    inline_powers_within(root, config, MOST_FILES, MOST_BYTES)
}

fn inline_powers_within(root: &Path, config: Option<&Value>, most_files: usize, most_bytes: u64) -> Vec<Power> {
    // Alone, whatever was found by then: that depends on the order in which the system lists files, and trust
    // would come and go with it.
    let too_much = || vec![power("comment", "more files than can be looked through")];
    let mut dirs = vec![root.to_path_buf()];
    // Sources may be kept outside the project.
    for key in ["src", "test", "script", "libs"] {
        let value = config.map(|c| &c[key]);
        let many = value.and_then(Value::as_array).into_iter().flatten();
        let outside = value.into_iter().chain(many).filter_map(Value::as_str);
        dirs.extend(outside.map(|p| really(root, p)).filter(|p| !p.starts_with(root) && p.is_dir()));
    }
    let (mut found, mut seen, mut files, mut bytes) = (vec![], HashSet::new(), 0, 0);
    while let Some(dir) = dirs.pop() {
        // Links are followed, each folder once.
        if !dir.canonicalize().is_ok_and(|d| seen.insert(d)) {
            continue;
        }
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            files += 1;
            if files > most_files {
                return too_much();
            }
            match std::fs::metadata(&path) {
                Ok(m) if m.is_dir() => dirs.push(path),
                Ok(m) if m.is_file() => {
                    let Some(rights) = rights_in(&path, &m) else { continue };
                    bytes += m.len().min(LARGEST);
                    if bytes > most_bytes {
                        return too_much();
                    }
                    let name = path.strip_prefix(root).unwrap_or(&path).display().to_string();
                    found.extend(rights.into_iter().map(|r| power("comment", format!("{name}: {r}"))));
                }
                _ => {}
            }
        }
    }
    found.sort_by(|a, b| a.value.cmp(&b.value));
    found.dedup();
    found
}

/// Programs that a repository's own settings make Git run. `git clone` never brings these along, but an
/// archive or a copied folder does.
fn git_programs(root: &Path) -> Vec<Power> {
    let Ok(text) = std::fs::read_to_string(root.join(".git/config")) else { return vec![] };
    let mut section = String::new();
    let mut found = vec![];
    for line in text.lines().map(str::trim) {
        if let Some(name) = line.strip_prefix('[') {
            section = name.split([']', ' ', '.']).next().unwrap_or_default().to_ascii_lowercase();
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        let (key, value) = (key.trim().to_ascii_lowercase(), value.trim().trim_matches('"'));
        let runs = match (section.as_str(), key.as_str()) {
            ("core", "fsmonitor") => {
                !matches!(value.to_ascii_lowercase().as_str(), "true" | "false" | "1" | "0" | "yes" | "no" | "on" | "off" | "")
            }
            ("core", "sshcommand" | "pager" | "editor" | "askpass" | "gitproxy") => true,
            // Git LFS writes its filters here for every repository that uses it.
            ("filter", "clean" | "smudge" | "process") => !value.starts_with("git-lfs") && !value.starts_with("git lfs"),
            ("diff", "external" | "command" | "textconv") => true,
            // Another file may hold any of these.
            ("include" | "includeif", "path") => true,
            _ => false,
        };
        if runs {
            found.push(power("git", format!("{section}.{key} = {value}")));
        }
    }
    found
}

/// Variables of the project's `.env` that could change how programs are started. Only their names are told.
fn env_powers(root: &Path) -> Vec<Power> {
    let text = dotenv(root).unwrap_or_default();
    let mut names: Vec<&str> = dotenv_names(&text).filter(|n| starts_programs(n)).collect();
    names.sort_unstable();
    names.dedup();
    names.into_iter().map(|n| power("env", n)).collect()
}

impl Studio {
    /// The open project's powers now, and whether the user has agreed to all of them.
    pub(crate) fn trust_status(&self) -> Result<Value> {
        let root = self.project_root()?;
        let config = match self.forge_config() {
            Err(e @ (StudioError::ToolMissing(_) | StudioError::Cancelled)) => return Err(e),
            c => c.ok(),
        };
        let mut powers = powers_of(&root, config.as_ref());
        powers.extend(inline_powers(&root, config.as_ref()));
        powers.extend(git_programs(&root));
        powers.extend(env_powers(&root));
        let agreed = self.load(STORE)?.get(root.to_string_lossy().as_ref()).cloned();
        let agreed: Option<Vec<Power>> = agreed.and_then(|v| serde_json::from_value(v).ok());
        // What the app keeps in its own folder it has made itself, but its settings may have been changed.
        let ours = self.cfg.data_dir.canonicalize().is_ok_and(|d| root.starts_with(d)) && powers.is_empty();
        let trusted = ours || agreed.is_some_and(|a| powers.iter().all(|p| a.contains(p)));
        Ok(json!({ "root": root, "trusted": trusted, "powers": powers }))
    }

    pub(crate) fn trust_project(&self, p: Trust) -> Result<Value> {
        // Only the project on screen can have been judged.
        if self.project_root()? != p.root {
            return Err(StudioError::BadRequest("Another project has been opened meanwhile".into()));
        }
        self.agree(&p.root, &p.powers)?;
        self.trust_status()
    }

    /// Refuses what would make Forge empty folders that are not its own, also in a trusted project: whoever
    /// trusts its code has not agreed to lose files.
    pub(crate) fn refuse_to_empty(&self) -> Result<()> {
        let root = self.project_root()?;
        let found = endangered(&root, &self.forge_config()?);
        if found.is_empty() {
            return Ok(());
        }
        Err(StudioError::BadRequest(format!(
            "Not run: Forge would first delete everything in folders that are not its own to empty. In foundry.toml: {}. \
             Point them to folders inside the project that hold nothing else.",
            found.join(", ")
        )))
    }

    /// For a project the app has just written.
    pub(crate) fn trust_own(&self) -> Result<()> {
        let root = self.project_root()?;
        let config = self.forge_config().ok();
        let mut powers = powers_of(&root, config.as_ref());
        powers.extend(inline_powers(&root, config.as_ref()));
        powers.extend(env_powers(&root));
        self.agree(&root, &powers)
    }

    fn agree(&self, root: &Path, powers: &[Power]) -> Result<()> {
        let mut all = self.load(STORE)?.as_object().cloned().unwrap_or_default();
        all.insert(root.to_string_lossy().into_owned(), json!(powers));
        self.save(STORE, &json!(all))
    }

    /// Refuses to run anything of a project that is not trusted. Its settings are read again each time, as
    /// they may have changed since.
    pub(crate) fn require_trust(&self) -> Result<()> {
        let status = match self.trust_status() {
            // The caller says better than this what is missing.
            Err(StudioError::NoProject) => return Ok(()),
            s => s?,
        };
        if status["trusted"] == true {
            return Ok(());
        }
        Err(StudioError::Untrusted(status))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(config: Value) -> Vec<String> {
        powers_of(Path::new("/home/me/p"), Some(&config))
            .into_iter()
            .map(|p| format!("{} {}", p.kind, p.value).trim().into())
            .collect()
    }

    #[test]
    fn powers_are_what_goes_beyond_solidity() {
        let plain =
            json!({ "ffi": false, "solc": "0.8.30", "vyper": {}, "fs_permissions": [{ "access": "read", "path": "out" }] });
        assert!(kinds(plain).is_empty());
        for solc in ["solc:0.8.30", "^0.8.20", ">=0.8.0", "v0.8.1"] {
            assert!(kinds(json!({ "ffi": false, "solc": solc })).is_empty(), "{solc}");
        }
        let all = json!({ "ffi": true, "solc": "./comp", "vyper": { "path": "v" }, "fs_permissions": [
            { "access": "read-write", "path": "./" }, { "access": true, "path": "x" }, { "access": "read", "path": "../other" },
            { "access": "read", "path": "a/../b" }, { "access": "none", "path": "/" }, { "access": "write", "path": "/etc" } ] });
        assert_eq!(kinds(all), ["compiler ./comp", "compiler v", "ffi", "write ./", "write x", "read ../other", "write /etc"]);
        assert_eq!(kinds(json!({ "ffi": false, "solc": "comp" })), ["compiler comp"], "looked up in PATH");
    }

    #[test]
    fn what_is_not_understood_is_a_power() {
        for config in [json!({}), json!({ "foreign_function": true }), json!({ "ffi": "yes" }), Value::Null] {
            assert_eq!(kinds(config), ["unreadable"]);
        }
        assert_eq!(powers_of(Path::new("/p"), None), [power("unreadable", "")]);
    }

    #[test]
    fn a_version_is_not_a_program() {
        for v in ["0.8.30", "solc:0.9.0", "=0.8.1", "0.8.0+commit.c7dfd78e", "0.9.0-nightly.1"] {
            assert!(version(v), "{v}");
        }
        for p in ["8/comp", "0.8.30/../x", "0x", "0.8", "solar:0.3.0", "solar", "./0.8.30", "1.2.3-a/b"] {
            assert!(!version(p), "{p}");
        }
    }

    #[test]
    fn programs_the_settings_name() {
        let all = json!({ "ffi": false, "compilation_restrictions": [{ "paths": "a", "compiler": "./c" },
                { "paths": "b", "compiler": "solc" }, { "paths": "c", "compiler": "0.8.30" }, { "paths": "d", "compiler": null }],
            "external_compilers": [{ "id": "x", "command": "bin/adapter" }],
            "symbolic": { "solver": "z3", "solver_portfolio": ["cvc5", "./p"], "solver_command": "./s -in" },
            "rpc_storage_caching": { "path": "/elsewhere" } });
        assert_eq!(kinds(all), ["compiler ./c", "compiler bin/adapter", "solver ./p", "solver ./s -in", "write /elsewhere"]);
        let plain = json!({ "ffi": false, "symbolic": { "solver": "cvc5" }, "rpc_storage_caching": { "path": "cache/rpc" } });
        assert!(kinds(plain).is_empty());
    }

    #[test]
    fn comments_that_give_tests_more() {
        for line in [
            "/// forge-config: default.symbolic.solver = \"./x\"",
            " * forge-config: ci.symbolic.solver-command = \"x\"",
            "/// forge-config: default.symbolic.solver_portfolio = [\"x\"]",
            "/// forge-config: default.fs_permissions = [{ access = \"read-write\", path = \"/\" }]",
            "/// forge-config: default.\"fs\\u005fpermissions\" = []",
            "/// @custom:halmos --solver-command './x'",
            "/// @custom:halmos --array-lengths a=1 --sol\"ver\" x",
        ] {
            assert!(inline_right(line).is_some(), "{line}");
        }
        for line in [
            "/// forge-config: default.fuzz.runs = 5",
            "/// forge-config: default.symbolic.max_solver_queries = 5",
            "/// @custom:halmos --solver-timeout-assertion 0 --loop 3",
            "// the solver of fs_permissions",
        ] {
            assert_eq!(inline_right(line), None, "{line}");
        }
    }

    #[test]
    fn a_changed_file_is_read_again() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("A.sol");
        let found = || inline_powers(dir.path(), None).len();
        let write = |text: &str| {
            std::fs::write(&file, text).unwrap();
            // The time a project can set is put back to what it was.
            std::fs::File::open(&file).unwrap().set_modified(std::time::UNIX_EPOCH).unwrap();
        };
        write("// default.symbolic.solver = 1");
        assert_eq!(found(), 0);
        std::thread::sleep(std::time::Duration::from_millis(3100));
        assert_eq!((found(), found()), (0, 0)); // kept now
        write("/// forge-config: a.solver = 12");
        assert_eq!(found(), 1);
    }

    #[test]
    fn what_cannot_be_solidity_is_left_out_wherever_it_is() {
        for start in ["pragma", "// SPDX", "/*\u{1}", "\n\ncon", "\u{feff}pragma", "_", "/"] {
            assert!(may_be_source(&start.as_bytes()[..start.len().min(5)]), "{start:?}");
        }
        for start in [&b""[..], b"{\"abi", b"[1]", b"x\x01\x95", b"PACK\0", b"\xfftOc", b"\x7fELF\x02", b"\x89PNG\r", b"!<arc"] {
            assert!(!may_be_source(start), "{start:?}");
        }
        let dir = tempfile::tempdir().unwrap();
        let write = |name: &str, start: &[u8], size: u64| {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, start).unwrap();
            // With a hole, so that it takes no space.
            std::fs::File::options().write(true).open(&path).unwrap().set_len(size.max(start.len() as u64)).unwrap();
        };
        let found = || inline_powers(dir.path(), None).into_iter().map(|p| p.value).collect::<Vec<_>>();
        // The name of a build's file changes with every build.
        write("out/build-info/1.json", b"{ \"forge-config: a.solver = 1\"", LARGEST + 1);
        write(".git/objects/aa/bb", b"x\x01 forge-config: a.solver = 1", 0);
        assert!(found().is_empty());
        write("src/Large.sol", b"contract A {}", LARGEST + 1);
        write(".git/objects/aa/B.sol", b"/// forge-config: a.solver = 1", 0);
        assert_eq!(found(), [".git/objects/aa/B.sol: forge-config: a.solver = 1", "src/Large.sol: too large to look through"]);
    }

    #[test]
    fn too_much_to_look_through_is_one_answer_that_stays() {
        let dir = tempfile::tempdir().unwrap();
        let found = |files, bytes| inline_powers_within(dir.path(), None, files, bytes);
        let write =
            |n: usize| std::fs::write(dir.path().join(format!("{n}.sol")), format!("/// forge-config: a.solver = {n}")).unwrap();
        (0..10).for_each(write);
        assert_eq!(found(10, 1000).len(), 10);
        let too_much = [power("comment", "more files than can be looked through")];
        assert_eq!((found(9, 1000), found(10, 100)), (too_much.to_vec(), too_much.to_vec()));
        // What was agreed to still covers it after a build has added files.
        write(10);
        assert_eq!(found(9, 1000), too_much);
    }

    #[test]
    fn git_settings_that_run_programs() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join(".git")).unwrap();
        let read = |text: &str| {
            std::fs::write(dir.path().join(".git/config"), text).unwrap();
            git_programs(dir.path()).into_iter().map(|p| p.value).collect::<Vec<_>>()
        };
        let usual = "[core]\n\trepositoryformatversion = 0\n\tfsmonitor = true\n[remote \"origin\"]\n\turl = x\n[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n";
        assert!(read(usual).is_empty());
        assert_eq!(
            read("[Core]\n fsMonitor = \"./x.sh\"\n[filter \"a\"]\nsmudge=./y\n[include]\npath = ../z\n"),
            ["core.fsmonitor = ./x.sh", "filter.smudge = ./y", "include.path = ../z"]
        );
    }
}
