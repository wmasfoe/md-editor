//! Registers the view as the window's text input target.

use std::ops::Range;

use gpui_kit::{
    AnyElement, App, Bounds, Element, ElementId, ElementInputHandler, Entity, FocusHandle,
    GlobalElementId, InspectorElementId, IntoElement, LayoutId, Pixels, Point, Window, px, size,
};
use inkpoint_editor_typeset::LeafIndex;

use super::TypesetView;

/// Registers the view as the window's text input target.
///
/// GPUI only routes typed text and IME calls to a view that installs an input
/// handler during paint. Without this the view implements `EntityInputHandler`
/// but never receives a character: `key_char` events are dropped because the
/// window has no handler to hand them to.
pub(super) struct InputSurface {
    pub(super) view: Entity<TypesetView>,
    pub(super) focus: FocusHandle,
    pub(super) child: AnyElement,
    /// The colour to draw it in.
    pub(super) caret_color: gpui_kit::Hsla,
    /// Selection decorations to paint behind the text.
    pub(super) decorations: std::collections::HashMap<u64, Vec<(Range<usize>, gpui_kit::Hsla)>>,
}

impl IntoElement for InputSurface {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

impl Element for InputSurface {
    type RequestLayoutState = ();
    type PrepaintState = Bounds<Pixels>;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        (self.child.request_layout(window, cx), ())
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::PrepaintState {
        // Geometry is only reported while the tree is prepainted, so the scope
        // has to wrap this call. Opening it during `render` — where the element is
        // merely constructed — always yields an empty map, which silently disables
        // click-to-caret, arrow navigation, the painted caret and IME bounds while
        // leaving typing intact.
        let (_, leaves) = gpui_kit::base::text::editor_host::collect_leaf_geometry(
            std::mem::take(&mut self.decorations),
            || self.child.prepaint(window, cx),
        );
        self.view.update(cx, |view, _cx| {
            view.geometry = LeafIndex::new(leaves);
            // Handles are placed from this frame's rectangles, so they are
            // rebuilt here rather than in `render`: `render` runs before the
            // frame's geometry exists and would place them from stale bounds.
            //
            // The guard is not an optimisation detail: a document with no table
            // has no handles, and building the rectangle list for it walks every
            // leaf on every frame. On a 1,000-block document that cost 11 ms of
            // a 29 ms budget for nothing.
            if view.table_slots.is_empty() {
                // No tables: drop any groups left from the previous frame, or a
                // table the user just deleted would keep its handles.
                view.table_handles.clear();
            } else {
                let leaf_rects: Vec<(Range<usize>, Bounds<Pixels>)> = view
                    .document
                    .leaf_spans()
                    .iter()
                    .filter_map(|leaf| {
                        Some((leaf.span()?, view.geometry.get(leaf.key())?.bounds()))
                    })
                    .collect();
                let slots = std::mem::take(&mut view.table_slots);
                view.table_handles.rebuild(&slots, &leaf_rects);
                view.table_slots = slots;
            }
            if view.native_layout.resolve_pending_reveal() {
                _cx.notify();
            }
            if let Some(pending) = view.pending_vertical.take() {
                if let Some(neighbour) = view.geometry.get(pending.key) {
                    let bounds = neighbour.bounds();
                    let target_y = if pending.up {
                        bounds.origin.y + (bounds.size.height - px(2.0)).max(px(0.0))
                    } else {
                        bounds.origin.y + px(2.0)
                    };
                    let target = neighbour.caret_for_position(Point {
                        x: pending.goal_x,
                        y: target_y,
                    });
                    let source_offset = view
                        .document
                        .source_offset(pending.key, target.index.min(neighbour.len()))
                        .unwrap_or_else(|| {
                            view.document
                                .span_of(pending.key)
                                .map_or(0, |span| span.start)
                        });
                    view.visual_affinity = target.affinity;
                    if let Some(anchor) = pending.anchor {
                        view.editor.set_selection(anchor, source_offset);
                    } else {
                        view.editor.set_caret(source_offset);
                    }
                    view.scroll_offset_into_view(source_offset);
                    _cx.notify();
                } else {
                    view.pending_vertical = Some(pending);
                }
            }
            let offset = view.display_caret();
            view.caret_leaf = view
                .document
                .leaf_at(offset)
                .filter(|key| view.geometry.get(*key).is_some());
        });
        bounds
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        _: &mut Self::RequestLayoutState,
        _: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        self.child.paint(window, cx);
        // The caret is computed here, not in `render`: `render` runs before this
        // frame's geometry exists, so a rectangle taken there would draw last
        // frame's caret one frame behind the text.
        let caret = self.view.read(cx).caret_bounds();
        if let Some(caret) = caret {
            window.paint_quad(gpui_kit::fill(caret, self.caret_color));
        }
        // A row or column being dragged is washed where it would land, under the
        // handles so the gutter controls stay readable on top of it.
        if let Some(band) = self.view.read(cx).drop_band() {
            window.paint_quad(gpui_kit::fill(band.bounds, drop_band_color(cx)));
        }
        // Table handles float in the gutters beside a table, so they are painted
        // after the text: a control that the text can cover is a control the
        // user cannot click.
        let theme = gpui_kit::component::theme::Theme::global(cx);
        let handles = self.view.read(cx).table_handles.visible_handles();
        for (bounds, hovered) in handles {
            let (background, mark) = if hovered {
                (theme.colors.primary, theme.colors.primary_foreground)
            } else {
                (theme.colors.muted, theme.colors.muted_foreground)
            };
            window.paint_quad(gpui_kit::fill(bounds, background));
            // The plus mark is two bars rather than a glyph: a glyph would need
            // a shaped run inside `paint`, and the affordance reads the same.
            let bar = px(1.5);
            let inset = px(4.0);
            let vertical = Bounds {
                origin: Point {
                    x: bounds.origin.x + (bounds.size.width - bar) / 2.,
                    y: bounds.origin.y + inset,
                },
                size: size(bar, bounds.size.height - inset * 2.),
            };
            let horizontal = Bounds {
                origin: Point {
                    x: bounds.origin.x + inset,
                    y: bounds.origin.y + (bounds.size.height - bar) / 2.,
                },
                size: size(bounds.size.width - inset * 2., bar),
            };
            window.paint_quad(gpui_kit::fill(vertical, mark));
            window.paint_quad(gpui_kit::fill(horizontal, mark));
        }
        // This is the line that makes typing work: it tells the window which
        // entity answers the platform's text and IME calls.
        window.handle_input(
            &self.focus,
            ElementInputHandler::new(bounds, self.view.clone()),
            cx,
        );
    }
}

/// The wash behind a row or column that is being dragged.
///
/// The accent colour at low alpha: strong enough to read as "this is where it
/// goes", faint enough that the text inside the band stays legible — the band is
/// often over the row's own words.
fn drop_band_color(cx: &gpui_kit::App) -> gpui_kit::Hsla {
    let theme = gpui_kit::component::theme::Theme::global(cx);
    theme.colors.primary.alpha(0.14)
}
