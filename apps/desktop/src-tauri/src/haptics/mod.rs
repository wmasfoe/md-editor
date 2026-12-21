//! Cross-platform trackpad haptic feedback primitive.
//!
//! macOS uses AppKit's `NSHapticFeedbackManager` through a tiny Objective-C
//! bridge; other targets compile the safe no-op stub. AppKit silently ignores
//! haptics when no Force Touch trackpad is attached, when an external mouse is
//! in use, or when the system haptic preference is off, so no permission check
//! or capability probe is needed.

use serde::{Deserialize, Serialize};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(not(target_os = "macos"))]
mod stub;
#[cfg(test)]
mod tests;

/// Feedback patterns exposed to the renderer. Keep the camelCase wire names in
/// sync with `trigger_haptic_feedback`'s frontend callers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum HapticPattern {
    LevelChange,
    Generic,
    Alignment,
}

impl HapticPattern {
    /// Maps to the C enum consumed by the Objective-C bridge.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) const fn native_code(self) -> i32 {
        match self {
            HapticPattern::LevelChange => 0,
            HapticPattern::Generic => 1,
            HapticPattern::Alignment => 2,
        }
    }
}

#[cfg(target_os = "macos")]
use macos::perform;
#[cfg(not(target_os = "macos"))]
use stub::perform;

/// Single dispatch seam so unit tests can validate command routing without
/// touching physical hardware.
fn dispatch<F>(pattern: HapticPattern, perform_feedback: F) -> Result<(), String>
where
    F: FnOnce(HapticPattern) -> Result<(), String>,
{
    perform_feedback(pattern)
}

#[tauri::command]
pub(crate) fn trigger_haptic_feedback(pattern: HapticPattern) -> Result<(), String> {
    dispatch(pattern, perform)
}
