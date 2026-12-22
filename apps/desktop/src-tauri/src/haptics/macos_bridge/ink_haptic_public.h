#ifndef INK_HAPTIC_PUBLIC_H
#define INK_HAPTIC_PUBLIC_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Pure policy for the macOS "trackpad haptics" preference (`ActuateDetents`).
 * Missing key (macOS default is enabled) allows actuation; an explicit zero
 * disables it; any non-zero value allows it.
 */
bool ink_haptic_system_setting_allows(bool has_value, int64_t value);

/*
 * Shared AppKit-only preference gate. Reads the same public user defaults
 * domains as the existing public fallback without touching private frameworks.
 */
bool ink_haptic_public_system_preference_allows(void);

/*
 * Requests exactly one public AppKit `NSHapticFeedbackPatternGeneric` with
 * `NSHapticFeedbackPerformanceTimeNow`. Must be called on the main thread;
 * returns false off-main-thread or when the system haptics preference is off.
 *
 * This entry point deliberately knows nothing about intensity, patterns,
 * repeat loops or private frameworks.
 */
bool ink_haptic_public_generic_now(void);

#ifdef __cplusplus
}
#endif

#endif /* INK_HAPTIC_PUBLIC_H */
