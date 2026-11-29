//! The editor's key vocabulary, platform bindings and key context.
//!
//! Bindings are scoped to the editor's own key context so the keys an
//! editor owns do not leak into the rest of the window.

use gpui_kit::{App, KeyBinding, actions};

use super::TypesetView;
use super::find;

actions!(
    inkpoint_typeset,
    [
        OpenFind,
        CloseFind,
        FormatBold,
        FormatItalic,
        FormatCode,
        FormatStrike,
        Heading0,
        Heading1,
        Heading2,
        Heading3,
        Heading4,
        Heading5,
        Heading6,
        ToggleQuote,
        ToggleBulletList,
        ToggleOrderedList,
        ToggleTaskList,
        TableNextCell,
        TablePreviousCell,
        Indent,
        Outdent,
        IndentListItem,
        OutdentListItem,
        MoveLeft,
        SelectLeft,
        MoveRight,
        SelectRight,
        MoveUp,
        SelectUp,
        MoveDown,
        SelectDown,
        MoveWordLeft,
        SelectWordLeft,
        MoveWordRight,
        SelectWordRight,
        SelectAll,
        InsertNewline,
        InsertPlainNewline,
        DeleteBackward,
        DeleteForward,
        DeleteWordBackward,
        DeleteWordForward,
        DeleteToLineStart,
        Undo,
        Redo,
        Copy,
        Cut,
        Paste,
        ToggleSourceMode,
        MoveToLineStart,
        SelectToLineStart,
        MoveToLineEnd,
        SelectToLineEnd,
        MoveToDocumentStart,
        SelectToDocumentStart,
        MoveToDocumentEnd,
        SelectToDocumentEnd,
    ]
);

/// The key context the editor's bindings are scoped to.
const KEY_CONTEXT: &str = "TypesetView";

/// The keystrokes for the commands whose modifier differs per platform.
///
/// Resolved at runtime from the platform the app is actually running on, not
/// from `cfg!(target_os)`, because a binary may run on a different host than
/// the one that built it. `KeyBinding::new` parses statically and cannot resolve
/// `secondary-`, which is why the spelling is assembled here.
pub(super) struct CommandKeys {
    pub(super) find: String,
    pub(super) bold: String,
    pub(super) italic: String,
    pub(super) code: String,
    pub(super) strike: String,
    pub(super) select_all: String,
    pub(super) copy: String,
    pub(super) cut: String,
    pub(super) paste: String,
    pub(super) document_start: String,
    pub(super) document_end: String,
    pub(super) shift_document_start: String,
    pub(super) shift_document_end: String,
    pub(super) line_start: String,
    pub(super) line_end: String,
    pub(super) shift_line_start: String,
    pub(super) shift_line_end: String,
    pub(super) word_left: String,
    pub(super) word_right: String,
    pub(super) shift_word_left: String,
    pub(super) shift_word_right: String,
    pub(super) delete_word_backward: String,
    pub(super) delete_word_forward: String,
    pub(super) delete_line_start: String,
    pub(super) heading_0: String,
    pub(super) heading_1: String,
    pub(super) heading_2: String,
    pub(super) heading_3: String,
    pub(super) heading_4: String,
    pub(super) heading_5: String,
    pub(super) heading_6: String,
    pub(super) bullet_list: String,
    pub(super) ordered_list: String,
    pub(super) task_list: String,
    pub(super) quote: String,
    pub(super) undo: String,
    pub(super) redo: String,
    pub(super) redo_alt: String,
}

impl CommandKeys {
    /// The keys for `os`.
    pub(super) fn for_os(os: gpui_kit::OperatingSystem) -> Self {
        let is_mac = os == gpui_kit::OperatingSystem::Mac;
        let modifier = if is_mac { "cmd" } else { "ctrl" };
        let [(_, bold), (_, italic), (_, code), (_, strike)] = crate::format_shortcuts(os);
        let (
            line_start,
            line_end,
            shift_line_start,
            shift_line_end,
            word_left,
            word_right,
            shift_word_left,
            shift_word_right,
            delete_word_backward,
            delete_word_forward,
            delete_line_start,
            document_start,
            document_end,
            shift_document_start,
            shift_document_end,
        ) = if is_mac {
            (
                "cmd-left".into(),
                "cmd-right".into(),
                "shift-cmd-left".into(),
                "shift-cmd-right".into(),
                "alt-left".into(),
                "alt-right".into(),
                "shift-alt-left".into(),
                "shift-alt-right".into(),
                "alt-backspace".into(),
                "alt-delete".into(),
                "cmd-backspace".into(),
                "cmd-up".into(),
                "cmd-down".into(),
                "shift-cmd-up".into(),
                "shift-cmd-down".into(),
            )
        } else {
            (
                "home".into(),
                "end".into(),
                "shift-home".into(),
                "shift-end".into(),
                "ctrl-left".into(),
                "ctrl-right".into(),
                "shift-ctrl-left".into(),
                "shift-ctrl-right".into(),
                "ctrl-backspace".into(),
                "ctrl-delete".into(),
                "ctrl-u".into(),
                "ctrl-home".into(),
                "ctrl-end".into(),
                "shift-ctrl-home".into(),
                "shift-ctrl-end".into(),
            )
        };
        Self {
            find: format!("{modifier}-f"),
            bold,
            italic,
            code,
            strike,
            heading_0: format!("{modifier}-0"),
            heading_1: format!("{modifier}-1"),
            heading_2: format!("{modifier}-2"),
            heading_3: format!("{modifier}-3"),
            heading_4: format!("{modifier}-4"),
            heading_5: format!("{modifier}-5"),
            heading_6: format!("{modifier}-6"),
            bullet_list: format!("{modifier}-shift-u"),
            ordered_list: format!("{modifier}-shift-o"),
            task_list: format!("{modifier}-shift-t"),
            quote: format!("{modifier}-shift-q"),
            select_all: format!("{modifier}-a"),
            copy: format!("{modifier}-c"),
            cut: format!("{modifier}-x"),
            paste: format!("{modifier}-v"),
            document_start,
            document_end,
            shift_document_start,
            shift_document_end,
            line_start,
            line_end,
            shift_line_start,
            shift_line_end,
            word_left,
            word_right,
            shift_word_left,
            shift_word_right,
            delete_word_backward,
            delete_word_forward,
            delete_line_start,
            undo: format!("{modifier}-z"),
            redo: format!("{modifier}-shift-z"),
            redo_alt: format!("{modifier}-y"),
        }
    }
}

impl TypesetView {
    /// The key-binding context for the current caret and mode.
    ///
    /// Two things the audit found wrong live here:
    ///
    /// * Source mode must not claim the table-cell context. Cell navigation and
    ///   last-cell row growth belong to the rendered view; in source mode Tab is
    ///   plain text editing (TABLE-SOURCE-01).
    /// * A collapsed caret in prose still needs the general `Indent` action. It
    ///   used to fall through to the bare context with no Tab binding, so the
    ///   keystroke reached the text input and inserted a literal tab (TAB-01).
    pub(super) fn key_context(&mut self) -> &'static str {
        if self.source_mode() {
            return if self.editor.selection().is_collapsed() {
                KEY_CONTEXT
            } else {
                "TypesetView has_selection"
            };
        }
        if self.editor.navigate_table(false).is_some() {
            "TypesetView table_cell"
        } else if self.editor.is_in_list() {
            "TypesetView list_item"
        } else if !self.editor.selection().is_collapsed() {
            "TypesetView has_selection"
        } else {
            KEY_CONTEXT
        }
    }

    /// Binds the movement keys.
    /// Binds the editor's keys inside the editor's own key context.
    ///
    /// Scoped, not app-global: an unscoped `backspace` or `cmd-a` would claim
    /// those keys everywhere, so a focused settings field or a tree rename would
    /// silently lose them.
    pub fn bind_keys(cx: &mut App) {
        let keys = CommandKeys::for_os(cx.platform_info().os);
        let load = |key: &str, action: Box<dyn gpui_kit::Action>, cx: &mut App| {
            KeyBinding::load(
                key,
                action,
                Some(std::rc::Rc::new(
                    gpui_kit::KeyBindingContextPredicate::parse(KEY_CONTEXT)
                        .expect("editor context"),
                )),
                false,
                None,
                cx,
            )
            .expect("key binding")
        };
        let bindings = vec![
            KeyBinding::new("escape", find::CloseFind, Some("TypesetFind")),
            KeyBinding::new("escape", CloseFind, Some(KEY_CONTEXT)),
            KeyBinding::new("cmd-/", ToggleSourceMode, Some(KEY_CONTEXT)),
            KeyBinding::new("ctrl-/", ToggleSourceMode, Some(KEY_CONTEXT)),
            KeyBinding::new("cmd-h", find::ToggleReplace, Some("TypesetFind")),
            KeyBinding::new("ctrl-h", find::ToggleReplace, Some("TypesetFind")),
            KeyBinding::new("alt-cmd-f", find::ToggleReplace, Some("TypesetFind")),
            KeyBinding::new("alt-ctrl-f", find::ToggleReplace, Some("TypesetFind")),
            KeyBinding::new("alt-cmd-c", find::ToggleCaseSensitive, Some("TypesetFind")),
            KeyBinding::new("alt-ctrl-c", find::ToggleCaseSensitive, Some("TypesetFind")),
            KeyBinding::new("alt-cmd-w", find::ToggleWholeWord, Some("TypesetFind")),
            KeyBinding::new("alt-ctrl-w", find::ToggleWholeWord, Some("TypesetFind")),
            KeyBinding::new("alt-cmd-r", find::ToggleRegex, Some("TypesetFind")),
            KeyBinding::new("alt-ctrl-r", find::ToggleRegex, Some("TypesetFind")),
            KeyBinding::new("tab", TableNextCell, Some("TypesetView && table_cell")),
            KeyBinding::new(
                "shift-tab",
                TablePreviousCell,
                Some("TypesetView && table_cell"),
            ),
            KeyBinding::new("tab", IndentListItem, Some("TypesetView && list_item")),
            KeyBinding::new(
                "shift-tab",
                OutdentListItem,
                Some("TypesetView && list_item"),
            ),
            KeyBinding::new("tab", Indent, Some("TypesetView && has_selection")),
            // A collapsed caret in prose is the common Tab case. Without this the
            // keystroke falls through to the text input, which inserts a literal
            // tab instead of indenting the line (TAB-01).
            KeyBinding::new("tab", Indent, Some(KEY_CONTEXT)),
            KeyBinding::new("shift-tab", Outdent, Some(KEY_CONTEXT)),
            KeyBinding::new("shift-enter", InsertPlainNewline, Some(KEY_CONTEXT)),
            KeyBinding::new("left", MoveLeft, Some(KEY_CONTEXT)),
            KeyBinding::new("shift-left", SelectLeft, Some(KEY_CONTEXT)),
            KeyBinding::new("right", MoveRight, Some(KEY_CONTEXT)),
            KeyBinding::new("shift-right", SelectRight, Some(KEY_CONTEXT)),
            KeyBinding::new("up", MoveUp, Some(KEY_CONTEXT)),
            KeyBinding::new("shift-up", SelectUp, Some(KEY_CONTEXT)),
            KeyBinding::new("down", MoveDown, Some(KEY_CONTEXT)),
            KeyBinding::new("shift-down", SelectDown, Some(KEY_CONTEXT)),
            KeyBinding::new("home", MoveToLineStart, Some(KEY_CONTEXT)),
            KeyBinding::new("shift-home", SelectToLineStart, Some(KEY_CONTEXT)),
            KeyBinding::new("end", MoveToLineEnd, Some(KEY_CONTEXT)),
            KeyBinding::new("shift-end", SelectToLineEnd, Some(KEY_CONTEXT)),
            KeyBinding::new("enter", InsertNewline, Some(KEY_CONTEXT)),
            KeyBinding::new("backspace", DeleteBackward, Some(KEY_CONTEXT)),
            KeyBinding::new("delete", DeleteForward, Some(KEY_CONTEXT)),
            load(&keys.find, Box::new(OpenFind), cx),
            load(&keys.bold, Box::new(FormatBold), cx),
            load(&keys.italic, Box::new(FormatItalic), cx),
            load(&keys.code, Box::new(FormatCode), cx),
            load(&keys.strike, Box::new(FormatStrike), cx),
            load(&keys.heading_0, Box::new(Heading0), cx),
            load(&keys.heading_1, Box::new(Heading1), cx),
            load(&keys.heading_2, Box::new(Heading2), cx),
            load(&keys.heading_3, Box::new(Heading3), cx),
            load(&keys.heading_4, Box::new(Heading4), cx),
            load(&keys.heading_5, Box::new(Heading5), cx),
            load(&keys.heading_6, Box::new(Heading6), cx),
            load(&keys.bullet_list, Box::new(ToggleBulletList), cx),
            load(&keys.ordered_list, Box::new(ToggleOrderedList), cx),
            load(&keys.task_list, Box::new(ToggleTaskList), cx),
            load(&keys.quote, Box::new(ToggleQuote), cx),
            load(&keys.copy, Box::new(Copy), cx),
            load(&keys.cut, Box::new(Cut), cx),
            load(&keys.paste, Box::new(Paste), cx),
            load(&keys.select_all, Box::new(SelectAll), cx),
            load(&keys.undo, Box::new(Undo), cx),
            load(&keys.redo, Box::new(Redo), cx),
            load(&keys.redo_alt, Box::new(Redo), cx),
            load(&keys.line_start, Box::new(MoveToLineStart), cx),
            load(&keys.line_end, Box::new(MoveToLineEnd), cx),
            load(&keys.shift_line_start, Box::new(SelectToLineStart), cx),
            load(&keys.shift_line_end, Box::new(SelectToLineEnd), cx),
            load(&keys.word_left, Box::new(MoveWordLeft), cx),
            load(&keys.word_right, Box::new(MoveWordRight), cx),
            load(&keys.shift_word_left, Box::new(SelectWordLeft), cx),
            load(&keys.shift_word_right, Box::new(SelectWordRight), cx),
            load(&keys.document_start, Box::new(MoveToDocumentStart), cx),
            load(&keys.document_end, Box::new(MoveToDocumentEnd), cx),
            load(
                &keys.shift_document_start,
                Box::new(SelectToDocumentStart),
                cx,
            ),
            load(&keys.shift_document_end, Box::new(SelectToDocumentEnd), cx),
            load(&keys.delete_word_backward, Box::new(DeleteWordBackward), cx),
            load(&keys.delete_word_forward, Box::new(DeleteWordForward), cx),
            load(&keys.delete_line_start, Box::new(DeleteToLineStart), cx),
        ];
        cx.bind_keys(bindings);
    }
}
