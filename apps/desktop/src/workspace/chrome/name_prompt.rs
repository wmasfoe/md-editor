//! The one-field dialog used to name a new entry or rename an existing one.
//!
//! Creating and renaming differ only in what the typed name is applied to, so
//! both share one dialog: the same validation, the same Enter/Escape handling and
//! the same error line. The dialog owns the input; the workspace owns the
//! operation, which is why this module decides nothing about the filesystem.

use std::path::PathBuf;

use gpui_kit::base::input::InputState;
use gpui_kit::component::button::Button;
use gpui_kit::component::input::Input;
use gpui_kit::{
    AnyElement, Context, Entity, FontWeight, Hsla, IntoElement, ParentElement, SharedString,
    Styled, Window, div, prelude::*, px,
};

use crate::appearance::Palette;
use crate::workspace::Workspace;

/// What the typed name will be applied to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum NamePromptKind {
    /// A new document inside `directory`.
    NewDocument { directory: PathBuf },
    /// A new folder inside `directory`.
    NewDirectory { directory: PathBuf },
    /// A new name for `path`, in its own folder.
    Rename { path: PathBuf },
}

impl NamePromptKind {
    /// The dialog's title.
    pub(crate) fn title(&self) -> &'static str {
        match self {
            Self::NewDocument { .. } => "New Document",
            Self::NewDirectory { .. } => "New Folder",
            Self::Rename { .. } => "Rename",
        }
    }

    /// The text the field starts with, selected so typing replaces it.
    fn initial(&self) -> String {
        match self {
            Self::NewDocument { .. } => "Untitled.md".to_owned(),
            Self::NewDirectory { .. } => "New Folder".to_owned(),
            Self::Rename { path } => crate::workspace::file_ops::current_name(path),
        }
    }

    /// The label on the confirm button.
    fn confirm_label(&self) -> &'static str {
        match self {
            Self::NewDocument { .. } | Self::NewDirectory { .. } => "Create",
            Self::Rename { .. } => "Rename",
        }
    }
}

/// A name being typed, plus why the last attempt was refused.
pub(crate) struct NamePrompt {
    pub(crate) kind: NamePromptKind,
    pub(crate) input: Entity<InputState>,
    /// Kept after a refusal so the dialog stays open with an explanation.
    pub(crate) error: Option<SharedString>,
    /// Kept so Enter stays wired for the dialog's lifetime.
    pub(crate) _subscription: gpui_kit::Subscription,
}

impl NamePrompt {
    /// Opens the dialog for `kind`, pre-filled and focused.
    pub(crate) fn new(
        kind: NamePromptKind,
        window: &mut Window,
        cx: &mut Context<Workspace>,
    ) -> Self {
        let initial = kind.initial();
        let input = cx.new(|cx| InputState::new(window, cx).placeholder("Name"));
        input.update(cx, |state, cx| {
            state.set_value(initial, window, cx);
            state.focus(window, cx);
        });
        let subscription = cx.subscribe_in(
            &input,
            window,
            |workspace, _, event: &gpui_kit::base::input::InputEvent, window, cx| {
                match event {
                    gpui_kit::base::input::InputEvent::PressEnter { .. } => {
                        workspace.commit_name_prompt(window, cx);
                    }
                    gpui_kit::base::input::InputEvent::Change => {
                        // Editing clears a stale complaint about the old name.
                        if let Some(prompt) = &mut workspace.name_prompt
                            && prompt.error.is_some()
                        {
                            prompt.error = None;
                            cx.notify();
                        }
                    }
                    _ => {}
                }
            },
        );
        Self {
            kind,
            input,
            error: None,
            _subscription: subscription,
        }
    }
}

/// The dialog, drawn over the window while a name is being typed.
pub(crate) fn render(
    prompt: &NamePrompt,
    palette: Palette,
    cx: &mut Context<Workspace>,
) -> impl IntoElement {
    let title = prompt.kind.title();
    let confirm_label = prompt.kind.confirm_label();
    let error = prompt.error.clone();

    let backdrop = div()
        .absolute()
        .inset_0()
        .bg(gpui_kit::black().opacity(0.2));
    let dialog = div()
        .w(px(420.))
        .p_4()
        .rounded_lg()
        .bg(palette.surface)
        .border_1()
        .border_color(palette.border)
        .flex()
        .flex_col()
        .gap_3()
        .child(
            div()
                .text_size(px(15.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(palette.text)
                .child(title),
        )
        .child(
            div()
                .rounded_md()
                .border_1()
                .border_color(palette.border)
                .child(Input::new(&prompt.input).w_full()),
        )
        .when_some(error, |dialog, error| {
            dialog.child(
                div()
                    .text_size(px(12.))
                    .text_color(Hsla::from(gpui_kit::rgb(0xcf222e)))
                    .child(error),
            )
        })
        .child(
            div()
                .flex()
                .justify_end()
                .gap_2()
                .child(
                    Button::new("name-cancel")
                        .label("Cancel")
                        .on_click(cx.listener(|this, _, _, cx| this.cancel_name_prompt(cx))),
                )
                .child(Button::new("name-confirm").label(confirm_label).on_click(
                    cx.listener(|this, _, window, cx| this.commit_name_prompt(window, cx)),
                )),
        );

    backdrop
        .flex()
        .items_start()
        .justify_center()
        .pt(px(120.))
        .child(dialog)
}

/// Draws the dialog only while one is open, so the page keeps its focus
/// otherwise.
pub(crate) fn overlay(
    workspace: &Workspace,
    palette: Palette,
    cx: &mut Context<Workspace>,
) -> Option<AnyElement> {
    let prompt = workspace.name_prompt.as_ref()?;
    Some(render(prompt, palette, cx).into_any_element())
}
