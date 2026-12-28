mod agent;
mod remote;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use dirs::home_dir;
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env,
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

struct AppState {
    child: Mutex<Option<Child>>,
    server_url: Mutex<Option<String>>,
    server_password: Mutex<Option<String>>,
    client: Client,
}

impl AppState {
    fn new() -> Self {
        Self {
            child: Mutex::new(None),
            server_url: Mutex::new(None),
            server_password: Mutex::new(None),
            client: Client::builder()
                .timeout(Duration::from_secs(30))
                .build()
                .expect("valid HTTP client configuration"),
        }
    }

    fn stop_server(&self) {
        if let Ok(mut child) = self.child.lock() {
            if let Some(mut child) = child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Ok(mut url) = self.server_url.lock() {
            *url = None;
        }
        if let Ok(mut password) = self.server_password.lock() {
            *password = None;
        }
    }
}

impl Drop for AppState {
    fn drop(&mut self) {
        self.stop_server();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedProject {
    name: String,
    directory: String,
    #[serde(default = "default_provider")]
    provider: String,
}

fn default_provider() -> String {
    "opencode".to_string()
}

fn opencode_executable() -> Result<PathBuf, String> {
    if let Some(path) = env::var_os("PATH") {
        for directory in env::split_paths(&path) {
            let candidate = directory.join("opencode");
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    let mut candidates = vec![
        PathBuf::from("/opt/homebrew/bin/opencode"),
        PathBuf::from("/usr/local/bin/opencode"),
    ];
    if let Some(home) = home_dir() {
        candidates.extend([
            home.join(".opencode/bin/opencode"),
            home.join(".bun/bin/opencode"),
            home.join(".local/bin/opencode"),
        ]);
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| {
            "OpenCode was not found. Install it or make the `opencode` command available on PATH, then reopen this app.".to_string()
        })
}

fn valid_api_path(path: &str) -> bool {
    path.starts_with("/api/")
        && !path.contains("..")
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
}

fn server_is_ready(port: u16, password: &str) -> bool {
    let address = format!("127.0.0.1:{port}")
        .parse()
        .expect("valid loopback address");
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(250)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
    let credential = BASE64.encode(format!("opencode:{password}"));
    let request = format!(
        "GET /api/info HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Basic {credential}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut status = String::new();
    BufReader::new(stream)
        .read_line(&mut status)
        .is_ok_and(|_| status.starts_with("HTTP/1.1 200") || status.starts_with("HTTP/1.0 200"))
}

fn start_server(state: &AppState) -> Result<String, String> {
    let mut child_slot = state
        .child
        .lock()
        .map_err(|_| "OpenCode server state is unavailable.".to_string())?;
    let mut url_slot = state
        .server_url
        .lock()
        .map_err(|_| "OpenCode server state is unavailable.".to_string())?;
    let mut password_slot = state
        .server_password
        .lock()
        .map_err(|_| "OpenCode server state is unavailable.".to_string())?;

    if let Some(child) = child_slot.as_mut() {
        if child
            .try_wait()
            .map_err(|error| format!("Could not check the OpenCode server: {error}"))?
            .is_none()
        {
            if let Some(url) = url_slot.as_ref() {
                return Ok(url.clone());
            }
        } else {
            *child_slot = None;
            *url_slot = None;
            *password_slot = None;
        }
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|error| format!("Could not reserve a local port for OpenCode: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("Could not read the local server port: {error}"))?
        .port();
    drop(listener);

    let executable = opencode_executable()?;
    let password = Uuid::new_v4().to_string();
    let mut command = Command::new(executable);
    command
        .args([
            "serve",
            "--hostname",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--log-level",
            "warn",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env("OPENCODE_PASSWORD", &password);
    if let Some(home) = home_dir() {
        command.current_dir(home);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start OpenCode: {error}"))?;

    let base_url = format!("http://127.0.0.1:{port}");
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if server_is_ready(port, &password) {
            *url_slot = Some(base_url.clone());
            *password_slot = Some(password);
            *child_slot = Some(child);
            return Ok(base_url);
        }
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("Could not check the OpenCode server: {error}"))?
        {
            return Err(format!(
                "OpenCode stopped while starting (exit status {status}). Check that your OpenCode installation works from Terminal."
            ));
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(
                "OpenCode did not become ready within 15 seconds. Check your OpenCode installation and try again."
                    .to_string(),
            );
        }
        thread::sleep(Duration::from_millis(200));
    }
}

// Waits for OpenCode to start, so it must not run on the main thread, which would freeze the window.
#[tauri::command(async)]
fn ensure_server(state: State<'_, AppState>) -> Result<String, String> {
    start_server(&state)
}

#[tauri::command]
async fn api_request(
    state: State<'_, AppState>,
    path: String,
    method: String,
    body: Option<Value>,
) -> Result<Value, String> {
    if !valid_api_path(&path) {
        return Err("The requested OpenCode API path is not allowed.".to_string());
    }
    let method = match method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        _ => return Err("The requested HTTP method is not supported.".to_string()),
    };
    let base_url = start_server(&state)?;
    let url = format!("{base_url}{path}");
    let mut request = state.client.request(method, url);
    let password = state
        .server_password
        .lock()
        .map_err(|_| "OpenCode server state is unavailable.".to_string())?
        .clone()
        .ok_or_else(|| {
            "OpenCode server authentication is unavailable. Try reconnecting.".to_string()
        })?;
    request = request.basic_auth("opencode", Some(password));
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("Could not reach OpenCode: {error}"))?;
    let status = response.status();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("Could not read the OpenCode response: {error}"))?;

    if status == StatusCode::NO_CONTENT || bytes.is_empty() {
        if status.is_success() {
            return Ok(Value::Null);
        }
    }
    let value = serde_json::from_slice::<Value>(&bytes)
        .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()));
    if !status.is_success() {
        let detail = value
            .get("errors")
            .and_then(Value::as_array)
            .and_then(|errors| errors.first())
            .and_then(|error| error.get("message"))
            .and_then(Value::as_str)
            .or_else(|| value.get("message").and_then(Value::as_str))
            .unwrap_or("OpenCode could not complete the request.");
        return Err(format!(
            "OpenCode returned HTTP {}: {detail}",
            status.as_u16()
        ));
    }
    Ok(value)
}

/// Which window (tab) has each chat open, so a chat is only ever open in one place.
#[derive(Default)]
struct OpenChats(Mutex<std::collections::HashMap<String, String>>);

/// Claims a chat for a window; if another window has it, that window is brought forward and the claim fails.
#[tauri::command]
fn claim_chat(app: AppHandle, chats: State<'_, OpenChats>, window: tauri::WebviewWindow, chat: String, bring: bool) -> Result<(), String> {
    let mut open = chats.0.lock().map_err(|_| "Chat state is unavailable.".to_string())?;
    if let Some(owner) = open.get(&chat).filter(|owner| **owner != window.label()) {
        if let Some(other) = app.get_webview_window(owner) {
            if bring {
                let _ = other.set_focus();
                return Err("That chat is open in another tab, so I switched to it.".into());
            }
            return Err("That chat is open in another tab. Press Enter to switch to it.".into());
        }
    }
    open.retain(|_, owner| owner != window.label());
    open.insert(chat, window.label().to_string());
    Ok(())
}

/// Lets go of a chat this window had open, so another window can open it.
#[tauri::command]
fn release_chat(chats: State<'_, OpenChats>, window: tauri::WebviewWindow, chat: String) {
    if let Ok(mut open) = chats.0.lock() {
        if open.get(&chat).is_some_and(|owner| owner == window.label()) {
            open.remove(&chat);
        }
    }
}

fn safe_chat_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Finds a Claude Code transcript (`<id>.jsonl`) in one of the project folders under `root`.
fn find_claude_transcript(root: &Path, id: &str) -> Option<PathBuf> {
    if !safe_chat_id(id) {
        return None;
    }
    fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|entry| entry.path().join(format!("{id}.jsonl")))
        .find(|path| path.is_file() && !path.is_symlink())
}

/// Moves a Claude Code transcript to the Trash. Returns false when no transcript was found.
#[tauri::command]
fn trash_claude_chat(id: String) -> Result<bool, String> {
    let Some(root) = home_dir().map(|home| home.join(".claude").join("projects")) else {
        return Ok(false);
    };
    let Some(file) = find_claude_transcript(&root, &id) else {
        return Ok(false);
    };
    trash::delete(&file).map_err(|error| format!("Could not move the transcript to the Trash: {error}"))?;
    Ok(true)
}

/// Shows where a chat lives in Finder: its transcript or session folder when it has one, else the project folder.
#[tauri::command]
fn reveal_chat(provider: String, id: String, directory: String) -> Result<String, String> {
    if !safe_chat_id(&id) {
        return Err("That chat ID is not valid.".into());
    }
    let home = home_dir().ok_or("Could not find the home folder.")?;
    let (target, exact) = match provider.as_str() {
        "claude" => (find_claude_transcript(&home.join(".claude").join("projects"), &id), true),
        "copilot" => (Some(home.join(".copilot").join("session-state").join(&id)).filter(|path| path.is_dir()), true),
        _ => (None, false),
    };
    let (path, exact) = match target {
        Some(path) => (path, exact),
        None => (PathBuf::from(&directory), false),
    };
    if !path.exists() {
        return Err("Nothing to reveal: that location no longer exists.".into());
    }
    std::process::Command::new("open")
        .arg("-R")
        .arg(&path)
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(if exact { "Revealed the chat in Finder.".into() } else { "This chat has no file of its own, so I revealed the project folder.".into() })
}

#[cfg(target_os = "macos")]
fn native_window(window: &tauri::WebviewWindow) -> Option<&'static objc2_app_kit::NSWindow> {
    window.ns_window().ok().map(|pointer| unsafe { &*(pointer as *const objc2_app_kit::NSWindow) })
}

/// Opens another window of the app, as a native macOS tab next to the current one when `as_tab` is set.
#[tauri::command]
async fn new_window(app: AppHandle, window: tauri::WebviewWindow, as_tab: bool, open: Option<String>) -> Result<(), String> {
    let label = format!("w{}", Uuid::new_v4().simple());
    let page = match open {
        Some(chat) => format!("index.html?open={}", url::form_urlencoded::byte_serialize(chat.as_bytes()).collect::<String>()),
        None => "index.html".to_string(),
    };
    let created = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(page.into()))
        .title("OpenCode Accessible")
        .inner_size(1180.0, 780.0)
        .min_inner_size(760.0, 560.0)
        .tabbing_identifier("opencode-accessible")
        .build()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    if as_tab {
        let (from, to) = (window.clone(), created.clone());
        let _ = app.run_on_main_thread(move || {
            use objc2_app_kit::NSWindowOrderingMode;
            if let (Some(current), Some(next)) = (native_window(&from), native_window(&to)) {
                current.addTabbedWindow_ordered(next, NSWindowOrderingMode::Above);
                next.makeKeyAndOrderFront(None);
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, as_tab);
    Ok(())
}

/// Switches to the nth tab (1-based) of this window's tab group.
#[tauri::command]
fn select_tab(app: AppHandle, window: tauri::WebviewWindow, number: usize) {
    #[cfg(target_os = "macos")]
    {
        let from = window.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(group) = native_window(&from).and_then(|current| current.tabGroup()) {
                let windows = group.windows();
                if let Some(target) = number.checked_sub(1).and_then(|index| windows.iter().nth(index)) {
                    group.setSelectedWindow(Some(&target));
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, window, number);
}

/// Speaks straight through VoiceOver at high priority, so fast typing interrupts itself instead of queuing.
#[tauri::command]
fn speak(app: AppHandle, text: String) {
    #[cfg(target_os = "macos")]
    let _ = app.run_on_main_thread(move || {
        use objc2::runtime::AnyObject;
        use objc2::MainThreadMarker;
        use objc2_app_kit::{
            NSAccessibilityAnnouncementKey, NSAccessibilityAnnouncementRequestedNotification,
            NSAccessibilityPostNotificationWithUserInfo, NSAccessibilityPriorityKey, NSApplication,
        };
        use objc2_foundation::{NSDictionary, NSNumber, NSString};
        let Some(mtm) = MainThreadMarker::new() else { return };
        let application = NSApplication::sharedApplication(mtm);
        let message = NSString::from_str(&text);
        let priority = NSNumber::new_isize(90);
        unsafe {
            let keys = [NSAccessibilityAnnouncementKey, NSAccessibilityPriorityKey];
            let values: [&AnyObject; 2] = [&message, &priority];
            let info = NSDictionary::from_slices(&keys, &values);
            NSAccessibilityPostNotificationWithUserInfo(
                &application,
                NSAccessibilityAnnouncementRequestedNotification,
                Some(&info),
            );
        }
    });
    #[cfg(not(target_os = "macos"))]
    let _ = (app, text);
}

/// Opens a web link or an existing file with the chosen app, or the macOS default when none is set.
#[tauri::command]
fn open_target(target: String, app: Option<String>) -> Result<(), String> {
    let is_link = target.starts_with("https://") || target.starts_with("http://");
    if !is_link && !Path::new(&target).is_file() {
        return Err("That is not a web link or an existing file.".into());
    }
    let mut command = std::process::Command::new("open");
    if let Some(app) = app.filter(|app| !app.trim().is_empty()) {
        command.arg("-a").arg(app);
    }
    command
        .arg(&target)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// Turns a path as written in a message (file://, ~, relative, trailing :line) into an existing absolute file path.
#[tauri::command]
fn resolve_path(raw: String, base: String) -> Result<String, String> {
    let mut text = raw.trim().trim_start_matches("file://").to_string();
    while text.rsplit_once(':').is_some_and(|(_, tail)| !tail.is_empty() && tail.chars().all(|c| c.is_ascii_digit())) {
        text = text.rsplit_once(':').map(|(head, _)| head.to_string()).unwrap_or(text);
    }
    let path = if let Some(rest) = text.strip_prefix("~/") {
        home_dir().ok_or("No home folder.")?.join(rest)
    } else if Path::new(&text).is_absolute() {
        PathBuf::from(&text)
    } else {
        Path::new(&base).join(&text)
    };
    let path = path.canonicalize().map_err(|_| format!("No file at {text}"))?;
    if !path.is_file() {
        return Err(format!("{text} is not a file"));
    }
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn read_document(path: String) -> Result<String, String> {
    let path = Path::new(&path);
    let size = fs::metadata(path).map_err(|error| error.to_string())?.len();
    if !path.is_file() || size > 5_000_000 {
        return Err("That is not a text file under 5 MB.".into());
    }
    String::from_utf8(fs::read(path).map_err(|error| error.to_string())?)
        .map_err(|_| "That file is not text.".to_string())
}

#[tauri::command]
fn write_document(path: String, contents: String) -> Result<(), String> {
    let path = Path::new(&path);
    if !path.is_file() {
        return Err("Only existing files can be saved.".into());
    }
    fs::write(path, contents).map_err(|error| error.to_string())
}

#[tauri::command]
fn pick_file(app_only: bool) -> Option<String> {
    let mut dialog = rfd::FileDialog::new();
    dialog = if app_only {
        dialog.set_title("Choose an app").set_directory("/Applications").add_filter("Applications", &["app"])
    } else {
        dialog.set_title("Open a document")
    };
    dialog.pick_file().map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
fn select_folder() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("Open a project folder")
        .pick_folder()
        .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
fn create_project_folder() -> Result<Option<String>, String> {
    let Some(path) = rfd::FileDialog::new()
        .set_title("Choose where to store the new project, and name its folder")
        .set_file_name("New project")
        .save_file()
    else {
        return Ok(None);
    };
    if path.exists() && !path.is_dir() {
        return Err("A file with that name already exists.".to_string());
    }
    fs::create_dir_all(&path).map_err(|error| format!("Could not create the project folder: {error}"))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ArchivedSession {
    id: String,
    parent_id: Option<String>,
    title: String,
    updated: Option<i64>,
}

fn session_cwd(copilot_home: &Path, id: &str) -> Option<String> {
    let text = fs::read_to_string(copilot_home.join("session-state").join(id).join("workspace.yaml")).ok()?;
    text.lines()
        .find_map(|line| line.strip_prefix("cwd:"))
        .map(|value| value.trim().trim_matches('"').trim_matches('\'').to_string())
}

/// Chats archived in the GitHub Copilot app; read-only, and empty if the app's database is absent.
#[tauri::command]
fn list_archived_copilot_sessions(directory: String) -> Vec<ArchivedSession> {
    let Some(home) = home_dir().map(|home| home.join(".copilot")) else {
        return Vec::new();
    };
    let Ok(connection) = rusqlite::Connection::open_with_flags(
        home.join("data.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return Vec::new();
    };
    let Ok(mut statement) = connection
        .prepare("SELECT id, title, updated_at, COALESCE((SELECT parent_session_id FROM chat_parent_links WHERE session_id = sessions.id), (SELECT parent_session_id FROM session_side_chats WHERE session_id = sessions.id), forked_from_session_id, (SELECT a2.session_id FROM workspace_session_aliases a1 JOIN workspace_session_aliases a2 ON a2.workspace_id = a1.workspace_id JOIN sessions s2 ON s2.id = a2.session_id WHERE a1.session_id = sessions.id AND a2.session_id != sessions.id AND s2.created_at < sessions.created_at ORDER BY s2.created_at LIMIT 1)), EXISTS (SELECT 1 FROM workspace_session_aliases a JOIN workspaces w ON w.id = a.workspace_id JOIN projects p ON p.id = w.project_id WHERE a.session_id = sessions.id AND p.main_repo_path = ?1) FROM sessions WHERE (sessions.archived_at IS NOT NULL OR EXISTS (SELECT 1 FROM workspace_session_aliases a JOIN workspaces w ON w.id = a.workspace_id WHERE a.session_id = sessions.id AND w.archived_at IS NOT NULL)) ORDER BY updated_at DESC")
    else {
        return Vec::new();
    };
    let rows = statement.query_map([&directory], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?, row.get::<_, Option<String>>(2)?, row.get::<_, Option<String>>(3)?, row.get::<_, bool>(4)?))
    });
    let Ok(rows) = rows else { return Vec::new() };
    rows.flatten()
        .filter(|(id, _, _, _, in_project)| *in_project || session_cwd(&home, id).as_deref() == Some(directory.as_str()))
        .map(|(id, title, updated, parent_id, _)| ArchivedSession {
            id,
            parent_id,
            title: title.filter(|value| !value.trim().is_empty()).unwrap_or_else(|| "Untitled chat".to_string()),
            updated: updated.and_then(|value| parse_utc(value.split('.').next().unwrap_or(""))),
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CopilotStats {
    title: Option<String>,
    model: Option<String>,
    input_tokens: i64,
    output_tokens: i64,
    cached_tokens: i64,
    reasoning_tokens: i64,
    nano_aiu: i64,
    context_tokens: Option<i64>,
    context_limit: Option<i64>,
    archived: bool,
    parent_id: Option<String>,
}

/// Title and token totals the GitHub Copilot app keeps for each of its sessions; read-only.
#[tauri::command]
fn copilot_session_stats(ids: Vec<String>) -> std::collections::HashMap<String, CopilotStats> {
    let mut found = std::collections::HashMap::new();
    let Some(home) = home_dir().map(|home| home.join(".copilot")) else { return found };
    let Ok(connection) = rusqlite::Connection::open_with_flags(
        home.join("data.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return found;
    };
    let Ok(mut statement) = connection.prepare(
        "SELECT title, model, total_input_tokens, total_output_tokens, total_cached_tokens, total_reasoning_tokens, total_nano_aiu, context_current_tokens, context_input_token_limit, (sessions.archived_at IS NOT NULL OR EXISTS (SELECT 1 FROM workspace_session_aliases a JOIN workspaces w ON w.id = a.workspace_id WHERE a.session_id = sessions.id AND w.archived_at IS NOT NULL)), COALESCE((SELECT parent_session_id FROM chat_parent_links WHERE session_id = sessions.id), (SELECT parent_session_id FROM session_side_chats WHERE session_id = sessions.id), forked_from_session_id, (SELECT a2.session_id FROM workspace_session_aliases a1 JOIN workspace_session_aliases a2 ON a2.workspace_id = a1.workspace_id JOIN sessions s2 ON s2.id = a2.session_id WHERE a1.session_id = sessions.id AND a2.session_id != sessions.id AND s2.created_at < sessions.created_at ORDER BY s2.created_at LIMIT 1)) FROM sessions WHERE id = ?1",
    ) else {
        return found;
    };
    for id in ids {
        let row = statement.query_row([&id], |row| {
            Ok(CopilotStats {
                title: row.get(0)?,
                model: row.get(1)?,
                input_tokens: row.get(2)?,
                output_tokens: row.get(3)?,
                cached_tokens: row.get(4)?,
                reasoning_tokens: row.get(5)?,
                nano_aiu: row.get(6)?,
                context_tokens: row.get(7)?,
                context_limit: row.get(8)?,
                archived: row.get(9)?,
                parent_id: row.get(10)?,
            })
        });
        if let Ok(stats) = row {
            found.insert(id, stats);
        }
    }
    found
}

// "YYYY-MM-DDTHH:MM:SS" (UTC) to Unix milliseconds.
fn parse_utc(text: &str) -> Option<i64> {
    let (date, time) = text.split_once('T')?;
    let mut d = date.split('-').map(|part| part.parse::<i64>());
    let (year, month, day) = (d.next()?.ok()?, d.next()?.ok()?, d.next()?.ok()?);
    let mut t = time.split(':').map(|part| part.parse::<i64>());
    let (hour, minute, second) = (t.next()?.ok()?, t.next()?.ok()?, t.next()?.ok()?);
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some((days * 86400 + hour * 3600 + minute * 60 + second) * 1000)
}

fn projects_file(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Could not locate app data folder: {error}"))?;
    fs::create_dir_all(&data_dir)
        .map_err(|error| format!("Could not create app data folder: {error}"))?;
    Ok(data_dir.join("projects.json"))
}

#[tauri::command]
fn list_saved_projects(app: AppHandle) -> Result<Vec<SavedProject>, String> {
    let file = projects_file(&app)?;
    if !file.exists() {
        return Ok(Vec::new());
    }
    let contents = fs::read_to_string(file)
        .map_err(|error| format!("Could not read saved projects: {error}"))?;
    serde_json::from_str(&contents)
        .map_err(|error| format!("Saved project list is invalid: {error}"))
}

#[tauri::command]
fn save_project(
    app: AppHandle,
    directory: String,
    provider: Option<String>,
) -> Result<SavedProject, String> {
    let path = PathBuf::from(directory)
        .canonicalize()
        .map_err(|error| format!("Could not open the selected project folder: {error}"))?;
    if !path.is_dir() {
        return Err("The selected project location is not a folder.".to_string());
    }
    let project = SavedProject {
        name: path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("Project")
            .to_string(),
        directory: path.to_string_lossy().into_owned(),
        provider: provider.unwrap_or_else(default_provider),
    };
    let mut projects = list_saved_projects(app.clone())?;
    if !projects
        .iter()
        .any(|saved| saved.directory == project.directory && saved.provider == project.provider)
    {
        projects.push(project.clone());
        let json = serde_json::to_string_pretty(&projects)
            .map_err(|error| format!("Could not save project list: {error}"))?;
        fs::write(projects_file(&app)?, json)
            .map_err(|error| format!("Could not save project list: {error}"))?;
    }
    Ok(project)
}

fn checked_project_directory(directory: &str) -> Result<PathBuf, String> {
    let path = Path::new(directory)
        .canonicalize()
        .map_err(|error| format!("Could not open the project folder: {error}"))?;
    if !path.is_dir() {
        return Err("The selected project location is not a folder.".to_string());
    }
    Ok(path)
}

fn instructions_path(directory: &str) -> Result<PathBuf, String> {
    let path = checked_project_directory(directory)?.join("AGENTS.md");
    if let Ok(metadata) = fs::symlink_metadata(&path) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err("AGENTS.md must be a regular file, not a link or folder.".to_string());
        }
    }
    Ok(path)
}

fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Could not locate app data folder: {error}"))?;
    fs::create_dir_all(&data_dir)
        .map_err(|error| format!("Could not create app data folder: {error}"))?;
    Ok(data_dir.join("settings.json"))
}

#[tauri::command]
fn load_settings(app: AppHandle) -> Result<Value, String> {
    let file = settings_file(&app)?;
    if !file.exists() {
        return Ok(Value::Null);
    }
    let contents =
        fs::read_to_string(file).map_err(|error| format!("Could not read settings: {error}"))?;
    serde_json::from_str(&contents).map_err(|error| format!("Settings file is invalid: {error}"))
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: Value) -> Result<(), String> {
    let json = serde_json::to_string_pretty(&settings)
        .map_err(|error| format!("Could not save settings: {error}"))?;
    fs::write(settings_file(&app)?, json).map_err(|error| format!("Could not save settings: {error}"))
}

#[tauri::command]
fn read_project_instructions(directory: String) -> Result<String, String> {
    let path = instructions_path(&directory)?;
    match fs::read_to_string(path) {
        Ok(contents) => Ok(contents),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(format!("Could not read AGENTS.md: {error}")),
    }
}

#[tauri::command]
fn write_project_instructions(directory: String, contents: String) -> Result<(), String> {
    let path = instructions_path(&directory)?;
    let mut file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(path)
        .map_err(|error| format!("Could not save AGENTS.md: {error}"))?;
    file.write_all(contents.as_bytes())
        .map_err(|error| format!("Could not save AGENTS.md: {error}"))
}

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::new())
        .manage(agent::Agents::default())
        .manage(OpenChats::default())
        .manage(remote::Remote::default())
        .setup(|app| {
            remote::restore(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let label = window.label().to_string();
                window.state::<agent::Agents>().stop_window(&label);
                if let Ok(mut open) = window.state::<OpenChats>().0.lock() {
                    open.retain(|_, owner| *owner != label);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            ensure_server,
            api_request,
            select_folder,
            open_target,
            claim_chat,
            new_window,
            release_chat,
            trash_claude_chat,
            reveal_chat,
            select_tab,
            resolve_path,
            read_document,
            write_document,
            pick_file,
            speak,
            create_project_folder,
            list_archived_copilot_sessions,
            copilot_session_stats,
            list_saved_projects,
            save_project,
            read_project_instructions,
            write_project_instructions,
            load_settings,
            save_settings,
            agent::agent_available,
            agent::agent_start,
            agent::agent_send,
            agent::agent_stop,
            remote::remote_status,
            remote::remote_configure,
            remote::remote_publish
        ])
        .build(tauri::generate_context!())
        .expect("error while building OpenCode Accessible")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<AppState>().stop_server();
                app.state::<agent::Agents>().stop_all();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{find_claude_transcript, instructions_path, resolve_path, valid_api_path};
    use std::fs;

    #[cfg(unix)]
    use std::os::unix::fs::symlink;

    #[test]
    fn paths_resolve_relative_to_the_project_with_line_suffixes() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.md");
        std::fs::write(&file, "hi").unwrap();
        let base = dir.path().to_string_lossy().into_owned();
        let expected = file.canonicalize().unwrap().to_string_lossy().into_owned();
        assert_eq!(resolve_path("notes.md:12:3".into(), base.clone()).unwrap(), expected);
        assert_eq!(resolve_path(format!("file://{expected}"), base.clone()).unwrap(), expected);
        assert!(resolve_path("missing.md".into(), base).is_err());
    }

    #[test]
    fn api_requests_are_limited_to_api_routes() {
        assert!(valid_api_path("/api/session?limit=10"));
        assert!(!valid_api_path("http://127.0.0.1/api/session"));
        assert!(!valid_api_path("/api/../config"));
        assert!(!valid_api_path("/api/session\\..\\config"));
    }

    #[test]
    fn instructions_are_scoped_to_a_regular_project_file() {
        let temp = tempfile::tempdir().expect("temporary directory");
        let project = temp.path().join("project");
        fs::create_dir(&project).expect("create project");
        let project = project.canonicalize().expect("canonical project path");
        let directory = project.to_string_lossy().into_owned();

        assert_eq!(
            instructions_path(&directory).expect("instructions file"),
            project.join("AGENTS.md")
        );
        fs::create_dir(project.join("AGENTS.md")).expect("create invalid instructions folder");
        assert!(instructions_path(&directory).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn instructions_symlinks_are_rejected() {
        let temp = tempfile::tempdir().expect("temporary directory");
        let project = temp.path().join("project");
        fs::create_dir(&project).expect("create project");
        let outside = temp.path().join("outside.md");
        fs::write(&outside, "unchanged").expect("write fixture");
        symlink(outside, project.join("AGENTS.md")).expect("create symlink");

        assert!(instructions_path(&project.to_string_lossy()).is_err());
    }

    #[test]
    fn claude_transcripts_are_found_only_by_safe_ids() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("-Users-me-project");
        fs::create_dir(&project).unwrap();
        fs::write(project.join("abc-123.jsonl"), "{}").unwrap();
        assert_eq!(find_claude_transcript(root.path(), "abc-123"), Some(project.join("abc-123.jsonl")));
        assert_eq!(find_claude_transcript(root.path(), "missing"), None);
        assert_eq!(find_claude_transcript(root.path(), "../abc-123"), None);
        assert_eq!(find_claude_transcript(root.path(), ""), None);
    }
}
