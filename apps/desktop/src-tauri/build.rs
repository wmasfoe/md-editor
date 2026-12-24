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

#[path = "src/webview_snapshot/macos_bridge/build_support.rs"]
mod webview_snapshot_bridge_build;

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

/// Reads the active SDK version reported by xcrun, if available.
fn macos_sdk_version() -> Result<String, String> {
    let output = Command::new("xcrun")
        .args(["--show-sdk-version"])
        .output()
        .map_err(|error| format!("unable to run xcrun --show-sdk-version: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "xcrun --show-sdk-version failed ({}): {}",
            output.status,
            stderr.trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn sdk_major_version(version: &str) -> Option<u32> {
    version
        .split('.')
        .next()
        .and_then(|major| major.parse::<u32>().ok())
}

fn swift_compile_diagnostic(sdk_version: Option<&str>, detail: &str) -> String {
    let sdk = sdk_version.unwrap_or("unknown");
    format!(
        "macOS 26+ dictation Swift backend requires the macOS 26 SDK (Xcode 26 or newer) \
         and a working xcrun/swiftc; active SDK={sdk}; detail={detail}. \
         The legacy SFSpeechRecognizer path and macOS 10.13 deployment target remain intact; \
         at runtime on macOS 26+ a missing dylib reports backendUnavailable without fallback."
    )
}

/// Compiles the macOS 26+ SpeechAnalyzer Swift backend into a standalone
/// universal dylib. It is not linked into the main binary (the ObjC bridge
/// dlopen()s it only on macOS 26+), which keeps the 10.13 deployment target.
///
/// Development/test builds on an older SDK skip the dylib with a clear cargo
/// warning. Release builds (and builds with INKPOINT_REQUIRE_MODERN_DICTATION=1)
/// fail explicitly so a production package can never silently omit the module.
/// Outputs are published atomically so parallel cargo/IDE builds never expose
/// partial files or corrupt the shared Tauri bundle source mapping.
fn compile_macos_dictation_swift_bridge() {
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let manifest_dir = env::var("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let Some(plan) = dictation_bridge_build::macos_bridge_build_plan(&target_os, &manifest_dir)
    else {
        return;
    };
    let profile = env::var("PROFILE").unwrap_or_default();
    let require_env = env::var("INKPOINT_REQUIRE_MODERN_DICTATION").ok();
    let required = dictation_bridge_build::swift_build_required(&profile, require_env.as_deref());
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR is set for build scripts"));
    let slice_dir = out_dir.join("dictation-swift");
    if let Err(error) = fs::remove_dir_all(&slice_dir) {
        if error.kind() != std::io::ErrorKind::NotFound {
            panic!("failed to clean Swift dictation build dir: {error}");
        }
    }
    if let Err(error) = fs::create_dir_all(&slice_dir) {
        panic!("failed to create Swift dictation build dir: {error}");
    }

    let sdk_version = macos_sdk_version().ok();
    let mut unavailable: Option<String> = None;
    match sdk_version.as_deref().and_then(sdk_major_version) {
        Some(major) if dictation_bridge_build::sdk_supports_modern_speech(major) => {}
        Some(major) => {
            unavailable = Some(format!(
                "active macOS SDK major version {major} is older than 26"
            ));
        }
        None => {
            unavailable = Some(
                sdk_version
                    .clone()
                    .map(|value| format!("could not parse macOS SDK version '{value}'"))
                    .unwrap_or_else(|| "xcrun --show-sdk-version unavailable".to_string()),
            );
        }
    }

    let mut slices = Vec::new();
    if unavailable.is_none() {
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
            match command.output() {
                Ok(output) if output.status.success() => slices.push(slice_path),
                Ok(output) => {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    unavailable = Some(format!(
                        "swiftc failed for target {target} ({}): {}",
                        output.status,
                        stderr.trim().chars().take(1200).collect::<String>()
                    ));
                    break;
                }
                Err(error) => {
                    unavailable = Some(format!("failed to run xcrun swiftc: {error}"));
                    break;
                }
            }
        }
    }

    let universal_path = slice_dir.join(plan.swift_library_name);
    if unavailable.is_none() {
        let mut lipo = Command::new("xcrun");
        lipo.args(["lipo", "-create"]);
        for slice in &slices {
            lipo.arg(slice);
        }
        let universal_tmp = slice_dir.join(format!("{}.tmp", plan.swift_library_name));
        lipo.args([
            "-output",
            universal_tmp.to_str().expect("UTF-8 universal dylib path"),
        ]);
        match lipo.output() {
            Ok(output) if output.status.success() => {
                if let Err(error) = fs::rename(&universal_tmp, &universal_path) {
                    unavailable = Some(format!("failed to finalize universal dylib: {error}"));
                }
            }
            Ok(output) => {
                let stderr = String::from_utf8_lossy(&output.stderr);
                unavailable = Some(format!(
                    "lipo failed ({}): {}",
                    output.status,
                    stderr.trim().chars().take(800).collect::<String>()
                ));
            }
            Err(error) => unavailable = Some(format!("failed to run xcrun lipo: {error}")),
        }
    }

    if unavailable.is_none() {
        // Tauri copies the dylib into Contents/Frameworks and signs the outer
        // app, but it does not sign arbitrary bundled dylibs.
        match Command::new("codesign")
            .args([
                "--force",
                "--sign",
                "-",
                "--timestamp=none",
                universal_path.to_str().expect("UTF-8 universal dylib path"),
            ])
            .output()
        {
            Ok(output) if output.status.success() => {}
            Ok(output) => {
                let stderr = String::from_utf8_lossy(&output.stderr);
                unavailable = Some(format!(
                    "ad-hoc codesign failed ({}): {}",
                    output.status,
                    stderr.trim().chars().take(800).collect::<String>()
                ));
            }
            Err(error) => unavailable = Some(format!("failed to run codesign: {error}")),
        }
    }

    if let Some(reason) = unavailable {
        let diagnostic = swift_compile_diagnostic(sdk_version.as_deref(), &reason);
        if required {
            panic!(
                "{diagnostic} Release builds and INKPOINT_REQUIRE_MODERN_DICTATION=1 never silently omit the module."
            );
        }
        println!("cargo:warning=SKIPPED {diagnostic} (development/test build only)");
        return;
    }

    let binaries_dir = manifest_dir.join("binaries");
    let bundle_copy = binaries_dir.join(plan.swift_library_name);
    if let Err(error) = dictation_bridge_build::atomic_publish_file(&universal_path, &bundle_copy) {
        panic!("failed to publish Swift dictation dylib for bundling: {error}");
    }

    // Dev/test build: atomically place the dylib next to target/debug|release executables.
    let mut current = out_dir.as_path();
    while let Some(parent) = current.parent() {
        if parent
            .file_name()
            .is_some_and(|name| name == "debug" || name == "release")
        {
            let dest = parent.join(plan.swift_library_name);
            if let Err(error) = dictation_bridge_build::atomic_publish_file(&universal_path, &dest)
            {
                panic!("failed to publish Swift dictation dylib next to executable: {error}");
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
        build.file(&plan.public_source);
        for flag in plan.compile_flags {
            build.flag(flag);
        }
        build.compile(plan.library_name);
    });
}

fn compile_macos_webview_snapshot_bridge() {
    // Explicit WebKit/AppKit/Foundation/CoreGraphics linkage lives in the
    // webview_snapshot build plan; non-macOS targets return early.
    webview_snapshot_bridge_build::run_macos_webview_snapshot_build_for_current_target(|plan| {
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
    println!("cargo:rerun-if-env-changed=INKPOINT_REQUIRE_MODERN_DICTATION");
    ensure_pdf_exporter_binary();
    compile_macos_dictation_bridge();
    compile_macos_dictation_swift_bridge();
    compile_macos_haptics_bridge();
    compile_macos_webview_snapshot_bridge();
    embed_updater_pubkey();
    tauri_build::build();
}
