package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/workspace"
)

// HandleEscape routes an Escape key press through OverlayStack (invariant #9).
// When inputConsumed is true, nothing is closed; otherwise only the top-most
// overlay is dismissed.
func (a *App) HandleEscape(inputConsumed bool) (workspace.OverlayID, bool) {
	closed, handled := a.overlays.HandleEscape(inputConsumed)
	if !handled || inputConsumed {
		return "", handled
	}

	switch closed {
	case workspace.OverlayReplace:
		a.replaceOpenSig.Set(false)
	case workspace.OverlayFind:
		a.findOpenSig.Set(false)
		a.replaceOpenSig.Set(false)
		a.findErrorSig.Set("")
		a.findStatusSig.Set("")
		if pane := a.ActivePane(); pane != nil {
			pane.HighlightMatches(nil, -1)
		}
	case workspace.OverlaySettings:
		a.settingsOpenSig.Set(false)
		a.commitSettingsInputs()
	}
	return closed, true
}

// BuildRootView returns the MyGo UI root view builder function for the main window.
func (a *App) BuildRootView() func() {
	return func() {
		root := ui.Column().
			Label("Inkpoint 根视图").
			Style(s.Dynamic(func() s.Attr {
				th := a.theme()
				return s.Of(
					s.Width(s.Fill),
					s.Height(s.Fill),
					s.Background(th.WindowBg),
					s.TextColor(th.Text),
					s.Overflow(s.Clip),
				)
			}))

		a.attachDropZone(root)

		root.OnKey(func(ev ui.KeyEvent) bool {
			if ev.Key == ui.KeyEscape && ev.Mods == 0 {
				_, handled := a.HandleEscape(false)
				return handled
			}
			if ev.Mods == ui.Cmd {
				switch ev.Key {
				case ui.KeyF:
					a.OpenFind()
					return true
				case ui.KeyComma:
					a.OpenSettings()
					return true
				case ui.KeySlash:
					a.ToggleSourceMode()
					return true
				case ui.KeyBackslash:
					a.ToggleSidebar()
					return true
				case ui.KeyT:
					a.NewTab()
					return true
				case ui.KeyW:
					if id := a.tabs.ActiveID(); id != "" {
						a.CloseTab(id)
					}
					return true
				case ui.KeyS:
					_, _ = a.SaveActive()
					return true
				case ui.KeyZ:
					return a.UndoActive()
				}
			}
			if ev.Mods == (ui.Cmd|ui.Alt) && ev.Key == ui.KeyF {
				a.OpenReplace()
				return true
			}
			if ev.Mods == (ui.Cmd | ui.Shift) {
				switch ev.Key {
				case ui.KeyZ:
					return a.RedoActive()
				case ui.KeyS:
					_, _ = a.SaveActiveAs()
					return true
				}
			}
			return false
		})

		root.Children(func() {
			ui.Shortcut(0, ui.KeyEscape, func() {
				a.HandleEscape(false)
			})
			ui.Shortcut(ui.Cmd, ui.KeyF, func() { a.OpenFind() })
			ui.Shortcut(ui.Cmd|ui.Alt, ui.KeyF, func() { a.OpenReplace() })
			ui.Shortcut(ui.Cmd, ui.KeyComma, func() { a.OpenSettings() })
			ui.Shortcut(ui.Cmd, ui.KeySlash, func() { a.ToggleSourceMode() })
			ui.Shortcut(ui.Cmd, ui.KeyBackslash, func() { a.ToggleSidebar() })

			a.renderTopBar()
			a.renderDropBanner()
			a.renderStatusBanner()
			a.renderConflictBanner()

			// Main workspace split: sidebar + editor column.
			ui.Row().
				Style(s.Of(s.Grow(1), s.Width(s.Fill), s.MinHeight(0), s.Align(s.Stretch))).
				Children(func() {
					a.renderSidebar()

					ui.Column().
						Style(s.Dynamic(func() s.Attr {
							th := a.theme()
							return s.Of(
								s.Grow(1),
								s.Shrink(1),
								s.MinWidth(0),
								s.Height(s.Fill),
								s.Background(th.WindowBg),
							)
						})).
						Children(func() {
							a.renderTabBar()
							a.renderFindBar()
							a.renderEditorHost()
						})
				})

			a.renderSettingsOverlay()
		})
	}
}

func (a *App) renderEditorHost() {
	ui.Column().
		Label("编辑区").
		Style(s.Of(s.Grow(1), s.Width(s.Fill), s.MinHeight(0))).
		Children(func() {
			ui.DynamicOn(a.activeTabSig.Get, func(activeID workspace.TabID) {
				if activeID == "" {
					a.renderEmptyWorkspace()
					return
				}
				pane := a.Pane(activeID)
				if pane == nil {
					a.renderEmptyWorkspace()
					return
				}
				pane.Render()
			})
		})
}

func (a *App) renderEmptyWorkspace() {
	ui.Column().
		Style(s.Of(s.Grow(1), s.Width(s.Fill), s.Align(s.Center), s.Justify(s.Center), s.Gap(12))).
		Children(func() {
			ui.Text("没有打开的文档").
				Style(s.Dynamic(func() s.Attr {
					return s.Of(s.FontSize(15), s.FontWeight(s.Medium), s.TextColor(a.theme().TextMuted))
				}))
			ui.Row().Style(s.Of(s.Gap(8))).Children(func() {
				ui.PrimaryButton("新建文档").OnClick(func() { a.NewTab() })
				ui.Button("打开文件").OnClick(func() { _ = a.OpenFileWithDialog() })
			})
		})
}

func (a *App) renderStatusBanner() {
	ui.Show(func() bool { return a.bannerSig.Get().Visible }, func() {
		ui.Row().
			Label("提示横幅").
			Style(s.Dynamic(func() s.Attr {
				th := a.theme()
				b := a.bannerSig.Get()
				bg := th.SurfaceBg
				border := th.Border
				if b.Kind == "error" {
					bg = th.DangerBg
					border = th.Danger
				} else if b.Kind == "warning" {
					bg = th.WarningBg
					border = th.Warning
				}
				return s.Of(
					s.Width(s.Fill),
					s.Padding(8, 12),
					s.Align(s.Center),
					s.Justify(s.SpaceBetween),
					s.Gap(10),
					s.Background(bg),
					s.BorderWidth(0, 0, 1, 0),
					s.BorderColor(border),
					s.NoShrink(true),
				)
			})).
			Children(func() {
				ui.Text(func() string { return a.bannerSig.Get().Text }).
					Style(s.Dynamic(func() s.Attr {
						th := a.theme()
						b := a.bannerSig.Get()
						col := th.Text
						if b.Kind == "error" {
							col = th.Danger
						} else if b.Kind == "warning" {
							col = th.Warning
						}
						return s.Of(s.FontSize(12), s.TextColor(col), s.Grow(1), s.Shrink(1), s.MinWidth(0))
					}))
				ui.Button("关闭提示").
					Style(s.Of(s.Padding(2, 8), s.FontSize(11), s.NoShrink(true))).
					OnClick(func() { a.ClearBanner() })
			})
	})
}

func (a *App) renderConflictBanner() {
	ui.Show(func() bool { return a.conflictSig.Get().Active }, func() {
		ui.Row().
			Label("外部变更冲突横幅").
			Style(s.Dynamic(func() s.Attr {
				th := a.theme()
				return s.Of(
					s.Width(s.Fill),
					s.Padding(8, 14),
					s.Align(s.Center),
					s.Justify(s.SpaceBetween),
					s.Gap(10),
					s.Background(th.WarningBg),
					s.BorderWidth(0, 0, 1, 0),
					s.BorderColor(th.Warning),
					s.NoShrink(true),
				)
			})).
			Children(func() {
				ui.Text(func() string { return a.conflictSig.Get().Message }).
					Style(s.Dynamic(func() s.Attr {
						return s.Of(s.FontSize(12), s.FontWeight(s.Medium), s.TextColor(a.theme().Warning), s.Grow(1), s.Shrink(1), s.MinWidth(0))
					}))
				ui.Row().Style(s.Of(s.Gap(6), s.NoShrink(true))).Children(func() {
					ui.Button("重新加载").
						Style(s.Of(s.Padding(4, 10), s.FontSize(12))).
						OnClick(func() {
							if id := a.conflictSig.Peek().TabID; id != "" {
								_ = a.ReloadTab(id)
							}
						})
					ui.Button("覆盖磁盘").
						Style(s.Of(s.Padding(4, 10), s.FontSize(12))).
						OnClick(func() {
							if id := a.conflictSig.Peek().TabID; id != "" {
								_ = a.OverwriteDisk(id)
							}
						})
					ui.Button("另存为").
						Style(s.Of(s.Padding(4, 10), s.FontSize(12))).
						OnClick(func() {
							if id := a.conflictSig.Peek().TabID; id != "" {
								_, _ = a.SaveTabAs(id)
							}
						})
				})
			})
	})
}

// StartBackground loops auto-save and external-change polling until StopBackground.
//
// The tickers live on their own goroutines, but everything they touch does not:
// auto-save flushes IME composition and serializes the doc.Session, polling reloads
// tabs and writes ui.Signals, the window title and menu item state. Those are all
// single-threaded main-loop state (reactive graph, parser caches, AppKit), so every
// tick is handed to the main thread instead of running where the timer fired.
func (a *App) StartBackground() {
	onMainThread := func(fn func()) {
		if mygo.App.IsReady() {
			mygo.RunOnMain(fn)
			return
		}
		// Headless (tests, startup) there is no main loop to hand work to.
		fn()
	}
	if a.cfg.AutoSaveInterval > 0 {
		go func() {
			ticker := time.NewTicker(a.cfg.AutoSaveInterval)
			defer ticker.Stop()
			for {
				select {
				case <-a.stopBgCh:
					return
				case now := <-ticker.C:
					onMainThread(func() { a.RunAutoSaveTick(now) })
				}
			}
		}()
	}
	if a.cfg.ExternalPollInterval > 0 {
		go func() {
			ticker := time.NewTicker(a.cfg.ExternalPollInterval)
			defer ticker.Stop()
			for {
				select {
				case <-a.stopBgCh:
					return
				case <-ticker.C:
					onMainThread(a.CheckExternalChanges)
				}
			}
		}()
	}
}

// StopBackground stops the background auto-save and polling goroutines and the
// local MCP server, so closing the window leaves no goroutine and no bound port
// behind.
func (a *App) StopBackground() {
	a.stopBgOnce.Do(func() {
		close(a.stopBgCh)
	})
	a.StopMCP()
}

// backgroundStopped reports whether StopBackground already ran, so late
// settings changes cannot restart the MCP server of a closing window.
func (a *App) backgroundStopped() bool {
	select {
	case <-a.stopBgCh:
		return true
	default:
		return false
	}
}

// Run boots the native MyGo application loop, wires single-instance and
// OnOpenFile FIFO queuing, builds the main window, and persists hot-exit state
// on close/quit.
func Run(cfg Config) error {
	app, err := NewApp(cfg)
	if err != nil {
		return err
	}

	mygo.App.SetName("Inkpoint")
	mygo.App.SetVersion(app.cfg.AppVersion)
	app.applyMyGoTheme(app.Settings().Theme)

	if !app.cfg.DisableSingleInstance && !mygo.App.RequestSingleInstanceLock() {
		return nil
	}

	if nh, ok := app.cfg.Host.(*NativePlatformHost); ok && nh.ParentWindow == nil {
		nh.ParentWindow = func() *mygo.Window {
			app.mu.Lock()
			defer app.mu.Unlock()
			return app.win
		}
	}

	mygo.App.OnOpenFile(func(path string) {
		app.EnqueueOpenFiles(path)
	})
	mygo.App.OnSecondInstance(func(args []string, _ string) {
		for _, arg := range args {
			if strings.TrimSpace(arg) != "" && !strings.HasPrefix(arg, "-") {
				app.EnqueueOpenFiles(arg)
			}
		}
		app.mu.Lock()
		w := app.win
		app.mu.Unlock()
		if w != nil {
			w.Focus()
		}
	})

	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		_ = app.SaveSessionSnapshot()
		if e.SessionEnding {
			app.StopBackground()
			return
		}
		app.StopBackground()
	})

	mygo.App.WhenReady(func() {
		app.ApplyNativeMenu()

		win := mygo.NewWindow(mygo.WindowOptions{
			Title:          "Inkpoint",
			Width:          1180,
			Height:         760,
			MinWidth:       640,
			MinHeight:      420,
			TitleBarStyle:  mygo.TitleBarHiddenInset,
			TitleBarHeight: 40,
			StateKey:       "inkpoint.main",
			Content:        ui.View(app.BuildRootView()),
		})
		app.mu.Lock()
		app.win = win
		app.mu.Unlock()
		app.invalidateWindowChromeCache()

		win.OnClose(func(e *mygo.CloseEvent) {
			_ = app.SaveSessionSnapshot()
		})
		win.OnClosed(func() {
			app.StopBackground()
		})
		win.OnFocus(func() {
			app.CheckExternalChanges()
		})

		if err := app.Startup(); err != nil {
			app.showBanner("error", fmt.Sprintf("启动初始化提示：%v", err))
		}
		app.StartBackground()
	})

	return mygo.App.Run()
}
