//! Diagram decoration against the typeset projection.
//!
//! The decorator lives in this crate because rasterizing a diagram is rendering
//! work. These tests check the seam instead of the picture: a decorated block
//! must keep the source range the caret resolves against, and a decorator that
//! changes the block count must not corrupt the projection.

use std::sync::Arc;

use inkpoint_editor_gpui::DiagramRenderer;
use inkpoint_editor_typeset::TypesetDocument;

#[test]
fn a_rendered_diagram_keeps_its_source_span() {
    let source = "before\n\n```mermaid\nflowchart LR\nA-->B\n```\n\nafter\n";
    let plain = TypesetDocument::parse(source).expect("markdown parses");
    let renderer = DiagramRenderer::new(Arc::new(()));
    let drawn = TypesetDocument::parse_with(source, Some(&renderer)).expect("markdown parses");

    let fence_span = plain
        .leaf_spans()
        .get(1)
        .and_then(|leaf| leaf.span())
        .expect("the fence has a range");
    let kept = drawn
        .leaf_spans()
        .get(1)
        .and_then(|leaf| leaf.span())
        .expect("the rendered block keeps the fence's range");
    assert_eq!(kept, fence_span, "rendering must not lose the source range");
}

#[test]
fn an_offset_inside_a_diagram_resolves_to_its_block() {
    let source = "before\n\n```mermaid\nflowchart LR\nA-->B\n```\n\nafter\n";
    let renderer = DiagramRenderer::new(Arc::new(()));
    let document = TypesetDocument::parse_with(source, Some(&renderer)).expect("parses");
    let inside = source.find("flowchart").expect("the fence body");
    let key = document.leaf_at(inside).expect("a leaf");
    assert_eq!(
        Some(key),
        document.leaf_key(1),
        "the caret inside the fence belongs to the diagram block"
    );
}
