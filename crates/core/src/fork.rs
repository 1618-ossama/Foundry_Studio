//! Which rules a fork runs under, and what anvil and forge print about its endpoint, turned into something to act on.

use crate::forge::TestOpts;
use crate::{rpc, Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;

/// An upgrade of the network, and when it begins on the chains where a release of Foundry in use may not know it.
#[derive(Deserialize)]
struct Upgrade {
    id: String,
    #[serde(default)]
    since: HashMap<String, u64>,
}
/// Oldest first. The page reads the same file.
static UPGRADES: LazyLock<Vec<Upgrade>> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../../ui/src/lib/upgrades.json")).expect("the list of upgrades"));

/// Where the rules that Anvil or Forge call `name` are in the list. Between two upgrades, only the number of blobs changes.
fn place(name: &str) -> Option<usize> {
    let name = name.to_lowercase();
    let id = if name.starts_with("bpo") { "osaka" } else { &name };
    UPGRADES.iter().position(|u| u.id == id)
}
/// Whether the rules `a` are older than `b`. Not of rules this app has never heard of: those are newer than it is.
pub(crate) fn older(a: &str, b: &str) -> bool {
    place(a).zip(place(b)).is_some_and(|(a, b)| a < b)
}

/// The rules of a block, or of the newest: what another Anvil runs, or the upgrade that had begun on that chain by then.
pub(crate) fn rules_at(url: &str, block: Option<u64>) -> Option<String> {
    let ask = |method: &str, params: Value| rpc::request(url, method, params, Duration::from_secs(5)).ok();
    if let Some(name) = ask("anvil_nodeInfo", Value::Null).as_ref().and_then(|i| i["hardFork"].as_str()) {
        return Some(name.to_lowercase());
    }
    let number = |v: &Value| u64::from_str_radix(v.as_str()?.strip_prefix("0x")?, 16).ok();
    let chain = number(&ask("eth_chainId", Value::Null)?)?.to_string();
    let dated = |u: &&Upgrade| u.since.contains_key(&chain);
    UPGRADES.iter().find(dated)?; // nothing is known about other chains, so their blocks need not be asked for
    let tag = block.map_or("latest".into(), |b| format!("{b:#x}"));
    let time = number(&ask("eth_getBlockByNumber", json!([tag, false]))?["timestamp"])?;
    UPGRADES.iter().filter(dated).rfind(|u| u.since[&chain] <= time).map(|u| u.id.clone())
}

impl Studio {
    /// Whether tests on a fork run under older rules than its chain has: Forge goes by the settings, whatever it forks.
    pub(crate) fn fork_rules(&self, p: TestOpts) -> Result<Value> {
        let Some(url) = p.fork_url.as_deref().filter(|u| !u.is_empty()) else { return Ok(Value::Null) };
        crate::anvil::check_url(url)?;
        let (chain, run) = (rules_at(url, p.fork_block), p.rules(&self.known_config()));
        Ok(chain.zip(run).filter(|(chain, run)| older(run, chain)).map_or(Value::Null, |(c, r)| json!({ "chain": c, "run": r })))
    }
}

/// What is wrong with the endpoint, if the output says so. Order matters: an endpoint may refuse
/// old state with a 403, and a timeout is also a failure to send.
fn problem(output: &str) -> Option<&'static str> {
    const CASES: [(&[&str], &str); 10] = [
        (
            &["archive requests", "state not available", "historical state", "missing trie node", "state is not available"],
            "the endpoint does not keep the state of that block. Leave the fork block empty to use the latest one, or use an archive endpoint.",
        ),
        (&["failed to get block for block number", "block not found"], "the endpoint has no block with that number. Check the fork block."),
        (
            &["http error 429", "rate limit", "too many requests"],
            "the endpoint is limiting the rate of requests. Wait a minute, or use an endpoint with your own API key.",
        ),
        (&["http error 401", "http error 403"], "the endpoint refused the request. Check the API key in the fork URL."),
        (&["dns error"], "the host name in the fork URL was not found. Check its spelling and your network connection."),
        (&["connection refused"], "nothing is listening at the fork URL. Check the address and port."),
        (&["deserialization error"], "the fork URL did not answer like an Ethereum RPC endpoint. Check that it is the RPC address."),
        (&["timed out"], "the endpoint did not answer in time. Try again, or use another one."),
        (&["http error 5"], "the endpoint reports a server error. Try again later, or use another one."),
        (&["error sending request"], "the endpoint could not be reached. Check the fork URL and your network connection."),
    ];
    let text = output.to_lowercase();
    CASES.iter().find(|(signs, _)| signs.iter().any(|s| text.contains(s))).map(|c| c.1)
}

/// Rewords a tool failure of a run that had a fork URL. Other errors pass through.
pub(crate) fn explain(who: &str, error: StudioError) -> StudioError {
    match error {
        StudioError::Tool { message, mut detail } => match problem(&detail) {
            Some(p) => {
                // Some endpoints answer with a whole web page.
                if let Some((at, _)) = detail.char_indices().nth(2000) {
                    detail.truncate(at);
                    detail.push('…');
                }
                StudioError::Tool { message: format!("{who} could not fork: {p}"), detail }
            }
            None => StudioError::Tool { message, detail },
        },
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_are_ordered_by_what_the_tools_call_them() {
        assert!(older("Osaka", "amsterdam") && older("Bpo2", "amsterdam") && older("London", "Bpo1"));
        assert!(!older("Amsterdam", "amsterdam") && !older("bpo1", "osaka"));
        // An upgrade after this app was made is none of its business.
        assert!(!older("Bogota", "amsterdam") && !older("osaka", "Bogota"));
    }

    #[test]
    fn names_the_problem() {
        // As printed by anvil and forge 1.10.1.
        let says = |output: &str, part: &str| {
            let p = problem(output).unwrap_or_else(|| panic!("nothing for {output}"));
            assert!(p.contains(part), "{output}: {p}");
        };
        says("error sending request: client error (Connect): tcp connect error: Connection refused (os error 111)", "listening");
        says("error sending request: client error (Connect): dns error: error resolving DNS", "host name");
        says("error sending request: error sending request: operation timed out", "in time");
        says("Max retries exceeded HTTP error 429 with body: {\"error\":{}}", "rate");
        says("HTTP error 401 with body: Unauthorized", "API key");
        says("HTTP error 403 with body: {\"message\":\"Archive requests require a personal token.\"}", "archive endpoint");
        says("error code -32000: state not available: historical state 0x08b7", "archive endpoint");
        says("Error: Failed to get block for block number: 99000000", "no block");
        says("- deserialization error: expected value at line 1 column 1", "RPC endpoint");
        says("HTTP error 525 with body: <!DOCTYPE html>", "server error");
        assert_eq!(problem("Error (7576): Undeclared identifier."), None);
    }
}
