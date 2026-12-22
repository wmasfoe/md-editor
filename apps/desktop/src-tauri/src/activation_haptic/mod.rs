//! Narrow macOS-only public AppKit haptic channel for the AI activation action.
//!
//! Security boundary:
//! - the Tauri command accepts no pattern/intensity/count arguments;
//! - only the trusted settings window label, while focused and visible, can
//!   reach the AppKit call;
//! - the ObjC bridge only calls `NSHapticFeedbackManager` `Generic` / `Now`
//!   on the main thread after the public system preference gate; it never
//!   links or dlopens `MultitouchSupport` and never calls the dictation
//!   `trigger_haptic_feedback` command.

use crate::settings_window::SETTINGS_WINDOW_LABEL;

#[cfg(target_os = "macos")]
mod platform {
    extern "C" {
        fn ink_haptic_public_generic_now() -> bool;
    }

    pub(crate) fn perform_generic_now() -> bool {
        // SAFETY: the ObjC bridge checks `[NSThread isMainThread]` and only
        // performs a public AppKit `NSHapticFeedbackManager` request.
        unsafe { ink_haptic_public_generic_now() }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    pub(crate) fn perform_generic_now() -> bool {
        false
    }
}

/// Pure trust policy: only the focused, visible app settings window qualifies.
pub(crate) fn is_trusted_activation_haptic_window(
    label: &str,
    focused: bool,
    visible: bool,
) -> bool {
    label == SETTINGS_WINDOW_LABEL && focused && visible
}

/// Runs `perform` at most once only for a trusted window state.
///
/// Kept pure so unit tests can prove the window/focus gate without touching
/// AppKit or physical hardware.
pub(crate) fn dispatch_trusted_activation_haptic<F>(
    label: &str,
    focused: bool,
    visible: bool,
    perform: F,
) -> bool
where
    F: FnOnce() -> bool,
{
    if !is_trusted_activation_haptic_window(label, focused, visible) {
        return false;
    }
    perform()
}

#[tauri::command]
pub(crate) fn trigger_ai_activation_haptic(window: tauri::WebviewWindow) -> Result<(), String> {
    if !is_trusted_activation_haptic_window(
        window.label(),
        window.is_focused().unwrap_or(false),
        window.is_visible().unwrap_or(false),
    ) {
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let window_for_main_thread = window.clone();
        window
            .run_on_main_thread(move || {
                let _ = dispatch_trusted_activation_haptic(
                    window_for_main_thread.label(),
                    window_for_main_thread.is_focused().unwrap_or(false),
                    window_for_main_thread.is_visible().unwrap_or(false),
                    platform::perform_generic_now,
                );
            })
            .map_err(|error| error.to_string())?;
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
    }

    Ok(())
}

#[cfg(test)]
mod tests;
