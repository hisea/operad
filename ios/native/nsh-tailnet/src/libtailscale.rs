//! libtailscale C FFI bindings and node lifecycle management.
//!
//! When built for iOS (`cfg(tailnet_linked)`), links `libtailscale_ios_sim_arm64.a`
//! or `libtailscale_ios.a`, runs the persistent userspace tsnet node in-process,
//! reads status via `tailscale_status_json` (tsnet's in-memory LocalAPI, resilient
//! to iOS reclaiming loopback listeners during suspension), and dials upstream
//! servers via `tailscale_dial` behind `LoopbackProxy`.
//!
//! Every error returned across the module boundary uses the fixed ADR 0002 D2
//! text (`NOT_RUNNING`), never FFI step names, internal names, or raw C/OS strings.

use std::path::PathBuf;

use crate::status::ParsedStatus;

/// Approved ADR 0002 D2 error text (`TailnetWords.notRunning`).
pub const NOT_RUNNING: &str = "the tailnet node is not running";

/// Information returned when a tailnet node starts.
#[derive(Debug, Clone)]
pub struct StartedProxy {
    pub proxy_url: String,
    pub secret: String,
}

/// Snapshot of the node's backend state and any async `up()` error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeStatus {
    pub backend_state: String,
    pub auth_url: Option<String>,
    pub tailnet: Option<String>,
    pub error: Option<String>,
}

impl From<ParsedStatus> for RuntimeStatus {
    fn from(value: ParsedStatus) -> Self {
        Self {
            backend_state: value.backend_state,
            auth_url: value.auth_url,
            tailnet: value.tailnet,
            error: None,
        }
    }
}

pub fn is_linked() -> bool {
    cfg!(tailnet_linked)
}

/// Formats `host` and `port` for `tailscale_dial("tcp", addr)`, bracketing IPv6 literals.
#[cfg(any(tailnet_linked, test))]
pub(crate) fn format_dial_addr(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

/// Encodes `input` as standard Base64 (used for Tailscale LocalAPI Basic auth).
#[cfg(any(tailnet_linked, test))]
pub(crate) fn base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in input.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        out.push(TABLE[(b[0] >> 2) as usize] as char);
        out.push(TABLE[(((b[0] & 3) << 4) | (b[1] >> 4)) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(((b[1] & 15) << 2) | (b[2] >> 6)) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(b[2] & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(not(tailnet_linked))]
mod imp {
    use super::*;
    use crate::storage;

    pub fn start(
        _state_dir: PathBuf,
        _hostname: String,
        _control_url: String,
    ) -> Result<StartedProxy, String> {
        Err(NOT_RUNNING.to_string())
    }

    pub fn status() -> Result<RuntimeStatus, String> {
        Ok(RuntimeStatus {
            backend_state: "Stopped".to_string(),
            auth_url: None,
            tailnet: None,
            error: None,
        })
    }

    pub fn stop() -> Result<(), String> {
        Ok(())
    }

    pub fn log_out(state_dir: PathBuf) -> Result<(), String> {
        storage::remove_state_dir(&state_dir).map_err(|_| NOT_RUNNING.to_string())
    }

    pub fn drop_session() -> Result<(), String> {
        Ok(())
    }
}

#[cfg(tailnet_linked)]
mod imp {
    use super::*;
    use std::ffi::{CStr, CString, c_char, c_int, c_void};
    use std::io::{self, Read, Write};
    use std::net::{Shutdown, TcpStream};
    use std::os::unix::io::FromRawFd;
    use std::os::unix::net::UnixStream;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex, OnceLock};
    use std::thread;
    use std::time::Duration;

    use crate::proxy::{DialedUpstream, LoopbackProxy, UpstreamDialer};
    use crate::status::parse_status_json;
    use crate::storage;

    unsafe extern "C" {
        fn tailscale_new() -> c_int;
        fn tailscale_start(sd: c_int) -> c_int;
        fn tailscale_up(sd: c_int) -> c_int;
        fn tailscale_close(sd: c_int) -> c_int;
        fn tailscale_set_dir(sd: c_int, dir: *const c_char) -> c_int;
        fn tailscale_set_hostname(sd: c_int, hostname: *const c_char) -> c_int;
        fn tailscale_set_control_url(sd: c_int, control_url: *const c_char) -> c_int;
        fn tailscale_set_ephemeral(sd: c_int, ephemeral: c_int) -> c_int;
        fn tailscale_set_logfd(sd: c_int, fd: c_int) -> c_int;
        fn tailscale_dial(
            sd: c_int,
            network: *const c_char,
            addr: *const c_char,
            conn_out: *mut c_int,
        ) -> c_int;
        fn tailscale_loopback(
            sd: c_int,
            addr_out: *mut c_char,
            addrlen: usize,
            proxy_cred_out: *mut c_char,
            local_api_cred_out: *mut c_char,
        ) -> c_int;
        fn tailscale_status_json(sd: c_int, json_out: *mut *mut c_char) -> c_int;
    }

    fn c_text(buf: &[c_char]) -> String {
        // SAFETY: libtailscale NUL-terminates output buffers.
        unsafe { CStr::from_ptr(buf.as_ptr()) }
            .to_string_lossy()
            .into_owned()
    }

    struct LibtailscaleDialer {
        sd: c_int,
        closing: Arc<AtomicBool>,
    }

    impl UpstreamDialer for LibtailscaleDialer {
        fn dial(&self, host: &str, port: u16) -> io::Result<DialedUpstream> {
            if self.closing.load(Ordering::SeqCst) {
                return Err(io::Error::new(io::ErrorKind::NotConnected, NOT_RUNNING));
            }
            let network = CString::new("tcp")
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, NOT_RUNNING))?;
            let addr = CString::new(format_dial_addr(host, port))
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, NOT_RUNNING))?;
            let mut conn_fd: c_int = -1;
            // SAFETY: sd is an active handle until close(), pointers are NUL-terminated.
            let code =
                unsafe { tailscale_dial(self.sd, network.as_ptr(), addr.as_ptr(), &mut conn_fd) };
            if code != 0 || conn_fd < 0 {
                return Err(io::Error::other(NOT_RUNNING));
            }
            // SAFETY: tailscale_dial returns a fresh owned socketpair fd.
            let stream = unsafe { UnixStream::from_raw_fd(conn_fd) };
            let cancel_clone = stream.try_clone()?;
            Ok(DialedUpstream {
                stream: Box::new(stream),
                cancel: Arc::new(move || {
                    let _ = cancel_clone.shutdown(Shutdown::Both);
                }),
            })
        }
    }

    struct RunningNode {
        sd: c_int,
        state_dir: PathBuf,
        loopback_addr: String,
        local_api_cred: String,
        closing: Arc<AtomicBool>,
        up_error: Arc<Mutex<Option<String>>>,
        proxy: Option<LoopbackProxy>,
    }

    impl RunningNode {
        fn stop_and_close(mut self) {
            self.closing.store(true, Ordering::SeqCst);
            if let Some(proxy) = self.proxy.take() {
                proxy.shutdown();
            }
            // Do not join the background tailscale_up thread: libtailscale's
            // TsnetUp runs s.Up(context.Background()) and TsnetClose has a
            // `// TODO: cancel Up`, so joining it would block stop() while
            // waiting for interactive login.
            // SAFETY: sd is closed exactly once here.
            unsafe {
                tailscale_close(self.sd);
            }
        }

        fn try_logout_local_api(&self) {
            let Ok(mut stream) = TcpStream::connect(&self.loopback_addr) else {
                return;
            };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
            let auth = base64(format!(":{}", self.local_api_cred).as_bytes());
            let request = format!(
                "POST /localapi/v0/logout HTTP/1.0\r\nHost: {}\r\nSec-Tailscale: localapi\r\nAuthorization: Basic {auth}\r\nContent-Length: 0\r\n\r\n",
                self.loopback_addr
            );
            let _ = stream.write_all(request.as_bytes());
            let _ = stream.flush();
            let mut sink = Vec::new();
            let _ = stream.read_to_end(&mut sink);
        }
    }

    fn slot() -> &'static Mutex<Option<RunningNode>> {
        static NODE: OnceLock<Mutex<Option<RunningNode>>> = OnceLock::new();
        NODE.get_or_init(|| Mutex::new(None))
    }

    pub fn start(
        state_dir: PathBuf,
        hostname: String,
        control_url: String,
    ) -> Result<StartedProxy, String> {
        // Stop any existing node first so two nodes never share the same state directory.
        stop()?;

        storage::prepare_state_dir(&state_dir).map_err(|_| NOT_RUNNING.to_string())?;

        let dir_c = CString::new(state_dir.to_string_lossy().as_bytes())
            .map_err(|_| NOT_RUNNING.to_string())?;
        let host_c = CString::new(hostname).map_err(|_| NOT_RUNNING.to_string())?;
        let control_c = if control_url.trim().is_empty() {
            None
        } else {
            Some(CString::new(control_url.trim()).map_err(|_| NOT_RUNNING.to_string())?)
        };

        // SAFETY: libtailscale's C API with pointers valid across each call.
        let sd = unsafe { tailscale_new() };
        if sd < 0 {
            return Err(NOT_RUNNING.to_string());
        }

        let setup = (|| -> Result<(String, String), String> {
            unsafe {
                if tailscale_set_dir(sd, dir_c.as_ptr()) != 0 {
                    return Err(NOT_RUNNING.to_string());
                }
                if tailscale_set_hostname(sd, host_c.as_ptr()) != 0 {
                    return Err(NOT_RUNNING.to_string());
                }
                if let Some(ref url) = control_c
                    && tailscale_set_control_url(sd, url.as_ptr()) != 0
                {
                    return Err(NOT_RUNNING.to_string());
                }
                if tailscale_set_ephemeral(sd, 0) != 0 {
                    return Err(NOT_RUNNING.to_string());
                }
                if tailscale_set_logfd(sd, -1) != 0 {
                    return Err(NOT_RUNNING.to_string());
                }
                if tailscale_start(sd) != 0 {
                    return Err(NOT_RUNNING.to_string());
                }
                let mut addr = [0 as c_char; 128];
                let mut proxy_cred = [0 as c_char; 33];
                let mut local_api_cred = [0 as c_char; 33];
                if tailscale_loopback(
                    sd,
                    addr.as_mut_ptr(),
                    addr.len(),
                    proxy_cred.as_mut_ptr(),
                    local_api_cred.as_mut_ptr(),
                ) != 0
                {
                    return Err(NOT_RUNNING.to_string());
                }
                Ok((c_text(&addr), c_text(&local_api_cred)))
            }
        })();

        let (loopback_addr, local_api_cred) = match setup {
            Ok(v) => v,
            Err(err) => {
                unsafe {
                    tailscale_close(sd);
                }
                return Err(err);
            }
        };

        let closing = Arc::new(AtomicBool::new(false));
        let dialer = Arc::new(LibtailscaleDialer {
            sd,
            closing: closing.clone(),
        });
        let proxy = match LoopbackProxy::start(dialer) {
            Ok(p) => p,
            Err(_) => {
                unsafe {
                    tailscale_close(sd);
                }
                return Err(NOT_RUNNING.to_string());
            }
        };

        let started = StartedProxy {
            proxy_url: proxy.proxy_url(),
            secret: proxy.secret().to_string(),
        };

        let up_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let up_error_thread = up_error.clone();
        let closing_thread = closing.clone();
        let _ = thread::Builder::new()
            .name("nsh-tailnet-up".into())
            .spawn(move || {
                // tailscale_up brings the node up (publishing AuthURL if login is needed).
                // SAFETY: libtailscale's Go runtime retains its *server pointer until Up returns.
                let code = unsafe { tailscale_up(sd) };
                if code != 0 && !closing_thread.load(Ordering::SeqCst) {
                    let mut guard = up_error_thread.lock().expect("up_error");
                    *guard = Some(NOT_RUNNING.to_string());
                }
            });

        let running = RunningNode {
            sd,
            state_dir,
            loopback_addr,
            local_api_cred,
            closing,
            up_error,
            proxy: Some(proxy),
        };
        let mut guard = slot().lock().expect("node lock");
        *guard = Some(running);
        Ok(started)
    }

    pub fn status() -> Result<RuntimeStatus, String> {
        let guard = slot().lock().expect("node lock");
        let Some(ref node) = *guard else {
            return Ok(RuntimeStatus {
                backend_state: "Stopped".to_string(),
                auth_url: None,
                tailnet: None,
                error: None,
            });
        };
        if let Some(err) = node.up_error.lock().expect("up_error").clone() {
            return Ok(RuntimeStatus {
                backend_state: "Stopped".to_string(),
                auth_url: None,
                tailnet: None,
                error: Some(err),
            });
        }
        let mut json_ptr: *mut c_char = std::ptr::null_mut();
        // SAFETY: node.sd is valid while holding the mutex; tailscale_status_json allocates json_ptr.
        let code = unsafe { tailscale_status_json(node.sd, &mut json_ptr) };
        if code != 0 || json_ptr.is_null() {
            return Err(NOT_RUNNING.to_string());
        }
        let json_str = unsafe {
            let text = CStr::from_ptr(json_ptr).to_string_lossy().into_owned();
            libc::free(json_ptr as *mut c_void);
            text
        };
        let parsed = parse_status_json(&json_str).map_err(|_| NOT_RUNNING.to_string())?;
        Ok(RuntimeStatus::from(parsed))
    }

    pub fn stop() -> Result<(), String> {
        let existing = {
            let mut guard = slot().lock().expect("node lock");
            guard.take()
        };
        if let Some(node) = existing {
            node.stop_and_close();
        }
        Ok(())
    }

    pub fn log_out(state_dir: PathBuf) -> Result<(), String> {
        let existing = {
            let mut guard = slot().lock().expect("node lock");
            guard.take()
        };
        let dir_to_remove = if let Some(node) = existing {
            let dir = node.state_dir.clone();
            node.try_logout_local_api();
            node.stop_and_close();
            dir
        } else {
            state_dir
        };
        storage::remove_state_dir(&dir_to_remove).map_err(|_| NOT_RUNNING.to_string())
    }

    pub fn drop_session() -> Result<(), String> {
        let guard = slot().lock().expect("node lock");
        if let Some(ref node) = *guard
            && let Some(ref proxy) = node.proxy
        {
            proxy.drop_streams();
        }
        Ok(())
    }
}

pub use imp::{drop_session, log_out, start, status, stop};

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn runtime_status_converts_from_parsed_status() {
        let parsed = ParsedStatus {
            backend_state: "Running".into(),
            auth_url: None,
            tailnet: Some("example.ts.net".into()),
        };
        assert_eq!(
            RuntimeStatus::from(parsed),
            RuntimeStatus {
                backend_state: "Running".into(),
                auth_url: None,
                tailnet: Some("example.ts.net".into()),
                error: None,
            }
        );
    }

    #[test]
    fn format_dial_addr_brackets_ipv6_and_leaves_ipv4_and_dns_unbracketed() {
        assert_eq!(
            format_dial_addr("mac.example.ts.net", 443),
            "mac.example.ts.net:443"
        );
        assert_eq!(format_dial_addr("100.64.0.1", 7480), "100.64.0.1:7480");
        assert_eq!(
            format_dial_addr("fd7a:115c:a1e0::1", 443),
            "[fd7a:115c:a1e0::1]:443"
        );
    }

    #[test]
    fn base64_encodes_local_api_basic_credentials() {
        assert_eq!(base64(b":abc"), "OmFiYw==");
        assert_eq!(base64(b":a"), "OmE=");
        assert_eq!(base64(b":ab"), "OmFi");
        assert_eq!(base64(b""), "");
    }

    #[cfg(not(tailnet_linked))]
    #[test]
    fn not_linked_fallback_reports_stopped_refuses_start_with_d2_word_and_clears_state_on_logout() {
        assert!(!is_linked());

        let base = std::env::temp_dir().join(format!(
            "nsh-tailnet-fallback-{}",
            std::process::id()
        ));
        let state_dir = base.join("tailscale");
        fs::create_dir_all(&state_dir).expect("create state dir");
        fs::write(state_dir.join("tailscaled.state"), b"{}").expect("write state file");

        let start_err = start(
            state_dir.clone(),
            "operad-test".into(),
            "https://controlplane.tailscale.com".into(),
        )
        .expect_err("start must fail when libtailscale is not linked");
        assert_eq!(start_err, NOT_RUNNING);

        assert_eq!(
            status().expect("status"),
            RuntimeStatus {
                backend_state: "Stopped".into(),
                auth_url: None,
                tailnet: None,
                error: None,
            }
        );

        assert!(stop().is_ok());
        assert!(drop_session().is_ok());

        // log_out removes stored node state and succeeds again when already absent.
        assert!(log_out(state_dir.clone()).is_ok());
        assert!(!state_dir.exists());
        assert!(log_out(state_dir).is_ok());

        let _ = fs::remove_dir_all(&base);
    }
}
