//! The files of an audit: `audit/audit.json` in the project, and hashes that tie results to sources.

use crate::{Result, Studio, StudioError};
use ring::digest::{digest, SHA256};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const FILE: &str = "audit/audit.json";
const MAX_FILE: u64 = 4 << 20;

#[derive(Deserialize)]
pub struct Save {
    /// The project the text belongs to. Another may have been opened since it was typed.
    root: PathBuf,
    text: String,
}

fn solidity(dir: &Path, root: &Path, depth: usize, out: &mut BTreeMap<String, String>) {
    for e in dir.read_dir().into_iter().flatten().flatten() {
        // Links are not followed: they may lead out of the project, or in circles.
        let Ok(kind) = e.file_type() else { continue };
        let path = e.path();
        if kind.is_dir() && depth < 16 {
            solidity(&path, root, depth + 1, out);
        } else if kind.is_file()
            && path.extension().is_some_and(|x| x == "sol")
            && e.metadata().is_ok_and(|m| m.len() <= MAX_FILE)
        {
            let (Ok(bytes), Ok(rel)) = (std::fs::read(&path), path.strip_prefix(root)) else { continue };
            let hash = digest(&SHA256, &bytes).as_ref().iter().fold(String::new(), |s, b| s + &format!("{b:02x}"));
            out.insert(rel.to_string_lossy().into_owned(), hash);
        }
    }
}

impl Studio {
    /// SHA-256 of every Solidity file under the source folder, by path.
    pub(crate) fn audit_sources(&self) -> Result<Value> {
        let root = self.project_root()?;
        let config = self.forge_config().unwrap_or(Value::Null);
        let mut out = BTreeMap::new();
        if let Ok(src) = self.resolve(config["src"].as_str().unwrap_or("src")) {
            solidity(&src, &root, 0, &mut out);
        }
        Ok(json!(out))
    }

    pub(crate) fn audit_save(&self, p: Save) -> Result<Value> {
        if self.project_root()? != p.root {
            return Err(StudioError::BadRequest(
                "Another project is open now, so the last change to the audit was not saved".into(),
            ));
        }
        let path = self.resolve(FILE)?;
        let part = self.resolve("audit/.audit.json.part")?;
        std::fs::create_dir_all(path.parent().unwrap_or(&p.root))?;
        // Never half a file, whatever happens.
        std::fs::write(&part, p.text)?;
        std::fs::rename(part, path)?;
        Ok(Value::Null)
    }
}
