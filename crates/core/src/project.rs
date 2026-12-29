use crate::{Result, Studio, StudioError};
use include_dir::{include_dir, Dir};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::fs::File;
use std::io::Write;
use std::os::unix::fs::{fchown, MetadataExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub(crate) static SAMPLES: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../samples");
const SKIP: [&str; 6] = [".git", "node_modules", "out", "cache", "broadcast", "target"];
const MAX_FILE: u64 = 4 * 1024 * 1024;

#[derive(Serialize)]
pub struct Sample {
    id: String,
    title: String,
    description: String,
}

/// A sample is any embedded directory with a `sample.json`; `_lib` holds vendored dependencies.
pub fn samples() -> Vec<Sample> {
    let mut v: Vec<Sample> = SAMPLES
        .dirs()
        .filter_map(|d| {
            let meta = d.get_file(d.path().join("sample.json"))?;
            let m: Value = serde_json::from_slice(meta.contents()).ok()?;
            Some(Sample {
                id: d.path().to_string_lossy().into_owned(),
                title: m["title"].as_str()?.into(),
                description: m["description"].as_str()?.into(),
            })
        })
        .collect();
    v.sort_by(|a, b| (a.id != "starter", &a.id).cmp(&(b.id != "starter", &b.id)));
    v
}

pub(crate) fn extract(dir: &Dir, strip: &Path, to: &Path) -> std::io::Result<()> {
    for f in dir.files() {
        let rel = f.path().strip_prefix(strip).unwrap_or(f.path());
        if rel == Path::new("sample.json") {
            continue;
        }
        let dest = to.join(rel);
        std::fs::create_dir_all(dest.parent().unwrap())?;
        std::fs::write(dest, f.contents())?;
    }
    dir.dirs().try_for_each(|d| extract(d, strip, to))
}

#[derive(Deserialize)]
pub struct Create {
    sample: String,
    parent: PathBuf,
    name: String,
}

#[derive(Deserialize)]
pub struct Open {
    pub(crate) path: PathBuf,
}

#[derive(Deserialize)]
pub struct Rel {
    path: String,
}

#[derive(Deserialize)]
pub struct WriteFile {
    path: String,
    content: String,
}

#[derive(Deserialize)]
pub struct Rename {
    from: String,
    to: String,
}

#[derive(Deserialize)]
pub struct Search {
    query: String,
}

#[derive(Serialize)]
struct Entry {
    name: String,
    path: String,
    /// A hidden folder that holds too much to be listed, such as the packages of a Python environment.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    many: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    children: Option<Vec<Entry>>,
}

const MOST_HIDDEN: usize = 1000;

/// Names that begin with a dot, but for `.github`: listed, and not searched, as they often hold keys.
fn hidden(name: &str) -> bool {
    name.starts_with('.') && name != ".github"
}

/// Whether there are more than `left` files and folders in `dir`. Looks no further than that.
fn more_than(dir: &Path, left: &mut usize) -> bool {
    dir.read_dir().into_iter().flatten().flatten().any(|e| {
        let Some(rest) = left.checked_sub(1) else { return true };
        *left = rest;
        e.file_type().is_ok_and(|t| t.is_dir()) && more_than(&e.path(), left)
    })
}

fn tree(dir: &Path, root: &Path, depth: usize, all: bool) -> Vec<Entry> {
    let Ok(rd) = dir.read_dir() else { return vec![] };
    let mut v: Vec<Entry> = rd
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            // file_type() does not follow symlinks, so cycles are impossible.
            let ft = e.file_type().ok()?;
            if SKIP.contains(&name.as_str()) || (!all && hidden(&name)) {
                return None;
            }
            let path = e.path().strip_prefix(root).ok()?.to_string_lossy().into_owned();
            let many = ft.is_dir() && hidden(&name) && more_than(&e.path(), &mut { MOST_HIDDEN });
            let children = (ft.is_dir() && depth < 12).then(|| if many { vec![] } else { tree(&e.path(), root, depth + 1, all) });
            Some(Entry { name, path, many, children })
        })
        .collect();
    v.sort_by(|a, b| (a.children.is_none(), a.name.to_lowercase()).cmp(&(b.children.is_none(), b.name.to_lowercase())));
    v
}

/// Writes beside the file and renames, so that a crash or a full disk leaves the old text whole. A link stays
/// one, permissions are kept, and a file that may not be written to is left alone.
fn replace(path: &Path, content: &[u8]) -> Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    // The caller has made sure that a link leads into the project.
    let path = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let old = match path.metadata() {
        Ok(m) if !m.is_file() => return Err(StudioError::BadRequest("Not a file".into())),
        // Renaming over a file asks only about its folder.
        Ok(m) => File::options().write(true).open(&path).map(|_| Some(m))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let tmp = path.with_file_name(format!(".studio-save-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let mut options = File::options();
    // Nobody else may read it before it has the permissions of the file it replaces.
    options.write(true).create_new(true).mode(if old.is_some() { 0o600 } else { 0o666 });
    let created = options.open(&tmp);
    // The folder takes no new files, but this one may be written to: better in place than not at all.
    if old.is_some() && created.as_ref().is_err_and(|e| e.kind() == std::io::ErrorKind::PermissionDenied) {
        return Ok(std::fs::write(&path, content)?);
    }
    let written = created.and_then(|mut file| {
        if let Some(m) = &old {
            // Each by itself: the group can be kept if the user is in it, another owner only by root.
            let _ = fchown(&file, None, Some(m.gid()));
            let _ = fchown(&file, Some(m.uid()), None);
            file.set_permissions(m.permissions())?;
        }
        file.write_all(content)?;
        file.sync_all()?;
        std::fs::rename(&tmp, &path)
    });
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    Ok(written?)
}

thread_local! {
    static HELD: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
}
/// While it exists, this thread's project is the given one, whatever is opened meanwhile. A request that runs
/// several programs would otherwise start the later ones in a project that nobody was asked about.
pub(crate) struct Held;
pub(crate) fn hold(root: PathBuf) -> Held {
    HELD.set(Some(root));
    Held
}
impl Drop for Held {
    fn drop(&mut self) {
        HELD.set(None);
    }
}

impl Studio {
    /// Of the request that runs on this thread; see `hold`.
    pub(crate) fn project_root(&self) -> Result<PathBuf> {
        HELD.with_borrow(Clone::clone).map_or_else(|| self.open_root(), Ok)
    }

    /// The one that is open now.
    pub(crate) fn open_root(&self) -> Result<PathBuf> {
        self.project.lock().unwrap().clone().ok_or(StudioError::NoProject)
    }

    /// Maps a project-relative path to disk, refusing `..`, absolute paths and symlink escapes.
    pub(crate) fn resolve(&self, rel: &str) -> Result<PathBuf> {
        let root = self.project_root()?;
        let escape = || StudioError::PathEscape(rel.into());
        let p = Path::new(rel);
        if rel.is_empty() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
            return Err(escape());
        }
        let full = root.join(p);
        let mut probe = full.as_path();
        while std::fs::symlink_metadata(probe).is_err() {
            probe = probe.parent().ok_or_else(escape)?;
        }
        // canonicalize also fails for dangling symlinks, which would otherwise be written through.
        if !probe.canonicalize().map_err(|_| escape())?.starts_with(&root) {
            return Err(escape());
        }
        Ok(full)
    }

    pub(crate) fn project_create(self: &std::sync::Arc<Self>, p: Create) -> Result<Value> {
        let valid = !p.name.is_empty()
            && !p.name.starts_with('.')
            && p.name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
        if !valid {
            return Err(StudioError::BadRequest("Project names may use letters, digits, '-', '_' and '.'".into()));
        }
        let sample = SAMPLES
            .get_dir(&p.sample)
            .filter(|_| !p.sample.starts_with('_'))
            .ok_or_else(|| StudioError::BadRequest(format!("unknown sample `{}`", p.sample)))?;
        let dest = p.parent.join(&p.name);
        if dest.exists() {
            return Err(StudioError::BadRequest(format!("{} already exists", dest.display())));
        }
        std::fs::create_dir_all(&dest)?;
        extract(sample, sample.path(), &dest)?;
        if let Some(lib) = SAMPLES.get_dir("_lib") {
            extract(lib, lib.path(), &dest.join("lib"))?;
        }
        let project = self.project_open(Open { path: dest })?;
        self.trust_own()?;
        Ok(project)
    }

    pub(crate) fn project_open(&self, p: Open) -> Result<Value> {
        let root = p.path.canonicalize().map_err(|_| StudioError::BadRequest(format!("{} does not exist", p.path.display())))?;
        if !root.join("foundry.toml").is_file() {
            return Err(StudioError::BadRequest(format!("{} is not a Foundry project (no foundry.toml)", root.display())));
        }
        *self.project.lock().unwrap() = Some(root.clone());
        self.lsp.stop();
        self.vars_forget();
        let mut recent: Vec<Value> = self.load("recent")?.as_array().cloned().unwrap_or_default();
        recent.retain(|r| r != &json!(root));
        recent.insert(0, json!(root));
        recent.truncate(10);
        self.save("recent", &json!(recent))?;
        // Best effort: without forge the project still opens for editing.
        let cfg = self.forge_config().unwrap_or(Value::Null);
        Ok(json!({
            "root": root,
            "name": root.file_name().map(|n| n.to_string_lossy()),
            "src": cfg["src"].as_str().unwrap_or("src"),
            "test": cfg["test"].as_str().unwrap_or("test"),
        }))
    }

    pub(crate) fn project_close(&self) -> Result<Value> {
        *self.project.lock().unwrap() = None;
        self.lsp.stop();
        self.vars_forget();
        Ok(Value::Null)
    }

    pub(crate) fn project_tree(&self) -> Result<Value> {
        let root = self.project_root()?;
        Ok(json!(tree(&root, &root, 0, true)))
    }

    pub(crate) fn project_read(&self, p: Rel) -> Result<Value> {
        let path = self.resolve(&p.path)?;
        let meta = path.metadata()?;
        // Reading a pipe would wait for ever.
        if !meta.is_file() {
            return Err(StudioError::BadRequest("Not a file".into()));
        }
        if meta.len() > MAX_FILE {
            return Err(StudioError::BadRequest("File is larger than 4 MB".into()));
        }
        String::from_utf8(std::fs::read(path)?).map(Value::String).map_err(|_| StudioError::BadRequest("Not a text file".into()))
    }

    pub(crate) fn project_write(&self, p: WriteFile) -> Result<Value> {
        let path = self.resolve(&p.path)?;
        if let Some(d) = path.parent() {
            std::fs::create_dir_all(d)?;
        }
        replace(&path, p.content.as_bytes())?;
        Ok(Value::Null)
    }

    pub(crate) fn project_mkdir(&self, p: Rel) -> Result<Value> {
        std::fs::create_dir_all(self.resolve(&p.path)?)?;
        Ok(Value::Null)
    }

    pub(crate) fn project_rename(&self, p: Rename) -> Result<Value> {
        let (from, to) = (self.resolve(&p.from)?, self.resolve(&p.to)?);
        if to.exists() {
            return Err(StudioError::BadRequest(format!("{} already exists", p.to)));
        }
        if let Some(d) = to.parent() {
            std::fs::create_dir_all(d)?;
        }
        std::fs::rename(from, to)?;
        Ok(Value::Null)
    }

    pub(crate) fn project_delete(&self, p: Rel) -> Result<Value> {
        let path = self.resolve(&p.path)?;
        if std::fs::symlink_metadata(&path)?.is_dir() {
            std::fs::remove_dir_all(path)?;
        } else {
            std::fs::remove_file(path)?;
        }
        Ok(Value::Null)
    }

    pub(crate) fn project_search(&self, p: Search) -> Result<Value> {
        let root = self.project_root()?;
        let needle = p.query.to_lowercase();
        let mut hits = vec![];
        if needle.is_empty() {
            return Ok(json!(hits));
        }
        fn walk(entries: Vec<Entry>, f: &mut dyn FnMut(&str) -> bool) -> bool {
            entries.into_iter().all(|e| match e.children {
                Some(c) => e.path == "lib" || walk(c, f),
                None => f(&e.path),
            })
        }
        // What a `.env` holds must not turn up in results.
        walk(tree(&root, &root, 0, false), &mut |path| {
            // `resolve` refuses links that lead out of the project.
            if let Some(full) = self.resolve(path).ok().filter(|f| f.metadata().is_ok_and(|m| m.is_file() && m.len() < 1 << 20)) {
                if let Ok(text) = std::fs::read_to_string(full) {
                    for (i, l) in text.lines().enumerate().filter(|(_, l)| l.to_lowercase().contains(&needle)) {
                        hits.push(json!({ "path": path, "line": i + 1, "text": l.trim().chars().take(200).collect::<String>() }));
                    }
                }
            }
            hits.len() < 300
        });
        Ok(json!(hits))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::os::unix::fs::{symlink, PermissionsExt};

    fn mode(p: &Path) -> u32 {
        p.metadata().unwrap().permissions().mode() & 0o7777
    }

    #[test]
    fn a_hidden_folder_is_listed_unless_it_holds_very_much() {
        let dir = tempfile::tempdir().unwrap();
        let fill = |name: &str, files: usize| {
            std::fs::create_dir_all(dir.path().join(name)).unwrap();
            (0..files).for_each(|n| std::fs::write(dir.path().join(format!("{name}/{n}")), "").unwrap());
        };
        fill(".venv/lib", MOST_HIDDEN);
        fill(".small", MOST_HIDDEN);
        fill("many", MOST_HIDDEN + 1);
        std::fs::write(dir.path().join(".env.example"), "").unwrap();
        let found = tree(dir.path(), dir.path(), 0, true);
        let found: Vec<_> = found.iter().map(|e| (e.name.as_str(), e.many, e.children.as_ref().map(Vec::len))).collect();
        let all = [
            (".small", false, Some(MOST_HIDDEN)),
            (".venv", true, Some(0)),
            ("many", false, Some(MOST_HIDDEN + 1)),
            (".env.example", false, None),
        ];
        assert_eq!(found, all);
    }

    #[test]
    fn a_file_is_replaced_whole_and_stays_what_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let (file, link) = (dir.path().join("A.sol"), dir.path().join("link.sol"));
        std::fs::write(&file, "old").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o750)).unwrap();
        symlink("A.sol", &link).unwrap();
        // Whoever had it open still reads all of the old text: nothing was cut off in place.
        let mut before = File::open(&file).unwrap();
        replace(&link, b"new").unwrap();
        let mut held = String::new();
        before.read_to_string(&mut held).unwrap();
        assert_eq!((held.as_str(), std::fs::read_to_string(&file).unwrap().as_str()), ("old", "new"));
        assert!(link.symlink_metadata().unwrap().is_symlink() && mode(&file) == 0o750);
        // A new one gets what any new file gets.
        std::fs::write(dir.path().join("plain"), "").unwrap();
        replace(&dir.path().join("B.sol"), b"b").unwrap();
        assert_eq!(mode(&dir.path().join("B.sol")), mode(&dir.path().join("plain")));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 4, "nothing is left beside them");
    }

    #[test]
    fn what_may_not_be_written_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("A.sol");
        std::fs::write(&file, "old").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o444)).unwrap();
        assert!(replace(&file, b"new").is_err());
        assert!(replace(dir.path(), b"new").is_err(), "a folder is no file");
        assert_eq!((std::fs::read_to_string(&file).unwrap().as_str(), mode(&file)), ("old", 0o444));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);

        // A folder that takes no new files does not stop a file in it from being saved.
        let permit = |p: &Path, mode| std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).unwrap();
        permit(&file, 0o644);
        permit(dir.path(), 0o555);
        let saved = replace(&file, b"new");
        permit(dir.path(), 0o755);
        saved.unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
    }
}
