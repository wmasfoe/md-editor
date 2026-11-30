//! The application window: document, files, suggestions and the editor view.
//!
//! `Workspace` owns the entities that outlive a document switch — the editor
//! view, the folder tree, the local model service — and the small amount of
//! state that describes what the user is looking at. The work is split next to
//! this file: `documents` is the document lifecycle, `files` opening and links,
//! `images` pasted assets, `ai` local suggestions, `hot_exit` session recovery,
//! and `chrome` the title bar, sidebar, status bar and modals.

mod ai;
mod autosave;
mod chrome;
mod documents;
mod drop_target;
mod file_ops;
mod file_search;
mod files;
mod frontmatter;
mod hot_exit;
mod images;
mod recent_files;
mod tabs;
mod zoom;

pub(crate) use self::chrome::DocumentMetricKind;

use std::{collections::HashMap, ops::Range, path::PathBuf, sync::Arc};

use gpui_kit::{component::tree::TreeState, *};

use self::ai::local_ai_service;
use self::chrome::{FrontmatterPanel, NamePrompt, NamePromptKind, OutlineEntry};
use self::tabs::{Tab, TabSet};
use crate::{APP_NAME, document::Document, folder::EntryKind, local_ai::LocalAiService, settings};
use inkpoint_editor_gpui::{
    ImagePaste, LinkActivated, PasteTarget, TypesetTypography, TypesetView as DesktopEditor,
};

actions!(
    inkpoint,
    [
        NewDocument,
        OpenDocument,
        OpenFolder,
        SaveDocument,
        SaveAs,
        CloseDocument,
        ContinueWithLocalAi,
        RefreshFolder,
        RevealInFinder,
        MoveToTrash,
        NewDocumentHere,
        NewFolderHere,
        RenameEntry,
        CloseTab,
        NextTab,
        PreviousTab,
        ZoomIn,
        ZoomOut,
        ZoomReset,
        FindInFiles,
        EditFrontmatter,
        ToggleHtmlPreview,
        OpenMostRecent
    ]
);

enum FileAction {
    New,
    Open,
    OpenPath(PathBuf),
    Close,
    PasteImage(Image, PasteTarget),
}

struct Suggestion {
    revision: u64,
    /// The presentation generation the suggestion was computed in.
    ///
    /// A mode switch changes what these byte offsets mean, and it does not
    /// change the revision, so the revision check alone would let a suggestion
    /// from the other mode be accepted (AI-01).
    mode_generation: u64,
    selection: Range<usize>,
    text: String,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum SidebarTab {
    Files,
    Outline,
}

pub(crate) struct Workspace {
    /// Every open document, in strip order, with the editor showing it.
    tabs: TabSet<Tab>,
    /// Bumped on every edit, so a superseded autosave timer does nothing.
    autosave_generation: u64,
    /// Documents opened recently, most recent first.
    recent: crate::workspace::recent_files::RecentFiles,
    /// The frontmatter editor, while it is open.
    frontmatter_panel: Option<FrontmatterPanel>,
    /// Matches from the last cross-file search, empty when there are none.
    search_results: Vec<crate::workspace::file_search::Hit>,
    /// A line to move to once the document being opened has arrived.
    ///
    /// Reading a file happens off the main thread, so a search hit cannot seek
    /// immediately: it would move the caret in the document that is still open.
    pending_seek: Option<usize>,
    has_active_document: bool,
    document_generation: u64,
    welcome_focus: FocusHandle,
    folder: Entity<TreeState>,
    /// Where each tree row points, keyed by row id.
    folder_rows: HashMap<SharedString, (PathBuf, EntryKind)>,
    /// The folder the tree shows, for refresh and for new entries.
    folder_root: Option<PathBuf>,
    /// A name being typed for a new or renamed entry.
    name_prompt: Option<NamePrompt>,
    folder_loaded: bool,
    sidebar_visible: bool,
    sidebar_tab: SidebarTab,
    outline: Option<(u64, Vec<OutlineEntry>)>,
    file_busy: bool,
    status: SharedString,
    /// Whether the status bar is currently showing an editor rejection.
    editor_error_shown: bool,
    ai: Option<Arc<LocalAiService>>,
    ai_busy: bool,
    suggestion: Option<Suggestion>,
    pub(crate) pending_draft: Option<crate::session::PendingDraftInfo>,
    pub(crate) draft_preview_open: bool,
    pub(crate) metric_kind: DocumentMetricKind,
    /// Tied to the active document's editor; rebuilt when the tab changes.
    _editor_wiring: EditorWiring,
    _appearance_observer: Subscription,
    _settings_observer: Subscription,
    _ai_shutdown: Subscription,
    _session_quit: Subscription,
}

/// Creates an editor for a document, with the host behaviour it expects.
///
/// Each open document gets its own entity: that is what makes its undo history,
/// caret and scroll independent of the other tabs.
pub(super) fn build_editor(
    markdown: &str,
    window: &mut Window,
    cx: &mut Context<Workspace>,
) -> Entity<DesktopEditor> {
    cx.new(|cx| {
        let mut editor = DesktopEditor::new(window, cx, markdown);
        editor.set_image_paste_enabled(true);
        editor
    })
}

/// Applies the current typography preferences to `editor`.
pub(super) fn apply_typography(editor: &Entity<DesktopEditor>, cx: &mut App) {
    let preferences = &settings::current(cx).read(cx).editor;
    let typography = TypesetTypography {
        body_font_size: f32::from(preferences.wysiwyg_font_size),
        prose_font_family: preferences.prose_font_family.clone(),
        code_font_family: preferences.code_font_family.clone(),
    };
    editor.update(cx, |editor, cx| editor.set_typography(typography, cx));
}

/// The subscriptions that tie the workspace to one editor entity.
///
/// A window can show more than one document, each with its own editor, so these
/// are rebuilt when the active document changes; dropping the old value is what
/// unsubscribes from the old editor.
struct EditorWiring {
    _observer: Subscription,
    _image_paste: Subscription,
    _link_activated: Subscription,
}

/// Binds the workspace's editor-facing behaviour to `editor`.
///
/// The workspace follows whichever document is in front: its title, its
/// rejected-edit message, the suggestion it may still be holding, and the two
/// events the host has to act on (image paste, link activation).
fn follow_editor(
    editor: &Entity<DesktopEditor>,
    window: &mut Window,
    cx: &mut Context<Workspace>,
) -> EditorWiring {
    let _editor_observer = cx.observe_in(editor, window, |this, _, window, cx| {
        this.update_title(window, cx);
        // Drop the suggestion when the document moved on *or* the
        // presentation changed. The observer fires on editor changes,
        // which includes the mode switch, so this is where a stale
        // suggestion disappears from the UI (AI-01).
        if this.suggestion.as_ref().is_some_and(|suggestion| {
            let editor = this.editor().read(cx);
            editor.revision() != suggestion.revision
                || editor.mode_generation() != suggestion.mode_generation
        }) {
            this.suggestion = None;
        }
        // A rejected edit — typing into a read-only document, or past a
        // boundary — used to be silent. Report it once, when it appears,
        // rather than leaving the user with a key that does nothing.
        let error = this.editor().read(cx).last_error().map(ToString::to_string);
        let has_error = error.is_some();
        match error {
            Some(error) => {
                if this.status.as_ref() != error {
                    this.message(error, cx);
                }
            }
            None if this.editor_error_shown => {
                // The rejection was resolved by a later successful edit,
                // so the stale message goes away instead of sitting there.
                this.message("Ready", cx);
            }
            None => {}
        }
        this.editor_error_shown = has_error;
        // Every edit re-arms the autosave timer; only the newest one writes.
        this.schedule_autosave(window, cx);
        cx.notify();
    });
    let image_paste_subscription =
        cx.subscribe_in(editor, window, |this, _, event: &ImagePaste, window, cx| {
            if this.has_active_document {
                this.paste_image(event.image.clone(), event.target.clone(), window, cx);
            }
        });
    // Following a link is a host decision: the editor classifies the target,
    // the host opens it. A fragment never reaches here because the editor
    // resolves those itself.
    let link_activated_subscription = cx.subscribe_in(
        editor,
        window,
        |this, _, event: &LinkActivated, window, cx| {
            this.follow_link(event.action.clone(), window, cx);
        },
    );

    EditorWiring {
        _observer: _editor_observer,
        _image_paste: image_paste_subscription,
        _link_activated: link_activated_subscription,
    }
}

impl Workspace {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let editor = build_editor("", window, cx);
        apply_typography(&editor, cx);
        let settings_entity = settings::current(cx).clone();
        let _settings_observer = cx.observe(&settings_entity, move |this, _, cx| {
            apply_typography(this.editor(), cx);
        });
        let editor_wiring = follow_editor(&editor, window, cx);
        let appearance_observer = window.observe_window_appearance(settings::sync_system_theme);
        let owner = cx.weak_entity();
        window.on_window_should_close(cx, move |window, cx| {
            if let Some(entity) = owner.upgrade() {
                return entity.update(cx, |this, cx| {
                    if this.file_busy {
                        return false;
                    }
                    if this.editor().read(cx).composing() {
                        this.message("Finish the current text composition before closing.", cx);
                        return false;
                    }
                    if this.any_dirty(cx) {
                        // Hot exit keeps the document in front; the confirmation
                        // below names how many others would go with it.
                        this.save_hot_exit_session(cx);
                        this.file_action(FileAction::Close, window, cx);
                        return false;
                    }
                    true
                });
            }
            true
        });
        let owner_quit = cx.weak_entity();
        let session_quit = cx.on_app_quit(move |_, cx| {
            if let Some(entity) = owner_quit.upgrade() {
                entity.update(cx, |this, cx| {
                    if this.any_dirty(cx) {
                        this.save_hot_exit_session(cx);
                    }
                });
            }
            async move {}
        });
        let mut recent = crate::workspace::recent_files::recent_files_path()
            .as_deref()
            .map(crate::workspace::recent_files::RecentFiles::load)
            .unwrap_or_default();
        // A document that was moved or deleted must not be offered on the welcome
        // screen and then fail when clicked.
        recent.prune_missing();
        let ai = local_ai_service().map(Arc::new);
        let ai_shutdown = cx.on_app_quit({
            let ai = ai.clone();
            move |_, _| {
                let ai = ai.clone();
                async move {
                    if let Some(ai) = ai {
                        ai.shutdown();
                    }
                }
            }
        });
        let view = Self {
            tabs: TabSet::new(Tab::new(Arc::default(), editor)),
            autosave_generation: 0,
            recent,
            frontmatter_panel: None,
            search_results: Vec::new(),
            pending_seek: None,
            has_active_document: false,
            document_generation: 0,
            welcome_focus: cx.focus_handle(),
            folder: cx.new(|cx| TreeState::new(cx)),
            folder_rows: HashMap::new(),
            folder_root: None,
            name_prompt: None,
            folder_loaded: false,
            sidebar_visible: true,
            sidebar_tab: SidebarTab::Files,
            outline: None,
            file_busy: false,
            status: "Ready".into(),
            editor_error_shown: false,
            ai,
            ai_busy: false,
            suggestion: None,
            pending_draft: None,
            draft_preview_open: false,
            metric_kind: DocumentMetricKind::Words,
            _editor_wiring: editor_wiring,
            _appearance_observer: appearance_observer,
            _settings_observer,
            _ai_shutdown: ai_shutdown,
            _session_quit: session_quit,
        };
        view.welcome_focus.focus(window, cx);
        view.update_title(window, cx);
        view
    }

    /// The document the editor is currently showing.
    ///
    /// Reads go through this seam rather than the field so that a second open
    /// document can become a tab without every call site learning about the tab
    /// strip.
    pub(super) fn document(&self) -> &Arc<Document> {
        &self.tabs.active().document
    }

    /// Replaces the document the active tab shows, keeping its editor and
    /// history: saving is not a reason to lose undo.
    pub(super) fn set_document(&mut self, document: Arc<Document>) {
        self.tabs.active_mut().document = document;
    }

    /// The editor entity that shows the active document.
    pub(super) fn editor(&self) -> &Entity<DesktopEditor> {
        &self.tabs.active().editor
    }

    /// Every open document, in strip order.
    pub(super) fn open_tabs(&self) -> &[Tab] {
        self.tabs.tabs()
    }

    /// How many documents are open.
    pub(super) fn tab_count(&self) -> usize {
        self.tabs.len()
    }

    /// Where the document in front sits in the strip.
    pub(super) fn active_tab(&self) -> usize {
        self.tabs.active_index()
    }

    /// Whether any open document has unsaved changes.
    ///
    /// `dirty` answers for the document in front; closing the window drops every
    /// tab, so the question at that point is about all of them.
    pub(super) fn any_dirty(&self, cx: &App) -> bool {
        self.tabs.tabs().iter().any(|tab| tab.is_dirty(cx))
    }

    /// How many open documents have unsaved changes.
    pub(super) fn dirty_tab_count(&self, cx: &App) -> usize {
        self.tabs
            .tabs()
            .iter()
            .filter(|tab| tab.is_dirty(cx))
            .count()
    }

    pub(super) fn dirty(&self, cx: &App) -> bool {
        self.editor().read(cx).markdown() != self.document().markdown
    }

    pub(super) fn document_name(&self) -> std::borrow::Cow<'_, str> {
        self.document()
            .path
            .as_ref()
            .and_then(|path| path.file_name())
            .map(|name| name.to_string_lossy())
            .unwrap_or_else(|| "Untitled".into())
    }

    pub(super) fn update_title(&self, window: &mut Window, cx: &App) {
        if !self.has_active_document {
            window.set_window_title(APP_NAME);
            return;
        }
        let name = self.document_name();
        let marker = if self.dirty(cx) { " •" } else { "" };
        window.set_window_title(&format!("{name}{marker} — {APP_NAME}"));
    }

    pub(super) fn message(&mut self, message: impl Into<SharedString>, cx: &mut Context<Self>) {
        self.status = message.into();
        cx.notify();
    }

    pub(super) fn show_outline(&mut self, cx: &mut Context<Self>) {
        if self.sidebar_visible && self.sidebar_tab == SidebarTab::Outline {
            self.sidebar_visible = false;
        } else {
            self.sidebar_visible = true;
            self.sidebar_tab = SidebarTab::Outline;
        }
        cx.notify();
    }
}
