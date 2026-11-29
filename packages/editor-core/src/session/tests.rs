//! Session behaviour, one contract per test.

use super::*;

#[test]
fn a_caret_selection_is_collapsed_and_forward() {
    let selection = Selection::caret(4);
    assert!(selection.is_collapsed());
    assert!(!selection.is_reversed());
    assert_eq!(selection.range(), 4..4);
}

#[test]
fn a_backwards_selection_normalizes_its_range() {
    let selection = Selection::new(9, 3);
    assert!(selection.is_reversed());
    assert_eq!(selection.range(), 3..9);
}

#[test]
fn inserting_moves_the_caret_past_the_inserted_text() {
    let mut editor = EditorSession::new("ab");
    editor.set_caret(1);
    editor.insert("X").expect("insert should apply");
    assert_eq!(editor.source(), "aXb");
    assert_eq!(editor.selection().head(), 2);
    assert_eq!(editor.revision(), 1);
}

#[test]
fn inserting_replaces_the_selection() {
    let mut editor = EditorSession::new("hello world");
    editor.set_selection(6, 11);
    editor.insert("there").expect("insert should apply");
    assert_eq!(editor.source(), "hello there");
}

#[test]
fn a_readonly_document_rejects_edits() {
    let mut editor = EditorSession::new("abc");
    editor.set_readonly(true);
    assert!(editor.insert("x").is_err());
    assert_eq!(editor.source(), "abc");
    assert_eq!(editor.revision(), 0);
}

#[test]
fn setting_a_heading_rewrites_the_line_and_reports_a_revision() {
    let mut editor = EditorSession::new("Title\n");
    editor.set_caret(0);
    editor.set_heading(2).expect("heading should apply");
    assert_eq!(editor.source(), "## Title\n");
    assert_eq!(editor.revision(), 1);
}

#[test]
fn wrapping_a_selection_keeps_the_inner_text_selected() {
    let mut editor = EditorSession::new("word");
    editor.set_selection(0, 4);
    editor
        .wrap_selection("**", "**")
        .expect("wrap should apply");
    assert_eq!(editor.source(), "**word**");
    assert_eq!(editor.selection().range(), 2..6);
}

#[test]
fn typing_into_a_table_cell_edits_only_that_cell() {
    // Editing a cell is plain typing with the caret inside it; the pipes and
    // the other cells are untouched.
    let mut editor = EditorSession::new("| a | b |\n| --- | --- |\n| c | d |\n");
    editor.set_caret(2);
    editor.insert("X").expect("typing applies");
    assert_eq!(editor.source(), "| Xa | b |\n| --- | --- |\n| c | d |\n");
}

#[test]
fn inserting_pipe_escapes_only_the_target_table_cell_and_undoes_once() {
    let mut editor = EditorSession::new("| a | b |\n| --- | --- |\n| x | y |\n");
    let at = editor.source().find('x').unwrap() + 1;
    editor.set_caret(at);
    editor.insert("| pasted").unwrap();
    assert_eq!(
        editor.source(),
        "| a | b |\n| --- | --- |\n| x\\| pasted | y |\n"
    );
    assert!(editor.undo());
    assert_eq!(editor.source(), "| a | b |\n| --- | --- |\n| x | y |\n");
}

#[test]
fn return_in_fenced_code_preserves_line_indentation() {
    let mut editor = EditorSession::new("```rust\n    let value = 1;\n```");
    let at = editor.source().find("value").unwrap();
    editor.set_caret(at);
    editor.insert_newline().unwrap();
    assert_eq!(editor.source(), "```rust\n    let \n    value = 1;\n```");
    assert!(editor.undo());
    assert_eq!(editor.source(), "```rust\n    let value = 1;\n```");
}

#[test]
fn return_in_an_empty_table_cell_exits_the_table() {
    let mut editor = EditorSession::new("| a |\n| --- |\n|   |\n");
    let at = editor.source().find("|   |").unwrap() + 2;
    editor.set_caret(at);
    editor.insert_newline().unwrap();
    assert!(editor.source().ends_with("|   |\n\n\n"));
    assert!(editor.undo());
    assert_eq!(editor.source(), "| a |\n| --- |\n|   |\n");
}

#[test]
fn a_task_list_toggle_writes_a_checkbox_not_a_bullet() {
    let mut editor = EditorSession::new("item\n");
    editor.set_caret(0);
    editor
        .toggle_line_prefix("- [ ] ")
        .expect("the prefix should apply");
    assert_eq!(editor.source(), "- [ ] item\n");
}

#[test]
fn delete_backward_removes_one_character_and_undoes_as_one_step() {
    let mut editor = EditorSession::new("abc");
    editor.set_caret(3);
    editor.delete_backward().expect("delete applies");
    assert_eq!(editor.source(), "ab");
    assert_eq!(editor.selection().head(), 2);
    // One undo restores the character and the caret that preceded it, with
    // no intermediate "selection extended" state.
    assert!(editor.undo());
    assert_eq!(editor.source(), "abc");
    assert_eq!(
        editor.selection().range(),
        3..3,
        "a collapsed caret, not a selection"
    );
}

#[test]
fn caret_normalization_and_backspace_respect_extended_graphemes() {
    let source = "a👩‍👩‍👧‍👦e\u{301}b";
    let family_start = 1;
    let family_end = family_start + "👩‍👩‍👧‍👦".len();
    assert_eq!(
        normalize_offset(source, family_start + 2, false),
        family_start
    );
    assert_eq!(normalize_offset(source, family_start + 2, true), family_end);
    let mut editor = EditorSession::new(source);
    editor.set_caret(family_end);
    editor.delete_backward().unwrap();
    assert_eq!(editor.source(), "ae\u{301}b");
    editor.set_caret(editor.source().find('b').unwrap());
    editor.delete_backward().unwrap();
    assert_eq!(editor.source(), "ab");
}

#[test]
fn try_wrap_pair_wraps_selection_and_undoes() {
    let mut editor = EditorSession::new("selected text");
    editor.set_selection(0, "selected text".len());
    assert!(editor.try_wrap_pair("[").unwrap());
    assert_eq!(editor.source(), "[selected text]");
    assert!(editor.undo());
    assert_eq!(editor.source(), "selected text");
}

#[test]
fn replace_all_undoes_in_one_step() {
    let mut editor = EditorSession::new("apple pie with apple juice");
    let count = editor
        .replace_all("apple", "orange", &crate::FindOptions::default())
        .unwrap();
    assert_eq!(count, 2);
    assert_eq!(editor.source(), "orange pie with orange juice");
    assert!(editor.undo());
    assert_eq!(editor.source(), "apple pie with apple juice");
}

#[test]
fn delete_backward_removes_a_selection_in_one_step() {
    let mut editor = EditorSession::new("hello world");
    editor.set_selection(5, 11);
    editor.delete_backward().expect("delete applies");
    assert_eq!(editor.source(), "hello");
    assert!(editor.undo());
    assert_eq!(editor.source(), "hello world");
}

#[test]
fn replacing_the_source_clears_the_history() {
    // Undo after a reload would otherwise restore the previous file's text
    // into the newly opened one.
    let mut editor = EditorSession::new("first file");
    editor.set_caret(5);
    editor.insert("X").expect("insert applies");
    assert!(editor.can_undo());
    editor.replace_source("second file");
    assert!(
        !editor.can_undo(),
        "a new document must not inherit the old undo history"
    );
    assert!(!editor.redo());
}

#[test]
fn a_rejected_edit_leaves_no_undo_step_and_keeps_redo() {
    let mut editor = EditorSession::new("ab");
    editor.set_caret(1);
    editor.insert("X").expect("insert applies");
    assert!(editor.undo());
    assert!(editor.can_redo());
    // A rejected edit must not consume the redo branch or add a step.
    editor.set_readonly(true);
    assert!(editor.insert("Y").is_err());
    assert!(editor.can_redo(), "a failed edit must not drop redo");
    editor.set_readonly(false);
    assert!(editor.redo());
    assert_eq!(editor.source(), "aXb");
}

#[test]
fn inline_format_preserves_reverse_selection_and_undo() {
    let mut editor = EditorSession::new("中文");
    editor.set_selection("中文".len(), 0);
    editor
        .toggle_inline_mark(crate::InlineFormat::Bold)
        .unwrap();
    assert_eq!(editor.source(), "**中文**");
    assert_eq!(
        (editor.selection().anchor(), editor.selection().head()),
        (8, 2)
    );
    editor
        .toggle_inline_mark(crate::InlineFormat::Bold)
        .unwrap();
    assert_eq!(editor.source(), "中文");
    assert_eq!(
        (editor.selection().anchor(), editor.selection().head()),
        (6, 0)
    );
    assert!(editor.undo());
    assert_eq!(editor.source(), "**中文**");
    assert_eq!(
        (editor.selection().anchor(), editor.selection().head()),
        (8, 2)
    );
}

#[test]
fn undo_restores_the_text_and_the_caret() {
    let mut editor = EditorSession::new("ab");
    editor.set_caret(1);
    editor.insert("X").expect("insert applies");
    assert_eq!(editor.source(), "aXb");
    assert!(editor.can_undo());
    assert!(editor.undo());
    assert_eq!(editor.source(), "ab", "undo restores the previous text");
    assert_eq!(editor.selection().head(), 1, "and the caret it had");
}

#[test]
fn redo_reapplies_the_undone_edit() {
    let mut editor = EditorSession::new("ab");
    editor.set_caret(1);
    editor.insert("X").expect("insert applies");
    assert!(editor.undo());
    assert!(editor.can_redo());
    assert!(editor.redo());
    assert_eq!(editor.source(), "aXb");
}

#[test]
fn a_new_edit_drops_the_redo_branch() {
    let mut editor = EditorSession::new("ab");
    editor.set_caret(1);
    editor.insert("X").expect("insert applies");
    assert!(editor.undo());
    editor.insert("Y").expect("insert applies");
    assert!(!editor.can_redo(), "a fresh edit invalidates redo");
}

#[test]
fn undo_and_redo_report_nothing_when_the_stack_is_empty() {
    let mut editor = EditorSession::new("ab");
    assert!(!editor.can_undo());
    assert!(!editor.undo());
    assert!(!editor.can_redo());
    assert!(!editor.redo());
}

#[test]
fn a_readonly_document_refuses_undo() {
    let mut editor = EditorSession::new("ab");
    editor.set_caret(1);
    editor.insert("X").expect("insert applies");
    editor.set_readonly(true);
    assert!(!editor.undo(), "read-only means no history movement either");
    assert_eq!(editor.source(), "aXb");
}

#[test]
fn a_burst_of_typing_undoes_as_one_step() {
    // Consecutive single characters are one thing the user did, so one undo
    // must take back the whole burst rather than one letter of it.
    let mut editor = EditorSession::new("");
    editor.set_caret(0);
    editor.insert("a").expect("insert applies");
    editor.insert("b").expect("insert applies");
    editor.insert("c").expect("insert applies");
    assert_eq!(editor.source(), "abc");
    assert!(editor.undo());
    assert_eq!(editor.source(), "", "one undo takes back the whole burst");
    assert!(editor.redo());
    assert_eq!(editor.source(), "abc");
}

#[test]
fn a_paste_is_its_own_undo_step() {
    // Multi-character input is not typing: it must not join the burst.
    let mut editor = EditorSession::new("");
    editor.set_caret(0);
    editor.insert("a").expect("insert applies");
    editor.insert("pasted").expect("insert applies");
    assert_eq!(editor.source(), "apasted");
    assert!(editor.undo());
    assert_eq!(editor.source(), "a", "undo takes back only the paste");
}

#[test]
fn replacing_the_source_clamps_the_caret() {
    let mut editor = EditorSession::new("a much longer document");
    editor.set_caret(20);
    editor.replace_source("short");
    assert_eq!(editor.source(), "short");
    assert_eq!(editor.selection().head(), 5);
}

/// A pasted link must parse back to the text and URL the user selected.
///
/// Both halves used to be interpolated raw, and the damage was silent: the
/// text was inserted, it just did not mean what was asked for. Selecting
/// `a]b` produced `[a]b](url)` whose link text is `a`, and a URL ending in
/// `)` produced `[plain](url))` which parses back without the `)`.
#[test]
fn a_pasted_link_round_trips_through_the_parser() {
    // (selection, url, expected link text, expected destination)
    let cases = [
        (
            "plain",
            "https://example.com/x",
            "plain",
            "https://example.com/x",
        ),
        (
            "a]b",
            "https://example.com/x",
            "a]b",
            "https://example.com/x",
        ),
        (
            "a[b",
            "https://example.com/x",
            "a[b",
            "https://example.com/x",
        ),
        (
            "a]b[c",
            "https://example.com/x",
            "a]b[c",
            "https://example.com/x",
        ),
        (
            "a\\b",
            "https://example.com/x",
            "a\\b",
            "https://example.com/x",
        ),
        (
            "plain",
            "https://example.com/a)b",
            "plain",
            "https://example.com/a)b",
        ),
        (
            "plain",
            "https://example.com/a(b",
            "plain",
            "https://example.com/a(b",
        ),
        (
            "plain",
            "https://example.com/a(b)c",
            "plain",
            "https://example.com/a(b)c",
        ),
        (
            "plain",
            "https://example.com/a<b",
            "plain",
            "https://example.com/a<b",
        ),
        (
            "plain",
            "https://example.com/a>b",
            "plain",
            "https://example.com/a>b",
        ),
        (
            "plain",
            "https://example.com/a\\b",
            "plain",
            "https://example.com/a\\b",
        ),
        // `&` starts a character reference, so an unescaped one rewrites the
        // destination: `?a=1&amp;b=2` parsed back as `?a=1&b=2`, `?q=x&lt;y`
        // as `?q=x<y`, and `?q=&#65;` as `?q=A` — three URLs other than the
        // one the user copied.
        (
            "plain",
            "https://example.com/?a=1&b=2",
            "plain",
            "https://example.com/?a=1&b=2",
        ),
        (
            "plain",
            "https://example.com/?a=1&amp;b=2",
            "plain",
            "https://example.com/?a=1&amp;b=2",
        ),
        (
            "plain",
            "https://example.com/?q=x&lt;y",
            "plain",
            "https://example.com/?q=x&lt;y",
        ),
        (
            "plain",
            "https://example.com/?q=&#65;",
            "plain",
            "https://example.com/?q=&#65;",
        ),
        // Ordinary URLs must come out untouched: escaping them would be a
        // visible change for no reason.
        (
            "plain",
            "https://example.com/x#frag",
            "plain",
            "https://example.com/x#frag",
        ),
        (
            "plain",
            "https://example.com/x?a=1",
            "plain",
            "https://example.com/x?a=1",
        ),
    ];
    for (selection, url, want_text, want_destination) in cases {
        assert!(crate::is_valid_url(url), "{url:?} must be a valid URL");
        let mut editor = EditorSession::new(format!("{selection} tail"));
        editor.set_selection(0, selection.len());
        assert!(editor.paste_smart_link(url).unwrap(), "{url:?} must paste");

        let document = MarkdownDocument::new(editor.source());
        let marks = document.inline_marks().expect("the link must parse");
        let link = marks
            .iter()
            .find_map(|mark| match &mark.kind {
                crate::InlineMarkKind::Link { destination } => Some(destination.clone()),
                _ => None,
            })
            .unwrap_or_else(|| panic!("{url:?} produced no link: {:?}", editor.source()));
        assert_eq!(link, want_destination, "{url:?} must keep its destination");

        // The text is the source between the brackets, so check it directly
        // rather than through a rendering step.
        let source = editor.source();
        let text = source
            .strip_prefix('[')
            .and_then(|rest| rest.split_once("]("))
            .map(|(text, _)| text)
            .unwrap_or_else(|| panic!("{source:?} is not a link"));
        let unescaped = text
            .replace("\\]", "]")
            .replace("\\[", "[")
            .replace("\\\\", "\\");
        assert_eq!(unescaped, want_text, "{url:?} must keep its link text");
    }
}

/// A collapsed selection is not a link request, and an invalid URL is not a
/// link either: both must leave the document alone.
#[test]
fn a_pasted_link_is_skipped_without_a_selection_or_a_valid_url() {
    let mut editor = EditorSession::new("plain text");
    editor.set_caret(0);
    assert!(!editor.paste_smart_link("https://example.com/x").unwrap());
    assert_eq!(editor.source(), "plain text");

    editor.set_selection(0, 5);
    assert!(!editor.paste_smart_link("not a url").unwrap());
    assert_eq!(editor.source(), "plain text");
}

mod undo_sequence_tests {
    use super::*;

    /// Typing, then a formatting command, then undo must restore the typed text.
    ///
    /// A stored "keep joining" flag used to make the bold command join the
    /// typing burst, so one undo took the text away instead of the bold.
    #[test]
    fn a_formatting_command_after_typing_is_its_own_undo_step() {
        let mut editor = EditorSession::new("");
        editor.set_caret(0);
        editor.insert("a").expect("typing applies");
        editor.set_selection(0, 1);
        editor.wrap_selection("**", "**").expect("bold applies");
        assert_eq!(editor.source(), "**a**");
        assert!(editor.undo(), "undo takes back the bold");
        assert_eq!(editor.source(), "a", "the typed text survives");
    }

    /// A click that moves the caret ends the burst.
    #[test]
    fn typing_after_a_caret_move_starts_a_new_step() {
        let mut editor = EditorSession::new("");
        editor.set_caret(0);
        editor.insert("a").expect("typing applies");
        editor.insert("b").expect("typing applies");
        assert_eq!(editor.source(), "ab");
        editor.set_caret(0);
        editor.insert("X").expect("typing applies");
        assert_eq!(editor.source(), "Xab");
        assert!(editor.undo());
        assert_eq!(editor.source(), "ab", "undo takes back only the X");
    }

    /// Backspace is its own step even right after typing.
    #[test]
    fn backspace_after_typing_is_its_own_undo_step() {
        let mut editor = EditorSession::new("");
        editor.set_caret(0);
        editor.insert("a").expect("typing applies");
        editor.delete_backward().expect("delete applies");
        assert_eq!(editor.source(), "");
        assert!(editor.undo(), "undo brings the character back");
        assert_eq!(editor.source(), "a", "and only the delete is undone");
    }

    /// A line-prefix command after typing is its own step.
    #[test]
    fn a_prefix_command_after_typing_is_its_own_undo_step() {
        let mut editor = EditorSession::new("");
        editor.set_caret(0);
        editor.insert("y").expect("typing applies");
        editor.toggle_line_prefix("> ").expect("quote applies");
        assert_eq!(editor.source(), "> y");
        assert!(editor.undo());
        assert_eq!(editor.source(), "y", "the typed text survives");
    }

    /// A table-cell write after typing is its own step.
    #[test]
    fn a_table_edit_after_typing_is_its_own_undo_step() {
        let mut editor = EditorSession::new("Z\n\n| a | b |\n| --- | --- |\n");
        editor.set_caret(1);
        // Typing inside a cell is an ordinary edit, so it starts its own step.
        editor.insert("cell").expect("typing applies");
        assert!(editor.undo(), "undo takes back the cell typing");
        assert!(
            editor.source().contains("| a | b |"),
            "and leaves the cell as it was: {:?}",
            editor.source()
        );
    }

    /// Forward delete removes the character after the caret, in one step.
    #[test]
    fn delete_forward_removes_the_next_character() {
        let mut editor = EditorSession::new("abc");
        editor.set_caret(1);
        editor.delete_forward().expect("delete applies");
        assert_eq!(editor.source(), "ac");
        assert!(editor.undo());
        assert_eq!(editor.source(), "abc");
    }

    /// Composition keystrokes join one undo step.
    ///
    /// The view sets the selection to the composing region and calls
    /// `insert_composing`; that selection change is part of the composition, not
    /// an unrelated edit, so the step still joins.
    #[test]
    fn composition_keystrokes_undo_as_one_step() {
        let mut editor = EditorSession::new("");
        editor.begin_composition(0..0);
        editor.update_composition("z", 1..1);
        editor.update_composition("zh", 2..2);
        editor.update_composition("zhong", 5..5);
        assert_eq!(editor.source(), "");
        assert_eq!(editor.display_source(), "zhong");
        editor.commit_composition();
        assert_eq!(editor.source(), "zhong");
        assert!(editor.undo());
        assert_eq!(editor.source(), "");
    }

    #[test]
    fn committed_ime_text_and_following_typing_undo_separately() {
        let mut editor = EditorSession::new("");
        editor.begin_composition(0..0);
        editor.update_composition("中", 3..3);
        editor.commit_composition();
        editor.insert("!").unwrap();
        assert_eq!(editor.source(), "中!");
        assert!(editor.undo());
        assert_eq!(editor.source(), "中");
        assert!(editor.undo());
        assert_eq!(editor.source(), "");
    }

    #[test]
    fn composition_after_an_unrelated_edit_is_its_own_step() {
        let mut editor = EditorSession::new("");
        editor.set_caret(0);
        editor.insert("a").expect("typing applies");
        editor.insert("b").expect("typing applies");
        editor.insert("c").expect("typing applies");
        assert_eq!(editor.source(), "abc");
        // Move elsewhere and compose a character.
        editor.set_caret(0);
        editor.insert_composing("中").expect("composition applies");
        assert_eq!(editor.source(), "中abc");
        assert!(editor.undo());
        assert_eq!(
            editor.source(),
            "abc",
            "one undo removes the composition only, not the earlier typing"
        );
    }

    /// DRAFT-01: restoring a draft must not destroy the edits made since the
    /// draft was saved.
    ///
    /// The audit repro opened a file with a pending draft, typed more text, then
    /// restored the draft: the document switched to the old content and `Cmd+Z`
    /// could not bring the new text back, because the restore went through a
    /// document-replacement path that deliberately clears history.
    #[test]
    fn draft01_restoring_a_draft_is_undoable() {
        let mut editor = EditorSession::new("on-disk content");
        editor.set_caret(4);
        editor.insert(" plus my edits").expect("typing applies");
        assert_eq!(editor.source(), "on-d plus my editsisk content");

        // Restoring the draft replaces the whole document.
        editor
            .replace_source_undoable("the older draft", Some(3))
            .expect("the restore applies");
        assert_eq!(editor.source(), "the older draft");
        assert_eq!(editor.selection().head(), 3, "the draft caret is restored");

        // The user's unsaved work must still be reachable.
        assert!(editor.undo(), "the restore is one undo step");
        assert_eq!(
            editor.source(),
            "on-d plus my editsisk content",
            "undo returns to the edits the user had made"
        );

        // And the draft is reachable again, so the choice is not one-way.
        assert!(editor.redo(), "the draft is still reachable");
        assert_eq!(editor.source(), "the older draft");
    }

    /// A restore of identical content must not push an empty history step that
    /// swallows the next undo.
    #[test]
    fn draft01_restoring_identical_content_records_no_step() {
        let mut editor = EditorSession::new("same");
        editor.set_caret(0);
        editor.insert("X").expect("typing applies");
        assert_eq!(editor.source(), "Xsame");
        editor
            .replace_source_undoable("Xsame", Some(0))
            .expect("a no-op restore is accepted");
        assert!(editor.undo(), "the earlier typing is still the top step");
        assert_eq!(editor.source(), "same");
    }

    /// Consecutive characters at one place still merge.
    #[test]
    fn consecutive_characters_still_merge_into_one_step() {
        let mut editor = EditorSession::new("");
        editor.set_caret(0);
        for character in ["a", "b", "c"] {
            editor.insert(character).expect("typing applies");
        }
        assert_eq!(editor.source(), "abc");
        assert!(editor.undo());
        assert_eq!(editor.source(), "", "one undo takes back the burst");
    }
}
