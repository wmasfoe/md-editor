//! Opening, closing and following links between documents.
//!
//! Every path here answers one question: what does the user's input address, and
//! which capability does it need. Opening a file, following a link and pasting an
//! image all funnel into the same committed-editor guard so an in-flight snapshot
//! cannot be split by a second action.

use std::path::PathBuf;
use std::sync::Arc;

use gpui_kit::*;

use super::chrome::{FrontmatterPanel, NamePrompt, NamePromptKind};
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
        if self.editor().read(cx).composing() {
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
                        let tree = folder.into_tree();
                        this.folder
                            .update(cx, |state, cx| state.set_items(vec![tree.root], cx));
                        this.folder_root = Some(tree.path);
                        this.folder_rows = tree.rows;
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
        !self.file_busy && !self.editor().read(cx).composing()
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
                match crate::link_target::resolve_local_link(
                    self.document().path.as_deref(),
                    &target,
                ) {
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
            FileAction::Close => {
                // Closing the window is the last chance to keep this document: a
                // dirty buffer must be named before it is dropped, or the edit is
                // lost without a word.
                // Every open tab is dropped with the window, so the question names
                // what is actually dirty — not the document in front, which may be
                // a clean one the user never touched.
                let dirty: Vec<String> = self
                    .tabs
                    .tabs()
                    .iter()
                    .filter(|tab| tab.is_dirty(cx))
                    .map(|tab| tab.document.display_name())
                    .collect();
                let Some(detail) = close_warning(&dirty) else {
                    window.remove_window();
                    return;
                };
                let answer = window.prompt(
                    PromptLevel::Warning,
                    "Discard unsaved changes?",
                    Some(&detail),
                    &["Discard", "Cancel"],
                    cx,
                );
                cx.spawn_in(window, async move |workspace, cx| {
                    let answer = answer.await;
                    let _ = workspace.update_in(cx, |_, window, _| {
                        if matches!(answer, Ok(0)) {
                            window.remove_window();
                        }
                    });
                })
                .detach();
            }
            FileAction::OpenPath(path) => self.load_document(path, window, cx),
            FileAction::PasteImage(image, target) => self.paste_image(image, target, window, cx),
            FileAction::Open => {
                let response = cx.prompt_for_paths(PathPromptOptions {
                    files: true,
                    directories: false,
                    multiple: false,
                    prompt: Some("Open Markdown".into()),
                });
                self.editor()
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
                            this.editor()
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

impl Workspace {
    /// Rebuilds the tree from disk, keeping `focus` visible when it still exists.
    ///
    /// Every file operation ends here: the tree is a view of the folder, so the
    /// cheapest correct answer to "what does the folder look like now" is to
    /// scan it again rather than patch rows.
    pub(super) fn reload_folder(
        &mut self,
        root: PathBuf,
        focus: Option<PathBuf>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.spawn_in(window, async move |workspace, cx| {
            // The executor is borrowed from the context, so take it inside the
            // task; holding it across `spawn` would tie the future to the caller.
            let executor = cx.background_executor();
            let scanned = executor.spawn(async move { FolderEntry::scan(root) }).await;
            let _ = workspace.update_in(cx, |this, _, cx| match scanned {
                Ok(entry) => {
                    let tree = entry.into_tree();
                    if let Some(focus) = focus {
                        let id: SharedString = focus.to_string_lossy().into_owned().into();
                        if let Some(ancestors) = tree.root.ancestors(&id) {
                            for ancestor in ancestors {
                                ancestor.expanded(true);
                            }
                        }
                    }
                    this.folder
                        .update(cx, |state, cx| state.set_items(vec![tree.root], cx));
                    this.folder_root = Some(tree.path);
                    this.folder_rows = tree.rows;
                    this.folder_loaded = true;
                    cx.notify();
                }
                Err(error) => this.message(format!("Refresh failed: {error}"), cx),
            });
        })
        .detach();
    }

    /// The path of the selected tree row, when a folder is open.
    pub(super) fn selected_folder_path(&self, cx: &App) -> Option<PathBuf> {
        let id = self.folder.read(cx).selected_item()?.id.clone();
        self.folder_rows.get(&id).map(|(path, _)| path.clone())
    }

    /// Re-scans the open folder.
    pub(super) fn refresh_folder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.folder_root.clone() else {
            return;
        };
        self.reload_folder(root, self.document().path.clone(), window, cx);
    }

    /// Selects `path` in Finder.
    pub(super) fn reveal_entry(&mut self, path: &std::path::Path, cx: &mut Context<Self>) {
        let name = crate::workspace::file_ops::current_name(path);
        match crate::workspace::file_ops::reveal(path) {
            Ok(()) => self.message(format!("Revealed {name} in Finder"), cx),
            Err(error) => self.message(format!("Could not reveal {name}: {error}"), cx),
        }
    }

    /// Asks before moving `path` to the Trash, then does it.
    ///
    /// Deleting is the one operation here that the app cannot undo, so it always
    /// goes through a confirmation that names the entry.
    pub(super) fn request_delete(
        &mut self,
        path: PathBuf,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.file_busy {
            return;
        }
        let name = crate::workspace::file_ops::current_name(&path);
        self.file_busy = true;
        let answer = window.prompt(
            PromptLevel::Warning,
            "Move to Trash?",
            Some(&format!("{name} will be moved to the Trash.")),
            &["Move to Trash", "Cancel"],
            cx,
        );
        cx.spawn_in(window, async move |workspace, cx| {
            let answer = answer.await;
            let _ = workspace.update_in(cx, |this, window, cx| {
                this.file_busy = false;
                if !matches!(answer, Ok(0)) {
                    return;
                }
                match crate::workspace::file_ops::delete(&path) {
                    Ok(()) => {
                        // A document that no longer exists must not stay open.
                        if this.document().path.as_deref() == Some(path.as_path()) {
                            this.file_action(FileAction::Close, window, cx);
                        }
                        this.message(format!("Moved {name} to the Trash"), cx);
                        this.refresh_folder(window, cx);
                    }
                    Err(error) => this.message(error.message(), cx),
                }
            });
        })
        .detach();
    }
}

impl Workspace {
    /// The folder a new entry belongs in.
    ///
    /// A selected directory is the answer; a selected file means its folder; with
    /// nothing selected, the open folder is.
    pub(super) fn target_directory(&self, cx: &App) -> Option<PathBuf> {
        if let Some(path) = self.selected_folder_path(cx) {
            return if path.is_dir() {
                Some(path)
            } else {
                path.parent().map(|parent| parent.to_path_buf())
            };
        }
        self.folder_root.clone()
    }

    /// Opens the name dialog for a new entry or a rename.
    pub(super) fn begin_name_prompt(
        &mut self,
        kind: NamePromptKind,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.folder_root.is_none() {
            self.message("Open a folder first.", cx);
            return;
        }
        self.name_prompt = Some(NamePrompt::new(kind, window, cx));
        cx.notify();
    }

    /// Closes the dialog without doing anything.
    pub(super) fn cancel_name_prompt(&mut self, cx: &mut Context<Self>) {
        if self.name_prompt.take().is_some() {
            cx.notify();
        }
    }

    /// Applies the typed name, or keeps the dialog open with the reason it failed.
    pub(super) fn commit_name_prompt(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut prompt) = self.name_prompt.take() else {
            return;
        };
        let name = prompt.input.read(cx).value().to_string();
        let result = match &prompt.kind {
            NamePromptKind::NewDocument { directory } => {
                crate::workspace::file_ops::create_document(directory, &name)
            }
            NamePromptKind::NewDirectory { directory } => {
                crate::workspace::file_ops::create_directory(directory, &name)
            }
            NamePromptKind::Rename { path } => crate::workspace::file_ops::rename(path, &name),
        };
        match result {
            Ok(path) => {
                let is_document = matches!(prompt.kind, NamePromptKind::NewDocument { .. });
                // A rename of an open document has to move the tab with it.
                if let NamePromptKind::Rename { path: previous } = &prompt.kind {
                    self.retarget_open_document(previous, &path);
                }
                self.message(
                    format!("{} ready", crate::workspace::file_ops::current_name(&path)),
                    cx,
                );
                let Some(root) = self.folder_root.clone() else {
                    return;
                };
                self.reload_folder(root, Some(path.clone()), window, cx);
                if is_document && crate::document::is_markdown(&path) {
                    self.open_path(path, window, cx);
                }
            }
            Err(error) => {
                prompt.error = Some(error.message().into());
                self.name_prompt = Some(prompt);
                cx.notify();
            }
        }
    }
}

impl Workspace {
    /// Puts the tab at `index` in front.
    pub(super) fn activate_tab(
        &mut self,
        index: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.tabs.activate(index) {
            self.follow_active_tab(window, cx);
        }
    }

    /// Cycles to the next or previous tab.
    pub(super) fn cycle_tab(&mut self, forward: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.tabs.activate_next(forward) {
            self.follow_active_tab(window, cx);
        }
    }

    /// Closes the document in front, asking first when it has unsaved changes.
    pub(super) fn close_active_tab(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.dirty(cx) {
            self.detach_active_tab(window, cx);
            return;
        }
        let name = self.document_name().into_owned();
        let answer = window.prompt(
            PromptLevel::Warning,
            "Discard unsaved changes?",
            Some(&format!(
                "{name} has unsaved changes. Closing the tab discards them."
            )),
            &["Discard", "Cancel"],
            cx,
        );
        cx.spawn_in(window, async move |workspace, cx| {
            let answer = answer.await;
            let _ = workspace.update_in(cx, |this, window, cx| {
                if matches!(answer, Ok(0)) {
                    this.detach_active_tab(window, cx);
                }
            });
        })
        .detach();
    }

    /// Drops the active tab and puts its neighbour in front.
    fn detach_active_tab(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let index = self.tabs.active_index();
        self.tabs.close(index);
        self.suggestion = None;
        if self.tabs.is_empty() {
            // Nothing left: an empty document keeps the window and the document
            // accessors valid while the welcome screen is what the user sees.
            self.install_document(crate::document::Document::default(), window, cx);
            self.has_active_document = false;
            // The welcome screen lists these, so a file deleted while the app was
            // running should not be offered as recently opened.
            self.recent.prune_missing();
            self.update_title(window, cx);
        } else {
            self.follow_active_tab(window, cx);
        }
        cx.notify();
    }

    /// Points the window's behaviour at the tab that is now in front.
    fn follow_active_tab(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let editor = self.tabs.active().editor.clone();
        super::apply_typography(&editor, cx);
        self._editor_wiring = super::follow_editor(&editor, window, cx);
        let directory = self
            .document()
            .path
            .as_ref()
            .and_then(|path| path.parent())
            .map(|parent| parent.to_path_buf());
        editor.update(cx, |editor, cx| {
            editor.set_document_directory(directory, cx);
            editor.focus(window, cx);
        });
        self.has_active_document = true;
        self.update_title(window, cx);
        cx.notify();
    }
}

impl Workspace {
    /// Writes the document back once the typing stops, when autosave is on.
    ///
    /// The timer is armed on every edit and identified by a generation counter:
    /// only the newest one writes, so a long typing run produces one save after
    /// the user pauses rather than one per keystroke.
    pub(super) fn schedule_autosave(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(path) = self.document().path.clone() else {
            return;
        };
        self.schedule_autosave_for(path, window, cx);
    }

    /// Arms the idle timer for one document.
    ///
    /// The timer belongs to that document, so an edit in another tab neither
    /// cancels it nor writes the wrong file. A save that finds the window busy
    /// re-arms instead of dropping: dropping would leave the document dirty with
    /// nothing scheduled.
    fn schedule_autosave_for(
        &mut self,
        path: PathBuf,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let enabled = crate::settings::current(cx).read(cx).editor.auto_save;
        let Some(index) = self
            .tabs
            .tabs()
            .iter()
            .position(|tab| tab.document.path.as_deref() == Some(path.as_path()))
        else {
            return;
        };
        let due = {
            let tab = &self.tabs.tabs()[index];
            super::autosave::is_due(
                enabled,
                true,
                tab.is_dirty(cx),
                tab.editor.read(cx).composing(),
            )
        };
        if !due {
            return;
        }
        let generation = {
            let tab = self
                .tabs
                .iter_mut()
                .nth(index)
                .expect("the index came from this list");
            tab.autosave_generation = tab.autosave_generation.wrapping_add(1);
            tab.autosave_generation
        };
        cx.spawn_in(window, async move |workspace, cx| {
            cx.background_executor()
                .timer(super::autosave::IDLE_DELAY)
                .await;
            let _ = workspace.update_in(cx, |this, window, cx| {
                let current = this
                    .tabs
                    .tabs()
                    .iter()
                    .find(|tab| tab.document.path.as_deref() == Some(path.as_path()))
                    .map(|tab| tab.autosave_generation);
                match super::autosave::step(generation, current, this.file_busy) {
                    super::autosave::AutosaveStep::Write => this.autosave_tab(path, window, cx),
                    super::autosave::AutosaveStep::Rearm => {
                        this.schedule_autosave_for(path, window, cx)
                    }
                    super::autosave::AutosaveStep::Cancel => {}
                }
            });
        })
        .detach();
    }
}

impl Workspace {
    /// Runs a context-menu action against one row's path.
    ///
    /// The path comes from the row, not from the selection: the menu belongs to the
    /// row it was opened on, and the selection may be somewhere else entirely by the
    /// time a menu item is clicked.
    pub(super) fn run_entry_action(
        &mut self,
        action: super::file_menu::EntryAction,
        path: PathBuf,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        use super::file_menu::EntryAction;
        match action {
            EntryAction::Open => {
                if crate::document::is_markdown(&path) {
                    self.open_path(path, window, cx);
                }
            }
            EntryAction::NewDocument | EntryAction::NewFolder => {
                let directory = if path.is_dir() {
                    path
                } else {
                    match path.parent() {
                        Some(parent) => parent.to_path_buf(),
                        None => return,
                    }
                };
                let kind = if action == EntryAction::NewDocument {
                    NamePromptKind::NewDocument { directory }
                } else {
                    NamePromptKind::NewDirectory { directory }
                };
                self.begin_name_prompt(kind, window, cx);
            }
            EntryAction::Rename => {
                self.begin_name_prompt(NamePromptKind::Rename { path }, window, cx)
            }
            EntryAction::Reveal => self.reveal_entry(&path, cx),
            EntryAction::Trash => self.request_delete(path, window, cx),
        }
    }

    /// Shows, while files are held over the window, what letting go would do.
    ///
    /// A drag with no feedback makes the user guess whether the window takes it
    /// at all, and guessing wrong costs the gesture. The banner is derived from
    /// the same classification the drop uses, so it cannot promise something the
    /// drop then refuses.
    pub(super) fn track_drop_hint(
        &mut self,
        paths: &gpui_kit::ExternalPaths,
        cx: &mut Context<Self>,
    ) {
        let hint = super::drop_target::hint(paths.paths());
        if self.drop_hint.as_ref() != Some(&hint) {
            self.drop_hint = Some(hint);
            cx.notify();
        }
    }

    /// Drops the banner when the drag leaves or ends.
    pub(super) fn clear_drop_hint(&mut self, cx: &mut Context<Self>) {
        if self.drop_hint.take().is_some() {
            cx.notify();
        }
    }

    /// What the banner should show, while a drag is in flight.
    pub(super) fn drop_hint(&self) -> Option<&super::drop_target::DropHint> {
        self.drop_hint.as_ref()
    }

    /// Carries out a drop of files from outside the window.
    pub(super) fn handle_external_drop(
        &mut self,
        paths: &gpui_kit::ExternalPaths,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        // The gesture is over, so the banner has nothing left to describe.
        self.clear_drop_hint(cx);
        match super::drop_target::classify(paths.paths()) {
            super::drop_target::DropAction::OpenDocument(path) => {
                self.open_path(path, window, cx);
            }
            super::drop_target::DropAction::InsertImages(paths) => {
                self.insert_dropped_images(&paths, window, cx);
            }
            super::drop_target::DropAction::Ignore => {
                self.message("Drop a Markdown document or a picture to use it here.", cx);
            }
        }
    }

    /// Copies dropped pictures into the assets folder and inserts each one.
    ///
    /// The write, naming, duplicate handling and insertion are the same as a
    /// pasted image: a dropped file is only a different way to arrive at the same
    /// picture.
    fn insert_dropped_images(
        &mut self,
        paths: &[PathBuf],
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        for path in paths {
            let bytes = match std::fs::read(path) {
                Ok(bytes) => bytes,
                Err(error) => {
                    self.message(
                        format!(
                            "Could not read {}: {error}",
                            crate::workspace::file_ops::file_name(path)
                        ),
                        cx,
                    );
                    continue;
                }
            };
            let format = match image_format(path) {
                Some(format) => format,
                None => continue,
            };
            let target = self.editor().read(cx).paste_target();
            self.paste_image(
                gpui_kit::Image::from_bytes(format, bytes),
                target,
                window,
                cx,
            );
        }
    }
}

/// The renderer's decoder for a dropped picture.
fn image_format(path: &std::path::Path) -> Option<gpui_kit::ImageFormat> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    match extension.as_str() {
        "png" => Some(gpui_kit::ImageFormat::Png),
        "jpg" | "jpeg" => Some(gpui_kit::ImageFormat::Jpeg),
        "gif" => Some(gpui_kit::ImageFormat::Gif),
        "webp" => Some(gpui_kit::ImageFormat::Webp),
        _ => None,
    }
}

impl Workspace {
    /// Records `path` as recently opened and persists the list.
    ///
    /// Best effort: a list that cannot be written is a convenience lost, not an
    /// edit lost, so it never blocks opening the document.
    pub(super) fn remember_document(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        self.recent.record(path);
        // Recording is a list operation; everything after it is disk work. It runs
        // off the main thread because this is called from the frame that installs a
        // freshly opened document, and `prune_missing` alone stats every remembered
        // path — on a slow or network volume that is time the window spends frozen
        // right after a document switch.
        let mut recent = self.recent.clone();
        let Some(file) = crate::workspace::recent_files::recent_files_path() else {
            return;
        };
        cx.background_executor()
            .spawn(async move {
                // Drop entries whose file has gone before writing, so a document
                // deleted while the app is running does not linger until the next
                // launch.
                recent.prune_missing();
                if let Err(error) = recent.save(&file) {
                    eprintln!("Could not persist the recent documents: {error}");
                }
                recent
            })
            .detach();
    }

    /// Points every tab that has `from` open at `to`.
    ///
    /// A rename on disk is not a change to the document, but the tab has to follow
    /// it: otherwise the next save writes to the old name and recreates the file
    /// the user just renamed.
    fn retarget_open_document(&mut self, from: &std::path::Path, to: &std::path::Path) {
        for tab in self.tabs.iter_mut() {
            if tab.document.path.as_deref() == Some(from) {
                tab.document = std::sync::Arc::new(tab.document.retargeted(to.to_path_buf()));
            }
        }
    }

    /// The documents offered on the welcome screen.
    pub(super) fn recent_documents(&self) -> &[PathBuf] {
        self.recent.paths()
    }
}

impl Workspace {
    /// Steps the body size, or restores it, and applies it at once.
    ///
    /// `larger` is `None` for "actual size". The preference is written through the
    /// same path the settings window uses, so the size survives a restart and the
    /// typography observer re-applies it to the document in front.
    pub(super) fn zoom(&mut self, larger: Option<bool>, cx: &mut Context<Self>) {
        let mut draft = crate::settings::current(cx).read(cx).clone();
        let current = draft.editor.wysiwyg_font_size;
        draft.editor.wysiwyg_font_size = match larger {
            Some(larger) => super::zoom::step(current, larger),
            None => super::zoom::DEFAULT,
        };
        if draft.editor.wysiwyg_font_size == current {
            return;
        }
        if let Err(error) = crate::settings::save(draft, cx) {
            self.message(error, cx);
        }
    }
}

impl Workspace {
    /// Searches the open folder for the text selected in the document.
    ///
    /// The selection is the query because that is the gesture available without a
    /// second text field: select a phrase, ask where else it appears.
    pub(super) fn find_in_files(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.folder_root.clone() else {
            self.message("Open a folder to search across files.", cx);
            return;
        };
        let (range, markdown) = {
            let editor = self.editor().read(cx);
            (editor.selected_range(), editor.markdown().to_string())
        };
        let query = markdown.get(range).unwrap_or_default().trim().to_owned();
        if query.is_empty() {
            self.message("Select the text to look for in other files.", cx);
            return;
        }
        self.message(format!("Searching for \u{201c}{query}\u{201d}\u{2026}"), cx);
        cx.spawn_in(window, async move |workspace, cx| {
            let executor = cx.background_executor();
            let found = executor
                .spawn(async move {
                    crate::workspace::file_search::search(
                        &root,
                        &query,
                        crate::workspace::file_search::MAX_HITS,
                    )
                })
                .await;
            let _ = workspace.update_in(cx, |this, _, cx| {
                this.search_results = found;
                let count = this.search_results.len();
                if count == 0 {
                    this.message("No other file has that text.", cx);
                } else {
                    this.message(format!("{count} matches"), cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Closes whatever is drawn over the document, topmost first.
    ///
    /// Escape is the key people press to get out of a dialog, and every overlay
    /// here had only a button. The order matches the paint order, so the surface
    /// the user can see is the one that goes.
    pub(super) fn dismiss_overlay(&mut self, cx: &mut Context<Self>) {
        let open = super::overlays::OpenOverlays {
            frontmatter: self.frontmatter_panel.is_some(),
            search_results: !self.search_results.is_empty(),
            name_prompt: self.name_prompt.is_some(),
        };
        match super::overlays::next_to_dismiss(open) {
            Some(super::overlays::Overlay::Frontmatter) => self.cancel_frontmatter_panel(cx),
            Some(super::overlays::Overlay::SearchResults) => self.clear_search_results(cx),
            Some(super::overlays::Overlay::NamePrompt) => self.cancel_name_prompt(cx),
            None => {}
        }
    }

    /// Closes the cross-file results without opening anything.
    pub(super) fn clear_search_results(&mut self, cx: &mut Context<Self>) {
        if !self.search_results.is_empty() {
            self.search_results.clear();
            cx.notify();
        }
    }

    /// The matches of the last cross-file search.
    pub(super) fn search_results(&self) -> &[crate::workspace::file_search::Hit] {
        &self.search_results
    }

    /// How many distinct files those matches are in.
    pub(super) fn search_file_count(&self) -> usize {
        let mut files: Vec<&std::path::Path> = self
            .search_results
            .iter()
            .map(|hit| hit.path.as_path())
            .collect();
        files.sort_unstable();
        files.dedup();
        files.len()
    }

    /// Opens the file a match is in and puts the caret on its line.
    pub(super) fn open_hit(
        &mut self,
        path: PathBuf,
        line: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.search_results.clear();
        // The read happens off the main thread, so the caret moves when the
        // document arrives, not now: seeking here would move it in the document
        // that is still open.
        self.pending_seek = Some(line);
        self.open_path(path, window, cx);
        cx.notify();
    }
}

/// What closing the window would discard, named.
///
/// The decision is about every open tab, so the sentence has to be too: naming the
/// document in front told a user their untouched file had unsaved changes, which
/// invites them to discard the one that did.
fn close_warning(dirty: &[String]) -> Option<String> {
    match dirty {
        [] => None,
        [one] => Some(format!("{one} has unsaved changes. Closing discards them.")),
        [first, rest @ ..] => Some(format!(
            "{first} and {} other document{} have unsaved changes. Closing discards them.",
            rest.len(),
            if rest.len() == 1 { "" } else { "s" }
        )),
    }
}

impl Workspace {
    /// The frontmatter editor, while it is open.
    pub(super) fn frontmatter_panel(&self) -> Option<&FrontmatterPanel> {
        self.frontmatter_panel.as_ref()
    }

    /// Opens the frontmatter editor, or says why there is nothing to edit.
    pub(super) fn edit_frontmatter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let markdown = self.editor().read(cx).markdown().to_string();
        let Some(at) = crate::workspace::frontmatter::locate(&markdown) else {
            self.message("This document has no frontmatter at the top.", cx);
            return;
        };
        self.frontmatter_panel = Some(FrontmatterPanel::new(&at.yaml, window, cx));
        cx.notify();
    }

    /// Writes the edited YAML back into the document as one undoable step.
    pub(super) fn commit_frontmatter_panel(&mut self, cx: &mut Context<Self>) {
        let Some(panel) = self.frontmatter_panel.take() else {
            return;
        };
        let yaml = panel.state.read(cx).value().to_string();
        let markdown = self.editor().read(cx).markdown().to_string();
        // Located again rather than remembered: the document may have been edited
        // while the panel was open, and the old range would then cut the wrong bytes.
        let Some(at) = crate::workspace::frontmatter::locate(&markdown) else {
            self.message(
                "The frontmatter is no longer at the top of this document.",
                cx,
            );
            return;
        };
        let updated = crate::workspace::frontmatter::rebuild(&markdown, &at, &yaml);
        let caret = at.range.start.min(updated.len());
        let result = self.editor().update(cx, |editor, cx| {
            editor.replace_markdown_undoable(updated, Some(caret), cx)
        });
        match result {
            Ok(()) => self.message("Frontmatter updated", cx),
            Err(error) => self.message(error, cx),
        }
        cx.notify();
    }

    /// Closes the panel without touching the document.
    pub(super) fn cancel_frontmatter_panel(&mut self, cx: &mut Context<Self>) {
        if self.frontmatter_panel.take().is_some() {
            cx.notify();
        }
    }
}

impl Workspace {
    /// Writes the tab showing `path`, whether or not it is the one in front.
    ///
    /// The autosave timer is armed by an edit in one document; by the time it
    /// fires the user may have moved to another. Writing "the active document"
    /// there would save the wrong file and leave the edited one unsaved.
    fn autosave_tab(&mut self, path: PathBuf, window: &mut Window, cx: &mut Context<Self>) {
        let Some(index) = self
            .tabs
            .tabs()
            .iter()
            .position(|tab| tab.document.path.as_deref() == Some(path.as_path()))
        else {
            return;
        };
        let tab = &self.tabs.tabs()[index];
        let markdown = tab.editor.read(cx).markdown().to_string();
        if markdown == tab.document.markdown {
            return;
        }
        let document = tab.document.clone();
        let target = path.clone();
        self.file_busy = true;
        let job = cx
            .background_executor()
            .spawn(async move { document.save(target.clone(), markdown) });
        cx.spawn_in(window, async move |workspace, cx| {
            let result = job.await;
            let _ = workspace.update_in(cx, |this, window, cx| {
                this.file_busy = false;
                match result {
                    Ok(saved) => {
                        this.tabs.update_where(
                            |tab| tab.document.path.as_deref() == Some(path.as_path()),
                            |tab| tab.document = Arc::new(saved),
                        );
                        this.update_title(window, cx);
                        this.message("Autosaved", cx);
                    }
                    Err(error) => this.message(format!("Autosave failed: {error}"), cx),
                }
            });
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::close_warning;

    #[test]
    fn a_clean_window_says_nothing() {
        assert_eq!(close_warning(&[]), None);
    }

    #[test]
    fn one_dirty_document_is_named() {
        assert_eq!(
            close_warning(&["notes.md".to_owned()]).as_deref(),
            Some("notes.md has unsaved changes. Closing discards them.")
        );
    }

    #[test]
    fn several_dirty_documents_are_counted_from_the_first() {
        let dirty = vec!["a.md".to_owned(), "b.md".to_owned(), "c.md".to_owned()];
        assert_eq!(
            close_warning(&dirty).as_deref(),
            Some("a.md and 2 other documents have unsaved changes. Closing discards them.")
        );
        let two = vec!["a.md".to_owned(), "b.md".to_owned()];
        assert_eq!(
            close_warning(&two).as_deref(),
            Some("a.md and 1 other document have unsaved changes. Closing discards them.")
        );
    }
}
