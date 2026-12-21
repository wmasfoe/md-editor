//! Cross-platform trackpad haptic feedback primitive.
//!
//! macOS prefers the private MultitouchSupport `MTActuator` API loaded at
//! runtime via `dlopen` for two-stage dictation rhythms, then transparently
//! falls back to AppKit's `NSHapticFeedbackManager` when that framework, a
//! device handle, or an actuation call is unavailable. Both paths honour the
//! macOS trackpad haptics preference. Other targets compile the safe no-op
//! stub.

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
    DictationStart,
    DictationInterrupt,
}

impl HapticPattern {
    /// Maps to the C enum consumed by the Objective-C bridge.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) const fn native_code(self) -> i32 {
        match self {
            HapticPattern::LevelChange => 0,
            HapticPattern::Generic => 1,
            HapticPattern::Alignment => 2,
            HapticPattern::DictationStart => 3,
            HapticPattern::DictationInterrupt => 4,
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
