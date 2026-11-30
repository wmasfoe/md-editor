//! The YAML block at the top of a document.
//!
//! Locating it and putting it back are separate from showing it: the panel edits a
//! string, and this module decides which bytes of the document that string stands
//! for. Keeping it here means the rule is testable without a window, and the panel
//! cannot get the fences wrong.

use std::ops::Range;

/// The frontmatter a document starts with.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Frontmatter {
    /// The fences and their contents, up to but not including the blank line after.
    pub(crate) range: Range<usize>,
    /// The fence line's own text: `---` or `+++`.
    pub(crate) fence: String,
    /// Everything between the fences.
    pub(crate) yaml: String,
}

/// Finds the frontmatter at the start of `markdown`.
///
/// Only a block that opens the document counts, and only when a matching fence
/// closes it: a `---` later in the text is a thematic break.
pub(crate) fn locate(markdown: &str) -> Option<Frontmatter> {
    let opening_end = markdown.find('\n')?;
    let fence = markdown[..opening_end].trim_end_matches('\r').trim_end();
    if fence != "---" && fence != "+++" {
        return None;
    }

    let mut offset = opening_end + 1;
    while offset <= markdown.len() {
        let line_end = markdown[offset..]
            .find('\n')
            .map_or(markdown.len(), |index| offset + index);
        let line = markdown[offset..line_end].trim_end_matches('\r').trim_end();
        if line == fence {
            return Some(Frontmatter {
                range: 0..line_end,
                fence: fence.to_owned(),
                yaml: markdown[opening_end + 1..offset].to_owned(),
            });
        }
        if line_end == markdown.len() {
            break;
        }
        offset = line_end + 1;
    }
    None
}

/// Rewrites the document with `yaml` between the fences it already has.
///
/// Everything after the block is copied byte for byte: the panel edits the
/// metadata, and nothing else in the file is its business.
pub(crate) fn rebuild(markdown: &str, at: &Frontmatter, yaml: &str) -> String {
    let body = yaml.strip_suffix('\n').unwrap_or(yaml);
    let mut out = String::with_capacity(markdown.len() + body.len());
    out.push_str(&at.fence);
    out.push('\n');
    if !body.is_empty() {
        out.push_str(body);
        out.push('\n');
    }
    out.push_str(&at.fence);
    out.push_str(&markdown[at.range.end..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOC: &str = "---\ntitle: Notes\ncount: 3\n---\n\nBody\n";

    #[test]
    fn the_fences_and_their_contents_are_found() {
        let at = locate(DOC).expect("the document has frontmatter");
        assert_eq!(at.fence, "---");
        assert_eq!(at.yaml, "title: Notes\ncount: 3\n");
        assert_eq!(&DOC[at.range.clone()], "---\ntitle: Notes\ncount: 3\n---");
    }

    #[test]
    fn a_document_without_frontmatter_is_left_alone() {
        assert!(locate("# Title\n\nBody\n").is_none());
        // A rule in the body is a thematic break, not frontmatter.
        assert!(locate("Body\n\n---\n").is_none());
        // An unclosed fence is not frontmatter either.
        assert!(locate("---\ntitle: x\n").is_none());
    }

    #[test]
    fn the_other_fence_spelling_is_recognised() {
        let at = locate("+++\ntitle = \"x\"\n+++\nBody\n").expect("toml frontmatter");
        assert_eq!(at.fence, "+++");
        assert_eq!(at.yaml, "title = \"x\"\n");
    }

    #[test]
    fn rebuilding_replaces_only_the_block() {
        let at = locate(DOC).expect("frontmatter");
        let updated = rebuild(DOC, &at, "title: Renamed\n");
        assert_eq!(updated, "---\ntitle: Renamed\n---\n\nBody\n");
        assert!(updated.ends_with("\n\nBody\n"), "the body is untouched");
    }

    #[test]
    fn rebuilding_puts_the_fence_back_when_the_yaml_lost_its_newline() {
        let at = locate(DOC).expect("frontmatter");
        assert_eq!(
            rebuild(DOC, &at, "title: Renamed"),
            "---\ntitle: Renamed\n---\n\nBody\n"
        );
    }

    #[test]
    fn an_empty_yaml_leaves_an_empty_block() {
        let at = locate(DOC).expect("frontmatter");
        assert_eq!(rebuild(DOC, &at, ""), "---\n---\n\nBody\n");
    }
}
