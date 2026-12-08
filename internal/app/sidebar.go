package app

import (
	"fmt"

	"github.com/egoist/mygo/plugins/glass"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/settings"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

// renderSidebar draws the left sidebar in the material the liquid-glass
// setting asks for.
//
// The two materials are two different elements, switched by ui.Show, and not
// one element whose MaterialFunc returns nil again: MyGo's Element.NativeGlass
// leaves a hole in the frame (x.draw) and removes the NSGlassEffectView only
// when the node goes (x.gone), while MaterialFunc(nil) clears just x.material.
// So an element that stops asking for glass kept its hole, and the sidebar
// only fell back to a solid fill after a restart. Tearing the element down on
// the switch removes the glass view in the same frame, both ways.
func (a *App) renderSidebar() {
	ui.Show(a.sidebarOpenSig, func() {
		ui.Show(a.liquidGlassSig, func() {
			ui.Column().
				Label("左侧栏").
				Style(a.sidebarStyle(false)).
				Material(glass.Glass{Native: true}).
				Children(a.renderSidebarContents)
		}, func() {
			ui.Column().
				Label("左侧栏").
				Style(a.sidebarStyle(true)).
				Children(a.renderSidebarContents)
		})
	})
}

// sidebarStyle is the sidebar column's style: the same box either way, filled
// with the solid fallback when solid is set and left clear for the system's
// glass when it is not.
func (a *App) sidebarStyle(solid bool) s.Attr {
	return s.Dynamic(func() s.Attr {
		th := a.theme()
		width := float32(a.settingsSig.Get().SidebarWidth)
		if width <= 0 {
			width = th.SidebarWidth
		}
		base := s.Of(
			s.Width(width),
			s.Height(s.Fill),
			s.BorderWidth(0, 1, 0, 0),
			s.BorderColor(th.Border),
			s.Padding(10, 8, 10, 8),
			s.Gap(8),
			s.NoShrink(true),
		)
		if solid {
			return s.Of(base, s.Background(th.SidebarBg))
		}
		return base
	})
}

// renderSidebarContents draws what the sidebar shows, whatever its material.
func (a *App) renderSidebarContents() {
	// Centered sidebar header (#337).
	ui.Row().
		Style(s.Of(s.Width(s.Fill), s.Justify(s.Center), s.Align(s.Center), s.Padding(2, 4), s.NoShrink(true))).
		Children(func() {
			ui.Text(func() string {
				if a.sidebarModeSig.Get() == settings.SidebarOutline {
					return "大纲"
				}
				return "文件树"
			}).
				Label("侧栏标题").
				Style(s.Dynamic(func() s.Attr {
					th := a.theme()
					return s.Of(s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(th.Text))
				}))
		})

	ui.Divider()

	ui.Show(func() bool { return a.sidebarModeSig.Get() == settings.SidebarFiles },
		func() { a.renderFileTreeSidebar() },
		func() { a.renderOutlineSidebar() },
	)
}

func (a *App) renderFileTreeSidebar() {
	ui.Row().
		Style(s.Of(s.Width(s.Fill), s.Gap(6), s.Align(s.Center), s.NoShrink(true))).
		Children(func() {
			ui.Button("打开目录").
				Style(s.Of(s.Padding(3, 8), s.FontSize(11))).
				OnClick(func() {
					_ = a.OpenFolderWithDialog()
				})
			ui.Button("刷新").
				Style(s.Of(s.Padding(3, 8), s.FontSize(11))).
				OnClick(func() {
					_ = a.RefreshTree()
				})
		})

	ui.ScrollView().
		Style(s.Of(s.Grow(1), s.Width(s.Fill))).
		Children(func() {
			ui.Column().
				Style(s.Of(s.Width(s.Fill), s.Gap(2))).
				Children(func() {
					ui.Show(func() bool { return len(a.treeRowsSig.Get()) == 0 },
						func() {
							ui.Text("尚未打开工作区目录").
								Style(s.Dynamic(func() s.Attr {
									return s.Of(s.FontSize(12), s.TextColor(a.theme().TextMuted), s.Padding(8, 4))
								}))
						},
						func() {
							ui.For(a.treeRowsSig, func(r workspace.FlatTreeRow) string {
								if r.Node == nil {
									return ""
								}
								return r.Node.Path
							}, func(row workspace.FlatTreeRow) {
								a.renderTreeRow(row)
							})
						},
					)
				})
		})
}

func (a *App) renderTreeRow(row workspace.FlatTreeRow) {
	if row.Node == nil {
		return
	}
	node := row.Node
	ui.Row().
		Label("树节点 " + node.Name).
		Style(s.Dynamic(func() s.Attr {
			th := a.theme()
			return s.Of(
				s.Width(s.Fill),
				s.Height(24),
				s.Align(s.Center),
				s.Radius(5),
				s.Padding(0, 6, 0, 2),
				s.Hover(s.Background(th.SurfaceHover)),
			)
		})).
		OnClick(func() {
			if node.IsDir {
				a.ToggleTreeDir(node.Path)
			} else {
				_, _ = a.OpenFile(node.Path)
			}
		}).
		Children(func() {
			// Vertical indent guides (#339) driven by row.Guides.
			for i, drawGuide := range row.Guides {
				showLine := drawGuide
				guideLabel := fmt.Sprintf("缩进线 %s %d", node.Name, i)
				ui.Box().
					Label(guideLabel).
					Style(s.Of(s.Width(14), s.Height(s.Fill), s.NoShrink(true))).
					Draw(func(p *ui.Painter, r ui.Rect) {
						if showLine {
							th := ui.Untrack(a.theme)
							lineRect := ui.Rect{X: r.X + r.W/2, Y: r.Y, W: 1, H: r.H}
							p.Fill(lineRect, th.GuideLine, 0)
						}
					})
			}

			// Aligned icon column (#339).
			iconGlyph := "·"
			if node.IsDir {
				if a.isDirExpanded(node.Path, node.Expanded) {
					iconGlyph = "▾"
				} else {
					iconGlyph = "▸"
				}
			} else if node.IsMarkdown {
				iconGlyph = "M"
			}
			ui.Row().
				Style(s.Of(s.Width(16), s.Height(16), s.Align(s.Center), s.Justify(s.Center), s.NoShrink(true))).
				Children(func() {
					ui.Text(iconGlyph).Style(s.Dynamic(func() s.Attr {
						return s.Of(s.FontSize(11), s.TextColor(a.theme().TextMuted))
					}))
				})

			ui.Text(node.Name).
				Style(s.Dynamic(func() s.Attr {
					th := a.theme()
					weight := s.Regular
					if node.IsDir {
						weight = s.Medium
					}
					return s.Of(
						s.FontSize(12),
						s.FontWeight(weight),
						s.TextColor(th.Text),
						s.NoWrap(true),
						s.MaxLines(1),
						s.Grow(1),
						s.Shrink(1),
						s.MinWidth(0),
					)
				}))
		})
}

func (a *App) isDirExpanded(path string, nodeExpanded bool) bool {
	if nodeExpanded {
		return true
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.expandedDirs[path]
}

func (a *App) renderOutlineSidebar() {
	ui.ScrollView().
		Style(s.Of(s.Grow(1), s.Width(s.Fill))).
		Children(func() {
			ui.Column().
				Style(s.Of(s.Width(s.Fill), s.Gap(2))).
				Children(func() {
					ui.Show(func() bool { return len(a.outlineSig.Get()) == 0 },
						func() {
							ui.Text("当前文档暂无标题").
								Style(s.Dynamic(func() s.Attr {
									return s.Of(s.FontSize(12), s.TextColor(a.theme().TextMuted), s.Padding(8, 4))
								}))
						},
						func() {
							ui.For(a.outlineSig, func(h syntax.HeadingItem) int { return h.BlockIdx }, func(item syntax.HeadingItem) {
								title := item.Text
								if title == "" {
									title = "无标题"
								}
								indent := float32(max(0, int(item.Level)-1) * 12)
								ui.Row().
									Label("大纲项 " + title).
									Style(s.Dynamic(func() s.Attr {
										th := a.theme()
										return s.Of(
											s.Width(s.Fill),
											s.Padding(4, 6, 4, 6+indent),
											s.Radius(5),
											s.Align(s.Center),
											s.Hover(s.Background(th.SurfaceHover)),
										)
									})).
									OnClick(func() {
										if pane := a.ActivePane(); pane != nil {
											pane.JumpToOffset(item.SrcStart)
											pane.Focus()
										}
									}).
									Children(func() {
										ui.Text(title).
											Style(s.Dynamic(func() s.Attr {
												th := a.theme()
												weight := s.Regular
												if item.Level <= 2 {
													weight = s.Medium
												}
												return s.Of(
													s.FontSize(12),
													s.FontWeight(weight),
													s.TextColor(th.Text),
													s.NoWrap(true),
													s.MaxLines(1),
												)
											}))
									})
							})
						},
					)
				})
		})
}
