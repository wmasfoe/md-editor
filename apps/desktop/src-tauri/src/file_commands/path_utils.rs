//! # Path Utilities
//!
//! 提供跨平台路径规范化、相对路径计算、安全根目录边界检查及文件名校验。

use std::{
    fs,
    path::{Path, PathBuf},
};

/// 文件识别与原生打开/保存对话框共用，避免文件关联支持的格式在对话框中被隐藏。
pub(crate) const MARKDOWN_EXTENSIONS: &[&str] = &["md", "mdx", "markdown", "mdown", "mkd"];

/// 检查路径是否为 Markdown 文件格式，包含安装包声明的所有 Markdown 扩展名。
pub(crate) fn is_markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            MARKDOWN_EXTENSIONS
                .iter()
                .any(|supported| extension.eq_ignore_ascii_case(supported))
        })
}

/// 检查路径是否为 CSS 文件格式（.css）。
pub(crate) fn is_css_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|extension| extension.to_str())
            .map(|extension| extension.to_ascii_lowercase())
            .as_deref(),
        Some("css")
    )
}

/// 文件树可列出的图像资产扩展名（小写），与 [`is_image_asset_path`] 共用同一张表。
pub(crate) const IMAGE_ASSET_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "svg"];

/// 检查路径是否属于支持的图像媒体资产。
pub(crate) fn is_image_asset_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            IMAGE_ASSET_EXTENSIONS
                .iter()
                .any(|supported| extension.eq_ignore_ascii_case(supported))
        })
}

/// 获取目录或文件的友好名称字符串。
pub(crate) fn folder_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

/// 将 Path 转为标准无损 UTF-8 字符串。
pub(crate) fn path_to_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// 去除 Windows 路径中的扩展长度前缀（`\\?\` 或 `\\?\UNC\`），转换为标准 DOS/UNC 路径。
///
/// 仅剥离可等价还原为标准 DOS（`\\?\C:...`）或 UNC（`\\?\UNC\...`）的前缀，
/// 避免误伤 `\\?\Volume{...}\` 等无法去掉前缀的设备路径。
pub(crate) fn strip_verbatim_prefix<P: AsRef<Path>>(path: P) -> PathBuf {
    let path = path.as_ref();
    let s = path.to_string_lossy();
    if s.get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(r"\\?\UNC\"))
    {
        PathBuf::from(format!(r"\\{}", &s[8..]))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            PathBuf::from(rest)
        } else {
            path.to_path_buf()
        }
    } else {
        path.to_path_buf()
    }
}

/// 统一工作区根路径表示：剥离 Windows `\\?\` / `\\?\UNC\` verbatim 前缀，
/// 不折叠 `..`、不忽略大小写、不解析符号链接。
pub(crate) fn normalize_workspace_root_path<P: AsRef<Path>>(path: P) -> PathBuf {
    strip_verbatim_prefix(path)
}

/// 判断两个工作区根路径是否指向同一个规范根路径。
///
/// 在剥离 Windows verbatim 前缀后按路径组件精确比较，保留大小写敏感性与 `..` 拒绝语义。
pub(crate) fn workspace_root_paths_match<A: AsRef<Path>, B: AsRef<Path>>(a: A, b: B) -> bool {
    normalize_workspace_root_path(a) == normalize_workspace_root_path(b)
}

/// 计算目标路径相对于工作区根目录的相对路径。
pub(crate) fn file_tree_relative_path(root: &Path, path: &Path) -> Result<String, String> {
    let root = strip_verbatim_prefix(root);
    let path = strip_verbatim_prefix(path);

    #[cfg(target_os = "windows")]
    {
        let root_components: Vec<_> = root.components().collect();
        let path_components: Vec<_> = path.components().collect();
        if path_components.len() >= root_components.len() {
            let is_prefix = root_components
                .iter()
                .zip(path_components.iter())
                .all(|(r, p)| {
                    r.as_os_str()
                        .to_string_lossy()
                        .eq_ignore_ascii_case(&p.as_os_str().to_string_lossy())
                });
            if is_prefix {
                let remaining_comps = &path_components[root_components.len()..];
                let joined = remaining_comps
                    .iter()
                    .map(|component| component.as_os_str().to_string_lossy())
                    .collect::<Vec<_>>()
                    .join("/");
                return Ok(joined);
            }
        }
    }

    let rel = path.strip_prefix(&root).map_err(|error| {
        format!(
            "Failed to compute path for {} relative to {}: {error}",
            path.display(),
            root.display()
        )
    })?;

    Ok(rel
        .components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/"))
}

/// 计算在文件管理器中定位时的目标路径（如果是文件则定位到其父目录）。
pub(crate) fn reveal_target_path(path: &Path) -> PathBuf {
    if path.is_dir() {
        path.to_path_buf()
    } else {
        path.parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| path.to_path_buf())
    }
}

/// 将给定路径规范化解析为存在且合法的绝对路径，并去除 Windows 平台的 `\\?\` 扩展前缀。
pub(crate) fn canonicalize_existing_path(path: &str, label: &str) -> Result<PathBuf, String> {
    let canonical = fs::canonicalize(path)
        .map_err(|error| format!("Failed to resolve {label} {path}: {error}"))?;
    Ok(strip_verbatim_prefix(canonical))
}

/// 安全审计：确保目标路径位于已打开的工作区根目录内，防止路径遍历攻击。
pub(crate) fn ensure_path_inside_root(root: &Path, path: &Path) -> Result<(), String> {
    let root = strip_verbatim_prefix(root);
    let path = strip_verbatim_prefix(path);

    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        let root_components: Vec<&OsStr> = root.components().map(|c| c.as_os_str()).collect();
        let path_components: Vec<&OsStr> = path.components().map(|c| c.as_os_str()).collect();

        if path_components.len() >= root_components.len() {
            let matches = root_components
                .iter()
                .zip(path_components.iter())
                .all(|(r, p)| {
                    r.to_string_lossy()
                        .eq_ignore_ascii_case(&p.to_string_lossy())
                });
            if matches {
                return Ok(());
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if path.starts_with(&root) {
            return Ok(());
        }
    }

    Err(format!(
        "{} is outside opened folder {}.",
        path.display(),
        root.display()
    ))
}

/// 判断 `path` 是否等于 `ancestor` 或位于其子树内。
///
/// 与 [`ensure_path_inside_root`] 共用同一套平台边界语义（Windows 大小写不敏感），
/// 只是把「是否越界」的错误换成布尔判断，供「不能移动到自身子树」这类校验复用。
pub(crate) fn path_is_same_or_child(path: &Path, ancestor: &Path) -> bool {
    ensure_path_inside_root(ancestor, path).is_ok()
}

/// 校验新建子项的文件名或目录名是否合法（非空、非相对导航符号、不含路径分隔符）。
pub(crate) fn valid_child_name(name: &str) -> Result<&str, String> {
    let trimmed = name.trim();

    if trimmed.is_empty() {
        return Err("Name cannot be empty.".to_string());
    }

    if trimmed == "." || trimmed == ".." || trimmed.contains('/') || trimmed.contains('\\') {
        return Err("Name must be a single file or folder name.".to_string());
    }

    Ok(trimmed)
}

/// 确保路径具有 Markdown 扩展名（若无扩展名则默认追加 `.md`）。
pub(crate) fn ensure_markdown_extension(path: PathBuf) -> PathBuf {
    if path.extension().is_none() {
        path.with_extension("md")
    } else {
        path
    }
}

/// 按**当前文件类型**决定重命名目标路径的扩展名规则。
///
/// - Markdown：与新建文件一致，无扩展名补 `.md`，非 Markdown 扩展名拒绝；
/// - 图片资产：保持自己的扩展名（见 [`keep_image_asset_extension`]）；
/// - 其它类型：拒绝。文件树目前列不出这类文件，这里是防御性分支——否则任意文件都能被
///   改名成 `.md` 混进文档列表。
///
/// 规则按**当前路径**分类而不是按调用方传入的类型：扩展名策略必须由磁盘上的真实类型决定，
/// 否则前端一个错误的 kind 就能把图片改成 `.md`。
pub(crate) fn resolve_rename_target_path(
    current: &Path,
    parent: &Path,
    name: &str,
) -> Result<PathBuf, String> {
    let candidate = parent.join(valid_child_name(name)?);

    if is_markdown_path(current) {
        let path = ensure_markdown_extension(candidate);
        if !is_markdown_path(&path) {
            return Err("Markdown files must use .md, .mdx, or .markdown.".to_string());
        }
        return Ok(path);
    }

    if is_image_asset_path(current) {
        // `is_image_asset_path` 已保证扩展名是受支持的 UTF-8 字符串。
        if let Some(extension) = current.extension().and_then(|extension| extension.to_str()) {
            return keep_image_asset_extension(candidate, extension);
        }
    }

    Err("Only Markdown files and image assets can be renamed here.".to_string())
}

/// 图片资产改名时保持自己的扩展名。
///
/// - 新名字没有扩展名：补上**当前文件**的扩展名（`photo` → `photo.png`）；
/// - 新名字有扩展名：必须与当前扩展名大小写不敏感地相同（`a.PNG` 允许，`png` → `jpg` 拒绝）。
///
/// 换类型会让「内容是 PNG、名字是 .svg」这种坏图进入工作区，而改名不会转换内容，
/// 所以这里只做「保持」，不做格式转换。
///
/// 空扩展名（`cover.` 这种多打了一个点的名字）按「没有扩展名」处理：`Path::extension()` 对它
/// 返回 `Some("")`，当成换类型去拒绝会变成「你换了格式」的错误指责，而用户只是多打了一个点。
fn keep_image_asset_extension(
    candidate: PathBuf,
    current_extension: &str,
) -> Result<PathBuf, String> {
    let candidate_extension = candidate
        .extension()
        .and_then(|extension| extension.to_str())
        .filter(|extension| !extension.is_empty());

    match candidate_extension {
        // `with_extension` 对 `cover.` 给出 `cover.png`：丢掉多余的尾点再补扩展名。
        None => Ok(candidate.with_extension(current_extension)),
        Some(extension) if extension.eq_ignore_ascii_case(current_extension) => Ok(candidate),
        Some(_) => Err(format!(
            "Images must keep their file extension (.{current_extension})."
        )),
    }
}

/// 不访问真实文件系统的前提下，纯逻辑折叠 `.` 和 `..` 路径分量。
pub(crate) fn normalize_path_without_fs(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();

    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }

    normalized
}

/// 计算两个绝对或相对路径之间的相对导航路径。
pub(crate) fn relative_path_between(base: &Path, target: &Path) -> PathBuf {
    let base_norm = normalize_path_without_fs(base);
    let target_norm = normalize_path_without_fs(target);
    let base_comps: Vec<_> = base_norm.components().collect();
    let target_comps: Vec<_> = target_norm.components().collect();

    // 如果前缀或根不同（如 Windows 上不同盘符 C: vs D:），直接返回 target_norm
    if !base_comps.is_empty() && !target_comps.is_empty() && base_comps[0] != target_comps[0] {
        return target_norm;
    }

    let mut common = 0;
    while common < base_comps.len()
        && common < target_comps.len()
        && base_comps[common] == target_comps[common]
    {
        common += 1;
    }

    let mut rel = PathBuf::new();
    for _ in common..base_comps.len() {
        rel.push("..");
    }
    for comp in &target_comps[common..] {
        rel.push(comp.as_os_str());
    }
    rel
}

#[allow(dead_code)]
pub(crate) fn markdown_relative_path(root: &Path, path: &Path) -> Result<String, String> {
    markdown_relative_path_with_preference(root, path, "")
}

/// 根据用户偏好的路径模式（如 `./assets`）计算相对路径并格式化。
pub(crate) fn markdown_relative_path_with_preference(
    root: &Path,
    path: &Path,
    pattern: &str,
) -> Result<String, String> {
    let rel = relative_path_between(root, path);
    let joined = rel
        .components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/");

    // 如果用户显式配置以 ./ 开头，且相对路径没有以 ./ 或 ../ 开头，则保留 ./ 前缀
    let clean_pattern = pattern.replace('\\', "/");
    if clean_pattern.starts_with("./") && !joined.starts_with("./") && !joined.starts_with("../") {
        Ok(format!("./{joined}"))
    } else {
        Ok(joined)
    }
}
