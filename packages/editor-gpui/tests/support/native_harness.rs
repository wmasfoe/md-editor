//! Opening a focused editor view and drawing a frame.
//!
//! Every native interaction test needs the same two things: a view that has been
//! focused and painted twice, because the input handler is registered during
//! paint, and a way to draw again after simulating input.

use super::*;
use gpui_kit::{TestAppContext, VisualTestContext};

pub(super) fn draw(vcx: &mut VisualTestContext) {
    vcx.update(|window, cx| window.draw(cx).clear(cx));
    vcx.run_until_parked();
}

pub(super) fn open_focused<'a>(
    cx: &'a mut TestAppContext,
    source: &str,
) -> (Entity<TypesetView>, &'a mut VisualTestContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, source));
    vcx.update(|window, cx| view.update(cx, |view, cx| view.focus(window, cx)));
    draw(vcx);
    draw(vcx);
    (view, vcx)
}
