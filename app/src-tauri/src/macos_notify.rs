//! Native macOS Notification Center, Dock badge, and fullscreen Space helpers via `objc2`.
//! All AppKit calls dispatch onto the main runloop via `AppHandle::run_on_main_thread`.

/// Send a native macOS Notification Center alert via NSUserNotificationCenter.
/// Delivered under Bloo.app's bundle ID & icon, automatically obeying macOS Focus / DND / Screen Sharing.
#[tauri::command]
pub fn send_native_notification(
    app: tauri::AppHandle,
    title: String,
    body: String,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        app.run_on_main_thread(move || {
            use objc2::runtime::AnyObject;
            use objc2::{class, msg_send};
            use objc2_foundation::NSString;

            unsafe {
                let notif: *mut AnyObject = msg_send![class!(NSUserNotification), new];
                if notif.is_null() {
                    return;
                }
                let ns_title = NSString::from_str(&title);
                let ns_body = NSString::from_str(&body);
                let _: () = msg_send![notif, setTitle: &*ns_title];
                let _: () = msg_send![notif, setInformativeText: &*ns_body];

                let center: *mut AnyObject =
                    msg_send![class!(NSUserNotificationCenter), defaultUserNotificationCenter];
                if !center.is_null() {
                    let _: () = msg_send![center, deliverNotification: notif];
                }
                let _: () = msg_send![notif, release];
            }
        })
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, title, body);
    }
    Ok(())
}

/// Set or clear the macOS Dock icon badge label (no-op on non-macOS).
#[tauri::command]
pub fn set_dock_badge(app: tauri::AppHandle, label: Option<String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        app.run_on_main_thread(move || {
            use objc2::MainThreadMarker;
            use objc2_app_kit::NSApplication;
            use objc2_foundation::NSString;

            if let Some(mtm) = MainThreadMarker::new() {
                let ns_app = NSApplication::sharedApplication(mtm);
                let tile = ns_app.dockTile();
                match label.as_deref().filter(|s| !s.is_empty()) {
                    Some(text) => {
                        let ns = NSString::from_str(text);
                        tile.setBadgeLabel(Some(&ns));
                    }
                    None => tile.setBadgeLabel(None),
                }
                tile.display();
            }
        })
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, label);
    }
    Ok(())
}

/// Detect whether the active macOS Space is in native fullscreen mode (menu bar hidden).
/// Uses NSScreen frame vs visibleFrame top inset — zero extra OS permissions required.
#[tauri::command]
pub async fn is_fullscreen_space(app: tauri::AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::sync::mpsc;

        let (tx, rx) = mpsc::channel::<bool>();
        let ok = app
            .run_on_main_thread(move || {
                use objc2::MainThreadMarker;
                use objc2_app_kit::NSScreen;

                let full = MainThreadMarker::new()
                    .and_then(NSScreen::mainScreen)
                    .map(|screen| {
                        let frame = screen.frame();
                        let visible = screen.visibleFrame();
                        let top_inset = (frame.origin.y + frame.size.height)
                            - (visible.origin.y + visible.size.height);
                        top_inset < 1.0
                    })
                    .unwrap_or(false);
                let _ = tx.send(full);
            })
            .is_ok();
        if !ok {
            return false;
        }
        tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(false))
            .await
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        false
    }
}
