package app

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/workspace"
)

func (a *App) renderTabBar() {
	ui.Row().
		Style(s.Dynamic(func() s.Attr {
			th := a.theme()
			return s.Of(
				s.Width(s.Fill),
				s.Height(th.TabBarHeight),
				s.Align(s.Center),
				s.Padding(0, 8),
				s.Gap(4),
				s.Background(th.SurfaceBg),
				s.BorderWidth(0, 0, 1, 0),
				s.BorderColor(th.BorderSubtle),
				s.Overflow(s.ScrollX),
				s.NoShrink(true),
			)
		})).
		Children(func() {
			ui.For(a.tabsSig, func(item TabViewItem) workspace.TabID { return item.ID }, func(item TabViewItem) {
				tabID := item.ID
				ui.Row().
					Label("标签 " + item.DisplayTitle).
					Role(ui.RoleTab).
					AccessSelected(item.Active).
					Style(s.Dynamic(func() s.Attr {
						th := a.theme()
						bg := th.SurfaceBg
						textColor := th.TextMuted
						if item.Active {
							bg = th.WindowBg
							textColor = th.Text
						}
						return s.Of(
							s.Align(s.Center),
							s.Gap(6),
							s.Padding(4, 8),
							s.Radius(6),
							s.Background(bg),
							s.BorderWidth(1),
							s.BorderColor(th.BorderSubtle),
							s.TextColor(textColor),
							s.NoShrink(true),
							s.Hover(s.Background(th.SurfaceHover)),
						)
					})).
					OnClick(func() {
						_ = a.SelectTab(tabID)
					}).
					Children(func() {
						// Fixed-width dirty dot slot prevents title horizontal jitter (invariant #10).
						ui.Box().
							Label("标签脏点 " + string(tabID)).
							Style(s.Of(s.Width(8), s.Height(8), s.NoShrink(true))).
							Draw(func(p *ui.Painter, r ui.Rect) {
								if item.Dirty {
									th := ui.Untrack(a.theme)
									p.Fill(r, th.DirtyDot, r.W/2)
								}
							})

						ui.Text(item.DisplayTitle).
							Style(s.Dynamic(func() s.Attr {
								th := a.theme()
								col := th.TextMuted
								if item.Active {
									col = th.Text
								}
								return s.Of(
									s.FontSize(12),
									s.TextColor(col),
									s.NoWrap(true),
									s.MaxLines(1),
									s.MaxWidth(180),
								)
							}))

						ui.Button("×").
							Label("关闭 " + string(tabID)).
							Tooltip("关闭标签").
							Style(s.Of(s.Padding(1, 5), s.FontSize(11), s.NoShrink(true))).
							OnClick(func() {
								a.CloseTab(tabID)
							})
					})
			})

			ui.Button("+").
				Label("新建标签").
				Tooltip("新建标签 (Cmd+T)").
				Style(s.Of(s.Padding(2, 8), s.FontSize(13), s.NoShrink(true))).
				OnClick(func() {
					a.NewTab()
				})
		})
}
