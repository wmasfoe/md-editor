//! Document statistics for the status bar.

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
