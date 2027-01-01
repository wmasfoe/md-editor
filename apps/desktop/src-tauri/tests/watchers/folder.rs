use super::*;
use crate::watcher_registry::fixture::Fixture;
use std::{
    fs,
    path::Path,
    sync::mpsc::{channel, Sender},
    time::Instant,
};

fn owner(root: &Path, session: u64, watch_id: &str) -> FolderWatchOwner {
    FolderWatchOwner {
        root_path: root.to_str().unwrap().into(),
        workspace_session: session,
        watch_id: watch_id.into(),
    }
}

fn subscribe(
    state: &FolderWatcherState,
    window: &str,
    generation: u64,
    owner: &FolderWatchOwner,
    events: &Sender<(&'static str, Recipient<FolderWatchOwner>)>,
) {
    let events = events.clone();
    install_watch(
        state,
        window,
        generation,
        owner.clone(),
        move |event, recipient| {
            let _ = events.send((event, recipient));
        },
    )
    .unwrap();
}

#[test]
fn shares_a_recursive_root_and_preserves_other_windows_on_cleanup() {
    let fixture = Fixture::new();
    let shared = fixture.directory("shared");
    let nested = shared.join("nested");
    fs::create_dir(&nested).unwrap();
    let other = fixture.directory("other");
    let state = FolderWatcherState::default();
    let (events, receiver) = channel();

    for (window, generation, root) in [
        ("main", 1, &shared),
        ("second", 2, &shared),
        ("third", 3, &other),
    ] {
        state.0.activate(window, generation);
        subscribe(&state, window, generation, &owner(root, 1, window), &events);
    }
    assert_eq!(state.0.directory_count(), 2);

    fs::write(nested.join("initial.md"), "initial").unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut windows = std::collections::HashSet::new();
    while windows.len() < 2 {
        let (event, recipient) = receiver
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap();
        assert_eq!(event, FOLDER_CHANGED_EVENT);
        assert_eq!(recipient.owner.root_path, shared.to_str().unwrap());
        windows.insert(recipient.window);
    }
    assert_eq!(windows, ["main".into(), "second".into()].into());

    state.0.cleanup("main");
    assert_eq!(state.0.directory_count(), 2);
    fs::write(nested.join("later.md"), "surviving").unwrap();
    fs::write(other.join("later.md"), "different root").unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut windows = std::collections::HashSet::new();
    while windows.len() < 2 {
        let (event, recipient) = receiver
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap();
        assert_eq!(event, FOLDER_CHANGED_EVENT);
        assert_ne!(recipient.window, "main");
        windows.insert(recipient.window);
    }
    assert_eq!(windows, ["second".into(), "third".into()].into());

    state.0.cleanup("second");
    state.0.cleanup("third");
    assert_eq!(state.0.directory_count(), 0);
}

#[test]
fn rejects_stale_cancels_and_preserves_a_watch_when_replacement_fails() {
    let fixture = Fixture::new();
    let root = fixture.directory("root");
    let old = owner(&root, 1, "first");
    let absent = owner(&root.join("absent"), 2, "different");
    let state = FolderWatcherState::default();
    let (events, _) = channel();
    state.0.activate("main", 1);
    subscribe(&state, "main", 1, &old, &events);
    assert!(install_watch(&state, "main", 1, absent, |_, _| {}).is_err());
    assert_eq!(state.0.directory_count(), 1);
    let current = owner(&root, 1, "current");
    subscribe(&state, "main", 1, &current, &events);
    assert!(!state.0.stop("main", 1, &old).unwrap());
    state.0.cleanup("main");
    assert!(install_watch(&state, "main", 1, current.clone(), |_, _| {}).is_err());
    state.0.activate("main", 2);
    subscribe(&state, "main", 2, &current, &events);
    assert!(!state.0.stop("main", 1, &current).unwrap());
    assert!(state.0.stop("main", 2, &current).unwrap());
}

#[test]
fn a_rebuilt_directory_emits_changes_after_rearm_in_the_same_workspace_session() {
    let fixture = Fixture::new();
    let root = fixture.directory("workspace");
    let old = owner(&root, 1, "before-removal");
    let state = FolderWatcherState::default();
    let (events, receiver) = channel();
    state.0.activate("main", 1);
    subscribe(&state, "main", 1, &old, &events);
    // Keep the previous directory alive so its filesystem identity cannot be reused.
    fs::rename(&root, fixture.path().join("previous")).unwrap();
    assert!(is_watch_root_missing(&root));
    fs::create_dir(&root).unwrap();

    let next = owner(&root, 1, "after-recreation");
    subscribe(&state, "main", 1, &next, &events);
    assert!(!state.0.stop("main", 1, &old).unwrap());
    fs::write(root.join("new.md"), "current root").unwrap();

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let (event, recipient) = receiver
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap();
        if recipient.owner == next {
            assert_eq!(event, FOLDER_CHANGED_EVENT);
            break;
        }
    }
}

#[test]
fn ignores_internal_paths_but_keeps_documents_and_assets() {
    for ignored in [
        ".git/index",
        "node_modules/dep",
        "target/app",
        "dist/bundle.js",
        ".next/cache",
        ".DS_Store",
        "Thumbs.db",
        "document.md.tmp",
        "document.md.swp",
        "document.md~",
    ] {
        assert!(is_ignored_path(Path::new(ignored)));
    }
    for relevant in ["post.md", "images/photo.png", "subfolder/readme.markdown"] {
        assert!(!is_ignored_path(Path::new(relevant)));
    }
}

#[test]
fn a_workspace_rescan_covers_changes_missed_while_unsubscribed() {
    use crate::file_commands::tree::build_markdown_folder;

    let fixture = Fixture::new();
    let root = fixture.directory("workspace");
    let before = build_markdown_folder(&root).unwrap();
    assert!(before.tree.children.unwrap().is_empty());

    fs::write(root.join("external.md"), "outside the editor").unwrap();
    let after = build_markdown_folder(&root).unwrap();
    let children = after.tree.children.unwrap();
    assert_eq!(children.len(), 1);
    assert_eq!(children[0].name, "external.md");
}
