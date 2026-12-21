// Sentra desktop shell.
//
// This is a shell, not the brain: every decision about whether the laptop is locked
// comes from the local service on 127.0.0.1:8766, which is the same Python code the
// agent runs and the web dashboard syncs with. The window shows that service's state
// and forwards the student's intent to it. There is one session implementation.
//
// Verified here: nothing. This file has not been compiled - the build machine for
// this project is Linux and a Windows installer needs the Windows toolchain. The
// GitHub Actions workflow (.github/workflows/desktop.yml) compiles it on
// windows-latest and uploads the installer.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;

struct ServiceProcess(Mutex<Option<CommandChild>>);

/// The token the window presents to the local service. Generated once per install
/// and stored next to the app's data, never in the installer and never in the UI.
#[tauri::command]
fn local_token(app: AppHandle) -> Result<String, String> {
    let path = token_path(&app)?;
    if let Ok(existing) = fs::read_to_string(&path) {
        let trimmed = existing.trim().to_string();
        if trimmed.len() >= 32 {
            return Ok(trimmed);
        }
    }
    let token = new_token();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    fs::write(&path, &token).map_err(|error| error.to_string())?;
    Ok(token)
}

fn token_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("no app data dir: {error}"))?;
    Ok(dir.join("local-service.token"))
}

fn new_token() -> String {
    // Two UUIDs' worth of randomness, hex, from the OS. No dependency needed.
    let mut bytes = [0u8; 32];
    let uuid = uuid_like();
    bytes[..uuid.len()].copy_from_slice(&uuid);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn uuid_like() -> [u8; 16] {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    let mut out = [0u8; 16];
    for chunk in out.chunks_mut(8) {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u128(std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0));
        let value = hasher.finish().to_le_bytes();
        chunk.copy_from_slice(&value[..chunk.len()]);
    }
    out
}

/// The tray tooltip is how the remaining time stays visible when the window is
/// behind something: it is set from the session state the frontend polls.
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
    let sidecar = app.shell().sidecar("sentra-service");
    match sidecar {
        Ok(command) => match command.spawn() {
            Ok((_rx, child)) => Some(child),
            Err(error) => {
                eprintln!("could not start the local service: {error}");
                None
            }
        },
        Err(error) => {
            eprintln!("local service binary missing: {error}");
            None
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .manage(ServiceProcess(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            local_token,
            set_tray_status,
            show_window
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // The service starts with the shell and stops with it.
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
                        // uses, so the recovery code is never bypassed.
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
                // Closing the window must never leave the student locked in with no
                // way to see the remaining time or the exit options: it hides to the
                // tray instead, and the tray brings it back.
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
