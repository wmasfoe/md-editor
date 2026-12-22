//! Non-macOS stub: haptic feedback is a safe no-op.

use super::HapticPattern;

pub(crate) fn perform(_pattern: HapticPattern) -> Result<(), String> {
    Ok(())
}
