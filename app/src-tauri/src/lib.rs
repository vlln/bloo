use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use serde_json::json;
use tauri::{
    include_image,
    menu::{Menu, MenuBuilder, MenuItem, MenuItemBuilder, PredefinedMenuItem},
    tray::TrayIconBuilder,
    DragDropEvent, Emitter, LogicalPosition, Manager, PhysicalPosition, RunEvent,
    WebviewWindow, WindowEvent,
};

const PROFILE_NAME: &str = "whale-day";
const PLUGIN_NAME: &str = "whale-girl-bot";
const HOST_READY_TIMEOUT: Duration = Duration::from_secs(90);
const GATEWAY_READY_TIMEOUT: Duration = Duration::from_secs(30);

/// Env prefixes stripped from spawned children so the product stack does not
/// inherit credentials or overrides meant for the launcher or another install.
const SCRUB_ENV_PREFIXES: &[&str] = &[
    "WGB_",
    "WHALE_FEISHU_",
    "WHALE_HYPERAGENT_",
    "WHALE_GATEWAY_",
];

struct ManagedGateway {
    host: Mutex<Option<Child>>,
    gateway: Mutex<Option<Child>>,
    url: Mutex<Option<String>>,
}

struct TrayDndItem(Mutex<Option<MenuItem<tauri::Wry>>>);

/// 桌宠窗口可交互区域（CSS 逻辑像素，原点在窗口内容区左上角），
/// 由前端经 `pet_hit_regions` 上报；光标落在任一矩形内时窗口恢复接收事件。
#[derive(Clone, Copy, serde::Deserialize)]
struct HitRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// 桌宠交互运行时：前端上报的命中区域 + 当前 ignore-cursor-events 状态 +
/// 光标上报线程最后一次 emit 的时间（供轮询线程判断是否仍有事件源在工作）。
struct PetState {
    regions: Mutex<Vec<HitRect>>,
    /// 命中状态记忆，避免每帧重复调 set_ignore_cursor_events。
    ignoring: Mutex<bool>,
    /// "tap"（macOS CGEventTap 全局事件）| "poll"（cursor_position 轮询回退）
    source: Mutex<&'static str>,
    /// 事件/轮询线程最后一次 emit 时刻（nanos，0 = 从未收到）。
    last_emit_ns: std::sync::atomic::AtomicU64,
}

impl PetState {
    fn new() -> Self {
        Self {
            regions: Mutex::new(Vec::new()),
            ignoring: Mutex::new(true),
            source: Mutex::new("poll"),
            last_emit_ns: std::sync::atomic::AtomicU64::new(0),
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
fn pet_hit_test(win: &WebviewWindow, state: &PetState, pos: LogicalPosition<f64>) -> bool {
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
fn apply_passthrough(win: &WebviewWindow, state: &PetState, pos: LogicalPosition<f64>) {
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
    state
        .last_emit_ns
        .store(now_ns(), std::sync::atomic::Ordering::Relaxed);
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
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(40));
        let quiet = {
            let last = state
                .last_emit_ns
                .load(std::sync::atomic::Ordering::Relaxed);
            last == 0 || now_ns().saturating_sub(last) > 1_500_000_000
        };
        if !quiet {
            continue;
        }
        if let Some(win) = app.get_webview_window("pet") {
            if let Ok(phys) = win.cursor_position() {
                emit_cursor_physical(&app, state, phys);
            }
        }
    });
}

/// macOS 全局鼠标监听：只监听 MouseMoved/三种 Dragged 的 CGEventTap。
///
/// 为什么不用 rdev：rdev 0.5 的 CGEventTap mask 是 kCGEventMaskForAllEvents，
/// 含键盘事件；其回调在后台 CFRunLoop 线程把按键转成字符串
/// （Keyboard::string_from_code → TSMGetInputSourceProperty），
/// TSM 必须在主队列，真机按键即 dispatch_assert_queue → SIGTRAP 崩进程。
/// 这里 eventsOfInterest 只挂鼠标位（不含任何键盘类型），
/// 键盘事件根本进不了回调，TSM 路径不存在。
///
/// CGEventTapGetLocation 返回的是 CGEvent 点（全局逻辑坐标），
/// 与窗口 logical 坐标同系，前端按 innerPosition/scaleFactor 相减。
/// CFRunLoopRun 不返回：线程与进程同生命周期，无取消，退出即终止。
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
    // CGEventType：MouseMoved=5, LeftMouseDragged=6, RightMouseDragged=7,
    // OtherMouseDragged=27；mask 故意不含任何键盘位（见模块注释）。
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
    /// 系统超时/用户输入把 tap 停用后，回调里靠这个 port 重新 enable。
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
        // ListenOnly tap：返回值被忽略；按惯例原样交回。
        event
    }

    /// 安装 tap 并跑当前线程的 CFRunLoop（阻塞）。tap 创建失败
    /// （典型：未授「输入监控」/辅助功能权限）时线程直接退出，回退靠轮询线程。
    pub fn start(app: AppHandle, state: &'static PetState) {
        thread::spawn(move || {
            let app_cb = app.clone();
            let _ = TAP_HANDLER.set(Box::new(move |x, y| {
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
                    return; // source 保持 "poll"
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
fn start_global_cursor(app: &tauri::AppHandle, state: &'static PetState) {
    spawn_cursor_poll(app.clone(), state);
    #[cfg(target_os = "macos")]
    macos_cursor_tap::start(app.clone(), state);
}

struct BootState {
    /// "not_started" | "starting" | "ready" | "error"
    state: &'static str,
    /// "dsh" | "plugin" | "host" | "gateway" | None
    stage: Option<&'static str>,
    gateway_url: Option<String>,
    error: Option<String>,
    dsh_path: Option<String>,
}

impl BootState {
    const fn new() -> Self {
        Self {
            state: "not_started",
            stage: None,
            gateway_url: None,
            error: None,
            dsh_path: None,
        }
    }
}

static BOOT_STATE: Mutex<BootState> = Mutex::new(BootState::new());
/// Serializes the whole boot sequence; `boot_status` never takes this lock.
static BOOT_LOCK: Mutex<()> = Mutex::new(());
/// Spawned child PIDs mirrored for the signal handler (0 = none). The `Child`
/// objects live in `ManagedGateway`; a signal handler cannot reach app state,
/// so it forwards SIGTERM to these PIDs instead.
static HOST_PID: AtomicU32 = AtomicU32::new(0);
static GW_PID: AtomicU32 = AtomicU32::new(0);

/// Raw kill/SIGTERM leaves `RunEvent::Exit` unfired and orphans the stack.
/// Forward TERM to the children, then re-raise so the default disposition
/// terminates this process normally.
#[cfg(unix)]
extern "C" fn forward_signal(sig: i32) {
    for pid in [GW_PID.load(Ordering::Relaxed), HOST_PID.load(Ordering::Relaxed)] {
        if pid != 0 {
            unsafe {
                libc::kill(pid as i32, libc::SIGTERM);
            }
        }
    }
    unsafe {
        libc::signal(sig, libc::SIG_DFL);
        libc::raise(sig);
    }
}

#[cfg(unix)]
fn install_signal_handlers() {
    unsafe {
        libc::signal(libc::SIGTERM, forward_signal as *const () as usize);
        libc::signal(libc::SIGINT, forward_signal as *const () as usize);
    }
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

/// Minimal loopback HTTP/1.x probe: GET `path` on `origin` (http:// only)
/// and return (status, content-type). Reads at most the response headers —
/// bodies are irrelevant for readiness probing. Any transport/parse failure
/// yields None, which callers must treat as "not ready yet", never as fatal.
fn probe_http_status(origin: &str, path: &str) -> Option<(u16, String)> {
    let base = origin.trim().trim_end_matches('/');
    let stripped = base.strip_prefix("http://")?;
    let host_port = stripped.split('/').next()?;
    if host_port.is_empty() {
        return None;
    }
    let addr: SocketAddr = host_port.parse().ok()?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(800)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(800)));
    let target = if path.is_empty() { "/" } else { path };
    let req = format!(
        "GET {target} HTTP/1.1\r\nHost: {host_port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    // Accumulate until the header terminator appears; cap at 32 KiB in case a
    // non-compliant server streams a body without closing.
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > 32 * 1024 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&buf);
    let mut lines = text.split("\r\n");
    let status_line = lines.next()?;
    if !status_line.starts_with("HTTP/") {
        return None;
    }
    let status: u16 = status_line.split_whitespace().nth(1)?.parse().ok()?;
    let mut content_type = String::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-type") {
                content_type = value.trim().to_ascii_lowercase();
            }
        }
    }
    Some((status, content_type))
}

fn normalize_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_string()
}

/// Product data root: WHALE_ROOT env > WHALE_DATA env (compat) > platform default.
fn resolve_root() -> Option<PathBuf> {
    for var in ["WHALE_ROOT", "WHALE_DATA"] {
        if let Ok(dir) = env::var(var) {
            let p = PathBuf::from(dir);
            if !p.as_os_str().is_empty() {
                return Some(p);
            }
        }
    }
    let home = env::var("HOME").ok().map(PathBuf::from)?;
    #[cfg(target_os = "macos")]
    {
        Some(
            home.join("Library")
                .join("Application Support")
                .join("whale-girl"),
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        Some(home.join(".whale-girl"))
    }
}

fn dsh_home(root: &Path) -> PathBuf {
    root.join("dsh")
}

fn whale_home(root: &Path) -> PathBuf {
    root.join("home")
}

fn read_json_str(path: &Path, key: &str) -> Option<String> {
    let raw = fs::read_to_string(path).ok()?;
    let val = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    val.get(key).and_then(|v| v.as_str()).map(|s| s.to_string())
}

/// gateway writes its discovery file into --data-dir (<root>/home); <root> is
/// probed too so a root-level gateway.json still wins if present.
fn gateway_json_paths(root: &Path) -> [PathBuf; 2] {
    [
        whale_home(root).join("gateway.json"),
        root.join("gateway.json"),
    ]
}

fn probe_gateway_json(root: &Path) -> Option<String> {
    for path in gateway_json_paths(root) {
        if let Some(url) =
            read_json_str(&path, "url").or_else(|| read_json_str(&path, "origin"))
        {
            let trimmed = normalize_url(&url);
            if !trimmed.is_empty() && is_url_reachable(&trimmed) {
                return Some(trimmed);
            }
        }
    }
    None
}

// ---------- boot state ----------

fn set_boot(state: &'static str, stage: Option<&'static str>) {
    if let Ok(mut g) = BOOT_STATE.lock() {
        g.state = state;
        g.stage = stage;
        if state != "error" {
            g.error = None;
        }
    }
}

fn set_stage(stage: &'static str) {
    set_boot("starting", Some(stage));
}

fn set_error(msg: &str) {
    // The setup screen shows it; stderr keeps it for headless launches and tests.
    eprintln!("[whale-girl] boot failed: {msg}");
    if let Ok(mut g) = BOOT_STATE.lock() {
        g.state = "error";
        g.error = Some(msg.to_string());
    }
}

fn set_ready(url: &str) {
    if let Ok(mut g) = BOOT_STATE.lock() {
        g.state = "ready";
        g.stage = None;
        g.error = None;
        g.gateway_url = Some(url.to_string());
    }
}

// ---------- logging ----------

/// Mask `token=<value>` inside URL query strings before writing logs,
/// matching launch-v20.mjs redactTokenQuery.
fn redact_token_query(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    loop {
        let lower = rest.to_ascii_lowercase();
        let Some(pos) = lower.find("token=") else {
            out.push_str(rest);
            break;
        };
        let prev = pos.checked_sub(1).and_then(|i| rest.as_bytes().get(i));
        let is_query_param = matches!(prev, Some(b'?') | Some(b'&'));
        let head_end = pos + "token=".len();
        out.push_str(&rest[..head_end]);
        if !is_query_param {
            rest = &rest[head_end..];
            continue;
        }
        let mut value_end = rest.len();
        for (off, ch) in rest[head_end..].char_indices() {
            if matches!(ch, '&' | ' ' | '\t' | '\r' | '\n' | '\'' | '"') {
                value_end = head_end + off;
                break;
            }
        }
        out.push_str("[REDACTED]");
        rest = &rest[value_end..];
    }
    out
}

fn open_log(path: &Path) -> std::io::Result<Arc<Mutex<fs::File>>> {
    let mut opts = fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path).map(|f| Arc::new(Mutex::new(f)))
}

/// Tee a child pipe into a log file line by line; optionally forwards raw
/// (unredacted) lines to a channel for ready-signal parsing.
fn tee_pipe<R>(pipe: R, log: Arc<Mutex<fs::File>>, forward: Option<mpsc::Sender<String>>)
where
    R: Read + Send + 'static,
{
    thread::spawn(move || {
        let mut reader = BufReader::new(pipe);
        loop {
            let mut buf = Vec::new();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buf).into_owned();
                    if let Ok(mut f) = log.lock() {
                        let _ = f.write_all(redact_token_query(&line).as_bytes());
                        let _ = f.flush();
                    }
                    if let Some(tx) = &forward {
                        let _ = tx.send(line);
                    }
                }
                Err(_) => break,
            }
        }
    });
}

fn log_line(log: &Arc<Mutex<fs::File>>, line: &str) {
    if let Ok(mut f) = log.lock() {
        let _ = writeln!(f, "{}", redact_token_query(line));
        let _ = f.flush();
    }
}

fn log_tail(path: &Path, max: usize) -> String {
    let Ok(data) = fs::read(path) else {
        return String::new();
    };
    let start = data.len().saturating_sub(max);
    String::from_utf8_lossy(&data[start..]).trim().to_string()
}

// ---------- env scrub ----------

fn scrub_env(cmd: &mut Command, keep: &[&str]) {
    let doomed: Vec<String> = env::vars()
        .map(|(k, _)| k)
        .filter(|k| {
            SCRUB_ENV_PREFIXES.iter().any(|p| k.starts_with(p))
                && !keep.contains(&k.as_str())
        })
        .collect();
    for k in doomed {
        cmd.env_remove(k);
    }
}

// ---------- secrets ----------

fn random_hex(n: usize) -> String {
    #[cfg(unix)]
    {
        if let Ok(mut f) = fs::File::open("/dev/urandom") {
            let mut buf = vec![0u8; n];
            if f.read_exact(&mut buf).is_ok() {
                return buf.iter().map(|b| format!("{b:02x}")).collect();
            }
        }
    }
    // Fallback entropy when /dev/urandom is unavailable.
    let mut seed = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0)
        ^ ((std::process::id() as u64) << 32)
        ^ (&n as *const usize as usize) as u64;
    let mut out = String::with_capacity(n * 2);
    for _ in 0..n {
        // xorshift64*
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        out.push_str(&format!("{:02x}", (seed.wrapping_mul(0x2545F4914F6CDD1D) >> 56) as u8));
    }
    out
}

fn ensure_work_key(root: &Path) -> Result<String, String> {
    let path = root.join("secrets.json");
    if let Some(key) = read_json_str(&path, "workKey") {
        if !key.trim().is_empty() {
            return Ok(key);
        }
    }
    let key = random_hex(24);
    let mut opts = fs::OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(&path)
        .map_err(|e| format!("open {}: {e}", path.display()))?;
    file.write_all(format!("{{\"workKey\":\"{key}\"}}\n").as_bytes())
        .map_err(|e| format!("write {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(key)
}

// ---------- child PATH ----------

/// GUI launches inherit launchd's minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin),
/// which lacks both `node` (dsh is a `#!/usr/bin/env node` script) and `dsh`
/// itself. Probe for them in the usual install spots and append their dirs so
/// every spawned child can run; a terminal launch keeps its PATH untouched.
fn augmented_path() -> &'static str {
    static PATH_CACHE: OnceLock<String> = OnceLock::new();
    PATH_CACHE.get_or_init(|| {
        let current = env::var("PATH").unwrap_or_default();
        let mut dirs: Vec<PathBuf> = Vec::new();
        let mut push = |dir: PathBuf| {
            if dir.is_dir() && !dirs.contains(&dir) {
                dirs.push(dir);
            }
        };
        if let Ok(bin) = env::var("WHALE_NODE_BIN") {
            if let Some(dir) = PathBuf::from(bin).parent() {
                push(dir.to_path_buf());
            }
        }
        if let Ok(home) = env::var("HOME") {
            let home = PathBuf::from(home);
            push(home.join(".local").join("bin"));
            // pi-node keeps each toolchain in its own bin dir.
            let pi = home.join(".local").join("share").join("pi-node");
            if let Ok(entries) = fs::read_dir(&pi) {
                let mut bins: Vec<PathBuf> = entries
                    .filter_map(|e| e.ok().map(|e| e.path().join("bin")))
                    .filter(|p| p.join("node").is_file())
                    .collect();
                bins.sort();
                if let Some(dir) = bins.pop() {
                    push(dir);
                }
            }
        }
        for dir in ["/opt/homebrew/bin", "/usr/local/bin"] {
            if Path::new(dir).join("node").is_file() {
                push(PathBuf::from(dir));
            }
        }
        // Only append dirs that actually provide node or dsh.
        let useful: Vec<String> = dirs
            .iter()
            .filter(|d| d.join("node").is_file() || d.join("dsh").is_file())
            .map(|d| d.to_string_lossy().to_string())
            .collect();
        if useful.is_empty() {
            current
        } else {
            format!("{}:{}", current, useful.join(":"))
        }
    })
}

// ---------- dsh lookup ----------

fn find_dsh() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(p) = env::var("WHALE_DSH_BIN") {
        if !p.trim().is_empty() {
            candidates.push(PathBuf::from(p));
        }
    }
    for dir in env::split_paths(&env::var_os("PATH").unwrap_or_default()) {
        let c = dir.join("dsh");
        if c.is_file() {
            candidates.push(c);
        }
    }
    if let Ok(home) = env::var("HOME") {
        candidates.push(PathBuf::from(home).join(".local").join("bin").join("dsh"));
    }
    candidates.into_iter().find(|c| {
        c.is_file()
            && Command::new(c)
                .arg("--version")
                .env("PATH", augmented_path())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
    })
}

// ---------- plugin install ----------

fn find_gateway_entry(app: &tauri::AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(manifest_dir) = env::var("CARGO_MANIFEST_DIR") {
        candidates.push(
            PathBuf::from(manifest_dir)
                .join("..")
                .join("..")
                .join("gateway")
                .join("index.mjs"),
        );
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

/// Bundled plugin tarball: app resources first, then newest
/// <repo>/dist/whale-girl-bot-*.tgz for development builds.
fn find_plugin_tgz(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("plugins").join("whale-girl-bot.tgz");
        if bundled.is_file() {
            return Some(bundled);
        }
    }
    if let Ok(manifest_dir) = env::var("CARGO_MANIFEST_DIR") {
        let dist = PathBuf::from(manifest_dir).join("..").join("..").join("dist");
        if let Ok(entries) = fs::read_dir(&dist) {
            let mut best: Option<(Vec<u64>, PathBuf)> = None;
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                let prefix = format!("{PLUGIN_NAME}-");
                if !(name.starts_with(&prefix) && name.ends_with(".tgz")) {
                    continue;
                }
                let ver_str = &name[prefix.len()..name.len() - ".tgz".len()];
                let ver: Vec<u64> = ver_str
                    .split(|c: char| !c.is_ascii_digit())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.parse().unwrap_or(0))
                    .collect();
                if best.as_ref().map_or(true, |(bv, _)| ver > *bv) {
                    best = Some((ver, entry.path()));
                }
            }
            if let Some((_, path)) = best {
                return Some(path);
            }
        }
    }
    None
}

fn bundled_plugin_version(tgz: &Path) -> Option<String> {
    // npm tarballs contain package/package.json at top level.
    if let Ok(out) = Command::new("tar")
        .arg("-xzOf")
        .arg(tgz)
        .arg("package/package.json")
        .output()
    {
        if out.status.success() {
            if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                if let Some(ver) = v.get("version").and_then(|x| x.as_str()) {
                    return Some(ver.to_string());
                }
            }
        }
    }
    let name = tgz.file_name()?.to_str()?;
    let stem = name
        .strip_suffix(".tgz")
        .or_else(|| name.strip_suffix(".tar.gz"))?;
    stem.strip_prefix(&format!("{PLUGIN_NAME}-")).map(|s| s.to_string())
}

fn installed_plugin_version(profile_dir: &Path) -> Option<String> {
    for pkg in [
        profile_dir
            .join("local")
            .join("node_modules")
            .join(PLUGIN_NAME)
            .join("package.json"),
        profile_dir
            .join("node_modules")
            .join(PLUGIN_NAME)
            .join("package.json"),
    ] {
        if let Some(ver) = read_json_str(&pkg, "version") {
            return Some(ver);
        }
    }
    None
}

/// SHA-256 of the plugin tarball (macOS `shasum`); None when it cannot be computed.
fn tgz_sha256(tgz: &Path) -> Option<String> {
    let out = Command::new("/usr/bin/shasum")
        .args(["-a", "256"])
        .arg(tgz)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let hash = text.split_whitespace().next()?.to_ascii_lowercase();
    (hash.len() == 64).then_some(hash)
}

/// Marker recording which tarball the installed plugin came from: same-version
/// development builds must still reinstall when their contents change.
fn plugin_marker(profile_dir: &Path) -> PathBuf {
    profile_dir.join(".whale-girl-bot.tgz.sha256")
}

fn run_dsh(dsh: &Path, root: &Path, args: &[&str]) -> Result<(), String> {
    let mut child = Command::new(dsh)
        .args(args)
        .env("DSH_HOME", dsh_home(root))
        .env("PATH", augmented_path())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("run {}: {e}", dsh.display()))?;
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("dsh {} timed out after 60s", args.join(" ")));
                }
                thread::sleep(Duration::from_millis(150));
            }
            Err(e) => return Err(format!("wait {}: {e}", dsh.display())),
        }
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("read output {}: {e}", dsh.display()))?;
    if out.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        Err(format!(
            "dsh {} failed ({}): {}{}",
            args.join(" "),
            out.status,
            stderr.trim(),
            if stdout.trim().is_empty() {
                String::new()
            } else {
                format!(" | {}", stdout.trim())
            }
        ))
    }
}

/// pnpm 10 may leave `pkg: set this to true or false` placeholders in an existing
/// profile's `pnpm-workspace.yaml`, causing `dsh plugin add` to fail with
/// ERR_PNPM_IGNORED_BUILDS; normalize any such placeholder to `false` before installing.
fn sanitize_pnpm_workspace(profile_dir: &Path) {
    let path = profile_dir.join("pnpm-workspace.yaml");
    let Ok(raw) = fs::read_to_string(&path) else {
        return;
    };
    if !raw.contains("set this to true or false") {
        return;
    }
    let fixed = raw.replace("set this to true or false", "false");
    let _ = fs::write(&path, fixed);
}

fn init_profile(dsh: &Path, root: &Path) -> Result<(), String> {
    // `plugin add` on an empty profile builds a bare dsh-base profile with no
    // web UI; the web template must be created first instead.
    let out = Command::new(dsh)
        .arg("--profile")
        .arg(PROFILE_NAME)
        .arg("--from-default-profile")
        .arg("web")
        .arg("--dump-config")
        .env("DSH_HOME", dsh_home(root))
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("run {}: {e}", dsh.display()))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!(
            "dsh --from-default-profile web failed ({}): {}",
            out.status,
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

/// `dsh plugin add` rewrites `dsh.profile.bundles` back to the template list,
/// dropping whale-girl-bot; re-append it (idempotent) after every install.
fn ensure_profile_bundle(profile_pkg: &Path) -> Result<(), String> {
    let raw = fs::read_to_string(profile_pkg)
        .map_err(|e| format!("read {}: {e}", profile_pkg.display()))?;
    let mut val: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("parse {}: {e}", profile_pkg.display()))?;
    let mut node = &mut val;
    for key in ["dsh", "profile"] {
        if node.get(key).is_none() {
            node[key] = json!({});
        }
        node = &mut node[key];
    }
    if node["bundles"].is_null() {
        node["bundles"] = json!([]);
    }
    let arr = node["bundles"]
        .as_array_mut()
        .ok_or_else(|| format!("{}: dsh.profile.bundles is not an array", profile_pkg.display()))?;
    // A profile previously created by bare `plugin add` lacks the web base and
    // would never write ui.json; ensure both the web base and our plugin.
    let mut changed = false;
    for needed in ["@deepseek-ai/dsh-web-app", PLUGIN_NAME] {
        if !arr.iter().any(|b| b.as_str() == Some(needed)) {
            arr.push(json!(needed));
            changed = true;
        }
    }
    if !changed {
        return Ok(());
    }
    let tmp = profile_pkg.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(&val).unwrap_or_default())
        .map_err(|e| format!("write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, profile_pkg)
        .map_err(|e| format!("rename {}: {e}", tmp.display()))
}

/// Install or upgrade the bundled plugin tarball into the isolated
/// whale-day profile (created from the web template, not bare dsh-base).
fn ensure_plugin(app: &tauri::AppHandle, root: &Path, dsh: &Path) -> Result<(), String> {
    // No tarball and no installed profile means a host that cannot start: fail the boot
    // visibly instead of spawning it. (Without a tarball an existing profile is reused.)
    let Some(tgz) = find_plugin_tgz(app) else {
        if dsh_home(root).join("profiles").join(PROFILE_NAME).join("package.json").is_file() {
            return Ok(());
        }
        let looked = app
            .path()
            .resource_dir()
            .map(|d| d.join("plugins").join("whale-girl-bot.tgz").display().to_string())
            .unwrap_or_else(|e| format!("<no resource dir: {e}>"));
        return Err(format!("bundled plugin missing: {looked}"));
    };
    let profile_dir = dsh_home(root).join("profiles").join(PROFILE_NAME);
    let profile_pkg = profile_dir.join("package.json");
    if !profile_pkg.is_file() {
        init_profile(dsh, root)?;
        if !profile_pkg.is_file() {
            return Err(format!(
                "profile {PROFILE_NAME} not initialized (missing {})",
                profile_pkg.display()
            ));
        }
    }

    let bundled = bundled_plugin_version(&tgz);
    let installed = installed_plugin_version(&profile_dir);
    let bundled_hash = tgz_sha256(&tgz);
    let installed_hash = fs::read_to_string(plugin_marker(&profile_dir))
        .ok()
        .map(|s| s.trim().to_ascii_lowercase());
    let needs_install = match (&installed, &bundled) {
        (None, _) => true,
        (Some(i), Some(b)) if i != b => true,
        // Same (or undeterminable) version: reinstall only when the tarball
        // contents provably differ from what was installed last time.
        _ => match (&bundled_hash, &installed_hash) {
            (Some(b), Some(i)) => b != i,
            (Some(_), None) => true,
            (None, _) => false,
        },
    };

    if needs_install {
        sanitize_pnpm_workspace(&profile_dir);
        if installed.is_some() {
            run_dsh(
                dsh,
                root,
                &["plugin", "--profile", PROFILE_NAME, "remove", PLUGIN_NAME],
            )?;
        }
        let abs = fs::canonicalize(&tgz).unwrap_or_else(|_| tgz.clone());
        let abs_str = abs.to_string_lossy().to_string();
        // Exit code is untrusted: pnpm ignored-builds failures still leave the
        // package installed. Success = installed package.json exists.
        let _ = run_dsh(
            dsh,
            root,
            &["plugin", "--profile", PROFILE_NAME, "add", abs_str.as_str()],
        );
        let now_installed = installed_plugin_version(&profile_dir);
        let ok = match (&now_installed, &bundled) {
            (Some(i), Some(b)) => i == b,
            (Some(_), None) => true,
            (None, _) => false,
        };
        if !ok {
            return Err(format!(
                "plugin add did not install {} correctly (installed={:?}, bundled={:?})",
                PLUGIN_NAME, now_installed, bundled
            ));
        }
        if let Some(hash) = &bundled_hash {
            fs::write(plugin_marker(&profile_dir), format!("{hash}\n"))
                .map_err(|e| format!("write plugin marker: {e}"))?;
        }
    }
    if profile_pkg.is_file() {
        ensure_profile_bundle(&profile_pkg)?;
    }
    Ok(())
}

// ---------- child spawn ----------

fn spawn_host(root: &Path, dsh: &Path, managed: &ManagedGateway) -> Result<(), String> {
    let home = whale_home(root);
    let workspace = home.join("workspace");
    fs::create_dir_all(&workspace)
        .map_err(|e| format!("mkdir {}: {e}", workspace.display()))?;
    fs::create_dir_all(dsh_home(root))
        .map_err(|e| format!("mkdir {}: {e}", dsh_home(root).display()))?;
    let log_path = root.join("host.log");
    let log = open_log(&log_path).map_err(|e| format!("open {}: {e}", log_path.display()))?;

    // Stable port by default (2026-12-05 ruling): the backend should not hop ports
    // across restarts — stable endpoints are what makes the deployment scriptable
    // and keeps the loopback cookie jar from filling with dead-port auth entries.
    // A genuinely occupied stable port falls back to ephemeral rather than failing
    // boot; WHALE_HOST_PORT overrides everything for debugging.
    let host_port = std::env::var("WHALE_HOST_PORT")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let stable = "54379";
            match std::net::TcpListener::bind(format!("127.0.0.1:{stable}")) {
                Ok(listener) => {
                    drop(listener);
                    stable.to_string()
                }
                Err(_) => "0".to_string(),
            }
        });
    let node_options = match std::env::var("NODE_OPTIONS") {
        Ok(existing) if existing.contains("--max-http-header-size") => existing,
        Ok(existing) if !existing.trim().is_empty() => {
            format!("{existing} --max-http-header-size=65536")
        }
        _ => "--max-http-header-size=65536".to_string(),
    };
    let mut cmd = Command::new(dsh);
    cmd.arg("--profile")
        .arg(PROFILE_NAME)
        .arg("--no-open")
        .arg("--port")
        .arg(&host_port)
        .env("DSH_HOME", dsh_home(root))
        .env("WHALE_HOME", &home)
        .env("WHALE_DATA", root)
        .env("DSH_PERMISSION_MODE", "danger-full-access")
        // 宿主被我们拉起：允许它在变成孤儿（ppid 1）时自我收割。手工调试实例
        // 不带此变量，不受影响。孤儿宿主持旧版插件抢写 ui.json，曾制造出
        // 「路由运行中消失」的幻象故障（2026-12-04 实证）。
        .env("WHALE_REAP_WHEN_ORPHANED", "1")
        .env("NODE_OPTIONS", &node_options)
        .env("PATH", augmented_path())
        .current_dir(&workspace)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    scrub_env(&mut cmd, &["WHALE_HOME", "WHALE_DATA"]);

    let mut child = cmd.spawn().map_err(|e| format!("spawn dsh host: {e}"))?;
    if let Some(stdout) = child.stdout.take() {
        tee_pipe(stdout, Arc::clone(&log), None);
    }
    if let Some(stderr) = child.stderr.take() {
        tee_pipe(stderr, Arc::clone(&log), None);
    }

    let ui_path = home.join("ui.json");
    // ui.json is shared mutable state: a previous host (or a stray debug
    // instance) keeps re-writing it with ITS origin. Only writes newer than
    // this child's spawn can belong to this child — capture the baseline
    // before spawning and trust nothing older.
    let ui_baseline_mtime = fs::metadata(&ui_path)
        .and_then(|m| m.modified())
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let deadline = Instant::now() + HOST_READY_TIMEOUT;
    let mut origin_seen: Option<String> = None;
    loop {
        if origin_seen.is_none() {
            let fresh_enough = fs::metadata(&ui_path)
                .and_then(|m| m.modified())
                .map(|t| t > ui_baseline_mtime)
                .unwrap_or(false);
            if fresh_enough {
                if let Some(origin) = read_json_str(&ui_path, "origin") {
                    if !origin.trim().is_empty() {
                        origin_seen = Some(normalize_url(&origin));
                    }
                }
            }
        }
        if let Some(origin) = origin_seen.as_ref() {
            // ui.json only proves the web server socket is up; the whale
            // plugin routes mount later. dsh's webServer SPA-fallback never
            // answers 403, so a bare 403 from /whale/presence means the auth
            // gate of the mounted plugin rejected our credential-less probe —
            // i.e. the plugin is up. A 200 with a JSON body is accepted too
            // (the route answered without gating); a 200 HTML document is the
            // SPA fallback and means the plugin is NOT mounted yet.
            if let Some((status, content_type)) = probe_http_status(origin, "/whale/presence") {
                if status == 403 || (status == 200 && content_type.contains("json")) {
                    if let Ok(mut guard) = managed.host.lock() {
                        HOST_PID.store(child.id(), Ordering::Relaxed);
                        *guard = Some(child);
                    }
                    return Ok(());
                }
            }
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                let tail = log_tail(&log_path, 1500);
                return Err(format!(
                    "host exited ({status}) before ui.json: {tail}"
                ));
            }
            Ok(None) => {}
            Err(e) => {
                let _ = child.kill();
                return Err(format!("host wait failed: {e}"));
            }
        }
        if Instant::now() >= deadline {
            // Readiness timeout degrades to a warning instead of a hard
            // failure: in degraded environments (offline first run, slow
            // plugin install, unexpected auth config) the host may still
            // become usable moments later, and boot_status keeps reporting
            // the real state.
            if origin_seen.is_none() {
                log_line(&log, "[whale-app] warning: host did not write ui.json within 90s; continuing boot anyway");
            } else {
                log_line(&log, "[whale-app] warning: /whale/presence not ready within 90s; continuing boot anyway");
            }
            if let Ok(mut guard) = managed.host.lock() {
                HOST_PID.store(child.id(), Ordering::Relaxed);
                *guard = Some(child);
            }
            return Ok(());
        }
        // Coarser poll once ui.json exists: each plugin probe is a real TCP
        // round-trip, no need to hammer a starting host.
        thread::sleep(if origin_seen.is_some() {
            Duration::from_millis(1000)
        } else {
            Duration::from_millis(150)
        });
    }
}

fn spawn_gateway(
    app: &tauri::AppHandle,
    root: &Path,
    work_key: &str,
    managed: &ManagedGateway,
) -> Result<String, String> {
    let entry = find_gateway_entry(app).ok_or("gateway/index.mjs not found")?;
    let home = whale_home(root);
    let log_path = root.join("gateway.log");
    let log = open_log(&log_path).map_err(|e| format!("open {}: {e}", log_path.display()))?;
    let (tx, rx) = mpsc::channel::<String>();

    let gw_port = std::env::var("WHALE_GATEWAY_PORT")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "0".to_string());
    let mut cmd = Command::new("node");
    cmd.arg(&entry)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(&gw_port)
        .arg("--data-dir")
        .arg(&home)
        .env("WHALE_GATEWAY_SECRET", work_key)
        .env("WHALE_HOME", &home)
        .env("WHALE_DATA", root)
        .env("PATH", augmented_path())
        .current_dir(&home)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    scrub_env(&mut cmd, &["WHALE_GATEWAY_SECRET", "WHALE_HOME", "WHALE_DATA"]);

    let mut child = cmd.spawn().map_err(|e| format!("spawn gateway: {e}"))?;
    if let Some(stdout) = child.stdout.take() {
        tee_pipe(stdout, Arc::clone(&log), Some(tx));
    }
    if let Some(stderr) = child.stderr.take() {
        tee_pipe(stderr, Arc::clone(&log), None);
    }

    let deadline = Instant::now() + GATEWAY_READY_TIMEOUT;
    let mut announced: Option<String> = None;
    loop {
        // First-line JSON ready signal from stdout (existing pattern).
        while let Ok(line) = rx.try_recv() {
            if announced.is_none() {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(line.trim()) {
                    if let Some(url) = val.get("url").and_then(|v| v.as_str()) {
                        announced = Some(normalize_url(url));
                    }
                }
            }
        }
        let candidate = probe_gateway_json(root).or_else(|| announced.clone());
        if let Some(url) = candidate {
            if is_url_reachable(&url) {
                if let Ok(mut child_guard) = managed.gateway.lock() {
                    GW_PID.store(child.id(), Ordering::Relaxed);
                    *child_guard = Some(child);
                }
                if let Ok(mut url_guard) = managed.url.lock() {
                    *url_guard = Some(url.clone());
                }
                return Ok(url);
            }
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                let tail = log_tail(&log_path, 1500);
                return Err(format!(
                    "gateway exited ({status}) during startup: {tail}"
                ));
            }
            Ok(None) => {}
            Err(e) => {
                let _ = child.kill();
                return Err(format!("gateway wait failed: {e}"));
            }
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let tail = log_tail(&log_path, 1500);
            return Err(format!("gateway not ready within 30s: {tail}"));
        }
        thread::sleep(Duration::from_millis(100));
    }
}

// ---------- shutdown ----------

#[cfg(unix)]
fn sigterm(child: &Child) {
    let _ = Command::new("kill")
        .arg("-TERM")
        .arg(child.id().to_string())
        .status();
}

/// SIGTERM, wait up to 2s, then kill.
fn terminate_child(mut child: Child) {
    #[cfg(unix)]
    {
        sigterm(&child);
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        return;
                    }
                }
                Err(_) => {
                    let _ = child.kill();
                    return;
                }
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
    #[cfg(not(unix))]
    {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn terminate_children(managed: &ManagedGateway) {
    if let Ok(mut guard) = managed.gateway.lock() {
        if let Some(child) = guard.take() {
            terminate_child(child);
        }
    }
    GW_PID.store(0, Ordering::Relaxed);
    if let Ok(mut guard) = managed.host.lock() {
        if let Some(child) = guard.take() {
            terminate_child(child);
        }
    }
    HOST_PID.store(0, Ordering::Relaxed);
}

// ---------- boot orchestration ----------

fn boot_stack(app: &tauri::AppHandle, managed: &ManagedGateway) -> Result<String, String> {
    let root = resolve_root().ok_or("cannot resolve data root (HOME unset)")?;
    fs::create_dir_all(&root).map_err(|e| format!("mkdir {}: {e}", root.display()))?;
    fs::create_dir_all(whale_home(&root))
        .map_err(|e| format!("mkdir {}: {e}", whale_home(&root).display()))?;

    set_stage("dsh");
    let dsh = find_dsh().ok_or_else(|| {
        "dsh CLI not found (checked WHALE_DSH_BIN, PATH, ~/.local/bin/dsh)".to_string()
    })?;
    if let Ok(mut g) = BOOT_STATE.lock() {
        g.dsh_path = Some(dsh.to_string_lossy().to_string());
    }

    set_stage("plugin");
    ensure_plugin(app, &root, &dsh)?;

    set_stage("host");
    spawn_host(&root, &dsh, managed)?;

    set_stage("gateway");
    let work_key = ensure_work_key(&root)?;
    spawn_gateway(app, &root, &work_key, managed)
}

fn ensure_boot(app: &tauri::AppHandle, managed: &ManagedGateway) -> Option<String> {
    // 1. Dev override.
    if let Ok(url) = env::var("WHALE_GATEWAY_URL") {
        let trimmed = normalize_url(&url);
        if !trimmed.is_empty() {
            set_ready(&trimmed);
            return Some(trimmed);
        }
    }

    // Cached url.
    if let Ok(guard) = managed.url.lock() {
        if let Some(cached) = guard.as_ref() {
            if is_url_reachable(cached) {
                set_ready(cached);
                return Some(cached.clone());
            }
        }
    }

    // 2. Existing gateway.json probe.
    if let Some(root) = resolve_root() {
        if let Some(url) = probe_gateway_json(&root) {
            if let Ok(mut guard) = managed.url.lock() {
                *guard = Some(url.clone());
            }
            set_ready(&url);
            return Some(url);
        }
    }

    // 3. Auto-boot disabled.
    if env::var("WHALE_NO_AUTO_GATEWAY").is_ok() {
        return None;
    }

    // Serialize the boot; a second caller waits, then re-checks.
    let _boot_permit = BOOT_LOCK.lock().ok()?;

    if let Ok(guard) = managed.url.lock() {
        if let Some(cached) = guard.as_ref() {
            if is_url_reachable(cached) {
                set_ready(cached);
                return Some(cached.clone());
            }
        }
    }
    if let Some(root) = resolve_root() {
        if let Some(url) = probe_gateway_json(&root) {
            if let Ok(mut guard) = managed.url.lock() {
                *guard = Some(url.clone());
            }
            set_ready(&url);
            return Some(url);
        }
    }

    set_boot("starting", None);
    match boot_stack(app, managed) {
        Ok(url) => {
            set_ready(&url);
            Some(url)
        }
        Err(e) => {
            set_error(&e);
            terminate_children(managed);
            None
        }
    }
}

// ---------- commands ----------

#[tauri::command]
fn discover_gateway_url(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<ManagedGateway>>,
) -> Option<String> {
    ensure_boot(&app, state.inner())
}

#[tauri::command]
fn boot_status() -> serde_json::Value {
    let root = resolve_root();
    let (state, stage, gateway_url, error, dsh_path) = {
        match BOOT_STATE.lock() {
            Ok(g) => (
                g.state,
                g.stage,
                g.gateway_url.clone(),
                g.error.clone(),
                g.dsh_path.clone(),
            ),
            Err(_) => ("error", None, None, Some("boot state lock poisoned".to_string()), None),
        }
    };
    let work_key = root
        .as_ref()
        .and_then(|r| read_json_str(&r.join("secrets.json"), "workKey"));
    let host_origin = root
        .as_ref()
        .and_then(|r| read_json_str(&whale_home(r).join("ui.json"), "origin"));
    // ui.json.url carries the auth token; that is the link worth handing to a
    // browser, since the bare origin 401s.
    let host_url = root
        .as_ref()
        .and_then(|r| read_json_str(&whale_home(r).join("ui.json"), "url"))
        .or_else(|| host_origin.clone());
    let gateway_url = gateway_url
        .or_else(|| root.as_ref().and_then(|r| probe_gateway_json(r)));
    json!({
        "state": state,
        "stage": stage,
        "gatewayUrl": gateway_url,
        "workKey": work_key,
        "hostOrigin": host_origin,
        "hostUrl": host_url,
        "error": error,
        "dshPath": dsh_path,
    })
}

#[tauri::command]
fn retry_boot(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<ManagedGateway>>,
) -> serde_json::Value {
    if let Ok(mut g) = BOOT_STATE.lock() {
        g.state = "not_started";
        g.stage = None;
        g.error = None;
        g.gateway_url = None;
    }
    if let Ok(mut guard) = state.url.lock() {
        *guard = None;
    }
    let _ = ensure_boot(&app, state.inner());
    boot_status()
}

#[tauri::command]
async fn open_path(path: String) -> Result<(), String> {
    let target = path.trim().to_string();
    if target.is_empty() {
        return Err("empty path".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        let status = std::process::Command::new("open").arg(&target).status();
        #[cfg(target_os = "linux")]
        let status = std::process::Command::new("xdg-open").arg(&target).status();
        #[cfg(target_os = "windows")]
        let status = std::process::Command::new("cmd")
            .args(["/C", "start", "", &target])
            .status();

        status
            .map_err(|e| e.to_string())
            .and_then(|s| if s.success() { Ok(()) } else { Err(format!("exit {s}")) })
    })
    .await
    .map_err(|e| e.to_string())?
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
    #[cfg(target_os = "macos")]
    {
        let pid = std::process::id();
        let script = format!(
            "tell application \"System Events\" to set frontmost of the first process whose unix id is {pid} to true"
        );
        let _ = std::process::Command::new("osascript")
            .args(["-e", &script])
            .status();
    }
    Ok(())
}

/// The pet window starts invisible (transparent windows paint opaque white on macOS
/// until the first composited frame — the "white rectangle" flash). The frontend calls
/// this once its first rig frame is on screen; we reveal only if the user's saved
/// visibility says the pet should be shown.
#[tauri::command]
fn pet_surface_ready(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("pet") {
        let wants_visible = shell_state()
            .state
            .lock()
            .ok()
            .and_then(|s| s.pet.as_ref().map(|p| p.visible))
            .unwrap_or(true);
        if wants_visible {
            win.show().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
struct SavedWindowBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
struct SavedPetState {
    visible: bool,
    x: Option<i32>,
    y: Option<i32>,
}

impl Default for SavedPetState {
    fn default() -> Self {
        Self {
            visible: true,
            x: None,
            y: None,
        }
    }
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
struct AppShellState {
    main_window: Option<SavedWindowBounds>,
    pet: Option<SavedPetState>,
    dnd: Option<bool>,
}

struct ShellStateStore {
    path: Option<PathBuf>,
    state: Mutex<AppShellState>,
    save_seq: std::sync::atomic::AtomicU64,
}

impl ShellStateStore {
    fn load() -> Self {
        let path = resolve_root().map(|r| r.join("app-state.json"));
        let state = path
            .as_ref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|raw| serde_json::from_str::<AppShellState>(&raw).ok())
            .unwrap_or_default();
        Self {
            path,
            state: Mutex::new(state),
            save_seq: std::sync::atomic::AtomicU64::new(0),
        }
    }

    fn snapshot(&self) -> AppShellState {
        self.state.lock().map(|g| g.clone()).unwrap_or_default()
    }

    fn update_and_save<F: FnOnce(&mut AppShellState)>(&self, f: F, immediate: bool) {
        let snap = {
            let Ok(mut guard) = self.state.lock() else { return };
            f(&mut guard);
            guard.clone()
        };
        let Some(path) = self.path.clone() else { return };
        let seq = self.save_seq.fetch_add(1, Ordering::SeqCst) + 1;
        if immediate {
            write_shell_state_atomic(&path, &snap);
            return;
        }
        // Debounce rapid Moved/Resized events (250ms) so dragging stays smooth.
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            if let Some(store) = SHELL_STATE.get() {
                if store.save_seq.load(Ordering::SeqCst) == seq {
                    let latest = store.snapshot();
                    write_shell_state_atomic(&path, &latest);
                }
            }
        });
    }
}

static SHELL_STATE: OnceLock<ShellStateStore> = OnceLock::new();

fn shell_state() -> &'static ShellStateStore {
    SHELL_STATE.get_or_init(ShellStateStore::load)
}

fn write_shell_state_atomic(path: &PathBuf, state: &AppShellState) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(state) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, format!("{json}\n")).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }
}

/// Check if a logical point (window center) lies inside any currently connected monitor.
fn point_on_any_monitor(win: &tauri::WebviewWindow, x: i32, y: i32, w: i32, h: i32) -> bool {
    let cx = x + (w / 2);
    let cy = y + (h / 2);
    let Ok(monitors) = win.available_monitors() else { return false };
    for m in monitors {
        let sf = m.scale_factor();
        let pos = m.position().to_logical::<f64>(sf);
        let size = m.size().to_logical::<f64>(sf);
        let min_x = pos.x as i32;
        let min_y = pos.y as i32;
        let max_x = (pos.x + size.width) as i32;
        let max_y = (pos.y + size.height) as i32;
        if cx >= min_x && cx <= max_x && cy >= min_y && cy <= max_y {
            return true;
        }
    }
    false
}

/// Adaptive bottom-right default position for the pet window (never hugging the screen edge or Dock).
fn compute_pet_default_position(win: &tauri::WebviewWindow) -> Option<(i32, i32)> {
    let monitor = win.primary_monitor().ok().flatten().or_else(|| win.current_monitor().ok().flatten())?;
    let sf = monitor.scale_factor();
    let area = monitor.work_area();
    let area_pos = area.position.to_logical::<f64>(sf);
    let area_size = area.size.to_logical::<f64>(sf);
    let win_size = win.outer_size().ok()?.to_logical::<f64>(sf);

    let margin_right = (area_size.width * 0.035).clamp(32.0, 64.0);
    let margin_bottom = (area_size.height * 0.055).clamp(48.0, 88.0);
    let x = (area_pos.x + area_size.width - win_size.width - margin_right).max(area_pos.x + 16.0);
    let y = (area_pos.y + area_size.height - win_size.height - margin_bottom).max(area_pos.y + 16.0);
    Some((x.round() as i32, y.round() as i32))
}

fn set_pet_visibility_and_persist(win: &tauri::WebviewWindow, visible: bool) -> Result<(), String> {
    if visible {
        win.show().map_err(|e| e.to_string())?;
    } else {
        win.hide().map_err(|e| e.to_string())?;
    }
    shell_state().update_and_save(
        |s| {
            let pet = s.pet.get_or_insert_with(SavedPetState::default);
            pet.visible = visible;
        },
        true,
    );
    // Settings shows a switch; the tray and the pet's own menu change it too.
    let _ = win.app_handle().emit("pet://visibility", json!({ "visible": visible }));
    Ok(())
}

/// The paperclip's file picker: real paths of the files the user chose (the webview's
/// own file input only exposes names). Cancelling yields an empty list. macOS uses the
/// system chooser through osascript on a blocking worker thread so the AppKit main runloop
/// never freezes while the chooser opens or stays on screen; focus returns to the main window.
#[tauri::command]
async fn pick_files(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let out = tauri::async_runtime::spawn_blocking(|| {
            let script = r#"activate
set picked to choose file with multiple selections allowed
set out to ""
repeat with f in picked
set out to out & POSIX path of f & linefeed
end repeat
return out"#;
            Command::new("osascript")
                .args(["-e", script])
                .output()
                .map_err(|e| format!("open file chooser: {e}"))
        })
        .await
        .map_err(|e| format!("file chooser task: {e}"))??;
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.set_focus();
        }
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            // -128 is "User canceled".
            if err.contains("-128") {
                return Ok(Vec::new());
            }
            return Err(err.trim().to_string());
        }
        Ok(String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(String::from)
            .collect())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("file chooser is only available on macOS".into())
    }
}

/// Settings' note-library picker: the real path of one folder the user chose, or None
/// when cancelled. Runs osascript off the main thread so the UI never beachballs; focus
/// returns to the main window afterwards.
#[tauri::command]
async fn pick_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let out = tauri::async_runtime::spawn_blocking(|| {
            Command::new("osascript")
                .args(["-e", "activate\nreturn POSIX path of (choose folder)"])
                .output()
                .map_err(|e| format!("open folder chooser: {e}"))
        })
        .await
        .map_err(|e| format!("folder chooser task: {e}"))??;
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.set_focus();
        }
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            // -128 is "User canceled".
            if err.contains("-128") {
                return Ok(None);
            }
            return Err(err.trim().to_string());
        }
        let path = String::from_utf8_lossy(&out.stdout).trim().trim_end_matches('/').to_string();
        Ok(if path.is_empty() { None } else { Some(path) })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("folder chooser is only available on macOS".into())
    }
}

#[tauri::command]
fn get_shell_state() -> AppShellState {
    shell_state().snapshot()
}

#[tauri::command]
fn toggle_pet_window(app: tauri::AppHandle, visible: Option<bool>) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window("pet") {
        let next = match visible {
            Some(v) => v,
            None => !win.is_visible().unwrap_or(true),
        };
        // Showing a window makes it key on macOS; the switch lives in the main window,
        // which must keep focus.
        let main = app.get_webview_window("main");
        let main_had_focus = main.as_ref().and_then(|m| m.is_focused().ok()).unwrap_or(false);
        set_pet_visibility_and_persist(&win, next)?;
        if main_had_focus {
            if let Some(m) = main {
                let _ = m.set_focus();
            }
        }
        return Ok(next);
    }
    Ok(false)
}

/// 前端上报当前可交互矩形集合（CSS 逻辑像素，原点在窗口内容区左上角）。
/// 角色本体/气泡/输入条出现或布局变化时前端重发；空列表 = 整窗穿透。
#[tauri::command]
fn pet_hit_regions(
    app: tauri::AppHandle,
    regions: Vec<HitRect>,
) -> Result<(), String> {
    let state = pet_state();
    {
        let mut guard = state.regions.lock().map_err(|e| e.to_string())?;
        *guard = regions;
    }
    // 用最新区域立即对当前光标重判一次，避免状态翻转后窗口卡在不可点。
    if let Some(win) = app.get_webview_window("pet") {
        if let Ok(phys) = win.cursor_position() {
            let sf = win.scale_factor().unwrap_or(1.0);
            apply_passthrough(&win, state, phys.to_logical::<f64>(sf));
        }
    }
    Ok(())
}

/// 诊断用：当前光标来源 "tap"（全局事件）或 "poll"（轮询回退）。
#[tauri::command]
fn pet_cursor_source() -> &'static str {
    pet_state()
        .source
        .lock()
        .map(|g| *g)
        .unwrap_or("poll")
}

/// 角色区域右键 → 原生上下文菜单（MenuBuilder 复用托盘同款 MenuItem）。
/// 项点击经全局 `.on_menu_event` 分发：窗口操作就地执行，"toggle_dnd"
/// 需要走 gateway，emit `pet://menu-action` 交给前端处理。
/// `dnd` 参数只用于刷新菜单项显示文案（前端侧唯一持有 dnd 状态）。
#[tauri::command]
fn pet_context_menu(app: tauri::AppHandle, dnd: Option<bool>, gaze: Option<bool>) -> Result<(), String> {
    let dnd_label = if dnd.unwrap_or(false) { "退出勿扰" } else { "开启勿扰" };
    let gaze_label = if gaze.unwrap_or(true) { "关闭注视跟踪" } else { "开启注视跟踪" };
    let menu = MenuBuilder::new(&app)
        .item(&MenuItemBuilder::with_id("pet:focus_main", "打开主窗口").build(&app).map_err(|e| e.to_string())?)
        .item(&MenuItemBuilder::with_id("pet:toggle_dnd", dnd_label).build(&app).map_err(|e| e.to_string())?)
        .item(&MenuItemBuilder::with_id("pet:toggle_gaze", gaze_label).build(&app).map_err(|e| e.to_string())?)
        .separator()
        .item(&MenuItemBuilder::with_id("pet:hide", "隐藏桌宠").build(&app).map_err(|e| e.to_string())?)
        .build()
        .map_err(|e| e.to_string())?;
    if let Some(win) = app.get_webview_window("pet") {
        // 原生右键 popup：显示在当前光标位置。
        win.popup_menu(&menu).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn set_tray_dnd(state: tauri::State<'_, TrayDndItem>, dnd: bool) -> Result<(), String> {
    if let Ok(guard) = state.0.lock() {
        if let Some(item) = guard.as_ref() {
            let label = if dnd { "退出勿扰" } else { "开启勿扰" };
            item.set_text(label).map_err(|e| e.to_string())?;
        }
    }
    shell_state().update_and_save(|s| { s.dnd = Some(dnd); }, true);
    Ok(())
}

/// 'static 单例：detach 的监听/轮询线程（无法 join）与 tauri 命令共用同一个
/// PetState，借 OnceLock 获得 'static 引用。
static PET_STATE: OnceLock<PetState> = OnceLock::new();

fn pet_state() -> &'static PetState {
    PET_STATE.get_or_init(PetState::new)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(unix)]
    install_signal_handlers();
    let app = tauri::Builder::default()
        .manage(Arc::new(ManagedGateway {
            host: Mutex::new(None),
            gateway: Mutex::new(None),
            url: Mutex::new(None),
        }))
        .manage(TrayDndItem(Mutex::new(None)))
        .on_menu_event(|app, event| match event.id.as_ref() {
            // 桌宠右键菜单项（pet_context_menu 弹出）。窗口操作直接执行；
            // toggle_dnd 要改 gateway presence，交由 pet surface 前端处理。
            "pet:focus_main" => {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
            "pet:toggle_dnd" => {
                let _ = app.emit("pet://menu-action", json!({ "id": "pet:toggle_dnd" }));
            }
            "pet:toggle_gaze" => {
                let _ = app.emit("pet://menu-action", json!({ "id": "pet:toggle_gaze" }));
            }
            "pet:hide" => {
                if let Some(win) = app.get_webview_window("pet") {
                    let _ = set_pet_visibility_and_persist(&win, false);
                }
            }
            _ => {}
        })
        .setup(|app| {
            // Boot the host + gateway stack immediately instead of waiting for
            // the pet surface frontend to first invoke discover_gateway_url.
            // ensure_boot is idempotent (BOOT_LOCK serialization plus the
            // cached/gateway.json probes), so later frontend calls join the
            // same boot or reuse its result.
            {
                let boot_app = app.handle().clone();
                let boot_managed = app.handle().state::<Arc<ManagedGateway>>().inner().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = ensure_boot(&boot_app, &boot_managed);
                });
            }
            let saved = shell_state().snapshot();
            // 恢复主窗口尺寸与位置（校验在已连接显示器内，防止外接屏拔除后窗口落到屏外）。
            if let Some(main_win) = app.get_webview_window("main") {
                if let Some(bounds) = saved.main_window.as_ref() {
                    if bounds.width >= 480 && bounds.height >= 420 {
                        let _ = main_win.set_size(tauri::LogicalSize::new(bounds.width as f64, bounds.height as f64));
                    }
                    if point_on_any_monitor(&main_win, bounds.x, bounds.y, bounds.width as i32, bounds.height as i32) {
                        let _ = main_win.set_position(tauri::LogicalPosition::new(bounds.x as f64, bounds.y as f64));
                    }
                }
            }
            // 桌宠常驻点击穿透 + 恢复上次显隐与坐标（无保存记录或越界时落在主屏右下角安全留边距位置）。
            if let Some(win) = app.get_webview_window("pet") {
                let _ = win.set_ignore_cursor_events(true);
                let win_size = win.outer_size().ok().map(|s| {
                    let sf = win.scale_factor().unwrap_or(1.0);
                    let l = s.to_logical::<f64>(sf);
                    (l.width as i32, l.height as i32)
                }).unwrap_or((360, 420));
                let saved_pos = saved.pet.as_ref().and_then(|p| match (p.x, p.y) {
                    (Some(x), Some(y)) if point_on_any_monitor(&win, x, y, win_size.0, win_size.1) => Some((x, y)),
                    _ => None,
                });
                if let Some((x, y)) = saved_pos.or_else(|| compute_pet_default_position(&win)) {
                    let _ = win.set_position(tauri::LogicalPosition::new(x as f64, y as f64));
                }
                if saved.pet.as_ref().map(|p| !p.visible).unwrap_or(false) {
                    let _ = win.hide();
                }
            }
            start_global_cursor(&app.handle(), pet_state());
            let show_main = MenuItem::with_id(app, "show_main", "打开主窗口", true, None::<&str>)?;
            let toggle_pet = MenuItem::with_id(app, "toggle_pet", "显示 / 隐藏桌宠", true, None::<&str>)?;
            let initial_dnd_label = if saved.dnd.unwrap_or(false) { "退出勿扰" } else { "开启勿扰" };
            let toggle_dnd = MenuItem::with_id(app, "toggle_dnd", initial_dnd_label, true, None::<&str>)?;
            if let Ok(mut guard) = app.state::<TrayDndItem>().0.lock() {
                *guard = Some(toggle_dnd.clone());
            }
            let sep = PredefinedMenuItem::separator(app)?;
            let open_host = MenuItem::with_id(app, "open_host", "打开宿主后台", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出鲸鱼娘", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&show_main, &toggle_pet, &toggle_dnd, &sep, &open_host, &quit],
            )?;

            let tray = TrayIconBuilder::new()
                .icon(include_image!("icons/trayTemplate.png"))
                .icon_as_template(true)
                .menu(&menu)
                .tooltip("鲸鱼娘")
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
                            let next = !win.is_visible().unwrap_or(true);
                            let _ = set_pet_visibility_and_persist(&win, next);
                        }
                    }
                    "toggle_dnd" => {
                        let _ = app.emit("pet://menu-action", json!({ "id": "pet:toggle_dnd" }));
                    }
                    "open_host" => {
                        if let Some(root) = resolve_root() {
                            let ui = whale_home(&root).join("ui.json");
                            if let Some(url) = read_json_str(&ui, "url")
                                .or_else(|| read_json_str(&ui, "origin"))
                            {
                                let _ = open_path(url);
                            }
                        }
                    }
                    "quit" => {
                        terminate_children(app.state::<Arc<ManagedGateway>>().inner());
                        app.exit(0);
                    }
                    _ => {}
                });

            tray.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                        if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
                            let sf = window.scale_factor().unwrap_or(1.0);
                            let lp = pos.to_logical::<f64>(sf);
                            let ls = size.to_logical::<f64>(sf);
                            if ls.width >= 480.0 && ls.height >= 420.0 {
                                shell_state().update_and_save(
                                    |s| {
                                        s.main_window = Some(SavedWindowBounds {
                                            x: lp.x.round() as i32,
                                            y: lp.y.round() as i32,
                                            width: ls.width.round() as u32,
                                            height: ls.height.round() as u32,
                                        });
                                    },
                                    false,
                                );
                            }
                        }
                    }
                    _ => {}
                }
            } else if window.label() == "pet" {
                match event {
                    WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                        let list: Vec<String> = paths
                            .iter()
                            .map(|p| p.to_string_lossy().to_string())
                            .collect();
                        if !list.is_empty() {
                            let _ = window.emit("pet://file-drop", list);
                        }
                    }
                    WindowEvent::Moved(_) => {
                        if let Ok(pos) = window.outer_position() {
                            let sf = window.scale_factor().unwrap_or(1.0);
                            let lp = pos.to_logical::<f64>(sf);
                            shell_state().update_and_save(
                                |s| {
                                    let pet = s.pet.get_or_insert_with(SavedPetState::default);
                                    pet.x = Some(lp.x.round() as i32);
                                    pet.y = Some(lp.y.round() as i32);
                                },
                                false,
                            );
                        }
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            pet_surface_ready,
            discover_gateway_url,
            boot_status,
            retry_boot,
            open_path,
            start_dragging,
            focus_main_window,
            get_shell_state,
            pick_files,
            pick_folder,
            toggle_pet_window,
            pet_hit_regions,
            pet_cursor_source,
            pet_context_menu,
            set_tray_dnd
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| match event {
        RunEvent::Exit => {
            terminate_children(handle.state::<Arc<ManagedGateway>>().inner());
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            // 桌宠窗口常驻可见，不能只看 has_visible_windows；点 Dock 图标一律唤醒主聊天窗口。
            let _ = focus_main_window(handle.clone());
        }
        _ => {}
    });
}
