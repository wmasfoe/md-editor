use super::*;
use crate::watcher_registry::{fixture::Fixture, WatchBatch, WatchEventResult};
use std::{
    fs,
    path::Path,
    sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender},
    time::{Duration, Instant},
};

const EVENT_TIMEOUT: Duration = Duration::from_secs(5);
/// FOLDER_DEBOUNCE (300ms) plus a margin to surface a late stray event.
const QUIET_AFTER_EVENTS: Duration = Duration::from_millis(450);

fn owner(root: &Path, session: u64, watch_id: &str) -> FolderWatchOwner {
    FolderWatchOwner {
        root_path: root.to_str().unwrap().into(),
        workspace_session: session,
        watch_id: watch_id.into(),
    }
}

fn recipient(
    window: &str,
    generation: u64,
    root: &Path,
    session: u64,
    watch_id: &str,
) -> Recipient<FolderWatchOwner> {
    Recipient {
        window: window.into(),
        generation,
        owner: owner(root, session, watch_id),
    }
}

#[derive(Clone, Copy)]
struct ExpectedFolder<'a> {
    window: &'a str,
    root: &'a Path,
    session: u64,
    watch_id: &'a str,
    generation: u64,
}

fn matches_folder_change(
    event: &str,
    recipient: &Recipient<FolderWatchOwner>,
    expected: &ExpectedFolder<'_>,
) -> bool {
    event == FOLDER_CHANGED_EVENT
        && recipient.window == expected.window
        && recipient.owner.root_path == expected.root.to_str().unwrap()
        && recipient.owner.workspace_session == expected.session
        && recipient.owner.watch_id == expected.watch_id
        && recipient.generation == expected.generation
}

fn describe_folder_event(event: &str, recipient: &Recipient<FolderWatchOwner>) -> String {
    format!(
        "event={event} window={} root={} session={} watch_id={} generation={}",
        recipient.window,
        recipient.owner.root_path,
        recipient.owner.workspace_session,
        recipient.owner.watch_id,
        recipient.generation
    )
}

fn receive_folder_changes(
    receiver: &Receiver<(&'static str, Recipient<FolderWatchOwner>)>,
    required: &[ExpectedFolder<'_>],
    allowed: &[ExpectedFolder<'_>],
) {
    let deadline = Instant::now() + EVENT_TIMEOUT;
    let mut quiet_deadline = None;
    let mut seen = vec![false; required.len()];
    let mut received = Vec::new();
    loop {
        let now = Instant::now();
        let wait_until = quiet_deadline.unwrap_or(deadline);
        if now >= wait_until {
            assert!(
                seen.iter().all(|seen| *seen),
                "timed out waiting for required folder events; received: {received:?}"
            );
            return;
        }
        match receiver.recv_timeout(wait_until - now) {
            Ok((event, recipient)) => {
                let matched_required = required
                    .iter()
                    .enumerate()
                    .find(|(_, expected)| matches_folder_change(event, &recipient, expected));
                let allowed_match = matched_required.is_some()
                    || allowed
                        .iter()
                        .any(|expected| matches_folder_change(event, &recipient, expected));
                assert!(
                    allowed_match,
                    "unexpected folder watcher event: {}",
                    describe_folder_event(event, &recipient)
                );
                if let Some((index, _)) = matched_required {
                    seen[index] = true;
                    if seen.iter().all(|seen| *seen) {
                        quiet_deadline = Some(Instant::now() + QUIET_AFTER_EVENTS);
                    }
                }
                received.push(describe_folder_event(event, &recipient));
            }
            Err(RecvTimeoutError::Timeout) => {
                if quiet_deadline.is_some() {
                    assert!(
                        seen.iter().all(|seen| *seen),
                        "timed out waiting for required folder events; received: {received:?}"
                    );
                    return;
                }
                assert!(
                    Instant::now() >= deadline,
                    "premature timeout waiting for required folder events; received: {received:?}"
                );
            }
            Err(RecvTimeoutError::Disconnected) => panic!("folder watcher channel disconnected"),
        }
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
fn classifies_root_metadata_rescan_and_errors_but_ignores_only_internal_paths() {
    let fixture = Fixture::new();
    let root = fixture.directory("workspace");
    let root_metadata: WatchEventResult = Ok(WatchBatch::new(vec![root.clone()], false));
    assert_eq!(
        folder_event(&root, false, &root_metadata),
        Some(FOLDER_CHANGED_EVENT)
    );
    let child: WatchEventResult = Ok(WatchBatch::new(
        vec![root.join("nested").join("doc.md")],
        false,
    ));
    assert_eq!(
        folder_event(&root, false, &child),
        Some(FOLDER_CHANGED_EVENT)
    );
    let ignored: WatchEventResult = Ok(WatchBatch::new(
        vec![root.join("node_modules").join("pkg").join("index.js")],
        false,
    ));
    assert_eq!(folder_event(&root, false, &ignored), None);
    let merged: WatchEventResult = Ok(WatchBatch::new(
        vec![root.clone(), root.join("node_modules")],
        false,
    ));
    assert_eq!(
        folder_event(&root, false, &merged),
        Some(FOLDER_CHANGED_EVENT)
    );
    let rescan: WatchEventResult = Ok(WatchBatch::new(Vec::new(), true));
    assert_eq!(
        folder_event(&root, false, &rescan),
        Some(FOLDER_CHANGED_EVENT)
    );
    let error: WatchEventResult = Err(notify_debouncer_mini::notify::Error::generic(
        "watch failed",
    ));
    assert_eq!(
        folder_event(&root, false, &error),
        Some(FOLDER_CHANGED_EVENT)
    );
    assert_eq!(
        folder_event(&root, true, &root_metadata),
        Some(FOLDER_MISSING_EVENT)
    );
}

#[test]
fn synthetic_residual_other_event_and_out_of_order_delivery_keep_exact_scope() {
    let fixture = Fixture::new();
    let shared = fixture.directory("shared");
    let other = fixture.directory("other");
    let main = ExpectedFolder {
        window: "main",
        root: &shared,
        session: 11,
        watch_id: "main",
        generation: 1,
    };
    let second = ExpectedFolder {
        window: "second",
        root: &shared,
        session: 11,
        watch_id: "second",
        generation: 2,
    };
    let third = ExpectedFolder {
        window: "third",
        root: &other,
        session: 22,
        watch_id: "third",
        generation: 3,
    };
    let (events, receiver) = channel();
    events
        .send((
            FOLDER_CHANGED_EVENT,
            recipient("third", 3, &other, 22, "third"),
        ))
        .unwrap();
    events
        .send((
            FOLDER_CHANGED_EVENT,
            recipient("second", 2, &shared, 11, "second"),
        ))
        .unwrap();
    events
        .send((
            FOLDER_CHANGED_EVENT,
            recipient("main", 1, &shared, 11, "main"),
        ))
        .unwrap();
    receive_folder_changes(&receiver, &[main, second], &[main, second, third]);
    assert!(receiver.try_recv().is_err());
}

#[test]
#[should_panic(expected = "unexpected folder watcher event")]
fn synthetic_wrong_window_token_or_root_is_rejected() {
    let fixture = Fixture::new();
    let shared = fixture.directory("shared");
    let other = fixture.directory("other");
    let main = ExpectedFolder {
        window: "main",
        root: &shared,
        session: 11,
        watch_id: "main",
        generation: 1,
    };
    let second = ExpectedFolder {
        window: "second",
        root: &shared,
        session: 11,
        watch_id: "second",
        generation: 2,
    };
    let third = ExpectedFolder {
        window: "third",
        root: &other,
        session: 22,
        watch_id: "third",
        generation: 3,
    };
    let (events, receiver) = channel();
    events
        .send((
            FOLDER_CHANGED_EVENT,
            recipient("third", 3, &shared, 22, "third"),
        ))
        .unwrap();
    receive_folder_changes(&receiver, &[main], &[main, second, third]);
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

    for (window, generation, root, session) in [
        ("main", 1, &shared, 11),
        ("second", 2, &shared, 11),
        ("third", 3, &other, 22),
    ] {
        state.0.activate(window, generation);
        subscribe(
            &state,
            window,
            generation,
            &owner(root, session, window),
            &events,
        );
    }
    assert_eq!(state.0.directory_count(), 2);
    let main_expected = ExpectedFolder {
        window: "main",
        root: &shared,
        session: 11,
        watch_id: "main",
        generation: 1,
    };
    let second_expected = ExpectedFolder {
        window: "second",
        root: &shared,
        session: 11,
        watch_id: "second",
        generation: 2,
    };
    let third_expected = ExpectedFolder {
        window: "third",
        root: &other,
        session: 22,
        watch_id: "third",
        generation: 3,
    };

    fs::write(nested.join("initial.md"), "initial").unwrap();
    // A replayed root-metadata event for the earlier-created `other` directory
    // is a valid third-window notification, not a shared event or misdelivery.
    receive_folder_changes(
        &receiver,
        &[main_expected, second_expected],
        &[main_expected, second_expected, third_expected],
    );

    state.0.cleanup("main");
    assert_eq!(state.0.directory_count(), 2);
    // Write the other root first so real multi-root events arrive out of order.
    fs::write(other.join("later.md"), "different root").unwrap();
    fs::write(nested.join("later.md"), "surviving").unwrap();
    receive_folder_changes(
        &receiver,
        &[second_expected, third_expected],
        &[second_expected, third_expected],
    );

    state.0.cleanup("second");
    assert_eq!(state.0.directory_count(), 1);
    state.0.cleanup("third");
    assert_eq!(state.0.directory_count(), 0);

    fs::write(nested.join("closed.md"), "closed").unwrap();
    fs::write(other.join("closed.md"), "closed").unwrap();
    match receiver.recv_timeout(FOLDER_DEBOUNCE + Duration::from_millis(150)) {
        Err(RecvTimeoutError::Timeout) => {}
        Ok((event, recipient)) => panic!(
            "folder watcher emitted after final cleanup: {}",
            describe_folder_event(event, &recipient)
        ),
        Err(RecvTimeoutError::Disconnected) => panic!("folder watcher channel disconnected"),
    }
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
