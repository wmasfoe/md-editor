//! Document lifecycle: installing, loading, saving and writing.
//!
//! The editor owns the Markdown buffer; this module owns what happens around it:
//! which document is active, when it is dirty, and how a save turns the live
//! buffer into bytes on disk.

use std::path::PathBuf;
use std::sync::Arc;

use gpui_kit::*;

use super::{FileAction, Workspace};

use crate::document::{Document, is_markdown};

impl Workspace {
    pub(super) fn install_document(
        &mut self,
        document: Document,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.has_active_document = true;
        self.document_generation = self.document_generation.wrapping_add(1);
        // Relative image references resolve against this document's folder. Set
        // before the first parse so the very first frame can load local images
        // instead of fetching them over HTTP (IMAGE-01).
        let document_directory = document
            .path
            .as_ref()
            .and_then(|path| path.parent())
            .map(|parent| parent.to_path_buf());
        let editor = super::build_editor(&document.markdown, window, cx);
        super::apply_typography(&editor, cx);
        editor.update(cx, |editor, cx| {
            editor.set_document_directory(document_directory, cx);
            // Typesetting a long document costs hundreds of milliseconds; the view
            // drew the literal source, and this is what replaces it with the styled
            // tree once a worker is done.
            editor.typeset_now(cx);
            editor.focus(window, cx);
        });
        let wiring = super::follow_editor(&editor, window, cx);
        self.tabs
            .push(super::tabs::Tab::new(Arc::new(document), editor));
        self._editor_wiring = wiring;
        if let Some(path) = self.document().path.clone() {
            self.remember_document(path, cx);
        }
        self.suggestion = None;
        self.draft_preview_open = false;
        // Checking for a draft reads the hot-exit session and may rewrite it, so it
        // runs off this frame; the answer arrives a moment later and only matters if
        // the user is still looking at the document it belongs to.
        let path = self.document().path.clone();
        let markdown = self.document().markdown.clone();
        let generation = self.document_generation;
        self.pending_draft = None;
        cx.spawn(async move |workspace, cx| {
            let draft = cx
                .background_executor()
                .spawn(async move {
                    let draft = crate::session::check_pending_draft(path.as_deref(), &markdown);
                    // Copy the draft into its own file. Autosave rewrites the
                    // hot-exit session on every edit, so a draft left only there
                    // would be destroyed by the next keystroke (DRAFT-02).
                    if let Some(draft) = draft.as_ref()
                        && let Err(error) = crate::session::store_pending_draft(draft)
                    {
                        eprintln!("Could not persist the pending draft: {error}");
                    }
                    draft
                })
                .await;
            let _ = workspace.update(cx, |this, cx| {
                // A document opened while the check was running owns the banner.
                if this.document_generation != generation {
                    return;
                }
                if draft.is_some() {
                    this.pending_draft = draft;
                    cx.notify();
                }
            });
        })
        .detach();
        self.update_title(window, cx);
        // A file the parser cannot structure still opens, so the user keeps
        // their buffer, but saying so beats an unexplained empty page.
        let parse_error = self
            .editor()
            .read(cx)
            .parse_error()
            .map(ToString::to_string);
        match parse_error {
            Some(error) => self.message(
                format!("Opened, but the Markdown did not parse: {error}"),
                cx,
            ),
            None => self.message("Ready", cx),
        }
        // A cross-file search hit asked for a line. It is applied here rather than
        // at the click because the file is read off the main thread: seeking then
        // would have moved the caret in the document that was still open.
        if let Some(line) = self.pending_seek.take() {
            self.editor()
                .update(cx, |editor, cx| editor.seek_line(line, cx));
        }
    }

    pub(crate) fn load_document(
        &mut self,
        path: PathBuf,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        // Already open: show that tab instead of parsing the file again.
        //
        // Reading and parsing cost hundreds of milliseconds on a long document, and
        // the second copy came with its own undo history, so a document the user had
        // already opened was effectively opened twice. Switching tabs is the
        // operation they asked for.
        if let Some(index) = self
            .tabs
            .position(|tab| tab.document.path.as_deref() == Some(path.as_path()))
        {
            self.activate_tab(index, window, cx);
            self.message("Ready", cx);
            return;
        }
        if !is_markdown(&path) {
            self.editor()
                .update(cx, |editor, cx| editor.set_readonly(false, cx));
            self.message("Choose a Markdown or MDX file.", cx);
            return;
        }
        self.editor()
            .update(cx, |editor, cx| editor.set_readonly(true, cx));
        self.file_busy = true;
        self.message("Opening document…", cx);
        let job = cx
            .background_executor()
            .spawn(async move { Document::open(path) });
        cx.spawn_in(window, async move |workspace, cx| {
            let result = job.await;
            let _ = workspace.update_in(cx, |this, window, cx| {
                this.file_busy = false;
                this.editor()
                    .update(cx, |editor, cx| editor.set_readonly(false, cx));
                match result {
                    Ok(document) => this.install_document(document, window, cx),
                    Err(error) => this.message(format!("Open failed: {error}"), cx),
                }
            });
        })
        .detach();
    }

    pub(super) fn save(
        &mut self,
        save_as: bool,
        next: Option<FileAction>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.has_active_document {
            return;
        }
        self.with_committed_editor(window, cx, move |this, window, cx| {
            this.save_snapshot(save_as, next, window, cx);
        });
    }

    pub(super) fn save_snapshot(
        &mut self,
        save_as: bool,
        next: Option<FileAction>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !save_as && let Some(path) = &self.document().path {
            self.write_document(path.clone(), next, window, cx);
            return;
        }
        let current = self.document().path.as_deref();
        let directory = current
            .and_then(std::path::Path::parent)
            .map(ToOwned::to_owned)
            .or_else(dirs::document_dir)
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| ".".into());
        let name = current
            .and_then(std::path::Path::file_name)
            .and_then(|name| name.to_str())
            .unwrap_or("Untitled.md");
        let response = cx.prompt_for_new_path(&directory, Some(name));
        self.file_busy = true;
        cx.spawn_in(window, async move |workspace, cx| {
            let response = response.await;
            let _ = workspace.update_in(cx, |this, window, cx| {
                this.file_busy = false;
                match response {
                    Ok(Ok(Some(path))) => {
                        this.with_committed_editor(window, cx, move |this, window, cx| {
                            this.write_document(path, next, window, cx);
                        })
                    }
                    Ok(Err(error)) => this.message(format!("Save failed: {error}"), cx),
                    _ => cx.notify(),
                }
            });
        })
        .detach();
        cx.notify();
    }

    pub(super) fn write_document(
        &mut self,
        path: PathBuf,
        next: Option<FileAction>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let markdown = self.editor().read(cx).markdown().to_string();
        let document = self.document().clone();
        // Which tab this write belongs to, decided before it starts. The path
        // cannot stand in for it: Save As and a first save write a path the tab has
        // never had, and matching on it afterwards would drop the result. Nor can
        // "the active tab": the user may switch while the write runs.
        let tab = self.tabs.active().id;
        self.file_busy = true;
        self.message("Saving document…", cx);
        let job = cx
            .background_executor()
            .spawn(async move { document.save(path, markdown) });
        cx.spawn_in(window, async move |workspace, cx| {
            let result = job.await;
            let _ = workspace.update_in(cx, |this, window, cx| {
                this.file_busy = false;
                match result {
                    Ok(saved) => {
                        let installed = this
                            .tabs
                            .update_by_id(tab, |tab| tab.document = Arc::new(saved));
                        this.update_title(window, cx);
                        if !installed {
                            // Closed while the write ran: the file is on disk, but
                            // there is no tab left to update and nothing to act on.
                            this.message("Saved", cx);
                            return;
                        }
                        if !this.dirty(cx) {
                            // The document matches disk, so there is nothing to
                            // hot-exit. The pending draft is a separate owner and
                            // is left alone: saving current edits must not decide
                            // what happens to older text.
                            let _ = crate::session::HotExitSession::clear();
                        }
                        if let Some(next) = next {
                            this.with_committed_editor(window, cx, move |this, window, cx| {
                                if this.tabs.active().id != tab {
                                    // The follow-up belongs to the document that was
                                    // saved. Acting now would close or edit whichever
                                    // tab the user moved to.
                                    this.message("Saved", cx);
                                    return;
                                }
                                if this.dirty(cx) {
                                    this.message(
                                        "Saved a snapshot. Newer edits are still unsaved.",
                                        cx,
                                    );
                                } else {
                                    this.message("Saved", cx);
                                    this.run_file_action(next, window, cx);
                                }
                            });
                        } else {
                            let status = if this.dirty(cx) {
                                "Saved a snapshot. Newer edits are still unsaved."
                            } else {
                                "Saved"
                            };
                            this.message(status, cx);
                        }
                    }
                    Err(error) => this.message(format!("Save failed: {error}"), cx),
                }
            });
        })
        .detach();
    }
}
