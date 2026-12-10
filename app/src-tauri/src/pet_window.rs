//! Pet window hit-testing, click-through toggling, and global cursor tracking
//! (macOS CGEventTap listen-only mouse tap + cross-platform polling fallback).

use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde_json::json;
use tauri::{Emitter, LogicalPosition, Manager, PhysicalPosition, WebviewWindow};

/// 桌宠窗口可交互区域（CSS 逻辑像素，原点在窗口内容区左上角），
/// 由前端经 `pet_hit_regions` 上报；光标落在任一矩形内时窗口恢复接收事件。
#[derive(Clone, Copy, serde::Deserialize)]
pub struct HitRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// 桌宠交互运行时：前端上报的命中区域 + 当前 ignore-cursor-events 状态 +
/// 光标上报线程最后一次 emit 的时间（供轮询线程判断是否仍有事件源在工作）。
pub struct PetState {
    pub regions: Mutex<Vec<HitRect>>,
    /// 命中状态记忆，避免每帧重复调 set_ignore_cursor_events。
    pub ignoring: Mutex<bool>,
    /// "tap"（macOS CGEventTap 全局事件）| "poll"（cursor_position 轮询回退）
    pub source: Mutex<&'static str>,
    /// CGEventTap 事件源最后一次触发时刻（nanos，0 = 从未收到）；
    /// 仅由事件源写入，严禁在轮询回退路径写入，防止轮询自锁 1.5s。
    pub last_tap_ns: std::sync::atomic::AtomicU64,
}

impl PetState {
    pub fn new() -> Self {
        Self {
            regions: Mutex::new(Vec::new()),
            ignoring: Mutex::new(true),
            source: Mutex::new("poll"),
            last_tap_ns: std::sync::atomic::AtomicU64::new(0),
        }
    }
}

fn now_ns() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0)
}

/// 命中区域全部以窗口逻辑（CSS）坐标存储，`pos` 为全屏逻辑坐标。
pub fn pet_hit_test(win: &WebviewWindow, state: &PetState, pos: LogicalPosition<f64>) -> bool {
    let regions = match state.regions.lock() {
        Ok(r) => r.clone(),
        Err(_) => return false,
    };
    if regions.is_empty() {
        return false;
    }
    let sf = win.scale_factor().unwrap_or(1.0);
    let origin = win
        .inner_position()
        .map(|p| p.to_logical::<f64>(sf))
        .unwrap_or_default();
    let rx = pos.x - origin.x;
    let ry = pos.y - origin.y;
    regions
        .iter()
        .any(|r| rx >= r.x && rx <= r.x + r.w && ry >= r.y && ry <= r.y + r.h)
}

/// 命中 → ignore=false（窗口可交互）；未命中 → ignore=true（点击穿透给下方窗口）。
/// 只有状态翻转时才调用，避免事件风暴里反复打原生调用。
pub fn apply_passthrough(win: &WebviewWindow, state: &PetState, pos: LogicalPosition<f64>) {
    let hit = pet_hit_test(win, state, pos);
    let mut ignoring = match state.ignoring.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    let next = !hit;
    if next != *ignoring {
        *ignoring = next;
        let _ = win.set_ignore_cursor_events(next);
    }
}

fn emit_cursor(app: &tauri::AppHandle, state: &PetState, logical: LogicalPosition<f64>) {
    if let Some(win) = app.get_webview_window("pet") {
        apply_passthrough(&win, state, logical);
        let _ = app.emit("pet://cursor", json!({ "x": logical.x, "y": logical.y }));
    }
}

/// 物理坐标 → 逻辑坐标：scale factor 取光标所在显示器（多屏缩放任一不同时
/// 用窗口的 sf 会算错）；读不到显示器时退回窗口自身的 sf。
fn emit_cursor_physical(app: &tauri::AppHandle, state: &PetState, phys: PhysicalPosition<f64>) {
    let sf = app
        .monitor_from_point(phys.x, phys.y)
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .or_else(|| {
            app.get_webview_window("pet")
                .and_then(|w| w.scale_factor().ok())
        })
        .unwrap_or(1.0);
    emit_cursor(app, state, phys.to_logical::<f64>(sf));
}

/// 轮询回退路径（~40ms）：事件源从未成功、或 1.5s 内没再产出事件时生效。
/// Tauri 无法取消线程；线程与进程同生命周期，退出时一并终止。
fn spawn_cursor_poll(app: tauri::AppHandle, state: &'static PetState) {
    thread::spawn(move || {
        let mut last_phys: Option<(i64, i64)> = None;
        loop {
            thread::sleep(Duration::from_millis(40));
            let quiet = {
                let last = state
                    .last_tap_ns
                    .load(std::sync::atomic::Ordering::Relaxed);
                last == 0 || now_ns().saturating_sub(last) > 1_500_000_000
            };
            if !quiet {
                last_phys = None;
                continue;
            }
            if let Some(win) = app.get_webview_window("pet") {
                if let Ok(phys) = win.cursor_position() {
                    let key = (phys.x.round() as i64, phys.y.round() as i64);
                    if last_phys != Some(key) {
                        last_phys = Some(key);
                        emit_cursor_physical(&app, state, phys);
                    }
                }
            }
        }
    });
}

/// macOS 全局鼠标监听：只监听 MouseMoved/三种 Dragged 的 CGEventTap。
#[cfg(target_os = "macos")]
mod macos_cursor_tap {
    use super::{emit_cursor, PetState};
    use std::os::raw::c_void;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::OnceLock;
    use std::thread;
    use tauri::{AppHandle, LogicalPosition};

    type CFMachPortRef = *mut c_void;
    type CFAllocatorRef = *const c_void;
    type CFRunLoopRef = *const c_void;
    type CFRunLoopSourceRef = *const c_void;
    type CFRunLoopMode = *const c_void;
    type CGEventRef = *mut c_void;
    type CGEventTapProxy = *const c_void;

    const K_CG_HID_EVENT_TAP: u32 = 0;
    const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
    const K_CG_EVENT_TAP_OPTION_LISTEN_ONLY: u32 = 1;
    const MOUSE_MOVE_MASK: u64 = (1 << 5) | (1 << 6) | (1 << 7) | (1 << 27);
    const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFFFFFE;
    const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFFFFFF;

    #[repr(C)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    #[link(name = "CoreFoundation", kind = "framework")]
    #[link(name = "objc", kind = "dylib")]
    extern "C" {
        fn CGEventTapCreate(
            tap: u32,
            place: u32,
            options: u32,
            events_of_interest: u64,
            callback: TapCallback,
            user_info: *mut c_void,
        ) -> CFMachPortRef;
        fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
        fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
        fn CFMachPortCreateRunLoopSource(
            allocator: CFAllocatorRef,
            tap: CFMachPortRef,
            order: i64,
        ) -> CFRunLoopSourceRef;
        fn CFRunLoopGetCurrent() -> CFRunLoopRef;
        fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFRunLoopMode);
        fn CFRunLoopRun();
        static kCFRunLoopCommonModes: CFRunLoopMode;
    }

    type TapCallback =
        unsafe extern "C" fn(CGEventTapProxy, u32, CGEventRef, *mut c_void) -> CGEventRef;

    static TAP_HANDLER: OnceLock<Box<dyn Fn(f64, f64) + Send + Sync>> = OnceLock::new();
    static TAP_PORT: AtomicUsize = AtomicUsize::new(0);

    unsafe extern "C" fn on_tap_event(
        _proxy: CGEventTapProxy,
        event_type: u32,
        event: CGEventRef,
        _user_info: *mut c_void,
    ) -> CGEventRef {
        match event_type {
            5 | 6 | 7 | 27 => {
                if let Some(handler) = TAP_HANDLER.get() {
                    let p = CGEventGetLocation(event);
                    handler(p.x, p.y);
                }
            }
            K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT | K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT => {
                let port = TAP_PORT.load(Ordering::Relaxed) as CFMachPortRef;
                if !port.is_null() {
                    CGEventTapEnable(port, true);
                }
            }
            _ => {}
        }
        event
    }

    pub fn start(app: AppHandle, state: &'static PetState) {
        thread::spawn(move || {
            let app_cb = app.clone();
            let _ = TAP_HANDLER.set(Box::new(move |x, y| {
                state.last_tap_ns.store(super::now_ns(), Ordering::Relaxed);
                if let Ok(mut src) = state.source.lock() {
                    *src = "tap";
                }
                emit_cursor(&app_cb, state, LogicalPosition::new(x, y));
            }));
            unsafe {
                let tap = CGEventTapCreate(
                    K_CG_HID_EVENT_TAP,
                    K_CG_HEAD_INSERT_EVENT_TAP,
                    K_CG_EVENT_TAP_OPTION_LISTEN_ONLY,
                    MOUSE_MOVE_MASK,
                    on_tap_event,
                    std::ptr::null_mut(),
                );
                if tap.is_null() {
                    return;
                }
                TAP_PORT.store(tap as usize, Ordering::Relaxed);
                let source = CFMachPortCreateRunLoopSource(std::ptr::null(), tap, 0);
                if source.is_null() {
                    return;
                }
                CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
                CGEventTapEnable(tap, true);
                CFRunLoopRun();
            }
        });
    }
}

/// 全局鼠标监听：事件驱动优先，失败/无事件时靠上面的轮询回退，
/// 对外 `pet://cursor` 接口不变（macOS 走 CGEventTap；其余平台暂只有轮询）。
pub fn start_global_cursor(app: &tauri::AppHandle, state: &'static PetState) {
    spawn_cursor_poll(app.clone(), state);
    #[cfg(target_os = "macos")]
    macos_cursor_tap::start(app.clone(), state);
}
