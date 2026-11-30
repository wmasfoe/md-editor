//! The file tree, the outline and the welcome screen.

use gpui_kit::{
    assets::IconName,
    component::{
        Disableable, Icon, Sizable,
        button::{Button, ButtonVariants},
        list::ListItem,
        tree::tree,
    },
    prelude::FluentBuilder as _,
    *,
};

use crate::appearance::Palette;
use crate::folder::EntryKind;
use crate::workspace::file_menu;
use crate::workspace::{FileAction, SidebarTab, Workspace};

use super::title_bar::{icon_button, open_folder_button};
use super::{OutlineEntry, SIDEBAR_FOOTER_HEIGHT, WELCOME_LOGO};
use inkpoint_editor_core::{BlockKind, MarkdownDocument, SourceBlock};

impl Workspace {
    pub(super) fn sidebar(
        &mut self,
        width: Pixels,
        palette: Palette,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let files = self.sidebar_tab == SidebarTab::Files;
        let (title, icon, switch_to) = if files {
            ("Files", IconName::Folder, "Show document outline")
        } else {
            ("Outline", IconName::Menu, "Show files")
        };
        let switch_tab = icon_button("sidebar-tab", icon, switch_to, palette, cx).on_click(
            cx.listener(move |this, _, _, cx| {
                this.sidebar_tab = if files {
                    SidebarTab::Outline
                } else {
                    SidebarTab::Files
                };
                cx.notify();
            }),
        );
        let open_folder = icon_button(
            "sidebar-open-folder",
            IconName::FolderOpen,
            "Open Folder…",
            palette,
            cx,
        )
        .disabled(self.file_busy)
        .on_click(cx.listener(|this, _, window, cx| this.open_folder(window, cx)));
        let content = if !files {
            self.outline_rows(palette, cx).into_any_element()
        } else if self.folder_loaded {
            self.folder_tree(palette, cx).into_any_element()
        } else {
            div()
                .flex()
                .flex_col()
                .items_start()
                .gap_2()
                .px_4()
                .py_4()
                .text_size(px(13.))
                .text_color(palette.muted)
                .child("No folder is open")
                .child(
                    open_folder_button("open-folder", cx)
                        .secondary()
                        .icon(IconName::FolderOpen)
                        .disabled(self.file_busy),
                )
                .into_any_element()
        };
        let mode = self
            .has_active_document
            .then(|| self.mode_button(palette, cx));

        div()
            .w(width)
            .h_full()
            .flex()
            .flex_col()
            .flex_shrink_0()
            .border_r_1()
            .border_color(palette.border)
            .bg(palette.sidebar)
            .child(
                div()
                    .h(px(40.))
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .gap_2()
                    .border_b_1()
                    .border_color(palette.border)
                    .px_2()
                    .child(switch_tab)
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_center()
                            .text_size(px(13.))
                            .font_weight(FontWeight::MEDIUM)
                            .child(title),
                    )
                    .child(if files {
                        open_folder.into_any_element()
                    } else {
                        div().w(px(28.)).into_any_element()
                    }),
            )
            .child(div().flex_1().min_h_0().child(content))
            .child(
                div()
                    .h(SIDEBAR_FOOTER_HEIGHT)
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .justify_between()
                    .border_t_1()
                    .border_color(palette.border)
                    .px_2()
                    .child(div().children(mode))
                    .child(Self::settings_button(palette, cx)),
            )
            .into_any_element()
    }

    pub(super) fn folder_tree(&self, palette: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        let owner = cx.weak_entity();
        let active_path = self.document().path.clone();
        let menu_owner = cx.weak_entity();
        let menu_rows = self.folder_rows.clone();
        tree(&self.folder, move |index, entry, _, _, _| {
            let item = entry.item();
            let is_folder = entry.is_folder() || entry.is_root();
            let is_current = active_path
                .as_ref()
                .is_some_and(|path| path.to_string_lossy() == item.id.as_ref());
            let icon = if is_folder {
                if entry.is_expanded() {
                    IconName::FolderOpen
                } else {
                    IconName::Folder
                }
            } else {
                IconName::FileText
            };
            let row = ListItem::new(index)
                .h(px(28.))
                .rounded_md()
                .pl(px(4. + entry.depth() as f32 * 14.))
                .pr_2()
                .when(is_current, |row| row.bg(palette.active))
                .accessibility_label(item.label.clone())
                .child(
                    div()
                        .flex()
                        .min_w_0()
                        .items_center()
                        .gap_1p5()
                        .child(
                            div()
                                .w(px(12.))
                                .flex_shrink_0()
                                .when(is_folder, |indicator| {
                                    indicator.child(
                                        Icon::new(if entry.is_expanded() {
                                            IconName::ChevronDown
                                        } else {
                                            IconName::ChevronRight
                                        })
                                        .size(px(12.))
                                        .text_color(palette.muted),
                                    )
                                }),
                        )
                        .child(Icon::new(icon).size(px(15.)).text_color(palette.muted))
                        .child(
                            div()
                                .truncate()
                                .text_size(px(13.))
                                .when(is_current || entry.is_root(), |label| {
                                    label.font_weight(FontWeight::MEDIUM)
                                })
                                .child(item.label.clone()),
                        ),
                );
            if is_folder {
                return row;
            }
            let id = item.id.clone();
            let owner = owner.clone();
            row.on_click(move |_, window, cx| {
                if let Some(workspace) = owner.upgrade() {
                    workspace.update(cx, |this, cx| {
                        let Some((path, kind)) = this.folder_rows.get(&id).cloned() else {
                            return;
                        };
                        match kind {
                            // A document replaces whatever is open.
                            EntryKind::Markdown => {
                                if this.document().path.as_ref() != Some(&path) {
                                    this.open_path(path, window, cx);
                                }
                            }
                            // Anything else is not ours to edit; showing it in
                            // Finder is what the row can usefully do.
                            EntryKind::Other => this.reveal_entry(&path, cx),
                            EntryKind::Directory => {}
                        }
                    });
                }
            })
        })
        // The context menu acts on the row under the pointer. The File menu acts on
        // the selected row, which is not the same thing once the pointer has left
        // to reach the menu bar.
        .context_menu(move |_, entry, menu, _, _| {
            let id = entry.item().id.clone();
            let Some((path, kind)) = menu_rows.get(&id).cloned() else {
                return menu;
            };
            let is_root = entry.is_root();
            let mut menu = menu;
            for action in file_menu::actions_for(kind, is_root) {
                if file_menu::separator_before(action) {
                    menu = menu.separator();
                }
                let path = path.clone();
                let owner = menu_owner.clone();
                menu = menu.item(
                    gpui_kit::component::menu::PopupMenuItem::new(file_menu::label(action))
                        .on_click(move |_, window, cx| {
                            if let Some(workspace) = owner.upgrade() {
                                let path = path.clone();
                                workspace.update(cx, |this, cx| {
                                    this.run_entry_action(action, path, window, cx)
                                });
                            }
                        }),
                );
            }
            menu
        })
        .p_2()
    }

    pub(super) fn welcome(&self, palette: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .size_full()
            .flex()
            .items_center()
            .justify_center()
            .px_6()
            .pb_8()
            .child(
                div()
                    .w_full()
                    .max_w(px(620.))
                    .flex()
                    .flex_col()
                    .items_start()
                    .child(img(WELCOME_LOGO.clone()).size(px(40.)).rounded(px(10.)))
                    .child(
                        div()
                            .mt_5()
                            .text_size(px(13.))
                            .text_color(palette.muted)
                            .child("A local-first Markdown editor"),
                    )
                    .child(
                        div()
                            .mt_1()
                            .text_size(px(28.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("Start with a document"),
                    )
                    .child(
                        div()
                            .mt_5()
                            .flex()
                            .flex_wrap()
                            .items_center()
                            .gap_2()
                            .child(
                                Button::new("new-document")
                                    .primary()
                                    .bg(palette.primary_fill)
                                    .small()
                                    .h(px(32.))
                                    .rounded(px(6.))
                                    .label("New Document")
                                    .disabled(self.file_busy)
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.file_action(FileAction::New, window, cx);
                                    })),
                            )
                            .child(
                                Button::new("open-document")
                                    .ghost()
                                    .small()
                                    .h(px(32.))
                                    .label("Open File…")
                                    .disabled(self.file_busy)
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.file_action(FileAction::Open, window, cx);
                                    })),
                            )
                            .child(
                                open_folder_button("welcome-open-folder", cx)
                                    .disabled(self.file_busy),
                            ),
                    )
                    .when(!self.recent_documents().is_empty(), |column| {
                        column.child(self.recent_list(palette, cx))
                    }),
            )
    }

    /// The documents opened lately, newest first.
    ///
    /// Offered on the welcome screen because that is where a user with nothing
    /// open is deciding what to work on.
    fn recent_list(&self, palette: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        let owner = cx.weak_entity();
        div()
            .mt_6()
            .flex()
            .flex_col()
            .gap_1()
            .child(
                div()
                    .text_size(px(11.))
                    .text_color(palette.muted)
                    .child("Recent"),
            )
            .children(
                self.recent_documents()
                    .iter()
                    .enumerate()
                    .map(|(index, path)| {
                        let label = path
                            .file_name()
                            .map(|name| name.to_string_lossy().into_owned())
                            .unwrap_or_else(|| path.to_string_lossy().into_owned());
                        let folder = path
                            .parent()
                            .map(|parent| parent.to_string_lossy().into_owned())
                            .unwrap_or_default();
                        let path = path.clone();
                        let owner = owner.clone();
                        div()
                            .id(("recent", index))
                            .flex()
                            .items_center()
                            .gap_2()
                            .px_2()
                            .py_1()
                            .rounded_md()
                            .cursor_pointer()
                            .hover(|row| row.bg(palette.hover))
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .text_color(palette.text)
                                    .child(label),
                            )
                            .child(
                                div()
                                    .truncate()
                                    .text_size(px(11.))
                                    .text_color(palette.muted)
                                    .child(folder),
                            )
                            .on_click(move |_, window, cx| {
                                if let Some(workspace) = owner.upgrade() {
                                    let path = path.clone();
                                    workspace
                                        .update(cx, |this, cx| this.open_path(path, window, cx));
                                }
                            })
                    }),
            )
    }

    pub(super) fn outline_rows(
        &mut self,
        palette: Palette,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let editor = self.editor().read(cx);
        let revision = editor.revision();
        if self
            .outline
            .as_ref()
            .is_none_or(|(cached, _)| *cached != revision)
        {
            let document = MarkdownDocument::new(editor.markdown());
            let mut entries = Vec::new();
            if let Ok(blocks) = document.blocks() {
                let mut line_start = 0;
                let mut line = 1;
                collect_headings(
                    document.source(),
                    blocks,
                    &mut line_start,
                    &mut line,
                    &mut entries,
                );
            }
            self.outline = Some((revision, entries));
        }
        let entries = self
            .outline
            .as_ref()
            .map(|(_, entries)| entries.as_slice())
            .unwrap_or_default();
        div()
            .id("document-outline")
            .h_full()
            .overflow_y_scroll()
            .p_2()
            .when(entries.is_empty(), |this| {
                this.child(
                    div()
                        .px_2()
                        .py_3()
                        .text_size(px(13.))
                        .text_color(palette.muted)
                        .child("No headings in this document."),
                )
            })
            .children(entries.iter().enumerate().map(|(index, entry)| {
                let line = entry.line;
                ListItem::new(index)
                    .rounded_md()
                    .h(px(28.))
                    .pl(px(8. + f32::from(entry.level.saturating_sub(1)) * 12.))
                    .accessibility_label(entry.title.clone())
                    .child(div().truncate().text_sm().child(entry.title.clone()))
                    .on_click(cx.listener(move |this, _, _window, cx| {
                        this.editor()
                            .update(cx, |editor, cx| editor.seek_line(line, cx));
                    }))
            }))
    }
}

pub(super) fn collect_headings(
    source: &str,
    blocks: Vec<SourceBlock>,
    line_start: &mut usize,
    line: &mut usize,
    entries: &mut Vec<OutlineEntry>,
) {
    for block in blocks {
        if let BlockKind::Heading { level } = block.kind
            && let Some(title) = source.get(block.content_range)
        {
            let start = block.range.start;
            *line += source.as_bytes()[*line_start..start]
                .iter()
                .filter(|&&byte| byte == b'\n')
                .count();
            *line_start = start;
            entries.push(OutlineEntry {
                line: *line,
                level,
                title: title.trim().to_owned(),
            });
        }
        collect_headings(source, block.children, line_start, line, entries);
    }
}
