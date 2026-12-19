//! Parses libtailscale's `ipnstate.Status` JSON (`tailscale_status_json` or
//! LocalAPI `/localapi/v0/status`) into the fields the app uses.

use serde::Deserialize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedStatus {
    pub backend_state: String,
    pub auth_url: Option<String>,
    pub tailnet: Option<String>,
}

#[derive(Deserialize)]
struct RawStatus {
    #[serde(rename = "BackendState")]
    backend_state: Option<String>,
    #[serde(rename = "AuthURL")]
    auth_url: Option<String>,
    #[serde(rename = "CurrentTailnet")]
    current_tailnet: Option<RawTailnet>,
}

#[derive(Deserialize)]
struct RawTailnet {
    #[serde(rename = "Name")]
    name: Option<String>,
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

/// Parses the JSON status payload from `tailscale_status_json`.
pub fn parse_status_json(json: &str) -> Result<ParsedStatus, String> {
    let raw: RawStatus =
        serde_json::from_str(json).map_err(|e| format!("invalid tailscale status JSON: {e}"))?;
    let backend_state = non_empty(raw.backend_state)
        .ok_or_else(|| "tailscale status JSON missing BackendState".to_string())?;
    Ok(ParsedStatus {
        backend_state,
        auth_url: non_empty(raw.auth_url),
        tailnet: raw.current_tailnet.and_then(|t| non_empty(t.name)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_running_with_tailnet() {
        let json = r#"{"BackendState":"Running","AuthURL":"","CurrentTailnet":{"Name":"example.ts.net"}}"#;
        let parsed = parse_status_json(json).expect("valid status");
        assert_eq!(
            parsed,
            ParsedStatus {
                backend_state: "Running".into(),
                auth_url: None,
                tailnet: Some("example.ts.net".into()),
            }
        );
    }

    #[test]
    fn parses_needs_login_with_auth_url() {
        let json = r#"{"BackendState":"NeedsLogin","AuthURL":"https://login.tailscale.com/a/abc123"}"#;
        let parsed = parse_status_json(json).expect("valid status");
        assert_eq!(
            parsed,
            ParsedStatus {
                backend_state: "NeedsLogin".into(),
                auth_url: Some("https://login.tailscale.com/a/abc123".into()),
                tailnet: None,
            }
        );
    }

    #[test]
    fn rejects_missing_backend_state() {
        assert!(parse_status_json(r#"{"AuthURL":"https://login.tailscale.com/a/1"}"#).is_err());
        assert!(parse_status_json("not json").is_err());
    }
}
