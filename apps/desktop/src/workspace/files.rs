//! Opening, closing and following links between documents.
//!
//! Every path here answers one question: what does the user's input address, and
//! which capability does it need. Opening a file, following a link and pasting an
//! image all funnel into the same committed-editor guard so an in-flight snapshot
//! cannot be split by a second action.

use std::path::PathBuf;

use gpui_kit::*;

use super::{FileAction, SidebarTab, Workspace};

use inkpoint_editor_gpui::LinkAction;

use crate::document::Document;
use crate::folder::FolderEntry;

impl Workspace {
    pub(super) fn file_action(
        &mut self,
        action: FileAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.with_committed_editor(window, cx, move |this, window, cx| {
            this.file_action_from_snapshot(action, window, cx);
        });
    }

    /// Runs an action when the editor has committed its current composition.
    pub(super) fn with_committed_editor(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        action: impl FnOnce(&mut Self, &mut Window, &mut Context<Self>),
    ) {
        if self.file_busy {
            return;
        }
        if self.editor.read(cx).composing() {
            self.message("Finish the current text composition before continuing.", cx);
            return;
        }
        action(self, window, cx);
    }

    pub(super) fn file_action_from_snapshot(
        &mut self,
        action: FileAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.dirty(cx) {
            self.run_file_action(action, window, cx);
            return;
        }

        // Persist the unsaved edits *before* asking what to do with them.
        //
        // The hot-exit session used to be written only from `on_window_should_close`
        // and `on_app_quit`, and this prompt is reached through the file-action path
        // without either running — so a dirty document could sit behind the prompt
        // with nothing on disk. Measured: three quit routes (AppleScript quit, Cmd-Q,
        // Cmd-W) each showed the prompt and wrote no `session.json`, while
        // `session::save_to` does write for a dirty path-ful document.
        self.save_hot_exit_session(cx);

        self.file_busy = true;
        let answer = window.prompt(
            PromptLevel::Warning,
            "Keep your changes?",
            Some("Save this document before continuing, or discard the unsaved edits."),
            &["Save", "Discard Changes", "Cancel"],
            cx,
        );
        cx.spawn_in(window, async move |workspace, cx| {
            let answer = answer.await;
            let _ = workspace.update_in(cx, |this, window, cx| {
                this.file_busy = false;
                match answer {
                    Ok(0) => this.save(false, Some(action), window, cx),
                    Ok(1) => {
                        // Discarded on purpose, so the hot-exit copy must not be
                        // offered again on the next launch.
                        let _ = crate::session::HotExitSession::clear();
                        this.run_file_action(action, window, cx)
                    }
                    _ => cx.notify(),
                }
            });
        })
        .detach();
        cx.notify();
    }

    pub(super) fn open_folder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.file_busy {
            return;
        }
        let response = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some("Open Markdown Folder".into()),
        });
        self.file_busy = true;
        cx.spawn_in(window, async move |workspace, cx| {
            let path = response
                .await
                .ok()
                .and_then(|result| result.ok())
                .flatten()
                .and_then(|paths| paths.into_iter().next());

            let folder = if let Some(path) = path {
                let executor = cx.background_executor();
                Some(executor.spawn(async move { FolderEntry::scan(path) }).await)
            } else {
                None
            };
            let _ = workspace.update_in(cx, |this, _, cx| {
                this.file_busy = false;
                match folder {
                    Some(Ok(folder)) => {
                        let (root, files) = folder.into_tree();
                        this.folder
                            .update(cx, |tree, cx| tree.set_items(vec![root], cx));
                        this.folder_files = files;
                        this.folder_loaded = true;
                        this.sidebar_visible = true;
                        this.sidebar_tab = SidebarTab::Files;
                        this.message("Opened folder", cx);
                    }
                    Some(Err(error)) => this.message(format!("Open folder failed: {error}"), cx),
                    None => cx.notify(),
                }
            });
        })
        .detach();
        self.message("Opening folder…", cx);
    }

    /// Whether an incoming open can be attempted right now.
    ///
    /// A queued system-open request must not be consumed while the workspace
    /// cannot act on it: `with_committed_editor` refuses silently in that case, so
    /// an already-consumed item would simply vanish (OPEN-03). The consumer asks
    /// this before dequeuing.
    pub(crate) fn can_accept_open(&self, cx: &App) -> bool {
        !self.file_busy && !self.editor.read(cx).composing()
    }

    pub(crate) fn open_path(&mut self, path: PathBuf, window: &mut Window, cx: &mut Context<Self>) {
        self.file_action(FileAction::OpenPath(path), window, cx);
    }

    /// Acts on a link the editor classified and asked the host to follow.
    ///
    /// Fragments never arrive here: the editor resolves those itself, because
    /// they are document navigation rather than a host capability. This handles
    /// only the three outcomes that need the platform.
    pub(super) fn follow_link(
        &mut self,
        action: LinkAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match action {
            LinkAction::External(url) => {
                // The editor only classifies whitelisted schemes as external, so
                // no further check is needed here; the whitelist is the gate.
                cx.open_url(&url);
                self.message(format!("Opened {url}"), cx);
            }
            LinkAction::Local(target) => {
                // The path rules live in `link_target` so they are testable: a
                // relative link is relative to the document's folder, an absolute
                // one ignores it, and a `?query`/`#fragment` suffix is not part of
                // the name.
                match crate::link_target::resolve_local_link(self.document.path.as_deref(), &target)
                {
                    crate::link_target::LocalLink::Document(path) => {
                        self.open_path(path, window, cx);
                    }
                    crate::link_target::LocalLink::Asset(path) => {
                        cx.open_with_system(&path);
                        self.message(format!("Opened {target}"), cx);
                    }
                    crate::link_target::LocalLink::Missing(path) => {
                        self.message(format!("Could not find {}", path.display()), cx);
                    }
                    crate::link_target::LocalLink::NoBaseDirectory => {
                        self.message("Save the document before opening local links.", cx);
                    }
                }
            }
            LinkAction::Refused(target) => {
                // Editable text, never opened. Saying so is better than a click
                // that appears to do nothing.
                self.message(format!("This link cannot be opened: {target}"), cx);
            }
        }
    }

    pub(super) fn run_file_action(
        &mut self,
        action: FileAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match action {
            FileAction::New => self.install_document(Document::default(), window, cx),
            FileAction::Close => window.remove_window(),
            FileAction::OpenPath(path) => self.load_document(path, window, cx),
            FileAction::PasteImage(image, target) => self.paste_image(image, target, window, cx),
            FileAction::Open => {
                let response = cx.prompt_for_paths(PathPromptOptions {
                    files: true,
                    directories: false,
                    multiple: false,
                    prompt: Some("Open Markdown".into()),
                });
                self.editor
                    .update(cx, |editor, cx| editor.set_readonly(true, cx));
                self.file_busy = true;
                cx.spawn_in(window, async move |workspace, cx| {
                    let path = response
                        .await
                        .ok()
                        .and_then(|result| result.ok())
                        .flatten()
                        .and_then(|paths| paths.into_iter().next());
                    let _ = workspace.update_in(cx, |this, window, cx| {
                        this.file_busy = false;
                        if let Some(path) = path {
                            this.load_document(path, window, cx);
                        } else {
                            this.editor
                                .update(cx, |editor, cx| editor.set_readonly(false, cx));
                            cx.notify();
                        }
                    });
                })
                .detach();
                cx.notify();
            }
        }
    }
}
