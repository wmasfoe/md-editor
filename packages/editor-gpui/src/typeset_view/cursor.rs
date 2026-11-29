//! Caret movement across laid-out leaves.
//!
//! The session owns the caret offset; this module decides where a vertical
//! or line-wise move lands once the document has been laid out.

use gpui_kit::base::text::editor_host::CaretAffinity;
use gpui_kit::{Context, Pixels, Point, px};
use inkpoint_editor_core::SourceEdit;
use inkpoint_editor_core::table_navigation::TableNavigation;

use super::TypesetView;

pub(super) struct PendingVerticalMove {
    pub(super) key: u64,
    pub(super) goal_x: Pixels,
    pub(super) up: bool,
    pub(super) anchor: Option<usize>,
}

impl TypesetView {
    pub(super) fn caret_up(&mut self, cx: &mut Context<Self>) {
        // Inside a table the unit of vertical travel is a cell, not a visual
        // line: the layout treats a whole table as one block, so the generic
        // walk would jump past the table instead of moving one row up
        // (TABLE-NAV-01).
        if self.try_table_vertical(true, cx) {
            return;
        }
        self.move_vertical(true, false, cx);
    }

    /// Moves the caret one visual line down, crossing into the next leaf at the
    /// bottom of this one.
    pub(super) fn caret_down(&mut self, cx: &mut Context<Self>) {
        if self.try_table_vertical(false, cx) {
            return;
        }
        self.move_vertical(false, false, cx);
    }

    /// One table-cell step, or `false` when the caret is not in a table.
    ///
    /// Returns `true` whenever the core navigation produced a destination, so
    /// the caller knows not to fall back to visual-line movement. Reaching the
    /// last row still yields a destination (the appended row), which is the
    /// historical behaviour.
    pub(super) fn try_table_vertical(&mut self, up: bool, cx: &mut Context<Self>) -> bool {
        if self.composing() || self.source_mode() {
            return false;
        }
        let head = self.editor.selection().head();
        let Some(target) = inkpoint_editor_core::table_navigation::navigate_table_vertical(
            self.editor.source(),
            head,
            !up,
        ) else {
            return false;
        };
        self.goal_x = None;
        match target {
            TableNavigation::Select(range) => {
                self.editor.set_selection(range.start, range.end);
                self.scroll_caret_into_view();
                cx.notify();
            }
            TableNavigation::AppendRow {
                offset,
                text,
                caret,
            } => {
                if self.editor.is_readonly() {
                    return false;
                }
                let result = self.editor.apply_edit(SourceEdit {
                    range: offset..offset,
                    replacement: text,
                    selection_after: caret..caret,
                });
                self.apply(result, cx);
            }
        }
        true
    }

    /// One vertical step, staying inside the leaf or crossing into a neighbour.
    ///
    /// Preserves `goal_x` across vertical movements so navigation through short
    /// or empty lines does not discard the user's intended column.
    pub(super) fn move_vertical(&mut self, up: bool, shift: bool, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        let anchor = shift.then_some(self.editor.selection().anchor());
        if !shift && !self.editor.selection().is_collapsed() {
            let target = if up {
                self.editor.selection().range().start
            } else {
                self.editor.selection().range().end
            };
            self.editor.set_caret(target);
        }
        let key = match self.caret_leaf.or_else(|| {
            let offset = self.editor.selection().head();
            self.document.leaf_at(offset)
        }) {
            Some(k) => k,
            None => return,
        };
        let Some(leaf) = self.geometry.get(key) else {
            return;
        };
        let Some(span) = self.document.span_of(key) else {
            return;
        };
        let local = self
            .document
            .rendered_offset(key, self.editor.selection().head())
            .unwrap_or(0);
        let caret = self.layout_caret(local.min(leaf.len()));
        let origin = leaf.position_for_caret(caret);
        let goal_x = *self.goal_x.get_or_insert(origin.x);

        // Stay inside this leaf when it has another visual line.
        let inside = inkpoint_editor_typeset::move_vertical_with_goal(
            leaf,
            caret,
            if up {
                inkpoint_editor_typeset::Vertical::Up
            } else {
                inkpoint_editor_typeset::Vertical::Down
            },
            Some(goal_x),
        );
        if let Some(moved) = inside {
            self.visual_affinity = moved.affinity;
            self.editor.set_caret(
                self.document
                    .source_offset(key, moved.index.min(leaf.len()))
                    .unwrap_or(span.start),
            );
            self.scroll_caret_into_view();
            cx.notify();
            return;
        }

        // Otherwise cross into the nearest laid-out neighbour.
        let laid_out: Vec<u64> = self
            .document
            .leaf_spans()
            .iter()
            .map(|leaf| leaf.key())
            .collect();
        let Some((neighbour_key, neighbour_span)) =
            self.document.vertical_neighbour(key, up, &laid_out)
        else {
            return;
        };
        let Some(neighbour) = self.geometry.get(neighbour_key) else {
            if let Some(block_index) = self.block_index_for_offset(neighbour_span.start) {
                self.native_layout.reveal_block(block_index);
                self.pending_vertical = Some(PendingVerticalMove {
                    key: neighbour_key,
                    goal_x,
                    up,
                    anchor,
                });
                cx.notify();
            }
            return;
        };
        let bounds = neighbour.bounds();
        let target_y = if up {
            bounds.origin.y + (bounds.size.height - px(2.0)).max(px(0.0))
        } else {
            bounds.origin.y + px(2.0)
        };
        let target = neighbour.caret_for_position(Point {
            x: goal_x,
            y: target_y,
        });
        self.visual_affinity = target.affinity;
        self.editor.set_caret(
            self.document
                .source_offset(neighbour_key, target.index.min(neighbour.len()))
                .unwrap_or(neighbour_span.start),
        );
        self.scroll_caret_into_view();
        cx.notify();
    }

    /// Re-anchors the selection at `anchor`, keeping the caret where it moved.
    ///
    /// A vertical move places the caret; extending it means restoring the
    /// anchor the selection had before the move, so the range grows instead of
    /// collapsing.
    pub(super) fn extend_to(&mut self, anchor: Option<usize>, cx: &mut Context<Self>) {
        if let Some(anchor) = anchor {
            let head = self.editor.selection().head();
            self.editor.set_selection(anchor, head);
            self.scroll_caret_into_view();
            cx.notify();
        }
    }

    /// Moves the caret to the start or end of the line, or of the document.
    ///
    /// `within_line` picks the line around the caret; otherwise the whole
    /// document. `to_end` picks which end.
    pub(super) fn move_to(
        &mut self,
        within_line: bool,
        to_end: bool,
        shift: bool,
        cx: &mut Context<Self>,
    ) {
        if self.composing() {
            return;
        }
        self.goal_x = None;
        let source = self.editor.source();
        let head = self.editor.selection().head();
        let visual_boundary = within_line
            .then(|| self.visual_line_boundary(head, to_end))
            .flatten();
        let target = if let Some((offset, affinity)) = visual_boundary {
            self.visual_affinity = affinity;
            offset
        } else if within_line {
            let start = source[..head].rfind('\n').map_or(0, |index| index + 1);
            if to_end {
                source[head..]
                    .find('\n')
                    .map_or(source.len(), |offset| head + offset)
            } else {
                start
            }
        } else if to_end {
            source.len()
        } else {
            0
        };
        let anchor = if shift {
            self.editor.selection().anchor()
        } else {
            target
        };
        self.editor.set_selection(anchor, target);
        self.scroll_caret_into_view();
        cx.notify();
    }

    pub(super) fn visual_line_boundary(
        &self,
        offset: usize,
        to_end: bool,
    ) -> Option<(usize, CaretAffinity)> {
        let key = self.document.leaf_at(offset)?;
        let leaf = self.geometry.get(key)?;
        let local = self.document.rendered_offset(key, offset)?.min(leaf.len());
        let y = leaf.position_for_caret(self.layout_caret(local)).y + leaf.line_height() / 2.;
        let bounds = leaf.bounds();
        let x = if to_end {
            bounds.right()
        } else {
            bounds.left()
        };
        let hit = leaf.caret_for_position(gpui_kit::point(x, y));
        let source = if to_end {
            self.document.source_offset_before(key, hit.index)
        } else {
            self.document.source_offset(key, hit.index)
        }?;
        Some((source, hit.affinity))
    }
}
