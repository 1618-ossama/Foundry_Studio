//! An experiment as one file: chain state, node settings, address labels, the contracts involved and
//! their sources, and the transactions worth looking at, with notes.
//!
//! # Format, version 1
//!
//! A `*.experiment.json.gz` file is one gzip'd JSON object ([`Doc`]; unknown fields are refused):
//!
//! ```text
//! format        "foundry-studio-experiment"
//! version       1
//! title, notes  text; notes are Markdown
//! createdAt     Unix time in milliseconds
//! anvil         client version of the node it was taken from
//! node          { chainId, hardfork, gasLimit }          no port, mnemonic or RPC URL
//! fork          null, or { block }: the chain was forked there
//! head          { number, hash } of the newest block
//! history       "listed" or "all": which transactions can be traced
//! transactions  [{ hash, note, block }] in the author's order
//! labels        [{ address, name, contract?, lab?, kept? }]
//! contracts     [{ name, source, abi, deployedBytecode, sourceMap, immutables, storageLayout,
//!                  files: { sourceId: path }, edits: { sourceId: [{ start, end, len }] } }]
//! sources       { path: text }, paths relative to the project
//! state         Anvil's state dump, as JSON: accounts, blocks, transactions and historical_states
//! ```
//!
//! # What Anvil can replay
//!
//! Transactions and receipts survive any state dump, but a trace re-runs the transaction on the
//! state of the block before it. Anvil only dumps those states for `anvil_dumpState(true)`, one full
//! state per block, so by default only the states the listed transactions need are kept.
//! `anvil_loadState` is limited to a 2 MB request, so loading starts a node with `--load-state`.
//!
//! A fork's dump holds what the fork fetched or changed, not the upstream chain or its URL. The
//! listed transactions replay without it; reading anything else, sending new transactions to forked
//! contracts, or seeing blocks before the fork needs an endpoint for that chain.

use crate::anvil::{check_url, AnvilConfig};
use crate::{rpc, Result, Studio, StudioError};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use std::collections::{BTreeMap, HashSet};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const FORMAT: &str = "foundry-studio-experiment";
const VERSION: u32 = 1;
const SUFFIX: &str = ".experiment.json.gz";
/// Limits on a file, as stored and after decompression.
const MAX_PACKED: u64 = 64 << 20;
const MAX_JSON: u64 = 256 << 20;
const MAX_SOURCES: usize = 16 << 20;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Doc {
    format: String,
    version: u32,
    title: String,
    notes: String,
    created_at: u64,
    anvil: String,
    node: Settings,
    fork: Option<Fork>,
    head: Head,
    history: History,
    transactions: Vec<Tx>,
    labels: Vec<Label>,
    contracts: Vec<Contract>,
    sources: BTreeMap<String, String>,
    state: Box<RawValue>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    chain_id: u64,
    hardfork: Option<String>,
    gas_limit: Option<u64>,
}

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
struct Fork {
    block: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Head {
    number: u64,
    hash: String,
}

#[derive(Deserialize, Serialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
enum History {
    Listed,
    All,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Tx {
    hash: String,
    note: String,
    #[serde(default)]
    block: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Label {
    address: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    contract: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lab: Option<bool>,
    /// The user set this name, so the app does not replace it with what the code says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kept: Option<bool>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Contract {
    name: String,
    source: String,
    abi: Vec<Value>,
    deployed_bytecode: String,
    source_map: String,
    immutables: Option<BTreeMap<String, Vec<Range>>>,
    storage_layout: Option<Layout>,
    files: BTreeMap<String, String>,
    edits: BTreeMap<String, Vec<Edit>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Range {
    start: u32,
    length: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    start: u32,
    end: u32,
    len: u32,
}

#[derive(Deserialize, Serialize)]
struct Layout {
    storage: Vec<Var>,
    types: Option<BTreeMap<String, Type>>,
}

#[derive(Deserialize, Serialize)]
struct Var {
    label: String,
    slot: String,
    offset: u32,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Type {
    encoding: String,
    label: String,
    number_of_bytes: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    members: Option<Vec<Var>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Export {
    path: PathBuf,
    title: String,
    notes: String,
    transactions: Vec<Tx>,
    labels: Vec<Label>,
    contracts: Vec<Exported>,
    all_history: bool,
    include_sources: bool,
    /// Carried over when re-exporting a fork experiment that was loaded without its endpoint.
    fork_block: Option<u64>,
}

#[derive(Deserialize)]
struct Exported {
    #[serde(flatten)]
    contract: Value,
    /// Sources the page already holds (an imported experiment); the rest come from the project.
    #[serde(default)]
    text: BTreeMap<String, String>,
}

#[derive(Deserialize)]
pub struct Inspect {
    path: PathBuf,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Load {
    path: PathBuf,
    /// From the summary the user confirmed: the file must still be that one.
    stamp: String,
    fork_url: Option<String>,
}

fn bad(message: impl Into<String>) -> StudioError {
    StudioError::BadRequest(message.into())
}

fn ensure(ok: bool, what: &str) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(bad(format!("This is not a valid experiment file: {what}.")))
    }
}

fn is_hex(s: &str, digits: std::ops::RangeInclusive<usize>) -> bool {
    s.strip_prefix("0x").is_some_and(|h| digits.contains(&h.len()) && h.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn is_address(s: &str) -> bool {
    is_hex(s, 40..=40)
}
fn is_hash(s: &str) -> bool {
    is_hex(s, 64..=64)
}
fn plain(s: &str, max: usize) -> bool {
    s.len() <= max && !s.chars().any(char::is_control)
}
/// A path that stays inside whatever it is relative to. It is only ever a name here, never opened on
/// import.
fn relative(s: &str) -> bool {
    !s.is_empty()
        && plain(s, 400)
        && !s.contains('\\')
        && !s.contains(':')
        && Path::new(s).components().all(|c| matches!(c, Component::Normal(_)))
}

fn parse<T: DeserializeOwned>(raw: &RawValue, what: &str) -> Result<T> {
    serde_json::from_str(raw.get()).map_err(|e| bad(format!("This is not a valid experiment file: {what}: {e}.")))
}

#[derive(Deserialize)]
struct Account {
    #[serde(default)]
    nonce: u64,
    #[serde(default)]
    balance: String,
    code: Option<String>,
    #[serde(default)]
    storage: BTreeMap<String, String>,
}

fn accounts(all: &BTreeMap<String, Account>) -> Result<()> {
    for (address, a) in all {
        let _ = a.nonce;
        ensure(is_address(address), "an account address is malformed")?;
        ensure(a.balance.is_empty() || is_hex(&a.balance, 1..=64), "a balance is malformed")?;
        ensure(a.code.as_ref().is_none_or(|c| c == "0x" || is_hex(c, 1..=2 << 20)), "account code is malformed")?;
        ensure(a.storage.iter().all(|(k, v)| is_hex(k, 1..=64) && is_hex(v, 1..=64)), "a storage slot is malformed")?;
    }
    Ok(())
}

#[derive(Deserialize)]
struct Past {
    accounts: BTreeMap<String, Account>,
    #[serde(default)]
    storage: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default)]
    block_hashes: BTreeMap<String, String>,
    #[serde(default, rename = "account_states")]
    _account_states: Option<Value>,
}

type Sections = BTreeMap<String, Box<RawValue>>;
type Historical = Vec<(String, Box<RawValue>)>;

/// Checks the parts of the state Studio relies on; Anvil parses the rest strictly itself.
/// Returns the hashes of the mined transactions.
fn check_state(state: &RawValue) -> Result<HashSet<String>> {
    const KEYS: [&str; 6] = ["block", "accounts", "best_block_number", "blocks", "transactions", "historical_states"];
    let s: Sections = parse(state, "state")?;
    ensure(s.keys().all(|k| KEYS.contains(&k.as_str())), "the state has an unknown section")?;
    let need = |k: &str| s.get(k).ok_or_else(|| bad(format!("This is not a valid experiment file: the state has no {k}.")));
    accounts(&parse(need("accounts")?, "accounts")?)?;
    ensure(parse::<Value>(need("block")?, "block")?.is_object(), "the block environment is not an object")?;
    let blocks: Vec<Value> = parse(need("blocks")?, "blocks")?;
    ensure(blocks.len() <= 100_000 && blocks.iter().all(|b| b["header"].is_object()), "the blocks are malformed")?;
    let txs: Vec<Value> = parse(need("transactions")?, "transactions")?;
    let mut hashes = HashSet::new();
    for t in &txs {
        let h = t["info"]["transaction_hash"].as_str().filter(|h| is_hash(h));
        hashes.insert(h.ok_or_else(|| bad("This is not a valid experiment file: a transaction has no hash."))?.to_lowercase());
    }
    if let Some(h) = s.get("historical_states").filter(|h| h.get() != "null") {
        for (hash, past) in parse::<Historical>(h, "history")? {
            let past: Past = parse(&past, "history")?;
            ensure(is_hash(&hash), "a history entry is malformed")?;
            accounts(&past.accounts)?;
            let slots = |m: &BTreeMap<String, String>| m.iter().all(|(k, v)| is_hex(k, 1..=64) && is_hex(v, 1..=64));
            ensure(past.storage.iter().all(|(a, m)| is_address(a) && slots(m)), "history storage is malformed")?;
            ensure(slots(&past.block_hashes), "history block hashes are malformed")?;
        }
    }
    Ok(hashes)
}

const ABI_KINDS: [&str; 6] = ["function", "event", "error", "constructor", "fallback", "receive"];

fn abi_params(v: &Value, depth: usize) -> bool {
    v.is_null()
        || depth < 16
            && v.as_array().is_some_and(|a| {
                a.iter().all(|p| {
                    p["type"].as_str().is_some_and(|t| plain(t, 100))
                        && (p["name"].is_null() || p["name"].as_str().is_some_and(|n| plain(n, 200)))
                        && abi_params(&p["components"], depth + 1)
                })
            })
}

fn abi_item(v: &Value) -> bool {
    let kind = v["type"].as_str().unwrap_or("");
    let named = v["name"].as_str().is_some_and(|n| plain(n, 200));
    ABI_KINDS.contains(&kind)
        && (named || !["function", "event", "error"].contains(&kind))
        && abi_params(&v["inputs"], 0)
        && abi_params(&v["outputs"], 0)
}

/// Every field, for files read and about to be written alike.
fn check(d: &Doc) -> Result<()> {
    ensure(plain(&d.title, 200), "the title is longer than 200 bytes or has control characters")?;
    ensure(d.notes.len() <= 100_000, "the notes are longer than 100 kB")?;
    ensure(plain(&d.anvil, 200), "the Anvil version is malformed")?;
    ensure(d.node.chain_id > 0, "the chain ID is 0")?;
    let fork_name = |h: &String| !h.is_empty() && h.len() <= 20 && h.bytes().all(|b| b.is_ascii_alphanumeric());
    ensure(d.node.hardfork.as_ref().is_none_or(fork_name), "the hardfork is malformed")?;
    ensure(d.node.gas_limit.is_none_or(|g| g <= 1_000_000_000_000), "the gas limit is too large")?;
    ensure(is_hash(&d.head.hash), "the head hash is malformed")?;
    ensure(d.transactions.len() <= 500, "it lists more than 500 transactions")?;
    let mined = check_state(&d.state)?;
    let mut seen = HashSet::new();
    for t in &d.transactions {
        ensure(is_hash(&t.hash) && t.note.len() <= 20_000, "a transaction entry is malformed or its note is over 20 kB")?;
        ensure(seen.insert(t.hash.to_lowercase()), "a transaction is listed twice")?;
        ensure(mined.contains(&t.hash.to_lowercase()), "a listed transaction is not in the chain state")?;
    }
    ensure(d.labels.len() <= 2000, "it has more than 2000 labels")?;
    for l in &d.labels {
        ensure(is_address(&l.address) && plain(&l.name, 100), "a label is malformed")?;
        ensure(l.contract.as_ref().is_none_or(|c| plain(c, 100)), "a label is malformed")?;
    }
    ensure(d.contracts.len() <= 200, "it has more than 200 contracts")?;
    for c in &d.contracts {
        ensure(plain(&c.name, 100) && !c.name.is_empty() && relative(&c.source), "a contract name or source path is unsafe")?;
        ensure(c.abi.len() <= 2000 && c.abi.iter().all(abi_item), "an ABI is malformed")?;
        ensure(c.deployed_bytecode == "0x" || is_hex(&c.deployed_bytecode, 1..=1 << 20), "bytecode is malformed")?;
        let map = |b: u8| b.is_ascii_digit() || b":;-io".contains(&b) || b == b'j';
        ensure(c.source_map.len() <= 1 << 20 && c.source_map.bytes().all(map), "a source map is malformed")?;
        let id = |k: &String| k.parse::<u32>().is_ok();
        ensure(c.files.iter().all(|(k, p)| id(k) && relative(p)), "a source file path is unsafe")?;
        ensure(c.edits.keys().all(id), "source edits are malformed")?;
    }
    ensure(d.sources.len() <= 500, "it has more than 500 source files")?;
    ensure(d.sources.keys().all(|p| relative(p)), "a source path is unsafe")?;
    ensure(d.sources.values().map(String::len).sum::<usize>() <= MAX_SOURCES, "the sources are larger than 16 MB")
}

/// Public keys of Anvil's first two accounts, which scripts often paste in.
const DEV_KEYS: [&str; 2] = [
    "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    "59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
];

/// What in `text` must not leave this machine, if anything. A bare 32-byte value is not taken for a
/// key, since hashes and slots look the same; it has to be used or named like one.
fn leak(text: &str, secrets: &[String]) -> Option<&'static str> {
    if secrets.iter().any(|s| text.contains(s.as_str())) {
        return Some("a path, RPC URL or mnemonic of this machine");
    }
    let home = |prefix: &str| {
        text.match_indices(prefix).any(|(i, _)| text[i + prefix.len()..].starts_with(|c: char| c.is_ascii_alphanumeric()))
    };
    if home("/home/") || home("/Users/") || home("\\Users\\") {
        return Some("a path with a user name");
    }
    for (i, _) in text.match_indices("://") {
        let url = text[i + 3..].split(|c: char| c.is_whitespace() || "\"'`<>()[]".contains(c)).next().unwrap_or("");
        let (host, rest) = url.split_at(url.find(['/', '?', '#']).unwrap_or(url.len()));
        // A commit in a permalink looks like a key, but only there.
        let git = ["github.com", "raw.githubusercontent.com", "gitlab.com"].contains(&host);
        let token = |p: &str| {
            p.len() >= 24
                && !(git && p.len() == 40 && p.bytes().all(|b| b.is_ascii_hexdigit()))
                && !p.starts_with("0x")
                && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                && p.bytes().any(|b| b.is_ascii_digit())
        };
        let query = rest.to_ascii_lowercase();
        let keyed = ["apikey=", "api_key=", "api-key=", "token=", "secret=", "key="].iter().any(|k| query.contains(k));
        if host.contains('@') || keyed || rest.split(['/', '?', '&', '=', '#']).any(token) {
            return Some("an RPC URL with credentials");
        }
    }
    for line in text.lines() {
        let lower = line.to_ascii_lowercase();
        let words: String = lower.chars().filter(|c| !matches!(c, '_' | '-' | ' ')).collect();
        let used = ["privatekey", "privkey", "secretkey", "vm.sign(", "vm.addr(", "vm.rememberkey(", "vm.startbroadcast("];
        let long = lower.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| {
            let w = w.strip_prefix("0x").unwrap_or(w);
            w.len() == 64 && w.bytes().all(|b| b.is_ascii_hexdigit())
        });
        if DEV_KEYS.iter().any(|k| lower.contains(k)) || long && used.iter().any(|u| words.contains(u)) {
            return Some("a private key");
        }
    }
    None
}

fn scan(d: &Doc, secrets: &[String]) -> Result<()> {
    let refuse = |place: String, text: &str| match leak(text, secrets) {
        Some(what) => Err(bad(format!("Not exported: {place} contains {what}. Remove it and export again."))),
        None => Ok(()),
    };
    refuse("the title".into(), &d.title)?;
    refuse("the notes".into(), &d.notes)?;
    for (i, t) in d.transactions.iter().enumerate() {
        refuse(format!("the note on transaction {}", i + 1), &t.note)?;
    }
    for l in &d.labels {
        refuse(format!("the label of {}", l.address), &l.name)?;
    }
    for (path, text) in &d.sources {
        refuse(format!("the source file {path} (or export without sources, if you cannot change it)"), text)?;
    }
    Ok(())
}

fn stamp(bytes: &[u8]) -> String {
    let h = bytes.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x100_0000_01b3));
    format!("{h:016x}-{}", bytes.len())
}

fn gunzip(bytes: &[u8], limit: u64) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let read = GzDecoder::new(bytes).take(limit + 1).read_to_end(&mut out);
    read.map_err(|_| bad("This is not an experiment file: it is not valid gzip data."))?;
    if out.len() as u64 > limit {
        return Err(bad(format!("This experiment unpacks to more than {} MB and was not loaded.", limit >> 20)));
    }
    Ok(out)
}

/// Reads and validates a file, returning it with its stamp and size.
fn read(path: &Path) -> Result<(Doc, String, usize)> {
    if !path.is_absolute() {
        return Err(bad("Enter the full path of the experiment file, starting with /."));
    }
    // Looking before opening: opening a pipe would block for ever.
    let meta = std::fs::metadata(path).map_err(|_| bad(format!("{} does not exist.", path.display())))?;
    if !meta.is_file() {
        return Err(bad(format!("{} is not a file.", path.display())));
    }
    let mut packed = Vec::new();
    std::fs::File::open(path)?.take(MAX_PACKED + 1).read_to_end(&mut packed)?;
    if packed.len() as u64 > MAX_PACKED {
        return Err(bad(format!("This file is larger than {} MB and was not loaded.", MAX_PACKED >> 20)));
    }
    let json = gunzip(&packed, MAX_JSON)?;
    #[derive(Deserialize)]
    struct Kind {
        format: String,
        version: u32,
    }
    let kind: Kind = serde_json::from_slice(&json).map_err(|_| bad("This is not an experiment file."))?;
    ensure(kind.format == FORMAT, "its format is something else")?;
    if kind.version != VERSION {
        return Err(bad(format!(
            "This experiment uses format version {}; this Studio reads version {VERSION}. Update Studio to open it.",
            kind.version
        )));
    }
    let doc: Doc = serde_json::from_slice(&json).map_err(|e| bad(format!("This is not a valid experiment file: {e}.")))?;
    check(&doc)?;
    Ok((doc, stamp(&packed), packed.len()))
}

fn number(v: &Value) -> Option<u64> {
    v.as_u64().or_else(|| u64::from_str_radix(v.as_str()?.strip_prefix("0x")?, 16).ok())
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    let digit = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let s = s.strip_prefix("0x")?.as_bytes();
    s.chunks(2).map(|c| Some((digit(c[0])? << 4) | digit(*c.get(1)?)?)).collect()
}

impl Studio {
    pub(crate) fn experiment_export(&self, p: Export) -> Result<Value> {
        let name = p.path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !p.path.is_absolute() || name.len() <= SUFFIX.len() || !name.ends_with(SUFFIX) {
            return Err(bad(format!("Enter the full path of the new file, ending in {SUFFIX}.")));
        }
        if std::fs::symlink_metadata(&p.path).is_ok() {
            return Err(bad(format!("{} already exists. Choose another name.", p.path.display())));
        }
        let url = self.anvil.lock().unwrap().url().ok_or(StudioError::NoNode)?;
        let ask = |method: &str, params: Value| rpc::request(&url, method, params, Duration::from_secs(90));
        let client = ask("web3_clientVersion", Value::Null)?.as_str().unwrap_or("").to_string();
        if !client.starts_with("anvil/") {
            return Err(bad("Only an Anvil node can hand over its state. Start a local node to export."));
        }
        let info = ask("anvil_nodeInfo", Value::Null)?;
        let fork = number(&info["forkConfig"]["forkBlockNumber"]).or(p.fork_block).map(|block| Fork { block });

        let mut transactions = p.transactions;
        // The state before each listed transaction, which is what tracing it needs.
        let mut parents = BTreeMap::new();
        for (i, t) in transactions.iter_mut().enumerate() {
            let missing = || bad(format!("Transaction {} is not mined on this chain. Remove it from the list.", i + 1));
            let tx = ask("eth_getTransactionByHash", json!([t.hash]))?;
            t.block = number(&tx["blockNumber"]).ok_or_else(missing)?;
            if fork.is_some_and(|f| t.block <= f.block) {
                return Err(bad(format!(
                    "Transaction {} happened before the fork. Only the upstream chain has it, so it cannot be exported.",
                    i + 1
                )));
            }
            let block = ask("eth_getBlockByNumber", json!([format!("0x{:x}", t.block), false]))?;
            parents.insert(block["parentHash"].as_str().ok_or_else(missing)?.to_string(), i + 1);
        }
        let head = ask("eth_getBlockByNumber", json!(["latest", false]))?;

        let dump = ask("anvil_dumpState", json!([true]))?;
        let dump = dump.as_str().and_then(unhex).ok_or_else(|| bad("Anvil returned no state."))?;
        let dump = if dump.starts_with(&[0x1f, 0x8b]) { gunzip(&dump, MAX_JSON)? } else { dump };
        let mut state: Sections = serde_json::from_slice(&dump)?;
        let past: Option<Historical> = state.get("historical_states").map(|h| parse(h, "history")).transpose()?.flatten();
        let mut past = past.unwrap_or_default();
        if let Some((_, i)) = parents.iter().find(|(hash, _)| !past.iter().any(|(h, _)| h == *hash)) {
            return Err(bad(format!(
                "The node no longer has the state before transaction {i}, so nobody could debug it. It was probably \
                 loaded from a scenario saved without history. Remove it from the list, or send it again."
            )));
        }
        if !p.all_history {
            past.retain(|(h, _)| parents.contains_key(h));
        }
        state.insert("historical_states".into(), serde_json::value::to_raw_value(&past)?);

        let mut sources = BTreeMap::new();
        let mut contracts = vec![];
        let mut warnings = vec![];
        for e in p.contracts {
            let mut c: Contract =
                serde_json::from_value(e.contract).map_err(|x| bad(format!("Cannot export a contract: {x}.")))?;
            if !p.include_sources {
                c.files.clear();
                c.edits.clear();
            }
            c.files.retain(|_, path| {
                if sources.contains_key(path) {
                    return true;
                }
                let text = e.text.get(path).cloned().or_else(|| {
                    let full = self.resolve(path).ok()?;
                    let small = full.metadata().ok()?.len() <= 4 << 20;
                    small.then(|| std::fs::read_to_string(full).ok()).flatten()
                });
                match text.filter(|_| relative(path)) {
                    Some(text) => sources.insert(path.clone(), text).is_none(),
                    None => {
                        // Not the path itself: it may be outside the project, with a user name in it.
                        warnings.push(format!("A source file of {} was left out: it is not in the open project.", c.name));
                        false
                    }
                }
            });
            contracts.push(c);
        }

        let doc = Doc {
            format: FORMAT.into(),
            version: VERSION,
            title: p.title,
            notes: p.notes,
            created_at: SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64),
            anvil: client,
            node: Settings {
                chain_id: number(&info["environment"]["chainId"]).ok_or_else(|| bad("Anvil reports no chain ID."))?,
                hardfork: info["hardFork"].as_str().map(String::from),
                gas_limit: number(&info["environment"]["gasLimit"]),
            },
            fork,
            head: Head {
                number: number(&head["number"]).unwrap_or(0),
                hash: head["hash"].as_str().unwrap_or_default().to_string(),
            },
            history: if p.all_history { History::All } else { History::Listed },
            transactions,
            labels: p.labels,
            contracts,
            sources,
            state: serde_json::value::to_raw_value(&state)?,
        };
        check(&doc)?;

        let mut secrets: Vec<String> = [std::env::var("HOME").ok(), self.project_root().ok().map(|r| r.display().to_string())]
            .into_iter()
            .flatten()
            .collect();
        secrets.extend(self.node_secrets());
        secrets.retain(|s| s.len() > 3);
        scan(&doc, &secrets)?;

        let json = serde_json::to_vec(&doc)?;
        let too_big = || {
            bad("The experiment is too large to be loaded again. Export without the history of every block, or start from a shorter chain.")
        };
        if json.len() as u64 > MAX_JSON {
            return Err(too_big());
        }
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(&json)?;
        let packed = gz.finish()?;
        if packed.len() as u64 > MAX_PACKED {
            return Err(too_big());
        }
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&p.path)
            .map_err(|e| bad(format!("Cannot create {}: {e}. Choose a folder you can write to.", p.path.display())))?;
        file.write_all(&packed)?;
        warnings.dedup();
        Ok(
            json!({ "path": p.path, "bytes": packed.len(), "contracts": doc.contracts.len(), "sources": doc.sources.len(), "warnings": warnings }),
        )
    }

    /// The summary shown before anything is loaded.
    pub(crate) fn experiment_inspect(&self, p: Inspect) -> Result<Value> {
        let (d, stamp, bytes) = read(&p.path)?;
        Ok(json!({
            "stamp": stamp, "bytes": bytes, "title": d.title, "notes": d.notes, "createdAt": d.created_at, "anvil": d.anvil,
            "chainId": d.node.chain_id, "hardfork": d.node.hardfork, "fork": d.fork, "head": d.head, "history": d.history,
            "transactions": d.transactions, "labels": d.labels.len(),
            "contracts": d.contracts.iter().map(|c| &c.name).collect::<Vec<_>>(),
            "sources": d.sources.keys().collect::<Vec<_>>(),
        }))
    }

    /// Replaces the running node with one holding the experiment's chain. The open project is not
    /// touched: contracts and sources are handed to the page.
    pub(crate) fn experiment_load(self: &Arc<Self>, p: Load) -> Result<Value> {
        let (d, now, _) = read(&p.path)?;
        if now != p.stamp {
            return Err(bad("The file has changed since you looked at it. Read it again."));
        }
        let url = p.fork_url.filter(|u| !u.trim().is_empty()).map(|u| u.trim().to_string());
        if let Some(url) = &url {
            check_url(url)?;
            if d.fork.is_none() {
                return Err(bad("This experiment was not recorded on a fork. Leave the RPC URL empty."));
            }
        }
        // Anvil only reads this while starting. Our own name in our own directory: nothing in the
        // file decides where anything is written.
        let dir = self.cfg.data_dir.join("experiments");
        std::fs::create_dir_all(&dir)?;
        let file = dir.join(format!("state-{}-{now}.json", std::process::id()));
        std::fs::write(&file, d.state.get())?;
        let fork = url.as_ref().and(d.fork).map(|f| f.block);
        let cfg = AnvilConfig::replay(d.node.chain_id, d.node.hardfork.clone(), d.node.gas_limit, url, fork, file.clone());
        let started = self.anvil_start(cfg);
        let _ = std::fs::remove_file(&file);
        let status = started?;
        Ok(json!({
            "url": status["url"], "title": d.title, "notes": d.notes, "forkBlock": d.fork.map(|f| f.block),
            "transactions": d.transactions, "labels": d.labels, "contracts": d.contracts, "sources": d.sources,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaks_are_found_and_ordinary_text_is_not() {
        let key = DEV_KEYS[0];
        let other = "7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";
        for bad in [
            "see /home/ann/project/src".to_string(),
            "/Users/bo/x".to_string(),
            "https://user:pw@node.example/".to_string(),
            "https://mainnet.infura.io/v3/9aa3d95b3bc440fa88ea12eaa4456161".to_string(),
            "wss://rpc.example/?apikey=abc".to_string(),
            "https://rpc.example/9f0c1d2e3b4a5968778695a4b3c2d1e0f9e8d7c6".to_string(),
            format!("uint256 k = 0x{key};"),
            format!("PRIVATE_KEY=0x{other}"),
            format!("vm.startBroadcast(0x{other});"),
        ] {
            assert!(leak(&bad, &[]).is_some(), "{bad}");
        }
        for fine in [
            "https://etherscan.io/tx/0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060".to_string(),
            "https://docs.soliditylang.org/en/latest/internals/layout_in_storage.html".to_string(),
            "https://github.com/a/b/blob/9f0c1d2e3b4a5968778695a4b3c2d1e0f9e8d7c6/src/X.sol#L3".to_string(),
            format!("bytes32 private constant SLOT = 0x{other};"),
            "the private key is in the .env file; the /home/ directory".to_string(),
        ] {
            assert_eq!(leak(&fine, &[]), None, "{fine}");
        }
        assert!(leak("seed: test seed words", &["test seed words".to_string()]).is_some());
    }

    #[test]
    fn only_relative_paths_pass() {
        assert!(relative("src/A.sol") && relative("lib/forge-std/src/Test.sol"));
        for bad in ["", "/etc/passwd", "../x", "a/../../x", "./a", "C:\\x", "a\nb"] {
            assert!(!relative(bad), "{bad:?}");
        }
    }
}
