//! Table row and column handles: hover tracking, hit testing and the commands
//! they route to.
//!
//! The geometry and the hit test live in `editor-typeset`, because they are
//! pure functions of laid-out rectangles. This module is the part that needs a
//! view: it keeps the handle groups for the current frame, remembers where the
//! pointer is, and turns a click into a core command.
//!
//! Only insertion is offered here. Delete and alignment stay in the table menu,
//! where the target is named in words instead of implied by a small floating
//! button that is easy to mis-click.

use std::ops::Range;

use gpui_kit::{Bounds, Pixels, Point};
use inkpoint_editor_core::table_edit::{self, TableCellSlot};
use inkpoint_editor_typeset::{
    HandleTarget, PlacedCell, TableHandle, TableHandles, placed_cells, table_handles,
};

/// The handle groups for one frame, plus the pointer position that decides
/// which of them is showing.
#[derive(Default)]
pub(crate) struct TableHandleState {
    groups: Vec<TableHandles>,
    /// Last pointer position over the document, in window coordinates.
    ///
    /// Stored as a point rather than resolved to a target: a rebuild after
    /// scrolling or relayout must re-decide against the new rectangles instead
    /// of pointing at a handle that has moved.
    pointer: Option<Point<Pixels>>,
}

impl TableHandleState {
    /// Rebuilds the groups from the document's tables and this frame's leaves.
    ///
    /// One group per table, so a document with several tables gets one set of
    /// handles per table and never mixes cells across them.
    pub(crate) fn rebuild(
        &mut self,
        slots: &[Vec<TableCellSlot>],
        leaves: &[(Range<usize>, Bounds<Pixels>)],
    ) {
        // Assign unconditionally: a document whose last table was just deleted
        // reports no slots, and keeping the previous groups would leave handles
        // floating beside text that is no longer a table — painted and
        // clickable, but describing a table that no longer exists.
        self.groups = slots
            .iter()
            .map(|table| {
                let placed: Vec<PlacedCell> = placed_cells(table, leaves);
                table_handles(&placed)
            })
            .filter(|handles| !handles.is_empty())
            .collect();
    }

    /// Drops every group.
    ///
    /// Used when the document has no tables at all, so the caller can skip
    /// walking the leaf geometry for rectangles nothing would use.
    pub(crate) fn clear(&mut self) {
        self.groups.clear();
    }

    /// Records where the pointer is, so the next frame reveals the right group.
    pub(crate) fn set_pointer(&mut self, point: Option<Point<Pixels>>) {
        self.pointer = point;
    }

    /// The pointer position, when it is over the document.
    pub(crate) fn pointer(&self) -> Option<Point<Pixels>> {
        self.pointer
    }

    /// The group the pointer is near, which is the one to draw.
    pub(crate) fn visible(&self) -> Option<&TableHandles> {
        let point = self.pointer?;
        self.groups.iter().find(|group| group.shows_for(point))
    }

    /// Whether the handles are currently showing, for change detection.
    pub(crate) fn is_visible(&self) -> bool {
        self.visible().is_some()
    }

    /// Which handle the pointer is over, if any.
    ///
    /// Visibility alone is not enough to decide whether to repaint: moving from
    /// one handle to another keeps the group showing, but the highlight has to
    /// follow the pointer or it stays on the handle the pointer left.
    pub(crate) fn hovered(&self) -> Option<TableHandle> {
        self.hit_at(self.pointer?)
    }

    /// The handle under `point`, when the pointer is on one.
    pub(crate) fn hit_at(&self, point: Point<Pixels>) -> Option<TableHandle> {
        self.groups
            .iter()
            .find(|group| group.shows_for(point))?
            .hit(point)
    }

    /// Every handle of the visible group, paired with whether it is hovered.
    ///
    /// The whole group is drawn, not just the one under the pointer: the set is
    /// what tells the user which rows and columns can take an insert.
    pub(crate) fn visible_handles(&self) -> Vec<(Bounds<Pixels>, bool)> {
        let Some(point) = self.pointer else {
            return Vec::new();
        };
        let Some(group) = self.visible() else {
            return Vec::new();
        };
        group
            .all()
            .iter()
            .map(|handle| (handle.bounds, handle.bounds.contains(&point)))
            .collect()
    }
}

/// The band to wash while a row or column is being dragged.
///
/// Resolved against the group the drag started in, so the highlight follows the
/// pointer over *that* table even if another one is nearer the pointer by then.
pub(crate) fn drag_band(
    handles: &inkpoint_editor_typeset::TableHandles,
    target: inkpoint_editor_typeset::HandleTarget,
    point: gpui_kit::Point<gpui_kit::Pixels>,
) -> Option<inkpoint_editor_typeset::DropBand> {
    match target {
        inkpoint_editor_typeset::HandleTarget::RowAbove(_) => handles.row_band(point.y),
        inkpoint_editor_typeset::HandleTarget::ColumnLeft(_) => handles.column_band(point.x),
    }
}

/// The core command for a handle target.
///
/// The target carries a byte offset inside the cell, and the core commands
/// resolve the row or column from that offset. That keeps the row/column
/// arithmetic in one place instead of repeating it per entry point.
///
/// Returns `None` for a target the core cannot represent, which the caller
/// reports as a refusal rather than silently doing nothing.
pub(crate) fn apply(
    target: HandleTarget,
    source: &str,
) -> Option<inkpoint_editor_core::SourceEdit> {
    match target {
        HandleTarget::RowAbove(cell) => table_edit::insert_row_above(source, cell.offset),
        HandleTarget::ColumnLeft(cell) => table_edit::insert_column_left(source, cell.offset),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui_kit::{px, size};

    /// A 3x2 table laid out as a grid at (200, 100), 100pt columns, 20pt rows.
    fn grid_slots(source: &str) -> Vec<Vec<TableCellSlot>> {
        let blocks = inkpoint_editor_core::MarkdownDocument::new(source)
            .blocks()
            .expect("the fixture parses");
        table_edit::table_cells_in(source, &blocks)
    }

    fn leaves() -> Vec<(Range<usize>, Bounds<Pixels>)> {
        // Six cells in row-major order, matching the slots the core reports.
        let source = "| a | b |\n| - | - |\n| c | d |\n";
        let mut leaves = Vec::new();
        for (index, needle) in ["a", "b", "-", "-", "c", "d"].iter().enumerate() {
            let at = source.find(needle).expect("the cell text is present");
            let row = index / 2;
            let column = index % 2;
            leaves.push((
                at..at + needle.len(),
                Bounds {
                    origin: Point {
                        x: px(200.0 + column as f32 * 100.0),
                        y: px(100.0 + row as f32 * 20.0),
                    },
                    size: size(px(100.0), px(20.0)),
                },
            ));
        }
        leaves
    }

    /// TABLE-HANDLE-01: the state builds one group per table and reveals it
    /// only while the pointer is near that table.
    #[test]
    fn table_handle01_state_reveals_only_near_the_table() {
        let source = "| a | b |\n| - | - |\n| c | d |\n";
        let mut state = TableHandleState::default();
        state.rebuild(&grid_slots(source), &leaves());
        assert!(!state.is_visible(), "no pointer means nothing showing");

        state.set_pointer(Some(Point {
            x: px(250.0),
            y: px(150.0),
        }));
        assert!(state.is_visible(), "inside the table");
        assert_eq!(state.visible_handles().len(), 3, "one row, two columns");

        state.set_pointer(Some(Point {
            x: px(250.0),
            y: px(600.0),
        }));
        assert!(!state.is_visible(), "far below the table");
        assert!(state.visible_handles().is_empty());
    }

    /// TABLE-HANDLE-01: moving from one handle to another changes which handle
    /// is hovered, even though the group stays visible.
    ///
    /// This is the signal the repaint decision keys off. Without it, dragging
    /// the pointer along a column of handles leaves the highlight on whichever
    /// handle the pointer first touched.
    #[test]
    fn table_handle01_moving_between_handles_changes_the_hovered_one() {
        let source = "| a | b |\n| - | - |\n| c | d |\n";
        let mut state = TableHandleState::default();
        state.rebuild(&grid_slots(source), &leaves());

        // Two different column handles: both keep the group visible.
        let handles = {
            state.set_pointer(Some(Point {
                x: px(250.0),
                y: px(150.0),
            }));
            state
                .visible()
                .expect("the table is showing")
                .all()
                .to_vec()
        };
        let first = handles
            .iter()
            .find(|handle| matches!(handle.target, HandleTarget::ColumnLeft(_)))
            .copied()
            .expect("a column handle exists");
        let second = handles
            .iter()
            .filter(|handle| matches!(handle.target, HandleTarget::ColumnLeft(_)))
            .nth(1)
            .copied()
            .expect("a second column handle exists");

        let centre = |handle: TableHandle| Point {
            x: handle.bounds.origin.x + px(7.0),
            y: handle.bounds.origin.y + px(7.0),
        };

        state.set_pointer(Some(centre(first)));
        assert_eq!(
            state.hovered().map(|handle| handle.target),
            Some(first.target)
        );
        assert!(state.is_visible(), "still showing between the two");

        state.set_pointer(Some(centre(second)));
        assert!(
            state.is_visible(),
            "the group stays visible, so visibility alone cannot detect this move"
        );
        assert_eq!(
            state.hovered().map(|handle| handle.target),
            Some(second.target),
            "the hovered handle must follow the pointer"
        );
        assert_ne!(
            first.target, second.target,
            "the test must move between two distinct handles"
        );
    }

    /// TABLE-HANDLE-01: a click on a handle reports the insert it performs, and
    /// that insert changes the source.
    #[test]
    fn table_handle01_a_handle_click_inserts_a_row() {
        let source = "| a | b |\n| - | - |\n| c | d |\n";
        let mut state = TableHandleState::default();
        state.rebuild(&grid_slots(source), &leaves());

        // The body row's handle sits in the left gutter of the third row.
        let group_point = Point {
            x: px(250.0),
            y: px(150.0),
        };
        state.set_pointer(Some(group_point));
        let row_handle = state
            .visible()
            .expect("the table is showing")
            .all()
            .iter()
            .find(|handle| matches!(handle.target, HandleTarget::RowAbove(_)))
            .copied()
            .expect("the body row has a handle");
        let centre = Point {
            x: row_handle.bounds.origin.x + px(7.0),
            y: row_handle.bounds.origin.y + px(7.0),
        };

        let hit = state.hit_at(centre).expect("the click lands on the handle");
        assert_eq!(hit.target, row_handle.target);

        let edit = apply(hit.target, source).expect("the insert is representable");
        let mut session = inkpoint_editor_core::session::EditorSession::new(source);
        session.apply_edit(edit).expect("the edit applies");
        assert_eq!(
            session.source(),
            "| a | b |\n| - | - |\n|   |   |\n| c | d |\n",
            "a blank body row above the one the handle names"
        );
    }

    /// TABLE-HANDLE-01: a click on a column handle inserts a column.
    #[test]
    fn table_handle01_a_handle_click_inserts_a_column() {
        let source = "| a | b |\n| - | - |\n| c | d |\n";
        let mut state = TableHandleState::default();
        state.rebuild(&grid_slots(source), &leaves());
        state.set_pointer(Some(Point {
            x: px(250.0),
            y: px(150.0),
        }));
        let column_handle = state
            .visible()
            .expect("the table is showing")
            .all()
            .iter()
            .find(|handle| matches!(handle.target, HandleTarget::ColumnLeft(_)))
            .copied()
            .expect("the first column has a handle");

        let edit = apply(column_handle.target, source).expect("the insert is representable");
        let mut session = inkpoint_editor_core::session::EditorSession::new(source);
        session.apply_edit(edit).expect("the edit applies");
        // The new cell is empty, so it renders as the two padding spaces between
        // its pipes. Its delimiter cell cannot be empty — an empty delimiter is
        // not a GFM table — so it gets the default `---` marker.
        assert_eq!(
            session.source(),
            "|  | a | b |\n| --- | - | - |\n|  | c | d |\n",
            "a blank column left of the one the handle names"
        );
    }

    /// TABLE-HANDLE-01: when the document stops having tables, the handles go.
    ///
    /// The regression this pins: the rebuild was skipped when there were no
    /// slots, so deleting the last table left its handles floating beside text
    /// that is no longer a table — painted and clickable, describing a table
    /// that no longer exists.
    #[test]
    fn table_handle01_handles_disappear_when_the_last_table_is_deleted() {
        let source = "| a | b |\n| - | - |\n| c | d |\n";
        let mut state = TableHandleState::default();
        state.rebuild(&grid_slots(source), &leaves());
        state.set_pointer(Some(Point {
            x: px(250.0),
            y: px(150.0),
        }));
        assert!(state.is_visible(), "the table has handles while it exists");

        state.clear();
        assert!(!state.is_visible(), "no table means no handles");
        assert!(state.visible_handles().is_empty());
        assert_eq!(state.hit_at(Point::default()), None);

        // Rebuilding with no slots must also drop the old groups, not keep them.
        state.rebuild(&grid_slots(source), &leaves());
        assert!(state.is_visible(), "rebuilt for the table");
        state.rebuild(&[], &[]);
        assert!(
            !state.is_visible(),
            "an empty rebuild clears, so a deleted table cannot leave handles"
        );
    }

    /// TABLE-HANDLE-01: forgetting the pointer hides the handles.
    ///
    /// The regression this pins: pointer tracking only ran on moves *inside* the
    /// editor, so moving onto the toolbar or out of the window left the last
    /// position standing and the handles stayed lit beside a table the user was
    /// no longer pointing at.
    #[test]
    fn table_handle01_forgetting_the_pointer_hides_the_handles() {
        let source = "| a | b |\n| - | - |\n| c | d |\n";
        let mut state = TableHandleState::default();
        state.rebuild(&grid_slots(source), &leaves());
        state.set_pointer(Some(Point {
            x: px(250.0),
            y: px(150.0),
        }));
        assert!(state.is_visible(), "the table shows while hovered");
        assert!(!state.visible_handles().is_empty());

        state.set_pointer(None);
        assert!(!state.is_visible(), "no pointer means nothing showing");
        assert!(state.visible_handles().is_empty());
        assert_eq!(state.pointer(), None);
    }

    /// TABLE-HANDLE-01: a document with no tables has no groups and no handles,
    /// so a plain paragraph never grows a floating button.
    #[test]
    fn table_handle01_a_document_without_tables_has_no_handles() {
        let mut state = TableHandleState::default();
        state.rebuild(&grid_slots("just a paragraph\n"), &[]);
        state.set_pointer(Some(Point {
            x: px(10.0),
            y: px(10.0),
        }));
        assert!(!state.is_visible());
        assert!(state.visible_handles().is_empty());
        assert_eq!(state.hit_at(Point::default()), None);
    }
}

/// The row a row-handle drag should land on.
///
/// The geometry lives in `editor-typeset` beside the handles themselves, so the
/// band the view paints and the row the command moves cannot disagree.
pub(crate) fn drop_row(
    handles: &inkpoint_editor_typeset::TableHandles,
    y: gpui_kit::Pixels,
) -> Option<usize> {
    handles.nearest_row(y)
}

/// The column a column-handle drag should land on.
pub(crate) fn drop_column(
    handles: &inkpoint_editor_typeset::TableHandles,
    x: gpui_kit::Pixels,
) -> Option<usize> {
    handles.nearest_column(x)
}

#[cfg(test)]
mod drop_tests {
    use gpui_kit::{Bounds, Point, px, size};
    use inkpoint_editor_core::table_edit::TableCell;
    use inkpoint_editor_typeset::{PlacedCell, TableHandles, table_handles};

    fn bounds(x: f32, y: f32, w: f32, h: f32) -> Bounds<gpui_kit::Pixels> {
        Bounds {
            origin: Point { x: px(x), y: px(y) },
            size: size(px(w), px(h)),
        }
    }

    /// A laid-out 4×2 table: rows 20px tall, columns 50px wide.
    ///
    /// Built from the cells the renderer would report, so the handles come from the
    /// real placement function rather than from a fixture that could drift from it.
    fn group() -> TableHandles {
        let mut cells = Vec::new();
        for row in 0..4 {
            for column in 0..2 {
                cells.push(PlacedCell {
                    cell: TableCell {
                        row,
                        column,
                        rows: 4,
                        columns: 2,
                        offset: 0,
                    },
                    bounds: bounds(column as f32 * 50., row as f32 * 20., 50., 20.),
                });
            }
        }
        table_handles(&cells)
    }

    #[test]
    fn a_pointer_inside_a_span_lands_on_that_span() {
        // Row 3's handle occupies y 63..77.
        assert_eq!(group().nearest_row(px(65.)), Some(3));
    }

    #[test]
    fn a_pointer_past_the_end_lands_on_the_nearest_span() {
        assert_eq!(group().nearest_row(px(400.)), Some(3));
        assert_eq!(group().nearest_column(px(400.)), Some(1));
    }

    #[test]
    fn no_handles_means_nowhere_to_land() {
        let empty = TableHandles::default();
        assert_eq!(empty.nearest_row(px(1.)), None);
        assert_eq!(empty.nearest_column(px(1.)), None);
    }

    /// The band a row drag shows covers the table's width and that row's height.
    #[test]
    fn a_row_band_spans_the_table_at_the_landing_row() {
        let band = group().row_band(px(65.)).expect("a row to land on");
        assert_eq!(band.index, 3);
        assert_eq!(band.bounds.origin.x, px(0.));
        assert_eq!(band.bounds.size.width, px(100.), "the whole table width");
        assert_eq!(band.bounds.size.height, px(14.), "one row tall");
    }

    /// The band a column drag shows covers the table's height and that column.
    #[test]
    fn a_column_band_spans_the_table_at_the_landing_column() {
        let band = group().column_band(px(75.)).expect("a column to land on");
        assert_eq!(band.index, 1);
        assert_eq!(band.bounds.origin.y, px(0.));
        assert_eq!(band.bounds.size.height, px(80.), "the whole table height");
    }

    /// The band and the command agree: both read the same nearest span.
    #[test]
    fn the_band_names_the_row_the_move_will_use() {
        let handles = group();
        for y in [px(0.), px(65.), px(400.)] {
            assert_eq!(
                handles.row_band(y).map(|band| band.index),
                handles.nearest_row(y),
                "the highlight must name the row the move uses at {y:?}"
            );
        }
    }
}
