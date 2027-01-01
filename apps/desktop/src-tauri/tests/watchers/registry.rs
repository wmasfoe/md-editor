use super::*;
use notify_debouncer_mini::notify::{event::Flag, Error, Event, EventKind};
use std::{
    path::PathBuf,
    sync::mpsc::{channel, RecvTimeoutError},
    thread,
    time::{Duration, Instant},
};

fn event(path: &str) -> Event {
    Event::new(EventKind::Any).add_path(PathBuf::from(path))
}

#[test]
fn continuous_events_coalesce_with_a_bounded_delay() {
    let timeout = Duration::from_millis(100);
    let base = Instant::now();
    let mut buffer = DebounceBuffer::new(timeout);

    buffer.push(base, event("/root/a"));
    assert_eq!(buffer.deadline(), Some(base + Duration::from_millis(100)));

    // A later event extends the quiet window.
    buffer.push(base + Duration::from_millis(60), event("/root/b"));
    assert_eq!(buffer.deadline(), Some(base + Duration::from_millis(160)));

    // Continuous events cannot postpone the first batch past the 2x timeout cap.
    buffer.push(base + Duration::from_millis(150), event("/root/c"));
    assert_eq!(buffer.deadline(), Some(base + Duration::from_millis(200)));
    let batch = buffer.take().expect("bounded batch");
    let mut paths: Vec<_> = batch
        .paths()
        .iter()
        .map(|path| path.to_str().unwrap())
        .collect();
    paths.sort();
    assert_eq!(paths, ["/root/a", "/root/b", "/root/c"]);
    assert!(!batch.need_rescan());
    assert_eq!(buffer.deadline(), None);

    // A new burst starts a fresh bounded window and still coalesces a quiet tail.
    buffer.push(base + Duration::from_millis(210), event("/root/d"));
    buffer.push(base + Duration::from_millis(240), event("/root/e"));
    assert_eq!(buffer.deadline(), Some(base + Duration::from_millis(340)));
    let batch = buffer.take().expect("trailing batch");
    let mut paths: Vec<_> = batch
        .paths()
        .iter()
        .map(|path| path.to_str().unwrap())
        .collect();
    paths.sort();
    assert_eq!(paths, ["/root/d", "/root/e"]);
}

#[test]
fn rescan_and_errors_are_preserved_while_shutdown_drops_pending_events() {
    let (sender, receiver) = channel();
    let (events_sender, events_receiver) = channel();
    let handle = thread::spawn(move || {
        run_debouncer(receiver, Duration::from_millis(20), move |result| {
            let _ = events_sender.send(result);
        });
    });

    sender
        .send(DebouncerMessage::Event(Ok(
            Event::new(EventKind::Other).set_flag(Flag::Rescan)
        )))
        .unwrap();
    let rescan = events_receiver
        .recv_timeout(Duration::from_secs(1))
        .expect("rescan batch")
        .expect("rescan ok");
    assert!(rescan.need_rescan());
    assert!(rescan.paths().is_empty());

    sender
        .send(DebouncerMessage::Event(Err(Error::generic("watch failed"))))
        .unwrap();
    let error = match events_receiver
        .recv_timeout(Duration::from_secs(1))
        .expect("watch error")
    {
        Err(error) => error,
        Ok(batch) => panic!(
            "watch error was converted into a batch: {:?} rescan={}",
            batch.paths(),
            batch.need_rescan()
        ),
    };
    assert!(error.to_string().contains("watch failed"));

    sender
        .send(DebouncerMessage::Event(Ok(event("/root/pending"))))
        .unwrap();
    sender.send(DebouncerMessage::Shutdown).unwrap();
    handle.join().unwrap();
    match events_receiver.recv_timeout(Duration::from_millis(100)) {
        Err(RecvTimeoutError::Timeout) => {}
        Ok(Ok(batch)) => panic!(
            "shutdown flushed pending batch: {:?} rescan={}",
            batch.paths(),
            batch.need_rescan()
        ),
        Ok(Err(error)) => panic!("shutdown emitted unexpected error: {error}"),
        Err(RecvTimeoutError::Disconnected) => {}
    }
}

#[test]
fn rescan_marks_a_pending_path_batch() {
    let base = Instant::now();
    let mut buffer = DebounceBuffer::new(Duration::from_millis(50));
    buffer.push(base, Event::new(EventKind::Other).set_flag(Flag::Rescan));
    buffer.push(base + Duration::from_millis(10), event("/root/file"));
    let batch = buffer.take().expect("rescan batch");
    assert!(batch.need_rescan());
    assert_eq!(batch.paths(), &[PathBuf::from("/root/file")]);
}
