#ifndef INK_HAPTIC_H
#define INK_HAPTIC_H

#ifdef __cplusplus
extern "C" {
#endif

/* Pattern codes shared with `HapticPattern::native_code` in Rust. */
typedef enum {
    INK_HAPTIC_PATTERN_LEVEL_CHANGE = 0,
    INK_HAPTIC_PATTERN_GENERIC = 1,
    INK_HAPTIC_PATTERN_ALIGNMENT = 2,
} INKHapticPattern;

/*
 * Performs one trackpad haptic pattern via NSHapticFeedbackManager.
 *
 * Safe to call from any thread: off-main callers are hopped to the main queue
 * with dispatch_async. AppKit silently ignores the request when the machine has
 * no Force Touch trackpad, an external mouse is active, or system haptics are
 * disabled; no permission is required and no error is reported.
 */
void ink_haptic_perform(INKHapticPattern pattern);

#ifdef __cplusplus
}
#endif

#endif /* INK_HAPTIC_H */
