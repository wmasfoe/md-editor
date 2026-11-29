//! Markdown source operations for the editor. The editing session owns source
//! and history. Parsing never serializes an AST over user-authored source.

mod cjk;
mod fence;
pub mod links;
mod list_newline;
pub mod session;
pub mod table_edit;
pub mod table_navigation;
pub mod text;

use std::ops::Range;

use markdown::{Constructs, ParseOptions, mdast::Node, to_mdast};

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

#[allow(dead_code)]
fn word_range_at(source: &str, offset: usize) -> Range<usize> {
    if source.is_empty() {
        return 0..0;
    }
    let offset = offset.min(source.len());
    let before = &source[..offset];
    let after = &source[offset..];
    let start = before
        .rfind(|c: char| !c.is_alphanumeric() && c != '_')
        .map_or(0, |i| {
            let ch_len = before[i..].chars().next().map_or(1, char::len_utf8);
            i + ch_len
        });
    let end = after
        .find(|c: char| !c.is_alphanumeric() && c != '_')
        .map_or(source.len(), |i| offset + i);
    start..end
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

/// Orders marks by start, then outermost-first.
///
/// Inline marks are consumed as a sorted list with prefix maxima, so the order
/// is part of the contract rather than a presentation detail.
/// Wraps `body` in `delimiter` so the parser reads back exactly `body`.
///
/// Interpolating the body raw silently truncates it: selecting `a**b` and
/// applying bold produced `**a**b**`, whose bold span is only `a` and whose
/// `b**` became literal text. Measured for all three delimiter formats.
///
/// A code span is the exception that needs a different mechanism: a backslash is
/// literal inside code, so the fence has to be longer than any backtick run in
/// the body instead. Measured: ``a`b`` parses as `a`b`, and ```a``b``` as `a``b`.
///
/// Returns the wrapped text and the span the body occupies inside it.
///
/// The span is not `delimiter.len()..+body.len()`: escaping makes the body
/// longer, so a caller that computes the span from the original length ends up
/// with a selection that stops short of the end. Measured consequence of getting
/// this wrong: wrapping `a**b` in bold produced `**a\**b**` but selected
/// `a\**`, and toggling again wrapped that fragment a second time.
fn wrap_inline_body(body: &str, delimiter: &str) -> (String, Range<usize>) {
    if delimiter == "`" {
        let longest_run = body.split(|ch| ch != '`').map(str::len).max().unwrap_or(0);
        let fence = "`".repeat(longest_run + 1);
        // A fence must be padded when the body itself starts or ends with a
        // backtick, or the fence would merge with it.
        let pad = usize::from(body.starts_with('`') || body.ends_with('`'));
        let start = fence.len() + pad;
        let wrapped = if pad == 1 {
            format!("{fence} {body} {fence}")
        } else {
            format!("{fence}{body}{fence}")
        };
        (wrapped, start..start + body.len())
    } else {
        let escaped = body.replace(delimiter, &format!("\\{delimiter}"));
        let start = delimiter.len();
        let end = start + escaped.len();
        (format!("{delimiter}{escaped}{delimiter}"), start..end)
    }
}

/// Reverses [`wrap_inline_body`] for the content a mark covers.
///
/// Without this, removing a mark that was added around text containing the
/// delimiter would leave the backslashes behind: `**a\*\*b**` unwraps to
/// `a\*\*b` instead of the `a**b` the user started with.
fn unwrap_inline_body(body: &str, delimiter: &str) -> String {
    if delimiter == "`" {
        // Backslashes are literal in code, so there is nothing to undo.
        body.to_string()
    } else {
        body.replace(&format!("\\{delimiter}"), delimiter)
    }
}

/// Reverses [`wrap_inline_body`] given the full syntax text, delimiters included.
///
/// Case 2b used to strip a fixed `delimiter.len()` from each side, which is wrong
/// for a code span: its fence is as long as the body requires, and it may carry a
/// padding space. Measured consequence: selecting the whole of `` `` `b `` `` and
/// toggling code produced `` ` `b ` `` instead of `` `b `` — the padding stayed
/// and the fence shrank.
fn unwrap_inline_syntax(syntax: &str, delimiter: &str) -> Option<String> {
    if delimiter != "`" {
        let inner = syntax.strip_prefix(delimiter)?.strip_suffix(delimiter)?;
        return Some(unwrap_inline_body(inner, delimiter));
    }
    let fence_len = syntax.bytes().take_while(|byte| *byte == b'`').count();
    if fence_len == 0 {
        return None;
    }
    let fence = &syntax[..fence_len];
    let rest = syntax[fence_len..].strip_suffix(fence)?;
    // A padded fence (` `` x `` `) carries one space on each side that is not
    // part of the content.
    let body = rest
        .strip_prefix(' ')
        .and_then(|inner| inner.strip_suffix(' '))
        .unwrap_or(rest);
    Some(unwrap_inline_body(body, delimiter))
}

fn sort_inline_marks(marks: &mut [InlineMark]) {
    marks.sort_by(|left, right| {
        left.syntax_range
            .start
            .cmp(&right.syntax_range.start)
            .then_with(|| right.syntax_range.end.cmp(&left.syntax_range.end))
    });
}

fn parse_markdown(source: &str) -> Result<Node, String> {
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

fn parse_options() -> ParseOptions {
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

fn flow_children(node: &Node, source: &str) -> Vec<SourceBlock> {
    match node {
        Node::Root(root) => root
            .children
            .iter()
            .flat_map(|child| flow_blocks(child, source))
            .collect(),
        _ => flow_blocks(node, source),
    }
}

fn flow_blocks(node: &Node, source: &str) -> Vec<SourceBlock> {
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

fn blocks_from_children(children: &[Node], source: &str) -> Vec<SourceBlock> {
    children
        .iter()
        .flat_map(|node| flow_blocks(node, source))
        .collect()
}

fn table_rows(rows: &[Node], source: &str) -> Vec<SourceBlock> {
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
fn table_cell_slots(source: &str, row: Range<usize>, expected: usize) -> Option<Vec<Range<usize>>> {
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

fn trim_cell_padding(source: &str, range: &Range<usize>) -> Range<usize> {
    let cell = &source[range.clone()];
    let start = cell.len() - cell.trim_start_matches([' ', '\t']).len();
    let end = cell.trim_end_matches([' ', '\t']).len();
    range.start + start..range.start + end.max(start)
}

fn block_kind_and_range(node: &Node, source: &str) -> Option<(BlockKind, Range<usize>)> {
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

fn position(position: &Option<markdown::unist::Position>) -> Option<Range<usize>> {
    let position = position.as_ref()?;
    Some(position.start.offset..position.end.offset)
}

fn collect_inline_marks(node: &Node, source: &str, marks: &mut Vec<InlineMark>) {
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

fn collect_inline_children(children: &[Node], source: &str, marks: &mut Vec<InlineMark>) {
    for child in children {
        collect_inline_marks(child, source, marks);
    }
}

fn add_mark(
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

fn child_range(children: &[Node]) -> Option<Range<usize>> {
    let first = children.first()?;
    let last = children.last()?;
    Some(node_position(first)?.start.offset..node_position(last)?.end.offset)
}

fn node_position(node: &Node) -> Option<&markdown::unist::Position> {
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

fn add_literal_mark(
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
fn find_parsed_value(text: &str, value: &str) -> Option<usize> {
    text.find(value)
        .or_else(|| crate::cjk::with_cjk_friendly_flanking(text).find(value))
}

fn literal_range(source: &str, syntax_range: &Range<usize>, value: &str) -> Option<Range<usize>> {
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
fn original_parsed_value(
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

fn image_alt_range(
    position: &Option<markdown::unist::Position>,
    source: &str,
    alt: &str,
) -> Option<Range<usize>> {
    let syntax_range = self::position(position)?;
    literal_range(source, &syntax_range, alt)
}

/// Options controlling document find queries.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct FindOptions {
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
}

/// Finds all matching UTF-8 byte ranges in `source`.
pub fn find_matches(source: &str, query: &str, options: &FindOptions) -> Vec<Range<usize>> {
    if query.is_empty() {
        return Vec::new();
    }
    if options.regex {
        let pattern = if options.whole_word {
            format!(r"\b(?:{query})\b")
        } else {
            query.to_owned()
        };
        let re = match regex::RegexBuilder::new(&pattern)
            .case_insensitive(!options.case_sensitive)
            .build()
        {
            Ok(re) => re,
            Err(_) => return Vec::new(),
        };
        re.find_iter(source).map(|m| m.start()..m.end()).collect()
    } else if options.whole_word {
        let escaped = regex::escape(query);
        let pattern = format!(r"\b{escaped}\b");
        let re = match regex::RegexBuilder::new(&pattern)
            .case_insensitive(!options.case_sensitive)
            .build()
        {
            Ok(re) => re,
            Err(_) => return Vec::new(),
        };
        re.find_iter(source).map(|m| m.start()..m.end()).collect()
    } else if options.case_sensitive {
        source
            .match_indices(query)
            .map(|(start, _)| start..start + query.len())
            .collect()
    } else {
        let escaped = regex::escape(query);
        let re = match regex::RegexBuilder::new(&escaped)
            .case_insensitive(true)
            .build()
        {
            Ok(re) => re,
            Err(_) => return Vec::new(),
        };
        re.find_iter(source).map(|m| m.start()..m.end()).collect()
    }
}

/// Replaces a single match range with `replacement`.
pub fn replace_single_match(
    source: &str,
    range: Range<usize>,
    replacement: &str,
) -> Option<SourceEdit> {
    if range.start > range.end || range.end > source.len() {
        return None;
    }
    let after_end = range.start + replacement.len();
    Some(SourceEdit {
        range: range.clone(),
        replacement: replacement.to_owned(),
        selection_after: range.start..after_end,
    })
}

/// Replaces all `matches` with `replacement` in a single transactional edit.
pub fn replace_all_matches(
    source: &str,
    matches: &[Range<usize>],
    replacement: &str,
) -> Option<SourceEdit> {
    if matches.is_empty() {
        return None;
    }
    let first_start = matches.first()?.start;
    let last_end = matches.last()?.end;
    if first_start > last_end || last_end > source.len() {
        return None;
    }

    let mut result = String::new();
    let mut last_offset = first_start;
    for match_range in matches {
        if match_range.start < last_offset || match_range.end > source.len() {
            continue;
        }
        result.push_str(&source[last_offset..match_range.start]);
        result.push_str(replacement);
        last_offset = match_range.end;
    }
    result.push_str(&source[last_offset..last_end]);

    let selection_start = first_start;
    let selection_end = first_start + result.len();
    Some(SourceEdit {
        range: first_start..last_end,
        replacement: result,
        selection_after: selection_start..selection_end,
    })
}

/// Counts lines, characters, and words. Each CJK character counts as one word.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct DocumentMetrics {
    pub words: usize,
    pub lines: usize,
    pub characters: usize,
}

pub fn calculate_document_metrics(markdown: &str) -> DocumentMetrics {
    let lines = if markdown.is_empty() {
        0
    } else {
        markdown.split('\n').count()
    };
    let characters = markdown.chars().count();
    let mut words = 0;
    let mut in_word = false;
    for ch in markdown.chars() {
        if is_cjk(ch) {
            words += 1;
            in_word = false;
        } else if ch.is_alphanumeric() || ch == '\'' || ch == '’' || ch == '-' {
            if !in_word && ch.is_alphanumeric() {
                words += 1;
                in_word = true;
            }
        } else {
            in_word = false;
        }
    }
    DocumentMetrics {
        words,
        lines,
        characters,
    }
}

fn is_cjk(ch: char) -> bool {
    matches!(ch as u32,
        0x4E00..=0x9FFF | // CJK Unified Ideographs
        0x3400..=0x4DBF | // CJK Unified Ideographs Extension A
        0x20000..=0x2A6DF | // Extension B
        0xF900..=0xFAFF | // CJK Compatibility Ideographs
        0x3040..=0x309F | // Hiragana
        0x30A0..=0x30FF | // Katakana
        0xAC00..=0xD7AF   // Hangul Syllables
    )
}
