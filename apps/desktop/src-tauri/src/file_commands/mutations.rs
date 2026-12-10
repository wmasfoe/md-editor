//! # File Tree Mutations
//!
//! 提供工作区文件与目录的增、删、改、移动、路径复制以及系统级定位（在 Finder / 资源管理器中打开）。

use std::{fs, path::Path, process::Command};

use super::{
    document::write_atomically,
    path_utils::{
        canonicalize_existing_path, ensure_markdown_extension, ensure_path_inside_root,
        file_tree_relative_path, is_markdown_path, normalize_path_without_fs,
        path_is_same_or_child, path_to_string, resolve_rename_target_path, reveal_target_path,
        strip_verbatim_prefix, valid_child_name,
    },
    tree::build_markdown_folder,
    types::{CreateTreeItemKind, FileTreeMutationResult},
    workspace_access::WorkspaceAccess,
};

/// 在工作区指定父目录下创建新的 Markdown 文件或子文件夹。
#[tauri::command]
pub(crate) fn create_markdown_tree_item(
    root_path: String,
    parent_path: String,
    name: String,
    kind: CreateTreeItemKind,
) -> Result<FileTreeMutationResult, String> {
    let root = canonicalize_existing_path(&root_path, "root folder")?;
    let parent = canonicalize_existing_path(&parent_path, "parent folder")?;
    ensure_path_inside_root(&root, &parent)?;

    if !parent.is_dir() {
        return Err(format!("{} is not a folder.", parent.display()));
    }

    let path = match kind {
        CreateTreeItemKind::Markdown => {
            let path = ensure_markdown_extension(parent.join(valid_child_name(&name)?));
            if !is_markdown_path(&path) {
                return Err("Markdown files must use .md, .mdx, or .markdown.".to_string());
            }
            if path.exists() {
                return Err(format!("{} already exists.", path.display()));
            }
            write_atomically(&path, b"")?;
            path
        }
        CreateTreeItemKind::Directory => {
            let path = parent.join(valid_child_name(&name)?);
            if path.exists() {
                return Err(format!("{} already exists.", path.display()));
            }
            fs::create_dir(&path)
                .map_err(|error| format!("Failed to create folder {}: {error}", path.display()))?;
            path
        }
    };

    Ok(FileTreeMutationResult {
        folder: build_markdown_folder(&root)?,
        affected_path: Some(path_to_string(&path)),
    })
}

/// 重命名工作区中的文件或文件夹。
///
/// 扩展名规则按**当前文件类型**收敛在 [`resolve_rename_target_path`] 里：
/// Markdown 文件无扩展名时补 `.md`（给了非 Markdown 扩展名仍拒绝），图片资产必须保持自己的
/// 扩展名（无扩展名时补上原扩展名）。目录改名不带扩展名语义。
#[tauri::command]
pub(crate) fn rename_markdown_tree_item(
    root_path: String,
    path: String,
    name: String,
) -> Result<FileTreeMutationResult, String> {
    let root = canonicalize_existing_path(&root_path, "root folder")?;
    let current_path = canonicalize_existing_path(&path, "tree item")?;
    ensure_path_inside_root(&root, &current_path)?;

    if current_path == root {
        return Err("Cannot rename the opened root folder.".to_string());
    }

    let parent = current_path.parent().ok_or_else(|| {
        format!(
            "Cannot resolve parent directory for {}",
            current_path.display()
        )
    })?;
    let next_path = if current_path.is_file() {
        resolve_rename_target_path(&current_path, parent, &name)?
    } else {
        parent.join(valid_child_name(&name)?)
    };

    // 只改大小写的改名在大小写不敏感文件系统上是一次「同一位置」的重命名：
    // 目标路径看起来已存在（其实就是当前项本身），一步 rename 无法落地。
    let case_only_rename = is_case_only_path_change(&current_path, &next_path);

    if next_path.exists()
        && !(case_only_rename && is_same_directory_entry(&current_path, &next_path))
    {
        return Err(format!("{} already exists.", next_path.display()));
    }

    if case_only_rename {
        rename_through_temporary_name(&current_path, &next_path)?;
    } else {
        fs::rename(&current_path, &next_path).map_err(|error| {
            format!(
                "Failed to rename {} to {}: {error}",
                current_path.display(),
                next_path.display()
            )
        })?;
    }

    Ok(FileTreeMutationResult {
        folder: build_markdown_folder(&root)?,
        affected_path: Some(path_to_string(&next_path)),
    })
}

/// 在工作区内把文件或文件夹移动到另一个目录（只移动，不改名）。
///
/// 与 [`rename_markdown_tree_item`] 的分工：改名规则（Markdown 扩展名兜底、图片资产保持扩展名、
/// 名称合法性）只在 rename 里，移动只负责换父目录，目标同名一律拒绝，不覆盖任何用户文件。
/// 移动因此对任意扩展名都开放：搬家不应该被文件类型拦住。
#[tauri::command]
pub(crate) fn move_markdown_tree_item(
    root_path: String,
    path: String,
    parent_path: String,
) -> Result<FileTreeMutationResult, String> {
    let root = canonicalize_existing_path(&root_path, "root folder")?;
    let current_path = canonicalize_existing_path(&path, "tree item")?;
    let parent = canonicalize_existing_path(&parent_path, "parent folder")?;
    ensure_path_inside_root(&root, &current_path)?;
    ensure_path_inside_root(&root, &parent)?;

    if !root.is_dir() {
        return Err(format!("{} is not a folder.", root.display()));
    }

    if !parent.is_dir() {
        return Err(format!("{} is not a folder.", parent.display()));
    }

    if current_path == root {
        return Err("Cannot move the opened root folder.".to_string());
    }

    // 目标目录等于或位于被移动项的子树内时，移动会把它拖进它自己。
    if path_is_same_or_child(&parent, &current_path) {
        return Err(format!(
            "Cannot move {} into itself or its own subfolder {}.",
            current_path.display(),
            parent.display()
        ));
    }

    let name = current_path
        .file_name()
        .ok_or_else(|| format!("Cannot resolve the name of {}", current_path.display()))?;
    let next_path = parent.join(name);

    // 已经在该目录下：不做无意义的 rename，直接按「受影响路径仍是自己」返回。
    if next_path == current_path {
        return Ok(FileTreeMutationResult {
            folder: build_markdown_folder(&root)?,
            affected_path: Some(path_to_string(&current_path)),
        });
    }

    // 同名项已存在一律拒绝：大小写不敏感平台上的同名别名也会在这里命中。
    if next_path.exists() {
        return Err(format!("{} already exists.", next_path.display()));
    }

    fs::rename(&current_path, &next_path).map_err(|error| {
        format!(
            "Failed to move {} to {}: {error}",
            current_path.display(),
            next_path.display()
        )
    })?;

    Ok(FileTreeMutationResult {
        folder: build_markdown_folder(&root)?,
        affected_path: Some(path_to_string(&next_path)),
    })
}

/// 判断两个路径是否只有大小写差异（大小写不敏感文件系统上指向同一个目录项）。
fn is_case_only_path_change(current: &Path, next: &Path) -> bool {
    current != next && path_to_string(current).to_lowercase() == path_to_string(next).to_lowercase()
}

/// 判断两个路径是否指向同一个目录项（`A.md` 与 `a.md` 在大小写不敏感平台上同一个文件）。
///
/// 只有认出「目标就是自己」，才能把只改大小写的改名和真正的同名冲突区分开。
fn is_same_directory_entry(left: &Path, right: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (fs::metadata(left), fs::metadata(right)) {
            (Ok(left), Ok(right)) => left.dev() == right.dev() && left.ino() == right.ino(),
            _ => false,
        }
    }

    #[cfg(not(unix))]
    {
        match (fs::canonicalize(left), fs::canonicalize(right)) {
            (Ok(left), Ok(right)) => left == right,
            _ => false,
        }
    }
}

/// 只改大小写的改名：先落到同目录隐藏临时名，再从临时名落到目标名。
///
/// 临时名以 `.` 开头，目录树扫描会跳过它，用户看不到中间状态；
/// 第二步失败时把临时名改回原名，不把文件停在隐藏名上。
fn rename_through_temporary_name(current: &Path, next: &Path) -> Result<(), String> {
    let file_name = current
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or_else(|| format!("Cannot resolve the name of {}", current.display()))?;
    let temporary = current.with_file_name(format!(".{file_name}.rename-{}", std::process::id()));

    fs::rename(current, &temporary).map_err(|error| {
        format!(
            "Failed to rename {} to a temporary name: {error}",
            current.display()
        )
    })?;

    fs::rename(&temporary, next).map_err(|error| match fs::rename(&temporary, current) {
        Ok(()) => format!(
            "Failed to rename {} to {}: {error}",
            current.display(),
            next.display()
        ),
        Err(restore_error) => format!(
            "Failed to rename {} to {}: {error}; the item is left at {}: {restore_error}",
            current.display(),
            next.display(),
            temporary.display()
        ),
    })?;

    Ok(())
}

/// 从工作区删除目标文件或目录（包含其所有子项）。
#[tauri::command]
pub(crate) fn delete_markdown_tree_item(
    root_path: String,
    path: String,
) -> Result<FileTreeMutationResult, String> {
    let root = canonicalize_existing_path(&root_path, "root folder")?;
    let target = canonicalize_existing_path(&path, "tree item")?;
    ensure_path_inside_root(&root, &target)?;

    if target == root {
        return Err("Cannot delete the opened root folder.".to_string());
    }

    if target.is_dir() {
        fs::remove_dir_all(&target)
            .map_err(|error| format!("Failed to delete folder {}: {error}", target.display()))?;
    } else {
        fs::remove_file(&target)
            .map_err(|error| format!("Failed to delete file {}: {error}", target.display()))?;
    }

    Ok(FileTreeMutationResult {
        folder: build_markdown_folder(&root)?,
        affected_path: None,
    })
}

/// 复制工作区树中选中项的相对路径或绝对路径。
#[tauri::command]
pub(crate) fn copy_file_tree_path(
    root_path: String,
    path: String,
    relative: bool,
) -> Result<String, String> {
    let root = canonicalize_existing_path(&root_path, "root folder")?;
    let target = canonicalize_existing_path(&path, "tree item")?;
    ensure_path_inside_root(&root, &target)?;

    let text = if relative {
        file_tree_relative_path(&root, &target)?
    } else {
        path_to_string(&target)
    };

    Ok(text)
}

/// 在系统原生文件管理器（macOS Finder / Windows 资源管理器 / Linux 文件管理器）中定位该项。
#[tauri::command]
pub(crate) fn reveal_file_tree_item_in_finder(
    root_path: String,
    path: String,
) -> Result<(), String> {
    let root = canonicalize_existing_path(&root_path, "root folder")?;
    let target = canonicalize_existing_path(&path, "tree item")?;
    ensure_path_inside_root(&root, &target)?;

    open_with_system_default(&path_to_string(&reveal_target_path(&target)))
}

/// 检查给定路径是否存在于本地文件系统。
#[tauri::command]
pub(crate) async fn check_path_exists(path: String, workspace_root: Option<String>) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        check_path_exists_blocking(Path::new(&path), workspace_root.as_deref().map(Path::new))
    })
    .await
    .unwrap_or(false)
}

pub(super) fn check_path_exists_blocking(path: &Path, workspace_root: Option<&Path>) -> bool {
    match workspace_root {
        Some(root) => WorkspaceAccess::open(root)
            .and_then(|workspace| workspace.open_target(path))
            .is_ok(),
        None => path.exists(),
    }
}

/// 批量检查给定路径是否存在于工作区内（单次 IPC）。
///
/// 链接更新计划用它构造「映射后目标是否存在」，因此要覆盖 PDF、目录与树外附件，
/// 不能只按目录树白名单裁剪。输出与输入**等长**（重复项同值，不先去重）。
#[tauri::command]
pub(crate) async fn check_workspace_paths_exist(
    root_path: String,
    paths: Vec<String>,
) -> Vec<bool> {
    let length = paths.len();
    // 与 `read_workspace_markdown_file` 同一范式：规范化与磁盘探测都在阻塞线程池里跑。
    tauri::async_runtime::spawn_blocking(move || {
        check_workspace_paths_exist_blocking(Path::new(&root_path), &paths)
    })
    .await
    .unwrap_or_else(|error| {
        eprintln!("check_workspace_paths_exist join failed: {error}");
        vec![false; length]
    })
}

pub(super) fn check_workspace_paths_exist_blocking(
    root_path: &Path,
    paths: &[String],
) -> Vec<bool> {
    let lexical_root = normalize_path_without_fs(root_path);
    let Ok(root) = fs::canonicalize(&lexical_root).map(strip_verbatim_prefix) else {
        return vec![false; paths.len()];
    };
    let Ok(workspace) = WorkspaceAccess::open(&root) else {
        eprintln!(
            "check_workspace_paths_exist could not open workspace: {}",
            root.display()
        );
        return vec![false; paths.len()];
    };

    paths
        .iter()
        .map(|path| workspace_path_exists(&workspace, &lexical_root, &root, path))
        .collect()
}

/// 单个路径的存在性判定。
///
/// 先做**词法** root 包含判断：不存在的路径无法 canonicalize，也不能把命令变成工作区外的
/// 存在性探针。根路径的两种写法（调用方传入的、规范化后的）都接受，因为打开工作区时用户
/// 可能经由符号链接路径（macOS 的 `/var` → `/private/var`）；真实边界仍由 `WorkspaceAccess`
/// 对规范化路径复核，符号链接逃逸到 root 外一律返回 false。
fn workspace_path_exists(
    workspace: &WorkspaceAccess,
    lexical_root: &Path,
    canonical_root: &Path,
    path: &str,
) -> bool {
    let lexical = normalize_path_without_fs(Path::new(path));
    let in_scope = ensure_path_inside_root(lexical_root, &lexical).is_ok()
        || ensure_path_inside_root(canonical_root, &lexical).is_ok();
    if !in_scope {
        return false;
    }

    workspace.open_target(&lexical).is_ok()
}

/// 打开外部 URL 链接或本地目标文件。
#[tauri::command]
pub(crate) fn open_external_target(target: String) -> Result<(), String> {
    let target = target.trim();
    if target.is_empty() {
        return Err("Link target is empty.".to_string());
    }

    let resolved_target = if is_external_url(target) {
        target.to_string()
    } else {
        path_to_string(&canonicalize_existing_path(target, "linked file")?)
    };

    open_with_system_default(&resolved_target)
}

/// 判断目标字符串是否为网络外部超链接或邮件链接。
pub(crate) fn is_external_url(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")
}

/// 调用系统原生默认程序打开目标（URL 或本地路径）。
pub(crate) fn open_with_system_default(target: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = Command::new("open");
        command.arg(target);
        command
    };

    #[cfg(target_os = "windows")]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let mut command = Command::new("cmd");
        command.args(["/C", "start", "", target]);
        command.creation_flags(0x08000000);
        command
    };

    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = {
        let mut command = Command::new("xdg-open");
        command.arg(target);
        command
    };

    command
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Failed to open link target {target}: {error}"))
}
