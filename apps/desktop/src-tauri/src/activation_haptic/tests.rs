//! Pure policy and source-contract tests for activation haptics.
//!
//! None of these tests invoke AppKit or physical haptics.

use super::{dispatch_trusted_activation_haptic, is_trusted_activation_haptic_window};

#[test]
fn only_focused_visible_settings_window_is_trusted() {
    assert!(is_trusted_activation_haptic_window("settings", true, true));
    for (label, focused, visible) in [
        ("main", true, true),
        ("about", true, true),
        ("unknown", true, true),
        ("", true, true),
        ("settings", false, true),
        ("settings", true, false),
        ("settings", false, false),
    ] {
        assert!(
            !is_trusted_activation_haptic_window(label, focused, visible),
            "untrusted window state must be rejected: {label} focused={focused} visible={visible}"
        );
    }
}

#[test]
fn dispatch_calls_performer_zero_times_unless_trusted() {
    let mut attempts = Vec::new();
    let rejected = dispatch_trusted_activation_haptic("main", true, true, || {
        attempts.push("main");
        true
    });
    assert!(!rejected);
    assert!(attempts.is_empty());

    let rejected = dispatch_trusted_activation_haptic("settings", false, true, || {
        attempts.push("unfocused");
        true
    });
    assert!(!rejected);
    assert!(attempts.is_empty());

    let requested = dispatch_trusted_activation_haptic("settings", true, true, || {
        attempts.push("trusted");
        true
    });
    assert!(requested);
    assert_eq!(attempts, vec!["trusted"]);
}

#[test]
fn module_and_public_bridge_stay_off_private_and_dictation_paths() {
    let module_source = include_str!("mod.rs");
    let public_header = include_str!("../haptics/macos_bridge/ink_haptic_public.h");
    let public_source = include_str!("../haptics/macos_bridge/ink_haptic_public.m");
    let executable_source = module_source
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");

    for forbidden in [
        "trigger_haptic_feedback",
        "MultitouchSupport",
        "MTActuator",
        "DictationStart",
        "dictationStart",
        "ink_haptic_perform",
        "dlopen",
        "dlsym",
    ] {
        assert!(
            !executable_source.contains(forbidden),
            "activation haptic module must not reference private/dictation symbol {forbidden}"
        );
    }
    assert!(!public_header.contains("MultitouchSupport"));
    assert!(!public_header.contains("MTActuator"));
    for forbidden in [
        "MultitouchSupport",
        "MTActuator",
        "dlopen",
        "dlsym",
        "IOKit",
        "trigger_haptic_feedback",
        "dictation",
    ] {
        assert!(
            !public_source
                .to_ascii_lowercase()
                .contains(&forbidden.to_ascii_lowercase()),
            "public AppKit bridge must stay free of {forbidden}"
        );
    }
    for required in [
        "NSHapticFeedbackManager",
        "NSHapticFeedbackPatternGeneric",
        "NSHapticFeedbackPerformanceTimeNow",
        "isMainThread",
        "ActuateDetents",
    ] {
        assert!(
            public_source.contains(required),
            "public AppKit bridge must use {required}"
        );
    }
    assert_eq!(
        public_source.matches("performFeedbackPattern:").count(),
        1,
        "public AppKit bridge must issue one generic request per call"
    );
}
