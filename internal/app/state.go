package app

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/mcp"
	"github.com/wmasfoe/md-editor/internal/settings"
	"github.com/wmasfoe/md-editor/internal/storage"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

const recentFilesFileName = "recent-files.json"

type tabEntry struct {
	id         workspace.TabID
	pane       EditorPane
	diskVer    storage.DiskVersion
	hasDiskVer bool
	draftID    string
	dirtyAt    time.Time
}

// TabViewItem is the reactive view model for one tab in the tab bar.
type TabViewItem struct {
	ID           workspace.TabID
	Title        string
	DisplayTitle string
	FilePath     string
	Dirty        bool
	Active       bool
	SourceMode   bool
}

// ExternalConflictState describes an active non-destructive external change banner.
type ExternalConflictState struct {
	Active  bool
	TabID   workspace.TabID
	Path    string
	Kind    storage.ChangeKind
	Message string
}

// BannerMessage represents a transient error, warning, or info toast/banner.
type BannerMessage struct {
	Visible bool
	Kind    string // "info", "warning", "error"
	Text    string
}

// DropBannerState describes the drag-and-drop hover banner.
type DropBannerState struct {
	Visible      bool
	HasPaths     bool
	PendingLabel string
	Decision     workspace.DropDecision
}

// UpdateState tracks the version check / update indicator in the top bar.
type UpdateState struct {
	Checking      bool
	Available     bool
	LatestVersion string
	ReleaseURL    string
	Summary       string
	Error         string
}

// FindState holds the search/replace overlay state.
type FindState struct {
	Open          bool
	ReplaceOpen   bool
	Query         string
	Replacement   string
	CaseSensitive bool
	WholeWord     bool
	Regex         bool
	Matches       []doc.SearchMatch
	CurrentIndex  int
	RegexError    string
}

// App is the top-level Inkpoint shell controller.
type App struct {
	cfg Config

	mu           sync.Mutex
	tabs         *workspace.TabManager
	entries      map[workspace.TabID]*tabEntry
	settings     settings.Settings
	settingsSt   *settings.Store
	draftStore   *storage.DraftStore
	sessionStore *storage.SessionStore
	recent       *workspace.RecentFiles
	openQueue    *workspace.OpenFileQueue
	overlays     *workspace.OverlayStack

	workspaceRoot string
	treeRoot      *workspace.TreeNode
	expandedDirs  map[string]bool

	windowReady bool
	win         *mygo.Window
	menuHandles *MenuHandles

	find FindState

	// Reactive UI signals.
	settingsSig         *ui.Signal[settings.Settings]
	darkSig             *ui.Signal[bool]
	tabsSig             *ui.Signal[[]TabViewItem]
	activeTabSig        *ui.Signal[workspace.TabID]
	activeTitleSig      *ui.Signal[string]
	activeDirtySig      *ui.Signal[bool]
	activeSourceModeSig *ui.Signal[bool]
	canUndoSig          *ui.Signal[bool]
	canRedoSig          *ui.Signal[bool]

	sidebarOpenSig *ui.Signal[bool]
	sidebarModeSig *ui.Signal[string]
	liquidGlassSig *ui.Signal[bool]
	treeRowsSig    *ui.Signal[[]workspace.FlatTreeRow]
	outlineSig     *ui.Signal[[]syntax.HeadingItem]
	workspaceSig   *ui.Signal[string]

	findOpenSig    *ui.Signal[bool]
	replaceOpenSig *ui.Signal[bool]
	findQuerySig   *ui.Signal[string]
	replaceTextSig *ui.Signal[string]
	findCaseSig    *ui.Signal[bool]
	findWordSig    *ui.Signal[bool]
	findRegexSig   *ui.Signal[bool]
	findStatusSig  *ui.Signal[string]
	findErrorSig   *ui.Signal[string]

	settingsOpenSig *ui.Signal[bool]
	// settingsScroll is where the settings body's ScrollView shows its
	// content. It outlives the panel, which is built again each time the
	// overlay opens, and OpenSettings scrolls it back to the top: a body
	// left part-scrolled (a wheel over the panel) must never come back
	// with the first group's heading cut off above the clip edge.
	settingsScroll *ui.ScrollState
	conflictSig    *ui.Signal[ExternalConflictState]
	bannerSig      *ui.Signal[BannerMessage]
	dropBannerSig  *ui.Signal[DropBannerState]
	updateSig      *ui.Signal[UpdateState]

	fontSizeInputSig *ui.Signal[string]
	localEndpointSig *ui.Signal[string]
	localModelIDSig  *ui.Signal[string]
	mcpBindAddrSig   *ui.Signal[string]
	mcpStatusSig     *ui.Signal[string]
	mcpEndpointSig   *ui.Signal[string]
	mcpTokenSig      *ui.Signal[string]
	cloudEnabledSig  *ui.Signal[bool]
	styleOptInSig    *ui.Signal[bool]
	mcpEnabledSig    *ui.Signal[bool]
	mcpAllowExpSig   *ui.Signal[bool]
	autoSaveSig      *ui.Signal[bool]

	// Local MCP server (see export_mcp.go). mcpMu guards the server handle and
	// the running bind/token so an HTTP goroutine never sees a half-swapped pair.
	mcpMu           sync.Mutex
	mcpHTTP         *mcp.HTTPServer
	mcpCancel       context.CancelFunc
	mcpRunningAddr  string
	mcpRunningBind  string
	mcpRunningToken string

	stopBgOnce sync.Once
	stopBgCh   chan struct{}

	// Last native chrome values written, so an unchanged title/dirty/represented
	// file is not pushed through the AppKit bridge on every keystroke.
	chromeCache windowChromeCache
	// Last native menu item states written, same reason for the Edit/File/View items.
	menuCache menuStateCache
}

// windowChromeCache remembers what syncWindowChrome last wrote to the native window.
type windowChromeCache struct {
	mu    sync.Mutex
	win   *mygo.Window
	title string
	dirty bool
	file  string
	valid bool
}

// menuStateCache remembers what syncMenuState last wrote to the native menu items.
type menuStateCache struct {
	mu       sync.Mutex
	handles  *MenuHandles
	canUndo  bool
	canRedo  bool
	hasTab   bool
	inSource bool
	valid    bool
}

// NewApp initializes an App controller from cfg. It loads persisted settings,
// recent files, and prepares stores without requiring a native window loop.
func NewApp(cfg Config) (*App, error) {
	cfg.normalize()

	var settingsPath string
	if strings.TrimSpace(cfg.ConfigDir) != "" {
		settingsPath = filepath.Join(cfg.ConfigDir, "settings.json")
	}
	settingsSt := settings.NewStore(settingsPath)
	loadedSettings, loadErr := settingsSt.Load()
	loadedSettings.Normalize()

	draftSt := storage.NewDraftStore(cfg.ConfigDir)
	sessionSt := storage.NewSessionStore(cfg.ConfigDir)

	recent := workspace.NewRecentFiles(workspace.DefaultRecentFilesMax)
	if strings.TrimSpace(cfg.ConfigDir) != "" {
		if raw, err := os.ReadFile(filepath.Join(cfg.ConfigDir, recentFilesFileName)); err == nil {
			_ = json.Unmarshal(raw, recent)
		}
	}

	openQ := workspace.NewOpenFileQueue()
	if len(cfg.InitialFiles) > 0 {
		openQ.Enqueue(cfg.InitialFiles...)
	}

	dark := resolveDark(loadedSettings.Theme, cfg.Host)

	a := &App{
		cfg:           cfg,
		tabs:          workspace.NewTabManager(),
		entries:       make(map[workspace.TabID]*tabEntry),
		settings:      loadedSettings,
		settingsSt:    settingsSt,
		draftStore:    draftSt,
		sessionStore:  sessionSt,
		recent:        recent,
		openQueue:     openQ,
		overlays:      &workspace.OverlayStack{},
		workspaceRoot: strings.TrimSpace(cfg.WorkspaceRoot),
		expandedDirs:  make(map[string]bool),
		stopBgCh:      make(chan struct{}),

		settingsSig:         ui.NewSignalFunc(loadedSettings, func(x, y settings.Settings) bool { return x == y }),
		darkSig:             ui.NewSignal(dark),
		tabsSig:             ui.NewSignalFunc([]TabViewItem(nil), slices.Equal),
		activeTabSig:        ui.NewSignal(workspace.TabID("")),
		activeTitleSig:      ui.NewSignal(workspace.DefaultNewTabTitle),
		activeDirtySig:      ui.NewSignal(false),
		activeSourceModeSig: ui.NewSignal(false),
		canUndoSig:          ui.NewSignal(false),
		canRedoSig:          ui.NewSignal(false),

		sidebarOpenSig: ui.NewSignal(loadedSettings.SidebarOpen),
		sidebarModeSig: ui.NewSignal(loadedSettings.SidebarMode),
		liquidGlassSig: ui.NewSignal(loadedSettings.LiquidGlassEnabled),
		treeRowsSig:    ui.NewSignalFunc([]workspace.FlatTreeRow(nil), nil),
		outlineSig:     ui.NewSignalFunc([]syntax.HeadingItem(nil), slices.Equal),
		workspaceSig:   ui.NewSignal(strings.TrimSpace(cfg.WorkspaceRoot)),

		findOpenSig:    ui.NewSignal(false),
		replaceOpenSig: ui.NewSignal(false),
		findQuerySig:   ui.NewSignal(""),
		replaceTextSig: ui.NewSignal(""),
		findCaseSig:    ui.NewSignal(false),
		findWordSig:    ui.NewSignal(false),
		findRegexSig:   ui.NewSignal(false),
		findStatusSig:  ui.NewSignal(""),
		findErrorSig:   ui.NewSignal(""),

		settingsOpenSig: ui.NewSignal(false),
		settingsScroll:  ui.NewScrollState(),
		conflictSig:     ui.NewSignal(ExternalConflictState{}),
		bannerSig:       ui.NewSignal(BannerMessage{}),
		dropBannerSig:   ui.NewSignalFunc(DropBannerState{}, nil),
		updateSig:       ui.NewSignal(UpdateState{}),

		fontSizeInputSig: ui.NewSignal(fmt.Sprintf("%d", loadedSettings.FontSize)),
		localEndpointSig: ui.NewSignal(loadedSettings.AI.LocalEndpoint),
		localModelIDSig:  ui.NewSignal(loadedSettings.AI.LocalModelID),
		mcpBindAddrSig:   ui.NewSignal(loadedSettings.AI.MCP.BindAddr),
		mcpStatusSig:     ui.NewSignal(mcpStatusStopped),
		mcpEndpointSig:   ui.NewSignal(""),
		mcpTokenSig:      ui.NewSignal(loadedSettings.AI.MCP.Token),
		cloudEnabledSig:  ui.NewSignal(loadedSettings.AI.CloudEnabled),
		styleOptInSig:    ui.NewSignal(loadedSettings.AI.StyleProfileOptIn),
		mcpEnabledSig:    ui.NewSignal(loadedSettings.AI.MCP.Enabled),
		mcpAllowExpSig:   ui.NewSignal(loadedSettings.AI.MCP.AllowExport),
		autoSaveSig:      ui.NewSignal(loadedSettings.AutoSave),
	}

	if a.workspaceRoot != "" {
		_ = a.RefreshTree()
	}

	if loadErr != nil {
		a.showBanner("warning", fmt.Sprintf("配置读取失败，已恢复默认值：%v", loadErr))
	}

	// Reconcile the local MCP server with the loaded configuration: when MCP is
	// enabled (and possibly already has a token) the loopback endpoint is up
	// before the first window paints.
	a.syncMCPServer()
	return a, nil
}

func resolveDark(themePref string, host PlatformHost) bool {
	switch themePref {
	case settings.ThemeDark:
		return true
	case settings.ThemeLight:
		return false
	default:
		if host != nil {
			return host.IsSystemDark()
		}
		return false
	}
}

func (a *App) theme() ChromeTheme {
	return a.cfg.ThemeForDark(a.darkSig.Get())
}

func (a *App) themePeek() ChromeTheme {
	return a.cfg.ThemeForDark(a.darkSig.Peek())
}

// Settings returns a copy of the current normalized settings.
func (a *App) Settings() settings.Settings {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.settings
}

// Tabs returns a snapshot of open tabs in display order.
func (a *App) Tabs() []workspace.TabMeta {
	return a.tabs.List()
}

// ActiveTabID returns the active TabID or "" if none is open.
func (a *App) ActiveTabID() workspace.TabID {
	return a.tabs.ActiveID()
}

// ActivePane returns the active tab's EditorPane or nil.
func (a *App) ActivePane() EditorPane {
	id := a.tabs.ActiveID()
	if id == "" {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if e := a.entries[id]; e != nil {
		return e.pane
	}
	return nil
}

// Pane returns the EditorPane for tabID, or nil if closed.
func (a *App) Pane(id workspace.TabID) EditorPane {
	a.mu.Lock()
	defer a.mu.Unlock()
	if e := a.entries[id]; e != nil {
		return e.pane
	}
	return nil
}

// OpenOverlays returns the current overlay stack bottom-to-top.
func (a *App) OpenOverlays() []workspace.OverlayID {
	return a.overlays.List()
}

// EnqueueOpenFiles queues system file-open paths (FIFO + canonical dedup).
// When the window is already ready, the queue is drained immediately.
func (a *App) EnqueueOpenFiles(paths ...string) int {
	n := a.openQueue.Enqueue(paths...)
	a.mu.Lock()
	ready := a.windowReady
	a.mu.Unlock()
	if ready && n > 0 {
		a.DrainOpenFiles()
	}
	return n
}

// QueuedOpenFilesLen returns the number of pending files in OpenFileQueue.
func (a *App) QueuedOpenFilesLen() int {
	return a.openQueue.Len()
}

func (a *App) showBanner(kind, text string) {
	a.bannerSig.Set(BannerMessage{Visible: text != "", Kind: kind, Text: text})
}

// ClearBanner dismisses the transient toast/banner message.
func (a *App) ClearBanner() {
	a.bannerSig.Set(BannerMessage{})
}

func (a *App) syncTabSignals() {
	metas := a.tabs.List()
	activeID := a.tabs.ActiveID()
	titles := a.tabs.DisplayTitles()

	items := make([]TabViewItem, 0, len(metas))
	var activeTitle string
	var activeDirty bool
	var activeSource bool
	for _, m := range metas {
		disp := titles[m.ID]
		if disp == "" {
			disp = m.Title
		}
		isActive := m.ID == activeID
		items = append(items, TabViewItem{
			ID:           m.ID,
			Title:        m.Title,
			DisplayTitle: disp,
			FilePath:     m.FilePath,
			Dirty:        m.Dirty,
			Active:       isActive,
			SourceMode:   m.SourceMode,
		})
		if isActive {
			activeTitle = disp
			activeDirty = m.Dirty
			activeSource = m.SourceMode
		}
	}
	if activeID == "" {
		activeTitle = workspace.DefaultNewTabTitle
	}

	a.tabsSig.Set(items)
	a.activeTabSig.Set(activeID)
	a.activeTitleSig.Set(activeTitle)
	a.activeDirtySig.Set(activeDirty)
	a.activeSourceModeSig.Set(activeSource)

	var canUndo, canRedo bool
	var outline []syntax.HeadingItem
	if pane := a.ActivePane(); pane != nil {
		canUndo = pane.CanUndo()
		canRedo = pane.CanRedo()
		if sd := pane.SyntaxDoc(); sd != nil {
			outline = sd.Outline()
		}
	}
	a.canUndoSig.Set(canUndo)
	a.canRedoSig.Set(canRedo)
	a.outlineSig.Set(outline)

	a.syncWindowChrome(activeTitle, activeDirty, activeID)
	a.syncMenuState()
}

func (a *App) syncWindowChrome(title string, dirty bool, activeID workspace.TabID) {
	a.mu.Lock()
	win := a.win
	a.mu.Unlock()
	if win == nil || !mygo.App.IsReady() {
		return
	}
	meta, ok := a.tabs.Get(activeID)
	fullTitle := "Inkpoint"
	if title != "" {
		fullTitle = title + " — Inkpoint"
	}
	representedFile := ""
	if ok {
		representedFile = meta.FilePath
	}

	cache := &a.chromeCache
	cache.mu.Lock()
	unchanged := cache.valid && cache.win == win && cache.title == fullTitle &&
		cache.dirty == dirty && cache.file == representedFile
	cache.win, cache.title, cache.dirty, cache.file, cache.valid = win, fullTitle, dirty, representedFile, true
	cache.mu.Unlock()
	if unchanged {
		return
	}

	win.SetTitle(fullTitle)
	win.SetDocumentEdited(dirty)
	win.SetRepresentedFile(representedFile)
}

// invalidateWindowChromeCache forces the next syncWindowChrome to write even when
// the values look unchanged, for a new native window that inherited nothing.
func (a *App) invalidateWindowChromeCache() {
	cache := &a.chromeCache
	cache.mu.Lock()
	cache.valid = false
	cache.mu.Unlock()
}

func (a *App) saveRecentFiles() {
	if strings.TrimSpace(a.cfg.ConfigDir) == "" {
		return
	}
	data, err := json.MarshalIndent(a.recent, "", "  ")
	if err != nil {
		return
	}
	_ = os.MkdirAll(a.cfg.ConfigDir, 0o700)
	_, _ = storage.WriteAtomicForce(filepath.Join(a.cfg.ConfigDir, recentFilesFileName), append(data, '\n'))
}
