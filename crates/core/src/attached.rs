//! A node the app did not start may hold other people's money, so nothing is sent to it or signed by it
//! without the user's word. The app's own nodes are never asked about.

use crate::{rpc, Result, Studio, StudioError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

/// Methods that sign with the node's keys or hand it something to send. By prefix, so that variants are
/// caught: `eth_sign` covers `eth_signTransaction` and `eth_signTypedData_v4`, `eth_send` covers raw,
/// synchronous and unsigned sends and bundles, `wallet_` covers batched calls.
const SENDING: [&str; 6] = ["eth_send", "eth_sign", "eth_resend", "personal_", "wallet_", "mev_send"];

/// What Cast 1.10 and 1.11 can do without sending or signing for a chain, aliases included. Anything else is asked
/// about, so that a command of a later release is not let through unseen. (`wallet sign` uses a key the
/// user names and never the node.)
const CAST_READS: &str =
    "4byte 4 4b 4byte-calldata 4c 4bc 4byte-event 4e 4be topic0-event t0e abi-encode ae abi-encode-event aee \
access-list ac acl address-zero --address-zero az admin adm age a artifact ar b2e-payload b2e bal block-access-list balance b \
base-fee ba fee basefee bind bi block bl block-number bn call c calldata cd chain chain-id ci cid channel-id classify client cl \
code co codehash codesize cs completions com compute-address ca concat-hex --concat-hex ch constructor-args cra create2 c2 \
creation-code cc da-estimate decode-abi abi-decode --abi-decode ad decode-calldata calldata-decode --calldata-decode cdd \
decode-error error-decode --error-decode erd decode-event event-decode --event-decode ed decode-string string-decode \
--string-decode sd decode-transaction dt decode-tx disassemble da estimate e events ev find-block f format-bytes32-string \
--format-bytes32-string format-units --format-units fun from-bin --from-bin from-binx fb from-fixed-point --from-fix ff from-rlp \
--from-rlp from-utf8 --from-ascii --from-utf8 from-ascii fu fa from-wei --from-wei fw gas-price g hash-message --hash-message hm \
hash-zero --hash-zero hz help implementation impl index in index-erc7201 index7201 in7201 interface i keccak k keccak256 \
key-authorization key-auth logs l lookup-address la max-int --max-int maxi max-uint --max-uint maxu min-int --min-int mini \
namehash na nh nonce n pad pd parse-bytes32-address --parse-bytes32-address parse-bytes32-string --parse-bytes32-string \
parse-units --parse-units pun pretty-calldata pc proof pr receipt re recover-authority decode-auth resolve-name rn run r \
selectors sel shl shr sig si sig-event se source et src storage st storage-root sr to-ascii --to-ascii tas 2as to-base --to-base \
--to-radix to-radix tr 2r to-bytes-memory tbm to-bytes32 --to-bytes32 tb 2b to-check-sum-address --to-checksum-address \
--to-checksum to-checksum ta 2a to-dec --to-dec td 2d to-fixed-point --to-fix tf 2f to-hex --to-hex th 2h to-hexdata \
--to-hexdata thd 2hd to-int256 --to-int256 ti 2i to-rlp --to-rlp to-uint256 --to-uint256 tu 2u to-unit --to-unit tun 2un to-utf8 \
--to-utf8 tu8 2u8 to-wei --to-wei tw 2w trace tx t tx-pool tp upload-signature ups -h --help -V --version";

/// The commands that have commands of their own: their names, and what below them only reads.
const CAST_GROUPS: [(&str, &str); 11] = [
    ("erc20-token erc20", "balance b allowance al name n symbol s decimals d total-supply ts help"),
    (
        "erc4626 vault",
        "info position check asset total-assets convert-to-shares convert-to-assets max-deposit preview-deposit max-mint \
         preview-mint max-withdraw preview-withdraw max-redeem preview-redeem help",
    ),
    (
        "keychain kc",
        "list ls show check info inspect doctor is-witness-burned is-admin verify verify-admin rl remaining-limit help",
    ),
    ("safe", "list-delegates simulate help"),
    ("tempo", "help"),
    ("tip20-token tip20", "logo-check mine m has-role help"),
    ("tip403", "info check help"),
    ("receive-policy", "get validate help"),
    ("storage-credits sc", "balance mode budget help"),
    ("virtual-address vaddr", "resolve r watch w help"),
    (
        "wallet w",
        "new n new-mnemonic nm vanity va address a addr derive d sign s verify v import i list ls private-key pk public-key \
         pubkey decrypt-keystore dk change-password cp remove rm touch-id help",
    ),
];

fn listed(list: &str, word: &str) -> bool {
    list.split_whitespace().any(|w| w == word)
}

/// The next argument that is not one of the options every command takes.
fn next_word<'a>(args: &mut impl Iterator<Item = &'a String>) -> Option<&'a str> {
    while let Some(a) = args.next() {
        match a.as_str() {
            "--color" | "-j" | "--threads" | "--jobs" | "--profile" => drop(args.next()),
            "-q" | "--quiet" | "--json" | "--md" => {}
            a if a.starts_with("-v") || a.starts_with("-j") => {}
            a if ["--color=", "--threads=", "--jobs=", "--profile="].iter().any(|f| a.starts_with(f)) => {}
            a => return Some(a),
        }
    }
    None
}

/// What a run of `tool` would send or sign, by name, if anything.
fn sending_command(tool: &str, args: &[String]) -> Option<String> {
    if tool == "forge" {
        let sends = args.iter().any(|a| a.starts_with("--broadcast") || a.starts_with("--resume"));
        return sends.then(|| format!("forge {}", next_word(&mut args.iter()).unwrap_or_default()));
    }
    if tool != "cast" {
        return None;
    }
    let mut rest = args.iter();
    let command = next_word(&mut rest)?;
    if matches!(command, "rpc" | "rp") {
        return rest.find(|a| sends(a)).map(|method| format!("cast rpc {method}"));
    }
    if let Some((_, reads)) = CAST_GROUPS.iter().find(|(names, _)| listed(names, command)) {
        let sub = next_word(&mut rest)?;
        return (!listed(reads, sub) && !matches!(sub, "-h" | "--help")).then(|| format!("cast {command} {sub}"));
    }
    (!listed(CAST_READS, command)).then(|| format!("cast {command}"))
}

pub(crate) fn sends(method: &str) -> bool {
    SENDING.iter().any(|p| method.starts_with(p))
}

/// Where Cast or Forge is told to go: `None` if the arguments do not say.
fn endpoint(tool: &str, args: &[String]) -> Option<String> {
    // Forge has `-f` for its fork URL and also takes `-r`; Cast's `-f` is the sender.
    let short: &[char] = if tool == "forge" { &['f', 'r'] } else { &['r'] };
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == "--flashbots" {
            return Some("https://relay.flashbots.net".into());
        }
        let long = ["--rpc-url", "--fork-url"].iter().find_map(|f| a.strip_prefix(f));
        let value = match long {
            Some(v) => v,
            // The short form, which may follow other short flags in one argument.
            None => match a.strip_prefix('-').and_then(|s| s.split_once(short)) {
                Some((flags, v)) if flags.bytes().all(|b| b.is_ascii_alphabetic()) => v,
                _ => continue,
            },
        };
        match value.strip_prefix('=').unwrap_or(value) {
            "" => return it.next().cloned(),
            v => return Some(v.into()),
        }
    }
    None
}

/// Of a URL only the host: paths, queries and user names are where providers put keys.
fn host(url: &str) -> String {
    let after = url.split_once("://").map_or(url, |(_, a)| a);
    let authority = after.split(['/', '?', '#']).next().unwrap_or_default();
    authority.rsplit('@').next().unwrap_or_default().to_string()
}

/// What an endpoint says it is.
#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Chain {
    chain_id: Option<u64>,
    /// Empty if it does not say.
    client: String,
    host: String,
    /// Anvil, Hardhat or Ganache. By the client and never by the chain id: a fork of a public chain has
    /// its id and is harmless, and a chain with real money may have any.
    test: bool,
}

fn ask(url: &str, method: &str) -> Option<String> {
    rpc::request(url, method, Value::Null, Duration::from_secs(8)).ok()?.as_str().map(String::from)
}

fn chain_id(hex: &str) -> Option<u64> {
    u64::from_str_radix(hex.strip_prefix("0x")?, 16).ok()
}

pub(crate) fn describe(url: &str) -> Chain {
    let chain_id = ask(url, "eth_chainId").as_deref().and_then(chain_id);
    let client: String = ask(url, "web3_clientVersion").unwrap_or_default().chars().take(100).collect();
    let name = client.to_ascii_lowercase();
    let test = ["anvil/", "hardhatnetwork/", "ganache/"].iter().any(|c| name.starts_with(c));
    Chain { chain_id, client, host: host(url), test }
}

/// One attachment to a node the app did not start.
#[derive(Serialize, Clone)]
pub(crate) struct Attached {
    /// A confirmation names it, so that it cannot reach a node attached later.
    id: u64,
    #[serde(flatten)]
    chain: Chain,
    /// The user does not want to be asked again. Only a test node can be given this.
    #[serde(skip)]
    allowed: bool,
}

impl Attached {
    pub(crate) fn new(url: &str) -> Self {
        Self { id: Self::next(), chain: describe(url), allowed: false }
    }

    fn next() -> u64 {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        NEXT.fetch_add(1, Ordering::Relaxed)
    }
}

/// The user's answer, sent along with the request it was given for. It holds for that request only,
/// unless `remember` asks for more. Only the app's own page can set it: views have other methods.
#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Consent {
    confirmed: Option<u64>,
    remember: bool,
}

impl Studio {
    /// The main node's URL, once a request that sends or signs may go out. `elsewhere` is where it goes, if
    /// that is not the node: a command can name another endpoint.
    /// Who answers is asked anew each time: if another node has taken the place of the one that was attached,
    /// this is a new attachment, and no earlier answer holds for it.
    pub(crate) fn may_send(&self, elsewhere: Option<&str>, consent: &Consent, what: Value) -> Result<Option<String>> {
        let known = {
            let node = self.anvil.lock().unwrap();
            node.attached.clone().zip(node.url())
        };
        let Some((before, url)) = known else { return Ok(self.anvil.lock().unwrap().url()) };
        // An error, and nothing sent, if it does not answer at all.
        let mut now = describe(&url);
        now.chain_id = rpc::request(&url, "eth_chainId", Value::Null, Duration::from_secs(8))?.as_str().and_then(chain_id);
        // One address may lead to several nodes of a provider, which name different clients or none. That is no
        // other node. Another chain is, and so is a node with real money where a test node was.
        let replaced = now.chain_id != before.chain.chain_id || (before.chain.test && !now.test && !now.client.is_empty());
        let attached = {
            let mut node = self.anvil.lock().unwrap();
            // Left, or attached anew, while it was asked.
            let Some(a) = node.attached.as_mut() else { return Err(StudioError::NoNode) };
            if a.id == before.id && replaced {
                *a = Attached { id: Attached::next(), chain: now.clone(), allowed: false };
            }
            let here = elsewhere.is_none();
            if consent.confirmed == Some(a.id) {
                a.allowed |= here && consent.remember && now.test;
                return Ok(Some(url));
            }
            // Asked again as well if it does not say, this time, that it is a test node.
            if here && a.allowed && now.test {
                return Ok(Some(url));
            }
            a.clone()
        };
        if replaced {
            self.node_changed()?;
        }
        let chain = match elsewhere {
            None => now,
            Some(e) if e.contains("://") => describe(e),
            // A name from foundry.toml.
            Some(name) => Chain { host: name.to_string(), ..Default::default() },
        };
        let mut data = what;
        for (k, v) in json!(chain).as_object().into_iter().flatten() {
            data[k] = v.clone();
        }
        data["attachment"] = json!(attached.id);
        data["rememberable"] = json!(chain.test && elsewhere.is_none());
        Err(StudioError::Unconfirmed(data))
    }

    /// Asks, if need be, before `rpc.call` passes on a method that sends or signs.
    pub(crate) fn may_call(&self, method: &str, params: &Value, consent: &Consent) -> Result<Option<String>> {
        let mut what = json!({ "method": method });
        let first = &params[0];
        if first.is_object() {
            for key in ["from", "to", "value", "data", "gas", "gasPrice", "maxFeePerGas"] {
                what[key] = first[key].clone();
            }
            if what["data"].is_null() {
                what["data"] = first["input"].clone();
            }
        } else if method.starts_with("eth_sendRaw") {
            what["raw"] = first.clone();
        } else {
            let address = |v: &&Value| v.as_str().is_some_and(|s| s.len() == 42 && s.starts_with("0x"));
            what["from"] = params.as_array().into_iter().flatten().find(address).cloned().unwrap_or(Value::Null);
        }
        if !matches!(method, "eth_sendTransaction" | "eth_signTransaction" | "eth_sendRawTransaction") {
            what["params"] = json!(params.to_string().chars().take(2000).collect::<String>());
        }
        self.may_send(None, consent, what)
    }

    /// Asks, if need be, before Cast or Forge sends or signs. A command that does not say where to is
    /// pointed at the node the question names.
    pub(crate) fn may_run(&self, tool: &str, args: &[String], consent: &Consent) -> Result<Option<(&'static str, String)>> {
        let node = {
            let node = self.anvil.lock().unwrap();
            node.attached.as_ref().and(node.url())
        };
        let (Some(node), Some(command)) = (node, sending_command(tool, args)) else { return Ok(None) };
        let target = endpoint(tool, args);
        // A script chooses chains of its own, so no permission to stop asking covers Forge.
        let elsewhere = target.as_deref().filter(|t| *t != node).or((tool == "forge").then_some(node.as_str()));
        // The chains of the Networks panel are the app's own.
        if tool == "cast" && elsewhere.is_some_and(|e| self.networks_status().iter().any(|n| n.url.as_deref() == Some(e))) {
            return Ok(None);
        }
        let after = |flags: &[&str]| args.windows(2).find(|w| flags.contains(&w[0].as_str())).map(|w| w[1].clone());
        let address = |i: usize| {
            let a = &args[i];
            a.len() == 42 && a.starts_with("0x") && (i == 0 || !matches!(args[i - 1].as_str(), "--from" | "-f" | "--sender"))
        };
        let what = json!({
            "method": command,
            "command": format!("{tool} {}", crate::process::redact(args).join(" ")),
            "from": after(&["--from", "-f", "--sender"]),
            "to": (0..args.len()).find(|i| address(*i)).map(|i| &args[i]),
            "value": after(&["--value"]),
        });
        let url = self.may_send(elsewhere, consent, what)?;
        Ok(url.filter(|_| target.is_none()).map(|u| ("ETH_RPC_URL", u)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(s: &str) -> Vec<String> {
        s.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn what_sends() {
        for c in [
            "send 0x1",
            "s 0x1",
            "-q --color never send 0x1",
            "--profile ci s 0x1",
            "publish 0x02",
            "p 0x02",
            "mktx 0x1",
            "m 0x1",
            "batch-send",
            "bm",
            "erc20 transfer a b 1",
            "erc20-token t a b 1",
            "erc20 send a b 1",
            "erc20 -q approve a b 1",
            "erc20 permit a b 1",
            "erc4626 deposit v 1",
            "vault redeem v 1",
            "wallet sign-auth 0x1",
            "w sa 0x1",
            "safe execute x",
            "keychain revoke k",
            "rpc eth_sendTransaction {}",
            "rp --raw personal_sign",
            "a-command-of-next-year",
            "--odd send",
        ] {
            assert!(sending_command("cast", &words(c)).is_some(), "{c}");
        }
        for c in [
            "call 0x1",
            "estimate 0x1",
            "balance 0x1",
            "--to-wei 1",
            "-j 2 block",
            "erc20 balance a b",
            "wallet sign hi",
            "w address",
            "rpc eth_blockNumber",
            "rpc anvil_mine",
            "--version",
            "erc20 --help",
            "",
        ] {
            assert_eq!(sending_command("cast", &words(c)), None, "{c}");
        }
        for (c, sends) in [("script S --broadcast", true), ("create C --broadcast", true), ("script S --resume", true)] {
            assert_eq!(sending_command("forge", &words(c)).is_some(), sends, "{c}");
        }
        for c in ["script S", "create C", "test", "fmt"] {
            assert_eq!(sending_command("forge", &words(c)), None, "{c}");
        }
    }

    /// A Foundry update that adds a command has to be looked at. Until then the command is asked about.
    #[test]
    fn every_command_of_cast_is_accounted_for() {
        const SENDERS: &str = "batch-mktx bm batch-send bs mktx m publish p send s erc20-token erc20 erc4626 vault keychain kc \
             safe tempo tip20-token tip20 tip403 receive-policy storage-credits sc virtual-address vaddr wallet w rpc rp";
        let help = std::process::Command::new("cast").arg("--help").env("COLUMNS", "100").output().unwrap();
        let help = String::from_utf8(help.stdout).unwrap();
        let commands = help.split_once("Commands:\n").unwrap().1.split_once("\nOptions:").unwrap().0;
        let mut names = vec![];
        for line in commands.lines().filter(|l| l.starts_with("  ") && !l.starts_with("   ")) {
            names.extend(line.split_whitespace().next());
        }
        let text = commands.split_whitespace().collect::<Vec<_>>().join(" ");
        for list in text.split('[').skip(1).filter(|p| p.starts_with("alias")) {
            let list = list.split_once(']').unwrap().0;
            names.extend(list.split_once(": ").unwrap().1.split(", "));
        }
        assert!(names.len() > 200, "{}", names.len());
        for n in names {
            assert!(listed(CAST_READS, n) || listed(SENDERS, n), "cast {n} is in neither list");
        }
    }

    #[test]
    fn where_a_command_goes() {
        let to = |c: &str| endpoint("cast", &words(c));
        for c in [
            "send --rpc-url http://a",
            "send --rpc-url=http://a",
            "send --fork-url http://a",
            "send -r http://a",
            "send -rhttp://a",
            "send -kr http://a",
        ] {
            assert_eq!(to(c).as_deref(), Some("http://a"), "{c}");
        }
        assert_eq!(to("send --rpc-url mainnet").as_deref(), Some("mainnet"));
        // `-f` is Forge's fork URL, and Cast's sender.
        let forge = |c: &str| endpoint("forge", &words(c));
        for c in ["script S --broadcast -f http://a", "script S --broadcast -fhttp://a", "script S -vvvf http://a --broadcast"] {
            assert_eq!(forge(c).as_deref(), Some("http://a"), "{c}");
        }
        assert_eq!(to("send 0x1 -f 0x2"), None);
        assert_eq!(forge("script S --broadcast --ffi --force -vvv"), None);
        assert_eq!(to("send 0x1 --value -5 --rpc-timeout 3"), None);
        assert!(to("send 0x1 --flashbots").unwrap().contains("flashbots"));
        assert_eq!(host("https://me:pw@rpc.example:8/v2/KEY?k=1"), "rpc.example:8");
        assert_eq!(host("http://127.0.0.1:8545"), "127.0.0.1:8545");
    }
}
