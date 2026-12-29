//! Challenges about Bitcoin scripts. The coin is a P2WSH output of the challenge's script; the answer
//! is judged by the interpreter in script.rs, which needs neither a node nor Foundry. The judge holds
//! the test keys and signs for the spending transaction, so that answers name signatures and do not
//! contain them. The format is described in docs/challenges.md.

use super::{file, find};
use crate::{script, Result, StudioError};
use bitcoin::hashes::{hash160, sha256, Hash};
use bitcoin::secp256k1::{Message, PublicKey, Secp256k1, SecretKey};
use bitcoin::sighash::{EcdsaSighashType, SighashCache};
use bitcoin::{absolute, transaction, Amount, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Txid, Witness};
use include_dir::Dir;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// The key that is the player's. All the others belong to people in the story.
const YOU: &str = "you";
const FEE: u64 = 500;
/// The most that nodes relay for a script behind a hash.
const MAX_SCRIPT: usize = 3600;
/// Data up to this long is a number; anything longer has to be a key or a hash that the story knows.
const MAX_NUMBER: usize = 5;
/// The sequence most wallets set: lock times count, relative locks are off.
const SEQUENCE: u32 = 0xffff_fffd;

#[derive(Deserialize, Clone, Copy)]
struct Now {
    height: u32,
    /// How many blocks ago the coin was mined.
    age: u32,
}

#[derive(Deserialize)]
struct Situation {
    #[serde(flatten)]
    now: Now,
    value: u64,
}

#[derive(Deserialize)]
struct Secret {
    text: String,
    /// Whether the player has seen it.
    #[serde(default)]
    known: bool,
}

#[derive(Deserialize)]
struct Puzzle {
    situation: Situation,
    keys: BTreeMap<String, String>,
    #[serde(default)]
    secrets: BTreeMap<String, Secret>,
}

#[derive(Deserialize, Clone)]
pub struct Attempt {
    #[serde(default)]
    witness: String,
    #[serde(default)]
    locktime: u32,
    #[serde(default = "sequence")]
    sequence: u32,
}

fn sequence() -> u32 {
    SEQUENCE
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Forms {
    One(String),
    Any(Vec<String>),
}

#[derive(Deserialize)]
struct Case {
    name: String,
    /// Unlocking data; with several, any one of them will do.
    witness: Forms,
    #[serde(default)]
    locktime: u32,
    #[serde(default = "sequence")]
    sequence: u32,
    now: Option<Now>,
    /// Secrets that are different in this case, and so are their hashes in the script.
    #[serde(default)]
    with: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Cases {
    rightful: Vec<Case>,
    attacks: Vec<Case>,
}

fn bad(message: impl Into<String>) -> StudioError {
    StudioError::BadRequest(message.into())
}

fn key(name: &str) -> SecretKey {
    let seed = sha256::Hash::hash(format!("foundry-studio challenge key {name}").as_bytes());
    SecretKey::from_slice(seed.as_byte_array()).expect("a hash is a valid key")
}

fn public(name: &str) -> Vec<u8> {
    PublicKey::from_secret_key(&Secp256k1::new(), &key(name)).serialize().to_vec()
}

/// Without the comments the script's author wrote.
fn code(text: &str) -> String {
    text.lines().map(|l| l.split('#').next().unwrap_or_default()).collect::<Vec<_>>().join("\n")
}

/// Puts the bytes `value` gives for each `<name>` in its place. `<hex>` stays, `<>` is an empty item.
fn fill(text: &str, mut value: impl FnMut(&str) -> Result<Vec<u8>>) -> Result<String> {
    let (mut out, mut rest) = (String::new(), text);
    while let Some(open) = rest.find('<') {
        let Some(close) = rest[open..].find('>').map(|i| open + i) else { break };
        let name = &rest[open + 1..close];
        out.push_str(&rest[..open]);
        if name.is_empty() {
            out.push_str("OP_0");
        } else if name.len() % 2 == 0 && name.bytes().all(|c| c.is_ascii_hexdigit()) {
            out.push_str(&rest[open..=close]);
        } else {
            let bytes = value(name)?;
            out.push('<');
            out.extend(bytes.iter().map(|b| format!("{b:02x}")));
            out.push('>');
        }
        rest = &rest[close + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

/// How one spend went.
struct Spend {
    tx: Transaction,
    coin: TxOut,
    /// Why no block would hold it.
    refused: Option<String>,
    /// Why nodes would not pass it on, although a block may hold it.
    policy: Option<&'static str>,
}

/// The puzzle in one version of its story: its secrets may differ from case to case.
struct World<'a> {
    puzzle: &'a Puzzle,
    with: &'a BTreeMap<String, String>,
}

impl World<'_> {
    fn secret(&self, name: &str) -> Option<Vec<u8>> {
        let own = self.puzzle.secrets.get(name)?;
        Some(self.with.get(name).unwrap_or(&own.text).clone().into_bytes())
    }

    /// Keys, secrets and their hashes: `pub:alice`, `secret`, `sha256:secret`, `hash160:pub:alice`.
    fn value(&self, name: &str) -> Result<Vec<u8>> {
        let unknown = || bad(format!("There is no `<{name}>` in this challenge"));
        if let Some(of) = name.strip_prefix("sha256:") {
            return Ok(sha256::Hash::hash(&self.value(of)?).to_byte_array().to_vec());
        }
        if let Some(of) = name.strip_prefix("hash160:") {
            return Ok(hash160::Hash::hash(&self.value(of)?).to_byte_array().to_vec());
        }
        if let Some(of) = name.strip_prefix("pub:") {
            return self.puzzle.keys.contains_key(of).then(|| public(of)).ok_or_else(unknown);
        }
        self.secret(name).ok_or_else(unknown)
    }

    fn script(&self, template: &str) -> Result<Vec<u8>> {
        script::assemble(&fill(&code(template), |name| self.value(name))?)
    }

    /// Spends the coin locked by `lock` with the unlocking data of `a`, at the time `now`. `mine` asks
    /// for the player's own powers only.
    fn spend(&self, lock: &[u8], a: &Attempt, now: Now, mine: bool) -> Result<Spend> {
        let witness_script = ScriptBuf::from_bytes(lock.to_vec());
        let coin = TxOut { value: Amount::from_sat(self.puzzle.situation.value), script_pubkey: witness_script.to_p2wsh() };
        let back = sha256::Hash::hash(&public(YOU));
        let pay_to = ScriptBuf::from_bytes([&[0, 32][..], back.as_byte_array()].concat());
        let mut tx = Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::from_consensus(a.locktime),
            input: vec![TxIn {
                previous_output: OutPoint { txid: Txid::from_byte_array([0x11; 32]), vout: 0 },
                script_sig: ScriptBuf::new(),
                sequence: Sequence(a.sequence),
                witness: Witness::new(),
            }],
            output: vec![TxOut {
                value: Amount::from_sat(self.puzzle.situation.value.saturating_sub(FEE)),
                script_pubkey: pay_to,
            }],
        };
        let hash = SighashCache::new(&tx)
            .p2wsh_signature_hash(0, &witness_script, coin.value, EcdsaSighashType::All)
            .map_err(|e| bad(e.to_string()))?;
        let text = fill(&code(&a.witness), |name| match name.strip_prefix("sig:") {
            Some(who) if !self.puzzle.keys.contains_key(who) => Err(bad(format!("Nobody here is called `{who}`"))),
            Some(who) if mine && who != YOU => {
                Err(bad(format!("You cannot write `<{name}>`: you do not have that key. Only `<sig:{YOU}>` is yours.")))
            }
            Some(who) => {
                let signature = Secp256k1::new().sign_ecdsa(&Message::from_digest(hash.to_byte_array()), &key(who));
                Ok([&signature.serialize_der()[..], &[1]].concat())
            }
            None if mine && self.puzzle.secrets.get(name).is_some_and(|s| !s.known) => {
                Err(bad(format!("You cannot write `<{name}>`: you do not know it.")))
            }
            None => self.value(name),
        })?;
        let items = script::pushes(&script::assemble(&text)?)
            .ok_or_else(|| bad("Unlocking data is data only: numbers, 'text', <hexadecimal> and the names in angle brackets"))?;
        for item in &items {
            tx.input[0].witness.push(item);
        }
        tx.input[0].witness.push(lock);
        let (mut refused, mut policy) = (not_yet(&tx, now), None);
        if refused.is_none() {
            let (consensus, relay) = script::check(&tx, &coin);
            (refused, policy) = (consensus.map(String::from), relay);
        }
        Ok(Spend { tx, coin, refused, policy })
    }
}

/// The rules on time that a block has and a script does not: the lock time (BIP65, BIP113) and the
/// relative lock in the sequence (BIP68). Time is counted as ten minutes a block.
fn not_yet(tx: &Transaction, now: Now) -> Option<String> {
    let (lock, sequence) = (tx.lock_time.to_consensus_u32(), tx.input[0].sequence.0);
    if sequence != u32::MAX && lock != 0 {
        // A height, or a time: the story's clock is at 1,750,000,000 at block 900,000 and counts ten minutes a block.
        let clock = 1_750_000_000 + (i64::from(now.height) - 900_000) * 600;
        let reached = if lock < 500_000_000 { lock <= now.height } else { i64::from(lock) < clock };
        if !reached {
            return Some(format!(
                "No block can hold it yet: its lock time {lock} has not passed (the chain is at block {})",
                now.height
            ));
        }
    }
    if sequence & (1 << 31) == 0 {
        let n = u64::from(sequence & 0xffff);
        let (wanted, unit) =
            if sequence & (1 << 22) == 0 { (n, "blocks") } else { ((n * 512).div_ceil(600), "blocks' worth of time") };
        // The block to hold it is the next one, in which the coin is a block older.
        if wanted > u64::from(now.age) + 1 {
            return Some(format!(
                "No block can hold it yet: its sequence asks for a coin that is {wanted} {unit} old, and this one is {} blocks old",
                now.age
            ));
        }
    }
    None
}

struct Challenge {
    dir: &'static Dir<'static>,
    puzzle: Puzzle,
    /// The flawed script, as its author wrote it.
    original: String,
}

fn load(id: &str) -> Result<Challenge> {
    let dir = find(id)?;
    let json = file(dir, "challenge.json").unwrap_or_default();
    let puzzle = serde_json::from_str(&json).map_err(|e| bad(format!("{id}/challenge.json: {e}")))?;
    Ok(Challenge { dir, puzzle, original: file(dir, "script.txt").unwrap_or_default() })
}

/// What a list of challenges may say about this one: not the secrets the player does not know.
pub fn public_part(v: &mut Value, dir: &Dir) {
    v["script"] = json!(file(dir, "script.txt"));
    for s in v["secrets"].as_object_mut().into_iter().flat_map(|m| m.values_mut()) {
        let length = s["text"].as_str().map_or(0, str::len);
        s["length"] = json!(length);
        if s["known"] != true {
            s.as_object_mut().map(|s| s.remove("text"));
        }
    }
}

pub fn solution(dir: &Dir) -> Value {
    let exploit: Value = file(dir, "solution/exploit.json").and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    json!({
        "explanation": file(dir, "solution/explanation.md"),
        "attempt": exploit,
        "sources": [{ "path": "script", "text": file(dir, "solution/script.txt") }],
    })
}

/// The player's script, if it may be judged at all.
fn acceptable(c: &Challenge, template: &str) -> Result<()> {
    let world = World { puzzle: &c.puzzle, with: &BTreeMap::new() };
    let mut known = vec![];
    fill(&code(template), |name| {
        if c.puzzle.secrets.contains_key(name) {
            return Err(bad(format!("A locking script is public, so it cannot contain `<{name}>` itself. Use its hash.")));
        }
        if name.starts_with("sig:") {
            return Err(bad("A locking script cannot contain a signature of the transaction that will spend it"));
        }
        let yours = format!("pub:{YOU}");
        if name.ends_with(&yours) && !c.original.contains(&yours) {
            return Err(bad("The fixed script may not give your own key a part it did not have"));
        }
        let value = world.value(name)?;
        known.push(value.clone());
        Ok(value)
    })?;
    let lock = world.script(template)?;
    if lock.len() > MAX_SCRIPT {
        return Err(bad(format!("The script is {} bytes; nodes pass on at most {MAX_SCRIPT}", lock.len())));
    }
    if script::data(&lock).iter().any(|d| d.len() > MAX_NUMBER && !known.iter().any(|k| k == d)) {
        return Err(bad("Write keys and hashes by their names in angle brackets. Other data in the script may only be numbers."));
    }
    Ok(())
}

pub fn exploit(id: &str, attempt: &Attempt) -> Result<Value> {
    let c = load(id)?;
    let world = World { puzzle: &c.puzzle, with: &BTreeMap::new() };
    let lock = world.script(&c.original)?;
    Ok(match world.spend(&lock, attempt, c.puzzle.situation.now, true) {
        Ok(s) => json!({ "ok": s.refused.is_none(), "reason": s.refused, "policy": s.policy }),
        Err(e) => json!({ "ok": false, "reason": e.to_string() }),
    })
}

/// The player's attempt as a transaction for the Script panel.
pub fn trace(id: &str, attempt: &Attempt, template: Option<&str>) -> Result<Value> {
    let c = load(id)?;
    if let Some(t) = template {
        acceptable(&c, t)?;
    }
    let world = World { puzzle: &c.puzzle, with: &BTreeMap::new() };
    let lock = world.script(template.unwrap_or(&c.original))?;
    let s = world.spend(&lock, attempt, c.puzzle.situation.now, true)?;
    let witness: Vec<String> = s.tx.input[0].witness.iter().map(bitcoin::hex::DisplayHex::to_lower_hex_string).collect();
    Ok(json!({
        "txid": s.tx.compute_txid().to_string(),
        "tx": bitcoin::consensus::encode::serialize_hex(&s.tx),
        "prevouts": [{ "script": bitcoin::hex::DisplayHex::to_lower_hex_string(s.coin.script_pubkey.as_bytes()), "value": s.coin.value.to_sat() }],
        "scriptPubKey": script::assembly(s.coin.script_pubkey.as_bytes()),
        "witness": witness,
    }))
}

/// Ways to try on any fixed script, so that a fix cannot open a door the known attacks do not use.
const PROBES: [&str; 7] = ["", "0", "1", "<sig:you>", "<sig:you> 0", "<sig:you> 1", "<sig:you> <pub:you>"];

pub fn fix(id: &str, template: &str, own: Option<&Attempt>) -> Result<Value> {
    let c = load(id)?;
    if let Err(e) = acceptable(&c, template) {
        return Ok(json!({ "ok": false, "broken": e.to_string(), "works": [], "attacks": [] }));
    }
    let cases: Cases = serde_json::from_str(&file(c.dir, "check/cases.json").unwrap_or_default())
        .map_err(|e| bad(format!("{id}/check/cases.json: {e}")))?;
    let now = c.puzzle.situation.now;
    // The first form that spends, or else why the first does not.
    let run = |case: &Case, rightful: bool| -> Result<Option<String>> {
        let world = World { puzzle: &c.puzzle, with: &case.with };
        let lock = world.script(template)?;
        let forms = match &case.witness {
            Forms::One(f) => std::slice::from_ref(f),
            Forms::Any(f) => f,
        };
        let mut why = None;
        for form in forms {
            let attempt = Attempt { witness: form.clone(), locktime: case.locktime, sequence: case.sequence };
            let s = world.spend(&lock, &attempt, case.now.unwrap_or(now), false)?;
            // The rightful owner also needs nodes to pass the spend on; a thief can do with a miner.
            let refused = s.refused.or_else(|| s.policy.filter(|_| rightful).map(|p| format!("Nodes would not pass it on: {p}")));
            match refused {
                None => return Ok(None),
                Some(r) => why.get_or_insert(r),
            };
        }
        Ok(Some(why.unwrap_or_default()))
    };
    let mut works = vec![];
    for case in &cases.rightful {
        let why = run(case, true)?;
        works.push(json!({ "test": case.name, "ok": why.is_none(), "reason": why }));
    }
    let mut attacks = vec![];
    let world = World { puzzle: &c.puzzle, with: &BTreeMap::new() };
    // The player's own, if it was a way in to begin with.
    if let Some(a) = own {
        let spends = |t: &str| world.script(t).and_then(|l| world.spend(&l, a, now, true)).map(|s| s.refused.is_none());
        if spends(&c.original).unwrap_or(false) {
            attacks.push(json!({ "test": "Your own exploit", "blocked": !spends(template).unwrap_or(false), "own": true }));
        }
    }
    for case in &cases.attacks {
        attacks.push(json!({ "test": case.name, "blocked": run(case, false)?.is_some(), "own": false }));
    }
    let lock = world.script(template)?;
    let open = PROBES.iter().find(|witness| {
        let a = Attempt { witness: witness.to_string(), locktime: now.height, sequence: SEQUENCE };
        world.spend(&lock, &a, now, true).is_ok_and(|s| s.refused.is_none())
    });
    if let Some(witness) = open {
        let what = if witness.is_empty() { "no data at all" } else { witness };
        attacks.push(json!({ "test": format!("A spend with {what}"), "blocked": false, "own": false, "probe": true }));
    }
    let ok = works.iter().all(|t| t["ok"] == true) && attacks.iter().all(|t| t["blocked"] == true);
    Ok(json!({ "ok": ok, "broken": null, "works": works, "attacks": attacks }))
}
