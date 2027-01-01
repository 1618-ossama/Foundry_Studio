//! Static analysers that are not part of Foundry. They are used only if the user installed them; each
//! run is a job like any other, so it streams its log and can be cancelled.

use crate::artifacts::read_json;
use crate::lint::{silenced, Sources};
use crate::process::{first_line, path_with, strip_ansi, Output};
use crate::{Result, Studio, StudioError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// Name, and how a user gets it.
const ANALYSERS: [(&str, &str); 1] = [("slither", "pipx install slither-analyzer")];

#[derive(Serialize)]
pub struct Analyser {
    name: &'static str,
    path: Option<PathBuf>,
    version: Option<String>,
    install: &'static str,
}

#[derive(Deserialize)]
pub struct Run {
    tool: String,
}

impl Studio {
    pub(crate) fn analysers_status(&self) -> Vec<Analyser> {
        std::thread::scope(|s| {
            ANALYSERS
                .map(|(name, install)| {
                    s.spawn(move || {
                        let path = self.find_helper(name);
                        let version = path.as_deref().and_then(version);
                        Analyser { name, path, version, install }
                    })
                })
                .into_iter()
                .map(|h| h.join().unwrap())
                .collect()
        })
    }

    /// Runs one analyser on the open project. This executes the project's build.
    pub(crate) fn analysers_run(&self, p: Run) -> Result<Value> {
        let name = ANALYSERS
            .iter()
            .map(|a| a.0)
            .find(|n| *n == p.tool)
            .ok_or_else(|| StudioError::BadRequest(format!("`{}` is not a known analyser", p.tool)))?;
        let root = self.project_root()?;
        let bin = self.find_helper(name).ok_or_else(|| StudioError::ToolMissing(name.into()))?;
        // Slither has forge build into this directory rather than into the project's `out`, which the app
        // reads and which a build without tests and storage layouts would leave incomplete.
        let scratch = self.cfg.data_dir.join(format!("analyse-{name}-{}", std::process::id()));
        // Slither does not overwrite a report.
        let _ = std::fs::remove_dir_all(&scratch);
        std::fs::create_dir_all(&scratch)?;

        // It calls `forge` by name.
        let path = path_with(&[self.resolve_tool("forge")?.0])?;
        let place = |dir: &str| scratch.join(dir).to_string_lossy().into_owned();
        let env = [
            ("PATH", path),
            ("FOUNDRY_OUT", place("out")),
            ("FOUNDRY_BUILD_INFO_PATH", place("out/build-info")),
            ("FOUNDRY_CACHE_PATH", place("cache")),
        ];
        let set = settings(&root);
        let run = |given: Option<&Value>, more: &[&str]| -> Result<Vec<Finding>> {
            let name_of = |what: &str| scratch.join(format!("{what}-{}.json", more.len()));
            let report = name_of("report");
            let out = report.to_string_lossy().into_owned();
            // It would otherwise start with `forge clean`, and report findings through its exit code. Left to choose how
            // to build, it may take another program than Forge.
            let args = [".", "--json", &out, "--skip-clean", "--exclude-dependencies", "--fail-none"];
            let mut args = [&args[..], &["--compile-force-framework", "foundry"], more]
                .concat()
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>();
            if let Some(given) = given {
                let file = name_of("settings");
                std::fs::write(&file, given.to_string())?;
                args.extend(["--config-file".into(), file.to_string_lossy().into_owned()]);
            }
            let o = self.run_bin(&bin, name, &args, &env, Some(&root), true)?;
            let text = std::fs::read_to_string(&report).ok();
            parse_slither(&text.and_then(|t| serde_json::from_str(&t).ok()).ok_or_else(|| no_report(&o))?)
        };
        let found = run(set.as_ref(), &[]).and_then(|wanted| {
            let Some(rest) = silencing(&root, set.as_ref()) else { return Ok(wanted) };
            let mut all = run(Some(&rest), &["--show-ignored-findings"])?;
            let marks = silenced(&all, &wanted, |f| (f.id.clone(), f.file.clone(), f.line, f.message.clone()));
            all.iter_mut().zip(marks).for_each(|(f, silenced)| f.silenced = silenced);
            Ok(all)
        });
        let _ = std::fs::remove_dir_all(&scratch);
        Ok(json!(found?))
    }
}

/// Settings by which a project says what Slither is to report.
const LIMITS: [&str; 10] = [
    "detectors_to_run",
    "detectors_to_exclude",
    "detectors_to_include",
    "exclude_informational",
    "exclude_optimization",
    "exclude_low",
    "exclude_medium",
    "exclude_high",
    "filter_paths",
    "include_paths",
];
/// Others that it may have here. Of all the rest some name a program that Slither would run instead of Forge, or a
/// file that it would write, and whoever trusts the project was not told of that.
const HARMLESS: [&str; 5] =
    ["exclude_dependencies", "triage_database", "sarif_triage", "foundry_compile_all", "warn_unused_ignores"];

/// What the project has set for Slither, as far as it is heeded. Nothing if it has no such file.
fn settings(root: &Path) -> Option<Value> {
    let file = ["slither.config.json", "slither.conf.json"].map(|f| root.join(f)).into_iter().find(|f| f.exists())?;
    let mut all = read_json(&file).unwrap_or_default();
    let keep = |key: &String| LIMITS.contains(&key.as_str()) || HARMLESS.contains(&key.as_str());
    Some(match all.as_object_mut() {
        Some(set) => {
            set.retain(|key, _| keep(key));
            all
        }
        None => json!({}),
    })
}

/// If the project keeps Slither from reporting something, its settings without that.
fn silencing(root: &Path, set: Option<&Value>) -> Option<Value> {
    let mut settings = set.cloned();
    let rest = settings.as_mut().and_then(Value::as_object_mut);
    let limited = rest.is_some_and(|s| LIMITS.iter().filter(|k| s.remove(**k).is_some()).count() > 0);
    // What was set aside one by one is in these files.
    let triage = settings.as_ref().and_then(|s| s["triage_database"].as_str()).unwrap_or("slither.db.json");
    let aside = [triage, "export.sarif.sarifexplorer"].iter().any(|f| root.join(f).is_file());
    (limited || aside || Sources::of(root).count("slither-disable") > 0).then(|| settings.unwrap_or_else(|| json!({})))
}

/// What it prints on failure is a stack trace, so the message has to say where to look.
fn no_report(o: &Output) -> StudioError {
    let text = strip_ansi(if o.stderr.trim().is_empty() { &o.stdout } else { &o.stderr });
    let lines: Vec<&str> = text.lines().collect();
    StudioError::Tool {
        message: format!(
            "Slither could not analyse the project (exit {}). Check that it builds in Problems, then run it again.",
            o.code
        ),
        // The reason is at the end.
        detail: lines[lines.len().saturating_sub(30)..].join("\n"),
    }
}

fn version(bin: &Path) -> Option<String> {
    first_line(bin, &["--version"])?.split_whitespace().last().map(String::from)
}

#[derive(Serialize, Debug)]
pub struct Finding {
    tool: &'static str,
    severity: &'static str,
    id: String,
    message: String,
    /// The tool's full explanation.
    detail: String,
    help: Option<String>,
    file: Option<String>,
    line: Option<u64>,
    column: Option<u64>,
    /// Every line the tool points at, so that another tool naming any of them is recognised.
    lines: Vec<u64>,
    /// The project does not want to hear of it.
    silenced: bool,
}

/// `Reentrancy in A.f() (src/A.sol#1-9):` without the positions, which are shown separately.
fn headline(description: &str) -> String {
    let mut line = description.lines().next().unwrap_or_default().trim().to_string();
    while let Some((start, end)) =
        line.find(" (").and_then(|i| line[i..].find(')').map(|j| (i, i + j + 1))).filter(|&(i, j)| line[i..j].contains(".sol#"))
    {
        line.replace_range(start..end, "");
    }
    let line = line.trim_end_matches([':', '.', ' ']);
    line.strip_suffix(" on").unwrap_or(line).to_string()
}

fn parse_slither(report: &Value) -> Result<Vec<Finding>> {
    if report["success"] != true {
        let detail = report["error"].as_str().unwrap_or("no reason given").to_string();
        return Err(StudioError::Tool { message: "Slither could not analyse the project".into(), detail });
    }
    let first_line = |e: &Value| e["source_mapping"]["lines"][0].as_u64();
    Ok(report["results"]["detectors"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|d| {
            let elements = d["elements"].as_array().map(Vec::as_slice).unwrap_or_default();
            let nodes: Vec<&Value> = elements.iter().filter(|e| e["type"] == "node").collect();
            // A reentrancy lists the function first; the call is where other tools point.
            let call =
                |e: &&&Value| e["additional_fields"]["underlying_type"].as_str().is_some_and(|t| t.starts_with("external_calls"));
            let at = nodes.iter().find(call).or(nodes.first()).copied().or(elements.first());
            let line = at.and_then(first_line);
            // Another tool may point at a parameter's declaration rather than at its use.
            let declared = elements.iter().filter(|e| e["type"] == "variable");
            let mut lines: Vec<u64> = nodes.iter().copied().chain(declared).filter_map(first_line).chain(line).collect();
            lines.sort_unstable();
            lines.dedup();
            let description = d["description"].as_str().unwrap_or_default();
            Finding {
                tool: "slither",
                severity: match d["impact"].as_str() {
                    Some("High") => "high",
                    Some("Medium") => "medium",
                    Some("Low") => "low",
                    Some("Optimization") => "gas",
                    _ => "info",
                },
                id: d["check"].as_str().unwrap_or_default().into(),
                message: headline(description),
                detail: description.trim().into(),
                help: d["check"].as_str().map(|c| format!("https://github.com/crytic/slither/wiki/Detector-Documentation#{c}")),
                file: at.and_then(|e| e["source_mapping"]["filename_relative"].as_str()).map(String::from),
                line,
                column: at.and_then(|e| e["source_mapping"]["starting_column"].as_u64()),
                lines,
                silenced: false,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Slither reads far more from there, and runs what some of it names.
    #[test]
    fn a_project_cannot_have_slither_run_its_programs() {
        let dir = tempfile::tempdir().unwrap();
        let set = |text: &str| {
            std::fs::write(dir.path().join("slither.config.json"), text).unwrap();
            settings(dir.path()).unwrap()
        };
        assert_eq!(settings(dir.path()), None);
        let all = r#"{ "compile_custom_build": "./x", "solc": "./x", "compile_force_framework": "hardhat", "json": "/x", "zip": "/x",
            "filter_paths": "lib", "triage_database": "t.json" }"#;
        assert_eq!(set(all), json!({ "filter_paths": "lib", "triage_database": "t.json" }));
        assert_eq!(silencing(dir.path(), Some(&set(all))), Some(json!({ "triage_database": "t.json" })));
        // One that is not understood is not handed on, either.
        for text in ["{ broken", "[1]", ""] {
            assert_eq!(set(text), json!({}), "{text}");
        }
        assert_eq!(silencing(dir.path(), Some(&json!({}))), None);
    }

    #[test]
    fn headlines_lose_their_positions() {
        assert_eq!(headline("Reentrancy in A.f(uint256) (src/A.sol#1-9):\n\tExternal calls:"), "Reentrancy in A.f(uint256)");
        assert_eq!(headline("A.f(x) (src/A.sol#2) uses tx.origin: (src/A.sol#3)\n"), "A.f(x) uses tx.origin");
    }

    /// Recorded from Slither 0.11.6 on the security lab, fields the parser ignores removed.
    #[test]
    fn slither_report() {
        let found = parse_slither(&serde_json::from_str(include_str!("../tests/fixtures/slither.json")).unwrap()).unwrap();
        let [reentrancy, zero, solc] = &found[..] else { panic!("{found:?}") };
        // The call, not the function the report lists first.
        assert_eq!((reentrancy.severity, reentrancy.line, &reentrancy.lines[..]), ("high", Some(19), &[19, 21][..]));
        assert_eq!(reentrancy.file.as_deref(), Some("src/Reentrancy.sol"));
        assert_eq!(reentrancy.message, "Reentrancy in VulnerableBank.withdraw()");
        assert!(reentrancy.detail.contains("State variables written after the call(s)"));
        // The parameter's declaration counts as well as its use.
        assert_eq!((zero.severity, zero.line, &zero.lines[..]), ("low", Some(24), &[22, 24][..]));
        assert_eq!(zero.message, "SenderWallet.send(address,uint256).to lacks a zero-check");
        assert_eq!((solc.severity, solc.line), ("info", Some(2)));
    }

    #[test]
    fn a_failed_slither_report_is_an_error() {
        let e = parse_slither(&json!({ "success": false, "error": "boom", "results": {} })).unwrap_err();
        assert!(matches!(e, StudioError::Tool { detail, .. } if detail == "boom"));
    }
}
