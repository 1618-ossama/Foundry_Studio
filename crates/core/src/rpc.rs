use crate::attached::{sends, Consent};
use crate::{Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::Read;
use std::time::Duration;

/// More than the window could display; reading on would only exhaust memory.
const MAX_ANSWER: u64 = 256 << 20;

#[derive(Deserialize)]
pub struct Rpc {
    pub(crate) method: String,
    #[serde(default)]
    pub(crate) params: Value,
    #[serde(flatten)]
    pub(crate) consent: Consent,
}

fn fail(message: String) -> StudioError {
    StudioError::Rpc { code: 0, message, data: Value::Null }
}

pub(crate) fn too_large(method: &str) -> StudioError {
    fail(format!("The node's answer to {method} is larger than {} MB", MAX_ANSWER >> 20))
}

/// The node's answer as it arrives, cut off one byte past what is read at most.
pub(crate) fn answer(url: &str, method: &str, params: Value, timeout: Duration) -> Result<std::io::Take<impl Read>> {
    let params = if params.is_null() { json!([]) } else { params };
    let resp =
        ureq::post(url).timeout(timeout).send_json(json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }));
    let resp = match resp {
        Ok(r) => r,
        Err(ureq::Error::Status(code, r)) => {
            // Some nodes answer JSON-RPC errors with a non-200 status; surface the body either way.
            let body = r.into_string().unwrap_or_default();
            return Err(fail(format!("HTTP {code} from node: {}", body.chars().take(300).collect::<String>())));
        }
        Err(e) => return Err(fail(format!("Node unreachable: {e}"))),
    };
    Ok(resp.into_reader().take(MAX_ANSWER + 1))
}

/// What the node put under `error` in its answer.
pub(crate) fn node_error(e: &Value) -> StudioError {
    StudioError::Rpc {
        code: e["code"].as_i64().unwrap_or(0),
        message: e["message"].as_str().unwrap_or("RPC error").to_string(),
        data: e["data"].clone(),
    }
}

pub fn request(url: &str, method: &str, params: Value, timeout: Duration) -> Result<Value> {
    let mut bytes = Vec::new();
    answer(url, method, params, timeout)?.read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_ANSWER {
        return Err(too_large(method));
    }
    let mut body: Value = serde_json::from_slice(&bytes)?;
    if let Some(e) = body.get("error").filter(|e| !e.is_null()) {
        return Err(node_error(e));
    }
    Ok(body["result"].take())
}

impl Studio {
    pub(crate) fn rpc_call(&self, p: Rpc) -> Result<Value> {
        let url =
            if sends(&p.method) { self.may_call(&p.method, &p.params, &p.consent)? } else { self.anvil.lock().unwrap().url() };
        let url = url.ok_or(StudioError::NoNode)?;
        request(&url, &p.method, p.params, Duration::from_secs(90))
    }
}
