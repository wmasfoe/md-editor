use super::*;
use crate::watcher_registry::{fixture::Fixture, WatchBatch, WatchEventResult};
use std::{
    ffi::OsStr,
    fs,
    sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender},
    time::{Duration, Instant},
};

const EVENT_TIMEOUT: Duration = Duration::from_secs(5);
/// Slightly longer than the debounce window so an unwanted root or sibling
/// event still in flight is observed by the negative assertions.
const QUIET_AFTER_EVENTS: Duration = Duration::from_millis(350);

fn owner(path: &Path, watch_id: &str) -> DocumentWatchOwner {
    DocumentWatchOwner {
        path: path.to_str().unwrap().into(),
        watch_id: watch_id.into(),
    }
}

fn subscribe(
    state: &DocumentWatcherState,
    window: &str,
    generation: u64,
    owner: &DocumentWatchOwner,
    events: &Sender<Recipient<DocumentWatchOwner>>,
) {
    let events = events.clone();
    install_watch(state, window, generation, owner.clone(), move |event| {
        let _ = events.send(event);
    })
    .unwrap();
}

fn describe(change: &Recipient<DocumentWatchOwner>) -> String {
    format!(
        "window={} path={} watch_id={} generation={}",
        change.window, change.owner.path, change.owner.watch_id, change.generation
    )
}

fn receive_document_changes(
    receiver: &Receiver<Recipient<DocumentWatchOwner>>,
    expected: &[(&str, &Path, u64)],
) -> Vec<Recipient<DocumentWatchOwner>> {
    let deadline = Instant::now() + EVENT_TIMEOUT;
    let mut quiet_deadline = None;
    let mut seen = vec![false; expected.len()];
    let mut received = Vec::new();
    loop {
        let now = Instant::now();
        let wait_until = quiet_deadline.unwrap_or(deadline);
        if now >= wait_until {
            assert!(
                seen.iter().all(|seen| *seen),
                "timed out waiting for {expected:?}; received: {:?}",
                received.iter().map(describe).collect::<Vec<_>>()
            );
            return received;
        }
        match receiver.recv_timeout(wait_until - now) {
            Ok(change) => {
                let actual = describe(&change);
                let Some(index) = expected.iter().position(|&(window, path, generation)| {
                    change.window == window
                        && change.owner.path == path.to_str().unwrap()
                        && change.owner.watch_id == window
                        && change.generation == generation
                }) else {
                    panic!("unexpected document watcher event: {actual}");
                };
                seen[index] = true;
                if seen.iter().all(|seen| *seen) {
                    quiet_deadline = Some(Instant::now() + QUIET_AFTER_EVENTS);
                }
                received.push(change);
            }
            Err(RecvTimeoutError::Timeout) => {
                if quiet_deadline.is_some() {
                    return received;
                }
                panic!(
                    "timed out waiting for {expected:?}; received: {:?}",
                    received.iter().map(describe).collect::<Vec<_>>()
                );
            }
            Err(RecvTimeoutError::Disconnected) => panic!("document watcher channel disconnected"),
        }
    }
}

fn next_change(
    receiver: &Receiver<Recipient<DocumentWatchOwner>>,
    path: &Path,
) -> Recipient<DocumentWatchOwner> {
    let deadline = Instant::now() + EVENT_TIMEOUT;
    loop {
        let signal = receiver
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap();
        if signal.owner.path == path.to_str().unwrap() {
            return signal;
        }
    }
}

#[test]
fn routes_only_direct_child_document_events_and_keeps_watch_errors_visible() {
    use notify_debouncer_mini::notify::Error;

    let root = Path::new("/notes");
    let file_name = OsStr::new("post.md");
    assert!(event_is_for_document(
        Path::new("/notes/post.md"),
        root,
        file_name
    ));
    assert!(event_is_for_document(
        Path::new("/Users/me/notes/post.md"),
        Path::new("/Users/me/notes"),
        file_name
    ));
    // Root, nested, temporary and sibling paths must not masquerade as the document.
    assert!(!event_is_for_document(root, root, file_name));
    assert!(!event_is_for_document(root, root, OsStr::new("notes")));
    assert!(!event_is_for_document(
        Path::new("/notes/nested/post.md"),
        root,
        file_name
    ));
    assert!(!event_is_for_document(
        Path::new("/notes/.post.md.tmp-1"),
        root,
        file_name
    ));
    assert!(!event_is_for_document(
        Path::new("/notes/other.md"),
        root,
        file_name
    ));

    let root_event: WatchEventResult = Ok(WatchBatch::new(vec![root.to_path_buf()], false));
    assert!(!document_touched(root, false, &root_event, file_name));

    let noise_batch: WatchEventResult = Ok(WatchBatch::new(
        vec![
            root.to_path_buf(),
            Path::new("/notes/other.md").to_path_buf(),
        ],
        false,
    ));
    assert!(!document_touched(root, false, &noise_batch, file_name));

    let child_event: WatchEventResult = Ok(WatchBatch::new(
        vec![Path::new("/notes/post.md").to_path_buf()],
        false,
    ));
    assert!(document_touched(root, false, &child_event, file_name));

    // A merged batch still matches when the child change shares it with root noise.
    let merged_batch: WatchEventResult = Ok(WatchBatch::new(
        vec![
            root.to_path_buf(),
            Path::new("/notes/other.md").to_path_buf(),
            Path::new("/notes/post.md").to_path_buf(),
        ],
        false,
    ));
    assert!(document_touched(root, false, &merged_batch, file_name));
    assert!(!document_touched(
        root,
        false,
        &merged_batch,
        OsStr::new("third.md")
    ));

    // Dropped native events require notification even without a child path.
    let rescan_event: WatchEventResult = Ok(WatchBatch::new(Vec::new(), true));
    assert!(document_touched(root, false, &rescan_event, file_name));
    let rescan_root_event: WatchEventResult = Ok(WatchBatch::new(vec![root.to_path_buf()], true));
    assert!(document_touched(root, false, &rescan_root_event, file_name));

    let error_event: WatchEventResult = Err(Error::generic("watch failed"));
    assert!(document_touched(root, false, &error_event, file_name));
    assert!(document_touched(root, true, &root_event, file_name));
}

#[test]
fn shares_nonrecursive_watches_and_routes_real_changes_after_the_first_window_closes() {
    let fixture = Fixture::new();
    let shared = fixture.directory("shared");
    let other = fixture.directory("other");
    let first = shared.join("one.md");
    let second = shared.join("two.md");
    let third = other.join("two.md");
    let (events, receiver) = channel();
    let state = DocumentWatcherState::default();

    for (label, generation, document) in [
        ("main", 1, &first),
        ("editor-two", 7, &second),
        ("editor-three", 8, &third),
    ] {
        state.0.activate(label, generation);
        subscribe(&state, label, generation, &owner(document, label), &events);
    }
    assert_eq!(state.0.directory_count(), 2);

    fs::write(&second, "shared change").unwrap();
    receive_document_changes(&receiver, &[("editor-two", &second, 7)]);

    state.0.cleanup("main");
    assert_eq!(state.0.directory_count(), 2);

    // Write the other root first so event order can differ from subscription order.
    fs::write(&third, "separate change").unwrap();
    fs::write(&second, "surviving change").unwrap();
    receive_document_changes(
        &receiver,
        &[("editor-two", &second, 7), ("editor-three", &third, 8)],
    );

    state.0.cleanup("editor-two");
    state.0.cleanup("editor-three");
    assert_eq!(state.0.directory_count(), 0);

    // Closed windows must not receive fresh disk changes after cleanup.
    fs::write(&second, "after close shared").unwrap();
    fs::write(&third, "after close other").unwrap();
    match receiver.recv_timeout(DOCUMENT_DEBOUNCE + Duration::from_millis(150)) {
        Err(RecvTimeoutError::Timeout) => {}
        Ok(change) => panic!(
            "document watcher emitted after cleanup: {}",
            describe(&change)
        ),
        Err(RecvTimeoutError::Disconnected) => panic!("document watcher channel disconnected"),
    }
}

// notify 6's FSEvents and Windows backends do not reliably report changes to
// the watched root itself; the `replaced` branch is covered synthetically above.
#[cfg(target_os = "linux")]
#[test]
fn reports_parent_removal_and_rename_without_cross_window_delivery() {
    let fixture = Fixture::new();
    let renamed_root = fixture.directory("rename-source");
    let removed_root = fixture.directory("delete-source");
    let unrelated_root = fixture.directory("unrelated");
    let renamed_document = renamed_root.join("note.md");
    let removed_document = removed_root.join("note.md");
    let unrelated_document = unrelated_root.join("note.md");
    for document in [&renamed_document, &removed_document, &unrelated_document] {
        fs::write(document, "initial").unwrap();
    }
    let (events, receiver) = channel();
    let state = DocumentWatcherState::default();

    for (label, generation, document) in [
        ("main", 1, &unrelated_document),
        ("editor-two", 7, &renamed_document),
        ("editor-three", 8, &removed_document),
    ] {
        state.0.activate(label, generation);
        subscribe(&state, label, generation, &owner(document, label), &events);
    }
    assert_eq!(state.0.directory_count(), 3);

    let moved_root = fixture.path().join("rename-target");
    fs::rename(&renamed_root, &moved_root).unwrap();
    receive_document_changes(&receiver, &[("editor-two", &renamed_document, 7)]);

    fs::remove_dir_all(&removed_root).unwrap();
    receive_document_changes(&receiver, &[("editor-three", &removed_document, 8)]);

    state.0.cleanup("main");
    state.0.cleanup("editor-two");
    state.0.cleanup("editor-three");
    assert_eq!(state.0.directory_count(), 0);
}

#[test]
fn an_old_token_or_page_cannot_cancel_or_reinstall_the_current_watch() {
    let fixture = Fixture::new();
    let path = fixture.path().join("one.md");
    let state = DocumentWatcherState::default();
    let (events, receiver) = channel();
    let initial = owner(&path, "initial");
    let replaced = owner(&path, "replacement");
    state.0.activate("main", 1);
    subscribe(&state, "main", 1, &initial, &events);
    subscribe(&state, "main", 1, &replaced, &events);
    assert!(!state.0.stop("main", 1, &initial).unwrap());
    assert!(!state.0.stop("editor-two", 1, &replaced).unwrap());

    state.0.cleanup("main");
    assert!(install_watch(&state, "main", 1, replaced.clone(), |_| {}).is_err());
    assert!(!state.0.stop("main", 1, &replaced).unwrap());

    state.0.activate("main", 2);
    subscribe(&state, "main", 2, &replaced, &events);
    state.0.activate("main", 1);
    state.0.activate("main", 2);
    assert!(install_watch(&state, "main", 1, initial, |_| {}).is_err());
    assert!(!state.0.stop("main", 1, &replaced).unwrap());
    fs::write(&path, "current page").unwrap();
    let change = next_change(&receiver, &path);
    assert_eq!(change.generation, 2);
    assert_eq!(change.owner, replaced);
    assert!(state.0.stop("main", 2, &replaced).unwrap());
    assert_eq!(state.0.directory_count(), 0);
}

#[test]
fn authoritative_disk_read_gets_the_content_and_version_without_a_notification() {
    let fixture = Fixture::new();
    let path = fixture.path().join("one.md");
    let path = path.to_str().unwrap();
    fs::write(path, "previous version").unwrap();
    let previous = crate::document_sync::read_disk_document(path)
        .unwrap()
        .unwrap();
    fs::write(path, "changed while unsubscribed").unwrap();
    let latest = crate::document_sync::read_disk_document(path)
        .unwrap()
        .unwrap();

    assert_eq!(latest.markdown, "changed while unsubscribed");
    assert_ne!(latest.version, previous.version);
}
