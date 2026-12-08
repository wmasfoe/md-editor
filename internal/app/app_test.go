package app

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/settings"
	"github.com/wmasfoe/md-editor/internal/storage"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

type mockPane struct {
	mu           sync.Mutex
	tabID        workspace.TabID
	sess         *doc.Session
	sdoc         *syntax.Document
	cb           EditorCallbacks
	sourceMode   bool
	fontSize     int
	lineHeight   float64
	maxWidth     int
	dark         bool
	scrollY      float64
	focused      bool
	disposed     bool
	flushCalls   int
	restoreCalls int
	jumpOffsets  []int
	fontHistory  []int
	lastMatches  []doc.SearchMatch
	lastActive   int
	textSig      *ui.Signal[string]
}

func newMockPane(tabID workspace.TabID, initial []byte, opts EditorOptions, cb EditorCallbacks) *mockPane {
	sess := doc.NewSession(initial)
	sdoc := syntax.New()
	sdoc.Set(sess.Text())
	return &mockPane{
		tabID:      tabID,
		sess:       sess,
		sdoc:       sdoc,
		cb:         cb,
		sourceMode: opts.SourceMode,
		fontSize:   opts.FontSize,
		lineHeight: opts.LineHeight,
		maxWidth:   opts.MaxWidth,
		dark:       opts.Dark,
		lastActive: -1,
		textSig:    ui.NewSignal(sess.Text()),
	}
}

func (m *mockPane) Render() {
	ui.Column().Label("模拟编辑器").Children(func() {
		ui.Text(func() string { return m.textSig.Get() })
	})
}
func (m *mockPane) Focus()                      { m.mu.Lock(); m.focused = true; m.mu.Unlock() }
func (m *mockPane) Session() *doc.Session       { return m.sess }
func (m *mockPane) SyntaxDoc() *syntax.Document { return m.sdoc }
func (m *mockPane) CanUndo() bool               { return m.sess.CanUndo() }
func (m *mockPane) CanRedo() bool               { return m.sess.CanRedo() }
func (m *mockPane) SourceMode() bool            { m.mu.Lock(); defer m.mu.Unlock(); return m.sourceMode }
func (m *mockPane) ScrollY() float64            { m.mu.Lock(); defer m.mu.Unlock(); return m.scrollY }
func (m *mockPane) SetScrollY(y float64)        { m.mu.Lock(); m.scrollY = y; m.mu.Unlock() }
func (m *mockPane) SetLineHeight(lh float64)    { m.mu.Lock(); m.lineHeight = lh; m.mu.Unlock() }
func (m *mockPane) SetMaxWidth(mw int)          { m.mu.Lock(); m.maxWidth = mw; m.mu.Unlock() }
func (m *mockPane) SetDark(dark bool)           { m.mu.Lock(); m.dark = dark; m.mu.Unlock() }
func (m *mockPane) Dispose()                    { m.mu.Lock(); m.disposed = true; m.mu.Unlock() }
func (m *mockPane) SetFontSize(px int) {
	m.mu.Lock()
	m.fontSize = px
	m.fontHistory = append(m.fontHistory, px)
	m.mu.Unlock()
}
func (m *mockPane) JumpToOffset(offset int) {
	m.mu.Lock()
	m.jumpOffsets = append(m.jumpOffsets, offset)
	m.mu.Unlock()
	m.sess.SetSelection(doc.Selection{Anchor: offset, Head: offset})
}
func (m *mockPane) HighlightMatches(matches []doc.SearchMatch, activeIdx int) {
	m.mu.Lock()
	m.lastMatches = slices.Clone(matches)
	m.lastActive = activeIdx
	m.mu.Unlock()
}
func (m *mockPane) SetSourceMode(source bool) uint64 {
	_, gen, _ := m.sess.ResetForModeSwitch()
	m.mu.Lock()
	m.sourceMode = source
	m.mu.Unlock()
	return gen
}
func (m *mockPane) FlushIME() error {
	m.mu.Lock()
	m.flushCalls++
	m.mu.Unlock()
	_, committed, err := m.sess.FlushComposition()
	if err != nil {
		return err
	}
	if committed {
		m.sync()
	}
	return nil
}
func (m *mockPane) Undo() bool {
	if _, ok := m.sess.Undo(); ok {
		m.sync()
		return true
	}
	return false
}
func (m *mockPane) Redo() bool {
	if _, ok := m.sess.Redo(); ok {
		m.sync()
		return true
	}
	return false
}
func (m *mockPane) RestoreDraft(rawDraft []byte) error {
	m.mu.Lock()
	m.restoreCalls++
	m.mu.Unlock()
	if _, err := m.sess.ApplyDraftRestore(rawDraft, doc.Selection{}); err != nil {
		return err
	}
	m.sync()
	return nil
}
func (m *mockPane) ReloadFromDisk(rawDisk []byte) error {
	norm := doc.NewBufferFromDisk(rawDisk).Text()
	if _, _, err := m.sess.ReconcileSourceText(norm, doc.Selection{}, doc.OriginRemote); err != nil {
		return err
	}
	m.sess.MarkSaved()
	m.sync()
	return nil
}
func (m *mockPane) InsertText(text string) error {
	sel := m.sess.Selection()
	from, to := sel.Ordered()
	caret := from + len(text)
	if _, err := m.sess.Apply([]doc.ByteEdit{{Start: from, End: to, Text: text}}, doc.Selection{Anchor: caret, Head: caret}, doc.OriginCommand); err != nil {
		return err
	}
	m.sync()
	return nil
}
func (m *mockPane) typeEdit(edit doc.ByteEdit) {
	caret := edit.Start + len(edit.Text)
	if _, err := m.sess.Apply([]doc.ByteEdit{edit}, doc.Selection{Anchor: caret, Head: caret}, doc.OriginInput); err != nil {
		panic(err)
	}
	m.sync()
}
func (m *mockPane) sync() {
	m.sdoc.Set(m.sess.Text())
	m.textSig.Set(m.sess.Text())
	if m.cb.OnChange != nil {
		m.cb.OnChange()
	}
}

type mockHost struct {
	mu           sync.Mutex
	openPaths    []string
	savePath     string
	confirmQueue []int
	confirmCalls []ConfirmOptions
	openedURLs   []string
	updateInfo   UpdateInfo
	updateErr    error
	updateCalls  int
	systemDark   bool
	clipboard    string
}

func (h *mockHost) OpenFileDialog(OpenFileDialogOptions) ([]string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.openPaths), nil
}
func (h *mockHost) SaveFileDialog(SaveFileDialogOptions) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.savePath, nil
}
func (h *mockHost) Confirm(opts ConfirmOptions) (int, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.confirmCalls = append(h.confirmCalls, opts)
	if len(h.confirmQueue) == 0 {
		return opts.CancelButton, nil
	}
	next := h.confirmQueue[0]
	h.confirmQueue = h.confirmQueue[1:]
	return next, nil
}
func (h *mockHost) OpenExternalURL(rawURL string) error {
	h.mu.Lock()
	h.openedURLs = append(h.openedURLs, rawURL)
	h.mu.Unlock()
	return nil
}
func (h *mockHost) ReadClipboardText() (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.clipboard, nil
}
func (h *mockHost) WriteClipboardText(text string) error {
	h.mu.Lock()
	h.clipboard = text
	h.mu.Unlock()
	return nil
}
func (h *mockHost) CheckForUpdate(currentVersion string) (UpdateInfo, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.updateCalls++
	return h.updateInfo, h.updateErr
}
func (h *mockHost) IsSystemDark() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.systemDark
}

func newTestApp(t *testing.T, opts ...func(*Config)) (*App, *mockHost, string) {
	t.Helper()
	dir := t.TempDir()
	cfgDir := filepath.Join(dir, "config")
	host := &mockHost{
		updateInfo: UpdateInfo{
			Available:     true,
			LatestVersion: "v0.2.0",
			Summary:       "发现新版本 v0.2.0",
		},
	}
	cfg := Config{
		ConfigDir:            cfgDir,
		AppVersion:           "0.1.0-poc",
		Host:                 host,
		AutoSaveInterval:     -1,
		ExternalPollInterval: -1,
		NewEditor: func(id workspace.TabID, initial []byte, eo EditorOptions, cb EditorCallbacks) EditorPane {
			return newMockPane(id, initial, eo, cb)
		},
	}
	for _, fn := range opts {
		fn(&cfg)
	}
	a, err := NewApp(cfg)
	if err != nil {
		t.Fatalf("NewApp: %v", err)
	}
	return a, host, dir
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func Test1_TopBarLongFilenameAndUpdateButtonSimultaneouslyVisible(t *testing.T) {
	a, host, dir := newTestApp(t)
	longName := strings.Repeat("超长文档标题_LongDocumentName_", 5) + ".md"
	longPath := filepath.Join(dir, longName)
	if err := os.WriteFile(longPath, []byte("# Title\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := a.OpenFile(longPath); err != nil {
		t.Fatal(err)
	}

	if th := a.themePeek(); th.MacTrafficLightInsetLeft != 86 {
		t.Fatalf("expected MacTrafficLightInsetLeft=86, got %v", th.MacTrafficLightInsetLeft)
	}

	tt := ui.NewTester(a.BuildRootView(), 720, 480)
	t.Cleanup(tt.Close)

	titleRect, ok := tt.Find(longName)
	if !ok {
		t.Fatalf("expected topbar filename %q to be rendered", longName)
	}
	updateRect, ok := tt.Find("版本更新")
	if !ok {
		t.Fatalf("expected update button to be rendered")
	}

	if titleRect.W <= 0 || updateRect.W <= 0 {
		t.Fatalf("unexpected zero-width bounds: title=%+v update=%+v", titleRect, updateRect)
	}
	if titleRect.X+titleRect.W > updateRect.X {
		t.Fatalf("filename overlapped update button: title=%+v update=%+v", titleRect, updateRect)
	}
	if updateRect.X+updateRect.W > 720 {
		t.Fatalf("update button clipped outside window width: %+v", updateRect)
	}

	if err := tt.Click("版本更新"); err != nil {
		t.Fatalf("click update button: %v", err)
	}
	if host.updateCalls != 1 {
		t.Fatalf("expected 1 CheckForUpdate call, got %d", host.updateCalls)
	}
	if !tt.HasText("更新 v0.2.0") {
		t.Fatalf("expected update button label to reflect new version, got %v", tt.Texts())
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Fatalf("unexpected untracked reads: %v", u)
	}
}

func Test2_SidebarModeToggleTreeGuidesAndOutlineJump(t *testing.T) {
	a, _, dir := newTestApp(t)
	ws := filepath.Join(dir, "ws")
	if err := os.MkdirAll(filepath.Join(ws, "alpha", "nested"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(ws, "zeta"), 0o755); err != nil {
		t.Fatal(err)
	}
	mainDoc := filepath.Join(ws, "alpha", "nested", "guide.md")
	if err := os.WriteFile(mainDoc, []byte("# 第一章\n\n## 第二节\n\n正文内容"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ws, "zeta", "tail.md"), []byte("# Tail"), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := a.SetWorkspaceRoot(ws); err != nil {
		t.Fatal(err)
	}
	if _, err := a.OpenFile(mainDoc); err != nil {
		t.Fatal(err)
	}

	tt := ui.NewTester(a.BuildRootView(), 960, 600)
	t.Cleanup(tt.Close)

	if !tt.HasExactText("文件树") {
		t.Fatalf("expected centered sidebar title '文件树', got %v", tt.Texts())
	}

	// Expand alpha -> nested so FlattenVisible generates multi-level Guides.
	if err := tt.Click("树节点 alpha"); err != nil {
		t.Fatalf("expand alpha: %v", err)
	}
	if err := tt.Click("树节点 nested"); err != nil {
		t.Fatalf("expand nested: %v", err)
	}
	if !tt.HasExactText("guide.md") {
		t.Fatalf("expected nested guide.md visible after expanding, texts=%v", tt.Texts())
	}

	rows := a.treeRowsSig.Peek()
	foundMultiGuide := false
	for _, r := range rows {
		if r.Node != nil && r.Node.Name == "guide.md" && len(r.Guides) == 3 && r.Guides[1] {
			foundMultiGuide = true
		}
	}
	if !foundMultiGuide {
		t.Fatalf("expected multi-level Guides on guide.md row, rows=%+v", rows)
	}

	// Single icon button switches "files" -> "outline" and updates centered title.
	if err := tt.Click("切换侧栏模式"); err != nil {
		t.Fatalf("toggle sidebar mode: %v", err)
	}
	if a.sidebarModeSig.Peek() != settings.SidebarOutline || !tt.HasExactText("大纲") {
		t.Fatalf("expected sidebar mode 'outline' and title '大纲', mode=%q", a.sidebarModeSig.Peek())
	}

	// Clicking an outline item calls JumpToOffset on the active pane.
	if err := tt.Click("大纲项 第二节"); err != nil {
		t.Fatalf("click outline item: %v", err)
	}
	pane := a.ActivePane().(*mockPane)
	if len(pane.jumpOffsets) == 0 || pane.jumpOffsets[len(pane.jumpOffsets)-1] == 0 {
		t.Fatalf("expected JumpToOffset > 0 for second heading, got %v", pane.jumpOffsets)
	}

	// Toggle back to "files".
	if err := tt.Click("切换侧栏模式"); err != nil {
		t.Fatalf("toggle sidebar mode back: %v", err)
	}
	if a.sidebarModeSig.Peek() != settings.SidebarFiles || !tt.HasExactText("文件树") {
		t.Fatalf("expected sidebar mode 'files', mode=%q", a.sidebarModeSig.Peek())
	}
}

func Test3_CloseTabStrictlyByTabIDDirtyAndBackground(t *testing.T) {
	a, host, dir := newTestApp(t)
	fileA := filepath.Join(dir, "a.md")
	fileB := filepath.Join(dir, "b.md")
	origA := []byte("# Disk A\n")
	if err := os.WriteFile(fileA, origA, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fileB, []byte("# Disk B\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	origSHA := sha256Hex(origA)

	tabA, err := a.OpenFile(fileA)
	if err != nil {
		t.Fatal(err)
	}
	tabB, err := a.OpenFile(fileB)
	if err != nil {
		t.Fatal(err)
	}

	// Make background tabA dirty while active tabB is clean.
	paneA := a.Pane(tabA.ID).(*mockPane)
	paneA.typeEdit(doc.ByteEdit{Start: len(paneA.sess.Text()), End: len(paneA.sess.Text()), Text: "dirty edit"})
	if a.ActiveTabID() != tabB.ID {
		t.Fatalf("expected active tabB, got %v", a.ActiveTabID())
	}

	// Closing background dirty tabA must prompt 3-way confirm; Cancel leaves tab open & disk untouched.
	host.mu.Lock()
	host.confirmQueue = []int{2} // 取消
	host.mu.Unlock()
	if closed := a.CloseTab(tabA.ID); closed {
		t.Fatalf("expected CloseTab(tabA) cancelled")
	}
	if len(host.confirmCalls) != 1 || len(host.confirmCalls[0].Buttons) != 3 {
		t.Fatalf("expected 3-choice confirm for dirty tabA, got %+v", host.confirmCalls)
	}
	if len(a.Tabs()) != 2 {
		t.Fatalf("expected 2 tabs remaining after cancel, got %d", len(a.Tabs()))
	}
	afterCancelBytes, _ := os.ReadFile(fileA)
	if sha256Hex(afterCancelBytes) != origSHA {
		t.Fatalf("disk SHA256 changed after cancelled close")
	}

	// Now make active tabB dirty and clean tabA (revert), then close background clean tabA.
	paneA.Undo()
	paneB := a.Pane(tabB.ID).(*mockPane)
	paneB.typeEdit(doc.ByteEdit{Start: len(paneB.sess.Text()), End: len(paneB.sess.Text()), Text: "active dirty"})
	_ = a.SelectTab(tabB.ID)

	prevConfirmCount := len(host.confirmCalls)
	if closed := a.CloseTab(tabA.ID); !closed {
		t.Fatalf("expected background clean tabA to close without prompt even when active tabB is dirty")
	}
	if len(host.confirmCalls) != prevConfirmCount {
		t.Fatalf("expected no confirm dialog when closing clean background tab")
	}
	if a.ActiveTabID() != tabB.ID {
		t.Fatalf("expected active tabB to remain unchanged, got %v", a.ActiveTabID())
	}
	if !paneA.disposed {
		t.Fatalf("expected closed tabA pane to be disposed")
	}
}

func Test4_OptimisticSaveExternalConflictAndTouchMtimeNoFalseBanner(t *testing.T) {
	a, _, dir := newTestApp(t)
	filePath := filepath.Join(dir, "conflict.md")
	if err := os.WriteFile(filePath, []byte("initial content\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	tab, err := a.OpenFile(filePath)
	if err != nil {
		t.Fatal(err)
	}

	tt := ui.NewTester(a.BuildRootView(), 900, 600)
	t.Cleanup(tt.Close)

	// 1. Touch mtime only: DetectExternalChange reports ChangeNone -> NO banner.
	future := time.Now().Add(5 * time.Second)
	if err := os.Chtimes(filePath, future, future); err != nil {
		t.Fatal(err)
	}
	a.CheckExternalChanges()
	tt.Frame()
	if a.conflictSig.Peek().Active || tt.HasText("外部变更冲突") || tt.HasText("已被外部修改") {
		t.Fatalf("mtime-only touch must not trigger conflict banner")
	}

	// 2. Edit locally, then modify disk externally -> SaveTab returns ErrExternalConflict,
	//    shows conflict banner, and leaves external disk bytes untouched.
	pane := a.Pane(tab.ID).(*mockPane)
	pane.typeEdit(doc.ByteEdit{Start: 0, End: 0, Text: "local edit\n"})

	externalBytes := []byte("external process wrote this!\n")
	if err := os.WriteFile(filePath, externalBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	extSHA := sha256Hex(externalBytes)

	saved, saveErr := a.SaveTab(tab.ID)
	tt.Frame()
	if saved || !errors.Is(saveErr, storage.ErrExternalConflict) {
		t.Fatalf("expected ErrExternalConflict, got saved=%v err=%v", saved, saveErr)
	}
	if !a.conflictSig.Peek().Active || !tt.HasText("覆盖磁盘") || !tt.HasText("重新加载") {
		t.Fatalf("expected conflict banner with reload/overwrite actions, texts=%v", tt.Texts())
	}
	diskNow, _ := os.ReadFile(filePath)
	if sha256Hex(diskNow) != extSHA {
		t.Fatalf("disk file must remain untouched on ErrExternalConflict")
	}

	// 3. Click "覆盖磁盘" -> writes local bytes and clears conflict banner.
	if err := tt.Click("覆盖磁盘"); err != nil {
		t.Fatalf("click overwrite disk: %v", err)
	}
	diskAfter, _ := os.ReadFile(filePath)
	if string(diskAfter) != "local edit\ninitial content\n" {
		t.Fatalf("expected overwritten disk content, got %q", string(diskAfter))
	}
	if a.conflictSig.Peek().Active {
		t.Fatalf("expected conflict banner cleared after overwrite")
	}
}

func Test5_DraftStoreAndSessionStoreSeparationAndRestoreDraft(t *testing.T) {
	a, _, dir := newTestApp(t)
	filePath := filepath.Join(dir, "doc.md")
	if err := os.WriteFile(filePath, []byte("disk v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	tab, err := a.OpenFile(filePath)
	if err != nil {
		t.Fatal(err)
	}
	pane := a.Pane(tab.ID).(*mockPane)
	pane.SetScrollY(128.5)
	pane.SetSourceMode(true)
	_, _ = a.tabs.SetSourceMode(tab.ID, true)
	pane.typeEdit(doc.ByteEdit{Start: len(pane.sess.Text()), End: len(pane.sess.Text()), Text: " + draft"})

	if err := a.SaveSessionSnapshot(); err != nil {
		t.Fatalf("SaveSessionSnapshot: %v", err)
	}

	// Verify strict separation of DraftStore and SessionStore on disk.
	if a.draftStore.Dir() == filepath.Dir(a.sessionStore.Path()) {
		t.Fatalf("DraftStore and SessionStore must not share directory")
	}
	drafts, err := a.draftStore.List()
	if err != nil || len(drafts) != 1 {
		t.Fatalf("expected 1 saved draft, got %d err=%v", len(drafts), err)
	}
	if _, statErr := os.Stat(a.sessionStore.Path()); statErr != nil {
		t.Fatalf("expected session.json on disk: %v", statErr)
	}

	// Boot a fresh App with the same ConfigDir and run Startup() -> RestoreSession().
	a2, _, _ := newTestApp(t, func(c *Config) {
		c.ConfigDir = a.cfg.ConfigDir
	})
	if err := a2.Startup(); err != nil {
		t.Fatalf("Startup restore: %v", err)
	}
	if len(a2.Tabs()) != 1 {
		t.Fatalf("expected 1 restored tab, got %d", len(a2.Tabs()))
	}
	restoredPane := a2.ActivePane().(*mockPane)
	if restoredPane.restoreCalls != 1 {
		t.Fatalf("expected RestoreDraft called once, got %d", restoredPane.restoreCalls)
	}
	if restoredPane.sess.Text() != "disk v1 + draft" {
		t.Fatalf("expected restored draft text, got %q", restoredPane.sess.Text())
	}
	if !restoredPane.SourceMode() || restoredPane.ScrollY() != 128.5 {
		t.Fatalf("expected sourceMode=true scrollY=128.5, got %v %v", restoredPane.SourceMode(), restoredPane.ScrollY())
	}
	// Draft restore is 1-step undoable back to disk text.
	if !restoredPane.Undo() || restoredPane.sess.Text() != "disk v1" {
		t.Fatalf("expected 1-step undo back to disk v1, got %q", restoredPane.sess.Text())
	}
}

func Test6_FindReplaceLiveCountInvalidRegexAndStaleMatchGuard(t *testing.T) {
	a, _, _ := newTestApp(t)
	tab := a.NewTab()
	pane := a.Pane(tab.ID).(*mockPane)
	pane.typeEdit(doc.ByteEdit{Start: 0, End: 0, Text: "foo bar foo baz foo"})
	// Place cursor at offset 2 and verify live search does not move it.
	pane.sess.SetSelection(doc.Selection{Anchor: 2, Head: 2})

	tt := ui.NewTester(a.BuildRootView(), 900, 600)
	t.Cleanup(tt.Close)

	a.OpenFind()
	a.SetFindQuery("foo")
	tt.Frame()

	if a.findStatusSig.Peek() != "1 / 3" || !tt.HasExactText("1 / 3") {
		t.Fatalf("expected live match count '1 / 3', got %q", a.findStatusSig.Peek())
	}
	if sel := pane.sess.Selection(); sel.Head != 2 {
		t.Fatalf("live search must not steal cursor, got head=%d", sel.Head)
	}

	// Invalid regex displays explicit error message.
	a.ToggleRegex()
	a.SetFindQuery("[unclosed")
	tt.Frame()
	if !tt.HasText("正则表达式语法错误") {
		t.Fatalf("expected invalid regex error prompt, texts=%v", tt.Texts())
	}

	// Guarded ReplaceMatch returns ErrStaleMatch and leaves text untouched.
	a.ToggleRegex()
	a.SetFindQuery("foo")
	a.SetReplaceText("qux")
	matches := a.FindMatches()
	if len(matches) != 3 {
		t.Fatalf("expected 3 matches, got %d", len(matches))
	}
	stale := matches[1]

	// Mutate underlying text at stale match position so expected bytes no longer match.
	pane.typeEdit(doc.ByteEdit{Start: stale.Start, End: stale.End, Text: "xyz"})
	beforeReplace := pane.sess.Text()
	err := a.ReplaceMatch(stale)
	if !errors.Is(err, doc.ErrStaleMatch) {
		t.Fatalf("expected ErrStaleMatch, got %v", err)
	}
	if pane.sess.Text() != beforeReplace {
		t.Fatalf("stale replace must have zero side effects, got %q", pane.sess.Text())
	}
	tt.Frame()
	if !tt.HasText("已过时") {
		t.Fatalf("expected stale match notification, texts=%v", tt.Texts())
	}
}

func Test7_EscapeStackTopOnlyAndInputConsumed(t *testing.T) {
	a, _, _ := newTestApp(t)
	a.NewTab()

	tt := ui.NewTester(a.BuildRootView(), 900, 600)
	t.Cleanup(tt.Close)

	a.OpenReplace()
	a.OpenSettings()
	tt.Frame()

	wantOrder := []workspace.OverlayID{workspace.OverlayFind, workspace.OverlayReplace, workspace.OverlaySettings}
	if !slices.Equal(a.OpenOverlays(), wantOrder) {
		t.Fatalf("expected overlay stack %v, got %v", wantOrder, a.OpenOverlays())
	}

	// inputConsumed == true closes nothing.
	if closed, handled := a.HandleEscape(true); !handled || closed != "" {
		t.Fatalf("expected HandleEscape(true) to consume without closing, got (%q, %v)", closed, handled)
	}
	if !slices.Equal(a.OpenOverlays(), wantOrder) {
		t.Fatalf("overlay stack changed despite inputConsumed=true: %v", a.OpenOverlays())
	}

	// First Escape pops only Settings.
	if closed, _ := a.HandleEscape(false); closed != workspace.OverlaySettings {
		t.Fatalf("expected Settings popped first, got %q", closed)
	}
	tt.Frame()
	if a.settingsOpenSig.Peek() || !a.replaceOpenSig.Peek() || !a.findOpenSig.Peek() {
		t.Fatalf("expected only Settings closed")
	}

	// Second Escape (via Tester.Key) pops only Replace.
	tt.Key(0, ui.KeyEscape)
	if a.replaceOpenSig.Peek() || !a.findOpenSig.Peek() {
		t.Fatalf("expected Replace popped second while Find remains open")
	}

	// Third Escape pops Find.
	tt.Key(0, ui.KeyEscape)
	if a.findOpenSig.Peek() || len(a.OpenOverlays()) != 0 {
		t.Fatalf("expected Find popped last and stack empty, stack=%v", a.OpenOverlays())
	}
}

func Test8_SettingsSingleTitleSharedFontSizeGlassAndAIMCP(t *testing.T) {
	a, _, dir := newTestApp(t)
	tab1 := a.NewTab()
	tab2 := a.NewTab()
	_, _ = a.tabs.SetSourceMode(tab2.ID, true)
	a.Pane(tab2.ID).SetSourceMode(true)
	_ = dir

	tt := ui.NewTester(a.BuildRootView(), 1000, 720)
	t.Cleanup(tt.Close)

	// Verify initial native glass is active on sidebar.
	tt.SetNativeGlass(true)
	a.OpenSettings()
	tt.Frame()

	texts := tt.Texts()
	exactTitleCount := 0
	substrTitleCount := 0
	for _, txt := range texts {
		if txt == "设置" {
			exactTitleCount++
		}
		if strings.Contains(txt, "设置") {
			substrTitleCount++
		}
	}
	if exactTitleCount != 1 || substrTitleCount != 1 {
		t.Fatalf("expected '设置' title to appear strictly once, exact=%d substr=%d texts=%v", exactTitleCount, substrTitleCount, texts)
	}

	// Verify AI group + MCP local connection settings + StyleProfileOptIn default false.
	if a.Settings().AI.StyleProfileOptIn {
		t.Fatalf("StyleProfileOptIn must default to false")
	}
	for _, want := range []string{"外观与排版", "编辑与保存", "AI", "MCP 本地连接", "启用本地 MCP 服务", "MCP 监听地址", "允许 MCP 导出文档"} {
		if !tt.HasText(want) {
			t.Fatalf("expected settings text %q, got %v", want, texts)
		}
	}

	// Stepper + / - changes font size by 1 px and broadcasts to BOTH WYSIWYG and Source panes.
	baseSize := a.Settings().FontSize
	if err := tt.Click("增大字号"); err != nil {
		t.Fatalf("click + font size: %v", err)
	}
	if got := a.Settings().FontSize; got != baseSize+1 {
		t.Fatalf("expected fontSize %d, got %d", baseSize+1, got)
	}
	p1 := a.Pane(tab1.ID).(*mockPane)
	p2 := a.Pane(tab2.ID).(*mockPane)
	if p1.fontSize != baseSize+1 || p2.fontSize != baseSize+1 {
		t.Fatalf("expected both WYSIWYG and Source panes updated to %d, got %d / %d", baseSize+1, p1.fontSize, p2.fontSize)
	}
	if err := tt.Click("减小字号"); err != nil {
		t.Fatalf("click - font size: %v", err)
	}
	if p1.fontSize != baseSize || p2.fontSize != baseSize {
		t.Fatalf("expected both panes back to %d, got %d / %d", baseSize, p1.fontSize, p2.fontSize)
	}

	// Toggle Liquid Glass switch off -> updates settings and MaterialFunc.
	if !a.Settings().LiquidGlassEnabled {
		t.Fatalf("expected LiquidGlassEnabled=true initially")
	}
	if err := tt.Click("液态玻璃侧栏开关"); err != nil {
		t.Fatalf("click liquid glass switch: %v", err)
	}
	if a.Settings().LiquidGlassEnabled || a.liquidGlassSig.Peek() {
		t.Fatalf("expected LiquidGlassEnabled=false after toggle")
	}

	// Verify settings persisted to disk.
	reloaded, err := settings.NewStore(filepath.Join(a.cfg.ConfigDir, "settings.json")).Load()
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.LiquidGlassEnabled {
		t.Fatalf("expected persisted LiquidGlassEnabled=false")
	}
}

func Test9_MenuTemplateNoRoleUndoRedoAndNoAIEntry(t *testing.T) {
	a, _, _ := newTestApp(t)
	tab := a.NewTab()
	pane := a.Pane(tab.ID).(*mockPane)

	tpl, handles := a.BuildMenuTemplate()

	var walk func(items []*mygo.MenuItem)
	walk = func(items []*mygo.MenuItem) {
		for _, it := range items {
			if it.Role == mygo.RoleUndo || it.Role == mygo.RoleRedo || it.Role == mygo.RoleEditMenu {
				t.Fatalf("menu item %q uses forbidden role %q", it.Label, it.Role)
			}
			upper := strings.ToUpper(it.Label)
			if strings.Contains(upper, "AI") || strings.Contains(upper, "MCP") || strings.Contains(upper, "COPILOT") {
				t.Fatalf("main menu must not expose unready AI entry %q", it.Label)
			}
			if len(it.Submenu) > 0 {
				walk(it.Submenu)
			}
		}
	}
	walk(tpl)

	// Initially Disabled = true for both Undo and Redo.
	if !handles.UndoItem.Disabled || !handles.RedoItem.Disabled {
		t.Fatalf("expected undo/redo initially disabled, got undoDisabled=%v redoDisabled=%v", handles.UndoItem.Disabled, handles.RedoItem.Disabled)
	}

	// Edit -> Undo enabled, Redo disabled.
	pane.typeEdit(doc.ByteEdit{Start: 0, End: 0, Text: "hello"})
	if handles.UndoItem.Disabled || !handles.RedoItem.Disabled {
		t.Fatalf("expected undo enabled & redo disabled after edit, got undoDisabled=%v redoDisabled=%v", handles.UndoItem.Disabled, handles.RedoItem.Disabled)
	}

	// Trigger Undo menu Click -> Undo disabled, Redo enabled.
	handles.UndoItem.Click(handles.UndoItem, nil)
	if pane.sess.Text() != "" {
		t.Fatalf("expected empty text after undo click, got %q", pane.sess.Text())
	}
	if !handles.UndoItem.Disabled || handles.RedoItem.Disabled {
		t.Fatalf("expected undo disabled & redo enabled after undo, got undoDisabled=%v redoDisabled=%v", handles.UndoItem.Disabled, handles.RedoItem.Disabled)
	}

	// Trigger Redo menu Click -> text restored.
	handles.RedoItem.Click(handles.RedoItem, nil)
	if pane.sess.Text() != "hello" {
		t.Fatalf("expected 'hello' after redo click, got %q", pane.sess.Text())
	}
}

func Test10_DropClassifierSharedHoverAndActualDropWithImageDirConfirm(t *testing.T) {
	a, host, dir := newTestApp(t)
	docDir := filepath.Join(dir, "notes")
	if err := os.MkdirAll(docDir, 0o755); err != nil {
		t.Fatal(err)
	}
	docPath := filepath.Join(docDir, "main.md")
	if err := os.WriteFile(docPath, []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	dropMD := filepath.Join(dir, "opened.md")
	if err := os.WriteFile(dropMD, []byte("# Dropped MD"), 0o644); err != nil {
		t.Fatal(err)
	}
	imgSrc := filepath.Join(dir, "pic with spaces.png")
	if err := os.WriteFile(imgSrc, []byte("PNGDATA"), 0o644); err != nil {
		t.Fatal(err)
	}

	mainTab, err := a.OpenFile(docPath)
	if err != nil {
		t.Fatal(err)
	}

	tt := ui.NewTester(a.BuildRootView(), 900, 600)
	t.Cleanup(tt.Close)

	// 1. Hover + drop rejected on mixed/unsupported files.
	rejectPaths := []string{dropMD, imgSrc}
	prev := a.PreviewDrop(rejectPaths)
	tt.Frame()
	if prev.Action != workspace.DropReject || !tt.HasText("不能同时拖入") {
		t.Fatalf("expected hover reject banner, got %+v texts=%v", prev, tt.Texts())
	}
	dropDec := a.HandleDrop(rejectPaths)
	tt.Frame()
	if dropDec.Action != workspace.DropReject || dropDec.Reason != prev.Reason {
		t.Fatalf("hover and drop verdicts diverged: hover=%+v drop=%+v", prev, dropDec)
	}

	// 2. Image drop with missing images/ dir: cancel has ZERO side effects.
	_ = a.SelectTab(mainTab.ID)
	imgPrev := a.PreviewDrop([]string{imgSrc})
	tt.Frame()
	if imgPrev.Action != workspace.DropInsertImage || !tt.HasText("插入 1 张图片") {
		t.Fatalf("expected image hover banner, got %+v texts=%v", imgPrev, tt.Texts())
	}
	host.mu.Lock()
	host.confirmQueue = []int{1} // 取消
	host.mu.Unlock()
	a.HandleDrop([]string{imgSrc})
	tt.Frame()

	imagesDir := filepath.Join(docDir, "images")
	if _, statErr := os.Stat(imagesDir); !os.IsNotExist(statErr) {
		t.Fatalf("cancelling image dir dialog must not create %s", imagesDir)
	}
	if a.Pane(mainTab.ID).Session().Text() != "hello" {
		t.Fatalf("cancelling image drop must not mutate document")
	}

	// 3. Confirm creation -> creates images/, copies image, wraps space path in <...>.
	host.mu.Lock()
	host.confirmQueue = []int{0} // 创建并插入
	host.mu.Unlock()
	a.HandleDrop([]string{imgSrc})
	if _, statErr := os.Stat(filepath.Join(imagesDir, "pic with spaces.png")); statErr != nil {
		t.Fatalf("expected copied image in images/: %v", statErr)
	}
	if txt := a.Pane(mainTab.ID).Session().Text(); !strings.Contains(txt, "![](<images/pic with spaces.png>)") {
		t.Fatalf("expected formatted relative image markdown, got %q", txt)
	}

	// 4. Native ui.Tester DropData with .md file opens dropped markdown file.
	fd, err := transfer.FileData(dropMD)
	if err != nil {
		t.Fatal(err)
	}
	if op := tt.DropData(ui.Point{X: 450, Y: 300}, fd, transfer.Copy); op != transfer.Copy {
		t.Fatalf("expected DropData to accept FileData, got %v", op)
	}
	if len(a.Tabs()) != 2 {
		t.Fatalf("expected dropped .md file opened in new tab, tabs=%d", len(a.Tabs()))
	}
}

func Test11_OpenFileQueueDedupFIFOAndUnreadableErrorBanner(t *testing.T) {
	a, _, dir := newTestApp(t)
	f1 := filepath.Join(dir, "first.md")
	f2 := filepath.Join(dir, "second.md")
	missing := filepath.Join(dir, "missing.md")
	if err := os.WriteFile(f1, []byte("# First"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f2, []byte("# Second"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Enqueue before window is ready, including duplicate path via non-clean form.
	a.EnqueueOpenFiles(f1, f2, f1+string(filepath.Separator)+"../first.md", missing)
	if qLen := a.QueuedOpenFilesLen(); qLen != 3 {
		t.Fatalf("expected deduplicated queue len=3, got %d", qLen)
	}

	tt := ui.NewTester(a.BuildRootView(), 900, 600)
	t.Cleanup(tt.Close)

	// Window becomes ready -> Startup drains queue in FIFO order and surfaces error for missing.
	err := a.Startup()
	tt.Frame()
	if err == nil {
		t.Fatalf("expected error returned for unreadable file")
	}
	if a.QueuedOpenFilesLen() != 0 {
		t.Fatalf("expected queue emptied after Startup, got %d", a.QueuedOpenFilesLen())
	}
	tabs := a.Tabs()
	if len(tabs) != 2 || tabs[0].FilePath != f1 || tabs[1].FilePath != f2 {
		t.Fatalf("expected FIFO tabs [first.md, second.md], got %+v", tabs)
	}
	if !a.bannerSig.Peek().Visible || !tt.HasText("无法打开文件 missing.md") {
		t.Fatalf("expected clear error banner for unreadable file, texts=%v", tt.Texts())
	}
}

func Test12_AutoSaveFlushIMEAndSkipConflict(t *testing.T) {
	a, _, dir := newTestApp(t)
	filePath := filepath.Join(dir, "autosave.md")
	if err := os.WriteFile(filePath, []byte("base"), 0o644); err != nil {
		t.Fatal(err)
	}
	tab, err := a.OpenFile(filePath)
	if err != nil {
		t.Fatal(err)
	}
	pane := a.Pane(tab.ID).(*mockPane)
	// Start IME composition without committing yet, and mark dirty.
	pane.typeEdit(doc.ByteEdit{Start: 4, End: 4, Text: "!"})
	if err := pane.sess.SetMarkedText(5, 5, "中文", 6, 6); err != nil {
		t.Fatal(err)
	}

	// Ensure AutoSaveDelayMs has elapsed.
	a.UpdateSettings(func(st *settings.Settings) {
		st.AutoSave = true
		st.AutoSaveDelayMs = 300
	})
	a.RunAutoSaveTick(time.Now().Add(time.Second))

	if pane.flushCalls == 0 {
		t.Fatalf("expected AutoSave to call FlushIME")
	}
	diskNow, _ := os.ReadFile(filePath)
	if string(diskNow) != "base!中文" {
		t.Fatalf("expected flushed IME committed on autosave, got %q", string(diskNow))
	}

	// Simulate external modification + conflict banner -> AutoSave must NOT overwrite.
	pane.typeEdit(doc.ByteEdit{Start: len(pane.sess.Text()), End: len(pane.sess.Text()), Text: " local"})
	if err := os.WriteFile(filePath, []byte("external change"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, _ = a.SaveTab(tab.ID)
	if !a.conflictSig.Peek().Active {
		t.Fatalf("expected active conflict")
	}
	a.RunAutoSaveTick(time.Now().Add(2 * time.Second))
	diskStill, _ := os.ReadFile(filePath)
	if string(diskStill) != "external change" {
		t.Fatalf("AutoSave must not overwrite conflicted file, got %q", string(diskStill))
	}
}

func Test13_LinkClickFragmentExternalAndSymlinkEscapeGuard(t *testing.T) {
	a, host, dir := newTestApp(t)
	ws := filepath.Join(dir, "vault")
	outside := filepath.Join(dir, "secret.md")
	if err := os.MkdirAll(ws, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(outside, []byte("# Secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	mainDoc := filepath.Join(ws, "index.md")
	targetDoc := filepath.Join(ws, "子文档.md")
	if err := os.WriteFile(mainDoc, []byte("# 标题一\n\n## 目标章节\n\n正文"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(targetDoc, []byte("# 子文档"), 0o644); err != nil {
		t.Fatal(err)
	}
	escapeLink := filepath.Join(ws, "escape.md")
	if err := os.Symlink(outside, escapeLink); err != nil {
		t.Skipf("symlink not supported: %v", err)
	}

	tab, err := a.OpenFile(mainDoc)
	if err != nil {
		t.Fatal(err)
	}

	// 1. #fragment jumps to heading offset.
	if err := a.HandleLinkClick(tab.ID, "#目标章节"); err != nil {
		t.Fatal(err)
	}
	pane := a.Pane(tab.ID).(*mockPane)
	if len(pane.jumpOffsets) == 0 || pane.jumpOffsets[len(pane.jumpOffsets)-1] == 0 {
		t.Fatalf("expected #fragment to jump to heading offset")
	}

	// 2. https:// opens via PlatformHost.OpenExternalURL.
	if err := a.HandleLinkClick(tab.ID, "https://example.com/docs"); err != nil {
		t.Fatal(err)
	}
	if len(host.openedURLs) != 1 || host.openedURLs[0] != "https://example.com/docs" {
		t.Fatalf("expected external URL opened, got %v", host.openedURLs)
	}

	// 3. Symlink escape is rejected with ErrSymlinkEscape and never opened.
	err = a.HandleLinkClick(tab.ID, "escape.md")
	if !errors.Is(err, storage.ErrSymlinkEscape) {
		t.Fatalf("expected ErrSymlinkEscape, got %v", err)
	}
	if len(a.Tabs()) != 1 {
		t.Fatalf("escaped symlink must not open a tab")
	}

	// 4. Safe relative CJK path opens cleanly.
	if err := a.HandleLinkClick(tab.ID, "子文档.md"); err != nil {
		t.Fatal(err)
	}
	if len(a.Tabs()) != 2 {
		t.Fatalf("expected safe relative .md opened, tabs=%d", len(a.Tabs()))
	}
}

// Test14_SidebarLiquidGlassHotToggleWithoutRestart pins the sidebar material
// switch: turning the liquid-glass setting off must remove the system glass
// (and its hole in the frame) in the same process, and back on must put it
// back, with the sidebar's content intact either way.
//
// MyGo's Element.NativeGlass sets x.draw to OpHole and drops the
// NSGlassEffectView only in x.gone, which the node's removal runs; a
// MaterialFunc going back to nil clears just x.material. So the sidebar draws
// its two materials as two elements switched by ui.Show, and this test reads
// the frame the way the compositor does: a hole clears its pixels, a solid
// fill paints them.
func Test14_SidebarLiquidGlassHotToggleWithoutRestart(t *testing.T) {
	a, _, dir := newTestApp(t)
	ws := filepath.Join(dir, "ws")
	if err := os.MkdirAll(ws, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ws, "alpha.md"), []byte("# Alpha\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := a.SetWorkspaceRoot(ws); err != nil {
		t.Fatal(err)
	}
	a.OpenFile(filepath.Join(ws, "alpha.md"))

	tt := ui.NewTester(a.BuildRootView(), 1000, 720)
	t.Cleanup(tt.Close)
	// The tester's window draws no system glass as it opens: turn it on, then
	// build the sidebar again (its two materials are two elements, so closing
	// and opening it makes a new one) and read the frame from there on.
	tt.SetNativeGlass(true)
	if err := tt.Click("切换侧栏"); err != nil {
		t.Fatalf("hide the sidebar: %v", err)
	}
	if err := tt.Click("切换侧栏"); err != nil {
		t.Fatalf("show the sidebar: %v", err)
	}

	sidebarRect, ok := tt.Find("左侧栏")
	if !ok {
		t.Fatalf("expected the sidebar column to be rendered, texts=%v", tt.Texts())
	}
	// A point low in the sidebar's empty area: below the tree rows, clear of
	// the header and the buttons.
	probeX, probeY := int(sidebarRect.X+sidebarRect.W/2), int(sidebarRect.Y+sidebarRect.H-40)
	sampleAlpha := func() uint8 {
		img := tt.Image()
		return img.Pix[img.PixOffset(probeX, probeY)+3]
	}
	if !a.Settings().LiquidGlassEnabled {
		t.Fatalf("expected the liquid glass setting on at start")
	}
	if got := sampleAlpha(); got != 0 {
		t.Fatalf("native glass on: sidebar pixel at (%d,%d) alpha = %d, want 0 (the material leaves a hole)", probeX, probeY, got)
	}

	// Off through the settings switch, then close the panel: the same process,
	// no restart.
	a.OpenSettings()
	tt.Frame()
	if err := tt.Click("液态玻璃侧栏开关"); err != nil {
		t.Fatalf("click liquid glass switch off: %v", err)
	}
	if a.Settings().LiquidGlassEnabled || a.liquidGlassSig.Peek() {
		t.Fatalf("expected LiquidGlassEnabled=false after the switch")
	}
	if err := tt.Click("完成"); err != nil {
		t.Fatalf("close the settings panel: %v", err)
	}
	tt.Frame()
	if got := sampleAlpha(); got != 255 {
		t.Fatalf("native glass off: sidebar pixel at (%d,%d) alpha = %d, want 255 (solid fallback painted over the hole)", probeX, probeY, got)
	}
	if !tt.HasExactText("文件树") || !tt.HasText("alpha.md") {
		t.Fatalf("sidebar content must survive the material switch, texts=%v", tt.Texts())
	}

	// Back on, in the same process.
	a.OpenSettings()
	tt.Frame()
	if err := tt.Click("液态玻璃侧栏开关"); err != nil {
		t.Fatalf("click liquid glass switch on: %v", err)
	}
	if !a.Settings().LiquidGlassEnabled || !a.liquidGlassSig.Peek() {
		t.Fatalf("expected LiquidGlassEnabled=true after the switch")
	}
	if err := tt.Click("完成"); err != nil {
		t.Fatalf("close the settings panel: %v", err)
	}
	tt.Frame()
	if got := sampleAlpha(); got != 0 {
		t.Fatalf("native glass back on: sidebar pixel at (%d,%d) alpha = %d, want 0 (the glass mounted again)", probeX, probeY, got)
	}
	if !tt.HasExactText("文件树") || !tt.HasText("alpha.md") {
		t.Fatalf("sidebar content must survive the round trip, texts=%v", tt.Texts())
	}
}

// Test15_SettingsBodyOpensAtItsTop pins the settings panel's first group
// heading against the clip edge: the body scrolls, so a wheel over it must not
// survive into the next open with "外观与排版" cut in half.
func Test15_SettingsBodyOpensAtItsTop(t *testing.T) {
	a, _, _ := newTestApp(t)
	a.NewTab()

	tt := ui.NewTester(a.BuildRootView(), 1180, 760)
	t.Cleanup(tt.Close)

	a.OpenSettings()
	tt.Frame()

	headingBounds := func() (x, y, w, h float32) {
		info, ok := tt.AccessNamed("外观与排版")
		if !ok {
			t.Fatalf("expected the '外观与排版' heading, texts=%v", tt.Texts())
		}
		return info.Bounds.X, info.Bounds.Y, info.Bounds.W, info.Bounds.H
	}
	_, topY, _, fullH := headingBounds()
	if fullH <= 0 {
		t.Fatalf("heading height %v, want the whole heading shown on open", fullH)
	}
	if got := a.settingsScroll.Y(); got != 0 {
		t.Fatalf("settings body scroll = %v on open, want 0", got)
	}

	// Scroll the body: the heading is then clipped by the scroll container, as
	// in the reported screenshot.
	tt.Wheel(ui.Point{X: 590, Y: 400}, 0, 40, false, 0)
	tt.Frame()
	if got := a.settingsScroll.Y(); got <= 0 {
		t.Fatalf("settings body scroll = %v after a wheel of 40 DIP, want it scrolled", got)
	}
	info, ok := tt.AccessNamed("外观与排版")
	if !ok {
		t.Fatalf("expected the '外观与排版' heading after scrolling")
	}
	if !info.Offscreen && info.Bounds.H >= fullH {
		t.Fatalf("expected the heading clipped at the scroll edge after scrolling, still y=%v h=%v (was y=%v h=%v)",
			info.Bounds.Y, info.Bounds.H, topY, fullH)
	}

	// Close and open again: the body starts at its top, the heading whole.
	a.CloseSettings()
	tt.Frame()
	a.OpenSettings()
	tt.Frame()
	if got := a.settingsScroll.Y(); got != 0 {
		t.Fatalf("settings body scroll = %v on reopen, want 0", got)
	}
	if _, y, _, h := headingBounds(); h != fullH || y != topY {
		t.Fatalf("expected the heading whole on reopen, got y=%v h=%v want y=%v h=%v", y, h, topY, fullH)
	}
}
