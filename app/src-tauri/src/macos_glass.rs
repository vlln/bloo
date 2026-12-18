//! Unified hardware Liquid Glass / Vibrancy engine with automatic 3-tier fallback:
//!   Tier 1 (`native-liquid`):   macOS 26+ hardware `NSGlassEffectView` (dynamic runtime probe)
//!   Tier 2 (`native-vibrancy`): macOS 12-15 hardware `NSVisualEffectView` (continuous squircle)
//!   Tier 3 (`css`):             non-macOS / standalone browser CSS `.liquid-glass-*` fallback

use serde::Serialize;
use tauri::WebviewWindow;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum GlassTier {
    NativeLiquid,
    NativeVibrancy,
    Css,
}

#[derive(Clone, Copy, Debug)]
pub struct GlassSpec {
    /// Continuous corner radius in logical points (`None` keeps native OS window corners).
    pub corner_radius: Option<f64>,
    /// Use `NSGlassEffectViewStyle::Clear` (1) vs `Regular` (0).
    pub clear_style: bool,
}

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use std::collections::HashMap;
    use std::ffi::CStr;
    use std::sync::{Mutex, OnceLock};

    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{msg_send, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{
        NSAutoresizingMaskOptions, NSColor, NSView, NSVisualEffectBlendingMode,
        NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView, NSWindow,
        NSWindowOrderingMode,
    };
    use objc2_foundation::NSRect;

    /// Map of window label -> raw NSGlassEffectView pointer (0 when Tier 2 Vibrancy is used).
    static INSTALLED_WINDOWS: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();

    fn installed_map() -> &'static Mutex<HashMap<String, usize>> {
        INSTALLED_WINDOWS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn glass_effect_class() -> Option<&'static AnyClass> {
        AnyClass::get(c"NSGlassEffectView")
    }

    pub fn detect_tier() -> GlassTier {
        if glass_effect_class().is_some() {
            GlassTier::NativeLiquid
        } else {
            GlassTier::NativeVibrancy
        }
    }

    /// Idempotently mount hardware glass behind the WebView of `win`.
    /// Must be called on the AppKit main thread.
    pub fn apply_window_glass(win: &WebviewWindow, spec: GlassSpec) -> GlassTier {
        let tier = detect_tier();
        let Ok(ns_ptr) = win.ns_window() else {
            return GlassTier::Css;
        };

        unsafe {
            let ns_win = &*(ns_ptr as *const NSWindow);
            ns_win.setOpaque(false);
            ns_win.setBackgroundColor(Some(&NSColor::clearColor()));
            // Floating rounded NSGlassEffectView windows render their own native glass rim/shadow;
            // enabling NSWindow-level shadow causes WindowServer to draw a rectangular 1px black
            // border around the four corners after dynamic resizes on macOS 26.
            ns_win.setHasShadow(spec.corner_radius.is_none());

            let label = win.label().to_string();
            let already = installed_map()
                .lock()
                .map(|m| m.contains_key(&label))
                .unwrap_or(true);
            if already {
                return tier;
            }

            let Some(content) = ns_win.contentView() else {
                return GlassTier::Css;
            };
            let bounds: NSRect = content.bounds();

            // Tier 1: macOS 26+ hardware NSGlassEffectView (native specular refraction + continuous corners).
            if let Some(cls) = glass_effect_class() {
                let raw_alloc: *mut AnyObject = msg_send![cls, alloc];
                let glass_ptr: *mut AnyObject = msg_send![raw_alloc, initWithFrame: bounds];
                if !glass_ptr.is_null() {
                    let style_val: isize = if spec.clear_style { 1 } else { 0 };
                    let _: () = msg_send![glass_ptr, setStyle: style_val];
                    if let Some(radius) = spec.corner_radius {
                        let _: () = msg_send![glass_ptr, setCornerRadius: radius];
                    }
                    let mask = (NSAutoresizingMaskOptions::ViewWidthSizable
                        | NSAutoresizingMaskOptions::ViewHeightSizable)
                        .0;
                    let _: () = msg_send![glass_ptr, setAutoresizingMask: mask];
                    let glass_view = &*(glass_ptr as *const NSView);
                    content.addSubview_positioned_relativeTo(
                        glass_view,
                        NSWindowOrderingMode::Below,
                        None,
                    );
                    if let Ok(mut map) = installed_map().lock() {
                        map.insert(label, glass_ptr as usize);
                    }
                    let _: () = msg_send![glass_ptr, release];
                    return GlassTier::NativeLiquid;
                }
            }

            // Tier 2: macOS 12-15 hardware NSVisualEffectView + optional single-layer continuous squircle mask.
            if let Some(mtm) = MainThreadMarker::new() {
                let effect =
                    NSVisualEffectView::initWithFrame(NSVisualEffectView::alloc(mtm), bounds);
                effect.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
                effect.setMaterial(if spec.corner_radius.is_some() {
                    NSVisualEffectMaterial::HUDWindow
                } else {
                    NSVisualEffectMaterial::Sidebar
                });
                effect.setState(NSVisualEffectState::Active);
                effect.setAutoresizingMask(
                    NSAutoresizingMaskOptions::ViewWidthSizable
                        | NSAutoresizingMaskOptions::ViewHeightSizable,
                );
                if let Some(radius) = spec.corner_radius {
                    let curve = objc2_foundation::NSString::from_str(
                        CStr::from_bytes_with_nul(b"continuous\0")
                            .unwrap()
                            .to_str()
                            .unwrap(),
                    );
                    content.setWantsLayer(true);
                    let content_layer: *mut AnyObject = msg_send![&*content, layer];
                    if !content_layer.is_null() {
                        let _: () = msg_send![content_layer, setCornerRadius: radius];
                        let _: () = msg_send![content_layer, setCornerCurve: &*curve];
                        let _: () = msg_send![content_layer, setMasksToBounds: true];
                    }
                }
                content.addSubview_positioned_relativeTo(
                    &effect,
                    NSWindowOrderingMode::Below,
                    None,
                );
                if let Ok(mut map) = installed_map().lock() {
                    map.insert(label, 0);
                }
                return GlassTier::NativeVibrancy;
            }
        }
        GlassTier::Css
    }

    /// Dynamically update the continuous corner radius of an already-mounted glass window.
    /// Must be called on the AppKit main thread.
    pub fn set_window_glass_radius(win: &WebviewWindow, radius: f64) {
        let glass_ptr = installed_map()
            .lock()
            .ok()
            .and_then(|m| m.get(win.label()).copied())
            .unwrap_or(0);
        unsafe {
            if let Ok(ns_ptr) = win.ns_window() {
                let ns_win = &*(ns_ptr as *const NSWindow);
                if glass_ptr != 0 {
                    // Tier 1 (NSGlassEffectView): never apply a second CALayer mask on contentView,
                    // which clips NSGlassEffectView's native anti-aliased edge and causes jagged corners.
                    if let Some(content) = ns_win.contentView() {
                        let bounds: NSRect = content.bounds();
                        let _: () = msg_send![glass_ptr as *mut AnyObject, setFrame: bounds];
                    }
                    let _: () = msg_send![glass_ptr as *mut AnyObject, setCornerRadius: radius];
                } else if let Some(content) = ns_win.contentView() {
                    // Tier 2 (NSVisualEffectView): update single-layer continuous mask on contentView.
                    let content_layer: *mut AnyObject = msg_send![&*content, layer];
                    if !content_layer.is_null() {
                        let _: () = msg_send![content_layer, setCornerRadius: radius];
                    }
                }
                ns_win.invalidateShadow();
            } else if glass_ptr != 0 {
                let _: () = msg_send![glass_ptr as *mut AnyObject, setCornerRadius: radius];
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use super::*;

    pub fn detect_tier() -> GlassTier {
        GlassTier::Css
    }

    pub fn apply_window_glass(_win: &WebviewWindow, _spec: GlassSpec) -> GlassTier {
        GlassTier::Css
    }

    pub fn set_window_glass_radius(_win: &WebviewWindow, _radius: f64) {}
}

pub fn apply_window_glass(win: &WebviewWindow, spec: GlassSpec) -> GlassTier {
    imp::apply_window_glass(win, spec)
}

pub fn set_window_glass_radius(win: &WebviewWindow, radius: f64) {
    imp::set_window_glass_radius(win, radius);
}

#[tauri::command]
pub fn get_glass_tier() -> GlassTier {
    imp::detect_tier()
}
