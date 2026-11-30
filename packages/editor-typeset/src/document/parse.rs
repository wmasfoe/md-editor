//! Building a projection from Markdown.
//!
//! Leaf keys are assigned in document order while the tree is built, so they
//! depend on one contiguous walk. A table consumes one key per cell, which is
//! why a block's key is not its index.

use std::cell::OnceCell;
use std::collections::HashMap;
use std::ops::Range;

use gpui_kit::SharedString;
use gpui_kit::base::text::editor_host::{BlockNode, CodeBlock, Paragraph, Span, parse_markdown};
use inkpoint_editor_core::{BlockKind, MarkdownDocument, SourceBlock};

use super::{BlockDecorator, LeafSpan, TypesetDocument};
use crate::FIRST_LEAF_KEY;
use crate::projection::{
    collect_rendered_text, map_code_to_source, map_display_to_source, quote_blank_line_offsets,
    retain_empty_lines, source_line,
};

impl TypesetDocument {
    /// Parses `source` and assigns leaf keys to the text leaves it renders.
    ///
    /// A heading carries its text in a nested paragraph and a table carries one
    /// paragraph per cell, so keys reach those inner leaves; attaching a key to
    /// the outer block alone would leave that block reporting no geometry. A
    /// table therefore consumes several keys and a block's key is not its index.
    ///
    /// The parser reports an error for input it cannot structure. A caller can
    /// project those same bytes with [`Self::plain_source`].
    pub fn parse(source: impl Into<String>) -> Result<Self, SharedString> {
        Self::parse_with(source, None)
    }

    /// Parses `source`, letting `decorator` redraw fences it claims.
    ///
    /// Without a decorator those fences stay code blocks, which is the same
    /// thing a failed render produces: the source the user typed.
    pub fn parse_with(
        source: impl Into<String>,
        decorator: Option<&dyn BlockDecorator>,
    ) -> Result<Self, SharedString> {
        Self::parse_at(source, decorator, gpui_kit::SvgSize::ScaleFactor(1.0))
    }

    /// Typesets Markdown for editing, drawing HTML blocks as styled text when
    /// `html_preview` is set.
    ///
    /// The block's source is untouched either way; this only chooses how it is
    /// shown, so switching the flag never rewrites a document.
    pub fn parse_for_editing_with_preview(
        source: impl Into<String>,
        decorator: Option<&dyn BlockDecorator>,
        html_preview: bool,
    ) -> Result<Self, SharedString> {
        let source = source.into();
        if source.trim().is_empty() {
            return Ok(Self::plain_source(source));
        }
        Self::parse_projection(
            source,
            decorator,
            gpui_kit::SvgSize::ScaleFactor(1.0),
            true,
            html_preview,
        )
    }

    /// Typesets Markdown with caret positions for otherwise invisible empty lines.
    pub fn parse_for_editing(
        source: impl Into<String>,
        decorator: Option<&dyn BlockDecorator>,
    ) -> Result<Self, SharedString> {
        let source = source.into();
        if source.trim().is_empty() {
            return Ok(Self::plain_source(source));
        }
        Self::parse_projection(
            source,
            decorator,
            gpui_kit::SvgSize::ScaleFactor(1.0),
            true,
            false,
        )
    }

    /// Parses `source`, decorating at `scale`.
    ///
    /// Scale is a display fact — DPI or zoom — so the caller decides it rather
    /// than the document. A decorator that rasterizes at the wrong scale is
    /// blurry or oversized and cannot be fixed without re-parsing.
    pub fn parse_at(
        source: impl Into<String>,
        decorator: Option<&dyn BlockDecorator>,
        scale: gpui_kit::SvgSize,
    ) -> Result<Self, SharedString> {
        Self::parse_projection(source.into(), decorator, scale, false, false)
    }

    pub(super) fn parse_projection(
        source: String,
        decorator: Option<&dyn BlockDecorator>,
        scale: gpui_kit::SvgSize,
        editable: bool,
        html_preview: bool,
    ) -> Result<Self, SharedString> {
        let parsed = parse_markdown(&source, Default::default())?;
        // Record each block's source range before any rendering replaces it. A
        // rendered diagram becomes a paragraph built from scratch, which carries
        // no span; keeping the original range is what lets the caret resolve an
        // offset inside the fence and lets vertical movement step past it.
        let spans_before: Vec<Option<Range<usize>>> = parsed
            .iter()
            .map(|block| block.span().map(|span| span.start..span.end))
            .collect();
        // The core's blocks and inline marks are needed before the walk below, for
        // inline formulas; one parse serves both.
        let products = OnceCell::new();
        let load_products = || {
            products.get_or_init(|| {
                MarkdownDocument::new(&source)
                    .blocks_and_inline_marks()
                    .unwrap_or_default()
            })
        };
        let mut parsed = match decorator {
            Some(decorator) => {
                let replaced = decorator.decorate(parsed, scale);
                // The span carry-forward below is positional, so it is only sound
                // while replacement is strictly one block in, one block out.
                //
                // A mismatch is not a reason to fail the whole document: the user
                // would lose the rendered view of every other block because one
                // diagram misbehaved. Falling back to the unrendered parse keeps
                // the source visible and editable, which is the same degradation a
                // failed diagram gets.
                if replaced.len() == spans_before.len() {
                    replaced
                } else {
                    parse_markdown(&source, Default::default())?
                }
            }
            None => parsed,
        };
        if let Some(decorator) = decorator {
            crate::projection::replace_inline_math(
                &mut parsed,
                load_products().1.as_slice(),
                &source,
                decorator,
                scale,
            );
        }
        // Frontmatter is metadata, not body text. Left to the Markdown parser it
        // becomes a rule and a paragraph, so the `---` lines show up as page
        // furniture. One YAML block is what it is, and the code renderer already
        // knows how to draw and edit that.
        let mut spans_before = spans_before;
        if let Some(frontmatter) = frontmatter_block(load_products().0.as_slice()) {
            let range = frontmatter.range.clone();
            let yaml = frontmatter_yaml(&source[range.clone()]);
            let overlapping = parsed
                .iter()
                .zip(spans_before.iter())
                .filter(|(_, span)| {
                    span.as_ref()
                        .is_some_and(|span| span.start < range.end && span.end > range.start)
                })
                .count();
            if overlapping > 0 {
                let first = parsed
                    .iter()
                    .position(|block| {
                        block
                            .span()
                            .is_some_and(|span| span.start < range.end && span.end > range.start)
                    })
                    .unwrap_or(0);
                parsed.splice(
                    first..first + overlapping,
                    std::iter::once(BlockNode::CodeBlock(CodeBlock::new(
                        yaml.into(),
                        Some("yaml".into()),
                        Some(Span {
                            start: range.start,
                            end: range.end,
                        }),
                    ))),
                );
                spans_before.splice(first..first + overlapping, std::iter::once(Some(range)));
            }
        }
        // Raw HTML has no renderer in this app — there is no browser engine to
        // show it — so the honest presentation is the source itself, as a block the
        // user can read and edit rather than tags lost inside a paragraph.
        let html_blocks: Vec<Range<usize>> = load_products()
            .0
            .iter()
            .filter(|block| block.kind == BlockKind::Html)
            .map(|block| block.range.clone())
            .collect();
        for range in html_blocks.into_iter().rev() {
            let Some(html) = source.get(range.clone()) else {
                continue;
            };
            if html_preview {
                replace_range_with_paragraph(
                    &mut parsed,
                    &mut spans_before,
                    range,
                    crate::projection::html_runs(html),
                );
            } else {
                replace_range_with_code_block(&mut parsed, &mut spans_before, range, html, "html");
            }
        }
        let (parsed, spans_before) = if editable {
            retain_empty_lines(parsed, spans_before, &source)
        } else {
            (parsed, spans_before)
        };
        // Keys are handed out in document order and a table consumes one per
        // cell, so a block's key is no longer its index.
        let mut next_key = FIRST_LEAF_KEY;
        let mut block_keys = Vec::with_capacity(parsed.len());
        let mut spans = Vec::with_capacity(parsed.len());
        let mut blocks = Vec::with_capacity(parsed.len());
        // One AST serves both source products; see the hoisted parse above.
        let parse_source_blocks = || load_products().0.as_slice();
        for (index, block) in parsed.into_iter().enumerate() {
            let first = next_key;
            blocks.push(with_leaf_keys(
                block,
                spans_before[index].as_ref(),
                editable.then_some(source.as_str()),
                &parse_source_blocks,
                &mut |span| {
                    let key = next_key;
                    next_key += 1;
                    spans.push(LeafSpan { key, span });
                    key
                },
            ));
            block_keys.push((next_key > first).then_some(first));
        }
        // Tables reuse the source blocks this parse already built. The cell is
        // only populated when a table block asked for it, so an empty cell here
        // means "no table", which is the common case and costs nothing.
        let table_cells = match products.get() {
            Some((blocks, _)) if blocks.iter().any(|block| block.kind == BlockKind::Table) => {
                inkpoint_editor_core::table_edit::table_cells_in(&source, blocks)
            }
            _ => Vec::new(),
        };
        // Already sorted by the core walk; cloning the list is far cheaper than
        // the parse it would otherwise take to produce.
        let inline_marks = load_products().1.clone();
        // Inline marks are sorted by start. Prefix maxima let us skip marks in
        // earlier leaves while retaining an enclosing mark around nested ones.
        let mark_prefix_ends: Vec<_> = inline_marks
            .iter()
            .scan(0, |end, mark| {
                *end = (*end).max(mark.syntax_range.end);
                Some(*end)
            })
            .collect();
        let mut rendered_texts = HashMap::new();
        let mut rendered_key = FIRST_LEAF_KEY;
        for block in &blocks {
            collect_rendered_text(block, &mut rendered_key, &mut rendered_texts);
        }
        let mut rendered_maps = HashMap::new();
        let mut rendered_before_maps = HashMap::new();
        for leaf in &spans {
            let (Some(span), Some(display)) = (leaf.span.as_ref(), rendered_texts.get(&leaf.key))
            else {
                continue;
            };
            let first = mark_prefix_ends.partition_point(|end| *end <= span.start);
            let last = inline_marks.partition_point(|mark| mark.syntax_range.start < span.end);
            let marks = &inline_marks[first.min(last)..last];
            let (leading, trailing) = if display.code {
                map_code_to_source(span, &display.text, &source)
            } else {
                map_display_to_source(span, &display.text, &source, marks)
            };
            rendered_maps.insert(leaf.key, leading);
            rendered_before_maps.insert(leaf.key, trailing);
        }
        Ok(Self {
            rendered_maps,
            rendered_before_maps,
            inline_marks,
            table_cells,
            blocks,
            block_ranges: spans_before,
            block_keys,
            spans,
            source,
            active_projection: None,
        })
    }

    /// Displays every source line literally, with identity source mapping.
    pub fn plain_source(source: impl Into<String>) -> Self {
        use gpui_kit::base::text::editor_host::InlineNode;

        let source = source.into();
        let mut start = 0;
        let mut blocks = Vec::new();
        let mut block_ranges = Vec::new();
        let mut block_keys = Vec::new();
        let mut spans = Vec::new();
        loop {
            let (text, ending) = source_line(&source[start..]);
            let key = FIRST_LEAF_KEY + blocks.len() as u64;
            let mut paragraph = Paragraph::default();
            paragraph.push(InlineNode::new(text.to_owned()));
            blocks.push(BlockNode::Paragraph(paragraph.with_leaf_key(key)));
            block_ranges.push(Some(start..start + text.len()));
            block_keys.push(Some(key));
            spans.push(LeafSpan {
                key,
                span: Some(start..start + text.len()),
            });
            if ending == 0 {
                break;
            }
            start += text.len() + ending;
        }
        Self {
            source,
            blocks,
            block_ranges,
            block_keys,
            spans,
            rendered_maps: HashMap::new(),
            rendered_before_maps: HashMap::new(),
            inline_marks: Vec::new(),
            table_cells: Vec::new(),
            active_projection: None,
        }
    }
}
/// Assigns each rendered leaf a key and its own source range in document order.
pub(super) fn with_leaf_keys<'a>(
    block: BlockNode,
    fallback: Option<&Range<usize>>,
    editable_source: Option<&str>,
    source_blocks: &impl Fn() -> &'a [SourceBlock],
    register: &mut impl FnMut(Option<Range<usize>>) -> u64,
) -> BlockNode {
    let own_range = block.span().map(|span| span.start..span.end);
    let range = own_range.as_ref().or(fallback);
    let mut map_children = |children: Vec<BlockNode>| {
        children
            .into_iter()
            .map(|child| with_leaf_keys(child, range, editable_source, source_blocks, register))
            .collect()
    };
    match block {
        BlockNode::Paragraph(paragraph) => {
            BlockNode::Paragraph(paragraph.with_leaf_key(register(range.cloned())))
        }
        BlockNode::Heading {
            level,
            children,
            span,
        } => {
            // The rendered paragraph starts after the Markdown heading marker.
            let content = own_range.as_ref().and_then(|range| {
                source_block(source_blocks(), range.start, &BlockKind::Heading { level })
                    .map(|heading| heading.content_range.clone())
            });
            BlockNode::Heading {
                level,
                children: children.with_leaf_key(register(content.or_else(|| range.cloned()))),
                span,
            }
        }
        BlockNode::CodeBlock(code) => {
            BlockNode::CodeBlock(code.with_leaf_key(register(range.cloned())))
        }
        BlockNode::Root { children, span } => BlockNode::Root {
            children: map_children(children),
            span,
        },
        BlockNode::Blockquote { children, span }
            if let (Some(source), Some(range)) = (editable_source, own_range.as_ref()) =>
        {
            let mut projected = Vec::with_capacity(children.len());
            let mut gap_start = range.start;
            for child in children {
                if let Some(child_span) = child.span() {
                    projected.extend(
                        quote_blank_line_offsets(source, gap_start..child_span.start)
                            .map(|offset| empty_caret_row(offset, register)),
                    );
                    gap_start = child_span.end;
                }
                projected.push(with_leaf_keys(
                    child,
                    Some(range),
                    editable_source,
                    source_blocks,
                    register,
                ));
            }
            projected.extend(
                quote_blank_line_offsets(source, gap_start..range.end)
                    .map(|offset| empty_caret_row(offset, register)),
            );
            BlockNode::Blockquote {
                children: projected,
                span,
            }
        }
        BlockNode::Blockquote { children, span } => BlockNode::Blockquote {
            children: map_children(children),
            span,
        },
        BlockNode::Surface {
            name,
            children,
            span,
        } => BlockNode::Surface {
            name,
            children: map_children(children),
            span,
        },
        BlockNode::List {
            children,
            ordered,
            start,
            span,
        } => BlockNode::List {
            children: map_children(children),
            ordered,
            start,
            span,
        },
        BlockNode::ListItem {
            children,
            spread,
            checked,
            task_marker,
            span,
        } => BlockNode::ListItem {
            children: if children.is_empty()
                && editable_source.is_some()
                && let Some(range) = &own_range
            {
                // List items need a paragraph for the marker and caret to render.
                vec![empty_caret_row(range.end, register)]
            } else {
                map_children(children)
            },
            spread,
            checked,
            task_marker,
            span,
        },
        BlockNode::Table(table) => {
            // Match the source parser's cells to the renderer's row-major order.
            let mut cells = Vec::new();
            if let Some(table_source) = own_range
                .as_ref()
                .and_then(|range| source_block(source_blocks(), range.start, &BlockKind::Table))
            {
                gather_cells(&table_source.children, &mut cells);
            }
            let count: usize = table.rows().map(|row| row.count()).sum();
            if cells.len() != count {
                cells.clear();
            }
            let mut cells = cells.into_iter();
            let aligns = table.column_aligns().to_vec();
            let rows: Vec<Vec<gpui_kit::base::text::editor_host::Paragraph>> = table
                .rows()
                .map(|row| {
                    row.map(|paragraph| {
                        let cell = cells.next().or_else(|| range.cloned());
                        paragraph.clone().with_leaf_key(register(cell))
                    })
                    .collect()
                })
                .collect();
            BlockNode::Table(gpui_kit::base::text::editor_host::Table::new(rows, aligns))
        }
        // Only register keys for nodes with a renderer leaf to receive them.
        other => other,
    }
}

pub(super) fn empty_caret_row(
    offset: usize,
    register: &mut impl FnMut(Option<Range<usize>>) -> u64,
) -> BlockNode {
    BlockNode::Paragraph(Paragraph::default().with_leaf_key(register(Some(offset..offset))))
}

pub(super) fn source_block<'a>(
    blocks: &'a [SourceBlock],
    start: usize,
    kind: &BlockKind,
) -> Option<&'a SourceBlock> {
    blocks.iter().find_map(|block| {
        if block.range.start == start && block.kind == *kind {
            Some(block)
        } else if block.range.contains(&start) {
            source_block(&block.children, start, kind)
        } else {
            None
        }
    })
}

/// Gathers cell content ranges from inside one table.
pub(super) fn gather_cells(blocks: &[SourceBlock], out: &mut Vec<Range<usize>>) {
    for block in blocks {
        if matches!(block.kind, BlockKind::TableCell) {
            out.push(block.content_range.clone());
        }
        gather_cells(&block.children, out);
    }
}

/// The document's leading frontmatter block, when it has one.
fn frontmatter_block(blocks: &[SourceBlock]) -> Option<&SourceBlock> {
    blocks
        .first()
        .filter(|block| block.kind == BlockKind::Frontmatter)
}

/// The YAML inside a frontmatter block, without its delimiter lines.
fn frontmatter_yaml(text: &str) -> String {
    fn is_fence(line: &str) -> bool {
        let trimmed = line.trim();
        trimmed == "---" || trimmed == "+++"
    }

    let mut lines: Vec<&str> = text.lines().collect();
    if lines.first().copied().is_some_and(is_fence) {
        lines.remove(0);
    }
    if lines.last().copied().is_some_and(is_fence) {
        lines.pop();
    }
    let mut yaml = lines.join("\n");
    if !yaml.is_empty() {
        yaml.push('\n');
    }
    yaml
}

/// Replaces the parsed blocks covering `range` with one code block.
///
/// Used for content the Markdown parser does not model as body text: frontmatter
/// and raw HTML. The replacement keeps the original source range, so the caret
/// still resolves into it and the edit projection stays aligned with the source.
fn replace_range_with_code_block(
    parsed: &mut Vec<BlockNode>,
    spans_before: &mut Vec<Option<Range<usize>>>,
    range: Range<usize>,
    code: &str,
    lang: &str,
) {
    let first = parsed.iter().position(|block| {
        block
            .span()
            .is_some_and(|span| span.start < range.end && span.end > range.start)
    });
    let Some(first) = first else {
        return;
    };
    let overlapping = parsed[first..]
        .iter()
        .take_while(|block| {
            block
                .span()
                .is_some_and(|span| span.start < range.end && span.end > range.start)
        })
        .count();
    parsed.splice(
        first..first + overlapping,
        std::iter::once(BlockNode::CodeBlock(CodeBlock::new(
            code.into(),
            Some(lang.into()),
            Some(Span {
                start: range.start,
                end: range.end,
            }),
        ))),
    );
    spans_before.splice(first..first + overlapping, std::iter::once(Some(range)));
}

/// Replaces the parsed blocks covering `range` with one paragraph of `runs`.
///
/// Used for the HTML preview: the block's source range is kept, so the caret still
/// resolves into it and editing falls back to the same bytes.
fn replace_range_with_paragraph(
    parsed: &mut Vec<BlockNode>,
    spans_before: &mut Vec<Option<Range<usize>>>,
    range: Range<usize>,
    runs: Vec<gpui_kit::base::text::editor_host::InlineNode>,
) {
    let Some(first) = parsed.iter().position(|block| {
        block
            .span()
            .is_some_and(|span| span.start < range.end && span.end > range.start)
    }) else {
        return;
    };
    let overlapping = parsed[first..]
        .iter()
        .take_while(|block| {
            block
                .span()
                .is_some_and(|span| span.start < range.end && span.end > range.start)
        })
        .count();
    let mut paragraph = Paragraph::default();
    for run in runs {
        paragraph.push(run);
    }
    parsed.splice(
        first..first + overlapping,
        std::iter::once(BlockNode::Paragraph(paragraph)),
    );
    spans_before.splice(first..first + overlapping, std::iter::once(Some(range)));
}
