package app

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"

	"github.com/wmasfoe/md-editor/internal/settings"
	"github.com/wmasfoe/md-editor/internal/storage"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

// Startup marks the shell window as ready, restores any previous hot-exit
// session (including pending drafts), drains queued OnOpenFile requests, and
// ensures at least one untitled tab exists if nothing else was opened.
func (a *App) Startup() error {
	a.mu.Lock()
	a.windowReady = true
	a.mu.Unlock()

	restoreErr := a.RestoreSession()
	openErrs := a.DrainOpenFiles()

	if a.tabs.Len() == 0 {
		a.NewTab()
	} else {
		a.syncTabSignals()
	}

	if restoreErr != nil {
		return restoreErr
	}
	if len(openErrs) > 0 {
		return openErrs[0]
	}
	return nil
}

// DrainOpenFiles processes all queued system open-file paths in FIFO order.
// Unreadable files surface an error banner without crashing or dropping others.
func (a *App) DrainOpenFiles() []error {
	paths := a.openQueue.Drain()
	if len(paths) == 0 {
		return nil
	}
	var errs []error
	for _, p := range paths {
		if _, err := a.OpenFile(p); err != nil {
			errs = append(errs, err)
		}
	}
	return errs
}

func (a *App) makePaneCallbacks(id workspace.TabID) EditorCallbacks {
	return EditorCallbacks{
		OnChange: func() {
			a.onPaneChanged(id)
		},
		OnSelectionChange: func() {
			if a.tabs.ActiveID() == id {
				a.syncUndoRedoSignals()
			}
		},
		OnLinkClick: func(target string) {
			_ = a.HandleLinkClick(id, target)
		},
		OnToggleSourceMode: func() {
			if a.tabs.ActiveID() == id {
				a.ToggleSourceMode()
			}
		},
	}
}

func (a *App) onPaneChanged(id workspace.TabID) {
	a.mu.Lock()
	entry := a.entries[id]
	a.mu.Unlock()
	if entry == nil {
		return
	}
	dirty := entry.pane.Session().Dirty()
	_ = a.tabs.SetDirty(id, dirty)

	a.mu.Lock()
	if dirty {
		entry.dirtyAt = time.Now()
	} else {
		entry.dirtyAt = time.Time{}
	}
	a.mu.Unlock()

	if a.tabs.ActiveID() == id {
		a.syncTabSignals()
		if a.findOpenSig.Peek() {
			a.RecomputeSearch()
		}
	} else {
		// Refresh tab list so background dirty dot updates immediately.
		a.syncTabSignals()
	}
}

func (a *App) syncUndoRedoSignals() {
	var canUndo, canRedo bool
	if pane := a.ActivePane(); pane != nil {
		canUndo = pane.CanUndo()
		canRedo = pane.CanRedo()
	}
	a.canUndoSig.Set(canUndo)
	a.canRedoSig.Set(canRedo)
	a.syncMenuState()
}

// NewTab opens a new untitled Markdown tab and makes it active.
func (a *App) NewTab() workspace.TabMeta {
	meta := a.tabs.OpenNew("")
	s := a.Settings()
	pane := a.cfg.NewEditor(meta.ID, nil, EditorOptions{
		SourceMode: meta.SourceMode,
		FontSize:   s.FontSize,
		LineHeight: s.LineHeight,
		MaxWidth:   s.EditorMaxWidth,
		Dark:       a.darkSig.Peek(),
	}, a.makePaneCallbacks(meta.ID))

	a.mu.Lock()
	a.entries[meta.ID] = &tabEntry{id: meta.ID, pane: pane}
	a.mu.Unlock()

	a.syncTabSignals()
	return meta
}

// OpenFile reads path with version fingerprinting and opens or activates its tab.
func (a *App) OpenFile(path string) (workspace.TabMeta, error) {
	if strings.TrimSpace(path) == "" {
		return a.NewTab(), nil
	}
	clean := filepath.Clean(path)

	// Check if already open before reading from disk.
	for _, existing := range a.tabs.List() {
		if existing.FilePath != "" && filepath.Clean(existing.FilePath) == clean {
			_ = a.tabs.SetActive(existing.ID)
			a.syncTabSignals()
			return existing, nil
		}
	}

	raw, ver, err := storage.ReadWithVersion(clean)
	if err != nil {
		a.showBanner("error", fmt.Sprintf("无法打开文件 %s：%v", filepath.Base(clean), err))
		return workspace.TabMeta{}, err
	}

	meta, alreadyOpen := a.tabs.OpenFile(clean)
	if !alreadyOpen {
		s := a.Settings()
		pane := a.cfg.NewEditor(meta.ID, raw, EditorOptions{
			FilePath:   meta.FilePath,
			SourceMode: meta.SourceMode,
			FontSize:   s.FontSize,
			LineHeight: s.LineHeight,
			MaxWidth:   s.EditorMaxWidth,
			Dark:       a.darkSig.Peek(),
		}, a.makePaneCallbacks(meta.ID))

		a.mu.Lock()
		a.entries[meta.ID] = &tabEntry{
			id:         meta.ID,
			pane:       pane,
			diskVer:    ver,
			hasDiskVer: true,
		}
		a.mu.Unlock()
	}

	a.recent.Add(clean)
	a.saveRecentFiles()
	a.syncTabSignals()
	if a.findOpenSig.Peek() {
		a.RecomputeSearch()
	}
	return meta, nil
}

// OpenFileWithDialog prompts the user to select one or more Markdown files.
func (a *App) OpenFileWithDialog() error {
	paths, err := a.cfg.Host.OpenFileDialog(OpenFileDialogOptions{
		Title:    "打开 Markdown 文件",
		Multiple: true,
		Filters: []mygo.FileFilter{
			{Name: "Markdown", Extensions: []string{"md", "markdown", "mdown", "mkd"}},
		},
	})
	if err != nil {
		a.showBanner("error", fmt.Sprintf("打开文件对话框失败：%v", err))
		return err
	}
	for _, p := range paths {
		if _, openErr := a.OpenFile(p); openErr != nil {
			err = openErr
		}
	}
	return err
}

// OpenFolderWithDialog prompts the user to choose a workspace folder.
func (a *App) OpenFolderWithDialog() error {
	paths, err := a.cfg.Host.OpenFileDialog(OpenFileDialogOptions{
		Title:     "打开文件夹",
		Directory: true,
	})
	if err != nil {
		a.showBanner("error", fmt.Sprintf("打开文件夹失败：%v", err))
		return err
	}
	if len(paths) == 0 {
		return nil
	}
	return a.SetWorkspaceRoot(paths[0])
}

// SelectTab activates id and refreshes tab-bound UI state.
func (a *App) SelectTab(id workspace.TabID) error {
	if err := a.tabs.SetActive(id); err != nil {
		return err
	}
	a.syncTabSignals()
	if a.findOpenSig.Peek() {
		a.RecomputeSearch()
	}
	return nil
}

// CloseTab attempts to close id, checking strictly id's own Dirty state (never
// the active tab's state). A dirty tab triggers a 3-choice confirmation dialog.
func (a *App) CloseTab(id workspace.TabID) bool {
	dec, err := a.tabs.RequestClose(id)
	if err != nil {
		return false
	}
	if dec.Allowed {
		a.closeTabConfirmed(id)
		return true
	}

	a.overlays.Push(workspace.OverlayDialog)
	btn, confirmErr := a.cfg.Host.Confirm(ConfirmOptions{
		Title:              "未保存的更改",
		Message:            fmt.Sprintf("是否保存对“%s”的更改？", dec.Tab.Title),
		Detail:             "如果不保存，当前未写入磁盘的编辑内容将会丢失。",
		Buttons:            []string{"保存", "不保存", "取消"},
		DefaultButton:      0,
		CancelButton:       2,
		DestructiveButtons: []int{1},
	})
	a.overlays.Remove(workspace.OverlayDialog)

	if confirmErr != nil || btn == 2 || btn < 0 {
		return false
	}
	if btn == 0 {
		saved, saveErr := a.SaveTab(id)
		if saveErr != nil || !saved {
			return false
		}
	}
	a.closeTabConfirmed(id)
	return true
}

func (a *App) closeTabConfirmed(id workspace.TabID) {
	a.mu.Lock()
	entry := a.entries[id]
	delete(a.entries, id)
	a.mu.Unlock()

	if entry != nil {
		if entry.draftID != "" {
			_ = a.draftStore.Delete(entry.draftID)
		}
		entry.pane.Dispose()
	}

	if conf := a.conflictSig.Peek(); conf.Active && conf.TabID == id {
		a.conflictSig.Set(ExternalConflictState{})
	}

	_, _ = a.tabs.CloseConfirmed(id)
	a.syncTabSignals()
	if a.findOpenSig.Peek() {
		a.RecomputeSearch()
	}
}

// SaveActive saves the currently active tab.
func (a *App) SaveActive() (bool, error) {
	id := a.tabs.ActiveID()
	if id == "" {
		return false, nil
	}
	return a.SaveTab(id)
}

// SaveActiveAs opens a Save As dialog for the active tab.
func (a *App) SaveActiveAs() (bool, error) {
	id := a.tabs.ActiveID()
	if id == "" {
		return false, nil
	}
	return a.SaveTabAs(id)
}

// SaveTab flushes IME preedit and atomically writes tab id with expected disk
// version verification. On ErrExternalConflict, it surfaces the non-destructive
// conflict banner without touching the disk file.
func (a *App) SaveTab(id workspace.TabID) (bool, error) {
	meta, ok := a.tabs.Get(id)
	if !ok {
		return false, workspace.ErrTabNotFound
	}
	a.mu.Lock()
	entry := a.entries[id]
	a.mu.Unlock()
	if entry == nil {
		return false, workspace.ErrTabNotFound
	}

	_ = entry.pane.FlushIME()

	if meta.FilePath == "" {
		return a.SaveTabAs(id)
	}

	data := entry.pane.Session().SerializeToDisk()
	var expected *storage.DiskVersion
	if entry.hasDiskVer {
		verCopy := entry.diskVer
		expected = &verCopy
	}

	newVer, err := storage.WriteAtomic(meta.FilePath, data, expected)
	if err != nil {
		if errors.Is(err, storage.ErrExternalConflict) {
			a.conflictSig.Set(ExternalConflictState{
				Active:  true,
				TabID:   id,
				Path:    meta.FilePath,
				Kind:    storage.ChangeModified,
				Message: fmt.Sprintf("文件“%s”在磁盘上已被外部修改，已阻止覆盖原文件。", filepath.Base(meta.FilePath)),
			})
			return false, err
		}
		a.showBanner("error", fmt.Sprintf("保存失败：%v", err))
		return false, err
	}

	a.finishSaveSuccess(id, entry, meta.FilePath, newVer)
	return true, nil
}

// SaveTabAs prompts for a destination path and atomically writes tab id.
func (a *App) SaveTabAs(id workspace.TabID) (bool, error) {
	meta, ok := a.tabs.Get(id)
	if !ok {
		return false, workspace.ErrTabNotFound
	}
	a.mu.Lock()
	entry := a.entries[id]
	a.mu.Unlock()
	if entry == nil {
		return false, workspace.ErrTabNotFound
	}

	_ = entry.pane.FlushIME()

	defaultPath := meta.FilePath
	if defaultPath == "" {
		defaultPath = meta.Title
	}
	dest, err := a.cfg.Host.SaveFileDialog(SaveFileDialogOptions{
		Title:       "另存为",
		DefaultPath: defaultPath,
		Filters: []mygo.FileFilter{
			{Name: "Markdown", Extensions: []string{"md", "markdown", "mdown", "mkd"}},
		},
	})
	if err != nil {
		a.showBanner("error", fmt.Sprintf("另存为失败：%v", err))
		return false, err
	}
	if strings.TrimSpace(dest) == "" {
		return false, nil
	}

	data := entry.pane.Session().SerializeToDisk()
	newVer, err := storage.WriteAtomicForce(dest, data)
	if err != nil {
		a.showBanner("error", fmt.Sprintf("写入失败：%v", err))
		return false, err
	}

	_ = a.tabs.SetPath(id, dest, filepath.Base(dest))
	a.finishSaveSuccess(id, entry, dest, newVer)
	if a.workspaceRoot != "" {
		_ = a.RefreshTree()
	}
	return true, nil
}

// OverwriteDisk forcibly overwrites the file on disk (explicit user choice in
// the external-change conflict banner).
func (a *App) OverwriteDisk(id workspace.TabID) error {
	meta, ok := a.tabs.Get(id)
	if !ok {
		return workspace.ErrTabNotFound
	}
	if meta.FilePath == "" {
		_, err := a.SaveTabAs(id)
		return err
	}
	a.mu.Lock()
	entry := a.entries[id]
	a.mu.Unlock()
	if entry == nil {
		return workspace.ErrTabNotFound
	}

	_ = entry.pane.FlushIME()
	data := entry.pane.Session().SerializeToDisk()
	newVer, err := storage.WriteAtomicForce(meta.FilePath, data)
	if err != nil {
		a.showBanner("error", fmt.Sprintf("覆盖磁盘失败：%v", err))
		return err
	}
	a.finishSaveSuccess(id, entry, meta.FilePath, newVer)
	return nil
}

// ReloadTab reloads tab id from disk (explicit user choice in the conflict banner).
func (a *App) ReloadTab(id workspace.TabID) error {
	meta, ok := a.tabs.Get(id)
	if !ok || meta.FilePath == "" {
		return workspace.ErrTabNotFound
	}
	a.mu.Lock()
	entry := a.entries[id]
	a.mu.Unlock()
	if entry == nil {
		return workspace.ErrTabNotFound
	}

	raw, ver, err := storage.ReadWithVersion(meta.FilePath)
	if err != nil {
		a.showBanner("error", fmt.Sprintf("重新加载失败：%v", err))
		return err
	}
	if err := entry.pane.ReloadFromDisk(raw); err != nil {
		a.showBanner("error", fmt.Sprintf("重新加载失败：%v", err))
		return err
	}

	a.mu.Lock()
	entry.diskVer = ver
	entry.hasDiskVer = true
	entry.dirtyAt = time.Time{}
	draftID := entry.draftID
	entry.draftID = ""
	a.mu.Unlock()

	if draftID != "" {
		_ = a.draftStore.Delete(draftID)
	}
	_ = a.tabs.SetDirty(id, false)
	_ = a.tabs.SetMissingOnDisk(id, false)
	if conf := a.conflictSig.Peek(); conf.Active && conf.TabID == id {
		a.conflictSig.Set(ExternalConflictState{})
	}
	a.syncTabSignals()
	if a.findOpenSig.Peek() {
		a.RecomputeSearch()
	}
	return nil
}

func (a *App) finishSaveSuccess(id workspace.TabID, entry *tabEntry, path string, ver storage.DiskVersion) {
	entry.pane.Session().MarkSaved()
	a.mu.Lock()
	entry.diskVer = ver
	entry.hasDiskVer = true
	entry.dirtyAt = time.Time{}
	draftID := entry.draftID
	entry.draftID = ""
	a.mu.Unlock()

	if draftID != "" {
		_ = a.draftStore.Delete(draftID)
	}
	_ = a.tabs.SetDirty(id, false)
	_ = a.tabs.SetMissingOnDisk(id, false)
	a.recent.Add(path)
	a.saveRecentFiles()

	if conf := a.conflictSig.Peek(); conf.Active && conf.TabID == id {
		a.conflictSig.Set(ExternalConflictState{})
	}
	a.syncTabSignals()
}

// CheckTabExternalChange inspects disk changes for id via storage.DetectExternalChange.
// Pure mtime changes (ChangeNone) never emit a conflict banner.
func (a *App) CheckTabExternalChange(id workspace.TabID) (storage.ChangeKind, error) {
	meta, ok := a.tabs.Get(id)
	if !ok || meta.FilePath == "" {
		return storage.ChangeNone, nil
	}
	a.mu.Lock()
	entry := a.entries[id]
	if entry == nil || !entry.hasDiskVer {
		a.mu.Unlock()
		return storage.ChangeNone, nil
	}
	base := entry.diskVer
	a.mu.Unlock()

	kind, latest, err := storage.DetectExternalChange(meta.FilePath, base)
	if err != nil {
		return storage.ChangeNone, err
	}

	switch kind {
	case storage.ChangeNone:
		// Timestamp-only touch: refresh stored mtime silently without alerting.
		a.mu.Lock()
		if e := a.entries[id]; e != nil {
			e.diskVer = latest
		}
		a.mu.Unlock()
		return storage.ChangeNone, nil

	case storage.ChangeDeleted:
		_ = a.tabs.SetMissingOnDisk(id, true)
		a.conflictSig.Set(ExternalConflictState{
			Active:  true,
			TabID:   id,
			Path:    meta.FilePath,
			Kind:    kind,
			Message: fmt.Sprintf("文件“%s”在磁盘上已被删除或移动。", filepath.Base(meta.FilePath)),
		})
		return kind, nil

	case storage.ChangeModified, storage.ChangeRecreated:
		_ = a.tabs.SetMissingOnDisk(id, false)
		if !meta.Dirty {
			// Clean tab: safe to reload seamlessly from disk.
			if err := a.ReloadTab(id); err != nil {
				return kind, err
			}
			return kind, nil
		}
		a.conflictSig.Set(ExternalConflictState{
			Active:  true,
			TabID:   id,
			Path:    meta.FilePath,
			Kind:    kind,
			Message: fmt.Sprintf("文件“%s”已被外部修改，请选择重新加载、覆盖磁盘或另存为。", filepath.Base(meta.FilePath)),
		})
		return kind, nil
	}
	return kind, nil
}

// CheckExternalChanges polls all file-backed tabs for external modifications.
func (a *App) CheckExternalChanges() {
	for _, m := range a.tabs.List() {
		if m.FilePath != "" {
			_, _ = a.CheckTabExternalChange(m.ID)
		}
	}
}

// SaveDraftForTab persists a recoverable draft for tab id via DraftStore.
func (a *App) SaveDraftForTab(id workspace.TabID) (string, error) {
	meta, ok := a.tabs.Get(id)
	if !ok {
		return "", workspace.ErrTabNotFound
	}
	a.mu.Lock()
	entry := a.entries[id]
	if entry == nil {
		a.mu.Unlock()
		return "", workspace.ErrTabNotFound
	}
	if entry.draftID == "" {
		entry.draftID = "draft-" + sanitizeDraftComponent(string(id))
	}
	draftID := entry.draftID
	baseSHA := ""
	if entry.hasDiskVer {
		baseSHA = entry.diskVer.SHA256Hex()
	}
	pane := entry.pane
	a.mu.Unlock()

	_ = pane.FlushIME()
	content := pane.Session().SerializeToDisk()
	dmeta := storage.DraftMeta{
		ID:              draftID,
		TabID:           string(id),
		FilePath:        meta.FilePath,
		BaseDiskSHA256:  baseSHA,
		UpdatedAtUnixMs: time.Now().UnixMilli(),
	}
	if err := a.draftStore.Save(dmeta, content); err != nil {
		return "", err
	}
	return draftID, nil
}

func sanitizeDraftComponent(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	if b.Len() == 0 {
		return "untitled"
	}
	return b.String()
}

// SaveSessionSnapshot writes hot-exit session state to SessionStore and
// flushes unsaved tab drafts into DraftStore (strictly separated owners).
func (a *App) SaveSessionSnapshot() error {
	s := a.Settings()
	metas := a.tabs.List()
	activeID := a.tabs.ActiveID()
	snaps := make([]storage.TabSnapshot, 0, len(metas))

	for _, m := range metas {
		a.mu.Lock()
		entry := a.entries[m.ID]
		a.mu.Unlock()
		if entry == nil {
			continue
		}

		var draftID string
		if m.Dirty {
			id, err := a.SaveDraftForTab(m.ID)
			if err == nil {
				draftID = id
			}
		}

		snaps = append(snaps, storage.TabSnapshot{
			TabID:       string(m.ID),
			FilePath:    m.FilePath,
			Title:       m.Title,
			Active:      m.ID == activeID,
			ScrollY:     entry.pane.ScrollY(),
			CaretOffset: entry.pane.Session().Selection().Head,
			SourceMode:  m.SourceMode,
			DraftID:     draftID,
		})
	}

	return a.sessionStore.Save(storage.SessionSnapshot{
		WorkspaceRoot: a.workspaceRoot,
		SidebarOpen:   s.SidebarOpen,
		SidebarMode:   s.SidebarMode,
		Tabs:          snaps,
		SavedAtUnixMs: time.Now().UnixMilli(),
	})
}

// RestoreSession restores the previous hot-exit session and applies any
// recoverable drafts via EditorPane.RestoreDraft (1-step undoable).
func (a *App) RestoreSession() error {
	snap, ok, err := a.sessionStore.Load()
	if err != nil || !ok {
		return err
	}

	if snap.WorkspaceRoot != "" && a.workspaceRoot == "" {
		_ = a.SetWorkspaceRoot(snap.WorkspaceRoot)
	}
	a.UpdateSettings(func(st *settings.Settings) {
		st.SidebarOpen = snap.SidebarOpen
		if snap.SidebarMode == settings.SidebarFiles || snap.SidebarMode == settings.SidebarOutline {
			st.SidebarMode = snap.SidebarMode
		}
	})

	var activeToSelect workspace.TabID
	for _, ts := range snap.Tabs {
		var meta workspace.TabMeta
		if ts.FilePath != "" {
			opened, openErr := a.OpenFile(ts.FilePath)
			if openErr != nil {
				// If file went missing but a draft exists, open untitled tab to recover draft.
				if ts.DraftID == "" {
					continue
				}
				meta = a.NewTab()
			} else {
				meta = opened
			}
		} else {
			meta = a.tabs.OpenNew(ts.Title)
			s := a.Settings()
			pane := a.cfg.NewEditor(meta.ID, nil, EditorOptions{
				SourceMode: ts.SourceMode,
				FontSize:   s.FontSize,
				LineHeight: s.LineHeight,
				MaxWidth:   s.EditorMaxWidth,
				Dark:       a.darkSig.Peek(),
			}, a.makePaneCallbacks(meta.ID))
			a.mu.Lock()
			a.entries[meta.ID] = &tabEntry{id: meta.ID, pane: pane}
			a.mu.Unlock()
		}

		a.mu.Lock()
		entry := a.entries[meta.ID]
		a.mu.Unlock()
		if entry == nil {
			continue
		}

		if ts.SourceMode {
			_, _ = a.tabs.SetSourceMode(meta.ID, true)
			entry.pane.SetSourceMode(true)
		}
		entry.pane.SetScrollY(ts.ScrollY)
		if ts.DraftID != "" {
			if _, rawDraft, derr := a.draftStore.Load(ts.DraftID); derr == nil {
				if rerr := entry.pane.RestoreDraft(rawDraft); rerr == nil {
					a.mu.Lock()
					entry.draftID = ts.DraftID
					a.mu.Unlock()
					_ = a.tabs.SetDirty(meta.ID, entry.pane.Session().Dirty())
				}
			}
		} else if ts.CaretOffset > 0 {
			entry.pane.JumpToOffset(ts.CaretOffset)
		}

		if ts.Active {
			activeToSelect = meta.ID
		}
	}

	if activeToSelect != "" {
		_ = a.tabs.SetActive(activeToSelect)
	}
	a.syncTabSignals()
	return nil
}

// RunAutoSaveTick checks dirty file-backed tabs and auto-saves those whose
// AutoSaveDelayMs has elapsed without external conflict.
func (a *App) RunAutoSaveTick(now time.Time) {
	s := a.Settings()
	if !s.AutoSave {
		return
	}
	delay := time.Duration(s.AutoSaveDelayMs) * time.Millisecond
	conf := a.conflictSig.Peek()

	for _, m := range a.tabs.List() {
		if !m.Dirty || m.FilePath == "" {
			continue
		}
		if conf.Active && conf.TabID == m.ID {
			continue
		}
		a.mu.Lock()
		entry := a.entries[m.ID]
		var dirtyAt time.Time
		if entry != nil {
			dirtyAt = entry.dirtyAt
		}
		a.mu.Unlock()
		if entry == nil {
			continue
		}
		if !dirtyAt.IsZero() && now.Sub(dirtyAt) < delay {
			continue
		}
		_, _ = a.SaveTab(m.ID)
	}
}

// ToggleSourceMode switches between WYSIWYG and Source mode on the active tab,
// flushing IME, resetting transient overlays/bias, and bumping ModeGen (#334).
func (a *App) ToggleSourceMode() {
	id := a.tabs.ActiveID()
	if id == "" {
		return
	}
	meta, ok := a.tabs.Get(id)
	if !ok {
		return
	}
	pane := a.Pane(id)
	if pane == nil {
		return
	}

	_ = pane.FlushIME()
	next := !meta.SourceMode
	_, _ = a.tabs.SetSourceMode(id, next)
	pane.SetSourceMode(next)
	a.syncTabSignals()
}

// UndoActive runs Undo on the currently active EditorPane.
func (a *App) UndoActive() bool {
	pane := a.ActivePane()
	if pane == nil {
		return false
	}
	ok := pane.Undo()
	a.syncTabSignals()
	if a.findOpenSig.Peek() {
		a.RecomputeSearch()
	}
	return ok
}

// RedoActive runs Redo on the currently active EditorPane.
func (a *App) RedoActive() bool {
	pane := a.ActivePane()
	if pane == nil {
		return false
	}
	ok := pane.Redo()
	a.syncTabSignals()
	if a.findOpenSig.Peek() {
		a.RecomputeSearch()
	}
	return ok
}

// CopyActiveAsHTML copies the current selection as HTML (or the full document
// when there is no selection) to the host clipboard.
func (a *App) CopyActiveAsHTML() bool {
	pane := a.ActivePane()
	if pane == nil {
		return false
	}
	hp, ok := pane.(HTMLCopyPane)
	if !ok {
		return false
	}
	plain, htmlStr := hp.SelectedPlainAndHTML()
	if htmlStr == "" {
		htmlStr = hp.CopyDocumentHTML()
		plain = pane.Session().Text()
	}
	if htmlStr == "" {
		return false
	}
	if hc, ok := a.cfg.Host.(HTMLClipboardHost); ok {
		if err := hc.WriteClipboardHTML(plain, htmlStr); err != nil {
			a.showBanner("error", fmt.Sprintf("复制 HTML 失败：%v", err))
			return false
		}
		return true
	}
	if err := a.cfg.Host.WriteClipboardText(htmlStr); err != nil {
		a.showBanner("error", fmt.Sprintf("复制 HTML 失败：%v", err))
		return false
	}
	return true
}

// ApplyFormatCommand forwards a formatting menu command to the active EditorPane
// when it implements FormatCommandPane.
func (a *App) ApplyFormatCommand(cmd string) bool {
	pane := a.ActivePane()
	if pane == nil {
		return false
	}
	fp, ok := pane.(FormatCommandPane)
	if !ok {
		return false
	}
	var changed bool
	switch cmd {
	case "bold":
		changed = fp.ToggleBold()
	case "italic":
		changed = fp.ToggleItalic()
	case "strike":
		changed = fp.ToggleStrike()
	case "code":
		changed = fp.ToggleInlineCode()
	case "highlight":
		changed = fp.ToggleHighlight()
	case "h0":
		changed = fp.SetHeading(0)
	case "h1":
		changed = fp.SetHeading(1)
	case "h2":
		changed = fp.SetHeading(2)
	case "h3":
		changed = fp.SetHeading(3)
	}
	if changed {
		a.syncTabSignals()
		if a.findOpenSig.Peek() {
			a.RecomputeSearch()
		}
	}
	return changed
}

// HandleLinkClick routes Cmd+Click on links: #fragment jumps to heading,
// http(s)/mailto opens externally, and relative paths are validated with
// storage.SafeResolveRelative to prevent symlink escapes (invariant #8).
func (a *App) HandleLinkClick(tabID workspace.TabID, target string) error {
	trimmed := strings.TrimSpace(target)
	if trimmed == "" {
		return nil
	}
	pane := a.Pane(tabID)
	if pane == nil {
		return workspace.ErrTabNotFound
	}

	if strings.HasPrefix(trimmed, "#") {
		if sd := pane.SyntaxDoc(); sd != nil {
			if h, ok := sd.ResolveFragment(trimmed); ok {
				pane.JumpToOffset(h.SrcStart)
				return nil
			}
		}
		a.showBanner("warning", fmt.Sprintf("未找到标题锚点：%s", trimmed))
		return nil
	}

	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "mailto:") {
		if err := a.cfg.Host.OpenExternalURL(trimmed); err != nil {
			a.showBanner("error", fmt.Sprintf("打开外部链接失败：%v", err))
			return err
		}
		return nil
	}

	meta, ok := a.tabs.Get(tabID)
	if !ok {
		return workspace.ErrTabNotFound
	}
	baseDir := a.workspaceRoot
	if meta.FilePath != "" {
		baseDir = filepath.Dir(meta.FilePath)
	}
	if baseDir == "" {
		a.showBanner("warning", "请先保存当前文档或打开文件夹，再跳转相对链接。")
		return nil
	}

	resolved, err := storage.SafeResolveRelative(baseDir, trimmed)
	if err != nil {
		a.showBanner("error", fmt.Sprintf("链接路径不安全或无效：%v", err))
		return err
	}
	_, openErr := a.OpenFile(resolved)
	return openErr
}

// InsertImageWithDialog prompts the user to select an image file and inserts it.
func (a *App) InsertImageWithDialog() error {
	id := a.tabs.ActiveID()
	if id == "" {
		return nil
	}
	paths, err := a.cfg.Host.OpenFileDialog(OpenFileDialogOptions{
		Title:    "插入图片",
		Multiple: true,
		Filters: []mygo.FileFilter{
			{Name: "Images", Extensions: []string{"png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"}},
		},
	})
	if err != nil {
		a.showBanner("error", fmt.Sprintf("选择图片失败：%v", err))
		return err
	}
	for _, p := range paths {
		if insErr := a.InsertImageFromPath(id, p); insErr != nil {
			err = insErr
		}
	}
	return err
}

// InsertImageFromPath inserts imagePath into tabID. When copying into an
// uncreated images/ folder, it checks storage.CheckImageDir first and confirms
// before creating the folder (cancelling has zero side effects, invariant #8).
func (a *App) InsertImageFromPath(tabID workspace.TabID, imagePath string) error {
	meta, ok := a.tabs.Get(tabID)
	if !ok {
		return workspace.ErrTabNotFound
	}
	pane := a.Pane(tabID)
	if pane == nil {
		return workspace.ErrTabNotFound
	}

	baseDir := a.workspaceRoot
	if meta.FilePath != "" {
		baseDir = filepath.Dir(meta.FilePath)
	}
	if baseDir == "" {
		formatted := storage.FormatMarkdownRelativePath(imagePath)
		return pane.InsertText(fmt.Sprintf("![](%s)", formatted))
	}

	var relPath string
	if candRel, err := filepath.Rel(baseDir, imagePath); err == nil {
		if _, safeErr := storage.SafeResolveRelative(baseDir, candRel); safeErr == nil {
			relPath = candRel
		}
	}

	if relPath == "" {
		imgDir := filepath.Join(baseDir, "images")
		exists, err := storage.CheckImageDir(imgDir)
		if err != nil {
			a.showBanner("error", fmt.Sprintf("图片目录检查失败：%v", err))
			return err
		}
		if !exists {
			a.overlays.Push(workspace.OverlayDialog)
			btn, confirmErr := a.cfg.Host.Confirm(ConfirmOptions{
				Title:         "创建图片目录",
				Message:       fmt.Sprintf("目录“%s”不存在，是否创建并放入图片？", imgDir),
				Detail:        "取消将不会创建目录，也不会修改当前文档。",
				Buttons:       []string{"创建并插入", "取消"},
				DefaultButton: 0,
				CancelButton:  1,
			})
			a.overlays.Remove(workspace.OverlayDialog)
			if confirmErr != nil || btn != 0 {
				return nil
			}
			if err := os.MkdirAll(imgDir, 0o755); err != nil {
				a.showBanner("error", fmt.Sprintf("创建图片目录失败：%v", err))
				return err
			}
		}

		srcBytes, err := os.ReadFile(imagePath)
		if err != nil {
			a.showBanner("error", fmt.Sprintf("读取图片失败：%v", err))
			return err
		}

		destPath := filepath.Join(imgDir, filepath.Base(imagePath))
		if existing, statErr := os.ReadFile(destPath); statErr == nil && !bytes.Equal(existing, srcBytes) {
			ext := filepath.Ext(destPath)
			stem := strings.TrimSuffix(filepath.Base(destPath), ext)
			destPath = filepath.Join(imgDir, fmt.Sprintf("%s-%d%s", stem, time.Now().UnixMilli(), ext))
		}
		if _, err := storage.WriteAtomicForce(destPath, srcBytes); err != nil {
			a.showBanner("error", fmt.Sprintf("复制图片失败：%v", err))
			return err
		}

		rel, err := filepath.Rel(baseDir, destPath)
		if err != nil {
			return err
		}
		if _, err := storage.SafeResolveRelative(baseDir, rel); err != nil {
			a.showBanner("error", fmt.Sprintf("图片路径校验失败：%v", err))
			return err
		}
		relPath = rel
	}

	formatted := storage.FormatMarkdownRelativePath(relPath)
	return pane.InsertText(fmt.Sprintf("![](%s)", formatted))
}

// CheckForUpdates triggers an update check through PlatformHost.
func (a *App) CheckForUpdates() {
	a.updateSig.Set(UpdateState{Checking: true, Summary: "检查更新中…"})
	info, err := a.cfg.Host.CheckForUpdate(a.cfg.AppVersion)
	if err != nil {
		a.updateSig.Set(UpdateState{Error: err.Error(), Summary: "检查更新失败"})
		a.showBanner("error", fmt.Sprintf("检查更新失败：%v", err))
		return
	}
	summary := info.Summary
	if summary == "" {
		if info.Available {
			summary = fmt.Sprintf("发现新版本 %s", info.LatestVersion)
		} else {
			summary = fmt.Sprintf("已是最新 (%s)", a.cfg.AppVersion)
		}
	}
	a.updateSig.Set(UpdateState{
		Available:     info.Available,
		LatestVersion: info.LatestVersion,
		ReleaseURL:    info.ReleaseURL,
		Summary:       summary,
	})
}

// SetWorkspaceRoot binds the sidebar file tree to root and scans it.
func (a *App) SetWorkspaceRoot(root string) error {
	clean := filepath.Clean(strings.TrimSpace(root))
	node, err := workspace.ScanTree(clean, workspace.ScanOptions{})
	if err != nil {
		a.showBanner("error", fmt.Sprintf("扫描目录失败：%v", err))
		return err
	}
	a.mu.Lock()
	a.workspaceRoot = clean
	a.treeRoot = node
	a.expandedDirs[clean] = true
	a.mu.Unlock()

	a.workspaceSig.Set(clean)
	a.treeRowsSig.Set(workspace.FlattenVisible(node, a.expandedDirs))
	return nil
}

// RefreshTree rescans the current WorkspaceRoot.
func (a *App) RefreshTree() error {
	a.mu.Lock()
	root := a.workspaceRoot
	a.mu.Unlock()
	if root == "" {
		a.treeRowsSig.Set(nil)
		return nil
	}
	node, err := workspace.ScanTree(root, workspace.ScanOptions{})
	if err != nil {
		return err
	}
	a.mu.Lock()
	a.treeRoot = node
	rows := workspace.FlattenVisible(node, a.expandedDirs)
	a.mu.Unlock()
	a.treeRowsSig.Set(rows)
	return nil
}

// ToggleTreeDir expands or collapses dirPath in the file tree.
func (a *App) ToggleTreeDir(dirPath string) {
	a.mu.Lock()
	a.expandedDirs[dirPath] = !a.expandedDirs[dirPath]
	rows := workspace.FlattenVisible(a.treeRoot, a.expandedDirs)
	a.mu.Unlock()
	a.treeRowsSig.Set(rows)
}

// CreateWorkspaceFile creates relPath under WorkspaceRoot and refreshes the tree.
func (a *App) CreateWorkspaceFile(relPath string, initial []byte) (string, error) {
	a.mu.Lock()
	root := a.workspaceRoot
	a.mu.Unlock()
	if root == "" {
		return "", fmt.Errorf("未打开工作区目录")
	}
	full, err := workspace.CreateFile(root, relPath, initial)
	if err != nil {
		a.showBanner("error", fmt.Sprintf("新建文件失败：%v", err))
		return "", err
	}
	_ = a.RefreshTree()
	return full, nil
}

// CreateWorkspaceDir creates relPath as a directory under WorkspaceRoot.
func (a *App) CreateWorkspaceDir(relPath string) (string, error) {
	a.mu.Lock()
	root := a.workspaceRoot
	a.mu.Unlock()
	if root == "" {
		return "", fmt.Errorf("未打开工作区目录")
	}
	full, err := workspace.CreateDir(root, relPath)
	if err != nil {
		a.showBanner("error", fmt.Sprintf("新建文件夹失败：%v", err))
		return "", err
	}
	_ = a.RefreshTree()
	return full, nil
}

// RenameWorkspacePath renames oldRel to newRel under WorkspaceRoot.
func (a *App) RenameWorkspacePath(oldRel, newRel string) (string, error) {
	a.mu.Lock()
	root := a.workspaceRoot
	a.mu.Unlock()
	if root == "" {
		return "", fmt.Errorf("未打开工作区目录")
	}
	full, err := workspace.RenamePath(root, oldRel, newRel)
	if err != nil {
		a.showBanner("error", fmt.Sprintf("重命名失败：%v", err))
		return "", err
	}
	_ = a.RefreshTree()
	return full, nil
}

// DeleteWorkspacePath removes relPath under WorkspaceRoot.
func (a *App) DeleteWorkspacePath(relPath string) error {
	a.mu.Lock()
	root := a.workspaceRoot
	a.mu.Unlock()
	if root == "" {
		return fmt.Errorf("未打开工作区目录")
	}
	if err := workspace.DeletePath(root, relPath); err != nil {
		a.showBanner("error", fmt.Sprintf("删除失败：%v", err))
		return err
	}
	_ = a.RefreshTree()
	return nil
}

// ToggleSidebar shows or hides the left sidebar and persists the preference.
func (a *App) ToggleSidebar() {
	next := !a.sidebarOpenSig.Peek()
	a.UpdateSettings(func(st *settings.Settings) {
		st.SidebarOpen = next
	})
}

// ToggleSidebarMode switches the sidebar between "files" and "outline".
func (a *App) ToggleSidebarMode() {
	next := settings.SidebarOutline
	if a.sidebarModeSig.Peek() == settings.SidebarOutline {
		next = settings.SidebarFiles
	}
	a.SetSidebarMode(next)
}

// SetSidebarMode sets the sidebar mode ("files" or "outline") and opens the sidebar.
func (a *App) SetSidebarMode(mode string) {
	if mode != settings.SidebarFiles && mode != settings.SidebarOutline {
		mode = settings.SidebarFiles
	}
	a.UpdateSettings(func(st *settings.Settings) {
		st.SidebarMode = mode
		st.SidebarOpen = true
	})
}
