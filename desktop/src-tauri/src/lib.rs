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
}

fn app_data(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("no app data dir: {error}"))?;
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

fn logs_dir(app: &AppHandle) -> PathBuf {
    let dir = app_data(app)
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("logs");
    let _ = fs::create_dir_all(&dir);
    dir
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
fn health_body() -> Option<String> {
    let mut stream = TcpStream::connect(("127.0.0.1", SERVICE_PORT)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1200)));
    stream
        .write_all(b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        .ok()?;
    let mut response = String::new();
    stream.read_to_string(&mut response).ok()?;
    Some(response.lines().next().unwrap_or("").to_string())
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
    let command = match app.shell().sidecar("sentra-service") {
        Ok(command) => command.args([
            "--port".to_string(),
            SERVICE_PORT.to_string(),
            "--token-file".to_string(),
            token_path.to_string_lossy().to_string(),
            "--data-dir".to_string(),
            data_dir.to_string_lossy().to_string(),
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

/// Brings the local service up: reuse a running one, otherwise start it and wait for
/// the port, retrying while the frozen Python unpacks itself.
fn ensure_service(app: &AppHandle) -> bool {
    if port_open() {
        log_line(app, "shell.log", "a service is already listening on 8766");
        return true;
    }
    if let Some(state) = app.try_state::<ServiceState>() {
        *state.attempts.lock().unwrap() += 1;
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
            log_line(app, "shell.log", &format!("service is up after {} waits", attempt));
            return true;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    remember_error(
        app,
        "the local service did not open port 8766 within 6 seconds; the window will keep retrying",
    );
    false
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
    let (pid, last_error, attempts, exit_code) = match state {
        Some(state) => (
            state
                .child
                .lock()
                .unwrap()
                .as_ref()
                .map(|child| child.pid()),
            state.last_error.lock().unwrap().clone(),
            *state.attempts.lock().unwrap(),
            *state.exit_code.lock().unwrap(),
        ),
        None => (None, None, 0, None),
    };
    Diagnostics {
        address: format!("http://127.0.0.1:{SERVICE_PORT}"),
        healthy: port_open(),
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
    }
}

#[tauri::command]
fn restart_service(app: AppHandle) -> Result<Diagnostics, String> {
    log_line(&app, "shell.log", "restart requested from the window");
    if let Some(state) = app.try_state::<ServiceState>() {
        if let Some(child) = state.child.lock().unwrap().take() {
            let _ = child.kill();
        }
    }
    std::thread::sleep(Duration::from_millis(300));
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
            if port_open() {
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
        })
        .invoke_handler(tauri::generate_handler![
            local_token,
            set_tray_status,
            show_window,
            diagnostics,
            restart_service,
            quit_app
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            log_line(&handle, "shell.log", "shell starting");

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
                if let Some(status) = health_body() {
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
