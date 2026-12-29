//! Turns what anvil and forge print about a fork endpoint into something to act on.

use crate::StudioError;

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
