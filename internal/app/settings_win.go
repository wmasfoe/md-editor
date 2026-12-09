package app

import (
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/settings"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

// OpenSettings opens the settings overlay and pushes OverlaySettings onto OverlayStack.
func (a *App) OpenSettings() {
	a.syncSettingsInputSignals()
	// Every open shows the body from its top: the panel is built again, but a
	// ScrollState scrolled before it closed would bring its offset back and
	// cut the first group's heading ("外观与排版") at the clip edge.
	a.settingsScroll.ScrollTo(0, 0)
	a.overlays.Push(workspace.OverlaySettings)
	a.settingsOpenSig.Set(true)
}

// CloseSettings closes the settings overlay.
func (a *App) CloseSettings() {
	a.overlays.Remove(workspace.OverlaySettings)
	a.settingsOpenSig.Set(false)
	a.commitSettingsInputs()
}

func (a *App) syncSettingsInputSignals() {
	st := a.Settings()
	a.fontSizeInputSig.Set(fmt.Sprintf("%d", st.FontSize))
	a.localEndpointSig.Set(st.AI.LocalEndpoint)
	a.localModelIDSig.Set(st.AI.LocalModelID)
	a.mcpBindAddrSig.Set(st.AI.MCP.BindAddr)
	a.cloudEnabledSig.Set(st.AI.CloudEnabled)
	a.styleOptInSig.Set(st.AI.StyleProfileOptIn)
	a.mcpEnabledSig.Set(st.AI.MCP.Enabled)
	a.mcpAllowExpSig.Set(st.AI.MCP.AllowExport)
	a.autoSaveSig.Set(st.AutoSave)
	a.liquidGlassSig.Set(st.LiquidGlassEnabled)
}

func (a *App) commitSettingsInputs() {
	endpoint := strings.TrimSpace(a.localEndpointSig.Peek())
	modelID := strings.TrimSpace(a.localModelIDSig.Peek())
	bindAddr := strings.TrimSpace(a.mcpBindAddrSig.Peek())
	a.UpdateSettings(func(st *settings.Settings) {
		st.AI.LocalEndpoint = endpoint
		st.AI.LocalModelID = modelID
		if bindAddr != "" {
			st.AI.MCP.BindAddr = bindAddr
		}
	})
}

// UpdateSettings mutates settings atomically, normalizes, persists to disk,
// updates reactive signals, and broadcasts typography/theme changes to all open
// EditorPanes (both WYSIWYG and Source mode). It then reconciles the local MCP
// server with the new configuration.
func (a *App) UpdateSettings(mutate func(*settings.Settings)) {
	a.mutateSettings(mutate)
	a.syncMCPServer()
}

// mutateSettings is UpdateSettings without the MCP reconciliation. It exists so
// syncMCPServer can persist a freshly generated token without recursing back
// into itself.
func (a *App) mutateSettings(mutate func(*settings.Settings)) {
	a.mu.Lock()
	next := a.settings
	mutate(&next)
	next.Normalize()
	a.settings = next
	panes := make([]EditorPane, 0, len(a.entries))
	for _, e := range a.entries {
		panes = append(panes, e.pane)
	}
	a.mu.Unlock()

	if a.settingsSt != nil && strings.TrimSpace(a.settingsSt.Path()) != "" {
		_ = a.settingsSt.Save(next)
	}

	dark := resolveDark(next.Theme, a.cfg.Host)
	a.applyMyGoTheme(next.Theme)

	a.settingsSig.Set(next)
	a.darkSig.Set(dark)
	a.sidebarOpenSig.Set(next.SidebarOpen)
	a.sidebarModeSig.Set(next.SidebarMode)
	a.liquidGlassSig.Set(next.LiquidGlassEnabled)
	a.autoSaveSig.Set(next.AutoSave)
	a.cloudEnabledSig.Set(next.AI.CloudEnabled)
	a.styleOptInSig.Set(next.AI.StyleProfileOptIn)
	a.mcpEnabledSig.Set(next.AI.MCP.Enabled)
	a.mcpAllowExpSig.Set(next.AI.MCP.AllowExport)
	a.fontSizeInputSig.Set(fmt.Sprintf("%d", next.FontSize))

	for _, pane := range panes {
		pane.SetFontSize(next.FontSize)
		pane.SetLineHeight(next.LineHeight)
		pane.SetMaxWidth(next.EditorMaxWidth)
		pane.SetDark(dark)
	}
}

func (a *App) applyMyGoTheme(themePref string) {
	if !mygo.App.IsReady() {
		return
	}
	switch themePref {
	case settings.ThemeDark:
		mygo.Theme.SetSource(mygo.ThemeDark)
	case settings.ThemeLight:
		mygo.Theme.SetSource(mygo.ThemeLight)
	default:
		mygo.Theme.SetSource(mygo.ThemeSystem)
	}
}

// StepFontSize adjusts the shared editor font size by delta pixels (1 px per
// stepper click), clamps to [MinFontSize, MaxFontSize], persists, and
// broadcasts to all open WYSIWYG & Source mode panes.
func (a *App) StepFontSize(delta int) int {
	a.UpdateSettings(func(st *settings.Settings) {
		st.StepFontSize(delta)
	})
	return a.Settings().FontSize
}

// SetFontSize sets the shared editor font size to px (clamped), persists, and
// broadcasts to all open panes.
func (a *App) SetFontSize(px int) int {
	a.UpdateSettings(func(st *settings.Settings) {
		st.FontSize = px
	})
	return a.Settings().FontSize
}

// SetLiquidGlassEnabled enables or disables the native Liquid Glass sidebar
// and persists the choice.
func (a *App) SetLiquidGlassEnabled(enabled bool) {
	a.UpdateSettings(func(st *settings.Settings) {
		st.LiquidGlassEnabled = enabled
	})
}

func (a *App) renderSettingsOverlay() {
	ui.Show(a.settingsOpenSig, func() {
		// Sync switch signals back to Settings when toggled via UI clicks.
		ui.Watch(a.liquidGlassSig.Get, func(v, _ bool) {
			if a.Settings().LiquidGlassEnabled != v {
				a.UpdateSettings(func(st *settings.Settings) { st.LiquidGlassEnabled = v })
			}
		})
		ui.Watch(a.autoSaveSig.Get, func(v, _ bool) {
			if a.Settings().AutoSave != v {
				a.UpdateSettings(func(st *settings.Settings) { st.AutoSave = v })
			}
		})
		ui.Watch(a.cloudEnabledSig.Get, func(v, _ bool) {
			if a.Settings().AI.CloudEnabled != v {
				a.UpdateSettings(func(st *settings.Settings) { st.AI.CloudEnabled = v })
			}
		})
		ui.Watch(a.styleOptInSig.Get, func(v, _ bool) {
			if a.Settings().AI.StyleProfileOptIn != v {
				a.UpdateSettings(func(st *settings.Settings) { st.AI.StyleProfileOptIn = v })
			}
		})
		ui.Watch(a.mcpEnabledSig.Get, func(v, _ bool) {
			if a.Settings().AI.MCP.Enabled != v {
				a.UpdateSettings(func(st *settings.Settings) { st.AI.MCP.Enabled = v })
			}
		})
		ui.Watch(a.mcpAllowExpSig.Get, func(v, _ bool) {
			if a.Settings().AI.MCP.AllowExport != v {
				a.UpdateSettings(func(st *settings.Settings) { st.AI.MCP.AllowExport = v })
			}
		})

		ui.Overlay(func() {
			// Backdrop.
			ui.Box().
				Label("偏好遮罩").
				Style(s.Of(
					s.Position(s.Absolute),
					s.Top(0), s.Right(0), s.Bottom(0), s.Left(0),
					s.Align(s.Center),
					s.Justify(s.Center),
					s.Padding(24),
					s.Background(s.RGBA(0, 0, 0, 0.35)),
				)).
				OnClick(func() {
					a.CloseSettings()
				}).
				Children(func() {
					// Centered settings card.
					ui.Column().
						Label("偏好面板").
						Role(ui.RoleDialog).
						Style(s.Dynamic(func() s.Attr {
							th := a.theme()
							return s.Of(
								s.Width(540),
								s.MaxWidth(620),
								s.MaxHeight(620),
								s.Radius(12),
								s.Background(th.OverlayBg),
								s.BorderWidth(1),
								s.BorderColor(th.Border),
								s.Shadow(s.BoxShadow{Y: 12, Blur: 36, Color: s.RGBA(0, 0, 0, 0.25)}),
								s.Overflow(s.Clip),
							)
						})).
						OnClick(func() {
							// Swallow clicks inside the panel so backdrop does not dismiss.
						}).
						Children(func() {
							// Single top title "设置" (#326, #328, #331).
							ui.Row().
								Style(s.Dynamic(func() s.Attr {
									th := a.theme()
									return s.Of(
										s.Width(s.Fill),
										s.Padding(14, 20),
										s.Align(s.Center),
										s.Justify(s.SpaceBetween),
										s.BorderWidth(0, 0, 1, 0),
										s.BorderColor(th.BorderSubtle),
										s.NoShrink(true),
									)
								})).
								Children(func() {
									ui.Text("设置").
										Style(s.Dynamic(func() s.Attr {
											return s.Of(s.FontSize(18), s.FontWeight(s.Semibold), s.TextColor(a.theme().Text))
										}))
									ui.Button("完成").
										Style(s.Of(s.Padding(4, 12), s.FontSize(12))).
										OnClick(func() { a.CloseSettings() })
								})

							// Scrollable body with 24px group spacing, 16px/600 headings, 13px/500 labels.
							ui.ScrollView().
								TrackScroll(a.settingsScroll).
								Style(s.Of(
									s.Grow(1), s.Shrink(1), s.MinHeight(0), s.Width(s.Fill),
								)).
								Children(func() {
									ui.Column().
										Style(s.Of(s.Width(s.Fill), s.Padding(20), s.Gap(24))).
										Children(func() {
											a.renderAppearanceSettingsGroup()
											a.renderEditorSettingsGroup()
											a.renderAISettingsGroup()
										})
								})
						})
				})
		})
	})
}

func (a *App) renderAppearanceSettingsGroup() {
	a.renderSettingsGroup("外观与排版", func() {
		// Theme selector.
		a.renderFieldRow("主题", func() {
			ui.Row().Style(s.Of(s.Gap(6))).Children(func() {
				for _, opt := range []struct {
					val   string
					label string
				}{
					{settings.ThemeSystem, "跟随系统"},
					{settings.ThemeLight, "浅色"},
					{settings.ThemeDark, "深色"},
				} {
					v := opt.val
					lbl := opt.label
					ui.Button(lbl).
						Style(s.Dynamic(func() s.Attr {
							th := a.theme()
							base := s.Of(s.Padding(4, 10), s.FontSize(12))
							if a.settingsSig.Get().Theme == v {
								return s.Of(base, s.Background(th.Accent), s.TextColor(th.AccentText), s.BorderColor(th.Accent))
							}
							return base
						})).
						OnClick(func() {
							a.UpdateSettings(func(st *settings.Settings) { st.Theme = v })
						})
				}
			})
		})

		// Liquid Glass switch.
		a.renderFieldRow("液态玻璃侧栏", func() {
			ui.Switch(a.liquidGlassSig, "").Label("液态玻璃侧栏开关")
		})

		// Shared FontSize stepper (- / + by 1 px for both WYSIWYG and Source mode).
		a.renderFieldRow("编辑器字号", func() {
			ui.Row().Style(s.Of(s.Align(s.Center), s.Gap(6))).Children(func() {
				ui.Button("−").
					Label("减小字号").
					Style(s.Of(s.Padding(4, 10), s.FontSize(13))).
					OnClick(func() {
						a.StepFontSize(-1)
					})

				ui.TextInput(a.fontSizeInputSig).
					OnSubmit(func() {
						if v, err := strconv.Atoi(strings.TrimSpace(a.fontSizeInputSig.Peek())); err == nil {
							a.SetFontSize(v)
						} else {
							a.fontSizeInputSig.Set(fmt.Sprintf("%d", a.Settings().FontSize))
						}
					}).
					Label("字号输入框").
					Style(s.Of(s.Width(54), s.TextAlign(s.Center)))

				ui.Button("+").
					Label("增大字号").
					Style(s.Of(s.Padding(4, 10), s.FontSize(13))).
					OnClick(func() {
						a.StepFontSize(1)
					})

				ui.Text("px").
					Style(s.Dynamic(func() s.Attr {
						return s.Of(s.FontSize(12), s.TextColor(a.theme().TextMuted))
					}))
			})
		})

		// Line height stepper.
		a.renderFieldRow("行高", func() {
			ui.Row().Style(s.Of(s.Align(s.Center), s.Gap(6))).Children(func() {
				ui.Button("−").
					Label("减小行高").
					Style(s.Of(s.Padding(4, 9), s.FontSize(12))).
					OnClick(func() {
						a.UpdateSettings(func(st *settings.Settings) {
							st.LineHeight = math.Round((st.LineHeight-0.1)*100) / 100
						})
					})
				ui.Text(func() string {
					return fmt.Sprintf("%.2f", a.settingsSig.Get().LineHeight)
				}).Style(s.Dynamic(func() s.Attr {
					return s.Of(s.FontSize(12), s.TextColor(a.theme().Text), s.MinWidth(40), s.TextAlign(s.Center))
				}))
				ui.Button("+").
					Label("增大行高").
					Style(s.Of(s.Padding(4, 9), s.FontSize(12))).
					OnClick(func() {
						a.UpdateSettings(func(st *settings.Settings) {
							st.LineHeight = math.Round((st.LineHeight+0.1)*100) / 100
						})
					})
			})
		})

		// Max width stepper.
		a.renderFieldRow("正文最大宽度", func() {
			ui.Row().Style(s.Of(s.Align(s.Center), s.Gap(6))).Children(func() {
				ui.Button("−").
					Label("减小最大宽度").
					Style(s.Of(s.Padding(4, 9), s.FontSize(12))).
					OnClick(func() {
						a.UpdateSettings(func(st *settings.Settings) {
							st.EditorMaxWidth -= 40
						})
					})
				ui.Text(func() string {
					return fmt.Sprintf("%d px", a.settingsSig.Get().EditorMaxWidth)
				}).Style(s.Dynamic(func() s.Attr {
					return s.Of(s.FontSize(12), s.TextColor(a.theme().Text), s.MinWidth(58), s.TextAlign(s.Center))
				}))
				ui.Button("+").
					Label("增大最大宽度").
					Style(s.Of(s.Padding(4, 9), s.FontSize(12))).
					OnClick(func() {
						a.UpdateSettings(func(st *settings.Settings) {
							st.EditorMaxWidth += 40
						})
					})
			})
		})
	})
}

func (a *App) renderEditorSettingsGroup() {
	a.renderSettingsGroup("编辑与保存", func() {
		a.renderFieldRow("自动保存", func() {
			ui.Switch(a.autoSaveSig, "").Label("自动保存开关")
		})
		a.renderFieldRow("自动保存延迟", func() {
			ui.Row().Style(s.Of(s.Align(s.Center), s.Gap(6))).Children(func() {
				ui.Button("−").
					Label("缩短自动保存延迟").
					Style(s.Of(s.Padding(4, 9), s.FontSize(12))).
					OnClick(func() {
						a.UpdateSettings(func(st *settings.Settings) {
							st.AutoSaveDelayMs -= 300
						})
					})
				ui.Text(func() string {
					return fmt.Sprintf("%d ms", a.settingsSig.Get().AutoSaveDelayMs)
				}).Style(s.Dynamic(func() s.Attr {
					return s.Of(s.FontSize(12), s.TextColor(a.theme().Text), s.MinWidth(60), s.TextAlign(s.Center))
				}))
				ui.Button("+").
					Label("延长自动保存延迟").
					Style(s.Of(s.Padding(4, 9), s.FontSize(12))).
					OnClick(func() {
						a.UpdateSettings(func(st *settings.Settings) {
							st.AutoSaveDelayMs += 300
						})
					})
			})
		})
	})
}

func (a *App) renderAISettingsGroup() {
	a.renderSettingsGroup("AI", func() {
		ui.Text("本版本本地推理端点仍为预留项；MCP 本地连接已实装，主菜单不暴露未就绪 AI 入口。").
			Style(s.Dynamic(func() s.Attr {
				return s.Of(s.FontSize(12), s.TextColor(a.theme().TextMuted))
			}))

		a.renderFieldRow("本地推理端点", func() {
			ui.TextInput(a.localEndpointSig).
				Placeholder("http://127.0.0.1:8080").
				OnSubmit(func() { a.commitSettingsInputs() }).
				Style(s.Of(s.Width(220)))
		})

		a.renderFieldRow("本地模型 ID", func() {
			ui.TextInput(a.localModelIDSig).
				Placeholder("qwen3-0.6b").
				OnSubmit(func() { a.commitSettingsInputs() }).
				Style(s.Of(s.Width(220)))
		})

		a.renderFieldRow("允许云端模型", func() {
			ui.Switch(a.cloudEnabledSig, "").Label("允许云端模型开关")
		})

		a.renderFieldRow("写作风格画像 (Opt-in)", func() {
			ui.Switch(a.styleOptInSig, "").Label("写作风格画像开关")
		})

		ui.Divider()

		ui.Column().Style(s.Of(s.Width(s.Fill), s.Gap(8))).Children(func() {
			ui.Text("MCP 本地连接").
				Style(s.Dynamic(func() s.Attr {
					return s.Of(s.FontSize(14), s.FontWeight(s.Semibold), s.TextColor(a.theme().Text))
				}))
			ui.Text("开启本地回环 MCP 服务后，外部客户端可通过 MCP 调用 Inkpoint 自身纯 Go 渲染器导出 HTML/PDF 与渲染图表。").
				Style(s.Dynamic(func() s.Attr {
					return s.Of(s.FontSize(12), s.TextColor(a.theme().TextMuted))
				}))

			a.renderFieldRow("启用本地 MCP 服务", func() {
				ui.Switch(a.mcpEnabledSig, "").Label("启用本地 MCP 服务开关")
			})
			a.renderFieldRow("MCP 监听地址", func() {
				ui.TextInput(a.mcpBindAddrSig).
					Placeholder("127.0.0.1:0").
					OnSubmit(func() { a.commitSettingsInputs() }).
					Style(s.Of(s.Width(220)))
			})
			a.renderFieldRow("允许 MCP 导出文档", func() {
				ui.Switch(a.mcpAllowExpSig, "").Label("允许 MCP 导出文档开关")
			})

			// Live service state: 状态 + the real loopback endpoint, so a client
			// can be pointed at it without guessing the port.
			a.renderFieldRow("服务状态", func() {
				ui.Text(func() string {
					status := a.mcpStatusSig.Get()
					if endpoint := a.mcpEndpointSig.Get(); endpoint != "" {
						return status + " · " + endpoint
					}
					return status
				}).Style(s.Dynamic(func() s.Attr {
					return s.Of(s.FontSize(12), s.TextColor(a.theme().TextMuted))
				}))
			})

			a.renderFieldRow("客户端连接", func() {
				ui.Row().Style(s.Of(s.Gap(6))).Children(func() {
					ui.Button("复制配置 JSON").
						Style(s.Of(s.Padding(4, 10), s.FontSize(12))).
						OnClick(func() {
							_, _ = a.CopyMCPClientConfig()
						})
					ui.Button("重置令牌").
						Style(s.Of(s.Padding(4, 10), s.FontSize(12))).
						OnClick(func() {
							a.ResetMCPToken()
						})
				})
			})
		})
	})
}

func (a *App) renderSettingsGroup(title string, body func()) {
	ui.Column().
		Style(s.Of(s.Width(s.Fill), s.Gap(12))).
		Children(func() {
			ui.Text(title).
				Style(s.Dynamic(func() s.Attr {
					return s.Of(s.FontSize(16), s.FontWeight(s.Semibold), s.TextColor(a.theme().Text))
				}))
			ui.Column().
				Style(s.Of(s.Width(s.Fill), s.Gap(10))).
				Children(body)
		})
}

func (a *App) renderFieldRow(label string, control func()) {
	ui.Row().
		Style(s.Of(s.Width(s.Fill), s.Align(s.Center), s.Justify(s.SpaceBetween), s.Gap(12))).
		Children(func() {
			ui.Text(label).
				Style(s.Dynamic(func() s.Attr {
					return s.Of(s.FontSize(13), s.FontWeight(s.Medium), s.TextColor(a.theme().Text))
				}))
			control()
		})
}
