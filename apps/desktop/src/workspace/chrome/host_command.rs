//! Maps menu actions onto the editor command vocabulary.

use inkpoint_editor_core::table_edit::TableAlignment;
use inkpoint_editor_gpui::{AlignmentChoice, BlockFormat, HostCommand, InlineFormat, TableCommand};

/// Maps formatting actions from the menu to editor commands.
pub(super) fn host_command(
    command: HostCommand,
) -> Option<inkpoint_editor_core::session::EditorCommand> {
    use inkpoint_editor_core::session::EditorCommand as Typeset;
    match command {
        HostCommand::FormatInline(format) => Some(match format {
            InlineFormat::Bold => Typeset::ToggleBold,
            InlineFormat::Italic => Typeset::ToggleItalic,
            InlineFormat::Strikethrough => Typeset::ToggleStrikethrough,
            InlineFormat::Code => Typeset::ToggleInlineCode,
        }),
        HostCommand::FormatBlock(format) => Some(match format {
            BlockFormat::Heading(level) => Typeset::Heading(level),
            BlockFormat::Quote => Typeset::ToggleQuote,
            BlockFormat::UnorderedList => Typeset::ToggleBulletList,
            BlockFormat::OrderedList => Typeset::ToggleOrderedList,
            BlockFormat::TaskList => Typeset::ToggleTaskList,
        }),
        HostCommand::Table(table) => Some(match table {
            TableCommand::InsertRowAbove => Typeset::TableInsertRowAbove,
            TableCommand::InsertRowBelow => Typeset::TableInsertRowBelow,
            TableCommand::DeleteRow => Typeset::TableDeleteRow,
            TableCommand::InsertColumnLeft => Typeset::TableInsertColumnLeft,
            TableCommand::InsertColumnRight => Typeset::TableInsertColumnRight,
            TableCommand::DeleteColumn => Typeset::TableDeleteColumn,
            TableCommand::MoveRowUp => Typeset::TableMoveRowUp,
            TableCommand::MoveRowDown => Typeset::TableMoveRowDown,
            TableCommand::MoveColumnLeft => Typeset::TableMoveColumnLeft,
            TableCommand::MoveColumnRight => Typeset::TableMoveColumnRight,
            TableCommand::SoftBreak => Typeset::TableSoftBreak,
            TableCommand::SetAlignment(alignment) => Typeset::TableSetAlignment(match alignment {
                AlignmentChoice::Default => TableAlignment::Default,
                AlignmentChoice::Left => TableAlignment::Left,
                AlignmentChoice::Center => TableAlignment::Center,
                AlignmentChoice::Right => TableAlignment::Right,
            }),
        }),
        HostCommand::ToggleOutline => None,
    }
}
