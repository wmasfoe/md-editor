//! Target selection and compilation for the macOS dictation ObjC bridge.
//!
//! Included by `build.rs` as a module. Kept in its own file so the executable
//! build-script regression can include the exact same code in an isolated
//! throwaway fixture.
//!
//! Build scripts compile for the *host*, so `cfg!(target_os = "macos")` would
//! be wrong when cross-compiling. Cargo provides the target OS to build
//! scripts as `CARGO_CFG_TARGET_OS`; only macOS targets compile and link the
//! ObjC bridge. On every other target this module still compiles (and
//! therefore resolves `cc::Build`), but never invokes it.

use std::env;
use std::path::{Path, PathBuf};

pub(crate) fn target_os_is_macos(target_os: &str) -> bool {
    target_os == "macos"
}

/// Compiles and emits link directives for the ObjC bridge only when the actual
/// Cargo target OS is macOS.
pub(crate) fn compile_macos_dictation_bridge_for_target(target_os: &str, manifest_dir: &Path) {
    if !target_os_is_macos(target_os) {
        return;
    }
    let bridge_dir = manifest_dir.join("src/dictation/macos_bridge");
    let header = bridge_dir.join("ink_dictation.h");
    let source = bridge_dir.join("ink_dictation.m");
    println!("cargo:rerun-if-changed={}", header.display());
    println!("cargo:rerun-if-changed={}", source.display());

    cc::Build::new()
        .include(&bridge_dir)
        .file(&source)
        .flag("-fobjc-arc")
        .flag("-fblocks")
        .flag("-mmacosx-version-min=10.13")
        .compile("ink_dictation_bridge");

    // Weak-link Speech (macOS 10.15+) so the app deployment target stays 10.13.
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=framework=AVFoundation");
    println!("cargo:rustc-link-arg=-weak_framework");
    println!("cargo:rustc-link-arg=Speech");
}

/// Production entry point called by `build.rs`.
pub(crate) fn compile_macos_dictation_bridge() {
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let manifest_dir = env::var("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    compile_macos_dictation_bridge_for_target(&target_os, &manifest_dir);
}
