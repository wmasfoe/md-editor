//! The list of matches across files, and the way back into one.
//!
//! A count in the status line answers "is it there"; the list is what lets a
//! reader act on it. Rows carry the file and the line, so a click lands on the
//! match rather than at the top of the document.

use gpui_kit::{AnyElement, Context, IntoElement, ParentElement, Styled, div, prelude::*, px};

use crate::appearance::Palette;
use crate::workspace::Workspace;

/// Draws the results, or nothing while there are none.
pub(super) fn overlay(
    workspace: &Workspace,
    palette: Palette,
    cx: &mut Context<Workspace>,
) -> Option<AnyElement> {
    if workspace.search_results().is_empty() {
        return None;
    }
    let hits: Vec<AnyElement> = workspace
        .search_results()
        .iter()
        .take(40)
        .enumerate()
        .map(|(index, hit)| {
            let file = hit
                .path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            let ignored = format!("{file}:{}", hit.line);
            let preview = hit.preview.clone();
            let path = hit.path.clone();
            let line = hit.line;
            div()
                .id(("hit", index))
                .flex()
                .items_baseline()
                .gap_3()
                .px_3()
                .py_1()
                .rounded_md()
                .cursor_pointer()
                .hover(|row| row.bg(palette.hover))
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.open_hit(path.clone(), line, window, cx);
                }))
                .child(
                    div()
                        .flex_shrink_0()
                        .text_size(px(11.))
                        .text_color(palette.muted)
                        .child(ignored),
                )
                .child(
                    div()
                        .truncate()
                        .text_size(px(13.))
                        .text_color(palette.text)
                        .child(preview),
                )
                .into_any_element()
        })
        .collect();

    let count = workspace.search_results().len();
    let files = workspace.search_file_count();

    Some(
        div()
            .absolute()
            .inset_0()
            .flex()
            .items_start()
            .justify_center()
            .pt(px(96.))
            .bg(gpui_kit::black().opacity(0.18))
            .child(
                div()
                    .w(px(560.))
                    .max_h(px(440.))
                    .p_3()
                    .rounded_lg()
                    .bg(palette.surface)
                    .border_1()
                    .border_color(palette.border)
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .px_3()
                            .pb_2()
                            .text_size(px(12.))
                            .text_color(palette.muted)
                            .child(format!("{count} matches in {files} files")),
                    )
                    .children(hits),
            )
            .into_any_element(),
    )
}
