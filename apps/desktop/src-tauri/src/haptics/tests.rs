//! Unit tests for the haptic feedback primitive.
//!
//! None of these tests touch physical hardware: serialization, native-code
//! mapping, the rhythm plan table and the system preference policy are pure,
//! and the build-plan assertions only inspect static link directives and
//! bridge source contracts.

#[path = "macos_bridge/build_support.rs"]
mod build_support;

use std::path::Path;

use super::{dispatch, HapticPattern};

#[cfg(target_os = "macos")]
mod ffi {
    use std::os::raw::c_int;

    pub(crate) const LEVEL_CHANGE: c_int = 0;
    pub(crate) const GENERIC: c_int = 1;
    pub(crate) const ALIGNMENT: c_int = 2;
    pub(crate) const DICTATION_START: c_int = 3;
    pub(crate) const DICTATION_INTERRUPT: c_int = 4;

    pub(crate) const FALLBACK_GENERIC: i32 = 0;
    pub(crate) const FALLBACK_ALIGNMENT: i32 = 1;
    pub(crate) const FALLBACK_LEVEL_CHANGE: i32 = 2;

    #[repr(C)]
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) struct InkHapticStep {
        pub(crate) actuation_id: i32,
        pub(crate) fallback_ns_pattern: i32,
        pub(crate) delay_ms: u32,
    }

    #[repr(C)]
    pub(crate) struct InkHapticPlan {
        pub(crate) steps: *const InkHapticStep,
        pub(crate) count: u32,
    }

    extern "C" {
        pub(crate) fn ink_haptic_plan_for_pattern(pattern: c_int) -> *const InkHapticPlan;
        pub(crate) fn ink_haptic_system_setting_allows(has_value: bool, value: i64) -> bool;
    }

    pub(crate) fn plan(pattern: c_int) -> Vec<InkHapticStep> {
        unsafe {
            let plan = ink_haptic_plan_for_pattern(pattern);
            assert!(!plan.is_null(), "pattern {pattern} must resolve to a plan");
            let plan = &*plan;
            assert!(
                !plan.steps.is_null(),
                "plan for {pattern} must expose steps"
            );
            std::slice::from_raw_parts(plan.steps, plan.count as usize).to_vec()
        }
    }
}

#[test]
fn haptic_pattern_round_trips_through_camel_case_json() {
    for (pattern, wire) in [
        (HapticPattern::LevelChange, "\"levelChange\""),
        (HapticPattern::Generic, "\"generic\""),
        (HapticPattern::Alignment, "\"alignment\""),
        (HapticPattern::DictationStart, "\"dictationStart\""),
        (HapticPattern::DictationInterrupt, "\"dictationInterrupt\""),
    ] {
        let serialized = serde_json::to_string(&pattern).expect("haptic pattern must serialize");
        assert_eq!(serialized, wire);
        let parsed: HapticPattern =
            serde_json::from_str(wire).expect("haptic pattern must deserialize");
        assert_eq!(parsed, pattern);
    }
}

#[test]
fn haptic_pattern_rejects_invalid_wire_values() {
    for invalid in [
        "\"bogus\"",
        "\"LevelChange\"",
        "\"level_change\"",
        "\"dictation_start\"",
        "\"DictationStart\"",
        "0",
        "null",
        "{}",
    ] {
        assert!(
            serde_json::from_str::<HapticPattern>(invalid).is_err(),
            "invalid haptic pattern must be rejected: {invalid}"
        );
    }
}

#[test]
fn haptic_patterns_map_to_distinct_native_codes() {
    assert_eq!(HapticPattern::LevelChange.native_code(), 0);
    assert_eq!(HapticPattern::Generic.native_code(), 1);
    assert_eq!(HapticPattern::Alignment.native_code(), 2);
    assert_eq!(HapticPattern::DictationStart.native_code(), 3);
    assert_eq!(HapticPattern::DictationInterrupt.native_code(), 4);
}

#[test]
fn dispatch_forwards_exactly_one_pattern_without_touching_hardware() {
    let mut seen: Vec<HapticPattern> = Vec::new();
    let result = dispatch(HapticPattern::DictationStart, |pattern| {
        seen.push(pattern);
        Ok(())
    });
    assert_eq!(result, Ok(()));
    assert_eq!(seen, vec![HapticPattern::DictationStart]);

    let error = dispatch(HapticPattern::DictationInterrupt, |_| {
        Err("failed".to_string())
    });
    assert_eq!(error, Err("failed".to_string()));
}

#[test]
fn macos_bridge_plan_links_public_frameworks_explicitly() {
    let plan = build_support::macos_haptics_build_plan("macos", Path::new("/tmp/inkpoint"))
        .expect("macOS target must produce a haptics bridge plan");
    assert!(plan
        .header
        .ends_with("src/haptics/macos_bridge/ink_haptic.h"));
    assert!(plan
        .source
        .ends_with("src/haptics/macos_bridge/ink_haptic.m"));
    assert!(plan
        .public_header
        .ends_with("src/haptics/macos_bridge/ink_haptic_public.h"));
    assert!(plan
        .public_source
        .ends_with("src/haptics/macos_bridge/ink_haptic_public.m"));
    for framework in ["AppKit", "Foundation", "IOKit"] {
        let directive = format!("cargo:rustc-link-lib=framework={framework}");
        assert!(
            plan.link_directives.contains(&directive.as_str()),
            "haptics bridge must explicitly link {framework}"
        );
    }
    assert!(
        !plan
            .link_directives
            .iter()
            .any(|directive| directive.to_ascii_lowercase().contains("multitouchsupport")),
        "private MultitouchSupport must never be statically linked"
    );
    assert!(plan.compile_flags.contains(&"-fobjc-arc"));
    assert!(plan.compile_flags.contains(&"-mmacosx-version-min=10.13"));

    // Non-macOS targets never compile the ObjC bridge; they use the Rust stub.
    assert!(build_support::macos_haptics_build_plan("linux", Path::new("/tmp/inkpoint")).is_none());
    assert!(
        build_support::macos_haptics_build_plan("windows", Path::new("/tmp/inkpoint")).is_none()
    );
    assert!(!build_support::run_macos_haptics_build(
        "linux",
        Path::new("/tmp/inkpoint"),
        |_| panic!("non-macOS targets must not run the bridge build callback"),
    ));
}

#[test]
fn macos_bridge_source_loads_private_framework_at_runtime_and_keeps_appkit_fallback() {
    let build_support_source = include_str!("macos_bridge/build_support.rs");
    assert!(
        !build_support_source
            .to_ascii_lowercase()
            .contains("rustc-link-lib=framework=multitouchsupport"),
        "build plan source must not statically link MultitouchSupport"
    );

    let bridge_source = include_str!("macos_bridge/ink_haptic.m");
    for symbol in [
        "dlopen",
        "dlsym",
        "MTActuatorCreateFromDeviceID",
        "MTActuatorOpen",
        "MTActuatorActuate",
        "MTActuatorClose",
        "NSHapticFeedbackManager",
        "NSHapticFeedbackPerformanceTimeNow",
    ] {
        assert!(
            bridge_source.contains(symbol),
            "haptics bridge must reference {symbol}"
        );
    }

    let header_source = include_str!("macos_bridge/ink_haptic.h");
    assert!(header_source.contains("ink_haptic_plan_for_pattern"));
    assert!(header_source.contains("ink_haptic_system_setting_allows"));
}

#[cfg(target_os = "macos")]
#[test]
fn macos_bridge_exposes_exact_rhythm_plans() {
    use ffi::{
        plan, InkHapticStep, ALIGNMENT, DICTATION_INTERRUPT, DICTATION_START, FALLBACK_ALIGNMENT,
        FALLBACK_GENERIC, FALLBACK_LEVEL_CHANGE, GENERIC, LEVEL_CHANGE,
    };

    assert_eq!(
        plan(DICTATION_START),
        vec![
            InkHapticStep {
                actuation_id: 3,
                fallback_ns_pattern: FALLBACK_ALIGNMENT,
                delay_ms: 0,
            },
            InkHapticStep {
                actuation_id: 6,
                fallback_ns_pattern: FALLBACK_LEVEL_CHANGE,
                delay_ms: 42,
            },
        ]
    );
    assert_eq!(
        plan(DICTATION_INTERRUPT),
        vec![
            InkHapticStep {
                actuation_id: 4,
                fallback_ns_pattern: FALLBACK_GENERIC,
                delay_ms: 0,
            },
            InkHapticStep {
                actuation_id: 3,
                fallback_ns_pattern: FALLBACK_GENERIC,
                delay_ms: 68,
            },
        ]
    );
    assert_eq!(
        plan(LEVEL_CHANGE),
        vec![InkHapticStep {
            actuation_id: 6,
            fallback_ns_pattern: FALLBACK_LEVEL_CHANGE,
            delay_ms: 0,
        }]
    );
    assert_eq!(
        plan(ALIGNMENT),
        vec![InkHapticStep {
            actuation_id: 4,
            fallback_ns_pattern: FALLBACK_ALIGNMENT,
            delay_ms: 0,
        }]
    );
    assert_eq!(
        plan(GENERIC),
        vec![InkHapticStep {
            actuation_id: 3,
            fallback_ns_pattern: FALLBACK_GENERIC,
            delay_ms: 0,
        }]
    );
}

#[cfg(target_os = "macos")]
#[test]
fn macos_bridge_system_setting_policy_allows_missing_and_nonzero_but_denies_zero() {
    unsafe {
        assert!(ffi::ink_haptic_system_setting_allows(false, 0));
        assert!(ffi::ink_haptic_system_setting_allows(false, 1));
        assert!(!ffi::ink_haptic_system_setting_allows(true, 0));
        assert!(ffi::ink_haptic_system_setting_allows(true, 1));
        assert!(ffi::ink_haptic_system_setting_allows(true, -1));
    }
}
