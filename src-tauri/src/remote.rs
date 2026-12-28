//! Phone remote: a small web server that shows the main window's chat on a phone and passes its commands back.
//!
//! By default only this Mac may connect (directly, or through `tailscale serve` or an SSH tunnel). The owner can
//! also let devices on the local network connect, over unencrypted HTTP. Every API call needs the pairing code.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::Read,
    path::PathBuf,
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tiny_http::{Header, Method, Request, Response, Server};
use uuid::Uuid;

pub const PORT: u16 = 8787;
const MAX_COMMAND_BYTES: u64 = 256 * 1024;
const LONG_POLL: Duration = Duration::from_secs(20);

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Config {
    enabled: bool,
    code: String,
    /// Accept connections from other devices on the local network.
    #[serde(default)]
    lan: bool,
}

#[derive(Serialize)]
pub struct Status {
    enabled: bool,
    code: String,
    port: u16,
    lan: bool,
    lan_address: Option<String>,
}

#[derive(Default)]
struct Inner {
    config: Config,
    version: u64,
    snapshot: Value,
    listening: bool,
}

#[derive(Default)]
struct Shared {
    inner: Mutex<Inner>,
    changed: Condvar,
}

#[derive(Default)]
pub struct Remote(Arc<Shared>);

type Forward = Box<dyn Fn(Value) -> bool + Send + Sync>;

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("valid header")
}

fn reply(request: Request, status: u16, kind: &str, body: impl Into<Vec<u8>>) {
    let response = Response::from_data(body.into())
        .with_status_code(status)
        .with_header(header("Content-Type", kind))
        .with_header(header("Cache-Control", "no-store"))
        .with_header(header("X-Content-Type-Options", "nosniff"))
        .with_header(header("Referrer-Policy", "no-referrer"))
        .with_header(header(
            "Content-Security-Policy",
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
        ));
    let _ = request.respond(response);
}

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

/// Why the owner's settings refuse this connection, if they do.
fn refusal(config: &Config, local: bool) -> Option<(u16, &'static str)> {
    if !config.enabled {
        Some((503, "Phone remote is turned off on the Mac."))
    } else if !local && !config.lan {
        Some((403, "Connections from the local network are turned off on the Mac."))
    } else {
        None
    }
}

fn has_code(request: &Request, config: &Config) -> bool {
    let expected = format!("Bearer {}", config.code);
    !config.code.is_empty()
        && request.headers().iter().any(|h| h.field.equiv("Authorization") && same(h.value.as_str(), &expected))
}

fn handle(mut request: Request, shared: &Shared, forward: &Forward) {
    let url = request.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    let config = match shared.inner.lock() {
        Ok(inner) => inner.config.clone(),
        Err(_) => return,
    };
    let local = request.remote_addr().is_some_and(|peer| peer.ip().is_loopback());
    if let Some((status, reason)) = refusal(&config, local) {
        return reply(request, status, "text/plain", reason);
    }
    if request.method() == &Method::Get {
        let file = match path {
            "/" => Some(("text/html; charset=utf-8", include_str!("../remote/index.html"))),
            "/app.js" => Some(("text/javascript; charset=utf-8", include_str!("../remote/app.js"))),
            "/app.css" => Some(("text/css; charset=utf-8", include_str!("../remote/app.css"))),
            "/manifest.json" => Some(("application/manifest+json", include_str!("../remote/manifest.json"))),
            _ => None,
        };
        if let Some((kind, body)) = file {
            return reply(request, 200, kind, body);
        }
    }
    if !has_code(&request, &config) {
        thread::sleep(Duration::from_millis(500));
        return reply(request, 401, "text/plain", "Wrong or missing pairing code.");
    }
    match (request.method().clone(), path) {
        (Method::Get, "/api/state") => {
            let since: u64 = query.strip_prefix("since=").and_then(|v| v.parse().ok()).unwrap_or(0);
            let Ok(inner) = shared.inner.lock() else { return };
            // Wait until the Mac has something newer. A version mismatch also covers an app restart.
            let Ok((inner, _)) = shared.changed.wait_timeout_while(inner, LONG_POLL, |i| i.version == since) else { return };
            // The owner may have turned the remote off, or replaced the code, while this request was waiting.
            let refused = refusal(&inner.config, local)
                .or_else(|| (!has_code(&request, &inner.config)).then_some((401, "Wrong or missing pairing code.")));
            if let Some((status, reason)) = refused {
                drop(inner);
                return reply(request, status, "text/plain", reason);
            }
            let body = serde_json::json!({ "version": inner.version, "state": inner.snapshot }).to_string();
            drop(inner);
            reply(request, 200, "application/json", body);
        }
        (Method::Post, "/api/command") => {
            let mut body = String::new();
            if request.as_reader().take(MAX_COMMAND_BYTES).read_to_string(&mut body).is_err() {
                return reply(request, 400, "text/plain", "Could not read the command.");
            }
            match serde_json::from_str::<Value>(&body) {
                Ok(command) if forward(command.clone()) => reply(request, 202, "text/plain", "Sent."),
                Ok(_) => reply(request, 503, "text/plain", "The Mac app window is not open."),
                Err(_) => reply(request, 400, "text/plain", "Not a command."),
            }
        }
        _ => reply(request, 404, "text/plain", "Not found."),
    }
}

fn serve(server: Server, shared: Arc<Shared>, forward: Forward) {
    let forward = Arc::new(forward);
    thread::spawn(move || {
        for request in server.incoming_requests() {
            let (shared, forward) = (shared.clone(), forward.clone());
            // One thread each, so a waiting long poll does not block commands.
            thread::spawn(move || handle(request, &shared, &forward));
        }
    });
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    Ok(directory.join("remote.json"))
}

fn start(app: &AppHandle, shared: &Arc<Shared>) -> Result<(), String> {
    let mut inner = shared.inner.lock().map_err(|_| "Remote state is unavailable.")?;
    if inner.listening || !inner.config.enabled {
        return Ok(());
    }
    let server = Server::http(("0.0.0.0", PORT)).map_err(|e| format!("Could not start the phone remote on port {PORT}: {e}"))?;
    let app = app.clone();
    serve(
        server,
        shared.clone(),
        Box::new(move |command| app.get_webview_window("main").is_some() && app.emit_to("main", "remote-command", command).is_ok()),
    );
    inner.listening = true;
    Ok(())
}

pub fn restore(app: &AppHandle) {
    let shared = app.state::<Remote>().0.clone();
    let saved = config_path(app)
        .ok()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<Config>(&text).ok());
    if let Some(config) = saved {
        if let Ok(mut inner) = shared.inner.lock() {
            inner.config = config;
        }
        if let Err(error) = start(app, &shared) {
            eprintln!("{error}");
        }
    }
}

/// The Mac's `.local` name, which stays the same when its IP address changes.
fn lan_address() -> Option<String> {
    let output = std::process::Command::new("/usr/sbin/scutil").args(["--get", "LocalHostName"]).output().ok()?;
    let name = String::from_utf8(output.stdout).ok()?.trim().to_lowercase();
    (!name.is_empty()).then(|| format!("http://{name}.local:{PORT}"))
}

fn status_of(config: &Config) -> Status {
    Status { enabled: config.enabled, code: config.code.clone(), port: PORT, lan: config.lan, lan_address: lan_address() }
}

#[tauri::command]
pub fn remote_status(remote: State<'_, Remote>) -> Result<Status, String> {
    let inner = remote.0.inner.lock().map_err(|_| "Remote state is unavailable.")?;
    Ok(status_of(&inner.config))
}

#[tauri::command]
pub fn remote_configure(app: AppHandle, remote: State<'_, Remote>, enabled: bool, new_code: bool, lan: bool) -> Result<Status, String> {
    let config = {
        let mut inner = remote.0.inner.lock().map_err(|_| "Remote state is unavailable.")?;
        inner.config.enabled = enabled;
        inner.config.lan = lan;
        if new_code || inner.config.code.is_empty() {
            inner.config.code = Uuid::new_v4().simple().to_string();
        }
        inner.config.clone()
    };
    let path = config_path(&app)?;
    fs::write(&path, serde_json::to_string(&config).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    start(&app, &remote.0)?;
    Ok(status_of(&config))
}

#[tauri::command]
pub fn remote_publish(remote: State<'_, Remote>, window: tauri::WebviewWindow, snapshot: Value) {
    if window.label() != "main" {
        return;
    }
    if let Ok(mut inner) = remote.0.inner.lock() {
        if inner.snapshot != snapshot {
            inner.snapshot = snapshot;
            inner.version += 1;
            remote.0.changed.notify_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, net::TcpStream};

    fn ask(port: u16, request: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut out = String::new();
        stream.read_to_string(&mut out).unwrap();
        out
    }

    #[test]
    fn api_needs_the_pairing_code_and_the_switch() {
        let shared = Arc::new(Shared::default());
        shared.inner.lock().unwrap().config = Config { enabled: true, code: "abc".into(), lan: false };
        shared.inner.lock().unwrap().version = 1;
        let server = Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        serve(server, shared.clone(), Box::new(|_| true));

        let get = |auth: &str| ask(port, &format!("GET /api/state?since=0 HTTP/1.1\r\nHost: x\r\n{auth}Connection: close\r\n\r\n"));
        assert!(get("").starts_with("HTTP/1.1 401"));
        assert!(get("Authorization: Bearer abd\r\n").starts_with("HTTP/1.1 401"));
        assert!(get("Authorization: Bearer abc\r\n").starts_with("HTTP/1.1 200"));
        let post = ask(port, "POST /api/command HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
        assert!(post.starts_with("HTTP/1.1 401"));

        shared.inner.lock().unwrap().config.enabled = false;
        assert!(get("Authorization: Bearer abc\r\n").starts_with("HTTP/1.1 503"));
    }

    #[test]
    fn a_waiting_phone_gets_nothing_after_its_code_is_replaced() {
        let shared = Arc::new(Shared::default());
        {
            let mut inner = shared.inner.lock().unwrap();
            inner.config = Config { enabled: true, code: "old".into(), lan: false };
            inner.version = 1;
        }
        let server = Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        serve(server, shared.clone(), Box::new(|_| true));

        let waiting = thread::spawn(move || {
            ask(port, "GET /api/state?since=1 HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer old\r\nConnection: close\r\n\r\n")
        });
        thread::sleep(Duration::from_millis(300));
        {
            let mut inner = shared.inner.lock().unwrap();
            inner.config.code = "new".into();
            inner.snapshot = Value::String("secret".into());
            inner.version = 2;
        }
        shared.changed.notify_all();
        let answer = waiting.join().unwrap();
        assert!(answer.starts_with("HTTP/1.1 401"), "{answer}");
        assert!(!answer.contains("secret"));
    }
}
