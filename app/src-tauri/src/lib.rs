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
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    DragDropEvent, Emitter, Manager, RunEvent, WindowEvent,
};

const PROFILE_NAME: &str = "whale-day";
const PLUGIN_NAME: &str = "whale-girl-bot";
const HOST_READY_TIMEOUT: Duration = Duration::from_secs(60);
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

fn run_dsh(dsh: &Path, root: &Path, args: &[&str]) -> Result<(), String> {
    let out = Command::new(dsh)
        .args(args)
        .env("DSH_HOME", dsh_home(root))
        .env("PATH", augmented_path())
        .output()
        .map_err(|e| format!("run {}: {e}", dsh.display()))?;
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
    let Some(tgz) = find_plugin_tgz(app) else {
        return Ok(());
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
    let needs_install = match (&installed, &bundled) {
        (None, _) => true,
        (Some(i), Some(b)) => i != b,
        // Bundled version undeterminable (unnamed resource tgz with no readable
        // package.json): leave an existing install alone.
        (Some(_), None) => false,
    };

    if needs_install {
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

    let mut cmd = Command::new(dsh);
    cmd.arg("--profile")
        .arg(PROFILE_NAME)
        .arg("--no-open")
        .arg("--port")
        .arg("0")
        .env("DSH_HOME", dsh_home(root))
        .env("WHALE_HOME", &home)
        .env("WHALE_DATA", root)
        .env("DSH_PERMISSION_MODE", "danger-full-access")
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
    let deadline = Instant::now() + HOST_READY_TIMEOUT;
    loop {
        if let Some(origin) = read_json_str(&ui_path, "origin") {
            if !origin.trim().is_empty() {
                if let Ok(mut guard) = managed.host.lock() {
                    HOST_PID.store(child.id(), Ordering::Relaxed);
                    *guard = Some(child);
                }
                return Ok(());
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
            let _ = child.kill();
            let tail = log_tail(&log_path, 1500);
            return Err(format!("host did not write ui.json within 60s: {tail}"));
        }
        thread::sleep(Duration::from_millis(150));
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

    let mut cmd = Command::new("node");
    cmd.arg(&entry)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg("0")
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
    state: tauri::State<'_, ManagedGateway>,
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
    state: tauri::State<'_, ManagedGateway>,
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
    #[cfg(unix)]
    install_signal_handlers();
    let app = tauri::Builder::default()
        .manage(ManagedGateway {
            host: Mutex::new(None),
            gateway: Mutex::new(None),
            url: Mutex::new(None),
        })
        .setup(|app| {
            let show_main = MenuItem::with_id(app, "show_main", "显示主窗口", true, None::<&str>)?;
            let toggle_pet = MenuItem::with_id(app, "toggle_pet", "显示 / 隐藏桌宠", true, None::<&str>)?;
            let open_host = MenuItem::with_id(app, "open_host", "打开宿主后台（配置模型）", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出鲸鱼娘", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_main, &toggle_pet, &open_host, &quit])?;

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
                        terminate_children(app.state::<ManagedGateway>().inner());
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
            boot_status,
            retry_boot,
            open_path,
            start_dragging,
            focus_main_window,
            toggle_pet_window
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            terminate_children(handle.state::<ManagedGateway>().inner());
        }
    });
}
