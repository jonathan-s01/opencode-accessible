//! Generic stdio agent processes (Agent Client Protocol and similar).
//!
//! The Rust side only starts a command, writes lines to its stdin and forwards
//! each stdout line to the front end as an event. All protocol handling lives in
//! TypeScript, so a new agent is a command line rather than new Rust code.

use dirs::home_dir;
use serde::Serialize;
use std::{
    collections::HashMap,
    env,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    thread,
};
use tauri::{AppHandle, Emitter, Manager, State};

struct AgentProcess {
    generation: u64,
    child: Child,
    stdin: ChildStdin,
}

#[derive(Default)]
pub struct Agents {
    processes: Mutex<HashMap<String, AgentProcess>>,
    next_generation: AtomicU64,
}

impl Agents {
    pub fn stop_all(&self) {
        if let Ok(mut processes) = self.processes.lock() {
            for (_, mut process) in processes.drain() {
                let _ = process.child.kill();
                let _ = process.child.wait();
            }
        }
    }
}

impl Drop for Agents {
    fn drop(&mut self) {
        self.stop_all();
    }
}

#[derive(Clone, Serialize)]
struct LinePayload {
    id: String,
    generation: u64,
    line: String,
}

#[derive(Clone, Serialize)]
struct ExitPayload {
    id: String,
    generation: u64,
    code: Option<i32>,
}

fn extra_search_directories() -> Vec<PathBuf> {
    let mut directories = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = home_dir() {
        directories.extend([
            home.join(".local/bin"),
            home.join(".bun/bin"),
            home.join(".opencode/bin"),
            home.join(".cargo/bin"),
            home.join(".npm-global/bin"),
            home.join("bin"),
        ]);
    }
    directories
}

fn search_path() -> Vec<PathBuf> {
    let mut directories: Vec<PathBuf> = env::var_os("PATH")
        .map(|path| env::split_paths(&path).collect())
        .unwrap_or_default();
    for extra in extra_search_directories() {
        if !directories.contains(&extra) {
            directories.push(extra);
        }
    }
    directories
}

fn candidate_names(command: &str) -> Vec<String> {
    if cfg!(windows) && Path::new(command).extension().is_none() {
        ["exe", "cmd", "bat"]
            .iter()
            .map(|extension| format!("{command}.{extension}"))
            .collect()
    } else {
        vec![command.to_string()]
    }
}

pub fn resolve_executable(command: &str) -> Option<PathBuf> {
    if command.contains('/') || command.contains('\\') {
        let path = PathBuf::from(command);
        return path.is_file().then_some(path);
    }
    for directory in search_path() {
        for name in candidate_names(command) {
            let candidate = directory.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn child_path_variable() -> Option<std::ffi::OsString> {
    env::join_paths(search_path()).ok()
}

#[tauri::command]
pub fn agent_available(command: String) -> bool {
    resolve_executable(&command).is_some()
}

#[tauri::command]
pub fn agent_start(
    app: AppHandle,
    state: State<'_, Agents>,
    id: String,
    command: String,
    args: Vec<String>,
    cwd: Option<String>,
) -> Result<u64, String> {
    let mut processes = state
        .processes
        .lock()
        .map_err(|_| "Agent state is unavailable.".to_string())?;
    if let Some(existing) = processes.get_mut(&id) {
        if existing.child.try_wait().ok().flatten().is_none() {
            return Ok(existing.generation);
        }
        processes.remove(&id);
    }

    let executable = resolve_executable(&command).ok_or_else(|| {
        format!("`{command}` was not found. Install it or make it available on PATH, then try again.")
    })?;
    let mut process = Command::new(executable);
    process
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(path) = child_path_variable() {
        process.env("PATH", path);
    }
    match cwd.map(PathBuf::from).filter(|path| path.is_dir()).or_else(home_dir) {
        Some(directory) => {
            process.current_dir(directory);
        }
        None => {}
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        process.creation_flags(0x0800_0000);
    }

    let mut child = process
        .spawn()
        .map_err(|error| format!("Could not start `{command}`: {error}"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Could not open the agent's input.".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Could not open the agent's output.".to_string())?;
    let stderr = child.stderr.take();
    let generation = state.next_generation.fetch_add(1, Ordering::SeqCst) + 1;
    processes.insert(
        id.clone(),
        AgentProcess {
            generation,
            child,
            stdin,
        },
    );
    drop(processes);

    if let Some(stderr) = stderr {
        let app = app.clone();
        let id = id.clone();
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let _ = app.emit(
                    "agent-stderr",
                    LinePayload {
                        id: id.clone(),
                        generation,
                        line,
                    },
                );
            }
        });
    }

    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let _ = app.emit(
                "agent-line",
                LinePayload {
                    id: id.clone(),
                    generation,
                    line,
                },
            );
        }
        let code = {
            let agents = app.state::<Agents>();
            let mut code = None;
            if let Ok(mut processes) = agents.processes.lock() {
                if processes
                    .get(&id)
                    .is_some_and(|process| process.generation == generation)
                {
                    if let Some(mut process) = processes.remove(&id) {
                        code = process.child.wait().ok().and_then(|status| status.code());
                    }
                }
            }
            code
        };
        let _ = app.emit(
            "agent-exit",
            ExitPayload {
                id,
                generation,
                code,
            },
        );
    });

    Ok(generation)
}

#[tauri::command]
pub fn agent_send(state: State<'_, Agents>, id: String, line: String) -> Result<(), String> {
    if line.contains('\n') {
        return Err("Agent messages must be a single line.".to_string());
    }
    let mut processes = state
        .processes
        .lock()
        .map_err(|_| "Agent state is unavailable.".to_string())?;
    let process = processes
        .get_mut(&id)
        .ok_or_else(|| "The agent is not running.".to_string())?;
    process
        .stdin
        .write_all(line.as_bytes())
        .and_then(|_| process.stdin.write_all(b"\n"))
        .and_then(|_| process.stdin.flush())
        .map_err(|error| format!("Could not send to the agent: {error}"))
}

impl Agents {
    /// Stops every agent whose id ends with `-{label}`, i.e. the ones started by a window that has closed.
    pub fn stop_window(&self, label: &str) {
        let suffix = format!("-{label}");
        if let Ok(mut processes) = self.processes.lock() {
            let ids: Vec<String> = processes.keys().filter(|id| id.ends_with(&suffix)).cloned().collect();
            for id in ids {
                if let Some(mut process) = processes.remove(&id) {
                    let _ = process.child.kill();
                    let _ = process.child.wait();
                }
            }
        }
    }
}

#[tauri::command]
pub fn agent_stop(state: State<'_, Agents>, id: String) {
    if let Ok(mut processes) = state.processes.lock() {
        if let Some(mut process) = processes.remove(&id) {
            let _ = process.child.kill();
            let _ = process.child.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{candidate_names, resolve_executable};

    #[test]
    fn explicit_paths_are_not_searched() {
        assert!(resolve_executable("/definitely/not/a/real/agent").is_none());
    }

    #[test]
    fn plain_names_keep_their_spelling_off_windows() {
        if !cfg!(windows) {
            assert_eq!(candidate_names("copilot"), vec!["copilot".to_string()]);
        }
    }
}
