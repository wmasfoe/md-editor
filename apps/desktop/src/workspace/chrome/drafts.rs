//! Draft recovery: the restore banner and the preview modal.

use gpui_kit::{
    assets::IconName,
    component::{
        Icon, Sizable,
        button::{Button, ButtonVariants},
    },
    *,
};

use crate::appearance::Palette;
use crate::workspace::Workspace;

impl Workspace {
    pub(super) fn draft_recovery_banner(
        &self,
        palette: Palette,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let draft = self.pending_draft.as_ref()?;
        let time_str = {
            let secs = draft.last_modified_at / 1000;
            let mins = (secs / 60) % 60;
            let hours = (secs / 3600) % 24;
            format!("{hours:02}:{mins:02}")
        };
        let message =
            format!("An unsaved local draft of this document was found (saved {time_str}).");
        let is_dark = gpui_kit::component::theme::Theme::global(cx).is_dark();
        let (banner_bg, banner_border) = if is_dark {
            (rgb(0x2d1f04), rgb(0x523405))
        } else {
            (rgb(0xfef3c7), rgb(0xfcd34d))
        };

        Some(
            div()
                .id("draft-recovery-banner")
                .flex()
                .items_center()
                .justify_between()
                .px_4()
                .py_2()
                .text_xs()
                .bg(banner_bg)
                .border_b_1()
                .border_color(banner_border)
                .text_color(palette.text)
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            Icon::new(IconName::FileText)
                                .size(px(14.))
                                .text_color(rgb(0xf59e0b)),
                        )
                        .child(message),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            Button::new("preview-draft")
                                .ghost()
                                .small()
                                .label("Preview draft")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.draft_preview_open = true;
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("discard-draft")
                                .ghost()
                                .small()
                                .label("Discard draft")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.discard_pending_draft(cx);
                                })),
                        )
                        .child(
                            Button::new("restore-draft")
                                .primary()
                                .small()
                                .label("Restore draft")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.restore_pending_draft(window, cx);
                                })),
                        ),
                )
                .into_any_element(),
        )
    }

    pub(super) fn draft_preview_modal(
        &self,
        palette: Palette,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        if !self.draft_preview_open {
            return None;
        }
        let draft = self.pending_draft.as_ref()?;
        let draft_content = draft.draft_content.clone();

        Some(
            div()
                .id("draft-preview-modal-backdrop")
                .absolute()
                .inset_0()
                .flex()
                .items_center()
                .justify_center()
                .bg(gpui::black().opacity(0.4))
                .child(
                    div()
                        .id("draft-preview-modal")
                        .w(px(640.))
                        .max_h(px(520.))
                        .flex()
                        .flex_col()
                        .rounded_xl()
                        .border_1()
                        .border_color(palette.border)
                        .bg(palette.surface)
                        .shadow_lg()
                        .overflow_hidden()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .border_b_1()
                                .border_color(palette.border)
                                .px_4()
                                .py_3()
                                .child(
                                    div()
                                        .text_sm()
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(palette.text)
                                        .child("Unsaved draft preview"),
                                )
                                .child(
                                    Button::new("close-draft-preview-x")
                                        .ghost()
                                        .small()
                                        .label("✕")
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.draft_preview_open = false;
                                            cx.notify();
                                        })),
                                ),
                        )
                        .child(
                            div()
                                .id("draft-preview-content")
                                .flex_1()
                                .min_h(px(200.))
                                .max_h(px(380.))
                                .overflow_y_scroll()
                                .p_4()
                                .font_family("monospace")
                                .text_xs()
                                .text_color(palette.text)
                                .bg(palette.sidebar)
                                .child(draft_content),
                        )
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_end()
                                .gap_2()
                                .border_t_1()
                                .border_color(palette.border)
                                .px_4()
                                .py_3()
                                .child(
                                    Button::new("close-draft-preview")
                                        .ghost()
                                        .small()
                                        .label("Close")
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.draft_preview_open = false;
                                            cx.notify();
                                        })),
                                )
                                .child(
                                    Button::new("restore-draft-modal")
                                        .primary()
                                        .small()
                                        .label("Restore this draft")
                                        .on_click(cx.listener(|this, _, window, cx| {
                                            this.restore_pending_draft(window, cx);
                                        })),
                                ),
                        ),
                )
                .into_any_element(),
        )
    }
}
