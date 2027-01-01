//! What `forge lint` reports, and what a project keeps scanners from reporting.
//!
//! A project can switch off what it does not want to hear, in its settings and by comments in the code. Whoever reviews
//! it has to know that, or an empty list would look like good news. So a scanner is asked twice where there is any of
//! this: as the project wants it, and for everything. What only the second answer has is marked as silenced.

use crate::artifacts::is_dependency;
use crate::forge::{argv, unfamiliar, Env};
use crate::process::strip_ansi;
use crate::{Result, Studio, StudioError};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

/// The project's own sources, and what stands beside them that a build needs.
#[derive(Default)]
pub(crate) struct Sources {
    files: Vec<(PathBuf, String)>,
    /// Dependencies, links and the files at the top, such as `foundry.toml`.
    beside: Vec<PathBuf>,
}

impl Sources {
    pub(crate) fn of(root: &Path) -> Self {
        let mut all = Self::default();
        all.add(root, Path::new(""), &mut 50_000);
        all
    }

    fn add(&mut self, root: &Path, at: &Path, left: &mut usize) {
        for e in root.join(at).read_dir().into_iter().flatten().flatten() {
            let (path, Ok(kind)) = (at.join(e.file_name()), e.file_type()) else { continue };
            if *left == 0 {
                return;
            }
            *left -= 1;
            let top = at.as_os_str().is_empty();
            if kind.is_symlink() || kind.is_dir() && is_dependency(&format!("{}/", path.display())) {
                self.beside.push(path);
            } else if kind.is_dir() {
                if !e.file_name().to_string_lossy().starts_with('.') {
                    self.add(root, &path, left);
                }
            } else if !kind.is_file() {
                // Reading a pipe would wait for ever.
            } else if path.extension().is_some_and(|x| x == "sol") {
                if let Ok(text) = std::fs::read_to_string(e.path()) {
                    self.files.push((path, text));
                }
            } else if top {
                self.beside.push(path);
            }
        }
    }

    pub(crate) fn count(&self, mark: &str) -> usize {
        self.files.iter().map(|(_, text)| text.matches(mark).count()).sum()
    }

    /// The same project in another folder, where comments with `mark` are ordinary ones. Every place stays the same.
    fn without(&self, mark: &str, root: &Path, to: &Path) -> std::io::Result<()> {
        let other = format!("{}_", &mark[..mark.len() - 1]);
        let place = |path: &Path| {
            let path = to.join(path);
            path.parent().map_or(Ok(()), std::fs::create_dir_all).map(|()| path)
        };
        for (path, text) in &self.files {
            std::fs::write(place(path)?, text.replace(mark, &other))?;
        }
        self.beside.iter().try_for_each(|path| symlink(root.join(path), place(path)?))
    }
}

/// Of everything, what is not among the things the project wanted to hear.
pub(crate) fn silenced<T, K: Eq + std::hash::Hash>(all: &[T], wanted: &[T], key: impl Fn(&T) -> K) -> Vec<bool> {
    let wanted: HashSet<K> = wanted.iter().map(&key).collect();
    all.iter().map(|f| !wanted.contains(&key(f))).collect()
}

const MARK: &str = "forge-lint:";

impl Studio {
    /// Findings, most severe first, with those that the project silences. `unread` counts comments that silence something
    /// where it could not be found out what.
    pub(crate) fn forge_lint(&self) -> Result<Value> {
        let root = self.project_root()?;
        let wanted = self.lints(&root, &root, &vec![])?;
        let set = &self.forge_config()?["lint"];
        let limited = ["exclude_lints", "ignore"].iter().any(|k| set[k].as_array().is_some_and(|a| !a.is_empty()));
        let sources = Sources::of(&root);
        let comments = sources.count(MARK);
        if !limited && comments == 0 {
            return Ok(answer(wanted.clone(), &wanted, 0));
        }
        let all: Env = ["FOUNDRY_LINT_EXCLUDE_LINTS", "FOUNDRY_LINT_IGNORE"].map(|k| (k, "[]".to_string())).into();
        if comments > 0 {
            let dir = self.scratch_dir();
            sources.without(MARK, &root, &dir.0)?;
            // Not where a project reaches for files outside of its folder.
            if let Ok(found) = self.lints(&root, &dir.0, &all) {
                return Ok(answer(found, &wanted, 0));
            }
        }
        let found = if limited { self.lints(&root, &root, &all)? } else { wanted.clone() };
        Ok(answer(found, &wanted, comments))
    }

    /// Forge calls everything from high to low a "warning", so the only way to learn the severity is to ask for one at a
    /// time; a run takes about 50 ms. `place` is the project or a copy of it.
    fn lints(&self, root: &Path, place: &Path, env: &Env) -> Result<Vec<Value>> {
        const SEVERITIES: [(&str, &str); 6] =
            [("high", "high"), ("med", "medium"), ("low", "low"), ("info", "info"), ("gas", "gas"), ("code-size", "size")];
        let runs = std::thread::scope(|s| {
            SEVERITIES.map(|(flag, name)| s.spawn(move || self.lint(root, place, env, flag, name))).map(|h| h.join().unwrap())
        });
        let mut found = vec![];
        for run in runs {
            found.extend(run?);
        }
        Ok(found)
    }

    fn lint(&self, root: &Path, place: &Path, env: &Env, flag: &str, severity: &str) -> Result<Vec<Value>> {
        // A thread of its own.
        let _held = crate::project::hold(root.to_path_buf());
        let mut args = argv(&["lint", "--json", "--severity", flag]);
        if place != root {
            args.extend(["--root".into(), place.to_string_lossy().into_owned()]);
        }
        let o = self.forge(args, env)?;
        // One JSON diagnostic per line, on stdout or stderr depending on the release.
        let diagnostics: Vec<Value> = o
            .stdout
            .lines()
            .chain(o.stderr.lines())
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(Value::is_object)
            .collect();
        // "Nothing found" must never mean "nothing understood".
        if diagnostics.iter().any(|v| !v["level"].is_string() || !v["spans"].is_array() || !v["message"].is_string()) {
            return Err(unfamiliar("forge lint"));
        }
        // Source that does not parse is reported in the same format, but it is not a finding.
        let errors: Vec<&str> =
            diagnostics.iter().filter(|v| v["level"] == "error").filter_map(|v| v["rendered"].as_str()).collect();
        if !errors.is_empty() {
            return Err(StudioError::Tool {
                message: "Nothing was scanned: the project does not compile".into(),
                detail: strip_ansi(&errors.join("\n")),
            });
        }
        if o.code != 0 && diagnostics.is_empty() {
            // An older forge may not know every severity.
            return if o.stderr.contains("invalid value") { Ok(vec![]) } else { Err(o.failure("forge lint")) };
        }
        let mut found: Vec<Value> = diagnostics
            .iter()
            .map(|v| {
                let spans = v["spans"].as_array().map(Vec::as_slice).unwrap_or_default();
                let span = spans.iter().find(|s| s["is_primary"] == true).or(spans.first()).unwrap_or(&Value::Null);
                let file = span["file_name"].as_str().map(Path::new).map(|f| f.strip_prefix(place).unwrap_or(f));
                json!({
                    "severity": severity, "id": v["code"]["code"], "message": v["message"], "help": v["children"][0]["message"],
                    "file": file, "line": span["line_start"], "column": span["column_start"],
                })
            })
            .collect();
        found.sort_by_key(|f| (f["file"].as_str().unwrap_or_default().to_string(), f["line"].as_u64()));
        Ok(found)
    }
}

fn answer(mut all: Vec<Value>, wanted: &[Value], unread: usize) -> Value {
    let marks = silenced(&all, wanted, |f| ["id", "file", "line", "column"].map(|k| f[k].to_string()));
    for (f, silenced) in all.iter_mut().zip(marks) {
        f["silenced"] = json!(silenced);
    }
    json!({ "found": all, "unread": unread })
}
