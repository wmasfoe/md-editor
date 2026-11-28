//! Where a pasted image goes, and what reference the document gets.
//!
//! Two things are decided here, and both have user-visible contracts
//! (`docs/agent/specs/image_path_resolution_and_directory_creation_spec.md`):
//!
//! * **Where the bytes land.** The setting may be relative to the document
//!   (`./assets`, `../assets`), absolute, or contain `${filename}`, which
//!   expands to the document's base name so each note can own a folder.
//! * **What the Markdown says.** The inserted reference must use forward
//!   slashes on every platform. A Windows build writing `assets\image.png`
//!   produces a document whose images break when it is opened anywhere else.
//!
//! A directory that does not exist yet is *reported*, not created: silently
//! making folders inside the user's workspace is explicitly out of contract, and
//! so is failing without telling them. The caller asks, then calls
//! [`create_missing_directories`].

use std::{
    fs,
    io::{self, Write},
    path::{Component, Path, PathBuf},
};

use gpui_kit::Image;

/// Placeholder that expands to the document's base name.
const FILENAME_VARIABLE: &str = "${filename}";

/// Resolved destination for a pasted image.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ImageDestination {
    /// Absolute directory the image will be written into.
    pub(crate) directory: PathBuf,
    /// Directory that must exist before writing, if it does not already.
    pub(crate) missing_directory: Option<PathBuf>,
}

/// Resolves the setting against the document's location.
///
/// `document_path` is `None` for an untitled document. There is no folder to be
/// relative to then, so the caller must save first; returning `None` here keeps
/// the decision at the call site instead of inventing a directory somewhere.
pub(crate) fn resolve_destination(
    document_path: Option<&Path>,
    setting: &str,
) -> Option<ImageDestination> {
    let document_path = document_path?;
    let parent = document_path.parent()?;
    let expanded = expand_filename(setting, document_path);
    let trimmed = expanded.trim();
    if trimmed.is_empty() {
        return None;
    }

    let candidate = PathBuf::from(trimmed);
    let absolute = if candidate.is_absolute() {
        candidate
    } else {
        parent.join(candidate)
    };
    // Normalise `.` and `..` textually so the path reported to the user is the
    // one that will actually be used, and so `../assets` does not read as a
    // child of the document.
    let directory = normalize(&absolute)?;
    let missing_directory = (!directory.exists()).then(|| directory.clone());
    Some(ImageDestination {
        directory,
        missing_directory,
    })
}

/// Expands `${filename}` to the document's base name.
///
/// An untitled document has no name, so the variable expands to `untitled`
/// rather than an empty string: `${filename}` with nothing substituted would
/// produce `./assets//` and a path that means something different.
fn expand_filename(setting: &str, document_path: &Path) -> String {
    let base = document_path
        .file_stem()
        .and_then(|stem| stem.to_str())
        // A stem that is only dots carries path meaning, not a name: `...md` has
        // the stem `..`, so `./assets/${filename}` would normalise to the
        // document's own folder instead of a folder inside `assets/`.
        .filter(|stem| !stem.is_empty() && !is_dot_only(stem))
        .unwrap_or("untitled");
    setting.replace(FILENAME_VARIABLE, base)
}

/// Whether `name` is nothing but dots, i.e. it names a directory rather than a
/// file.
fn is_dot_only(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|ch| ch == '.')
}

/// Resolves `.` and `..` without touching the filesystem.
///
/// `canonicalize` cannot be used for a directory that does not exist yet, which
/// is the case this function exists for. Returns `None` when the path escapes
/// past its root, which would mean the setting is malformed.
fn normalize(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                if !out.pop() {
                    return None;
                }
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    Some(out)
}

/// Creates `directory` and its parents.
///
/// Only called after the user confirmed: creating folders in their workspace is
/// their decision, not a side effect of pasting an image.
pub(crate) fn create_missing_directories(directory: &Path) -> io::Result<()> {
    fs::create_dir_all(directory)
}

/// Writes `image` into `destination` and returns the Markdown reference.
///
/// The reference is relative to the document when the destination is inside the
/// document's folder, and uses forward slashes either way.
pub(crate) fn store_image_in(
    document_path: &Path,
    destination: &Path,
    image: &Image,
) -> io::Result<String> {
    fs::create_dir_all(destination)?;

    // Resolve the real directory before writing. A symlinked `assets` folder can
    // point anywhere, and writing through it would put the user's image outside
    // the workspace they thought they were writing into. Only enforced when the
    // destination is meant to be inside the document's folder: an absolute
    // setting is an explicit choice of another location.
    //
    // Two different path forms are needed, and mixing them is what made an
    // earlier version of this guard silently inert on macOS:
    //
    // * "was this meant to be inside the document folder?" is a question about
    //   the *textual* path, because that is how the setting was resolved;
    // * "did it actually end up inside?" is a question about the *canonical*
    //   path, because only that follows symlinks.
    //
    // `/var` canonicalizes to `/private/var`, so comparing a textual destination
    // against a canonical parent reports "outside" for every ordinary path and
    // disables the check.
    let raw_parent = document_path
        .parent()
        .ok_or_else(|| io::Error::other("The document has no containing directory."))?;
    let parent = raw_parent.canonicalize()?;
    let directory = destination.canonicalize()?;
    let intended_inside_document_folder = normalize(destination)
        .zip(normalize(raw_parent))
        .is_some_and(|(destination, parent)| destination.starts_with(parent));
    if intended_inside_document_folder && !directory.starts_with(&parent) {
        return Err(io::Error::other(
            "The image directory resolves outside the document folder.",
        ));
    }

    let extension = format!(".{}", image.format.extension());
    let mut file = tempfile::Builder::new()
        .prefix("image-")
        .suffix(&extension)
        .tempfile_in(&directory)?;
    file.write_all(&image.bytes)?;
    file.as_file().sync_all()?;
    let (_, path) = file.keep()?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| io::Error::other("Could not read the saved image filename."))?;

    let relative = path
        .strip_prefix(&parent)
        .map(|relative| relative.to_path_buf())
        .unwrap_or_else(|_| path.clone());
    Ok(reference_for(&relative, name, path.starts_with(&parent)))
}

/// Builds the Markdown reference, keeping path separators as `/`.
///
/// `relative` is the path from the document's folder when `inside_document_folder`
/// holds; otherwise the absolute directory is used, because a reference cannot
/// climb out of an unrelated tree.
///
/// A literal backslash inside a name is *not* a separator on the platforms this
/// app builds for, so it is kept as part of the name (escaped, see below) rather
/// than rewritten. Rewriting it would silently redirect the reference to a
/// different directory.
///
/// A destination holding a character that would end it early is wrapped in angle
/// brackets. Without that, a directory named `My Images` produced
/// `![图](./My Images/image-1.png)`, which is not a link at all: the parser stops
/// at the space and the image silently never renders. Measured before the fix as
/// zero image marks for the spaced path and one for the clean path.
///
/// Parentheses are in the same class. A *balanced* pair is legal unescaped, but
/// an unbalanced `)` ends the destination: `./a)b.png` parsed back as `./a`, a
/// different file that happens to exist in the same folder. Bracketing is safe
/// for both forms, so the rule does not try to count pairs.
///
/// A path holding `<` or `>` cannot be represented either way: the bracketed
/// form rejects them outright and the bare form ends at the `>`. Percent-encoding
/// them would not help either — verified by probe, `local_image_path` resolves
/// `a%20b.png` to a file literally named `a%20b.png`, so an encoded reference
/// would point at a path that does not exist. Closing that gap would mean adding
/// percent-decoding to the image resolver, which would in turn break a file whose
/// name genuinely contains `%`. A path with angle brackets is rare enough that
/// renaming is the reasonable answer, so the limitation is recorded here instead
/// of producing a silently broken reference.
///
/// A name the parser would read as a character reference is the same class, but
/// this one *is* representable: bracketing alone does not stop reference decoding
/// (`<./a&amp;b.png>` parses back as `./a&b.png`, a different file), while a
/// backslash escape does. Escaping `&` and `\` inside the brackets makes all of
/// them round-trip: `<./a\&amp;b.png>` parses back as `./a&amp;b.png`, and
/// `<./a\\b.png>` as `./a\b.png`. Measured over twelve names covering spaces,
/// parentheses, `&`, `&amp;`, `&#65;`, `&lt;`, backslashes and CJK: all round-trip.
///
/// The escape is only applied together with the brackets, because a bare
/// `./a\&amp;b.png` parses as no image at all — a backslash is not legal in a
/// bare destination.
fn reference_for(relative: &Path, name: &str, inside_document_folder: bool) -> String {
    // The parent is rendered as-is: on the platforms this app builds for, a
    // backslash is an ordinary filename character, not a separator. Rewriting it
    // to `/` would turn a folder literally named `a\b` into a reference to `a/b`,
    // i.e. point at a different file — measured: `./a\b` came out as
    // `./a/b/image-QV0k8G.png` while the file sat in `./a\b/`. The escaping
    // branch below is what makes such a name survivable.
    let directory = relative
        .parent()
        .map(|parent| parent.to_string_lossy().into_owned())
        .unwrap_or_default();
    let destination = if !inside_document_folder {
        format!("{directory}/{name}")
    } else if directory.is_empty() {
        format!("./{name}")
    } else if directory.starts_with('.') {
        format!("{directory}/{name}")
    } else {
        format!("./{directory}/{name}")
    };
    if destination.contains([' ', '\t', '(', ')', '&', '\\']) {
        // Escape `&` so the parser does not decode it as a character reference,
        // and `\\` so an escape stays literal. Both are only meaningful inside
        // the brackets, which is why the condition above brackets them too.
        let mut escaped = String::with_capacity(destination.len() + 4);
        for ch in destination.chars() {
            if matches!(ch, '&' | '\\') {
                escaped.push('\\');
            }
            escaped.push(ch);
        }
        format!("<{escaped}>")
    } else {
        destination
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn document(root: &Path) -> PathBuf {
        root.join("notes/note.md")
    }

    #[test]
    fn default_setting_resolves_beside_the_document() {
        let root = tempfile::tempdir().unwrap();
        let doc = document(root.path());
        let resolved = resolve_destination(Some(&doc), "./assets").unwrap();
        assert_eq!(resolved.directory, root.path().join("notes/assets"));
    }

    #[test]
    fn parent_relative_setting_climbs_out_of_the_document_folder() {
        let root = tempfile::tempdir().unwrap();
        let doc = document(root.path());
        let resolved = resolve_destination(Some(&doc), "../shared/assets").unwrap();
        // `..` is collapsed textually so the reported directory is the one that
        // will be used, rather than a path that still reads as a child of the
        // document's folder.
        assert_eq!(resolved.directory, root.path().join("shared/assets"));
    }

    #[test]
    fn filename_variable_expands_to_the_document_base_name() {
        let root = tempfile::tempdir().unwrap();
        let doc = document(root.path());
        let resolved = resolve_destination(Some(&doc), "./assets/${filename}").unwrap();
        assert_eq!(
            resolved.directory,
            root.path().join("notes/assets/note"),
            "${{filename}} becomes the base name without the extension"
        );
    }

    #[test]
    fn an_absolute_setting_is_used_as_is() {
        let root = tempfile::tempdir().unwrap();
        let doc = document(root.path());
        let absolute = root.path().join("images");
        let resolved = resolve_destination(Some(&doc), &absolute.to_string_lossy()).unwrap();
        assert_eq!(resolved.directory, absolute);
    }

    #[test]
    fn a_missing_directory_is_reported_rather_than_created() {
        let root = tempfile::tempdir().unwrap();
        let doc = document(root.path());
        let resolved = resolve_destination(Some(&doc), "./fresh/assets").unwrap();
        assert_eq!(
            resolved.missing_directory.as_deref(),
            Some(root.path().join("notes/fresh/assets").as_path())
        );
        assert!(
            !root.path().join("notes/fresh").exists(),
            "resolving must not create anything"
        );
    }

    #[test]
    fn an_existing_directory_is_not_reported_as_missing() {
        let root = tempfile::tempdir().unwrap();
        let doc = document(root.path());
        fs::create_dir_all(root.path().join("notes/assets")).unwrap();
        let resolved = resolve_destination(Some(&doc), "./assets").unwrap();
        assert_eq!(resolved.missing_directory, None);
    }

    #[test]
    fn an_untitled_document_has_no_destination() {
        assert_eq!(resolve_destination(None, "./assets"), None);
    }

    #[test]
    fn empty_setting_is_rejected() {
        let root = tempfile::tempdir().unwrap();
        let doc = document(root.path());
        assert_eq!(resolve_destination(Some(&doc), "   "), None);
    }

    #[test]
    fn references_use_forward_slashes_for_separators() {
        let reference = reference_for(Path::new("assets/image-1.png"), "image-1.png", true);
        assert_eq!(reference, "./assets/image-1.png");
    }

    /// A backslash in a folder name is part of the name, not a separator.
    ///
    /// This used to be asserted as `!reference.contains('\\')`, which only held
    /// because no case had a backslash in it — the code was rewriting the name to
    /// `/` and the test agreed with the rewrite. Now the name is kept, so the
    /// property is that it survives: the reference must parse back to the folder
    /// the file is actually in.
    #[test]
    fn a_folder_name_with_a_backslash_is_escaped_not_rewritten() {
        let reference = reference_for(Path::new("a\\b/image-1.png"), "image-1.png", true);
        assert_eq!(reference, "<./a\\\\b/image-1.png>");

        let document =
            inkpoint_editor_core::MarkdownDocument::new(format!("![image]({reference})").as_str());
        let parsed = document
            .inline_marks()
            .expect("the reference must parse")
            .iter()
            .find_map(|mark| match &mark.kind {
                inkpoint_editor_core::InlineMarkKind::Image { source, .. } => Some(source.clone()),
                _ => None,
            });
        assert_eq!(parsed.as_deref(), Some("./a\\b/image-1.png"));
    }

    #[test]
    fn a_reference_in_the_document_folder_starts_with_dot_slash() {
        let reference = reference_for(Path::new("image-1.png"), "image-1.png", true);
        assert_eq!(reference, "./image-1.png");
    }

    #[test]
    fn an_absolute_destination_produces_an_absolute_reference() {
        let reference = reference_for(
            Path::new("/Users/example/images/image-1.png"),
            "image-1.png",
            false,
        );
        assert_eq!(reference, "/Users/example/images/image-1.png");
    }
}

#[cfg(test)]
mod reference_escaping_tests {
    use super::*;

    /// A destination holding a space must still parse as a link.
    ///
    /// Without angle brackets the parser stops at the space: a directory named
    /// `My Images` produced `![图](./My Images/image-1.png)`, which is not a link
    /// at all, so every image pasted into that folder silently never rendered.
    /// Measured before the fix as zero image marks for the spaced path and one
    /// for the clean path.
    #[test]
    fn a_destination_with_a_space_is_angle_bracketed() {
        for (relative, inside, expected) in [
            ("My Images/image-1.png", true, "<./My Images/image-1.png>"),
            ("assets/image-1.png", true, "./assets/image-1.png"),
            ("image-1.png", true, "./image-1.png"),
        ] {
            let reference = reference_for(Path::new(relative), "image-1.png", inside);
            assert_eq!(reference, expected, "reference for {relative:?}");
        }
        // The absolute branch, used when the image lands outside the document.
        let absolute = reference_for(
            Path::new("/Users/example/My Documents/pics/image-1.png"),
            "image-1.png",
            false,
        );
        assert_eq!(absolute, "</Users/example/My Documents/pics/image-1.png>");
    }

    /// A bracketed destination round-trips through the parser.
    ///
    /// The escaping is only correct if the Markdown parser strips the brackets
    /// and yields the path that was meant, so this asserts on the parsed value
    /// rather than on the generated string alone.
    /// Parentheses are in the same class as spaces.
    ///
    /// A balanced pair is legal unescaped, but an unbalanced `)` ends the
    /// destination: `![图](./a)b.png)` parsed back as `./a` — a different file
    /// that can exist in the same folder, so the wrong image would render rather
    /// than none. Measured before the fix as that exact truncation.
    #[test]
    fn a_destination_with_parentheses_round_trips() {
        for relative in ["a(1)/image-1.png", "a)b/image-1.png", "(x)/image-1.png"] {
            let reference = reference_for(Path::new(relative), "image-1.png", true);
            let source = format!("![图]({reference})");
            let marks = inkpoint_editor_core::MarkdownDocument::new(&source)
                .inline_marks()
                .expect("the document parses");
            let parsed = marks.iter().find_map(|mark| match &mark.kind {
                inkpoint_editor_core::InlineMarkKind::Image { source, .. } => Some(source.clone()),
                _ => None,
            });
            assert_eq!(
                parsed.as_deref(),
                Some(format!("./{relative}").as_str()),
                "the parser must recover {relative:?} from {reference:?}"
            );
        }
    }

    #[test]
    fn a_bracketed_destination_parses_back_to_the_same_path() {
        for path in [
            "./My Images/image-1.png",
            "/Users/example/My Documents/a.png",
        ] {
            let source = format!("![图](<{path}>)");
            let marks = inkpoint_editor_core::MarkdownDocument::new(&source)
                .inline_marks()
                .expect("the document parses");
            let parsed = marks.iter().find_map(|mark| match &mark.kind {
                inkpoint_editor_core::InlineMarkKind::Image { source, .. } => Some(source.clone()),
                _ => None,
            });
            assert_eq!(
                parsed.as_deref(),
                Some(path),
                "the parser must recover {path:?} from {source:?}"
            );
        }
    }
}
