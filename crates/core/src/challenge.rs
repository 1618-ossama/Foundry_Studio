//! Audit challenges: a flawed contract to exploit and then to fix. Answers are checked by running
//! them in a copy the player does not work in, so that only the exploit or the contract counts and
//! not what was changed around it. Those about Bitcoin scripts are judged in `judge`. The format is
//! described in docs/challenges.md.

mod judge;

use crate::project::{extract, Open, SAMPLES};
use crate::{Result, Studio, StudioError};
use include_dir::{include_dir, Dir};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

static CHALLENGES: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../challenges");

const EXPLOIT: &str = "test/Exploit.t.sol";
const SCENARIO: &str = "test/Scenario.sol";
const MAX_FILE: u64 = 1 << 20;

#[derive(Deserialize)]
pub struct Id {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Stage {
    Exploit,
    Fix,
    /// A script challenge's attempt as a transaction, to step through.
    Trace,
}

#[derive(Deserialize)]
pub struct Check {
    id: String,
    stage: Stage,
    /// The player's locking script and unlocking data, for a challenge that has no project.
    script: Option<String>,
    attempt: Option<judge::Attempt>,
}

/// `id` ends up in paths, so it has to be one of ours.
fn find(id: &str) -> Result<&'static Dir<'static>> {
    let known = CHALLENGES.get_dir(id).filter(|d| d.get_file(d.path().join("challenge.json")).is_some());
    known.ok_or_else(|| StudioError::BadRequest(format!("There is no challenge called `{id}`")))
}

fn file(d: &Dir, name: &str) -> Option<String> {
    d.get_file(d.path().join(name)).and_then(|f| f.contents_utf8()).map(String::from)
}

/// A challenge is about a contract unless its `kind` says `script`.
fn is_script(d: &Dir) -> bool {
    let json: Option<Value> = file(d, "challenge.json").and_then(|t| serde_json::from_str(&t).ok());
    json.is_some_and(|v| v["kind"] == "script")
}

pub fn list() -> Vec<Value> {
    let mut all: Vec<Value> = CHALLENGES
        .dirs()
        .filter_map(|d| {
            let mut v: Value = serde_json::from_str(&file(d, "challenge.json")?).ok()?;
            v["id"] = json!(d.path().to_string_lossy());
            if v["kind"] == "script" {
                judge::public_part(&mut v, d);
            } else {
                v["kind"] = json!("contract");
            }
            Some(v)
        })
        .collect();
    all.sort_by_key(|v| (v["level"].as_u64(), v["title"].as_str().map(String::from)));
    all
}

pub fn solution(p: Id) -> Result<Value> {
    let d = find(&p.id)?;
    if is_script(d) {
        return Ok(judge::solution(d));
    }
    let part = |name: &str| d.get_dir(d.path().join(name));
    let mut sources = vec![];
    if let Some(src) = part("solution/src") {
        for f in src.files() {
            let name = f.path().file_name().unwrap_or_default().to_string_lossy();
            sources.push(json!({ "path": format!("src/{name}"), "text": f.contents_utf8() }));
        }
    }
    let explanation = file(d, "solution/explanation.md");
    Ok(json!({ "explanation": explanation, "exploit": file(d, "solution/Exploit.t.sol"), "sources": sources }))
}

fn write(d: &Dir, part: &str, to: &Path) -> Result<()> {
    if let Some(sub) = d.get_dir(d.path().join(part)) {
        extract(sub, sub.path(), to)?;
    }
    Ok(())
}

/// The project as the player first finds it.
fn fresh(d: &Dir, to: &Path) -> Result<()> {
    write(&CHALLENGES, "_base", to)?;
    write(d, "project", to)?;
    if let Some(lib) = SAMPLES.get_dir("_lib") {
        extract(lib, lib.path(), &to.join("lib"))?;
    }
    Ok(())
}

/// Copies the player's Solidity files. Links are not followed, and `keep` stays as it is.
fn overlay(from: &Path, to: &Path, keep: Option<&Path>, depth: usize) -> Result<()> {
    for e in std::fs::read_dir(from)?.flatten() {
        let (path, dest) = (e.path(), to.join(e.file_name()));
        let kind = e.file_type()?;
        if kind.is_dir() && depth < 8 {
            overlay(&path, &dest, keep, depth + 1)?;
        } else if kind.is_file()
            && path.extension().is_some_and(|x| x == "sol")
            && keep != Some(dest.as_path())
            && e.metadata()?.len() <= MAX_FILE
        {
            std::fs::create_dir_all(to)?;
            std::fs::copy(&path, &dest)?;
        }
    }
    Ok(())
}

/// Cheatcodes for things that anybody can do or wait for. The others, such as acting as somebody else
/// or making money, are for tests and not for attackers.
const FAIR: [&str; 8] = ["warp", "roll", "sign", "addr", "label", "toString", "getBlockTimestamp", "getBlockNumber"];
/// The same powers by the names forge-std gives them.
const UNFAIR: [&str; 7] = ["stdstore", "deal", "hoax", "startHoax", "changePrank", "deployCodeTo", "destroyAccount"];

/// Solidity without its comments and strings.
fn code(text: &str) -> String {
    let (mut out, mut rest) = (String::new(), text);
    while let Some(c) = rest.chars().next() {
        let end = |s: &str, close: &str, from: usize| s[from..].find(close).map_or(s.len(), |i| from + i + close.len());
        let skip = match c {
            '/' if rest.starts_with("//") => end(rest, "\n", 2),
            '/' if rest.starts_with("/*") => end(rest, "*/", 2),
            '"' => end(rest, "\"", 1),
            _ => {
                out.push(c);
                rest = &rest[c.len_utf8()..];
                continue;
            }
        };
        out.push(' ');
        rest = &rest[skip..];
    }
    out
}

/// The first power an exploit uses that an attacker does not have. This is for those who reach for one
/// without a second thought; whoever wants to fool themselves still can.
fn unfair(text: &str) -> Option<String> {
    let code = code(text);
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '$';
    let mut before = "";
    let tokens = code.split_inclusive(|c: char| !word(c)).map(|t| t.split_at(t.trim_end_matches(|c| !word(c)).len()));
    for (name, after) in tokens {
        if name.is_empty() {
            before = if after.trim().is_empty() { before } else { after.trim() };
            continue;
        }
        if before == "vm." && !FAIR.contains(&name) {
            return Some(format!("vm.{name}"));
        }
        if !before.ends_with('.') && UNFAIR.contains(&name) && after.starts_with(['(', '.']) {
            return Some(name.into());
        }
        // `Vm` itself, or its address, would be a way around this.
        if name == "Vm" || name == "HEVM_ADDRESS" || name == "VM_ADDRESS" || (name == "vm" && !after.starts_with('.')) {
            return Some(name.into());
        }
        before = if name == "vm" && after.starts_with('.') { "vm." } else { after.trim() };
    }
    None
}

fn unfair_power(dir: &Path, depth: usize) -> Result<Option<String>> {
    for e in std::fs::read_dir(dir)?.flatten() {
        let (path, kind) = (e.path(), e.file_type()?);
        let found = if kind.is_dir() && depth < 8 {
            unfair_power(&path, depth + 1)?
        } else if kind.is_file() && !path.ends_with(SCENARIO) && path.extension().is_some_and(|x| x == "sol") {
            std::fs::read_to_string(&path).ok().and_then(|t| unfair(&t))
        } else {
            None
        };
        if found.is_some() {
            return Ok(found);
        }
    }
    Ok(None)
}

struct Outcome {
    /// `file:Contract.test()`.
    name: String,
    contract: String,
    passed: bool,
    setup: bool,
    reason: Value,
}

impl Studio {
    fn challenge_dir(&self, id: &str) -> PathBuf {
        self.cfg.data_dir.join("challenges").join(id)
    }

    pub(crate) fn challenge_open(&self, p: Id) -> Result<Value> {
        let (d, dir) = (find(&p.id)?, self.challenge_dir(&p.id));
        if is_script(d) {
            return Err(StudioError::BadRequest("This challenge is about a script and has no project".into()));
        }
        // What was written last time is still there.
        if !dir.join("foundry.toml").is_file() {
            fresh(d, &dir)?;
        }
        self.project_open(Open { path: dir })
    }

    /// Throws away what the player wrote.
    pub(crate) fn challenge_reset(&self, p: Id) -> Result<Value> {
        let (d, dir) = (find(&p.id)?, self.challenge_dir(&p.id));
        // What was written for a script is the interface's to forget.
        if is_script(d) {
            return Ok(Value::Null);
        }
        if dir.exists() {
            std::fs::remove_dir_all(&dir)?;
        }
        fresh(d, &dir)?;
        Ok(Value::Null)
    }

    fn challenge_run(&self, dir: &Path, files: &str) -> Result<Vec<Outcome>> {
        let (forge, _) = self.resolve_tool("forge")?;
        let args = ["test", "--json", "--allow-failure", &format!("--match-path={files}")].map(String::from);
        let o = self.run_bin(&forge, "forge", &args, &[], Some(dir), false)?;
        let v = crate::forge::json_from(&o.stdout).filter(Value::is_object).ok_or_else(|| {
            let e = o.failure("forge test");
            match e {
                StudioError::Tool { detail, .. } => StudioError::Tool {
                    message:
                        "It does not compile together with the checks. Keep the names, the constructor and the functions the \
                              contract had."
                            .into(),
                    detail,
                },
                e => e,
            }
        })?;
        let mut all = vec![];
        for (suite, s) in v.as_object().into_iter().flatten() {
            let contract = suite.rsplit(':').next().unwrap_or_default().to_string();
            for (test, r) in s["test_results"].as_object().into_iter().flatten() {
                all.push(Outcome {
                    name: format!("{contract}.{test}"),
                    contract: contract.clone(),
                    passed: r["status"] == "Success",
                    setup: test.starts_with("setUp("),
                    reason: r["reason"].clone(),
                });
            }
        }
        Ok(all)
    }

    pub(crate) fn challenge_check(&self, p: Check) -> Result<Value> {
        let (d, mine) = (find(&p.id)?, self.challenge_dir(&p.id));
        if is_script(d) {
            let missing = || StudioError::BadRequest("The attempt is missing".into());
            return match p.stage {
                Stage::Exploit => judge::exploit(&p.id, &p.attempt.ok_or_else(missing)?),
                Stage::Fix => judge::fix(&p.id, &p.script.ok_or_else(missing)?, p.attempt.as_ref()),
                Stage::Trace => judge::trace(&p.id, &p.attempt.ok_or_else(missing)?, p.script.as_deref()),
            };
        }
        if !mine.join("src").is_dir() || !mine.join("test").is_dir() {
            return Err(StudioError::BadRequest("Open the challenge first".into()));
        }
        let scratch = self.scratch_dir();
        fresh(d, &scratch.0)?;
        // Whatever the player did to the scenario, it is checked as it was.
        overlay(&mine.join("test"), &scratch.0.join("test"), Some(&scratch.0.join(SCENARIO)), 0)?;
        match p.stage {
            Stage::Trace => Err(StudioError::BadRequest("A contract is stepped through in the Debugger".into())),
            Stage::Exploit => {
                if let Some(name) = unfair_power(&mine.join("test"), 0)? {
                    let reason = format!("It uses `{name}`, which a real attacker does not have. Find a way without it.");
                    return Ok(json!({ "ok": false, "reason": reason }));
                }
                let all = self.challenge_run(&scratch.0, EXPLOIT)?;
                let t = all.iter().find(|t| t.contract == "Exploit" && (t.name.ends_with(".test_exploit()") || t.setup));
                let t = t.ok_or_else(|| {
                    StudioError::BadRequest(format!(
                        "There is no contract `Exploit is Scenario` in {EXPLOIT} any more. Put it back."
                    ))
                })?;
                Ok(json!({ "ok": t.passed && !t.setup, "reason": t.reason }))
            }
            Stage::Fix => {
                // Files the player added belong to the fix, and files they removed are gone.
                std::fs::remove_dir_all(scratch.0.join("src"))?;
                overlay(&mine.join("src"), &scratch.0.join("src"), None, 0)?;
                let checks = scratch.0.join("test/studio");
                write(d, "check", &checks)?;
                if let Some(f) = file(d, "solution/Exploit.t.sol") {
                    std::fs::write(checks.join("Known.t.sol"), f)?;
                }
                std::fs::copy(scratch.0.join(SCENARIO), checks.join("Scenario.sol"))?;
                for name in ["Function.t.sol", "Variants.t.sol", "Known.t.sol", "Scenario.sol"] {
                    // They are one folder deeper there than where they were written for.
                    if let Ok(text) = std::fs::read_to_string(checks.join(name)) {
                        std::fs::write(checks.join(name), text.replace("\"../src/", "\"../../src/"))?;
                    }
                }
                let ours = self.challenge_run(&scratch.0, "test/studio/*")?;
                // Someone who goes straight to the fix has not written an exploit that compiles, and one
                // that cheats gets past any fix.
                let fair = unfair_power(&mine.join("test"), 0)?.is_none();
                let theirs = if fair { self.challenge_run(&scratch.0, EXPLOIT).unwrap_or_default() } else { vec![] };
                let (works, attacks): (Vec<_>, Vec<_>) = ours.into_iter().partition(|t| t.contract == "FunctionTest");
                // If even the setup fails, the contract is broken and not safe.
                let broken = attacks.iter().chain(&theirs).find(|t| t.setup).map(|t| t.reason.clone());
                let works: Vec<Value> =
                    works.iter().map(|t| json!({ "test": t.name, "ok": t.passed, "reason": t.reason })).collect();
                let blocked = |t: &Outcome, own: bool| json!({ "test": t.name, "blocked": !t.passed, "own": own });
                let attacks: Vec<Value> =
                    theirs.iter().map(|t| blocked(t, true)).chain(attacks.iter().map(|t| blocked(t, false))).collect();
                let ok = broken.is_none()
                    && !works.is_empty()
                    && works.iter().all(|t| t["ok"] == true)
                    && attacks.iter().all(|t| t["blocked"] == true);
                Ok(json!({ "ok": ok, "broken": broken, "works": works, "attacks": attacks }))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_exploit_has_only_an_attackers_powers() {
        for fine in [
            "vm.warp(block.timestamp + 1 days); (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, h);",
            "// vm.prank(owner) would be cheating\n/* deal(a, 1) */ string s = \"vm.store(\";",
            "pool.deal(1); cards.deal(player); uint256 dealt = 1; address evm = address(this);",
        ] {
            assert_eq!(unfair(fine), None, "{fine}");
        }
        for (cheat, name) in [
            ("vm.prank(owner);", "vm.prank"),
            ("vm . store(a, b, c);", "vm"),
            ("vm.warp(1); vm.deal(attacker, 1 ether);", "vm.deal"),
            ("deal(attacker, 1 ether);", "deal"),
            ("stdstore.target(a).sig(s).checked_write(b);", "stdstore"),
            ("Vm x = Vm(HEVM_ADDRESS);", "Vm"),
            ("address a = address(vm); a.call(d);", "vm"),
        ] {
            assert_eq!(unfair(cheat).as_deref(), Some(name), "{cheat}");
        }
    }
}
