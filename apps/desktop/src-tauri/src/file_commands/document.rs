//! # Markdown Document File Operations
//!
//! 提供 Markdown 文件的对话框打开、路径打开、代际依序保存（Ordered Save）与原子落盘（Atomic Save）。

use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::document_sync::{content_version, verify_expected_version, DiskGuardVerdict};
use crate::save_runtime::{
    reject_non_main_attach, reject_non_main_save, AttachSaveRuntimeResult, NativeSaveDestination,
    NativeSaveOrderingToken, NativeSaveResult, SaveCommitGate, SaveCommitResult,
    SavePathResolution, SaveWarning,
};

use super::{
    path_utils::{
        canonicalize_existing_path, ensure_markdown_extension, is_markdown_path, path_to_string,
        strip_verbatim_prefix, MARKDOWN_EXTENSIONS,
    },
    tree::allow_asset_directory,
    types::MarkdownDocumentFile,
};

/// 弹出系统原生文件打开对话框，选择并读取 Markdown 文件。
#[tauri::command]
pub(crate) async fn open_markdown_document(
    app: tauri::AppHandle,
) -> Result<Option<MarkdownDocumentFile>, String> {
    let selected = app
        .dialog()
        .file()
        .set_title("Open Markdown")
        .add_filter("Markdown", MARKDOWN_EXTENSIONS)
        .blocking_pick_file();

    let Some(file_path) = selected else {
        return Ok(None);
    };

    let path = file_path
        .into_path()
        .map_err(|error| format!("Selected file path is not readable: {error}"))?;
    let path = canonicalize_existing_path(&path_to_string(&path), "document").unwrap_or(path);
    let markdown = fs::read_to_string(&path)
        .map_err(|error| format!("Failed to read {}: {error}", path.display()))?;
    let _ = allow_asset_directory_for_file(&app, &path);

    Ok(Some(MarkdownDocumentFile {
        version: content_version(markdown.as_bytes()),
        file_path: path_to_string(&path),
        markdown,
    }))
}

/// 打开指定绝对路径的 Markdown 文档并返回其全文内容。
#[tauri::command]
pub(crate) async fn open_markdown_document_at_path(
    app: tauri::AppHandle,
    path: String,
) -> Result<MarkdownDocumentFile, String> {
    let path_buf = PathBuf::from(&path);
    let path_buf = canonicalize_existing_path(&path, "document").unwrap_or(path_buf);
    let markdown = fs::read_to_string(&path_buf)
        .map_err(|error| format!("Failed to read {}: {error}", path_buf.display()))?;
    let _ = allow_asset_directory_for_file(&app, &path_buf);

    Ok(MarkdownDocumentFile {
        version: content_version(markdown.as_bytes()),
        file_path: path_to_string(&path_buf),
        markdown,
    })
}

/// 在工作区范围内读取一篇 Markdown（后台索引专用）。
///
/// 与 [`open_markdown_document_at_path`] 的区别：真实路径必须落在 `root_path` 内，
/// 且**不**为该文件授权 Tauri asset 目录。切到「关系」模式不应该把工作区外的符号链接
/// 目标读进来，也不应该顺带给它开资产访问权限。
#[tauri::command]
pub(crate) async fn read_workspace_markdown_file(
    root_path: String,
    path: String,
) -> Result<MarkdownDocumentFile, String> {
    // 扫描可能命中慢盘或网络共享：把规范化、读取与哈希放进阻塞线程池，
    // 不占 Tauri 主线程（前端并发上限管不到这一步）。
    tauri::async_runtime::spawn_blocking(move || {
        read_workspace_markdown_file_blocking(&root_path, &path)
    })
    .await
    .map_err(|error| format!("workspace read join failed: {error}"))?
}

pub(crate) fn read_workspace_markdown_file_blocking(
    root_path: &str,
    path: &str,
) -> Result<MarkdownDocumentFile, String> {
    let root = canonicalize_existing_path(root_path, "workspace root")?;
    let target = canonicalize_existing_path(path, "document")?;
    // 归属判断绑定到**实际打开的文件**：
    // 1. 用真实大小写/真实目录项比较（canonicalize 在 Windows 上返回磁盘上的真实拼写），
    //    不再按 ASCII 折叠大小写，避免目录级大小写敏感时把不同目录当成同一个根；
    // 2. 打开后再规范化一次，拼写变化说明目录在并发变化，拒绝读取；
    // 3. 从已打开的句柄读取，校验与读取针对同一个对象。
    if !is_inside_root_exact(&root, &target) {
        return Err(format!(
            "Refusing to read outside the workspace: {}",
            target.display()
        ));
    }
    if !is_markdown_path(&target) {
        return Err(format!("Not a Markdown document: {}", target.display()));
    }
    let mut file = fs::File::open(&target)
        .map_err(|error| format!("Failed to open {}: {error}", target.display()))?;
    let reopened = canonicalize_existing_path(path, "document")?;
    if reopened != target {
        return Err(format!(
            "Document changed while opening: {}",
            target.display()
        ));
    }
    let mut markdown = String::new();
    file.read_to_string(&mut markdown)
        .map_err(|error| format!("Failed to read {}: {error}", target.display()))?;
    Ok(MarkdownDocumentFile {
        version: content_version(markdown.as_bytes()),
        file_path: path_to_string(&target),
        markdown,
    })
}

/// 真实拼写下的「是否位于根目录内」。
///
/// 与 `ensure_path_inside_root` 的区别：不做 ASCII 大小写折叠，依赖 canonicalize 已经返回
/// 磁盘上的真实拼写；因此对目录级大小写敏感的卷也成立。
fn is_inside_root_exact(root: &Path, target: &Path) -> bool {
    let root = strip_verbatim_prefix(root);
    let target = strip_verbatim_prefix(target);
    target.starts_with(&root)
}

/// 附加当前文档运行时到保存闸门（SaveCommitGate），分配单调递增的新 Epoch 与 Token ID。
#[tauri::command]
pub(crate) async fn attach_save_runtime(
    window: WebviewWindow,
    gate: State<'_, SaveCommitGate>,
) -> Result<AttachSaveRuntimeResult, String> {
    if let Some(rejection) = reject_non_main_attach(window.label()) {
        return Ok(rejection);
    }

    let gate = gate.inner().clone();
    match tauri::async_runtime::spawn_blocking(move || gate.attach_blocking()).await {
        Ok(result) => Ok(result),
        Err(error) => Ok(AttachSaveRuntimeResult::Indeterminate {
            error_code: format!("save-runtime-attach-join-failed:{error}"),
        }),
    }
}

/// 严格按生成代际与时钟序列号保存 Markdown 文档（防止乱序覆盖与竞态丢失）。
#[tauri::command]
pub(crate) async fn save_markdown_document_ordered(
    window: WebviewWindow,
    app: tauri::AppHandle,
    gate: State<'_, SaveCommitGate>,
    ordering_token: NativeSaveOrderingToken,
    markdown_lf: String,
    destination: NativeSaveDestination,
) -> Result<NativeSaveResult, String> {
    if let Some(rejection) = reject_non_main_save(window.label(), ordering_token.runtime_sequence) {
        return Ok(rejection);
    }

    let gate = gate.inner().clone();
    let resolver_app = app.clone();
    let runtime_sequence = ordering_token.runtime_sequence;
    match tauri::async_runtime::spawn_blocking(move || {
        gate.run_save_job(
            ordering_token,
            &markdown_lf,
            move || resolve_native_save_destination(&resolver_app, destination),
            move |path, expected_version, bytes| {
                commit_markdown_save(&app, path, expected_version, bytes)
            },
        )
    })
    .await
    {
        Ok(result) => Ok(result),
        Err(error) => Ok(NativeSaveResult::indeterminate(
            runtime_sequence,
            format!("save-runtime-helper-join-failed:{error}"),
        )),
    }
}

pub(crate) fn resolve_native_save_destination(
    app: &tauri::AppHandle,
    destination: NativeSaveDestination,
) -> SavePathResolution {
    match destination {
        NativeSaveDestination::CurrentPath {
            path,
            expected_version,
        } => {
            if path.trim().is_empty() {
                return SavePathResolution::Failed {
                    phase: "validation",
                    error_code: "empty-current-path".to_string(),
                };
            }
            SavePathResolution::Selected {
                path: ensure_markdown_extension(PathBuf::from(path)),
                expected_version,
            }
        }
        NativeSaveDestination::Prompt { suggested_path } => {
            match choose_save_path(app, suggested_path.as_deref()) {
                // 另存为对话框的「覆盖」是用户当面确认过的目标，因此不带基线保护：
                // 期望基线只约束「写回当前已打开路径」这条隐式覆盖路径。
                Ok(Some(path)) => SavePathResolution::Selected {
                    path: ensure_markdown_extension(path),
                    expected_version: None,
                },
                Ok(None) => SavePathResolution::Cancelled,
                Err(error) => SavePathResolution::Failed {
                    phase: "dialog",
                    error_code: error,
                },
            }
        }
    }
}

pub(crate) fn commit_markdown_save(
    app: &tauri::AppHandle,
    path: &Path,
    expected_version: Option<&str>,
    bytes: &[u8],
) -> SaveCommitResult {
    commit_markdown_save_with(
        path,
        expected_version,
        bytes,
        |file| file.sync_all(),
        |temporary_path, target_path| fs::rename(temporary_path, target_path),
        |committed_path| allow_asset_directory_for_file(app, committed_path),
    )
}

pub(crate) fn commit_markdown_save_with<Sync, Rename, Allow>(
    path: &Path,
    expected_version: Option<&str>,
    bytes: &[u8],
    sync: Sync,
    rename: Rename,
    allow: Allow,
) -> SaveCommitResult
where
    Sync: FnOnce(&fs::File) -> std::io::Result<()>,
    Rename: FnOnce(&Path, &Path) -> std::io::Result<()>,
    Allow: FnOnce(&Path) -> Result<(), String>,
{
    let Some(parent) = path.parent() else {
        return SaveCommitResult::Failed {
            phase: "validation",
            error_code: "missing-parent-directory".to_string(),
        };
    };
    if let Err(error) = fs::create_dir_all(parent) {
        return SaveCommitResult::Failed {
            phase: "temp-write",
            error_code: format!("create-parent-failed:{error}"),
        };
    }
    let temporary_path = match temporary_save_path(path) {
        Ok(path) => path,
        Err(error) => {
            return SaveCommitResult::Failed {
                phase: "temp-write",
                error_code: error,
            };
        }
    };

    let write_result = (|| {
        let mut temporary_file =
            fs::File::create(&temporary_path).map_err(|error| SaveCommitResult::Failed {
                phase: "temp-write",
                error_code: format!("temp-create-failed:{error}"),
            })?;
        temporary_file
            .write_all(bytes)
            .map_err(|error| SaveCommitResult::Failed {
                phase: "temp-write",
                error_code: format!("temp-write-failed:{error}"),
            })?;
        sync(&temporary_file).map_err(|error| SaveCommitResult::Failed {
            phase: "temp-sync",
            error_code: format!("temp-sync-failed:{error}"),
        })?;
        drop(temporary_file);
        // 基线比对放在 rename **紧前面**：文件系统层面这是最后一次能看到「将被覆盖的内容」的时机，
        // 之前任何一次比对都可能被外部写入抢先。
        if let Some(expected) = expected_version {
            match verify_expected_version(path, expected) {
                DiskGuardVerdict::Matches => {}
                DiskGuardVerdict::Changed => {
                    return Err(SaveCommitResult::Conflict {
                        file_path: path_to_string(path),
                        reason: "target-changed",
                    })
                }
                DiskGuardVerdict::Missing => {
                    return Err(SaveCommitResult::Conflict {
                        file_path: path_to_string(path),
                        reason: "target-missing",
                    })
                }
            }
        }
        rename(&temporary_path, path).map_err(|error| SaveCommitResult::Failed {
            phase: "rename",
            error_code: format!("atomic-rename-failed:{error}"),
        })?;
        Ok::<(), SaveCommitResult>(())
    })();

    if let Err(result) = write_result {
        let _ = fs::remove_file(&temporary_path);
        return result;
    }

    let warnings = match allow(path) {
        Ok(()) => Vec::new(),
        Err(message) => vec![SaveWarning {
            code: "asset-directory-registration-failed",
            message,
        }],
    };
    SaveCommitResult::Committed {
        file_path: path_to_string(path),
        version: content_version(bytes),
        warnings,
    }
}

pub(crate) fn choose_save_path(
    app: &tauri::AppHandle,
    current_path: Option<&str>,
) -> Result<Option<PathBuf>, String> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Save Markdown")
        .add_filter("Markdown", MARKDOWN_EXTENSIONS)
        .set_can_create_directories(true);

    if let Some(path) = current_path.map(Path::new) {
        if let Some(parent) = path.parent() {
            dialog = dialog.set_directory(parent);
        }
        if let Some(file_name) = path.file_name() {
            dialog = dialog.set_file_name(file_name.to_string_lossy());
        }
    } else {
        dialog = dialog.set_file_name("Untitled.md");
    }

    dialog
        .blocking_save_file()
        .map(|path| {
            path.into_path()
                .map_err(|error| format!("Selected save path is not writable: {error}"))
        })
        .transpose()
}

pub(crate) fn write_atomically(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Cannot resolve parent directory for {}", path.display()))?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;

    let temporary_path = temporary_save_path(path)?;

    // 先写同级临时文件，再 rename 覆盖目标；写入失败时保留原 Markdown 文件。
    if let Err(error) = fs::write(&temporary_path, bytes) {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!("Failed to write {}: {error}", path.display()));
    }

    if let Err(error) = fs::rename(&temporary_path, path) {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!("Failed to replace {}: {error}", path.display()));
    }

    Ok(())
}

pub(crate) fn temporary_save_path(path: &Path) -> Result<PathBuf, String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Cannot resolve parent directory for {}", path.display()))?;
    let file_name = path
        .file_name()
        .ok_or_else(|| format!("Cannot resolve file name for {}", path.display()))?
        .to_string_lossy();
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("Failed to create temporary save path: {error}"))?
        .as_nanos();

    Ok(parent.join(format!(".{file_name}.tmp-{}-{suffix}", std::process::id())))
}

pub(crate) fn allow_asset_directory_for_file(
    app: &tauri::AppHandle,
    path: &Path,
) -> Result<(), String> {
    let clean_path = strip_verbatim_prefix(path);
    let _ = app.asset_protocol_scope().allow_file(&clean_path);
    let Some(parent) = clean_path.parent() else {
        return Ok(());
    };

    allow_asset_directory(app, parent)
}

/// 将导出的文件集合（如 standalone.html 与 index.html）写入目标目录。
#[tauri::command]
pub(crate) fn write_exported_files(
    directory: String,
    files: std::collections::HashMap<String, String>,
) -> Result<(), String> {
    let dir = Path::new(&directory);
    fs::create_dir_all(dir)
        .map_err(|error| format!("Failed to create directory {}: {error}", dir.display()))?;

    for (file_name, content) in files {
        let target = dir.join(file_name);
        fs::write(&target, content.as_bytes())
            .map_err(|error| format!("Failed to write {}: {error}", target.display()))?;
    }

    Ok(())
}

#[cfg(target_os = "macos")]
const PDF_EXPORT_SWIFT_SOURCE: &str = include_str!("../../helpers/pdf_export/main.swift");

/// 将 HTML 渲染为标准 PDF 文档并写入目标路径。
///
/// 在 macOS 平台：
/// 1. 优先尝试调用已打包的本地原生二进制 `inkpoint-pdf-exporter`；
/// 2. 若原生二进制未构建或未找到，则提取内置编译期嵌入的 Swift 源码并通过系统 `/usr/bin/swift` 执行；
/// 3. 内部借助 WebKit 与 PDFKit 在沙箱外以矢量方式渲染排版与 KaTeX 公式并精确分页。
#[tauri::command]
pub(crate) fn export_html_to_pdf(
    app: tauri::AppHandle,
    html: String,
    output_path: String,
    page_size: Option<String>,
    orientation: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;

        let temp_dir = std::env::temp_dir();
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_html_path = temp_dir.join(format!("inkpoint_pdf_export_{timestamp}.html"));

        fs::write(&temp_html_path, html.as_bytes())
            .map_err(|error| format!("写入临时导出 HTML 文件失败: {error}"))?;

        let page_size_arg = page_size.unwrap_or_else(|| "A4".to_string());
        let orientation_arg = orientation.unwrap_or_else(|| "portrait".to_string());
        let temp_html_str = temp_html_path.to_string_lossy().to_string();

        let binary_name = "inkpoint-pdf-exporter";
        let mut candidates = Vec::new();

        if let Ok(resource_dir) = app.path().resource_dir() {
            candidates.push(resource_dir.join(binary_name));
        }
        if let Ok(current_exe) = std::env::current_exe() {
            if let Some(parent) = current_exe.parent() {
                candidates.push(parent.join(binary_name));
                if let Some(contents) = parent.parent() {
                    candidates.push(contents.join("Resources").join(binary_name));
                    candidates.push(contents.join("MacOS").join(binary_name));
                    if let Some(target_root) = contents.parent() {
                        candidates.push(target_root.join("binaries").join(binary_name));
                    }
                }
            }
        }
        // 开发模式与各级相对路径查找
        candidates.push(PathBuf::from(format!(
            "apps/desktop/src-tauri/binaries/{binary_name}"
        )));
        candidates.push(PathBuf::from(format!("src-tauri/binaries/{binary_name}")));
        candidates.push(PathBuf::from(format!("binaries/{binary_name}")));

        let binary_path = candidates.into_iter().find(|path| path.is_file());

        let result = if let Some(bin) = binary_path {
            Command::new(bin)
                .args([
                    &temp_html_str,
                    &output_path,
                    &page_size_arg,
                    &orientation_arg,
                ])
                .output()
        } else {
            // 本地开发或未单独编译二进制时的回退方案：使用编译期内置嵌入的 Swift 源码，落盘临时脚本并执行
            let temp_script_path = temp_dir.join(format!("inkpoint_pdf_runner_{timestamp}.swift"));
            if fs::write(&temp_script_path, PDF_EXPORT_SWIFT_SOURCE.as_bytes()).is_ok() {
                let swift_bin = if Path::new("/usr/bin/swift").exists() {
                    "/usr/bin/swift"
                } else {
                    "swift"
                };
                let res = Command::new(swift_bin)
                    .args([
                        temp_script_path.to_string_lossy().as_ref(),
                        &temp_html_str,
                        &output_path,
                        &page_size_arg,
                        &orientation_arg,
                    ])
                    .output();
                let _ = fs::remove_file(&temp_script_path);
                res
            } else {
                let _ = fs::remove_file(&temp_html_path);
                return Err("无法生成 PDF 导出临时运行器".to_string());
            }
        };

        let _ = fs::remove_file(&temp_html_path);

        match result {
            Ok(output) if output.status.success() => Ok(()),
            Ok(output) => {
                let stderr = String::from_utf8_lossy(&output.stderr);
                let stdout = String::from_utf8_lossy(&output.stdout);
                Err(format!(
                    "PDF 渲染失败 (退出码 {:?}): {}{}",
                    output.status.code(),
                    stderr.trim(),
                    if stderr.trim().is_empty() {
                        stdout.trim()
                    } else {
                        ""
                    }
                ))
            }
            Err(error) => Err(format!("调起 PDF 导出服务失败: {error}")),
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, html, output_path, page_size, orientation);
        Err(
            "当前操作系统暂未内置直接导出 PDF 引擎，请导出为 HTML 后使用浏览器打印为 PDF"
                .to_string(),
        )
    }
}
