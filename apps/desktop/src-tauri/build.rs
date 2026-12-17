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

fn main() {
    ensure_pdf_exporter_binary();
    tauri_build::build();
}
