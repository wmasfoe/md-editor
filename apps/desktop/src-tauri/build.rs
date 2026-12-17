use std::env;
use std::fs;
use std::path::PathBuf;

fn ensure_external_bin_placeholders() {
    let target = match env::var("TARGET") {
        Ok(target) => target,
        Err(_) => return,
    };

    let manifest_dir = env::var("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let binaries_dir = manifest_dir.join("binaries");
    if !binaries_dir.exists() {
        let _ = fs::create_dir_all(&binaries_dir);
    }

    let is_windows = target.contains("windows");
    let binary_name = if is_windows {
        format!("llama-server-{target}.exe")
    } else {
        format!("llama-server-{target}")
    };

    let target_path = binaries_dir.join(&binary_name);
    if !target_path.exists() {
        // 创建占位文件，确保在未下载完整 release sidecar 时（如本地开发、单元测试、CI 校验）
        // tauri-build 不会因为找不到目标架构二进制文件而编译失败。
        let _ = fs::write(&target_path, b"");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(metadata) = fs::metadata(&target_path) {
                let mut perms = metadata.permissions();
                perms.set_mode(0o755);
                let _ = fs::set_permissions(&target_path, perms);
            }
        }
    }
}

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

fn main() {
    ensure_external_bin_placeholders();
    ensure_pdf_exporter_binary();
    embed_updater_pubkey();
    tauri_build::build();
}
