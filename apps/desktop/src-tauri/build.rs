use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

fn ensure_pdf_exporter_binary() {
    println!("cargo:rerun-if-changed=helpers/pdf_export/main.swift");
    let manifest_dir = env::var("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let binaries_dir = manifest_dir.join("binaries");
    if !binaries_dir.exists() {
        let _ = fs::create_dir_all(&binaries_dir);
    }

    let target_bin = binaries_dir.join("inkpoint-pdf-exporter");
    let swift_source = manifest_dir.join("helpers/pdf_export/main.swift");

    if cfg!(target_os = "macos") && swift_source.exists() {
        let should_compile = if !target_bin.exists() {
            true
        } else if let (Ok(src_meta), Ok(bin_meta)) =
            (fs::metadata(&swift_source), fs::metadata(&target_bin))
        {
            src_meta
                .modified()
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH)
                > bin_meta
                    .modified()
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH)
        } else {
            false
        };

        if should_compile {
            let _ = std::process::Command::new("swiftc")
                .args([
                    "-target",
                    "arm64-apple-macos12.0",
                    "-O",
                    "-o",
                    target_bin.to_str().unwrap(),
                    swift_source.to_str().unwrap(),
                    "-framework",
                    "WebKit",
                    "-framework",
                    "PDFKit",
                    "-framework",
                    "Foundation",
                ])
                .status();
        }

        // 同步拷贝至 target/debug 或 target/release 目录，与主二进制并列
        if target_bin.exists() {
            if let Ok(out_dir) = env::var("OUT_DIR").map(PathBuf::from) {
                let mut current = out_dir.as_path();
                while let Some(parent) = current.parent() {
                    if parent
                        .file_name()
                        .is_some_and(|name| name == "debug" || name == "release")
                    {
                        let dest = parent.join("inkpoint-pdf-exporter");
                        let _ = fs::copy(&target_bin, dest);
                        break;
                    }
                    current = parent;
                }
            }
        }
    }
}

/// 从 `tauri.conf.json` 读取 updater 公钥并注入编译期常量。
/// 本地推理运行时清单签名与 Tauri updater 共用同一把 minisign 公钥，
/// 这里只读取配置、不修改配置，也不在 Rust 源码里重复硬编码公钥值。
fn embed_updater_pubkey() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    let manifest_dir = env::var("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let config_path = manifest_dir.join("tauri.conf.json");
    let pubkey = fs::read_to_string(&config_path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|config| {
            config
                .pointer("/plugins/updater/pubkey")
                .and_then(|value| value.as_str())
                .map(|value| value.to_string())
        })
        .unwrap_or_default();
    println!("cargo:rustc-env=INKPOINT_UPDATER_PUBKEY={pubkey}");
}

#[path = "src/dictation/macos_bridge/build_support.rs"]
mod dictation_bridge_build;

#[path = "src/haptics/macos_bridge/build_support.rs"]
mod haptics_bridge_build;

fn compile_macos_dictation_bridge() {
    // Target selection and the non-macOS early return live in the shared helper
    // (`CARGO_CFG_TARGET_OS`), not in host `cfg!(target_os)`. `cc` is a normal
    // build-dependency so `cc::Build` resolves on non-macOS hosts/targets too;
    // the closure only runs for macOS targets.
    dictation_bridge_build::run_macos_bridge_build_for_current_target(|plan| {
        let mut build = cc::Build::new();
        build.include(&plan.bridge_dir);
        build.file(&plan.source);
        for flag in plan.compile_flags {
            build.flag(flag);
        }
        build.compile(plan.library_name);
    });
}

/// Compiles the macOS 26+ SpeechAnalyzer Swift backend into a standalone
/// universal dylib. It is not linked into the main binary (the ObjC bridge
/// dlopen()s it only on macOS 26+), which keeps the 10.13 deployment target.
/// The dylib is copied next to dev/test executables and into binaries/ so the
/// macOS Tauri bundle can map it to Contents/Frameworks.
fn compile_macos_dictation_swift_bridge() {
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let manifest_dir = env::var("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let Some(plan) = dictation_bridge_build::macos_bridge_build_plan(&target_os, &manifest_dir)
    else {
        return;
    };
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR is set for build scripts"));
    let slice_dir = out_dir.join("dictation-swift");
    if let Err(error) = fs::create_dir_all(&slice_dir) {
        panic!("failed to create Swift dictation build dir: {error}");
    }
    let mut slices = Vec::new();
    for target in plan.swift_targets {
        let slice_path = slice_dir.join(format!("{target}.dylib"));
        let mut command = Command::new("xcrun");
        command.args([
            "swiftc",
            "-target",
            target,
            "-swift-version",
            "5",
            "-parse-as-library",
            "-emit-library",
            "-O",
            "-Xlinker",
            "-install_name",
            "-Xlinker",
            plan.swift_install_name,
            "-o",
            slice_path.to_str().expect("UTF-8 Swift slice path"),
            plan.swift_source.to_str().expect("UTF-8 Swift source path"),
        ]);
        for framework in plan.swift_frameworks {
            command.args(["-framework", framework]);
        }
        let status = command
            .status()
            .unwrap_or_else(|error| panic!("failed to run xcrun swiftc: {error}"));
        if !status.success() {
            panic!(
                "failed to compile macOS dictation Swift bridge for target {target} (status {status})"
            );
        }
        slices.push(slice_path);
    }
    let universal_path = slice_dir.join(plan.swift_library_name);
    let mut lipo = Command::new("xcrun");
    lipo.args(["lipo", "-create"]);
    for slice in &slices {
        lipo.arg(slice);
    }
    lipo.args([
        "-output",
        universal_path.to_str().expect("UTF-8 universal dylib path"),
    ]);
    let status = lipo
        .status()
        .unwrap_or_else(|error| panic!("failed to run xcrun lipo: {error}"));
    if !status.success() {
        panic!("failed to create universal dictation Swift dylib (status {status})");
    }

    // Tauri copies the dylib into Contents/Frameworks and signs the outer app,
    // but it does not sign arbitrary bundled dylibs. Sign the standalone dylib
    // ad-hoc before copying so nested code is valid for the bundle signature.
    let sign_status = Command::new("codesign")
        .args([
            "--force",
            "--sign",
            "-",
            "--timestamp=none",
            universal_path.to_str().expect("UTF-8 universal dylib path"),
        ])
        .status()
        .unwrap_or_else(|error| panic!("failed to run codesign for dictation dylib: {error}"));
    if !sign_status.success() {
        panic!("failed to ad-hoc sign dictation Swift dylib (status {sign_status})");
    }

    // Tauri bundle source mapping (tauri.macos.conf.json -> Contents/Frameworks).
    let binaries_dir = manifest_dir.join("binaries");
    if let Err(error) = fs::create_dir_all(&binaries_dir) {
        panic!("failed to create src-tauri/binaries: {error}");
    }
    let bundle_copy = binaries_dir.join(plan.swift_library_name);
    if let Err(error) = fs::copy(&universal_path, &bundle_copy) {
        panic!("failed to copy Swift dictation dylib for bundling: {error}");
    }

    // Dev/test build: place the dylib next to target/debug|release executables.
    let mut current = out_dir.as_path();
    while let Some(parent) = current.parent() {
        if parent
            .file_name()
            .is_some_and(|name| name == "debug" || name == "release")
        {
            let dest = parent.join(plan.swift_library_name);
            if let Err(error) = fs::copy(&universal_path, &dest) {
                panic!("failed to copy Swift dictation dylib next to executable: {error}");
            }
            break;
        }
        current = parent;
    }
}

fn compile_macos_haptics_bridge() {
    // Explicit AppKit linkage lives in the haptics build plan; non-macOS
    // targets return early and use the Rust no-op stub instead.
    haptics_bridge_build::run_macos_haptics_build_for_current_target(|plan| {
        let mut build = cc::Build::new();
        build.include(&plan.bridge_dir);
        build.file(&plan.source);
        for flag in plan.compile_flags {
            build.flag(flag);
        }
        build.compile(plan.library_name);
    });
}

fn main() {
    ensure_pdf_exporter_binary();
    compile_macos_dictation_bridge();
    compile_macos_dictation_swift_bridge();
    compile_macos_haptics_bridge();
    embed_updater_pubkey();
    tauri_build::build();
}
