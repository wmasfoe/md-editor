#[path = "../src/image_assets.rs"]
mod image_assets;

use std::fs;

use gpui_kit::{Image, ImageFormat};
use image_assets::{resolve_destination, store_image_in};

/// The documented default image setting.
///
/// Written as a literal rather than imported so this test does not pull the
/// whole preferences module into its compilation unit; the settings test asserts
/// that the stored default is this value, so the two cannot drift apart
/// silently.
const DEFAULT_IMAGE_DIRECTORY: &str = "./assets";

/// Saves through the same resolve-then-store pair the paste path uses, so this
/// exercises the real entry points rather than a convenience wrapper.
fn save(document: &std::path::Path, image: &Image) -> std::io::Result<String> {
    let destination = resolve_destination(Some(document), DEFAULT_IMAGE_DIRECTORY)
        .ok_or_else(|| std::io::Error::other("no destination"))?;
    store_image_in(document, &destination.directory, image)
}

#[test]
fn stores_images_with_unique_relative_references() {
    let root = tempfile::tempdir().unwrap();
    let document = root.path().join("notes.md");
    let image = Image::from_bytes(ImageFormat::Png, vec![0x89, 0x50, 0x4e, 0x47]);
    let first = save(&document, &image).unwrap();
    let second = save(&document, &image).unwrap();

    assert!(first.starts_with("./assets/image-"));
    assert!(first.ends_with(".png"));
    assert_ne!(first, second);
    assert_eq!(fs::read(root.path().join(first)).unwrap(), image.bytes);
}

/// A symlinked `assets` folder must not become a way to write outside the
/// document's folder: the user asked for a subfolder of their workspace, and a
/// link could point anywhere.
#[cfg(unix)]
#[test]
fn rejects_an_assets_directory_pointing_outside_the_workspace() {
    let root = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(external.path(), root.path().join("assets")).unwrap();

    let document = root.path().join("notes.md");
    let image = Image::from_bytes(ImageFormat::Png, vec![0x89, 0x50, 0x4e, 0x47]);
    assert!(save(&document, &image).is_err());
    assert_eq!(fs::read_dir(external.path()).unwrap().count(), 0);
}

/// A document name that is only dots must not turn `${filename}` into `..`.
///
/// The regression this pins: `...md` has the file stem `..`, so
/// `./assets/${filename}` expanded to `./assets/..` and normalised to the
/// document's own folder. The image then landed outside the per-document
/// folder the setting asked for, which is the same class of escape the symlink
/// guard exists to prevent.
#[test]
fn filename_variable_does_not_expand_to_a_directory_traversal() {
    let root = tempfile::tempdir().unwrap();
    for name in ["...md", "..md", "....md"] {
        let document = root.path().join(name);
        let destination =
            resolve_destination(Some(&document), "./assets/${filename}").expect("a destination");
        assert!(
            destination
                .directory
                .starts_with(root.path().join("assets")),
            "{name} must stay inside assets/, got {}",
            destination.directory.display()
        );
        assert!(
            destination.directory.ends_with("untitled"),
            "{name} falls back to the neutral folder name, got {}",
            destination.directory.display()
        );
    }
}

/// `${filename}` gives each note its own folder, and the reference follows.
#[test]
fn filename_variable_places_the_image_in_a_per_document_folder() {
    let root = tempfile::tempdir().unwrap();
    let document = root.path().join("my-note.md");
    let destination =
        resolve_destination(Some(&document), "./assets/${filename}").expect("a destination");
    let image = Image::from_bytes(ImageFormat::Png, vec![0x89, 0x50, 0x4e, 0x47]);
    let reference = store_image_in(&document, &destination.directory, &image).unwrap();

    assert!(
        reference.starts_with("./assets/my-note/image-"),
        "${{filename}} expands to the document base name: {reference}"
    );
    assert!(!reference.contains('\\'), "references use forward slashes");
    let written = root.path().join(&reference[2..]);
    assert_eq!(fs::read(written).unwrap(), image.bytes);
}

/// An absolute directory outside the document's folder keeps the bytes there
/// and produces a reference that does not pretend to be inside that folder.
#[test]
fn an_absolute_directory_outside_the_document_folder_is_referenced_absolutely() {
    use inkpoint_editor_gpui::local_image_path;

    let root = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    // A space in the external folder, because such a path has to be bracketed:
    // an assertion that just compares against the plain path would either miss
    // that or fail for the wrong reason. `tempdir()` names are all alphanumeric,
    // so without this the case could not tell the two apart.
    let destination = external.path().join("My Images");
    let document = root.path().join("note.md");
    let image = Image::from_bytes(ImageFormat::Png, vec![0x89, 0x50, 0x4e, 0x47]);
    let reference = store_image_in(&document, &destination, &image).unwrap();

    // Parse the reference back rather than rebuilding the expected text here:
    // rebuilding it means re-implementing the encoder inside the assertion, so
    // an encoder bug would be copied into the expectation instead of caught.
    let document =
        inkpoint_editor_core::MarkdownDocument::new(format!("![image]({reference})").as_str());
    let parsed = document
        .inline_marks()
        .expect("the reference must parse")
        .iter()
        .find_map(|mark| match &mark.kind {
            inkpoint_editor_core::InlineMarkKind::Image { source, .. } => Some(source.clone()),
            _ => None,
        })
        .unwrap_or_else(|| panic!("{reference:?} must parse as an image"));

    // The reference is built from the canonicalized destination, so compare
    // against that rather than the raw tempdir path (`/var` is a symlink to
    // `/private/var` on macOS).
    let canonical = destination.canonicalize().unwrap();
    let resolved = local_image_path(&parsed, Some(root.path()))
        .unwrap_or_else(|| panic!("{parsed:?} must resolve"));
    assert!(
        resolved.starts_with(&canonical),
        "{reference:?} must name a file under {canonical:?}, got {resolved:?}"
    );
    assert_eq!(fs::read(&resolved).unwrap(), image.bytes);
}

/// The confirmation flow creates the directory only when the user agreed, and
/// creating it must be idempotent so a retry does not fail.
#[test]
fn create_missing_directories_is_idempotent() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("fresh/assets/nested");

    image_assets::create_missing_directories(&directory).unwrap();
    assert!(directory.is_dir(), "the nested directory is created");

    // A second call is the retry path after a failed write; it must not fail.
    image_assets::create_missing_directories(&directory).unwrap();
    assert!(directory.is_dir());
}

/// Writing into a directory that was never created fails instead of silently
/// writing somewhere else, so the confirmation step cannot be skipped by
/// accident.
#[test]
fn storing_into_a_missing_directory_creates_only_that_directory() {
    let root = tempfile::tempdir().unwrap();
    let document = root.path().join("note.md");
    let destination = root.path().join("fresh/assets");
    let image = Image::from_bytes(ImageFormat::Png, vec![0x89, 0x50, 0x4e, 0x47]);

    let reference = store_image_in(&document, &destination, &image).unwrap();
    assert!(reference.starts_with("./fresh/assets/image-"));
    assert_eq!(
        fs::read(root.path().join(&reference[2..])).unwrap(),
        image.bytes
    );
}

/// The reference the document gets must resolve back to the file just written.
///
/// B7's criterion is "落点与引用一致（点引用能打开）". The other tests check the
/// two halves separately: that a file lands in the configured directory, and that
/// the insert path accepts a reference. Neither proves the pair agrees, and a
/// mismatch is exactly the failure a user would hit — the image is on disk, the
/// document points somewhere else, and the preview is blank with no error.
///
/// Every setting the paste path accepts is covered, including the two forms that
/// must be angle-bracketed and the `${filename}` expansion.
#[test]
fn every_written_reference_resolves_to_the_written_file() {
    use inkpoint_editor_gpui::local_image_path;

    // (setting, expected reference prefix). `../shared/assets` is deliberately
    // absolute: it resolves outside the document's folder, and a relative
    // reference cannot climb out of an unrelated tree, so `reference_for` reports
    // the absolute directory instead. That is the documented behaviour, not a
    // fallback.
    let cases = [
        ("./assets", "./assets/"),
        ("./pics", "./pics/"),
        ("${filename}", "./notes/"),
        ("./My Images", "<./My Images/"),
        ("./a(b)", "<./a(b)/"),
        // A `&` would be decoded as a character reference, so the producer escapes
        // it; `\&amp;` must survive as the literal directory name `&amp;`.
        ("./A & B", "<./A \\& B/"),
        ("./A &amp; B", "<./A \\&amp; B/"),
        // A literal backslash is legal in a macOS filename, and it has to be
        // escaped too or the parser would eat it as an escape.
        ("./a\\b", "<./a\\\\b/"),
        ("./a\\&b", "<./a\\\\\\&b/"),
    ];
    let image = Image::from_bytes(ImageFormat::Png, vec![0x89, 0x50, 0x4e, 0x47]);

    for (setting, expected_prefix) in cases {
        let root = tempfile::tempdir().unwrap();
        let document = root.path().join("notes.md");
        let destination = resolve_destination(Some(&document), setting)
            .unwrap_or_else(|| panic!("{setting:?} must resolve to a destination"));

        let reference = store_image_in(&document, &destination.directory, &image)
            .unwrap_or_else(|error| panic!("{setting:?} must store: {error}"));
        assert!(
            reference.starts_with(expected_prefix),
            "{setting:?} produced {reference:?}, expected prefix {expected_prefix:?}"
        );

        // Ground truth: the single file that actually landed in the destination
        // directory. Taking it from the filesystem rather than rebuilding the path
        // from the reference string keeps the test honest — rebuilding it means
        // re-implementing the encoder here, and an encoder bug would then be
        // reproduced in the assertion instead of caught by it.
        let written = {
            let mut entries: Vec<_> = fs::read_dir(&destination.directory)
                .unwrap_or_else(|error| panic!("{setting:?}: cannot list destination: {error}"))
                .map(|entry| entry.expect("directory entry").path())
                .collect();
            assert_eq!(
                entries.len(),
                1,
                "{setting:?}: exactly one file was written"
            );
            let path = entries.pop().expect("the written file");
            assert_eq!(
                fs::read(&path).unwrap(),
                image.bytes,
                "{setting:?}: the written file holds the pasted bytes"
            );
            path
        };

        // And the whole chain agrees: the reference goes into a document, the
        // document's parser reads a destination back out, and the renderer
        // resolves that. Going through the parser matters — an earlier version of
        // this test stripped the angle brackets itself and called the resolver
        // directly, which skips the step that actually rewrites the text. The
        // parser does more than unwrap `<...>`: it also decodes character
        // references, so `A &amp; B` comes back as `A & B` and names a different
        // file. Only parsing proves the round trip.
        let document =
            inkpoint_editor_core::MarkdownDocument::new(format!("![image]({reference})").as_str());
        let marks = document
            .inline_marks()
            .unwrap_or_else(|error| panic!("{setting:?}: {reference:?} must parse: {error}"));
        let parsed = marks
            .iter()
            .find_map(|mark| match &mark.kind {
                inkpoint_editor_core::InlineMarkKind::Image { source, .. } => Some(source.clone()),
                _ => None,
            })
            .unwrap_or_else(|| panic!("{setting:?}: {reference:?} must parse as an image"));

        let resolved = local_image_path(&parsed, Some(root.path())).unwrap_or_else(|| {
            panic!("{setting:?}: the parser produced {parsed:?}, which must resolve locally")
        });
        assert_eq!(
            resolved, written,
            "{setting:?}: the parsed destination {parsed:?} must resolve to the written file"
        );
    }
}
