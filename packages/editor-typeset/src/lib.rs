//! Editable Markdown typesetting surface built on gpui-kit text rendering.
//!
//! This crate projects the source into the renderer's block tree and maps
//! between source offsets and shaped leaf geometry. The session owns source
//! and selection in `editor-core`; platform input is handled by `editor-gpui`.
//!
//! The seam this crate depends on:
//!
//! - [`editor_host::parse_markdown`] turns Markdown into a block tree.
//! - Each text leaf carries a host-chosen `u64` key.
//! - [`editor_host::collect_leaf_geometry`] returns, per key, the laid-out
//!   geometry the caret needs: bounds, line height, and the byte index at a
//!   window point.
//!
//! Rendering backends are not a dependency: the caller supplies a
//! [`BlockDecorator`] when it wants fences redrawn (diagrams, formulas), so this
//! crate stays free of rasterizers and can be tested without one.

mod document;
mod geometry;
mod movement;
mod projection;
mod table_handle;

#[cfg(test)]
mod tests;

pub use document::{BlockDecorator, LeafSpan, TypesetDocument};
pub use geometry::{LeafIndex, caret_at, caret_bounds_at};
pub use movement::{Vertical, move_down, move_up, move_vertical, move_vertical_with_goal};
pub use table_handle::{
    DropBand, HandleTarget, PlacedCell, TableHandle, TableHandles, placed_cells, table_handles,
};

use std::collections::HashMap;
use std::ops::Range;

/// The leaf key assigned to the first text leaf of a document.
///
/// Keys are host-owned and stable for the lifetime of a document render: the
/// editor uses them to match geometry back to the block it came from.
pub const FIRST_LEAF_KEY: u64 = 1;

/// Ranges to paint behind a leaf's text, keyed by leaf key and in leaf-local bytes.
pub type Decorations = HashMap<u64, Vec<(Range<usize>, gpui_kit::Hsla)>>;
