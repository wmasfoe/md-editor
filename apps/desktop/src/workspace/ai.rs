//! Local model suggestions: request, preview and accept.
//!
//! The service returns plain suggestion text. Deciding where it may land, and
//! whether the document is still the one it was computed against, stays with the
//! editor view.

use gpui_kit::*;

use super::{Suggestion, Workspace};

use crate::local_ai::LocalAiService;

impl Workspace {
    pub(super) fn request_completion(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.has_active_document && !self.ai_busy {
            self.with_committed_editor(window, cx, Self::request_snapshot_completion);
        }
    }

    pub(super) fn request_snapshot_completion(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(ai) = self.ai.clone() else {
            self.message("The local AI runtime is unavailable in this build.", cx);
            return;
        };
        let editor = self.editor().read(cx);
        let markdown = editor.markdown().to_string();
        let revision = editor.revision();
        let mode_generation = editor.mode_generation();
        let selection = editor.selected_range();
        let Some(prefix) = markdown.get(..selection.start) else {
            return;
        };
        let Some(suffix) = markdown.get(selection.end..) else {
            return;
        };
        let before = prefix
            .char_indices()
            .rev()
            .nth(1_799)
            .map_or(prefix, |(offset, _)| &prefix[offset..]);
        let after = suffix
            .char_indices()
            .nth(600)
            .map_or(suffix, |(offset, _)| &suffix[..offset]);
        if before.trim().is_empty() {
            self.message("Write a few words before requesting a continuation.", cx);
            return;
        }
        let before = before.to_owned();
        let after = after.to_owned();
        self.suggestion = None;
        self.ai_busy = true;
        self.message("Generating a local suggestion…", cx);
        let job = cx
            .background_executor()
            .spawn(async move { ai.complete(&before, &after) });
        cx.spawn_in(window, async move |workspace, cx| {
            let response = job.await;
            let _ = workspace.update_in(cx, |this, _, cx| {
                this.ai_busy = false;
                let editor = this.editor().read(cx);
                let unstable = editor.composing();
                if unstable
                    || editor.revision() != revision
                    || editor.mode_generation() != mode_generation
                    || editor.selected_range() != selection
                {
                    this.message(
                        "Suggestion expired because the document or selection changed.",
                        cx,
                    );
                    return;
                }
                match response {
                    Ok(text) if !text.trim().is_empty() => {
                        this.suggestion = Some(Suggestion {
                            revision,
                            mode_generation,
                            selection,
                            text,
                        });
                        this.message("Local AI suggestion", cx);
                    }
                    Ok(_) => this.message("Local AI returned an empty suggestion.", cx),
                    Err(error) => this.message(format!("Local AI: {error}"), cx),
                }
            });
        })
        .detach();
    }

    pub(super) fn accept_completion(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        let Some(suggestion) = self.suggestion.take() else {
            return;
        };
        let result = self.editor().update(cx, |editor, cx| {
            editor.insert_if_unchanged(
                suggestion.revision,
                suggestion.mode_generation,
                suggestion.selection,
                &suggestion.text,
                cx,
            )
        });
        match result {
            Err(error) => self.message(error, cx),
            Ok(_) => self.message("Suggestion inserted", cx),
        }
    }
}

pub(super) fn local_ai_service() -> Option<LocalAiService> {
    let executable = std::env::current_exe().ok()?;
    let resources = executable.parent()?.parent()?.join("Resources");
    let sidecar = resources.join("llama/llama-server");
    Some(LocalAiService::new(sidecar, crate::app_data::data_root()?))
}
