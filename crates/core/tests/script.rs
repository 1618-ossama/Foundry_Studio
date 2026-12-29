//! The script debugger against Bitcoin Core 32.1's own test vectors, in `data/bitcoin`.

use bitcoin::consensus::encode::{deserialize, serialize_hex};
use bitcoin::hashes::{sha256, Hash};
use bitcoin::secp256k1::{Keypair, Message, Secp256k1, SecretKey};
use bitcoin::sighash::{Annex, Prevouts, SighashCache, TapSighashType};
use bitcoin::taproot::{LeafVersion, TapLeafHash, TaprootBuilder};
use bitcoin::{OutPoint, ScriptBuf, Transaction, TxOut, Witness, XOnlyPublicKey};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use studio_core::{Config, Studio};

const FLAGS: [&str; 21] = [
    "P2SH",
    "STRICTENC",
    "DERSIG",
    "LOW_S",
    "NULLDUMMY",
    "SIGPUSHONLY",
    "MINIMALDATA",
    "DISCOURAGE_UPGRADABLE_NOPS",
    "CLEANSTACK",
    "CHECKLOCKTIMEVERIFY",
    "CHECKSEQUENCEVERIFY",
    "WITNESS",
    "DISCOURAGE_UPGRADABLE_WITNESS_PROGRAM",
    "MINIMALIF",
    "NULLFAIL",
    "WITNESS_PUBKEYTYPE",
    "CONST_SCRIPTCODE",
    "TAPROOT",
    "DISCOURAGE_UPGRADABLE_TAPROOT_VERSION",
    "DISCOURAGE_OP_SUCCESS",
    "DISCOURAGE_UPGRADABLE_PUBKEYTYPE",
];
const P2SH: u32 = 1;
const CLEANSTACK: u32 = 1 << 8;
const WITNESS: u32 = 1 << 11;
const ALL: u32 = (1 << 21) - 1;
/// The point nobody has the private key of, for outputs that are only spent through a script.
const NUMS: &str = "50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0";

struct Debugger {
    studio: Arc<Studio>,
    _data: tempfile::TempDir,
}

impl Debugger {
    fn new() -> Self {
        let data = tempfile::tempdir().expect("temp dir");
        let cfg = Config { data_dir: data.path().into(), bundled_tools: None };
        let studio = Studio::new(cfg, Arc::new(|_, _| {})).expect("studio");
        Debugger { studio, _data: data }
    }
    fn run(&self, p: Value) -> Value {
        self.studio.call("script.run", p.clone()).unwrap_or_else(|e| panic!("{e}: {p}"))
    }
}

fn vectors(name: &str) -> Value {
    let path = format!("{}/tests/data/bitcoin/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).expect("vectors")).expect("json")
}

fn hex(b: &[u8]) -> String {
    b.iter().flat_map(|x| [x >> 4, x & 15]).map(|d| char::from_digit(d.into(), 16).expect("digit")).collect()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex")).collect()
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_else(|| panic!("not a string: {v}"))
}

fn array(v: &Value) -> &[Value] {
    v.as_array().unwrap_or_else(|| panic!("not an array: {v}"))
}

fn bits(list: &str) -> u32 {
    list.split(',')
        .filter(|n| !n.is_empty() && *n != "NONE")
        .fold(0, |all, n| all | (1 << FLAGS.iter().position(|f| *f == n).unwrap_or_else(|| panic!("flag {n}"))))
}

fn names(flags: u32) -> Vec<&'static str> {
    (0..FLAGS.len()).filter(|i| flags & (1 << i) != 0).map(|i| FLAGS[i]).collect()
}

struct Random(u64);
impl Random {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

/// The bytes the debugger makes of some assembly.
fn assemble(d: &Debugger, asm: &str) -> Vec<u8> {
    let r = d.run(json!({ "scriptPubKey": asm, "flags": [] }));
    unhex(text(&r["phases"][1]["script"]))
}

/// A script_tests.json line as a request, with its flags and the expected error.
fn script_case(d: &Debugger, c: &[Value]) -> (Value, u32, String) {
    let (mut witness, mut value, mut at) = (Vec::new(), 0, 0);
    let (mut control, mut output) = (String::new(), String::new());
    if let Some(w) = c[0].as_array() {
        let (amount, items) = w.split_last().expect("amount");
        value = (amount.as_f64().expect("amount") * 1e8).round() as u64;
        for item in items.iter().map(text) {
            if let Some(asm) = item.strip_prefix("#SCRIPT# ") {
                let script = ScriptBuf::from_bytes(assemble(d, asm));
                let secp = Secp256k1::new();
                let key: XOnlyPublicKey = NUMS.parse().expect("key");
                let tree = TaprootBuilder::new().add_leaf(0, script.clone()).expect("leaf");
                let tree = tree.finalize(&secp, key).expect("tree");
                let block = tree.control_block(&(script.clone(), LeafVersion::TapScript)).expect("control");
                control = hex(&block.serialize());
                output = format!("0x{}", hex(&tree.output_key().serialize()));
                witness.push(hex(script.as_bytes()));
            } else if item == "#CONTROLBLOCK#" {
                witness.push(control.clone());
            } else {
                witness.push(item.to_string());
            }
        }
        at = 1;
    }
    let script_pubkey = text(&c[at + 1]).replace("#TAPROOTOUTPUT#", &output);
    let mut flags = bits(text(&c[at + 2]));
    if flags & CLEANSTACK != 0 {
        flags |= P2SH | WITNESS;
    }
    let request = json!({
        "scriptSig": text(&c[at]), "scriptPubKey": script_pubkey, "witness": witness, "value": value,
    });
    (request, flags, text(&c[at + 3]).to_string())
}

fn script_cases() -> Vec<Vec<Value>> {
    array(&vectors("script_tests.json")).iter().map(|c| array(c).to_vec()).filter(|c| c.len() >= 4).collect()
}

#[test]
fn script_tests() {
    let d = Debugger::new();
    let mut random = Random(0x5eed);
    let (mut count, mut failures) = (0, Vec::new());
    for c in script_cases() {
        let (mut request, flags, expected) = script_case(&d, &c);
        request["flags"] = json!(names(flags));
        let r = d.run(request.clone());
        let got = r["error"]["code"].as_str().unwrap_or("OK");
        if got != expected {
            failures.push(format!("{}: expected {expected}, got {got}", json!(c)));
        }
        // As in Core: fewer rules keep a pass a pass, more rules keep a failure a failure.
        for _ in 0..3 {
            let extra = random.next() as u32 & ALL;
            let changed = if expected == "OK" { flags & !extra } else { flags | extra };
            if changed & CLEANSTACK != 0 && changed & (P2SH | WITNESS) != P2SH | WITNESS {
                continue;
            }
            // Witness and P2SH go together in Core.
            if changed & WITNESS != 0 && changed & P2SH == 0 {
                continue;
            }
            request["flags"] = json!(names(changed));
            if d.run(request.clone())["ok"] != json!(expected == "OK") {
                failures.push(format!("{}: changes with flags {:?}", json!(c), names(changed)));
            }
        }
        count += 1;
    }
    assert!(failures.is_empty(), "{} failures:\n{}", failures.len(), failures[..failures.len().min(30)].join("\n"));
    assert_eq!(count, 1237);
}

/// The transaction and, for each of its inputs, the output it spends.
fn transaction_case(c: &[Value]) -> (String, Vec<Value>) {
    let mut outputs = HashMap::new();
    for p in array(&c[0]) {
        let index = p[1].as_i64().expect("index") as u32;
        let prevout = json!({ "script": p[2], "value": p[3].as_u64().unwrap_or(0) });
        outputs.insert((text(&p[0]).to_string(), index), prevout);
    }
    let raw = text(&c[1]).to_string();
    let tx: Transaction = deserialize(&unhex(&raw)).unwrap_or_else(|e| panic!("{e}: {raw}"));
    let spent = |o: &OutPoint| outputs.get(&(o.txid.to_string(), o.vout)).cloned();
    let prevouts = tx.input.iter().map(|i| spent(&i.previous_output).unwrap_or(json!({ "script": "" }))).collect();
    (raw, prevouts)
}

fn verifies(d: &Debugger, raw: &str, prevouts: &[Value], flags: u32) -> bool {
    (0..prevouts.len()).all(|input| {
        let p = json!({ "tx": raw, "input": input, "prevouts": prevouts, "flags": names(flags) });
        d.run(p)["ok"] == true
    })
}

/// Core's `TrimFlags` and `FillFlags`: witness needs P2SH, clean stack needs witness.
fn trim(mut flags: u32) -> u32 {
    if flags & P2SH == 0 {
        flags &= !WITNESS;
    }
    if flags & WITNESS == 0 {
        flags &= !CLEANSTACK;
    }
    flags
}
fn fill(mut flags: u32) -> u32 {
    if flags & CLEANSTACK != 0 {
        flags |= WITNESS;
    }
    if flags & WITNESS != 0 {
        flags |= P2SH;
    }
    flags
}
fn without_one(flags: u32) -> Vec<u32> {
    (0..FLAGS.len()).map(|i| trim(flags & !(1 << i))).filter(|&f| f != flags).collect()
}

fn transaction_cases(name: &str) -> Vec<Vec<Value>> {
    array(&vectors(name)).iter().map(|c| array(c).to_vec()).filter(|c| c[0].is_array()).collect()
}

/// The flags column of tx_valid.json names the rules to leave out.
#[test]
fn tx_valid() {
    let d = Debugger::new();
    let (mut count, mut failures) = (0, Vec::new());
    for c in transaction_cases("tx_valid.json") {
        let (raw, prevouts) = transaction_case(&c);
        let excluded = bits(text(&c[2]));
        if !verifies(&d, &raw, &prevouts, !excluded & ALL) {
            failures.push(format!("{count} {raw}: rejected"));
        }
        for (i, name) in FLAGS.iter().enumerate() {
            let flags = trim(!(excluded | (1 << i)) & ALL);
            if !verifies(&d, &raw, &prevouts, flags) {
                failures.push(format!("{count} {raw}: rejected without {name}"));
            }
        }
        for fewer in without_one(excluded) {
            if verifies(&d, &raw, &prevouts, !fewer & ALL) {
                failures.push(format!("{count} {raw}: accepted with {:?}", names(!fewer & ALL)));
            }
        }
        count += 1;
    }
    assert!(failures.is_empty(), "{} failures:\n{}", failures.len(), failures[..failures.len().min(20)].join("\n"));
    assert_eq!(count, 121);
}

/// The flags column of tx_invalid.json names the rules to apply.
#[test]
fn tx_invalid() {
    let d = Debugger::new();
    let (mut count, mut bad, mut failures) = (0, 0, Vec::new());
    for c in transaction_cases("tx_invalid.json") {
        let (raw, prevouts) = transaction_case(&c);
        count += 1;
        if text(&c[2]) == "BADTX" {
            let r = d.run(json!({ "tx": raw, "prevouts": prevouts }));
            if r["error"]["code"] != "BADTX" {
                failures.push(format!("{count} {raw}: not BADTX but {}", r["error"]));
            }
            bad += 1;
            continue;
        }
        let flags = bits(text(&c[2]));
        if verifies(&d, &raw, &prevouts, flags) {
            failures.push(format!("{count} {raw}: accepted"));
        }
        for (i, name) in FLAGS.iter().enumerate() {
            if verifies(&d, &raw, &prevouts, fill(flags | (1 << i))) {
                failures.push(format!("{count} {raw}: accepted with {name} added"));
            }
        }
        for fewer in without_one(flags) {
            if !verifies(&d, &raw, &prevouts, fewer) {
                failures.push(format!("{count} {raw}: still rejected with only {:?}", names(fewer)));
            }
        }
    }
    assert!(failures.is_empty(), "{} failures:\n{}", failures.len(), failures[..failures.len().min(20)].join("\n"));
    assert_eq!((count, bad), (93, 9));
}

#[test]
fn bip341_key_path() {
    let d = Debugger::new();
    let v = vectors("bip341_wallet_vectors.json");
    let spending = &v["keyPathSpending"][0];
    let prevouts: Vec<Value> = array(&spending["given"]["utxosSpent"])
        .iter()
        .map(|u| json!({ "script": u["scriptPubKey"], "value": u["amountSats"] }))
        .collect();
    let raw = text(&spending["auxiliary"]["fullySignedTx"]);
    let mut key_path = 0;
    for input in 0..prevouts.len() {
        let r = d.run(json!({ "tx": raw, "input": input, "prevouts": prevouts }));
        assert_eq!(r["ok"], true, "input {input}: {r}");
        assert_eq!(r["policy"], Value::Null, "input {input}");
        key_path += array(&r["phases"]).iter().filter(|p| p["name"] == "keyPath").count();
    }
    let signed: Vec<_> = array(&spending["inputSpending"]).iter().collect();
    assert_eq!((prevouts.len(), signed.len(), key_path), (9, 7, 7));
    // The signatures cover every amount spent.
    for s in signed {
        let input = s["given"]["txinIndex"].as_u64().expect("index") as usize;
        let mut changed = prevouts.clone();
        changed[input]["value"] = json!(1);
        let r = d.run(json!({ "tx": raw, "input": input, "prevouts": changed }));
        assert_eq!(r["error"]["code"], "SCHNORR_SIG", "input {input}");
    }

    // The script trees of the same file: every control block leads back to its output.
    let mut leaves = 0;
    for case in array(&v["scriptPubKey"]) {
        let Some(blocks) = case["expected"]["scriptPathControlBlocks"].as_array() else { continue };
        let mut tree = vec![&case["given"]["scriptTree"]];
        while let Some(node) = tree.pop() {
            if let Some(children) = node.as_array() {
                tree.extend(children);
                continue;
            }
            let mut block = text(&blocks[node["id"].as_u64().expect("id") as usize]).to_string();
            let spend = |block: &str| {
                let witness = json!([node["script"], block]);
                let p = json!({ "scriptPubKey": case["expected"]["scriptPubKey"], "witness": witness });
                d.run(p)["error"]["code"].clone()
            };
            assert_ne!(spend(&block), "WITNESS_PROGRAM_MISMATCH", "{case}");
            let last = if block.pop() == Some('0') { '1' } else { '0' };
            block.push(last);
            assert_eq!(spend(&block), "WITNESS_PROGRAM_MISMATCH", "{case}");
            leaves += 1;
        }
    }
    assert_eq!((array(&v["scriptPubKey"]).len(), leaves), (7, 12));
}

/// A tapscript spend with real signatures, which none of Core's JSON files contain. Bitcoin Core
/// 32.1 accepted spends built the same way on a regtest chain.
fn tapscript_spend(annex: Option<&[u8]>, separated: bool) -> (Transaction, TxOut) {
    let secp = Secp256k1::new();
    let pairs: Vec<Keypair> =
        (1..=2).map(|i| Keypair::from_secret_key(&secp, &SecretKey::from_slice(&[i; 32]).expect("key"))).collect();
    let key = |i: usize| pairs[i].x_only_public_key().0.serialize();
    // <a> CHECKSIG [CODESEPARATOR] <b> CHECKSIGADD 2 NUMEQUAL
    let mut script = vec![32];
    script.extend(key(0));
    script.push(0xac);
    if separated {
        script.push(0xab);
    }
    script.push(32);
    script.extend(key(1));
    script.extend([0xba, 0x52, 0x9c]);
    let script = ScriptBuf::from_bytes(script);

    let internal: XOnlyPublicKey = NUMS.parse().expect("key");
    let tree = TaprootBuilder::new().add_leaf(0, script.clone()).expect("leaf");
    let tree = tree.finalize(&secp, internal).expect("tree");
    let block = tree.control_block(&(script.clone(), LeafVersion::TapScript)).expect("control");
    let spent = TxOut { value: bitcoin::Amount::from_sat(50_000), script_pubkey: ScriptBuf::new_p2tr_tweaked(tree.output_key()) };
    let mut tx = Transaction {
        version: bitcoin::transaction::Version::TWO,
        lock_time: bitcoin::absolute::LockTime::ZERO,
        input: vec![bitcoin::TxIn {
            previous_output: OutPoint { txid: bitcoin::Txid::from_byte_array([7; 32]), vout: 1 },
            ..Default::default()
        }],
        output: vec![spent.clone()],
    };
    let leaf = TapLeafHash::from_script(&script, LeafVersion::TapScript);
    let mut signatures = Vec::new();
    for (i, pair) in pairs.iter().enumerate() {
        // The second signature follows the separator, operation number 2.
        let position = if separated && i == 1 { 2 } else { u32::MAX };
        let hash = SighashCache::new(&tx)
            .taproot_signature_hash(
                0,
                &Prevouts::All(std::slice::from_ref(&spent)),
                annex.map(|a| Annex::new(a).expect("annex")),
                Some((leaf, position)),
                TapSighashType::Default,
            )
            .expect("sighash");
        let message = Message::from_digest(hash.to_byte_array());
        signatures.push(secp.sign_schnorr_no_aux_rand(&message, pair).serialize().to_vec());
    }
    signatures.reverse();
    signatures.push(script.into_bytes());
    signatures.push(block.serialize());
    signatures.extend(annex.map(<[u8]>::to_vec));
    tx.input[0].witness = Witness::from_slice(&signatures);
    (tx, spent)
}

#[test]
fn tapscript_signatures() {
    let d = Debugger::new();
    for (annex, separated) in [(None, false), (None, true), (Some(&[0x50, 1, 2][..]), false)] {
        let (tx, spent) = tapscript_spend(annex, separated);
        let prevouts = json!([{ "script": hex(spent.script_pubkey.as_bytes()), "value": spent.value.to_sat() }]);
        let r = d.run(json!({ "tx": serialize_hex(&tx), "prevouts": prevouts }));
        assert_eq!(r["ok"], true, "{r}");
        let tapscript = &r["phases"][2];
        assert_eq!(tapscript["name"], "tapscript");
        let steps = array(&tapscript["steps"]);
        let added = steps.iter().find(|s| s["op"] == "OP_CHECKSIGADD").expect("step");
        assert_eq!(added["stack"], json!(["02"]), "{added}");
        assert!(text(&added["note"]).contains("count is now 2"));
    }
}

#[test]
fn p2pkh_reads_well() {
    let d = Debugger::new();
    // The first tx_valid case that pays to a public key hash with one input.
    let (raw, prevouts, input) = transaction_cases("tx_valid.json")
        .iter()
        .find_map(|c| {
            let (raw, prevouts) = transaction_case(c);
            let at = prevouts.iter().position(|p| text(&p["script"]).starts_with("DUP HASH160"))?;
            verifies(&d, &raw, &prevouts, bits("P2SH")).then_some((raw, prevouts, at))
        })
        .expect("a P2PKH spend");
    let r = d.run(json!({ "tx": raw, "input": input, "prevouts": prevouts }));
    assert_eq!((&r["ok"], &r["error"], &r["truncated"]), (&json!(true), &Value::Null, &json!(false)), "{r}");
    let phases = array(&r["phases"]);
    assert_eq!(phases.iter().map(|p| text(&p["name"])).collect::<Vec<_>>(), ["scriptSig", "scriptPubKey"]);
    let steps = array(&phases[1]["steps"]);
    let ops: Vec<_> = steps.iter().map(|s| text(&s["op"])).collect();
    assert_eq!(ops, ["OP_DUP", "OP_HASH160", "OP_PUSHBYTES_20", "OP_EQUALVERIFY", "OP_CHECKSIG"]);
    let notes: Vec<_> = steps.iter().map(|s| text(&s["note"])).collect();
    assert!(notes[0].starts_with("Copied ") && notes[0].ends_with("(33 bytes)") || notes[0].ends_with("(65 bytes)"));
    assert!(notes[1].starts_with("Hashed "), "{notes:?}");
    assert!(notes[3].contains("equal"), "{notes:?}");
    assert!(notes[4].starts_with("The signature is valid"), "{notes:?}");
    assert_eq!(phases[1]["start"], phases[0]["steps"][1]["stack"]);
    assert_eq!(steps[4]["stack"], json!(["01"]));
    assert_eq!(steps[1]["offset"], 1);
}

#[test]
fn failures_and_branches_are_shown() {
    let d = Debugger::new();
    let r = d.run(json!({ "scriptPubKey": "0 IF 2 ELSE 3 ENDIF 4 EQUALVERIFY" }));
    assert_eq!(r["error"]["code"], "EQUALVERIFY");
    let steps = array(&r["phases"][1]["steps"]);
    let executed: Vec<bool> = steps.iter().map(|s| s["executed"] == true).collect();
    assert_eq!(executed, [true, true, false, false, true, true, true, true]);
    assert!(steps[7]["error"].is_string());

    // Fine for a block, but not relayed: two items are left over.
    let r = d.run(json!({ "scriptPubKey": "1 1" }));
    assert_eq!((&r["ok"], &r["policy"]["code"]), (&json!(true), &json!("CLEANSTACK")));

    // Recording stops at its budget; the verdict does not.
    let script = format!("{}{}", "51 ".repeat(900), "DROP ".repeat(150));
    let r = d.run(json!({ "scriptPubKey": script, "flags": [] }));
    assert_eq!((&r["ok"], &r["truncated"]), (&json!(true), &json!(true)));
    assert!(r.to_string().len() < 6_000_000);

    for bad in [json!({}), json!({ "tx": "00" }), json!({ "scriptPubKey": "OP_NOTHING" })] {
        assert!(d.studio.call("script.run", bad).is_err());
    }
}

#[test]
fn assembly_round_trips() {
    let d = Debugger::new();
    let mut random = Random(7);
    let mut scripts: Vec<Vec<u8>> = (0..1500).map(|_| (0..random.below(60)).map(|_| random.next() as u8).collect()).collect();
    // Pushes that could be taken for numbers or names, a lone push, and truncated ones.
    for s in ["0101", "0105", "011a", "021add", "06123456789012", "4c0105", "4c", "4d01", "05ff", "4f005160", ""] {
        scripts.push(unhex(s));
    }
    scripts.push([vec![0x4c, 80], vec![0xab; 80]].concat());
    for script in scripts {
        let raw = if script.is_empty() { String::new() } else { format!("0x{}", hex(&script)) };
        let r = d.run(json!({ "scriptPubKey": raw, "flags": [] }));
        let shown = text(&r["phases"][1]["asm"]);
        assert_eq!(hex(&assemble(&d, shown)), hex(&script), "{shown}");
    }
    let pushed = "89abcdefabbaabbaabbaabbaabbaabbaabbaabba";
    let asm = format!("OP_DUP HASH160 {pushed} OP_EQUALVERIFY CHECKSIG");
    assert_eq!(hex(&assemble(&d, &asm)), format!("76a914{pushed}88ac"));
    assert_eq!(hex(&assemble(&d, "-1 0 16 17 'Az'")), "4f0060011102417a");
    assert_eq!(hex(&assemble(&d, "  'a b'\n1 '' DUP")), "03612062510076");
    for odd in ["'a b", "'a'b", "'"] {
        assert!(d.studio.call("script.run", json!({ "scriptPubKey": odd })).is_err(), "{odd}");
    }
}

#[test]
fn nothing_panics() {
    let d = Debugger::new();
    let mut random = Random(0xb17c04);
    // Mostly real opcodes and short pushes, so that runs get some way.
    let script = |random: &mut Random| -> String {
        let mut s = Vec::new();
        for _ in 0..random.below(30) {
            match random.below(4) {
                0 => {
                    let n = random.below(6);
                    s.push(n as u8);
                    s.extend((0..n).map(|_| random.next() as u8));
                }
                1 => s.push(0x51 + random.below(16) as u8),
                2 => s.push(0x61 + random.below(0x5a) as u8),
                _ => s.push(random.next() as u8),
            }
        }
        hex(&s)
    };
    for _ in 0..2500 {
        let (sig, key) = (script(&mut random), script(&mut random));
        let flags = names(fill(random.next() as u32 & ALL));
        let sha = sha256::Hash::hash(&unhex(&key));
        let (key, witness) = match random.below(3) {
            0 => (key, json!([])),
            1 => (format!("0020{sha}"), json!([sig, key])),
            _ => (format!("5120{}", "79".repeat(32)), json!([sig, key, format!("c0{NUMS}")])),
        };
        d.run(json!({ "scriptSig": "", "scriptPubKey": key, "witness": witness, "flags": flags }));
        d.run(json!({ "scriptSig": sig, "scriptPubKey": key, "flags": flags }));
    }
    // Vectors with bytes changed, removed or repeated: an error is fine, a panic is not.
    let mutate = |random: &mut Random, bytes: &mut Vec<u8>| {
        for _ in 0..=random.below(3) {
            if bytes.is_empty() {
                return;
            }
            let at = random.below(bytes.len());
            match random.below(4) {
                0 => bytes[at] = random.next() as u8,
                1 => bytes[at] ^= 1 << random.below(8),
                2 => drop(bytes.remove(at)),
                _ => bytes.truncate(at),
            }
        }
    };
    let transactions: Vec<_> = transaction_cases("tx_valid.json").iter().map(|c| transaction_case(c)).collect();
    for i in 0..2000 {
        let (raw, prevouts) = &transactions[i % transactions.len()];
        let mut raw = unhex(raw);
        mutate(&mut random, &mut raw);
        let input = random.below(3);
        let _ = d.studio.call("script.run", json!({ "tx": hex(&raw), "input": input, "prevouts": prevouts }));
    }
    for c in script_cases() {
        let (mut request, flags, _) = script_case(&d, &c);
        request["flags"] = json!(names(flags));
        for field in ["scriptSig", "scriptPubKey"] {
            let mut bytes = assemble(&d, text(&request[field]));
            mutate(&mut random, &mut bytes);
            request[field] = json!(if bytes.is_empty() { String::new() } else { format!("0x{}", hex(&bytes)) });
        }
        if let Some(items) = request["witness"].as_array_mut() {
            for item in items {
                let mut bytes = unhex(text(item));
                mutate(&mut random, &mut bytes);
                *item = json!(hex(&bytes));
            }
        }
        let _ = d.studio.call("script.run", request);
    }
}
