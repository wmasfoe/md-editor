//! The strip that says what letting go of a dragged file would do.
//!
//! While files are held over the window there is otherwise no sign that the window
//! accepts them: the cursor changes, and that is all. The banner names the file and
//! the action, so the user can let go — or move on — without guessing.

use gpui_kit::{AnyElement, IntoElement, ParentElement, Styled, div, prelude::*, px};

use crate::appearance::Palette;
use crate::workspace::Workspace;

/// Draws the banner, or nothing while no drag is in flight.
pub(super) fn banner(workspace: &Workspace, palette: Palette) -> Option<AnyElement> {
    let hint = workspace.drop_hint()?;
    // A refusal is drawn in the muted colours: it is information, not an error,
    // and colouring it like one would make a harmless drag feel like a mistake.
    let (background, border, text) = if hint.accepts {
        (palette.active, palette.border, palette.text)
    } else {
        (palette.surface, palette.border, palette.muted)
    };
    Some(
        div()
            .id("drop-banner")
            .flex()
            .items_center()
            .gap_2()
            .px_4()
            .py_2()
            .border_b_1()
            .border_color(border)
            .bg(background)
            .text_size(px(12.))
            .text_color(text)
            .child(hint.label.clone())
            .into_any_element(),
    )
}
