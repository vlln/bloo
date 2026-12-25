mod macos_dialog;
mod macos_glass;
mod macos_notify;
mod pet_window;
mod plugin_sync;
mod quick_capture;

use pet_window::{apply_auto_size, move_window, set_hit, start_global_cursor, Lane, PetState};
use plugin_sync::ensure_plugin;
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
    DragDropEvent, Emitter, Manager, RunEvent, WindowEvent,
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
fn probe_http_status(origin: &str, path: &str, whale_secret: Option<&str>) -> Option<(u16, String)> {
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
    let secret_header = whale_secret
        .filter(|s| !s.trim().is_empty())
        .map(|s| format!("x-whale-secret: {}\r\n", s.trim()))
        .unwrap_or_default();
    let req = format!(
        "GET {target} HTTP/1.1\r\nHost: {host_port}\r\nAccept: application/json\r\n{secret_header}Connection: close\r\n\r\n"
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
    if let Ok(dir) = env::var("WHALE_HOME") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    for var in ["WHALE_ROOT", "WHALE_DATA"] {
        if let Ok(dir) = env::var(var) {
            if !dir.trim().is_empty() {
                return root.join("home");
            }
        }
    }
    if let Ok(home) = env::var("HOME") {
        if !home.trim().is_empty() {
            return PathBuf::from(home).join(".whale");
        }
    }
    root.join("home")
}

fn runtime_dir(root: &Path) -> PathBuf {
    if let Ok(dir) = env::var("WHALE_RUNTIME") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    root.join("runtime")
}

fn read_json_str(path: &Path, key: &str) -> Option<String> {
    let raw = fs::read_to_string(path).ok()?;
    let val = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    val.get(key).and_then(|v| v.as_str()).map(|s| s.to_string())
}

fn read_endpoint_str(root: &Path, role: &str, key: &str) -> Option<String> {
    let raw = fs::read_to_string(runtime_dir(root).join("endpoints.json")).ok()?;
    let val = serde_json::from_str::<serde_json::Value>(&raw).ok()?;
    val.get(role)
        .and_then(|r| r.get(key))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

fn probe_gateway_json(root: &Path) -> Option<String> {
    if let Some(url) = read_endpoint_str(root, "gateway", "url")
        .or_else(|| read_endpoint_str(root, "gateway", "origin"))
    {
        let trimmed = normalize_url(&url);
        if !trimmed.is_empty() && is_url_reachable(&trimmed) {
            return Some(trimmed);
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
    // Strip stale TLS CA env vars pointing to vanished temp files (e.g. closed proxy certs).
    for cert_var in ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "CURL_CA_BUNDLE"] {
        if let Ok(val) = env::var(cert_var) {
            if !val.trim().is_empty() && !Path::new(val.trim()).is_file() {
                cmd.env_remove(cert_var);
            }
        }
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
    for dir in env::split_paths(augmented_path()) {
        let c = dir.join("dsh");
        if c.is_file() {
            candidates.push(c);
        }
    }
    if let Ok(home) = env::var("HOME") {
        candidates.push(PathBuf::from(&home).join(".local").join("bin").join("dsh"));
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
    let rt_dir = runtime_dir(root);
    fs::create_dir_all(&rt_dir)
        .map_err(|e| format!("mkdir {}: {e}", rt_dir.display()))?;
    let permission_mode = std::env::var("WHALE_PERMISSION_MODE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "workspace-write".to_string());
    let mut cmd = Command::new(dsh);
    cmd.arg("--profile")
        .arg(PROFILE_NAME)
        .arg("--no-open")
        .arg("--port")
        .arg(&host_port)
        .env("DSH_HOME", dsh_home(root))
        .env("WHALE_HOME", &home)
        .env("WHALE_RUNTIME", &rt_dir)
        .env("WHALE_DATA", root)
        .env("DSH_PERMISSION_MODE", &permission_mode)
        .env("WHALE_REAP_WHEN_ORPHANED", "1")
        .env("NODE_OPTIONS", &node_options)
        .env("PATH", augmented_path())
        .current_dir(&workspace)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    scrub_env(&mut cmd, &["WHALE_HOME", "WHALE_RUNTIME", "WHALE_DATA"]);

    let mut child = cmd.spawn().map_err(|e| format!("spawn dsh host: {e}"))?;
    if let Some(stdout) = child.stdout.take() {
        tee_pipe(stdout, Arc::clone(&log), None);
    }
    if let Some(stderr) = child.stderr.take() {
        tee_pipe(stderr, Arc::clone(&log), None);
    }

    let endpoints_path = rt_dir.join("endpoints.json");
    let ui_baseline_mtime = fs::metadata(&endpoints_path)
        .and_then(|m| m.modified())
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let deadline = Instant::now() + HOST_READY_TIMEOUT;
    let mut origin_seen: Option<String> = None;
    loop {
        if origin_seen.is_none() {
            let fresh_enough = fs::metadata(&endpoints_path)
                .and_then(|m| m.modified())
                .map(|t| t > ui_baseline_mtime)
                .unwrap_or(false);
            if fresh_enough {
                if let Some(origin) = read_endpoint_str(root, "host", "origin") {
                    if !origin.trim().is_empty() {
                        origin_seen = Some(normalize_url(&origin));
                    }
                }
            }
        }
        if let Some(origin) = origin_seen.as_ref() {
            // Probe /whale/presence with x-whale-secret from endpoints.json so dsh 0.3+
            // auth middleware lets the mounted plugin route answer 200 JSON (whereas an
            // unmounted route answers 401/404 or SPA HTML). Keep 403 as fallback for
            // credential-less probes on older dsh builds.
            let secret = read_endpoint_str(root, "host", "secret");
            if let Some((status, content_type)) = probe_http_status(origin, "/whale/presence", secret.as_deref()) {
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
    let rt_dir = runtime_dir(root);
    fs::create_dir_all(&rt_dir)
        .map_err(|e| format!("mkdir {}: {e}", rt_dir.display()))?;
    let mut cmd = Command::new("node");
    cmd.arg(&entry)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(&gw_port)
        .arg("--data-dir")
        .arg(&home)
        .arg("--runtime-dir")
        .arg(&rt_dir)
        .env("WHALE_GATEWAY_SECRET", work_key)
        .env("WHALE_HOME", &home)
        .env("WHALE_RUNTIME", &rt_dir)
        .env("WHALE_DATA", root)
        .env("PATH", augmented_path())
        .current_dir(&home)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    scrub_env(&mut cmd, &["WHALE_GATEWAY_SECRET", "WHALE_HOME", "WHALE_RUNTIME", "WHALE_DATA"]);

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
        .and_then(|r| read_endpoint_str(r, "host", "origin"));
    let host_url = root
        .as_ref()
        .and_then(|r| read_endpoint_str(r, "host", "url"))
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
async fn install_dsh(app: tauri::AppHandle) -> Result<String, String> {
    let app_for_emit = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(existing) = find_dsh() {
            return Ok(existing.to_string_lossy().to_string());
        }
        let path_env = augmented_path().to_string();
        let npm = env::split_paths(&path_env)
            .map(|d| d.join("npm"))
            .find(|p| p.is_file())
            .ok_or_else(|| {
                "未检测到 Node.js / npm，请先安装 Node.js 22+（https://nodejs.org）".to_string()
            })?;
        let home = env::var("HOME").map_err(|_| "HOME 环境变量未设置".to_string())?;
        let prefix = PathBuf::from(&home).join(".local");
        fs::create_dir_all(&prefix).map_err(|e| format!("创建目录失败：{e}"))?;

        let _ = app_for_emit.emit(
            "dsh://install-progress",
            json!({ "phase": "installing", "message": "npm install -g @deepseek-ai/dsh@latest" }),
        );

        let output = Command::new(&npm)
            .args(["install", "-g", "@deepseek-ai/dsh@latest", "--prefix"])
            .arg(&prefix)
            .env("PATH", &path_env)
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("启动 npm 失败：{e}"))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let tail = stderr
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("npm install 返回非零状态")
                .trim();
            let _ = app_for_emit.emit(
                "dsh://install-progress",
                json!({ "phase": "error", "message": tail }),
            );
            return Err(format!("安装 dsh 失败：{tail}"));
        }

        let installed = find_dsh().ok_or_else(|| {
            format!(
                "安装完成但未在 {}/bin/dsh 找到可执行文件",
                prefix.display()
            )
        })?;
        let resolved = installed.to_string_lossy().to_string();
        let _ = app_for_emit.emit(
            "dsh://install-progress",
            json!({ "phase": "done", "path": resolved }),
        );
        Ok(resolved)
    })
    .await
    .map_err(|e| format!("安装任务异常中断：{e}"))?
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
fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        win.set_focus().map_err(|e| e.to_string())?;
    }
    macos_dialog::activate_app(&app);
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
    #[serde(default)]
    quick_hotkey: Option<quick_capture::QuickHotkeyConfig>,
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
/// own file input only exposes names). Cancelling yields an empty list. Uses native
/// `NSOpenPanel` (`beginWithCompletionHandler`) — instant open, zero subprocesses.
#[tauri::command]
async fn pick_files(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    macos_dialog::open_panel(&app, true, false, true).await
}

/// Settings' note-library picker: the real path of one folder the user chose, or None
/// when cancelled. Uses native `NSOpenPanel` — instant open, zero subprocesses.
#[tauri::command]
async fn pick_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let paths = macos_dialog::open_panel(&app, false, true, false).await?;
    Ok(paths
        .into_iter()
        .next()
        .map(|p| p.trim_end_matches('/').to_string())
        .filter(|p| !p.is_empty()))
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

/// 前端像素级 Alpha 检测 + 气泡/输入条 DOM 命中结果直接驱动窗口点击穿透。
#[tauri::command]
fn pet_set_hit(app: tauri::AppHandle, hit: bool) -> Result<(), String> {
    let win = app.get_webview_window("pet").ok_or("Pet window unavailable")?;
    set_hit(&win, pet_state(), hit)
}

/// 桌宠拖拽跟随、桌面走位与显示器可移动范围查询（单一窗口移动通道）。
#[tauri::command]
fn pet_move_window(
    app: tauri::AppHandle,
    anchor: Option<[f64; 2]>,
    destination: Option<[f64; 2]>,
    horizontal_only: Option<bool>,
) -> Result<Option<Lane>, String> {
    if let Some(win) = app.get_webview_window("pet") {
        return Ok(move_window(
            &win,
            anchor,
            destination,
            horizontal_only.unwrap_or(false),
        ));
    }
    Ok(None)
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

#[tauri::command]
fn get_quick_hotkey() -> quick_capture::QuickHotkeyConfig {
    quick_capture::current_config()
}

#[tauri::command]
async fn set_quick_hotkey(
    app: tauri::AppHandle,
    config: quick_capture::QuickHotkeyConfig,
) -> Result<quick_capture::QuickHotkeyConfig, String> {
    let applied = quick_capture::update_hotkey(&app, config)?;
    let saved = applied.clone();
    shell_state().update_and_save(
        |s| {
            s.quick_hotkey = Some(saved);
        },
        true,
    );
    Ok(applied)
}

#[tauri::command]
fn show_quick_window(app: tauri::AppHandle) -> Result<(), String> {
    quick_capture::show(&app);
    Ok(())
}

#[tauri::command]
fn hide_quick_window(app: tauri::AppHandle, restore_focus: Option<bool>) -> Result<(), String> {
    quick_capture::hide(&app, restore_focus.unwrap_or(true));
    Ok(())
}

#[tauri::command]
fn resize_quick_window(app: tauri::AppHandle, height: f64, radius: Option<f64>) -> Result<(), String> {
    quick_capture::resize(&app, height, radius.unwrap_or(20.0));
    Ok(())
}

#[tauri::command]
fn set_quick_blur_hide_suppressed(app: tauri::AppHandle, suppressed: bool) -> Result<(), String> {
    quick_capture::set_blur_hide_suppressed(&app, suppressed);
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
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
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
                let _ = macos_glass::apply_window_glass(
                    &main_win,
                    macos_glass::GlassSpec {
                        corner_radius: None,
                        clear_style: false,
                    },
                );
                if let Some(bounds) = saved.main_window.as_ref() {
                    if bounds.width >= 480 && bounds.height >= 420 {
                        let _ = main_win.set_size(tauri::LogicalSize::new(bounds.width as f64, bounds.height as f64));
                    }
                    if point_on_any_monitor(&main_win, bounds.x, bounds.y, bounds.width as i32, bounds.height as i32) {
                        let _ = main_win.set_position(tauri::LogicalPosition::new(bounds.x as f64, bounds.y as f64));
                    }
                }
            }
            // 桌宠常驻点击穿透 + 自动按屏幕尺寸缩放 + 恢复上次显隐与坐标（无保存记录或越界时落在主屏右下角安全留边距位置）。
            if let Some(win) = app.get_webview_window("pet") {
                if let Err(error) = set_hit(&win, pet_state(), false) {
                    eprintln!("[pet] initial click-through failed: {error}");
                }
                apply_auto_size(&win);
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
            quick_capture::init(&app.handle(), saved.quick_hotkey.clone());
            let show_main = MenuItem::with_id(app, "show_main", "打开主窗口", true, None::<&str>)?;
            let quick_note = MenuItem::with_id(app, "quick_note", "快速记录", true, None::<&str>)?;
            let toggle_pet = MenuItem::with_id(app, "toggle_pet", "显示 / 隐藏桌宠", true, None::<&str>)?;
            let initial_dnd_label = if saved.dnd.unwrap_or(false) { "退出勿扰" } else { "开启勿扰" };
            let toggle_dnd = MenuItem::with_id(app, "toggle_dnd", initial_dnd_label, true, None::<&str>)?;
            if let Ok(mut guard) = app.state::<TrayDndItem>().0.lock() {
                *guard = Some(toggle_dnd.clone());
            }
            let sep = PredefinedMenuItem::separator(app)?;
            let open_host = MenuItem::with_id(app, "open_host", "打开宿主后台", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出蓝莓鲸", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&show_main, &quick_note, &toggle_pet, &toggle_dnd, &sep, &open_host, &quit],
            )?;

            let tray = TrayIconBuilder::new()
                .icon(include_image!("icons/trayTemplate.png"))
                .icon_as_template(true)
                .menu(&menu)
                .tooltip("蓝莓鲸")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show_main" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "quick_note" => {
                        quick_capture::show(app);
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
                            if let Some(url) = read_endpoint_str(&root, "host", "url")
                                .or_else(|| read_endpoint_str(&root, "host", "origin"))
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
                    WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. } => {
                        if let Some(win) = window.app_handle().get_webview_window("pet") {
                            apply_auto_size(&win);
                            pet_window::refresh_cursor(&win);
                        }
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
            } else if window.label() == "quick" {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        quick_capture::hide(window.app_handle(), false);
                    }
                    WindowEvent::Focused(false) => {
                        // Dismiss Quick Capture automatically when clicking outside,
                        // unless suppressed while a native file picker is open.
                        if !quick_capture::is_blur_hide_suppressed() {
                            quick_capture::hide(window.app_handle(), false);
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
            install_dsh,
            retry_boot,
            open_path,
            focus_main_window,
            get_shell_state,
            pick_files,
            pick_folder,
            toggle_pet_window,
            pet_set_hit,
            pet_move_window,
            pet_context_menu,
            set_tray_dnd,
            get_quick_hotkey,
            set_quick_hotkey,
            show_quick_window,
            hide_quick_window,
            resize_quick_window,
            set_quick_blur_hide_suppressed,
            macos_glass::get_glass_tier,
            macos_notify::send_native_notification,
            macos_notify::set_dock_badge,
            macos_notify::is_fullscreen_space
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
