#[allow(dead_code)]
#[path = "../src/file_identity.rs"]
mod file_identity;
#[path = "../src/editor_windows/identity.rs"]
mod identity;
#[allow(dead_code)]
#[path = "../src/file_commands/path_utils.rs"]
mod path_utils;
#[allow(dead_code)]
#[path = "../src/editor_windows/registry.rs"]
mod registry;

mod file_commands {
    pub(crate) use super::path_utils;
}

use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use identity::{Locator, OpenKind, OpenTarget};
use registry::{
    Assignment, Completion, ObservedPaths, Plan, Registry, RouteOutcome, Snapshot, SnapshotInput,
    WindowSession,
};

struct Files(PathBuf);

impl Files {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("inkpoint-editor-windows-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.0.join(relative)
    }

    fn file(&self, relative: &str) -> PathBuf {
        let path = self.path(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "document").unwrap();
        path
    }
}

impl Drop for Files {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn snapshot_with_occupied(
    revision: u64,
    document: Option<&Path>,
    workspace: Option<&Path>,
    occupied: bool,
) -> Snapshot {
    Snapshot::try_from(SnapshotInput {
        revision,
        document_path: document.map(Path::to_path_buf),
        workspace_path: workspace.map(Path::to_path_buf),
        occupied,
    })
    .unwrap()
}

fn snapshot(revision: u64, document: Option<&Path>, workspace: Option<&Path>) -> Snapshot {
    snapshot_with_occupied(revision, document, workspace, false)
}

/// Canonicalize an existing path independently of the production locator code.
/// Comparing canonical filesystem paths keeps Windows 8.3/verbatim aliases exact
/// without falling back to basename-only matching.
fn canonical_existing(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap()
}

fn inspect(registry: &Registry, next: &Snapshot) -> ObservedPaths {
    inspect_with_extra(registry, next, &[])
}

fn inspect_with_extra(registry: &Registry, next: &Snapshot, extra: &[Locator]) -> ObservedPaths {
    let (_, mut paths) = registry.observe();
    paths.extend(next.document.iter().chain(next.workspace.iter()).cloned());
    paths.extend(extra.iter().cloned());
    paths
        .into_iter()
        .map(|path| {
            let inspected = path.inspect();
            (path, inspected)
        })
        .collect()
}

fn ready(registry: &mut Registry, label: &str, snapshot: Snapshot) -> WindowSession {
    let generation = registry.generation(label).unwrap();
    let paths = inspect(registry, &snapshot);
    registry.ready(label, generation, snapshot, &paths).unwrap();
    WindowSession {
        label: label.into(),
        generation,
    }
}

fn register(
    registry: &mut Registry,
    label: &str,
    document: Option<&Path>,
    workspace: Option<&Path>,
) -> WindowSession {
    registry.register(label.into(), false);
    ready(registry, label, snapshot(1, document, workspace))
}

fn plan(registry: &mut Registry, kind: OpenKind, path: &Path) -> Plan {
    let target = OpenTarget::resolve(kind, path.into()).unwrap();
    let paths = inspect(registry, &Snapshot::default());
    registry.plan(
        &target,
        &paths,
        Instant::now() + Duration::from_secs(20),
        None,
    )
}

fn assigned(plan: Plan) -> Assignment {
    let Plan::Assigned(assignment) = plan else {
        panic!("expected a reserved assignment");
    };
    assignment
}

fn begin_apply(registry: &mut Registry, session: &WindowSession, assignment: &Assignment) {
    registry
        .begin_apply(
            &session.label,
            session.generation,
            assignment.request_id,
            Instant::now(),
        )
        .unwrap();
}

fn settle(
    registry: &mut Registry,
    session: &WindowSession,
    assignment: &Assignment,
    outcome: Completion,
    snapshot: Snapshot,
) -> Result<(), String> {
    let paths = inspect(registry, &snapshot);
    registry.complete(
        session,
        assignment.request_id,
        outcome,
        snapshot,
        &paths,
        Instant::now(),
    )
}

#[test]
fn workspace_path_identity_accepts_real_aliases_and_rejects_another_directory() {
    let files = Files::new();
    let workspace = files.path("workspace");
    fs::create_dir(&workspace).unwrap();
    let nested = workspace.join("nested");
    fs::create_dir(&nested).unwrap();
    let lexical_alias = nested.join("..");
    assert_eq!(
        canonical_existing(&lexical_alias),
        canonical_existing(&workspace)
    );

    // Same basename in a different directory must stay distinct.
    let other_parent = files.path("other");
    fs::create_dir(&other_parent).unwrap();
    let other = other_parent.join("workspace");
    fs::create_dir(&other).unwrap();
    assert_ne!(canonical_existing(&workspace), canonical_existing(&other));

    let workspace_target = OpenTarget::resolve(OpenKind::Workspace, workspace.clone()).unwrap();
    let alias_target = OpenTarget::resolve(OpenKind::Workspace, lexical_alias.clone()).unwrap();
    let other_target = OpenTarget::resolve(OpenKind::Workspace, other.clone()).unwrap();
    assert_eq!(alias_target.resolved.path, canonical_existing(&workspace));
    assert!(workspace_target.resolved.same_entry(&alias_target.resolved));
    assert!(!workspace_target.resolved.same_entry(&other_target.resolved));

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let symlink_alias = files.path("workspace-symlink");
        symlink(&workspace, &symlink_alias).unwrap();
        assert_eq!(
            canonical_existing(&symlink_alias),
            canonical_existing(&workspace)
        );
        let symlink_target = OpenTarget::resolve(OpenKind::Workspace, symlink_alias).unwrap();
        assert!(workspace_target
            .resolved
            .same_entry(&symlink_target.resolved));
    }
}

#[test]
fn cold_start_workspace_reuses_only_an_unoccupied_initial_main() {
    let files = Files::new();
    let workspace = files.path("workspace");
    fs::create_dir(&workspace).unwrap();
    let other_workspace = files.path("other-workspace");
    fs::create_dir(&other_workspace).unwrap();
    let mut registry = Registry::default();
    registry.register("main".into(), false);
    let deadline = Instant::now() + Duration::from_secs(20);
    let target = OpenTarget::resolve(OpenKind::Workspace, workspace.clone()).unwrap();
    let paths = inspect(&registry, &Snapshot::default());
    let first = assigned(registry.plan(&target, &paths, deadline, None));
    assert_eq!(first.label, "main");
    assert!(!first.create);
    assert!(!first.ready);

    let other = OpenTarget::resolve(OpenKind::Workspace, other_workspace.clone()).unwrap();
    let paths = inspect(&registry, &Snapshot::default());
    let second = assigned(registry.plan(&other, &paths, deadline, None));
    assert_ne!(second.label, "main");
    assert!(second.create);

    let main = ready(&mut registry, "main", Snapshot::default());
    let delivery = registry
        .take("main", main.generation, Instant::now())
        .unwrap()
        .unwrap();
    assert_eq!(delivery.kind, OpenKind::Workspace);
    assert_eq!(
        canonical_existing(Path::new(&delivery.path)),
        canonical_existing(&workspace)
    );

    // A reload while main is still becoming ready retires the old generation but
    // keeps the reserved workspace delivery for the replacement page.
    let mut reloaded = Registry::default();
    reloaded.register("main".into(), false);
    let reload_paths = inspect(&reloaded, &Snapshot::default());
    let reserved = assigned(reloaded.plan(&target, &reload_paths, deadline, None));
    assert_eq!(reserved.label, "main");
    assert!(reloaded.page_started("main"));
    let replacement = ready(&mut reloaded, "main", Snapshot::default());
    assert_eq!(
        reloaded
            .take("main", replacement.generation, Instant::now())
            .unwrap()
            .unwrap()
            .request_id,
        reserved.request_id.to_string()
    );

    // A ready empty non-initial window is not a cold-start main replacement.
    let mut explicit_empty = Registry::default();
    register(&mut explicit_empty, "editor-empty", None, None);
    let paths = inspect(&explicit_empty, &Snapshot::default());
    assert!(assigned(explicit_empty.plan(&target, &paths, deadline, None)).create);

    // Once the initial main is occupied by a document or an active blank draft, a
    // workspace opens independently instead of replacing it.
    let mut dirty = Registry::default();
    let document = files.file("dirty.md");
    register(&mut dirty, "main", Some(&document), None);
    let paths = inspect(&dirty, &Snapshot::default());
    assert!(assigned(dirty.plan(&target, &paths, deadline, None)).create);

    let mut occupied_blank = Registry::default();
    occupied_blank.register("main".into(), false);
    let main = ready(
        &mut occupied_blank,
        "main",
        snapshot_with_occupied(1, None, None, true),
    );
    assert!(assigned(occupied_blank.plan(&target, &paths, deadline, None)).create);
    assert!(!occupied_blank
        .take("main", main.generation, Instant::now())
        .unwrap()
        .is_some_and(|delivery| delivery.kind == OpenKind::Workspace));
}

#[test]
fn already_open_document_wins_over_the_innermost_workspace_and_other_focus() {
    let files = Files::new();
    let document = files.file("outer/inner/document.md");
    let other = files.file("outer/inner/other.md");
    let alias = files.path("document-alias.md");
    fs::hard_link(&document, &alias).unwrap();
    let mut registry = Registry::default();
    register(
        &mut registry,
        "main",
        Some(&document),
        Some(&files.path("outer")),
    );
    register(
        &mut registry,
        "inner",
        Some(&other),
        Some(&files.path("outer/inner")),
    );
    registry.record_focus("inner");
    assert_eq!(registry.most_recent(true).as_deref(), Some("inner"));

    assert!(
        matches!(plan(&mut registry, OpenKind::Document, &document), Plan::Focus(label) if label == "main")
    );
    assert!(
        matches!(plan(&mut registry, OpenKind::Document, &alias), Plan::Focus(label) if label == "main")
    );
}

#[test]
fn a_new_workspace_skips_an_owned_initial_document_and_reserves_its_next_candidate() {
    let files = Files::new();
    let held = files.file("workspace/held.md");
    let available = files.file("workspace/available.md");
    let workspace = files.path("workspace");
    let mut registry = Registry::default();
    register(&mut registry, "main", Some(&held), None);
    let assignment = assigned(plan(&mut registry, OpenKind::Workspace, &workspace));
    let receiver = ready(&mut registry, &assignment.label, snapshot(1, None, None));
    registry
        .take(&receiver.label, receiver.generation, Instant::now())
        .unwrap()
        .unwrap();
    for (path, expected) in [(&held, false), (&available, true)] {
        let candidate = OpenTarget::resolve(OpenKind::Document, path.clone()).unwrap();
        let observed = inspect(&registry, &snapshot(2, Some(path), None));
        assert_eq!(
            registry
                .reserve_initial_document(
                    &receiver,
                    assignment.request_id,
                    candidate,
                    &observed,
                    Instant::now()
                )
                .unwrap(),
            expected
        );
    }
    assert!(matches!(
        plan(&mut registry, OpenKind::Document, &available),
        Plan::Wait
    ));
    registry
        .begin_apply(
            &receiver.label,
            receiver.generation,
            assignment.request_id,
            Instant::now(),
        )
        .unwrap();
    settle(
        &mut registry,
        &receiver,
        &assignment,
        Completion::Opened,
        snapshot(2, Some(&available), Some(&workspace)),
    )
    .unwrap();
    assert!(
        matches!(plan(&mut registry, OpenKind::Document, &available), Plan::Focus(label) if label == receiver.label)
    );
}

#[test]
fn distinct_documents_wait_for_the_same_deepest_workspace_and_duplicates_join() {
    let files = Files::new();
    let first = files.file("outer/inner/first.md");
    let second = files.file("outer/inner/second.md");
    let alias = files.path("first-alias.md");
    fs::hard_link(&first, &alias).unwrap();
    let deep = files.path("outer/inner");
    let mut registry = Registry::default();
    register(&mut registry, "main", None, Some(&files.path("outer")));
    let inner = register(&mut registry, "inner", None, Some(&deep));
    registry.record_focus("main");

    let assignment = assigned(plan(&mut registry, OpenKind::Document, &first));
    assert_eq!(assignment.label, "inner");
    assert!(assignment.ready);
    let Plan::Join(joined) = plan(&mut registry, OpenKind::Document, &alias) else {
        panic!("in-flight aliases must coalesce");
    };
    let changes = registry.subscribe();
    assert!(matches!(
        plan(&mut registry, OpenKind::Document, &second),
        Plan::Wait
    ));
    assert!(registry
        .take("main", registry.generation("main").unwrap(), Instant::now())
        .unwrap()
        .is_none());
    let delivery = registry
        .take("inner", inner.generation, Instant::now())
        .unwrap()
        .unwrap();
    assert_eq!(delivery.request_id, assignment.request_id.to_string());
    assert!(registry
        .take("inner", inner.generation, Instant::now())
        .unwrap()
        .is_none());
    begin_apply(&mut registry, &inner, &assignment);

    settle(
        &mut registry,
        &inner,
        &assignment,
        Completion::Opened,
        snapshot(2, Some(&first), Some(&deep)),
    )
    .unwrap();
    assert!(changes.has_changed().unwrap());
    assert_eq!(
        joined.borrow().as_ref().unwrap().as_ref().unwrap().outcome,
        RouteOutcome::Opened
    );
    assert_eq!(
        assigned(plan(&mut registry, OpenKind::Document, &second)).label,
        "inner"
    );
}

#[test]
fn folders_focus_the_original_window_and_other_folders_reserve_new_windows() {
    let files = Files::new();
    files.file("a/file.md");
    let document = files.file("b/new.md");
    let a = files.path("a");
    let b = files.path("b");
    let mut registry = Registry::default();
    register(&mut registry, "main", None, Some(&a));

    assert!(
        matches!(plan(&mut registry, OpenKind::Workspace, &a.join("..").join("a")), Plan::Focus(label) if label == "main")
    );
    let folder = assigned(plan(&mut registry, OpenKind::Workspace, &b));
    assert!(folder.create);
    assert!(folder.label.starts_with("editor-"));
    assert!(matches!(
        plan(&mut registry, OpenKind::Workspace, &b),
        Plan::Join(_)
    ));
    assert!(matches!(
        plan(&mut registry, OpenKind::Document, &document),
        Plan::Wait
    ));
    assert_ne!(registry.new_window(), folder.label);
}

#[test]
fn native_reopen_reserves_a_window_once_and_quit_freezes_all_open_admissions() {
    let mut registry = Registry::default();
    registry.begin_open().unwrap();
    registry.begin_open().unwrap();
    let (label, create) = registry.reopen();
    assert!(create);
    assert_eq!(registry.reopen(), (label.clone(), false));
    assert!(registry.freeze().is_err());
    ready(&mut registry, &label, snapshot(1, None, None));
    registry.end_open();
    assert!(registry.freeze().is_err());
    registry.end_open();
    registry.freeze().unwrap();
    assert!(registry.begin_open().is_err());
    registry.thaw();
    registry.begin_open().unwrap();
    assert_eq!(registry.reopen(), (label, false));
    registry.end_open();
}

#[test]
fn reload_delivers_unclaimed_requests_to_the_new_generation_and_fails_claimed_requests() {
    let files = Files::new();
    let path = files.file("document.md");
    let mut registry = Registry::default();
    let first = register(&mut registry, "main", None, None);
    let assignment = assigned(plan(&mut registry, OpenKind::Document, &path));
    assert!(registry.page_started("main"));
    assert!(registry
        .take("main", first.generation, Instant::now())
        .is_err());
    let next = ready(&mut registry, "main", snapshot(1, None, None));
    assert!(next.generation > first.generation);
    let delivery = registry
        .take("main", next.generation, Instant::now())
        .unwrap()
        .unwrap();
    assert_eq!(delivery.generation, next.generation);
    assert_eq!(delivery.request_id, assignment.request_id.to_string());
    assert!(registry.page_started("main"));
    assert!(assignment
        .outcome
        .borrow()
        .as_ref()
        .unwrap()
        .as_ref()
        .unwrap_err()
        .contains("reloaded"));
    assert!(settle(
        &mut registry,
        &next,
        &assignment,
        Completion::Opened,
        snapshot(2, Some(&path), None)
    )
    .is_err());
    let current = ready(&mut registry, "main", snapshot(1, None, None));
    assert!(current.generation > next.generation);
    assert!(registry
        .take("main", current.generation, Instant::now())
        .unwrap()
        .is_none());
}

#[test]
fn close_and_expiry_release_reservations_and_the_old_receipt_cannot_claim_a_retry() {
    let files = Files::new();
    let path = files.file("document.md");
    let mut registry = Registry::default();
    let owner = register(&mut registry, "main", None, None);
    let target = OpenTarget::resolve(OpenKind::Document, path.clone()).unwrap();
    let paths = inspect(&registry, &Snapshot::default());
    let deadline = Instant::now() + Duration::from_secs(10);
    let timed = assigned(registry.plan(&target, &paths, deadline, None));
    registry
        .take("main", owner.generation, deadline - Duration::from_secs(1))
        .unwrap()
        .unwrap();
    assert!(registry
        .begin_apply("main", owner.generation, timed.request_id, deadline)
        .is_err());
    assert!(registry.freeze().is_err());
    registry.abort_before_apply("main", timed.request_id, "Timed out");
    assert_eq!(
        timed
            .outcome
            .borrow()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap_err(),
        "Timed out"
    );
    let retried = assigned(plan(&mut registry, OpenKind::Document, &path));
    assert_ne!(retried.request_id, timed.request_id);
    assert!(settle(
        &mut registry,
        &owner,
        &timed,
        Completion::Opened,
        snapshot(2, Some(&path), None)
    )
    .is_err());
    registry.unregister("main", "Editor closed");
    assert_eq!(
        retried
            .outcome
            .borrow()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap_err(),
        "Editor closed"
    );
    assert!(assigned(plan(&mut registry, OpenKind::Document, &path)).create);
}

#[test]
fn a_receipt_uses_native_window_and_generation_and_requires_a_claim() {
    let files = Files::new();
    let path = files.file("document.md");
    let mut registry = Registry::default();
    let main = register(&mut registry, "main", None, None);
    let other = register(&mut registry, "other", None, None);
    registry.record_focus("main");
    let assignment = assigned(plan(&mut registry, OpenKind::Document, &path));

    assert!(settle(
        &mut registry,
        &main,
        &assignment,
        Completion::Opened,
        snapshot(2, Some(&path), None)
    )
    .is_err());
    registry
        .take("main", main.generation, Instant::now())
        .unwrap()
        .unwrap();
    assert!(registry
        .begin_apply(
            "other",
            other.generation,
            assignment.request_id,
            Instant::now()
        )
        .is_err());
    assert!(registry
        .begin_apply(
            "main",
            other.generation,
            assignment.request_id,
            Instant::now()
        )
        .is_err());
    assert!(settle(
        &mut registry,
        &main,
        &assignment,
        Completion::Opened,
        snapshot(2, Some(&path), None)
    )
    .is_err());
    begin_apply(&mut registry, &main, &assignment);
    assert!(settle(
        &mut registry,
        &other,
        &assignment,
        Completion::Opened,
        snapshot(2, Some(&path), None)
    )
    .is_err());
    settle(
        &mut registry,
        &main,
        &assignment,
        Completion::Opened,
        snapshot(2, Some(&path), None),
    )
    .unwrap();
}

#[test]
fn settling_folder_switch_updates_both_owners_and_rejects_older_snapshots() {
    let files = Files::new();
    let old_doc = files.file("old/old.md");
    let new_doc = files.file("new/new.md");
    let mut registry = Registry::default();
    let assignment = assigned(plan(&mut registry, OpenKind::Workspace, &files.path("new")));
    let window = ready(
        &mut registry,
        &assignment.label,
        snapshot(2, Some(&old_doc), Some(&files.path("old"))),
    );
    registry
        .take(&window.label, window.generation, Instant::now())
        .unwrap()
        .unwrap();
    let initial = OpenTarget::resolve(OpenKind::Document, new_doc.clone()).unwrap();
    let paths = inspect(&registry, &snapshot(0, Some(&new_doc), None));
    assert!(registry
        .reserve_initial_document(
            &window,
            assignment.request_id,
            initial.clone(),
            &paths,
            Instant::now()
        )
        .unwrap());
    begin_apply(&mut registry, &window, &assignment);
    assert!(registry
        .reserve_initial_document(
            &window,
            assignment.request_id,
            initial,
            &paths,
            Instant::now()
        )
        .is_err());
    settle(
        &mut registry,
        &window,
        &assignment,
        Completion::Opened,
        snapshot(4, Some(&new_doc), Some(&files.path("new"))),
    )
    .unwrap();
    let stale = snapshot(3, Some(&old_doc), Some(&files.path("old")));
    let paths = inspect(&registry, &stale);
    assert!(registry
        .update(&window.label, window.generation, stale, &paths)
        .is_err());
    assert!(
        matches!(plan(&mut registry, OpenKind::Document, &new_doc), Plan::Focus(label) if label == window.label)
    );
    assert!(
        matches!(plan(&mut registry, OpenKind::Workspace, &files.path("new")), Plan::Focus(label) if label == window.label)
    );
    assert!(assigned(plan(&mut registry, OpenKind::Workspace, &files.path("old"))).create);
}

#[test]
fn cancellation_keeps_published_owners_and_releases_the_destination() {
    let files = Files::new();
    let current = files.file("current.md");
    let next = files.file("next.md");
    let mut registry = Registry::default();
    let main = register(&mut registry, "main", Some(&current), None);
    let first = assigned(plan(&mut registry, OpenKind::Document, &next));
    registry
        .take("main", main.generation, Instant::now())
        .unwrap()
        .unwrap();
    settle(
        &mut registry,
        &main,
        &first,
        Completion::Cancelled,
        snapshot(1, Some(&current), None),
    )
    .unwrap();
    assert_eq!(
        first
            .outcome
            .borrow()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .outcome,
        RouteOutcome::Cancelled
    );
    assert!(
        matches!(plan(&mut registry, OpenKind::Document, &current), Plan::Focus(label) if label == "main")
    );
    assert_ne!(
        assigned(plan(&mut registry, OpenKind::Document, &next)).request_id,
        first.request_id
    );
}

#[test]
fn refreshing_a_replaced_path_matches_new_hard_links_and_releases_old_links() {
    let files = Files::new();
    let document = files.file("document.md");
    let replacement = files.file("replacement.md");
    let old_alias = files.path("old-alias.md");
    let new_alias = files.path("new-alias.md");
    fs::hard_link(&document, &old_alias).unwrap();
    fs::hard_link(&replacement, &new_alias).unwrap();
    let mut registry = Registry::default();
    register(&mut registry, "main", Some(&document), None);
    fs::rename(&replacement, &document).unwrap();

    assert!(
        matches!(plan(&mut registry, OpenKind::Document, &document), Plan::Focus(label) if label == "main")
    );
    assert!(
        matches!(plan(&mut registry, OpenKind::Document, &new_alias), Plan::Focus(label) if label == "main")
    );
    assert!(matches!(
        plan(&mut registry, OpenKind::Document, &old_alias),
        Plan::Assigned(_)
    ));
}

#[test]
fn navigation_is_delivered_unchanged_only_with_the_first_open() {
    let files = Files::new();
    let document = files.file("document.md");
    let mut registry = Registry::default();
    let main = register(&mut registry, "main", None, None);
    let target = OpenTarget::resolve(OpenKind::Document, document.clone()).unwrap();
    let paths = inspect(&registry, &Snapshot::default());
    let navigation = serde_json::json!({ "line": 12, "column": 3, "marker": "#中文" });
    let deadline = Instant::now() + Duration::from_secs(10);
    let assignment = assigned(registry.plan(&target, &paths, deadline, Some(&navigation)));
    let delivery = registry
        .take("main", main.generation, Instant::now())
        .unwrap()
        .unwrap();
    assert_eq!(delivery.navigation, Some(navigation.clone()));
    assert!(Path::new(&delivery.path).is_absolute());
    assert_eq!(delivery.kind, OpenKind::Document);
    begin_apply(&mut registry, &main, &assignment);
    settle(
        &mut registry,
        &main,
        &assignment,
        Completion::Opened,
        snapshot(2, Some(&document), None),
    )
    .unwrap();
    let paths = inspect(&registry, &Snapshot::default());
    let repeat = assigned(registry.plan(&target, &paths, deadline, Some(&navigation)));
    assert_eq!(repeat.label, "main");
    assert!(!repeat.create);
    assert!(repeat.ready);
    let repeated_delivery = registry
        .take("main", main.generation, Instant::now())
        .unwrap()
        .unwrap();
    assert_eq!(repeated_delivery.navigation, Some(navigation.clone()));
    assert!(repeated_delivery.navigation_only);
    begin_apply(&mut registry, &main, &repeat);
    let settled = settle(
        &mut registry,
        &main,
        &repeat,
        Completion::Positioned,
        snapshot(2, Some(&document), None),
    );
    assert!(settled.is_ok());
    assert!(matches!(
        repeat
            .outcome
            .borrow()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .outcome,
        RouteOutcome::Positioned
    ));

    let unpositioned = assigned(registry.plan(&target, &paths, deadline, Some(&navigation)));
    registry
        .take("main", main.generation, Instant::now())
        .unwrap()
        .unwrap();
    begin_apply(&mut registry, &main, &unpositioned);
    assert!(settle(
        &mut registry,
        &main,
        &unpositioned,
        Completion::Unpositioned,
        snapshot(2, Some(&document), None),
    )
    .is_ok());
    assert!(matches!(
        unpositioned
            .outcome
            .borrow()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .outcome,
        RouteOutcome::Unpositioned
    ));

    // Ordinary duplicate open without an explicit navigation still only focuses.
    assert!(
        matches!(registry.plan(&target, &paths, deadline, None), Plan::Focus(label) if label == "main")
    );
}

#[test]
fn apply_wins_the_timeout_and_keeps_aliases_reserved_until_the_late_success_receipt() {
    let files = Files::new();
    let root = files.path("workspace");
    let path = files.file("workspace/document.md");
    let another = files.file("workspace/other.md");
    let independent = files.file("independent/document.md");
    let alias = files.path("alias.md");
    fs::hard_link(&path, &alias).unwrap();
    let mut registry = Registry::default();
    let owner = register(&mut registry, "main", None, Some(&root));
    register(&mut registry, "independent", None, independent.parent());
    let target = OpenTarget::resolve(OpenKind::Document, path.clone()).unwrap();
    let paths = inspect(&registry, &Snapshot::default());
    let start = Instant::now();
    let deadline = start + Duration::from_secs(1);
    let assignment = assigned(registry.plan(&target, &paths, deadline, None));
    registry
        .take("main", owner.generation, start)
        .unwrap()
        .unwrap();
    registry
        .begin_apply("main", owner.generation, assignment.request_id, start)
        .unwrap();
    assert!(registry
        .begin_apply("main", owner.generation, assignment.request_id, start)
        .is_err());

    registry.abort_before_apply("main", assignment.request_id, "Timed out");
    registry.abort_before_apply("main", assignment.request_id, "The caller disconnected");
    assert!(assignment.outcome.borrow().is_none());
    let Plan::Join(duplicate) = plan(&mut registry, OpenKind::Document, &alias) else {
        panic!("same target must join an applying reservation");
    };
    assert!(matches!(
        plan(&mut registry, OpenKind::Document, &another),
        Plan::Wait
    ));
    let other = assigned(plan(&mut registry, OpenKind::Document, &independent));
    assert_eq!(other.label, "independent");
    registry.abort_before_apply(&other.label, other.request_id, "Fixture finished");

    let landed = snapshot(2, Some(&path), Some(&root));
    let observed = inspect(&registry, &landed);
    registry
        .complete(
            &owner,
            assignment.request_id,
            Completion::Opened,
            landed,
            &observed,
            deadline,
        )
        .unwrap();
    assert_eq!(
        duplicate
            .borrow()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap()
            .outcome,
        RouteOutcome::Opened
    );
    assert!(
        matches!(plan(&mut registry, OpenKind::Document, &alias), Plan::Focus(label) if label == "main")
    );
    assert_eq!(
        assigned(plan(&mut registry, OpenKind::Document, &another)).label,
        "main"
    );
}

#[test]
fn applying_failure_releases_reservation_and_late_receipt_cannot_affect_retry() {
    let files = Files::new();
    let current = files.file("current.md");
    let path = files.file("document.md");
    let mut registry = Registry::default();
    let owner = register(&mut registry, "main", Some(&current), None);
    let assignment = assigned(plan(&mut registry, OpenKind::Document, &path));
    registry
        .take("main", owner.generation, Instant::now())
        .unwrap()
        .unwrap();
    begin_apply(&mut registry, &owner, &assignment);
    settle(
        &mut registry,
        &owner,
        &assignment,
        Completion::Failed,
        snapshot(1, Some(&current), None),
    )
    .unwrap();
    assert!(assignment.outcome.borrow().as_ref().unwrap().is_err());

    let retry = assigned(plan(&mut registry, OpenKind::Document, &path));
    assert!(settle(
        &mut registry,
        &owner,
        &assignment,
        Completion::Opened,
        snapshot(2, Some(&path), None)
    )
    .is_err());
    assert!(retry.outcome.borrow().is_none());
    assert!(
        matches!(plan(&mut registry, OpenKind::Document, &current), Plan::Focus(label) if label == "main")
    );
}

#[test]
fn reload_and_destroy_each_invalidate_applying_reservations_and_unblock_exit() {
    let files = Files::new();
    let path = files.file("document.md");
    for reload in [true, false] {
        let mut registry = Registry::default();
        let owner = register(&mut registry, "main", None, None);
        let assignment = assigned(plan(&mut registry, OpenKind::Document, &path));
        registry
            .take("main", owner.generation, Instant::now())
            .unwrap()
            .unwrap();
        begin_apply(&mut registry, &owner, &assignment);
        assert!(registry.freeze().is_err());
        let reason = if reload {
            assert!(registry.page_started("main"));
            "reloaded"
        } else {
            registry.unregister("main", "The target editor closed");
            "closed"
        };
        assert!(assignment
            .outcome
            .borrow()
            .as_ref()
            .unwrap()
            .as_ref()
            .unwrap_err()
            .contains(reason));
        registry.freeze().unwrap();
        registry.thaw();
        let replacement = if reload {
            ready(&mut registry, "main", snapshot(1, None, None))
        } else {
            register(&mut registry, "main", None, None)
        };
        let retry = assigned(plan(&mut registry, OpenKind::Document, &path));
        assert!(replacement.generation > owner.generation);
        assert!(settle(
            &mut registry,
            &owner,
            &assignment,
            Completion::Opened,
            snapshot(2, Some(&path), None)
        )
        .is_err());
        assert!(retry.outcome.borrow().is_none());
    }
}

#[test]
fn invalid_completion_releases_only_the_current_applying_claim() {
    let files = Files::new();
    let path = files.file("document.md");
    let mut registry = Registry::default();
    let owner = register(&mut registry, "main", None, None);
    let assignment = assigned(plan(&mut registry, OpenKind::Document, &path));
    registry
        .take("main", owner.generation, Instant::now())
        .unwrap()
        .unwrap();
    begin_apply(&mut registry, &owner, &assignment);

    let stale = WindowSession {
        label: owner.label.clone(),
        generation: owner.generation + 1,
    };
    registry.fail_completion(&stale, assignment.request_id, "Invalid snapshot");
    assert!(assignment.outcome.borrow().is_none());
    registry.fail_completion(&owner, assignment.request_id, "Invalid snapshot");
    assert!(assignment.outcome.borrow().as_ref().unwrap().is_err());
    assert!(registry.freeze().is_ok());
}

#[test]
fn an_independent_save_in_an_existing_workspace_publishes_its_document() {
    let files = Files::new();
    let first = files.file("workspace/first.md");
    let saved = files.file("workspace/saved.md");
    let root = files.path("workspace");
    let mut registry = Registry::default();
    register(&mut registry, "main", Some(&first), Some(&root));
    let second = register(&mut registry, "second", None, None);
    let next = snapshot(2, Some(&saved), Some(&root));
    let observed = inspect(&registry, &next);
    registry
        .update(&second.label, second.generation, next, &observed)
        .unwrap();
    assert!(
        matches!(plan(&mut registry, OpenKind::Document, &saved), Plan::Focus(label) if label == second.label)
    );
    assert!(
        matches!(plan(&mut registry, OpenKind::Workspace, &root), Plan::Focus(label) if label == "main")
    );
}

#[test]
fn navigation_only_confirms_native_identity_for_real_hard_links_and_rejects_different_files() {
    let files = Files::new();
    let document = files.file("document.md");
    let alias = files.path("alias.md");
    fs::hard_link(&document, &alias).unwrap();
    let other = files.file("other.md");
    let mut registry = Registry::default();
    let main = register(&mut registry, "main", Some(&document), None);
    let deadline = Instant::now() + Duration::from_secs(10);
    let target = OpenTarget::resolve(OpenKind::Document, alias.clone()).unwrap();
    let paths = inspect(&registry, &Snapshot::default());

    // An ordinary duplicate open without navigation still only focuses.
    assert!(matches!(
        registry.plan(&target, &paths, deadline, None),
        Plan::Focus(label) if label == "main"
    ));

    let navigation = serde_json::json!({"kind": "fragment", "fragment": "target"});
    let assignment = assigned(registry.plan(&target, &paths, deadline, Some(&navigation)));
    let delivery = registry
        .take("main", main.generation, Instant::now())
        .unwrap()
        .unwrap();
    assert!(delivery.navigation_only);
    begin_apply(&mut registry, &main, &assignment);

    let live_document = Locator::document(document.clone());
    let live_other = Locator::document(other.clone());
    let observed = inspect_with_extra(
        &registry,
        &Snapshot::default(),
        &[live_document.clone(), live_other.clone()],
    );
    assert!(registry
        .verify_navigation_target(
            "main",
            main.generation,
            assignment.request_id,
            &live_document,
            &observed,
            Instant::now(),
        )
        .unwrap());
    assert!(!registry
        .verify_navigation_target(
            "main",
            main.generation,
            assignment.request_id,
            &live_other,
            &observed,
            Instant::now(),
        )
        .unwrap());
    assert!(registry
        .verify_navigation_target(
            "main",
            main.generation + 1,
            assignment.request_id,
            &live_document,
            &observed,
            Instant::now(),
        )
        .is_err());
    assert!(registry
        .verify_navigation_target(
            "main",
            main.generation,
            uuid::Uuid::new_v4(),
            &live_document,
            &observed,
            Instant::now(),
        )
        .is_err());

    // Replacing the target alias after planning changes its native identity.
    let replacement = files.file("replacement.md");
    fs::remove_file(&alias).unwrap();
    fs::rename(&replacement, &alias).unwrap();
    let observed = inspect_with_extra(
        &registry,
        &Snapshot::default(),
        &[live_document.clone(), live_other.clone()],
    );
    assert!(!registry
        .verify_navigation_target(
            "main",
            main.generation,
            assignment.request_id,
            &live_document,
            &observed,
            Instant::now(),
        )
        .unwrap());
}

#[test]
fn navigation_only_rejects_live_path_replacement_document_swap_after_verify_and_reload() {
    let files = Files::new();
    let document = files.file("document.md");
    let alias = files.path("alias.md");
    fs::hard_link(&document, &alias).unwrap();
    let replacement = files.file("replacement.md");
    let mut registry = Registry::default();
    let main = register(&mut registry, "main", Some(&document), None);
    let deadline = Instant::now() + Duration::from_secs(10);
    let navigation = serde_json::json!({"kind": "fragment", "fragment": "target"});
    let target = OpenTarget::resolve(OpenKind::Document, alias.clone()).unwrap();
    let paths = inspect(&registry, &Snapshot::default());
    let assignment = assigned(registry.plan(&target, &paths, deadline, Some(&navigation)));
    registry
        .take("main", main.generation, Instant::now())
        .unwrap()
        .unwrap();
    begin_apply(&mut registry, &main, &assignment);
    let live_document = Locator::document(document.clone());
    let observed = inspect_with_extra(
        &registry,
        &Snapshot::default(),
        std::slice::from_ref(&live_document),
    );
    assert!(registry
        .verify_navigation_target(
            "main",
            main.generation,
            assignment.request_id,
            &live_document,
            &observed,
            Instant::now(),
        )
        .unwrap());

    // Replacing the open document path after verification invalidates positioning.
    fs::remove_file(&document).unwrap();
    fs::rename(&replacement, &document).unwrap();
    let observed = inspect_with_extra(
        &registry,
        &Snapshot::default(),
        std::slice::from_ref(&live_document),
    );
    assert!(!registry
        .verify_navigation_target(
            "main",
            main.generation,
            assignment.request_id,
            &live_document,
            &observed,
            Instant::now(),
        )
        .unwrap());

    // A verified request cannot position after the window switched documents.
    let files = Files::new();
    let document = files.file("document.md");
    let alias = files.path("alias.md");
    fs::hard_link(&document, &alias).unwrap();
    let other = files.file("other.md");
    let mut registry = Registry::default();
    let main = register(&mut registry, "main", Some(&document), None);
    let target = OpenTarget::resolve(OpenKind::Document, alias.clone()).unwrap();
    let paths = inspect(&registry, &Snapshot::default());
    let assignment = assigned(registry.plan(&target, &paths, deadline, Some(&navigation)));
    registry
        .take("main", main.generation, Instant::now())
        .unwrap()
        .unwrap();
    begin_apply(&mut registry, &main, &assignment);
    let live_document = Locator::document(document.clone());
    let observed = inspect_with_extra(
        &registry,
        &Snapshot::default(),
        std::slice::from_ref(&live_document),
    );
    assert!(registry
        .verify_navigation_target(
            "main",
            main.generation,
            assignment.request_id,
            &live_document,
            &observed,
            Instant::now(),
        )
        .unwrap());
    let switched = snapshot(2, Some(&other), None);
    let observed = inspect(&registry, &switched);
    registry
        .update("main", main.generation, switched, &observed)
        .unwrap();
    assert!(!registry
        .verify_navigation_target(
            "main",
            main.generation,
            assignment.request_id,
            &live_document,
            &observed,
            Instant::now(),
        )
        .unwrap());
    assert!(settle(
        &mut registry,
        &main,
        &assignment,
        Completion::Positioned,
        snapshot(2, Some(&other), None),
    )
    .is_err());

    // Reload invalidates the pending request and rejects the stale generation.
    let files = Files::new();
    let document = files.file("document.md");
    let alias = files.path("alias.md");
    fs::hard_link(&document, &alias).unwrap();
    let mut registry = Registry::default();
    let main = register(&mut registry, "main", Some(&document), None);
    let target = OpenTarget::resolve(OpenKind::Document, alias.clone()).unwrap();
    let paths = inspect(&registry, &Snapshot::default());
    let assignment = assigned(registry.plan(&target, &paths, deadline, Some(&navigation)));
    registry
        .take("main", main.generation, Instant::now())
        .unwrap()
        .unwrap();
    begin_apply(&mut registry, &main, &assignment);
    assert!(registry.page_started("main"));
    let replacement = ready(&mut registry, "main", snapshot(1, Some(&document), None));
    assert!(replacement.generation > main.generation);
    let live_document = Locator::document(document.clone());
    let observed = inspect_with_extra(
        &registry,
        &Snapshot::default(),
        std::slice::from_ref(&live_document),
    );
    assert!(registry
        .verify_navigation_target(
            "main",
            main.generation,
            assignment.request_id,
            &live_document,
            &observed,
            Instant::now(),
        )
        .is_err());
    assert!(settle(
        &mut registry,
        &main,
        &assignment,
        Completion::Positioned,
        snapshot(2, Some(&document), None),
    )
    .is_err());
}
