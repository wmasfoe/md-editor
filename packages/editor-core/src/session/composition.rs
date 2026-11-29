//! IME composition.
//!
//! A composition is a temporary projection: the marked text and its selection
//! live beside the document until the platform confirms, and only then does one
//! undoable transaction reach the source.

use std::borrow::Cow;
use std::ops::Range;

use crate::SourceEdit;
use crate::session::{Composition, EditorSession};
use crate::text::normalize_offset;

impl EditorSession {
    /// Starts platform preedit over a committed source range.
    pub fn begin_composition(&mut self, range: Range<usize>) {
        if self.readonly {
            return;
        }
        let source = self.source();
        let start = normalize_offset(source, range.start, false);
        let end = normalize_offset(source, range.end, true).max(start);
        self.composition = Some(Composition {
            range: start..end,
            text: String::new(),
            selected: 0..0,
        });
    }

    /// Updates uncommitted preedit text and its local selection.
    pub fn update_composition(&mut self, text: &str, selected: Range<usize>) {
        if self.composition.is_none() {
            self.begin_composition(self.selection.range());
        }
        if let Some(composition) = &mut self.composition {
            composition.text.clear();
            composition.text.push_str(text);
            composition.selected = normalize_offset(text, selected.start, false)
                ..normalize_offset(text, selected.end, true);
        }
    }

    /// Source with preedit substituted for display; committed source is unchanged.
    pub fn display_source(&self) -> Cow<'_, str> {
        let Some(composition) = &self.composition else {
            return Cow::Borrowed(self.source());
        };
        let mut display = String::with_capacity(self.source().len() + composition.text.len());
        display.push_str(&self.source()[..composition.range.start]);
        display.push_str(&composition.text);
        display.push_str(&self.source()[composition.range.end..]);
        Cow::Owned(display)
    }

    pub fn display_selection(&self) -> Range<usize> {
        self.composition.as_ref().map_or_else(
            || self.selection.range(),
            |c| c.range.start + c.selected.start..c.range.start + c.selected.end,
        )
    }

    pub fn set_composition_selection(&mut self, selected: Range<usize>) {
        if let Some(composition) = &mut self.composition {
            composition.selected = normalize_offset(&composition.text, selected.start, false)
                ..normalize_offset(&composition.text, selected.end, true);
        }
    }

    pub fn composition_target(&self) -> Option<Range<usize>> {
        self.composition.as_ref().map(|c| c.range.clone())
    }

    pub fn marked_range(&self) -> Option<Range<usize>> {
        self.composition
            .as_ref()
            .map(|c| c.range.start..c.range.start + c.text.len())
    }

    /// Commits preedit as one undoable source replacement.
    pub fn commit_composition(&mut self) {
        let Some(composition) = self.composition.take() else {
            return;
        };
        if self.readonly {
            return;
        }
        let start = composition.range.start;
        let selected = composition.selected;
        let _ = self.apply_recording(SourceEdit {
            range: composition.range,
            replacement: composition.text,
            selection_after: start + selected.start..start + selected.end,
        });
        self.set_selection(start + selected.start, start + selected.end);
    }

    pub fn commit_composition_with(&mut self, text: &str) {
        self.update_composition(text, text.len()..text.len());
        self.commit_composition();
    }

    pub fn cancel_composition(&mut self) {
        self.composition = None;
    }
}
