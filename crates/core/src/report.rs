//! Results saved as files in `reports/`: never over another file, never through a link, and without
//! what should not be handed on: remote URLs, keys and where the user's home is.

use crate::artifacts::is_dependency;
use crate::{Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};

const DIR: &str = "reports";
const REMOVED: &str = "<removed>";

#[derive(Deserialize)]
pub struct Save {
    /// The project the results belong to.
    root: PathBuf,
    kind: String,
    /// Local time of the user, for the file name.
    stamp: String,
    content: Value,
    /// Values the run was given that must not be written, such as the fork URL.
    #[serde(default)]
    secrets: Vec<String>,
}

#[derive(Deserialize)]
pub struct Clean {
    root: PathBuf,
    texts: Vec<String>,
}

fn refused(why: impl Into<String>) -> StudioError {
    StudioError::BadRequest(why.into())
}

/// The same number in decimal, as a key shows when it is logged as a `uint256`.
fn decimal(hex: &str) -> String {
    let mut digits = vec![0u8]; // least significant first
    for c in hex.chars().filter_map(|c| c.to_digit(16)) {
        let mut carry = c;
        for d in &mut digits {
            let v = u32::from(*d) * 16 + carry;
            (*d, carry) = ((v % 10) as u8, v / 10);
        }
        while carry > 0 {
            digits.push((carry % 10) as u8);
            carry /= 10;
        }
    }
    digits.iter().rev().map(|d| char::from(b'0' + d)).collect()
}

/// 32 bytes in hex, the form of a private key.
fn word(s: &str) -> bool {
    let hex = s.strip_prefix("0x").unwrap_or(s);
    hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Whether a value looks like a secret whatever it is called: a key, a URL, a mnemonic, or a long mixture of
/// letters and digits. An address is none.
fn secretive(v: &str) -> bool {
    let mixed = v.bytes().any(|b| b.is_ascii_digit()) && v.bytes().any(|b| b.is_ascii_alphabetic());
    let token = v.len() >= 20 && mixed && v.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_+/=.".contains(&b));
    let address = v.len() == 42 && v.starts_with("0x");
    word(v) || v.contains("://") || v.split_whitespace().count() >= 12 || (token && !address)
}

/// What to look for: the values themselves and the other ways they are written.
fn needles(secrets: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut all = vec![];
    for s in secrets {
        if s.len() < 8 {
            continue;
        }
        let hex = s.strip_prefix("0x").unwrap_or(&s);
        if word(&s) {
            // A small number in 32 bytes, such as a salt of 1, is no key, and its digits are everywhere.
            if hex.starts_with(&"0".repeat(48)) {
                continue;
            }
            all.extend([hex.to_lowercase(), hex.to_uppercase(), decimal(hex)]);
        }
        // The key in a URL may be quoted without the rest of it.
        if let Some((_, rest)) = s.split_once("://") {
            all.extend(rest.split(['/', '?', '&', '=', '@', ':']).skip(1).filter(|p| p.len() >= 16).map(String::from));
        }
        all.push(s);
    }
    // Longest first, so that no part of one is left behind by a shorter one.
    all.sort_by_key(|s| std::cmp::Reverse(s.len()));
    all
}

/// Values of the environment that are named like secrets, and those of `.env` that are, or look like one.
fn known_secrets(root: &Path) -> Vec<String> {
    let named =
        |k: &str| ["KEY", "SECRET", "MNEMONIC", "SEED", "PASS", "TOKEN", "AUTH", "PRIVATE", "RPC"].iter().any(|n| k.contains(n));
    let mut found: Vec<String> =
        std::env::vars_os().filter(|(k, _)| named(&k.to_string_lossy())).filter_map(|(_, v)| v.into_string().ok()).collect();
    for line in std::fs::read_to_string(root.join(".env")).unwrap_or_default().lines() {
        let Some((key, value)) = line.trim().split_once('=') else { continue };
        if key.starts_with('#') {
            continue;
        }
        let value = value.trim();
        let quoted = ['"', '\''].iter().find_map(|&q| value.strip_prefix(q)?.split_once(q).map(|(v, _)| v));
        let value = quoted.unwrap_or_else(|| value.split(" #").next().unwrap_or(value).trim());
        if named(&key.to_uppercase()) || secretive(value) {
            found.push(value.to_string());
        }
    }
    found
}

/// Every URL that leads off this machine, or carries a password.
fn without_urls(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("://") {
        let start = rest[..at]
            .rfind(|c: char| !c.is_ascii_alphanumeric())
            .map_or(0, |i| i + rest[i..].chars().next().unwrap().len_utf8());
        let tail = &rest[at + 3..];
        let end = at + 3 + tail.find(|c: char| c.is_whitespace() || "\"'`<>\\".contains(c)).unwrap_or(tail.len());
        let end = start + rest[start..end].trim_end_matches(['.', ',', ';', ':', ')', ']']).len();
        let end = end.max(at + 3);
        let authority = rest[at + 3..end].split(['/', '?', '#']).next().unwrap_or_default();
        let host = if authority.starts_with('[') { authority.split(']').next() } else { authority.split(':').next() };
        let local = !authority.contains('@') && matches!(host, Some("localhost" | "127.0.0.1" | "0.0.0.0" | "[::1"));
        let remote = ["http", "https", "ws", "wss"].iter().any(|s| rest[start..at].eq_ignore_ascii_case(s)) && !local;
        out.push_str(&rest[..start]);
        out.push_str(if remote { REMOVED } else { &rest[start..end] });
        rest = &rest[end..];
    }
    out + rest
}

/// `to` in place of `dir` where it is a whole path, not the start of a longer name.
fn replace_path(text: &str, dir: &str, to: &str) -> String {
    if dir.len() < 2 {
        return text.into();
    }
    let mut parts = text.split(dir);
    let mut out = parts.next().unwrap_or_default().to_string();
    for part in parts {
        let longer = part.starts_with(|c: char| c.is_alphanumeric() || "-_.".contains(c));
        out.push_str(if longer { dir } else { to });
        out.push_str(part);
    }
    out
}

struct Scrub {
    secrets: Vec<String>,
    root: String,
    homes: Vec<String>,
}

impl Scrub {
    fn text(&self, text: &str) -> String {
        let mut out = self.secrets.iter().fold(text.to_string(), |t, s| t.replace(s, REMOVED));
        out = without_urls(&out);
        // Paths in the project are told from its top.
        out = out.replace(&format!("{}/", self.root), "");
        out = replace_path(&out, &self.root, ".");
        self.homes.iter().fold(out, |t, h| replace_path(&t, h, "~"))
    }

    fn value(&self, v: &mut Value) {
        match v {
            Value::String(s) => *s = self.text(s),
            Value::Array(a) => a.iter_mut().for_each(|v| self.value(v)),
            Value::Object(o) => o.values_mut().for_each(|v| self.value(v)),
            _ => {}
        }
    }
}

/// Writes a new file `reports/<kind>-<stamp>.<ext>` in `root` and returns its path from there.
fn write(root: &Path, kind: &str, stamp: &str, ext: &str, text: &str) -> Result<String> {
    if stamp.is_empty() || !stamp.bytes().all(|b| b.is_ascii_digit() || b == b'-' || b == b'_') {
        return Err(refused("Not a time"));
    }
    let dir = root.join(DIR);
    match std::fs::symlink_metadata(&dir) {
        Ok(m) if m.is_symlink() => return Err(refused(format!("{DIR} is a link, so nothing is written there"))),
        Ok(m) if !m.is_dir() => return Err(refused(format!("{DIR} is not a folder"))),
        Ok(_) => {}
        Err(_) => std::fs::create_dir(&dir)?,
    }
    for n in 1..100 {
        let number = if n == 1 { String::new() } else { format!("-{n}") };
        let name = format!("{kind}-{stamp}{number}.{ext}");
        let path = dir.join(&name);
        // Creating a new file never follows a link and never takes the place of another file.
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut f) => {
                if let Err(e) = f.write_all(text.as_bytes()) {
                    let _ = std::fs::remove_file(&path);
                    return Err(e.into());
                }
                return Ok(format!("{DIR}/{name}"));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_symlink()) {
                    return Err(refused(format!("{DIR}/{name} is a link, so nothing is written there")));
                }
            }
            Err(e) => return Err(e.into()),
        }
    }
    Err(refused("There are too many reports of this moment"))
}

impl Studio {
    /// What takes out of a text what should not be handed on, for the project at `root`.
    fn scrubber(&self, root: &Path, given: Vec<String>) -> Result<Scrub> {
        if self.project_root()? != root {
            return Err(refused("Another project is open now, so these results were not saved"));
        }
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let homes = home.iter().flat_map(|h| [Some(h.clone()), h.canonicalize().ok()]).flatten();
        Ok(Scrub {
            secrets: needles(given.into_iter().chain(known_secrets(root))),
            root: root.to_string_lossy().into_owned(),
            homes: homes.map(|h| h.to_string_lossy().trim_end_matches('/').to_string()).collect(),
        })
    }

    /// The compilers that built the project's own files, and the settings that decide what they made.
    fn compiler_settings(&self) -> Option<Value> {
        let config = self.forge_config().ok()?;
        let mut solc: BTreeSet<String> = config["solc"].as_str().map(String::from).into_iter().collect();
        if solc.is_empty() {
            let built = self.artifacts(&self.output().ok()?).ok()?;
            let own = built.all.iter().filter(|(a, _)| !is_dependency(&a.source));
            solc.extend(own.filter_map(|(a, _)| a.compiler.clone()));
        }
        Some(json!({
            "solc": solc,
            "optimizer": config["optimizer"] == true,
            "optimizerRuns": config["optimizer_runs"].as_u64(),
            "viaIr": config["via_ir"] == true,
            "evmVersion": config["evm_version"].as_str(),
            "hardfork": config["hardfork"].as_str(),
        }))
    }

    /// For the audit's report, which the page writes itself: the texts without remote URLs, keys and home
    /// paths, and the compiler settings the report names.
    pub(crate) fn report_clean(&self, p: Clean) -> Result<Value> {
        let scrub = self.scrubber(&p.root, vec![])?;
        // In angle brackets the mark would be taken for a tag, and vanish from the page.
        let clean = |t: &str| scrub.text(t).replace(REMOVED, "(removed)");
        let mut settings = self.compiler_settings().unwrap_or(Value::Null);
        scrub.value(&mut settings);
        Ok(json!({ "texts": p.texts.iter().map(|t| clean(t)).collect::<Vec<_>>(), "settings": settings }))
    }

    pub(crate) fn report_save(&self, p: Save) -> Result<Value> {
        let scrub = self.scrubber(&p.root, p.secrets)?;
        let root = p.root;
        let mut content = p.content;
        let (ext, text) = match (p.kind.as_str(), &content) {
            // As forge wrote it, but for what is taken out.
            ("coverage", Value::String(lcov)) => ("lcov", scrub.text(lcov)),
            ("tests" | "mutation", Value::Object(_)) => {
                scrub.value(&mut content);
                ("json", serde_json::to_string_pretty(&content)? + "\n")
            }
            _ => return Err(refused("Not a report this app writes")),
        };
        let path = write(&root, &p.kind, &p.stamp, ext, &text)?;
        Ok(json!({ "path": path, "bytes": text.len() }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn scrub(secrets: &[&str]) -> Scrub {
        Scrub {
            secrets: needles(secrets.iter().map(|s| s.to_string())),
            root: "/home/ann/work/vault".into(),
            homes: vec!["/home/ann".into()],
        }
    }

    #[test]
    fn remote_urls_keys_and_home_paths_are_taken_out() {
        let key = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
        let s = scrub(&[key, "https://eth.example/v2/Zm9vYmFyYmF6cXV4MTIz"]);
        let text = s.text(
            "fork https://user:pw@rpc.example:8545/v2/abc. wss://x.example/ws?k=1, key Zm9vYmFyYmF6cXV4MTIz \
             (http://127.0.0.1:8545) http://localhost:1/a ipfs://cid /home/ann/work/vault/src/A.sol /home/ann/.foundry /home/annex",
        );
        assert_eq!(
            text,
            "fork <removed>. <removed>, key <removed> (http://127.0.0.1:8545) http://localhost:1/a ipfs://cid src/A.sol ~/.foundry /home/annex"
        );
        let decimal = "77814517325470205911140941194401928579557062014761831930645393041380819009408";
        for written in [key, &key[2..], &key[2..].to_uppercase(), decimal] {
            assert_eq!(s.text(&format!("k={written};")).replace("0x", ""), "k=<removed>;", "{written}");
        }
        assert_eq!(s.text("é://x “https://a.example/é” x"), "é://x “<removed> x");
        assert_eq!(s.text("://"), "://");
    }

    #[test]
    fn values_of_dot_env_are_secrets() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(".env"),
            "# A=commented-out\nexport A_TOKEN=\"quoted value\" # c\nB_KEY=plain-value # c\nexport C=\"quoted value\"\n",
        )
        .unwrap();
        let found = known_secrets(dir.path());
        assert!(found.contains(&"quoted value".into()) && found.contains(&"plain-value".into()), "{found:?}");
        assert!(!found.iter().any(|v| v.contains("commented")));
    }

    #[test]
    fn ordinary_values_are_not_secrets() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(".env"),
            "FOUNDRY_SRC=contracts\nNETWORK=arbitrum\nOWNER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266\nSALT=0x0000000000000000000000000000000000000000000000000000000000000001\nZERO=0x0000000000000000000000000000000000000000000000000000000000000000\n\
             API_KEY=contracts-key\nALCHEMY=Zm9vYmFyYmF6cXV4MTIz\nSEED=\"test test test test test test test test test test test junk\"\nNODE=https://a.example/x\n",
        )
        .unwrap();
        let found = needles(known_secrets(dir.path()));
        let s = Scrub { secrets: found, root: "/p".into(), homes: vec![] };
        let text = "SF:contracts/A.sol\nDA:1,10\narbitrum 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 0x0000000000000000000000000000000000000000000000000000000000000000";
        assert_eq!(s.text(text), text);
        let secret = "contracts-key Zm9vYmFyYmF6cXV4MTIz test test test test test test test test test test test junk";
        assert_eq!(s.text(secret), "<removed> <removed> <removed>");
    }

    #[test]
    fn never_over_another_file() {
        let dir = tempfile::tempdir().unwrap();
        let save = |text| write(dir.path(), "tests", "2026-01-02_03-04-05", "json", text).unwrap();
        let (a, b) = (save("one"), save("two"));
        assert_eq!(
            (a.as_str(), b.as_str()),
            ("reports/tests-2026-01-02_03-04-05.json", "reports/tests-2026-01-02_03-04-05-2.json")
        );
        assert_eq!(std::fs::read_to_string(dir.path().join(a)).unwrap(), "one");
    }

    #[test]
    fn links_are_refused_and_nothing_leaves_the_project() {
        let (dir, outside) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let save = |stamp| write(dir.path(), "tests", stamp, "json", "x");
        let reports = dir.path().join(DIR);
        symlink(outside.path(), &reports).unwrap();
        assert!(save("1").unwrap_err().to_string().contains("is a link"));
        std::fs::remove_file(&reports).unwrap();
        std::fs::write(&reports, "a file").unwrap();
        assert!(save("1").unwrap_err().to_string().contains("not a folder"));
        std::fs::remove_file(&reports).unwrap();
        std::fs::create_dir(&reports).unwrap();
        // Also one that leads nowhere yet.
        symlink(outside.path().join("new"), reports.join("tests-1.json")).unwrap();
        assert!(save("1").unwrap_err().to_string().contains("is a link"));
        assert!(save("../../x").is_err() && save("").is_err());
        assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
    }
}
