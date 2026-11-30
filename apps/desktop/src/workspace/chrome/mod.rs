//! Window chrome shared by the title bar, sidebar and modals.
//!
//! These pieces describe *what* the workspace shows; the render pass that
//! assembles them lives in `render`, and each surface with its own state lives
//! beside it: `title_bar`, `sidebar`, `drafts`. The menu-to-command mapping is
//! `host_command`.

mod drafts;
mod drop_banner;
mod frontmatter_panel;
mod host_command;
mod name_prompt;
mod render;
mod search_results;
mod sidebar;
mod tab_strip;
mod title_bar;

use std::sync::{Arc, LazyLock};

pub(super) use self::frontmatter_panel::FrontmatterPanel;
pub(super) use self::name_prompt::{NamePrompt, NamePromptKind};
use gpui_kit::*;

const TITLE_BAR_HEIGHT: Pixels = px(36.);
const SIDEBAR_FOOTER_HEIGHT: Pixels = px(38.);

static WELCOME_LOGO: LazyLock<Arc<Image>> = LazyLock::new(|| {
    Arc::new(Image::from_bytes(
        ImageFormat::Png,
        include_bytes!("../../../assets/welcome-logo.png").to_vec(),
    ))
});

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum DocumentMetricKind {
    #[default]
    Words,
    Lines,
    Characters,
}

pub(super) struct OutlineEntry {
    line: usize,
    level: u8,
    title: String,
}
