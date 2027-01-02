use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use crate::document_sync::content_version;
use crate::save_runtime::{SaveCommitResult, SaveWarning};

#[cfg(unix)]
use super::document::are_document_paths_equivalent_blocking;
use super::{
    assets::{
        inspect_markdown_link_targets_blocking, link_href_to_path, markdown_heading_context,
        LinkTargetProbeRequest,
    },
    bulk_edit::{
        apply_workspace_text_edits, apply_workspace_text_edits_blocking,
        apply_workspace_text_edits_with, prepare_workspace_text_edit_blocking, WorkspaceTextEdit,
    },
    document::{
        commit_markdown_save_with, read_workspace_markdown_file_blocking, write_atomically,
    },
    mutations::{
        check_path_exists_blocking, check_workspace_paths_exist,
        check_workspace_paths_exist_blocking, create_markdown_tree_item, move_markdown_tree_item,
        rename_markdown_tree_item,
    },
    path_utils::{
        file_tree_relative_path, markdown_relative_path, markdown_relative_path_with_preference,
        path_to_string, reveal_target_path,
    },
    tree::build_markdown_folder,
    types::{CreateTreeItemKind, MarkdownFileTreeNode, MarkdownFileTreeNodeKind},
    workspace_access::WorkspaceAccess,
};

#[test]
fn batch_link_probe_reads_unicode_markdown_once_and_preserves_missing_status() {
    let root = unique_test_directory("batch-link-probe");
    fs::create_dir_all(&root).unwrap();
    let path = root.join("设计.md");
    fs::write(&path, "# API\n\nA body").unwrap();
    let missing = root.join("missing.md");
    let invalid_utf8 = root.join("invalid.md");
    fs::write(&invalid_utf8, [0xff, 0xfe]).unwrap();
    let result = inspect_markdown_link_targets_blocking(
        vec![
            LinkTargetProbeRequest {
                path: path.to_string_lossy().into_owned(),
                include_headings: true,
            },
            LinkTargetProbeRequest {
                path: path.to_string_lossy().into_owned(),
                include_headings: false,
            },
            LinkTargetProbeRequest {
                path: missing.to_string_lossy().into_owned(),
                include_headings: false,
            },
            LinkTargetProbeRequest {
                path: invalid_utf8.to_string_lossy().into_owned(),
                include_headings: false,
            },
        ],
        None,
    );
    let found = result.get(&path.to_string_lossy().to_string()).unwrap();
    assert!(found.exists);
    assert_eq!(found.heading_lines.as_deref(), Some("# API"));
    assert!(!found.access_error);
    let absent = result.get(&missing.to_string_lossy().to_string()).unwrap();
    assert!(!absent.exists);
    assert!(!absent.access_error);
    let invalid = result
        .get(&invalid_utf8.to_string_lossy().to_string())
        .unwrap();
    assert!(invalid.exists);
    assert!(invalid.heading_lines.is_none());
    assert!(!invalid.access_error);
    let anchored_invalid = inspect_markdown_link_targets_blocking(
        vec![LinkTargetProbeRequest {
            path: invalid_utf8.to_string_lossy().into_owned(),
            include_headings: true,
        }],
        None,
    );
    assert!(anchored_invalid[&invalid_utf8.to_string_lossy().to_string()].access_error);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn link_probe_returns_only_heading_lines_from_large_markdown_body() {
    let root = unique_test_directory("link-probe-headings");
    fs::create_dir_all(&root).unwrap();
    let path = root.join("guide.md");
    let body = "body text ".repeat(100_000);
    fs::write(&path, format!("# Guide\n\n## API Reference\n\n{body}")).unwrap();
    let result = inspect_markdown_link_targets_blocking(
        vec![LinkTargetProbeRequest {
            path: path.to_string_lossy().into_owned(),
            include_headings: true,
        }],
        Some(&root),
    );
    assert_eq!(
        result[&path.to_string_lossy().to_string()]
            .heading_lines
            .as_deref(),
        Some("# Guide\n# API Reference")
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn markdown_heading_context_preserves_js_cross_line_and_whitespace_heading_matches() {
    let markdown = "##\n\n  Cross Line\n##   Trailing spaces   \n#\u{FEFF}Bom\n###Not a heading\n";
    assert_eq!(
        markdown_heading_context(markdown),
        "# Cross Line\n# Trailing spaces   \n# Bom"
    );
    assert_eq!(
        markdown_heading_context("##\u{2028}\nTitle\r\n# \r\nNext"),
        "# Title\n# Next"
    );
}

#[test]
fn folder_tree_keeps_empty_directories_visible() {
    let root = unique_test_directory("empty-directories-visible");
    fs::create_dir_all(root.join("drafts")).unwrap();
    fs::write(root.join("notes.txt"), "not markdown").unwrap();

    let folder = build_markdown_folder(&root).unwrap();
    let children = folder.tree.children.as_deref().unwrap();

    assert!(children.iter().any(|child| {
        child.name == "drafts" && matches!(child.kind, MarkdownFileTreeNodeKind::Directory)
    }));
    assert!(!children.iter().any(|child| child.name == "notes.txt"));

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn folder_tree_recognizes_supported_markdown_extensions() {
    let root = unique_test_directory("markdown-extensions");
    fs::create_dir_all(&root).unwrap();
    let names = ["a.md", "b.MDX", "c.markdown", "d.mdown", "e.MKD"];
    for name in names {
        fs::write(root.join(name), "# Markdown").unwrap();
    }
    fs::write(root.join("notes.txt"), "not markdown").unwrap();

    let folder = build_markdown_folder(&root).unwrap();
    let children = folder.tree.children.as_deref().unwrap();
    assert_eq!(children.len(), names.len());
    for name in names {
        assert!(children.iter().any(|child| {
            child.name == name && matches!(child.kind, MarkdownFileTreeNodeKind::Markdown)
        }));
    }

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn folder_tree_exposes_change_tokens_for_markdown_files() {
    let root = unique_test_directory("tree-change-tokens");
    fs::create_dir_all(root.join("drafts")).unwrap();
    let path = root.join("notes.md");
    fs::write(&path, "# Notes\n").unwrap();

    let folder = build_markdown_folder(&root).unwrap();
    let children = folder.tree.children.as_deref().unwrap();
    let markdown = children
        .iter()
        .find(|child| child.name == "notes.md")
        .unwrap();

    assert!(markdown.mtime_ms.is_some());
    assert_eq!(markdown.size, Some(fs::metadata(&path).unwrap().len()));

    // 目录节点不带令牌：索引只关心文件内容是否变化。
    let drafts = children
        .iter()
        .find(|child| child.name == "drafts")
        .unwrap();
    assert!(drafts.mtime_ms.is_none());
    assert!(drafts.size.is_none());

    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn folder_tree_does_not_follow_symlinked_directories() {
    let root = unique_test_directory("tree-symlink-directory");
    let outside = unique_test_directory("tree-symlink-outside");
    fs::create_dir_all(root.join("real")).unwrap();
    fs::write(root.join("real/inside.md"), "# Inside\n").unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.md"), "# Secret\n").unwrap();
    // 指向工作区外的目录，以及指回工作区根形成环的目录：都不跟随。
    std::os::unix::fs::symlink(&outside, root.join("external")).unwrap();
    std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();

    let folder = build_markdown_folder(&root).unwrap();
    let children = folder.tree.children.as_deref().unwrap();

    assert!(children.iter().any(|child| child.name == "real"));
    assert!(!children.iter().any(|child| child.name == "external"));
    assert!(!children.iter().any(|child| child.name == "loop"));

    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(outside).unwrap();
}

#[test]
fn folder_tree_stops_at_the_depth_limit() {
    let root = unique_test_directory("tree-depth-limit");
    let mut path = root.clone();
    for index in 0..36 {
        path = path.join(format!("d{index}"));
    }
    fs::create_dir_all(&path).unwrap();
    fs::write(path.join("deep.md"), "# Deep\n").unwrap();

    let folder = build_markdown_folder(&root).unwrap();
    let mut names = Vec::new();
    collect_markdown_names(&folder.tree, &mut names);

    assert!(names.is_empty());
    let mut boundary = &folder.tree;
    while let Some([child]) = boundary.children.as_deref() {
        boundary = child;
    }
    assert_eq!(boundary.name, "d31");
    assert!(boundary.children.is_none());
    assert!(serde_json::to_value(boundary).unwrap()["children"].is_null());

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn creating_directory_returns_refreshed_tree_with_new_empty_directory() {
    let root = unique_test_directory("create-directory-tree-refresh");
    fs::create_dir_all(&root).unwrap();

    let result = create_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root),
        "drafts".to_string(),
        CreateTreeItemKind::Directory,
    )
    .unwrap();
    let children = result.folder.tree.children.as_deref().unwrap();

    let drafts = children
        .iter()
        .find(|child| child.name == "drafts")
        .unwrap();
    assert!(matches!(drafts.kind, MarkdownFileTreeNodeKind::Directory));
    assert!(matches!(drafts.children.as_deref(), Some([])));

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn markdown_relative_path_uses_custom_assets_directory() {
    let root = Path::new("/notes/post");
    let image = root.join("images/pasted.png");

    assert_eq!(
        markdown_relative_path(root, &image).unwrap(),
        "images/pasted.png"
    );
    assert_eq!(
        markdown_relative_path_with_preference(root, &image, "./images").unwrap(),
        "./images/pasted.png"
    );
}

#[test]
fn markdown_relative_path_handles_parent_directory() {
    let root = Path::new("/notes/post");
    let image = Path::new("/notes/images/pasted.png");

    assert_eq!(
        markdown_relative_path_with_preference(root, image, "../images").unwrap(),
        "../images/pasted.png"
    );
}

#[test]
fn file_tree_relative_path_is_based_on_opened_folder() {
    let root = Path::new("/notes/book");
    let target = root.join("drafts/chapter-1.md");

    assert_eq!(
        file_tree_relative_path(root, &target).unwrap(),
        "drafts/chapter-1.md"
    );
}

#[test]
fn reveal_target_path_opens_parent_for_files() {
    let root = unique_test_directory("reveal-target-parent");
    fs::create_dir_all(root.join("drafts")).unwrap();
    let file = root.join("drafts/chapter-1.md");
    fs::write(&file, "# Chapter").unwrap();

    assert_eq!(reveal_target_path(&file), root.join("drafts"));
    assert_eq!(
        reveal_target_path(&root.join("drafts")),
        root.join("drafts")
    );

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn link_href_to_path_strips_suffixes_and_decodes_spaces() {
    assert_eq!(
        link_href_to_path("<docs/my%20post.md>?preview=true#intro").unwrap(),
        PathBuf::from("docs/my post.md")
    );
}

#[test]
fn file_url_link_href_keeps_platform_absolute_path() {
    #[cfg(target_os = "windows")]
    assert_eq!(
        link_href_to_path("file:///C:/notes/post.md").unwrap(),
        PathBuf::from("C:/notes/post.md")
    );

    #[cfg(not(target_os = "windows"))]
    assert_eq!(
        link_href_to_path("file:///Users/me/notes/post.md").unwrap(),
        PathBuf::from("/Users/me/notes/post.md")
    );
}

#[test]
fn atomic_save_ignores_stale_fixed_process_temp_file() {
    let root = unique_test_directory("atomic-save-stale-temp");
    fs::create_dir_all(&root).unwrap();
    let path = root.join("post.md");
    let stale_temp = root.join(format!(".post.md.tmp-{}", std::process::id()));
    fs::write(&path, "old").unwrap();
    fs::write(&stale_temp, "stale").unwrap();

    write_atomically(&path, b"new").unwrap();

    assert_eq!(fs::read_to_string(&path).unwrap(), "new");
    assert_eq!(fs::read_to_string(&stale_temp).unwrap(), "stale");

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn markdown_commit_renames_synced_bytes_before_reporting_scope_warning() {
    let root = unique_test_directory("ordered-markdown-warning");
    fs::create_dir_all(&root).unwrap();
    let path = root.join("post.md");
    fs::write(&path, "old").unwrap();

    let result = commit_markdown_save_with(
        &path,
        None,
        b"new\n",
        |file| file.sync_all(),
        |temporary, target| fs::rename(temporary, target),
        |_| Err("scope unavailable".to_string()),
    );

    assert_eq!(fs::read_to_string(&path).unwrap(), "new\n");
    assert!(matches!(
        result,
        SaveCommitResult::Committed { warnings, .. }
            if warnings == vec![SaveWarning {
                code: "asset-directory-registration-failed",
                message: "scope unavailable".to_string(),
            }]
    ));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn markdown_temp_sync_failure_preserves_existing_target_bytes() {
    let root = unique_test_directory("ordered-markdown-sync-failure");
    fs::create_dir_all(&root).unwrap();
    let path = root.join("post.md");
    fs::write(&path, "old").unwrap();

    let result = commit_markdown_save_with(
        &path,
        None,
        b"new\n",
        |_| Err(std::io::Error::other("sync failed")),
        |temporary, target| fs::rename(temporary, target),
        |_| Ok(()),
    );

    assert_eq!(fs::read_to_string(&path).unwrap(), "old");
    assert!(matches!(
        result,
        SaveCommitResult::Failed {
            phase: "temp-sync",
            ..
        }
    ));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn markdown_rename_failure_preserves_existing_target_bytes() {
    let root = unique_test_directory("ordered-markdown-rename-failure");
    fs::create_dir_all(&root).unwrap();
    let path = root.join("post.md");
    fs::write(&path, "old").unwrap();

    let result = commit_markdown_save_with(
        &path,
        None,
        b"new\n",
        |file| file.sync_all(),
        |_, _| Err(std::io::Error::other("rename failed")),
        |_| Ok(()),
    );

    assert_eq!(fs::read_to_string(&path).unwrap(), "old");
    assert!(matches!(
        result,
        SaveCommitResult::Failed {
            phase: "rename",
            ..
        }
    ));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn markdown_temp_write_failure_preserves_existing_target_bytes() {
    let root = unique_test_directory("ordered-markdown-write-failure");
    fs::create_dir_all(&root).unwrap();
    let parent_file = root.join("not-a-directory");
    fs::write(&parent_file, "parent").unwrap();
    let path = parent_file.join("post.md");

    let result = commit_markdown_save_with(
        &path,
        None,
        b"new\n",
        |file| file.sync_all(),
        |temporary, target| fs::rename(temporary, target),
        |_| Ok(()),
    );

    assert!(matches!(
        result,
        SaveCommitResult::Failed {
            phase: "temp-write",
            ..
        }
    ));
    assert_eq!(fs::read_to_string(&parent_file).unwrap(), "parent");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn markdown_commit_refuses_to_overwrite_a_changed_target() {
    let root = unique_test_directory("ordered-markdown-conflict-changed");
    fs::create_dir_all(&root).unwrap();
    let path = root.join("post.md");
    fs::write(&path, "external edit\n").unwrap();
    let baseline = content_version(b"observed baseline\n");

    let result = commit_markdown_save_with(
        &path,
        Some(&baseline),
        b"draft\n",
        |file| file.sync_all(),
        |temporary, target| fs::rename(temporary, target),
        |_| Ok(()),
    );

    // 外部改动必须完整保留：冲突路径下不写任何字节，也不留下临时文件。
    assert_eq!(fs::read_to_string(&path).unwrap(), "external edit\n");
    assert!(matches!(
        result,
        SaveCommitResult::Conflict {
            reason: "target-changed",
            ..
        }
    ));
    assert_no_temporary_files(&root);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn markdown_commit_refuses_to_recreate_a_deleted_target() {
    let root = unique_test_directory("ordered-markdown-conflict-missing");
    fs::create_dir_all(&root).unwrap();
    let path = root.join("post.md");

    let result = commit_markdown_save_with(
        &path,
        Some(&content_version(b"observed baseline\n")),
        b"draft\n",
        |file| file.sync_all(),
        |temporary, target| fs::rename(temporary, target),
        |_| Ok(()),
    );

    assert!(!path.exists());
    assert!(matches!(
        result,
        SaveCommitResult::Conflict {
            reason: "target-missing",
            ..
        }
    ));
    assert_no_temporary_files(&root);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn markdown_commit_writes_and_reports_the_committed_version_when_the_baseline_matches() {
    let root = unique_test_directory("ordered-markdown-guard-match");
    fs::create_dir_all(&root).unwrap();
    let path = root.join("post.md");
    fs::write(&path, "baseline\n").unwrap();

    let result = commit_markdown_save_with(
        &path,
        Some(&content_version(b"baseline\n")),
        b"next\n",
        |file| file.sync_all(),
        |temporary, target| fs::rename(temporary, target),
        |_| Ok(()),
    );

    assert_eq!(fs::read_to_string(&path).unwrap(), "next\n");
    assert!(matches!(
        result,
        SaveCommitResult::Committed { ref version, .. } if version == &content_version(b"next\n")
    ));
    fs::remove_dir_all(root).unwrap();
}

fn assert_no_temporary_files(root: &Path) {
    let leftovers = fs::read_dir(root)
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".tmp-"))
        .collect::<Vec<_>>();
    assert!(
        leftovers.is_empty(),
        "temporary files left behind: {leftovers:?}"
    );
}

fn collect_markdown_names(node: &MarkdownFileTreeNode, names: &mut Vec<String>) {
    if matches!(node.kind, MarkdownFileTreeNodeKind::Markdown) {
        names.push(node.name.clone());
    }
    for child in node.children.iter().flatten() {
        collect_markdown_names(child, names);
    }
}

fn unique_test_directory(label: &str) -> PathBuf {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();

    std::env::temp_dir().join(format!("md-editor-{label}-{}-{suffix}", std::process::id()))
}

/// 创建测试目录并返回**规范化**路径。
///
/// 命令返回的是规范化路径（macOS 上 `/var` 会解析成 `/private/var`），断言必须基于同一形态。
fn canonical_test_directory(label: &str) -> PathBuf {
    let path = unique_test_directory(label);
    fs::create_dir_all(&path).unwrap();
    // 与生产路径保持一致：Windows 的 canonicalize 会带 `\\?\` verbatim 前缀，
    // 而 `path_to_string` 返回给前端的路径已经去掉它；测试不能再拿带前缀的路径做期望值。
    super::path_utils::strip_verbatim_prefix(fs::canonicalize(path).unwrap())
}

/// 按 `/` 分段的相对路径拼成 [`PathBuf`]。
///
/// 断言不能直接写 `root.join("archive/a.md")`：Windows 的 `Path::join` 会把整段字面量保留成
/// `\archive/a.md`（正斜杠原样留着），而产品命令内部是逐段 `join` 出来的 `\archive\a.md`，
/// 两边 `path_to_string` 之后再比较必然不等。期望值必须走同一套分段拼接。
fn test_path(root: &Path, relative: &str) -> PathBuf {
    relative
        .split('/')
        .fold(root.to_path_buf(), |path, segment| path.join(segment))
}

/// 收集目录树里所有节点路径，用于断言「旧路径不残留」。
fn collect_tree_paths(node: &MarkdownFileTreeNode, paths: &mut Vec<String>) {
    paths.push(node.path.clone());
    for child in node.children.iter().flatten() {
        collect_tree_paths(child, paths);
    }
}

/// 在目录树里按路径找节点，用于断言节点类型（不只是「路径存在」）。
fn find_tree_node<'a>(
    node: &'a MarkdownFileTreeNode,
    path: &str,
) -> Option<&'a MarkdownFileTreeNode> {
    if node.path == path {
        return Some(node);
    }
    node.children
        .iter()
        .flatten()
        .find_map(|child| find_tree_node(child, path))
}

/// 探测当前临时目录是否大小写不敏感（macOS/Windows 默认是，Linux 通常不是）。
fn file_system_is_case_insensitive(root: &Path) -> bool {
    let probe = root.join("case-probe.txt");
    fs::write(&probe, "probe").unwrap();
    let upper = root.join("CASE-PROBE.TXT");
    let insensitive = upper.exists();
    fs::remove_file(&probe).unwrap();
    insensitive
}

#[test]
fn moving_a_markdown_file_reports_the_new_path_and_refreshes_the_tree() {
    let root = canonical_test_directory("move-file");
    fs::create_dir_all(root.join("notes")).unwrap();
    fs::create_dir_all(root.join("archive")).unwrap();
    fs::write(root.join("notes/a.md"), "# A\n").unwrap();

    let result = move_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("notes/a.md")),
        path_to_string(&root.join("archive")),
        None,
    )
    .unwrap();

    let moved = test_path(&root, "archive/a.md");
    assert_eq!(
        result.affected_path.as_deref(),
        Some(path_to_string(&moved).as_str())
    );
    assert!(!test_path(&root, "notes/a.md").exists());
    assert_eq!(fs::read_to_string(&moved).unwrap(), "# A\n");

    let mut paths = Vec::new();
    collect_tree_paths(&result.folder.tree, &mut paths);
    assert!(paths.contains(&path_to_string(&moved)));
    assert!(!paths.contains(&path_to_string(&test_path(&root, "notes/a.md"))));

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn moving_a_tree_item_into_its_own_subtree_is_rejected() {
    let root = canonical_test_directory("move-into-subtree");
    fs::create_dir_all(root.join("notes/sub")).unwrap();
    fs::write(root.join("notes/sub/a.md"), "# A\n").unwrap();

    let rejected = move_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("notes")),
        path_to_string(&root.join("notes/sub")),
        None,
    );
    assert!(rejected.is_err(), "moving a folder into itself must fail");

    // 移动到自身同样被拒（不是静默 no-op）。
    let rejected_self = move_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("notes")),
        path_to_string(&root.join("notes")),
        None,
    );
    assert!(rejected_self.is_err());
    assert!(root.join("notes/sub/a.md").exists());

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn moving_the_opened_root_folder_is_rejected() {
    let root = canonical_test_directory("move-root");
    fs::create_dir_all(root.join("notes")).unwrap();

    let rejected = move_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root),
        path_to_string(&root.join("notes")),
        None,
    );

    assert!(rejected.is_err());
    assert!(root.is_dir());

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn moving_onto_an_existing_name_is_rejected_without_touching_the_source() {
    let root = canonical_test_directory("move-name-conflict");
    fs::create_dir_all(root.join("notes")).unwrap();
    fs::create_dir_all(root.join("archive")).unwrap();
    fs::write(root.join("notes/a.md"), "# Source\n").unwrap();
    fs::write(root.join("archive/a.md"), "# Existing\n").unwrap();

    let rejected = move_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("notes/a.md")),
        path_to_string(&root.join("archive")),
        None,
    );

    assert!(rejected.is_err());
    assert_eq!(
        fs::read_to_string(root.join("notes/a.md")).unwrap(),
        "# Source\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("archive/a.md")).unwrap(),
        "# Existing\n"
    );

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn moving_paths_outside_the_workspace_is_rejected() {
    let base = canonical_test_directory("move-outside");
    let root = base.join("workspace");
    let outside = base.join("outside");
    fs::create_dir_all(root.join("notes")).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(root.join("notes/a.md"), "# A\n").unwrap();

    // 目标目录在工作区外。
    let outside_target = move_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("notes/a.md")),
        path_to_string(&outside),
        None,
    );
    assert!(outside_target.is_err());

    // 源路径在工作区外。
    fs::write(outside.join("secret.md"), "# Secret\n").unwrap();
    let outside_source = move_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&outside.join("secret.md")),
        path_to_string(&root.join("notes")),
        None,
    );
    assert!(outside_source.is_err());

    assert!(root.join("notes/a.md").exists());
    assert!(outside.join("secret.md").exists());

    fs::remove_dir_all(base).unwrap();
}

#[test]
fn moving_a_folder_preserves_its_internal_structure() {
    let root = canonical_test_directory("move-folder");
    fs::create_dir_all(root.join("notes/sub/deep")).unwrap();
    fs::create_dir_all(root.join("archive")).unwrap();
    fs::write(root.join("notes/sub/a.md"), "# A\n").unwrap();
    fs::write(root.join("notes/sub/deep/b.md"), "# B\n").unwrap();

    let result = move_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("notes/sub")),
        path_to_string(&root.join("archive")),
        None,
    )
    .unwrap();

    let moved_folder = test_path(&root, "archive/sub");
    assert_eq!(
        result.affected_path.as_deref(),
        Some(path_to_string(&moved_folder).as_str())
    );
    assert_eq!(
        fs::read_to_string(moved_folder.join("a.md")).unwrap(),
        "# A\n"
    );
    assert_eq!(
        fs::read_to_string(moved_folder.join("deep").join("b.md")).unwrap(),
        "# B\n"
    );
    assert!(!test_path(&root, "notes/sub").exists());

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_only_the_case_uses_a_temporary_name() {
    let root = canonical_test_directory("rename-case-only");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("A.md"), "# Case\n").unwrap();

    let result = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("A.md")),
        "a.md".to_string(),
        None,
    )
    .unwrap();
    let renamed = root.join("a.md");
    assert_eq!(
        result.affected_path.as_deref(),
        Some(path_to_string(&renamed).as_str())
    );
    assert_eq!(fs::read_to_string(&renamed).unwrap(), "# Case\n");

    // 真实文件名必须变成小写：大小写不敏感文件系统上一步 rename 会留下原名，
    // 因此这里按目录项名字逐个比对，而不是用 `Path::exists`（它不区分大小写）。
    let names = fs::read_dir(&root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    assert_eq!(names, vec!["a.md".to_string()]);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_onto_a_different_existing_file_is_still_rejected() {
    let root = canonical_test_directory("rename-case-conflict");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("A.md"), "# Upper\n").unwrap();

    if file_system_is_case_insensitive(&root) {
        // 大小写不敏感平台无法同时存在 A.md 与 a.md，同名冲突由 move 的 exists 检查覆盖。
        fs::write(root.join("other.md"), "# Other\n").unwrap();
        let rejected = rename_markdown_tree_item(
            path_to_string(&root),
            path_to_string(&root.join("A.md")),
            "other.md".to_string(),
            None,
        );
        assert!(rejected.is_err());
        assert_eq!(fs::read_to_string(root.join("A.md")).unwrap(), "# Upper\n");
        assert_eq!(
            fs::read_to_string(root.join("other.md")).unwrap(),
            "# Other\n"
        );
    } else {
        // 大小写敏感平台：a.md 是另一个真实文件，不能被 A.md → a.md 覆盖。
        fs::write(root.join("a.md"), "# Lower\n").unwrap();
        let rejected = rename_markdown_tree_item(
            path_to_string(&root),
            path_to_string(&root.join("A.md")),
            "a.md".to_string(),
            None,
        );
        assert!(rejected.is_err());
        assert_eq!(fs::read_to_string(root.join("A.md")).unwrap(), "# Upper\n");
        assert_eq!(fs::read_to_string(root.join("a.md")).unwrap(), "# Lower\n");
    }

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_an_image_asset_reports_the_new_path_and_keeps_its_type() {
    let root = canonical_test_directory("rename-image-asset");
    fs::create_dir_all(root.join("assets")).unwrap();
    fs::write(root.join("assets/photo.png"), b"png-bytes").unwrap();

    let result = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("assets/photo.png")),
        "cover.png".to_string(),
        None,
    )
    .unwrap();

    let renamed = test_path(&root, "assets/cover.png");
    assert_eq!(
        result.affected_path.as_deref(),
        Some(path_to_string(&renamed).as_str())
    );
    assert!(!root.join("assets/photo.png").exists());
    assert_eq!(fs::read(&renamed).unwrap(), b"png-bytes");

    // 文件树必须把改名后的图片仍当资产列出：前端据此继续走图片预览与链接修复。
    let renamed_path = path_to_string(&renamed);
    let node =
        find_tree_node(&result.folder.tree, &renamed_path).expect("tree must list the asset");
    assert!(matches!(node.kind, MarkdownFileTreeNodeKind::Asset));
    assert_eq!(node.name, "cover.png");

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_an_image_asset_without_an_extension_reuses_the_current_one() {
    let root = canonical_test_directory("rename-image-asset-no-extension");
    fs::create_dir_all(root.join("assets")).unwrap();
    fs::write(root.join("assets/photo.PNG"), b"png-bytes").unwrap();

    let result = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("assets/photo.PNG")),
        "cover".to_string(),
        None,
    )
    .unwrap();

    // 补的是当前文件自己的扩展名，且大小写照原样保留。
    let renamed = test_path(&root, "assets/cover.PNG");
    assert_eq!(
        result.affected_path.as_deref(),
        Some(path_to_string(&renamed).as_str())
    );
    assert_eq!(fs::read(&renamed).unwrap(), b"png-bytes");

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_an_image_asset_to_a_name_with_a_trailing_dot_appends_the_extension() {
    let root = canonical_test_directory("rename-image-asset-trailing-dot");
    fs::create_dir_all(root.join("assets")).unwrap();
    fs::write(root.join("assets/photo.png"), b"png-bytes").unwrap();

    let result = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("assets/photo.png")),
        "cover.".to_string(),
        None,
    )
    .unwrap();

    // `Path::extension()` 对 `cover.` 返回 `Some("")`：用户只是多打了一个点，不是换格式。
    // 空扩展名按「无扩展名」处理，`with_extension` 丢掉尾点并补回 `.png`。
    let renamed = test_path(&root, "assets/cover.png");
    assert_eq!(
        result.affected_path.as_deref(),
        Some(path_to_string(&renamed).as_str())
    );
    assert_eq!(fs::read(&renamed).unwrap(), b"png-bytes");

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_an_image_asset_onto_an_existing_file_is_rejected() {
    let root = canonical_test_directory("rename-image-asset-conflict");
    fs::create_dir_all(root.join("assets")).unwrap();
    fs::write(root.join("assets/img.png"), b"img-bytes").unwrap();
    fs::write(root.join("assets/other.png"), b"other-bytes").unwrap();

    let rejected = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("assets/img.png")),
        "other.png".to_string(),
        None,
    )
    // `FileTreeMutationResult` 只用于序列化、没有 `Debug`，所以取错误走 `err()` 而不是 `unwrap_err`。
    .err()
    .expect("rename must be rejected");

    // 图片分支对同扩展名输入是「原样返回」，覆盖保护完全靠 `next_path.exists()`：
    // 这里必须真的是同名检查挡住，而不是靠扩展名规则。
    assert_eq!(
        rejected,
        format!(
            "{} already exists.",
            test_path(&root, "assets/other.png").display()
        )
    );
    assert_eq!(fs::read(root.join("assets/img.png")).unwrap(), b"img-bytes");
    assert_eq!(
        fs::read(root.join("assets/other.png")).unwrap(),
        b"other-bytes"
    );

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_an_image_asset_through_a_case_only_change_uses_a_temporary_name() {
    let root = canonical_test_directory("rename-image-asset-case-only");
    fs::create_dir_all(root.join("assets")).unwrap();
    fs::write(root.join("assets/photo.png"), b"png-bytes").unwrap();

    let result = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("assets/photo.png")),
        "photo.PNG".to_string(),
        None,
    )
    .unwrap();

    let renamed = test_path(&root, "assets/photo.PNG");
    assert_eq!(
        result.affected_path.as_deref(),
        Some(path_to_string(&renamed).as_str())
    );
    assert_eq!(fs::read(&renamed).unwrap(), b"png-bytes");

    // 只改大小写的改名走两步临时名：目录里只能留下目标名，不能残留 `.photo.png.rename-*`。
    let names = fs::read_dir(root.join("assets"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    assert_eq!(names, vec!["photo.PNG".to_string()]);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_an_image_asset_may_change_only_the_extension_case() {
    let root = canonical_test_directory("rename-image-asset-case");
    fs::create_dir_all(root.join("assets")).unwrap();
    fs::write(root.join("assets/photo.png"), b"png-bytes").unwrap();

    let result = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("assets/photo.png")),
        "cover.PNG".to_string(),
        None,
    )
    .unwrap();

    let renamed = test_path(&root, "assets/cover.PNG");
    assert_eq!(
        result.affected_path.as_deref(),
        Some(path_to_string(&renamed).as_str())
    );
    // 目录项名字必须是用户写的大小写，而不是沿用原名。
    let names = fs::read_dir(root.join("assets"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    assert_eq!(names, vec!["cover.PNG".to_string()]);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_an_image_asset_to_another_type_is_rejected() {
    let root = canonical_test_directory("rename-image-asset-type-change");
    fs::create_dir_all(root.join("assets")).unwrap();
    fs::write(root.join("assets/photo.png"), b"png-bytes").unwrap();

    let rejected = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("assets/photo.png")),
        "cover.svg".to_string(),
        None,
    )
    // `FileTreeMutationResult` 只用于序列化、没有 `Debug`，所以取错误走 `err()` 而不是 `unwrap_err`。
    .err()
    .expect("rename must be rejected");

    // 换类型会产出「内容是 PNG、名字是 .svg」的坏图，直接拒绝并说清要保留哪个扩展名。
    assert_eq!(rejected, "Images must keep their file extension (.png).");
    assert_eq!(
        fs::read(root.join("assets/photo.png")).unwrap(),
        b"png-bytes"
    );
    assert!(!root.join("assets/cover.svg").exists());

    // 改名成 Markdown 也不行：扩展名策略按**当前文件类型**判定，不走 Markdown 那条规则。
    let rejected_as_markdown = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("assets/photo.png")),
        "cover.md".to_string(),
        None,
    )
    // `FileTreeMutationResult` 只用于序列化、没有 `Debug`，所以取错误走 `err()` 而不是 `unwrap_err`。
    .err()
    .expect("rename must be rejected");
    assert_eq!(
        rejected_as_markdown,
        "Images must keep their file extension (.png)."
    );

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_a_markdown_file_without_an_extension_still_adds_md() {
    let root = canonical_test_directory("rename-markdown-no-extension");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("notes.md"), "# Notes\n").unwrap();

    let result = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("notes.md")),
        "journal".to_string(),
        None,
    )
    .unwrap();

    let renamed = root.join("journal.md");
    assert_eq!(
        result.affected_path.as_deref(),
        Some(path_to_string(&renamed).as_str())
    );
    assert_eq!(fs::read_to_string(&renamed).unwrap(), "# Notes\n");

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_a_markdown_file_to_a_non_markdown_extension_is_still_rejected() {
    let root = canonical_test_directory("rename-markdown-extension");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("notes.md"), "# Notes\n").unwrap();

    let rejected = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("notes.md")),
        "notes.txt".to_string(),
        None,
    )
    // `FileTreeMutationResult` 只用于序列化、没有 `Debug`，所以取错误走 `err()` 而不是 `unwrap_err`。
    .err()
    .expect("rename must be rejected");

    // 报错文案保持现状：Markdown 分支的行为不能因为图片支持而改变。
    assert_eq!(rejected, "Markdown files must use .md, .mdx, or .markdown.");
    assert_eq!(
        fs::read_to_string(root.join("notes.md")).unwrap(),
        "# Notes\n"
    );

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn renaming_a_file_that_is_neither_markdown_nor_an_image_is_rejected() {
    // 文件树列不出这类文件，属于防御性分支：否则任意文件都能改名成 .md 混进文档列表。
    let root = canonical_test_directory("rename-other-file");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("notes.txt"), "plain text").unwrap();

    let rejected = rename_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("notes.txt")),
        "notes.md".to_string(),
        None,
    )
    // `FileTreeMutationResult` 只用于序列化、没有 `Debug`，所以取错误走 `err()` 而不是 `unwrap_err`。
    .err()
    .expect("rename must be rejected");

    assert_eq!(
        rejected,
        "Only Markdown files and image assets can be renamed here."
    );
    assert_eq!(
        fs::read_to_string(root.join("notes.txt")).unwrap(),
        "plain text"
    );
    assert!(!root.join("notes.md").exists());

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn moving_the_open_document_folder_yields_a_path_the_open_document_can_follow() {
    let root = canonical_test_directory("move-open-document");
    fs::create_dir_all(root.join("notes/sub")).unwrap();
    fs::create_dir_all(root.join("archive")).unwrap();
    fs::write(root.join("notes/sub/a.md"), "# A\n").unwrap();
    let previous_path = path_to_string(&test_path(&root, "notes/sub"));
    let open_document = path_to_string(&test_path(&root, "notes/sub/a.md"));

    let result = move_markdown_tree_item(
        path_to_string(&root),
        previous_path.clone(),
        path_to_string(&root.join("archive")),
        None,
    )
    .unwrap();

    // 前端用 affectedPath + previousPath 的剩余后缀拼出打开文档的新路径。
    let affected = result.affected_path.expect("move must report the new path");
    let followed = format!("{affected}{}", &open_document[previous_path.len()..]);
    assert_eq!(
        followed,
        path_to_string(&test_path(&root, "archive/sub/a.md"))
    );
    assert!(Path::new(&followed).is_file());

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn moved_items_leave_no_node_at_the_previous_path() {
    let root = canonical_test_directory("move-no-stale-node");
    fs::create_dir_all(root.join("notes")).unwrap();
    fs::create_dir_all(root.join("archive")).unwrap();
    fs::write(root.join("notes/a.md"), "# A\n").unwrap();
    let previous = path_to_string(&root.join("notes/a.md"));

    let result = move_markdown_tree_item(
        path_to_string(&root),
        previous.clone(),
        path_to_string(&root.join("archive")),
        None,
    )
    .unwrap();

    let mut paths = Vec::new();
    collect_tree_paths(&result.folder.tree, &mut paths);
    assert!(!paths.contains(&previous));
    assert!(paths.contains(&path_to_string(&test_path(&root, "archive/a.md"))));

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn move_command_is_callable_from_the_command_surface() {
    // 命令注册由 lib.rs 的 `generate_handler!` 在编译期检查；这里直接调用命令函数，
    // 确认参数与返回类型可以从命令表面驱动。
    let root = canonical_test_directory("move-command-smoke");
    fs::create_dir_all(root.join("notes")).unwrap();
    fs::write(root.join("notes/a.md"), "# A\n").unwrap();

    let moved = move_markdown_tree_item(
        path_to_string(&root),
        path_to_string(&root.join("notes/a.md")),
        path_to_string(&root),
        None,
    )
    .unwrap();
    assert_eq!(
        moved.affected_path.as_deref(),
        Some(path_to_string(&root.join("a.md")).as_str())
    );

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_path_existence_is_length_preserving_and_bounded_by_the_root() {
    let base = canonical_test_directory("workspace-paths-exist");
    let root = base.join("workspace");
    let outside = base.join("outside");
    fs::create_dir_all(root.join("notes")).unwrap();
    fs::create_dir_all(&outside).unwrap();
    let file = root.join("notes/a.md");
    fs::write(&file, "# A\n").unwrap();
    fs::write(outside.join("secret.md"), "# Secret\n").unwrap();

    let missing = root.join("notes/missing.md");
    let outside_file = outside.join("secret.md");
    let escaped = format!("{}/../outside/secret.md", path_to_string(&root));
    let directory = root.join("notes");
    let results = check_workspace_paths_exist_blocking(
        &root,
        &[
            path_to_string(&file),
            path_to_string(&file),
            path_to_string(&missing),
            path_to_string(&outside_file),
            escaped,
            path_to_string(&directory),
        ],
    );

    assert_eq!(results, vec![true, true, false, false, false, true]);

    // 工作区根不可解析时统一 false，不让命令变成越界存在性探针。
    let unreadable_root =
        check_workspace_paths_exist_blocking(&base.join("missing-root"), &[path_to_string(&file)]);
    assert_eq!(unreadable_root, vec![false]);

    fs::remove_dir_all(base).unwrap();
}

#[cfg(unix)]
#[test]
fn workspace_path_existence_rejects_symlinks_that_escape_the_root() {
    let base = canonical_test_directory("workspace-paths-exist-symlink");
    let root = base.join("workspace");
    let outside = base.join("outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(root.join("real.md"), "# Real\n").unwrap();
    fs::write(outside.join("secret.md"), "# Secret\n").unwrap();
    std::os::unix::fs::symlink(root.join("real.md"), root.join("inside-link.md")).unwrap();
    std::os::unix::fs::symlink(outside.join("secret.md"), root.join("outside-link.md")).unwrap();

    let results = check_workspace_paths_exist_blocking(
        &root,
        &[
            path_to_string(&root.join("inside-link.md")),
            path_to_string(&root.join("outside-link.md")),
        ],
    );

    assert_eq!(results, vec![true, false]);

    fs::remove_dir_all(base).unwrap();
}

#[test]
fn workspace_path_existence_command_runs_off_the_calling_thread() {
    let root = canonical_test_directory("workspace-paths-exist-command");
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("a.md"), "# A\n").unwrap();
    let paths = (0..500)
        .map(|index| {
            if index % 2 == 0 {
                path_to_string(&root.join("a.md"))
            } else {
                path_to_string(&root.join(format!("missing-{index}.md")))
            }
        })
        .collect::<Vec<_>>();

    let results =
        tauri::async_runtime::block_on(check_workspace_paths_exist(path_to_string(&root), paths));

    assert_eq!(results.len(), 500);
    assert!(results.iter().step_by(2).all(|exists| *exists));
    assert!(results.iter().skip(1).step_by(2).all(|exists| !*exists));

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_access_checks_the_opened_object_and_fails_if_paths_are_unresolvable() {
    let base = unique_test_directory("workspace-opened-handle");
    let root = base.join("workspace");
    fs::create_dir_all(&root).unwrap();
    let inside = root.join("inside.md");
    let outside = base.join("outside.md");
    fs::write(&inside, "# Inside").unwrap();
    fs::write(&outside, "# Outside").unwrap();
    let workspace = WorkspaceAccess::open(&root).unwrap();
    assert!(workspace
        .checked_path(&fs::File::open(&inside).unwrap())
        .is_ok());
    assert_eq!(
        workspace
            .checked_path(&fs::File::open(&outside).unwrap())
            .unwrap_err()
            .kind(),
        std::io::ErrorKind::PermissionDenied,
    );
    assert!(workspace.open_target(&root.join("missing.md")).is_err());
    assert!(WorkspaceAccess::open(&root.join("missing-root")).is_err());
    drop(workspace);
    fs::remove_dir_all(base).unwrap();
}

#[cfg(unix)]
#[test]
fn workspace_access_drops_results_after_the_opened_root_moves() {
    let base = unique_test_directory("workspace-moved-root");
    let root = base.join("workspace");
    fs::create_dir_all(&root).unwrap();
    let target = root.join("document.md");
    fs::write(&target, "# Before move").unwrap();
    let workspace = WorkspaceAccess::open(&root).unwrap();
    fs::rename(&root, base.join("moved")).unwrap();
    fs::create_dir(&root).unwrap();
    fs::write(&target, "# Other directory").unwrap();
    assert!(workspace.open_target(&target).is_err());
    fs::remove_dir_all(base).unwrap();
}

#[cfg(target_os = "windows")]
#[test]
fn workspace_access_preserves_unc_share_and_case_sensitive_directory_boundaries() {
    use super::workspace_access::path_is_in_workspace;

    let root = Path::new(r"\\?\UNC\server\share\Workspace");
    assert!(path_is_in_workspace(
        Path::new(r"\\?\UNC\server\share\Workspace\docs\A.md"),
        root,
    ));
    assert!(!path_is_in_workspace(
        Path::new(r"\\?\UNC\server\share\workspace\docs\A.md"),
        root,
    ));
    assert!(!path_is_in_workspace(
        Path::new(r"\\?\UNC\server\other\Workspace\docs\A.md"),
        root,
    ));
}

#[test]
fn workspace_read_rejects_targets_outside_the_root() {
    let root = unique_test_directory("workspace-read-inside");
    let outside = unique_test_directory("workspace-read-outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(root.join("inside.md"), "# Inside\r\n").unwrap();
    fs::write(outside.join("secret.md"), "# Secret\n").unwrap();
    assert!(check_path_exists_blocking(
        &root.join("inside.md"),
        Some(&root),
    ));
    assert!(!check_path_exists_blocking(
        &outside.join("secret.md"),
        Some(&root),
    ));

    let read = read_workspace_markdown_file_blocking(
        &path_to_string(&root),
        &path_to_string(&root.join("inside.md")),
    )
    .expect("inside the workspace should be readable");
    assert_eq!(read.markdown, "# Inside\r\n");

    let rejected = read_workspace_markdown_file_blocking(
        &path_to_string(&root),
        &path_to_string(&outside.join("secret.md")),
    );
    assert!(
        rejected.is_err(),
        "reading outside the workspace root must fail closed"
    );

    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(outside).unwrap();
}

#[cfg(unix)]
#[test]
fn workspace_read_allows_internal_symlinks_and_rejects_external_ones() {
    let root = unique_test_directory("workspace-read-symlink");
    let outside = unique_test_directory("workspace-read-symlink-outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(root.join("real.md"), "# Real\n").unwrap();
    fs::write(outside.join("secret.md"), "# Secret\n").unwrap();
    std::os::unix::fs::symlink(root.join("real.md"), root.join("inside-link.md")).unwrap();
    std::os::unix::fs::symlink(outside.join("secret.md"), root.join("outside-link.md")).unwrap();

    let inside = read_workspace_markdown_file_blocking(
        &path_to_string(&root),
        &path_to_string(&root.join("inside-link.md")),
    )
    .expect("a symlink that resolves inside the root is readable");
    assert_eq!(inside.markdown, "# Real\n");

    let inside_link = root.join("inside-link.md");
    let outside_link = root.join("outside-link.md");
    let missing = root.join("missing.md");
    assert!(are_document_paths_equivalent_blocking(
        &inside_link,
        &root.join("real.md")
    ));
    assert!(!are_document_paths_equivalent_blocking(
        &outside_link,
        &root.join("real.md")
    ));
    assert!(check_path_exists_blocking(&inside_link, Some(&root)));
    assert!(!check_path_exists_blocking(&outside_link, Some(&root)));
    let probes = inspect_markdown_link_targets_blocking(
        [&inside_link, &outside_link, &missing]
            .into_iter()
            .map(|path| LinkTargetProbeRequest {
                path: path_to_string(path),
                include_headings: true,
            })
            .collect(),
        Some(&root),
    );
    assert_eq!(
        probes[&path_to_string(&inside_link)]
            .heading_lines
            .as_deref(),
        Some("# Real")
    );
    let rejected = &probes[&path_to_string(&outside_link)];
    assert!(rejected.access_error);
    assert!(!rejected.exists);
    assert_eq!(rejected.heading_lines, None);
    let absent = &probes[&path_to_string(&missing)];
    assert!(!absent.exists);
    assert!(!absent.access_error);

    let outside_result = read_workspace_markdown_file_blocking(
        &path_to_string(&root),
        &path_to_string(&root.join("outside-link.md")),
    );
    assert!(
        outside_result.is_err(),
        "a symlink that resolves outside the root must be rejected"
    );

    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(outside).unwrap();
}

// ---------------------------------------------------------------------------
// apply_workspace_text_edits（W1–W12：批量改写与回滚）
// ---------------------------------------------------------------------------

fn text_edit(
    root: &Path,
    source: &Path,
    expected_version: Option<&str>,
    markdown: &str,
) -> WorkspaceTextEdit {
    let prepared = prepare_workspace_text_edit_blocking(root, source).unwrap();
    WorkspaceTextEdit {
        source_path: (Path::new(&prepared.path) != source).then(|| path_to_string(source)),
        path: prepared.path,
        expected_identity: prepared.identity,
        expected_version: expected_version
            .map(str::to_string)
            .or(Some(prepared.version)),
        markdown: markdown.to_string(),
    }
}

#[test]
fn workspace_bulk_edit_writes_every_file_and_reports_new_versions() {
    let root = canonical_test_directory("bulk-edit-success");
    let first = root.join("a.md");
    let second = root.join("b.md");
    fs::write(&first, "# A\n").unwrap();
    fs::write(&second, "# B\n").unwrap();

    let result = apply_workspace_text_edits_blocking(
        &path_to_string(&root),
        &[
            text_edit(&root, &first, Some(&content_version(b"# A\n")), "# A2\n"),
            text_edit(&root, &second, None, "# B2\n"),
        ],
    )
    .unwrap();

    assert!(
        result.failure.is_none(),
        "{:?}",
        result
            .failure
            .as_ref()
            .map(|failure| (&failure.path, &failure.phase, &failure.code))
    );
    assert!(result.rollback.is_none());
    assert_eq!(result.applied.len(), 2);
    assert_eq!(result.applied[0].path, path_to_string(&first));
    // 返回的令牌必须等于磁盘新内容的摘要：撤销记录依赖它做基线校验。
    assert_eq!(result.applied[0].version, content_version(b"# A2\n"));
    assert_eq!(result.applied[1].version, content_version(b"# B2\n"));
    assert_eq!(fs::read_to_string(&first).unwrap(), "# A2\n");
    assert_eq!(fs::read_to_string(&second).unwrap(), "# B2\n");
    assert_no_temporary_files(&root);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_rejects_stale_baselines_before_writing_any_file() {
    let root = canonical_test_directory("bulk-edit-conflict");
    let first = root.join("a.md");
    let second = root.join("b.md");
    fs::write(&first, "# A\n").unwrap();
    fs::write(&second, "# B\r\n").unwrap();

    let result = apply_workspace_text_edits_blocking(
        &path_to_string(&root),
        &[
            text_edit(&root, &first, Some(&content_version(b"# A\n")), "# A2\n"),
            // 只有行尾不同（CRLF → LF）也是不同的字节令牌：冲突，不是「等价」。
            text_edit(&root, &second, Some(&content_version(b"# B\n")), "# B2\n"),
        ],
    )
    .unwrap();

    let failure = result
        .failure
        .expect("the second file must report a conflict");
    assert_eq!(failure.path, path_to_string(&second));
    assert_eq!(failure.phase, "conflict");
    assert_eq!(failure.code, "target-changed");
    assert!(result.applied.is_empty());
    assert!(result.rollback.is_none());

    // 已知基线冲突在任何文件被替换前就拒绝。
    assert_eq!(fs::read_to_string(&first).unwrap(), "# A\n");
    assert_eq!(fs::read_to_string(&second).unwrap(), "# B\r\n");
    assert_no_temporary_files(&root);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_rejects_duplicate_paths_before_writing_anything() {
    let root = canonical_test_directory("bulk-edit-duplicate");
    let path = root.join("a.md");
    fs::write(&path, "# A\n").unwrap();

    let rejected = apply_workspace_text_edits_blocking(
        &path_to_string(&root),
        &[
            text_edit(&root, &path, None, "# First\n"),
            // 同一文件的符号链接别名不能再写一次。
            text_edit(&root, &root.join("a.md"), None, "# Second\n"),
        ],
    );

    assert!(rejected.is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "# A\n");

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_rejects_folders_and_paths_outside_the_workspace() {
    let base = canonical_test_directory("bulk-edit-scope");
    let root = base.join("workspace");
    let outside = base.join("outside");
    fs::create_dir_all(root.join("notes")).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(root.join("notes/a.md"), "# A\n").unwrap();
    fs::write(outside.join("secret.md"), "# Secret\n").unwrap();

    assert!(prepare_workspace_text_edit_blocking(&root, &root.join("notes")).is_err());

    let escaped = format!("{}/../outside/secret.md", path_to_string(&root));
    let outside_edit = apply_workspace_text_edits_blocking(
        &path_to_string(&root),
        &[WorkspaceTextEdit {
            path: escaped,
            source_path: None,
            expected_identity: String::new(),
            expected_version: None,
            markdown: "# Overwrite\n".to_string(),
        }],
    );
    assert!(outside_edit.is_err());
    assert_eq!(
        fs::read_to_string(outside.join("secret.md")).unwrap(),
        "# Secret\n"
    );

    fs::remove_dir_all(base).unwrap();
}

#[cfg(unix)]
#[test]
fn workspace_bulk_edit_rejects_symlinks_that_escape_the_workspace() {
    let base = canonical_test_directory("bulk-edit-symlink");
    let root = base.join("workspace");
    let outside = base.join("outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.md"), "# Secret\n").unwrap();
    std::os::unix::fs::symlink(outside.join("secret.md"), root.join("outside-link.md")).unwrap();

    assert!(prepare_workspace_text_edit_blocking(&root, &root.join("outside-link.md")).is_err());
    assert_eq!(
        fs::read_to_string(outside.join("secret.md")).unwrap(),
        "# Secret\n"
    );

    fs::remove_dir_all(base).unwrap();
}

#[test]
fn workspace_bulk_edit_reports_unrestored_files_when_rollback_itself_fails() {
    let root = canonical_test_directory("bulk-edit-rollback-failure");
    let first = root.join("a.md");
    let second = root.join("b.md");
    fs::write(&first, "# A\n").unwrap();
    fs::write(&second, "# B\n").unwrap();

    let result = apply_workspace_text_edits_with(
        &root,
        &[
            text_edit(&root, &first, Some(&content_version(b"# A\n")), "# A2\n"),
            text_edit(&root, &second, None, "# B2\n"),
        ],
        |path, rolling_back| {
            if rolling_back || path.ends_with("b.md") {
                return Err(std::io::Error::other("injected failure"));
            }
            Ok(())
        },
    )
    .unwrap();

    let failure = result
        .failure
        .expect("the injected failure must be reported");
    assert_eq!(failure.path, path_to_string(&second));
    assert_eq!(failure.phase, "temp-sync");
    let rollback = result.rollback.expect("rollback must be reported");
    assert!(rollback.restored.is_empty());
    assert_eq!(rollback.failed, vec![path_to_string(&first)]);
    // 不覆盖未回滚的文件：它继续持有新内容，并出现在 `applied` 里如实告知调用方。
    assert_eq!(fs::read_to_string(&first).unwrap(), "# A2\n");
    assert_eq!(result.applied.len(), 1);
    assert_eq!(result.applied[0].path, path_to_string(&first));

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_conflicts_when_the_target_changes_during_sync() {
    let root = canonical_test_directory("bulk-edit-sync-conflict");
    let first = root.join("a.md");
    let second = root.join("b.md");
    fs::write(&first, "# A\n").unwrap();
    fs::write(&second, "# B\n").unwrap();

    // 复刻「sync 与 rename 之间的目标窗口被外部改写」：注入一次写入，再让真实的基线复验拒绝覆盖。
    let result = apply_workspace_text_edits_with(
        &root,
        &[
            text_edit(&root, &first, Some(&content_version(b"# A\n")), "# A2\n"),
            text_edit(&root, &second, Some(&content_version(b"# B\n")), "# B2\n"),
        ],
        |path, rolling_back| {
            if !rolling_back && path.ends_with("b.md") {
                fs::write(path, b"external during sync\n")?;
            }
            Ok(())
        },
    )
    .unwrap();

    let failure = result
        .failure
        .expect("the guarded commit must report a conflict");
    assert_eq!(failure.phase, "conflict");
    assert_eq!(failure.code, "target-changed");
    // 外部写入必须完整保留，前一个文件回到旧字节。
    assert_eq!(
        fs::read_to_string(&second).unwrap(),
        "external during sync\n"
    );
    assert_eq!(fs::read_to_string(&first).unwrap(), "# A\n");
    assert_no_temporary_files(&root);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_writes_identical_content_as_a_no_op_success() {
    let root = canonical_test_directory("bulk-edit-identical");
    let path = root.join("a.md");
    fs::write(&path, "# A\n").unwrap();

    let result = apply_workspace_text_edits_blocking(
        &path_to_string(&root),
        &[text_edit(
            &root,
            &path,
            Some(&content_version(b"# A\n")),
            "# A\n",
        )],
    )
    .unwrap();

    assert!(
        result.failure.is_none(),
        "{:?}",
        result
            .failure
            .as_ref()
            .map(|failure| (&failure.path, &failure.phase, &failure.code))
    );
    assert_eq!(result.applied[0].version, content_version(b"# A\n"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "# A\n");

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_preserves_utf8_bom_and_large_bodies() {
    let root = canonical_test_directory("bulk-edit-large-bom");
    let path = root.join("big.md");
    fs::write(&path, b"\xef\xbb\xbf# Old\n").unwrap();
    let body = format!("\u{feff}# New\n\n{}", "paragraph body ".repeat(140_000));
    assert!(body.len() > 2 * 1024 * 1024);

    let result = apply_workspace_text_edits_blocking(
        &path_to_string(&root),
        &[text_edit(
            &root,
            &path,
            Some(&content_version(b"\xef\xbb\xbf# Old\n")),
            &body,
        )],
    )
    .unwrap();

    assert!(
        result.failure.is_none(),
        "{:?}",
        result
            .failure
            .as_ref()
            .map(|failure| (&failure.path, &failure.phase, &failure.code))
    );
    let written = fs::read(&path).unwrap();
    assert_eq!(written, body.as_bytes());
    // BOM 必须逐字节保持：读取层不发呆地「规范化」用户文件。
    assert!(written.starts_with(b"\xef\xbb\xbf# New\n"));

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_command_runs_off_the_calling_thread() {
    // 命令注册由 lib.rs 的 `generate_handler!` 在编译期检查；这里经命令表面调用一次，
    // 确认 async + spawn_blocking 的返回值能直接驱动（W10）。
    let root = canonical_test_directory("bulk-edit-command");
    let path = root.join("a.md");
    fs::write(&path, "# A\n").unwrap();

    let result = tauri::async_runtime::block_on(apply_workspace_text_edits(
        path_to_string(&root),
        vec![text_edit(
            &root,
            &path,
            Some(&content_version(b"# A\n")),
            "# A2\n",
        )],
        None,
    ))
    .unwrap();

    assert_eq!(result.applied.len(), 1);
    assert_eq!(fs::read_to_string(&path).unwrap(), "# A2\n");

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn markdown_commit_verifies_the_baseline_before_renaming() {
    // W12：基线复验必须发生在 rename **之前**，冲突时一次 rename 都不能发生。
    let root = canonical_test_directory("baseline-before-rename");
    let path = root.join("post.md");
    fs::write(&path, "external edit\n").unwrap();
    let renamed = std::cell::Cell::new(false);

    let result = commit_markdown_save_with(
        &path,
        Some(&content_version(b"observed baseline\n")),
        b"draft\n",
        |file| file.sync_all(),
        |temporary, target| {
            renamed.set(true);
            fs::rename(temporary, target)
        },
        |_| Ok(()),
    );

    assert!(!renamed.get(), "a conflicting commit must not rename");
    assert!(matches!(
        result,
        SaveCommitResult::Conflict {
            reason: "target-changed",
            ..
        }
    ));
    assert_eq!(fs::read_to_string(&path).unwrap(), "external edit\n");
    assert_no_temporary_files(&root);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_root_presence_distinguishes_directories_files_and_unknowns() {
    use super::tree::{classify_workspace_root, WorkspaceRootPresence};
    use std::io::{Error, ErrorKind};

    let path = unique_test_directory("workspace-root-presence");
    fs::create_dir_all(&path).unwrap();
    assert_eq!(
        classify_workspace_root(fs::symlink_metadata(&path)),
        WorkspaceRootPresence::Present
    );
    fs::remove_dir_all(&path).unwrap();
    assert_eq!(
        classify_workspace_root(fs::symlink_metadata(&path)),
        WorkspaceRootPresence::Missing
    );
    fs::write(&path, "not a directory").unwrap();
    assert_eq!(
        classify_workspace_root(fs::symlink_metadata(&path)),
        WorkspaceRootPresence::Missing
    );
    fs::remove_file(&path).unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(path.parent().unwrap(), &path).unwrap();
        assert_eq!(
            classify_workspace_root(fs::symlink_metadata(&path)),
            WorkspaceRootPresence::Unknown
        );
        fs::remove_file(&path).unwrap();
    }
    for kind in [
        ErrorKind::PermissionDenied,
        ErrorKind::TimedOut,
        ErrorKind::InvalidInput,
    ] {
        assert_eq!(
            classify_workspace_root(Err(Error::from(kind))),
            WorkspaceRootPresence::Unknown
        );
    }
}

#[cfg(unix)]
#[test]
fn workspace_bulk_edit_preserves_other_document_identity_during_same_content_undo() {
    let root = canonical_test_directory("bulk-edit-expected-identity");
    let recorded = root.join("original.md");
    let other = root.join("other.md");
    let same = b"unchanged bytes\n";
    fs::write(&recorded, same).unwrap();
    fs::write(&other, same).unwrap();
    let undo = text_edit(&root, &recorded, None, "before the repair\n");
    fs::rename(&recorded, root.join("moved.md")).unwrap();
    std::os::unix::fs::symlink(&other, &recorded).unwrap();
    let result = apply_workspace_text_edits_blocking(&path_to_string(&root), &[undo]).unwrap();
    assert_eq!(result.failure.unwrap().code, "target-changed");
    assert!(result.applied.is_empty());
    assert_eq!(fs::read(&other).unwrap(), same);
    assert_eq!(fs::read(root.join("moved.md")).unwrap(), same);
    assert!(fs::symlink_metadata(&recorded).unwrap().is_symlink());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_rejects_a_same_name_same_content_replacement() {
    let root = canonical_test_directory("bulk-edit-replaced-file");
    let path = root.join("a.md");
    let replacement = root.join("other.md");
    fs::write(&path, "after").unwrap();
    fs::write(&replacement, "after").unwrap();
    let undo = text_edit(&root, &path, None, "before");
    fs::rename(&replacement, &path).unwrap();

    let result = apply_workspace_text_edits_blocking(&path_to_string(&root), &[undo]).unwrap();
    assert_eq!(result.failure.unwrap().code, "target-changed");
    assert!(result.applied.is_empty());
    assert_eq!(fs::read(&path).unwrap(), b"after");
    assert_no_temporary_files(&root);
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn workspace_bulk_edit_accepts_a_stable_alias_and_undoes_the_actual_file() {
    let root = canonical_test_directory("bulk-edit-stable-alias");
    let alias = root.join("alias.md");
    let path = root.join("actual.md");
    fs::write(&path, "before").unwrap();
    std::os::unix::fs::symlink(&path, &alias).unwrap();
    let edit = text_edit(&root, &alias, None, "after");
    let before_identity = edit.expected_identity.clone();

    let result = apply_workspace_text_edits_blocking(&path_to_string(&root), &[edit]).unwrap();
    let receipt = &result.applied[0];
    assert_eq!(receipt.path, path_to_string(&path));
    assert_ne!(receipt.identity, before_identity);
    let undo = WorkspaceTextEdit {
        path: receipt.path.clone(),
        source_path: None,
        expected_identity: receipt.identity.clone(),
        expected_version: Some(receipt.version.clone()),
        markdown: "before".into(),
    };
    let restored = apply_workspace_text_edits_blocking(&path_to_string(&root), &[undo]).unwrap();
    assert_ne!(restored.applied[0].identity, receipt.identity);
    assert_eq!(fs::read(&alias).unwrap(), b"before");
    assert!(fs::symlink_metadata(&alias).unwrap().is_symlink());
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn workspace_bulk_edit_rejects_an_alias_that_changes_between_preparation_and_commit() {
    let root = canonical_test_directory("bulk-edit-prepared-alias");
    let alias = root.join("alias.md");
    let first = root.join("first.md");
    let second = root.join("second.md");
    fs::write(&first, "same").unwrap();
    fs::write(&second, "same").unwrap();
    std::os::unix::fs::symlink(&first, &alias).unwrap();
    let edit = text_edit(&root, &alias, None, "repaired");
    fs::remove_file(&alias).unwrap();
    std::os::unix::fs::symlink(&second, &alias).unwrap();
    let result = apply_workspace_text_edits_blocking(&path_to_string(&root), &[edit]).unwrap();
    assert_eq!(result.failure.unwrap().code, "target-changed");
    assert!(result.applied.is_empty());
    assert_eq!(fs::read(&first).unwrap(), b"same");
    assert_eq!(fs::read(&second).unwrap(), b"same");
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn workspace_bulk_edit_rejects_a_parent_replaced_during_sync_and_cleans_up_its_own_temp() {
    let root = canonical_test_directory("bulk-edit-parent-sync");
    let parent = root.join("notes");
    let moved = root.join("moved");
    let other = root.join("other");
    fs::create_dir(&parent).unwrap();
    fs::create_dir(&other).unwrap();
    let path = parent.join("a.md");
    fs::write(&path, "same").unwrap();
    fs::write(other.join("a.md"), "same").unwrap();
    let edit = text_edit(&root, &path, None, "repaired");
    let result = apply_workspace_text_edits_with(&root, &[edit], |_, _| {
        fs::rename(&parent, &moved)?;
        std::os::unix::fs::symlink(&other, &parent)
    })
    .unwrap();
    assert_eq!(result.failure.unwrap().phase, "conflict");
    assert!(result.applied.is_empty());
    assert_eq!(fs::read(moved.join("a.md")).unwrap(), b"same");
    assert_eq!(fs::read(other.join("a.md")).unwrap(), b"same");
    assert_no_temporary_files(&moved);
    assert_no_temporary_files(&other);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_reports_only_confirmed_writes_after_partial_rollback() {
    let root = canonical_test_directory("bulk-edit-rollback-changed");
    let a = root.join("a.md");
    let b = root.join("b.md");
    let c = root.join("c.md");
    let d = root.join("d.md");
    for path in [&a, &b, &c, &d] {
        fs::write(path, "before").unwrap();
    }
    let mut rollback_inputs = Vec::new();
    let edits = [&a, &b, &c, &d].map(|path| text_edit(&root, path, None, "repaired"));
    let result = apply_workspace_text_edits_with(&root, &edits, |path, rolling_back| {
        if path == d && !rolling_back {
            let temp = root.join("replacement");
            fs::write(&temp, "repaired")?;
            fs::rename(&temp, &a)?;
            fs::write(&b, "external edit")?;
            return Err(std::io::Error::other("injected later failure"));
        }
        if rolling_back {
            rollback_inputs.push(path.to_path_buf());
        }
        Ok(())
    })
    .unwrap();

    assert!(result.applied.is_empty());
    let rollback = result.rollback.unwrap();
    assert_eq!(rollback.restored, vec![path_to_string(&c)]);
    assert_ne!(
        rollback.restored_edits[0].identity,
        edits[2].expected_identity
    );
    assert_eq!(
        rollback.restored_edits[0].version,
        content_version(b"before")
    );
    assert_eq!(
        rollback.failed,
        vec![path_to_string(&a), path_to_string(&b)]
    );
    assert_eq!(rollback_inputs, std::slice::from_ref(&c));
    assert_eq!(fs::read(a).unwrap(), b"repaired");
    assert_eq!(fs::read(b).unwrap(), b"external edit");
    assert_eq!(fs::read(c).unwrap(), b"before");
    assert_eq!(fs::read(d).unwrap(), b"before");
    assert_no_temporary_files(&root);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_checks_the_post_write_identity_again_during_rollback_sync() {
    let root = canonical_test_directory("bulk-edit-rollback-sync");
    let a = root.join("a.md");
    let b = root.join("b.md");
    fs::write(&a, "before").unwrap();
    fs::write(&b, "other").unwrap();
    let edits = [
        text_edit(&root, &a, None, "after"),
        text_edit(&root, &b, None, "changed"),
    ];
    let result = apply_workspace_text_edits_with(&root, &edits, |path, rolling_back| {
        if path == b {
            return Err(std::io::Error::other("injected later failure"));
        }
        if rolling_back {
            fs::write(&a, "external edit during rollback")?;
        }
        Ok(())
    })
    .unwrap();
    assert!(result.applied.is_empty());
    assert_eq!(result.rollback.unwrap().failed, vec![path_to_string(&a)]);
    assert_eq!(fs::read(a).unwrap(), b"external edit during rollback");
    assert_no_temporary_files(&root);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_root_path_normalization_handles_windows_verbatim_and_unc_prefixes() {
    use super::path_utils::{
        normalize_workspace_root_path, strip_verbatim_prefix, workspace_root_paths_match,
    };

    assert_eq!(
        strip_verbatim_prefix(r"\\?\C:\Users\runner\workspace"),
        PathBuf::from(r"C:\Users\runner\workspace")
    );
    assert_eq!(
        strip_verbatim_prefix(r"\\?\UNC\fileserver\notes\workspace"),
        PathBuf::from(r"\\fileserver\notes\workspace")
    );
    assert_eq!(
        strip_verbatim_prefix(r"\\?\unc\fileserver\notes\workspace"),
        PathBuf::from(r"\\fileserver\notes\workspace")
    );
    // 无法还原为标准 DOS/UNC 的设备路径保持原样，避免被截断为相对路径。
    assert_eq!(
        strip_verbatim_prefix(r"\\?\Volume{1234-5678}\workspace"),
        PathBuf::from(r"\\?\Volume{1234-5678}\workspace")
    );
    assert_eq!(
        normalize_workspace_root_path("/private/tmp/workspace"),
        PathBuf::from("/private/tmp/workspace")
    );

    assert!(workspace_root_paths_match(
        r"C:\Users\runner\workspace",
        r"\\?\C:\Users\runner\workspace"
    ));
    assert!(workspace_root_paths_match(
        r"\\fileserver\notes\workspace",
        r"\\?\UNC\fileserver\notes\workspace"
    ));
    assert!(workspace_root_paths_match(
        r"\\fileserver\notes\workspace",
        r"\\?\unc\fileserver\notes\workspace"
    ));
    // 保留大小写区分、UNC share 隔离、设备路径边界与 `..` 拒绝语义。
    assert!(!workspace_root_paths_match(
        r"C:\Users\Runner\workspace",
        r"C:\Users\runner\workspace"
    ));
    assert!(!workspace_root_paths_match(
        r"\\?\UNC\fileserver\share-a\workspace",
        r"\\fileserver\share-b\workspace"
    ));
    assert!(!workspace_root_paths_match(
        r"\\?\Volume{1234-5678}\workspace",
        r"Volume{1234-5678}\workspace"
    ));
    assert!(!workspace_root_paths_match(
        "/private/tmp/workspace",
        "/private/tmp/other/../workspace"
    ));
}

#[test]
fn canonical_workspace_directory_validates_canonical_directory_identity() {
    use super::tree::canonical_workspace_directory;

    let root = canonical_test_directory("canonical-workspace-dir");
    let sub = root.join("sub");
    fs::create_dir(&sub).unwrap();
    let file = root.join("note.md");
    fs::write(&file, "# note").unwrap();

    assert_eq!(
        canonical_workspace_directory(&path_to_string(&root)).unwrap(),
        root
    );
    assert!(canonical_workspace_directory(&path_to_string(&sub.join(".."))).is_err());
    assert!(canonical_workspace_directory(&path_to_string(&file)).is_err());
    assert!(canonical_workspace_directory(&path_to_string(&root.join("missing"))).is_err());

    #[cfg(unix)]
    {
        let link = root.join("link-to-sub");
        std::os::unix::fs::symlink(&sub, &link).unwrap();
        assert!(canonical_workspace_directory(&path_to_string(&link)).is_err());
    }

    #[cfg(windows)]
    {
        let verbatim = fs::canonicalize(&root).unwrap();
        assert!(verbatim.to_string_lossy().starts_with(r"\\?\"));
        assert_eq!(
            canonical_workspace_directory(&path_to_string(&verbatim)).unwrap(),
            root
        );
    }

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn workspace_bulk_edit_rejects_a_protected_target_before_applying_any_edit() {
    let root = canonical_test_directory("bulk-edit-protected");
    let ordinary = root.join("ordinary.md");
    let protected = root.join("draft.md");
    fs::write(&ordinary, "ordinary").unwrap();
    fs::write(&protected, "protected").unwrap();
    let edits = vec![
        text_edit(&root, &ordinary, None, "repaired"),
        text_edit(&root, &protected, None, "repaired"),
    ];
    let result = tauri::async_runtime::block_on(apply_workspace_text_edits(
        path_to_string(&root),
        edits,
        Some(vec![path_to_string(&protected)]),
    ))
    .unwrap();
    assert!(result.applied.is_empty());
    assert_eq!(result.failure.unwrap().code, "target-has-unsaved-document");
    assert_eq!(fs::read(&ordinary).unwrap(), b"ordinary");
    assert_eq!(fs::read(&protected).unwrap(), b"protected");
    fs::remove_dir_all(root).unwrap();
}
