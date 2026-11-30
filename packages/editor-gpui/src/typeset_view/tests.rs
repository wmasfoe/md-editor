//! Interaction tests driven through a real window context.

use super::image_paste::{expected_destination, reference_round_trips};
use super::keymap::CommandKeys;
use super::*;
use gpui_kit::TestAppContext;
use gpui_kit::prelude::*;
use gpui_kit::{App, Bounds, Entity, EntityInputHandler, Window, px};
use inkpoint_editor_core::session::EditorCommand;
use inkpoint_editor_core::text::utf16_offset;

fn markdown(view: &Entity<TypesetView>, cx: &mut gpui_kit::VisualTestContext) -> String {
    view.read_with(cx, |view, _| view.markdown().to_string())
}

/// Opens a view with `source`, focused and drawn twice so its input handler
/// is registered, and returns it with its window context.
fn open<'a>(
    cx: &'a mut TestAppContext,
    source: &str,
) -> (Entity<TypesetView>, &'a mut gpui_kit::VisualTestContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, source));
    // Two frames: the input handler is registered during paint, so the first
    // frame is what makes the view reachable at all.
    for _ in 0..2 {
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| view.focus(window, cx));
            window.draw(cx).clear(cx);
        });
        vcx.run_until_parked();
    }
    (view, vcx)
}

/// A highlighted code block keeps every byte of its source.
///
/// Highlighting decorates the fence with ranges and colours; it never rewrites
/// the text. This guards that seam end to end: the view opens the document,
/// paints it with the highlighter installed, then types inside the fence, and
/// the Markdown must still be what the user wrote plus the keystroke.
#[gpui_kit::test]
fn a_highlighted_code_block_keeps_its_source(cx: &mut TestAppContext) {
    let source = "```rust\nfn main() {\n    println!(\"中文\");\n}\n```\n\nAfter.\n";
    let (view, vcx) = open(cx, source);
    assert_eq!(
        markdown(&view, vcx),
        source,
        "the fence round-trips unchanged"
    );

    let caret = view.read_with(&*vcx, |view, _| {
        view.markdown().find("main").expect("the function name") + "main".len()
    });
    vcx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.focus(window, cx);
            view.set_caret(caret, cx);
        });
    });
    vcx.simulate_input("_x");
    vcx.update(|window, cx| window.draw(cx).clear(cx));

    let edited = markdown(&view, vcx);
    assert!(
        edited.contains("fn main_x()"),
        "the keystroke landed inside the fence and everything else survived: {edited:?}"
    );
    assert!(
        edited.contains("println!(\"中文\")"),
        "highlighting left the CJK literal intact: {edited:?}"
    );
    assert!(
        edited.ends_with("```\n\nAfter.\n"),
        "the fence still closes: {edited:?}"
    );
}

/// The test the whole wiring exists for: a keystroke reaches the view and
/// changes the document.
///
/// Before `InputSurface` registered a handler, GPUI had nowhere to deliver
/// typed text, so this could not pass however correct the editing engine was.
#[gpui_kit::test]
fn typing_reaches_the_document(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, ""));
    // Two frames: the input handler is registered during paint, so the first
    // frame is what makes the view reachable.
    for _ in 0..2 {
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| view.focus(window, cx));
            window.draw(cx).clear(cx);
        });
        vcx.run_until_parked();
    }
    vcx.simulate_input("hi");
    assert_eq!(markdown(&view, vcx), "hi");
}

/// CJK input travels the same path and each character must land whole.
#[gpui_kit::test]
fn typing_chinese_reaches_the_document(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, ""));
    for _ in 0..2 {
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| view.focus(window, cx));
            window.draw(cx).clear(cx);
        });
        vcx.run_until_parked();
    }
    vcx.simulate_input("中文");
    assert_eq!(markdown(&view, vcx), "中文");
}

/// Backspace and undo, driven by real keystrokes rather than by calling the
/// editor directly.
#[gpui_kit::test]
fn backspace_then_undo_round_trips(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, "abc"));
    for _ in 0..2 {
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.focus(window, cx);
                view.set_caret(3, cx);
            });
            window.draw(cx).clear(cx);
        });
        vcx.run_until_parked();
    }
    vcx.simulate_keystrokes("backspace");
    assert_eq!(
        markdown(&view, vcx),
        "ab",
        "backspace deletes one character"
    );
    vcx.simulate_keystrokes("cmd-z");
    assert_eq!(markdown(&view, vcx), "abc", "undo restores it");
}

/// The acceptance sequence from the spec, driven through the real key path:
/// select all, replace, type Chinese, change a heading level, and undo.
///
/// This is the closest thing to "open a real article and work in it" that a
/// headless test can express: every step goes through the window's input
/// handler rather than calling the editor.
#[gpui_kit::test]
fn a_real_article_flow_works_end_to_end(cx: &mut TestAppContext) {
    let article = "# Title\n\nBody paragraph.\n\n## Section\n\nMore text.\n";
    let (view, vcx) = open(cx, article);

    // Select all, then replace it by typing: the whole buffer is rewritten.
    vcx.simulate_keystrokes("cmd-a");
    vcx.simulate_input("Replaced.");
    assert_eq!(
        markdown(&view, vcx),
        "Replaced.",
        "select-all then type replaces"
    );

    // A burst of typing is one undo step, so a single Cmd-Z brings the
    // whole article back.
    vcx.simulate_keystrokes("cmd-z");
    assert_eq!(markdown(&view, vcx), article, "undo restores the article");

    // Insert Chinese in the middle.
    vcx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.focus(window, cx);
            view.set_caret(0, cx);
        });
        window.draw(cx).clear(cx);
    });
    vcx.run_until_parked();
    vcx.simulate_input("中文");
    assert!(
        markdown(&view, vcx).starts_with("中文"),
        "Chinese input lands at the caret: {:?}",
        markdown(&view, vcx)
    );

    // The heading command rewrites the line the caret is on, driven through
    // the command path the menu uses rather than by reaching into the
    // editor — otherwise `execute_command` has no end-to-end coverage.
    vcx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.focus(window, cx);
            view.set_caret(0, cx);
            view.execute_command(EditorCommand::Heading(3), window, cx);
        });
        window.draw(cx).clear(cx);
    });
    vcx.run_until_parked();
    assert!(
        markdown(&view, vcx).starts_with("###"),
        "setting a heading rewrites the line: {:?}",
        markdown(&view, vcx)
    );
}

#[gpui_kit::test]
fn format_shortcuts_toggle_selected_text(cx: &mut TestAppContext) {
    let os = cx.update(|cx| cx.platform_info().os);
    let (view, vcx) = open(cx, "中文");
    for (format, key) in crate::format_shortcuts(os) {
        vcx.update(|_, cx| view.update(cx, |view, _| view.editor.set_selection(0, "中文".len())));
        vcx.simulate_keystrokes(&key);
        let delimiter = match format {
            crate::InlineFormat::Bold => "**",
            crate::InlineFormat::Italic => "*",
            crate::InlineFormat::Code => "`",
            crate::InlineFormat::Strikethrough => "~~",
        };
        assert_eq!(markdown(&view, vcx), format!("{delimiter}中文{delimiter}"));
        vcx.simulate_keystrokes(&key);
        assert_eq!(markdown(&view, vcx), "中文");
    }
}

/// Left and right move the caret by whole characters, including across a
/// multi-byte one.
#[gpui_kit::test]
fn arrows_move_over_whole_characters(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, "a中b"));
    for _ in 0..2 {
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.focus(window, cx);
                view.set_caret(5, cx);
            });
            window.draw(cx).clear(cx);
        });
        vcx.run_until_parked();
    }
    vcx.simulate_keystrokes("left");
    assert_eq!(
        view.read_with(&*vcx, |view, _| view.selected_range().start),
        4,
        "left from the end lands after the CJK character"
    );
    vcx.simulate_keystrokes("left");
    assert_eq!(
        view.read_with(&*vcx, |view, _| view.selected_range().start),
        1,
        "and then before it, never inside it"
    );
}

#[gpui_kit::test]
fn shift_arrows_extend_selection(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, "hello world"));
    for _ in 0..2 {
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.focus(window, cx);
                view.set_caret(0, cx);
            });
            window.draw(cx).clear(cx);
        });
        vcx.run_until_parked();
    }
    vcx.simulate_keystrokes("shift-right");
    assert_eq!(
        view.read_with(&*vcx, |view, _| view.selected_range()),
        0..1,
        "shift-right selects one char"
    );
    vcx.simulate_keystrokes("shift-right");
    assert_eq!(
        view.read_with(&*vcx, |view, _| view.selected_range()),
        0..2,
        "shift-right extends selection"
    );
}

#[gpui_kit::test]
fn word_navigation_and_deletion(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    cx.update(TypesetView::bind_keys);
    let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, "hello world"));
    for _ in 0..2 {
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.focus(window, cx);
                view.set_caret(11, cx);
            });
            window.draw(cx).clear(cx);
        });
        vcx.run_until_parked();
    }
    vcx.update(|_, cx| {
        view.update(cx, |view, cx| {
            view.delete_word_backward(cx);
        });
    });
    assert_eq!(markdown(&view, vcx), "hello ");
}

#[cfg(test)]
mod key_tests {
    use super::*;

    /// The modifier is chosen from the running platform, not the build host.
    ///
    /// Resolve modifiers from the running operating system, not the build host.
    #[test]
    fn command_keys_follow_the_running_platform() {
        let mac = CommandKeys::for_os(gpui_kit::OperatingSystem::Mac);
        assert_eq!(mac.undo, "cmd-z");
        assert_eq!(mac.select_all, "cmd-a");
        assert_eq!(mac.redo, "cmd-shift-z");

        let linux = CommandKeys::for_os(gpui_kit::OperatingSystem::Linux);
        assert_eq!(linux.undo, "ctrl-z");
        assert_eq!(linux.select_all, "ctrl-a");
        assert_eq!(linux.redo, "ctrl-shift-z");
    }

    /// The bindings actually register, which is what makes undo reachable.
    #[gpui_kit::test]
    fn binding_undo_succeeds_on_this_platform(cx: &mut gpui_kit::TestAppContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        // Reaching this point without a panic means `KeyBinding::load` resolved
        // every keystroke for the running platform.
    }
}

#[cfg(test)]
mod clipboard_tests {
    use super::*;
    use gpui_kit::TestAppContext;

    fn open<'a>(
        cx: &'a mut TestAppContext,
        source: &str,
    ) -> (Entity<TypesetView>, &'a mut gpui_kit::VisualTestContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, source));
        for _ in 0..2 {
            vcx.update(|window, cx| {
                view.update(cx, |view, cx| view.focus(window, cx));
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        (view, vcx)
    }

    /// Select all, cut, then paste: the text leaves and comes back.
    ///
    /// The spec's acceptance sequence names this round trip, and it goes
    /// through the platform clipboard rather than an internal buffer.
    #[gpui_kit::test]
    fn cut_then_paste_round_trips_through_the_clipboard(cx: &mut TestAppContext) {
        let (view, vcx) = open(cx, "hello world");
        vcx.simulate_keystrokes("cmd-a");
        vcx.simulate_keystrokes("cmd-x");
        assert_eq!(
            view.read_with(&*vcx, |view, _| view.markdown().to_string()),
            "",
            "cut removes the selection"
        );
        vcx.simulate_keystrokes("cmd-v");
        assert_eq!(
            view.read_with(&*vcx, |view, _| view.markdown().to_string()),
            "hello world",
            "paste puts it back"
        );
    }

    /// Copy leaves the document alone.
    #[gpui_kit::test]
    fn copy_does_not_change_the_document(cx: &mut TestAppContext) {
        let (view, vcx) = open(cx, "keep me");
        vcx.simulate_keystrokes("cmd-a");
        vcx.simulate_keystrokes("cmd-c");
        assert_eq!(
            view.read_with(&*vcx, |view, _| view.markdown().to_string()),
            "keep me"
        );
    }
}

#[cfg(test)]
mod ime_tests {
    use super::*;
    use gpui_kit::TestAppContext;

    fn open<'a>(
        cx: &'a mut TestAppContext,
        source: &str,
    ) -> (Entity<TypesetView>, &'a mut gpui_kit::VisualTestContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, source));
        for _ in 0..2 {
            vcx.update(|window, cx| {
                view.update(cx, |view, cx| view.focus(window, cx));
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        (view, vcx)
    }

    #[gpui_kit::test]
    fn formatting_waits_for_composition_to_finish(cx: &mut TestAppContext) {
        let (view, vcx) = open(cx, "");
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.replace_and_mark_text_in_range(None, "中", None, window, cx);
                view.execute_command(EditorCommand::ToggleBold, window, cx);
                assert_eq!(view.editor.source(), "");
                assert_eq!(view.editor.display_source(), "中");
                assert!(view.composing());
                view.finish_composition(cx);
                view.execute_command(EditorCommand::ToggleBold, window, cx);
                assert_eq!(view.editor.source(), "中****");
            });
        });
    }

    /// Composing text must be insertable, reportable and clearable.
    ///
    /// The OS drives this sequence for every CJK keystroke: it replaces a range
    /// with the current composition, asks where the composing region is, and
    /// finally clears the mark when the character commits.
    #[gpui_kit::test]
    fn a_composition_is_marked_and_then_cleared(cx: &mut TestAppContext) {
        let (view, vcx) = open(cx, "");
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                // Start composing at the caret.
                view.replace_and_mark_text_in_range(None, "zhong", None, window, cx);
                assert!(
                    view.marked_text_range(window, cx).is_some(),
                    "a composition in progress must be reported"
                );
                assert!(view.composing(), "and the view must say it is composing");
                // Commit: the OS clears the mark.
                view.unmark_text(window, cx);
                assert!(
                    view.marked_text_range(window, cx).is_none(),
                    "a committed composition is no longer marked"
                );
                assert!(!view.composing());
            });
        });
        assert_eq!(
            view.read_with(&*vcx, |view, _| view.markdown().to_string()),
            "zhong",
            "the composed text is in the document"
        );
    }

    #[gpui_kit::test]
    fn implicit_ime_updates_and_commit_replace_the_marked_text(cx: &mut TestAppContext) {
        let (view, vcx) = open(cx, "😀后");
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.editor.set_caret("😀".len());
                view.replace_and_mark_text_in_range(None, "z", Some(1..1), window, cx);
                view.replace_and_mark_text_in_range(None, "zhong", Some(5..5), window, cx);
                assert_eq!(view.markdown(), "😀后");
                assert_eq!(view.editor.display_source(), "😀zhong后");
                assert_eq!(view.marked_text_range(window, cx), Some(2..7));

                view.replace_text_in_range(None, "中", window, cx);
                assert_eq!(view.markdown(), "😀中后");
                assert!(!view.composing());
                assert_eq!(view.editor.selection().range(), "😀中".len().."😀中".len());

                view.replace_text_in_range(None, "!", window, cx);
                assert_eq!(view.markdown(), "😀中!后");
                view.undo(cx);
                assert_eq!(view.markdown(), "😀中后");
                view.undo(cx);
                assert_eq!(view.markdown(), "😀后");
            });
        });
    }

    #[gpui_kit::test]
    fn clearing_the_preedit_does_not_leave_a_marked_range(cx: &mut TestAppContext) {
        let (view, vcx) = open(cx, "后");
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.replace_and_mark_text_in_range(None, "zhong", Some(5..5), window, cx);
                view.replace_and_mark_text_in_range(None, "", Some(0..0), window, cx);
                assert_eq!(view.markdown(), "后");
                assert_eq!(view.marked_text_range(window, cx), None);
                assert!(!view.composing());
            });
        });
    }

    /// The platform asks for text by UTF-16 range and gets the right slice.
    #[gpui_kit::test]
    fn text_for_a_utf16_range_returns_the_matching_slice(cx: &mut TestAppContext) {
        let (view, vcx) = open(cx, "a中b");
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                let mut adjusted = None;
                let all = view
                    .text_for_range(0..3, &mut adjusted, window, cx)
                    .expect("the whole document");
                assert_eq!(all, "a中b", "three UTF-16 units cover the document");
                assert_eq!(adjusted, Some(0..3));
            });
        });
        vcx.run_until_parked();
    }

    /// Replacing a UTF-16 range writes through to the document.
    #[gpui_kit::test]
    fn replacing_a_utf16_range_edits_the_document(cx: &mut TestAppContext) {
        let (view, vcx) = open(cx, "abc");
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.replace_text_in_range(Some(1..2), "X", window, cx);
            });
        });
        assert_eq!(
            view.read_with(&*vcx, |view, _| view.markdown().to_string()),
            "aXc",
            "the range was replaced in place"
        );
    }
}

#[cfg(test)]
mod geometry_tests {
    use super::*;
    use gpui_kit::TestAppContext;

    /// The product path must produce geometry.
    ///
    /// Every caret-dependent feature — click-to-caret, arrow navigation, the
    /// painted caret, IME bounds — reads `caret_leaf`, which comes from the
    /// geometry this view collects. If it is empty, all four are inert while
    /// typing still works, so the suite can look green and the editor still be
    /// unusable by pointer.
    #[gpui_kit::test]
    fn the_view_collects_geometry_for_its_blocks(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let (view, vcx) = cx
            .add_window_view(|window, cx| TypesetView::new(window, cx, "# Title\n\nBody text.\n"));
        for _ in 0..3 {
            vcx.update(|window, cx| {
                view.update(cx, |view, cx| view.focus(window, cx));
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        let (leaves, caret_leaf) =
            view.read_with(&*vcx, |view, _| (view.geometry.len(), view.caret_leaf));
        assert!(
            leaves > 0,
            "the view must collect leaf geometry, got {leaves}"
        );
        assert!(
            caret_leaf.is_some(),
            "and resolve the caret to a leaf, got {caret_leaf:?}"
        );
    }

    /// A click must move the caret, which needs geometry from the product path.
    #[gpui_kit::test]
    fn a_click_moves_the_caret(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let (view, vcx) = cx.add_window_view(|window, cx| {
            TypesetView::new(
                window,
                cx,
                "first line

second line
",
            )
        });
        for _ in 0..3 {
            vcx.update(|window, cx| {
                view.update(cx, |view, cx| view.focus(window, cx));
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        // Click inside the second block, which only works when its leaf laid out.
        let target = view.read_with(&*vcx, |view, _| {
            view.geometry
                .entries()
                .map(|(key, leaf)| (key, leaf.bounds()))
                .find(|(key, _)| {
                    view.document
                        .span_of(*key)
                        .is_some_and(|span| span.start >= "first line\n\n".len())
                })
                .map(|(_, bounds)| {
                    gpui_kit::point(
                        bounds.origin.x + gpui_kit::px(2.),
                        bounds.origin.y + bounds.size.height / 2.,
                    )
                })
        });
        let Some(point) = target else {
            panic!("the second block must lay out so it can be clicked");
        };
        vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.place_caret_from_click(point, window, cx)
            });
        });
        let caret = view.read_with(&*vcx, |view, _| view.selected_range().start);
        assert!(
            caret > 0,
            "clicking the second block must move the caret past the first, got {caret}"
        );
    }

    /// Down must move the caret between blocks, which needs geometry.
    #[gpui_kit::test]
    fn down_moves_the_caret_to_the_next_block(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let (view, vcx) = cx.add_window_view(|window, cx| {
            TypesetView::new(
                window,
                cx,
                "first

second

third
",
            )
        });
        for _ in 0..3 {
            vcx.update(|window, cx| {
                view.update(cx, |view, cx| {
                    view.focus(window, cx);
                    view.set_caret(0, cx);
                });
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        vcx.simulate_keystrokes("down down");
        let caret = view.read_with(&*vcx, |view, _| view.selected_range().start);
        assert!(
            caret > 0,
            "pressing down must move the caret between blocks, got {caret}"
        );
    }
}

#[cfg(test)]
mod ime_geometry_tests {
    use super::*;
    use gpui_kit::TestAppContext;

    #[gpui_kit::test]
    fn dragging_preserves_anchor_and_replaces_the_selected_text(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        let (view, vcx) =
            cx.add_window_view(|window, cx| TypesetView::new(window, cx, "first\n\nsecond\n"));
        vcx.update(|window, cx| {
            window.draw(cx).clear(cx);
            view.update(cx, |view, cx| {
                let first = view.document.leaf_key(0).unwrap();
                let second = view.document.leaf_key(1).unwrap();
                let point = |key, index| {
                    let leaf = view.geometry.get(key).unwrap();
                    let position = leaf.position_for_index(index);
                    gpui_kit::point(position.x, position.y + leaf.caret_height() / 2.)
                };
                let start = point(first, 1);
                let end = point(second, 3);
                view.place_caret_from_click(start, window, cx);
                let anchor = view.editor.selection().head();
                view.drag_anchor = Some(anchor);
                view.extend_drag_to(end, cx);
                let head = view.editor.selection().head();
                assert!(head > anchor);
                assert_eq!(view.editor.selection().anchor(), anchor);
                view.editor.insert("X").unwrap();
                view.editor.undo();
                assert_eq!(view.editor.source(), "first\n\nsecond\n");
                assert_eq!(view.editor.selection().anchor(), anchor);
                assert_eq!(view.editor.selection().head(), head);
                view.drag_anchor = Some(head);
                view.extend_drag_to(start, cx);
                assert_eq!(view.editor.selection().anchor(), head);
                assert_eq!(view.editor.selection().head(), anchor);
            });
        });
    }

    #[gpui_kit::test]
    fn dragging_formatted_text_preserves_delimiters_in_both_directions(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        let (view, vcx) =
            cx.add_window_view(|window, cx| TypesetView::new(window, cx, "**中文** tail"));
        vcx.update(|window, cx| {
            window.draw(cx).clear(cx);
            view.update(cx, |view, cx| {
                let key = view.document.leaf_key(0).unwrap();
                let leaf = view.geometry.get(key).unwrap();
                let point = |index| {
                    let position = leaf.position_for_index(index);
                    gpui_kit::point(position.x, position.y + leaf.caret_height() / 2.)
                };
                // The caret starts at byte zero, so inline Markdown delimiters
                // are visible and occupy the first two rendered positions.
                let start = point("**".len());
                let end = point("中文".len());
                for (from, to) in [(start, end), (end, start)] {
                    view.place_caret_from_click(from, window, cx);
                    view.drag_anchor = Some(view.editor.selection().head());
                    view.extend_drag_to(to, cx);
                    assert_eq!(view.editor.selection().range(), 2..8);
                    view.editor.insert("X").unwrap();
                    assert_eq!(view.editor.source(), "**X** tail");
                    view.editor.undo();
                }
            });
        });
    }

    /// The IME needs a rectangle to anchor its candidate window.
    ///
    /// `bounds_for_range` returns None without geometry, which leaves the
    /// candidate window unanchored — the visible symptom of the geometry bug that
    /// made typing work while composition placement did not.
    #[gpui_kit::test]
    fn bounds_for_range_returns_a_rectangle(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let (view, vcx) =
            cx.add_window_view(|window, cx| TypesetView::new(window, cx, "first\n\nsecond\n"));
        for _ in 0..3 {
            vcx.update(|window, cx| {
                view.update(cx, |view, cx| view.focus(window, cx));
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        let bounds = vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.bounds_for_range(0..1, gpui_kit::Bounds::default(), window, cx)
            })
        });
        assert!(
            bounds.is_some(),
            "the IME must get a rectangle for the composing range"
        );
    }

    /// Clicking must report a document offset the IME can use.
    #[gpui_kit::test]
    fn character_index_for_point_resolves_through_the_clicked_leaf(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let (view, vcx) =
            cx.add_window_view(|window, cx| TypesetView::new(window, cx, "first\n\nsecond\n"));
        for _ in 0..3 {
            vcx.update(|window, cx| {
                view.update(cx, |view, cx| view.focus(window, cx));
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        // A point inside the second block must resolve past the first block's
        // text, which is only possible with geometry.
        let point = view.read_with(&*vcx, |view, _| {
            view.geometry
                .entries()
                .map(|(key, leaf)| (key, leaf.bounds()))
                .find(|(key, _)| {
                    view.document
                        .span_of(*key)
                        .is_some_and(|span| span.start >= "first\n\n".len())
                })
                .map(|(_, bounds)| {
                    gpui_kit::point(
                        bounds.origin.x + gpui_kit::px(2.),
                        bounds.origin.y + bounds.size.height / 2.,
                    )
                })
        });
        let Some(point) = point else {
            panic!("the second block must lay out");
        };
        let index = vcx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.character_index_for_point(point, window, cx)
            })
        });
        assert!(
            index.is_some_and(|index| index > 0),
            "a click in the second block must resolve past the first, got {index:?}"
        );
    }

    #[gpui_kit::test]
    fn ime_anchor_and_hit_test_follow_scrolled_text(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        let source: String = (0..60)
            .map(|index| format!("第{index}段中文\n\n"))
            .collect();
        let target = source.find("第8段中文").expect("test paragraph");
        let index = utf16_offset(&source, target);
        let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, &source));
        let range_bounds = |view: &mut TypesetView, window: &mut Window, cx: &mut Context<_>| {
            view.bounds_for_range(index..index, Bounds::default(), window, cx)
                .expect("IME anchor is laid out")
        };
        vcx.update(|window, cx| {
            window.draw(cx).clear(cx);
            let before = view.update(cx, |view, cx| {
                let bounds = range_bounds(view, window, cx);
                view.native_layout.scroll_by(px(96.));
                cx.notify();
                bounds
            });
            window.draw(cx).clear(cx);
            view.update(cx, |view, cx| {
                let after = range_bounds(view, window, cx);
                assert_eq!(after.origin.y, before.origin.y - px(96.));
                let point =
                    gpui_kit::point(after.origin.x, after.origin.y + after.size.height / 2.);
                assert_eq!(
                    view.character_index_for_point(point, window, cx),
                    Some(index)
                );
            });
        });
    }
}

#[cfg(test)]
#[path = "../../tests/support/typography_view.rs"]
mod typography_view_tests;

#[cfg(test)]
#[path = "../../tests/support/native_harness.rs"]
mod native_harness;

#[cfg(test)]
#[path = "../../tests/support/native_writing.rs"]
mod native_writing_tests;

#[cfg(test)]
#[path = "../../tests/support/native_perf.rs"]
mod native_perf_tests;

#[cfg(test)]
#[path = "../../tests/support/native_task_hit.rs"]
mod native_task_hit_tests;

#[cfg(test)]
#[path = "../../tests/support/audit_view.rs"]
mod audit_view_tests;
#[cfg(test)]
mod expected_destination_tests {
    use super::*;

    /// The recovered destination must equal what the parser actually produces.
    ///
    /// `expected_destination` exists only to be compared against a parsed
    /// destination, so any disagreement is a guard bug: it would refuse a
    /// reference that is fine, or accept one that points elsewhere. These cases
    /// pin the two rules that are easy to get wrong — brackets are dropped, and a
    /// backslash escapes only ASCII punctuation.
    #[test]
    fn it_agrees_with_the_parser_on_every_reference_shape() {
        let cases = [
            (r"./a.png", r"./a.png"),
            (r"<./My Images/a.png>", r"./My Images/a.png"),
            (r"<./a(b).png>", r"./a(b).png"),
            // Escaped, as `reference_for` emits them.
            (r"<./a\&b.png>", r"./a&b.png"),
            (r"<./a\&amp;b.png>", r"./a&amp;b.png"),
            (r"<./a\\b.png>", r"./a\b.png"),
            // A backslash before a non-punctuation character is literal: the
            // parser keeps it, so dropping it here would invent `./ab.png` and
            // refuse a reference that round-trips perfectly.
            (r"./a\b.png", r"./a\b.png"),
            (r"<./a\b.png>", r"./a\b.png"),
            (r"<./a\n.png>", r"./a\n.png"),
            (r"<./a\ b.png>", r"./a\ b.png"),
        ];
        for (reference, want) in cases {
            assert_eq!(
                expected_destination(reference),
                want,
                "{reference:?} must be read as the parser reads it"
            );
        }
    }

    /// The comparison above is only meaningful if it matches a real parse, so
    /// check the same shapes against `reference_round_trips` — the function that
    /// actually decides whether an insert is allowed.
    #[test]
    fn every_shape_the_producer_emits_is_accepted() {
        for reference in [
            r"./a.png",
            r"<./My Images/a.png>",
            r"<./a\&b.png>",
            r"<./a\&amp;b.png>",
            r"<./a\\b.png>",
        ] {
            assert!(
                reference_round_trips(reference),
                "{reference:?} names a real file and must be insertable"
            );
        }
        // Unescaped, these parse back to a different file.
        for reference in [r"<./a&amp;b.png>", r"<./a&#65;b.png>"] {
            assert!(
                !reference_round_trips(reference),
                "{reference:?} must be refused: it does not parse back to itself"
            );
        }
    }
}

/// Editing the frontmatter writes back to the source, fences included.
///
/// The frontmatter is projected as one YAML block, so it is edited the way any
/// code block is edited: in place. That is what makes the panel unnecessary —
/// what the user types lands in the `---` section itself, and the delimiters and
/// the body around it stay exactly as they were.
#[gpui_kit::test]
fn editing_the_frontmatter_keeps_its_fences(cx: &mut TestAppContext) {
    let source = "---\ntitle: Notes\n---\n\nBody\n";
    let (view, vcx) = open(cx, source);
    assert_eq!(
        markdown(&view, vcx),
        source,
        "the frontmatter opens unchanged"
    );

    let caret = view.read_with(&*vcx, |view, _| {
        view.markdown().find("Notes").expect("the title") + "Notes".len()
    });
    vcx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.focus(window, cx);
            view.set_caret(caret, cx);
        });
    });
    vcx.simulate_input("!");
    vcx.update(|window, cx| window.draw(cx).clear(cx));

    let edited = markdown(&view, vcx);
    assert!(
        edited.contains("title: Notes!"),
        "the keystroke landed in the YAML: {edited:?}"
    );
    assert!(
        edited.starts_with("---\n"),
        "the opening fence survives: {edited:?}"
    );
    assert!(
        edited.ends_with("---\n\nBody\n"),
        "the closing fence and the body survive: {edited:?}"
    );
}

/// The HTML preview changes what is drawn, never what is stored.
#[gpui_kit::test]
fn toggling_the_html_preview_keeps_the_source(cx: &mut TestAppContext) {
    let source = "<div>\n<b>bold</b>\n</div>\n\nAfter.\n";
    let (view, vcx) = open(cx, source);
    assert_eq!(markdown(&view, vcx), source, "the document opens unchanged");

    view.read_with(&*vcx, |view, _| {
        assert!(!view.html_preview(), "the preview is off by default");
    });
    vcx.update(|_, cx| {
        view.update(cx, |view, cx| view.set_html_preview(true, cx));
    });
    vcx.update(|window, cx| window.draw(cx).clear(cx));
    assert_eq!(
        markdown(&view, vcx),
        source,
        "showing the block as text does not rewrite it"
    );

    vcx.update(|_, cx| {
        view.update(cx, |view, cx| view.set_html_preview(false, cx));
    });
    vcx.update(|window, cx| window.draw(cx).clear(cx));
    assert_eq!(markdown(&view, vcx), source, "nor does switching back");
}

/// Every search match is highlighted, and the one in front reads differently.
///
/// The panel used to report "1/3" while the body showed nothing at all, which
/// makes next/previous a guess. This walks the real view: three matches, then one
/// step forward, and the decorations the document would paint must cover all
/// three with exactly one of them in the current colour.
#[gpui_kit::test]
fn a_search_highlights_every_match_and_marks_the_current_one(cx: &mut TestAppContext) {
    let (view, vcx) = open(cx, "one two one\n\nthree one\n");
    vcx.update(|_, cx| {
        view.update(cx, |view, cx| {
            view.find.open = true;
            view.find_match("one", false);
            cx.notify();
        });
    });
    vcx.run_until_parked();

    let (quiet, loud) = super::render::find_match_colors(false);
    let (painted, current) = vcx.update(|_, cx| {
        view.read_with(cx, |view, _| {
            let decorations = view.document.find_decorations(
                &view.find.matches,
                view.find.current.as_ref(),
                quiet,
                loud,
            );
            let total: usize = decorations.values().map(|ranges| ranges.len()).sum();
            let current = decorations
                .values()
                .flatten()
                .filter(|(_, color)| *color == loud)
                .count();
            (total, current)
        })
    });

    assert_eq!(view.read_with(vcx, |view, _| view.find.matches.len()), 3);
    assert_eq!(painted, 4, "three matches, the current one painted twice");
    assert_eq!(current, 1, "exactly one match is the current one");
}

/// Typing with the panel open keeps the washes on real text.
///
/// The ranges were found in the text as it was; after an edit they point into
/// whatever is there now. Without a re-find the panel says "3/3" over text that no
/// longer contains the query, and "replace" would write over an unrelated range.
#[gpui_kit::test]
fn editing_with_the_panel_open_re_finds_the_matches(cx: &mut TestAppContext) {
    let (view, vcx) = open(cx, "one two\n");
    vcx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.find.open = true;
            // The query lives in the panel's input, which is what a re-find reads.
            view.find
                .input
                .update(cx, |input, cx| input.set_value("one", window, cx));
            view.find_match("one", false);
            cx.notify();
        });
    });
    vcx.run_until_parked();
    assert_eq!(
        view.read_with(vcx, |view, _| view.find.matches.clone()),
        vec![0..3]
    );

    // Prepend a word: the match is still there, three bytes further along.
    vcx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.focus(window, cx);
            view.replace_markdown_undoable("alpha one two\n", None, cx)
                .expect("the edit applies");
        });
    });
    vcx.run_until_parked();

    assert_eq!(
        view.read_with(vcx, |view, _| view.find.matches.clone()),
        vec![6..9],
        "the match moved with the text instead of pointing at stale bytes"
    );
}
