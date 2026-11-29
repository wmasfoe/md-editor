//! Syntax highlighting for fenced code blocks.
//!
//! The renderer hands a [`CodeBlock`] to a highlighter and receives styled byte
//! ranges back. Only ranges and colours cross that boundary — never text — so a
//! highlighter cannot change what the document says. That is the contract the
//! editor relies on: a code block's source stays exactly what the user typed,
//! and a language the highlighter does not know simply produces no ranges and
//! renders as plain monospace.
//!
//! `syntect` supplies the grammars and themes. Both default sets are parsed once
//! per process: loading them costs milliseconds, and a repaint asks again for
//! blocks it has already coloured, so a small cache sits in front of the
//! tokenizer.

use std::collections::HashMap;
use std::ops::Range;
use std::sync::{LazyLock, Mutex};

use gpui_kit::base::text::editor_host::CodeBlock;
use gpui_kit::{FontStyle, FontWeight, HighlightStyle, Hsla, rgba};
use syntect::highlighting::{FontStyle as ThemeFontStyle, Theme, ThemeSet};
use syntect::parsing::{SyntaxReference, SyntaxSet};
use syntect::util::LinesWithEndings;

/// The grammars, loaded once per process.
static SYNTAXES: LazyLock<SyntaxSet> = LazyLock::new(SyntaxSet::load_defaults_newlines);

/// The themes, loaded once per process.
static THEMES: LazyLock<ThemeSet> = LazyLock::new(ThemeSet::load_defaults);

/// The light theme. InspiredGitHub is the closest default to the light palette
/// the rest of the window uses.
const LIGHT_THEME: &str = "InspiredGitHub";

/// The dark theme.
const DARK_THEME: &str = "base16-ocean.dark";

/// How many coloured blocks to remember before starting over.
///
/// The key includes the block's text, so an editing session would otherwise keep
/// one entry per keystroke. Clearing instead of evicting one entry keeps this a
/// few lines and costs a re-tokenize after a long typing run.
const CACHE_LIMIT: usize = 128;

/// Styled ranges, in the block's own byte offsets.
type Styled = Vec<(Range<usize>, HighlightStyle)>;

/// A cache key: appearance, language and text.
type Key = (bool, String, String);

static CACHE: LazyLock<Mutex<HashMap<Key, Styled>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Styled ranges for `block`, empty when its language is not recognised.
///
/// `dark` selects the theme, so switching appearance re-colours blocks instead
/// of reusing the other theme's colours.
pub(crate) fn styles(block: &CodeBlock, dark: bool) -> Styled {
    let Some(lang) = block.lang() else {
        return Vec::new();
    };
    let code = block.code();
    let key = (dark, lang.to_string(), code.to_string());
    if let Ok(cache) = CACHE.lock()
        && let Some(hit) = cache.get(&key)
    {
        return hit.clone();
    }

    let styled = tokenize(&lang, &code, dark);
    if let Ok(mut cache) = CACHE.lock() {
        if cache.len() >= CACHE_LIMIT {
            cache.clear();
        }
        cache.insert(key, styled.clone());
    }
    styled
}

/// The theme for one appearance.
///
/// Falls back to whichever theme the set happens to hold first rather than
/// failing: a window without code colours is better than a window that panics
/// because an embedded theme was renamed.
fn theme(dark: bool) -> &'static Theme {
    let name = if dark { DARK_THEME } else { LIGHT_THEME };
    THEMES
        .themes
        .get(name)
        .or_else(|| THEMES.themes.values().next())
        .expect("syntect ships at least one default theme")
}

/// The grammar for a fence's info string.
///
/// `None` means "render plain", which is also what an unknown language gets.
fn syntax_for(lang: &str) -> Option<&'static SyntaxReference> {
    let name = canonical(lang);
    SYNTAXES
        .find_syntax_by_token(name)
        .or_else(|| SYNTAXES.find_syntax_by_extension(name))
        .filter(|syntax| !syntax.hidden && syntax.name != "Plain Text")
}

/// Fence tokens people actually type, mapped to the grammar's name.
///
/// syntect matches a few of these by itself; the rest are short forms that would
/// otherwise fall through to plain text.
fn canonical(lang: &str) -> &str {
    let trimmed = lang.trim();
    match trimmed.to_ascii_lowercase().as_str() {
        "rs" => "rust",
        "ts" | "tsx" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "sh" | "zsh" | "shell" | "console" => "bash",
        "yml" => "yaml",
        "py" => "python",
        "md" => "markdown",
        "cc" | "hpp" => "c++",
        "cs" => "c#",
        "htm" => "html",
        "jsonc" => "json",
        _ => trimmed,
    }
}

/// Tokenizes `code` with `lang`'s grammar.
///
/// Returns nothing at all when the text cannot be tokenized cleanly, including
/// when the spans do not add up to the block's own length: a partial result
/// would colour the wrong characters, and plain text is always correct.
fn tokenize(lang: &str, code: &str, dark: bool) -> Styled {
    let Some(syntax) = syntax_for(lang) else {
        return Vec::new();
    };
    let mut highlighter = syntect::easy::HighlightLines::new(syntax, theme(dark));
    let mut styled = Vec::new();
    let mut offset = 0;
    for line in LinesWithEndings::from(code) {
        let Ok(spans) = highlighter.highlight_line(line, &SYNTAXES) else {
            return Vec::new();
        };
        for (style, text) in spans {
            let end = offset + text.len();
            if end > code.len() {
                return Vec::new();
            }
            styled.push((offset..end, convert(style)));
            offset = end;
        }
    }
    if offset != code.len() {
        return Vec::new();
    }
    styled
}

/// Turns one `syntect` style into the renderer's highlight style.
fn convert(style: syntect::highlighting::Style) -> HighlightStyle {
    HighlightStyle {
        color: Some(hsla(style.foreground)),
        font_weight: style
            .font_style
            .contains(ThemeFontStyle::BOLD)
            .then_some(FontWeight::BOLD),
        font_style: style
            .font_style
            .contains(ThemeFontStyle::ITALIC)
            .then_some(FontStyle::Italic),
        ..Default::default()
    }
}

/// Converts one theme colour, keeping its alpha.
fn hsla(color: syntect::highlighting::Color) -> Hsla {
    Hsla::from(rgba(
        ((color.r as u32) << 24)
            | ((color.g as u32) << 16)
            | ((color.b as u32) << 8)
            | color.a as u32,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(lang: &str, code: &str) -> CodeBlock {
        CodeBlock::from_code(code, Some(lang))
    }

    #[test]
    fn a_known_language_colours_more_than_one_token_kind() {
        let block = block("rust", "fn main() {\n    let answer = 42;\n}\n");
        let styled = styles(&block, false);
        assert!(!styled.is_empty(), "rust must produce styled ranges");

        let mut colours: Vec<Hsla> = styled.iter().filter_map(|(_, style)| style.color).collect();
        colours.dedup();
        assert!(
            colours.len() > 1,
            "a keyword and a literal must not share one colour: {colours:?}"
        );
    }

    #[test]
    fn an_unknown_language_renders_plain() {
        let block = block("not-a-language", "whatever\n");
        assert!(styles(&block, false).is_empty());
    }

    #[test]
    fn a_fence_without_a_language_renders_plain() {
        let block = CodeBlock::from_code("plain\n", None::<&str>);
        assert!(styles(&block, false).is_empty());
    }

    #[test]
    fn a_plain_text_fence_renders_plain() {
        let block = block("text", "just prose\n");
        assert!(styles(&block, false).is_empty());
    }

    #[test]
    fn ranges_address_only_the_block_and_never_split_a_character() {
        let code = "// 中文注释\nfn main() { let s = \"🎉\"; }\n";
        let block = block("rust", code);
        let styled = styles(&block, true);
        assert!(!styled.is_empty());
        for (range, _) in &styled {
            assert!(range.start <= range.end, "empty or inverted: {range:?}");
            assert!(range.end <= code.len(), "past the block: {range:?}");
            assert!(code.is_char_boundary(range.start), "{range:?}");
            assert!(code.is_char_boundary(range.end), "{range:?}");
        }
        // The spans cover the block exactly, so no character keeps the body colour.
        assert_eq!(styled.first().map(|(range, _)| range.start), Some(0));
        assert_eq!(styled.last().map(|(range, _)| range.end), Some(code.len()));
    }

    #[test]
    fn highlighting_never_rewrites_the_block() {
        let code = "fn main() {}\n";
        let block = block("rust", code);
        let _ = styles(&block, false);
        assert_eq!(block.code().as_ref(), code);
    }

    #[test]
    fn the_two_appearances_use_different_colours() {
        let block = block("rust", "// note\nfn main() {}\n");
        let light: Vec<Hsla> = styles(&block, false)
            .into_iter()
            .filter_map(|(_, style)| style.color)
            .collect();
        let dark: Vec<Hsla> = styles(&block, true)
            .into_iter()
            .filter_map(|(_, style)| style.color)
            .collect();
        assert_ne!(light, dark, "each appearance colours from its own theme");
    }

    #[test]
    fn a_short_fence_token_finds_its_grammar() {
        assert_eq!(canonical("rs"), "rust");
        assert_eq!(canonical(" TSX "), "typescript");
        assert_eq!(canonical("yml"), "yaml");
        assert!(syntax_for("rs").is_some(), "rs must resolve to a grammar");
        assert!(syntax_for("nonsense").is_none());
    }
}
