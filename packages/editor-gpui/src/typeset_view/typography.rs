//! Host-controlled typography for the editor view.

use std::path::PathBuf;

use super::links::opens_externally;
use gpui_kit::base::text::editor_host::RenderContext;
use gpui_kit::prelude::*;
use gpui_kit::{App, SharedString};

/// The body font size a document lays out at.
pub(super) const BODY_FONT_SIZE: f32 = 17.;

/// Host-controlled typography, independent of the document and its selection.
#[derive(Clone, Debug, PartialEq)]
pub struct TypesetTypography {
    pub body_font_size: f32,
    pub prose_font_family: String,
    pub code_font_family: String,
}

impl Default for TypesetTypography {
    fn default() -> Self {
        Self {
            body_font_size: BODY_FONT_SIZE,
            prose_font_family: String::new(),
            code_font_family: String::new(),
        }
    }
}

impl TypesetTypography {
    /// Builds the render context, including local image resolution.
    ///
    /// `document_directory` is the folder of the active document. A relative
    /// image reference is relative to *that*, so the resolver turns it into a
    /// local path and the renderer reads the file directly. Without it the
    /// reference reaches the renderer as a URI and is fetched over HTTP, which is
    /// the audited defect: the PNG was on disk and the preview was empty.
    pub(super) fn render_context(
        &self,
        cx: &App,
        document_directory: Option<PathBuf>,
    ) -> RenderContext {
        let mut context = RenderContext::from_app(cx);
        if !self.code_font_family.is_empty() {
            let family: SharedString = self.code_font_family.clone().into();
            let style = context.style().clone();
            let code_block = style.code_block().clone().font_family(family.clone());
            let inline_code = style.inline_code_style().clone().font_family(family);
            context = context.with_style(
                style
                    .with_code_block(code_block)
                    .with_inline_code_style(inline_code),
            );
        }
        // In-document anchors are the editor's own business. The renderer's default
        // is to hand *every* link target to `App::open_url`, so following a
        // `#heading` link both jumped in the document and asked LaunchServices to
        // open `#heading` — which is not a URL, so macOS raised a modal
        // `应用程序无法打开。-50` on every anchor click. Anything that is not a
        // bare fragment keeps the previous behaviour.
        context = context.on_link_click(|url, _event, _window, cx| {
            if opens_externally(url) {
                cx.open_url(url);
            }
        });
        // Code blocks are coloured from a theme that follows the window
        // appearance, so the highlighter is told which one to use rather than
        // discovering it per block.
        let dark = gpui_kit::component::theme::Theme::global(cx).is_dark();
        context =
            context.with_code_block_highlighter(move |block| crate::highlight::styles(block, dark));
        // Remote and inline sources keep the default resolution: only a local
        // reference is turned into a path.
        context.with_image_source(move |uri| {
            match crate::image_source::local_image_path(uri.as_ref(), document_directory.as_deref())
            {
                Some(path) => gpui_kit::ImageSource::Resource(gpui_kit::Resource::Path(
                    std::sync::Arc::from(path.as_path()),
                )),
                None => gpui_kit::ImageSource::Resource(gpui_kit::Resource::Uri(uri.clone())),
            }
        })
    }
}
