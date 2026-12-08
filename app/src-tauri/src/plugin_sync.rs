//! Isolated `whale-day` DSH profile initialization and bundled plugin tarball installation.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::Manager;

use super::{augmented_path, dsh_home, read_json_str, PLUGIN_NAME, PROFILE_NAME};

/// Locate the bundled plugin tarball: `Resources/plugins/whale-girl-bot.tgz` in release,
/// or `<repo>/dist/whale-girl-bot-*.tgz` for development builds.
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
pub fn ensure_plugin(app: &tauri::AppHandle, root: &Path, dsh: &Path) -> Result<(), String> {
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
