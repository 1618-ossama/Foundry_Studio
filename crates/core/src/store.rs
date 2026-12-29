//! Small JSON documents under the data directory: settings, layouts, saved simulations, history.

use crate::{Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs::OpenOptions;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;

#[derive(Deserialize)]
pub struct Key {
    key: String,
}

#[derive(Deserialize)]
pub struct Entry {
    key: String,
    value: Value,
}

impl Studio {
    fn store_path(&self, key: &str) -> Result<PathBuf> {
        let ok = !key.is_empty() && key.len() <= 64 && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        if !ok {
            return Err(StudioError::BadRequest(format!("invalid store key `{key}`")));
        }
        Ok(self.cfg.data_dir.join(format!("{key}.json")))
    }

    pub(crate) fn load(&self, key: &str) -> Result<Value> {
        match std::fs::read(self.store_path(key)?) {
            // A corrupt file must not brick the app; fall back to defaults.
            Ok(b) => Ok(serde_json::from_slice(&b).unwrap_or(Value::Null)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
            Err(e) => Err(e.into()),
        }
    }

    pub(crate) fn save(&self, key: &str, value: &Value) -> Result<()> {
        let _g = self.store_lock.lock().unwrap();
        let path = self.store_path(key)?;
        let tmp = path.with_extension("tmp");
        // Some hold what is nobody else's business, such as the address of a paid endpoint.
        let mut file = OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
        file.write_all(&serde_json::to_vec_pretty(value)?)?;
        drop(file);
        std::fs::rename(tmp, path)?;
        Ok(())
    }

    pub(crate) fn setting(&self, name: &str) -> Value {
        self.load("settings").ok().and_then(|s| s.get(name).cloned()).unwrap_or(Value::Null)
    }

    pub(crate) fn store_get(&self, p: Key) -> Result<Value> {
        self.load(&p.key)
    }

    /// Storing null removes the document.
    pub(crate) fn store_set(&self, p: Entry) -> Result<Value> {
        // The page may ask for trust, but only through the question it has to put.
        if p.key == "trusted" {
            return Err(StudioError::BadRequest("Trust is given with project.trust".into()));
        }
        if p.value.is_null() {
            match std::fs::remove_file(self.store_path(&p.key)?) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => return Ok(json!(true)),
            }
        }
        self.save(&p.key, &p.value)?;
        Ok(json!(true))
    }
}
