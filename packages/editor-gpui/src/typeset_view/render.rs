//! Painting the laid-out document and its decorations.

use gpui_kit::base::text::editor_host::CaretAffinity;
use gpui_kit::{Context, IntoElement, Render, SharedString, Window, div, prelude::*, px};
use inkpoint_editor_core::session::EditorCommand;

use super::TypesetView;
use super::input::InputSurface;
use super::keymap::*;

impl Render for TypesetView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // Build the listeners before rendering: the rendered element borrows
        // `cx` mutably, so every `cx.listener` call has to happen first.
        let on_table_next =
            cx.listener(|this, _: &TableNextCell, _, cx| this.navigate_table(false, cx));
        let on_table_previous =
            cx.listener(|this, _: &TablePreviousCell, _, cx| this.navigate_table(true, cx));
        let on_find = cx.listener(|this, _: &OpenFind, window, cx| this.open_find(window, cx));
        let on_left = cx.listener(|this, _: &MoveLeft, _, cx| {
            this.do_move_left(false, cx);
        });
        let on_select_left = cx.listener(|this, _: &SelectLeft, _, cx| {
            this.do_move_left(true, cx);
        });
        let on_right = cx.listener(|this, _: &MoveRight, _, cx| {
            this.do_move_right(false, cx);
        });
        let on_select_right = cx.listener(|this, _: &SelectRight, _, cx| {
            this.do_move_right(true, cx);
        });
        let on_up = cx.listener(|this, _: &MoveUp, _, cx| {
            this.caret_up(cx);
        });
        let on_select_up = cx.listener(|this, _: &SelectUp, _, cx| {
            let anchor = this.editor.selection().anchor();
            this.move_vertical(true, true, cx);
            this.extend_to(Some(anchor), cx);
        });
        let on_down = cx.listener(|this, _: &MoveDown, _, cx| {
            this.caret_down(cx);
        });
        let on_select_down = cx.listener(|this, _: &SelectDown, _, cx| {
            let anchor = this.editor.selection().anchor();
            this.move_vertical(false, true, cx);
            this.extend_to(Some(anchor), cx);
        });
        let on_format_bold = cx.listener(|this, _: &FormatBold, window, cx| {
            this.execute_command(EditorCommand::ToggleBold, window, cx)
        });
        let on_format_italic = cx.listener(|this, _: &FormatItalic, window, cx| {
            this.execute_command(EditorCommand::ToggleItalic, window, cx)
        });
        let on_format_code = cx.listener(|this, _: &FormatCode, window, cx| {
            this.execute_command(EditorCommand::ToggleInlineCode, window, cx)
        });
        let on_format_strike = cx.listener(|this, _: &FormatStrike, window, cx| {
            this.execute_command(EditorCommand::ToggleStrikethrough, window, cx)
        });
        let on_indent = cx.listener(|this, _: &IndentListItem, _, cx| {
            if this.composing() {
                return;
            }
            if let Ok(true) = this.editor.indent_list(true) {
                this.apply(Ok(()), cx);
            } else {
                this.insert("  ", cx);
            }
        });
        let on_outdent = cx.listener(|this, _: &OutdentListItem, _, cx| {
            if this.composing() {
                return;
            }
            if let Ok(true) = this.editor.outdent_current() {
                this.apply(Ok(()), cx);
            }
        });
        let on_indent_general = cx.listener(|this, _: &Indent, _, cx| {
            if this.composing() {
                return;
            }
            // Source mode edits text literally. Cell navigation and line
            // indentation are rendered-view semantics, so a collapsed caret here
            // inserts one real tab and a selection keeps the line-indent rule
            // (TABLE-SOURCE-01).
            if this.source_mode() {
                if this.editor.selection().is_collapsed() {
                    this.insert("\t", cx);
                } else if let Ok(true) = this.editor.indent_selection(true) {
                    this.apply(Ok(()), cx);
                }
                return;
            }
            if this.editor.navigate_table(false).is_some() {
                this.navigate_table(false, cx);
                return;
            }
            if let Ok(true) = this.editor.indent_selection(true) {
                this.apply(Ok(()), cx);
            } else {
                this.insert("  ", cx);
            }
        });
        let on_outdent_general = cx.listener(|this, _: &Outdent, _, cx| {
            if this.composing() {
                return;
            }
            if this.source_mode() {
                if let Ok(true) = this.editor.indent_selection(false) {
                    this.apply(Ok(()), cx);
                }
                return;
            }
            if this.editor.navigate_table(true).is_some() {
                this.navigate_table(true, cx);
                return;
            }
            if let Ok(true) = this.editor.indent_selection(false) {
                this.apply(Ok(()), cx);
            } else if let Ok(true) = this.editor.outdent_current() {
                this.apply(Ok(()), cx);
            }
        });
        let on_soft_break = cx.listener(|this, _: &InsertPlainNewline, _, cx| {
            if this.composing() {
                return;
            }
            let result = if this.source_mode() {
                this.editor.insert_source_newline()
            } else {
                this.editor.insert_soft_break()
            };
            this.visual_affinity = CaretAffinity::Downstream;
            this.apply(result, cx);
        });
        let on_heading_0 = cx.listener(|this, _: &Heading0, window, cx| {
            this.execute_command(EditorCommand::Heading(0), window, cx);
        });
        let on_heading_1 = cx.listener(|this, _: &Heading1, window, cx| {
            this.execute_command(EditorCommand::Heading(1), window, cx);
        });
        let on_heading_2 = cx.listener(|this, _: &Heading2, window, cx| {
            this.execute_command(EditorCommand::Heading(2), window, cx);
        });
        let on_heading_3 = cx.listener(|this, _: &Heading3, window, cx| {
            this.execute_command(EditorCommand::Heading(3), window, cx);
        });
        let on_heading_4 = cx.listener(|this, _: &Heading4, window, cx| {
            this.execute_command(EditorCommand::Heading(4), window, cx);
        });
        let on_heading_5 = cx.listener(|this, _: &Heading5, window, cx| {
            this.execute_command(EditorCommand::Heading(5), window, cx);
        });
        let on_heading_6 = cx.listener(|this, _: &Heading6, window, cx| {
            this.execute_command(EditorCommand::Heading(6), window, cx);
        });
        let on_toggle_quote = cx.listener(|this, _: &ToggleQuote, window, cx| {
            this.execute_command(EditorCommand::ToggleQuote, window, cx);
        });
        let on_toggle_bullet = cx.listener(|this, _: &ToggleBulletList, window, cx| {
            this.execute_command(EditorCommand::ToggleBulletList, window, cx);
        });
        let on_toggle_ordered = cx.listener(|this, _: &ToggleOrderedList, window, cx| {
            this.execute_command(EditorCommand::ToggleOrderedList, window, cx);
        });
        let on_toggle_task = cx.listener(|this, _: &ToggleTaskList, window, cx| {
            this.execute_command(EditorCommand::ToggleTaskList, window, cx);
        });
        let on_close_find = cx.listener(|this, _: &CloseFind, window, cx| {
            if this.find.open {
                this.close_find(window, cx);
            }
        });
        let on_toggle_source_mode = cx.listener(|this, _: &ToggleSourceMode, _, cx| {
            this.toggle_source_mode(cx);
        });
        let on_word_left = cx.listener(|this, _: &MoveWordLeft, _, cx| {
            this.do_move_word(false, false, cx);
        });
        let on_select_word_left = cx.listener(|this, _: &SelectWordLeft, _, cx| {
            this.do_move_word(false, true, cx);
        });
        let on_word_right = cx.listener(|this, _: &MoveWordRight, _, cx| {
            this.do_move_word(true, false, cx);
        });
        let on_select_word_right = cx.listener(|this, _: &SelectWordRight, _, cx| {
            this.do_move_word(true, true, cx);
        });
        let on_delete_word_backward = cx.listener(|this, _: &DeleteWordBackward, _, cx| {
            this.delete_word_backward(cx);
        });
        let on_delete_word_forward = cx.listener(|this, _: &DeleteWordForward, _, cx| {
            if this.composing() {
                return;
            }
            let result = this.editor.delete_word_forward();
            this.apply(result, cx);
        });
        let on_delete_line_start = cx.listener(|this, _: &DeleteToLineStart, _, cx| {
            this.delete_to_line_start(cx);
        });
        let on_select_all = cx.listener(|this, _: &SelectAll, _, cx| this.select_all(cx));
        let on_newline = cx.listener(|this, _: &InsertNewline, _, cx| {
            if this.composing() {
                return;
            }
            let result = if this.source_mode() {
                this.editor.insert_source_newline()
            } else {
                this.editor.insert_newline()
            };
            this.visual_affinity = CaretAffinity::Downstream;
            this.apply(result, cx);
        });
        let on_backspace = cx.listener(|this, _: &DeleteBackward, _, cx| this.delete_backward(cx));
        let on_delete = cx.listener(|this, _: &DeleteForward, _, cx| {
            if this.composing() {
                return;
            }
            let result = this.editor.delete_forward();
            this.apply(result, cx);
        });
        let on_undo = cx.listener(|this, _: &Undo, _, cx| this.undo(cx));
        let on_redo = cx.listener(|this, _: &Redo, _, cx| this.redo(cx));
        let on_copy = cx.listener(|this, _: &Copy, _, cx| this.copy(cx));
        let on_cut = cx.listener(|this, _: &Cut, _, cx| this.cut(cx));
        let on_paste = cx.listener(|this, _: &Paste, _, cx| this.paste(cx));
        let on_line_start =
            cx.listener(|this, _: &MoveToLineStart, _, cx| this.move_to(true, false, false, cx));
        let on_select_line_start =
            cx.listener(|this, _: &SelectToLineStart, _, cx| this.move_to(true, false, true, cx));
        let on_line_end =
            cx.listener(|this, _: &MoveToLineEnd, _, cx| this.move_to(true, true, false, cx));
        let on_select_line_end =
            cx.listener(|this, _: &SelectToLineEnd, _, cx| this.move_to(true, true, true, cx));
        let on_doc_start = cx
            .listener(|this, _: &MoveToDocumentStart, _, cx| this.move_to(false, false, false, cx));
        let on_select_doc_start = cx.listener(|this, _: &SelectToDocumentStart, _, cx| {
            this.move_to(false, false, true, cx)
        });
        let on_doc_end =
            cx.listener(|this, _: &MoveToDocumentEnd, _, cx| this.move_to(false, true, false, cx));
        let on_select_doc_end =
            cx.listener(|this, _: &SelectToDocumentEnd, _, cx| this.move_to(false, true, true, cx));

        let context = self
            .typography
            .render_context(cx, self.document_directory.clone());
        // Pass the selection through so the selected text is visibly highlighted:
        // without it, cmd-a and shift-arrow change state the user cannot see.
        let selection = self.editor.display_selection();
        let highlight = if selection.is_empty() {
            self.editor.marked_range()
        } else {
            Some(selection)
        };
        let native_should_reveal = self.drag_anchor.is_none() && !self.composing();
        let element = {
            let layout = &mut self.native_layout;
            let config = crate::native_layout::NativeLayoutConfig {
                body_font_size: self.typography.body_font_size,
                source_mode: self.source_mode,
                ..Default::default()
            };
            // While selecting or composing, keep the laid-out insertion anchor.
            if native_should_reveal {
                self.reveal_caret = self
                    .editor
                    .selection()
                    .is_collapsed()
                    .then_some(self.editor.selection().head());
            }
            self.document
                .prepare_projection(self.reveal_caret.map(|offset| offset..offset));
            let active_reveal = self.document.active_reveal();
            crate::native_layout::render_document(
                layout,
                crate::native_layout::NativeDocumentInput {
                    blocks: self.document.blocks(),
                    block_ranges: self.document.block_ranges(),
                    source: self.document.source(),
                    revision: self.document_revision.unwrap_or_default(),
                    reveal: active_reveal,
                },
                context,
                config,
            )
        };

        // Both washes come from the active theme: a selection or a search match
        // painted in fixed colours reads as a bug in the other appearance.
        let theme = gpui_kit::component::theme::Theme::global(cx);
        let mut decorations = inkpoint_editor_typeset::Decorations::default();
        if self.find.open {
            let (quiet, loud) = find_match_colors(theme.is_dark());
            decorations = self.document.find_decorations(
                &self.find.matches,
                self.find.current.as_ref(),
                quiet,
                loud,
            );
        }
        // The selection is extended last so it paints over a match under it.
        for (key, ranges) in self
            .document
            .selection_decorations(highlight, theme.selection)
        {
            decorations.entry(key).or_default().extend(ranges);
        }
        // The document scrolls: without this a document taller than the window
        // has no way to reach its lower half.
        let scrollable = div()
            .id("typeset-scroll")
            .size_full()
            .cursor_text()
            .text_size(px(self.typography.body_font_size))
            .when(!self.typography.prose_font_family.is_empty(), |div| {
                div.font_family(SharedString::from(
                    self.typography.prose_font_family.clone(),
                ))
            })
            .child(element);
        // The action handlers live on this wrapper: `InputSurface` is a plain
        // element and only registers input, it does not dispatch actions.
        let surface = div()
            .id("typeset-view")
            .cursor_text()
            .track_focus(&self.focus)
            .key_context(self.key_context())
            .w_full()
            .flex_1()
            .min_h_0()
            .on_action(on_table_next)
            .on_action(on_table_previous)
            .on_action(on_indent)
            .on_action(on_outdent)
            .on_action(on_indent_general)
            .on_action(on_outdent_general)
            .on_action(on_soft_break)
            .on_action(on_heading_0)
            .on_action(on_heading_1)
            .on_action(on_heading_2)
            .on_action(on_heading_3)
            .on_action(on_heading_4)
            .on_action(on_heading_5)
            .on_action(on_heading_6)
            .on_action(on_toggle_quote)
            .on_action(on_toggle_bullet)
            .on_action(on_toggle_ordered)
            .on_action(on_toggle_task)
            .on_action(on_close_find)
            .on_action(on_toggle_source_mode)
            .on_action(on_find)
            .on_action(on_format_bold)
            .on_action(on_format_italic)
            .on_action(on_format_code)
            .on_action(on_format_strike)
            .on_action(on_left)
            .on_action(on_select_left)
            .on_action(on_right)
            .on_action(on_select_right)
            .on_action(on_up)
            .on_action(on_select_up)
            .on_action(on_down)
            .on_action(on_select_down)
            .on_action(on_word_left)
            .on_action(on_select_word_left)
            .on_action(on_word_right)
            .on_action(on_select_word_right)
            .on_action(on_delete_word_backward)
            .on_action(on_delete_word_forward)
            .on_action(on_delete_line_start)
            .on_action(on_select_all)
            .on_action(on_newline)
            .on_action(on_backspace)
            .on_action(on_delete)
            .on_action(on_undo)
            .on_action(on_redo)
            .on_action(on_copy)
            .on_action(on_cut)
            .on_action(on_paste)
            .on_action(on_line_start)
            .on_action(on_select_line_start)
            .on_action(on_line_end)
            .on_action(on_select_line_end)
            .on_action(on_doc_start)
            .on_action(on_select_doc_start)
            .on_action(on_doc_end)
            .on_action(on_select_doc_end)
            .on_mouse_down(
                gpui_kit::MouseButton::Left,
                cx.listener(|this, event: &gpui_kit::MouseDownEvent, window, cx| {
                    this.handle_mouse_down(event, window, cx);
                }),
            )
            .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                // Leaving the editor has no mouse-move event of its own, so the
                // handles are hidden here rather than waiting for a move that
                // never arrives.
                if !hovered {
                    this.clear_pointer(cx);
                }
            }))
            .on_mouse_move(
                cx.listener(|this, event: &gpui_kit::MouseMoveEvent, _, cx| {
                    // Hover is tracked on every move: it decides whether the
                    // table handles are showing.
                    this.track_pointer(event.position, cx);
                    this.track_table_drag(event.position, cx);
                    // Only while a button is held: a bare hover must not move the
                    // caret.
                    if event.pressed_button != Some(gpui_kit::MouseButton::Left) {
                        return;
                    }
                    this.auto_scroll_native_drag(event.position);
                    this.extend_drag_to(event.position, cx);
                }),
            )
            .on_mouse_up(
                gpui_kit::MouseButton::Left,
                cx.listener(|this, event: &gpui_kit::MouseUpEvent, _, cx| {
                    this.finish_table_drag(event.position, cx);
                    this.reset_drag();
                    cx.notify();
                }),
            )
            .on_mouse_up_out(
                gpui_kit::MouseButton::Left,
                cx.listener(|this, _: &gpui_kit::MouseUpEvent, _, cx| {
                    // Always: a table handle drag has to end here too, or a release
                    // outside the window would leave it armed for the next press.
                    if this.drag_anchor.is_some() || this.table_drag.is_some() {
                        this.reset_drag();
                        cx.notify();
                    }
                }),
            )
            .child(scrollable)
            .into_any_element();
        let input_surface = InputSurface {
            view: cx.entity(),
            focus: self.focus.clone(),
            child: surface,
            caret_color: theme.foreground,
            decorations,
        };
        div()
            .size_full()
            .flex()
            .flex_col()
            .when(self.find.open, |div| div.child(self.find_bar(cx)))
            .child(input_surface)
    }
}

/// The two washes a search match gets: every match, and the one in front.
///
/// Amber rather than the accent colour: the accent is what links and buttons use,
/// and a match has to read as "found", not as "clickable". Both are translucent,
/// so the text under them keeps its contrast in either appearance.
pub(super) fn find_match_colors(dark: bool) -> (gpui_kit::Hsla, gpui_kit::Hsla) {
    if dark {
        (
            gpui_kit::rgba(0xfbbf_2440_u32).into(),
            gpui_kit::rgba(0xfbbf_2499_u32).into(),
        )
    } else {
        (
            gpui_kit::rgba(0xf59e_0b33_u32).into(),
            gpui_kit::rgba(0xf59e_0b8c_u32).into(),
        )
    }
}
