//! The files of an audit, which are in the `audit` folder of the project, and the sources it is about.

use crate::project::replace;
use crate::{Result, Studio, StudioError};
use ring::digest::{digest, SHA256};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const FILE: &str = "audit/audit.json";
/// The version of the code that later ones are compared with.
const KEPT: &str = "audit/baseline.json";
const MAX_FILE: u64 = 4 << 20;
/// Of all sources together, and so of the version that is kept.
const MAX_ALL: usize = 32 << 20;

#[derive(Deserialize)]
pub struct Save {
    /// The project the text belongs to. Another may have been opened since it was typed.
    root: PathBuf,
    text: String,
    /// It is the version to compare with, and not the audit itself. Without text there is none any more.
    #[serde(default)]
    kept: bool,
}

#[derive(Deserialize)]
pub struct Texts {
    /// A folder with another version of the project. Else it is the one that is open.
    from: Option<PathBuf>,
    /// Files of the open project that are needed as well, wherever they are in it.
    #[serde(default)]
    files: Vec<String>,
}

/// Every Solidity file below `dir`, by its path from `root`.
fn solidity<T>(dir: &Path, root: &Path, depth: usize, of: &impl Fn(Vec<u8>) -> T, out: &mut BTreeMap<String, T>) {
    for e in dir.read_dir().into_iter().flatten().flatten() {
        // Links are not followed: they may lead out of the project, or in circles.
        let Ok(kind) = e.file_type() else { continue };
        let path = e.path();
        if kind.is_dir() && depth < 16 {
            solidity(&path, root, depth + 1, of, out);
        } else if kind.is_file()
            && path.extension().is_some_and(|x| x == "sol")
            && e.metadata().is_ok_and(|m| m.len() <= MAX_FILE)
        {
            let (Ok(bytes), Ok(rel)) = (std::fs::read(&path), path.strip_prefix(root)) else { continue };
            out.insert(rel.to_string_lossy().into_owned(), of(bytes));
        }
    }
}

fn hash(bytes: Vec<u8>) -> String {
    digest(&SHA256, &bytes).as_ref().iter().fold(String::new(), |s, b| s + &format!("{b:02x}"))
}

/// The commit that is checked out. Read from Git's own files, as running Git also runs what a project sets up for it.
fn commit(root: &Path) -> Option<String> {
    let small = |p: &Path| {
        std::fs::metadata(p)
            .ok()
            .filter(|m| m.is_file() && m.len() <= MAX_ALL as u64)
            .and_then(|_| std::fs::read_to_string(p).ok())
    };
    let hash = |s: &str| {
        Some(s.trim()).filter(|s| matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())).map(String::from)
    };
    let dot = root.ancestors().map(|d| d.join(".git")).find(|p| p.exists())?;
    // In a submodule or a second working copy it is a file that says where the folder is.
    let dir = if dot.is_dir() { dot } else { dot.parent()?.join(small(&dot)?.strip_prefix("gitdir:")?.trim()) };
    let head = small(&dir.join("HEAD"))?;
    let Some(name) = head.trim().strip_prefix("ref: ").filter(|n| !n.contains("..") && !n.starts_with('/')) else {
        return hash(&head);
    };
    let common = small(&dir.join("commondir")).map_or_else(|| dir.clone(), |c| dir.join(c.trim()));
    let loose = [&dir, &common].into_iter().find_map(|d| small(&d.join(name)).and_then(|s| hash(&s)));
    loose.or_else(|| {
        small(&common.join("packed-refs"))?.lines().find_map(|l| l.strip_suffix(name)?.strip_suffix(' ').and_then(hash))
    })
}

impl Studio {
    /// SHA-256 of every Solidity file under the source folder, by path.
    pub(crate) fn audit_sources(&self) -> Result<Value> {
        let root = self.project_root()?;
        let config = self.forge_config().unwrap_or(Value::Null);
        let mut out = BTreeMap::new();
        if let Ok(src) = self.resolve(config["src"].as_str().unwrap_or("src")) {
            solidity(&src, &root, 0, &hash, &mut out);
        }
        Ok(json!(out))
    }

    /// The text of every Solidity file under the source folder, by path.
    pub(crate) fn audit_texts(&self, p: Texts) -> Result<Value> {
        let root = self.project_root()?;
        let config = self.forge_config().unwrap_or(Value::Null);
        let src = config["src"].as_str().unwrap_or("src");
        let text = |b: Vec<u8>| String::from_utf8_lossy(&b).into_owned();
        let mut out = BTreeMap::new();
        if let Some(from) = &p.from {
            if !from.is_absolute() || !from.is_dir() {
                return Err(StudioError::BadRequest("Give the full path of a folder that exists".into()));
            }
            // The name of the folder may have changed since.
            let mut usual = vec![src, "src", "contracts"];
            usual.dedup();
            let sources = usual.iter().map(|d| from.join(d)).find(|d| d.is_dir());
            let sources = sources.ok_or_else(|| {
                let names: Vec<_> = usual.iter().map(|d| format!("`{d}`")).collect();
                StudioError::BadRequest(format!(
                    "There is no folder {} in there. Choose the top folder of the project.",
                    names.join(" or ")
                ))
            })?;
            solidity(&sources, from, 0, &text, &mut out);
            if out.is_empty() {
                return Err(StudioError::BadRequest(format!("There is no Solidity file in {}", sources.display())));
            }
        } else {
            if let Ok(src) = self.resolve(src) {
                solidity(&src, &root, 0, &text, &mut out);
            }
            for f in p.files.iter().filter(|f| f.ends_with(".sol")) {
                let Ok(path) = self.resolve(f) else { continue };
                if !out.contains_key(f) && path.metadata().is_ok_and(|m| m.is_file() && m.len() <= MAX_FILE) {
                    out.insert(f.clone(), text(std::fs::read(path)?));
                }
            }
        }
        if out.values().map(String::len).sum::<usize>() > MAX_ALL {
            return Err(StudioError::BadRequest("The sources are larger than 32 MB together".into()));
        }
        Ok(json!(out))
    }

    /// The version that was kept to compare with, if there is one.
    pub(crate) fn audit_kept(&self) -> Result<Value> {
        let path = self.resolve(KEPT)?;
        let Ok(meta) = path.metadata() else { return Ok(Value::Null) };
        // JSON needs more room than what is in it.
        if !meta.is_file() || meta.len() > 3 * MAX_ALL as u64 {
            return Err(StudioError::BadRequest(format!("{KEPT} is not a file, or too large")));
        }
        Ok(json!(String::from_utf8_lossy(&std::fs::read(path)?)))
    }

    pub(crate) fn audit_commit(&self) -> Result<Value> {
        Ok(json!(commit(&self.project_root()?)))
    }

    pub(crate) fn audit_save(&self, p: Save) -> Result<Value> {
        if self.project_root()? != p.root {
            return Err(StudioError::BadRequest(
                "Another project is open now, so the last change to the audit was not saved".into(),
            ));
        }
        let path = self.resolve(if p.kept { KEPT } else { FILE })?;
        if p.kept && p.text.is_empty() {
            if path.is_file() {
                std::fs::remove_file(path)?;
            }
            return Ok(Value::Null);
        }
        std::fs::create_dir_all(path.parent().unwrap_or(&p.root))?;
        // Never half a file, whatever happens.
        replace(&path, p.text.as_bytes())?;
        Ok(Value::Null)
    }
}
