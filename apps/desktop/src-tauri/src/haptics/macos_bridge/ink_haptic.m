#import "ink_haptic.h"

#import <AppKit/AppKit.h>
#import <dispatch/dispatch.h>

static NSHapticFeedbackPattern ink_ns_pattern(INKHapticPattern pattern) {
    switch (pattern) {
        case INK_HAPTIC_PATTERN_LEVEL_CHANGE:
            return NSHapticFeedbackPatternLevelChange;
        case INK_HAPTIC_PATTERN_ALIGNMENT:
            return NSHapticFeedbackPatternAlignment;
        case INK_HAPTIC_PATTERN_GENERIC:
        default:
            return NSHapticFeedbackPatternGeneric;
    }
}

static void ink_haptic_perform_on_main(INKHapticPattern pattern) {
    [[NSHapticFeedbackManager defaultPerformer]
        performFeedbackPattern:ink_ns_pattern(pattern)
               performanceTime:NSHapticFeedbackPerformanceTimeNow];
}

void ink_haptic_perform(INKHapticPattern pattern) {
    if ([NSThread isMainThread]) {
        ink_haptic_perform_on_main(pattern);
        return;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        ink_haptic_perform_on_main(pattern);
    });
}
