//! Document find and replace state and UI, styled with Apple Liquid Glass aesthetics.
use std::ops::Range;

use gpui_kit::base::input::{InputEvent, InputState};
use gpui_kit::component::{
    Sizable,
    button::{Button, ButtonVariants},
    input::Input,
};
use gpui_kit::{Context, Entity, IntoElement, Subscription, Window, actions, div, prelude::*, px};
use inkpoint_editor_core::FindOptions;

use super::TypesetView;

actions!(
    inkpoint_find,
    [
        CloseFind,
        FindNext,
        FindPrevious,
        ToggleReplace,
        ReplaceCurrent,
        ReplaceAllMatches,
        ToggleCaseSensitive,
        ToggleWholeWord,
        ToggleRegex,
    ]
);

pub(super) struct FindState {
    pub(super) input: Entity<InputState>,
    pub(super) replace_input: Entity<InputState>,
    _query_subscription: Subscription,
    _replace_subscription: Subscription,
    pub(super) open: bool,
    pub(super) show_replace: bool,
    pub(super) options: FindOptions,
    pub(super) current: Option<Range<usize>>,
    /// The query `current` was found with.
    ///
    /// Recorded here rather than read back from the input widget: `find_match`
    /// is also called directly (Enter, next/previous, and tests), and in those
    /// paths the widget value is not what produced the match. Reading the widget
    /// would make replace act on a query the panel never searched for.
    pub(super) current_query: String,
    pub(super) matches: Vec<Range<usize>>,
    pub(super) count: usize,
}

impl FindState {
    pub(super) fn new(window: &mut Window, cx: &mut Context<TypesetView>) -> Self {
        let input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("Find in document… (Enter for next)")
        });
        let replace_input = cx.new(|cx| {
            InputState::new(window, cx).placeholder("Replace with… (Enter replaces the match)")
        });

        let query_subscription = cx.subscribe_in(
            &input,
            window,
            |view, input, event: &InputEvent, _, cx| match event {
                InputEvent::Change => {
                    view.find.current = None;
                    let query = input.read(cx).value().to_string();
                    view.find_match(&query, false);
                    cx.notify();
                }
                InputEvent::PressEnter { shift, .. } => {
                    let query = input.read(cx).value().to_string();
                    view.find_match(&query, *shift);
                    cx.notify();
                }
                _ => {}
            },
        );

        let replace_subscription = cx.subscribe_in(
            &replace_input,
            window,
            |view, _, event: &InputEvent, window, cx| {
                if let InputEvent::PressEnter { .. } = event {
                    view.replace_current(window, cx);
                    cx.notify();
                }
            },
        );

        Self {
            input,
            replace_input,
            _query_subscription: query_subscription,
            _replace_subscription: replace_subscription,
            open: false,
            show_replace: false,
            options: FindOptions::default(),
            current: None,
            current_query: String::new(),
            matches: Vec::new(),
            count: 0,
        }
    }
}

impl TypesetView {
    pub(super) fn open_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.composing() {
            return;
        }
        self.find.open = true;
        let selected = self.editor.selected_text();
        if !selected.is_empty() && !selected.contains('\n') {
            let sel_string = selected.to_string();
            self.find.input.update(cx, |input, cx| {
                input.set_value(sel_string.clone(), window, cx);
                input.select_all(window, cx);
            });
            self.find_match(&sel_string, false);
        } else {
            // Reopening keeps the query, but the document may have changed while
            // the panel was closed: the old match ranges are stale, and a stale
            // range is what a replace would write over.
            let query = self.find.input.read(cx).value().to_string();
            if !query.is_empty() {
                self.find_match(&query, false);
            }
        }
        self.find
            .input
            .update(cx, |input, cx| input.focus(window, cx));
        cx.notify();
    }

    /// Re-runs the open panel's query against the edited document.
    ///
    /// Deliberately *not* `find_match`: that one moves the caret and scrolls,
    /// which would fight the user while they type. Here only the ranges are
    /// refreshed, and the current match is re-pointed at the same place in the
    /// text when it is still a match.
    pub(super) fn refresh_find(&mut self, cx: &mut Context<Self>) {
        if !self.find.open {
            return;
        }
        let query = self.find.input.read(cx).value().to_string();
        if query.is_empty() {
            self.find.matches.clear();
            self.find.current = None;
            self.find.count = 0;
            self.find.current_query.clear();
            return;
        }
        let previous = self.find.current.clone();
        let matches =
            inkpoint_editor_core::find_matches(self.editor.source(), &query, &self.find.options);
        self.find.count = matches.len();
        self.find.matches = matches;
        self.find.current = previous.and_then(|previous| {
            self.find
                .matches
                .iter()
                .find(|range| range.contains(&previous.start) || range.start >= previous.start)
                .cloned()
                .or_else(|| self.find.matches.first().cloned())
        });
        self.find.current_query = if self.find.current.is_some() {
            query
        } else {
            String::new()
        };
    }

    pub(super) fn close_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.find.open = false;
        self.focus.focus(window, cx);
        cx.notify();
    }

    pub(super) fn find_match(&mut self, query: &str, backwards: bool) {
        let source = self.editor.source();
        if query.is_empty() {
            self.find.count = 0;
            self.find.matches.clear();
            self.find.current = None;
            self.find.current_query.clear();
            return;
        }
        let matches = inkpoint_editor_core::find_matches(source, query, &self.find.options);
        self.find.count = matches.len();
        self.find.matches = matches.clone();
        if matches.is_empty() {
            self.find.current = None;
            self.find.current_query.clear();
            return;
        }
        let anchor = self
            .find
            .current
            .as_ref()
            .map(|range| range.start)
            .unwrap_or(self.editor.selection().range().start);
        let index = if backwards {
            matches
                .iter()
                .rposition(|range| range.start < anchor)
                .unwrap_or(matches.len() - 1)
        } else if self.find.current.is_some() {
            matches
                .iter()
                .position(|range| range.start > anchor)
                .unwrap_or(0)
        } else {
            matches
                .iter()
                .position(|range| range.start >= anchor)
                .unwrap_or(0)
        };
        let range = matches[index].clone();
        self.editor.set_selection(range.start, range.end);
        self.find.current = Some(range.clone());
        self.find.current_query = query.to_owned();
        self.scroll_range_into_view(&range);
    }

    fn scroll_range_into_view(&mut self, range: &Range<usize>) {
        self.scroll_offset_into_view(range.start);
    }

    pub(super) fn replace_current(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        let Some(current) = self.find.current.clone() else {
            return;
        };
        let repl = self.find.replace_input.read(cx).value().to_string();
        // The query that produced `current`, not whatever the widget now holds.
        let query = self.find.current_query.clone();

        // The cached range was found before the user's latest edits. Re-run the
        // search first: a stale range must never be written over, and the match
        // the user means is the one that is still there.
        let live = self.locate_live_match(&query, &current);
        let Some(live) = live else {
            // Nothing to replace any more. Re-run the search so the panel stops
            // highlighting a range that no longer exists, and leave the body
            // untouched.
            self.find_match(&query, false);
            cx.notify();
            return;
        };

        let expected = query.clone();
        let result = self.editor.replace_match_guarded(live, &expected, &repl);
        self.apply(result, cx);
        self.find_match(&query, false);
    }

    /// The range a replace should act on, or `None` when the match is gone.
    ///
    /// Preferred source of truth is a fresh search: if the query still occurs,
    /// the match nearest the previously highlighted position is the one the user
    /// is looking at. Falling back to the cached range only when it still holds
    /// the query keeps the guard meaningful rather than cosmetic.
    fn locate_live_match(&self, query: &str, cached: &Range<usize>) -> Option<Range<usize>> {
        if query.is_empty() {
            return None;
        }
        let source = self.editor.source();
        let matches = inkpoint_editor_core::find_matches(source, query, &self.find.options);
        if matches.is_empty() {
            return None;
        }
        // The match the user saw: the one starting closest to the cached start.
        let nearest = matches
            .iter()
            .min_by_key(|range| (range.start.abs_diff(cached.start), range.start))?;
        Some(nearest.clone())
    }

    pub(super) fn replace_all(&mut self, cx: &mut Context<Self>) {
        let query = self.find.input.read(cx).value().to_string();
        let repl = self.find.replace_input.read(cx).value().to_string();
        let result = self.editor.replace_all(&query, &repl, &self.find.options);
        match result {
            Ok(_) => {
                self.apply(Ok(()), cx);
                self.find.matches.clear();
                self.find.current = None;
                self.find.count = 0;
            }
            Err(e) => {
                self.apply(Err(e), cx);
            }
        }
    }

    pub(super) fn find_bar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let query = self.find.input.read(cx).value().to_string();
        let badge_text = if query.is_empty() {
            String::new()
        } else if self.find.matches.is_empty() {
            "No results".to_string()
        } else {
            let current_idx = self
                .find
                .current
                .as_ref()
                .and_then(|cur| self.find.matches.iter().position(|r| r == cur))
                .map(|i| i + 1)
                .unwrap_or(1);
            format!("{}/{}", current_idx, self.find.matches.len())
        };

        // The bar is part of the editor surface, so it takes the same theme as the
        // text: a fixed light colour here turns into a bright strip in the dark.
        let theme = gpui_kit::component::theme::Theme::global(cx);

        let case_active = self.find.options.case_sensitive;
        let word_active = self.find.options.whole_word;
        let regex_active = self.find.options.regex;

        div()
            .id("typeset-find")
            .key_context("TypesetFind")
            .flex()
            .flex_col()
            .gap_1p5()
            .px_3()
            .py_2()
            .border_b_1()
            .border_color(theme.border)
            .bg(theme.muted)
            .shadow_sm()
            .on_action(cx.listener(|this, _: &CloseFind, window, cx| {
                this.find.open = false;
                this.focus.focus(window, cx);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &FindNext, _, cx| {
                let query = this.find.input.read(cx).value().to_string();
                this.find_match(&query, false);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &FindPrevious, _, cx| {
                let query = this.find.input.read(cx).value().to_string();
                this.find_match(&query, true);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleReplace, _, cx| {
                this.find.show_replace = !this.find.show_replace;
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleCaseSensitive, _, cx| {
                this.find.options.case_sensitive = !this.find.options.case_sensitive;
                let query = this.find.input.read(cx).value().to_string();
                this.find_match(&query, false);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleWholeWord, _, cx| {
                this.find.options.whole_word = !this.find.options.whole_word;
                let query = this.find.input.read(cx).value().to_string();
                this.find_match(&query, false);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleRegex, _, cx| {
                this.find.options.regex = !this.find.options.regex;
                let query = this.find.input.read(cx).value().to_string();
                this.find_match(&query, false);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ReplaceCurrent, window, cx| {
                this.replace_current(window, cx);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ReplaceAllMatches, _, cx| {
                this.replace_all(cx);
                cx.notify();
            }))
            // Search row
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(Input::new(&self.find.input).w_full())
                    .when(!badge_text.is_empty(), |row| {
                        row.child(
                            div()
                                .px_1p5()
                                .py_0p5()
                                .rounded_sm()
                                .text_xs()
                                .text_color(if self.find.matches.is_empty() {
                                    theme.danger
                                } else {
                                    theme.muted_foreground
                                })
                                .child(badge_text),
                        )
                    })
                    .child(
                        Button::new("prev-btn")
                            .small()
                            .ghost()
                            .label("↑")
                            .tooltip("Previous (Shift+Enter)")
                            .on_click(cx.listener(|this, _, _, cx| {
                                let query = this.find.input.read(cx).value().to_string();
                                this.find_match(&query, true);
                                cx.notify();
                            })),
                    )
                    .child(
                        Button::new("next-btn")
                            .small()
                            .ghost()
                            .label("↓")
                            .tooltip("Next (Enter)")
                            .on_click(cx.listener(|this, _, _, cx| {
                                let query = this.find.input.read(cx).value().to_string();
                                this.find_match(&query, false);
                                cx.notify();
                            })),
                    )
                    .child(div().w(px(1.)).h(px(16.)).bg(theme.border))
                    .child(
                        Button::new("case-btn")
                            .small()
                            .when(case_active, |b| b.primary())
                            .when(!case_active, |b| b.ghost())
                            .label("Aa")
                            .tooltip("Match case (Alt+Cmd+C)")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.find.options.case_sensitive =
                                    !this.find.options.case_sensitive;
                                let query = this.find.input.read(cx).value().to_string();
                                this.find_match(&query, false);
                                cx.notify();
                            })),
                    )
                    .child(
                        Button::new("word-btn")
                            .small()
                            .when(word_active, |b| b.primary())
                            .when(!word_active, |b| b.ghost())
                            .label("\\b")
                            .tooltip("Whole word (Alt+Cmd+W)")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.find.options.whole_word = !this.find.options.whole_word;
                                let query = this.find.input.read(cx).value().to_string();
                                this.find_match(&query, false);
                                cx.notify();
                            })),
                    )
                    .child(
                        Button::new("regex-btn")
                            .small()
                            .when(regex_active, |b| b.primary())
                            .when(!regex_active, |b| b.ghost())
                            .label(".*")
                            .tooltip("Regular expression (Alt+Cmd+R)")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.find.options.regex = !this.find.options.regex;
                                let query = this.find.input.read(cx).value().to_string();
                                this.find_match(&query, false);
                                cx.notify();
                            })),
                    )
                    .child(
                        Button::new("toggle-replace-btn")
                            .small()
                            .when(self.find.show_replace, |b| b.primary())
                            .when(!self.find.show_replace, |b| b.ghost())
                            .label("⇄")
                            .tooltip("Show or hide replace (Cmd+H)")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.find.show_replace = !this.find.show_replace;
                                cx.notify();
                            })),
                    )
                    .child(
                        Button::new("close-find-btn")
                            .small()
                            .ghost()
                            .label("✕")
                            .tooltip("Close (Esc)")
                            .on_click(cx.listener(|this, _, window, cx| {
                                this.find.open = false;
                                this.focus.focus(window, cx);
                                cx.notify();
                            })),
                    ),
            )
            // Replace row
            .when(self.find.show_replace, |panel| {
                panel.child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(Input::new(&self.find.replace_input).w_full())
                        .child(
                            Button::new("replace-one-btn")
                                .small()
                                .ghost()
                                .label("Replace")
                                .tooltip("Replace this match (Enter)")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.replace_current(window, cx);
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("replace-all-btn")
                                .small()
                                .primary()
                                .label("Replace all")
                                .tooltip("Replace every match")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.replace_all(cx);
                                    cx.notify();
                                })),
                        ),
                )
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::typeset_view::keymap::CommandKeys;
    use gpui_kit::TestAppContext;

    #[gpui_kit::test]
    fn find_keys_select_chinese_matches_without_editing(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let keys = cx.update(|cx| CommandKeys::for_os(cx.platform_info().os));
        let (view, vcx) = cx.add_window_view(|window, cx| {
            TypesetView::new(window, cx, "中文 first\n\nsecond 中文")
        });
        for _ in 0..2 {
            vcx.update(|window, cx| {
                view.update(cx, |v, cx| {
                    v.focus(window, cx);
                    v.editor.set_caret(0);
                });
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        vcx.simulate_keystrokes(&keys.find);
        vcx.simulate_input("中文");
        vcx.run_until_parked();
        assert_eq!(
            view.read_with(vcx, |v, _| v.editor.selection().range()),
            0..6
        );
        vcx.simulate_keystrokes(&keys.bold);
        assert_eq!(
            view.read_with(vcx, |v, _| v.editor.source().to_string()),
            "中文 first\n\nsecond 中文"
        );
        vcx.simulate_keystrokes("enter");
        vcx.run_until_parked();
        assert_eq!(
            view.read_with(vcx, |v, _| v.editor.selection().range()),
            21..27
        );
        vcx.simulate_keystrokes("shift-enter");
        vcx.run_until_parked();
        assert_eq!(
            view.read_with(vcx, |v, _| v.editor.selection().range()),
            0..6
        );
        vcx.simulate_keystrokes("escape");
        assert_eq!(
            view.read_with(vcx, |v, _| v.editor.source().to_string()),
            "中文 first\n\nsecond 中文"
        );
        assert!(!view.read_with(vcx, |v, _| v.find.open));
    }

    #[gpui_kit::test]
    fn find_scrolls_to_offscreen_match_and_handles_absence(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let source = format!("{}目标", "paragraph text\n\n".repeat(80));
        let target = source.find("目标").unwrap();
        let (view, vcx) = cx.add_window_view(|window, cx| TypesetView::new(window, cx, &source));
        for _ in 0..3 {
            vcx.update(|window, cx| {
                window.draw(cx).clear(cx);
            });
            vcx.run_until_parked();
        }
        vcx.update(|_, cx| {
            view.update(cx, |view, _| {
                view.find_match("目标", false);
                assert_eq!(
                    view.editor.selection().range(),
                    target..target + "目标".len()
                );
                assert!(view.native_layout.top_item_index() > 0);
                view.find_match("missing", false);
                assert_eq!(view.find.count, 0);
                assert_eq!(
                    view.editor.selection().range(),
                    target..target + "目标".len()
                );
                assert!(!view.editor.undo());
            })
        });
    }

    #[gpui_kit::test]
    fn find_options_and_replacement_work(cx: &mut TestAppContext) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let (view, vcx) =
            cx.add_window_view(|window, cx| TypesetView::new(window, cx, "Alpha alpha ALPHA"));
        vcx.update(|window, cx| {
            view.update(cx, |v, cx| {
                v.find.options.case_sensitive = true;
                v.find_match("alpha", false);
                assert_eq!(v.find.count, 1);
                assert_eq!(v.editor.selection().range(), 6..11);

                // Replace single
                v.find
                    .replace_input
                    .update(cx, |input, cx| input.set_value("beta", window, cx));
                v.replace_current(window, cx);
                assert_eq!(v.editor.source(), "Alpha beta ALPHA");
                assert!(v.editor.undo());
                assert_eq!(v.editor.source(), "Alpha alpha ALPHA");

                // Replace all case-insensitive
                v.find.options.case_sensitive = false;
                v.find
                    .input
                    .update(cx, |input, cx| input.set_value("alpha", window, cx));
                v.replace_all(cx);
                assert_eq!(v.editor.source(), "beta beta beta");
                assert!(v.editor.undo());
                assert_eq!(v.editor.source(), "Alpha alpha ALPHA");
            });
        });
    }

    /// FIND-01: editing before the current match and then replacing must act on
    /// the match's *current* location.
    ///
    /// The audit repro typed `X` at the document start with the panel still open,
    /// then pressed replace, and got `XoneDOGt two` instead of `Xone DOG two`: the
    /// cached `4..7` byte range was applied to bytes that no longer spell `cat`.
    #[gpui_kit::test]
    fn find01_replace_after_typing_before_the_match_targets_the_live_range(
        cx: &mut TestAppContext,
    ) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let (view, vcx) =
            cx.add_window_view(|window, cx| TypesetView::new(window, cx, "one cat two"));
        vcx.update(|window, cx| {
            view.update(cx, |v, cx| {
                v.find
                    .input
                    .update(cx, |input, cx| input.set_value("cat", window, cx));
                v.find
                    .replace_input
                    .update(cx, |input, cx| input.set_value("DOG", window, cx));
                // `set_value` does not emit the `Change` event the panel subscribes
                // to, so drive the search the way the UI does.
                v.find_match("cat", false);
                assert_eq!(
                    v.editor.selection().range(),
                    4..7,
                    "the panel selects the first match"
                );

                // The user returns to the body start and types, panel still open.
                v.editor.set_caret(0);
                v.editor.insert("X").unwrap();
                assert_eq!(v.editor.source(), "Xone cat two");

                v.replace_current(window, cx);
                assert_eq!(
                    v.editor.source(),
                    "Xone DOG two",
                    "replace must target the match's current bytes, not a stale range"
                );
                assert!(v.editor.undo());
                assert_eq!(v.editor.source(), "Xone cat two");
            });
        });
    }

    /// FIND-02: when the cached match no longer exists, replace must be refused
    /// rather than overwriting whatever bytes now occupy that range.
    ///
    /// The audit's concern is silent corruption: a guarded edit has to prove the
    /// bytes at the cached range are still the match before writing.
    #[gpui_kit::test]
    fn find02_replace_refuses_a_stale_match_instead_of_corrupting_the_body(
        cx: &mut TestAppContext,
    ) {
        cx.update(gpui_kit::init);
        cx.update(TypesetView::bind_keys);
        let (view, vcx) =
            cx.add_window_view(|window, cx| TypesetView::new(window, cx, "one cat two"));
        vcx.update(|window, cx| {
            view.update(cx, |v, cx| {
                v.find
                    .input
                    .update(cx, |input, cx| input.set_value("cat", window, cx));
                v.find
                    .replace_input
                    .update(cx, |input, cx| input.set_value("DOG", window, cx));
                // Without this the panel has no cached match at all and
                // `replace_current` would return early, making the assertion
                // below pass for the wrong reason.
                v.find_match("cat", false);
                assert_eq!(v.find.current, Some(4..7), "the panel caches the match");

                // Delete the match itself while the panel stays open.
                v.editor.set_selection(4, 7);
                v.editor.delete_backward().unwrap();
                assert_eq!(v.editor.source(), "one  two");

                v.replace_current(window, cx);
                assert_eq!(
                    v.editor.source(),
                    "one  two",
                    "a replace whose match no longer exists must leave the body untouched"
                );
            });
        });
    }
}
