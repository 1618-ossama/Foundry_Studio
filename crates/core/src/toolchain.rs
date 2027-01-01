//! Finds Foundry. Precedence: explicit setting, ~/.foundry/bin, PATH, bundled copy — so a user's
//! own (newer) install always wins over what the AppImage carries.

use crate::process::{child_env, first_line, strip_ansi, Output};
use crate::{Result, Studio, StudioError};
use serde::Serialize;
use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

pub const TOOLS: [&str; 4] = ["forge", "cast", "anvil", "chisel"];

#[derive(Serialize)]
pub struct Tool {
    name: &'static str,
    path: Option<PathBuf>,
    version: Option<String>,
    source: Option<&'static str>,
}

/// The Foundry release this app was written for and tested with.
pub(crate) const TESTED: &str = "1.11.0";

#[derive(Serialize)]
pub struct Toolchain {
    tested: &'static str,
    tools: Vec<Tool>,
    foundryup: Option<PathBuf>,
    /// solc versions already on disk; builds with these work offline.
    solc: Vec<String>,
    /// The fast compiler that comes with newer releases is there.
    solar: bool,
    data_dir: PathBuf,
}

pub(crate) fn executable(p: &Path) -> bool {
    p.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

/// Where a first project is suggested to go. Nothing is made there before the user creates one.
pub(crate) fn projects_dir() -> Option<PathBuf> {
    Some(home()).filter(|h| h.is_absolute()).map(|h| h.join("foundry-projects"))
}

fn path_dirs() -> Vec<PathBuf> {
    let scrubbed = child_env().into_iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.unwrap_or_default());
    let path = scrubbed.unwrap_or_else(|| std::env::var("PATH").unwrap_or_default());
    std::env::split_paths(&path).filter(|p| p.is_absolute()).collect()
}

impl Studio {
    pub(crate) fn tool_dirs(&self) -> Vec<(PathBuf, &'static str)> {
        let mut dirs = vec![];
        if let Some(d) = self.setting("foundryDir").as_str().filter(|s| !s.is_empty()) {
            dirs.push((PathBuf::from(d), "settings"));
        }
        let foundry = std::env::var_os("FOUNDRY_DIR").map(PathBuf::from).unwrap_or_else(|| home().join(".foundry"));
        dirs.push((foundry.join("bin"), "foundryup"));
        dirs.extend(path_dirs().into_iter().map(|p| (p, "PATH")));
        dirs.extend(self.cfg.bundled_tools.clone().map(|p| (p, "bundled")));
        dirs
    }

    pub(crate) fn resolve_tool(&self, name: &str) -> Result<(PathBuf, &'static str)> {
        if !TOOLS.contains(&name) {
            return Err(StudioError::BadRequest(format!("`{name}` is not a permitted tool")));
        }
        self.find(name).ok_or_else(|| StudioError::ToolMissing(name.into()))
    }

    /// Programs that are not part of Foundry but help it are often in places that a desktop launcher
    /// leaves out of PATH.
    pub(crate) fn find_helper(&self, name: &str) -> Option<PathBuf> {
        let usual =
            [home().join(".local/bin"), "/usr/local/bin".into(), "/usr/bin".into(), "/home/linuxbrew/.linuxbrew/bin".into()];
        path_dirs().into_iter().chain(usual).map(|d| d.join(name)).find(|p| executable(p))
    }

    fn find(&self, name: &str) -> Option<(PathBuf, &'static str)> {
        self.tool_dirs().into_iter().map(|(d, s)| (d.join(name), s)).find(|(p, _)| executable(p))
    }

    /// The one that was released with the forge in use. Another may not understand what that forge tells it.
    pub(crate) fn solar(&self) -> Option<PathBuf> {
        let (forge, _) = self.find("forge")?;
        let real = forge.canonicalize().ok()?;
        [forge, real].iter().filter_map(|f| f.parent().map(|d| d.join("solar"))).find(|p| executable(p))
    }

    pub(crate) fn toolchain_status(&self) -> Toolchain {
        let tools = std::thread::scope(|s| {
            let handles = TOOLS.map(|name| {
                s.spawn(move || {
                    let found = self.find(name);
                    let version = found.as_ref().and_then(|(p, _)| {
                        let line = first_line(p, &["--version"])?;
                        Some(line.split("Version:").last().unwrap_or(&line).trim().to_string())
                    });
                    Tool { name, source: found.as_ref().map(|f| f.1), path: found.map(|f| f.0), version }
                })
            });
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        let mut solc: Vec<String> = [home().join(".local/share/svm"), home().join(".svm")]
            .iter()
            .filter_map(|d| d.read_dir().ok())
            .flatten()
            .flatten()
            .filter(|e| e.path().join(format!("solc-{}", e.file_name().to_string_lossy())).exists())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        solc.sort();
        solc.dedup();
        Toolchain {
            tools,
            foundryup: self.find("foundryup").map(|f| f.0),
            solc,
            solar: self.solar().is_some(),
            tested: TESTED,
            data_dir: self.cfg.data_dir.clone(),
        }
    }

    /// Runs an already installed `foundryup`. First-time installs are left to the user because the
    /// official installer is a remote script; the UI shows the command instead of executing it.
    pub(crate) fn toolchain_update(&self) -> Result<Value> {
        let (bin, _) = self.find("foundryup").ok_or_else(|| StudioError::ToolMissing("foundryup".into()))?;
        // foundryup refuses to replace a running program, but only says so after going to the network.
        if self.anvil_status().managed() {
            return Err(StudioError::BadRequest(
                "Stop the local node first: foundryup cannot replace anvil while it runs.".into(),
            ));
        }
        if !self.networks_status().is_empty() {
            return Err(StudioError::BadRequest(
                "Stop the extra chains in Networks first: foundryup cannot replace anvil while they run.".into(),
            ));
        }
        if self.jobs.busy() {
            return Err(StudioError::BadRequest(
                "Wait for the running Foundry command to finish, or cancel it, then update.".into(),
            ));
        }
        // The editor's language server is forge, too. It is told when it can start again.
        self.updating.store(true, Ordering::SeqCst);
        self.lsp.stop();
        self.vars.stop();
        let o = self.run_bin(&bin, "foundryup", &[], &[], None, true);
        self.updating.store(false, Ordering::SeqCst);
        self.emit("toolchain:updated", Value::Null);
        let o = o?;
        if o.code != 0 {
            return Err(update_failure(&o));
        }
        Ok(json!(self.toolchain_status()))
    }
}

/// foundryup prints a banner on stderr, then its reason as numbered lines under `Error:`, the root
/// cause last.
fn update_failure(o: &Output) -> StudioError {
    let text = strip_ansi(&format!("{}\n{}", o.stdout, o.stderr));
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.contains(".xOx")).collect();
    let causes: Vec<&str> = lines
        .iter()
        .skip_while(|l| **l != "Error:")
        .skip(1)
        .map_while(|l| l.split_once(": ").filter(|(n, _)| n.parse::<u8>().is_ok()).map(|c| c.1))
        .collect();
    let reason = match causes[..] {
        [] => lines.iter().rev().find(|l| !l.is_empty()).unwrap_or(&"no output").to_string(),
        [only] => only.to_string(),
        [first, .., root] => format!("{first}: {root}"),
    };
    let hint = if text.contains("error sending request") { " Check the network connection and try again." } else { "" };
    let kept: Vec<&str> = lines.into_iter().filter(|l| !l.is_empty()).collect();
    StudioError::Tool {
        message: format!("foundryup failed (exit {}): {}.{hint}", o.code, reason.trim_end_matches('.')),
        detail: kept[kept.len().saturating_sub(40)..].join("\n"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(stdout: &str, stderr: &str) -> String {
        update_failure(&Output { code: 1, stdout: stdout.into(), stderr: stderr.into() }).to_string()
    }

    #[test]
    fn says_why_foundryup_failed() {
        let banner = "\n.xOx.xOx.xOx\n Portable and modular toolkit\n.xOx.xOx.xOx\n";
        // Both as printed by foundryup 2.0.0.
        let running = "Error: \n   0: \u{1b}[91m'anvil' is currently running. Please stop the process and try again.\u{1b}[0m\n\nLocation:\n   src/process.rs:27\n";
        assert_eq!(
            message("", &format!("{banner}{running}")),
            "foundryup failed (exit 1): 'anvil' is currently running. Please stop the process and try again."
        );
        let offline = "Error: \n   0: failed to fetch release tags\n   1: error sending request for url (https://x)\n   2: dns error\n\nLocation:\n   src/download.rs:101\n";
        assert_eq!(
            message(" WARN retrying\n", &format!("{banner}{offline}")),
            "foundryup failed (exit 1): failed to fetch release tags: dns error. Check the network connection and try again."
        );
        assert_eq!(message("", &format!("{banner}disk full\n\n")), "foundryup failed (exit 1): disk full.");
    }
}
