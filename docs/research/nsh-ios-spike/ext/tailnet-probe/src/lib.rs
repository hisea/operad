//! A probe, not a product: can a Native Shell app on iOS link libtailscale
//! and start a node in its own process? `TailnetProbe.start()` starts a node
//! with no login, opens its loopback proxy, asks its local API for the
//! backend state and stops it. It names no tailnet and keeps no state.

use nsh_core::prelude::*;

#[native_module("operad-tailnet-probe")]
fn native(registry: &mut Registry) {
    registry.module::<TailnetProbe>();
}

#[module]
pub struct TailnetProbe;

#[module]
impl TailnetProbe {
    /// Starts a node without a login and resolves with one line saying how
    /// far it came. Rejects with the step that failed.
    pub async fn start() -> Result<String, String> {
        blocking(node::start)
            .await
            .unwrap_or(Err("the probe did not finish".to_string()))
    }
}

#[cfg(not(tailnet_linked))]
mod node {
    pub fn start() -> Result<String, String> {
        Err("libtailscale is linked only for the arm64 iOS simulator".to_string())
    }
}

#[cfg(tailnet_linked)]
mod node {
    use std::ffi::{CStr, CString, c_char, c_int};
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::time::Duration;

    unsafe extern "C" {
        fn tailscale_new() -> c_int;
        fn tailscale_start(sd: c_int) -> c_int;
        fn tailscale_close(sd: c_int) -> c_int;
        fn tailscale_set_dir(sd: c_int, dir: *const c_char) -> c_int;
        fn tailscale_set_hostname(sd: c_int, hostname: *const c_char) -> c_int;
        fn tailscale_set_ephemeral(sd: c_int, ephemeral: c_int) -> c_int;
        fn tailscale_set_logfd(sd: c_int, fd: c_int) -> c_int;
        fn tailscale_loopback(
            sd: c_int,
            addr_out: *mut c_char,
            addrlen: usize,
            proxy_cred_out: *mut c_char,
            local_api_cred_out: *mut c_char,
        ) -> c_int;
        fn tailscale_errmsg(sd: c_int, buf: *mut c_char, buflen: usize) -> c_int;
    }

    fn failed(sd: c_int, step: &str) -> String {
        let mut buf = [0 as c_char; 256];
        // Safety: the buffer is ours and its length is given.
        unsafe { tailscale_errmsg(sd, buf.as_mut_ptr(), buf.len()) };
        let message = unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned();
        format!("{step} failed: {message}")
    }

    fn text(bytes: &[c_char]) -> String {
        unsafe { CStr::from_ptr(bytes.as_ptr()) }.to_string_lossy().into_owned()
    }

    /// `"BackendState":"…"` of the local API's status.
    fn backend_state(addr: &str, local_api_cred: &str) -> Result<String, String> {
        let mut stream = TcpStream::connect(addr).map_err(|e| format!("local API connect: {e}"))?;
        stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
        let auth = base64(format!(":{local_api_cred}").as_bytes());
        let request = format!(
            "GET /localapi/v0/status HTTP/1.0\r\nHost: {addr}\r\nSec-Tailscale: localapi\r\nAuthorization: Basic {auth}\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).map_err(|e| format!("local API write: {e}"))?;
        let mut answer = String::new();
        stream.read_to_string(&mut answer).map_err(|e| format!("local API read: {e}"))?;
        let key = "\"BackendState\"";
        let from = answer.find(key).ok_or_else(|| {
            format!("local API gave no BackendState: {}", answer.lines().next().unwrap_or(""))
        })? + key.len();
        // The value is the next quoted text after the colon.
        let mut parts = answer[from..].split('"');
        parts.next();
        Ok(parts.next().unwrap_or("").to_string())
    }

    fn base64(input: &[u8]) -> String {
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in input.chunks(3) {
            let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
            out.push(TABLE[(b[0] >> 2) as usize] as char);
            out.push(TABLE[(((b[0] & 3) << 4) | (b[1] >> 4)) as usize] as char);
            out.push(if chunk.len() > 1 { TABLE[(((b[1] & 15) << 2) | (b[2] >> 6)) as usize] as char } else { '=' });
            out.push(if chunk.len() > 2 { TABLE[(b[2] & 63) as usize] as char } else { '=' });
        }
        out
    }

    pub fn start() -> Result<String, String> {
        let dir = std::env::temp_dir().join("tailnet-probe");
        std::fs::create_dir_all(&dir).map_err(|e| format!("state folder: {e}"))?;
        let dir = CString::new(dir.to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
        let hostname = CString::new("nsh-probe").map_err(|e| e.to_string())?;
        // Safety: libtailscale's C interface, with pointers that live through each call.
        unsafe {
            let sd = tailscale_new();
            if sd < 0 {
                return Err("tailscale_new failed".to_string());
            }
            let result = (|| {
                if tailscale_set_dir(sd, dir.as_ptr()) != 0 {
                    return Err(failed(sd, "set_dir"));
                }
                if tailscale_set_hostname(sd, hostname.as_ptr()) != 0 {
                    return Err(failed(sd, "set_hostname"));
                }
                if tailscale_set_ephemeral(sd, 1) != 0 {
                    return Err(failed(sd, "set_ephemeral"));
                }
                if tailscale_set_logfd(sd, -1) != 0 {
                    return Err(failed(sd, "set_logfd"));
                }
                if tailscale_start(sd) != 0 {
                    return Err(failed(sd, "start"));
                }
                let mut addr = [0 as c_char; 64];
                let mut proxy_cred = [0 as c_char; 33];
                let mut local_api_cred = [0 as c_char; 33];
                if tailscale_loopback(sd, addr.as_mut_ptr(), addr.len(), proxy_cred.as_mut_ptr(), local_api_cred.as_mut_ptr()) != 0 {
                    return Err(failed(sd, "loopback"));
                }
                let addr = text(&addr);
                let state = backend_state(&addr, &text(&local_api_cred))?;
                let port_known = addr.rsplit(':').next().is_some_and(|port| port.parse::<u16>().is_ok());
                Ok(format!("node started; loopback proxy listening: {port_known}; BackendState: {state}"))
            })();
            tailscale_close(sd);
            result
        }
    }
}
