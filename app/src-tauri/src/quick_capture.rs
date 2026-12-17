//! macOS system-wide global hotkey (Carbon RegisterEventHotKey, zero Accessibility
//! permissions required) and floating cross-Space Quick Capture window controller.

use std::sync::{
    atomic::{AtomicBool, Ordering as AtomicOrdering},
    Mutex, OnceLock,
};

static SUPPRESS_BLUR_HIDE: AtomicBool = AtomicBool::new(false);

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewWindow};

/// Modifier bitmask shared between Rust and TypeScript.
pub const MOD_CMD: u32 = 1 << 0;
pub const MOD_SHIFT: u32 = 1 << 1;
pub const MOD_ALT: u32 = 1 << 2;
pub const MOD_CTRL: u32 = 1 << 3;

/// Default macOS virtual key code for Space (`kVK_Space = 0x31 = 49`).
pub const DEFAULT_KEY_CODE: u32 = 49;
pub const DEFAULT_MODIFIERS: u32 = MOD_ALT;
pub const DEFAULT_LABEL: &str = "⌥Space";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickHotkeyConfig {
    pub enabled: bool,
    pub key_code: u32,
    pub modifiers: u32,
    pub label: String,
}

impl Default for QuickHotkeyConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            key_code: DEFAULT_KEY_CODE,
            modifiers: DEFAULT_MODIFIERS,
            label: DEFAULT_LABEL.to_string(),
        }
    }
}

static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
static CURRENT_CONFIG: OnceLock<Mutex<QuickHotkeyConfig>> = OnceLock::new();

fn config_lock() -> &'static Mutex<QuickHotkeyConfig> {
    CURRENT_CONFIG.get_or_init(|| Mutex::new(QuickHotkeyConfig::default()))
}

pub fn current_config() -> QuickHotkeyConfig {
    config_lock().lock().map(|g| g.clone()).unwrap_or_default()
}

/// Position the Quick Capture window horizontally centered and ~22% from the top
/// of the monitor currently containing the mouse cursor (falling back to primary).
fn position_quick_window(win: &WebviewWindow) {
    let monitor = win
        .cursor_position()
        .ok()
        .and_then(|cursor| {
            win.available_monitors().ok().and_then(|list| {
                list.into_iter().find(|m| {
                    let pos = m.position();
                    let size = m.size();
                    let x = cursor.x;
                    let y = cursor.y;
                    x >= pos.x as f64
                        && x <= (pos.x + size.width as i32) as f64
                        && y >= pos.y as f64
                        && y <= (pos.y + size.height as i32) as f64
                })
            })
        })
        .or_else(|| win.primary_monitor().ok().flatten())
        .or_else(|| win.current_monitor().ok().flatten());

    let Some(m) = monitor else { return };
    let sf = m.scale_factor();
    let work = m.work_area();
    let wx = work.position.x as f64 / sf;
    let wy = work.position.y as f64 / sf;
    let ww = work.size.width as f64 / sf;
    let wh = work.size.height as f64 / sf;

    let (win_w, _win_h) = win
        .outer_size()
        .ok()
        .map(|s| {
            let l = s.to_logical::<f64>(sf);
            (l.width, l.height)
        })
        .unwrap_or((560.0, 84.0));

    let x = (wx + (ww - win_w) / 2.0).round();
    let y = (wy + (wh * 0.20).clamp(64.0, 200.0)).round();
    let _ = win.set_position(LogicalPosition::new(x, y));
}

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicI32, Ordering};

    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSApplication, NSApplicationActivationOptions, NSRunningApplication, NSWindow,
        NSWindowCollectionBehavior, NSWorkspace,
    };
    use crate::macos_glass::{apply_window_glass, GlassSpec};

    const K_EVENT_CLASS_KEYBOARD: u32 = u32::from_be_bytes(*b"keyb");
    const K_EVENT_HOT_KEY_PRESSED: u32 = 5;
    const HOTKEY_SIGNATURE: u32 = u32::from_be_bytes(*b"BLOO");
    const HOTKEY_ID: u32 = 1;

    // Carbon modifier masks (Events.h)
    const CARBON_CMD_KEY: u32 = 1 << 8;
    const CARBON_SHIFT_KEY: u32 = 1 << 9;
    const CARBON_OPTION_KEY: u32 = 1 << 11;
    const CARBON_CONTROL_KEY: u32 = 1 << 12;

    // Floating above full-screen apps without blocking system alerts (NSStatusWindowLevel = 25)
    const QUICK_WINDOW_LEVEL: isize = 25;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct EventTypeSpec {
        event_class: u32,
        event_kind: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct EventHotKeyID {
        signature: u32,
        id: u32,
    }

    type EventHandlerUPP = extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> i32;

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn GetApplicationEventTarget() -> *mut c_void;
        fn InstallEventHandler(
            in_target: *mut c_void,
            in_handler: EventHandlerUPP,
            in_num_types: u32,
            in_list: *const EventTypeSpec,
            in_user_data: *mut c_void,
            out_ref: *mut *mut c_void,
        ) -> i32;
        fn RegisterEventHotKey(
            in_hot_key_code: u32,
            in_hot_key_modifiers: u32,
            in_hot_key_id: EventHotKeyID,
            in_target: *mut c_void,
            in_options: u32,
            out_ref: *mut *mut c_void,
        ) -> i32;
        fn UnregisterEventHotKey(in_hot_key: *mut c_void) -> i32;
    }

    struct HotKeySlot(usize);
    static HOTKEY_REF: Mutex<HotKeySlot> = Mutex::new(HotKeySlot(0));
    static HANDLER_INSTALLED: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    /// PID of the frontmost app before Quick Capture appeared, so hiding returns focus cleanly.
    static PREV_FRONT_PID: AtomicI32 = AtomicI32::new(0);

    fn to_carbon_modifiers(mask: u32) -> u32 {
        let mut out = 0u32;
        if (mask & MOD_CMD) != 0 {
            out |= CARBON_CMD_KEY;
        }
        if (mask & MOD_SHIFT) != 0 {
            out |= CARBON_SHIFT_KEY;
        }
        if (mask & MOD_ALT) != 0 {
            out |= CARBON_OPTION_KEY;
        }
        if (mask & MOD_CTRL) != 0 {
            out |= CARBON_CONTROL_KEY;
        }
        out
    }

    extern "C" fn on_hotkey_event(
        _next_handler: *mut c_void,
        _event: *mut c_void,
        _user_data: *mut c_void,
    ) -> i32 {
        if let Some(app) = APP_HANDLE.get() {
            toggle_quick_window(app);
        }
        0 // noErr
    }

    /// Configure the `quick` NSWindow with the unified hardware glass engine
    /// (Tier 1 macOS 26+ NSGlassEffectView -> Tier 2 NSVisualEffectView fallback)
    /// across all Spaces and above fullscreen apps without pulling the main window forward.
    pub fn configure_quick_window(win: &WebviewWindow) {
        if let Ok(ns_ptr) = win.ns_window() {
            unsafe {
                let ns_win = &*(ns_ptr as *const NSWindow);
                ns_win.setCollectionBehavior(
                    NSWindowCollectionBehavior::CanJoinAllSpaces
                        | NSWindowCollectionBehavior::FullScreenAuxiliary
                        | NSWindowCollectionBehavior::Transient,
                );
                ns_win.setLevel(QUICK_WINDOW_LEVEL);
                ns_win.setHidesOnDeactivate(false);
            }
        }
        let _ = apply_window_glass(
            win,
            GlassSpec {
                corner_radius: Some(28.0),
                clear_style: false,
            },
        );
    }

    pub fn apply_hotkey_on_main(app: &AppHandle, cfg: &QuickHotkeyConfig) -> Result<(), String> {
        if MainThreadMarker::new().is_some() {
            return apply_hotkey_sync(cfg);
        }
        let cfg_clone = cfg.clone();
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        app.run_on_main_thread(move || {
            let res = apply_hotkey_sync(&cfg_clone);
            let _ = tx.send(res);
        })
        .map_err(|e| format!("schedule hotkey update: {e}"))?;
        rx.recv()
            .unwrap_or_else(|_| Err("hotkey update channel closed".into()))
    }

    fn apply_hotkey_sync(cfg: &QuickHotkeyConfig) -> Result<(), String> {
        unsafe {
            let target = GetApplicationEventTarget();
            if !HANDLER_INSTALLED.swap(true, Ordering::SeqCst) {
                let spec = EventTypeSpec {
                    event_class: K_EVENT_CLASS_KEYBOARD,
                    event_kind: K_EVENT_HOT_KEY_PRESSED,
                };
                let mut handler_ref: *mut c_void = std::ptr::null_mut();
                let status = InstallEventHandler(
                    target,
                    on_hotkey_event,
                    1,
                    &spec,
                    std::ptr::null_mut(),
                    &mut handler_ref,
                );
                if status != 0 {
                    HANDLER_INSTALLED.store(false, Ordering::SeqCst);
                    return Err(format!("InstallEventHandler failed ({status})"));
                }
            }

            if let Ok(mut slot) = HOTKEY_REF.lock() {
                if slot.0 != 0 {
                    let _ = UnregisterEventHotKey(slot.0 as *mut c_void);
                    slot.0 = 0;
                }
                if !cfg.enabled {
                    return Ok(());
                }
                if cfg.modifiers == 0 {
                    return Err("Shortcut must include at least one modifier key".into());
                }
                let hot_id = EventHotKeyID {
                    signature: HOTKEY_SIGNATURE,
                    id: HOTKEY_ID,
                };
                let mut new_ref: *mut c_void = std::ptr::null_mut();
                let status = RegisterEventHotKey(
                    cfg.key_code,
                    to_carbon_modifiers(cfg.modifiers),
                    hot_id,
                    target,
                    0,
                    &mut new_ref,
                );
                if status != 0 || new_ref.is_null() {
                    return Err(format!("Shortcut unavailable (Carbon status {status})"));
                }
                slot.0 = new_ref as usize;
            }
        }
        Ok(())
    }

    pub fn show_quick_window(app: &AppHandle) {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(win) = app_clone.get_webview_window("quick") else {
                return;
            };
            // Remember the current frontmost app so hiding returns focus cleanly.
            let my_pid = std::process::id() as i32;
            let ws = NSWorkspace::sharedWorkspace();
            if let Some(front) = ws.frontmostApplication() {
                let pid = front.processIdentifier();
                if pid != my_pid {
                    PREV_FRONT_PID.store(pid, Ordering::SeqCst);
                } else {
                    PREV_FRONT_PID.store(0, Ordering::SeqCst);
                }
            }

            configure_quick_window(&win);
            position_quick_window(&win);
            let _ = win.show();

            // Activate Bloo so the Quick Capture WKWebView receives keyboard input,
            // then immediately make ONLY the quick window key (leaving main undisturbed).
            if let Some(mtm) = MainThreadMarker::new() {
                let ns_app = NSApplication::sharedApplication(mtm);
                #[allow(deprecated)]
                ns_app.activateIgnoringOtherApps(true);
            }
            if let Ok(ns_ptr) = win.ns_window() {
                unsafe {
                    let ns_win = &*(ns_ptr as *const NSWindow);
                    ns_win.makeKeyAndOrderFront(None);
                }
            }
            let _ = win.set_focus();
            let _ = win.emit("quick://open", ());
        });
    }

    pub fn hide_quick_window(app: &AppHandle, restore_previous_app: bool) {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(win) = app_clone.get_webview_window("quick") {
                let _ = win.hide();
                let _ = win.emit("quick://closed", ());
            }
            let prev_pid = PREV_FRONT_PID.swap(0, Ordering::SeqCst);
            if restore_previous_app && prev_pid > 0 {
                if let Some(prev) =
                    NSRunningApplication::runningApplicationWithProcessIdentifier(prev_pid)
                {
                    #[allow(deprecated)]
                    let _ = prev.activateWithOptions(
                        NSApplicationActivationOptions::ActivateIgnoringOtherApps,
                    );
                }
            }
        });
    }

    pub fn resize_quick_window(app: &AppHandle, height: f64, radius: f64) {
        let app_clone = app.clone();
        let h = height.clamp(56.0, 360.0).round();
        let r = radius.clamp(14.0, 28.0);
        let _ = app.run_on_main_thread(move || {
            let Some(win) = app_clone.get_webview_window("quick") else {
                return;
            };
            // Preserve the top-left corner so expanding downwards never jumps vertically.
            let top_left = win.outer_position().ok().map(|p| {
                let sf = win.scale_factor().unwrap_or(1.0);
                p.to_logical::<f64>(sf)
            });
            let _ = win.set_size(LogicalSize::new(560.0, h));
            if let Some(pos) = top_left {
                let _ = win.set_position(LogicalPosition::new(pos.x, pos.y));
            }
            crate::macos_glass::set_window_glass_radius(&win, r);
        });
    }

    pub fn toggle_quick_window(app: &AppHandle) {
        let visible = app
            .get_webview_window("quick")
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        if visible {
            hide_quick_window(app, true);
        } else {
            show_quick_window(app);
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use super::*;

    pub fn configure_quick_window(_win: &WebviewWindow) {}

    pub fn apply_hotkey_on_main(_app: &AppHandle, _cfg: &QuickHotkeyConfig) -> Result<(), String> {
        Ok(())
    }

    pub fn show_quick_window(app: &AppHandle) {
        if let Some(win) = app.get_webview_window("quick") {
            position_quick_window(&win);
            let _ = win.show();
            let _ = win.set_focus();
            let _ = win.emit("quick://open", ());
        }
    }

    pub fn hide_quick_window(app: &AppHandle, _restore_previous_app: bool) {
        if let Some(win) = app.get_webview_window("quick") {
            let _ = win.hide();
            let _ = win.emit("quick://closed", ());
        }
    }

    pub fn resize_quick_window(app: &AppHandle, height: f64, _radius: f64) {
        if let Some(win) = app.get_webview_window("quick") {
            let h = height.clamp(56.0, 360.0).round();
            let _ = win.set_size(LogicalSize::new(560.0, h));
        }
    }

    pub fn toggle_quick_window(app: &AppHandle) {
        let visible = app
            .get_webview_window("quick")
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        if visible {
            hide_quick_window(app, true);
        } else {
            show_quick_window(app);
        }
    }
}

/// Initialize global hotkey and configure the Quick Capture window at app startup.
pub fn init(app: &AppHandle, saved: Option<QuickHotkeyConfig>) {
    let _ = APP_HANDLE.set(app.clone());
    let cfg = saved.unwrap_or_default();
    if let Ok(mut guard) = config_lock().lock() {
        *guard = cfg.clone();
    }
    if let Some(win) = app.get_webview_window("quick") {
        imp::configure_quick_window(&win);
    }
    if let Err(err) = imp::apply_hotkey_on_main(app, &cfg) {
        eprintln!("[quick_capture] initial hotkey registration skipped: {err}");
    }
}

pub fn update_hotkey(app: &AppHandle, cfg: QuickHotkeyConfig) -> Result<QuickHotkeyConfig, String> {
    imp::apply_hotkey_on_main(app, &cfg)?;
    if let Ok(mut guard) = config_lock().lock() {
        *guard = cfg.clone();
    }
    Ok(cfg)
}

pub fn show(app: &AppHandle) {
    imp::show_quick_window(app);
}

pub fn is_blur_hide_suppressed() -> bool {
    SUPPRESS_BLUR_HIDE.load(AtomicOrdering::SeqCst)
}

pub fn set_blur_hide_suppressed(app: &AppHandle, suppressed: bool) {
    SUPPRESS_BLUR_HIDE.store(suppressed, AtomicOrdering::SeqCst);
    if !suppressed {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(win) = app_clone.get_webview_window("quick") {
                if win.is_visible().unwrap_or(false) {
                    let _ = win.set_focus();
                }
            }
        });
    }
}

pub fn hide(app: &AppHandle, restore_previous_app: bool) {
    SUPPRESS_BLUR_HIDE.store(false, AtomicOrdering::SeqCst);
    imp::hide_quick_window(app, restore_previous_app);
}

pub fn resize(app: &AppHandle, height: f64, radius: f64) {
    imp::resize_quick_window(app, height, radius);
}
