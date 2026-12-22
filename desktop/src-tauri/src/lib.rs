// Sentra desktop shell.
//
// This is a shell, not the brain: whether the laptop is locked is decided by the
// local service on 127.0.0.1:8766, which is the same Python code the agent runs and
// the web dashboard syncs with. The window shows that service's state and forwards
// the student's intent to it, so a session has one implementation.
//
// The first real run on Windows showed the window opening with "Failed to fetch": the
// service it talks to was not up. A window that cannot reach its own service has to
// say why, in Arabic, on screen — and it has to try to fix it itself before asking
// anyone to read logs. Both are here: `ensure_service` starts the sidecar, waits for
// it, retries, and writes every step to %LOCALAPPDATA%\Sentra\logs\shell.log.
//
// Written against tauri 2.13, tauri-plugin-shell 2.6, tauri-plugin-autostart 2.7.

use std::fs;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

const SERVICE_PORT: u16 = 8766;

struct ServiceState {
    child: Mutex<Option<CommandChild>>,
    last_error: Mutex<Option<String>>,
    attempts: Mutex<u32>,
    exit_code: Mutex<Option<i32>>,
    // A service the window found already running on 8766 rather than the process it
    // started: kept so the card names the real pid and so a restart can replace it.
    adopted_pid: Mutex<Option<u32>>,
    service_version: Mutex<Option<String>>,
    port_owner: Mutex<Option<String>>,
}

#[derive(Serialize, Clone)]
struct Diagnostics {
    address: String,
    healthy: bool,
    service_pid: Option<u32>,
    sidecar_exists: bool,
    sidecar_path: String,
    log_path: String,
    service_log_path: String,
    last_error: Option<String>,
    exit_code: Option<i32>,
    attempts: u32,
    data_dir: String,
    // "ours" when this window started the service, "adopted" when it found a matching
    // one already running, "foreign" when something else holds the port, "none" when
    // nothing answers at all.
    port_owner: String,
    service_version: Option<String>,
    port_owner_pid: Option<u32>,
    port_owner_path: Option<String>,
}

/// What /health tells us about the process holding the port.
#[derive(Debug, PartialEq, serde::Deserialize)]
struct HealthInfo {
    #[serde(default)]
    service: Option<String>,
    #[serde(default)]
    pid: Option<u32>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default, rename = "appVersion")]
    app_version: Option<String>,
    // 0.1.0 answered /health without any of the fields above; this one is how a build
    // that old still identifies itself.
    #[serde(default, rename = "agentVersion")]
    agent_version: Option<String>,
}

#[derive(Debug, PartialEq)]
enum PortOwner {
    /// Our own sidecar, built by this same shell build.
    Ours(HealthInfo),
    /// A Sentra service from an older build. Identified by its /health answer (an old
    /// build carries no `service` marker) or by the executable that holds the port.
    Stale {
        pid: Option<u32>,
        path: Option<String>,
        version: Option<String>,
    },
    /// Something the window could not identify as its own product.
    Foreign {
        pid: Option<u32>,
        path: Option<String>,
    },
    /// The port accepts a connection and answers nothing useful.
    Silent,
}

fn app_data(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("no app data dir: {error}"))?;
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

/// One folder for both logs, and the folder the diagnostic card names:
/// %LOCALAPPDATA%\Sentra\logs on Windows. The service is told to write there too, so a
/// user's screenshot names files that exist and hold both sides of the story.
fn logs_dir(app: &AppHandle) -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            let dir = PathBuf::from(local).join("Sentra").join("logs");
            let _ = fs::create_dir_all(&dir);
            return dir;
        }
    }
    let dir = app
        .path()
        .app_log_dir()
        .unwrap_or_else(|_| {
            app_data(app)
                .unwrap_or_else(|_| std::env::temp_dir())
                .join("logs")
        });
    let _ = fs::create_dir_all(&dir);
    dir
}

/// A second copy of the app beside the first is how "Sentra1" happens: two installs, two
/// sidecars, one port. The window cannot merge them, but it can say so in the log the
/// diagnostic card points at.
fn warn_second_install(app: &AppHandle) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(dir) = exe.parent() else { return };
    let Some(parent) = dir.parent() else { return };
    if dir.ends_with("Sentra") {
        return;
    }
    let other = parent.join("Sentra").join("sentra-service.exe");
    if other.exists() {
        log_line(
            app,
            "shell.log",
            &format!(
                "warning: this copy runs from {} and another install exists at {}; uninstall the extra one",
                dir.to_string_lossy(),
                other.to_string_lossy()
            ),
        );
    }
}

fn now_stamp() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0);
    format!("{seconds}")
}

/// One line per event, appended. The log is the only way a user's report can be
/// diagnosed without guessing, so every startup decision lands here.
fn log_line(app: &AppHandle, name: &str, message: &str) {
    let path = logs_dir(app).join(name);
    let line = format!("[{}] {}\n", now_stamp(), message);
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = file.write_all(line.as_bytes());
    }
}

fn remember_error(app: &AppHandle, message: &str) {
    log_line(app, "shell.log", &format!("error: {message}"));
    if let Some(state) = app.try_state::<ServiceState>() {
        *state.last_error.lock().unwrap() = Some(message.to_string());
    }
}

/// A TCP connect is enough to know whether anything is listening: the service binds
/// 127.0.0.1 only, so a closed port is the whole failure.
fn port_open() -> bool {
    let address = format!("127.0.0.1:{SERVICE_PORT}");
    match address.to_socket_addrs() {
        Ok(mut addrs) => match addrs.next() {
            Some(addr) => TcpStream::connect_timeout(&addr, Duration::from_millis(400)).is_ok(),
            None => false,
        },
        Err(_) => false,
    }
}

/// Asks the service for its health line. A port that accepts and then says nothing is
/// a different failure from a closed port, and the log should show which one it was.
fn health_body(app: &AppHandle) -> Option<String> {
    health_probe(app).map(|(status, _)| status)
}

/// Status line plus body, so the window can tell its own sidecar from a stranger. The
/// request carries the local token because /health answers only the install that owns it.
fn health_probe(app: &AppHandle) -> Option<(String, String)> {
    let token = ensure_token(app).ok()?;
    let mut stream = TcpStream::connect(("127.0.0.1", SERVICE_PORT)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1200)));
    let request = format!(
        "GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nx-sentra-local-token: {token}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = String::new();
    stream.read_to_string(&mut response).ok()?;
    let status = response.lines().next().unwrap_or("").to_string();
    let body = response
        .split_once("\r\n\r\n")
        .map(|(_, body)| body.to_string())
        .unwrap_or_default();
    Some((status, body))
}

/// Who holds 8766 right now, and whether it is ours.
fn port_owner(app: &AppHandle) -> PortOwner {
    if let Some((_status, body)) = health_probe(app) {
        if let Ok(info) = serde_json::from_str::<HealthInfo>(&body) {
            let marked = info.service.as_deref() == Some("sentra-service");
            let same_build = info.app_version.as_deref() == Some(env!("CARGO_PKG_VERSION"));
            if marked && same_build {
                return PortOwner::Ours(info);
            }
            // A build older than this window answers /health without the `service`
            // marker. It is still our product and must not be called a stranger.
            if marked || info.agent_version.is_some() {
                return PortOwner::Stale {
                    pid: info.pid,
                    path: None,
                    version: info.version,
                };
            }
        }
    }

    // /health did not identify the listener: another token, another protocol, or a build
    // too old to have said anything useful. Ask Windows which executable owns the port,
    // and trust the process name only for a program we ship.
    if let Some(pid) = port_listener_pid() {
        let path = process_path(pid);
        if path.as_deref().map(is_our_sidecar).unwrap_or(false) {
            return PortOwner::Stale {
                pid: Some(pid),
                path,
                version: None,
            };
        }
        return PortOwner::Foreign {
            pid: Some(pid),
            path,
        };
    }
    if port_open() {
        PortOwner::Foreign {
            pid: None,
            path: None,
        }
    } else {
        PortOwner::Silent
    }
}

/// The pid listening on our port, from netstat. Windows-only; elsewhere the window
/// simply cannot identify a listener and says so.
#[cfg(windows)]
fn port_listener_pid() -> Option<u32> {
    let output = std::process::Command::new("netstat")
        .args(["-ano", "-p", "tcp"])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let needle = format!(":{SERVICE_PORT}");
    for line in text.lines() {
        if !line.contains(&needle) || !line.to_uppercase().contains("LISTENING") {
            continue;
        }
        if let Some(pid) = line.split_whitespace().last().and_then(|value| value.parse().ok()) {
            return Some(pid);
        }
    }
    None
}

#[cfg(not(windows))]
fn port_listener_pid() -> Option<u32> {
    None
}

/// The executable behind a pid. PowerShell is present on every Windows this ships to;
/// wmic is deprecated and already missing on some builds.
#[cfg(windows)]
fn process_path(pid: u32) -> Option<String> {
    let script = format!("(Get-Process -Id {pid} -ErrorAction SilentlyContinue).Path");
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

#[cfg(not(windows))]
fn process_path(_pid: u32) -> Option<String> {
    None
}

/// Our own sidecar, whatever folder it was installed into (`Sentra`, `Sentra1`, ...).
fn is_our_sidecar(path: &str) -> bool {
    path.to_lowercase().replace('/', "\\").ends_with("sentra-service.exe")
}

/// Ends a process the window did not start. The pid comes from that process's own
/// /health, so this only ever targets the service that answered on our port.
fn kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/F", "/T"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status();
    }
}

fn sidecar_candidates(app: &AppHandle) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("sentra-service.exe"));
            candidates.push(dir.join("sentra-service-x86_64-pc-windows-msvc.exe"));
        }
    }
    if let Ok(resources) = app.path().resource_dir() {
        candidates.push(resources.join("sentra-service.exe"));
        candidates.push(resources.join("bin/sentra-service-x86_64-pc-windows-msvc.exe"));
    }
    candidates
}

fn ensure_token(app: &AppHandle) -> Result<String, String> {
    let path = app_data(app)?.join("local-service.token");
    if let Ok(existing) = fs::read_to_string(&path) {
        let trimmed = existing.trim().to_string();
        if trimmed.len() >= 32 {
            return Ok(trimmed);
        }
    }
    let token = new_token();
    fs::write(&path, &token).map_err(|error| error.to_string())?;
    Ok(token)
}

/// 32 random bytes, hex, mixed from the OS clock and this process. No extra dependency.
fn new_token() -> String {
    let mut bytes = [0u8; 32];
    let mut seed = String::new();
    seed.push_str(&format!(
        "{:?}{:?}{:?}",
        std::time::SystemTime::now(),
        std::process::id(),
        std::thread::current().id()
    ));
    let mut state: u64 = 0xcbf2_9ce4_8422_2325;
    for (index, byte) in seed.bytes().enumerate() {
        state ^= byte as u64;
        state = state.wrapping_mul(0x1000_0000_01b3);
        bytes[index % 32] ^= (state >> ((index % 8) * 8)) as u8;
    }
    let extra = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    for (index, byte) in extra.to_le_bytes().iter().enumerate() {
        bytes[index] ^= byte;
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Starts the sidecar if nothing is listening. The window never depends on a Windows
/// service having been registered: it starts its own child process.
fn spawn_service(app: &AppHandle) -> Option<CommandChild> {
    let data_dir = match app_data(app) {
        Ok(dir) => dir,
        Err(error) => {
            remember_error(app, &format!("no data dir: {error}"));
            return None;
        }
    };
    let token_path = data_dir.join("local-service.token");
    // The service is told where the log lives and which build started it: the first
    // keeps both logs in one folder, the second lets the next window recognise it.
    let log_dir = logs_dir(app);
    let command = match app.shell().sidecar("sentra-service") {
        Ok(command) => command.args([
            "--port".to_string(),
            SERVICE_PORT.to_string(),
            "--token-file".to_string(),
            token_path.to_string_lossy().to_string(),
            "--data-dir".to_string(),
            data_dir.to_string_lossy().to_string(),
            "--log-dir".to_string(),
            log_dir.to_string_lossy().to_string(),
            "--app-version".to_string(),
            env!("CARGO_PKG_VERSION").to_string(),
        ]),
        Err(error) => {
            remember_error(app, &format!("sidecar not found by the shell plugin: {error}"));
            return None;
        }
    };
    match command.spawn() {
        Ok((mut rx, child)) => {
            log_line(app, "shell.log", &format!("sidecar started, pid {}", child.pid()));
            let handle = app.clone();
            // The sidecar's own output is the only trace of a crash on the student's
            // machine, so it goes straight into service.log.
            tauri::async_runtime::spawn(async move {
                while let Some(event) = rx.recv().await {
                    match event {
                        CommandEvent::Stdout(line) => {
                            let text = String::from_utf8_lossy(&line).to_string();
                            log_line(&handle, "service.log", &format!("out: {}", text.trim_end()));
                        }
                        CommandEvent::Stderr(line) => {
                            let text = String::from_utf8_lossy(&line).to_string();
                            log_line(&handle, "service.log", &format!("err: {}", text.trim_end()));
                        }
                        CommandEvent::Terminated(payload) => {
                            log_line(
                                &handle,
                                "service.log",
                                &format!("terminated: code {:?}", payload.code),
                            );
                            if let Some(state) = handle.try_state::<ServiceState>() {
                                *state.exit_code.lock().unwrap() = payload.code;
                            }
                        }
                        _ => {}
                    }
                }
            });
            Some(child)
        }
        Err(error) => {
            remember_error(app, &format!("could not start the sidecar: {error}"));
            None
        }
    }
}

/// Brings the local service up. A port that already answers is not automatically good:
/// it may be this build's own sidecar (adopt it), a leftover from an older install
/// (replace it), or a different program entirely (say so and stop).
fn ensure_service(app: &AppHandle) -> bool {
    if port_open() {
        match port_owner(app) {
            PortOwner::Ours(info) => {
                if let Some(state) = app.try_state::<ServiceState>() {
                    *state.adopted_pid.lock().unwrap() = info.pid;
                    *state.service_version.lock().unwrap() = info.version.clone();
                    *state.port_owner.lock().unwrap() = Some("adopted".to_string());
                }
                log_line(
                    app,
                    "shell.log",
                    &format!(
                        "a matching service is already running on {SERVICE_PORT}, pid {:?}; using it",
                        info.pid
                    ),
                );
                return true;
            }
            PortOwner::Stale { pid, path, version } => {
                log_line(
                    app,
                    "shell.log",
                    &format!(
                        "an older Sentra service holds {SERVICE_PORT} (pid {pid:?}, path {path:?}, version {version:?}); replacing it"
                    ),
                );
                if let Some(pid) = pid {
                    kill_pid(pid);
                }
                wait_port_closed(20);
            }
            PortOwner::Foreign { pid, path } => {
                if let Some(state) = app.try_state::<ServiceState>() {
                    *state.port_owner.lock().unwrap() = Some("foreign".to_string());
                }
                remember_error(
                    app,
                    &format!(
                        "another program is answering on 127.0.0.1:{SERVICE_PORT} (pid {pid:?}, path {path:?}); the window cannot use it"
                    ),
                );
                return false;
            }
            PortOwner::Silent => {
                log_line(
                    app,
                    "shell.log",
                    &format!("{SERVICE_PORT} accepts a connection but answers nothing; waiting for it to clear"),
                );
                wait_port_closed(10);
            }
        }
    }
    if let Some(state) = app.try_state::<ServiceState>() {
        *state.attempts.lock().unwrap() += 1;
        *state.adopted_pid.lock().unwrap() = None;
    }
    log_line(app, "shell.log", "starting the local service");
    let child = spawn_service(app);
    if let Some(state) = app.try_state::<ServiceState>() {
        *state.child.lock().unwrap() = child;
    }
    // Six seconds here, not twenty: the window must appear quickly, and the screen
    // keeps retrying by itself (with the diagnostics card) if the service is slower.
    for attempt in 0..12 {
        if port_open() {
            if let Some(state) = app.try_state::<ServiceState>() {
                *state.port_owner.lock().unwrap() = Some("ours".to_string());
            }
            log_line(app, "shell.log", &format!("service is up after {} waits", attempt));
            return true;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    if let Some(state) = app.try_state::<ServiceState>() {
        *state.port_owner.lock().unwrap() = Some("none".to_string());
    }
    remember_error(
        app,
        "the local service did not open port 8766 within 6 seconds; the window will keep retrying",
    );
    false
}

/// Waits for a port to stop answering, half a second at a time.
fn wait_port_closed(attempts: u32) -> bool {
    for _ in 0..attempts {
        if !port_open() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    !port_open()
}

/// Remembers where the window was, so the app opens where he left it.
fn save_geometry(app: &AppHandle, window: &tauri::Window) {
    let path = match app_data(app) {
        Ok(dir) => dir.join("window.json"),
        Err(_) => return,
    };
    let size = window.inner_size().ok();
    let position = window.outer_position().ok();
    let payload = format!(
        "{{\"width\":{},\"height\":{},\"x\":{},\"y\":{}}}",
        size.map(|s| s.width).unwrap_or(0),
        size.map(|s| s.height).unwrap_or(0),
        position.map(|p| p.x).unwrap_or(0),
        position.map(|p| p.y).unwrap_or(0)
    );
    let _ = fs::write(path, payload);
}

fn restore_geometry(app: &AppHandle) {
    let path = match app_data(app) {
        Ok(dir) => dir.join("window.json"),
        Err(_) => return,
    };
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(_) => return,
    };
    let parsed: serde_json::Value = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(_) => return,
    };
    let width = parsed.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let height = parsed.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let x = parsed.get("x").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
    let y = parsed.get("y").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
    if let Some(window) = app.get_webview_window("main") {
        if width >= 720 && height >= 560 {
            let _ = window.set_size(tauri::PhysicalSize::new(width, height));
            // A window remembered on a monitor that is gone would open off-screen.
            if x > -20000 && y > -20000 && (x != 0 || y != 0) {
                let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
            }
        }
    }
}

/// Quitting is only offered when nothing is being enforced; the window decides and
/// calls this, so the tray cannot be used as an escape hatch.
#[tauri::command]
fn quit_app(app: AppHandle) {
    log_line(&app, "shell.log", "quit requested from the tray");
    if let Some(state) = app.try_state::<ServiceState>() {
        if let Some(child) = state.child.lock().unwrap().take() {
            let _ = child.kill();
        }
    }
    app.exit(0);
}

#[tauri::command]
fn local_token(app: AppHandle) -> Result<String, String> {
    ensure_token(&app)
}

/// What the window shows when it cannot talk to the service: the address, whether
/// anything is listening, where the binary should be, and where the logs are.
#[tauri::command]
fn diagnostics(app: AppHandle) -> Diagnostics {
    let candidates = sidecar_candidates(&app);
    let (sidecar_path, sidecar_exists) = candidates
        .iter()
        .find(|path| path.exists())
        .map(|path| (path.to_string_lossy().to_string(), true))
        .unwrap_or_else(|| {
            (
                candidates
                    .first()
                    .map(|path| path.to_string_lossy().to_string())
                    .unwrap_or_default(),
                false,
            )
        });
    let state = app.try_state::<ServiceState>();
    // healthy means our own service is answering. An open port held by something else is
    // the opposite of healthy, and showing it as healthy was the bug in the first card.
    let owner = port_owner(&app);
    let (owner_pid, owner_path) = match &owner {
        PortOwner::Ours(info) => (info.pid, None),
        PortOwner::Stale { pid, path, .. } => (*pid, path.clone()),
        PortOwner::Foreign { pid, path } => (*pid, path.clone()),
        PortOwner::Silent => (None, None),
    };
    let healthy = matches!(&owner, PortOwner::Ours(_));
    // The live answer decides the label, not what an earlier startup stored: a card copied
    // after the service died has to say "none", not keep claiming "ours".
    let owner_label = match &owner {
        PortOwner::Ours(_) => "ours",
        PortOwner::Stale { .. } => "stale",
        PortOwner::Foreign { .. } => "foreign",
        PortOwner::Silent => "none",
    }
    .to_string();
    let (pid, last_error, attempts, exit_code, service_version) = match state {
        Some(state) => {
            let child_pid = state.child.lock().unwrap().as_ref().map(|child| child.pid());
            let adopted = *state.adopted_pid.lock().unwrap();
            (
                child_pid.or(adopted),
                state.last_error.lock().unwrap().clone(),
                *state.attempts.lock().unwrap(),
                *state.exit_code.lock().unwrap(),
                state.service_version.lock().unwrap().clone(),
            )
        }
        None => (None, None, 0, None, None),
    };
    Diagnostics {
        address: format!("http://127.0.0.1:{SERVICE_PORT}"),
        healthy,
        service_pid: pid,
        sidecar_exists,
        sidecar_path,
        log_path: logs_dir(&app).join("shell.log").to_string_lossy().to_string(),
        service_log_path: logs_dir(&app)
            .join("service.log")
            .to_string_lossy()
            .to_string(),
        last_error,
        exit_code,
        attempts,
        data_dir: app_data(&app)
            .map(|dir| dir.to_string_lossy().to_string())
            .unwrap_or_default(),
        port_owner: owner_label,
        service_version,
        port_owner_pid: owner_pid,
        port_owner_path: owner_path,
    }
}

#[tauri::command]
fn restart_service(app: AppHandle) -> Result<Diagnostics, String> {
    log_line(&app, "shell.log", "restart requested from the window");
    if let Some(state) = app.try_state::<ServiceState>() {
        if let Some(child) = state.child.lock().unwrap().take() {
            let _ = child.kill();
        }
        // An adopted service is not ours to keep: replace it with one this window owns.
        if let Some(pid) = state.adopted_pid.lock().unwrap().take() {
            kill_pid(pid);
        }
        *state.port_owner.lock().unwrap() = Some("none".to_string());
    }
    wait_port_closed(10);
    ensure_service(&app);
    Ok(diagnostics(app))
}

/// One explicit action for the case the window cannot fix alone: a Sentra service from an
/// older build still holds the port after the automatic replace failed. It only ever
/// stops a process whose executable is our own sidecar; anything else is refused and
/// logged.
#[tauri::command]
fn stop_old_service(app: AppHandle) -> Result<Diagnostics, String> {
    log_line(&app, "shell.log", "stop_old_service requested from the window");
    if let Some(pid) = port_listener_pid() {
        let path = process_path(pid);
        if path.as_deref().map(is_our_sidecar).unwrap_or(false) {
            log_line(
                &app,
                "shell.log",
                &format!("stopping an older Sentra service, pid {pid} ({path:?})"),
            );
            kill_pid(pid);
            wait_port_closed(20);
        } else {
            remember_error(
                &app,
                &format!("refusing to stop pid {pid}: {path:?} is not our sidecar"),
            );
        }
    }
    ensure_service(&app);
    Ok(diagnostics(app))
}

#[tauri::command]
fn set_tray_status(app: AppHandle, text: String) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("sentra-tray") {
        tray.set_tooltip(Some(text))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn show_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        window.show().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Keeps the service alive for as long as the app runs. A frozen Python child can die
/// on a machine Defender dislikes; the window should recover instead of sitting on a
/// dead port until someone restarts the whole app.
fn watch_service(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut restarts = 0;
        loop {
            std::thread::sleep(Duration::from_secs(10));
            // "Something answers on the port" is not the same as "our service is alive":
            // an adopted process that died leaves the port to whoever takes it next, and a
            // stranger answering there is not a reason to stop watching.
            let alive = port_open() && matches!(port_owner(&app), PortOwner::Ours(_));
            if alive {
                restarts = 0;
                continue;
            }
            if restarts >= 3 {
                remember_error(
                    &app,
                    "the local service stopped and was restarted three times; not retrying again",
                );
                break;
            }
            restarts += 1;
            log_line(
                &app,
                "shell.log",
                &format!("service is down; restart attempt {restarts}"),
            );
            ensure_service(&app);
        }
    });
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(ServiceState {
            child: Mutex::new(None),
            last_error: Mutex::new(None),
            attempts: Mutex::new(0),
            exit_code: Mutex::new(None),
            adopted_pid: Mutex::new(None),
            service_version: Mutex::new(None),
            port_owner: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            local_token,
            set_tray_status,
            show_window,
            diagnostics,
            restart_service,
            stop_old_service,
            quit_app
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            log_line(&handle, "shell.log", "shell starting");
            warn_second_install(&handle);

            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                None,
            ))?;

            // The token has to exist before the service starts, because the service
            // refuses to run without it.
            if let Err(error) = ensure_token(&handle) {
                remember_error(&handle, &format!("could not write the token file: {error}"));
            }
            // Waiting for the port here means the window's first request lands on a
            // service that is already up, instead of showing a fetch error at startup.
            let healthy = ensure_service(&handle);
            if healthy {
                if let Some(status) = health_body(&handle) {
                    log_line(&handle, "shell.log", &format!("health: {status}"));
                }
            }

            restore_geometry(&handle);
            watch_service(handle.clone());

            let show = MenuItem::with_id(app, "show", "إظهار Sentra", true, None::<&str>)?;
            let stop = MenuItem::with_id(app, "stop", "إيقاف الجلسة", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "خروج", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &stop, &quit])?;

            TrayIconBuilder::with_id("sentra-tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Sentra")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        let _ = show_window(app.clone());
                    }
                    "stop" => {
                        let _ = app.emit("sentra://tray-stop", ());
                        let _ = show_window(app.clone());
                    }
                    "quit" => {
                        let _ = app.emit("sentra://tray-quit", ());
                        let _ = show_window(app.clone());
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle().clone();
                        let _ = show_window(app);
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                save_geometry(&window.app_handle().clone(), window);
                api.prevent_close();
                let _ = window.hide();
            }
            WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                save_geometry(&window.app_handle().clone(), window);
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building Sentra")
        .run(|app, event| {
            if let RunEvent::ExitRequested { .. } = event {
                if let Some(state) = app.try_state::<ServiceState>() {
                    if let Some(child) = state.child.lock().unwrap().take() {
                        let _ = child.kill();
                    }
                }
            }
        });
}
