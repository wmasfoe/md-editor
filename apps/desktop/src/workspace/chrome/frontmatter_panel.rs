//! The panel that edits a document's YAML frontmatter.
//!
//! Frontmatter is metadata, not prose: editing it in the document works, but the
//! fields deserve a place of their own where the fences are not in the way and a
//! stray keystroke cannot swallow one. The panel owns the text box; the workspace
//! owns the edit.

use gpui_kit::base::input::{Textarea, TextareaState};
use gpui_kit::{
    AnyElement, Context, Entity, FontWeight, IntoElement, ParentElement, Styled, Window, div,
    prelude::*, px,
};

use crate::appearance::Palette;
use crate::workspace::Workspace;

/// An open frontmatter editor.
pub(crate) struct FrontmatterPanel {
    pub(crate) state: Entity<TextareaState>,
}

impl FrontmatterPanel {
    /// Opens the panel on `yaml`, which is the block at `range`.
    pub(crate) fn new(yaml: &str, window: &mut Window, cx: &mut Context<Workspace>) -> Self {
        let state = cx.new(|cx| TextareaState::new(window, cx));
        state.update(cx, |state, cx| state.set_value(yaml.to_owned(), window, cx));
        Self { state }
    }
}

/// Draws the panel while one is open.
pub(crate) fn overlay(
    workspace: &Workspace,
    palette: Palette,
    cx: &mut Context<Workspace>,
) -> Option<AnyElement> {
    let panel = workspace.frontmatter_panel()?;

    Some(
        div()
            .absolute()
            .inset_0()
            .flex()
            .items_start()
            .justify_center()
            .pt(px(96.))
            .bg(gpui_kit::black().opacity(0.2))
            .child(
                div()
                    .w(px(520.))
                    .p_4()
                    .rounded_lg()
                    .bg(palette.surface)
                    .border_1()
                    .border_color(palette.border)
                    .flex()
                    .flex_col()
                    .gap_3()
                    .child(
                        div()
                            .text_size(px(15.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(palette.text)
                            .child("Frontmatter"),
                    )
                    .child(
                        div()
                            .h(px(220.))
                            .rounded_md()
                            .border_1()
                            .border_color(palette.border)
                            .child(Textarea::new(&panel.state)),
                    )
                    .child(div().text_size(px(11.)).text_color(palette.muted).child(
                        "The fences stay in the document; only the YAML between them changes.",
                    ))
                    .child(
                        div()
                            .flex()
                            .justify_end()
                            .gap_2()
                            .child(
                                gpui_kit::component::button::Button::new("frontmatter-cancel")
                                    .label("Cancel")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.cancel_frontmatter_panel(cx)
                                    })),
                            )
                            .child(
                                gpui_kit::component::button::Button::new("frontmatter-save")
                                    .label("Save")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.commit_frontmatter_panel(cx)
                                    })),
                            ),
                    ),
            )
            .into_any_element(),
    )
}
