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
    document::{
        commit_markdown_save_with, read_workspace_markdown_file_blocking, write_atomically,
    },
    mutations::{check_path_exists_blocking, create_markdown_tree_item},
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

    assert!(children.iter().any(|child| {
        child.name == "drafts" && matches!(child.kind, MarkdownFileTreeNodeKind::Directory)
    }));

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
