//! Markdown source operations for the editor.
//!
//! The editing session owns source and history; this crate owns the document
//! model, the parsing that produces display blocks, and the pure operations a
//! host needs to edit Markdown. Parsing never serializes an AST over
//! user-authored source.
//!
//! Layout of the crate:
//!
//! - `document`: the source entity, its blocks and marks, and range-checked edits
//! - `parse`: Markdown in, flow blocks and inline marks out
//! - `inline`: emphasis delimiter handling
//! - `find`: search and replace over the source
//! - `metrics`: word, line and character counts
//! - `session`: the editing session, selection, history and commands
//! - `table_edit`, `table_navigation`: table structure and cell travel
//! - `text`, `word`: offset arithmetic and word boundaries

mod cjk;
mod document;
mod fence;
mod find;
mod inline;
pub mod links;
mod list_newline;
mod metrics;
mod parse;
pub mod session;
pub mod table_edit;
pub mod table_navigation;
pub mod text;
pub mod word;

pub use document::{
    BlockKind, EditError, InlineFormat, InlineMark, InlineMarkKind, MarkdownDocument, SourceBlock,
    SourceEdit, block_insert_markdown, is_valid_url,
};
pub use find::{FindOptions, find_matches, replace_all_matches, replace_single_match};
pub use metrics::{DocumentMetrics, calculate_document_metrics};
pub use parse::decode_character_reference;
