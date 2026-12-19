//! Authenticated loopback HTTP/1.1 + SSE forwarder.
//!
//! Native Shell's iOS `fetch` (`NSURLSession`) has no SOCKS proxy hook, so the
//! module binds an ephemeral listener on `127.0.0.1:0` guarded by a fresh
//! 256-bit per-node secret (`X-Nsh-Tailnet-Secret`). Every request without
//! the exact secret (checked in constant time) receives `403 Forbidden` before
//! any dial happens. Valid requests have the proxy headers stripped, `Host`
//! rewritten to `X-Nsh-Tailnet-Target`, and are forwarded through
//! `tailscale_dial` (with TLS via `rustls` + `webpki-roots` for `https://`),
//! streaming response bytes back immediately so server-sent events work with
//! zero buffering.

use std::io::{self, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};

use rustls::pki_types::ServerName;
use rustls::{ClientConfig, ClientConnection, RootCertStore, StreamOwned};

pub const SECRET_HEADER: &str = "x-nsh-tailnet-secret";
pub const TARGET_HEADER: &str = "x-nsh-tailnet-target";

const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_HEADERS: usize = 128;
const STREAM_CHUNK_BYTES: usize = 8 * 1024;

/// A bidirectional upstream byte stream (a `tailscale_dial` socketpair fd or a test TCP socket).
pub trait UpstreamStream: Read + Write + Send {}
impl<T: Read + Write + Send> UpstreamStream for T {}

/// An opened upstream connection and a thread-safe cancel handle that closes it.
pub struct DialedUpstream {
    pub stream: Box<dyn UpstreamStream>,
    pub cancel: Arc<dyn Fn() + Send + Sync>,
}

/// Dials a tailnet `(host, port)` pair. Production uses `tailscale_dial`; tests inject a fake.
pub trait UpstreamDialer: Send + Sync {
    fn dial(&self, host: &str, port: u16) -> io::Result<DialedUpstream>;
}

/// Parsed upstream origin from `X-Nsh-Tailnet-Target`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForwardTarget {
    pub https: bool,
    pub host: String,
    pub port: u16,
    pub host_header: String,
}

/// Parses `http://host[:port]` or `https://host[:port]` (including `[ipv6]` literals).
pub fn parse_target(raw: &str) -> Result<ForwardTarget, &'static str> {
    let trimmed = raw.trim();
    let (https, rest) = if let Some(r) = trimmed.strip_prefix("https://") {
        (true, r)
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        (false, r)
    } else {
        return Err("target must start with http:// or https://");
    };
    if rest.is_empty()
        || rest
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f || matches!(b, b'/' | b'?' | b'#' | b'@' | b'\\'))
    {
        return Err("target contains invalid characters");
    }

    let default_port = if https { 443 } else { 80 };
    let (host, port, host_header) = if let Some(after_open) = rest.strip_prefix('[') {
        let Some(close_idx) = after_open.find(']') else {
            return Err("unclosed IPv6 literal");
        };
        let ipv6 = &after_open[..close_idx];
        if ipv6.is_empty() {
            return Err("empty IPv6 host");
        }
        let tail = &after_open[close_idx + 1..];
        let port = if tail.is_empty() {
            default_port
        } else if let Some(port_str) = tail.strip_prefix(':') {
            parse_port(port_str)?
        } else {
            return Err("unexpected characters after IPv6 literal");
        };
        let header = if port == default_port {
            format!("[{ipv6}]")
        } else {
            format!("[{ipv6}]:{port}")
        };
        (ipv6.to_string(), port, header)
    } else {
        let (host_part, port) = match rest.rsplit_once(':') {
            Some((h, p)) if !h.contains(':') => (h, parse_port(p)?),
            Some(_) => return Err("IPv6 host must be bracketed"),
            None => (rest, default_port),
        };
        if host_part.is_empty() {
            return Err("empty host");
        }
        let header = if port == default_port {
            host_part.to_string()
        } else {
            format!("{host_part}:{port}")
        };
        (host_part.to_string(), port, header)
    };

    Ok(ForwardTarget {
        https,
        host,
        port,
        host_header,
    })
}

fn parse_port(raw: &str) -> Result<u16, &'static str> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return Err("invalid port");
    }
    let port: u16 = raw.parse().map_err(|_| "port out of range")?;
    if port == 0 {
        return Err("port must be non-zero");
    }
    Ok(port)
}

/// Generates a fresh 256-bit hex secret via OS CSPRNG.
pub fn generate_secret() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| io::Error::other(format!("random secret: {e}")))?;
    let mut out = String::with_capacity(64);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    Ok(out)
}

/// Constant-time equality comparison for secrets.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Whether a request is an SSE stream (`Accept: text/event-stream` or `/events` path).
pub fn is_stream_request(path: &str, headers: &[(String, String)]) -> bool {
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("accept")
            && value.to_ascii_lowercase().contains("text/event-stream")
        {
            return true;
        }
    }
    let before_query = path.split('?').next().unwrap_or("");
    before_query.ends_with("/events")
}

/// Default `rustls::ClientConfig` using the `ring` crypto provider and Mozilla's
/// `webpki-roots` (which includes Let's Encrypt roots used by `*.ts.net`).
pub fn default_tls_config() -> Arc<ClientConfig> {
    static CONFIG: OnceLock<Arc<ClientConfig>> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            let roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            let provider = Arc::new(rustls::crypto::ring::default_provider());
            let config = ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .expect("default TLS protocol versions")
                .with_root_certificates(roots)
                .with_no_client_auth();
            Arc::new(config)
        })
        .clone()
}

struct ActiveConnection {
    id: u64,
    is_stream: bool,
    cancel: Arc<dyn Fn() + Send + Sync>,
}

struct ProxyShared {
    secret: String,
    dialer: Arc<dyn UpstreamDialer>,
    tls_config: Arc<ClientConfig>,
    shutdown: AtomicBool,
    next_id: AtomicU64,
    connections: Mutex<Vec<ActiveConnection>>,
}

impl ProxyShared {
    fn register(&self, is_stream: bool, cancel: Arc<dyn Fn() + Send + Sync>) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut guard = self.connections.lock().expect("connections lock");
        guard.push(ActiveConnection {
            id,
            is_stream,
            cancel,
        });
        id
    }

    fn unregister(&self, id: u64) {
        let mut guard = self.connections.lock().expect("connections lock");
        guard.retain(|entry| entry.id != id);
    }

    fn cancel_streams(&self) {
        let cancels: Vec<Arc<dyn Fn() + Send + Sync>> = {
            let mut guard = self.connections.lock().expect("connections lock");
            let mut list = Vec::new();
            guard.retain(|entry| {
                if entry.is_stream {
                    list.push(entry.cancel.clone());
                    false
                } else {
                    true
                }
            });
            list
        };
        for cancel in cancels {
            cancel();
        }
    }

    fn cancel_all(&self) {
        let cancels: Vec<Arc<dyn Fn() + Send + Sync>> = {
            let mut guard = self.connections.lock().expect("connections lock");
            guard.drain(..).map(|entry| entry.cancel).collect()
        };
        for cancel in cancels {
            cancel();
        }
    }
}

/// Running loopback forwarder bound on `127.0.0.1:<port>`.
pub struct LoopbackProxy {
    addr: SocketAddr,
    shared: Arc<ProxyShared>,
    accept_thread: Option<JoinHandle<()>>,
}

impl LoopbackProxy {
    /// Starts the proxy on an ephemeral loopback port with default Mozilla roots.
    pub fn start(dialer: Arc<dyn UpstreamDialer>) -> io::Result<Self> {
        Self::start_with_tls(dialer, default_tls_config())
    }

    /// Starts the proxy with a custom TLS configuration (used by TLS unit tests).
    pub fn start_with_tls(
        dialer: Arc<dyn UpstreamDialer>,
        tls_config: Arc<ClientConfig>,
    ) -> io::Result<Self> {
        let secret = generate_secret()?;
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let shared = Arc::new(ProxyShared {
            secret,
            dialer,
            tls_config,
            shutdown: AtomicBool::new(false),
            next_id: AtomicU64::new(1),
            connections: Mutex::new(Vec::new()),
        });
        let accept_shared = shared.clone();
        let accept_thread = thread::Builder::new()
            .name("nsh-tailnet-proxy".into())
            .spawn(move || accept_loop(listener, accept_shared))?;
        Ok(Self {
            addr,
            shared,
            accept_thread: Some(accept_thread),
        })
    }

    pub fn proxy_url(&self) -> String {
        format!("http://{}", self.addr)
    }

    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn secret(&self) -> &str {
        &self.shared.secret
    }

    /// Closes only active SSE stream connections, leaving in-flight non-stream requests alone.
    pub fn drop_streams(&self) {
        self.shared.cancel_streams();
    }

    /// Stops accepting new connections and closes every active proxied connection.
    pub fn shutdown(mut self) {
        self.shutdown_inner();
    }

    fn shutdown_inner(&mut self) {
        if self.shared.shutdown.swap(true, Ordering::SeqCst) {
            return;
        }
        // Wake the blocking accept() call immediately without polling.
        let _ = TcpStream::connect(self.addr);
        self.shared.cancel_all();
        if let Some(handle) = self.accept_thread.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for LoopbackProxy {
    fn drop(&mut self) {
        self.shutdown_inner();
    }
}

fn accept_loop(listener: TcpListener, shared: Arc<ProxyShared>) {
    for incoming in listener.incoming() {
        if shared.shutdown.load(Ordering::SeqCst) {
            break;
        }
        let Ok(stream) = incoming else {
            if shared.shutdown.load(Ordering::SeqCst) {
                break;
            }
            continue;
        };
        let _ = stream.set_nodelay(true);
        let conn_shared = shared.clone();
        let _ = thread::Builder::new()
            .name("nsh-tailnet-conn".into())
            .spawn(move || handle_connection(stream, conn_shared));
    }
}

fn write_simple_response(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
    let _ = stream.shutdown(Shutdown::Both);
}

enum BodyFraming {
    Empty,
    ContentLength(usize),
    Chunked,
}

fn is_hop_or_proxy_header(name: &str) -> bool {
    name.eq_ignore_ascii_case("host")
        || name.eq_ignore_ascii_case("connection")
        || name.eq_ignore_ascii_case("keep-alive")
        || name.eq_ignore_ascii_case("proxy-connection")
        || name.eq_ignore_ascii_case("proxy-authenticate")
        || name.eq_ignore_ascii_case("proxy-authorization")
        || name.eq_ignore_ascii_case(SECRET_HEADER)
        || name.eq_ignore_ascii_case(TARGET_HEADER)
}

fn handle_connection(mut local: TcpStream, shared: Arc<ProxyShared>) {
    if shared.shutdown.load(Ordering::SeqCst) {
        return;
    }

    // 1. Read HTTP request head up to \r\n\r\n.
    let mut buf = Vec::with_capacity(2048);
    let mut scratch = [0u8; 2048];
    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HEADER_BYTES {
            write_simple_response(&mut local, "431 Request Header Fields Too Large", "headers too large");
            return;
        }
        match local.read(&mut scratch) {
            Ok(0) => return,
            Ok(n) => buf.extend_from_slice(&scratch[..n]),
            Err(_) => return,
        }
    };

    // 2. Parse HTTP/1.x request.
    let mut raw_headers = [httparse::EMPTY_HEADER; MAX_HEADERS];
    let mut req = httparse::Request::new(&mut raw_headers);
    let parsed_len = match req.parse(&buf[..header_end]) {
        Ok(httparse::Status::Complete(len)) => len,
        _ => {
            write_simple_response(&mut local, "400 Bad Request", "bad request");
            return;
        }
    };

    let (Some(method), Some(path)) = (req.method, req.path) else {
        write_simple_response(&mut local, "400 Bad Request", "bad request");
        return;
    };
    let method = method.to_string();
    let path = path.to_string();

    let mut headers: Vec<(String, String)> = Vec::with_capacity(req.headers.len());
    let mut supplied_secret: Option<String> = None;
    let mut supplied_target: Option<String> = None;
    let mut content_length: Option<usize> = None;
    let mut chunked = false;

    for h in req.headers.iter() {
        let Ok(value) = std::str::from_utf8(h.value) else {
            write_simple_response(&mut local, "400 Bad Request", "invalid header encoding");
            return;
        };
        let value = value.trim();
        if h.name.eq_ignore_ascii_case(SECRET_HEADER) {
            supplied_secret = Some(value.to_string());
        } else if h.name.eq_ignore_ascii_case(TARGET_HEADER) {
            supplied_target = Some(value.to_string());
        } else {
            if h.name.eq_ignore_ascii_case("content-length") {
                match value.parse::<usize>() {
                    Ok(n) => content_length = Some(n),
                    Err(_) => {
                        write_simple_response(&mut local, "400 Bad Request", "invalid content-length");
                        return;
                    }
                }
            } else if h.name.eq_ignore_ascii_case("transfer-encoding")
                && value.to_ascii_lowercase().contains("chunked")
            {
                chunked = true;
            }
            headers.push((h.name.to_string(), value.to_string()));
        }
    }

    // 3. Enforce per-node secret before reading target or dialing.
    let authorized = supplied_secret
        .as_deref()
        .is_some_and(|s| constant_time_eq(s.as_bytes(), shared.secret.as_bytes()));
    if !authorized {
        write_simple_response(&mut local, "403 Forbidden", "forbidden");
        return;
    }

    // 4. Parse and validate upstream target.
    let target = match supplied_target.as_deref().map(parse_target) {
        Some(Ok(t)) => t,
        _ => {
            write_simple_response(&mut local, "400 Bad Request", "invalid target");
            return;
        }
    };

    let framing = if chunked {
        BodyFraming::Chunked
    } else if let Some(n) = content_length {
        if n > 0 {
            BodyFraming::ContentLength(n)
        } else {
            BodyFraming::Empty
        }
    } else {
        BodyFraming::Empty
    };
    let is_stream = is_stream_request(&path, &headers);
    let initial_body = &buf[parsed_len..];

    // 5. Dial upstream over tailnet. Any dial or TLS error closes the local
    // socket without an HTTP response so the client sees a transport error.
    let dialed = match shared.dialer.dial(&target.host, target.port) {
        Ok(d) => d,
        Err(_) => {
            let _ = local.shutdown(Shutdown::Both);
            return;
        }
    };

    let local_cancel_clone = local.try_clone().ok();
    let upstream_cancel = dialed.cancel.clone();
    let combined_cancel: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
        upstream_cancel();
        if let Some(ref sock) = local_cancel_clone {
            let _ = sock.shutdown(Shutdown::Both);
        }
    });
    let conn_id = shared.register(is_stream, combined_cancel.clone());

    // Build forwarded HTTP/1.1 request head.
    let mut forwarded = Vec::with_capacity(512);
    let _ = write!(&mut forwarded, "{method} {path} HTTP/1.1\r\n");
    let _ = write!(&mut forwarded, "Host: {}\r\n", target.host_header);
    forwarded.extend_from_slice(b"Connection: close\r\n");
    for (name, value) in &headers {
        if is_hop_or_proxy_header(name) {
            continue;
        }
        let _ = write!(&mut forwarded, "{name}: {value}\r\n");
    }
    forwarded.extend_from_slice(b"\r\n");

    let mut upstream: Box<dyn UpstreamStream> = if target.https {
        let Ok(server_name) = ServerName::try_from(target.host.clone()) else {
            shared.unregister(conn_id);
            combined_cancel();
            return;
        };
        let Ok(conn) = ClientConnection::new(shared.tls_config.clone(), server_name) else {
            shared.unregister(conn_id);
            combined_cancel();
            return;
        };
        let mut tls = StreamOwned::new(conn, dialed.stream);
        if tls.conn.complete_io(&mut tls.sock).is_err() {
            shared.unregister(conn_id);
            combined_cancel();
            return;
        }
        Box::new(tls)
    } else {
        dialed.stream
    };

    // 6. Send request head + body upstream.
    if send_request_body(&mut local, &mut *upstream, &forwarded, initial_body, framing).is_err() {
        shared.unregister(conn_id);
        combined_cancel();
        return;
    }

    // 7. Watch local socket for client abort/close (critical for SSE cancellation).
    let watcher_handle = local.try_clone().ok().and_then(|mut local_reader| {
        let cancel_on_abort = dialed.cancel.clone();
        thread::Builder::new()
            .name("nsh-tailnet-abort".into())
            .spawn(move || {
                let mut byte = [0u8; 1];
                // Once the request body is sent with Connection: close, the client sends
                // nothing more; read returns only when the client closes or aborts.
                let _ = local_reader.read(&mut byte);
                cancel_on_abort();
            })
            .ok()
    });

    // 8. Stream upstream response bytes directly to local socket without buffering.
    let mut chunk = [0u8; STREAM_CHUNK_BYTES];
    loop {
        match upstream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if local.write_all(&chunk[..n]).is_err() || local.flush().is_err() {
                    break;
                }
            }
            Err(_) => break,
        }
    }

    shared.unregister(conn_id);
    combined_cancel();
    drop(upstream);
    drop(local);
    if let Some(handle) = watcher_handle {
        let _ = handle.join();
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 4)
}

fn send_request_body(
    local: &mut TcpStream,
    upstream: &mut dyn UpstreamStream,
    head: &[u8],
    initial_body: &[u8],
    framing: BodyFraming,
) -> io::Result<()> {
    upstream.write_all(head)?;
    match framing {
        BodyFraming::Empty => {}
        BodyFraming::ContentLength(total) => {
            let first = initial_body.len().min(total);
            if first > 0 {
                upstream.write_all(&initial_body[..first])?;
            }
            let mut remaining = total - first;
            let mut buf = [0u8; STREAM_CHUNK_BYTES];
            while remaining > 0 {
                let want = remaining.min(buf.len());
                let n = local.read(&mut buf[..want])?;
                if n == 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "truncated request body",
                    ));
                }
                upstream.write_all(&buf[..n])?;
                remaining -= n;
            }
        }
        BodyFraming::Chunked => {
            forward_chunked_body(local, upstream, initial_body)?;
        }
    }
    upstream.flush()
}

fn forward_chunked_body(
    local: &mut TcpStream,
    upstream: &mut dyn UpstreamStream,
    initial_body: &[u8],
) -> io::Result<()> {
    let mut reader = PrefixedReader {
        prefix: initial_body,
        offset: 0,
        inner: local,
    };
    loop {
        let line = read_crlf_line(&mut reader)?;
        upstream.write_all(&line)?;
        let size_str = std::str::from_utf8(&line)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid chunk size"))?
            .trim()
            .split(';')
            .next()
            .unwrap_or("");
        let chunk_size = usize::from_str_radix(size_str, 16)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid hex chunk size"))?;
        if chunk_size == 0 {
            // Forward optional trailers up to the terminating blank line.
            loop {
                let trailer = read_crlf_line(&mut reader)?;
                upstream.write_all(&trailer)?;
                if trailer == b"\r\n" {
                    return Ok(());
                }
            }
        }
        let mut remaining = chunk_size + 2; // chunk data + trailing \r\n
        let mut buf = [0u8; STREAM_CHUNK_BYTES];
        while remaining > 0 {
            let want = remaining.min(buf.len());
            let n = reader.read(&mut buf[..want])?;
            if n == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "truncated chunked body",
                ));
            }
            upstream.write_all(&buf[..n])?;
            remaining -= n;
        }
    }
}

struct PrefixedReader<'a> {
    prefix: &'a [u8],
    offset: usize,
    inner: &'a mut TcpStream,
}

impl Read for PrefixedReader<'_> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.offset < self.prefix.len() {
            let n = (self.prefix.len() - self.offset).min(out.len());
            out[..n].copy_from_slice(&self.prefix[self.offset..self.offset + n]);
            self.offset += n;
            return Ok(n);
        }
        self.inner.read(out)
    }
}

fn read_crlf_line(reader: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut line = Vec::with_capacity(32);
    let mut byte = [0u8; 1];
    loop {
        let n = reader.read(&mut byte)?;
        if n == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "unexpected EOF in chunked body",
            ));
        }
        line.push(byte[0]);
        if line.len() > 8192 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "chunk line too long"));
        }
        if line.ends_with(b"\r\n") {
            return Ok(line);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    /// Test dialer that connects to a local mock upstream TCP server.
    struct DirectTcpDialer {
        override_addr: SocketAddr,
        dialed: Mutex<Vec<(String, u16)>>,
    }

    impl DirectTcpDialer {
        fn new(override_addr: SocketAddr) -> Self {
            Self {
                override_addr,
                dialed: Mutex::new(Vec::new()),
            }
        }
    }

    impl UpstreamDialer for DirectTcpDialer {
        fn dial(&self, host: &str, port: u16) -> io::Result<DialedUpstream> {
            self.dialed
                .lock()
                .expect("dialed")
                .push((host.to_string(), port));
            let stream = TcpStream::connect(self.override_addr)?;
            let cancel_clone = stream.try_clone()?;
            Ok(DialedUpstream {
                stream: Box::new(stream),
                cancel: Arc::new(move || {
                    let _ = cancel_clone.shutdown(Shutdown::Both);
                }),
            })
        }
    }

    struct FailingDialer;

    impl UpstreamDialer for FailingDialer {
        fn dial(&self, _host: &str, _port: u16) -> io::Result<DialedUpstream> {
            Err(io::Error::new(io::ErrorKind::ConnectionRefused, "tailnet unreachable"))
        }
    }

    fn send_raw_http(addr: SocketAddr, request: &str) -> String {
        let mut client = TcpStream::connect(addr).expect("connect proxy");
        client.write_all(request.as_bytes()).expect("write request");
        client.flush().expect("flush");
        let mut response = String::new();
        client.read_to_string(&mut response).expect("read response");
        response
    }

    #[test]
    fn proxy_headers_use_the_nsh_names() {
        assert_eq!(SECRET_HEADER, "x-nsh-tailnet-secret");
        assert_eq!(TARGET_HEADER, "x-nsh-tailnet-target");
    }

    #[test]
    fn target_parser_validates_http_https_and_ipv6() {
        assert_eq!(
            parse_target("https://node.example.ts.net"),
            Ok(ForwardTarget {
                https: true,
                host: "node.example.ts.net".into(),
                port: 443,
                host_header: "node.example.ts.net".into(),
            })
        );
        assert_eq!(
            parse_target("https://100.64.0.1:7480"),
            Ok(ForwardTarget {
                https: true,
                host: "100.64.0.1".into(),
                port: 7480,
                host_header: "100.64.0.1:7480".into(),
            })
        );
        assert_eq!(
            parse_target("http://[fd7a:115c:a1e0::1]:8766"),
            Ok(ForwardTarget {
                https: false,
                host: "fd7a:115c:a1e0::1".into(),
                port: 8766,
                host_header: "[fd7a:115c:a1e0::1]:8766".into(),
            })
        );
        assert!(parse_target("ftp://node.example.ts.net").is_err());
        assert!(parse_target("https://node.example.ts.net/api/status").is_err());
        assert!(parse_target("https://user@node.example.ts.net").is_err());
        assert!(parse_target("https://node.example.ts.net\r\nX-Injected: 1").is_err());
    }

    #[test]
    fn rejects_missing_or_wrong_secret_with_403_before_dialling() {
        let dialed = Arc::new(Mutex::new(Vec::<(String, u16)>::new()));
        struct RecordingFailingDialer(Arc<Mutex<Vec<(String, u16)>>>);
        impl UpstreamDialer for RecordingFailingDialer {
            fn dial(&self, host: &str, port: u16) -> io::Result<DialedUpstream> {
                self.0.lock().unwrap().push((host.to_string(), port));
                Err(io::Error::new(io::ErrorKind::ConnectionRefused, "should not dial"))
            }
        }
        let proxy = LoopbackProxy::start(Arc::new(RecordingFailingDialer(dialed.clone())))
            .expect("start proxy");

        let no_secret = send_raw_http(
            proxy.addr(),
            "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Nsh-Tailnet-Target: http://node.example.ts.net\r\n\r\n",
        );
        assert!(no_secret.starts_with("HTTP/1.1 403 Forbidden"));

        let wrong_secret = send_raw_http(
            proxy.addr(),
            "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Nsh-Tailnet-Secret: wrong\r\nX-Nsh-Tailnet-Target: http://node.example.ts.net\r\n\r\n",
        );
        assert!(wrong_secret.starts_with("HTTP/1.1 403 Forbidden"));
        assert!(
            dialed.lock().unwrap().is_empty(),
            "unauthorized request must never dial upstream"
        );
        proxy.shutdown();
    }

    #[test]
    fn forwards_request_strips_proxy_headers_rewrites_host_and_preserves_body() {
        let upstream = TcpListener::bind("127.0.0.1:0").expect("bind mock");
        let upstream_addr = upstream.local_addr().unwrap();
        let (tx, rx) = mpsc::channel::<String>();

        let server_thread = thread::spawn(move || {
            let (mut sock, _) = upstream.accept().expect("accept");
            let mut received = Vec::new();
            let mut buf = [0u8; 1024];
            while !received.ends_with(b"{\"text\":\"hi\"}") {
                let n = sock.read(&mut buf).expect("read");
                if n == 0 {
                    break;
                }
                received.extend_from_slice(&buf[..n]);
            }
            tx.send(String::from_utf8(received).unwrap()).unwrap();
            let reply = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 13\r\nConnection: close\r\n\r\n{\"items\":[]}\n";
            sock.write_all(reply.as_bytes()).unwrap();
            sock.flush().unwrap();
        });

        let dialer = Arc::new(DirectTcpDialer::new(upstream_addr));
        let proxy = LoopbackProxy::start(dialer.clone()).expect("start proxy");

        let body = "{\"text\":\"hi\"}";
        let request = format!(
            "POST /api/items HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer tok123\r\nContent-Type: application/json\r\nContent-Length: {}\r\nX-Nsh-Tailnet-Secret: {}\r\nX-Nsh-Tailnet-Target: http://node.example.ts.net:8766\r\n\r\n{body}",
            proxy.addr(),
            body.len(),
            proxy.secret(),
        );
        let response = send_raw_http(proxy.addr(), &request);
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.ends_with("{\"items\":[]}\n"));

        let seen = rx.recv().expect("received upstream request");
        assert!(seen.starts_with("POST /api/items HTTP/1.1\r\n"));
        assert!(seen.contains("Host: node.example.ts.net:8766\r\n"));
        assert!(seen.contains("Authorization: Bearer tok123\r\n"));
        assert!(!seen.to_ascii_lowercase().contains(SECRET_HEADER));
        assert!(!seen.to_ascii_lowercase().contains(TARGET_HEADER));
        assert!(!seen.contains(proxy.secret()));
        assert_eq!(
            *dialer.dialed.lock().unwrap(),
            vec![("node.example.ts.net".to_string(), 8766)]
        );

        server_thread.join().unwrap();
        proxy.shutdown();
    }

    #[test]
    fn streams_sse_events_immediately_and_drop_streams_cancels_only_streams() {
        let upstream = TcpListener::bind("127.0.0.1:0").expect("bind mock");
        let upstream_addr = upstream.local_addr().unwrap();
        let (send_second_tx, send_second_rx) = mpsc::channel::<()>();
        let (stream_closed_tx, stream_closed_rx) = mpsc::channel::<()>();

        let server_thread = thread::spawn(move || {
            let (mut sock, _) = upstream.accept().expect("accept sse");
            // Read request headers.
            let mut req = Vec::new();
            let mut buf = [0u8; 512];
            while find_header_end(&req).is_none() {
                let n = sock.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                req.extend_from_slice(&buf[..n]);
            }
            sock.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
            )
            .unwrap();
            sock.write_all(b"id: 1\ndata: {\"type\":\"output\",\"from\":0,\"text\":\"hello\"}\n\n")
                .unwrap();
            sock.flush().unwrap();

            // Wait until test confirms first event arrived BEFORE second is sent.
            send_second_rx.recv().unwrap();
            sock.write_all(b"id: 2\ndata: {\"type\":\"output\",\"from\":5,\"text\":\" world\"}\n\n")
                .unwrap();
            sock.flush().unwrap();

            // Block until drop_streams() closes the connection.
            let mut wait = [0u8; 16];
            let _ = sock.read(&mut wait);
            let _ = stream_closed_tx.send(());
        });

        let dialer = Arc::new(DirectTcpDialer::new(upstream_addr));
        let proxy = LoopbackProxy::start(dialer).expect("start proxy");

        let mut client = TcpStream::connect(proxy.addr()).expect("connect sse");
        let request = format!(
            "GET /api/events HTTP/1.1\r\nHost: {}\r\nAccept: text/event-stream\r\nLast-Event-ID: 0\r\nX-Nsh-Tailnet-Secret: {}\r\nX-Nsh-Tailnet-Target: http://node.example.ts.net\r\n\r\n",
            proxy.addr(),
            proxy.secret(),
        );
        client.write_all(request.as_bytes()).unwrap();
        client.flush().unwrap();

        // First SSE event must arrive immediately before the server sends the second event.
        let mut received = String::new();
        let mut buf = [0u8; 1024];
        while !received.contains("hello") {
            let n = client.read(&mut buf).unwrap();
            assert!(n > 0, "stream closed before first event");
            received.push_str(&String::from_utf8_lossy(&buf[..n]));
        }
        assert!(received.contains("id: 1"));

        // Release second event and confirm it streams immediately too.
        send_second_tx.send(()).unwrap();
        while !received.contains("world") {
            let n = client.read(&mut buf).unwrap();
            assert!(n > 0, "stream closed before second event");
            received.push_str(&String::from_utf8_lossy(&buf[..n]));
        }
        assert!(received.contains("id: 2"));

        // drop_streams() must terminate the live SSE connection immediately.
        proxy.drop_streams();
        let mut tail = Vec::new();
        let _ = client.read_to_end(&mut tail);
        stream_closed_rx.recv().expect("upstream stream closed on drop_streams");

        server_thread.join().unwrap();
        proxy.shutdown();
    }

    #[test]
    fn dial_failure_closes_connection_without_http_status() {
        let proxy = LoopbackProxy::start(Arc::new(FailingDialer)).expect("start proxy");
        let request = format!(
            "GET /api/status HTTP/1.1\r\nHost: {}\r\nX-Nsh-Tailnet-Secret: {}\r\nX-Nsh-Tailnet-Target: http://node.example.ts.net\r\n\r\n",
            proxy.addr(),
            proxy.secret(),
        );
        let response = send_raw_http(proxy.addr(), &request);
        assert!(
            response.is_empty(),
            "dial failure must drop the socket without an HTTP response, got: {response:?}"
        );
        proxy.shutdown();
    }

    #[test]
    fn rejects_invalid_target_with_400() {
        let proxy = LoopbackProxy::start(Arc::new(FailingDialer)).expect("start proxy");
        let request = format!(
            "GET /api/status HTTP/1.1\r\nHost: {}\r\nX-Nsh-Tailnet-Secret: {}\r\nX-Nsh-Tailnet-Target: ftp://node.example.ts.net\r\n\r\n",
            proxy.addr(),
            proxy.secret(),
        );
        let response = send_raw_http(proxy.addr(), &request);
        assert!(response.starts_with("HTTP/1.1 400 Bad Request"));
        proxy.shutdown();
    }

    #[test]
    fn drop_streams_leaves_non_stream_request_alive() {
        let upstream = TcpListener::bind("127.0.0.1:0").expect("bind mock");
        let upstream_addr = upstream.local_addr().unwrap();
        let (in_flight_tx, in_flight_rx) = mpsc::channel::<()>();
        let (finish_tx, finish_rx) = mpsc::channel::<()>();

        let server_thread = thread::spawn(move || {
            let (mut sock, _) = upstream.accept().expect("accept post");
            let mut req = Vec::new();
            let mut buf = [0u8; 512];
            while find_header_end(&req).is_none() {
                let n = sock.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                req.extend_from_slice(&buf[..n]);
            }
            in_flight_tx.send(()).unwrap();
            finish_rx.recv().unwrap();
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .unwrap();
            sock.flush().unwrap();
        });

        let dialer = Arc::new(DirectTcpDialer::new(upstream_addr));
        let proxy = LoopbackProxy::start(dialer).expect("start proxy");

        let addr = proxy.addr();
        let secret = proxy.secret().to_string();
        let client_thread = thread::spawn(move || {
            send_raw_http(
                addr,
                &format!(
                    "POST /api/items/1 HTTP/1.1\r\nHost: {addr}\r\nX-Nsh-Tailnet-Secret: {secret}\r\nX-Nsh-Tailnet-Target: http://node.example.ts.net\r\n\r\n"
                ),
            )
        });

        in_flight_rx.recv().unwrap();
        // Dropping streams must NOT cancel this non-stream POST request.
        proxy.drop_streams();
        finish_tx.send(()).unwrap();

        let response = client_thread.join().unwrap();
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.ends_with("ok"));

        server_thread.join().unwrap();
        proxy.shutdown();
    }

    #[test]
    fn client_close_immediately_cancels_upstream_sse() {
        let upstream = TcpListener::bind("127.0.0.1:0").expect("bind mock");
        let upstream_addr = upstream.local_addr().unwrap();
        let (upstream_eof_tx, upstream_eof_rx) = mpsc::channel::<()>();

        let server_thread = thread::spawn(move || {
            let (mut sock, _) = upstream.accept().expect("accept sse");
            let mut req = Vec::new();
            let mut buf = [0u8; 512];
            while find_header_end(&req).is_none() {
                let n = sock.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                req.extend_from_slice(&buf[..n]);
            }
            sock.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: 1\n\n",
            )
            .unwrap();
            sock.flush().unwrap();
            let mut wait = [0u8; 16];
            let _ = sock.read(&mut wait);
            let _ = upstream_eof_tx.send(());
        });

        let dialer = Arc::new(DirectTcpDialer::new(upstream_addr));
        let proxy = LoopbackProxy::start(dialer).expect("start proxy");

        let mut client = TcpStream::connect(proxy.addr()).expect("connect sse");
        let request = format!(
            "GET /api/events HTTP/1.1\r\nHost: {}\r\nAccept: text/event-stream\r\nX-Nsh-Tailnet-Secret: {}\r\nX-Nsh-Tailnet-Target: http://node.example.ts.net\r\n\r\n",
            proxy.addr(),
            proxy.secret(),
        );
        client.write_all(request.as_bytes()).unwrap();
        client.flush().unwrap();

        let mut received = String::new();
        let mut buf = [0u8; 256];
        while !received.contains("data: 1") {
            let n = client.read(&mut buf).unwrap();
            received.push_str(&String::from_utf8_lossy(&buf[..n]));
        }
        // Client aborts/drops the connection.
        drop(client);
        upstream_eof_rx
            .recv()
            .expect("upstream stream saw EOF after client closed");

        server_thread.join().unwrap();
        proxy.shutdown();
    }

    #[test]
    fn https_target_initiates_tls_handshake_and_never_sends_plaintext_http() {
        let upstream = TcpListener::bind("127.0.0.1:0").expect("bind mock");
        let upstream_addr = upstream.local_addr().unwrap();
        let (first_bytes_tx, first_bytes_rx) = mpsc::channel::<Vec<u8>>();

        let server_thread = thread::spawn(move || {
            let (mut sock, _) = upstream.accept().expect("accept https");
            let mut buf = [0u8; 64];
            let n = sock.read(&mut buf).unwrap_or(0);
            first_bytes_tx.send(buf[..n].to_vec()).unwrap();
            // Send invalid non-TLS response so the TLS handshake fails.
            let _ = sock.write_all(b"HTTP/1.1 200 OK\r\n\r\n");
            let _ = sock.shutdown(Shutdown::Both);
        });

        let dialer = Arc::new(DirectTcpDialer::new(upstream_addr));
        let proxy = LoopbackProxy::start(dialer).expect("start proxy");

        let request = format!(
            "GET /api/status HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer secret-token\r\nX-Nsh-Tailnet-Secret: {}\r\nX-Nsh-Tailnet-Target: https://node.example.ts.net\r\n\r\n",
            proxy.addr(),
            proxy.secret(),
        );
        let response = send_raw_http(proxy.addr(), &request);
        // TLS handshake failure drops the local connection cleanly without an HTTP status.
        assert!(response.is_empty());

        let seen = first_bytes_rx.recv().unwrap();
        // First byte of a TLS ClientHello record is 0x16 (Handshake), never plaintext "GET ".
        assert!(seen.len() >= 3 && seen[0] == 0x16 && seen[1] == 0x03);
        assert!(!String::from_utf8_lossy(&seen).contains("secret-token"));

        server_thread.join().unwrap();
        proxy.shutdown();
    }

    #[test]
    fn forwards_chunked_request_body_to_upstream() {
        let upstream = TcpListener::bind("127.0.0.1:0").expect("bind mock");
        let upstream_addr = upstream.local_addr().unwrap();
        let (tx, rx) = mpsc::channel::<String>();

        let server_thread = thread::spawn(move || {
            let (mut sock, _) = upstream.accept().expect("accept chunked");
            let mut received = Vec::new();
            let mut buf = [0u8; 512];
            while !received.ends_with(b"0\r\n\r\n") {
                let n = sock.read(&mut buf).expect("read");
                if n == 0 {
                    break;
                }
                received.extend_from_slice(&buf[..n]);
            }
            tx.send(String::from_utf8(received).unwrap()).unwrap();
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .unwrap();
            sock.flush().unwrap();
        });

        let dialer = Arc::new(DirectTcpDialer::new(upstream_addr));
        let proxy = LoopbackProxy::start(dialer).expect("start proxy");

        let request = format!(
            "POST /api/items HTTP/1.1\r\nHost: {}\r\nTransfer-Encoding: chunked\r\nX-Nsh-Tailnet-Secret: {}\r\nX-Nsh-Tailnet-Target: http://node.example.ts.net\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n",
            proxy.addr(),
            proxy.secret(),
        );
        let response = send_raw_http(proxy.addr(), &request);
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.ends_with("ok"));

        let seen = rx.recv().unwrap();
        assert!(seen.contains("Transfer-Encoding: chunked\r\n"));
        assert!(seen.ends_with("5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n"));

        server_thread.join().unwrap();
        proxy.shutdown();
    }
}
