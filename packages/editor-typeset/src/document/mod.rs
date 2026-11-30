//! The parsed document: leaf keys, block ranges and source mapping.
//!
//! A `TypesetDocument` is a projection, not a model: the Markdown source lives
//! in `editor-core`, and this type holds the render tree plus the maps that turn
//! a rendered byte offset back into a source offset. The pieces sit next to this
//! file by concern: `parse` builds the projection, `reveal` swaps one block's
//! rendered text when the caret enters its inline syntax, `mapping` answers
//! offset questions, and `render` produces the element tree.

mod mapping;
mod parse;
mod render;
mod reveal;

use std::collections::HashMap;
use std::ops::Range;

use gpui_kit::base::text::editor_host::BlockNode;

use self::reveal::LocalProjection;

/// A text leaf's key and its document-wide source range.
///
/// Geometry reports leaf-local bytes. The source range anchors those positions
/// to the Markdown buffer.
#[derive(Clone, Debug)]
pub struct LeafSpan {
    key: u64,
    span: Option<Range<usize>>,
}

impl LeafSpan {
    /// The leaf key this block renders under.
    pub fn key(&self) -> u64 {
        self.key
    }

    /// The leaf's byte range in the document source, when the parser reported one.
    pub fn span(&self) -> Option<Range<usize>> {
        self.span.clone()
    }

    /// Whether `offset` falls inside this leaf or names its empty caret row.
    pub fn contains(&self, offset: usize) -> bool {
        self.span
            .as_ref()
            .is_some_and(|span| span.contains(&offset) || (span.is_empty() && offset == span.start))
    }
}

/// A hook that rewrites the parsed block tree before it is projected.
///
/// Diagrams and formulas are authored as fenced code and shown as pictures,
/// which means replacing a code block with an image paragraph. That is
/// rendering work, not typesetting: it depends on rasterizers and on the host's
/// asset source. The document asks for it through this trait, so the dependency
/// points from the renderer into this crate rather than out of it.
pub trait BlockDecorator {
    /// Rewrites `blocks` for display at `scale`.
    ///
    /// The edit projection carries source ranges forward positionally, so an
    /// implementation must replace one block with one block. A decorator that
    /// changes the block count is ignored by the caller rather than trusted.
    fn decorate(&self, blocks: Vec<BlockNode>, scale: gpui_kit::SvgSize) -> Vec<BlockNode>;

    /// Draws an inline formula as an object, or `None` to leave its source.
    ///
    /// `source` is the formula without its delimiters. `None` is the honest
    /// answer both for a decorator that cannot draw formulas and for one that
    /// tried and failed: the source stays visible either way, which is the same
    /// degradation a fenced formula gets.
    fn inline_image(
        &self,
        _source: &str,
        _scale: gpui_kit::SvgSize,
    ) -> Option<gpui_kit::base::text::editor_host::ImageNode> {
        None
    }
}

/// A parsed document ready to be rendered and edited.
pub struct TypesetDocument {
    blocks: Vec<BlockNode>,
    block_ranges: Vec<Option<Range<usize>>>,
    /// The first leaf key of each block, in block order.
    ///
    /// `None` for a block that renders no text (a rule, a definition). A table
    /// owns several keys, so this is not the flat key list.
    block_keys: Vec<Option<u64>>,
    spans: Vec<LeafSpan>,
    source: String,
    rendered_maps: HashMap<u64, Vec<usize>>,
    rendered_before_maps: HashMap<u64, Vec<usize>>,
    inline_marks: Vec<inkpoint_editor_core::InlineMark>,
    /// Each table's cells, grouped per table.
    ///
    /// Computed from the parse this document already did. A caller that needs
    /// the cells must not re-parse: on a 1,000-block document the second parse
    /// alone cost 13 ms of a 30 ms input budget.
    table_cells: Vec<Vec<inkpoint_editor_core::table_edit::TableCellSlot>>,
    active_projection: Option<LocalProjection>,
}

impl TypesetDocument {
    /// The parsed block tree, with stable leaf keys assigned for geometry.
    pub fn blocks(&self) -> &[BlockNode] {
        &self.blocks
    }

    /// Original Markdown ranges for the top-level blocks, in render order.
    /// Rebuilding a table or rendering a diagram can replace a node's own span.
    pub fn block_ranges(&self) -> &[Option<Range<usize>>] {
        &self.block_ranges
    }

    /// Inline marks of the parsed document, sorted by syntax start.
    ///
    /// The host needs these to answer "did this click land in a link?" without
    /// re-parsing: the projection already built them.
    pub fn inline_marks(&self) -> &[inkpoint_editor_core::InlineMark] {
        &self.inline_marks
    }

    /// The Markdown this document was parsed from.
    pub fn source(&self) -> &str {
        &self.source
    }

    /// The first leaf key of block `index`, or `None` when out of range.
    ///
    /// A table owns one key per cell, so its remaining keys are consecutive from
    /// here.
    pub fn leaf_key(&self, index: usize) -> Option<u64> {
        self.block_keys.get(index).copied().flatten()
    }

    /// Each table's cells, grouped per table, in document order.
    ///
    /// Empty when the document has no table. This comes from the parse the
    /// document already performed, so asking for it never re-parses.
    pub fn table_cells(&self) -> &[Vec<inkpoint_editor_core::table_edit::TableCellSlot>] {
        &self.table_cells
    }

    /// Every leaf key with its source span, in document order.
    ///
    /// Tables and lists can contribute several entries. Use [`Self::leaf_key`]
    /// for the first key of each top-level block.
    pub fn leaf_spans(&self) -> &[LeafSpan] {
        &self.spans
    }
}
