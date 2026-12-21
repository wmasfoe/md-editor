use std::env;
use std::fs;
use std::path::PathBuf;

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
    compile_macos_haptics_bridge();
    embed_updater_pubkey();
    tauri_build::build();
}
