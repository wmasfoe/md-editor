//! Unit tests for the haptic feedback primitive.
//!
//! None of these tests touch physical hardware: serialization, native-code
//! mapping and command dispatch are pure, and the build-plan assertions only
//! inspect static link directives.

#[path = "macos_bridge/build_support.rs"]
mod build_support;

use std::path::Path;

use super::{dispatch, HapticPattern};

#[test]
fn haptic_pattern_round_trips_through_camel_case_json() {
    for (pattern, wire) in [
        (HapticPattern::LevelChange, "\"levelChange\""),
        (HapticPattern::Generic, "\"generic\""),
        (HapticPattern::Alignment, "\"alignment\""),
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
}

#[test]
fn dispatch_forwards_exactly_one_pattern_without_touching_hardware() {
    let mut seen: Vec<HapticPattern> = Vec::new();
    let result = dispatch(HapticPattern::Alignment, |pattern| {
        seen.push(pattern);
        Ok(())
    });
    assert_eq!(result, Ok(()));
    assert_eq!(seen, vec![HapticPattern::Alignment]);

    let error = dispatch(HapticPattern::Generic, |_| Err("failed".to_string()));
    assert_eq!(error, Err("failed".to_string()));
}

#[test]
fn macos_bridge_plan_links_appkit_explicitly() {
    let plan = build_support::macos_haptics_build_plan("macos", Path::new("/tmp/inkpoint"))
        .expect("macOS target must produce a haptics bridge plan");
    assert!(plan
        .header
        .ends_with("src/haptics/macos_bridge/ink_haptic.h"));
    assert!(plan
        .source
        .ends_with("src/haptics/macos_bridge/ink_haptic.m"));
    assert!(
        plan.link_directives
            .contains(&"cargo:rustc-link-lib=framework=AppKit"),
        "haptics bridge must explicitly link AppKit"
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
