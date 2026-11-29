//! Offset and neighbour queries over a projected document.
//!
//! Rendered offsets are leaf-local bytes; source offsets are document-wide
//! bytes into the Markdown. Every answer here is a pure read of the maps the
//! parse produced.

use std::ops::Range;

use super::TypesetDocument;
use crate::FIRST_LEAF_KEY;

impl TypesetDocument {
    /// The source span of `key`, when the parser reported one.
    ///
    /// Leaf geometry counts bytes from the start of the leaf, while a caret is a
    /// document-wide offset. Callers convert between the two with this span.
    pub fn span_of(&self, key: u64) -> Option<Range<usize>> {
        self.spans
            .get(usize::try_from(key.checked_sub(FIRST_LEAF_KEY)?).ok()?)?
            .span()
    }

    /// Maps a rendered byte offset to the source, skipping known inline delimiters.
    pub fn source_offset(&self, key: u64, rendered: usize) -> Option<usize> {
        let span = self.span_of(key)?;
        Some(match self.rendered_maps.get(&key) {
            Some(positions) => positions[rendered.min(positions.len() - 1)],
            None => span.start + rendered.min(span.len()),
        })
    }

    /// Maps a trailing selection endpoint to the end of the preceding text.
    pub fn source_offset_before(&self, key: u64, rendered: usize) -> Option<usize> {
        if rendered == 0 {
            return self.source_offset(key, 0);
        }
        match self.rendered_before_maps.get(&key) {
            Some(positions) => Some(positions[rendered.min(positions.len() - 1)]),
            None => self.source_offset(key, rendered),
        }
    }

    /// Maps a source byte offset into the rendered leaf.
    pub fn rendered_offset(&self, key: u64, source: usize) -> Option<usize> {
        let span = self.span_of(key)?;
        Some(match self.rendered_maps.get(&key) {
            Some(positions) => positions
                .partition_point(|position| *position < source)
                .min(positions.len() - 1),
            None => source.saturating_sub(span.start).min(span.len()),
        })
    }

    /// The leaf keys that reported geometry, ordered by document position.
    ///
    /// Vertical movement needs this rather than `key ± 1`: a block whose leaf
    /// reported no geometry leaves a gap in the key sequence, and stepping by
    /// one would stop there instead of reaching the next laid-out block.
    pub fn ordered_keys(&self, laid_out: &[u64]) -> Vec<u64> {
        let mut keys: Vec<u64> = self
            .spans
            .iter()
            .map(|leaf| leaf.key)
            .filter(|key| laid_out.contains(key))
            .collect();
        keys.sort_unstable();
        keys
    }

    /// The laid-out leaf adjacent to `key` in the direction of travel.
    ///
    /// Keys are not contiguous: a block whose leaf reported no geometry leaves a
    /// gap, so stepping by one would stop at that gap instead of reaching the
    /// next block that is actually on screen. The caller supplies which keys were
    /// laid out, because that is a per-frame fact.
    ///
    /// Returns the neighbour's key and its source span. Deciding which leaf comes
    /// next is document topology, which belongs here; placing the caret inside
    /// that leaf needs geometry, which belongs to the caller.
    pub fn vertical_neighbour(
        &self,
        key: u64,
        up: bool,
        laid_out: &[u64],
    ) -> Option<(u64, Range<usize>)> {
        let ordered = self.ordered_keys(laid_out);
        let position = ordered.iter().position(|candidate| *candidate == key)?;
        // Cells of one table belong to the same block. Stepping to the next key
        // would move sideways into the neighbouring cell, so the walk skips its
        // own block and lands beyond it: a table is one stop for vertical
        // navigation. The block is identified by which entry in `block_keys`
        // owns the key, since a cell's own span is just its content range.
        let own_block = self.block_of(key);
        let mut cursor = position;
        loop {
            cursor = if up {
                cursor.checked_sub(1)?
            } else {
                cursor + 1
            };
            let candidate = *ordered.get(cursor)?;
            // Skip a laid-out leaf that has no span instead of ending the walk:
            // stopping there would freeze vertical navigation at that block, the
            // failure this function exists to prevent.
            let Some(candidate_span) = self.span_of(candidate) else {
                continue;
            };
            if self.block_of(candidate) == own_block {
                continue;
            }
            return Some((candidate, candidate_span));
        }
    }

    /// The index of the block that owns `key`.
    ///
    /// A block owns the keys from its first one up to the next block's, so a
    /// table's later cells still resolve to the table.
    pub(super) fn block_of(&self, key: u64) -> Option<usize> {
        // Keys are allocated in document order, so the owner is the last block
        // whose first key is at or before `key`.
        self.block_keys
            .iter()
            .enumerate()
            .filter(|(_, first)| first.is_some_and(|first| first <= key))
            .map(|(index, _)| index)
            .next_back()
    }

    /// The leaf whose source span contains `offset`.
    ///
    /// Falls back to the last block that starts at or before `offset`, because
    /// an offset in the gap between two blocks belongs to the block before it:
    /// that is where a caret at the end of a line sits.
    pub fn leaf_at(&self, offset: usize) -> Option<u64> {
        let mut candidate = None;
        for leaf in &self.spans {
            if leaf.contains(offset) {
                return Some(leaf.key);
            }
            if leaf.span.as_ref().is_some_and(|span| span.start <= offset) {
                candidate = Some(leaf.key);
            }
        }
        candidate.or_else(|| self.spans.first().map(|leaf| leaf.key))
    }
}
