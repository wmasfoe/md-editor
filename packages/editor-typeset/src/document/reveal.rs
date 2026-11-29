//! Local reveal of inline syntax under the caret.
//!
//! Showing `**` only where the caret is keeps the document readable while an
//! author edits the syntax. Exactly one block is swapped at a time, and the
//! original block is stored so switching back is free.

use std::ops::Range;

use gpui_kit::base::text::editor_host::BlockNode;

use super::TypesetDocument;
use crate::projection::reveal_in_block;

/// Saves the one block and byte map replaced by revealing inline syntax.
pub(super) struct LocalProjection {
    syntax: Range<usize>,
    block_index: usize,
    original_block: BlockNode,
    key: u64,
    original_leading: Vec<usize>,
    original_trailing: Vec<usize>,
}

impl TypesetDocument {
    /// Update which inline syntax range is locally revealed.
    ///
    /// `active_source` is a collapsed caret or selection range in source bytes.
    /// Caret movement within the same mark does not invalidate the projection;
    /// callers can use the returned flag to avoid rebuilding their view. The
    /// renderer uses [`Self::active_reveal`] to paint/reveal only that mark.
    pub fn prepare_projection(&mut self, active_source: Option<Range<usize>>) -> bool {
        let active_mark = active_source.and_then(|active| {
            self.inline_marks
                .iter()
                .filter(|mark| {
                    if matches!(
                        mark.kind,
                        inkpoint_editor_core::InlineMarkKind::Image { .. }
                            | inkpoint_editor_core::InlineMarkKind::InlineMath
                    ) {
                        return false;
                    }
                    if active.is_empty() {
                        mark.syntax_range.contains(&active.start)
                    } else {
                        mark.syntax_range.start < active.end && active.start < mark.syntax_range.end
                    }
                })
                .min_by_key(|mark| mark.syntax_range.len())
                .cloned()
        });
        if active_mark.as_ref().map(|mark| &mark.syntax_range)
            == self
                .active_projection
                .as_ref()
                .map(|previous| &previous.syntax)
        {
            return false;
        }
        if let Some(previous) = self.active_projection.take() {
            self.blocks[previous.block_index] = previous.original_block;
            self.rendered_maps
                .insert(previous.key, previous.original_leading);
            self.rendered_before_maps
                .insert(previous.key, previous.original_trailing);
        }
        self.active_projection = active_mark.and_then(|mark| self.reveal_mark(&mark));
        true
    }

    pub(super) fn reveal_mark(
        &mut self,
        mark: &inkpoint_editor_core::InlineMark,
    ) -> Option<LocalProjection> {
        let key = self.leaf_at(mark.range.start)?;
        let block_index = self.block_of(key)?;
        let mut first_key = self.leaf_key(block_index)?;
        let leading = self.rendered_maps.get_mut(&key)?;
        let trailing = self.rendered_before_maps.get_mut(&key)?;
        let block = &mut self.blocks[block_index];
        let revealed = reveal_in_block(
            block,
            key,
            &mark.range,
            &mark.syntax_range,
            &self.source,
            leading,
            &mut first_key,
        );
        let start = leading
            .partition_point(|offset| *offset < mark.range.start)
            .min(leading.len() - 1);
        let end = leading
            .partition_point(|offset| *offset < mark.range.end)
            .min(leading.len() - 1);
        let mut revealed_leading = leading[..start].to_vec();
        revealed_leading.extend(mark.syntax_range.clone());
        revealed_leading.push(mark.syntax_range.end);
        revealed_leading.extend_from_slice(&leading[end + 1..]);
        let mut revealed_trailing = trailing[..=start].to_vec();
        revealed_trailing.extend(mark.syntax_range.start + 1..=mark.syntax_range.end);
        revealed_trailing.extend_from_slice(&trailing[end + 1..]);
        Some(LocalProjection {
            syntax: mark.syntax_range.clone(),
            block_index,
            original_block: std::mem::replace(block, revealed),
            key,
            original_leading: std::mem::replace(leading, revealed_leading),
            original_trailing: std::mem::replace(trailing, revealed_trailing),
        })
    }

    /// The source syntax range selected for local reveal, if any.
    pub fn active_reveal(&self) -> Option<Range<usize>> {
        self.active_projection
            .as_ref()
            .map(|projection| projection.syntax.clone())
    }
}
