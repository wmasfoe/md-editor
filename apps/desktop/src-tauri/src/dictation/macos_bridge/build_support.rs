//! Target selection and build plan for the macOS dictation ObjC bridge.
//!
//! Included by `build.rs` (and by the unit tests) so target selection and the
//! early-return path for non-macOS targets are directly executable without a
//! nested Cargo build. The actual `cc::Build` invocation stays in `build.rs`.
//!
//! Build scripts compile for the *host*, so `cfg!(target_os = "macos")` would
//! be wrong when cross-compiling. Cargo provides the target OS to build
//! scripts as `CARGO_CFG_TARGET_OS`; only macOS targets compile and link the
//! ObjC bridge. On every other target the plan is `None`, so the build script
//! returns before invoking `cc`.

use std::env;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MacosBridgeBuildPlan {
    pub(crate) bridge_dir: PathBuf,
    pub(crate) header: PathBuf,
    pub(crate) source: PathBuf,
    pub(crate) compile_flags: &'static [&'static str],
    pub(crate) library_name: &'static str,
    pub(crate) link_directives: &'static [&'static str],
    /// Swift backend compiled into a standalone macOS 26.0 dylib. The ObjC
    /// bridge loads it lazily via dlopen() only on macOS 26+, so the main
    /// executable keeps the 10.13 deployment target and never links Swift.
    pub(crate) swift_source: PathBuf,
    pub(crate) swift_library_name: &'static str,
    pub(crate) swift_install_name: &'static str,
    pub(crate) swift_targets: &'static [&'static str],
    pub(crate) swift_frameworks: &'static [&'static str],
}

pub(crate) fn target_os_is_macos(target_os: &str) -> bool {
    target_os == "macos"
}

/// Production/release builds and explicitly gated CI builds must fail loudly
/// when the macOS 26+ modern dictation module cannot be compiled. Dev/test
/// builds on an older SDK may skip it with a clear warning while preserving the
/// legacy SFSpeechRecognizer path and the runtime `backendUnavailable` status.
pub(crate) fn sdk_supports_modern_speech(sdk_major: u32) -> bool {
    sdk_major >= 26
}

pub(crate) fn swift_build_required(profile: &str, require_env: Option<&str>) -> bool {
    if profile.eq_ignore_ascii_case("release") {
        return true;
    }
    matches!(
        require_env,
        Some(value)
            if value.eq_ignore_ascii_case("1")
                || value.eq_ignore_ascii_case("true")
                || value.eq_ignore_ascii_case("yes")
    )
}

/// Publishes a completed build artifact without ever exposing a partial file to
/// readers. Writers use a unique temp file in the destination directory and an
/// atomic rename; concurrent builds can only expose complete old/new artifacts.
pub(crate) fn atomic_publish_file(source: &Path, destination: &Path) -> io::Result<()> {
    static PUBLISH_COUNTER: AtomicU64 = AtomicU64::new(0);
    let parent = destination
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "destination has no parent"))?;
    fs::create_dir_all(parent)?;
    let file_name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("artifact");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let unique = PUBLISH_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!(
        ".{file_name}.{}.{}.{}.tmp",
        std::process::id(),
        nanos,
        unique
    );
    let temp_path = parent.join(temp_name);
    let result = (|| -> io::Result<()> {
        fs::copy(source, &temp_path)?;
        fs::rename(&temp_path, destination)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result
}

/// Returns the bridge build plan only for an actual macOS target.
pub(crate) fn macos_bridge_build_plan(
    target_os: &str,
    manifest_dir: &Path,
) -> Option<MacosBridgeBuildPlan> {
    if !target_os_is_macos(target_os) {
        return None;
    }
    let bridge_dir = manifest_dir.join("src/dictation/macos_bridge");
    Some(MacosBridgeBuildPlan {
        header: bridge_dir.join("ink_dictation.h"),
        source: bridge_dir.join("ink_dictation.m"),
        swift_source: bridge_dir.join("ink_dictation_speech.swift"),
        bridge_dir,
        compile_flags: &["-fobjc-arc", "-fblocks", "-mmacosx-version-min=10.13"],
        library_name: "ink_dictation_bridge",
        swift_library_name: "libink_dictation_speech.dylib",
        swift_install_name: "@rpath/libink_dictation_speech.dylib",
        // Compile both Apple Silicon and Intel slices for a universal dylib.
        // Both targets use the macOS 26.0 SDK surface (never 27-only APIs).
        swift_targets: &["arm64-apple-macos26.0", "x86_64-apple-macos26.0"],
        swift_frameworks: &["Speech", "AVFoundation", "Foundation"],
        // Weak-link Speech (macOS 10.15+) so the app deployment target stays 10.13.
        link_directives: &[
            "cargo:rustc-link-lib=framework=Foundation",
            "cargo:rustc-link-lib=framework=AppKit",
            "cargo:rustc-link-lib=framework=AVFoundation",
            "cargo:rustc-link-arg=-weak_framework",
            "cargo:rustc-link-arg=Speech",
        ],
    })
}

/// Runs the selected bridge build plan. Returns `false` (early return, build
/// callback not invoked) for non-macOS targets. `build` performs the actual
/// compile (production passes `cc::Build`; tests pass a simulated step).
pub(crate) fn run_macos_bridge_build<F>(target_os: &str, manifest_dir: &Path, build: F) -> bool
where
    F: FnOnce(&MacosBridgeBuildPlan),
{
    let Some(plan) = macos_bridge_build_plan(target_os, manifest_dir) else {
        return false;
    };
    println!("cargo:rerun-if-changed={}", plan.header.display());
    println!("cargo:rerun-if-changed={}", plan.source.display());
    println!("cargo:rerun-if-changed={}", plan.swift_source.display());
    build(&plan);
    for directive in plan.link_directives {
        println!("{directive}");
    }
    true
}

/// Production entry point called by `build.rs`. `target_os` comes from Cargo's
/// `CARGO_CFG_TARGET_OS` (the actual target), never the host `cfg`.
/// This file is also included by unit tests to exercise the shared selection
/// logic directly; the unit-test build never calls this build-script wrapper.
#[allow(dead_code)]
pub(crate) fn run_macos_bridge_build_for_current_target<F>(build: F) -> bool
where
    F: FnOnce(&MacosBridgeBuildPlan),
{
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let manifest_dir = env::var("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    run_macos_bridge_build(&target_os, &manifest_dir, build)
}
