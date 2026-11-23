use std::env;
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    DragDropEvent, Emitter, Manager, WindowEvent,
};

struct ManagedGateway {
    child: Mutex<Option<Child>>,
    url: Mutex<Option<String>>,
}

fn is_url_reachable(raw_url: &str) -> bool {
    let stripped = raw_url
        .trim_start_matches("http://")
        .trim_start_matches("https://");
    let host_port = stripped.split('/').next().unwrap_or("");
    if let Ok(addr) = host_port.parse::<SocketAddr>() {
        return TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok();
    }
    false
}

fn resolve_data_dir() -> Option<PathBuf> {
    if let Ok(data_dir) = env::var("WHALE_DATA") {
        let p = PathBuf::from(data_dir);
        if !p.as_os_str().is_empty() {
            return Some(p);
        }
    }
    env::var("HOME")
        .ok()
        .map(|h| PathBuf::from(h).join(".whale-girl"))
}

fn find_gateway_entry(app: &tauri::AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(manifest_dir) = env::var("CARGO_MANIFEST_DIR") {
        candidates.push(PathBuf::from(manifest_dir).join("..").join("..").join("gateway").join("index.mjs"));
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("gateway").join("index.mjs"));
    }
    if let Ok(cwd) = env::current_dir() {
        candidates.push(cwd.join("gateway").join("index.mjs"));
        candidates.push(cwd.join("..").join("gateway").join("index.mjs"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

#[tauri::command]
fn discover_gateway_url(app: tauri::AppHandle, state: tauri::State<'_, ManagedGateway>) -> Option<String> {
    if let Ok(url) = env::var("WHALE_GATEWAY_URL") {
        let trimmed = url.trim().trim_end_matches('/').to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }

    if let Ok(guard) = state.url.lock() {
        if let Some(cached) = guard.as_ref() {
            if is_url_reachable(cached) {
                return Some(cached.clone());
            }
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(data_dir) = env::var("WHALE_DATA") {
        candidates.push(PathBuf::from(data_dir).join("gateway.json"));
    }
    if let Ok(home) = env::var("HOME") {
        candidates.push(PathBuf::from(home).join(".whale-girl").join("gateway.json"));
    }

    for path in candidates {
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(url) = val.get("url").or_else(|| val.get("origin")).and_then(|v| v.as_str()) {
                    let trimmed = url.trim().trim_end_matches('/').to_string();
                    if !trimmed.is_empty() && is_url_reachable(&trimmed) {
                        return Some(trimmed);
                    }
                }
            }
        }
    }

    if env::var("WHALE_NO_AUTO_GATEWAY").is_ok() {
        return None;
    }

    // Auto-start standalone local Gateway if not already running.
    let entry = find_gateway_entry(&app)?;
    let data_dir = resolve_data_dir()?;
    let _ = fs::create_dir_all(&data_dir);
    let mut cmd = Command::new("node");
    cmd.arg(&entry)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg("0")
        .arg("--data-dir")
        .arg(&data_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = cmd.spawn().ok()?;
    let stdout = child.stdout.take()?;
    let mut reader = BufReader::new(stdout);
    let mut first_line = String::new();
    if reader.read_line(&mut first_line).is_ok() {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(first_line.trim()) {
            if let Some(url) = val.get("url").and_then(|v| v.as_str()) {
                let trimmed = url.trim().trim_end_matches('/').to_string();
                if let Ok(mut child_guard) = state.child.lock() {
                    *child_guard = Some(child);
                }
                if let Ok(mut url_guard) = state.url.lock() {
                    *url_guard = Some(trimmed.clone());
                }
                return Some(trimmed);
            }
        }
    }
    let _ = child.kill();
    None
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    let target = path.trim();
    if target.is_empty() {
        return Err("empty path".to_string());
    }
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(target).status();
    #[cfg(target_os = "linux")]
    let status = std::process::Command::new("xdg-open").arg(target).status();
    #[cfg(target_os = "windows")]
    let status = std::process::Command::new("cmd")
        .args(["/C", "start", "", target])
        .status();

    status
        .map_err(|e| e.to_string())
        .and_then(|s| if s.success() { Ok(()) } else { Err(format!("exit {s}")) })
}

#[tauri::command]
fn start_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        win.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn toggle_pet_window(app: tauri::AppHandle, visible: Option<bool>) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("pet") {
        let next = match visible {
            Some(v) => v,
            None => !win.is_visible().unwrap_or(true),
        };
        if next {
            win.show().map_err(|e| e.to_string())?;
        } else {
            win.hide().map_err(|e| e.to_string())?;
        }
        return Ok(next);
    }
    Ok(false)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(ManagedGateway {
            child: Mutex::new(None),
            url: Mutex::new(None),
        })
        .setup(|app| {
            let show_main = MenuItem::with_id(app, "show_main", "显示主窗口", true, None::<&str>)?;
            let toggle_pet = MenuItem::with_id(app, "toggle_pet", "显示 / 隐藏桌宠", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出鲸鱼娘", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_main, &toggle_pet, &quit])?;

            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("鲸鱼娘 HyperAgent")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show_main" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "toggle_pet" => {
                        if let Some(win) = app.get_webview_window("pet") {
                            if win.is_visible().unwrap_or(true) {
                                let _ = win.hide();
                            } else {
                                let _ = win.show();
                            }
                        }
                    }
                    "quit" => {
                        if let Ok(mut guard) = app.state::<ManagedGateway>().child.lock() {
                            if let Some(mut child) = guard.take() {
                                let _ = child.kill();
                            }
                        }
                        app.exit(0);
                    }
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            } else if window.label() == "pet" {
                if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                    let list: Vec<String> = paths
                        .iter()
                        .map(|p| p.to_string_lossy().to_string())
                        .collect();
                    if !list.is_empty() {
                        let _ = window.emit("pet://file-drop", list);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            discover_gateway_url,
            open_path,
            start_dragging,
            focus_main_window,
            toggle_pet_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
