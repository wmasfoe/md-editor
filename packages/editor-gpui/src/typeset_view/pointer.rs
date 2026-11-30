//! Mouse and trackpad handling: caret placement, selection, links and table
//! handles.

use std::ops::Range;

use gpui_kit::base::text::editor_host::Caret;
use gpui_kit::{Bounds, Context, Pixels, Point, Window, px};
use inkpoint_editor_typeset::caret_bounds_at;

use super::TypesetView;
use super::links::{LinkAction, LinkActivated};
use super::table_handles;

/// What a finished table gesture should do.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum TableGesture {
    /// A press that did not travel: insert, as a click always did.
    Insert,
    /// A press that travelled: move the row or column.
    Move,
}

/// Whether a finished gesture was a click or a drag.
pub(super) fn gesture_outcome(drag: &TableDrag) -> TableGesture {
    if drag.moved {
        TableGesture::Move
    } else {
        TableGesture::Insert
    }
}

/// A table handle being dragged.
///
/// A click on a handle inserts; a drag moves the row or column the handle belongs
/// to. Both start the same way, which is why the gesture is recorded here and only
/// decided when the button comes back up.
pub(super) struct TableDrag {
    target: inkpoint_editor_typeset::HandleTarget,
    origin: Point<Pixels>,
    moved: bool,
}

/// What a drag selects: characters, or a whole word or line it started in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum DragMode {
    Char,
    Word(Range<usize>),
    Line(Range<usize>),
}
impl TypesetView {
    pub(super) fn reset_drag(&mut self) {
        // The table gesture is a drag too: a release outside the window, or any
        // other end of a press, must not leave it armed for the next click.
        self.table_drag = None;
        self.drop_band = None;
        self.drag_anchor = None;
        self.drag_start_point = None;
        self.drag_mode = DragMode::Char;
    }

    /// Records the pointer position, repainting only when it changes what shows.
    ///
    /// Every move would otherwise notify, which turns a hover across the
    /// document into a continuous repaint. The handles are the only thing that
    /// depends on the pointer, so only their visibility counts as a change.
    pub(super) fn track_pointer(&mut self, position: Point<Pixels>, cx: &mut Context<Self>) {
        let was_visible = self.table_handles.is_visible();
        let was_hovered = self.table_handles.hovered();
        let previous = self.table_handles.pointer();
        if previous == Some(position) {
            return;
        }
        self.table_handles.set_pointer(Some(position));
        // Repaint when the handles appear, disappear, or when the pointer moves
        // onto a different handle: moving between two handles of one table keeps
        // the group showing, so visibility alone would leave the highlight on
        // the handle the pointer left.
        if self.table_handles.is_visible() != was_visible
            || self.table_handles.hovered() != was_hovered
        {
            cx.notify();
        }
    }

    /// Forgets the pointer position when it leaves the editor.
    ///
    /// `track_pointer` only runs on moves inside the editor, so moving the
    /// pointer onto the toolbar or out of the window left the last position
    /// standing: the handles stayed lit beside a table the user is no longer
    /// pointing at.
    pub(super) fn clear_pointer(&mut self, cx: &mut Context<Self>) {
        // The pointer is no longer over a handle, so there is nothing to drop onto.
        self.table_drag = None;
        self.drop_band = None;
        if self.table_handles.pointer().is_none() {
            return;
        }
        let was_visible = self.table_handles.is_visible();
        self.table_handles.set_pointer(None);
        if was_visible {
            cx.notify();
        }
    }

    /// Runs the table command a handle click names.
    ///
    /// A refusal is surfaced as an error message rather than dropped, matching
    /// the table menu: a handle that cannot insert must say so.
    pub(super) fn click_table_handle(
        &mut self,
        target: inkpoint_editor_typeset::HandleTarget,
        cx: &mut Context<Self>,
    ) {
        let source = self.editor.source().to_owned();
        let result = match table_handles::apply(target, &source) {
            Some(edit) => self
                .editor
                .apply_edit(edit)
                .map_err(|error| error.to_string()),
            None => Err("No table cell to insert beside here.".to_owned()),
        };
        match result {
            Ok(()) => {
                self.last_error = None;
                self.reparse(cx);
            }
            Err(message) => self.last_error = Some(message),
        }
        cx.notify();
    }

    /// Handles mouse-down events, supporting single click, double-click (word),
    /// triple-click (line), shift-click (range extension), and task checkbox toggle.
    pub(super) fn handle_mouse_down(
        &mut self,
        event: &gpui_kit::MouseDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.focus.focus(window, cx);
        if self.composing() {
            return;
        }
        // A handle sits outside the text, so it is checked before any caret
        // placement: otherwise the click would move the caret to the nearest
        // leaf and the handle would appear to do nothing.
        if event.click_count == 1
            && let Some(handle) = self.table_handles.hit_at(event.position)
        {
            // A handle can be clicked or dragged; which one it was is only known
            // when the button comes back up.
            self.table_drag = Some(TableDrag {
                target: handle.target,
                origin: event.position,
                moved: false,
            });
            return;
        }
        self.goal_x = None;
        // A press that did not land on a handle ends any gesture a previous press
        // left behind.
        self.table_drag = None;
        if let Some((_, caret)) = self.geometry.caret_and_key_for_point(event.position) {
            self.visual_affinity = caret.affinity;
        }
        self.drag_start_point = Some(event.position);
        let max_bottom = self
            .geometry
            .leaves()
            .map(|l| l.bounds().origin.y + l.bounds().size.height)
            .reduce(Pixels::max);
        let offset = if let Some(bottom) = max_bottom {
            if event.position.y > bottom + px(8.0) {
                Some(self.markdown().len())
            } else {
                self.source_offset_for_point(event.position)
            }
        } else {
            self.source_offset_for_point(event.position)
        };
        let Some(offset) = offset.or_else(|| {
            Some(if self.markdown().is_empty() {
                0
            } else {
                self.markdown().len()
            })
        }) else {
            return;
        };

        if event.click_count == 1
            && !event.modifiers.shift
            && self.hits_task_checkbox(event.position, window)
            && let Ok(true) = self.editor.toggle_task_checkbox(offset)
        {
            self.apply(Ok(()), cx);
            return;
        }

        // A click inside a link is not ordinary caret placement. Plain click
        // selects the visible label so the link can be edited; a modifier click
        // asks to follow it (LINK-01/LINK-02). Doing this before caret placement
        // keeps the external opener off a plain click, which was the audited
        // defect.
        if event.click_count == 1
            && !event.modifiers.shift
            && let Some(link) = self.link_at_offset(offset).cloned()
        {
            if event.modifiers.secondary(cx) {
                self.activate_link(&link, cx);
            } else {
                // Keep the caret inside the label so the source is revealed for
                // editing, but select the label rather than the raw syntax.
                self.editor.set_selection(link.range.start, link.range.end);
                self.drag_anchor = Some(link.range.start);
                self.drag_mode = DragMode::Char;
                self.scroll_caret_into_view();
                cx.notify();
            }
            return;
        }

        if event.modifiers.shift {
            let anchor = self.editor.selection().anchor();
            self.editor.set_selection(anchor, offset);
            self.drag_anchor = Some(anchor);
            self.drag_mode = DragMode::Char;
        } else if event.click_count == 2 {
            let range = inkpoint_editor_core::word::word_range_at(self.markdown(), offset);
            self.editor.set_selection(range.start, range.end);
            self.drag_anchor = Some(range.start);
            self.drag_mode = DragMode::Word(range);
        } else if event.click_count >= 3 {
            let range = inkpoint_editor_core::text::line_range_at(self.markdown(), offset);
            self.editor.set_selection(range.start, range.end);
            self.drag_anchor = Some(range.start);
            self.drag_mode = DragMode::Line(range);
        } else {
            self.editor.set_caret(offset);
            self.drag_anchor = Some(offset);
            self.drag_mode = DragMode::Char;
        }
        self.scroll_caret_into_view();
        cx.notify();
    }

    /// The link mark whose syntax contains `offset`.
    ///
    /// Reads the projection's marks rather than re-parsing: the same marks the
    /// renderer used to draw the link, so hit testing and drawing agree.
    pub(super) fn link_at_offset(
        &self,
        offset: usize,
    ) -> Option<&inkpoint_editor_core::InlineMark> {
        inkpoint_editor_core::links::link_at(self.document.inline_marks(), offset)
    }

    /// Follows a link: anchors scroll in-document, openable targets are emitted.
    ///
    /// The classification lives in the core, so this method only decides what to
    /// do with each outcome. A missing anchor reports a miss and leaves the
    /// caret and the document alone, per the anchor contract.
    pub(super) fn activate_link(
        &mut self,
        link: &inkpoint_editor_core::InlineMark,
        cx: &mut Context<Self>,
    ) {
        let inkpoint_editor_core::InlineMarkKind::Link { destination } = &link.kind else {
            return;
        };
        match inkpoint_editor_core::links::classify(self.editor.source(), destination) {
            inkpoint_editor_core::links::LinkTarget::Anchor { offset } => {
                self.editor.set_caret(offset);
                self.reveal_caret = Some(offset);
                self.scroll_offset_into_view(offset);
                cx.notify();
            }
            inkpoint_editor_core::links::LinkTarget::DocumentTop => {
                self.editor.set_caret(0);
                self.reveal_caret = Some(0);
                self.scroll_offset_into_view(0);
                cx.notify();
            }
            inkpoint_editor_core::links::LinkTarget::External(url) => {
                cx.emit(LinkActivated {
                    action: LinkAction::External(url),
                });
            }
            inkpoint_editor_core::links::LinkTarget::Local(path) => {
                cx.emit(LinkActivated {
                    action: LinkAction::Local(path),
                });
            }
            inkpoint_editor_core::links::LinkTarget::Rejected(url) => {
                // Editable text, but never opened. The host decides how to say so.
                cx.emit(LinkActivated {
                    action: LinkAction::Refused(url),
                });
            }
            inkpoint_editor_core::links::LinkTarget::MissingAnchor(fragment) => {
                // Report without moving the caret or touching the document.
                self.last_error = Some(format!("No heading matches #{fragment}"));
                cx.notify();
            }
        }
    }

    // The rendered checkbox is immediately left of the first line's text. A
    // hit in that gutter and a hit before the first glyph have the same byte
    // offset, so test the visual target before mutating the task.
    pub(super) fn hits_task_checkbox(&self, point: Point<Pixels>, window: &Window) -> bool {
        let Some((key, caret)) = self.geometry.caret_and_key_for_point(point) else {
            return false;
        };
        let Some(leaf) = self.geometry.get(key) else {
            return false;
        };
        let line_start = leaf.position_for_index(0);
        let rem = window.rem_size();
        let right = line_start.x - rem * 0.5;
        let left = right - rem * 0.9375;
        caret.index == 0
            && point.x >= left
            && point.x <= right
            && point.y >= line_start.y
            && point.y < line_start.y + leaf.line_height()
    }

    /// Places the caret where the user clicked, used directly by tests.
    #[cfg(test)]
    pub(crate) fn place_caret_from_click(
        &mut self,
        point: Point<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.focus.focus(window, cx);
        self.goal_x = None;
        let Some(offset) = self.source_offset_for_point(point) else {
            return;
        };
        if self.hits_task_checkbox(point, window)
            && let Ok(true) = self.editor.toggle_task_checkbox(offset)
        {
            self.apply(Ok(()), cx);
            return;
        }
        self.editor.set_caret(offset);
        self.scroll_caret_into_view();
        cx.notify();
    }

    pub(super) fn auto_scroll_native_drag(&self, point: Point<Pixels>) {
        let layout = &self.native_layout;
        let viewport = layout.viewport_bounds();
        if viewport.size.height <= px(0.) {
            return;
        }
        let edge = px(28.);
        if point.y < viewport.top() + edge {
            layout.scroll_by(-px(24.));
        } else if point.y > viewport.bottom() - edge {
            layout.scroll_by(px(24.));
        }
    }

    /// Extend from the original mouse-down anchor without collapsing the range.
    pub(super) fn extend_drag_to(&mut self, point: Point<Pixels>, cx: &mut Context<Self>) {
        self.goal_x = None;
        let Some(anchor) = self.drag_anchor else {
            return;
        };
        if let Some(start_point) = self.drag_start_point {
            let dx = (point.x - start_point.x).as_f32();
            let dy = (point.y - start_point.y).as_f32();
            if (dx * dx + dy * dy).sqrt() < 3.0 {
                return;
            }
        }
        let Some(key) = self.caret_leaf_from_point(point) else {
            return;
        };
        let Some(leaf) = self.geometry.get(key) else {
            return;
        };
        let local = leaf.index_for_position(point).min(leaf.len());
        let Some(head) = self.document.source_offset(key, local) else {
            return;
        };
        match self.drag_mode {
            DragMode::Word(ref initial_word) => {
                let cur_word = inkpoint_editor_core::word::word_range_at(self.markdown(), head);
                let (sel_anchor, sel_head) = if head >= initial_word.start {
                    (initial_word.start, cur_word.end)
                } else {
                    (initial_word.end, cur_word.start)
                };
                self.editor.set_selection(sel_anchor, sel_head);
            }
            DragMode::Line(ref initial_line) => {
                let cur_line = inkpoint_editor_core::text::line_range_at(self.markdown(), head);
                let (sel_anchor, sel_head) = if head >= initial_line.start {
                    (initial_line.start, cur_line.end)
                } else {
                    (initial_line.end, cur_line.start)
                };
                self.editor.set_selection(sel_anchor, sel_head);
            }
            DragMode::Char => {
                let (sel_anchor, sel_head) = if head > anchor {
                    (
                        anchor,
                        self.document
                            .source_offset_before(key, local)
                            .unwrap_or(head),
                    )
                } else if head < anchor {
                    let trailing = self
                        .document
                        .leaf_at(anchor)
                        .and_then(|key| {
                            let local = self.document.rendered_offset(key, anchor)?;
                            self.document.source_offset_before(key, local)
                        })
                        .unwrap_or(anchor);
                    (trailing, head)
                } else {
                    (anchor, head)
                };
                self.editor.set_selection(sel_anchor, sel_head);
            }
        }
        self.scroll_offset_into_view(head);
        cx.notify();
    }

    pub(super) fn source_offset_for_point(&self, point: Point<Pixels>) -> Option<usize> {
        let key = self.caret_leaf_from_point(point)?;
        let leaf = self.geometry.get(key)?;
        self.document
            .source_offset(key, leaf.index_for_position(point).min(leaf.len()))
    }

    /// The rectangle to draw the insertion caret in, when it can be located.
    ///
    /// The caret only shows for a collapsed selection: with text selected the
    /// highlight is the indicator, and a caret on top of it would be noise.
    pub(super) fn caret_bounds(&self) -> Option<Bounds<Pixels>> {
        if !self.editor.display_selection().is_empty() {
            return None;
        }
        let key = self.caret_leaf?;
        let leaf = self.geometry.get(key)?;
        let local = self
            .document
            .rendered_offset(key, self.display_caret())
            .unwrap_or(0);
        Some(caret_bounds_at(
            leaf,
            self.layout_caret(local.min(leaf.len())),
        ))
    }

    pub(super) fn display_caret(&self) -> usize {
        if self.composing() {
            self.editor.display_selection().end
        } else {
            self.editor.selection().head()
        }
    }

    pub(super) fn layout_caret(&self, local_index: usize) -> Caret {
        Caret {
            index: local_index,
            affinity: self.visual_affinity,
        }
    }

    /// The leaf whose bounds contain `point`, else the nearest one.
    pub(super) fn caret_leaf_from_point(&self, point: Point<Pixels>) -> Option<u64> {
        self.geometry
            .caret_and_key_for_point(point)
            .map(|(key, _)| key)
    }

    /// Moves the caret to the start of `line`, counting from one.
    pub fn seek_line(&mut self, line: usize, cx: &mut Context<Self>) {
        self.editor
            .set_caret(inkpoint_editor_core::text::line_start(
                self.editor.source(),
                line,
            ));
        cx.notify();
    }
}

impl TypesetView {
    /// Finishes a table handle gesture: a click inserts, a drag moves.
    pub(super) fn finish_table_drag(&mut self, point: Point<Pixels>, cx: &mut Context<Self>) {
        let Some(drag) = self.table_drag.take() else {
            return;
        };
        // The gesture is decided now, so the preview has done its job.
        self.drop_band = None;
        if gesture_outcome(&drag) == TableGesture::Insert {
            self.click_table_handle(drag.target, cx);
            return;
        }
        let source = self.editor.source().to_owned();
        let Some(handles) = self.table_handles.visible() else {
            return;
        };
        let edit = match drag.target {
            inkpoint_editor_typeset::HandleTarget::RowAbove(cell) => {
                let Some(target) = super::table_handles::drop_row(handles, point.y) else {
                    return;
                };
                if target == cell.row {
                    return;
                }
                inkpoint_editor_core::table_edit::move_row_to(&source, cell.offset, target)
            }
            inkpoint_editor_typeset::HandleTarget::ColumnLeft(cell) => {
                let Some(target) = super::table_handles::drop_column(handles, point.x) else {
                    return;
                };
                if target == cell.column {
                    return;
                }
                inkpoint_editor_core::table_edit::move_column_to(&source, cell.offset, target)
            }
        };
        match edit {
            Some(edit) => {
                let result = self.editor.apply_edit(edit);
                self.apply(result, cx);
            }
            None => {
                self.last_error = Some("That move is not representable here.".to_owned());
                cx.notify();
            }
        }
    }

    /// Records how far a table handle has been dragged, and where it would land.
    ///
    /// The band is what makes a drag legible: without it the user is moving a row
    /// with no sign of where it will end up, and a drop that lands somewhere else
    /// than expected reads as a bug.
    pub(super) fn track_table_drag(&mut self, point: Point<Pixels>, cx: &mut Context<Self>) {
        let Some(drag) = self.table_drag.as_mut() else {
            return;
        };
        if is_drag(drag.origin, point) {
            drag.moved = true;
        }
        if !drag.moved {
            return;
        }
        let band = self
            .table_handles
            .visible()
            .and_then(|handles| table_handles::drag_band(handles, drag.target, point));
        if self.drop_band != band {
            self.drop_band = band;
            cx.notify();
        }
    }

    /// The band a row or column drag would land on, while one is in flight.
    pub fn drop_band(&self) -> Option<inkpoint_editor_typeset::DropBand> {
        self.drop_band
    }
}

/// Whether the pointer travelled far enough to be a drag rather than a click.
///
/// A few pixels of shake come with every press; treating that as a drag would turn
/// an intended insert into an unintended move.
pub(super) fn is_drag(origin: Point<Pixels>, point: Point<Pixels>) -> bool {
    const THRESHOLD: f32 = 4.0;
    f32::from(point.x - origin.x).abs() > THRESHOLD
        || f32::from(point.y - origin.y).abs() > THRESHOLD
}

#[cfg(test)]
mod gesture_tests {
    use super::{TableDrag, TableGesture, gesture_outcome, is_drag};
    use gpui_kit::{Point, px};

    fn point(x: f32, y: f32) -> Point<gpui_kit::Pixels> {
        Point { x: px(x), y: px(y) }
    }

    #[test]
    fn a_shaky_click_is_not_a_drag() {
        assert!(!is_drag(point(10., 10.), point(12., 11.)));
    }

    fn drag(moved: bool) -> TableDrag {
        TableDrag {
            target: inkpoint_editor_typeset::HandleTarget::RowAbove(
                inkpoint_editor_core::table_edit::TableCell {
                    row: 2,
                    column: 0,
                    rows: 4,
                    columns: 2,
                    offset: 10,
                },
            ),
            origin: point(0., 0.),
            moved,
        }
    }

    #[test]
    fn an_untravelled_press_still_inserts() {
        assert_eq!(gesture_outcome(&drag(false)), TableGesture::Insert);
    }

    #[test]
    fn a_travelled_press_moves() {
        assert_eq!(gesture_outcome(&drag(true)), TableGesture::Move);
    }

    #[test]
    fn a_move_past_the_threshold_is_a_drag() {
        assert!(is_drag(point(10., 10.), point(10., 30.)));
        assert!(is_drag(point(10., 10.), point(40., 10.)));
    }
}
