//! Target selection and build plan for the macOS haptics ObjC bridge.
//!
//! Mirrors the dictation bridge pattern: build scripts compile for the *host*,
//! so target selection reads `CARGO_CFG_TARGET_OS` through the shared helper
//! instead of `cfg!(target_os = "macos")`. Only macOS targets compile the
//! Objective-C source and get the explicit public framework link directives;
//! every other target receives `None` and uses the Rust stub. Private
//! MultitouchSupport symbols are resolved only at runtime through `dlopen` in
//! the Objective-C bridge and are never linked here.

use std::env;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MacosHapticsBuildPlan {
    pub(crate) bridge_dir: PathBuf,
    pub(crate) header: PathBuf,
    pub(crate) source: PathBuf,
    /// macOS-only pure public AppKit activation haptic bridge (no private symbols).
    pub(crate) public_header: PathBuf,
    pub(crate) public_source: PathBuf,
    pub(crate) compile_flags: &'static [&'static str],
    pub(crate) library_name: &'static str,
    pub(crate) link_directives: &'static [&'static str],
}

pub(crate) fn target_os_is_macos(target_os: &str) -> bool {
    target_os == "macos"
}

/// Returns the bridge build plan only for an actual macOS target.
pub(crate) fn macos_haptics_build_plan(
    target_os: &str,
    manifest_dir: &Path,
) -> Option<MacosHapticsBuildPlan> {
    if !target_os_is_macos(target_os) {
        return None;
    }
    let bridge_dir = manifest_dir.join("src/haptics/macos_bridge");
    Some(MacosHapticsBuildPlan {
        header: bridge_dir.join("ink_haptic.h"),
        source: bridge_dir.join("ink_haptic.m"),
        public_header: bridge_dir.join("ink_haptic_public.h"),
        public_source: bridge_dir.join("ink_haptic_public.m"),
        bridge_dir,
        compile_flags: &["-fobjc-arc", "-fblocks", "-mmacosx-version-min=10.13"],
        library_name: "ink_haptics_bridge",
        link_directives: &[
            "cargo:rustc-link-lib=framework=AppKit",
            "cargo:rustc-link-lib=framework=Foundation",
            "cargo:rustc-link-lib=framework=IOKit",
        ],
    })
}

/// Runs the selected bridge build plan. Returns `false` (early return, build
/// callback not invoked) for non-macOS targets.
pub(crate) fn run_macos_haptics_build<F>(target_os: &str, manifest_dir: &Path, build: F) -> bool
where
    F: FnOnce(&MacosHapticsBuildPlan),
{
    let Some(plan) = macos_haptics_build_plan(target_os, manifest_dir) else {
        return false;
    };
    println!("cargo:rerun-if-changed={}", plan.header.display());
    println!("cargo:rerun-if-changed={}", plan.source.display());
    println!("cargo:rerun-if-changed={}", plan.public_header.display());
    println!("cargo:rerun-if-changed={}", plan.public_source.display());
    build(&plan);
    for directive in plan.link_directives {
        println!("{directive}");
    }
    true
}

/// Production entry point called by `build.rs`. `target_os` comes from Cargo's
/// `CARGO_CFG_TARGET_OS` (the actual target), never the host `cfg`.
#[allow(dead_code)]
pub(crate) fn run_macos_haptics_build_for_current_target<F>(build: F) -> bool
where
    F: FnOnce(&MacosHapticsBuildPlan),
{
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let manifest_dir = env::var("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    run_macos_haptics_build(&target_os, &manifest_dir, build)
}
