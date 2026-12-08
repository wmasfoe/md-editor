package app

import (
	"fmt"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/settings"
)

func (a *App) renderTopBar() {
	ui.Row().
		DragWindow().
		Style(s.Dynamic(func() s.Attr {
			th := a.theme()
			leftPad := th.MacTrafficLightInsetLeft
			if leftPad <= 0 {
				leftPad = DefaultMacTrafficLightInsetLeft
			}
			return s.Of(
				s.Width(s.Fill),
				s.Height(th.TopBarHeight),
				s.Align(s.Center),
				s.Gap(8),
				s.Padding(0, 12, 0, leftPad),
				s.Background(th.SurfaceBg),
				s.BorderWidth(0, 0, 1, 0),
				s.BorderColor(th.Border),
				s.NoShrink(true),
			)
		})).
		Children(func() {
			// Left controls: sidebar visibility & single icon mode toggle (files <-> outline).
			ui.Button("侧栏").
				Label("切换侧栏").
				Tooltip("显示/隐藏侧栏 (Cmd+\\)").
				Style(s.Of(s.Padding(4, 8), s.FontSize(12), s.NoShrink(true))).
				OnClick(func() {
					a.ToggleSidebar()
				})

			ui.Button("").
				Label("切换侧栏模式").
				Tooltip("切换文件树与大纲").
				Style(s.Of(s.Padding(4, 8), s.FontSize(13), s.NoShrink(true))).
				OnClick(func() {
					a.ToggleSidebarMode()
				}).
				Children(func() {
					ui.Text(func() string {
						if a.sidebarModeSig.Get() == settings.SidebarOutline {
							return "≡"
						}
						return "◫"
					}).Style(s.Of(s.NoWrap(true), s.MaxLines(1)))
				})

			// Flexible document title with fixed-width dirty dot slot (#325, invariant #10).
			ui.Row().
				Style(s.Of(
					s.Grow(1),
					s.Shrink(1),
					s.MinWidth(0),
					s.Align(s.Center),
					s.Justify(s.Center),
					s.Gap(6),
					s.Overflow(s.Clip),
				)).
				Children(func() {
					dot := ui.Box().
						Label("未保存状态").
						Style(s.Of(s.Width(10), s.Height(10), s.NoShrink(true))).
						Draw(func(p *ui.Painter, r ui.Rect) {
							if ui.Untrack(a.activeDirtySig.Get) {
								th := ui.Untrack(a.theme)
								d := min(r.W, r.H) - 2
								if d < 4 {
									d = 4
								}
								dotRect := ui.Rect{
									X: r.X + (r.W-d)/2,
									Y: r.Y + (r.H-d)/2,
									W: d,
									H: d,
								}
								p.Fill(dotRect, th.DirtyDot, d/2)
							}
						})
					ui.Effect(func() {
						a.activeDirtySig.Get()
						a.darkSig.Get()
						dot.Repaint()
					})

					ui.Text(func() string {
						return a.activeTitleSig.Get()
					}).
						TruncateMiddle().
						Style(s.Dynamic(func() s.Attr {
							th := a.theme()
							return s.Of(
								s.FontSize(13),
								s.FontWeight(s.Medium),
								s.TextColor(th.Text),
								s.NoWrap(true),
								s.MaxLines(1),
								s.Shrink(1),
								s.MinWidth(0),
							)
						}))
				})

			// Right controls: always keep update button visible & non-shrinking (#325).
			ui.Row().
				Style(s.Of(s.Align(s.Center), s.Gap(6), s.NoShrink(true))).
				Children(func() {
					ui.Button("").
						Label("切换编辑模式").
						Tooltip("切换 WYSIWYG / 源码模式 (Cmd+/)").
						Style(s.Of(s.Padding(4, 8), s.FontSize(12), s.NoShrink(true))).
						OnClick(func() {
							a.ToggleSourceMode()
						}).
						Children(func() {
							ui.Text(func() string {
								if a.activeSourceModeSig.Get() {
									return "源码"
								}
								return "预览"
							}).Style(s.Of(s.NoWrap(true), s.MaxLines(1)))
						})

					ui.Button("查找").
						Tooltip("查找与替换 (Cmd+F)").
						Style(s.Of(s.Padding(4, 8), s.FontSize(12), s.NoShrink(true))).
						OnClick(func() {
							a.OpenFind()
						})

					ui.Button("").
						Label("版本更新").
						Tooltip(func() string {
							up := a.updateSig.Get()
							if up.Summary != "" {
								return up.Summary
							}
							return "检查应用更新"
						}).
						Style(s.Of(s.Padding(4, 8), s.FontSize(12), s.NoShrink(true))).
						OnClick(func() {
							a.CheckForUpdates()
						}).
						Children(func() {
							ui.Text(func() string {
								up := a.updateSig.Get()
								if up.Checking {
									return "检查中…"
								}
								if up.Available && up.LatestVersion != "" {
									return fmt.Sprintf("更新 %s", up.LatestVersion)
								}
								return "检查更新"
							}).Style(s.Of(s.NoWrap(true), s.MaxLines(1)))
						})

					ui.Button("⚙ 偏好").
						Label("打开偏好").
						Tooltip("打开应用偏好 (Cmd+,)").
						Style(s.Of(s.Padding(4, 8), s.FontSize(12), s.NoShrink(true))).
						OnClick(func() {
							a.OpenSettings()
						})
				})
		})
}
