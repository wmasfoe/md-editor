//! Bounded, read-only snapshots for desktop workspace text search.

use std::{
    fs::{self, File, Metadata},
    io::{self, Read},
    path::{Component, Path},
};

use serde::Serialize;

use crate::document_sync::content_version;

use super::{
    path_utils::{
        ensure_path_inside_root, is_markdown_path, normalize_path_without_fs,
        normalize_workspace_root_path, path_to_string, strip_verbatim_prefix,
        workspace_root_paths_match,
    },
    types::MarkdownDocumentFile,
    workspace_access::{WorkspaceAccess, WorkspaceBoundary},
};

const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum SearchSkipReason {
    Missing,
    OutsideWorkspace,
    Unsupported,
    TooLarge,
    Changed,
    InvalidUtf8,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum SearchFileRead {
    Read {
        document: MarkdownDocumentFile,
        #[serde(skip_serializing_if = "Option::is_none")]
        search_stamp: Option<String>,
    },
    Eligible {
        file_path: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        search_stamp: Option<String>,
    },
    Skipped {
        reason: SearchSkipReason,
        #[serde(skip_serializing_if = "Option::is_none")]
        file_path: Option<String>,
    },
}

#[tauri::command]
pub(crate) async fn read_workspace_search_file(
    root_path: String,
    path: String,
    metadata_only: bool,
    live_path: Option<String>,
) -> Result<SearchFileRead, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_search_file_for_live(
            Path::new(&root_path),
            Path::new(&path),
            metadata_only,
            live_path.as_deref().map(Path::new),
        )
    })
    .await
    .map_err(|error| format!("Search read join failed: {error}"))?
}

fn read_search_file_for_live(
    root: &Path,
    raw_path: &Path,
    metadata_only: bool,
    live_path: Option<&Path>,
) -> Result<SearchFileRead, String> {
    let root = normalize_path_without_fs(root);
    let path = normalize_path_without_fs(raw_path);
    if !root.is_absolute() || !path.is_absolute() || ensure_path_inside_root(&root, &path).is_err()
    {
        return skipped(SearchSkipReason::OutsideWorkspace);
    }
    if !is_markdown_path(&path) {
        return skipped(SearchSkipReason::Unsupported);
    }

    let workspace = WorkspaceAccess::open(&root).map_err(|error| {
        format!(
            "Failed to open search workspace {}: {error}",
            root.display()
        )
    })?;
    let (mut file, target) = match workspace.open_target(&path) {
        Ok(opened) => opened,
        Err(error)
            if error
                .get_ref()
                .is_some_and(|cause| cause.is::<WorkspaceBoundary>()) =>
        {
            return skipped(SearchSkipReason::OutsideWorkspace)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if let Some(file_path) = live_fallback_when_unopened(&workspace, raw_path, live_path) {
                return Ok(SearchFileRead::Eligible {
                    file_path,
                    search_stamp: None,
                });
            }
            return skipped(SearchSkipReason::Missing);
        }
        Err(error) => {
            if let Some(file_path) = live_fallback_when_unopened(&workspace, raw_path, live_path) {
                return Ok(SearchFileRead::Eligible {
                    file_path,
                    search_stamp: None,
                });
            }
            return Err(format!(
                "Failed to open search file {}: {error}",
                path.display()
            ));
        }
    };
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() || !is_markdown_path(&target) {
        return skipped(SearchSkipReason::Unsupported);
    }
    let canonical = strip_verbatim_prefix(&target);
    let file_path = path_to_string(&canonical);

    // The editor uses a canonical open path. Case folding cannot establish
    // identity on Windows directories that distinguish case.
    let overrides_disk = live_path
        .is_some_and(|path| normalize_path_without_fs(&strip_verbatim_prefix(path)) == canonical);
    if metadata_only || overrides_disk {
        if !snapshot_still_current(&workspace, &path, &file, &target, &metadata, metadata.len())? {
            return skipped(SearchSkipReason::Changed);
        }
        return Ok(SearchFileRead::Eligible {
            file_path,
            search_stamp: search_reuse_stamp(&metadata),
        });
    }
    if metadata.len() > MAX_SEARCH_FILE_BYTES {
        return skipped_target(SearchSkipReason::TooLarge, file_path);
    }

    let bytes = read_search_bytes(&mut file, metadata.len(), MAX_SEARCH_FILE_BYTES)
        .map_err(|error| format!("Failed to read search file {}: {error}", path.display()))?;
    let Some(bytes) = bytes else {
        return skipped_target(SearchSkipReason::TooLarge, file_path);
    };
    if !snapshot_still_current(
        &workspace,
        &path,
        &file,
        &target,
        &metadata,
        bytes.len() as u64,
    )? {
        return skipped(SearchSkipReason::Changed);
    }
    let Ok(markdown) = String::from_utf8(bytes) else {
        return skipped_target(SearchSkipReason::InvalidUtf8, file_path);
    };
    Ok(SearchFileRead::Read {
        search_stamp: search_reuse_stamp(&metadata),
        document: MarkdownDocumentFile {
            version: content_version(markdown.as_bytes()),
            file_path,
            markdown,
        },
    })
}

fn skipped(reason: SearchSkipReason) -> Result<SearchFileRead, String> {
    Ok(SearchFileRead::Skipped {
        reason,
        file_path: None,
    })
}

/// 当实时编辑稿的底层文件在树刷新前被删除、改名或设为不可读时，仅在满足全部安全条件时回退为实时稿：
/// 1. 已打开的工作区根句柄未发生移动；
/// 2. 请求路径与编辑器当前规范 `live_path` 精确一致（不含 `..`、不匹配别名）；
/// 3. `live_path` 严格位于已打开的工作区规范根之内；
/// 4. 从工作区根到目标路径的每个现存路径段都不是符号链接（防止悬空或被替换的越界符号链接绕过）。
fn live_fallback_when_unopened(
    workspace: &WorkspaceAccess,
    raw_path: &Path,
    live_path: Option<&Path>,
) -> Option<String> {
    workspace.verify_root_unchanged().ok()?;
    let live = live_path?;
    if !workspace_root_paths_match(raw_path, live) {
        return None;
    }
    let live_clean = normalize_workspace_root_path(live);
    let root_clean = strip_verbatim_prefix(workspace.root());
    let rel = live_clean.strip_prefix(&root_clean).ok()?;
    if rel.as_os_str().is_empty()
        || rel
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return None;
    }
    let mut cursor = root_clean;
    let mut components = rel.components().peekable();
    while let Some(component) = components.next() {
        let is_leaf = components.peek().is_none();
        cursor.push(component);
        match fs::symlink_metadata(&cursor) {
            Ok(metadata) if metadata.file_type().is_symlink() => return None,
            Ok(metadata) if is_leaf && !metadata.is_file() => return None,
            Ok(metadata) if !is_leaf && !metadata.is_dir() => return None,
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => break,
            Err(_) => return None,
        }
    }
    Some(path_to_string(&live_clean))
}

fn skipped_target(reason: SearchSkipReason, file_path: String) -> Result<SearchFileRead, String> {
    Ok(SearchFileRead::Skipped {
        reason,
        file_path: Some(file_path),
    })
}

fn read_search_bytes(reader: impl Read, size_hint: u64, limit: u64) -> io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::with_capacity((size_hint.min(limit) + 1) as usize);
    // One extra byte distinguishes an exact fit from a file that grew after the size check.
    reader.take(limit + 1).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= limit).then_some(bytes))
}

fn snapshot_still_current(
    workspace: &WorkspaceAccess,
    requested: &Path,
    file: &File,
    opened: &Path,
    before: &Metadata,
    bytes_read: u64,
) -> Result<bool, String> {
    let after = file.metadata().map_err(|error| error.to_string())?;
    if bytes_read != before.len()
        || file_stamp(before) != file_stamp(&after)
        || workspace.checked_path(file).ok().as_deref() != Some(opened)
        || fs::canonicalize(requested).ok().as_deref() != Some(opened)
    {
        return Ok(false);
    }
    // The original handle may survive an atomic replacement. Inspect the current name
    // as well. The version is still always derived from the bytes of the original handle.
    Ok(fs::metadata(opened).is_ok_and(|current| file_stamp(&after) == file_stamp(&current)))
}

fn file_stamp(metadata: &Metadata) -> impl Eq + std::fmt::Debug {
    let basic = (
        metadata.len(),
        metadata.modified().ok(),
        metadata.created().ok(),
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        (
            basic,
            metadata.dev(),
            metadata.ino(),
            metadata.ctime(),
            metadata.ctime_nsec(),
        )
    }
    #[cfg(not(unix))]
    basic
}

/// Opaque, lossless identity and change evidence for a regular Unix filesystem object.
/// Windows' portable metadata does not expose a reliable change stamp here.
#[cfg(unix)]
pub(super) fn search_reuse_stamp(metadata: &Metadata) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    // Fail closed when the filesystem supplies only coarse change times.
    (metadata.ctime_nsec() % 1_000_000 != 0).then(|| format!("{:?}", file_stamp(metadata)))
}

#[cfg(not(unix))]
pub(super) fn search_reuse_stamp(_: &Metadata) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::Cursor,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };

    struct Fixture(PathBuf);

    impl Fixture {
        fn new(name: &str) -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!("ink-workspace-search-{name}-{stamp}"));
            fs::create_dir(&path).unwrap();
            Self(fs::canonicalize(path).unwrap())
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn read_search_file(
        root: &Path,
        path: &Path,
        metadata_only: bool,
    ) -> Result<SearchFileRead, String> {
        read_search_file_for_live(root, path, metadata_only, None)
    }

    #[test]
    fn workspace_search_serializes_the_desktop_reader_contract() {
        let path = "/fixture/post.md".to_string();
        assert_eq!(
            serde_json::to_value(SearchFileRead::Eligible {
                search_stamp: None,
                file_path: path.clone()
            })
            .unwrap(),
            serde_json::json!({ "kind": "eligible", "filePath": path })
        );
        assert_eq!(
            serde_json::to_value(SearchFileRead::Skipped {
                reason: SearchSkipReason::InvalidUtf8,
                file_path: None,
            })
            .unwrap(),
            serde_json::json!({ "kind": "skipped", "reason": "invalid-utf8" })
        );
    }

    #[cfg(unix)]
    #[test]
    fn workspace_search_stamp_detects_a_replacement_with_the_same_mtime_and_size() {
        let root = Fixture::new("stamp-replacement");
        let path = root.0.join("post.md");
        let replacement = root.0.join("replacement.md");
        fs::write(&path, "before").unwrap();
        let before = fs::metadata(&path).unwrap();
        fs::write(&replacement, "change").unwrap();
        File::open(&replacement)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(before.modified().unwrap()))
            .unwrap();
        fs::rename(replacement, &path).unwrap();
        let after = fs::metadata(&path).unwrap();
        assert_eq!(before.len(), after.len());
        assert_eq!(before.modified().unwrap(), after.modified().unwrap());
        assert_ne!(file_stamp(&before), file_stamp(&after));

        let SearchFileRead::Read { search_stamp, .. } =
            read_search_file(&root.0, &path, false).unwrap()
        else {
            panic!("expected a readable file");
        };
        assert_eq!(search_stamp, search_reuse_stamp(&after));
    }

    #[test]
    fn workspace_search_reads_exact_limit_and_versions_original_bytes() {
        let root = Fixture::new("exact");
        let path = root.0.join("post.MDX");
        let mut bytes = "你好😀\r\n".as_bytes().to_vec();
        bytes.resize(MAX_SEARCH_FILE_BYTES as usize, b'x');
        fs::write(&path, &bytes).unwrap();
        let SearchFileRead::Read { document, .. } =
            read_search_file(&root.0, &path, false).unwrap()
        else {
            panic!("exact-limit MDX file must be searchable");
        };
        assert_eq!(document.markdown.as_bytes(), bytes);
        assert_eq!(document.version, content_version(&bytes));
    }

    #[test]
    fn workspace_search_caps_bytes_after_growth_before_attempting_utf8_decode() {
        let mut reader = Cursor::new("abc😀z".as_bytes());
        assert_eq!(read_search_bytes(&mut reader, 3, 4).unwrap(), None);
        assert_eq!(reader.position(), 5);
        let root = Fixture::new("limit");
        let path = root.0.join("large.mdown");
        let mut bytes = vec![b'x'; MAX_SEARCH_FILE_BYTES as usize - 1];
        bytes.extend("😀".as_bytes());
        fs::write(&path, bytes).unwrap();
        assert!(matches!(
            read_search_file(&root.0, &path, false).unwrap(),
            SearchFileRead::Skipped {
                reason: SearchSkipReason::TooLarge,
                ..
            }
        ));
        assert!(matches!(
            read_search_file(&root.0, &path, true).unwrap(),
            SearchFileRead::Eligible { .. }
        ));
        fs::write(&path, [b'a', 0xff]).unwrap();
        assert!(matches!(
            read_search_file(&root.0, &path, false).unwrap(),
            SearchFileRead::Skipped {
                reason: SearchSkipReason::InvalidUtf8,
                ..
            }
        ));
    }

    #[test]
    fn workspace_search_detects_shrink_and_replacement_of_open_handle() {
        let root = Fixture::new("mutated");
        let path = root.0.join("post.markdown");
        fs::write(&path, b"first version").unwrap();
        let workspace = WorkspaceAccess::open(&root.0).unwrap();
        let (mut file, opened) = workspace.open_target(&path).unwrap();
        let before = file.metadata().unwrap();
        fs::write(&path, b"short").unwrap();
        let read = read_search_bytes(&mut file, before.len(), MAX_SEARCH_FILE_BYTES)
            .unwrap()
            .unwrap();
        assert!(!snapshot_still_current(
            &workspace,
            &path,
            &file,
            &opened,
            &before,
            read.len() as u64
        )
        .unwrap());

        let (mut file, opened) = workspace.open_target(&path).unwrap();
        let before = file.metadata().unwrap();
        let read = read_search_bytes(&mut file, before.len(), MAX_SEARCH_FILE_BYTES)
            .unwrap()
            .unwrap();
        fs::rename(&path, root.0.join("old.markdown")).unwrap();
        fs::write(&path, b"other").unwrap();
        assert!(!snapshot_still_current(
            &workspace,
            &path,
            &file,
            &opened,
            &before,
            read.len() as u64
        )
        .unwrap());
    }

    #[test]
    fn workspace_search_rejects_non_files_and_missing_or_external_targets() {
        let root = Fixture::new("boundary");
        let outside = Fixture::new("adjacent");
        let path = root.0.join("folder.mkd");
        fs::create_dir(&path).unwrap();
        let external = outside.0.join("outside.md");
        fs::write(&external, b"private").unwrap();
        assert!(matches!(
            read_search_file(&root.0, &path, true).unwrap(),
            SearchFileRead::Skipped {
                reason: SearchSkipReason::Unsupported,
                ..
            }
        ));
        assert!(matches!(
            read_search_file(&root.0, &external, false).unwrap(),
            SearchFileRead::Skipped {
                reason: SearchSkipReason::OutsideWorkspace,
                ..
            }
        ));
        assert!(matches!(
            read_search_file(&root.0, &root.0.join("gone.md"), false).unwrap(),
            SearchFileRead::Skipped {
                reason: SearchSkipReason::Missing,
                ..
            }
        ));
        #[cfg(unix)]
        {
            let link = root.0.join("alias.md");
            std::os::unix::fs::symlink(external, &link).unwrap();
            assert!(matches!(
                read_search_file(&root.0, &link, false).unwrap(),
                SearchFileRead::Skipped {
                    reason: SearchSkipReason::OutsideWorkspace,
                    ..
                }
            ));
        }
    }

    #[cfg(unix)]
    #[test]
    fn workspace_search_alias_matches_live_handle_before_size_and_decoding() {
        let root = Fixture::new("live-alias");
        let hidden = root.0.join(".backing");
        fs::create_dir(&hidden).unwrap();
        let canonical = hidden.join("note.md");
        let alias = root.0.join("alias.md");
        std::os::unix::fs::symlink(&canonical, &alias).unwrap();
        for invalid_disk in [vec![0xff], vec![0xff; MAX_SEARCH_FILE_BYTES as usize + 1]] {
            fs::write(&canonical, invalid_disk).unwrap();
            let data = read_search_file_for_live(&root.0, &alias, false, Some(&canonical)).unwrap();
            let SearchFileRead::Eligible { file_path, .. } = data else {
                panic!("live alias must not load the disk snapshot");
            };
            assert_eq!(Path::new(&file_path), canonical);
        }
        assert_ne!(
            serde_json::to_value(read_search_file(&root.0, &alias, false).unwrap()).unwrap()
                ["kind"],
            "eligible"
        );
    }

    #[cfg(unix)]
    #[test]
    fn workspace_search_reads_literal_backslashes_and_dot_components_in_posix_names() {
        let root = Fixture::new("backslash");
        let directory = root.0.join(r"folder\..\..");
        fs::create_dir(&directory).unwrap();
        for path in [root.0.join(r"a\..\..\name.md"), directory.join("name.mdx")] {
            fs::write(&path, "needle\r\n").unwrap();
            let SearchFileRead::Read { document, .. } =
                read_search_file(&root.0, &path, false).unwrap()
            else {
                panic!("the literal name belongs to the workspace");
            };
            assert_eq!(Path::new(&document.file_path), path);
            assert_eq!(document.markdown, "needle\r\n");
        }
    }

    #[test]
    fn workspace_search_keeps_missing_or_unreadable_live_document_eligible_without_relaxing_symlinks(
    ) {
        let root = Fixture::new("live-missing");
        let live = root.0.join("active.md");
        let live_stripped = strip_verbatim_prefix(&live);
        let live_string = path_to_string(&live_stripped);
        fs::write(&live, b"initial").unwrap();
        fs::remove_file(&live).unwrap();

        // 实时编辑稿在树刷新前被删除或改名：应返回 Eligible 以便前端继续搜索内存稿。
        assert!(matches!(
            read_search_file_for_live(&root.0, &live, false, Some(&live_stripped)).unwrap(),
            SearchFileRead::Eligible { ref file_path, .. } if file_path == &live_string
        ));
        // 非实时稿缺失仍返回 Missing，不会误匹配当前实时稿。
        assert!(matches!(
            read_search_file_for_live(
                &root.0,
                &root.0.join("other.md"),
                false,
                Some(&live_stripped)
            )
            .unwrap(),
            SearchFileRead::Skipped {
                reason: SearchSkipReason::Missing,
                ..
            }
        ));
        // 带 `..` 的非规范路径不触发实时稿回退。
        // Windows 的 canonical 路径带 `\\?\` verbatim 前缀，直接对 PathBuf 调用 `join("..")`
        // 会在构造阶段折叠掉 `..`；这里用字符串构造保留该组件，确保测试真正覆盖拒绝语义。
        let sub = root.0.join("sub");
        fs::create_dir(&sub).unwrap();
        let non_canonical = PathBuf::from(format!(
            "{}{sep}sub{sep}..{sep}active.md",
            root.0.display(),
            sep = std::path::MAIN_SEPARATOR
        ));
        assert!(matches!(
            read_search_file_for_live(&root.0, &non_canonical, false, Some(&live_stripped))
                .unwrap(),
            SearchFileRead::Skipped {
                reason: SearchSkipReason::Missing,
                ..
            }
        ));
        // 即使 `live_path` 本身也带有 `..`（含中间目录存在或缺失两种情形），也必须拒绝回退。
        let missing_sub_non_canonical = PathBuf::from(format!(
            "{}{sep}missing-sub{sep}..{sep}active.md",
            root.0.display(),
            sep = std::path::MAIN_SEPARATOR
        ));
        for both_non_canonical in [&non_canonical, &missing_sub_non_canonical] {
            assert!(matches!(
                read_search_file_for_live(
                    &root.0,
                    both_non_canonical,
                    false,
                    Some(both_non_canonical)
                )
                .unwrap(),
                SearchFileRead::Skipped {
                    reason: SearchSkipReason::Missing,
                    ..
                }
            ));
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let outside = Fixture::new("live-outside");

            // 底层文件不可读（chmod 000）时仍允许前端回退搜索实时内存稿。
            fs::write(&live, b"unreadable").unwrap();
            fs::set_permissions(&live, fs::Permissions::from_mode(0o000)).unwrap();
            let unreadable_result =
                read_search_file_for_live(&root.0, &live, false, Some(&live_stripped)).unwrap();
            fs::set_permissions(&live, fs::Permissions::from_mode(0o644)).unwrap();
            fs::remove_file(&live).unwrap();
            assert!(matches!(
                unreadable_result,
                SearchFileRead::Eligible { ref file_path, .. } if file_path == &live_string
            ));

            // 悬空符号链接指向工作区外：即使 live_path 与链接路径相同也绝不回退。
            let dangling = root.0.join("dangling.md");
            std::os::unix::fs::symlink(outside.0.join("gone.md"), &dangling).unwrap();
            assert!(matches!(
                read_search_file_for_live(&root.0, &dangling, false, Some(&dangling)).unwrap(),
                SearchFileRead::Skipped {
                    reason: SearchSkipReason::Missing,
                    ..
                }
            ));

            // 指向工作区外现存文件的符号链接：必须保持 OutsideWorkspace 拒绝。
            let external = outside.0.join("secret.md");
            fs::write(&external, b"secret").unwrap();
            let escape = root.0.join("escape.md");
            std::os::unix::fs::symlink(&external, &escape).unwrap();
            assert!(matches!(
                read_search_file_for_live(&root.0, &escape, false, Some(&escape)).unwrap(),
                SearchFileRead::Skipped {
                    reason: SearchSkipReason::OutsideWorkspace,
                    ..
                }
            ));

            // 中间目录被替换成指向工作区外的符号链接：即使目标缺失也绝不回退为实时稿。
            let swapped_dir = root.0.join("swapped");
            std::os::unix::fs::symlink(&outside.0, &swapped_dir).unwrap();
            let through_symlink = swapped_dir.join("missing.md");
            assert!(matches!(
                read_search_file_for_live(&root.0, &through_symlink, false, Some(&through_symlink))
                    .unwrap(),
                SearchFileRead::Skipped {
                    reason: SearchSkipReason::Missing,
                    ..
                }
            ));
        }
    }

    #[test]
    #[ignore = "synthetic local disk benchmark"]
    fn workspace_search_bench_native_reader() {
        use std::{thread, time::Instant};

        for count in [1_000, 10_000] {
            let root = Fixture::new("bench");
            let small = vec![b'x'; 16 * 1024];
            let large = vec![b'x'; 1536 * 1024];
            let skipped = vec![b'x'; 3 * 1024 * 1024];
            let paths: Vec<_> = (0..count)
                .map(|index| {
                    let extension = if index % 2 == 0 { "md" } else { "mdx" };
                    let path = root.0.join(format!("sample-{index}.{extension}"));
                    let bytes = match index % 250 {
                        248 => &large,
                        249 => &skipped,
                        _ => &small,
                    };
                    fs::write(&path, bytes).unwrap();
                    path
                })
                .collect();
            let started = Instant::now();
            let (read_bytes, too_large) = thread::scope(|scope| {
                let workers: Vec<_> = (0..6)
                    .map(|offset| {
                        let root = &root.0;
                        let paths = &paths;
                        scope.spawn(move || {
                            let mut bytes = 0;
                            let mut too_large = 0;
                            for path in paths.iter().skip(offset).step_by(6) {
                                match read_search_file(root, path, false).unwrap() {
                                    SearchFileRead::Read { document, .. } => {
                                        bytes += document.markdown.len()
                                    }
                                    SearchFileRead::Skipped {
                                        reason: SearchSkipReason::TooLarge,
                                        ..
                                    } => too_large += 1,
                                    _ => panic!("unexpected benchmark fixture result"),
                                }
                            }
                            (bytes, too_large)
                        })
                    })
                    .collect();
                workers.into_iter().fold((0, 0), |(sum, skipped), worker| {
                    let (worker_bytes, worker_skips) = worker.join().unwrap();
                    (sum + worker_bytes, skipped + worker_skips)
                })
            });
            assert_eq!(too_large, count / 250);
            assert_eq!(
                read_bytes,
                (count - 2 * too_large) * small.len() + too_large * large.len()
            );
            println!(
                "[workspace-search-native] files={count} read_bytes={read_bytes} skipped={too_large} elapsed_ms={:.2}",
                started.elapsed().as_secs_f64() * 1000.0
            );
        }
    }
}
