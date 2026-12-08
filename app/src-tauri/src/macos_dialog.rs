//! Native macOS NSOpenPanel & app activation helpers via `objc2-app-kit`.
//! Opens dialogs asynchronously on AppKit's main runloop (0ms launch, no `osascript`
//! subprocess, no beachball cursor, no System Events Automation permission prompts).

#[cfg(target_os = "macos")]
mod imp {
    use std::sync::mpsc;

    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSModalResponse, NSModalResponseOK, NSOpenPanel};
    use tauri::Manager;

    pub fn activate_app(app: &tauri::AppHandle) {
        let _ = app.run_on_main_thread(|| {
            if let Some(mtm) = MainThreadMarker::new() {
                let ns_app = NSApplication::sharedApplication(mtm);
                #[allow(deprecated)]
                ns_app.activateIgnoringOtherApps(true);
            }
        });
    }

    pub async fn open_panel(
        app: &tauri::AppHandle,
        choose_files: bool,
        choose_dirs: bool,
        multiple: bool,
    ) -> Result<Vec<String>, String> {
        let (tx, rx) = mpsc::channel::<Vec<String>>();
        let app_for_focus = app.clone();
        app.run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                let _ = tx.send(Vec::new());
                return;
            };
            let ns_app = NSApplication::sharedApplication(mtm);
            #[allow(deprecated)]
            ns_app.activateIgnoringOtherApps(true);
            let panel = NSOpenPanel::openPanel(mtm);
            panel.setCanChooseFiles(choose_files);
            panel.setCanChooseDirectories(choose_dirs);
            panel.setAllowsMultipleSelection(multiple);
            panel.setCanCreateDirectories(choose_dirs);

            let panel_ref = panel.clone();
            let handler = RcBlock::new(move |response: NSModalResponse| {
                let mut paths = Vec::new();
                if response == NSModalResponseOK {
                    let urls = panel_ref.URLs();
                    for url in urls.iter() {
                        if let Some(p) = url.path() {
                            paths.push(p.to_string());
                        }
                    }
                }
                let _ = tx.send(paths);
                if let Some(main) = app_for_focus.get_webview_window("main") {
                    let _ = main.set_focus();
                }
            });
            panel.beginWithCompletionHandler(&handler);
            panel.orderFrontRegardless();
        })
        .map_err(|e| format!("schedule open panel: {e}"))?;

        tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or_default())
            .await
            .map_err(|e| format!("wait open panel: {e}"))
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    pub fn activate_app(_app: &tauri::AppHandle) {}

    pub async fn open_panel(
        _app: &tauri::AppHandle,
        _choose_files: bool,
        _choose_dirs: bool,
        _multiple: bool,
    ) -> Result<Vec<String>, String> {
        Err("native file chooser is only implemented on macOS".into())
    }
}

pub use imp::{activate_app, open_panel};
