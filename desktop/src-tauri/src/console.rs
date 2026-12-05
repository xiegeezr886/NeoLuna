//! Requests to the console server (`scripts/console.js`). The server answers
//! its own page or a caller that presents the console header on the literal
//! loopback host; the shell is the latter. One connection per request, bounded
//! in time, and no HTTP dependency: the server is this project's own and its
//! answers are a few kilobytes of JSON.

use std::{
    fmt,
    io::{self, Read, Write},
    net::{SocketAddr, TcpStream},
    time::Duration,
};

const MAX_BODY: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HttpError {
    /// Nothing answered on the port: refused, reset, or silent for too long.
    Unreachable(String),
    /// Something answered, but not with the console server's success.
    Status(u16),
    /// The console server answered, but the response could not be read.
    Malformed(String),
}

impl fmt::Display for HttpError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unreachable(message) => write!(f, "no answer ({message})"),
            Self::Status(code) => write!(f, "HTTP {code}"),
            Self::Malformed(message) => write!(f, "unreadable response ({message})"),
        }
    }
}

fn unreachable(error: io::Error) -> HttpError {
    HttpError::Unreachable(match error.kind() {
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => "timed out".to_string(),
        io::ErrorKind::ConnectionRefused => "connection refused".to_string(),
        _ => error.to_string(),
    })
}

#[derive(Clone)]
pub struct Endpoint {
    pub port: u16,
    pub timeout: Duration,
}

impl Endpoint {
    pub fn new(port: u16) -> Self {
        // Windows takes about two seconds to refuse a loopback connection, so
        // the poller gives up first and counts that as "not there".
        Endpoint { port, timeout: Duration::from_millis(1200) }
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/", self.port)
    }

    /// A request that may wait: the self-check probes a TCP port before it answers.
    pub fn patient(port: u16) -> Self {
        Endpoint { port, timeout: Duration::from_millis(4000) }
    }

    /// What one of the read-only interfaces answered, as JSON. "unreachable"
    /// is told apart from the rest: the page keeps its last data for that one.
    pub fn json(&self, path: &str) -> Result<serde_json::Value, String> {
        let body = self.get(path).map_err(|error| match error {
            HttpError::Unreachable(_) => "unreachable".to_string(),
            other => other.to_string(),
        })?;
        serde_json::from_slice(&body)
            .map_err(|error| format!("the console server answered {path} unreadably: {error}"))
    }

    pub fn get(&self, path: &str) -> Result<Vec<u8>, HttpError> {
        let address = SocketAddr::from(([127, 0, 0, 1], self.port));
        let mut stream = TcpStream::connect_timeout(&address, self.timeout).map_err(unreachable)?;
        stream.set_read_timeout(Some(self.timeout)).map_err(unreachable)?;
        stream.set_write_timeout(Some(self.timeout)).map_err(unreachable)?;
        // No Origin and no Sec-Fetch-Site: this is not a browser page. The Host
        // is the one literal origin the server accepts.
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-NeoLuna-Console: 1\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
            self.port
        );
        stream.write_all(request.as_bytes()).map_err(unreachable)?;
        let mut raw = Vec::new();
        let mut buffer = [0u8; 16384];
        loop {
            match stream.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    if raw.len() + count > MAX_BODY + 16384 {
                        return Err(HttpError::Malformed("response too large".to_string()));
                    }
                    raw.extend_from_slice(&buffer[..count]);
                }
                // A server that closed without the last TCP handshake has still
                // sent its body; the parser below decides whether it is whole.
                Err(error)
                    if matches!(error.kind(), io::ErrorKind::ConnectionReset | io::ErrorKind::UnexpectedEof)
                        && !raw.is_empty() =>
                {
                    break;
                }
                Err(error) => return Err(unreachable(error)),
            }
        }
        parse(&raw)
    }

    /// `observation.state` of `/api/overview`: "online" once the gateway has
    /// logged in, which the worker records the moment it does.
    pub fn logged_in(&self) -> Option<bool> {
        let body = self.get("/api/overview").ok()?;
        let value: serde_json::Value = serde_json::from_slice(&body).ok()?;
        Some(value.pointer("/observation/state")?.as_str()? == "online")
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

/// The body of a `200` response; anything else says what went wrong.
pub fn parse(raw: &[u8]) -> Result<Vec<u8>, HttpError> {
    let divider = find(raw, b"\r\n\r\n").ok_or_else(|| HttpError::Malformed("header never ends".to_string()))?;
    let head = std::str::from_utf8(&raw[..divider])
        .map_err(|_| HttpError::Malformed("header is not text".to_string()))?;
    let mut lines = head.split("\r\n");
    let code = lines
        .next()
        .and_then(|status| status.split(' ').nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| HttpError::Malformed("no status line".to_string()))?;
    let mut length = None;
    let mut chunked = false;
    for line in lines {
        let (name, value) = line.split_once(':').ok_or_else(|| HttpError::Malformed("header line has no colon".to_string()))?;
        match name.trim().to_ascii_lowercase().as_str() {
            "content-length" => {
                length = Some(value.trim().parse::<usize>().map_err(|_| HttpError::Malformed("bad Content-Length".to_string()))?)
            }
            "transfer-encoding" => chunked = value.trim().to_ascii_lowercase().contains("chunked"),
            _ => {}
        }
    }
    if code != 200 {
        return Err(HttpError::Status(code));
    }
    let body = &raw[divider + 4..];
    if chunked {
        return dechunk(body);
    }
    match length {
        Some(length) if body.len() >= length => Ok(body[..length].to_vec()),
        Some(_) => Err(HttpError::Malformed("body is shorter than Content-Length".to_string())),
        None => Ok(body.to_vec()),
    }
}

fn dechunk(mut body: &[u8]) -> Result<Vec<u8>, HttpError> {
    let mut out = Vec::new();
    loop {
        let end = find(body, b"\r\n").ok_or_else(|| HttpError::Malformed("chunk has no size line".to_string()))?;
        let size = std::str::from_utf8(&body[..end])
            .ok()
            .and_then(|line| line.split(';').next())
            .and_then(|size| usize::from_str_radix(size.trim(), 16).ok())
            .ok_or_else(|| HttpError::Malformed("bad chunk size".to_string()))?;
        body = &body[end + 2..];
        if size == 0 {
            return Ok(out);
        }
        if body.len() < size {
            return Err(HttpError::Malformed("chunk is shorter than its size".to_string()));
        }
        out.extend_from_slice(&body[..size]);
        body = &body[size..].strip_prefix(b"\r\n").unwrap_or(body);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn a_response_with_a_length_is_cut_to_exactly_that_many_bytes() {
        let raw = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 7\r\nConnection: close\r\n\r\n{\"a\":1}extra";
        assert_eq!(parse(raw).unwrap(), b"{\"a\":1}");
    }

    #[test]
    fn a_chunked_response_is_joined_and_a_short_one_is_refused() {
        let raw = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{\"a\":\r\n2\r\n1}\r\n0\r\n\r\n";
        assert_eq!(parse(raw).unwrap(), b"{\"a\":1}");
        let truncated = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{\"a\"";
        assert_eq!(parse(truncated), Err(HttpError::Malformed("chunk is shorter than its size".to_string())));
    }

    #[test]
    fn anything_but_200_is_reported_with_its_code_and_a_truncated_body_is_not_a_success() {
        assert_eq!(parse(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"), Err(HttpError::Status(403)));
        assert_eq!(
            parse(b"HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\nshort"),
            Err(HttpError::Malformed("body is shorter than Content-Length".to_string()))
        );
        assert_eq!(parse(b"HTTP/1.1 200 OK\r\nContent-Length: 2"), Err(HttpError::Malformed("header never ends".to_string())));
    }

    #[test]
    fn the_request_carries_the_console_header_and_the_loopback_host_and_nothing_browser_like() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buffer = [0u8; 1024];
            while !find(&request, b"\r\n\r\n").is_some() {
                let count = socket.read(&mut buffer).unwrap();
                assert!(count > 0);
                request.extend_from_slice(&buffer[..count]);
            }
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}").unwrap();
            String::from_utf8(request).unwrap()
        });
        assert_eq!(Endpoint::new(port).get("/api/qr").unwrap(), b"{}");
        let request = seen.join().unwrap();
        assert!(request.starts_with(&format!("GET /api/qr HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n")), "{request}");
        assert!(request.to_ascii_lowercase().contains("\r\nx-neoluna-console: 1\r\n"), "{request}");
        for absent in ["origin:", "sec-fetch-", "cookie:", "referer:"] {
            assert!(!request.to_ascii_lowercase().contains(absent), "{request}");
        }
    }

    #[test]
    fn a_closed_port_is_unreachable_and_said_so_quickly() {
        // Port 1 on loopback is never a console server.
        let started = std::time::Instant::now();
        let error = Endpoint::new(1).get("/api/qr").unwrap_err();
        assert!(matches!(error, HttpError::Unreachable(_)), "{error:?}");
        assert!(started.elapsed() < Duration::from_secs(3), "{:?}", started.elapsed());
    }
}
