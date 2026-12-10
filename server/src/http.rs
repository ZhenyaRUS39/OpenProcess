use serde_json::{json, Value};
use std::{
    io::{self, Read, Write},
    net::TcpStream,
    time::{Duration, Instant},
};

use crate::BODY_LIMIT;

pub struct Request {
    pub method: String,
    pub path: String,
    pub body: Vec<u8>,
    pub authorization: Option<String>,
    pub protocol: Option<String>,
    pub local: bool,
}

pub struct Reply {
    status: u16,
    content_type: &'static str,
    bytes: Vec<u8>,
    extra: Option<(&'static str, &'static str)>,
}

impl Reply {
    pub fn bytes(status: u16, content_type: &'static str, bytes: Vec<u8>) -> Self {
        Self {
            status,
            content_type,
            bytes,
            extra: None,
        }
    }

    pub fn json(status: u16, value: &Value) -> Self {
        Self::bytes(
            status,
            "application/json; charset=utf-8",
            value.to_string().into_bytes(),
        )
    }

    pub fn error(status: u16, message: &str) -> Self {
        Self::json(status, &json!({"error":message}))
    }

    pub fn header(mut self, name: &'static str, value: &'static str) -> Self {
        self.extra = Some((name, value));
        self
    }

    pub fn send(self, socket: &mut TcpStream) -> io::Result<()> {
        let reason = match self.status {
            200 => "OK",
            202 => "Accepted",
            401 => "Unauthorized",
            400 => "Bad Request",
            403 => "Forbidden",
            404 => "Not Found",
            405 => "Method Not Allowed",
            408 => "Request Timeout",
            409 => "Conflict",
            411 => "Length Required",
            413 => "Payload Too Large",
            415 => "Unsupported Media Type",
            422 => "Unprocessable Content",
            429 => "Too Many Requests",
            431 => "Request Header Fields Too Large",
            502 => "Bad Gateway",
            503 => "Service Unavailable",
            _ => "Internal Server Error",
        };
        write!(socket, "HTTP/1.1 {} {}\r\n", self.status, reason)?;
        if let Some((name, value)) = self.extra {
            write!(socket, "{name}: {value}\r\n")?;
        }
        write!(socket, "Content-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'\r\n\r\n",
            self.content_type, self.bytes.len())?;
        socket.write_all(&self.bytes)
    }
}

fn bad() -> Reply {
    Reply::error(400, "Некорректный HTTP-запрос.")
}

fn read_until(socket: &mut TcpStream, bytes: &mut [u8], deadline: Instant) -> Result<usize, Reply> {
    let remaining = deadline
        .checked_duration_since(Instant::now())
        .filter(|t| !t.is_zero())
        .ok_or_else(|| Reply::error(408, "Истекло время чтения запроса."))?;
    socket
        .set_read_timeout(Some(remaining))
        .map_err(|_| bad())?;
    match socket.read(bytes) {
        Ok(0) => Err(bad()),
        Ok(n) => Ok(n),
        Err(_) => Err(Reply::error(408, "Не удалось прочитать запрос.")),
    }
}

fn header<'a>(headers: &'a [httparse::Header<'a>], name: &str) -> Result<Option<&'a str>, Reply> {
    let mut matches = headers.iter().filter(|h| h.name.eq_ignore_ascii_case(name));
    let value = matches
        .next()
        .map(|h| std::str::from_utf8(h.value).map(str::trim))
        .transpose()
        .map_err(|_| bad())?;
    if matches.next().is_some() {
        return Err(bad());
    }
    Ok(value)
}

pub fn receive(socket: &mut TcpStream, hostnames: &[String], port: u16) -> Result<Request, Reply> {
    const HEAD_LIMIT: usize = 16 * 1024;
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut raw = Vec::with_capacity(2048);
    let mut chunk = [0; 2048];
    let head_len = loop {
        let prior = raw.len();
        let read = read_until(socket, &mut chunk, deadline)?;
        raw.extend_from_slice(&chunk[..read]);
        let start = prior.saturating_sub(3);
        if let Some(pos) = raw[start..].windows(4).position(|s| s == b"\r\n\r\n") {
            let end = start + pos + 4;
            if end <= HEAD_LIMIT {
                break end;
            }
        }
        if raw.len() >= HEAD_LIMIT {
            return Err(Reply::error(431, "Слишком большие заголовки запроса."));
        }
    };
    let mut slots = [httparse::EMPTY_HEADER; 64];
    let mut parsed = httparse::Request::new(&mut slots);
    parsed.parse(&raw[..head_len]).map_err(|_| bad())?;
    let method = parsed.method.ok_or_else(bad)?.to_owned();
    let target = parsed
        .path
        .ok_or_else(bad)?
        .split('?')
        .next()
        .ok_or_else(bad)?;
    if !target.starts_with('/') || target.starts_with("//") {
        return Err(bad());
    }
    let path = target.to_owned();
    let headers = parsed.headers;
    let host = header(headers, "Host")?.ok_or_else(bad)?;
    let addr = socket.local_addr().map_err(|_| bad())?;
    let allowed_host = |name: &str| {
        host.eq_ignore_ascii_case(&format!("{name}:{port}"))
            || (port == 80 && host.eq_ignore_ascii_case(name))
    };
    if !allowed_host(&addr.ip().to_string()) && !hostnames.iter().any(|n| allowed_host(n)) {
        return Err(Reply::error(
            403,
            "Используйте адрес сервера локальной сети.",
        ));
    }
    if header(headers, "Transfer-Encoding")?.is_some() {
        return Err(bad());
    }
    let size = header(headers, "Content-Length")?
        .map(|s| s.parse::<usize>())
        .transpose()
        .map_err(|_| bad())?;
    if size.unwrap_or(0) > BODY_LIMIT {
        return Err(Reply::error(413, "Размер запроса превышает 4 МиБ."));
    }
    if (method != "GET" || path == "/mcp")
        && (header(headers, "Origin")?
            .is_some_and(|origin| !origin.eq_ignore_ascii_case(&format!("http://{host}")))
            || header(headers, "Sec-Fetch-Site")?
                .is_some_and(|site| site.eq_ignore_ascii_case("cross-site")))
    {
        return Err(Reply::error(403, "Запрос с другого сайта отклонён."));
    }
    let peer = socket.peer_addr().map_err(|_| bad())?.ip();
    let mut request = Request {
        method,
        path,
        body: Vec::new(),
        local: peer.is_loopback() || peer == addr.ip(),
        authorization: header(headers, "Authorization")?.map(str::to_owned),
        protocol: header(headers, "MCP-Protocol-Version")?.map(str::to_owned),
    };
    if request.method == "GET" {
        return Ok(request);
    }
    if request.method != "PUT" && request.method != "POST" {
        return Err(Reply::error(405, "Метод не поддерживается."));
    }
    if !header(headers, "Content-Type")?
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .eq_ignore_ascii_case("application/json")
    {
        return Err(Reply::error(415, "Требуется application/json."));
    }
    let size = size.ok_or_else(|| Reply::error(411, "Требуется Content-Length."))?;
    let buffered = (raw.len() - head_len).min(size);
    let mut body = Vec::with_capacity(size);
    body.extend_from_slice(&raw[head_len..head_len + buffered]);
    while body.len() < size {
        let want = chunk.len().min(size - body.len());
        let read = read_until(socket, &mut chunk[..want], deadline)?;
        body.extend_from_slice(&chunk[..read]);
    }
    request.body = body;
    Ok(request)
}
