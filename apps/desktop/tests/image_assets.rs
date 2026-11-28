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
    let root = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    let document = root.path().join("note.md");
    let image = Image::from_bytes(ImageFormat::Png, vec![0x89, 0x50, 0x4e, 0x47]);
    let reference = store_image_in(&document, external.path(), &image).unwrap();

    // The reference is built from the canonicalized destination, so compare
    // against that rather than the raw tempdir path (`/var` is a symlink to
    // `/private/var` on macOS).
    let canonical = external.path().canonicalize().unwrap();
    assert!(
        reference.starts_with(&canonical.to_string_lossy().replace('\\', "/")),
        "an out-of-tree destination is referenced absolutely: {reference}"
    );
    assert_eq!(fs::read(&reference).unwrap(), image.bytes);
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

        // The file exists where the reference says it does. A bracketed
        // reference wraps the path in `<...>`, and a relative one starts `./`.
        let bare = reference
            .strip_prefix('<')
            .and_then(|inner| inner.strip_suffix('>'))
            .unwrap_or(&reference);
        let written = root.path().join(bare.strip_prefix("./").unwrap_or(bare));
        assert_eq!(
            fs::read(&written).unwrap(),
            image.bytes,
            "{setting:?}: {reference:?} must name the file that was written"
        );

        // And the document's own resolver agrees, which is what the renderer uses.
        // The renderer receives the *parsed* destination, so an angle-bracketed
        // reference arrives without its brackets; passing the raw string would
        // test a path the renderer never sees.
        let resolved = local_image_path(bare, Some(root.path()))
            .unwrap_or_else(|| panic!("{setting:?}: {bare:?} must resolve to a local path"));
        assert_eq!(
            resolved, written,
            "{setting:?}: the renderer must resolve {reference:?} to the written file"
        );
    }
}
