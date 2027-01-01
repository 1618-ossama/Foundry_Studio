use crate::process::{strip_ansi, Output};
use crate::{Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::path::Path;
use std::sync::Arc;

/// What the UI needs in every artifact. Test runs compile too, so they ask for the same: otherwise
/// a changed file would lose its layout until the next build, which would then compile everything again.
pub(crate) const OUTPUTS: [&str; 2] = ["--extra-output", "storageLayout"];
/// The same for commands without those flags.
pub(crate) const OUTPUTS_ENV: [(&str, &str); 1] = [("FOUNDRY_EXTRA_OUTPUT", "[\"storageLayout\"]")];

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Build {
    force: bool,
}

pub(crate) type Env = Vec<(&'static str, String)>;

#[derive(Deserialize)]
pub struct Test {
    #[serde(flatten)]
    opts: TestOpts,
    /// A number by which the calls of each test can be asked for afterwards. Without it, they are not recorded.
    traces: Option<u64>,
}

/// Shared by test, gas and coverage runs.
#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct TestOpts {
    pub(crate) match_test: Option<String>,
    match_contract: Option<String>,
    match_path: Option<String>,
    fuzz_runs: Option<u32>,
    pub(crate) fuzz_seed: Option<String>,
    invariant_runs: Option<u32>,
    invariant_depth: Option<u32>,
    pub(crate) fork_url: Option<String>,
    pub(crate) fork_block: Option<u64>,
    evm_version: Option<String>,
    /// The rules to run under, where the code is to stay as the project builds it.
    hardfork: Option<String>,
    optimizer_runs: Option<u32>,
    via_ir: bool,
    /// Without the optimizer, whatever the settings say. Only then does every variable have its value at every line.
    pub(crate) plain: bool,
}

impl TestOpts {
    pub(crate) fn args(&self) -> Result<Vec<String>> {
        let mut a = vec![];
        let mut opt = |flag: &str, v: Option<String>| {
            if let Some(v) = v.filter(|v| !v.is_empty()) {
                a.push(format!("{flag}={v}"));
            }
        };
        opt("--match-test", self.match_test.clone());
        opt("--match-contract", self.match_contract.clone());
        opt("--match-path", self.match_path.clone());
        opt("--fuzz-runs", self.fuzz_runs.map(|v| v.to_string()));
        opt("--fuzz-seed", self.fuzz_seed.clone());
        opt("--evm-version", self.evm_version.clone());
        opt("--hardfork", self.hardfork.clone());
        if let Some(u) = self.fork_url.as_ref().filter(|u| !u.is_empty()) {
            crate::anvil::check_url(u)?; // it goes through `env`, as it often holds a key
        }
        if self.plain {
            a.push("--optimize=false".into());
            return Ok(a);
        }
        if let Some(r) = self.optimizer_runs {
            opt("--optimizer-runs", Some(r.to_string()));
            a.push("--optimize=true".into());
        }
        if self.via_ir {
            a.push("--via-ir".into());
        }
        Ok(a)
    }

    /// The rules it runs under, as Forge picks them: what is said of them goes before what the code is compiled for.
    pub(crate) fn rules(&self, config: &Value) -> Option<String> {
        let said = |o: &Option<String>| o.clone().filter(|v| !v.is_empty());
        let set = |key: &str| config[key].as_str().map(String::from);
        let name =
            said(&self.hardfork).or_else(|| set("hardfork")).or_else(|| said(&self.evm_version)).or_else(|| set("evm_version"));
        // It may name the network before it.
        name.map(|n| n.rsplit(':').next().unwrap_or_default().to_lowercase())
    }

    /// What the compiler is told beyond the project's settings, if anything.
    pub(crate) fn compiler(&self) -> Option<impl std::hash::Hash + '_> {
        let evm = self.evm_version.as_deref().filter(|v| !v.is_empty());
        let any = evm.is_some() || self.optimizer_runs.is_some() || self.via_ir || self.plain;
        any.then_some((evm, self.optimizer_runs, self.via_ir, self.plain))
    }

    /// Says what is wrong with the fork endpoint, if that is why a run failed.
    fn explain(&self, e: StudioError) -> StudioError {
        match self.fork_url.as_ref().filter(|u| !u.is_empty()) {
            Some(_) => crate::fork::explain("Forge", e),
            None => e,
        }
    }

    /// Arguments and environment for `forge fuzz …`. It replays what was found, so a seed or a number of
    /// runs means nothing to it, and is refused.
    pub(crate) fn for_corpus(&self) -> Result<(Vec<String>, Env)> {
        let rest = Self { fuzz_seed: None, fuzz_runs: None, ..self.clone() };
        Ok((rest.args()?, rest.env()))
    }

    /// Whether the optimizer and the IR pipeline are on, which decide what can be said about variables.
    pub(crate) fn compiled(&self, config: &Value) -> Value {
        let on = |key: &str| config[key] == true && !self.plain;
        json!({ "optimizer": on("optimizer") || (self.optimizer_runs.is_some() && !self.plain), "viaIr": on("via_ir") || (self.via_ir && !self.plain) })
    }

    /// What there is no flag for, and what must not be seen in the arguments.
    pub(crate) fn env(&self) -> Env {
        let fork = self.fork_url.clone().filter(|u| !u.is_empty());
        let block = self.fork_block.filter(|_| fork.is_some());
        [
            ("FOUNDRY_INVARIANT_RUNS", self.invariant_runs.map(|v| v.to_string())),
            ("FOUNDRY_INVARIANT_DEPTH", self.invariant_depth.map(|v| v.to_string())),
            ("FOUNDRY_ETH_RPC_URL", fork),
            ("FOUNDRY_FORK_BLOCK_NUMBER", block.map(|v| v.to_string())),
            // There is only a flag to switch it on.
            ("FOUNDRY_VIA_IR", self.plain.then(|| "false".into())),
        ]
        .into_iter()
        .filter_map(|(k, v)| Some((k, v?)))
        .collect()
    }
}

/// `line:column` after ` --> file:` in a solc message, 1-based.
fn position(formatted: &str, file: &str) -> Option<(u64, u64)> {
    let mut parts = formatted.split_once(&format!("--> {file}:"))?.1.split(|c: char| !c.is_ascii_digit());
    Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
}

/// For an answer that parses and yet is not what it was in the releases this app was written for.
pub(crate) fn unfamiliar(what: &str) -> StudioError {
    StudioError::Tool {
        message: format!(
            "The answer of {what} has a form this app does not know, so it is not shown. The app was tested with Foundry {}.",
            crate::toolchain::TESTED
        ),
        detail: "Settings shows the version in use, and can point to another one.".into(),
    }
}

fn argv(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|s| s.to_string()).collect()
}

/// Warnings may precede the payload, so take the first line-start `{` or `[` that parses.
pub(crate) fn json_from(stdout: &str) -> Option<Value> {
    read_from(stdout)
}

/// The same, read into a form that leaves out what is not needed.
fn read_from<T: serde::de::DeserializeOwned>(stdout: &str) -> Option<T> {
    let starts = std::iter::once(0).chain(stdout.match_indices('\n').map(|(i, _)| i + 1));
    starts
        .filter(|&i| stdout[i..].starts_with(['{', '[']))
        .find_map(|i| serde_json::Deserializer::from_str(&stdout[i..]).into_iter::<T>().next()?.ok())
}

impl Studio {
    pub(crate) fn forge(&self, args: Vec<String>, env: &[(&'static str, String)]) -> Result<Output> {
        let root = self.project_root()?;
        let (bin, _) = self.resolve_tool("forge")?;
        self.run_bin(&bin, "forge", &args, env, Some(&root), false)
    }

    /// A test run for the debugger, in the place that `env` names. `max_file` limits what it may write.
    pub(crate) fn forge_test_run(&self, mut args: Vec<String>, p: &TestOpts, env: &Env, max_file: Option<u64>) -> Result<Output> {
        const PRLIMIT: &str = "/usr/bin/prlimit";
        args.extend(argv(&OUTPUTS));
        args.extend(p.args()?);
        let env = [p.env(), env.clone()].concat();
        let Some(max) = max_file.filter(|_| Path::new(PRLIMIT).exists()) else { return self.forge(args, &env) };
        let root = self.project_root()?;
        let (bin, _) = self.resolve_tool("forge")?;
        let mut full = vec![format!("--fsize={max}"), bin.to_string_lossy().into_owned()];
        full.extend(args);
        self.run_bin(Path::new(PRLIMIT), "forge", &full, &env, Some(&root), false)
    }

    /// A filter for the first test that `p` selects.
    pub(crate) fn first_test(&self, p: &TestOpts, env: &Env) -> Result<String> {
        let o = self.forge_test_run(argv(&["test", "--list", "--json"]), p, env, None)?;
        // { file: { contract: [test] } }
        let found = json_from(&o.stdout).ok_or_else(|| o.failure("forge test --list"))?;
        let mut contracts =
            found.as_object().into_iter().flat_map(|f| f.values()).filter_map(Value::as_object).flat_map(|c| c.values());
        let name = contracts.find_map(|tests| tests.get(0)?.as_str()).map(|t| t.split('(').next().unwrap_or(t));
        name.map(|n| format!("^{n}\\(")).ok_or_else(|| StudioError::BadRequest("This contract has no tests".into()))
    }

    pub(crate) fn forge_config(&self) -> Result<Value> {
        let root = self.project_root()?;
        let o = self.forge(argv(&["config", "--json"]), &[])?;
        let config = json_from(&o.stdout).ok_or_else(|| o.failure("forge config"))?;
        *self.config.lock().unwrap() = Some((root, Arc::new(config.clone())));
        Ok(config)
    }

    /// The same as it was last read, which is at the start of every request that runs the project. Nothing if Forge
    /// cannot say. For whoever decides what may run, and for what only the newest settings tell, there is `forge_config`.
    pub(crate) fn known_config(&self) -> Arc<Value> {
        let root = self.project_root().ok();
        let known = self.config.lock().unwrap().clone().filter(|(of, _)| Some(of) == root.as_ref());
        known.map_or_else(|| Arc::new(self.forge_config().unwrap_or(Value::Null)), |k| k.1)
    }

    pub(crate) fn forge_build(&self, p: Build) -> Result<Value> {
        let mut a = argv(&["build", "--json"]);
        a.extend(argv(&OUTPUTS));
        if p.force {
            self.refuse_to_empty()?;
            a.push("--force".into());
        }
        // Forge also lints whatever it builds, and prints megabytes of findings nobody reads here: *Security*
        // and the editor ask for them by themselves. Where warnings fail a build, they are part of it.
        let strict = self.known_config()["deny"] != "never";
        let env = [("FOUNDRY_LINT_LINT_ON_BUILD", "false".into())];
        let o = self.forge(a, if strict { &[] } else { &env })?;
        // The answer also holds every artifact, which can be hundreds of megabytes and is left unread.
        #[derive(Deserialize)]
        struct Built {
            errors: Option<Vec<Value>>,
        }
        let built: Built = read_from(&o.stdout).ok_or_else(|| o.failure("forge build"))?;
        // A build that says nothing about errors has not said that there are none.
        let diagnostics: Vec<Value> = built
            .errors
            .ok_or_else(|| unfamiliar("forge build"))?
            .iter()
            .map(|e| {
                let loc = &e["sourceLocation"];
                // The offsets refer to what was compiled, which for tests is not the file: forge rewrites
                // `new X()` first. Only the formatted message carries the corrected position.
                let at = position(e["formattedMessage"].as_str().unwrap_or(""), loc["file"].as_str().unwrap_or(""));
                let length = loc["end"].as_i64().zip(loc["start"].as_i64()).map(|(e, s)| (e - s).max(0));
                json!({
                    "severity": e["severity"], "code": e["errorCode"], "message": e["message"],
                    "formatted": e["formattedMessage"], "file": loc["file"],
                    "line": at.map(|p| p.0), "column": at.map(|p| p.1), "length": length,
                })
            })
            .collect();
        let ok = !diagnostics.iter().any(|d| d["severity"] == "error") && o.code == 0;
        if !ok && diagnostics.is_empty() {
            return Err(o.failure("forge build"));
        }
        Ok(json!({ "ok": ok, "diagnostics": diagnostics }))
    }

    pub(crate) fn forge_test(&self, p: Test) -> Result<Value> {
        let Test { opts: p, traces } = p;
        let mut a = argv(&["test", "--json", if traces.is_some() { "-vvvv" } else { "-vv" }, "--allow-failure"]);
        a.extend(argv(&OUTPUTS));
        a.extend(p.args()?);
        let o = self.forge(a, &[p.env(), self.beside(&p)?].concat())?;
        let Some((v, found)) = crate::results::read(&o.stdout) else {
            // Without anything, Forge says why. Anything else would look as if there were no tests.
            let other = json_from(&o.stdout).is_some_and(|v| v.is_object());
            return Err(if other { unfamiliar("forge test") } else { p.explain(o.failure("forge test")) });
        };
        let known = |t: &Value| t["status"].is_string();
        let suites = || v.as_object().into_iter().flat_map(|o| o.values()).map(|s| s["test_results"].as_object());
        if suites().any(|s| s.is_none_or(|t| !t.values().all(known))) {
            return Err(unfamiliar("forge test"));
        }
        if let Some(id) = traces {
            self.traces.lock().unwrap().keep(id, &v, found);
        }
        Ok(v)
    }

    /// The calls that one test of that run made. Nothing if they are not kept any more.
    pub(crate) fn forge_traces(&self, p: crate::results::Wanted) -> Result<Value> {
        Ok(json!(self.traces.lock().unwrap().find(&p)))
    }

    pub(crate) fn forge_gas(&self, p: TestOpts) -> Result<Value> {
        let mut a = argv(&["test", "--json", "--gas-report", "--allow-failure"]);
        a.extend(argv(&OUTPUTS));
        a.extend(p.args()?);
        let o = self.forge(a, &[p.env(), self.beside(&p)?].concat())?;
        json_from(&o.stdout).filter(Value::is_array).ok_or_else(|| p.explain(o.failure("forge test --gas-report")))
    }

    pub(crate) fn forge_coverage(&self, p: TestOpts) -> Result<Value> {
        // A file of its own for each run, as two panels may ask at once.
        let dir = self.scratch_dir();
        std::fs::create_dir_all(&dir.0)?;
        let report = dir.0.join("report.lcov");
        let mut a = argv(&["coverage", "--allow-failure", "--report", "lcov", "--report-file"]);
        a.push(report.to_string_lossy().into_owned());
        a.extend(p.args()?);
        let o = self.forge(a, &p.env())?;
        let text = std::fs::read_to_string(&report).map_err(|_| p.explain(o.failure("forge coverage")))?;
        let files = parse_lcov(&text);
        if !text.trim().is_empty() && files.as_array().is_none_or(|f| f.is_empty() || f.iter().any(|f| !f["file"].is_string())) {
            return Err(unfamiliar("forge coverage"));
        }
        // The text goes along so that it can be saved as it is.
        Ok(json!({ "files": files, "lcov": text }))
    }

    /// Findings, most severe first. Forge calls everything from high to low a "warning", so the only
    /// way to learn the severity is to ask for one at a time; a run takes about 50 ms.
    pub(crate) fn forge_lint(&self) -> Result<Value> {
        const SEVERITIES: [(&str, &str); 6] =
            [("high", "high"), ("med", "medium"), ("low", "low"), ("info", "info"), ("gas", "gas"), ("code-size", "size")];
        let root = self.project_root()?;
        let runs = std::thread::scope(|s| {
            let root = &root;
            SEVERITIES.map(|(flag, name)| s.spawn(move || self.lint(root, flag, name))).map(|h| h.join().unwrap())
        });
        let mut found = vec![];
        for run in runs {
            found.extend(run?);
        }
        Ok(json!(found))
    }

    fn lint(&self, root: &Path, flag: &str, severity: &str) -> Result<Vec<Value>> {
        // A thread of its own.
        let _held = crate::project::hold(root.to_path_buf());
        let o = self.forge(argv(&["lint", "--json", "--severity", flag]), &[])?;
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
                let file = span["file_name"].as_str().map(Path::new).map(|f| f.strip_prefix(root).unwrap_or(f));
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

fn parse_lcov(text: &str) -> Value {
    let mut files = vec![];
    let mut cur = Map::new();
    let (mut lines, mut fns, mut arms) = (vec![], vec![], vec![]);
    for l in text.lines() {
        let Some((tag, rest)) = l.split_once(':') else {
            if l == "end_of_record" {
                cur.insert("lines".into(), json!(std::mem::take(&mut lines)));
                cur.insert("functions".into(), json!(std::mem::take(&mut fns)));
                cur.insert("arms".into(), json!(std::mem::take(&mut arms)));
                files.push(Value::Object(std::mem::take(&mut cur)));
            }
            continue;
        };
        let pair = |s: &str| s.split_once(',').map(|(a, b)| (a.to_string(), b.to_string()));
        match tag {
            "SF" => {
                cur.insert("file".into(), json!(rest));
            }
            "DA" => {
                if let Some((Ok(n), Ok(h))) = pair(rest).map(|(a, b)| (a.parse::<u64>(), b.parse::<u64>())) {
                    lines.push(json!([n, h]));
                }
            }
            "FNDA" => {
                if let Some((hits, name)) = pair(rest) {
                    fns.push(json!({ "name": name, "hits": hits.parse::<u64>().unwrap_or(0) }));
                }
            }
            "BRDA" => {
                // `line,block,arm,hits`, with `-` for hits where the condition was never reached.
                let f: Vec<&str> = rest.split(',').collect();
                if let [line, block, arm, hits] = f[..] {
                    let n = |s: &str| s.parse::<u64>().ok();
                    let hits = if hits == "-" { Some(None) } else { n(hits).map(Some) };
                    if let (Some(line), Some(block), Some(arm), Some(hits)) = (n(line), n(block), n(arm), hits) {
                        arms.push(json!([line, block, arm, hits]));
                    }
                }
            }
            "BRF" | "BRH" => {
                let key = if tag == "BRF" { "branches" } else { "branchesHit" };
                cur.insert(key.into(), json!(rest.parse::<u64>().unwrap_or(0)));
            }
            _ => {}
        }
    }
    json!(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_json_after_noise() {
        assert_eq!(json_from("Warning: x\n{\"a\":1}\ntrailing").unwrap()["a"], 1);
        assert_eq!(json_from("[1,2]").unwrap()[1], 2);
        assert!(json_from("nothing").is_none());
    }

    #[test]
    fn positions_from_messages() {
        let m = "TypeError: no.\n   --> test/A.t.sol:163:32:\n    |\n163 | x";
        assert_eq!(position(m, "test/A.t.sol"), Some((163, 32)));
        assert_eq!(position("Warning without a location", ""), None);
    }

    #[test]
    fn lcov() {
        let v = parse_lcov("TN:\nSF:src/A.sol\nDA:3,5\nDA:4,0\nFNDA:2,A.f\nBRF:2\nBRH:1\nend_of_record\n");
        assert_eq!(v[0]["file"], "src/A.sol");
        assert_eq!(v[0]["lines"], json!([[3, 5], [4, 0]]));
        assert_eq!(v[0]["functions"][0]["hits"], 2);
        assert_eq!(v[0]["branchesHit"], 1);
    }

    #[test]
    fn lcov_branch_arms() {
        let v = parse_lcov(
            "SF:src/A.sol\nBRDA:9,0,0,0\nBRDA:9,0,1,3\nBRDA:12,1,0,-\nBRDA:x,1,0,1\nBRDA:9,0\nBRDA:9,0,1,?\nBRF:3\nBRH:1\nend_of_record\nSF:src/B.sol\nend_of_record\n",
        );
        assert_eq!(v[0]["arms"], json!([[9, 0, 0, 0], [9, 0, 1, 3], [12, 1, 0, null]]));
        assert_eq!((&v[0]["branches"], &v[1]["arms"]), (&json!(3), &json!([])));
    }

    #[test]
    fn fork_urls_are_validated() {
        let bad = TestOpts { fork_url: Some("--ffi".into()), ..Default::default() };
        assert!(bad.args().is_err());
    }
}
