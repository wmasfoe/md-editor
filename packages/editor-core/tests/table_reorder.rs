//! Moving table content, and breaking a line inside a cell.
//!
//! Reordering is written as a single source edit: the alternative — a drag that
//! rewrites the file line by line — is a UI question, and these are the operations
//! any such gesture has to land on.

use inkpoint_editor_core::SourceEdit;
use inkpoint_editor_core::table_edit::{move_column, move_row, soft_break_in_cell};

fn applied(source: &str, edit: &SourceEdit) -> String {
    format!(
        "{}{}{}",
        &source[..edit.range.start],
        edit.replacement,
        &source[edit.range.end..]
    )
}

const TABLE: &str = "| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n";

#[test]
fn moving_a_row_swaps_it_with_its_neighbour() {
    let caret = TABLE.find("| 3").expect("the second body row");
    let edit = move_row(TABLE, caret + 2, true).expect("it can move up");
    assert_eq!(
        applied(TABLE, &edit),
        "| a | b |\n| --- | --- |\n| 3 | 4 |\n| 1 | 2 |\n"
    );
    // The caret stays with the row that moved.
    assert_eq!(
        &applied(TABLE, &edit)[edit.selection_after.start..edit.selection_after.start + 1],
        "3"
    );
}

#[test]
fn the_edges_of_the_body_are_where_moving_stops() {
    let first = TABLE.find("| 1").expect("the first body row");
    assert!(
        move_row(TABLE, first + 2, true).is_none(),
        "nothing above it"
    );
    let last = TABLE.find("| 3").expect("the last body row");
    assert!(
        move_row(TABLE, last + 2, false).is_none(),
        "nothing below it"
    );
}

#[test]
fn moving_a_column_moves_its_alignment_too() {
    let source = "| a | b |\n| :-- | --: |\n| 1 | 2 |\n";
    let caret = source.find("1 |").expect("the first cell");
    let edit = move_column(source, caret, false).expect("it can move right");
    assert_eq!(
        applied(source, &edit),
        "| b | a |\n| --: | :-- |\n| 2 | 1 |\n",
        "the alignment belongs to the column, not to the position"
    );
}

#[test]
fn a_column_cannot_move_past_either_end() {
    let left = TABLE.find("a |").expect("the first column");
    assert!(move_column(TABLE, left, true).is_none());
    let right = TABLE.find("| b").expect("the last column");
    assert!(move_column(TABLE, right + 2, false).is_none());
}

#[test]
fn a_soft_break_lands_inside_the_cell_as_a_br() {
    let source = "| a | b |\n| --- | --- |\n| first | 2 |\n";
    let caret = source.find("first").expect("the cell") + "first".len();
    let edit = soft_break_in_cell(source, caret).expect("the caret is inside a cell");
    assert_eq!(edit.replacement, "<br>");
    let after = applied(source, &edit);
    assert_eq!(after, "| a | b |\n| --- | --- |\n| first<br> | 2 |\n");
    assert_eq!(
        after.matches('|').count(),
        source.matches('|').count(),
        "the row and column structure is unchanged"
    );
}

#[test]
fn a_soft_break_outside_a_cell_does_nothing() {
    assert!(soft_break_in_cell("no table here", 4).is_none());
}
