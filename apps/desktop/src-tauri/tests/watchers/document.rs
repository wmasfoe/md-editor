use super::*;
use crate::watcher_registry::fixture::Fixture;
use std::{
    fs,
    sync::mpsc::{channel, Receiver, Sender},
    time::Instant,
};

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

fn next_change(
    receiver: &Receiver<Recipient<DocumentWatchOwner>>,
    path: &Path,
) -> Recipient<DocumentWatchOwner> {
    let deadline = Instant::now() + Duration::from_secs(5);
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
    let change = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(change.window, "editor-two");
    assert_eq!(change.owner.path, second.to_str().unwrap());
    assert_eq!(change.generation, 7);
    state.0.cleanup("main");
    assert_eq!(state.0.directory_count(), 2);

    fs::write(&second, "surviving change").unwrap();
    fs::write(&third, "separate change").unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut shared_change = false;
    let mut other_change = false;
    while !shared_change || !other_change {
        let change = receiver
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap();
        match change.window.as_str() {
            "editor-two" => {
                assert_eq!(change.owner.path, second.to_str().unwrap());
                shared_change = true;
            }
            "editor-three" => {
                assert_eq!(change.owner.path, third.to_str().unwrap());
                other_change = true;
            }
            window => panic!("unexpected event recipient {window}"),
        }
    }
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
