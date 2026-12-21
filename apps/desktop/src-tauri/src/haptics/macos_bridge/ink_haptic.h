#ifndef INK_HAPTIC_H
#define INK_HAPTIC_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Pattern codes shared with `HapticPattern::native_code` in Rust. */
typedef enum {
    INK_HAPTIC_PATTERN_LEVEL_CHANGE = 0,
    INK_HAPTIC_PATTERN_GENERIC = 1,
    INK_HAPTIC_PATTERN_ALIGNMENT = 2,
    INK_HAPTIC_PATTERN_DICTATION_START = 3,
    INK_HAPTIC_PATTERN_DICTATION_INTERRUPT = 4,
} INKHapticPattern;

/*
 * Fallback AppKit patterns mirror `NSHapticFeedbackPattern` values so the
 * rhythm table stays a plain C contract and the Objective-C implementation only
 * translates at the AppKit boundary.
 */
typedef enum {
    INK_HAPTIC_FALLBACK_GENERIC = 0,
    INK_HAPTIC_FALLBACK_ALIGNMENT = 1,
    INK_HAPTIC_FALLBACK_LEVEL_CHANGE = 2,
} INKHapticFallbackPattern;

typedef struct {
    int32_t actuation_id;
    int32_t fallback_ns_pattern;
    uint32_t delay_ms;
} INKHapticStep;

typedef struct {
    const INKHapticStep *steps;
    uint32_t count;
} INKHapticPlan;

/*
 * Returns the immutable rhythm plan for a pattern. The returned storage is
 * static and must not be freed. Unknown pattern values resolve to the generic
 * single-step plan so callers never receive NULL.
 */
const INKHapticPlan *ink_haptic_plan_for_pattern(INKHapticPattern pattern);

/*
 * Pure policy for the macOS "trackpad haptics" preference (`ActuateDetents`).
 * Missing key (macOS default is enabled) allows actuation; an explicit zero
 * disables it; any non-zero value allows it.
 */
bool ink_haptic_system_setting_allows(bool has_value, int64_t value);

/*
 * Performs one trackpad haptic pattern.
 *
 * Safe to call from any thread. On macOS the implementation prefers the
 * private MultitouchSupport `MTActuator` API loaded at runtime via dlopen for
 * finer two-stage rhythms, and transparently falls back to AppKit's
 * NSHapticFeedbackManager when the private framework, a device handle, or an
 * actuation call is unavailable. It silently skips when the user turned off
 * macOS trackpad haptics.
 */
void ink_haptic_perform(INKHapticPattern pattern);

#ifdef __cplusplus
}
#endif

#endif /* INK_HAPTIC_H */
