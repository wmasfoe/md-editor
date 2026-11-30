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

/// Draws frames until no typeset is in flight.
///
/// Opening a document typesets it on a worker, so the styled tree arrives a frame
/// or two after the view exists. A test that read the tree immediately would be
/// reading the literal source the constructor draws.
pub(crate) fn settle(vcx: &mut VisualTestContext, view: &Entity<TypesetView>) {
    for _ in 0..64 {
        draw(vcx);
        // A typeset that has not started yet also has nothing pending: the mode
        // switch arms it inside the keystroke, but a test that calls into the view
        // directly may arm it on the next frame. Two clean frames therefore count as
        // settled, one does not.
        if view.read_with(&*vcx, |view, _| view.typeset_pending()) {
            continue;
        }
        draw(vcx);
        if !view.read_with(&*vcx, |view, _| view.typeset_pending()) {
            return;
        }
    }
    panic!("the typeset never finished");
}

pub(super) fn open_focused<'a>(
    cx: &'a mut TestAppContext,
    source: &str,
) -> (Entity<TypesetView>, &'a mut VisualTestContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, source));
    vcx.update(|window, cx| {
        view.update(cx, |view, cx| {
            // The app typesets the document after installing it; a test that skipped
            // this would be reading the literal source the constructor draws.
            view.typeset_now(cx);
            view.focus(window, cx);
        })
    });
    settle(vcx, &view);
    (view, vcx)
}
