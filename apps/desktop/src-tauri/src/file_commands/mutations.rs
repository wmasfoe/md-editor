//! # File Tree Mutations
//!
//! 提供工作区文件与目录的增、删、改、移动、路径复制以及系统级定位（在 Finder / 资源管理器中打开）。

use std::{
    fs::{self, File},
    io,
    path::Path,
    process::Command,
};

use super::{
    document::{temporary_save_path, write_atomically},
    path_utils::{
        canonicalize_existing_path, ensure_markdown_extension, ensure_path_inside_root,
        file_tree_relative_path, is_markdown_path, normalize_path_without_fs,
        path_is_same_or_child, path_to_string, resolve_rename_target_path, reveal_target_path,
        strip_verbatim_prefix, valid_child_name,
    },
    save_target::atomic_entry::{rename_no_replace, unlink_file},
    tree::build_markdown_folder,
    types::{CreateTreeItemKind, FileTreeMutationResult},
    workspace_access::{open_for_inspection, opened_path, WorkspaceAccess},
    write_coordination::{Affected, ProtectedPath, Route, WriteGuard},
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
    protected_paths: Option<Vec<String>>,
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

    let next = TreeMutation::prepare(
        &root,
        Path::new(&path),
        &current_path,
        Some(&next_path),
        protected_paths.as_deref(),
    )?;
    let (next_route, next_parent) = next.destination.as_ref().expect("rename has a destination");
    if next_route.is_present() {
        let case_only = is_case_only_path_change(&current_path, &next_path)
            && is_same_directory_entry(&current_path, &next_path);
        if !case_only {
            return Err(format!("{} already exists.", next_path.display()));
        }
        rename_through_temporary_name(&next.source_parent, &current_path, &next_path)?;
    } else {
        rename_no_replace(&next.source_parent, &current_path, next_parent, &next_path).map_err(
            |error| {
                format!(
                    "Failed to rename {} to {}: {error}",
                    current_path.display(),
                    next_path.display()
                )
            },
        )?;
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
    protected_paths: Option<Vec<String>>,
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

    let edit = TreeMutation::prepare(
        &root,
        Path::new(&path),
        &current_path,
        Some(&next_path),
        protected_paths.as_deref(),
    )?;
    let (next_route, next_parent) = edit.destination.as_ref().expect("move has a destination");
    if next_route.is_present() {
        return Err(format!("{} already exists.", next_path.display()));
    }
    rename_no_replace(&edit.source_parent, &current_path, next_parent, &next_path).map_err(
        |error| {
            format!(
                "Failed to move {} to {}: {error}",
                current_path.display(),
                next_path.display()
            )
        },
    )?;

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
    matches!((fs::canonicalize(left), fs::canonicalize(right)), (Ok(left), Ok(right)) if left == right)
}

/// Keep case-only changes from replacing a different directory entry on any retry.
fn rename_through_temporary_name(parent: &File, current: &Path, next: &Path) -> Result<(), String> {
    let temporary = temporary_save_path(&current.with_file_name("inkpoint-tree"))?;
    rename_no_replace(parent, current, parent, &temporary)
        .map_err(|error| format!("Failed to stage rename of {}: {error}", current.display()))?;
    rename_no_replace(parent, &temporary, parent, next).map_err(|error| {
        match rename_no_replace(parent, &temporary, parent, current) {
            Ok(()) => format!(
                "Failed to rename {} to {}: {error}",
                current.display(),
                next.display()
            ),
            Err(restore) => format!(
                "Failed to rename {} to {}: {error}. Original retained at {}: {restore}",
                current.display(),
                next.display(),
                temporary.display()
            ),
        }
    })
}

struct TreeMutation {
    _coordination: WriteGuard,
    source_parent: File,
    source: Route,
    destination: Option<(Route, File)>,
    #[cfg(windows)]
    _ancestors: Vec<File>,
}

impl TreeMutation {
    fn prepare(
        root: &Path,
        requested: &Path,
        source: &Path,
        destination: Option<&Path>,
        protected_paths: Option<&[String]>,
    ) -> Result<Self, String> {
        Self::open(
            root,
            requested,
            source,
            destination,
            protected_paths.unwrap_or_default(),
        )
        .map_err(|error| error.to_string())
    }

    fn open(
        root: &Path,
        requested: &Path,
        source: &Path,
        destination: Option<&Path>,
        protected_paths: &[String],
    ) -> io::Result<Self> {
        let workspace = WorkspaceAccess::open(root)?;
        let supplied = Route::inspect(requested)?;
        let source_route = Route::inspect(source)?;
        let source_parent = checked_parent(&workspace, source)?;
        let destination_route = destination.map(Route::inspect).transpose()?;
        let destination_parent = destination
            .map(|path| checked_parent(&workspace, path))
            .transpose()?;
        let paths: Vec<_> = [&supplied, &source_route]
            .into_iter()
            .chain(destination_route.iter())
            .collect();
        let coordination = WriteGuard::acquire(&paths)?;
        let affected: Vec<_> = paths
            .into_iter()
            .map(|route| Affected {
                route,
                descendants: source_route.is_dir,
            })
            .collect();
        let protected = protected_paths
            .iter()
            .map(|path| ProtectedPath::capture(Path::new(path)))
            .collect::<io::Result<Vec<_>>>()?;
        coordination.protect_check(&affected, &protected, None)?;
        #[cfg(windows)]
        let ancestors = {
            use super::save_target::atomic_entry::pin_ancestors;
            let mut pinned = pin_ancestors(&opened_path(&source_parent)?)?;
            if let Some(parent) = &destination_parent {
                pinned.extend(pin_ancestors(&opened_path(parent)?)?);
            }
            pinned
        };
        if !supplied.same_identity(&source_route) {
            return Err(io::Error::other("tree-source-changed"));
        }
        supplied.still_current(requested)?;
        source_route.still_current(source)?;
        workspace.checked_path(&source_parent)?;
        if let Some((path, (route, parent))) =
            destination.zip(destination_route.as_ref().zip(destination_parent.as_ref()))
        {
            route.still_current(path)?;
            workspace.checked_path(parent)?;
        }
        Ok(Self {
            _coordination: coordination,
            source_parent,
            source: source_route,
            destination: destination_route.zip(destination_parent),
            #[cfg(windows)]
            _ancestors: ancestors,
        })
    }
}

fn checked_parent(workspace: &WorkspaceAccess, path: &Path) -> io::Result<File> {
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let parent = open_for_inspection(parent)?;
    workspace.checked_path(&parent)?;
    Ok(parent)
}

/// 从工作区删除目标文件或目录（包含其所有子项）。
#[tauri::command]
pub(crate) fn delete_markdown_tree_item(
    root_path: String,
    path: String,
    protected_paths: Option<Vec<String>>,
) -> Result<FileTreeMutationResult, String> {
    let root = canonicalize_existing_path(&root_path, "root folder")?;
    let target = canonicalize_existing_path(&path, "tree item")?;
    ensure_path_inside_root(&root, &target)?;

    if target == root {
        return Err("Cannot delete the opened root folder.".to_string());
    }

    let edit = TreeMutation::prepare(
        &root,
        Path::new(&path),
        &target,
        None,
        protected_paths.as_deref(),
    )?;
    if edit.source.is_dir {
        // Detach the directory in one operation. A recursive removal can partially
        // succeed on a permission error, so it must not run against the live name.
        let hidden = temporary_save_path(&target.with_file_name("inkpoint-tree"))?;
        rename_no_replace(&edit.source_parent, &target, &edit.source_parent, &hidden)
            .map_err(|error| format!("Failed to delete {}: {error}", target.display()))?;
        let scoped_hidden = opened_path(&edit.source_parent)
            .map(|parent| parent.join(hidden.file_name().expect("temporary entry has a name")));
        if let Err(error) = scoped_hidden.and_then(|path| {
            if !Route::inspect(&path)?.same_identity(&edit.source) {
                return Err(io::Error::other("staged directory changed"));
            }
            fs::remove_dir_all(path)
        }) {
            eprintln!(
                "Deleted directory left cleanup data at {}: {error}",
                hidden.display()
            );
        }
    } else {
        unlink_file(&edit.source_parent, &target)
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
