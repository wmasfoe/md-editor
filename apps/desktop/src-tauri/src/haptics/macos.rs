//! macOS backend: forwards the pattern to the AppKit haptic bridge.

use std::os::raw::c_int;

use super::HapticPattern;

extern "C" {
    fn ink_haptic_perform(pattern: c_int);
}

pub(crate) fn perform(pattern: HapticPattern) -> Result<(), String> {
    // AppKit dispatches the actual performer call to the main queue when this
    // runs off the main thread; the FFI call itself is cheap and non-blocking.
    unsafe {
        ink_haptic_perform(pattern.native_code());
    }
    Ok(())
}
