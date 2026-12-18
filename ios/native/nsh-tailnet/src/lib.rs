//! Embedded Tailscale userspace node (libtailscale) and authenticated loopback
//! HTTP/SSE forwarder for Native Shell iOS apps.
//!
//! TSX imports `Tailnet` from `nsh-tailnet`; TypeScript declarations are
//! generated from these signatures into `.nsh/types/nsh-tailnet.d.ts`.

pub mod libtailscale;
pub mod proxy;
pub mod status;
pub mod storage;

use nsh_core::prelude::*;

#[native_module("nsh-tailnet")]
fn native(registry: &mut Registry) {
    registry.module::<Tailnet>();
}

/// The local loopback forwarder endpoint and its per-node secret.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct ProxyInfo {
    /// Loopback URL (`http://127.0.0.1:<port>`) accepting forwarded tailnet requests.
    pub proxy_url: String,
    /// Per-node secret required in the `X-Operad-Tailnet-Secret` request header.
    pub secret: String,
}

/// Snapshot of the running node's state from libtailscale's in-memory LocalAPI.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct NodeStatus {
    /// Tailscale `BackendState` (`Stopped`, `Starting`, `NeedsLogin`, `NeedsMachineAuth`, `Running`, …).
    pub backend_state: String,
    /// Login URL when Tailscale waits for interactive sign-in.
    #[prop(skip_none)]
    pub auth_url: Option<String>,
    /// Current tailnet name when running.
    #[prop(skip_none)]
    pub tailnet: Option<String>,
    /// Asynchronous start failure reported by the node, if any (uses approved D2 wording).
    #[prop(skip_none)]
    pub error: Option<String>,
}

/// The embedded Tailscale node on libtailscale's C interface.
#[module]
pub struct Tailnet;

#[module]
impl Tailnet {
    /// Whether libtailscale's static archive is linked into this build.
    pub fn is_linked() -> bool {
        libtailscale::is_linked()
    }

    /// Starts the node with its state directory inside the app's persistent data
    /// directory and returns the authenticated loopback proxy endpoint.
    pub async fn start(hostname: String, control_url: String) -> Result<ProxyInfo, String> {
        // Resolve data_dir on the engine thread before entering blocking().
        let state_dir = storage::resolve_state_dir(data_dir());
        blocking(move || libtailscale::start(state_dir, hostname, control_url))
            .await
            .unwrap_or_else(|_| Err(libtailscale::NOT_RUNNING.to_string()))
            .map(|started| ProxyInfo {
                proxy_url: started.proxy_url,
                secret: started.secret,
            })
    }

    /// Reads the current backend status (`BackendState`, `AuthURL`, `CurrentTailnet`).
    pub async fn status() -> Result<NodeStatus, String> {
        blocking(libtailscale::status)
            .await
            .unwrap_or_else(|_| Err(libtailscale::NOT_RUNNING.to_string()))
            .map(|s| NodeStatus {
                backend_state: s.backend_state,
                auth_url: s.auth_url,
                tailnet: s.tailnet,
                error: s.error,
            })
    }

    /// Stops the node and closes its loopback forwarder, keeping stored state.
    pub async fn stop() -> Result<(), String> {
        blocking(libtailscale::stop)
            .await
            .unwrap_or_else(|_| Err(libtailscale::NOT_RUNNING.to_string()))
    }

    /// Logs the node out, stops it, and deletes its state directory.
    pub async fn log_out() -> Result<(), String> {
        let state_dir = storage::resolve_state_dir(data_dir());
        blocking(move || libtailscale::log_out(state_dir))
            .await
            .unwrap_or_else(|_| Err(libtailscale::NOT_RUNNING.to_string()))
    }

    /// Drops open SSE stream connections on the loopback forwarder so they
    /// reconnect on the current network path without cancelling normal writes.
    pub async fn drop_session() -> Result<(), String> {
        blocking(libtailscale::drop_session)
            .await
            .unwrap_or_else(|_| Err(libtailscale::NOT_RUNNING.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::libtailscale::NOT_RUNNING;

    #[test]
    fn user_visible_error_text_matches_d2_without_internal_terms() {
        assert_eq!(NOT_RUNNING, "the tailnet node is not running");
        for forbidden in ["tailscale_", "drop_session", "loopback", "module", "adapter"] {
            assert!(!NOT_RUNNING.contains(forbidden));
        }
    }
}
