//! A selection over source byte offsets.
//!
//! `anchor` is where the user started and `head` is where the caret is. A
//! range whose head precedes its anchor is a backwards selection, which is what
//! `shift-arrow` reversals produce.

use std::ops::Range;

/// A selection in source byte offsets, anchored so it can be extended.
///
/// `anchor` is where the selection started; `head` is the moving end. They are
/// equal for a bare caret, and `anchor > head` is a backwards selection.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Selection {
    anchor: usize,
    head: usize,
}

impl Selection {
    /// A collapsed selection at `offset`.
    pub fn caret(offset: usize) -> Self {
        Self {
            anchor: offset,
            head: offset,
        }
    }

    /// A selection from `anchor` to `head`.
    pub fn new(anchor: usize, head: usize) -> Self {
        Self { anchor, head }
    }

    /// Where the selection started.
    pub fn anchor(&self) -> usize {
        self.anchor
    }

    /// The moving end of the selection.
    pub fn head(&self) -> usize {
        self.head
    }

    /// The selected range, normalized to `start..end`.
    pub fn range(&self) -> Range<usize> {
        if self.anchor <= self.head {
            self.anchor..self.head
        } else {
            self.head..self.anchor
        }
    }

    /// Whether nothing is selected.
    pub fn is_collapsed(&self) -> bool {
        self.anchor == self.head
    }

    /// Whether the selection runs backwards.
    pub fn is_reversed(&self) -> bool {
        self.anchor > self.head
    }
}
