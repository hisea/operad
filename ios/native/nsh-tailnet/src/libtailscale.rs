//! libtailscale C FFI bindings and node lifecycle management.
//!
//! When built for iOS (`cfg(tailnet_linked)`), links `libtailscale_ios_sim_arm64.a`
//! or `libtailscale_ios.a`, runs the persistent userspace tsnet node in-process,
//! reads status via `tailscale_status_json` (tsnet's in-memory LocalAPI, resilient
//! to iOS reclaiming loopback listeners during suspension), and dials upstream
//! servers via `tailscale_dial` behind `LoopbackProxy`.

use std::path::PathBuf;

use crate::status::ParsedStatus;

/// Information returned when a tailnet node starts.
#[derive(Debug, Clone)]
pub struct StartedProxy {
    pub proxy_url: String,
    pub secret: String,
}

/// Snapshot of the node's backend state and any async `up()` error.
#[derive(Debug, Clone)]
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

#[cfg(not(tailnet_linked))]
mod imp {
    use super::*;
    use crate::storage;

    pub fn start(
        _state_dir: PathBuf,
        _hostname: String,
        _control_url: String,
    ) -> Result<StartedProxy, String> {
        Err("the tailnet node is not running".to_string())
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
        storage::remove_state_dir(&state_dir).map_err(|e| e.to_string())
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
    use std::thread::{self, JoinHandle};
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
        fn tailscale_errmsg(sd: c_int, buf: *mut c_char, buflen: usize) -> c_int;
    }

    fn errmsg(sd: c_int, step: &str) -> String {
        let mut buf = [0 as c_char; 512];
        // SAFETY: buf is valid writable memory of length buf.len().
        unsafe { tailscale_errmsg(sd, buf.as_mut_ptr(), buf.len()) };
        let message = unsafe { CStr::from_ptr(buf.as_ptr()) }
            .to_string_lossy()
            .into_owned();
        if message.is_empty() {
            format!("{step} failed")
        } else {
            format!("{step} failed: {message}")
        }
    }

    fn c_text(buf: &[c_char]) -> String {
        // SAFETY: libtailscale NUL-terminates output buffers.
        unsafe { CStr::from_ptr(buf.as_ptr()) }
            .to_string_lossy()
            .into_owned()
    }

    fn base64(input: &[u8]) -> String {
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

    struct LibtailscaleDialer {
        sd: c_int,
        closing: Arc<AtomicBool>,
    }

    impl UpstreamDialer for LibtailscaleDialer {
        fn dial(&self, host: &str, port: u16) -> io::Result<DialedUpstream> {
            if self.closing.load(Ordering::SeqCst) {
                return Err(io::Error::new(
                    io::ErrorKind::NotConnected,
                    "tailnet node is stopping",
                ));
            }
            let network = CString::new("tcp")
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
            let addr_str = if host.contains(':') {
                format!("[{host}]:{port}")
            } else {
                format!("{host}:{port}")
            };
            let addr = CString::new(addr_str)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
            let mut conn_fd: c_int = -1;
            // SAFETY: sd is an active handle until close(), pointers are NUL-terminated.
            let code = unsafe { tailscale_dial(self.sd, network.as_ptr(), addr.as_ptr(), &mut conn_fd) };
            if code != 0 || conn_fd < 0 {
                return Err(io::Error::other(errmsg(self.sd, "tailscale_dial")));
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
        up_thread: Option<JoinHandle<()>>,
        proxy: Option<LoopbackProxy>,
    }

    impl RunningNode {
        fn stop_and_close(mut self) {
            self.closing.store(true, Ordering::SeqCst);
            if let Some(proxy) = self.proxy.take() {
                proxy.shutdown();
            }
            // Closing sd unblocks any in-flight tailscale_up(sd) call.
            // SAFETY: sd is closed exactly once here.
            unsafe {
                tailscale_close(self.sd);
            }
            if let Some(handle) = self.up_thread.take() {
                let _ = handle.join();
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

        storage::prepare_state_dir(&state_dir)
            .map_err(|e| format!("state directory failed: {e}"))?;

        let dir_c = CString::new(state_dir.to_string_lossy().as_bytes())
            .map_err(|e| e.to_string())?;
        let host_c = CString::new(hostname).map_err(|e| e.to_string())?;
        let control_c = if control_url.trim().is_empty() {
            None
        } else {
            Some(CString::new(control_url.trim()).map_err(|e| e.to_string())?)
        };

        // SAFETY: libtailscale's C API with pointers valid across each call.
        let sd = unsafe { tailscale_new() };
        if sd < 0 {
            return Err("tailscale_new failed".to_string());
        }

        let setup = (|| -> Result<(String, String), String> {
            unsafe {
                if tailscale_set_dir(sd, dir_c.as_ptr()) != 0 {
                    return Err(errmsg(sd, "set_dir"));
                }
                if tailscale_set_hostname(sd, host_c.as_ptr()) != 0 {
                    return Err(errmsg(sd, "set_hostname"));
                }
                if let Some(ref url) = control_c
                    && tailscale_set_control_url(sd, url.as_ptr()) != 0
                {
                    return Err(errmsg(sd, "set_control_url"));
                }
                if tailscale_set_ephemeral(sd, 0) != 0 {
                    return Err(errmsg(sd, "set_ephemeral"));
                }
                if tailscale_set_logfd(sd, -1) != 0 {
                    return Err(errmsg(sd, "set_logfd"));
                }
                if tailscale_start(sd) != 0 {
                    return Err(errmsg(sd, "start"));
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
                    return Err(errmsg(sd, "loopback"));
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
            Err(err) => {
                unsafe {
                    tailscale_close(sd);
                }
                return Err(format!("loopback proxy failed: {err}"));
            }
        };

        let started = StartedProxy {
            proxy_url: proxy.proxy_url(),
            secret: proxy.secret().to_string(),
        };

        let up_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let up_error_thread = up_error.clone();
        let closing_thread = closing.clone();
        let up_thread = thread::Builder::new()
            .name("nsh-tailnet-up".into())
            .spawn(move || {
                // tailscale_up brings the node up (publishing AuthURL if login is needed)
                // and blocks until Running or tailscale_close(sd).
                // SAFETY: sd remains valid until stop_and_close joins this thread.
                let code = unsafe { tailscale_up(sd) };
                if code != 0 && !closing_thread.load(Ordering::SeqCst) {
                    let message = errmsg(sd, "up");
                    let mut guard = up_error_thread.lock().expect("up_error");
                    *guard = Some(message);
                }
            })
            .ok();

        let running = RunningNode {
            sd,
            state_dir,
            loopback_addr,
            local_api_cred,
            closing,
            up_error,
            up_thread,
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
            return Err(errmsg(node.sd, "status"));
        }
        let json_str = unsafe {
            let text = CStr::from_ptr(json_ptr).to_string_lossy().into_owned();
            libc::free(json_ptr as *mut c_void);
            text
        };
        let parsed = parse_status_json(&json_str)?;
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
        storage::remove_state_dir(&dir_to_remove)
            .map_err(|e| format!("remove state directory failed: {e}"))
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
