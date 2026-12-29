//! The third-party notices that packaging/licenses.py writes into the AppImage.

use crate::{Result, StudioError};
use serde_json::{json, Value};
use std::path::Path;

/// `text` is null when the app does not run from an AppImage, which is the only place they exist.
pub fn read(appdir: Option<&Path>) -> Result<Value> {
    let Some(dir) = appdir else { return Ok(json!({ "text": null })) };
    let path = dir.join("usr/share/doc/foundry-studio/THIRD-PARTY-NOTICES.txt");
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(json!({ "text": text })),
        // APPDIR is also set for programs started from someone else's AppImage.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({ "text": null })),
        Err(e) => Err(StudioError::BadRequest(format!("cannot read {}: {e}", path.display()))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notices_come_from_the_appimage_only() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(None).unwrap()["text"], Value::Null);
        assert_eq!(read(Some(dir.path())).unwrap()["text"], Value::Null);
        let doc = dir.path().join("usr/share/doc/foundry-studio");
        std::fs::create_dir_all(&doc).unwrap();
        std::fs::write(doc.join("THIRD-PARTY-NOTICES.txt"), "MIT\n").unwrap();
        assert_eq!(read(Some(dir.path())).unwrap()["text"], "MIT\n");
    }
}
