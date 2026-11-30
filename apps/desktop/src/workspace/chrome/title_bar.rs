//! The window title bar and the controls that live in it.

use gpui_kit::{
    assets::IconName,
    component::{
        Icon, Sizable, TitleBar,
        button::{Button, ButtonCustomVariant, ButtonVariants},
    },
    prelude::FluentBuilder as _,
    *,
};

use crate::APP_NAME;
use crate::appearance::Palette;
use crate::workspace::{FileAction, Workspace};

use super::{DocumentMetricKind, TITLE_BAR_HEIGHT};

pub(super) fn icon_button(
    id: &'static str,
    icon: IconName,
    label: &'static str,
    palette: Palette,
    cx: &App,
) -> Button {
    Button::new(id)
        .custom(
            ButtonCustomVariant::new(cx)
                .foreground(palette.muted)
                .hover(palette.hover)
                .active(palette.active),
        )
        .small()
        .size(px(28.))
        .rounded(px(6.))
        .icon(icon)
        .accessibility_label(label)
        .tooltip(label)
}

pub(super) fn open_folder_button(id: &'static str, cx: &mut Context<Workspace>) -> Button {
    Button::new(id)
        .ghost()
        .small()
        .h(px(32.))
        .label("Open Folder…")
        .on_click(cx.listener(|this, _, window, cx| this.open_folder(window, cx)))
}

impl Workspace {
    pub(super) fn title_bar(
        &self,
        sidebar_width: Option<Pixels>,
        palette: Palette,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> TitleBar {
        let title = if self.has_active_document {
            self.document_name().into_owned()
        } else {
            APP_NAME.into()
        };
        let dirty = self.has_active_document && self.dirty(cx);
        let metric_button = self.has_active_document.then(|| {
            let markdown = self.editor().read(cx).markdown();
            let metrics = inkpoint_editor_core::calculate_document_metrics(markdown);
            let label = match self.metric_kind {
                DocumentMetricKind::Words => format!("{} words", metrics.words),
                DocumentMetricKind::Lines => format!("{} lines", metrics.lines),
                DocumentMetricKind::Characters => format!("{} chars", metrics.characters),
            };
            Button::new("document-metric")
                .custom(
                    ButtonCustomVariant::new(cx)
                        .foreground(palette.muted)
                        .hover(palette.hover)
                        .active(palette.active),
                )
                .small()
                .h(px(24.))
                .rounded(px(6.))
                .px_2()
                .text_size(px(12.))
                .label(label)
                .tooltip("Switch between words, lines and characters")
                .on_click(cx.listener(|this, _, _, cx| {
                    this.metric_kind = match this.metric_kind {
                        DocumentMetricKind::Words => DocumentMetricKind::Lines,
                        DocumentMetricKind::Lines => DocumentMetricKind::Characters,
                        DocumentMetricKind::Characters => DocumentMetricKind::Words,
                    };
                    cx.notify();
                }))
        });
        let controls_width = if self.has_active_document {
            px(180.)
        } else {
            px(88.)
        };
        let sidebar_toggle = icon_button(
            "sidebar-toggle",
            if self.sidebar_visible {
                IconName::PanelLeftClose
            } else {
                IconName::PanelLeftOpen
            },
            if self.sidebar_visible {
                "Hide sidebar"
            } else {
                "Show sidebar"
            },
            palette,
            cx,
        )
        .on_click(cx.listener(|this, _, _, cx| {
            this.sidebar_visible = !this.sidebar_visible;
            cx.notify();
        }));
        let mode = (self.has_active_document && !self.sidebar_visible)
            .then(|| self.mode_button(palette, cx));
        let settings = (!self.sidebar_visible).then(|| Self::settings_button(palette, cx));

        TitleBar::new()
            .h(TITLE_BAR_HEIGHT)
            .pl_0()
            .bg(if self.sidebar_visible {
                palette.sidebar
            } else {
                palette.surface
            })
            .border_color(palette.border)
            .on_close_window(cx.listener(|this, _, window, cx| {
                this.file_action(FileAction::Close, window, cx);
            }))
            .child(
                div()
                    .flex()
                    .size_full()
                    .when_some(sidebar_width, |bar, width| {
                        // Keep the divider aligned with the sidebar even with the kit's fullscreen inset.
                        let fullscreen_inset = if window.is_fullscreen() {
                            window.rem_size() * 0.75
                        } else {
                            px(0.)
                        };
                        bar.child(
                            div()
                                .w(width - fullscreen_inset)
                                .h_full()
                                .flex_shrink_0()
                                .border_r_1()
                                .border_color(palette.border)
                                .bg(palette.sidebar),
                        )
                    })
                    .child(
                        div()
                            .flex()
                            .min_w_0()
                            .flex_1()
                            .items_center()
                            .bg(palette.surface)
                            .gap_2()
                            .px_2()
                            .child(div().w(controls_width).flex_shrink_0())
                            .child(
                                div()
                                    .flex()
                                    .flex_1()
                                    .min_w_0()
                                    .justify_center()
                                    .items_center()
                                    .gap_2()
                                    .text_size(px(13.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(palette.text)
                                    .when(self.has_active_document, |title| {
                                        title.child(
                                            Icon::new(IconName::FileText)
                                                .size(px(14.))
                                                .text_color(palette.muted),
                                        )
                                    })
                                    .child(div().truncate().child(title))
                                    .when(dirty, |title| {
                                        title.child(div().text_color(palette.muted).child("*"))
                                    }),
                            )
                            .child(
                                div()
                                    .w(controls_width)
                                    .flex_shrink_0()
                                    .flex()
                                    .items_center()
                                    .justify_end()
                                    .gap_1()
                                    .children(metric_button)
                                    .children(mode)
                                    .children(settings)
                                    .child(sidebar_toggle),
                            ),
                    ),
            )
    }

    pub(super) fn settings_button(palette: Palette, cx: &App) -> Button {
        icon_button(
            "open-settings",
            IconName::Settings,
            "Settings…",
            palette,
            cx,
        )
        .on_click(|_, _, cx| crate::settings::open(cx))
    }

    pub(super) fn mode_button(&self, palette: Palette, cx: &mut Context<Self>) -> Button {
        let source_mode = self.editor().read(cx).source_mode();
        let (icon, label, mode) = if source_mode {
            (
                IconName::FileCode,
                "Switch to Rendered Markdown",
                "Markdown Source",
            )
        } else {
            (IconName::BookOpen, "Switch to Markdown Source", "Typeset")
        };

        let button = icon_button("editor-mode-toggle", icon, label, palette, cx).on_click(
            cx.listener(|this, _, window, cx| {
                this.editor().update(cx, |editor, cx| {
                    editor.toggle_source_mode(cx);
                    editor.focus(window, cx);
                });
            }),
        );
        if self.sidebar_visible {
            // The expanded sidebar has room to display the current mode.
            button.w_auto().px_2().label(mode)
        } else {
            button
        }
    }
}
