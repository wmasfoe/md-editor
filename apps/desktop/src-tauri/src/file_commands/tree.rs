//! # File Tree Operations
//!
//! 负责递归扫描文件系统目录结构、过滤构建工作区 Markdown 与资产节点树，
//! 并向 Tauri 注册资产协议访问权限。

use std::{
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

use super::{
    path_utils::{
        canonicalize_existing_path, folder_name, is_image_asset_path, is_markdown_path,
        path_to_string, strip_verbatim_prefix, workspace_root_paths_match,
    },
    types::{MarkdownFileTreeNode, MarkdownFileTreeNodeKind, MarkdownFolder},
};
use crate::style_learning::StyleLearningScopes;

/// 目录递归的深度上限：超过后只保留目录节点本身，不再向下扫描。
///
/// 与「不跟随符号链接目录」一起，防止错误的目录结构（环、超深嵌套）把一次扫描变成
/// 无界递归。32 层远超正常写作工作区的嵌套深度。
const MAX_TREE_DEPTH: usize = 32;

/// 打开本地文件夹对话框并解析返回 Markdown 目录树结构。
#[tauri::command]
pub(crate) async fn open_markdown_folder(
    app: tauri::AppHandle,
) -> Result<Option<MarkdownFolder>, String> {
    let selected = app
        .dialog()
        .file()
        .set_title("Open Markdown Folder")
        .blocking_pick_folder();

    let Some(folder_path) = selected else {
        return Ok(None);
    };

    let path = folder_path
        .into_path()
        .map_err(|error| format!("Selected folder path is not readable: {error}"))?;
    let path = canonicalize_existing_path(&path_to_string(&path), "root folder").unwrap_or(path);
    let _ = allow_asset_directory(&app, &path);
    Ok(Some(build_markdown_folder(&path)?))
}

/// 重新扫描已打开的 Markdown 根目录并返回最新的目录树。
#[tauri::command]
pub(crate) fn refresh_markdown_folder(
    app: tauri::AppHandle,
    root_path: String,
) -> Result<MarkdownFolder, String> {
    let root = canonical_workspace_directory(&root_path)?;
    let _ = allow_asset_directory(&app, &root);
    build_markdown_folder(&root)
}

pub(crate) fn canonical_workspace_directory(root_path: &str) -> Result<PathBuf, String> {
    let root = canonicalize_existing_path(root_path, "root folder")?;
    if !workspace_root_paths_match(&root, root_path)
        || classify_workspace_root(fs::symlink_metadata(root_path))
            != WorkspaceRootPresence::Present
    {
        return Err(format!(
            "Workspace root is no longer a canonical directory: {root_path}"
        ));
    }
    Ok(root)
}
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum WorkspaceRootPresence {
    Present,
    Missing,
    Unknown,
}

pub(crate) fn classify_workspace_root(
    result: std::io::Result<fs::Metadata>,
) -> WorkspaceRootPresence {
    match result {
        Ok(metadata) if metadata.is_dir() => WorkspaceRootPresence::Present,
        Ok(metadata) if metadata.is_file() => WorkspaceRootPresence::Missing,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            WorkspaceRootPresence::Missing
        }
        Ok(_) | Err(_) => WorkspaceRootPresence::Unknown,
    }
}

/// Check only the root granted to the main workspace. A failed probe cannot
/// be mistaken for a missing directory.
#[tauri::command]
pub(crate) async fn inspect_workspace_root_presence(
    window: tauri::WebviewWindow,
    style_scopes: tauri::State<'_, StyleLearningScopes>,
    expected_root: String,
) -> Result<WorkspaceRootPresence, &'static str> {
    if !crate::platform_contract::is_editor_webview(window.label()) {
        return Ok(WorkspaceRootPresence::Unknown);
    }
    let Ok(root) = style_scopes
        .existing(window.label())
        .and_then(|scope| scope.expect_root(&expected_root))
    else {
        return Ok(WorkspaceRootPresence::Unknown);
    };
    let status = tauri::async_runtime::spawn_blocking(move || {
        classify_workspace_root(fs::symlink_metadata(root))
    })
    .await
    .unwrap_or(WorkspaceRootPresence::Unknown);
    if style_scopes
        .existing(window.label())
        .and_then(|scope| scope.expect_root(&expected_root))
        .is_err()
    {
        return Ok(WorkspaceRootPresence::Unknown);
    }
    Ok(status)
}

/// 授予 Tauri asset 协议对指定目录的访问权限（供 webview 加载图片预览）。
pub(crate) fn allow_asset_directory(app: &tauri::AppHandle, path: &Path) -> Result<(), String> {
    let clean_path = strip_verbatim_prefix(path);
    app.asset_protocol_scope()
        .allow_directory(&clean_path, true)
        .map_err(|error| {
            format!(
                "Failed to allow image preview access for {}: {error}",
                clean_path.display()
            )
        })
}

/// 构建完整的 MarkdownFolder 结构体。
pub(crate) fn build_markdown_folder(path: &Path) -> Result<MarkdownFolder, String> {
    let tree = build_markdown_tree(path)?.unwrap_or_else(|| MarkdownFileTreeNode {
        name: folder_name(path),
        path: path_to_string(path),
        kind: MarkdownFileTreeNodeKind::Directory,
        children: Some(Vec::new()),
        mtime_ms: None,
        size: None,
        search_stamp: None,
    });

    Ok(MarkdownFolder {
        root_name: folder_name(path),
        root_path: path_to_string(path),
        tree,
    })
}

/// 递归构建指定路径的文件树节点，自动跳过隐藏文件和构建输出目录。
pub(crate) fn build_markdown_tree(path: &Path) -> Result<Option<MarkdownFileTreeNode>, String> {
    build_markdown_tree_at(path, 0, None)
}

/// 文件修改时间（毫秒，Unix 纪元）；读不到时返回 None。
fn modified_ms(metadata: &fs::Metadata) -> Option<u64> {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
}

/// 从指定的递归深度开始构建文件树。
fn build_markdown_tree_at(
    path: &Path,
    depth: usize,
    entry_type: Option<fs::FileType>,
) -> Result<Option<MarkdownFileTreeNode>, String> {
    if path.is_file() {
        let regular_entry = entry_type.is_some_and(|kind| kind.is_file());
        return Ok(if is_markdown_path(path) || is_image_asset_path(path) {
            // 元数据读取失败只损失变更令牌（前端回退按 version 比对），不影响目录树本身。
            let metadata = if regular_entry {
                // Do not stamp a path that became an alias after read_dir reported a file.
                fs::symlink_metadata(path)
                    .ok()
                    .filter(|entry| entry.is_file())
            } else {
                fs::metadata(path).ok()
            };
            Some(MarkdownFileTreeNode {
                name: folder_name(path),
                path: path_to_string(path),
                kind: if is_markdown_path(path) {
                    MarkdownFileTreeNodeKind::Markdown
                } else {
                    MarkdownFileTreeNodeKind::Asset
                },
                children: None,
                mtime_ms: metadata.as_ref().and_then(modified_ms),
                size: metadata.as_ref().map(|metadata| metadata.len()),
                search_stamp: if regular_entry && is_markdown_path(path) {
                    metadata
                        .as_ref()
                        .and_then(super::search::search_reuse_stamp)
                } else {
                    None
                },
            })
        } else {
            None
        });
    }

    // Only a symlink to a readable file belongs in the tree. A dangling
    // symlink must not be treated as a directory during a mutation's refresh.
    if entry_type.is_some_and(|kind| kind.is_symlink()) {
        return Ok(None);
    }

    let mut children = Vec::new();
    // 到达深度上限后只保留目录节点本身，不再向下读取。
    if depth < MAX_TREE_DEPTH {
        let entries = fs::read_dir(path)
            .map_err(|error| format!("Failed to read folder {}: {error}", path.display()))?;

        for entry in entries {
            let entry = entry.map_err(|error| format!("Failed to read folder entry: {error}"))?;
            let entry_path = entry.path();
            let name = folder_name(&entry_path);

            // 隐藏生成物和依赖目录；它们通常很大，也不是写作导航目标。
            if name.starts_with('.') || name == "node_modules" || name == "target" || name == "dist"
            {
                continue;
            }

            let file_type = entry
                .file_type()
                .map_err(|error| format!("Failed to read folder entry type: {error}"))?;
            if let Some(node) = build_markdown_tree_at(&entry_path, depth + 1, Some(file_type))? {
                children.push(node);
            }
        }
    }

    children.sort_by(|left, right| match (&left.kind, &right.kind) {
        (MarkdownFileTreeNodeKind::Directory, MarkdownFileTreeNodeKind::Markdown)
        | (MarkdownFileTreeNodeKind::Directory, MarkdownFileTreeNodeKind::Asset) => {
            std::cmp::Ordering::Less
        }
        (MarkdownFileTreeNodeKind::Markdown, MarkdownFileTreeNodeKind::Directory)
        | (MarkdownFileTreeNodeKind::Asset, MarkdownFileTreeNodeKind::Directory) => {
            std::cmp::Ordering::Greater
        }
        _ => left.name.to_lowercase().cmp(&right.name.to_lowercase()),
    });

    Ok(Some(MarkdownFileTreeNode {
        name: folder_name(path),
        path: path_to_string(path),
        kind: MarkdownFileTreeNodeKind::Directory,
        // A directory at the depth limit was never read, so its children are unknown.
        children: (depth < MAX_TREE_DEPTH).then_some(children),
        mtime_ms: None,
        size: None,
        search_stamp: None,
    }))
}
