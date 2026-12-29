use serde_json::{json, Value};

pub type Result<T> = std::result::Result<T, StudioError>;

#[derive(Debug, thiserror::Error)]
pub enum StudioError {
    #[error("`{0}` was not found. Install Foundry or set its location in Settings.")]
    ToolMissing(String),
    #[error("No project is open.")]
    NoProject,
    #[error("No node is running. Start Anvil or attach to an RPC endpoint first.")]
    NoNode,
    #[error("Path is outside the open project: {0}")]
    PathEscape(String),
    #[error("{0}")]
    BadRequest(String),
    #[error("{message}")]
    Tool { message: String, detail: String },
    #[error("{message}")]
    Rpc { code: i64, message: String, data: Value },
    #[error("Nothing of this project is run until you trust it.")]
    Untrusted(Value),
    #[error("Not sent. An attached node gets nothing to send or sign until you confirm it.")]
    Unconfirmed(Value),
    #[error("Cancelled")]
    Cancelled,
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Unexpected data: {0}")]
    Json(#[from] serde_json::Error),
}

impl StudioError {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::ToolMissing(_) => "tool_missing",
            Self::NoProject => "no_project",
            Self::NoNode => "no_node",
            Self::PathEscape(_) => "path_escape",
            Self::BadRequest(_) => "bad_request",
            Self::Tool { .. } => "tool",
            Self::Rpc { .. } => "rpc",
            Self::Untrusted(_) => "untrusted",
            Self::Unconfirmed(_) => "unconfirmed",
            Self::Cancelled => "cancelled",
            Self::Io(_) => "io",
            Self::Json(_) => "data",
        }
    }

    /// Wire format shared by both transports.
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "kind": self.kind(), "message": self.to_string() });
        match self {
            Self::Tool { detail, .. } => v["detail"] = json!(detail),
            Self::Rpc { code, data, .. } => {
                v["code"] = json!(code);
                v["data"] = data.clone();
            }
            Self::Untrusted(data) | Self::Unconfirmed(data) => v["data"] = data.clone(),
            _ => {}
        }
        v
    }
}
