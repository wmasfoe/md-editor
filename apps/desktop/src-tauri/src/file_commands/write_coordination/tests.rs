use std::{
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use super::{protection, *};
use crate::file_commands::{
    delete_markdown_tree_item, move_markdown_tree_item, rename_markdown_tree_item,
};

const WORKER: &str = "file_commands::write_coordination::tests::coordination_worker";

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("inkpoint-write-test-{}-{now}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(fs::canonicalize(path).unwrap())
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Worker(Child);

impl Worker {
    fn start(root: &Path, role: &str, target: &str) -> Self {
        Self::start_in_registry(root, &coordination_root().unwrap(), role, target)
    }

    fn start_in_registry(root: &Path, registry: &Path, role: &str, target: &str) -> Self {
        Self(
            Command::new(std::env::current_exe().unwrap())
                .args(["--ignored", "--exact", WORKER])
                .env("INKPOINT_COORDINATION_TEST_ROOT", registry)
                .env("INKPOINT_WORKER_FIXTURE", root)
                .env("INKPOINT_WORKER_ROLE", role)
                .env("INKPOINT_WORKER_TARGET", target)
                .stdout(Stdio::null())
                .spawn()
                .unwrap(),
        )
    }

    fn finish(mut self) {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if let Some(exit) = self.0.try_wait().unwrap() {
                assert!(exit.success(), "worker exited with {exit}");
                return;
            }
            assert!(Instant::now() < deadline, "worker remained blocked");
            thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
        }
        let _ = self.0.wait();
    }
}

fn wait_for(path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(15);
    while !path.exists() {
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {}",
            path.display()
        );
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
#[ignore = "spawned by cross-process file coordination tests"]
fn coordination_worker() {
    use crate::file_commands::save_target::save_test_worker;
    let root = PathBuf::from(std::env::var_os("INKPOINT_WORKER_FIXTURE").unwrap());
    let role = std::env::var("INKPOINT_WORKER_ROLE").unwrap();
    let target = root.join(std::env::var_os("INKPOINT_WORKER_TARGET").unwrap());
    let marker = root.join(format!("{role}.ready"));
    if role == "register" {
        protection::set("main", "child-draft", 1, Some(&target)).unwrap();
        fs::write(marker, b"ready").unwrap();
        wait_for(&root.join("register.try-save"));
        save_test_worker(&target, "baseline", || {}, &root.join("register.result"));
        wait_for(&root.join("register.exit"));
        return;
    }
    if role.starts_with("draft-") {
        protection::set("main", "child-draft", 1, Some(&target)).unwrap();
        fs::write(marker, b"ready").unwrap();
        for attempt in 1..=2 {
            let request = root.join(format!("{role}.{attempt}"));
            wait_for(&request);
            protection::set("main", "child-draft", attempt + 1, Some(&target)).unwrap();
            let staging = request.with_extension(format!("{attempt}.tmp"));
            save_test_worker(&target, &role, || {}, &staging);
            fs::rename(staging, request.with_extension(format!("{attempt}.result"))).unwrap();
        }
        wait_for(&root.join(format!("{role}.exit")));
        return;
    }
    let gated = role == "first-save";
    if !gated {
        fs::write(&marker, b"ready").unwrap();
    }
    save_test_worker(
        &target,
        &role,
        || {
            if gated {
                fs::write(marker, b"ready").unwrap();
                wait_for(&root.join("first-save.exit"));
            }
        },
        &root.join(format!("{role}.result")),
    );
}

fn request_draft_save(root: &Path, owner: &str, attempt: u8, expected: &[u8]) {
    let request = root.join(format!("{owner}.{attempt}"));
    let result = request.with_extension(format!("{attempt}.result"));
    fs::write(request, b"save").unwrap();
    wait_for(&result);
    assert_eq!(fs::read(result).unwrap(), expected);
}

#[test]
fn same_entry_first_registration_has_priority_in_both_orders() {
    for (first, second) in [("draft-alpha", "draft-beta"), ("draft-beta", "draft-alpha")] {
        let fixture = Fixture::new();
        let root = &fixture.0;
        let target = root.join("same.md");
        let registry = root.join("registry");
        fs::write(&target, b"baseline").unwrap();
        let owner = Worker::start_in_registry(root, &registry, first, "same.md");
        wait_for(&root.join(format!("{first}.ready")));
        let _other = Worker::start_in_registry(root, &registry, second, "same.md");
        wait_for(&root.join(format!("{second}.ready")));

        request_draft_save(root, second, 1, b"save-target-locked");
        request_draft_save(root, first, 1, b"committed");
        assert_eq!(fs::read(&target).unwrap(), first.as_bytes());
        assert_protected(&registry, &target, false);
        drop(owner);
        request_draft_save(root, second, 2, b"conflict");
        assert_eq!(fs::read(&target).unwrap(), first.as_bytes());
    }
}

#[cfg(unix)]
#[test]
fn a_leaf_alias_blocks_the_overlapping_save_in_both_registration_orders() {
    use std::os::unix::fs::symlink;

    for order in [
        [("draft-direct", "same.md"), ("draft-alias", "alias.md")],
        [("draft-alias", "alias.md"), ("draft-direct", "same.md")],
    ] {
        let fixture = Fixture::new();
        let root = &fixture.0;
        let target = root.join("same.md");
        let alias = root.join("alias.md");
        let registry = root.join("registry");
        fs::write(&target, b"baseline").unwrap();
        symlink(&target, &alias).unwrap();
        let workers = order.map(|(name, path)| {
            let worker = Worker::start_in_registry(root, &registry, name, path);
            wait_for(&root.join(format!("{name}.ready")));
            (name, worker)
        });
        request_draft_save(root, "draft-direct", 1, b"save-target-locked");
        assert_protected(&registry, &target, false);
        assert_protected(&registry, &alias, false);
        assert_eq!(fs::read(&target).unwrap(), b"baseline");

        let [first, second] = workers;
        let (direct, alias_owner) = if first.0 == "draft-direct" {
            (first, second)
        } else {
            (second, first)
        };
        drop(alias_owner);
        request_draft_save(root, "draft-direct", 2, b"committed");
        assert_eq!(fs::read(&alias).unwrap(), b"draft-direct");
        drop(direct);
    }
}

#[test]
fn two_processes_with_the_same_baseline_have_one_winner_and_other_paths_can_advance() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    for name in ["same.md", "independent.md"] {
        fs::write(root.join(name), b"baseline").unwrap();
    }
    let first = Worker::start(root, "first-save", "same.md");
    wait_for(&root.join("first-save.ready"));

    let competitor = Worker::start(root, "second-save", "same.md");
    wait_for(&root.join("second-save.ready"));
    Worker::start(root, "independent-save", "independent.md").finish();
    assert_eq!(
        fs::read(root.join("independent-save.result")).unwrap(),
        b"committed"
    );
    assert!(!root.join("second-save.result").exists());

    fs::write(root.join("first-save.exit"), b"continue").unwrap();
    first.finish();
    competitor.finish();
    assert_eq!(
        fs::read(root.join("first-save.result")).unwrap(),
        b"committed"
    );
    assert_eq!(
        fs::read(root.join("second-save.result")).unwrap(),
        b"conflict"
    );
    assert_eq!(fs::read(root.join("same.md")).unwrap(), b"first-save");
}

#[test]
fn cross_process_draft_is_protected_through_directory_operations_and_recovered_after_crash() {
    use crate::file_commands::save_target::save_test_worker;
    let fixture = Fixture::new();
    let root = &fixture.0;
    let folder = root.join("notes");
    let target = folder.join("draft.md");
    let archive = root.join("archive");
    fs::create_dir(&folder).unwrap();
    fs::create_dir(&archive).unwrap();
    fs::write(&target, b"baseline").unwrap();
    let process = Worker::start(root, "register", "notes/draft.md");
    wait_for(&root.join("register.ready"));

    // The second registration cannot prevent the older draft from saving or
    // use the older draft's authority when trying to save the same file.
    let registered = format!("test-{}", root.display());
    protection::set("main", &registered, 1, Some(&target)).unwrap();
    let result = root.join("result");
    save_test_worker(&target, "second draft", || {}, &result);
    assert_eq!(fs::read(&result).unwrap(), b"save-target-locked");
    let path = |p: &Path| p.to_string_lossy().into_owned();
    for rejected in [
        rename_markdown_tree_item(path(root), path(&folder), "renamed".into(), None),
        move_markdown_tree_item(path(root), path(&folder), path(&archive), None),
        delete_markdown_tree_item(path(root), path(&folder), None),
    ] {
        assert!(rejected
            .err()
            .expect("mutation must be rejected")
            .contains("target-has-unsaved-document"));
    }
    assert_eq!(fs::read(&target).unwrap(), b"baseline");
    fs::write(root.join("register.try-save"), b"save").unwrap();
    let first_result = root.join("register.result");
    wait_for(&first_result);
    assert_eq!(fs::read(first_result).unwrap(), b"committed");

    drop(process); // Kill while the native lease and unsaved registration are live.
    save_test_worker(&target, "second draft", || {}, &result);
    assert_eq!(fs::read(&result).unwrap(), b"committed");
    protection::set("main", &registered, 3, None).unwrap();
    protection::set("main", &registered, 2, Some(&target)).unwrap();
    delete_markdown_tree_item(path(root), path(&folder), None).unwrap();
    assert!(!folder.exists());
}

#[cfg(unix)]
#[test]
fn hard_link_and_symbolic_chain_match_protected_identity_and_tree_path() {
    use crate::file_commands::save_target::save_test_worker;
    use std::os::unix::fs::symlink;
    let fixture = Fixture::new();
    let root = &fixture.0;
    let folder = root.join("notes");
    fs::create_dir(&folder).unwrap();
    let target = folder.join("draft.md");
    let hard_link = root.join("hard.md");
    let first_link = root.join("first.md");
    let second_link = root.join("second.md");
    fs::write(&target, b"baseline").unwrap();
    fs::hard_link(&target, &hard_link).unwrap();
    symlink(&target, &first_link).unwrap();
    symlink(&first_link, &second_link).unwrap();
    let result = root.join("result");
    save_test_worker(&hard_link, "hard link writer", || {}, &result);
    assert_eq!(
        fs::read(&result).unwrap(),
        b"save-target-hard-linked-use-save-as"
    );
    let path = |p: &Path| p.to_string_lossy().into_owned();
    assert!(
        delete_markdown_tree_item(path(root), path(&folder), Some(vec![path(&second_link)]))
            .err()
            .expect("mutation must be rejected")
            .contains("target-has-unsaved-document")
    );
    assert!(delete_markdown_tree_item(
        path(root),
        path(&hard_link),
        Some(vec![path(&second_link)])
    )
    .err()
    .expect("mutation must be rejected")
    .contains("target-has-unsaved-document"));

    rename_markdown_tree_item(path(root), path(&hard_link), "renamed.md".into(), None).unwrap();
    assert_eq!(fs::read(root.join("renamed.md")).unwrap(), b"baseline");
    assert_eq!(fs::read(&target).unwrap(), b"baseline");
}

#[test]
fn protection_command_can_be_registered_by_the_application() {
    use crate::file_commands;
    let _: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool =
        tauri::generate_handler![file_commands::set_document_protection];
}

fn check_registered_path(registry: &Path, path: &Path, descendants: bool) -> io::Result<()> {
    protection::check_registry(
        registry,
        &[Affected {
            route: &Route::inspect(path)?,
            descendants,
        }],
        None,
    )
}

fn assert_protected(registry: &Path, path: &Path, descendants: bool) {
    let error = check_registered_path(registry, path, descendants).unwrap_err();
    assert_eq!(error.to_string(), "target-has-unsaved-document");
}

#[cfg(unix)]
#[test]
fn dangling_draft_route_protects_captured_names_and_identity_without_blocking_other_saves() {
    use std::os::unix::fs::symlink;
    let fixture = Fixture::new();
    let root = &fixture.0;
    let registry = root.join("registry");
    let notes = root.join("notes");
    let original = root.join("saved.md");
    let moved = root.join("moved.md");
    let unrelated = root.join("unrelated.md");
    fs::create_dir(&notes).unwrap();
    fs::write(&original, b"baseline").unwrap();
    fs::write(&unrelated, b"baseline").unwrap();
    symlink(&original, notes.join("draft.md")).unwrap();
    let _owner = Worker::start_in_registry(root, &registry, "register", "notes/draft.md");
    wait_for(&root.join("register.ready"));
    let snapshot = fs::read(registry.join("drafts.json")).unwrap();
    fs::rename(&original, &moved).unwrap();

    Worker::start_in_registry(root, &registry, "independent-save", "unrelated.md").finish();
    assert_eq!(fs::read(&unrelated).unwrap(), b"independent-save");
    assert_protected(&registry, &moved, false);
    assert_protected(&registry, &original, false);
    assert_protected(&registry, &notes, true);
    assert_eq!(fs::read(registry.join("drafts.json")).unwrap(), snapshot);
    assert_eq!(fs::read(&moved).unwrap(), b"baseline");

    // A new resolvable referent is also protected without discarding the original.
    fs::remove_file(notes.join("draft.md")).unwrap();
    symlink(&unrelated, notes.join("draft.md")).unwrap();
    assert_protected(&registry, &unrelated, false);
    assert_protected(&registry, &moved, false);
}

#[test]
fn missing_draft_lease_preserves_evidence_and_does_not_block_other_saves() {
    let fixture = Fixture::new();
    let root = &fixture.0;
    let registry = root.join("registry");
    let original = root.join("saved.md");
    let alias = root.join("hard-link.md");
    let unrelated = root.join("unrelated.md");
    fs::write(&original, b"baseline").unwrap();
    fs::hard_link(&original, &alias).unwrap();
    fs::write(&unrelated, b"baseline").unwrap();
    let owner = Worker::start_in_registry(root, &registry, "register", "saved.md");
    wait_for(&root.join("register.ready"));
    drop(owner);

    let registry_file = registry.join("drafts.json");
    let snapshot = fs::read(&registry_file).unwrap();
    let records: serde_json::Value = serde_json::from_slice(&snapshot).unwrap();
    let lease = registry.join(records["records"][0]["instance"].as_str().unwrap());
    let held_as = registry.join("original-lease");
    // Keep the original object for the restoration control while removing its lease name.
    fs::hard_link(&lease, &held_as).unwrap();
    fs::remove_file(&lease).unwrap();

    Worker::start_in_registry(root, &registry, "independent-save", "unrelated.md").finish();
    assert_eq!(fs::read(&unrelated).unwrap(), b"independent-save");
    assert_protected(&registry, &original, false);
    assert_protected(&registry, &alias, false);
    assert_eq!(fs::read(&registry_file).unwrap(), snapshot);
    assert!(!lease.exists());

    // A substitute at the old name cannot be treated as proof of owner death.
    fs::write(&lease, b"").unwrap();
    assert_protected(&registry, &alias, false);
    assert_eq!(fs::read(&registry_file).unwrap(), snapshot);
    fs::remove_file(&lease).unwrap();
    fs::rename(held_as, &lease).unwrap();
    check_registered_path(&registry, &original, false).unwrap();
    assert!(
        !lease.exists(),
        "a verified unlocked lease should be reclaimed"
    );

    // A v1 record has no captured lease identity to authenticate a replacement.
    let mut legacy = records;
    legacy["records"][0]
        .as_object_mut()
        .unwrap()
        .remove("lease_identity");
    fs::write(&lease, b"").unwrap();
    let legacy_snapshot = serde_json::to_vec(&legacy).unwrap();
    fs::write(&registry_file, &legacy_snapshot).unwrap();
    check_registered_path(&registry, &unrelated, false).unwrap();
    assert_protected(&registry, &alias, false);
    assert_eq!(fs::read(&registry_file).unwrap(), legacy_snapshot);
}

#[cfg(unix)]
#[test]
fn dangling_ipc_protection_is_scoped_for_tree_and_batch_writes() {
    use crate::file_commands::{
        apply_workspace_text_edits, bulk_edit::WorkspaceTextEdit, prepare_workspace_text_edit,
    };
    use std::os::unix::fs::symlink;

    let fixture = Fixture::new();
    let root = &fixture.0;
    let notes = root.join("notes");
    let original = root.join("original.md");
    let renamed = root.join("renamed.md");
    let alias = notes.join("draft.md");
    fs::create_dir(&notes).unwrap();
    fs::write(&original, b"baseline").unwrap();
    symlink(root.join("missing.md"), &alias).unwrap();
    let path = |p: &Path| p.to_string_lossy().into_owned();
    let protected = || Some(vec![path(&alias)]);

    rename_markdown_tree_item(
        path(root),
        path(&original),
        "renamed.md".into(),
        protected(),
    )
    .unwrap();
    let error = delete_markdown_tree_item(path(root), path(&notes), protected())
        .err()
        .expect("the protected alias is a descendant");
    assert!(error.contains("target-has-unsaved-document"));

    let prepared =
        tauri::async_runtime::block_on(prepare_workspace_text_edit(path(root), path(&renamed)))
            .unwrap();
    let result = tauri::async_runtime::block_on(apply_workspace_text_edits(
        path(root),
        vec![WorkspaceTextEdit {
            path: prepared.path,
            source_path: None,
            expected_identity: prepared.identity,
            expected_version: Some(prepared.version),
            markdown: "batch edit".into(),
        }],
        protected(),
    ))
    .unwrap();
    assert!(result.failure.is_none());
    assert_eq!(fs::read(&renamed).unwrap(), b"batch edit");
}
