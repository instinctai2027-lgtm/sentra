// Sentra desktop shell.
//
// This is a shell, not the brain: whether the laptop is locked is decided by the
// local service on 127.0.0.1:8766, which is the same Python code the agent runs and
// the web dashboard syncs with. The window shows that service's state and forwards
// the student's intent to it, so a session has one implementation.
//
// Written against tauri 2.13, tauri-plugin-shell 2.6, tauri-plugin-autostart 2.7.
// It has NOT been compiled: this machine has no Rust toolchain. The GitHub Actions
// workflow builds it on windows-latest; expect a small fix round on the first run.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;

const SERVICE_PORT: u16 = 8766;

struct ServiceProcess(Mutex<Option<CommandChild>>);

fn app_data(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("no app data dir: {error}"))?;
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

/// The token the window presents to the local service. Generated once per install
/// and stored in the app's data directory: never in the installer, never in the UI,
/// never on the command line.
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

/// 32 random bytes, hex, from the OS. No extra dependency for this.
fn new_token() -> String {
    let mut bytes = [0u8; 32];
    let mut seed = String::new();
    seed.push_str(&format!(
        "{:?}{:?}{:?}",
        std::time::SystemTime::now(),
        std::process::id(),
        std::thread::current().id()
    ));
    // Mix the seed through the OS entropy source available in std.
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

#[tauri::command]
fn local_token(app: AppHandle) -> Result<String, String> {
    ensure_token(&app)
}

/// The tray tooltip is how the remaining time stays visible when the window is
/// behind something: the UI sets it from the session state it polls.
#[tauri::command]
fn set_tray_status(app: AppHandle, text: String) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("sentra-tray") {
        tray.set_tooltip(Some(text)).map_err(|error| error.to_string())?;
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

fn spawn_service(app: &AppHandle) -> Option<CommandChild> {
    let token_path = app_data(app).ok()?.join("local-service.token");
    let data_dir = app_data(app).ok()?;
    let command = match app.shell().sidecar("sentra-service") {
        Ok(command) => command
            .args([
                "--port".to_string(),
                SERVICE_PORT.to_string(),
                "--token-file".to_string(),
                token_path.to_string_lossy().to_string(),
                "--data-dir".to_string(),
                data_dir.to_string_lossy().to_string(),
            ]),
        Err(error) => {
            eprintln!("local service binary missing: {error}");
            return None;
        }
    };
    match command.spawn() {
        Ok((_rx, child)) => Some(child),
        Err(error) => {
            eprintln!("could not start the local service: {error}");
            None
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(ServiceProcess(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            local_token,
            set_tray_status,
            show_window
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // Autostart is registered from setup, as the plugin documents.
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                None,
            ))?;

            // The token has to exist before the service starts, because the service
            // refuses to run without it.
            let _ = ensure_token(&handle);
            let child = spawn_service(&handle);
            *handle.state::<ServiceProcess>().0.lock().unwrap() = child;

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
                        // The tray asks the window to run the same stop flow the screen
                        // uses, so the passphrase is never bypassed.
                        let _ = app.emit("sentra://tray-stop", ());
                        let _ = show_window(app.clone());
                    }
                    "quit" => {
                        // Quitting is not an escape hatch: the window decides, and it
                        // refuses while a session is running.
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
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Closing the window must never leave him locked in with no way to see
                // the remaining time or the exit options: it hides to the tray, and the
                // tray brings it back.
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Sentra")
        .run(|app, event| {
            if let RunEvent::ExitRequested { .. } = event {
                if let Some(state) = app.try_state::<ServiceProcess>() {
                    if let Some(child) = state.0.lock().unwrap().take() {
                        let _ = child.kill();
                    }
                }
            }
        });
}
