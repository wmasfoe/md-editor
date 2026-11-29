//! Word boundaries shared by editing and caret movement.
//!
//! Delete-word, `Option+Arrow`, double-click selection and word-wise find all
//! have to agree on where a word starts and ends. Two implementations drift
//! silently, and the drift shows up as a caret that lands in a different place
//! depending on which command reached it.
//!
//! Classification is deliberately coarse: whitespace, word characters
//! (alphanumeric and `_`) and everything else. That is what a text editor's word
//! commands mean, and it keeps CJK text navigable — Chinese and Japanese do not
//! separate words with spaces, so every ideograph is its own "word" rather than
//! one run to the end of the sentence.

use std::ops::Range;

use unicode_segmentation::UnicodeSegmentation;

use crate::text::normalize_offset;

/// How a character classifies for word movement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WordClass {
    /// Spaces, tabs, and newlines.
    Whitespace,
    /// Letters, digits and `_`.
    Word,
    /// Everything else, including CJK punctuation.
    Punctuation,
}

/// Classifies `ch` for word movement.
pub fn word_class(ch: char) -> WordClass {
    if ch.is_whitespace() {
        WordClass::Whitespace
    } else if ch.is_alphanumeric() || ch == '_' {
        WordClass::Word
    } else {
        WordClass::Punctuation
    }
}

/// The offset one word to the left of `offset`.
///
/// Skips the whitespace run the caret is sitting in, then the run of the class
/// it lands on. A newline is a stop of its own rather than ordinary whitespace,
/// because moving left from an indented line should land on the previous line's
/// last word, not on the indentation before it.
pub fn word_left(text: &str, offset: usize) -> usize {
    let offset = normalize_offset(text, offset, false);
    let mut chars: Vec<_> = text[..offset].char_indices().collect();
    while let Some((_, ch)) = chars.last() {
        if ch.is_whitespace() && *ch != '\n' {
            chars.pop();
        } else {
            break;
        }
    }
    let class = chars.last().map(|(_, ch)| word_class(*ch));
    while chars
        .last()
        .is_some_and(|(_, ch)| Some(word_class(*ch)) == class)
    {
        chars.pop();
    }
    chars.last().map_or(0, |(i, ch)| i + ch.len_utf8())
}

/// The offset one word to the right of `offset`.
///
/// Mirrors [`word_left`]: whitespace first, then one class run. Crossing a
/// newline stops just past it, so repeated `Option+Right` presses visit the
/// start of each line instead of jumping over whole empty lines.
pub fn word_right(text: &str, offset: usize) -> usize {
    let offset = normalize_offset(text, offset, true);
    let mut iter = text[offset..].char_indices().peekable();
    while let Some((i, ch)) = iter.peek().copied() {
        if ch.is_whitespace() {
            iter.next();
            if ch == '\n' {
                return offset + i + 1;
            }
        } else {
            break;
        }
    }
    let Some((_, first)) = iter.peek().copied() else {
        return text.len();
    };
    let class = word_class(first);
    while iter.peek().is_some_and(|(_, ch)| word_class(*ch) == class) {
        iter.next();
    }
    iter.peek().map_or(text.len(), |(i, _)| offset + *i)
}

/// The range of the word containing `offset`, for double-click selection.
///
/// Double-click uses Unicode word boundaries (UAX #29) rather than the class
/// runs above, because "a word" means a different thing to a reader than to
/// keyboard movement. Two cases where they differ, both deliberate:
///
/// * Scripts that do not separate words with spaces — Chinese, Japanese — are
///   segmented per ideograph, so double-clicking 中 in 中文 selects that one
///   character instead of the whole run to the next punctuation mark.
/// * Joins that a reader sees as one word stay one word: `a.b` and `hello_world`
///   are single selections here while keyboard movement stops at the `.` and
///   the `_`.
///
/// Whitespace and punctuation are selected as their own run, so a double-click
/// between two words selects the gap without swallowing either word.
pub fn word_range_at(text: &str, offset: usize) -> Range<usize> {
    if text.is_empty() {
        return 0..0;
    }
    let offset = normalize_offset(text, offset, false).min(text.len());
    // The caret may sit exactly at a boundary, where `offset < end` fails for
    // the segment before it. Tracking the last segment answers the end-of-text
    // case without a second pass.
    let mut last = text.len()..text.len();
    for (index, segment) in text.split_word_bound_indices() {
        let end = index + segment.len();
        if index <= offset && offset < end {
            return index..end;
        }
        last = index..end;
    }
    last
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moving_by_word_crosses_one_run_at_a_time() {
        let text = "hello world foo.bar";
        assert_eq!(word_left(text, 11), 6);
        assert_eq!(word_left(text, 6), 0);
        assert_eq!(word_left(text, 0), 0);

        assert_eq!(word_right(text, 0), 5);
        assert_eq!(word_right(text, 5), 11);
        assert_eq!(word_right(text, 11), 15);
        assert_eq!(word_right(text, 15), 16);
        assert_eq!(word_right(text, 16), 19);
        assert_eq!(word_right(text, 19), 19);
    }

    #[test]
    fn a_newline_stops_word_movement() {
        let text = "first\n  second";
        // Left from the start of the indented line lands on the newline rather
        // than before the indentation.
        assert_eq!(word_left(text, 6), 5);
        // Inside the second word, the caret walks back to that word's start.
        assert_eq!(word_left(text, 9), 8);
        // Right from the end of the first line lands on the next line's indent.
        assert_eq!(word_right(text, 5), 6);
    }

    #[test]
    fn movement_never_splits_a_multibyte_character() {
        let text = "中文 文字";
        // Class runs never break inside a character, so both ends land on a
        // sliceable boundary.
        assert_eq!(word_left(text, 7), 0);
        assert_eq!(word_right(text, 0), 6);
        // Unicode word boundaries segment CJK per ideograph, so a double-click
        // selects one character rather than the whole run.
        assert_eq!(word_range_at(text, 4), 3..6);
        assert_eq!(word_range_at(text, 1), 0..3);
    }

    #[test]
    fn a_double_click_keeps_a_reader_visible_word_whole() {
        // A dot and an underscore join letters in UAX #29 word segmentation,
        // even though keyboard movement stops at them.
        assert_eq!(word_range_at("a.b c", 1), 0..3);
        assert_eq!(word_range_at("hello_world x", 2), 0..11);
        // The gap between two words is its own run.
        assert_eq!(word_range_at("a.b c", 3), 3..4);
    }

    #[test]
    fn a_double_click_selects_the_word_under_the_pointer() {
        let text = "hello world\nsecond line";
        assert_eq!(word_range_at(text, 1), 0..5);
        assert_eq!(word_range_at(text, 7), 6..11);
        assert_eq!(word_range_at(text, 5), 5..6);
        assert_eq!(word_range_at(text, text.len()), 19..23);
    }

    #[test]
    fn an_empty_document_has_no_word() {
        assert_eq!(word_range_at("", 0), 0..0);
        assert_eq!(word_left("", 0), 0);
        assert_eq!(word_right("", 0), 0);
    }
}
