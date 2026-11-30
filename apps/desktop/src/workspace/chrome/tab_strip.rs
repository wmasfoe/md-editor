//! The strip of open documents under the title bar.
//!
//! One button per tab, the active one filled in, a dot while the buffer differs
//! from disk. It draws nothing when a single document is open: a one-tab strip is
//! furniture that would push the document down for no information.

use gpui_kit::{
    AnyElement, Context, IntoElement, ParentElement, SharedString, Styled, div, prelude::*, px,
};

use crate::appearance::Palette;
use crate::workspace::Workspace;

/// Draws the strip, or nothing when there is only one document.
pub(super) fn tab_strip(
    workspace: &Workspace,
    palette: Palette,
    cx: &mut Context<Workspace>,
) -> Option<AnyElement> {
    if workspace.tab_count() < 2 {
        return None;
    }
    let active = workspace.active_tab();
    let tabs: Vec<AnyElement> = workspace
        .open_tabs()
        .iter()
        .enumerate()
        .map(|(index, tab)| {
            let label: SharedString = tab
                .document
                .path
                .as_ref()
                .and_then(|path| path.file_stem())
                .map(|stem| stem.to_string_lossy().into_owned())
                .unwrap_or_else(|| "Untitled".to_owned())
                .into();
            let dirty = tab.is_dirty(cx);
            div()
                .id(("tab", index))
                .flex()
                .items_center()
                .gap_1()
                .px_3()
                .py_1()
                .rounded_md()
                .when(index == active, |tab| tab.bg(palette.active))
                // The inactive tabs answer the pointer, so the strip reads as
                // clickable rather than as a row of labels.
                .when(index != active, |tab| {
                    tab.hover(|tab| tab.bg(palette.hover))
                })
                .text_size(px(12.))
                .text_color(palette.text)
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.activate_tab(index, window, cx);
                }))
                .child(label)
                // The dot keeps its slot whether or not it is there: reserving the
                // space means saving a document does not shift every label in the
                // strip sideways under the pointer.
                .child(
                    div()
                        .w(px(10.))
                        .flex()
                        .justify_center()
                        .text_color(palette.muted)
                        .when(dirty, |slot| slot.child("\u{2022}"))
                        .into_any_element(),
                )
                .into_any_element()
        })
        .collect();

    Some(
        div()
            .flex()
            .items_center()
            .gap_1()
            .px_2()
            .py_1()
            .border_b_1()
            .border_color(palette.border)
            .bg(palette.sidebar)
            .children(tabs)
            .into_any_element(),
    )
}
