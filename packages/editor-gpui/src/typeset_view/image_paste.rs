//! Image paste: the clipboard payload, its target and the guarded insert.

use std::ops::Range;

use gpui_kit::Context;
use inkpoint_editor_core::session::SessionError;

use super::TypesetView;

/// An image clipboard payload for the host to persist and insert.
#[derive(Clone, Debug)]
pub struct ImagePaste {
    pub image: gpui_kit::Image,
    pub target: PasteTarget,
}

impl gpui_kit::EventEmitter<ImagePaste> for TypesetView {}

/// What a paste target remembers, so an async image insert can verify the
/// document has not moved on before it lands.
#[derive(Clone, Debug)]
pub struct PasteTarget {
    /// The revision the paste was taken against.
    pub revision: u64,
    /// The presentation generation the paste was taken against.
    pub mode_generation: u64,
    /// The selection at paste time.
    pub selection: Range<usize>,
}

impl TypesetView {
    /// What an insert right now would be checked against.
    ///
    /// The host needs this when the content did not come from the clipboard — a
    /// file dropped on the window, for instance — but still has to be inserted
    /// against the document as it stands.
    pub fn paste_target(&self) -> PasteTarget {
        PasteTarget {
            revision: self.revision(),
            mode_generation: self.mode_generation(),
            selection: self.editor.selection().range(),
        }
    }

    /// Inserts `text` only when the document and selection still match.
    ///
    /// An AI reply or an image write takes time; by the time it lands the user
    /// may have typed. Refusing is the safe answer: the caller reports that the
    /// insert was dropped rather than pasting into the wrong place.
    pub fn insert_if_unchanged(
        &mut self,
        expected_revision: u64,
        expected_mode_generation: u64,
        expected_range: Range<usize>,
        text: &str,
        cx: &mut Context<Self>,
    ) -> Result<u64, &'static str> {
        if self.editor.is_readonly() {
            return Err("The editor is read-only.");
        }
        if self.mode_generation != expected_mode_generation {
            return Err("The editor mode changed while the insert was pending.");
        }
        if self.editor.revision() != expected_revision
            || self.editor.selection().range() != expected_range
        {
            return Err("The document or selection changed while the insert was pending.");
        }
        if self.composing() {
            return Err("Finish the current text composition before inserting.");
        }
        // A guard passed but the insert can still fail at the source level, and
        // reporting success then would tell the host a suggestion landed when it
        // did not.
        if let Err(error) = self.editor.insert(text) {
            return Err(match error {
                SessionError::ReadOnly => "The editor is read-only.",
                SessionError::Source(_) => "The insert was rejected by the document.",
                // Not reachable through `insert`: the guard above already compared
                // the revision and selection. Mapped explicitly rather than with a
                // wildcard so a future error variant has to be considered here.
                SessionError::StaleMatch => "The document changed while the insert was pending.",
            });
        }
        self.reparse(cx);
        cx.notify();
        Ok(self.editor.revision())
    }

    /// Inserts an image reference only if the paste target still matches.
    ///
    /// Two checks, both about what the document ends up containing:
    ///
    /// * the destination must not carry a scheme, so a host bug cannot write
    ///   `](javascript:…)` into the document;
    /// * the reference must parse back to itself, so what is inserted is the
    ///   image the user's file actually is.
    ///
    /// The earlier version required a literal `./assets/` prefix and ASCII-only
    /// bytes. That blocked the dangerous case, but it also blocked every
    /// legitimate configuration: `./pics`, `${filename}` folders, absolute
    /// paths, and any directory with a space or a CJK name. The image was
    /// written to disk and the reference was refused, so the user saw
    /// "Image saved at … The image path is not a safe relative assets path."
    /// and the document never changed. Measured before the fix: `./pics/a.png`
    /// and `./图片/截图.png` both errored while `./assets/a.png` succeeded.
    pub fn insert_image_if_unchanged(
        &mut self,
        target: &PasteTarget,
        reference: &str,
        cx: &mut Context<Self>,
    ) -> Result<(), &'static str> {
        if reference.is_empty()
            || crate::image_source::has_remote_or_inline_scheme(reference)
            || !reference_round_trips(reference)
        {
            return Err("The image path would not survive the document's own parser.");
        }
        let markdown = self.image_block_markdown(&target.selection, reference);
        self.insert_if_unchanged(
            target.revision,
            target.mode_generation,
            target.selection.clone(),
            &markdown,
            cx,
        )?;
        Ok(())
    }

    pub(super) fn image_block_markdown(&self, selection: &Range<usize>, reference: &str) -> String {
        // The block-boundary rule lives in the core (`block_insert_markdown`) so
        // every `EditorSession` host shares it rather than reimplementing it; the
        // table commands were moved there for the same reason.
        inkpoint_editor_core::block_insert_markdown(
            self.editor.source(),
            selection.start,
            &format!("![image]({reference})"),
        )
    }
}

/// Whether `reference` parses back as an image pointing at exactly itself.
///
/// Round-tripping is the honest test: the reference is only useful if the
/// document, once rendered, resolves to the same file. A destination holding an
/// unbalanced `)` fails here (`./a)b.png` parses as `./a`, a different file that
/// may well exist), and so does one with a bare space (`./My Images/a.png` parses
/// as no image at all). Both are representable when angle-bracketed, and the
/// producer in `image_assets` already brackets them, so this rejects only what
/// cannot be written correctly at all.
pub(super) fn reference_round_trips(reference: &str) -> bool {
    let markdown = format!("![image]({reference})");
    let document = inkpoint_editor_core::MarkdownDocument::new(markdown.as_str());
    let Ok(marks) = document.inline_marks() else {
        return false;
    };
    // Compare against what the producer *meant*, which is not the raw text: the
    // parser strips the angle brackets that make a spaced, parenthesised or
    // ampersand-bearing destination legal, and it also consumes the backslash
    // escapes the producer adds so a `&` is not decoded as a character reference.
    // Comparing against the raw text would reject exactly the references
    // `image_assets` produces for those paths — measured: with brackets but no
    // unescaping, `<./a\&amp;b.png>` and `<./a\\b.png>` were both refused even
    // though the file was already on disk.
    let expected = expected_destination(reference);
    marks.iter().any(|mark| {
        matches!(
            &mark.kind,
            inkpoint_editor_core::InlineMarkKind::Image { source, .. } if source == &expected
        )
    })
}

/// The destination text the producer intended, recovered from its reference.
///
/// Mirrors the encoding in `image_assets::reference_for`: angle brackets around a
/// destination that needs them, and a backslash before `&` or `\` inside those
/// brackets. Both are undone here so the comparison is against intent rather than
/// spelling.
pub(super) fn expected_destination(reference: &str) -> String {
    let inner = reference
        .strip_prefix('<')
        .and_then(|inner| inner.strip_suffix('>'))
        .unwrap_or(reference);
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\'
            && let Some(next) = chars.next()
        {
            // A backslash only escapes ASCII punctuation. Before anything else it
            // is a literal character, and stripping it would invent a destination
            // the reference does not name: `./a\b.png` parses back as itself, so
            // reporting it as `./ab.png` would refuse a reference that is fine.
            if next.is_ascii_punctuation() {
                out.push(next);
            } else {
                out.push(ch);
                out.push(next);
            }
            continue;
        }
        out.push(ch);
    }
    out
}
