//! Document find and replace over the Markdown source.
//!
//! Matches are UTF-8 byte ranges into the source, because that is what an
//! edit transaction takes. The view decides how to present them.

use std::ops::Range;

use crate::document::SourceEdit;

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
