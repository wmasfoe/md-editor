//! The Markdown document entity and the edits that act on it.
//!
//! The source stays authoritative: this module never keeps a serialized
//! syntax tree, so syntax the renderer does not model survives a round trip.

use std::ops::Range;

use crate::inline::{
    sort_inline_marks, unwrap_inline_body, unwrap_inline_syntax, wrap_inline_body,
};
use crate::parse::{collect_inline_marks, flow_children, parse_markdown};

/// Markdown remains source-authoritative to retain syntax not handled by the
/// visual renderer.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarkdownDocument {
    source: String,
}

/// Flow content a renderer can display as an editable block.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BlockKind {
    Paragraph,
    Heading { level: u8 },
    Blockquote,
    List { ordered: bool, start: Option<u32> },
    ListItem { checked: Option<bool> },
    Code { language: Option<Range<usize>> },
    Table,
    TableRow,
    TableCell,
    ThematicBreak,
    Html,
    Frontmatter,
    Other,
}

/// A source-anchored Markdown block. Offsets are UTF-8 byte offsets into the
/// original Markdown string.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceBlock {
    pub kind: BlockKind,
    pub range: Range<usize>,
    pub content_range: Range<usize>,
    pub children: Vec<SourceBlock>,
}

/// A style or link annotation projected from Markdown syntax.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InlineMark {
    /// The marked content, excluding Markdown delimiters.
    pub range: Range<usize>,
    /// The full syntax, including delimiters and link destination.
    pub syntax_range: Range<usize>,
    pub kind: InlineMarkKind,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum InlineMarkKind {
    Emphasis,
    Strong,
    Strikethrough,
    Code,
    Link { destination: String },
    Image { source: String, alt: String },
    InlineMath,
}
/// Inline Markdown delimiters supported by the formatting commands.
#[derive(Clone, Copy)]
pub enum InlineFormat {
    Bold,
    Italic,
    Strikethrough,
    Code,
}

/// Renderer-neutral source edit. Applying an edit changes only its requested
/// range, preserving surrounding spelling and whitespace.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceEdit {
    pub range: Range<usize>,
    pub replacement: String,
    pub selection_after: Range<usize>,
}
/// Checks if text is a valid standalone URL (http, https, ftp).
/// Byte offset just past a list marker at the start of `text`.
///
/// `- item` -> 2, `1. item` -> 3, `- [ ] task` -> 6. `None` when the text does not
/// begin with a marker, so callers can fall back to the block range.
fn marker_end(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while matches!(bytes.get(i), Some(b' ') | Some(b'\t')) {
        i += 1;
    }
    match bytes.get(i) {
        Some(b'-') | Some(b'*') | Some(b'+') => i += 1,
        Some(byte) if byte.is_ascii_digit() => {
            while matches!(bytes.get(i), Some(byte) if byte.is_ascii_digit()) {
                i += 1;
            }
            match bytes.get(i) {
                Some(b'.') | Some(b')') => i += 1,
                _ => return None,
            }
        }
        _ => return None,
    }
    if bytes.get(i) != Some(&b' ') {
        return None;
    }
    i += 1;
    // A task item carries its own marker before the text.
    if bytes.get(i) == Some(&b'[')
        && matches!(bytes.get(i + 2), Some(b']'))
        && bytes.get(i + 3) == Some(&b' ')
    {
        i += 4;
    }
    Some(i)
}

/// The source text to write when inserting a block-shaped piece of Markdown.
///
/// An image reference is a block of its own, but its Markdown is plain text, so
/// inserting it at the very start of a document splices it in front of the first
/// line — and that line usually carries a block marker. Measured: pasting an
/// image into `# 标题\n\n正文。` at offset 0 saved
/// `![image](./pics/a.png)# 标题`, which parses as two paragraphs, so **the
/// heading was silently destroyed**.
///
/// Only that position needs treatment, and the document's own block model answers
/// the question — looking for `#` in the text would miss every other marker and
/// misfire inside code. If a non-paragraph block starts exactly at `at`, the
/// inserted text carries the blank line its own paragraph needs; anywhere else it
/// goes in as written, which is what an image in running text should do.
///
/// Lives here rather than in a view so every `EditorSession` host gets the same
/// rule; the table commands were moved to this crate for the same reason.
pub fn block_insert_markdown(source: &str, at: usize, markdown: &str) -> String {
    let at = at.min(source.len());
    let starts_a_block = MarkdownDocument::new(source)
        .blocks()
        .unwrap_or_default()
        .iter()
        .any(|block| block.range.start == at && !matches!(block.kind, BlockKind::Paragraph));
    if starts_a_block {
        format!("{markdown}\n\n")
    } else {
        markdown.to_string()
    }
}
pub fn is_valid_url(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.contains(char::is_whitespace) {
        return false;
    }
    let Some(scheme_end) = trimmed.find("://") else {
        return false;
    };
    let scheme = &trimmed[..scheme_end];
    if !scheme.eq_ignore_ascii_case("http")
        && !scheme.eq_ignore_ascii_case("https")
        && !scheme.eq_ignore_ascii_case("ftp")
    {
        return false;
    }
    let rest = &trimmed[scheme_end + 3..];
    !rest.is_empty() && rest.contains('.')
}

impl MarkdownDocument {
    pub fn new(source: impl Into<String>) -> Self {
        Self {
            source: source.into(),
        }
    }

    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn into_source(self) -> String {
        self.source
    }

    pub fn blocks(&self) -> Result<Vec<SourceBlock>, String> {
        let root = parse_markdown(&self.source)?;
        Ok(flow_children(&root, &self.source))
    }

    pub fn inline_marks(&self) -> Result<Vec<InlineMark>, String> {
        let root = parse_markdown(&self.source)?;
        let mut marks = Vec::new();
        collect_inline_marks(&root, &self.source, &mut marks);
        sort_inline_marks(&mut marks);
        Ok(marks)
    }

    /// Both products of a single parse.
    ///
    /// [`Self::blocks`] and [`Self::inline_marks`] are two walks of the same
    /// AST; only building the AST is expensive. A caller that needs both and
    /// asks for them separately therefore parses the document twice, and pays
    /// that a third time over the renderer's own parse. On a 1,000-block
    /// document with one heading, that avoidable parse cost 7.7 ms of a 33 ms
    /// input budget.
    ///
    /// Both products are empty when the source cannot be parsed, matching what
    /// the single-product methods return: one AST, so one error.
    pub fn blocks_and_inline_marks(&self) -> Result<(Vec<SourceBlock>, Vec<InlineMark>), String> {
        let root = parse_markdown(&self.source)?;
        let blocks = flow_children(&root, &self.source);
        let mut marks = Vec::new();
        collect_inline_marks(&root, &self.source, &mut marks);
        sort_inline_marks(&mut marks);
        Ok((blocks, marks))
    }

    pub fn apply(&self, edit: &SourceEdit) -> Result<Self, EditError> {
        validate_range(&self.source, &edit.range)?;
        let mut source = String::with_capacity(
            self.source.len() - (edit.range.end - edit.range.start) + edit.replacement.len(),
        );
        source.push_str(&self.source[..edit.range.start]);
        source.push_str(&edit.replacement);
        source.push_str(&self.source[edit.range.end..]);
        validate_range(&source, &edit.selection_after)?;
        Ok(Self::new(source))
    }

    pub fn wrap_selection(
        &self,
        selection: Range<usize>,
        prefix: &str,
        suffix: &str,
    ) -> Result<SourceEdit, EditError> {
        validate_range(&self.source, &selection)?;
        let selected = &self.source[selection.clone()];
        Ok(SourceEdit {
            range: selection.clone(),
            replacement: format!("{prefix}{selected}{suffix}"),
            selection_after: selection.start + prefix.len()
                ..selection.start + prefix.len() + selected.len(),
        })
    }

    /// Toggle one inline mark around a selected source range or word.
    /// An exact matching content range removes only that mark's syntax.
    /// The content start of a non-paragraph block that begins exactly at `at`.
    ///
    /// Used to keep a collapsed-caret insert from landing in front of a block
    /// marker, which would turn `# 标题` into `****# 标题` — the marker has to stay
    /// first or the block stops existing.
    fn block_content_start(&self, at: usize) -> Option<usize> {
        let blocks = self.blocks().ok()?;
        let block = blocks
            .iter()
            .find(|block| block.range.start == at && !matches!(block.kind, BlockKind::Paragraph))?;
        if block.content_range.start > at {
            return Some(block.content_range.start);
        }
        // A list reports its content as the whole block, marker included, so the
        // marker has to be skipped by hand: `- item` must become `- **item**`, not
        // `**- item**`.
        if matches!(block.kind, BlockKind::List { .. }) {
            let rest = self.source.get(at..block.range.end)?;
            return marker_end(rest).map(|offset| at + offset);
        }
        None
    }

    pub fn toggle_inline_mark(
        &self,
        selection: Range<usize>,
        format: InlineFormat,
    ) -> Result<SourceEdit, EditError> {
        validate_range(&self.source, &selection)?;
        let (kind, delimiter) = match format {
            InlineFormat::Bold => (InlineMarkKind::Strong, "**"),
            InlineFormat::Italic => (InlineMarkKind::Emphasis, "*"),
            InlineFormat::Strikethrough => (InlineMarkKind::Strikethrough, "~~"),
            InlineFormat::Code => (InlineMarkKind::Code, "`"),
        };
        let d_len = delimiter.len();

        // 1. Collapsed selection handling
        if selection.is_empty() {
            // A caret at the very start of a heading, list item or quote would put
            // the delimiters *before* the block marker and destroy the block.
            // Measured: Bold at offset 0 of `# 修复验证` produced `****# 修复验证`,
            // and the heading stopped being a heading. Same rule as the image
            // insert: when the caret sits on a block's start, write into the block's
            // content instead of in front of its marker.
            //
            // The whole selection is shifted, not just `pos`: the wrap at the end of
            // this branch uses `selection`, so correcting only `pos` changed the
            // lookups and not where the text landed.
            let content_start = self
                .block_content_start(selection.start)
                .unwrap_or(selection.start);
            let selection = content_start..content_start;
            let pos = selection.start;
            // Case 1a: Exactly between delimiters: **|**
            if self.source[..pos].ends_with(delimiter) && self.source[pos..].starts_with(delimiter)
            {
                let start = pos - d_len;
                return Ok(SourceEdit {
                    range: start..pos + d_len,
                    replacement: String::new(),
                    selection_after: start..start,
                });
            }
            // Case 1b: Caret is inside an existing mark of this kind: **he|llo** -> unwrap!
            if let Some(mark) = self
                .inline_marks()
                .unwrap_or_default()
                .into_iter()
                .find(|mark| mark.kind == kind && mark.syntax_range.contains(&pos))
            {
                let content = unwrap_inline_body(&self.source[mark.range.clone()], delimiter);
                let start = mark.syntax_range.start;
                let end = start + content.len();
                return Ok(SourceEdit {
                    range: mark.syntax_range,
                    replacement: content,
                    selection_after: start..end,
                });
            }
            let (replacement, body_span) =
                wrap_inline_body(&self.source[selection.clone()], delimiter);
            let caret = selection.start + body_span.start;
            return Ok(SourceEdit {
                range: selection.clone(),
                replacement,
                selection_after: caret..caret,
            });
        }

        // 2. Non-collapsed selection handling
        // Case 2a: Delimiters are immediately outside selection: **[hello]** -> unwrap!
        //
        // A code span's fence is as long as its body needs, so the bytes to strip
        // are whatever run actually sits outside the selection, not one
        // `delimiter.len()`. Stripping a fixed one left the rest behind and a
        // shorter fence around them: measured, unwrapping ``a`b`` produced
        // "`a`b`" — the span corrupted instead of removed.
        let strip = if delimiter == "`" {
            let before = self.source[..selection.start]
                .bytes()
                .rev()
                .take_while(|byte| *byte == b'`')
                .count();
            let after = self.source[selection.end..]
                .bytes()
                .take_while(|byte| *byte == b'`')
                .count();
            before.min(after)
        } else if self.source[..selection.start].ends_with(delimiter)
            && self.source[selection.end..].starts_with(delimiter)
        {
            d_len
        } else {
            0
        };
        if strip >= d_len && selection.start >= strip && selection.end + strip <= self.source.len()
        {
            let selected = unwrap_inline_body(&self.source[selection.clone()], delimiter);
            let start = selection.start - strip;
            return Ok(SourceEdit {
                range: start..selection.end + strip,
                replacement: selected.clone(),
                selection_after: start..start + selected.len(),
            });
        }

        // Case 2b: Delimiters are inside selection: [**hello**] -> unwrap!
        let selected_text = &self.source[selection.clone()];
        if let Some(inner) = unwrap_inline_syntax(selected_text, delimiter) {
            return Ok(SourceEdit {
                range: selection.clone(),
                selection_after: selection.start..selection.start + inner.len(),
                replacement: inner,
            });
        }

        // Case 2c: Existing mark matches selection or syntax_range
        if let Some(mark) = self
            .inline_marks()
            .unwrap_or_default()
            .into_iter()
            .find(|mark| {
                mark.kind == kind && (mark.range == selection || mark.syntax_range == selection)
            })
        {
            let content = unwrap_inline_body(&self.source[mark.range.clone()], delimiter);
            let start = mark.syntax_range.start;
            let end = start + content.len();
            return Ok(SourceEdit {
                range: mark.syntax_range,
                replacement: content,
                selection_after: start..end,
            });
        }

        // Case 2d: Wrap selection, but trim leading/trailing spaces outside delimiters so Markdown is valid CommonMark!
        let leading_spaces = selected_text
            .chars()
            .take_while(|c| c.is_whitespace())
            .map(char::len_utf8)
            .sum::<usize>();
        let trailing_spaces = selected_text
            .chars()
            .rev()
            .take_while(|c| c.is_whitespace())
            .map(char::len_utf8)
            .sum::<usize>();
        if leading_spaces > 0 || trailing_spaces > 0 {
            if leading_spaces >= selected_text.len() {
                // Whole selection is spaces, so there is nothing to escape.
                let (replacement, body_span) =
                    wrap_inline_body(&self.source[selection.clone()], delimiter);
                return Ok(SourceEdit {
                    range: selection.clone(),
                    replacement,
                    selection_after: selection.start + body_span.start
                        ..selection.start + body_span.end,
                });
            }
            let inner_start = selection.start + leading_spaces;
            let inner_end = selection.end - trailing_spaces;
            let body = &self.source[inner_start..inner_end];
            let leading = &selected_text[..leading_spaces];
            let trailing = &selected_text[selected_text.len() - trailing_spaces..];
            let (wrapped, body_span) = wrap_inline_body(body, delimiter);
            let replacement = format!("{leading}{wrapped}{trailing}");
            let base = selection.start + leading_spaces;
            let sel_start = base + body_span.start;
            let sel_end = base + body_span.end;
            return Ok(SourceEdit {
                range: selection,
                replacement,
                selection_after: sel_start..sel_end,
            });
        }

        let (replacement, body_span) = wrap_inline_body(selected_text, delimiter);
        Ok(SourceEdit {
            range: selection.clone(),
            replacement,
            selection_after: selection.start + body_span.start..selection.start + body_span.end,
        })
    }

    pub fn set_heading(&self, selection: Range<usize>, level: u8) -> Result<SourceEdit, EditError> {
        if level > 6 {
            return Err(EditError::InvalidHeadingLevel);
        }
        self.transform_selected_lines(selection, |line| {
            let body = line.trim_start();
            let leading = line.len() - body.len();
            let marker_end = body.bytes().take_while(|byte| *byte == b'#').count();
            let text = if marker_end > 0
                && body
                    .as_bytes()
                    .get(marker_end)
                    .is_some_and(|byte| byte.is_ascii_whitespace())
            {
                body[marker_end..].trim_start()
            } else {
                body
            };
            if level == 0 {
                format!("{}{}", &line[..leading], text)
            } else {
                format!(
                    "{}{} {}",
                    &line[..leading],
                    "#".repeat(level as usize),
                    text
                )
            }
        })
    }

    pub fn toggle_line_prefix(
        &self,
        selection: Range<usize>,
        prefix: &str,
    ) -> Result<SourceEdit, EditError> {
        self.transform_selected_lines(selection, |line| {
            let body = line.trim_start();
            let leading = &line[..line.len() - body.len()];
            if let Some(unprefixed) = body.strip_prefix(prefix) {
                format!("{leading}{unprefixed}")
            } else {
                format!("{leading}{prefix}{body}")
            }
        })
    }

    fn transform_selected_lines(
        &self,
        selection: Range<usize>,
        transform: impl Fn(&str) -> String,
    ) -> Result<SourceEdit, EditError> {
        validate_range(&self.source, &selection)?;
        let start = self.source[..selection.start]
            .rfind('\n')
            .map_or(0, |index| index + 1);
        let end = self.source[selection.end..]
            .find('\n')
            .map_or(self.source.len(), |index| selection.end + index);
        let replacement = self.source[start..end]
            .split_inclusive('\n')
            .map(|line| {
                let content = line.strip_suffix('\n').unwrap_or(line);
                let newline = if line.ends_with('\n') { "\n" } else { "" };
                format!("{}{newline}", transform(content))
            })
            .collect::<String>();
        let selection_length = replacement.trim_end_matches('\n').len();
        Ok(SourceEdit {
            range: start..end,
            replacement,
            selection_after: start..start + selection_length,
        })
    }
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EditError {
    InvalidRange,
    InvalidHeadingLevel,
}

impl std::fmt::Display for EditError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::InvalidRange => {
                "The edit range is outside the document or splits a UTF-8 character."
            }
            Self::InvalidHeadingLevel => "A Markdown heading level must be between one and six.",
        })
    }
}

impl std::error::Error for EditError {}

fn validate_range(source: &str, range: &Range<usize>) -> Result<(), EditError> {
    if range.start > range.end
        || range.end > source.len()
        || !source.is_char_boundary(range.start)
        || !source.is_char_boundary(range.end)
    {
        return Err(EditError::InvalidRange);
    }
    Ok(())
}
