//! Inline syntax helpers: wrapping, unwrapping and ordering emphasis marks.

use std::ops::Range;

use crate::document::InlineMark;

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
pub(crate) fn wrap_inline_body(body: &str, delimiter: &str) -> (String, Range<usize>) {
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
pub(crate) fn unwrap_inline_body(body: &str, delimiter: &str) -> String {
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
pub(crate) fn unwrap_inline_syntax(syntax: &str, delimiter: &str) -> Option<String> {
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
pub(crate) fn sort_inline_marks(marks: &mut [InlineMark]) {
    marks.sort_by(|left, right| {
        left.syntax_range
            .start
            .cmp(&right.syntax_range.start)
            .then_with(|| right.syntax_range.end.cmp(&left.syntax_range.end))
    });
}
