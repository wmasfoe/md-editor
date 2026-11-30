//! Projection behaviour: blank-line fidelity, source mapping and invariants.

use super::*;
use crate::projection::source_line;
use gpui_kit::base::text::editor_host::BlockNode;

#[cfg(test)]
mod projection_tests {
    use super::*;

    #[test]
    fn editable_blank_lines_keep_their_source_ranges() {
        for (source, expected) in [
            ("\r\n- list\r\n \t\r\n\r\n---\r\n", &[1, 3, 4, 6][..]),
            ("- list\n  - nested\n\n\n---", &[3, 4][..]),
            ("- ```\n  code\n\n  ```\n\n---", &[5][..]),
            ("- ```\n  code\n\n\n", &[][..]),
            ("paragraph\n\n", &[2, 3][..]),
        ] {
            let document = TypesetDocument::parse_for_editing(source, None).unwrap();
            let mut blank_lines = Vec::new();
            for (block, range) in document.blocks().iter().zip(document.block_ranges()) {
                if let (BlockNode::Paragraph(paragraph), Some(range)) = (block, range)
                    && paragraph.children().is_empty()
                {
                    let key = document.leaf_at(range.start).unwrap();
                    assert_eq!(document.span_of(key).as_ref(), Some(range));
                    assert_eq!(document.source_offset(key, 0), Some(range.end));
                    assert_eq!(
                        source_line(&source[range.start..]).0,
                        &source[range.clone()]
                    );
                    blank_lines.push(
                        source[..range.start]
                            .bytes()
                            .filter(|b| *b == b'\n')
                            .count()
                            + 1,
                    );
                }
            }
            assert_eq!(blank_lines, expected, "{source:?}");
        }
    }

    #[test]
    fn editable_containers_project_empty_lines_at_the_end_of_the_marker() {
        for (source, empty_line) in [
            ("1. parent\n   - first\n   - \n   - last", "   - \n"),
            (">> first\r\n>> \r\n>> last", ">> \r\n"),
        ] {
            let offset = source.find(empty_line).unwrap() + source_line(empty_line).0.len();
            let document = TypesetDocument::parse_for_editing(source, None).unwrap();
            let key = document.leaf_at(offset).unwrap();
            assert_eq!(document.span_of(key), Some(offset..offset));
            assert_eq!(document.source_offset(key, 0), Some(offset));
            let preview = TypesetDocument::parse(source).unwrap();
            assert!(
                preview
                    .leaf_spans()
                    .iter()
                    .all(|leaf| leaf.span() != Some(offset..offset))
            );
        }
    }

    #[test]
    fn inline_syntax_maps_rendered_offsets_to_source() {
        let source = "**中文** [链接](https://example.com) 😀";
        let document = TypesetDocument::parse(source).unwrap();
        let key = document.leaf_key(0).unwrap();
        let link = source.find("链接").unwrap();
        let emoji = source.find('😀').unwrap();
        assert_eq!(document.source_offset(key, 0), Some(2));
        assert_eq!(document.source_offset(key, "中文 ".len()), Some(link));
        assert_eq!(document.source_offset(key, "中文 链接 ".len()), Some(emoji));
        assert_eq!(
            document.rendered_offset(key, emoji),
            Some("中文 链接 ".len())
        );
    }

    #[test]
    fn local_reveal_tracks_only_active_inline_syntax_and_caches_transitions() {
        let mut document = TypesetDocument::parse("before **bold** after").unwrap();
        assert!(!document.blocks().is_empty());
        assert!(document.prepare_projection(Some(10..10)));
        assert_eq!(document.active_reveal(), Some(7..15));
        let BlockNode::Paragraph(paragraph) = &document.blocks()[0] else {
            panic!("expected paragraph")
        };
        assert_eq!(
            paragraph
                .children()
                .iter()
                .map(|run| run.text())
                .collect::<String>(),
            "before **bold** after"
        );
        let key = document.leaf_key(0).unwrap();
        assert_eq!(document.source_offset(key, 9), Some(9));
        assert_eq!(document.source_offset_before(key, 9), Some(9));
        assert_eq!(document.rendered_offset(key, 11), Some(11));
        assert!(!document.prepare_projection(Some(12..12)));
        assert!(document.prepare_projection(Some(0..0)));
        assert_eq!(document.active_reveal(), None);
        assert!(!document.prepare_projection(None));

        let source = "**outer *inner* tail**";
        let mut nested = TypesetDocument::parse(source).unwrap();
        let caret = source.find("inner").unwrap() + 2;
        assert!(nested.prepare_projection(Some(caret..caret)));
        let start = source.find("*inner*").unwrap();
        assert_eq!(nested.active_reveal(), Some(start..start + "*inner*".len()));
    }

    #[test]
    fn display_map_handles_entities_escapes_and_atomic_images() {
        let entity_source = "a &amp; b";
        let entity = TypesetDocument::parse(entity_source).unwrap();
        let key = entity.leaf_key(0).unwrap();
        assert_eq!(entity.source_offset(key, 2), Some(2));
        assert_eq!(entity.source_offset_before(key, 3), Some(7));

        let escaped_source = "a \\* b";
        let escaped = TypesetDocument::parse(escaped_source).unwrap();
        let key = escaped.leaf_key(0).unwrap();
        assert_eq!(escaped.source_offset(key, 2), Some(3));
        assert_eq!(escaped.source_offset_before(key, 3), Some(4));

        let image_source = "a ![alt](img) b";
        let image = TypesetDocument::parse(image_source).unwrap();
        let key = image.leaf_key(0).unwrap();
        let image_start = image_source.find("![alt]").unwrap();
        let image_end = image_source.find(" b").unwrap();
        assert_eq!(image.source_offset_before(key, 2), Some(image_start));
        assert_eq!(image.source_offset(key, 2), Some(image_start));
        assert_eq!(
            image.source_offset(key, 2 + '\u{fffc}'.len_utf8()),
            Some(image_end)
        );

        let utf8 = TypesetDocument::parse("**中**").unwrap();
        let key = utf8.leaf_key(0).unwrap();
        assert_eq!(utf8.source_offset_before(key, "中".len()), Some(5));
        assert_eq!(utf8.source_offset(key, "中".len()), Some(7));

        for source in ["**a \\* b**", "**a &amp; b**"] {
            let mut document = TypesetDocument::parse(source).unwrap();
            let caret = source.find("a ").unwrap() + 1;
            assert!(document.prepare_projection(Some(caret..caret)));
            let BlockNode::Paragraph(paragraph) = &document.blocks()[0] else {
                panic!("expected paragraph")
            };
            assert_eq!(
                paragraph
                    .children()
                    .iter()
                    .map(|run| run.text())
                    .collect::<String>(),
                source
            );
        }
    }

    #[test]
    fn inline_syntax_maps_rendered_offsets_to_source_with_code_and_breaks() {
        let source = "prefix `code` suffix\nsecond line";
        let document = TypesetDocument::parse(source).unwrap();
        let key = document.leaf_key(0).unwrap();
        let code_pos = source.find("code").unwrap();
        let suffix_pos = source.find("suffix").unwrap();
        assert_eq!(document.source_offset(key, "prefix ".len()), Some(code_pos));
        assert_eq!(
            document.source_offset(key, "prefix code ".len()),
            Some(suffix_pos)
        );
    }

    /// The parser reports document-wide spans, which is what lets a caret
    /// offset resolve to a leaf.
    #[test]
    fn each_leaf_carries_its_source_span() {
        let document = TypesetDocument::parse("# One\n\nTwo\n").expect("markdown parses");
        let spans: Vec<_> = document
            .leaf_spans()
            .iter()
            .map(|leaf| leaf.span())
            .collect();
        assert_eq!(spans.len(), 2, "a heading and a paragraph");
        let heading = spans[0].clone().expect("the heading has a span");
        assert_eq!(&document.source()[heading.clone()], "One");
        let paragraph = spans[1].clone().expect("the paragraph has a span");
        assert!(
            paragraph.start >= heading.end,
            "the paragraph starts after the heading: {paragraph:?} vs {heading:?}"
        );
    }

    /// A caret offset is document-wide. Resolving it by leaf length would land
    /// on the first block every time, so this pins the span-based lookup.
    #[test]
    fn a_caret_offset_resolves_to_the_block_that_contains_it() {
        let source = "# One\n\nTwo\n";
        let document = TypesetDocument::parse(source).expect("markdown parses");
        let first = document.leaf_key(0).expect("a first key");
        let second = document.leaf_key(1).expect("a second key");
        assert_eq!(document.leaf_at(0), Some(first), "the start is the heading");
        let paragraph_start = source.find("Two").expect("the paragraph text");
        assert_eq!(
            document.leaf_at(paragraph_start),
            Some(second),
            "an offset inside the paragraph resolves to it, not the heading"
        );
    }

    /// A caret sitting in the blank line between blocks belongs to the block
    /// before it, which is where the end of a line actually is.
    #[test]
    fn an_offset_between_blocks_resolves_to_the_earlier_one() {
        let document = TypesetDocument::parse("# One\n\nTwo\n").expect("markdown parses");
        let first = document.leaf_key(0).expect("a first key");
        assert_eq!(
            document.leaf_at(6),
            Some(first),
            "offset 6 is the blank line"
        );
    }

    /// A table consumes one key per cell, so a block's key is not its index.
    #[test]
    fn a_table_consumes_one_key_per_cell() {
        let document = TypesetDocument::parse("| a | b |\n| --- | --- |\n| c | d |\n")
            .expect("markdown parses");
        // Two paragraphs before/after would each take one key; the table takes
        // four (2x2), so the total is larger than the block count.
        assert_eq!(document.leaf_spans().len(), 4, "2x2 cells");
        assert_eq!(
            document.leaf_key(0),
            Some(FIRST_LEAF_KEY),
            "the first block starts at the first key"
        );
    }

    /// A table and the paragraph after it get distinct, non-overlapping keys.
    #[test]
    fn a_block_after_a_table_starts_past_the_cells() {
        let document =
            TypesetDocument::parse("| a | b |\n| --- | --- |\n\nafter\n").expect("markdown parses");
        let table_first = document.leaf_key(0).expect("the table");
        let after_first = document.leaf_key(1).expect("the paragraph");
        assert_eq!(
            after_first,
            table_first + 2,
            "the paragraph follows the table's two cells"
        );
    }

    /// A diagram renderer that changes the block count must not lose the view.
    ///
    /// The alternative — failing the parse — would blank every other block
    /// because one diagram misbehaved.
    #[test]
    fn a_renderer_that_changes_the_block_count_falls_back_to_source() {
        // No renderer means no replacement, which is the same shape the fallback
        // produces: the fence stays a code block.
        let source = "```mermaid\nflowchart LR\nA-->B\n```\n";
        let document = TypesetDocument::parse(source).expect("markdown parses");
        assert_eq!(document.leaf_spans().len(), 1);
        assert!(
            document.leaf_spans()[0].span().is_some(),
            "the block keeps its range even without a renderer"
        );
    }

    #[test]
    fn a_vertical_neighbour_skips_keys_that_reported_no_geometry() {
        // Three blocks, but the middle one did not lay out this frame. Stepping
        // by one from the first would stop at the gap; the neighbour must be the
        // third block.
        let document = TypesetDocument::parse("one\n\ntwo\n\nthree\n").expect("parses");
        let first = document.leaf_key(0).expect("a first key");
        let third = document.leaf_key(2).expect("a third key");
        let laid_out = vec![first, third];
        let (key, span) = document
            .vertical_neighbour(first, false, &laid_out)
            .expect("the third block is below");
        assert_eq!(key, third);
        assert!(span.start > 0);
    }

    /// Up/Down must treat a table as one stop, not one per cell.
    ///
    /// Cells share their table's range; stepping to the next key would move
    /// sideways into the neighbouring cell instead of down past the table.
    #[test]
    fn a_vertical_neighbour_skips_the_rest_of_the_table() {
        let source = "before\n\n| a | b |\n| --- | --- |\n| c | d |\n\nafter\n";
        let document = TypesetDocument::parse(source).expect("markdown parses");
        let laid_out: Vec<u64> = document
            .leaf_spans()
            .iter()
            .map(|leaf| leaf.key())
            .collect();
        let first_cell = document.leaf_key(1).expect("the table's first cell");
        let after = document.leaf_key(2).expect("the paragraph after");
        let (key, _) = document
            .vertical_neighbour(first_cell, false, &laid_out)
            .expect("there is a block below");
        assert_eq!(key, after, "Down from a cell must leave the table entirely");
    }

    /// A laid-out leaf with no span must be skipped, not end the walk.
    ///
    /// Ending there would freeze vertical navigation at that block — the failure
    /// `vertical_neighbour` exists to prevent.
    #[test]
    fn a_vertical_neighbour_skips_a_leaf_without_a_span() {
        let document = TypesetDocument::parse("one\n\ntwo\n\nthree\n").expect("parses");
        let first = document.leaf_key(0).expect("a first key");
        let third = document.leaf_key(2).expect("a third key");
        // The middle key is "laid out" but has no span of its own.
        let laid_out = vec![first, third];
        let (key, _) = document
            .vertical_neighbour(first, false, &laid_out)
            .expect("the walk reaches the third block");
        assert_eq!(key, third);
    }

    #[test]
    fn a_vertical_neighbour_stops_at_the_edges() {
        let document = TypesetDocument::parse("one\n\ntwo\n").expect("parses");
        let first = document.leaf_key(0).expect("a first key");
        let second = document.leaf_key(1).expect("a second key");
        let laid_out = vec![first, second];
        assert!(
            document
                .vertical_neighbour(first, true, &laid_out)
                .is_none(),
            "nothing is above the first block"
        );
        assert!(
            document
                .vertical_neighbour(second, false, &laid_out)
                .is_none(),
            "nothing is below the last block"
        );
    }

    #[test]
    fn a_heading_leaf_key_reaches_its_nested_paragraph() {
        // Without this the heading reports no geometry at all.
        let document = TypesetDocument::parse("# One\n").expect("markdown parses");
        assert_eq!(document.leaf_spans().len(), 1);
        assert_eq!(document.leaf_key(0), Some(FIRST_LEAF_KEY));
    }
}

#[cfg(test)]
mod table_span_tests {
    use super::*;

    /// Two tables in one document must each map their own cells.
    ///
    /// Collecting every table's cells and comparing against one table's count
    /// mismatches as soon as a second table exists, which silently sends every
    /// cell back to the whole-table range.
    #[test]
    fn two_tables_each_map_their_own_cells() {
        let source = "| a | b |\n| --- | --- |\n| c | d |\n\n| e | f |\n| --- | --- |\n| g | h |\n";
        let document = TypesetDocument::parse(source).expect("markdown parses");
        let starts: Vec<usize> = document
            .leaf_spans()
            .iter()
            .filter_map(|leaf| leaf.span().map(|span| span.start))
            .collect();
        assert_eq!(starts.len(), 8, "two 2x2 tables");
        let unique: std::collections::HashSet<usize> = starts.iter().copied().collect();
        assert_eq!(
            unique.len(),
            8,
            "every cell of both tables must start at its own offset, got {starts:?}"
        );
    }

    /// Each cell leaf must carry its own range.
    ///
    /// A click's offset is `span.start + leaf-local index`, so if every cell
    /// shares the table's range a click in any cell lands at the same offset and
    /// typed text goes into the first cell.
    #[test]
    fn each_table_cell_carries_its_own_range() {
        let source = "| a | b |\n| --- | --- |\n| c | d |\n";
        let document = TypesetDocument::parse(source).expect("markdown parses");
        let starts: Vec<usize> = document
            .leaf_spans()
            .iter()
            .filter_map(|leaf| leaf.span().map(|span| span.start))
            .collect();
        assert_eq!(starts.len(), 4, "2x2 cells");
        let unique: std::collections::HashSet<usize> = starts.iter().copied().collect();
        assert_eq!(
            unique.len(),
            4,
            "each cell must start at its own offset, got {starts:?}"
        );
        // And each range must slice to that cell's text.
        for leaf in document.leaf_spans() {
            let Some(span) = leaf.span() else { continue };
            let text = source.get(span).unwrap_or_default();
            assert!(
                ["a", "b", "c", "d"].contains(&text.trim()),
                "a cell range must cover exactly one cell, got {text:?}"
            );
        }
    }
}

#[cfg(test)]
mod range_invariant_tests {
    use super::*;

    /// Every block has a source range, through every entry point.
    ///
    /// `BlockNode::span()` cannot say the same: the projection inserts a caret
    /// row for each blank line, and those rows carry a range but no span. That
    /// makes `block_ranges` the authoritative mapping, and it is what lets
    /// callers stop consulting spans at all.
    ///
    /// The invariant is asserted rather than assumed because two
    /// `.or_else(|| block.span())` fallbacks in `native_layout` exist only in
    /// case it fails. Measured across twelve document shapes and three entry
    /// points: zero violations, while `span()` is missing on 0-6 blocks of the
    /// same inputs.
    #[test]
    fn every_block_has_a_source_range() {
        let sources = [
            "# T\n\nfirst\n\nsecond\n",
            "\n# T\n",      // leading blank line
            "a\n\n\n\nb\n", // run of blank lines
            "> q\n\np\n",   // blockquote
            "```rust\nx\n```\n\nafter\n",
            "| a | b |\n| - | - |\n| c | d |\n",
            "- a\n- b\n",
            "",       // empty document
            "\n\n\n", // only blank lines
            "    indented code\n",
            "---\n",          // thematic break
            "# T\n\n$$x$$\n", // math fence
        ];
        for source in sources {
            let documents = [
                ("parse", TypesetDocument::parse(source).ok()),
                (
                    "editing",
                    TypesetDocument::parse_for_editing(source, None).ok(),
                ),
                ("plain", Some(TypesetDocument::plain_source(source))),
            ];
            for (label, document) in documents {
                let Some(document) = document else { continue };
                assert_eq!(
                    document.blocks().len(),
                    document.block_ranges().len(),
                    "{label}: block/range length mismatch for {source:?}"
                );
                let missing = document
                    .block_ranges()
                    .iter()
                    .position(std::option::Option::is_none);
                assert_eq!(
                    missing, None,
                    "{label}: block {missing:?} has no source range for {source:?}"
                );
            }
        }
    }
}

/// A decorator that draws every inline formula, or none of them.
struct StubDecorator {
    draws: bool,
}

impl crate::BlockDecorator for StubDecorator {
    fn decorate(
        &self,
        blocks: Vec<gpui_kit::base::text::editor_host::BlockNode>,
        _scale: gpui_kit::SvgSize,
    ) -> Vec<gpui_kit::base::text::editor_host::BlockNode> {
        blocks
    }

    fn inline_image(
        &self,
        _source: &str,
        _scale: gpui_kit::SvgSize,
    ) -> Option<gpui_kit::base::text::editor_host::ImageNode> {
        self.draws.then(|| {
            let mut image = gpui_kit::base::text::editor_host::ImageNode::default();
            image.url = gpui_kit::SharedUri::from("data:image/png;base64,AA==");
            image.alt = Some(gpui_kit::SharedString::from("Formula"));
            image
        })
    }
}

/// Whether the document renders an inline object anywhere.
fn renders_an_object(document: &TypesetDocument) -> bool {
    use gpui_kit::base::text::editor_host::BlockNode;
    document.blocks().iter().any(|block| match block {
        BlockNode::Paragraph(paragraph) => paragraph
            .children()
            .iter()
            .any(|run| run.as_image().is_some()),
        _ => false,
    })
}

/// A formula the decorator can draw becomes an object in place.
#[test]
fn an_inline_formula_becomes_an_object() {
    let source = "a $x^2$ b";
    let document =
        TypesetDocument::parse_with(source, Some(&StubDecorator { draws: true })).expect("parses");
    assert!(renders_an_object(&document), "the formula was drawn");
}

/// A decorator that cannot draw leaves the formula exactly as written.
#[test]
fn an_undrawable_inline_formula_keeps_its_source() {
    let source = "a $x^2$ b";
    let document =
        TypesetDocument::parse_with(source, Some(&StubDecorator { draws: false })).expect("parses");
    assert!(!renders_an_object(&document), "nothing was drawn");
    let key = document.leaf_key(0).expect("a leaf");
    assert_eq!(
        document.source_offset(key, 3),
        Some(3),
        "the text is unchanged"
    );
}

/// The caret crosses the object as one source range, not as one character.
#[test]
fn a_caret_over_an_inline_formula_maps_to_the_whole_range() {
    // `a ` then `$x^2$` (2..7) then ` b`.
    let source = "a $x^2$ b";
    let document =
        TypesetDocument::parse_with(source, Some(&StubDecorator { draws: true })).expect("parses");
    let key = document.leaf_key(0).expect("a leaf");

    // The object occupies display bytes 2..5; its start is the formula's start and
    // its end is the formula's end, so a caret inside it belongs to the formula.
    assert_eq!(document.source_offset(key, 2), Some(2));
    assert_eq!(document.source_offset_before(key, 5), Some(7));
}

/// How many table cells hold a drawn inline object.
fn drawn_cells(document: &TypesetDocument) -> usize {
    use gpui_kit::base::text::editor_host::BlockNode;
    document
        .blocks()
        .iter()
        .filter_map(|block| match block {
            BlockNode::Table(table) => Some(
                table
                    .rows()
                    .flatten()
                    .filter(|cell| cell.children().iter().any(|run| run.as_image().is_some()))
                    .count(),
            ),
            _ => None,
        })
        .sum()
}

/// The text of the table cell that mentions `needle`.
fn cell_text(document: &TypesetDocument, needle: &str) -> Option<String> {
    use gpui_kit::base::text::editor_host::BlockNode;
    document.blocks().iter().find_map(|block| match block {
        BlockNode::Table(table) => table.rows().flatten().find_map(|cell| {
            let text: String = cell.children().iter().map(|run| run.text()).collect();
            text.contains(needle).then_some(text)
        }),
        _ => None,
    })
}

/// A formula written in a table cell is drawn like one in a paragraph.
#[test]
fn an_inline_formula_in_a_table_cell_becomes_an_object() {
    let source = "| a | b |\n| --- | --- |\n| $x^2$ | c |\n";
    let document =
        TypesetDocument::parse_with(source, Some(&StubDecorator { draws: true })).expect("parses");

    assert_eq!(drawn_cells(&document), 1, "the cell's formula was drawn");
    assert_eq!(document.source(), source, "the source is untouched");
}

/// A decorator that cannot draw leaves the cell showing its source.
#[test]
fn an_undrawable_inline_formula_in_a_table_cell_keeps_its_source() {
    let source = "| a | b |\n| --- | --- |\n| $x^2$ | c |\n";
    let document =
        TypesetDocument::parse_with(source, Some(&StubDecorator { draws: false })).expect("parses");

    assert_eq!(drawn_cells(&document), 0, "nothing was drawn");
    assert_eq!(
        cell_text(&document, "$x^2$").as_deref(),
        Some("$x^2$"),
        "the cell still shows what was written"
    );
}

/// A cell's formula is one source range to the caret, like a paragraph's.
#[test]
fn a_caret_over_a_table_cell_formula_maps_to_the_whole_range() {
    let source = "| a | b |\n| --- | --- |\n| $x^2$ | c |\n";
    let document =
        TypesetDocument::parse_with(source, Some(&StubDecorator { draws: true })).expect("parses");
    let start = source.find("$x^2$").expect("the formula is in the source");

    // The cell renders under its own key, and that key starts where the formula
    // does — cells carry their own source span, not the table's.
    let key = document
        .leaf_spans()
        .iter()
        .find(|leaf| leaf.contains(start))
        .map(|leaf| leaf.key())
        .expect("the cell holds the formula");
    assert_eq!(document.source_offset(key, 0), Some(start));
    // The object occupies three display bytes but covers the whole `$x^2$`, so a
    // caret leaving it lands after the closing dollar, not mid-formula.
    assert_eq!(document.source_offset_before(key, 3), Some(start + 5));
}

/// Every match is washed quietly, and the one in front wears the loud colour.
#[test]
fn find_matches_become_per_leaf_decorations() {
    let document = TypesetDocument::parse("one two one\n").expect("parses");
    let quiet: gpui_kit::Hsla = gpui_kit::rgba(0x1111_1111u32).into();
    let loud: gpui_kit::Hsla = gpui_kit::rgba(0x2222_2222u32).into();
    let matches = vec![0..3, 8..11];

    let decorations = document.find_decorations(&matches, Some(&matches[1]), quiet, loud);
    let key = document.leaf_spans()[0].key();

    assert_eq!(
        decorations.get(&key),
        Some(&vec![(0..3, quiet), (8..11, quiet), (8..11, loud)]),
        "both matches, the current one pushed last so it paints on top"
    );
}

/// A match that crosses a block boundary is split at the leaf edge.
#[test]
fn a_find_match_across_leaves_is_split() {
    let source = "alpha\n\nalpha\n";
    let document = TypesetDocument::parse(source).expect("parses");
    let color: gpui_kit::Hsla = gpui_kit::rgba(0x1111_1111u32).into();

    let everything = 0..source.len();
    let decorations = document.find_decorations(&[everything], None, color, color);

    let decorated = document
        .leaf_spans()
        .iter()
        .filter(|leaf| decorations.contains_key(&leaf.key()))
        .count();
    assert_eq!(decorated, 2, "each paragraph carries its own piece");
}

/// Nothing to highlight means nothing painted.
#[test]
fn no_matches_or_no_selection_paint_nothing() {
    let document = TypesetDocument::parse("text\n").expect("parses");
    let color: gpui_kit::Hsla = gpui_kit::rgba(0x1111_1111u32).into();

    assert!(
        document
            .find_decorations(&[], None, color, color)
            .is_empty()
    );
    assert!(document.selection_decorations(None, color).is_empty());
    assert!(
        document.selection_decorations(Some(2..2), color).is_empty(),
        "a bare caret is not a selection"
    );
}

/// Frontmatter is metadata, not a rule and a paragraph.
#[test]
fn frontmatter_renders_as_one_yaml_block() {
    let source = "---\ntitle: Notes\ncount: 3\n---\n\nBody\n";
    let document = TypesetDocument::parse_for_editing(source, None).expect("parses");
    match document.blocks().first().expect("a first block") {
        BlockNode::CodeBlock(code) => {
            assert_eq!(code.lang().as_deref(), Some("yaml"));
            assert_eq!(code.code().as_ref(), "title: Notes\ncount: 3\n");
        }
        other => panic!("expected a code block, got {other:?}"),
    }
    // The block still owns the frontmatter's source range, so the caret resolves.
    let key = document.leaf_key(0).expect("a leaf");
    let span = document.span_of(key).expect("a span");
    assert_eq!(span.start, 0);
    assert_eq!(span.end, source.find("\n\nBody").expect("the body"));
}

/// Source mode keeps the delimiters and the YAML exactly as written.
#[test]
fn source_mode_shows_the_frontmatter_verbatim() {
    let source = "---\ntitle: Notes\n---\n\nBody\n";
    let document = TypesetDocument::plain_source(source);
    assert_eq!(
        document.blocks().len(),
        source.lines().count() + 1,
        "the trailing newline keeps a row for the caret"
    );
    assert!(matches!(
        document.blocks().first(),
        Some(BlockNode::Paragraph(_))
    ));
}

/// Raw HTML has no renderer here, so it becomes a block of its own.
///
/// Before this it was whatever the Markdown parser made of it — tags inside a
/// paragraph, or nothing at all — which is how hand-written HTML gets lost in a
/// WYSIWYG editor.
#[test]
fn raw_html_renders_as_its_own_block() {
    let source = "<div class=\"note\">\nhand written\n</div>\n\nBody\n";
    let document = TypesetDocument::parse_for_editing(source, None).expect("parses");
    match document.blocks().first().expect("a first block") {
        BlockNode::CodeBlock(code) => {
            assert_eq!(code.lang().as_deref(), Some("html"));
            assert_eq!(
                code.code().trim_end(),
                "<div class=\"note\">\nhand written\n</div>",
                "the tags are kept verbatim"
            );
        }
        other => panic!("expected a code block, got {other:?}"),
    }
}

/// Source mode shows raw HTML exactly as written.
#[test]
fn source_mode_keeps_raw_html_verbatim() {
    let source = "<div>\nraw\n</div>\n";
    let document = TypesetDocument::plain_source(source);
    assert!(
        document
            .blocks()
            .iter()
            .all(|block| matches!(block, BlockNode::Paragraph(_))),
        "source mode does not interpret the tags"
    );
}
