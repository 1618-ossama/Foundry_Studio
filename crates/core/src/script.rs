//! A Bitcoin Script interpreter that records every step, for the teaching debugger. It follows
//! Bitcoin Core's `interpreter.cpp` including its oddities, because a debugger that is kinder than
//! the network teaches the wrong thing; `tests/script.rs` holds it to Core's own test vectors.

use crate::{Result, StudioError};
use bitcoin::consensus::encode::{deserialize, serialize, VarInt};
use bitcoin::hashes::{hash160, ripemd160, sha1, sha256, sha256d, Hash};
use bitcoin::key::Parity;
use bitcoin::secp256k1::{ecdsa, schnorr, Message, PublicKey, Secp256k1, VerifyOnly, XOnlyPublicKey};
use bitcoin::sighash::{Annex, Prevouts, SighashCache, TapSighashType};
use bitcoin::taproot::{LeafVersion, TapLeafHash, TapNodeHash, TapTweakHash};
use bitcoin::{absolute, transaction, Amount, OutPoint, Script, ScriptBuf, Sequence, Transaction};
use bitcoin::{TxIn, TxOut, Witness};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const P2SH: u32 = 1 << 0;
const STRICTENC: u32 = 1 << 1;
const DERSIG: u32 = 1 << 2;
const LOW_S: u32 = 1 << 3;
const NULLDUMMY: u32 = 1 << 4;
const SIGPUSHONLY: u32 = 1 << 5;
const MINIMALDATA: u32 = 1 << 6;
const DISCOURAGE_NOPS: u32 = 1 << 7;
const CLEANSTACK: u32 = 1 << 8;
const CLTV: u32 = 1 << 9;
const CSV: u32 = 1 << 10;
const WITNESS: u32 = 1 << 11;
const DISCOURAGE_WITNESS_PROGRAM: u32 = 1 << 12;
const MINIMALIF: u32 = 1 << 13;
const NULLFAIL: u32 = 1 << 14;
const WITNESS_PUBKEYTYPE: u32 = 1 << 15;
const CONST_SCRIPTCODE: u32 = 1 << 16;
const TAPROOT: u32 = 1 << 17;
const DISCOURAGE_TAPROOT_VERSION: u32 = 1 << 18;
const DISCOURAGE_OP_SUCCESS: u32 = 1 << 19;
const DISCOURAGE_PUBKEYTYPE: u32 = 1 << 20;

/// Core's names, in bit order.
const FLAG_NAMES: [&str; 21] = [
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
/// What a block is checked against.
const CONSENSUS: u32 = P2SH | DERSIG | NULLDUMMY | CLTV | CSV | WITNESS | TAPROOT;
/// What a node also asks before it relays a transaction.
const POLICY: u32 = ((1 << 21) - 1) & !SIGPUSHONLY;

/// Opcode names from 0x4f upwards.
const NAMES: &str = "1NEGATE RESERVED 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 NOP VER IF NOTIF VERIF VERNOTIF ELSE \
    ENDIF VERIFY RETURN TOALTSTACK FROMALTSTACK 2DROP 2DUP 3DUP 2OVER 2ROT 2SWAP IFDUP DEPTH DROP DUP NIP OVER \
    PICK ROLL ROT SWAP TUCK CAT SUBSTR LEFT RIGHT SIZE INVERT AND OR XOR EQUAL EQUALVERIFY RESERVED1 RESERVED2 \
    1ADD 1SUB 2MUL 2DIV NEGATE ABS NOT 0NOTEQUAL ADD SUB MUL DIV MOD LSHIFT RSHIFT BOOLAND BOOLOR NUMEQUAL \
    NUMEQUALVERIFY NUMNOTEQUAL LESSTHAN GREATERTHAN LESSTHANOREQUAL GREATERTHANOREQUAL MIN MAX WITHIN RIPEMD160 \
    SHA1 SHA256 HASH160 HASH256 CODESEPARATOR CHECKSIG CHECKSIGVERIFY CHECKMULTISIG CHECKMULTISIGVERIFY NOP1 \
    CHECKLOCKTIMEVERIFY CHECKSEQUENCEVERIFY NOP4 NOP5 NOP6 NOP7 NOP8 NOP9 NOP10 CHECKSIGADD";

const MAX_SCRIPT: usize = 10_000;
const MAX_ELEMENT: usize = 520;
const MAX_STACK: usize = 1000;
const MAX_OPS: usize = 201;
/// Nothing larger than a block can ever be spent.
const MAX_INPUT: usize = 4_000_000;
/// Past these the run goes on, but is no longer written down.
const RECORD_BYTES: usize = 1_000_000;
const RECORD_STEPS: usize = 10_000;
const MAX_ASM: usize = 100_000;

type Item = Vec<u8>;
/// The error code Core would give.
type Verdict<T = ()> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
pub struct Prevout {
    script: String,
    #[serde(default)]
    value: u64,
}

#[derive(Deserialize)]
pub struct Run {
    tx: Option<String>,
    #[serde(default)]
    input: usize,
    #[serde(default)]
    prevouts: Vec<Prevout>,
    #[serde(rename = "scriptSig")]
    script_sig: Option<String>,
    #[serde(rename = "scriptPubKey")]
    script_pubkey: Option<String>,
    #[serde(default)]
    witness: Vec<String>,
    #[serde(default)]
    value: u64,
    flags: Option<Vec<String>>,
}

#[derive(Serialize)]
struct Phase {
    name: &'static str,
    script: String,
    asm: String,
    start: Vec<String>,
    steps: Vec<Step>,
}

#[derive(Serialize)]
struct Step {
    offset: usize,
    op: String,
    data: Option<String>,
    executed: bool,
    /// `None` once the recording budget is spent.
    stack: Option<Vec<String>>,
    alt: Option<Vec<String>>,
    note: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'static str>,
}

struct Trace {
    on: bool,
    phases: Vec<Phase>,
    bytes: usize,
    steps: usize,
    truncated: bool,
}

impl Trace {
    fn new(on: bool) -> Self {
        Trace { on, phases: Vec::new(), bytes: RECORD_BYTES, steps: RECORD_STEPS, truncated: false }
    }
    fn items(&mut self, items: &[Item]) -> Option<Vec<String>> {
        // An empty item still takes room in the answer.
        let cost: usize = items.iter().map(|i| i.len() + 4).sum();
        match self.bytes.checked_sub(cost) {
            Some(left) if !self.truncated => {
                self.bytes = left;
                Some(items.iter().map(|i| hex(i)).collect())
            }
            _ => {
                self.truncated = true;
                None
            }
        }
    }
    fn phase(&mut self, name: &'static str, script: &[u8], start: &[Item]) {
        if self.on {
            let start = self.items(start).unwrap_or_default();
            self.phases.push(Phase { name, script: hex(script), asm: asm(script), start, steps: Vec::new() });
        }
    }
    fn step(&mut self, mut step: Step, stack: &[Item], alt: &[Item]) {
        if !self.on {
            return;
        }
        // The failing step is kept even when the list is full.
        if self.steps == 0 && step.error.is_none() {
            self.truncated = true;
            return;
        }
        self.steps = self.steps.saturating_sub(1);
        step.stack = self.items(stack);
        step.alt = self.items(alt);
        if let Some(phase) = self.phases.last_mut() {
            phase.steps.push(step);
        }
    }
}

fn hex(b: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    b.iter().flat_map(|x| [DIGITS[(x >> 4) as usize] as char, DIGITS[(x & 15) as usize] as char]).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    let digit = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    if s.len() % 2 != 0 {
        return None;
    }
    s.as_bytes().chunks(2).map(|p| Some((digit(p[0])? << 4) | digit(p[1])?)).collect()
}

/// A value as it appears in a note.
fn short(v: &[u8]) -> String {
    match v.len() {
        0 => "an empty item".into(),
        1..=8 => hex(v),
        n => format!("{}…{} ({n} bytes)", hex(&v[..4]), hex(&v[n - 2..])),
    }
}

fn name(op: u8) -> String {
    match op {
        0 => "OP_0".into(),
        1..=75 => format!("OP_PUSHBYTES_{op}"),
        76 => "OP_PUSHDATA1".into(),
        77 => "OP_PUSHDATA2".into(),
        78 => "OP_PUSHDATA4".into(),
        _ => NAMES
            .split_whitespace()
            .nth(op as usize - 0x4f)
            .map_or_else(|| format!("OP_UNKNOWN_{op:#04x}"), |n| format!("OP_{n}")),
    }
}

fn opcode(word: &str) -> Option<u8> {
    let word = word.strip_prefix("OP_").unwrap_or(word);
    match word {
        "0" | "FALSE" => Some(0),
        "TRUE" => Some(0x51),
        "NOP2" => Some(0xb1),
        "NOP3" => Some(0xb2),
        _ => NAMES.split_whitespace().position(|n| n == word).map(|i| 0x4f + i as u8),
    }
}

/// Reads one operation. `Err` holds where a truncated push left off, which the legacy signature
/// hash depends on.
fn get_op(s: &[u8], pc: usize) -> std::result::Result<(u8, &[u8], usize), usize> {
    let Some(&op) = s.get(pc) else { return Err(pc) };
    let mut at = pc + 1;
    if op > 78 {
        return Ok((op, &[], at));
    }
    let width = match op {
        76 => 1,
        77 => 2,
        78 => 4,
        _ => 0,
    };
    let size = if width == 0 {
        op as usize
    } else {
        let bytes = s.get(at..at + width).ok_or(at)?;
        at += width;
        bytes.iter().rev().fold(0, |n, &b| (n << 8) | b as usize)
    };
    if size > s.len() - at {
        return Err(at);
    }
    Ok((op, &s[at..at + size], at + size))
}

/// The shortest push of these bytes by length prefix, as `CScript() << vector` writes it.
fn push_data(out: &mut Vec<u8>, data: &[u8]) {
    match data.len() {
        n @ 0..=75 => out.push(n as u8),
        n @ 76..=255 => out.extend([76, n as u8]),
        n @ 256..=65535 => {
            out.push(77);
            out.extend((n as u16).to_le_bytes());
        }
        n => {
            out.push(78);
            out.extend((n as u32).to_le_bytes());
        }
    }
    out.extend(data);
}

fn number(n: i64) -> Item {
    let mut v = Vec::new();
    let mut rest = n.unsigned_abs();
    while rest > 0 {
        v.push(rest as u8);
        rest >>= 8;
    }
    if v.last().is_some_and(|&b| b & 0x80 != 0) {
        v.push(if n < 0 { 0x80 } else { 0 });
    } else if n < 0 {
        *v.last_mut().expect("not zero") |= 0x80;
    }
    v
}

/// `CScriptNum`: little endian with a sign bit, at most `max` bytes (never more than 5 here).
fn read_number(v: &[u8], minimal: bool, max: usize) -> Verdict<i64> {
    if v.len() > max {
        return Err("SCRIPTNUM");
    }
    let Some((&last, rest)) = v.split_last() else { return Ok(0) };
    if minimal && last & 0x7f == 0 && rest.last().is_none_or(|b| b & 0x80 == 0) {
        return Err("SCRIPTNUM");
    }
    let magnitude = v.iter().rev().fold(0i64, |n, &b| (n << 8) | b as i64);
    let sign = 0x80i64 << (8 * (v.len() - 1));
    Ok(if last & 0x80 != 0 { -(magnitude & !sign) } else { magnitude })
}

fn truthy(v: &[u8]) -> bool {
    v.split_last().is_some_and(|(&last, rest)| last & 0x7f != 0 || rest.iter().any(|&b| b != 0))
}

/// Readable assembly, written so that [`parse`] gives the same bytes back.
fn asm(s: &[u8]) -> String {
    let mut words: Vec<String> = Vec::new();
    let (mut pc, mut length) = (0, 0);
    while pc < s.len() && length < MAX_ASM {
        let word = match get_op(s, pc) {
            Err(_) => {
                let rest = &s[pc..];
                pc = s.len();
                format!("0x{}", hex(rest))
            }
            Ok((op, data, next)) => {
                let raw = &s[pc..next];
                pc = next;
                if (1..=78).contains(&op) {
                    let mut canonical = Vec::new();
                    push_data(&mut canonical, data);
                    if canonical != raw {
                        format!("0x{}", hex(raw))
                    } else {
                        let h = hex(data);
                        // Without the brackets these would read as a number or an opcode.
                        let plain = h.len() > 10 && opcode(&h).is_none() && h.bytes().any(|c| c.is_ascii_alphabetic());
                        if plain {
                            h
                        } else {
                            format!("<{h}>")
                        }
                    }
                } else if op == 0 || (0x4f..=0xba).contains(&op) {
                    name(op)
                } else {
                    format!("0x{op:02x}")
                }
            }
        };
        length += word.len() + 1;
        words.push(word);
    }
    if pc < s.len() {
        words.push("…".into());
    }
    // A lone word of hex is read as a whole script, not as a push of it.
    if let [word] = words.as_mut_slice() {
        if opcode(word).is_none() && unhex(word).is_some() {
            *word = format!("<{word}>");
        }
    }
    words.join(" ")
}

fn bad(message: impl Into<String>) -> StudioError {
    StudioError::BadRequest(message.into())
}

/// A script as hex or as assembly in the manner of Core's `ParseScript`. A lone word of hex
/// digits with a letter in it is hex; `51` alone is the number 51, `0x51` the byte.
fn parse(text: &str) -> Result<Vec<u8>> {
    if text.len() > 4 * MAX_INPUT {
        return Err(bad("The script is larger than a block"));
    }
    let trimmed = text.trim();
    if trimmed.bytes().any(|c| c.is_ascii_alphabetic()) && opcode(trimmed).is_none() {
        if let Some(bytes) = unhex(trimmed) {
            return limit(bytes);
        }
    }
    let mut out = Vec::new();
    for word in words(text) {
        let digits = word.strip_prefix('-').unwrap_or(word);
        let decimal = !digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit());
        let small = decimal.then(|| word.parse::<i64>().ok()).flatten().filter(|n| n.unsigned_abs() <= 0xffff_ffff);
        let quoted = |open, close| word.strip_prefix(open).and_then(|w: &str| w.strip_suffix(close));
        if let Some(n) = small {
            match n {
                -1 | 1..=16 => out.push((0x50 + n) as u8),
                0 => out.push(0),
                _ => push_data(&mut out, &number(n)),
            }
        } else if let Some(raw) = word.strip_prefix("0x").and_then(unhex).filter(|r| !r.is_empty()) {
            out.extend(raw);
        } else if let Some(text) = quoted('\'', '\'') {
            push_data(&mut out, text.as_bytes());
        } else if let Some(op) = opcode(word) {
            out.push(op);
        } else if let Some(data) = quoted('<', '>').and_then(unhex).or_else(|| unhex(word)) {
            push_data(&mut out, &data);
        } else {
            let word: String = word.chars().take(40).collect();
            return Err(bad(format!("`{word}` is not an opcode, a number or hex")));
        }
        if out.len() > MAX_INPUT {
            break;
        }
    }
    limit(out)
}

/// Splits at spaces, except inside quotes.
fn words(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = text;
    std::iter::from_fn(move || {
        rest = rest.trim_ascii_start();
        let quoted = rest.strip_prefix('\'').and_then(|r| r.find('\'')).map(|i| i + 2);
        let whole = quoted.filter(|&end| rest[end..].is_empty() || rest[end..].starts_with(|c: char| c.is_ascii_whitespace()));
        let end = whole.or_else(|| rest.find(|c: char| c.is_ascii_whitespace())).unwrap_or(rest.len());
        let (word, after) = rest.split_at(end);
        rest = after;
        Some(word).filter(|w| !w.is_empty())
    })
}

fn limit(script: Vec<u8>) -> Result<Vec<u8>> {
    if script.len() > MAX_INPUT {
        return Err(bad("The script is larger than a block"));
    }
    Ok(script)
}

fn is_push_only(s: &[u8]) -> bool {
    let mut pc = 0;
    while pc < s.len() {
        match get_op(s, pc) {
            Ok((op, _, next)) if op <= 0x60 => pc = next,
            _ => return false,
        }
    }
    true
}

fn witness_program(s: &[u8]) -> Option<(u8, &[u8])> {
    let fits = (4..=42).contains(&s.len()) && (s[0] == 0 || (0x51..=0x60).contains(&s[0]));
    (fits && s[1] as usize + 2 == s.len()).then(|| (if s[0] == 0 { 0 } else { s[0] - 0x50 }, &s[2..]))
}

fn is_p2sh(s: &[u8]) -> bool {
    s.len() == 23 && s[0] == 0xa9 && s[1] == 20 && s[22] == 0x87
}

/// Removes every occurrence of `needle` that starts on an operation boundary.
fn find_and_delete(script: &[u8], needle: &[u8]) -> (Vec<u8>, usize) {
    let (mut kept, mut found) = (Vec::new(), 0);
    let (mut pc, mut from) = (0, 0);
    loop {
        kept.extend(&script[from..pc]);
        while script[pc..].starts_with(needle) {
            pc += needle.len();
            found += 1;
        }
        from = pc;
        match get_op(script, pc) {
            Ok((_, _, next)) => pc = next,
            Err(_) => break,
        }
    }
    kept.extend(&script[from..]);
    (kept, found)
}

/// BIP66, byte for byte.
fn is_strict_der(s: &[u8]) -> bool {
    let n = s.len();
    if !(9..=73).contains(&n) || s[0] != 0x30 || s[1] as usize != n - 3 {
        return false;
    }
    let r = s[3] as usize;
    if 5 + r >= n {
        return false;
    }
    let t = s[5 + r] as usize;
    // Each integer is present, positive and without padding.
    let integer = |at: usize, len: usize| {
        s[at] == 0x02 && len != 0 && s[at + 2] & 0x80 == 0 && !(len > 1 && s[at + 2] == 0 && s[at + 3] & 0x80 == 0)
    };
    r + t + 7 == n && integer(2, r) && integer(r + 4, t)
}

fn check_signature_encoding(sig: &[u8], flags: u32) -> Verdict {
    if sig.is_empty() {
        return Ok(());
    }
    if flags & (DERSIG | LOW_S | STRICTENC) != 0 && !is_strict_der(sig) {
        return Err("SIG_DER");
    }
    let (&hash_type, der) = sig.split_last().expect("not empty");
    if flags & LOW_S != 0 {
        let mut parsed = ecdsa::Signature::from_der_lax(der).map_err(|_| "SIG_HIGH_S")?;
        let before = parsed;
        parsed.normalize_s();
        if parsed != before {
            return Err("SIG_HIGH_S");
        }
    }
    if flags & STRICTENC != 0 && !(1..=3).contains(&(hash_type & !0x80)) {
        return Err("SIG_HASHTYPE");
    }
    Ok(())
}

fn check_pubkey_encoding(key: &[u8], flags: u32, version: Version) -> Verdict {
    let compressed = key.len() == 33 && matches!(key[0], 2 | 3);
    if flags & STRICTENC != 0 && !compressed && !(key.len() == 65 && key[0] == 4) {
        return Err("PUBKEYTYPE");
    }
    if flags & WITNESS_PUBKEYTYPE != 0 && version == Version::V0 && !compressed {
        return Err("WITNESS_PUBKEYTYPE");
    }
    Ok(())
}

/// The serialisation that legacy signatures sign.
fn legacy_sighash(tx: &Transaction, index: usize, script_code: &[u8], hash_type: u32) -> [u8; 32] {
    let (anyone, single, none) = (hash_type & 0x80 != 0, hash_type & 0x1f == 3, hash_type & 0x1f == 2);
    if single && index >= tx.output.len() {
        // Core's old bug, now part of the rules: the number one is signed.
        let mut one = [0; 32];
        one[0] = 1;
        return one;
    }
    // The script is signed without its code separators, and Core's way of skipping them stops
    // where a truncated push does.
    let (mut separators, mut pc, mut from) = (0, 0, 0);
    let mut kept = Vec::new();
    let stop = loop {
        match get_op(script_code, pc) {
            Ok((op, _, next)) => {
                if op == 0xab {
                    kept.extend(&script_code[from..next - 1]);
                    from = next;
                    separators += 1;
                }
                pc = next;
            }
            Err(at) => break at,
        }
    };
    let size = script_code.len() - separators;
    if from != script_code.len() {
        kept.extend(&script_code[from..stop]);
    }

    let mut s = serialize(&tx.version);
    let inputs: Vec<usize> = if anyone { vec![index] } else { (0..tx.input.len()).collect() };
    s.extend(serialize(&VarInt(inputs.len() as u64)));
    for i in inputs {
        let input = &tx.input[i];
        s.extend(serialize(&input.previous_output));
        if i == index {
            s.extend(serialize(&VarInt(size as u64)));
            s.extend(&kept);
        } else {
            s.push(0);
        }
        let sequence = if i != index && (single || none) { 0 } else { input.sequence.0 };
        s.extend(sequence.to_le_bytes());
    }
    let outputs = if none {
        0
    } else if single {
        index + 1
    } else {
        tx.output.len()
    };
    s.extend(serialize(&VarInt(outputs as u64)));
    for (i, output) in tx.output.iter().take(outputs).enumerate() {
        if single && i != index {
            s.extend([0xff; 8]);
            s.push(0);
        } else {
            s.extend(serialize(output));
        }
    }
    s.extend(serialize(&tx.lock_time));
    s.extend(hash_type.to_le_bytes());
    sha256d::Hash::hash(&s).to_byte_array()
}

/// BIP143. Written out because the crate only takes the six standard hash types.
fn segwit_sighash(tx: &Transaction, index: usize, script_code: &[u8], amount: u64, hash_type: u32) -> [u8; 32] {
    let (anyone, single, none) = (hash_type & 0x80 != 0, hash_type & 0x1f == 3, hash_type & 0x1f == 2);
    let dsha = |b: Vec<u8>| sha256d::Hash::hash(&b).to_byte_array();
    let prevouts = if anyone { [0; 32] } else { dsha(tx.input.iter().flat_map(|i| serialize(&i.previous_output)).collect()) };
    let sequences =
        if anyone || single || none { [0; 32] } else { dsha(tx.input.iter().flat_map(|i| i.sequence.0.to_le_bytes()).collect()) };
    let outputs = if !single && !none {
        dsha(tx.output.iter().flat_map(serialize).collect())
    } else if single && index < tx.output.len() {
        dsha(serialize(&tx.output[index]))
    } else {
        [0; 32]
    };
    let mut s = serialize(&tx.version);
    s.extend(prevouts);
    s.extend(sequences);
    s.extend(serialize(&tx.input[index].previous_output));
    s.extend(serialize(&VarInt(script_code.len() as u64)));
    s.extend(script_code);
    s.extend(amount.to_le_bytes());
    s.extend(tx.input[index].sequence.0.to_le_bytes());
    s.extend(outputs);
    s.extend(serialize(&tx.lock_time));
    s.extend(hash_type.to_le_bytes());
    dsha(s)
}

#[derive(Clone, Copy, PartialEq)]
enum Version {
    Base,
    V0,
    Tapscript,
}

/// What Taproot signatures commit to besides the transaction.
#[derive(Default)]
struct Tap {
    annex: Option<Item>,
    leaf: Option<TapLeafHash>,
    /// Position, counted in operations, of the last executed OP_CODESEPARATOR.
    separator: u32,
    /// The signature budget, which grows with the size of the witness.
    weight: i64,
}

struct Machine<'a> {
    flags: u32,
    tx: &'a Transaction,
    index: usize,
    spent: &'a [TxOut],
    secp: &'a Secp256k1<VerifyOnly>,
    trace: Trace,
}

/// The open IF branches, kept as two numbers so that deep nesting stays cheap.
#[derive(Default)]
struct Branches {
    depth: usize,
    first_false: Option<usize>,
}

impl Branches {
    fn running(&self) -> bool {
        self.first_false.is_none()
    }
    fn open(&mut self, taken: bool) {
        if !taken && self.running() {
            self.first_false = Some(self.depth);
        }
        self.depth += 1;
    }
    fn toggle(&mut self) {
        match self.first_false {
            None => self.first_false = Some(self.depth - 1),
            Some(i) if i == self.depth - 1 => self.first_false = None,
            Some(_) => {}
        }
    }
    fn close(&mut self) {
        self.depth -= 1;
        if self.first_false == Some(self.depth) {
            self.first_false = None;
        }
    }
}

struct Frame<'s> {
    script: &'s [u8],
    version: Version,
    alt: Vec<Item>,
    branches: Branches,
    ops: usize,
    /// Where the signed part of the script begins.
    code_from: usize,
}

fn need(stack: &[Item], n: usize) -> Verdict {
    if stack.len() < n {
        return Err("INVALID_STACK_OPERATION");
    }
    Ok(())
}

fn pop(stack: &mut Vec<Item>) -> Verdict<Item> {
    stack.pop().ok_or("INVALID_STACK_OPERATION")
}

/// The item `n` places from the top, counting the top as 1.
fn top(stack: &[Item], n: usize) -> Verdict<&Item> {
    stack.len().checked_sub(n).and_then(|i| stack.get(i)).ok_or("INVALID_STACK_OPERATION")
}

fn boolean(b: bool) -> Item {
    if b {
        vec![1]
    } else {
        Vec::new()
    }
}

impl Machine<'_> {
    fn has(&self, flag: u32) -> bool {
        self.flags & flag != 0
    }

    fn eval(&mut self, phase: &'static str, script: &[u8], stack: &mut Vec<Item>, version: Version, tap: &mut Tap) -> Verdict {
        self.trace.phase(phase, script, stack);
        if version != Version::Tapscript && script.len() > MAX_SCRIPT {
            return Err("SCRIPT_SIZE");
        }
        let mut f = Frame { script, version, alt: Vec::new(), branches: Branches::default(), ops: 0, code_from: 0 };
        tap.separator = u32::MAX;
        let (mut pc, mut position) = (0, 0u32);
        while pc < script.len() {
            let executed = f.branches.running();
            let read = get_op(script, pc);
            let (op, data) = read.map_or((script[pc], &[][..]), |(op, data, _)| (op, data));
            let outcome = match read {
                Err(_) => Err("BAD_OPCODE"),
                Ok((_, _, next)) => self.step(&mut f, stack, tap, op, data, next, position).and_then(|note| {
                    if stack.len() + f.alt.len() > MAX_STACK {
                        return Err("STACK_SIZE");
                    }
                    Ok((note, next))
                }),
            };
            if self.trace.on {
                let step = Step {
                    offset: pc,
                    op: name(op),
                    data: (read.is_ok() && op <= 78).then(|| hex(data)),
                    executed,
                    stack: None,
                    alt: None,
                    note: match &outcome {
                        Ok((note, _)) => note.clone(),
                        Err(code) => explain(code).into(),
                    },
                    error: outcome.as_ref().err().map(|&code| explain(code)),
                };
                self.trace.step(step, stack, &f.alt);
            }
            pc = outcome?.1;
            position += 1;
        }
        if f.branches.depth != 0 {
            return Err("UNBALANCED_CONDITIONAL");
        }
        Ok(())
    }

    /// One operation; the answer says in a sentence what it did.
    #[allow(clippy::too_many_arguments)]
    fn step(
        &mut self,
        f: &mut Frame,
        stack: &mut Vec<Item>,
        tap: &mut Tap,
        op: u8,
        data: &[u8],
        next: usize,
        position: u32,
    ) -> Verdict<String> {
        let executed = f.branches.running();
        let minimal = self.has(MINIMALDATA);
        let num = |v: &[u8]| read_number(v, minimal, 4);
        if data.len() > MAX_ELEMENT {
            return Err("PUSH_SIZE");
        }
        if f.version != Version::Tapscript && op > 0x60 {
            f.ops += 1;
            if f.ops > MAX_OPS {
                return Err("OP_COUNT");
            }
        }
        if matches!(op, 0x7e..=0x81 | 0x83..=0x86 | 0x8d | 0x8e | 0x95..=0x99) {
            return Err("DISABLED_OPCODE");
        }
        if op == 0xab && f.version == Version::Base && self.has(CONST_SCRIPTCODE) {
            return Err("OP_CODESEPARATOR");
        }
        let conditional = (0x63..=0x68).contains(&op);
        if !executed && !conditional {
            return Ok("Skipped: this branch is not taken".into());
        }
        if op <= 78 {
            let shortest = match data {
                [] => op == 0,
                [1..=16 | 0x81] => false,
                d if d.len() <= 75 => op as usize == d.len(),
                d if d.len() <= 255 => op == 76,
                d if d.len() <= 65535 => op == 77,
                _ => true,
            };
            if minimal && !shortest {
                return Err("MINIMALDATA");
            }
            stack.push(data.to_vec());
            return Ok(format!("Pushed {}", short(data)));
        }
        let note = match op {
            0x4f | 0x51..=0x60 => {
                let n = op as i64 - 0x50;
                stack.push(number(n));
                format!("Pushed the number {n}")
            }
            0x61 => "Did nothing".into(),
            0xb1 | 0xb2 if !self.has(if op == 0xb1 { CLTV } else { CSV }) => "Did nothing: the rule is off".into(),
            0xb1 => {
                let lock = read_number(top(stack, 1)?, minimal, 5)?;
                if lock < 0 {
                    return Err("NEGATIVE_LOCKTIME");
                }
                let tx_lock = self.tx.lock_time.to_consensus_u32() as i64;
                if (tx_lock < 500_000_000) != (lock < 500_000_000)
                    || lock > tx_lock
                    || self.tx.input[self.index].sequence == Sequence::MAX
                {
                    return Err("UNSATISFIED_LOCKTIME");
                }
                format!("The transaction's lock time {tx_lock} has reached {lock}")
            }
            0xb2 => {
                let wanted = read_number(top(stack, 1)?, minimal, 5)?;
                if wanted < 0 {
                    return Err("NEGATIVE_LOCKTIME");
                }
                if wanted & (1 << 31) != 0 {
                    "Did nothing: the value switches the relative lock off".into()
                } else {
                    let sequence = self.tx.input[self.index].sequence.0 as i64;
                    let mask = (1 << 22) | 0xffff;
                    let (have, want) = (sequence & mask, wanted & mask);
                    if (self.tx.version.0 as u32) < 2
                        || sequence & (1 << 31) != 0
                        || (have < 1 << 22) != (want < 1 << 22)
                        || want > have
                    {
                        return Err("UNSATISFIED_LOCKTIME");
                    }
                    format!("The input's sequence {sequence} satisfies the relative lock {wanted}")
                }
            }
            0xb0 | 0xb3..=0xb9 => {
                if self.has(DISCOURAGE_NOPS) {
                    return Err("DISCOURAGE_UPGRADABLE_NOPS");
                }
                "Did nothing: reserved for a future rule".into()
            }
            0x63 | 0x64 => {
                let mut taken = false;
                if executed {
                    let v = pop(stack)?;
                    let exact = v.is_empty() || v == [1];
                    if f.version == Version::Tapscript && !exact {
                        return Err("TAPSCRIPT_MINIMALIF");
                    }
                    if f.version == Version::V0 && self.has(MINIMALIF) && !exact {
                        return Err("MINIMALIF");
                    }
                    taken = truthy(&v) != (op == 0x64);
                }
                f.branches.open(taken);
                match (executed, taken) {
                    (false, _) => "Skipped: this branch is not taken".into(),
                    (true, true) => "The condition is met, so the branch runs".into(),
                    (true, false) => "The condition is not met, so the branch is skipped".into(),
                }
            }
            0x67 => {
                if f.branches.depth == 0 {
                    return Err("UNBALANCED_CONDITIONAL");
                }
                f.branches.toggle();
                if f.branches.running() { "The other branch runs" } else { "The other branch is skipped" }.into()
            }
            0x68 => {
                if f.branches.depth == 0 {
                    return Err("UNBALANCED_CONDITIONAL");
                }
                f.branches.close();
                "The IF block ends here".into()
            }
            0x69 => {
                if !truthy(top(stack, 1)?) {
                    return Err("VERIFY");
                }
                format!("{} is true, so it was removed", short(&pop(stack)?))
            }
            0x6a => return Err("OP_RETURN"),
            0x6b => {
                let v = pop(stack)?;
                let note = format!("Moved {} to the alternate stack", short(&v));
                f.alt.push(v);
                note
            }
            0x6c => {
                let v = f.alt.pop().ok_or("INVALID_ALTSTACK_OPERATION")?;
                let note = format!("Brought {} back from the alternate stack", short(&v));
                stack.push(v);
                note
            }
            0x6d => {
                need(stack, 2)?;
                stack.truncate(stack.len() - 2);
                "Removed the top two items".into()
            }
            0x6e | 0x6f => {
                let n = op as usize - 0x6c;
                need(stack, n)?;
                stack.extend_from_within(stack.len() - n..);
                format!("Copied the top {n} items")
            }
            0x70 => {
                need(stack, 4)?;
                stack.extend_from_within(stack.len() - 4..stack.len() - 2);
                "Copied the third and fourth items to the top".into()
            }
            0x71 => {
                need(stack, 6)?;
                let at = stack.len() - 6;
                stack[at..].rotate_left(2);
                "Moved the fifth and sixth items to the top".into()
            }
            0x72 => {
                need(stack, 4)?;
                let at = stack.len() - 4;
                stack[at..].rotate_left(2);
                "Swapped the top two pairs".into()
            }
            0x73 => {
                let v = top(stack, 1)?.clone();
                if truthy(&v) {
                    stack.push(v);
                    "The top item is true, so it was copied".into()
                } else {
                    "The top item is false, so nothing was copied".into()
                }
            }
            0x74 => {
                let n = stack.len();
                stack.push(number(n as i64));
                format!("Pushed the number of items, {n}")
            }
            0x75 => format!("Removed {}", short(&pop(stack)?)),
            0x76 => {
                let v = top(stack, 1)?.clone();
                let note = format!("Copied {}", short(&v));
                stack.push(v);
                note
            }
            0x77 => {
                need(stack, 2)?;
                let v = stack.remove(stack.len() - 2);
                format!("Removed the second item, {}", short(&v))
            }
            0x78 => {
                let v = top(stack, 2)?.clone();
                let note = format!("Copied {} from second place", short(&v));
                stack.push(v);
                note
            }
            0x79 | 0x7a => {
                need(stack, 2)?;
                let n = num(&pop(stack)?)?;
                if n < 0 || n >= stack.len() as i64 {
                    return Err("INVALID_STACK_OPERATION");
                }
                let at = stack.len() - 1 - n as usize;
                let (v, verb) = if op == 0x7a { (stack.remove(at), "Moved") } else { (stack[at].clone(), "Copied") };
                let note = format!("{verb} {} from {n} below the top", short(&v));
                stack.push(v);
                note
            }
            0x7b => {
                need(stack, 3)?;
                let at = stack.len() - 3;
                stack[at..].rotate_left(1);
                "Moved the third item to the top".into()
            }
            0x7c => {
                need(stack, 2)?;
                let n = stack.len();
                stack.swap(n - 1, n - 2);
                "Swapped the top two items".into()
            }
            0x7d => {
                need(stack, 2)?;
                let v = top(stack, 1)?.clone();
                stack.insert(stack.len() - 2, v);
                "Copied the top item below the second".into()
            }
            0x82 => {
                let n = top(stack, 1)?.len();
                stack.push(number(n as i64));
                format!("The top item is {n} bytes long")
            }
            0x87 | 0x88 => {
                need(stack, 2)?;
                let (b, a) = (pop(stack)?, pop(stack)?);
                let equal = a == b;
                let difference = format!("{} and {} differ", short(&a), short(&b));
                if op == 0x87 {
                    stack.push(boolean(equal));
                    if equal {
                        format!("Both items are {}", short(&a))
                    } else {
                        difference
                    }
                } else if equal {
                    "The hashes or values are equal, so both were removed".into()
                } else {
                    // Both stay on view beside the failure.
                    stack.push(a);
                    stack.push(b);
                    return Err("EQUALVERIFY");
                }
            }
            0x8b | 0x8c | 0x8f..=0x92 => {
                let n = num(top(stack, 1)?)?;
                let (r, what) = match op {
                    0x8b => (n + 1, format!("{n} + 1")),
                    0x8c => (n - 1, format!("{n} - 1")),
                    0x8f => (-n, format!("the negation of {n}")),
                    0x90 => (n.abs(), format!("the size of {n}")),
                    0x91 => ((n == 0) as i64, format!("NOT {n}")),
                    _ => ((n != 0) as i64, format!("whether {n} is not zero")),
                };
                pop(stack)?;
                stack.push(number(r));
                format!("Worked out {what}: {r}")
            }
            0x93 | 0x94 | 0x9a..=0x9c | 0x9d..=0xa4 => {
                need(stack, 2)?;
                let (a, b) = (num(top(stack, 2)?)?, num(top(stack, 1)?)?);
                let (r, sign) = match op {
                    0x93 => (a + b, "+"),
                    0x94 => (a - b, "-"),
                    0x9a => ((a != 0 && b != 0) as i64, "and"),
                    0x9b => ((a != 0 || b != 0) as i64, "or"),
                    0x9c | 0x9d => ((a == b) as i64, "=="),
                    0x9e => ((a != b) as i64, "!="),
                    0x9f => ((a < b) as i64, "<"),
                    0xa0 => ((a > b) as i64, ">"),
                    0xa1 => ((a <= b) as i64, "<="),
                    0xa2 => ((a >= b) as i64, ">="),
                    0xa3 => (a.min(b), "min"),
                    _ => (a.max(b), "max"),
                };
                stack.truncate(stack.len() - 2);
                if op != 0x9d {
                    stack.push(number(r));
                } else if r == 0 {
                    stack.push(number(r));
                    return Err("NUMEQUALVERIFY");
                }
                format!("{a} {sign} {b} gives {r}")
            }
            0xa5 => {
                need(stack, 3)?;
                let (x, low, high) = (num(top(stack, 3)?)?, num(top(stack, 2)?)?, num(top(stack, 1)?)?);
                let within = low <= x && x < high;
                stack.truncate(stack.len() - 3);
                stack.push(boolean(within));
                format!("{x} is {}within {low} up to {high}", if within { "" } else { "not " })
            }
            0xa6..=0xaa => {
                let v = pop(stack)?;
                let h: Item = match op {
                    0xa6 => ripemd160::Hash::hash(&v).to_byte_array().into(),
                    0xa7 => sha1::Hash::hash(&v).to_byte_array().into(),
                    0xa8 => sha256::Hash::hash(&v).to_byte_array().into(),
                    0xa9 => hash160::Hash::hash(&v).to_byte_array().into(),
                    _ => sha256d::Hash::hash(&v).to_byte_array().into(),
                };
                let note = format!("Hashed {} to {}", short(&v), short(&h));
                stack.push(h);
                note
            }
            0xab => {
                f.code_from = next;
                tap.separator = position;
                "Signatures from here on only cover the script after this point".into()
            }
            0xac | 0xad => {
                need(stack, 2)?;
                let (sig, key) = (top(stack, 2)?.clone(), top(stack, 1)?.clone());
                let valid = self.check_sig(f, tap, &sig, &key)?;
                stack.truncate(stack.len() - 2);
                if op == 0xac {
                    stack.push(boolean(valid));
                } else if !valid {
                    stack.push(boolean(valid));
                    return Err("CHECKSIGVERIFY");
                }
                signature_note(&sig, &key, valid)
            }
            0xba if f.version == Version::Tapscript => {
                need(stack, 3)?;
                let (sig, key) = (top(stack, 3)?.clone(), top(stack, 1)?.clone());
                let n = num(top(stack, 2)?)?;
                let valid = self.check_sig(f, tap, &sig, &key)?;
                stack.truncate(stack.len() - 3);
                let sum = n + valid as i64;
                stack.push(number(sum));
                format!("{}; the count is now {sum}", signature_note(&sig, &key, valid))
            }
            0xae | 0xaf => self.multisig(f, stack, op == 0xaf)?,
            _ => return Err("BAD_OPCODE"),
        };
        Ok(note)
    }

    fn multisig(&mut self, f: &mut Frame, stack: &mut Vec<Item>, verify: bool) -> Verdict<String> {
        if f.version == Version::Tapscript {
            return Err("TAPSCRIPT_CHECKMULTISIG");
        }
        let minimal = self.has(MINIMALDATA);
        let keys = read_number(top(stack, 1)?, minimal, 4)?;
        if !(0..=20).contains(&keys) {
            return Err("PUBKEY_COUNT");
        }
        let keys = keys as usize;
        f.ops += keys;
        if f.ops > MAX_OPS {
            return Err("OP_COUNT");
        }
        need(stack, keys + 2)?;
        let sigs = read_number(top(stack, keys + 2)?, minimal, 4)?;
        if sigs < 0 || sigs as usize > keys {
            return Err("SIG_COUNT");
        }
        let sigs = sigs as usize;
        let used = keys + sigs + 2;
        need(stack, used)?;

        let mut code = f.script[f.code_from..].to_vec();
        if f.version == Version::Base {
            for k in 0..sigs {
                code = self.without_signature(&code, top(stack, keys + 3 + k)?)?;
            }
        }

        let (mut sig, mut key, mut sigs_left, mut keys_left, mut valid) = (keys + 3, 2, sigs, keys, true);
        while valid && sigs_left > 0 {
            let (s, k) = (top(stack, sig)?, top(stack, key)?);
            check_signature_encoding(s, self.flags)?;
            check_pubkey_encoding(k, self.flags, f.version)?;
            if self.check_ecdsa(s, k, &code, f.version) {
                sig += 1;
                sigs_left -= 1;
            }
            key += 1;
            keys_left -= 1;
            valid = sigs_left <= keys_left;
        }

        // The count of keys and the keys lie on top, the signatures below them.
        if !valid && self.has(NULLFAIL) && stack[stack.len() - used..][..sigs].iter().any(|s| !s.is_empty()) {
            return Err("NULLFAIL");
        }
        stack.truncate(stack.len() - used);
        // The famous off-by-one: one more item is taken than is used.
        let dummy = top(stack, 1)?;
        if self.has(NULLDUMMY) && !dummy.is_empty() {
            return Err("SIG_NULLDUMMY");
        }
        pop(stack)?;
        if !verify {
            stack.push(boolean(valid));
        } else if !valid {
            stack.push(boolean(valid));
            return Err("CHECKMULTISIGVERIFY");
        }
        Ok(if valid {
            format!("The {sigs} signatures match {sigs} of the {keys} keys, in order")
        } else {
            format!("The {sigs} signatures do not match the {keys} keys in order")
        })
    }

    /// Legacy signatures cannot sign themselves, so they are cut out of the signed script.
    fn without_signature(&self, code: &[u8], sig: &[u8]) -> Verdict<Item> {
        let mut push = Vec::new();
        push_data(&mut push, sig);
        let (code, found) = find_and_delete(code, &push);
        if found > 0 && self.has(CONST_SCRIPTCODE) {
            return Err("SIG_FINDANDDELETE");
        }
        Ok(code)
    }

    fn check_ecdsa(&self, sig: &[u8], key: &[u8], code: &[u8], version: Version) -> bool {
        let Ok(key) = PublicKey::from_slice(key) else { return false };
        let Some((&hash_type, der)) = sig.split_last() else { return false };
        let Ok(mut sig) = ecdsa::Signature::from_der_lax(der) else { return false };
        sig.normalize_s();
        let hash = if version == Version::V0 {
            segwit_sighash(
                self.tx,
                self.index,
                code,
                self.spent.get(self.index).map_or(0, |o| o.value.to_sat()),
                hash_type as u32,
            )
        } else {
            legacy_sighash(self.tx, self.index, code, hash_type as u32)
        };
        self.secp.verify_ecdsa(&Message::from_digest(hash), &sig, &key).is_ok()
    }

    fn check_schnorr(&self, sig: &[u8], key: &[u8], tap: &Tap) -> Verdict {
        let (sig, hash_type) = match sig.len() {
            64 => (sig, 0),
            65 if sig[64] != 0 => (&sig[..64], sig[64]),
            65 => return Err("SCHNORR_SIG_HASHTYPE"),
            _ => return Err("SCHNORR_SIG_SIZE"),
        };
        let hash_type = TapSighashType::from_consensus_u8(hash_type).map_err(|_| "SCHNORR_SIG_HASHTYPE")?;
        let annex = tap.annex.as_deref().and_then(|a| Annex::new(a).ok());
        let leaf = tap.leaf.map(|leaf| (leaf, tap.separator));
        let hash = SighashCache::new(self.tx)
            .taproot_signature_hash(self.index, &Prevouts::All(self.spent), annex, leaf, hash_type)
            .map_err(|_| "SCHNORR_SIG_HASHTYPE")?;
        let key = XOnlyPublicKey::from_slice(key).map_err(|_| "SCHNORR_SIG")?;
        let sig = schnorr::Signature::from_slice(sig).map_err(|_| "SCHNORR_SIG")?;
        let message = Message::from_digest(hash.to_byte_array());
        self.secp.verify_schnorr(&sig, &message, &key).map_err(|_| "SCHNORR_SIG")
    }

    fn check_sig(&mut self, f: &Frame, tap: &mut Tap, sig: &[u8], key: &[u8]) -> Verdict<bool> {
        if f.version == Version::Tapscript {
            let present = !sig.is_empty();
            if present {
                tap.weight -= 50;
                if tap.weight < 0 {
                    return Err("TAPSCRIPT_VALIDATION_WEIGHT");
                }
            }
            match key.len() {
                0 => return Err("TAPSCRIPT_EMPTY_PUBKEY"),
                32 if present => self.check_schnorr(sig, key, tap)?,
                32 => {}
                _ if self.has(DISCOURAGE_PUBKEYTYPE) => return Err("DISCOURAGE_UPGRADABLE_PUBKEYTYPE"),
                _ => {}
            }
            return Ok(present);
        }
        let mut code = f.script[f.code_from..].to_vec();
        if f.version == Version::Base {
            code = self.without_signature(&code, sig)?;
        }
        check_signature_encoding(sig, self.flags)?;
        check_pubkey_encoding(key, self.flags, f.version)?;
        let valid = self.check_ecdsa(sig, key, &code, f.version);
        if !valid && self.has(NULLFAIL) && !sig.is_empty() {
            return Err("NULLFAIL");
        }
        Ok(valid)
    }

    fn verify(&mut self, script_sig: &[u8], script_pubkey: &[u8], witness: &[Item]) -> Verdict {
        if self.has(SIGPUSHONLY) && !is_push_only(script_sig) {
            return Err("SIG_PUSHONLY");
        }
        let mut tap = Tap::default();
        let mut stack = Vec::new();
        self.eval("scriptSig", script_sig, &mut stack, Version::Base, &mut tap)?;
        let copy = if self.has(P2SH) { stack.clone() } else { Vec::new() };
        self.eval("scriptPubKey", script_pubkey, &mut stack, Version::Base, &mut tap)?;
        let succeeded = |stack: &[Item]| match stack.last() {
            Some(v) if truthy(v) => Ok(()),
            _ => Err("EVAL_FALSE"),
        };
        succeeded(&stack)?;

        let mut had_witness = false;
        // What must be alone on the stack at the end.
        let mut remaining = stack.len();
        if self.has(WITNESS) {
            if let Some((version, program)) = witness_program(script_pubkey) {
                had_witness = true;
                if !script_sig.is_empty() {
                    return Err("WITNESS_MALLEATED");
                }
                self.program(witness, version, program, false, script_pubkey)?;
                remaining = 1;
            }
        }
        if self.has(P2SH) && is_p2sh(script_pubkey) {
            if !is_push_only(script_sig) {
                return Err("SIG_PUSHONLY");
            }
            stack = copy;
            let redeem = pop(&mut stack)?;
            self.eval("redeemScript", &redeem, &mut stack, Version::Base, &mut tap)?;
            succeeded(&stack)?;
            remaining = stack.len();
            if self.has(WITNESS) {
                if let Some((version, program)) = witness_program(&redeem) {
                    had_witness = true;
                    let mut only = Vec::new();
                    push_data(&mut only, &redeem);
                    if script_sig != only {
                        return Err("WITNESS_MALLEATED_P2SH");
                    }
                    self.program(witness, version, program, true, &redeem)?;
                    remaining = 1;
                }
            }
        }
        if self.has(CLEANSTACK) && remaining != 1 {
            return Err("CLEANSTACK");
        }
        if self.has(WITNESS) && !had_witness && !witness.is_empty() {
            return Err("WITNESS_UNEXPECTED");
        }
        Ok(())
    }

    fn program(&mut self, witness: &[Item], version: u8, program: &[u8], wrapped: bool, script: &[u8]) -> Verdict {
        let mut stack = witness.to_vec();
        let mut tap = Tap::default();
        if version == 0 {
            let exec = match program.len() {
                32 => {
                    let exec = stack.pop().ok_or("WITNESS_PROGRAM_WITNESS_EMPTY")?;
                    if sha256::Hash::hash(&exec).as_byte_array() != program {
                        return Err("WITNESS_PROGRAM_MISMATCH");
                    }
                    exec
                }
                20 => {
                    if stack.len() != 2 {
                        return Err("WITNESS_PROGRAM_MISMATCH");
                    }
                    // Pay to public key hash, implied by the 20 bytes.
                    let mut exec = vec![0x76, 0xa9, 20];
                    exec.extend(program);
                    exec.extend([0x88, 0xac]);
                    exec
                }
                _ => return Err("WITNESS_PROGRAM_WRONG_LENGTH"),
            };
            return self.witness_script("witnessScript", &exec, stack, Version::V0, &mut tap);
        }
        if version == 1 && program.len() == 32 && !wrapped {
            if !self.has(TAPROOT) {
                return Ok(());
            }
            if stack.is_empty() {
                return Err("WITNESS_PROGRAM_WITNESS_EMPTY");
            }
            if stack.len() >= 2 && stack.last().is_some_and(|a| a.first() == Some(&0x50)) {
                tap.annex = stack.pop();
            }
            if stack.len() == 1 {
                return self.key_path(&stack[0], script, program, &tap);
            }
            let control = pop(&mut stack)?;
            let exec = pop(&mut stack)?;
            if !(33..=4129).contains(&control.len()) || (control.len() - 33) % 32 != 0 {
                return Err("TAPROOT_WRONG_CONTROL_SIZE");
            }
            let leaf_version = control[0] & 0xfe;
            if !commits(self.secp, &control, program, &exec) {
                return Err("WITNESS_PROGRAM_MISMATCH");
            }
            if leaf_version == 0xc0 {
                tap.leaf = Some(TapLeafHash::from_script(Script::from_bytes(&exec), LeafVersion::TapScript));
                let size: usize = witness.iter().map(|w| VarInt(w.len() as u64).size() + w.len()).sum();
                tap.weight = (VarInt(witness.len() as u64).size() + size + 50) as i64;
                return self.witness_script("tapscript", &exec, stack, Version::Tapscript, &mut tap);
            }
            if self.has(DISCOURAGE_TAPROOT_VERSION) {
                return Err("DISCOURAGE_UPGRADABLE_TAPROOT_VERSION");
            }
            return Ok(());
        }
        // Pay to anchor.
        if !wrapped && version == 1 && program == [0x4e, 0x73] {
            return Ok(());
        }
        if self.has(DISCOURAGE_WITNESS_PROGRAM) {
            return Err("DISCOURAGE_UPGRADABLE_WITNESS_PROGRAM");
        }
        Ok(())
    }

    fn key_path(&mut self, sig: &[u8], script: &[u8], key: &[u8], tap: &Tap) -> Verdict {
        let stack = vec![sig.to_vec()];
        self.trace.phase("keyPath", script, &stack);
        let outcome = self.check_schnorr(sig, key, tap);
        let step = Step {
            offset: 0,
            op: "SCHNORR_VERIFY".into(),
            data: None,
            executed: true,
            stack: None,
            alt: None,
            note: match outcome {
                Ok(()) => format!("The signature {} is valid for the output key {}", short(sig), short(key)),
                Err(code) => explain(code).into(),
            },
            error: outcome.err().map(explain),
        };
        self.trace.step(step, &stack, &[]);
        outcome
    }

    fn witness_script(
        &mut self,
        phase: &'static str,
        script: &[u8],
        mut stack: Vec<Item>,
        version: Version,
        tap: &mut Tap,
    ) -> Verdict {
        if version == Version::Tapscript {
            let mut pc = 0;
            while pc < script.len() {
                let Ok((op, _, next)) = get_op(script, pc) else {
                    self.trace.phase(phase, script, &stack);
                    return Err("BAD_OPCODE");
                };
                if matches!(op, 80 | 98 | 126..=129 | 131..=134 | 137..=138 | 141..=142 | 149..=153 | 187..=254) {
                    self.trace.phase(phase, script, &stack);
                    let refused = self.has(DISCOURAGE_OP_SUCCESS).then_some("DISCOURAGE_OP_SUCCESS");
                    let step = Step {
                        offset: pc,
                        op: format!("OP_SUCCESS{op}"),
                        data: None,
                        executed: true,
                        stack: None,
                        alt: None,
                        note: "An OP_SUCCESS opcode makes the whole script succeed without running it".into(),
                        error: refused.map(explain),
                    };
                    self.trace.step(step, &stack, &[]);
                    return refused.map_or(Ok(()), Err);
                }
                pc = next;
            }
            if stack.len() > MAX_STACK {
                return Err("STACK_SIZE");
            }
        }
        if stack.iter().any(|e| e.len() > MAX_ELEMENT) {
            return Err("PUSH_SIZE");
        }
        self.eval(phase, script, &mut stack, version, tap)?;
        if stack.len() != 1 {
            return Err("CLEANSTACK");
        }
        if !truthy(&stack[0]) {
            return Err("EVAL_FALSE");
        }
        Ok(())
    }
}

/// Whether the output key is the control block's internal key tweaked by a tree holding `script`.
/// Worked out here because the crate has no name for leaf version 0x50, which Core accepts.
fn commits(secp: &Secp256k1<VerifyOnly>, control: &[u8], program: &[u8], script: &[u8]) -> bool {
    let mut leaf = vec![control[0] & 0xfe];
    leaf.extend(serialize(&VarInt(script.len() as u64)));
    leaf.extend(script);
    let tag = sha256::Hash::hash(b"TapLeaf").to_byte_array();
    let mut node = TapNodeHash::assume_hidden(sha256::Hash::hash(&[&tag[..], &tag[..], &leaf].concat()).to_byte_array());
    for sibling in control[33..].chunks_exact(32) {
        let Ok(sibling) = <[u8; 32]>::try_from(sibling) else { return false };
        node = TapNodeHash::from_node_hashes(node, TapNodeHash::assume_hidden(sibling));
    }
    let (Ok(internal), Ok(output)) = (XOnlyPublicKey::from_slice(&control[1..33]), XOnlyPublicKey::from_slice(program)) else {
        return false;
    };
    let tweak = TapTweakHash::from_key_and_tweak(internal, Some(node)).to_scalar();
    let parity = if control[0] & 1 == 0 { Parity::Even } else { Parity::Odd };
    internal.tweak_add_check(secp, &output, parity, tweak)
}

fn signature_note(sig: &[u8], key: &[u8], valid: bool) -> String {
    if sig.is_empty() {
        return "The signature is empty, which counts as a plain no".into();
    }
    format!("The signature is {} for the public key {}", if valid { "valid" } else { "not valid" }, short(key))
}

fn explain(code: &str) -> &'static str {
    match code {
        "EVAL_FALSE" => "The script ran to the end but did not leave a true value on top",
        "OP_RETURN" => "OP_RETURN was executed, which always fails",
        "SCRIPT_SIZE" => "The script is longer than 10,000 bytes",
        "PUSH_SIZE" => "An item is larger than 520 bytes",
        "OP_COUNT" => "The script has more than 201 operations",
        "STACK_SIZE" => "The stacks hold more than 1000 items",
        "SIG_COUNT" => "The number of signatures is negative or larger than the number of keys",
        "PUBKEY_COUNT" => "The number of public keys is not between 0 and 20",
        "VERIFY" => "OP_VERIFY found a false value",
        "EQUALVERIFY" => "OP_EQUALVERIFY found two different values",
        "CHECKMULTISIGVERIFY" => "The signatures did not check out",
        "CHECKSIGVERIFY" => "The signature did not check out",
        "NUMEQUALVERIFY" => "OP_NUMEQUALVERIFY found two different numbers",
        "BAD_OPCODE" => "The opcode is unknown, reserved or cut short",
        "DISABLED_OPCODE" => "The opcode is disabled",
        "INVALID_STACK_OPERATION" => "There are not enough items on the stack",
        "INVALID_ALTSTACK_OPERATION" => "The alternate stack is empty",
        "UNBALANCED_CONDITIONAL" => "OP_IF, OP_ELSE and OP_ENDIF do not match up",
        "NEGATIVE_LOCKTIME" => "A lock time cannot be negative",
        "UNSATISFIED_LOCKTIME" => "The transaction does not satisfy the time lock yet",
        "SIG_HASHTYPE" => "The signature's hash type byte is not a defined one",
        "SIG_DER" => "The signature is not strictly DER encoded",
        "MINIMALDATA" => "A value is not pushed in its shortest form",
        "SIG_PUSHONLY" => "The scriptSig may only push data",
        "SIG_HIGH_S" => "The signature's S value is in the upper half of its range",
        "SIG_NULLDUMMY" => "The extra item CHECKMULTISIG consumes has to be empty",
        "PUBKEYTYPE" => "The public key has an unknown encoding",
        "CLEANSTACK" => "More or less than one item was left on the stack",
        "MINIMALIF" | "TAPSCRIPT_MINIMALIF" => "OP_IF only accepts an empty item or 01 here",
        "NULLFAIL" => "A signature that does not verify has to be empty",
        "DISCOURAGE_UPGRADABLE_NOPS" => "Nodes do not relay scripts that use opcodes kept for future rules",
        "DISCOURAGE_UPGRADABLE_WITNESS_PROGRAM" => "Nodes do not relay spends of unknown witness versions",
        "DISCOURAGE_UPGRADABLE_TAPROOT_VERSION" => "Nodes do not relay unknown Taproot leaf versions",
        "DISCOURAGE_OP_SUCCESS" => "Nodes do not relay scripts that use OP_SUCCESS opcodes",
        "DISCOURAGE_UPGRADABLE_PUBKEYTYPE" => "Nodes do not relay unknown public key types in tapscript",
        "WITNESS_PROGRAM_WRONG_LENGTH" => "A version 0 witness program has to be 20 or 32 bytes",
        "WITNESS_PROGRAM_WITNESS_EMPTY" => "The output needs a witness and there is none",
        "WITNESS_PROGRAM_MISMATCH" => "What the witness reveals is not what the output committed to",
        "WITNESS_MALLEATED" => "A native witness spend must have an empty scriptSig",
        "WITNESS_MALLEATED_P2SH" => "The scriptSig may only push the redeem script here",
        "WITNESS_UNEXPECTED" => "There is witness data but the output does not use any",
        "WITNESS_PUBKEYTYPE" => "Witness scripts need compressed public keys",
        "SCHNORR_SIG_SIZE" => "A Schnorr signature is 64 or 65 bytes",
        "SCHNORR_SIG_HASHTYPE" => "The signature's hash type is not allowed here",
        "SCHNORR_SIG" => "The Schnorr signature does not verify",
        "TAPROOT_WRONG_CONTROL_SIZE" => "The control block has the wrong length",
        "TAPSCRIPT_VALIDATION_WEIGHT" => "The witness is too small for this many signature checks",
        "TAPSCRIPT_CHECKMULTISIG" => "CHECKMULTISIG is not available in tapscript; use OP_CHECKSIGADD",
        "TAPSCRIPT_EMPTY_PUBKEY" => "A public key in tapscript cannot be empty",
        "OP_CODESEPARATOR" => "Nodes do not relay legacy scripts that use OP_CODESEPARATOR",
        "SIG_FINDANDDELETE" => "Nodes do not relay scripts that contain their own signature",
        "SCRIPTNUM" => "A number is longer than allowed or not in its shortest form",
        "BADTX" => "The transaction itself is invalid, whatever its scripts say",
        _ => "The script failed",
    }
}

/// For judging a challenge: why a block would refuse to let the first input spend `spent`, and if it
/// would not, why nodes would not pass the transaction on. Nothing is recorded.
pub(crate) fn check(tx: &Transaction, spent: &TxOut) -> (Option<&'static str>, Option<&'static str>) {
    let (secp, spent) = (Secp256k1::verification_only(), std::slice::from_ref(spent));
    let input = &tx.input[0];
    let verify = |flags| {
        let mut m = Machine { flags, tx, index: 0, spent, secp: &secp, trace: Trace::new(false) };
        let witness = input.witness.to_vec();
        m.verify(input.script_sig.as_bytes(), spent[0].script_pubkey.as_bytes(), &witness).err().map(explain)
    };
    match verify(CONSENSUS) {
        Some(refused) => (Some(refused), None),
        None => (None, verify(POLICY)),
    }
}

/// The bytes of a script written as the Script panel takes it.
pub(crate) fn assemble(text: &str) -> Result<Vec<u8>> {
    parse(text)
}

/// The items a script of pushes only leaves behind, or `None` if it does anything else.
pub(crate) fn pushes(script: &[u8]) -> Option<Vec<Vec<u8>>> {
    let (mut pc, mut items) = (0, Vec::new());
    while pc < script.len() {
        let (op, data, next) = get_op(script, pc).ok()?;
        items.push(match op {
            0..=78 => data.to_vec(),
            0x4f | 0x51..=0x60 => number(op as i64 - 0x50),
            _ => return None,
        });
        pc = next;
    }
    Some(items)
}

/// The data a locking script carries, wherever in it.
pub(crate) fn data(script: &[u8]) -> Vec<&[u8]> {
    let (mut pc, mut items) = (0, Vec::new());
    while let Ok((op, data, next)) = get_op(script, pc) {
        if op <= 78 {
            items.push(data);
        }
        pc = next;
    }
    items
}

/// A script as the Script panel shows it.
pub(crate) fn assembly(script: &[u8]) -> String {
    asm(script)
}

/// Core's `CheckTransaction`: what a transaction must satisfy before any script runs.
fn well_formed(tx: &Transaction) -> bool {
    const MAX_MONEY: u64 = 21_000_000 * 100_000_000;
    let mut total = 0u64;
    let money = tx.output.iter().all(|o| {
        total = total.saturating_add(o.value.to_sat());
        o.value.to_sat() <= MAX_MONEY && total <= MAX_MONEY
    });
    let mut spent: Vec<&OutPoint> = tx.input.iter().map(|i| &i.previous_output).collect();
    spent.sort();
    let unique = spent.windows(2).all(|w| w[0] != w[1]);
    let coinbase = tx.input.len() == 1 && tx.input[0].previous_output.is_null();
    let sources = if coinbase { (2..=100).contains(&tx.input[0].script_sig.len()) } else { spent.iter().all(|p| !p.is_null()) };
    !tx.input.is_empty() && !tx.output.is_empty() && tx.base_size() * 4 <= MAX_INPUT && money && unique && sources
}

/// The crediting and spending pair that Core's script tests sign against.
fn test_transaction(script_sig: Vec<u8>, witness: &[Item], spent: &TxOut) -> Transaction {
    let tx = |previous_output, script_sig, witness, output| Transaction {
        version: transaction::Version::ONE,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn { previous_output, script_sig, sequence: Sequence::MAX, witness }],
        output: vec![output],
    };
    let zeros = ScriptBuf::from_bytes(vec![0, 0]);
    let credit = tx(OutPoint::null(), zeros, Witness::new(), spent.clone());
    let output = TxOut { value: spent.value, script_pubkey: ScriptBuf::new() };
    let from = OutPoint { txid: credit.compute_txid(), vout: 0 };
    tx(from, ScriptBuf::from_bytes(script_sig), Witness::from_slice(witness), output)
}

fn flags(names: &[String]) -> Result<u32> {
    names.iter().try_fold(0, |all, n| match FLAG_NAMES.iter().position(|f| f == n) {
        Some(bit) => Ok(all | (1 << bit)),
        None => Err(bad(format!("There is no verification flag called `{n}`"))),
    })
}

/// Verifies one input, of a given transaction or of the pair Core's tests build around two scripts.
/// Without `flags` the rules are those of a block, and `policy` says what a node would not relay.
/// `truncated` means some stacks or steps were left out; the verdict never is.
pub fn run(p: Run) -> Result<Value> {
    let given = p.flags.as_deref().map(flags).transpose()?;
    let (tx, index, spent) = match &p.tx {
        Some(raw) => {
            if p.script_sig.is_some() || p.script_pubkey.is_some() {
                return Err(bad("Give either a transaction or scripts, not both"));
            }
            if raw.len() > 2 * MAX_INPUT {
                return Err(bad("The transaction is larger than a block"));
            }
            let bytes = unhex(raw.trim()).ok_or_else(|| bad("The transaction is not hex"))?;
            let tx: Transaction = deserialize(&bytes).map_err(|e| bad(format!("Not a transaction: {e}")))?;
            let spent = p
                .prevouts
                .iter()
                .map(|o| Ok(TxOut { value: Amount::from_sat(o.value), script_pubkey: ScriptBuf::from_bytes(parse(&o.script)?) }))
                .collect::<Result<Vec<_>>>()?;
            (tx, p.input, spent)
        }
        None => {
            let script_pubkey = p.script_pubkey.as_deref().ok_or_else(|| bad("Give a tx or a scriptPubKey"))?;
            let script_sig = parse(p.script_sig.as_deref().unwrap_or(""))?;
            let mut total = 0;
            let witness = p
                .witness
                .iter()
                .map(|w| {
                    total += w.len() / 2 + 1;
                    let item = (total <= MAX_INPUT).then(|| unhex(w)).flatten();
                    item.ok_or_else(|| bad("The witness items have to be hex, no larger than a block"))
                })
                .collect::<Result<Vec<_>>>()?;
            let output = TxOut { value: Amount::from_sat(p.value), script_pubkey: ScriptBuf::from_bytes(parse(script_pubkey)?) };
            (test_transaction(script_sig, &witness, &output), 0, vec![output])
        }
    };

    let secp = Secp256k1::verification_only();
    let mut machine = Machine { flags: 0, tx: &tx, index, spent: &spent, secp: &secp, trace: Trace::new(true) };
    // Coinbase transactions and the like are refused before any script.
    let checked = p.tx.is_none() || well_formed(&tx);
    let mut policy = None;
    let outcome = if !checked {
        Err("BADTX")
    } else {
        let input = tx.input.get(index).ok_or_else(|| bad("The transaction has no such input"))?;
        let own = spent.get(index).ok_or_else(|| bad("The prevouts are listed in input order; this input's is missing"))?;
        let script_pubkey = own.script_pubkey.as_bytes();
        let taproot = witness_program(script_pubkey).is_some_and(|(v, program)| v == 1 && program.len() == 32);
        if taproot && spent.len() != tx.input.len() {
            return Err(bad("Taproot signatures cover every input, so all prevouts are needed"));
        }
        let witness = input.witness.to_vec();
        machine.flags = given.unwrap_or(CONSENSUS);
        let outcome = machine.verify(input.script_sig.as_bytes(), script_pubkey, &witness);
        if outcome.is_ok() && given.is_none() {
            let trace = Trace::new(false);
            let mut relay = Machine { flags: POLICY, tx: &tx, index, spent: &spent, secp: &secp, trace };
            policy = relay.verify(input.script_sig.as_bytes(), script_pubkey, &witness).err();
        }
        outcome
    };

    let error = |code: &str| json!({ "code": code, "message": explain(code) });
    Ok(json!({
        "ok": outcome.is_ok(),
        "error": outcome.err().map(error),
        "policy": policy.map(error),
        "truncated": machine.trace.truncated,
        "phases": machine.trace.phases,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Core's random transactions and scripts, which the integration tests cannot reach.
    #[test]
    fn legacy_sighash_matches_core() {
        let cases: Vec<Vec<Value>> = serde_json::from_str(include_str!("../tests/data/bitcoin/sighash.json")).expect("json");
        let mut count = 0;
        for c in cases.iter().filter(|c| c.len() == 5) {
            let text = |i: usize| c[i].as_str().expect("string");
            let tx: Transaction = deserialize(&unhex(text(0)).expect("hex")).expect("transaction");
            let hash_type = c[3].as_i64().expect("hash type") as u32;
            let index = c[2].as_u64().expect("index") as usize;
            let mut hash = legacy_sighash(&tx, index, &unhex(text(1)).expect("hex"), hash_type);
            hash.reverse();
            assert_eq!(hex(&hash), text(4), "case {count}");
            count += 1;
        }
        assert_eq!(count, 500);
    }
}
