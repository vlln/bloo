//! Pet window hit-testing, click-through toggling, and global cursor tracking
//! (macOS CGEventTap listen-only mouse tap + cross-platform polling fallback).

use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::Serialize;
use serde_json::json;
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

// Resting soles in the 3:4 reference viewport (252 x 336).
const SOLE_HEIGHT: f64 = 317.0 / 336.0;
const PET_HEIGHT_RATIO: f64 = 0.18;
const PET_MIN_HEIGHT: f64 = 176.0;
const PET_MAX_HEIGHT: f64 = 224.0;

/// 按当前显示器逻辑工作区高度计算 3:4 桌宠尺寸（约占可用高度 18%，限制在 176~224pt）。
pub fn compute_auto_size(win: &WebviewWindow) -> Option<(f64, f64)> {
    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())?;
    let sf = monitor.scale_factor();
    let work_h = monitor.work_area().size.height as f64 / sf;
    let h = (work_h * PET_HEIGHT_RATIO).clamp(PET_MIN_HEIGHT, PET_MAX_HEIGHT).round();
    let w = (h * 0.75).round();
    Some((w, h))
}

/// 将桌宠窗口调整为当前显示器对应的自动尺寸（误差 ≤1pt 时跳过，避免抖动）。
pub fn apply_auto_size(win: &WebviewWindow) {
    let Some((target_w, target_h)) = compute_auto_size(win) else {
        return;
    };
    let sf = win.scale_factor().unwrap_or(1.0);
    if let Ok(cur) = win.outer_size() {
        let cur_w = cur.width as f64 / sf;
        let cur_h = cur.height as f64 / sf;
        if (cur_w - target_w).abs() <= 1.0 && (cur_h - target_h).abs() <= 1.0 {
            return;
        }
    }
    let _ = win.set_size(LogicalSize::new(target_w, target_h));
}

/// Window movement lane in logical points from the current display's top-left.
#[derive(Clone, Copy, Serialize)]
pub struct Lane {
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub width: f64,
    pub height: f64,
    pub foot_x: f64,
    pub foot_y: f64,
}

/// 桌宠交互运行时：当前 ignore-cursor-events 状态 +
/// 光标上报线程最后一次 emit 的时间（供轮询线程判断是否仍有事件源在工作）。
pub struct PetState {
    /// 命中状态记忆，避免每帧重复调 set_ignore_cursor_events。
    pub ignoring: Mutex<bool>,
    /// CGEventTap 事件源最后一次触发时刻（nanos，0 = 从未收到）；
    /// 仅由事件源写入，严禁在轮询回退路径写入，防止轮询自锁 1.5s。
    pub last_tap_ns: std::sync::atomic::AtomicU64,
}

impl PetState {
    pub fn new() -> Self {
        Self {
            ignoring: Mutex::new(false),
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

/// 前端像素级 Alpha 检测 + 气泡/输入条 DOM 命中结果直接驱动窗口点击穿透。
/// 只有状态翻转时才调用，避免事件风暴里反复打原生调用。
pub fn set_hit(win: &WebviewWindow, state: &PetState, hit: bool) -> Result<(), String> {
    let mut ignoring = state.ignoring.lock().map_err(|e| e.to_string())?;
    let next = !hit;
    if next != *ignoring {
        win.set_ignore_cursor_events(next).map_err(|e| e.to_string())?;
        *ignoring = next;
    }
    Ok(())
}

/// 统一处理拖拽跟随（anchor）、桌面走位（destination）与当前显示器可移动范围（Lane）查询。
pub fn move_window(
    win: &WebviewWindow,
    anchor: Option<[f64; 2]>,
    destination: Option<[f64; 2]>,
    horizontal_only: bool,
) -> Option<Lane> {
    let monitor = win.current_monitor().ok()??;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let origin = monitor.position();
    let display = monitor.size();
    let size = win.outer_size().ok()?;
    let left = (area.position.x - origin.x) as f64 / scale;
    let top = (area.position.y - origin.y) as f64 / scale;
    let right = left + (area.size.width as f64 - size.width as f64) / scale;
    let bottom = top + (area.size.height as f64 - size.height as f64) / scale;
    if right <= left || bottom <= top {
        return None;
    }

    let mut position = win.outer_position().ok()?;
    if let Some([ax, ay]) = anchor {
        if let Ok(cursor) = win.cursor_position() {
            let cur_sf = win
                .app_handle()
                .monitor_from_point(cursor.x, cursor.y)
                .ok()
                .flatten()
                .map(|m| m.scale_factor())
                .unwrap_or(scale);
            let cur_logical = cursor.to_logical::<f64>(cur_sf);
            let next_logical = LogicalPosition::new(
                (cur_logical.x - ax).round(),
                (cur_logical.y - ay).round(),
            );
            let next_phys = next_logical.to_physical::<i32>(cur_sf);
            if next_phys.x != position.x || next_phys.y != position.y {
                if let Err(err) = win.set_position(next_logical) {
                    eprintln!("[pet] set_position(drag) failed: {err}");
                }
                position = win.outer_position().ok()?;
            }
        }
    } else if let Some([dx, dy]) = destination {
        let origin_logical = origin.to_logical::<f64>(scale);
        let pos_logical = position.to_logical::<f64>(scale);
        let next_logical = LogicalPosition::new(
            (origin_logical.x + dx.clamp(left, right)).round(),
            if horizontal_only {
                pos_logical.y.round()
            } else {
                (origin_logical.y + dy.clamp(top, bottom)).round()
            },
        );
        let next_phys = next_logical.to_physical::<i32>(scale);
        if next_phys.x != position.x || next_phys.y != position.y {
            if let Err(err) = win.set_position(next_logical) {
                eprintln!("[pet] set_position(walk) failed: {err}");
            }
            // A requested destination is not evidence that the window arrived.
            position = win.outer_position().ok()?;
        }
    }

    let win_w = size.width as f64 / scale;
    let win_h = size.height as f64 / scale;
    Some(Lane {
        left,
        right,
        top,
        bottom,
        x: (position.x - origin.x) as f64 / scale,
        y: (position.y - origin.y) as f64 / scale,
        scale,
        width: display.width as f64 / scale,
        height: display.height as f64 / scale,
        foot_x: win_w / 2.0,
        foot_y: win_h * SOLE_HEIGHT,
    })
}

/// Recompute the local hit point even when only the window moved.
pub fn refresh_cursor(win: &WebviewWindow) {
    if let Ok(cursor) = win.cursor_position() {
        emit_cursor_physical(win.app_handle(), cursor);
    }
}

fn emit_cursor(app: &tauri::AppHandle, logical: LogicalPosition<f64>) {
    if let Some(win) = app.get_webview_window("pet") {
        let sf = win.scale_factor().unwrap_or(1.0);
        let origin = win
            .inner_position()
            .map(|p| p.to_logical::<f64>(sf))
            .unwrap_or_default();
        let lx = logical.x - origin.x;
        let ly = logical.y - origin.y;
        let _ = app.emit(
            "pet://cursor",
            json!({ "x": logical.x, "y": logical.y, "lx": lx, "ly": ly }),
        );
    }
}

/// 物理坐标 → 逻辑坐标：scale factor 取光标所在显示器（多屏缩放任一不同时
/// 用窗口的 sf 会算错）；读不到显示器时退回窗口自身的 sf。
fn emit_cursor_physical(app: &tauri::AppHandle, phys: PhysicalPosition<f64>) {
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
    emit_cursor(app, phys.to_logical::<f64>(sf));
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
                        emit_cursor_physical(&app, phys);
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
                emit_cursor(&app_cb, LogicalPosition::new(x, y));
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
