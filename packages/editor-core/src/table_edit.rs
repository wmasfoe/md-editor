//! Table structure commands: row and column insert/delete, and alignment.
//!
//! These live in the core because they are document semantics, not UI. A row
//! handle, a column handle and an alignment menu are three ways of asking for
//! the same source transformation, and every entry point must produce the same
//! bytes, the same selection and the same undo record. Implementing them in the
//! GPUI layer would mean the next entry point re-implements them.
//!
//! Two different editing strategies are used deliberately:
//!
//! * **Insert** rebuilds the affected lines from their trimmed cell text. The
//!   historical contract only requires that structure and order are right, and
//!   rebuilding is the only way to pad a ragged row consistently.
//! * **Delete** is byte-surgical: it removes exactly the target cell and its
//!   delimiter. `TABLE-COL-01` requires the other bytes, pipes and spacing to
//!   survive, and a rebuild would normalise them.
//!
//! Every command returns `None` rather than a half-applied edit when the
//! request is not representable, so a caller can report "not available" and the
//! source stays byte-identical. That is the `TABLE-GUARD-01` contract.

use std::ops::Range;

use crate::{BlockKind, MarkdownDocument, SourceBlock, SourceEdit};

/// Column alignment, matching the GFM delimiter markers.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TableAlignment {
    Default,
    Left,
    Center,
    Right,
}

impl TableAlignment {
    /// The delimiter cell text for this alignment.
    fn marker(self) -> &'static str {
        match self {
            Self::Default => "---",
            Self::Left => ":---",
            Self::Center => ":---:",
            Self::Right => "---:",
        }
    }
}

/// One source line of a table and its cell slots.
///
/// A slot is the raw byte range between two delimiters, padding included. That
/// is what a surgical delete needs; inserts trim it first.
struct RowLayout {
    line: Range<usize>,
    cells: Vec<Range<usize>>,
}

impl RowLayout {
    /// Cell index whose slot contains `caret`, if any.
    fn cell_at(&self, caret: usize) -> Option<usize> {
        self.cells
            .iter()
            .position(|cell| cell.start <= caret && caret <= cell.end)
    }
}

/// A table's source structure: header line, delimiter line, body lines.
struct TableLayout {
    /// `rows[0]` is the header, `rows[1]` the delimiter, `rows[2..]` the body.
    rows: Vec<RowLayout>,
    leading_pipe: bool,
    /// Whether the header line ends with a pipe.
    ///
    /// GFM allows a table with no trailing pipe, and the surgical column insert
    /// anchors on an existing pipe. Without this, appending to such a row put the
    /// new delimiter where no pipe preceded it: measured, `| a | b` became
    /// `| a | b  |` and the delimiter row `| - | -` became `| - | - --- |`, so
    /// the row grew stray bytes and no column appeared.
    trailing_pipe: bool,
}

impl TableLayout {
    fn columns(&self) -> usize {
        self.rows.first().map_or(0, |row| row.cells.len())
    }

    /// Index of the row containing `caret`.
    fn row_at(&self, caret: usize) -> Option<usize> {
        self.rows
            .iter()
            .position(|row| row.line.start <= caret && caret <= row.line.end)
    }
}

/// Builds the layout of the table containing `caret`.
fn layout_at(source: &str, caret: usize) -> Option<TableLayout> {
    let table = table_at(source, caret)?;
    layout_of(source, &table)
}

fn table_at(source: &str, caret: usize) -> Option<SourceBlock> {
    fn find(blocks: &[SourceBlock], caret: usize) -> Option<SourceBlock> {
        for block in blocks {
            if block.kind == BlockKind::Table && block.range.contains(&caret) {
                return Some(block.clone());
            }
            if let Some(found) = find(&block.children, caret) {
                return Some(found);
            }
        }
        None
    }
    find(&MarkdownDocument::new(source).blocks().ok()?, caret)
}

fn layout_of(source: &str, table: &SourceBlock) -> Option<TableLayout> {
    let mut rows = Vec::new();
    let mut line_start = table.range.start;
    for line in source.get(table.range.clone())?.split_inclusive('\n') {
        let content_end = line.trim_end_matches('\n').len();
        let line_range = line_start..line_start + content_end;
        // A table nested in a blockquote or a list carries that container's
        // prefix on every line (`> | a | b |`, `  | - | - |`). Scanning from the
        // line start would treat the prefix as the first cell's text, so a
        // quoted 2-column table reported three cells per row with `> ` as the
        // first one — the handles then pointed at container syntax. The prefix
        // is skipped for the scan only; `line` keeps the full range so inserts
        // and deletes still address whole lines.
        let prefix = container_prefix_len(&source[line_range.clone()]);
        rows.push(RowLayout {
            cells: cell_slots(source, line_start + prefix..line_start + content_end)?,
            line: line_range,
        });
        line_start += line.len();
    }
    if rows.len() < 2 {
        return None;
    }
    let header_text = source.get(rows[0].line.clone())?;
    let leading_pipe = header_text
        .trim_start()
        .trim_start_matches('>')
        .trim_start()
        .starts_with('|');
    let trailing_pipe = header_text.trim_end().ends_with('|');
    Some(TableLayout {
        rows,
        leading_pipe,
        trailing_pipe,
    })
}

/// Bytes of container prefix before a table row's own content.
///
/// Blockquote markers repeat per line and a list item's continuation lines are
/// indented, so the prefix is a mix of whitespace, `>` markers and a leading
/// list marker. Stripping it is what lets a nested table be read as a table
/// rather than as text that happens to contain pipes.
fn container_prefix_len(text: &str) -> usize {
    let mut consumed = 0usize;
    let mut rest = text;
    loop {
        let trimmed = rest.trim_start_matches([' ', '\t']);
        consumed += rest.len() - trimmed.len();
        rest = trimmed;
        if let Some(after) = rest.strip_prefix('>') {
            consumed += 1;
            rest = after;
            continue;
        }
        // A list marker only appears on the item's first line; a fence or table
        // starting there is still the item's content.
        if let Some(after) = strip_list_marker(rest) {
            consumed += rest.len() - after.len();
            rest = after;
            continue;
        }
        break;
    }
    consumed
}

/// Strips a `- `, `* `, `+ ` or `1. ` list marker.
fn strip_list_marker(text: &str) -> Option<&str> {
    if let Some(after) = text
        .strip_prefix("- ")
        .or_else(|| text.strip_prefix("* "))
        .or_else(|| text.strip_prefix("+ "))
    {
        return Some(after);
    }
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 || digits > 9 {
        return None;
    }
    let rest = &text[digits..];
    rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") "))
}

/// Raw cell slots of one row line: the bytes between consecutive delimiters.
///
/// Mirrors the projection's scanner so the two agree on where a cell ends: an
/// escaped pipe and a pipe inside an inline code span are content, not
/// structure.
fn cell_slots(source: &str, line: Range<usize>) -> Option<Vec<Range<usize>>> {
    let text = source.get(line.clone())?;
    let pipes = pipe_offsets(text);
    let mut slots = Vec::new();
    let mut start = 0usize;
    for (index, pipe) in pipes.iter().copied().enumerate() {
        if index == 0 && pipe == 0 {
            start = 1;
            continue;
        }
        slots.push(line.start + start..line.start + pipe);
        start = pipe + 1;
    }
    if pipes.last().is_none_or(|pipe| pipe + 1 != text.len()) {
        slots.push(line.start + start..line.end);
    }
    Some(slots)
}

/// Offsets of unescaped pipes outside inline code spans.
fn pipe_offsets(text: &str) -> Vec<usize> {
    let bytes = text.as_bytes();
    let mut pipes = Vec::new();
    let mut offset = 0;
    let mut code_ticks = 0;
    let mut escaped = false;
    while offset < bytes.len() {
        match bytes[offset] {
            b'\\' => {
                let start = offset;
                while bytes.get(offset) == Some(&b'\\') {
                    offset += 1;
                }
                escaped = (offset - start) % 2 == 1;
                continue;
            }
            b'|' if !escaped && code_ticks == 0 => pipes.push(offset),
            b'`' if !escaped => {
                let start = offset;
                while bytes.get(offset) == Some(&b'`') {
                    offset += 1;
                }
                let run = offset - start;
                code_ticks = if code_ticks == run {
                    0
                } else if code_ticks == 0 {
                    run
                } else {
                    code_ticks
                };
                escaped = false;
                continue;
            }
            _ => {}
        }
        if bytes[offset] != b'\\' {
            escaped = false;
        }
        offset += 1;
    }
    pipes
}

/// Trims surrounding padding from a cell slot.
fn trimmed<'a>(source: &'a str, slot: &Range<usize>) -> &'a str {
    source.get(slot.clone()).unwrap_or_default().trim()
}

/// Serialises one row line from its cell texts.
fn serialize(cells: &[&str], leading_pipe: bool) -> String {
    let body = cells.join(" | ");
    if leading_pipe {
        format!("| {body} |")
    } else {
        body
    }
}

/// Cell texts of `row`, padded with empty cells up to `columns`.
fn padded_cells<'a>(source: &'a str, row: &RowLayout, columns: usize) -> Vec<&'a str> {
    let mut cells: Vec<&str> = row.cells.iter().map(|slot| trimmed(source, slot)).collect();
    while cells.len() < columns {
        cells.push("");
    }
    cells
}

/// A cell address inside a table, together with that table's shape.
///
/// A pointer lands on one cell; the row handle and the column handle are then
/// two questions about that same address. Reporting the shape alongside lets a
/// caller hide a handle whose edit would be unrepresentable *before* the user
/// clicks it, instead of letting the click fail afterwards.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TableCell {
    /// Index into the table's source lines: 0 header, 1 delimiter, 2.. body.
    pub row: usize,
    /// Index into the row's cells.
    pub column: usize,
    /// How many source lines the table has.
    pub rows: usize,
    /// How many cells the widest row has.
    pub columns: usize,
    /// A byte offset inside this cell.
    ///
    /// The insert commands take an offset and resolve the row themselves, so a
    /// handle click has to carry one: without it the caller would have to
    /// re-derive the offset from a row and column index.
    pub offset: usize,
}

/// One cell of a table with the byte slot it occupies.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TableCellSlot {
    /// The cell's address.
    pub cell: TableCell,
    /// The cell's raw byte slot, padding included.
    pub range: Range<usize>,
}

/// Every table's cells, one group per table, in document order.
///
/// Parsing a long document is the expensive part, so this takes the blocks the
/// caller already parsed rather than parsing again: a renderer that has them
/// must not pay for the parse twice just to place handles.
pub fn table_cells_in(source: &str, blocks: &[SourceBlock]) -> Vec<Vec<TableCellSlot>> {
    let mut tables = Vec::new();
    collect_tables(blocks, &mut tables);
    tables
        .into_iter()
        .filter_map(|table| cells_of(source, &table))
        .collect()
}

fn collect_tables(blocks: &[SourceBlock], out: &mut Vec<SourceBlock>) {
    for block in blocks {
        if block.kind == BlockKind::Table {
            out.push(block.clone());
        }
        collect_tables(&block.children, out);
    }
}

fn cells_of(source: &str, table: &SourceBlock) -> Option<Vec<TableCellSlot>> {
    let layout = layout_of(source, table)?;
    let rows = layout.rows.len();
    let columns = layout.columns();
    let mut slots = Vec::with_capacity(rows * columns);
    for (row, line) in layout.rows.iter().enumerate() {
        for (column, range) in line.cells.iter().enumerate() {
            slots.push(TableCellSlot {
                cell: TableCell {
                    row,
                    column,
                    rows,
                    columns,
                    offset: range.start,
                },
                range: range.clone(),
            });
        }
    }
    Some(slots)
}

/// Inserts a body row above the row containing `caret`.
pub fn insert_row_above(source: &str, caret: usize) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    // Above the header or the delimiter there is no table content, so the only
    // meaningful position is before the first body row.
    let before_body = match row {
        0 | 1 => 2,
        index => index,
    };
    insert_body_row_at(source, &layout, before_body, true)
}

/// Inserts a body row below the row containing `caret`.
pub fn insert_row_below(source: &str, caret: usize) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    // Below the header still means the first body row: a row between the header
    // and its delimiter would not be part of the table.
    let (before_body, above) = match row {
        0 | 1 => (2, true),
        index => (index + 1, false),
    };
    insert_body_row_at(source, &layout, before_body, above)
}

/// Inserts a body row at `row_index` in the layout's row list.
///
/// `above` places the new line before that row, otherwise after it. When the row
/// is past the last body row the line is appended at the end of the table.
fn insert_body_row_at(
    source: &str,
    layout: &TableLayout,
    row_index: usize,
    above: bool,
) -> Option<SourceEdit> {
    let columns = layout.columns();
    if columns == 0 {
        return None;
    }
    // A single space is the established placeholder for an empty cell: a truly
    // empty cell is unstable across some GFM parse paths, and this matches the
    // row-append convention the editor already uses.
    let empty: Vec<&str> = vec![" "; columns];
    let row_text = serialize(&empty, layout.leading_pipe);

    // `above` only means something when there is a row at `row_index`. Past the
    // last row it is a request to append, not to insert before the final line:
    // honouring it there put the new row *above the delimiter*, which split a
    // header-only table into a paragraph and a table.
    let (anchor, above) = match layout.rows.get(row_index) {
        Some(row) => (row, above),
        None => (layout.rows.last()?, false),
    };
    let has_newline = source.get(anchor.line.end..anchor.line.end + 1) == Some("\n");
    let offset = if above {
        anchor.line.start
    } else if has_newline {
        anchor.line.end + 1
    } else {
        anchor.line.end
    };
    let text = if above || has_newline {
        format!("{row_text}\n")
    } else {
        format!("\n{row_text}")
    };
    Some(SourceEdit {
        range: offset..offset,
        replacement: text,
        selection_after: offset..offset,
    })
}

/// Deletes the body row containing `caret`.
///
/// The header and delimiter rows are structure, not content: deleting either
/// would leave something that is no longer a table, so both are refused.
pub fn delete_row(source: &str, caret: usize) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    if row < 2 {
        return None;
    }
    let line = &layout.rows[row].line;
    // Consume the line's own newline so the deletion removes a line rather than
    // leaving a blank one. The last line has none, so it stops at the line end.
    let end = if source.get(line.end..line.end + 1) == Some("\n") {
        line.end + 1
    } else {
        line.end
    };
    Some(SourceEdit {
        range: line.start..end,
        replacement: String::new(),
        selection_after: line.start..line.start,
    })
}

/// Inserts an empty column to the left of the column containing `caret`.
pub fn insert_column_left(source: &str, caret: usize) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    let column = layout.rows.get(row)?.cell_at(caret)?;
    insert_column(source, &layout, column)
}

/// Inserts an empty column to the right of the column containing `caret`.
pub fn insert_column_right(source: &str, caret: usize) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    let column = layout.rows.get(row)?.cell_at(caret)?;
    insert_column(source, &layout, column + 1)
}

/// Inserts a column at `column`, preserving every existing byte when it can.
///
/// Two strategies, chosen per row:
///
/// * **Surgical** when the row already has the full column count and uses a
///   leading pipe: one new delimiter plus the new cell is inserted at the
///   target cell's boundary, so existing padding, pipes and content keep their
///   bytes.
/// * **Rebuild** otherwise. A ragged row must gain its missing cells
///   (`TABLE-RAGGED-01`) and a row without a leading pipe has no delimiter to
///   anchor against, so both are rebuilt from trimmed cell text.
fn insert_column(source: &str, layout: &TableLayout, column: usize) -> Option<SourceEdit> {
    let columns = layout.columns();
    if columns == 0 || column > columns {
        return None;
    }
    let start = layout.rows.first()?.line.start;
    let end = layout.rows.last()?.line.end;
    let mut replacement = String::with_capacity(end - start);
    let mut cursor = start;

    for (index, row) in layout.rows.iter().enumerate() {
        // The delimiter row needs a real marker; every other row gets an empty
        // cell. The text includes the closing pipe so it reads as
        // "<new cell> | <existing cell>".
        let insert = if index == 1 { " --- |" } else { "  |" };
        let full_row = row.cells.len() == columns;
        // Anchoring on an existing pipe needs both ends of the row to have one.
        if layout.leading_pipe && layout.trailing_pipe && full_row {
            // Insert before the target cell, or after the final pipe when
            // appending past the last column.
            let offset = row
                .cells
                .get(column)
                .map_or(row.line.end, |slot| slot.start);
            replacement.push_str(source.get(cursor..offset)?);
            replacement.push_str(insert);
            cursor = offset;
            continue;
        }
        let mut cells = padded_cells(source, row, columns);
        let filler = if index == 1 { "---" } else { "" };
        cells.insert(column, filler);
        replacement.push_str(source.get(cursor..row.line.start)?);
        replacement.push_str(&serialize(&cells, layout.leading_pipe));
        cursor = row.line.end;
    }
    replacement.push_str(source.get(cursor..end)?);

    let caret = start + replacement.len();
    Some(SourceEdit {
        range: start..end,
        replacement,
        selection_after: caret..caret,
    })
}

/// Deletes the column containing `caret`.
///
/// A table needs at least one column, so the last one is refused. Rows that do
/// not have this cell (a legal ragged row) are left byte-identical.
pub fn delete_column(source: &str, caret: usize) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let columns = layout.columns();
    if columns <= 1 {
        return None;
    }
    let row = layout.row_at(caret)?;
    let column = layout.rows.get(row)?.cell_at(caret)?;
    if column >= columns {
        return None;
    }

    // Byte-surgical: for each row that actually has this cell, remove the cell
    // slot together with the delimiter that precedes it. Rows without the cell
    // are skipped, so their bytes stay untouched.
    let mut removals = Vec::new();
    for row in &layout.rows {
        if column >= row.cells.len() {
            continue;
        }
        let slot = &row.cells[column];
        // `slot.start - 1` is the delimiter that opens this cell: a cell slot
        // always starts immediately after a pipe, except for a first cell with
        // no leading pipe, which instead consumes the pipe that follows it.
        let start = if slot.start > row.line.start {
            slot.start - 1
        } else {
            slot.start
        };
        let end = if start == slot.start {
            slot.end + 1
        } else {
            slot.end
        };
        removals.push((start, end.min(row.line.end)));
    }
    if removals.is_empty() {
        return None;
    }

    // Build the replacement by walking the source once and skipping removals.
    let start = layout.rows.first()?.line.start;
    let end = layout.rows.last()?.line.end;
    let mut replacement = String::with_capacity(end - start);
    let mut cursor = start;
    for (remove_start, remove_end) in removals {
        replacement.push_str(source.get(cursor..remove_start)?);
        cursor = remove_end;
    }
    replacement.push_str(source.get(cursor..end)?);
    let caret_after = start + replacement.len();
    Some(SourceEdit {
        range: start..end,
        replacement,
        selection_after: caret_after..caret_after,
    })
}

/// Moves the body row containing `caret` one row up or down.
///
/// The header and the delimiter are structure rather than content, so a caret in
/// either one moves the first body row: those two lines cannot change places with
/// a body row without ceasing to be a table.
pub fn move_row(source: &str, caret: usize, up: bool) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    let moved = if row < 2 { 2 } else { row };
    if moved >= layout.rows.len() {
        return None;
    }
    let target = if up { moved.checked_sub(1)? } else { moved + 1 };
    // Both ends of the body are as far as a row can go.
    if target < 2 || target >= layout.rows.len() {
        return None;
    }
    let (first, second) = if up { (target, moved) } else { (moved, target) };
    let first_row = layout.rows[first].line.clone();
    let second_row = layout.rows[second].line.clone();
    let range = first_row.start..second_row.end;
    // A row's range stops before the line ending, so the separator between the two
    // has to be carried over explicitly; joining the texts directly welded the rows
    // together and broke the table.
    let separator = &source[first_row.end..second_row.start];
    let replacement = format!(
        "{}{separator}{}",
        &source[second_row.clone()],
        &source[first_row.clone()]
    );
    // The caret stays in the row that moved, at the same offset inside it.
    let offset = caret.saturating_sub(layout.rows[moved].line.start);
    let start = first_row.start
        + if up {
            0
        } else {
            second_row.len() + separator.len()
        };
    let caret_after = (start + offset).min(range.end);
    Some(SourceEdit {
        range,
        replacement,
        selection_after: caret_after..caret_after,
    })
}

/// Moves the column containing `caret` one column left or right.
///
/// Every row is rewritten, the delimiter row included: it holds the alignment of
/// each column, so leaving it behind would move the text without moving the
/// alignment that belongs to it.
pub fn move_column(source: &str, caret: usize, left: bool) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    let column = layout.rows[row].cell_at(caret)?;
    let columns = layout.columns();
    let target = if left {
        column.checked_sub(1)?
    } else {
        column + 1
    };
    if target >= columns {
        return None;
    }
    let start = layout.rows.first()?.line.start;
    let end = layout.rows.last()?.line.end;
    let mut replacement = String::with_capacity(end - start);
    let mut cursor = start;
    for table_row in &layout.rows {
        // Copy whatever separated the previous row from this one, so a table using
        // CRLF keeps using it.
        replacement.push_str(&source[cursor..table_row.line.start]);
        let mut cells = padded_cells(source, table_row, columns);
        if column < cells.len() && target < cells.len() {
            cells.swap(column, target);
        }
        replacement.push_str(&serialize(&cells, layout.leading_pipe));
        cursor = table_row.line.end;
    }
    Some(SourceEdit {
        range: start..end,
        replacement,
        selection_after: caret..caret,
    })
}

/// Moves the body row containing `caret` to the layout row `target`.
///
/// One edit, however far the row travels: a drag that lands three rows down is the
/// same gesture as one that lands next door, and it should cost one undoing.
pub fn move_row_to(source: &str, caret: usize, target: usize) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    let moved = if row < 2 { 2 } else { row };
    let last = layout.rows.len().checked_sub(1)?;
    if moved > last || target < 2 || target > last || target == moved {
        return None;
    }

    // The order the rows are written in, then the same order applied to the source.
    let mut order: Vec<usize> = (0..layout.rows.len()).collect();
    let item = order.remove(moved);
    order.insert(target, item);

    let start = layout.rows.first()?.line.start;
    let end = layout.rows.last()?.line.end;
    // The line ending is taken from the table itself rather than assumed, so a
    // CRLF table keeps using CRLF. It cannot be copied position by position: the
    // rows are reordered, so the row that follows a given one changes.
    let separator = layout
        .rows
        .get(1)
        .map(|row| source[layout.rows[0].line.end..row.line.start].to_owned())
        .unwrap_or_default();
    let mut replacement = String::with_capacity(end - start);
    let mut moved_at = None;
    for (position, &index) in order.iter().enumerate() {
        if position > 0 {
            replacement.push_str(&separator);
        }
        if index == moved {
            moved_at = Some(replacement.len());
        }
        replacement.push_str(&source[layout.rows[index].line.clone()]);
    }

    let offset = caret.saturating_sub(layout.rows[moved].line.start);
    let caret_after = moved_at.map_or(caret, |base| start + base + offset);
    Some(SourceEdit {
        range: start..end,
        replacement,
        selection_after: caret_after..caret_after,
    })
}

/// Moves the column containing `caret` to `target`.
///
/// Every row is rewritten, the delimiter row included, so the alignment travels
/// with the column instead of staying behind at the old index.
pub fn move_column_to(source: &str, caret: usize, target: usize) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    let column = layout.rows[row].cell_at(caret)?;
    let columns = layout.columns();
    if target >= columns || target == column {
        return None;
    }

    let mut order: Vec<usize> = (0..columns).collect();
    let item = order.remove(column);
    order.insert(target, item);

    let start = layout.rows.first()?.line.start;
    let end = layout.rows.last()?.line.end;
    let mut replacement = String::with_capacity(end - start);
    let mut cursor = start;
    for table_row in &layout.rows {
        replacement.push_str(&source[cursor..table_row.line.start]);
        let cells = padded_cells(source, table_row, columns);
        let reordered: Vec<&str> = order
            .iter()
            .map(|&index| cells.get(index).copied().unwrap_or_default())
            .collect();
        replacement.push_str(&serialize(&reordered, layout.leading_pipe));
        cursor = table_row.line.end;
    }
    Some(SourceEdit {
        range: start..end,
        replacement,
        selection_after: caret..caret,
    })
}

/// Inserts a soft break inside the table cell containing `caret`.
///
/// A cell cannot hold a raw newline — that ends the row and the table with it — so
/// the break is written as `<br>`, which is what GFM renders as a line break inside
/// the cell.
pub fn soft_break_in_cell(source: &str, caret: usize) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    layout.rows[row].cell_at(caret)?;
    let caret_after = caret + "<br>".len();
    Some(SourceEdit {
        range: caret..caret,
        replacement: "<br>".to_owned(),
        selection_after: caret_after..caret_after,
    })
}

/// Sets the alignment of the column containing `caret`.
///
/// Only the delimiter cell for that column changes; content rows and the other
/// delimiter cells keep their bytes.
pub fn set_column_alignment(
    source: &str,
    caret: usize,
    alignment: TableAlignment,
) -> Option<SourceEdit> {
    let layout = layout_at(source, caret)?;
    let row = layout.row_at(caret)?;
    let column = layout.rows.get(row)?.cell_at(caret)?;
    let delimiter = layout.rows.get(1)?;
    let slot = delimiter.cells.get(column)?;

    // Replace only the trimmed marker, so surrounding padding survives.
    let raw = source.get(slot.clone())?;
    let leading = raw.len() - raw.trim_start().len();
    let marker_start = slot.start + leading;
    let marker_end = marker_start + raw.trim().len();
    let marker = alignment.marker();
    let caret_after = marker_start + marker.len();
    Some(SourceEdit {
        range: marker_start..marker_end,
        replacement: marker.to_owned(),
        selection_after: caret_after..caret_after,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A legal ragged row is kept by the parser, with its missing cells absent.
    ///
    /// `TABLE-RAGGED-01` depends on this: if the parser dropped the row there
    /// would be nothing to pad and the matrix case would be unrepresentable.
    /// The AST `children` are the header plus body rows; the delimiter line is
    /// not a child, which is why a two-row table reports two entries here.
    #[test]
    fn a_ragged_row_is_parsed_as_a_table_row() {
        let source = "| a | b | c |\n| - | - | - |\n| 1 | 2 |\n";
        let table = table_at(source, 0).expect("a table");
        let counts: Vec<usize> = table
            .children
            .iter()
            .map(|row| row.children.len())
            .collect();
        assert_eq!(counts, vec![3, 2], "header plus the short body row");
    }

    /// The row layout sees the delimiter line, because inserts and alignment
    /// need to rewrite it even though the AST does not model it as a row.
    #[test]
    fn the_layout_includes_the_delimiter_row() {
        let source = "| a | b |\n| - | - |\n| 1 | 2 |\n";
        let layout = layout_at(source, 0).expect("a layout");
        assert_eq!(layout.rows.len(), 3, "header, delimiter and one body row");
        assert_eq!(layout.columns(), 2);
    }

    /// Inserting into a header-only table keeps it a table.
    ///
    /// With no body rows, `insert_row_above` asked for row 2 and fell through to
    /// "append after the last line" while still carrying `above = true`, so the
    /// new row landed between the header and the delimiter. Measured before the
    /// fix: `| a | b |\n|   |   |\n| - | - |\n` parsed as a paragraph plus a
    /// table — the header line detached from the table it belonged to.
    #[test]
    fn inserting_into_a_header_only_table_keeps_one_table() {
        for (label, caret) in [("header", 2), ("delimiter", 12)] {
            for insert in [insert_row_above as fn(&str, usize) -> _, insert_row_below] {
                let source = "| a | b |\n| - | - |\n";
                let edit = insert(source, caret).expect("a header-only table inserts");
                let mut out = source.to_owned();
                out.replace_range(edit.range.clone(), &edit.replacement);
                let blocks = crate::MarkdownDocument::new(&out).blocks().unwrap();
                let tables: Vec<&crate::SourceBlock> = blocks
                    .iter()
                    .filter(|b| b.kind == crate::BlockKind::Table)
                    .collect();
                assert_eq!(
                    tables.len(),
                    1,
                    "{label}: expected one table, got {:?} from {out:?}",
                    blocks.iter().map(|b| &b.kind).collect::<Vec<_>>()
                );
                // The delimiter must still be the line right after the header.
                let delimiter_line = out.lines().nth(1).expect("a second line");
                assert!(
                    delimiter_line.contains('-'),
                    "{label}: the delimiter moved, output is {out:?}"
                );
            }
        }
    }
}

#[cfg(test)]
mod pipe_tests {
    use super::pipe_offsets;

    /// A pipe inside a code span or behind an escape is text, not a delimiter.
    ///
    /// Every table command slices rows with this scanner, so a wrong answer here
    /// splits a cell at the wrong byte. The cases are the ones a cell can
    /// legitimately contain: escaped pipes, doubled backslashes (where the
    /// second escapes the first and the pipe *is* a delimiter), and pipes inside
    /// single- and double-backtick spans.
    #[test]
    fn pipes_inside_code_spans_and_escapes_are_not_delimiters() {
        for (input, want) in [
            (r"a \| b", vec![]),
            (r"a \\| b", vec![4]),
            ("`a|b`", vec![]),
            ("``a|b``", vec![]),
            ("a|b", vec![1]),
            (r"\|", vec![]),
            ("`|`|x", vec![3]),
        ] {
            assert_eq!(pipe_offsets(input), want, "input {input:?}");
        }
    }
}

#[cfg(test)]
mod container_table_tests {
    use super::*;

    /// A table inside a blockquote or a list has the same cells as a top-level one.
    ///
    /// The layout scanned each row from the line start, so the container prefix
    /// became the first cell's text: a quoted 2-column table reported three cells
    /// per row with `"> "` as the first one, and the handles pointed at container
    /// syntax instead of table content. Measured before the fix as 8 cells for a
    /// quoted or listed 3x2 table that has 6.
    #[test]
    fn a_container_table_reports_the_same_cells_as_a_top_level_one() {
        let expected = vec![" a ", " b ", " - ", " - ", " c ", " d "];
        for source in [
            "| a | b |\n| - | - |\n| c | d |\n",
            "> | a | b |\n> | - | - |\n> | c | d |\n",
            "> > | a | b |\n> > | - | - |\n> > | c | d |\n",
            "- | a | b |\n  | - | - |\n  | c | d |\n",
            "1. | a | b |\n   | - | - |\n   | c | d |\n",
        ] {
            let blocks = crate::MarkdownDocument::new(source).blocks().unwrap();
            let groups = table_cells_in(source, &blocks);
            assert_eq!(groups.len(), 1, "one table in {source:?}");
            let texts: Vec<&str> = groups[0]
                .iter()
                .map(|slot| &source[slot.range.clone()])
                .collect();
            assert_eq!(texts, expected, "cells for {source:?}");
        }
    }

    /// Editing a container table still addresses whole lines.
    ///
    /// The prefix is skipped for the cell scan only; inserts and deletes must not
    /// start mid-line, or the container marker would be split from its content.
    #[test]
    fn deleting_a_row_in_a_quoted_table_removes_the_whole_line() {
        let source = "> | a | b |\n> | - | - |\n> | c | d |\n";
        let caret = source.find('c').unwrap();
        let edit = delete_row(source, caret).expect("a body row");
        let mut out = source.to_owned();
        out.replace_range(edit.range.clone(), &edit.replacement);
        assert_eq!(out, "> | a | b |\n> | - | - |\n");
    }
}
