#import "ink_haptic.h"

#import <AppKit/AppKit.h>
#import <CoreFoundation/CoreFoundation.h>
#import <IOKit/IOKitLib.h>
#import <dispatch/dispatch.h>
#import <dlfcn.h>

#pragma mark - Pure rhythm table

static const INKHapticStep kDictationStartSteps[] = {
    {.actuation_id = 3,
     .fallback_ns_pattern = INK_HAPTIC_FALLBACK_ALIGNMENT,
     .delay_ms = 0},
    {.actuation_id = 6,
     .fallback_ns_pattern = INK_HAPTIC_FALLBACK_LEVEL_CHANGE,
     .delay_ms = 42},
};

static const INKHapticStep kDictationInterruptSteps[] = {
    {.actuation_id = 4,
     .fallback_ns_pattern = INK_HAPTIC_FALLBACK_GENERIC,
     .delay_ms = 0},
    {.actuation_id = 3,
     .fallback_ns_pattern = INK_HAPTIC_FALLBACK_GENERIC,
     .delay_ms = 68},
};

static const INKHapticStep kLevelChangeSteps[] = {
    {.actuation_id = 6,
     .fallback_ns_pattern = INK_HAPTIC_FALLBACK_LEVEL_CHANGE,
     .delay_ms = 0},
};

static const INKHapticStep kAlignmentSteps[] = {
    {.actuation_id = 4,
     .fallback_ns_pattern = INK_HAPTIC_FALLBACK_ALIGNMENT,
     .delay_ms = 0},
};

static const INKHapticStep kGenericSteps[] = {
    {.actuation_id = 3,
     .fallback_ns_pattern = INK_HAPTIC_FALLBACK_GENERIC,
     .delay_ms = 0},
};

static const INKHapticPlan kDictationStartPlan = {kDictationStartSteps, 2};
static const INKHapticPlan kDictationInterruptPlan = {kDictationInterruptSteps, 2};
static const INKHapticPlan kLevelChangePlan = {kLevelChangeSteps, 1};
static const INKHapticPlan kAlignmentPlan = {kAlignmentSteps, 1};
static const INKHapticPlan kGenericPlan = {kGenericSteps, 1};

const INKHapticPlan *ink_haptic_plan_for_pattern(INKHapticPattern pattern) {
    switch (pattern) {
        case INK_HAPTIC_PATTERN_DICTATION_START:
            return &kDictationStartPlan;
        case INK_HAPTIC_PATTERN_DICTATION_INTERRUPT:
            return &kDictationInterruptPlan;
        case INK_HAPTIC_PATTERN_LEVEL_CHANGE:
            return &kLevelChangePlan;
        case INK_HAPTIC_PATTERN_ALIGNMENT:
            return &kAlignmentPlan;
        case INK_HAPTIC_PATTERN_GENERIC:
        default:
            return &kGenericPlan;
    }
}

bool ink_haptic_system_setting_allows(bool has_value, int64_t value) {
    return !has_value || value != 0;
}

#pragma mark - System preference gate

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

static bool ink_haptic_system_preference_allows_actuation(void) {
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

#pragma mark - Runtime MultitouchSupport loading

typedef CFTypeRef (*InkMTActuatorCreateFromDeviceIDFn)(uint64_t);
typedef IOReturn (*InkMTActuatorOpenFn)(CFTypeRef);
typedef IOReturn (*InkMTActuatorActuateFn)(CFTypeRef, int32_t, uint32_t, float, float);
typedef IOReturn (*InkMTActuatorCloseFn)(CFTypeRef);
typedef CFArrayRef (*InkMTDeviceCreateListFn)(void);
typedef OSStatus (*InkMTDeviceGetDeviceIDFn)(CFTypeRef, uint64_t *);

typedef struct {
    void *framework_handle;
    InkMTActuatorCreateFromDeviceIDFn create_from_device_id;
    InkMTActuatorOpenFn actuator_open;
    InkMTActuatorActuateFn actuator_actuate;
    InkMTActuatorCloseFn actuator_close;
    InkMTDeviceCreateListFn device_create_list;
    InkMTDeviceGetDeviceIDFn device_get_device_id;
    bool core_available;
} InkHapticMultitouchApi;

static InkHapticMultitouchApi gMultitouchApi;
static dispatch_once_t gMultitouchOnce;

static void ink_haptic_load_multitouch_api(void) {
    dispatch_once(&gMultitouchOnce, ^{
        const char *paths[] = {
            "/System/Library/PrivateFrameworks/MultitouchSupport.framework/MultitouchSupport",
            "/System/Library/PrivateFrameworks/MultitouchSupport.framework/Versions/Current/"
            "MultitouchSupport",
        };
        for (size_t index = 0; index < sizeof(paths) / sizeof(paths[0]); index += 1) {
            void *handle = dlopen(paths[index], RTLD_LAZY | RTLD_LOCAL);
            if (handle != NULL) {
                gMultitouchApi.framework_handle = handle;
                break;
            }
        }
        if (gMultitouchApi.framework_handle == NULL) return;

        void *handle = gMultitouchApi.framework_handle;
#define INK_LOAD_MT_SYMBOL(field, symbol) *(void **)(&gMultitouchApi.field) = dlsym(handle, symbol)
        INK_LOAD_MT_SYMBOL(create_from_device_id, "MTActuatorCreateFromDeviceID");
        INK_LOAD_MT_SYMBOL(actuator_open, "MTActuatorOpen");
        INK_LOAD_MT_SYMBOL(actuator_actuate, "MTActuatorActuate");
        INK_LOAD_MT_SYMBOL(actuator_close, "MTActuatorClose");
        INK_LOAD_MT_SYMBOL(device_create_list, "MTDeviceCreateList");
        INK_LOAD_MT_SYMBOL(device_get_device_id, "MTDeviceGetDeviceID");
#undef INK_LOAD_MT_SYMBOL

        gMultitouchApi.core_available =
            gMultitouchApi.create_from_device_id != NULL && gMultitouchApi.actuator_open != NULL &&
            gMultitouchApi.actuator_actuate != NULL && gMultitouchApi.actuator_close != NULL;
    });
}

#pragma mark - Device discovery

typedef struct {
    uint64_t ids[32];
    size_t count;
} InkHapticDeviceIdList;

static void ink_haptic_add_device_id(InkHapticDeviceIdList *list, uint64_t device_id) {
    if (list->count >= sizeof(list->ids) / sizeof(list->ids[0])) return;
    for (size_t index = 0; index < list->count; index += 1) {
        if (list->ids[index] == device_id) return;
    }
    list->ids[list->count++] = device_id;
}

static void ink_haptic_discover_device_ids(InkHapticDeviceIdList *list) {
    list->count = 0;
    if (!gMultitouchApi.core_available) return;

    if (gMultitouchApi.device_create_list != NULL && gMultitouchApi.device_get_device_id != NULL) {
        CFArrayRef devices = gMultitouchApi.device_create_list();
        if (devices != NULL) {
            if (CFGetTypeID(devices) == CFArrayGetTypeID()) {
                CFIndex count = CFArrayGetCount(devices);
                for (CFIndex index = 0; index < count; index += 1) {
                    CFTypeRef device = CFArrayGetValueAtIndex(devices, index);
                    uint64_t device_id = 0;
                    if (device != NULL &&
                        gMultitouchApi.device_get_device_id(device, &device_id) == noErr) {
                        ink_haptic_add_device_id(list, device_id);
                    }
                }
            }
            CFRelease(devices);
        }
    }

    if (list->count > 0) return;

    CFMutableDictionaryRef matching = IOServiceMatching("AppleMultitouchDevice");
    if (matching == NULL) return;
    io_iterator_t iterator = MACH_PORT_NULL;
    kern_return_t result = IOServiceGetMatchingServices(MACH_PORT_NULL, matching, &iterator);
    if (result != KERN_SUCCESS || iterator == MACH_PORT_NULL) return;

    io_object_t service = 0;
    while ((service = IOIteratorNext(iterator)) != 0) {
        CFTypeRef id_ref = IORegistryEntryCreateCFProperty(
            service, CFSTR("Multitouch ID"), kCFAllocatorDefault, 0);
        if (id_ref != NULL) {
            uint64_t device_id = 0;
            bool parsed = false;
            CFTypeID type = CFGetTypeID(id_ref);
            if (type == CFNumberGetTypeID()) {
                parsed = CFNumberGetValue((CFNumberRef)id_ref, kCFNumberSInt64Type, &device_id);
            } else if (type == CFDataGetTypeID() &&
                       CFDataGetLength((CFDataRef)id_ref) == (CFIndex)sizeof(device_id)) {
                CFDataGetBytes(
                    (CFDataRef)id_ref,
                    CFRangeMake(0, (CFIndex)sizeof(device_id)),
                    (UInt8 *)&device_id);
                parsed = true;
            }
            if (parsed) {
                ink_haptic_add_device_id(list, device_id);
            }
            CFRelease(id_ref);
        }
        IOObjectRelease(service);
    }
    IOObjectRelease(iterator);
}

#pragma mark - AppKit fallback and actuator playback

static NSHapticFeedbackPattern ink_haptic_ns_pattern(int32_t fallback_pattern) {
    switch (fallback_pattern) {
        case INK_HAPTIC_FALLBACK_LEVEL_CHANGE:
            return NSHapticFeedbackPatternLevelChange;
        case INK_HAPTIC_FALLBACK_ALIGNMENT:
            return NSHapticFeedbackPatternAlignment;
        case INK_HAPTIC_FALLBACK_GENERIC:
        default:
            return NSHapticFeedbackPatternGeneric;
    }
}

/*
 * Schedules the AppKit fallback from `start_index` onward using the plan's
 * millisecond offsets. Timing is anchored to the failed step so a mid-sequence
 * failure keeps the remaining rhythm rather than delaying it again.
 */
static void ink_haptic_schedule_fallback_from(const INKHapticPlan *plan, uint32_t start_index) {
    if (plan == NULL || start_index >= plan->count) return;
    uint32_t base_delay = plan->steps[start_index].delay_ms;
    for (uint32_t index = start_index; index < plan->count; index += 1) {
        uint32_t delay_ms =
            plan->steps[index].delay_ms >= base_delay ? plan->steps[index].delay_ms - base_delay : 0;
        NSHapticFeedbackPattern ns_pattern =
            ink_haptic_ns_pattern(plan->steps[index].fallback_ns_pattern);
        dispatch_after(
            dispatch_time(DISPATCH_TIME_NOW, (int64_t)delay_ms * (int64_t)NSEC_PER_MSEC),
            dispatch_get_main_queue(), ^{
                [[NSHapticFeedbackManager defaultPerformer]
                    performFeedbackPattern:ns_pattern
                          performanceTime:NSHapticFeedbackPerformanceTimeNow];
            });
    }
}

static dispatch_queue_t ink_haptic_serial_queue(void) {
    static dispatch_queue_t queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        dispatch_queue_attr_t attributes = dispatch_queue_attr_make_with_qos_class(
            DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0);
        queue = dispatch_queue_create("dev.md-editor.haptics.actuator", attributes);
    });
    return queue;
}

@interface InkHapticActuatorSequence : NSObject {
    CFTypeRef _actuator;
    const INKHapticPlan *_plan;
    BOOL _failed;
}
- (instancetype)initWithActuator:(CFTypeRef)actuator plan:(const INKHapticPlan *)plan;
- (void)runStepAtIndex:(uint32_t)index actuationId:(int32_t)actuationId;
- (void)closeActuator;
@end

@implementation InkHapticActuatorSequence

- (instancetype)initWithActuator:(CFTypeRef)actuator plan:(const INKHapticPlan *)plan {
    self = [super init];
    if (self != nil) {
        _actuator = actuator;
        _plan = plan;
        _failed = NO;
    }
    return self;
}

- (void)closeActuator {
    if (_actuator == NULL) return;
    if (gMultitouchApi.actuator_close != NULL) {
        gMultitouchApi.actuator_close(_actuator);
    }
    CFRelease(_actuator);
    _actuator = NULL;
}

- (void)runStepAtIndex:(uint32_t)index actuationId:(int32_t)actuationId {
    if (_failed) {
        if (index + 1 >= _plan->count) {
            [self closeActuator];
        }
        return;
    }
    IOReturn status = kIOReturnError;
    if (_actuator != NULL && gMultitouchApi.actuator_actuate != NULL) {
        status = gMultitouchApi.actuator_actuate(_actuator, actuationId, 0, 0.0f, 0.0f);
    }
    if (status != kIOReturnSuccess) {
        _failed = YES;
        [self closeActuator];
        ink_haptic_schedule_fallback_from(_plan, index);
        return;
    }
    if (index + 1 >= _plan->count) {
        [self closeActuator];
    }
}

- (void)dealloc {
    [self closeActuator];
}

@end

static CFTypeRef ink_haptic_open_actuator(void) {
    InkHapticDeviceIdList devices;
    ink_haptic_discover_device_ids(&devices);
    for (size_t index = 0; index < devices.count; index += 1) {
        CFTypeRef actuator = gMultitouchApi.create_from_device_id(devices.ids[index]);
        if (actuator == NULL) continue;
        if (gMultitouchApi.actuator_open(actuator) == kIOReturnSuccess) {
            return actuator;
        }
        CFRelease(actuator);
    }
    return NULL;
}

static void ink_haptic_run_actuator_sequence(CFTypeRef actuator, const INKHapticPlan *plan) {
    InkHapticActuatorSequence *sequence =
        [[InkHapticActuatorSequence alloc] initWithActuator:actuator plan:plan];
    dispatch_queue_t queue = ink_haptic_serial_queue();
    for (uint32_t index = 0; index < plan->count; index += 1) {
        uint32_t delay_ms = plan->steps[index].delay_ms;
        int32_t actuation_id = plan->steps[index].actuation_id;
        dispatch_after(
            dispatch_time(DISPATCH_TIME_NOW, (int64_t)delay_ms * (int64_t)NSEC_PER_MSEC), queue, ^{
                [sequence runStepAtIndex:index actuationId:actuation_id];
            });
    }
}

void ink_haptic_perform(INKHapticPattern pattern) {
    if (!ink_haptic_system_preference_allows_actuation()) return;
    const INKHapticPlan *plan = ink_haptic_plan_for_pattern(pattern);
    dispatch_async(ink_haptic_serial_queue(), ^{
        ink_haptic_load_multitouch_api();
        if (!gMultitouchApi.core_available) {
            ink_haptic_schedule_fallback_from(plan, 0);
            return;
        }
        CFTypeRef actuator = ink_haptic_open_actuator();
        if (actuator == NULL) {
            ink_haptic_schedule_fallback_from(plan, 0);
            return;
        }
        ink_haptic_run_actuator_sequence(actuator, plan);
    });
}
