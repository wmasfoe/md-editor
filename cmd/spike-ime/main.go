package main

import (
	"fmt"
	"log"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/glass"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/wmasfoe/md-editor/internal/gate0"
)

const initialDoc = "普通行：你好世界\n> \n粗体边界：**世界**！\nEmoji 旁：hi🎉end\n滚动锚点行 1\n滚动锚点行 2\n滚动锚点行 3\n滚动锚点行 4"

func main() {
	doc := gate0.NewIMEDocCanvas(initialDoc)
	useGlass := ui.NewSignal(true)
	status := ui.NewSignal("")

	refreshStatus := func() {
		sel := doc.Selection()
		mr, hasMr := doc.MarkedRange()
		prev, _ := doc.TextForRange(ui.TextInputRange{Start: max(0, sel.Caret()-1), End: sel.Caret()})
		status.Set(fmt.Sprintf(
			"DisplayUTF16 Sel=%d..%d | Marked=%v(%d..%d) | Prev=%q | Dirty=%v | Undo=%d | ScrollY=%.0f | Src=%q",
			sel.Range.Start, sel.Range.End, hasMr, mr.Start, mr.End, prev, doc.Dirty, len(doc.History), doc.ScrollY, doc.Source,
		))
	}
	doc.OnChange = refreshStatus
	// Place initial caret at bold boundary (**世界**|).
	if idx := strings.Index(doc.Source, "**！"); idx >= 0 {
		doc.MoveCaretToSrc(idx)
	}
	refreshStatus()

	mygo.App.WhenReady(func() {
		mygo.NewWindow(mygo.WindowOptions{
			Title:          "Inkpoint Gate 0 — IME & Native Glass Spike",
			Width:          920,
			Height:         560,
			TitleBarStyle:  mygo.TitleBarHiddenInset,
			TitleBarHeight: 44,
			Content: ui.View(func() {
				ui.Row().Style(s.Of(s.Width(s.Fill), s.Height(s.Fill), s.Align(s.Stretch))).Children(func() {
					// Left sidebar with Native Liquid Glass (and toggle off switch).
					ui.Column().Style(s.Dynamic(func() s.Attr {
						base := s.Of(s.Width(230), s.Height(s.Fill), s.Padding(52, 14, 14, 14), s.Gap(10))
						if !useGlass.Get() {
							return s.Of(base, s.Background(s.Palette.Surface))
						}
						return base
					})).MaterialFunc(func() ui.Material {
						if useGlass.Get() {
							return glass.Glass{Native: true}
						}
						return nil
					}).Children(func() {
						ui.Text("Gate 0 侧栏").Style(s.FontSize(14), s.FontWeight(s.Bold))
						ui.Button(func() string {
							if useGlass.Get() {
								return "关闭液态玻璃材质"
							}
							return "开启液态玻璃材质"
						}).OnClick(func() {
							useGlass.Set(!useGlass.Get())
						})
						ui.Divider()
						ui.Text("光标定位快捷测试").Style(s.FontSize(12), s.TextColor(s.Palette.TextMuted))
						ui.Button("1. 普通行末尾").OnClick(func() {
							if p := strings.Index(doc.Source, "\n> "); p >= 0 {
								doc.MoveCaretToSrc(p)
							}
							doc.El.Focus()
						})
						ui.Button("2. 空引用行 (> )").OnClick(func() {
							if p := strings.Index(doc.Source, "\n> "); p >= 0 {
								doc.MoveCaretToSrc(p + 3)
							}
							doc.El.Focus()
						})
						ui.Button("3. 粗体边界 (**世界**|)").OnClick(func() {
							if p := strings.Index(doc.Source, "**！"); p >= 0 {
								doc.MoveCaretToSrc(p)
							}
							doc.El.Focus()
						})
						ui.Button("4. Emoji 旁 (🎉|)").OnClick(func() {
							if p := strings.Index(doc.Source, "end"); p >= 0 {
								doc.MoveCaretToSrc(p)
							}
							doc.El.Focus()
						})
						ui.Button("5. 切换滚动 (0 ↔ 40px)").OnClick(func() {
							if doc.ScrollY == 0 {
								doc.ScrollY = 40
							} else {
								doc.ScrollY = 0
							}
							refreshStatus()
							doc.El.Repaint()
							doc.El.Focus()
						})
						ui.Button("撤销 (Undo)").OnClick(func() {
							doc.Undo()
							doc.El.Focus()
						})
					})

					ui.Box().Style(s.Width(1), s.Background(s.Palette.Border))

					// Main IME Canvas & live Display UTF-16 readout.
					ui.Column().Style(s.Of(s.Grow(1), s.Height(s.Fill), s.Padding(48, 20, 16, 20), s.Gap(12))).Children(func() {
						ui.Text("macOS 中文 IME + Display UTF-16 画布（Gate 0 Spike 3）").Style(s.FontSize(16), s.FontWeight(s.Bold))
						doc.El = ui.Box().
							Style(s.Of(s.Grow(1), s.Width(s.Fill), s.Background(s.Palette.Background), s.BorderWidth(1), s.BorderColor(s.Palette.Border), s.Radius(8), s.Cursor(s.CursorText))).
							Label("IME Canvas").
							Role(ui.RoleTextField).
							TextInputClient(doc).
							OnPointer(func(ev ui.PointerEvent) {
								if ev.Kind == ui.PointerPress {
									if u16, ok := doc.IndexForPoint(ui.Point{X: ev.X, Y: ev.Y}); ok {
										srcOff := doc.DispUTF16ToSrc(u16)
										doc.MoveCaretToSrc(srcOff)
									}
									doc.El.Focus()
								}
							}).
							OnKey(func(ev ui.KeyEvent) bool {
								if ev.Mods == ui.Cmd && ev.Key == ui.KeyZ {
									return doc.Undo()
								}
								switch ev.Key {
								case ui.KeyLeft:
									sel := doc.Selection()
									if sel.Caret() > 0 {
										doc.MoveCaretToSrc(doc.DispUTF16ToSrc(sel.Caret() - 1))
									}
									return true
								case ui.KeyRight:
									sel := doc.Selection()
									if sel.Caret() < doc.TotalUTF16 {
										doc.MoveCaretToSrc(doc.DispUTF16ToSrc(sel.Caret() + 1))
									}
									return true
								case ui.KeyBackspace:
									sel := doc.Selection()
									if sel.Caret() > 0 {
										r := ui.TextInputRange{Start: sel.Caret() - 1, End: sel.Caret()}
										doc.ReplaceText(&r, "")
									}
									return true
								}
								return false
							}).
							Draw(doc.Draw)
						doc.El.Focus()
						ui.Text(func() string { return status.Get() }).Style(s.FontSize(11), s.TextColor(s.Palette.TextMuted))
					})
				})
			}),
		})
	})

	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
