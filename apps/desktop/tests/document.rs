#[path = "../src/document.rs"]
mod document;

use document::{Document, is_markdown};
use std::fs;

#[test]
fn keeps_utf8_bom_and_crlf_when_edited() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.MD");
    fs::write(&path, "\u{feff}# 中文\r\nA\r\n").unwrap();
    let doc = Document::open(path.clone()).unwrap();
    assert!(is_markdown(&path));
    assert_eq!(doc.markdown, "# 中文\nA\n");

    let saved = doc.save(path.clone(), "# 中文\nB\n".into()).unwrap();
    assert_eq!(saved.markdown, "# 中文\nB\n");
    assert_eq!(fs::read_to_string(path).unwrap(), "\u{feff}# 中文\r\nB\r\n");
}

#[test]
fn protects_unsaved_edits_when_file_changed_outside_app() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    fs::write(&path, "original").unwrap();
    let doc = Document::open(path.clone()).unwrap();
    fs::write(&path, "external edit").unwrap();

    assert!(doc.save(path.clone(), "my edit".into()).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "external edit");
    let backup = doc
        .save(dir.path().join("recovered"), "my edit".into())
        .unwrap();
    assert_eq!(fs::read_to_string(backup.path.unwrap()).unwrap(), "my edit");
}

/// A save that cannot write leaves the file it would have replaced untouched.
///
/// The save writes through a temporary file in the same folder and renames it over
/// the document. Making the folder unwritable stops it before the rename, which is
/// the case that matters: a half-written file would be worse than a failed save.
#[test]
fn a_failed_write_leaves_the_original_file_intact() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    fs::write(&path, "original\n").unwrap();
    let doc = Document::open(path.clone()).unwrap();

    let folder = path.parent().unwrap();
    let original = fs::metadata(folder).unwrap().permissions();
    fs::set_permissions(folder, fs::Permissions::from_mode(0o500)).unwrap();
    let result = doc.save(path.clone(), "edited\n".into());
    fs::set_permissions(folder, original).unwrap();

    assert!(
        result.is_err(),
        "the write cannot happen in a read-only folder"
    );
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "original\n",
        "the document is exactly as it was"
    );
}

/// A renamed document keeps its content and points at the new name.
///
/// This is what a tab relies on after a rename on disk: without it the tab keeps
/// saving to the old path and recreates the file the user renamed.
#[test]
fn retargeting_moves_a_document_to_its_new_name() {
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("old.md");
    fs::write(&old, "body\n").unwrap();
    let doc = Document::open(old.clone()).unwrap();

    let new = dir.path().join("new.md");
    let moved = doc.retargeted(new.clone());
    assert_eq!(moved.path, Some(new));
    assert_eq!(moved.markdown, "body\n", "the content travels with it");
}

/// A document is named by its file, or `Untitled` before it has one.
#[test]
fn a_document_reports_the_name_a_user_recognises() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, "# notes\n").unwrap();

    assert_eq!(Document::open(path).unwrap().display_name(), "notes.md");
    assert_eq!(Document::default().display_name(), "Untitled");
}
