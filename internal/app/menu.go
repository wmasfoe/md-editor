package app

import (
	"path/filepath"

	"github.com/egoist/mygo"
)

// MenuHandles keeps references to dynamic menu items so their enabled state
// stays synchronized with the active EditorPane without rebuilding the menu.
type MenuHandles struct {
	UndoItem       *mygo.MenuItem
	RedoItem       *mygo.MenuItem
	SaveItem       *mygo.MenuItem
	SourceModeItem *mygo.MenuItem
	ExportHTMLItem *mygo.MenuItem
	ExportPDFItem  *mygo.MenuItem
}

// BuildMenuTemplate builds the native application menu template.
//
// Gate 0 Candidate 1 & M1 constraints:
//   - Edit -> 撤销 / 重做 MUST NOT use mygo.RoleUndo / mygo.RoleRedo; they are
//     custom MenuItems bound to activePane.CanUndo() / CanRedo() and Undo() / Redo().
//   - Main menu bar MUST NOT contain any unready M3 AI / MCP entries.
func (a *App) BuildMenuTemplate() ([]*mygo.MenuItem, *MenuHandles) {
	canUndo := a.canUndoSig.Peek()
	canRedo := a.canRedoSig.Peek()
	hasTab := a.tabs.ActiveID() != ""
	inSource := a.activeSourceModeSig.Peek()

	undoItem := &mygo.MenuItem{
		ID:          "edit.undo",
		Label:       "撤销",
		Accelerator: "CmdOrCtrl+Z",
		Disabled:    !canUndo,
		Click: func(*mygo.MenuItem, *mygo.Window) {
			a.UndoActive()
		},
	}
	redoItem := &mygo.MenuItem{
		ID:          "edit.redo",
		Label:       "重做",
		Accelerator: "Shift+CmdOrCtrl+Z",
		Disabled:    !canRedo,
		Click: func(*mygo.MenuItem, *mygo.Window) {
			a.RedoActive()
		},
	}
	saveItem := &mygo.MenuItem{
		ID:          "file.save",
		Label:       "保存",
		Accelerator: "CmdOrCtrl+S",
		Disabled:    !hasTab,
		Click: func(*mygo.MenuItem, *mygo.Window) {
			_, _ = a.SaveActive()
		},
	}
	sourceModeItem := &mygo.MenuItem{
		ID:          "view.source-mode",
		Label:       "源码模式",
		Type:        mygo.MenuItemCheckbox,
		Checked:     inSource,
		Accelerator: "CmdOrCtrl+/",
		Disabled:    !hasTab,
		Click: func(*mygo.MenuItem, *mygo.Window) {
			a.ToggleSourceMode()
		},
	}
	exportHTMLItem := &mygo.MenuItem{
		ID:          "file.export-html",
		Label:       "导出为 HTML...",
		Accelerator: "Shift+CmdOrCtrl+E",
		Disabled:    !hasTab,
		Click: func(*mygo.MenuItem, *mygo.Window) {
			_, _ = a.ExportActiveHTML()
		},
	}
	exportPDFItem := &mygo.MenuItem{
		ID:          "file.export-pdf",
		Label:       "导出为 PDF...",
		Accelerator: "Alt+CmdOrCtrl+E",
		Disabled:    !hasTab,
		Click: func(*mygo.MenuItem, *mygo.Window) {
			_, _ = a.ExportActivePDF()
		},
	}

	recentItems := a.buildRecentMenuItems()

	template := []*mygo.MenuItem{
		{
			Label: "Inkpoint",
			Submenu: []*mygo.MenuItem{
				{Role: mygo.RoleAbout},
				mygo.Separator(),
				{
					ID:          "app.settings",
					Label:       "偏好设置...",
					Accelerator: "CmdOrCtrl+,",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						a.OpenSettings()
					},
				},
				{
					ID:    "app.check-updates",
					Label: "检查更新...",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						a.CheckForUpdates()
					},
				},
				mygo.Separator(),
				{Role: mygo.RoleServices},
				mygo.Separator(),
				{Role: mygo.RoleHide},
				{Role: mygo.RoleHideOthers},
				{Role: mygo.RoleUnhide},
				mygo.Separator(),
				{Role: mygo.RoleQuit},
			},
		},
		{
			Label: "文件",
			Submenu: []*mygo.MenuItem{
				{
					ID:          "file.new-tab",
					Label:       "新建标签",
					Accelerator: "CmdOrCtrl+T",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						a.NewTab()
					},
				},
				{
					ID:          "file.open",
					Label:       "打开文件...",
					Accelerator: "CmdOrCtrl+O",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						_ = a.OpenFileWithDialog()
					},
				},
				{
					ID:          "file.open-folder",
					Label:       "打开文件夹...",
					Accelerator: "Shift+CmdOrCtrl+O",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						_ = a.OpenFolderWithDialog()
					},
				},
				{
					ID:      "file.open-recent",
					Label:   "最近打开",
					Submenu: recentItems,
				},
				mygo.Separator(),
				saveItem,
				{
					ID:          "file.save-as",
					Label:       "另存为...",
					Accelerator: "Shift+CmdOrCtrl+S",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						_, _ = a.SaveActiveAs()
					},
				},
				exportHTMLItem,
				exportPDFItem,
				{
					ID:    "file.insert-image",
					Label: "插入图片...",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						_ = a.InsertImageWithDialog()
					},
				},
				mygo.Separator(),
				{
					ID:          "file.close-tab",
					Label:       "关闭标签",
					Accelerator: "CmdOrCtrl+W",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						if id := a.tabs.ActiveID(); id != "" {
							a.CloseTab(id)
						}
					},
				},
			},
		},
		{
			Label: "编辑",
			Submenu: []*mygo.MenuItem{
				undoItem,
				redoItem,
				mygo.Separator(),
				{Role: mygo.RoleCut},
				{Role: mygo.RoleCopy},
				{
					ID:          "edit.copy-html",
					Label:       "复制为 HTML",
					Accelerator: "Shift+CmdOrCtrl+C",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						a.CopyActiveAsHTML()
					},
				},
				{Role: mygo.RolePaste},
				{Role: mygo.RoleSelectAll},
				mygo.Separator(),
				{
					ID:          "edit.find",
					Label:       "查找...",
					Accelerator: "CmdOrCtrl+F",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						a.OpenFind()
					},
				},
				{
					ID:          "edit.replace",
					Label:       "替换...",
					Accelerator: "Alt+CmdOrCtrl+F",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						a.OpenReplace()
					},
				},
			},
		},
		{
			Label: "格式",
			Submenu: []*mygo.MenuItem{
				{
					ID:          "format.bold",
					Label:       "加粗",
					Accelerator: "CmdOrCtrl+B",
					Click:       func(*mygo.MenuItem, *mygo.Window) { a.ApplyFormatCommand("bold") },
				},
				{
					ID:          "format.italic",
					Label:       "斜体",
					Accelerator: "CmdOrCtrl+I",
					Click:       func(*mygo.MenuItem, *mygo.Window) { a.ApplyFormatCommand("italic") },
				},
				{
					ID:          "format.strike",
					Label:       "删除线",
					Accelerator: "Shift+CmdOrCtrl+X",
					Click:       func(*mygo.MenuItem, *mygo.Window) { a.ApplyFormatCommand("strike") },
				},
				{
					ID:          "format.code",
					Label:       "行内代码",
					Accelerator: "CmdOrCtrl+E",
					Click:       func(*mygo.MenuItem, *mygo.Window) { a.ApplyFormatCommand("code") },
				},
				{
					ID:          "format.highlight",
					Label:       "高亮",
					Accelerator: "Shift+CmdOrCtrl+H",
					Click:       func(*mygo.MenuItem, *mygo.Window) { a.ApplyFormatCommand("highlight") },
				},
				mygo.Separator(),
				{
					ID:          "format.h1",
					Label:       "一级标题",
					Accelerator: "CmdOrCtrl+1",
					Click:       func(*mygo.MenuItem, *mygo.Window) { a.ApplyFormatCommand("h1") },
				},
				{
					ID:          "format.h2",
					Label:       "二级标题",
					Accelerator: "CmdOrCtrl+2",
					Click:       func(*mygo.MenuItem, *mygo.Window) { a.ApplyFormatCommand("h2") },
				},
				{
					ID:          "format.h3",
					Label:       "三级标题",
					Accelerator: "CmdOrCtrl+3",
					Click:       func(*mygo.MenuItem, *mygo.Window) { a.ApplyFormatCommand("h3") },
				},
				{
					ID:          "format.paragraph",
					Label:       "正文段落",
					Accelerator: "CmdOrCtrl+0",
					Click:       func(*mygo.MenuItem, *mygo.Window) { a.ApplyFormatCommand("h0") },
				},
				mygo.Separator(),
				{
					ID:          "format.insert-table",
					Label:       "插入表格",
					Accelerator: "Alt+CmdOrCtrl+T",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						a.InsertTableActive()
					},
				},
			},
		},
		{
			Label: "视图",
			Submenu: []*mygo.MenuItem{
				{
					ID:          "view.toggle-sidebar",
					Label:       "显示/隐藏侧栏",
					Accelerator: "CmdOrCtrl+\\",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						a.ToggleSidebar()
					},
				},
				{
					ID:    "view.toggle-sidebar-mode",
					Label: "切换文件树 / 大纲",
					Click: func(*mygo.MenuItem, *mygo.Window) {
						a.ToggleSidebarMode()
					},
				},
				sourceModeItem,
				mygo.Separator(),
				{Role: mygo.RoleToggleFullScreen},
			},
		},
		{Role: mygo.RoleWindowMenu},
	}

	handles := &MenuHandles{
		UndoItem:       undoItem,
		RedoItem:       redoItem,
		SaveItem:       saveItem,
		SourceModeItem: sourceModeItem,
		ExportHTMLItem: exportHTMLItem,
		ExportPDFItem:  exportPDFItem,
	}
	a.mu.Lock()
	a.menuHandles = handles
	a.mu.Unlock()
	// Fresh menu items carry the template's initial state, so the cached "already
	// written" values of the previous menu must not suppress the next write.
	a.menuCache.mu.Lock()
	a.menuCache.valid = false
	a.menuCache.mu.Unlock()
	return template, handles
}

func (a *App) buildRecentMenuItems() []*mygo.MenuItem {
	items := a.recent.Items()
	if len(items) == 0 {
		return []*mygo.MenuItem{
			{Label: "无最近文件", Disabled: true},
		}
	}
	out := make([]*mygo.MenuItem, 0, len(items)+2)
	for _, p := range items {
		path := p
		out = append(out, &mygo.MenuItem{
			Label:    filepath.Base(path),
			ToolTip:  path,
			Subtitle: filepath.Dir(path),
			Click: func(*mygo.MenuItem, *mygo.Window) {
				_, _ = a.OpenFile(path)
			},
		})
	}
	out = append(out, mygo.Separator(), &mygo.MenuItem{
		Label: "清除最近打开",
		Click: func(*mygo.MenuItem, *mygo.Window) {
			a.recent.Clear()
			a.saveRecentFiles()
			a.ApplyNativeMenu()
		},
	})
	return out
}

// ApplyNativeMenu installs the built menu onto mygo.App when ready.
func (a *App) ApplyNativeMenu() {
	tpl, _ := a.BuildMenuTemplate()
	m := mygo.NewMenu(tpl)
	mygo.App.SetMenu(m)
}

func (a *App) syncMenuState() {
	a.mu.Lock()
	h := a.menuHandles
	a.mu.Unlock()
	if h == nil {
		return
	}

	canUndo := a.canUndoSig.Peek()
	canRedo := a.canRedoSig.Peek()
	hasTab := a.tabs.ActiveID() != ""
	inSource := a.activeSourceModeSig.Peek()

	if mygo.App.IsReady() {
		cache := &a.menuCache
		cache.mu.Lock()
		unchanged := cache.valid && cache.handles == h && cache.canUndo == canUndo &&
			cache.canRedo == canRedo && cache.hasTab == hasTab && cache.inSource == inSource
		cache.handles, cache.canUndo, cache.canRedo = h, canUndo, canRedo
		cache.hasTab, cache.inSource, cache.valid = hasTab, inSource, true
		cache.mu.Unlock()
		if unchanged {
			return
		}

		if h.UndoItem != nil {
			h.UndoItem.SetEnabled(canUndo)
		}
		if h.RedoItem != nil {
			h.RedoItem.SetEnabled(canRedo)
		}
		if h.SaveItem != nil {
			h.SaveItem.SetEnabled(hasTab)
		}
		if h.SourceModeItem != nil {
			h.SourceModeItem.SetEnabled(hasTab)
			h.SourceModeItem.SetChecked(inSource)
		}
		if h.ExportHTMLItem != nil {
			h.ExportHTMLItem.SetEnabled(hasTab)
		}
		if h.ExportPDFItem != nil {
			h.ExportPDFItem.SetEnabled(hasTab)
		}
		return
	}

	if h.UndoItem != nil {
		h.UndoItem.Disabled = !canUndo
	}
	if h.RedoItem != nil {
		h.RedoItem.Disabled = !canRedo
	}
	if h.SaveItem != nil {
		h.SaveItem.Disabled = !hasTab
	}
	if h.SourceModeItem != nil {
		h.SourceModeItem.Disabled = !hasTab
		h.SourceModeItem.Checked = inSource
	}
	if h.ExportHTMLItem != nil {
		h.ExportHTMLItem.Disabled = !hasTab
	}
	if h.ExportPDFItem != nil {
		h.ExportPDFItem.Disabled = !hasTab
	}
}
