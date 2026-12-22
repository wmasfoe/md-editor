#import "ink_haptic_public.h"

#import <AppKit/AppKit.h>
#import <CoreFoundation/CoreFoundation.h>

bool ink_haptic_system_setting_allows(bool has_value, int64_t value) {
    return !has_value || value != 0;
}

static bool ink_haptic_copy_actuate_detents(CFStringRef domain, int64_t *out_value) {
    CFPropertyListRef value = CFPreferencesCopyAppValue(CFSTR("ActuateDetents"), domain);
    if (value == NULL) return false;

    bool found = false;
    CFTypeID type = CFGetTypeID(value);
    if (type == CFBooleanGetTypeID()) {
        *out_value = CFBooleanGetValue((CFBooleanRef)value) ? 1 : 0;
        found = true;
    } else if (type == CFNumberGetTypeID()) {
        int64_t parsed = 0;
        if (CFNumberGetValue((CFNumberRef)value, kCFNumberSInt64Type, &parsed)) {
            *out_value = parsed;
            found = true;
        }
    }
    CFRelease(value);
    return found;
}

bool ink_haptic_public_system_preference_allows(void) {
    bool saw_value = false;
    bool allows = true;
    int64_t value = 0;

    if (ink_haptic_copy_actuate_detents(CFSTR("com.apple.AppleMultitouchTrackpad"), &value)) {
        saw_value = true;
        allows = allows && ink_haptic_system_setting_allows(true, value);
    }
    if (ink_haptic_copy_actuate_detents(
            CFSTR("com.apple.driver.AppleBluetoothMultitouch.trackpad"), &value)) {
        saw_value = true;
        allows = allows && ink_haptic_system_setting_allows(true, value);
    }
    if (!saw_value) {
        return ink_haptic_system_setting_allows(false, 0);
    }
    return allows;
}

bool ink_haptic_public_generic_now(void) {
    if (![NSThread isMainThread]) return false;
    if (!ink_haptic_public_system_preference_allows()) return false;
    [[NSHapticFeedbackManager defaultPerformer]
        performFeedbackPattern:NSHapticFeedbackPatternGeneric
              performanceTime:NSHapticFeedbackPerformanceTimeNow];
    return true;
}
