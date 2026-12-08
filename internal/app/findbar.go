package app

import (
	"errors"
	"fmt"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

// OpenFind opens the find bar and pushes OverlayFind onto OverlayStack.
func (a *App) OpenFind() {
	a.overlays.Push(workspace.OverlayFind)
	a.findOpenSig.Set(true)
	a.RecomputeSearch()
}

// OpenReplace opens the find and replace bars, pushing OverlayFind then
// OverlayReplace onto OverlayStack so Escape closes Replace first, then Find.
func (a *App) OpenReplace() {
	if !a.overlays.Contains(workspace.OverlayFind) {
		a.overlays.Push(workspace.OverlayFind)
	}
	a.overlays.Push(workspace.OverlayReplace)
	a.findOpenSig.Set(true)
	a.replaceOpenSig.Set(true)
	a.RecomputeSearch()
}

// CloseReplace closes only the replace bar.
func (a *App) CloseReplace() {
	a.overlays.Remove(workspace.OverlayReplace)
	a.replaceOpenSig.Set(false)
}

// CloseFind closes both find and replace bars and clears match highlights.
func (a *App) CloseFind() {
	a.overlays.Remove(workspace.OverlayReplace)
	a.overlays.Remove(workspace.OverlayFind)
	a.replaceOpenSig.Set(false)
	a.findOpenSig.Set(false)
	a.findErrorSig.Set("")
	a.findStatusSig.Set("")

	a.mu.Lock()
	a.find.Open = false
	a.find.ReplaceOpen = false
	a.find.Matches = nil
	a.find.CurrentIndex = 0
	a.find.RegexError = ""
	a.mu.Unlock()

	if pane := a.ActivePane(); pane != nil {
		pane.HighlightMatches(nil, -1)
	}
}

// SetFindQuery updates the search query and live-recomputes matches.
func (a *App) SetFindQuery(query string) {
	a.findQuerySig.Set(query)
	a.RecomputeSearch()
}

// SetReplaceText updates the replacement string.
func (a *App) SetReplaceText(repl string) {
	a.replaceTextSig.Set(repl)
}

// ToggleCaseSensitive toggles case sensitivity and recomputes matches.
func (a *App) ToggleCaseSensitive() {
	a.findCaseSig.Set(!a.findCaseSig.Peek())
	a.RecomputeSearch()
}

// ToggleWholeWord toggles whole-word matching and recomputes matches.
func (a *App) ToggleWholeWord() {
	a.findWordSig.Set(!a.findWordSig.Peek())
	a.RecomputeSearch()
}

// ToggleRegex toggles regex mode and recomputes matches.
func (a *App) ToggleRegex() {
	a.findRegexSig.Set(!a.findRegexSig.Peek())
	a.RecomputeSearch()
}

func (a *App) currentSearchQuery() doc.SearchQuery {
	return doc.SearchQuery{
		Pattern:       a.findQuerySig.Peek(),
		CaseSensitive: a.findCaseSig.Peek(),
		WholeWord:     a.findWordSig.Peek(),
		Regex:         a.findRegexSig.Peek(),
	}
}

// RecomputeSearch recalculates search matches for the active pane without
// moving the user's cursor or scrolling the editor (invariant #9).
func (a *App) RecomputeSearch() {
	q := a.currentSearchQuery()
	pane := a.ActivePane()
	if pane == nil || q.Pattern == "" {
		a.mu.Lock()
		a.find.Matches = nil
		a.find.CurrentIndex = 0
		a.find.RegexError = ""
		a.mu.Unlock()
		a.findErrorSig.Set("")
		a.findStatusSig.Set("")
		if pane != nil {
			pane.HighlightMatches(nil, -1)
		}
		return
	}

	matches, err := pane.Session().FindAll(q)
	if err != nil {
		msg := fmt.Sprintf("无效正则表达式：%v", err)
		if errors.Is(err, doc.ErrInvalidRegex) {
			msg = "正则表达式语法错误"
		}
		a.mu.Lock()
		a.find.Matches = nil
		a.find.CurrentIndex = 0
		a.find.RegexError = msg
		a.mu.Unlock()
		a.findErrorSig.Set(msg)
		a.findStatusSig.Set("")
		pane.HighlightMatches(nil, -1)
		return
	}

	a.mu.Lock()
	a.find.Matches = matches
	a.find.RegexError = ""
	if len(matches) == 0 {
		a.find.CurrentIndex = 0
	} else if a.find.CurrentIndex >= len(matches) || a.find.CurrentIndex < 0 {
		a.find.CurrentIndex = 0
	}
	idx := a.find.CurrentIndex
	a.mu.Unlock()

	a.findErrorSig.Set("")
	if len(matches) == 0 {
		a.findStatusSig.Set("无匹配")
		pane.HighlightMatches(nil, -1)
	} else {
		a.findStatusSig.Set(fmt.Sprintf("%d / %d", idx+1, len(matches)))
		pane.HighlightMatches(matches, idx)
	}
}

// FindMatches returns a copy of the currently matched SearchMatch slices.
func (a *App) FindMatches() []doc.SearchMatch {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]doc.SearchMatch, len(a.find.Matches))
	copy(out, a.find.Matches)
	return out
}

// NextMatch advances to the next match and jumps the editor to it.
func (a *App) NextMatch() bool {
	return a.stepMatch(1)
}

// PrevMatch moves to the previous match and jumps the editor to it.
func (a *App) PrevMatch() bool {
	return a.stepMatch(-1)
}

func (a *App) stepMatch(delta int) bool {
	a.mu.Lock()
	n := len(a.find.Matches)
	if n == 0 {
		a.mu.Unlock()
		return false
	}
	a.find.CurrentIndex = (a.find.CurrentIndex + delta + n) % n
	idx := a.find.CurrentIndex
	m := a.find.Matches[idx]
	matches := a.find.Matches
	a.mu.Unlock()

	a.findStatusSig.Set(fmt.Sprintf("%d / %d", idx+1, n))
	if pane := a.ActivePane(); pane != nil {
		pane.HighlightMatches(matches, idx)
		pane.JumpToOffset(m.Start)
	}
	return true
}

// ReplaceMatch performs a guarded replacement on an explicit SearchMatch via
// doc.Session.ReplaceMatch. If the match is stale (ErrStaleMatch), it reports
// the error and refreshes matches without mutating the document.
func (a *App) ReplaceMatch(m doc.SearchMatch) error {
	pane := a.ActivePane()
	if pane == nil {
		return workspace.ErrTabNotFound
	}
	q := a.currentSearchQuery()
	repl := a.replaceTextSig.Peek()

	if _, err := pane.Session().ReplaceMatch(m, repl, q); err != nil {
		if errors.Is(err, doc.ErrStaleMatch) {
			a.showBanner("warning", "匹配结果已过时，已自动刷新")
			a.RecomputeSearch()
		} else {
			a.findErrorSig.Set(err.Error())
		}
		return err
	}

	if sd := pane.SyntaxDoc(); sd != nil {
		sd.Set(pane.Session().Text())
	}
	a.onPaneChanged(a.tabs.ActiveID())
	a.RecomputeSearch()
	return nil
}

// ReplaceCurrent replaces the currently selected match via ReplaceMatch.
func (a *App) ReplaceCurrent() error {
	a.mu.Lock()
	if len(a.find.Matches) == 0 {
		a.mu.Unlock()
		return nil
	}
	idx := a.find.CurrentIndex
	if idx < 0 || idx >= len(a.find.Matches) {
		idx = 0
	}
	m := a.find.Matches[idx]
	a.mu.Unlock()

	return a.ReplaceMatch(m)
}

// ReplaceAll replaces all matches in a single undoable transaction.
func (a *App) ReplaceAll() (int, error) {
	pane := a.ActivePane()
	if pane == nil {
		return 0, workspace.ErrTabNotFound
	}
	q := a.currentSearchQuery()
	repl := a.replaceTextSig.Peek()
	_, count, err := pane.Session().ReplaceAll(q, repl)
	if err != nil {
		if errors.Is(err, doc.ErrInvalidRegex) {
			a.findErrorSig.Set("正则表达式语法错误")
		} else {
			a.findErrorSig.Set(err.Error())
		}
		return 0, err
	}
	if count > 0 {
		if sd := pane.SyntaxDoc(); sd != nil {
			sd.Set(pane.Session().Text())
		}
		a.onPaneChanged(a.tabs.ActiveID())
	}
	a.RecomputeSearch()
	return count, nil
}

func (a *App) renderFindBar() {
	ui.Show(a.findOpenSig, func() {
		ui.Watch(func() [4]any {
			return [4]any{
				a.findQuerySig.Get(),
				a.findCaseSig.Get(),
				a.findWordSig.Get(),
				a.findRegexSig.Get(),
			}
		}, func(_, _ [4]any) {
			a.RecomputeSearch()
		})

		ui.Column().
			Label("查找替换浮层").
			Style(s.Dynamic(func() s.Attr {
				th := a.theme()
				return s.Of(
					s.Width(s.Fill),
					s.Padding(8, 12),
					s.Gap(6),
					s.Background(th.SurfaceBg),
					s.BorderWidth(0, 0, 1, 0),
					s.BorderColor(th.Border),
					s.NoShrink(true),
				)
			})).
			Children(func() {
				// Find row.
				ui.Row().
					Style(s.Of(s.Width(s.Fill), s.Align(s.Center), s.Gap(6))).
					Children(func() {
						in := ui.TextInput(a.findQuerySig).
							Placeholder("查找文本…").
							OnSubmit(func() {
								a.NextMatch()
							}).
							OnTextKey(func(k ui.TextKey) bool {
								if k.Key == ui.KeyEscape && k.Mods == 0 {
									a.HandleEscape(false)
									return true
								}
								return false
							})
						in.Label("查找输入框").
							Style(s.Of(s.Grow(1), s.MinWidth(140), s.MaxWidth(320)))

						a.renderSearchToggleBtn("Aa", "区分大小写", a.findCaseSig, a.ToggleCaseSensitive)
						a.renderSearchToggleBtn("W", "全词匹配", a.findWordSig, a.ToggleWholeWord)
						a.renderSearchToggleBtn(".*", "正则表达式", a.findRegexSig, a.ToggleRegex)

						ui.Text(func() string {
							if errMsg := a.findErrorSig.Get(); errMsg != "" {
								return errMsg
							}
							return a.findStatusSig.Get()
						}).
							Label("查找状态").
							Style(s.Dynamic(func() s.Attr {
								th := a.theme()
								col := th.TextMuted
								if a.findErrorSig.Get() != "" {
									col = th.Danger
								}
								return s.Of(s.FontSize(12), s.TextColor(col), s.NoWrap(true), s.MinWidth(56))
							}))

						ui.Button("上一个").
							Style(s.Of(s.Padding(4, 8), s.FontSize(12))).
							OnClick(func() { a.PrevMatch() })

						ui.Button("下一个").
							Style(s.Of(s.Padding(4, 8), s.FontSize(12))).
							OnClick(func() { a.NextMatch() })

						ui.Button(func() string {
							if a.replaceOpenSig.Get() {
								return "隐藏替换"
							}
							return "展开替换"
						}).
							Style(s.Of(s.Padding(4, 8), s.FontSize(12))).
							OnClick(func() {
								if a.replaceOpenSig.Peek() {
									a.CloseReplace()
								} else {
									a.OpenReplace()
								}
							})

						ui.Button("关闭查找").
							Style(s.Of(s.Padding(4, 8), s.FontSize(12))).
							OnClick(func() { a.CloseFind() })
					})

				// Replace row.
				ui.Show(a.replaceOpenSig, func() {
					ui.Row().
						Style(s.Of(s.Width(s.Fill), s.Align(s.Center), s.Gap(6))).
						Children(func() {
							repIn := ui.TextInput(a.replaceTextSig).
								Placeholder("替换为…").
								OnSubmit(func() {
									_ = a.ReplaceCurrent()
								}).
								OnTextKey(func(k ui.TextKey) bool {
									if k.Key == ui.KeyEscape && k.Mods == 0 {
										a.HandleEscape(false)
										return true
									}
									return false
								})
							repIn.Label("替换输入框").
								Style(s.Of(s.Grow(1), s.MinWidth(140), s.MaxWidth(320)))

							ui.Button("替换").
								Style(s.Of(s.Padding(4, 10), s.FontSize(12))).
								OnClick(func() { _ = a.ReplaceCurrent() })

							ui.Button("全部替换").
								Style(s.Of(s.Padding(4, 10), s.FontSize(12))).
								OnClick(func() { _, _ = a.ReplaceAll() })
						})
				})
			})
	})
}

func (a *App) renderSearchToggleBtn(label, tip string, active *ui.Signal[bool], onClick func()) {
	ui.Button(label).
		Tooltip(tip).
		Style(s.Dynamic(func() s.Attr {
			th := a.theme()
			base := s.Of(s.Padding(4, 7), s.FontSize(11), s.NoShrink(true))
			if active.Get() {
				return s.Of(base, s.Background(th.Accent), s.TextColor(th.AccentText), s.BorderColor(th.Accent))
			}
			return base
		})).
		OnClick(onClick)
}
