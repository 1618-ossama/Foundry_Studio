//! Plugins: a folder with `plugin.json` contributing commands (Foundry tools only, argument
//! templates), lessons, trace decoders (data) and views. A view is HTML and JavaScript; it is
//! served with its own CSP, meant for a sandboxed frame. Nothing of a plugin is used before the user has
//! enabled exactly these bytes: the core holds back views, the page everything else, which is data. No
//! plugin code runs in this process.

use crate::toolchain::TOOLS;
use crate::{Result, Studio, StudioError};
use ring::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Component, Path, PathBuf};

const MAX_MANIFEST: u64 = 1 << 20;
/// Room for a large charting library. Every listing reads and hashes all views, so there has to be an end.
const MAX_VIEW: u64 = 2 << 20;
const MAX_VIEWS: usize = 8;
const MAX_DECODERS: usize = 200;

/// The only chain methods a view may use. All of them read.
pub const VIEW_RPC: [&str; 16] = [
    "eth_accounts",
    "eth_blockNumber",
    "eth_call",
    "eth_chainId",
    "eth_estimateGas",
    "eth_feeHistory",
    "eth_gasPrice",
    "eth_getBalance",
    "eth_getBlockByHash",
    "eth_getBlockByNumber",
    "eth_getCode",
    "eth_getLogs",
    "eth_getStorageAt",
    "eth_getTransactionByHash",
    "eth_getTransactionCount",
    "eth_getTransactionReceipt",
];

/// No network, no subresources. `sandbox` keeps the origin opaque even outside our frame.
const VIEW_CSP: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; \
form-action 'none'; base-uri 'none'";

/// Response headers of a view, the same for every transport.
pub const VIEW_HEADERS: [(&str, &str); 6] = [
    ("Content-Type", "text/html; charset=utf-8"),
    ("Content-Security-Policy", VIEW_CSP),
    ("X-Content-Type-Options", "nosniff"),
    ("X-DNS-Prefetch-Control", "off"),
    ("Referrer-Policy", "no-referrer"),
    ("Cache-Control", "no-store"),
];

/// The `window.studio` client that precedes every view.
const CLIENT: &str = include_str!("plugin-client.js");

#[derive(Serialize, Deserialize)]
pub struct Input {
    name: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    default: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct PluginCommand {
    title: String,
    tool: String,
    /// `${name}` placeholders are filled from `inputs`, one argv entry each.
    args: Vec<String>,
    #[serde(default)]
    inputs: Vec<Input>,
}

#[derive(Serialize, Deserialize)]
pub struct View {
    id: String,
    title: String,
    /// Relative to the plugin folder.
    file: String,
}

/// Names for trace data: a label for `addresses`, and ABI fragments to decode with.
#[derive(Serialize, Deserialize)]
pub struct Decoder {
    name: String,
    #[serde(default)]
    addresses: Vec<String>,
    /// Signatures such as `event Deposit(address indexed to, uint256 wad)`, or JSON ABI items.
    #[serde(default)]
    abi: Vec<Value>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Plugin {
    id: String,
    name: String,
    version: String,
    description: String,
    commands: Vec<PluginCommand>,
    /// Same shape as the built-in lessons (docs/plugins.md).
    lessons: Vec<Value>,
    decoders: Vec<Decoder>,
    views: Vec<View>,
    #[serde(skip_deserializing)]
    error: Option<String>,
    /// Why the views cannot be used; the rest of the plugin still works.
    #[serde(skip_deserializing)]
    view_error: Option<String>,
    /// Of the manifest and view files: what enabling approves. Missing if the plugin could not be read.
    #[serde(skip_deserializing)]
    hash: Option<String>,
    /// `off`, `on`, or `changed` since it was enabled.
    #[serde(skip_deserializing)]
    state: &'static str,
}

/// A plugin read once: what is hashed is what gets served.
struct Loaded {
    plugin: Plugin,
    files: BTreeMap<String, String>,
}

/// Folder and view ids end up in URLs and messages.
fn plain_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// Text shown in the app's own chrome must not be able to reorder or hide what surrounds it.
fn visible(s: &str) -> bool {
    !s.chars().any(|c| {
        c.is_control()
            || matches!(c, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
    })
}

fn plain_text(s: &str) -> bool {
    s.chars().count() <= 60 && visible(s)
}

/// The texts that have no length of their own to keep to. A description may have several lines.
fn check_texts(p: &Plugin) -> std::result::Result<(), String> {
    if !visible(&p.name) || !visible(&p.version) || !visible(&p.description.replace(['\n', '\r', '\t'], " ")) {
        return Err("name, version and description must not hold invisible or direction-changing characters".into());
    }
    for c in &p.commands {
        let inputs = c.inputs.iter().flat_map(|i| [Some(&i.name), i.label.as_ref(), i.default.as_ref()]).flatten();
        if !std::iter::once(&c.title).chain(&c.args).chain(inputs).all(|s| visible(s)) {
            return Err(format!("command `{}` holds invisible or direction-changing characters", c.title.escape_debug()));
        }
    }
    Ok(())
}

/// Reads `rel` below `root` (canonical): a regular file, reached without `..` or symlinks.
fn read_inside(root: &Path, rel: &str, max: u64) -> std::result::Result<String, String> {
    let p = Path::new(rel);
    if !visible(rel) {
        return Err(format!("`{}` holds invisible or direction-changing characters", rel.escape_debug()));
    }
    if rel.is_empty() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("`{}` is not a path inside the plugin folder", rel.escape_debug()));
    }
    let mut at = root.to_path_buf();
    for c in p.components() {
        at.push(c);
        let meta = at.symlink_metadata().map_err(|e| format!("{rel}: {e}"))?;
        if meta.file_type().is_symlink() {
            return Err(format!("{rel}: symbolic links are not followed"));
        }
    }
    // Non-blocking, so that a pipe put there cannot hang the app.
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&at)
        .map_err(|e| format!("{rel}: {e}"))?;
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return Err(format!("{rel} is not a file"));
    }
    let mut text = String::new();
    file.take(max + 1).read_to_string(&mut text).map_err(|e| format!("{rel}: {e}"))?;
    if text.len() as u64 > max {
        return Err(format!("{rel} is larger than {} KB", max >> 10));
    }
    Ok(text)
}

fn check_decoders(decoders: &[Decoder]) -> std::result::Result<(), String> {
    let address = |a: &String| a.len() == 42 && a.starts_with("0x") && a[2..].chars().all(|c| c.is_ascii_hexdigit());
    if decoders.len() > MAX_DECODERS {
        return Err(format!("more than {MAX_DECODERS} decoders"));
    }
    for d in decoders {
        if d.name.is_empty() || !plain_text(&d.name) {
            return Err(format!("decoder name `{}` must be 1 to 60 plain characters", d.name.escape_debug()));
        }
        if let Some(a) = d.addresses.iter().find(|a| !address(a)) {
            return Err(format!("decoder `{}`: `{}` is not an address", d.name, a.escape_debug()));
        }
    }
    Ok(())
}

fn check_views(root: &Path, id: &str, views: &[View]) -> std::result::Result<BTreeMap<String, String>, String> {
    if !plain_id(id) {
        return Err("a plugin with views needs a folder name of letters, digits, `.`, `-` and `_`".into());
    }
    if views.len() > MAX_VIEWS {
        return Err(format!("more than {MAX_VIEWS} views"));
    }
    let mut files = BTreeMap::new();
    for v in views {
        if !plain_id(&v.id) || v.title.is_empty() || !plain_text(&v.title) {
            return Err(format!("view `{}` needs a plain id and a title of up to 60 characters", v.id.escape_debug()));
        }
        if files.insert(v.id.clone(), read_inside(root, &v.file, MAX_VIEW)?).is_some() {
            return Err(format!("two views are called `{}`", v.id));
        }
    }
    Ok(files)
}

fn load(dir: &Path, id: &str) -> std::result::Result<Loaded, String> {
    if !visible(id) {
        return Err("the folder name holds invisible or direction-changing characters".into());
    }
    // The folder itself may be a link the user made; nothing inside it may be.
    let root = dir.canonicalize().map_err(|e| e.to_string())?;
    let manifest = read_inside(&root, "plugin.json", MAX_MANIFEST)?;
    let mut p: Plugin = serde_json::from_str(&manifest).map_err(|e| e.to_string())?;
    if let Some(c) = p.commands.iter().find(|c| !TOOLS.contains(&c.tool.as_str())) {
        let (title, tool) = (c.title.escape_debug(), c.tool.escape_debug());
        return Err(format!("command `{title}` uses `{tool}`; only {} are allowed", TOOLS.join(", ")));
    }
    check_texts(&p)?;
    check_decoders(&p.decoders)?;
    p.id = id.into();
    p.state = "off";
    let mut files = BTreeMap::new();
    if !p.views.is_empty() {
        match check_views(&root, id, &p.views) {
            Ok(f) => files = f,
            Err(e) => p.view_error = Some(e),
        }
    }
    // Views that cannot be used are not part of it, so that repairing them needs a new approval.
    let mut h = Context::new(&SHA256);
    for part in std::iter::once(&manifest).chain(p.views.iter().filter_map(|v| files.get(&v.id))) {
        h.update(&(part.len() as u64).to_le_bytes());
        h.update(part.as_bytes());
    }
    let digest = h.finish();
    let half = |i: usize| u128::from_be_bytes(digest.as_ref()[i * 16..][..16].try_into().expect("SHA-256"));
    p.hash = Some(format!("{:032x}{:032x}", half(0), half(1)));
    Ok(Loaded { plugin: p, files })
}

#[derive(Deserialize)]
pub struct Enable {
    id: String,
    /// The hash the user was shown.
    hash: String,
}

#[derive(Deserialize)]
pub struct Id {
    id: String,
}

#[derive(Deserialize)]
pub struct ViewRpc {
    id: String,
    method: String,
    #[serde(default)]
    params: Value,
}

impl Studio {
    /// Not a `store.*` document: its name is one those methods refuse.
    fn enabled_path(&self) -> PathBuf {
        self.cfg.data_dir.join("plugins.enabled.json")
    }

    fn enabled(&self) -> BTreeMap<String, String> {
        std::fs::read(self.enabled_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    fn set_enabled(&self, id: &str, hash: Option<&str>) -> Result<Value> {
        let _g = self.store_lock.lock().unwrap();
        let mut all = self.enabled();
        match hash {
            Some(h) => all.insert(id.into(), h.into()),
            None => all.remove(id),
        };
        let tmp = self.enabled_path().with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(&all)?)?;
        std::fs::rename(tmp, self.enabled_path())?;
        Ok(json!(true))
    }

    fn plugin(&self, id: &str) -> std::result::Result<Loaded, String> {
        let dir = self.cfg.data_dir.join("plugins").join(id);
        if Path::new(id).components().count() != 1 || id == ".." || !dir.is_dir() {
            return Err(format!("no plugin is called `{id}`"));
        }
        let mut l = load(&dir, id)?;
        l.plugin.state = match (self.enabled().get(id), &l.plugin.hash) {
            (Some(was), Some(now)) if was == now => "on",
            (Some(_), _) => "changed",
            (None, _) => "off",
        };
        Ok(l)
    }

    pub(crate) fn plugins_list(&self) -> Vec<Plugin> {
        let Ok(rd) = self.cfg.data_dir.join("plugins").read_dir() else { return vec![] };
        let mut v: Vec<Plugin> = rd
            .flatten()
            .filter(|e| e.path().is_dir())
            .map(|e| {
                let id = e.file_name().to_string_lossy().into_owned();
                match self.plugin(&id) {
                    Ok(l) => l.plugin,
                    // Nothing is done with a plugin that failed to load, so its id is only ever read.
                    Err(err) => {
                        let id = id.escape_debug().to_string();
                        Plugin { name: id.clone(), id, error: Some(err), state: "off", ..Default::default() }
                    }
                }
            })
            .collect();
        v.sort_by(|a, b| a.id.cmp(&b.id));
        v
    }

    pub(crate) fn plugins_enable(&self, p: Enable) -> Result<Value> {
        let l = self.plugin(&p.id).map_err(StudioError::BadRequest)?;
        if l.plugin.hash.as_ref() != Some(&p.hash) {
            return Err(StudioError::BadRequest("The plugin's files changed. Press Reload, then enable it again.".into()));
        }
        self.set_enabled(&p.id, Some(&p.hash))
    }

    pub(crate) fn plugins_disable(&self, p: Id) -> Result<Value> {
        self.set_enabled(&p.id, None)
    }

    /// A chain read on behalf of a view of an enabled plugin.
    pub(crate) fn plugins_rpc(&self, p: ViewRpc) -> Result<Value> {
        if !self.enabled().contains_key(&p.id) {
            return Err(StudioError::BadRequest(format!("plugin `{}` is not enabled", p.id)));
        }
        if !VIEW_RPC.contains(&p.method.as_str()) {
            return Err(StudioError::BadRequest(format!("views may not call `{}`; they can only read the chain", p.method)));
        }
        self.rpc_call(crate::rpc::Rpc { method: p.method, params: p.params, consent: Default::default() })
    }

    /// The document for `/<plugin>/<view>`, to be sent with [`VIEW_HEADERS`].
    pub fn plugin_view(&self, path: &str) -> (u16, String) {
        let found = || {
            let (id, view) = path.trim_start_matches('/').split_once('/').ok_or("no such view")?;
            let mut l = self.plugin(id).map_err(|_| "no such view")?;
            if l.plugin.state != "on" {
                return Err("This view is not enabled. Enable the plugin in Settings.");
            }
            let html = l.files.remove(view).ok_or("no such view")?;
            Ok((id.to_string(), view.to_string(), html))
        };
        match found() {
            // Our policy and client come first: nothing in the plugin's file can precede them.
            Ok((id, view, html)) => (
                200,
                format!(
                    "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"{}\">\
                     <script>({CLIENT})({})</script>\n{html}",
                    VIEW_CSP.trim_start_matches("sandbox allow-scripts; "),
                    json!({ "plugin": id, "view": view }),
                ),
            ),
            Err(why) => (403, format!("<!doctype html><meta charset=\"utf-8\"><p>{why}</p>")),
        }
    }
}
