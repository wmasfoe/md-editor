//! Parsing Markdown into the flow blocks and inline marks the editors use.
//!
//! The parser is a dependency edge, not an API: callers get blocks and marks
//! with source ranges, never a serialized tree.

use std::ops::Range;

use markdown::{Constructs, ParseOptions, mdast::Node, to_mdast};

use crate::document::{BlockKind, InlineMark, InlineMarkKind, SourceBlock};

/// Decodes a complete CommonMark character reference, including its delimiters.
pub fn decode_character_reference(reference: &str) -> Option<String> {
    let value = reference.strip_prefix('&')?.strip_suffix(';')?;
    match value.strip_prefix('#') {
        Some(digits) => {
            let (digits, radix, limit) = match digits.strip_prefix(['x', 'X']) {
                Some(hex) => (hex, 16, 6),
                None => (digits, 10, 7),
            };
            if digits.is_empty()
                || digits.len() > limit
                || !digits.chars().all(|digit| digit.is_digit(radix))
            {
                return None;
            }
            Some(markdown::decode_numeric(digits, radix))
        }
        None => markdown::decode_named(value, true),
    }
}
pub(crate) fn parse_markdown(source: &str) -> Result<Node, String> {
    // CJK punctuation next to an emphasis delimiter makes CommonMark's flanking
    // rule reject both runs and match the wrong pair, so `**「a」**到**「b」**`
    // bolded the `到` instead. The rewrite keeps byte offsets identical, so every
    // range in the returned tree is still valid against `source`, and callers
    // keep slicing content from the original text.
    let rewritten;
    let parse_input = if crate::cjk::contains_cjk_punctuation(source) {
        rewritten = crate::cjk::with_cjk_friendly_flanking(source);
        rewritten.as_str()
    } else {
        source
    };
    to_mdast(parse_input, &parse_options())
        // Raw HTML is still part of the app's Markdown contract, while MDX
        // intentionally disables HTML. Fall back only when MDX parsing fails.
        .or_else(|_| to_mdast(parse_input, &ParseOptions::gfm()))
        .map_err(|error| error.to_string())
}
pub(crate) fn parse_options() -> ParseOptions {
    // Match the constructs used by the app: MDX plus GFM, YAML frontmatter,
    // and math. Keep source offsets intact; this AST is only a projection.
    let mut constructs = Constructs::mdx();
    constructs.frontmatter = true;
    constructs.gfm_autolink_literal = true;
    constructs.gfm_footnote_definition = true;
    constructs.gfm_label_start_footnote = true;
    constructs.gfm_strikethrough = true;
    constructs.gfm_table = true;
    constructs.gfm_task_list_item = true;
    constructs.math_flow = true;
    constructs.math_text = true;
    ParseOptions {
        constructs,
        ..ParseOptions::default()
    }
}
pub(crate) fn flow_children(node: &Node, source: &str) -> Vec<SourceBlock> {
    match node {
        Node::Root(root) => root
            .children
            .iter()
            .flat_map(|child| flow_blocks(child, source))
            .collect(),
        _ => flow_blocks(node, source),
    }
}
pub(crate) fn flow_blocks(node: &Node, source: &str) -> Vec<SourceBlock> {
    let Some((kind, range)) = block_kind_and_range(node, source) else {
        return Vec::new();
    };
    let children = match node {
        Node::Blockquote(value) => blocks_from_children(&value.children, source),
        Node::List(value) => blocks_from_children(&value.children, source),
        Node::ListItem(value) => blocks_from_children(&value.children, source),
        Node::Table(value) => table_rows(&value.children, source),
        _ => Vec::new(),
    };
    let content_range = match node {
        Node::Heading(value) => child_range(&value.children).unwrap_or_else(|| range.clone()),
        _ => children
            .first()
            .zip(children.last())
            .map_or(range.clone(), |(first, last)| {
                first.range.start..last.range.end
            }),
    };
    vec![SourceBlock {
        kind,
        range,
        content_range,
        children,
    }]
}
pub(crate) fn blocks_from_children(children: &[Node], source: &str) -> Vec<SourceBlock> {
    children
        .iter()
        .flat_map(|node| flow_blocks(node, source))
        .collect()
}
pub(crate) fn table_rows(rows: &[Node], source: &str) -> Vec<SourceBlock> {
    rows.iter()
        .filter_map(|row| {
            let Node::TableRow(row) = row else {
                return None;
            };
            let range = position(&row.position)?;
            let line_end = source[range.clone()]
                .find(['\r', '\n'])
                .map_or(range.end, |offset| range.start + offset);
            let row_range = range.start..line_end;
            let slots = table_cell_slots(source, row_range.clone(), row.children.len())?;
            let children = slots
                .into_iter()
                .map(|slot| {
                    let content_range = trim_cell_padding(source, &slot);
                    SourceBlock {
                        kind: BlockKind::TableCell,
                        range: slot,
                        content_range,
                        children: Vec::new(),
                    }
                })
                .collect();
            Some(SourceBlock {
                kind: BlockKind::TableRow,
                range: row_range.clone(),
                content_range: row_range,
                children,
            })
        })
        .collect()
}
/// Derive cell slices from source pipes because markdown-rs cell positions
/// can include a delimiter on either side depending on the table spelling.
pub(crate) fn table_cell_slots(
    source: &str,
    row: Range<usize>,
    expected: usize,
) -> Option<Vec<Range<usize>>> {
    let line = source.get(row.clone())?;
    let mut pipes = Vec::new();
    let mut offset = 0;
    let mut code_ticks = 0;
    let mut escaped = false;
    let bytes = line.as_bytes();
    while offset < bytes.len() {
        match bytes[offset] {
            b'\\' => {
                let start = offset;
                while bytes.get(offset) == Some(&b'\\') {
                    offset += 1;
                }
                escaped = (offset - start) % 2 == 1;
                continue;
            }
            b'|' if !escaped && code_ticks == 0 => pipes.push(offset),
            b'`' if !escaped => {
                let start = offset;
                while bytes.get(offset) == Some(&b'`') {
                    offset += 1;
                }
                let run = offset - start;
                code_ticks = if code_ticks == run {
                    0
                } else if code_ticks == 0 {
                    run
                } else {
                    code_ticks
                };
                escaped = false;
                continue;
            }
            _ => {}
        }
        if bytes[offset] != b'\\' {
            escaped = false;
        }
        offset += 1;
    }

    let mut start = 0;
    let mut slots = Vec::with_capacity(expected);
    for (index, pipe) in pipes.iter().copied().enumerate() {
        if index == 0 && pipe == 0 {
            start = pipe + 1;
        } else {
            slots.push(row.start + start..row.start + pipe);
            start = pipe + 1;
        }
    }
    if pipes.last().is_none_or(|pipe| *pipe + 1 != line.len()) {
        slots.push(row.start + start..row.end);
    }
    (slots.len() == expected).then_some(slots)
}
pub(crate) fn trim_cell_padding(source: &str, range: &Range<usize>) -> Range<usize> {
    let cell = &source[range.clone()];
    let start = cell.len() - cell.trim_start_matches([' ', '\t']).len();
    let end = cell.trim_end_matches([' ', '\t']).len();
    range.start + start..range.start + end.max(start)
}
pub(crate) fn block_kind_and_range(node: &Node, source: &str) -> Option<(BlockKind, Range<usize>)> {
    Some(match node {
        Node::Paragraph(value) => (BlockKind::Paragraph, position(&value.position)?),
        Node::Heading(value) => (
            BlockKind::Heading { level: value.depth },
            position(&value.position)?,
        ),
        Node::Blockquote(value) => (BlockKind::Blockquote, position(&value.position)?),
        Node::List(value) => (
            BlockKind::List {
                ordered: value.ordered,
                start: value.start,
            },
            position(&value.position)?,
        ),
        Node::ListItem(value) => (
            BlockKind::ListItem {
                checked: value.checked,
            },
            position(&value.position)?,
        ),
        Node::Code(value) => {
            let range = position(&value.position)?;
            let language = value.lang.as_deref().and_then(|lang| {
                // The info string is parsed from the CJK-rewritten text too, so a
                // fence tagged `「rust」` arrives with `一` in it. Without the
                // rewritten fallback the language silently became `None`.
                let offset = find_parsed_value(source.get(range.clone())?, lang)?;
                Some(range.start + offset..range.start + offset + lang.len())
            });
            (BlockKind::Code { language }, range)
        }
        Node::Table(value) => (BlockKind::Table, position(&value.position)?),
        Node::TableRow(value) => (BlockKind::TableRow, position(&value.position)?),
        Node::TableCell(value) => (BlockKind::TableCell, position(&value.position)?),
        Node::ThematicBreak(value) => (BlockKind::ThematicBreak, position(&value.position)?),
        Node::Html(value) => (BlockKind::Html, position(&value.position)?),
        Node::MdxJsxFlowElement(value) => (BlockKind::Html, position(&value.position)?),
        Node::Yaml(value) if source.starts_with("---") => {
            (BlockKind::Frontmatter, position(&value.position)?)
        }
        Node::Toml(value) if source.starts_with("+++") => {
            (BlockKind::Frontmatter, position(&value.position)?)
        }
        _ => return None,
    })
}
pub(crate) fn position(position: &Option<markdown::unist::Position>) -> Option<Range<usize>> {
    let position = position.as_ref()?;
    Some(position.start.offset..position.end.offset)
}
pub(crate) fn collect_inline_marks(node: &Node, source: &str, marks: &mut Vec<InlineMark>) {
    match node {
        Node::Emphasis(value) => {
            add_mark(
                marks,
                InlineMarkKind::Emphasis,
                &value.position,
                child_range(&value.children),
            );
            collect_inline_children(&value.children, source, marks);
        }
        Node::Strong(value) => {
            add_mark(
                marks,
                InlineMarkKind::Strong,
                &value.position,
                child_range(&value.children),
            );
            collect_inline_children(&value.children, source, marks);
        }
        Node::Delete(value) => {
            add_mark(
                marks,
                InlineMarkKind::Strikethrough,
                &value.position,
                child_range(&value.children),
            );
            collect_inline_children(&value.children, source, marks);
        }
        Node::InlineCode(value) => add_literal_mark(
            marks,
            InlineMarkKind::Code,
            &value.position,
            source,
            &value.value,
        ),
        Node::InlineMath(value) => add_literal_mark(
            marks,
            InlineMarkKind::InlineMath,
            &value.position,
            source,
            &value.value,
        ),
        Node::Link(value) => {
            // The destination is parsed from the CJK-rewritten text, so a path
            // holding `「甲」` arrives as `一甲一`. Reporting that verbatim sends
            // the opener to a file that does not exist, so recover the user's
            // bytes before publishing it.
            let destination =
                original_parsed_value(source, &self::position(&value.position), &value.url)
                    .unwrap_or_else(|| value.url.clone());
            add_mark(
                marks,
                InlineMarkKind::Link { destination },
                &value.position,
                child_range(&value.children),
            );
            collect_inline_children(&value.children, source, marks);
        }
        Node::Image(value) => add_mark(
            marks,
            InlineMarkKind::Image {
                source: original_parsed_value(source, &self::position(&value.position), &value.url)
                    .unwrap_or_else(|| value.url.clone()),
                alt: value.alt.clone(),
            },
            &value.position,
            image_alt_range(&value.position, source, &value.alt),
        ),
        Node::Root(value) => collect_inline_children(&value.children, source, marks),
        Node::Blockquote(value) => collect_inline_children(&value.children, source, marks),
        Node::List(value) => collect_inline_children(&value.children, source, marks),
        Node::ListItem(value) => collect_inline_children(&value.children, source, marks),
        Node::Paragraph(value) => collect_inline_children(&value.children, source, marks),
        Node::Heading(value) => collect_inline_children(&value.children, source, marks),
        Node::Table(value) => collect_inline_children(&value.children, source, marks),
        Node::TableRow(value) => collect_inline_children(&value.children, source, marks),
        Node::TableCell(value) => collect_inline_children(&value.children, source, marks),
        _ => {}
    }
}
pub(crate) fn collect_inline_children(
    children: &[Node],
    source: &str,
    marks: &mut Vec<InlineMark>,
) {
    for child in children {
        collect_inline_marks(child, source, marks);
    }
}
pub(crate) fn add_mark(
    marks: &mut Vec<InlineMark>,
    kind: InlineMarkKind,
    position: &Option<markdown::unist::Position>,
    content_range: Option<Range<usize>>,
) {
    if let Some(syntax_range) = self::position(position)
        && let Some(range) = content_range
    {
        marks.push(InlineMark {
            kind,
            range,
            syntax_range,
        });
    }
}
pub(crate) fn child_range(children: &[Node]) -> Option<Range<usize>> {
    let first = children.first()?;
    let last = children.last()?;
    Some(node_position(first)?.start.offset..node_position(last)?.end.offset)
}
pub(crate) fn node_position(node: &Node) -> Option<&markdown::unist::Position> {
    match node {
        Node::Text(value) => value.position.as_ref(),
        Node::Emphasis(value) => value.position.as_ref(),
        Node::Strong(value) => value.position.as_ref(),
        Node::Delete(value) => value.position.as_ref(),
        Node::InlineCode(value) => value.position.as_ref(),
        Node::InlineMath(value) => value.position.as_ref(),
        Node::Link(value) => value.position.as_ref(),
        Node::Image(value) => value.position.as_ref(),
        _ => None,
    }
}
pub(crate) fn add_literal_mark(
    marks: &mut Vec<InlineMark>,
    kind: InlineMarkKind,
    position: &Option<markdown::unist::Position>,
    source: &str,
    value: &str,
) {
    let Some(syntax_range) = self::position(position) else {
        return;
    };
    let Some(range) = literal_range(source, &syntax_range, value) else {
        return;
    };
    marks.push(InlineMark {
        kind,
        range,
        syntax_range,
    });
}
/// Byte offset of a parsed `value` inside `text`, tolerating the CJK rewrite.
///
/// Every parsed value — a code span's content, a fence's info string — comes
/// from the CJK-rewritten text, so it carries `一` where the source still has
/// `「`. A plain search then finds nothing and the caller silently loses the
/// range. Searching the rewritten text is exact: the rewrite preserves byte
/// length, so the offset it yields is valid against the original.
pub(crate) fn find_parsed_value(text: &str, value: &str) -> Option<usize> {
    text.find(value)
        .or_else(|| crate::cjk::with_cjk_friendly_flanking(text).find(value))
}
pub(crate) fn literal_range(
    source: &str,
    syntax_range: &Range<usize>,
    value: &str,
) -> Option<Range<usize>> {
    let literal = source.get(syntax_range.clone())?;
    if value.is_empty() {
        return Some(syntax_range.start..syntax_range.start);
    }
    let relative_start = find_parsed_value(literal, value)?;
    Some(syntax_range.start + relative_start..syntax_range.start + relative_start + value.len())
}
/// The user's own bytes for a value the parser reported from the CJK rewrite.
///
/// A link destination or image source parsed from the rewritten text carries the
/// stand-in letter where the source has punctuation: `文件「甲」.md` arrives as
/// `文件一甲一.md`. Returning that verbatim makes the opener look for a file that
/// does not exist, so the rewritten value is mapped back through the source.
///
/// The rewrite preserves byte length, so a match in the rewritten slice is a
/// same-length span in the source and can be sliced directly. A value that does
/// not appear (an angle-bracket destination, a percent-encoded path) is returned
/// unchanged rather than guessed at.
pub(crate) fn original_parsed_value(
    source: &str,
    syntax_range: &Option<Range<usize>>,
    value: &str,
) -> Option<String> {
    let rewritten = crate::cjk::with_cjk_friendly_flanking(source);
    if rewritten == source {
        return None;
    }
    // Search the whole document when the syntax range is unavailable, otherwise
    // narrow to it: a value can legitimately repeat, and the one belonging to
    // this node is the one inside its own syntax.
    let (haystack, offset) = match syntax_range {
        Some(range) => (rewritten.get(range.clone())?, range.start),
        None => (rewritten.as_str(), 0),
    };
    let relative = haystack.find(value)?;
    let start = offset + relative;
    source.get(start..start + value.len()).map(str::to_owned)
}
pub(crate) fn image_alt_range(
    position: &Option<markdown::unist::Position>,
    source: &str,
    alt: &str,
) -> Option<Range<usize>> {
    let syntax_range = self::position(position)?;
    literal_range(source, &syntax_range, alt)
}
