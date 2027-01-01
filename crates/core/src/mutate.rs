//! Mutation testing: forge breaks the source in small ways and reports which breaks no test noticed.

use crate::forge::{json_from, unfamiliar, TestOpts, OUTPUTS};
use crate::{Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::SystemTime;

#[derive(Deserialize)]
pub struct Mutate {
    #[serde(flatten)]
    opts: TestOpts,
    files: Vec<String>,
    /// Seconds one mutant may take: a mutated loop may never end.
    timeout: Option<u32>,
    /// Compile with Solar, which is much faster, and experimental.
    #[serde(default)]
    solar: bool,
}

impl Studio {
    pub(crate) fn forge_mutate(&self, p: Mutate) -> Result<Value> {
        let root = self.project_root()?;
        let usable = |f: &String| !f.starts_with('-') && self.resolve(f).is_ok_and(|p| p.is_file());
        if p.files.is_empty() || !p.files.iter().all(usable) {
            return Err(StudioError::BadRequest("Choose a source file of this project to mutate".into()));
        }
        let records = self.known_config()["mutation_dir"].as_str().map(|d| root.join(d));
        // Every worker gets a copy of the project in the temporary directory, and forge leaves them
        // all there when it is cancelled. With a directory of our own they go whatever happens.
        let scratch = self.scratch_dir();
        fs::create_dir_all(&scratch.0)?;
        // Leaves the desktop, and this app, something to run on.
        let jobs = std::thread::available_parallelism().map_or(1, |n| n.get().saturating_sub(2).max(1));

        let mut args = vec!["test".to_string(), "--json".into(), format!("--mutation-jobs={jobs}")];
        args.push(format!("--mutation-timeout={}", p.timeout.unwrap_or(60)));
        args.extend(OUTPUTS.map(String::from));
        args.extend(p.opts.args()?);
        if p.solar {
            let solar = self.solar().ok_or_else(|| {
                StudioError::BadRequest("There is no Solar beside forge. It comes with Foundry from version 1.10 on.".into())
            })?;
            args.push(format!("--use={}", solar.display()));
        }
        args.push("--mutate".into());
        args.extend(p.files.iter().cloned());
        let mut env = p.opts.env();
        env.push(("TMPDIR", scratch.0.to_string_lossy().into_owned()));

        let started = SystemTime::now();
        let o = self.forge(args, &env)?;
        let found = json_from(&o.stdout).filter(|v| v["summary"].is_object());
        let Some(v) = found else {
            if o.stderr.contains("unmutated baseline") {
                return Err(StudioError::Tool {
                    message:
                        "The tests have to pass before mutation testing can start. Run them, fix what fails, then try again."
                            .into(),
                    detail: crate::process::strip_ansi(&o.stderr),
                });
            }
            return Err(o.failure("forge test --mutate"));
        };
        let survivors: Vec<Value> = v["survived_mutants"]
            .as_object()
            .into_iter()
            .flatten()
            .flat_map(|(file, list)| list.as_array().into_iter().flatten().map(move |m| (file, m)))
            .map(|(file, m)| json!({ "file": file, "line": m["line"], "column": m["column"], "original": m["original"], "mutant": m["mutant"] }))
            .collect();
        // A list that does not match the count would say that everything was caught.
        if v["summary"]["survived"].as_u64() != Some(survivors.len() as u64) {
            return Err(unfamiliar("forge test --mutate"));
        }
        let total = v["summary"]["total"].as_u64().unwrap_or(0);
        let lines = records
            .map(|d| verdicts(&d, started))
            .filter(|l| l.iter().map(|x| x.caught + x.survived + x.other).sum::<u64>() == total);
        Ok(json!({
            "summary": v["summary"], "survivors": survivors,
            "lines": lines.map(|l| l.iter().map(|x| json!({ "file": x.file, "line": x.line, "caught": x.caught, "survived": x.survived })).collect::<Vec<_>>()),
        }))
    }
}

struct Line {
    file: String,
    line: u64,
    caught: u64,
    survived: u64,
    other: u64,
}

/// Verdicts per source line, from the records forge keeps for itself. Their format is not
/// documented, so the caller has to check that they add up.
fn verdicts(dir: &Path, since: SystemTime) -> Vec<Line> {
    let mut lines: BTreeMap<(String, u64), Line> = BTreeMap::new();
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = e.path();
        let fresh = e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t >= since);
        if !fresh || path.extension().is_none_or(|x| x != "results") {
            continue;
        }
        let Some(v) = fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { continue };
        for r in v["results"].as_array().into_iter().flatten() {
            let (Some(file), Some(line)) = (r[0]["path"].as_str(), r[0]["line_number"].as_u64()) else { continue };
            let l = lines.entry((file.into(), line)).or_insert_with(|| Line {
                file: file.into(),
                line,
                caught: 0,
                survived: 0,
                other: 0,
            });
            match r[1].as_str() {
                Some("Dead") => l.caught += 1,
                Some("Alive") => l.survived += 1,
                _ => l.other += 1,
            }
        }
    }
    lines.into_values().collect()
}
