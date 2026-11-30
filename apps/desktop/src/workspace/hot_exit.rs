//! Hot exit: restoring the last session and recovering an unsaved draft.
//!
//! Both are file-backed and best-effort: a missing or unreadable session file
//! opens the welcome screen rather than blocking startup.

use gpui_kit::*;

use super::Workspace;

use crate::document::Document;

impl Workspace {
    pub(crate) fn restore_pending_draft(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = self.pending_draft.take() else {
            return;
        };
        // A draft restore replaces the document's content, not its identity, so
        // it must be one undoable step. Restoring used to clear history, which
        // made the edits the user had just made unrecoverable (DRAFT-01).
        let result = self.editor().update(cx, |editor, cx| {
            let result =
                editor.replace_markdown_undoable(&draft.draft_content, draft.cursor_offset, cx);
            editor.focus(window, cx);
            result
        });
        self.draft_preview_open = false;
        self.update_title(window, cx);
        match result {
            Ok(()) => {
                // The draft has been applied, so its stored copy is spent.
                let _ = crate::session::clear_pending_draft();
                self.message("Draft restored. Cmd+Z returns to your edits.", cx);
            }
            Err(error) => {
                // Keep the stored draft: the restore failed, so it is still the
                // only copy of that text.
                self.message(format!("Draft could not be restored. {error}"), cx);
            }
        }
    }

    pub(crate) fn discard_pending_draft(&mut self, cx: &mut Context<Self>) {
        self.pending_draft = None;
        self.draft_preview_open = false;
        // Only the draft. Clearing the hot-exit session here threw away the
        // current unsaved edits while appearing to dismiss the draft.
        let _ = crate::session::clear_pending_draft();
        self.message("Draft discarded", cx);
    }

    pub(crate) fn save_hot_exit_session(&self, cx: &App) {
        if !self.has_active_document {
            return;
        }
        let is_dirty = self.dirty(cx);
        let markdown = self.editor().read(cx).markdown();
        let cursor_offset = Some(self.editor().read(cx).selected_range().start);
        let file_path = self.document().path.as_deref();
        let _ = crate::session::HotExitSession::save(file_path, markdown, cursor_offset, is_dirty);
    }

    pub(crate) fn check_initial_session(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // The stored draft is its own owner and takes precedence: it is the copy
        // that survived every autosave, while the session may already describe a
        // newer state of the same document.
        let stored_draft = crate::session::load_pending_draft();

        let Ok(Some(session)) = crate::session::HotExitSession::load() else {
            // No session, but a draft may still exist: opening the document it
            // belongs to is what makes the draft reachable again.
            if let Some(draft) = stored_draft {
                self.recover_stored_draft(draft, window, cx);
            }
            return;
        };

        // A named draft whose file is gone comes first: recovering its text as an
        // untitled document is the only way the user keeps it, and the audit found
        // such a draft left in the session file with no entry point at all
        // (DRAFT-03). The session module decides when a draft is orphaned; the
        // workspace only presents it.
        if let Some(draft) = crate::session::orphaned_draft_in(&session) {
            self.install_document(Document::default(), window, cx);
            self.pending_draft = Some(draft);
            self.message(
                "The original file is missing. A saved draft was recovered; save it to keep the text.",
                cx,
            );
            return;
        }

        let Some(active) = session.active_document else {
            return;
        };
        if let Some(path) = active.file_path {
            if path.exists() {
                self.load_document(path, window, cx);
            }
        } else if active.is_untitled && !session.draft_markdown.is_empty() {
            self.install_document(Document::default(), window, cx);
        }

        // Attach the surviving draft to whatever was just opened, so the banner
        // offers it. `install_document` may have found a session-derived draft;
        // the stored copy is the one that cannot have been overwritten.
        if let Some(draft) = stored_draft {
            self.pending_draft = Some(draft);
        }
    }

    /// Opens the document a stored draft belongs to, so its text is reachable.
    pub(super) fn recover_stored_draft(
        &mut self,
        draft: crate::session::PendingDraftInfo,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match draft.file_path.clone() {
            Some(path) if path.exists() => {
                self.load_document(path, window, cx);
                self.pending_draft = Some(draft);
            }
            // The file is gone: recover as an untitled document so the text can
            // still be saved somewhere (DRAFT-03).
            _ => {
                self.install_document(Document::default(), window, cx);
                self.pending_draft = Some(draft);
                self.message("A saved draft was recovered; save it to keep the text.", cx);
            }
        }
    }
}
