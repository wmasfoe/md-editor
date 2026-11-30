//! The window frame: title bar, sidebar, status bar and modals.

use inkpoint_editor_gpui::HostCommand;

use gpui_kit::{
    component::{Sizable, button::Button},
    prelude::FluentBuilder as _,
    *,
};

use crate::appearance::Palette;
use crate::workspace::{
    CloseDocument, CloseTab, ContinueWithLocalAi, DismissOverlay, EditFrontmatter, FileAction,
    FindInFiles, MoveToTrash, NewDocument, NewDocumentHere, NewFolderHere, NextTab, OpenDocument,
    OpenFolder, OpenMostRecent, PreviousTab, RefreshFolder, RenameEntry, RevealInFinder, SaveAs,
    SaveDocument, ToggleHtmlPreview, Workspace, ZoomIn, ZoomOut, ZoomReset,
};

use super::host_command::host_command;

impl Render for Workspace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let palette = Palette::for_app(cx);
        let sidebar_width = self.sidebar_visible.then(|| {
            let width = window.viewport_size().width.as_f32() * 0.32;
            px(width.clamp(200., 272.))
        });
        let title_bar = self.title_bar(sidebar_width, palette, window, cx);
        let sidebar = sidebar_width.map(|width| self.sidebar(width, palette, cx));
        let banner = self.draft_recovery_banner(palette, cx);
        let drop_banner = super::drop_banner::banner(self, palette);
        let preview_modal = self.draft_preview_modal(palette, cx);
        let name_overlay = super::name_prompt::overlay(self, palette, cx);
        let tab_strip = super::tab_strip::tab_strip(self, palette, cx);
        let search_overlay = super::search_results::overlay(self, palette, cx);
        let frontmatter_overlay = super::frontmatter_panel::overlay(self, palette, cx);
        let content = if self.has_active_document {
            div()
                .flex()
                .flex_col()
                .size_full()
                .children(banner)
                .children(drop_banner)
                .child(self.editor().clone().into_any_element())
                .into_any_element()
        } else {
            // The native child view is only mounted once a document is ready to edit.
            self.welcome(palette, cx).into_any_element()
        };

        let suggestion = self.suggestion.as_ref().map(|suggestion| {
            div()
                .id("suggestion")
                .flex()
                .flex_col()
                .gap_2()
                .px_4()
                .py_3()
                .max_h(px(200.))
                .overflow_y_scroll()
                .border_t_1()
                .border_color(palette.border)
                .child(suggestion.text.clone())
                .child(
                    div()
                        .flex()
                        .gap_2()
                        .child(Button::new("accept").small().label("Insert").on_click(
                            cx.listener(|this, _, window, cx| this.accept_completion(window, cx)),
                        ))
                        .child(Button::new("dismiss").small().label("Dismiss").on_click(
                            cx.listener(|this, _, _, cx| {
                                this.suggestion = None;
                                this.message("Suggestion dismissed", cx);
                            }),
                        )),
                )
        });

        div()
            .key_context("Inkpoint")
            .track_focus(&self.welcome_focus)
            .size_full()
            .flex()
            .flex_col()
            .bg(palette.surface)
            .text_color(palette.text)
            .on_action(cx.listener(|this, _: &NewDocument, window, cx| {
                this.file_action(FileAction::New, window, cx)
            }))
            .on_action(cx.listener(|this, _: &OpenDocument, window, cx| {
                this.file_action(FileAction::Open, window, cx)
            }))
            .on_action(cx.listener(|this, _: &OpenFolder, window, cx| this.open_folder(window, cx)))
            .on_action(
                cx.listener(|this, _: &SaveDocument, window, cx| {
                    this.save(false, None, window, cx)
                }),
            )
            .on_action(
                cx.listener(|this, _: &SaveAs, window, cx| this.save(true, None, window, cx)),
            )
            .on_action(cx.listener(|this, _: &CloseDocument, window, cx| {
                this.file_action(FileAction::Close, window, cx)
            }))
            .on_action(cx.listener(|this, _: &ContinueWithLocalAi, window, cx| {
                this.request_completion(window, cx)
            }))
            .on_action(cx.listener(|this, _: &NewDocumentHere, window, cx| {
                if let Some(directory) = this.target_directory(cx) {
                    this.begin_name_prompt(
                        crate::workspace::NamePromptKind::NewDocument { directory },
                        window,
                        cx,
                    );
                }
            }))
            .on_action(cx.listener(|this, _: &NewFolderHere, window, cx| {
                if let Some(directory) = this.target_directory(cx) {
                    this.begin_name_prompt(
                        crate::workspace::NamePromptKind::NewDirectory { directory },
                        window,
                        cx,
                    );
                }
            }))
            .on_action(cx.listener(|this, _: &RenameEntry, window, cx| {
                if let Some(path) = this.selected_folder_path(cx) {
                    this.begin_name_prompt(
                        crate::workspace::NamePromptKind::Rename { path },
                        window,
                        cx,
                    );
                }
            }))
            .on_action(cx.listener(|this, _: &EditFrontmatter, window, cx| {
                this.edit_frontmatter(window, cx)
            }))
            .on_action(cx.listener(|this, _: &OpenMostRecent, window, cx| {
                match this.recent_documents().first().cloned() {
                    Some(path) => this.open_path(path, window, cx),
                    None => this.message("No documents have been opened yet.", cx),
                }
            }))
            .on_action(cx.listener(|this, _: &ToggleHtmlPreview, _, cx| {
                this.editor().update(cx, |editor, cx| {
                    let next = !editor.html_preview();
                    editor.set_html_preview(next, cx);
                });
            }))
            .on_action(
                cx.listener(|this, _: &FindInFiles, window, cx| this.find_in_files(window, cx)),
            )
            .on_action(cx.listener(|this, _: &DismissOverlay, _, cx| this.dismiss_overlay(cx)))
            .on_action(cx.listener(|this, _: &ZoomIn, _, cx| this.zoom(Some(true), cx)))
            .on_action(cx.listener(|this, _: &ZoomOut, _, cx| this.zoom(Some(false), cx)))
            .on_action(cx.listener(|this, _: &ZoomReset, _, cx| this.zoom(None, cx)))
            .on_action(
                cx.listener(|this, _: &CloseTab, window, cx| this.close_active_tab(window, cx)),
            )
            .on_action(
                cx.listener(|this, _: &NextTab, window, cx| this.cycle_tab(true, window, cx)),
            )
            .on_action(
                cx.listener(|this, _: &PreviousTab, window, cx| this.cycle_tab(false, window, cx)),
            )
            .on_action(
                cx.listener(|this, _: &RefreshFolder, window, cx| this.refresh_folder(window, cx)),
            )
            .on_action(cx.listener(|this, _: &RevealInFinder, _, cx| {
                if let Some(path) = this.selected_folder_path(cx) {
                    this.reveal_entry(&path, cx);
                }
            }))
            .on_action(cx.listener(|this, _: &MoveToTrash, window, cx| {
                if let Some(path) = this.selected_folder_path(cx) {
                    this.request_delete(path, window, cx);
                }
            }))
            .on_action(cx.listener(|this, command: &HostCommand, window, cx| {
                if *command == HostCommand::ToggleOutline {
                    this.show_outline(cx);
                } else if this.has_active_document
                    && let Some(mapped) = host_command(*command)
                {
                    this.editor()
                        .update(cx, |editor, cx| editor.execute_command(mapped, window, cx));
                    // A rejected command used to fail silently: the menu click did
                    // nothing and the user had no way to know why.
                    let error = this.editor().read(cx).last_error().map(ToString::to_string);
                    if let Some(error) = error {
                        this.message(error, cx);
                    }
                }
            }))
            .child(title_bar)
            .children(tab_strip)
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_h_0()
                    .children(sidebar)
                    .child(div().flex_1().min_w_0().h_full().child(content)),
            )
            .children(suggestion)
            .children(preview_modal)
            .children(name_overlay)
            .children(search_overlay)
            .children(frontmatter_overlay)
            // External files arrive as a gpui drag of `ExternalPaths`; the root
            // element is the whole window, so a drop anywhere lands here. The
            // hover events are the same drag before the user commits, which is
            // what lets the window say what it would do.
            .on_drag_move(cx.listener(
                |this, event: &gpui_kit::DragMoveEvent<gpui_kit::ExternalPaths>, _, cx| {
                    // Copied out first: the drag lives in `cx`, and the update
                    // below needs it mutably.
                    let paths = event.drag(cx).clone();
                    this.track_drop_hint(&paths, cx);
                },
            ))
            .on_file_drop_exit(cx.listener(|this, _, _, cx| this.clear_drop_hint(cx)))
            .on_drop(
                cx.listener(|this, paths: &gpui_kit::ExternalPaths, window, cx| {
                    this.handle_external_drop(paths, window, cx);
                }),
            )
            .when(
                !matches!(self.status.as_ref(), "Ready" | "Saved" | "Opened folder"),
                |this| {
                    this.child(
                        div()
                            .px_4()
                            .py_1()
                            .border_t_1()
                            .border_color(palette.border)
                            .text_xs()
                            .text_color(palette.muted)
                            .child(self.status.clone()),
                    )
                },
            )
    }
}
