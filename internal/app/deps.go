// Package app implements the [MyGo UI] native application shell of Inkpoint:
// window layout, top bar, tab strip, Liquid Glass sidebar (file tree and
// outline), find/replace bar, drag-and-drop zone, settings view, native menus,
// and document/session lifecycle orchestration.
//
// It intentionally decouples from internal/theme and internal/editorview via
// ChromeTheme, EditorPane, EditorFactory, and PlatformHost so all shell logic
// can be tested headlessly under ui.NewTester with CGO_ENABLED=0.
package app

import (
	"fmt"
	"runtime"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

// DefaultMacTrafficLightInsetLeft is the single source of truth for left
// top-bar padding clearing macOS traffic-light window buttons (#3089).
const DefaultMacTrafficLightInsetLeft float32 = 86

// ChromeTheme defines the visual tokens consumed by the application shell.
// Wave 3 maps internal/theme tokens onto ChromeTheme via Config.ThemeForDark.
type ChromeTheme struct {
	Dark                     bool
	MacTrafficLightInsetLeft float32
	TopBarHeight             float32
	TabBarHeight             float32
	SidebarWidth             float32

	WindowBg      style.Color
	SurfaceBg     style.Color
	SurfaceHover  style.Color
	SurfaceActive style.Color
	SidebarBg     style.Color
	OverlayBg     style.Color
	Border        style.Color
	BorderSubtle  style.Color
	Text          style.Color
	TextMuted     style.Color
	Accent        style.Color
	AccentText    style.Color
	Danger        style.Color
	DangerBg      style.Color
	Warning       style.Color
	WarningBg     style.Color
	DirtyDot      style.Color
	GuideLine     style.Color
}

// DefaultChromeTheme returns the built-in light or dark shell palette.
func DefaultChromeTheme(dark bool) ChromeTheme {
	if dark {
		return ChromeTheme{
			Dark:                     true,
			MacTrafficLightInsetLeft: DefaultMacTrafficLightInsetLeft,
			TopBarHeight:             40,
			TabBarHeight:             32,
			SidebarWidth:             240,
			WindowBg:                 style.RGB(28, 28, 30),
			SurfaceBg:                style.RGB(38, 38, 42),
			SurfaceHover:             style.RGB(52, 52, 58),
			SurfaceActive:            style.RGB(62, 62, 70),
			SidebarBg:                style.RGB(34, 34, 38),
			OverlayBg:                style.RGB(42, 42, 46),
			Border:                   style.RGB(64, 64, 70),
			BorderSubtle:             style.RGB(50, 50, 56),
			Text:                     style.RGB(242, 242, 247),
			TextMuted:                style.RGB(152, 152, 160),
			Accent:                   style.RGB(10, 132, 255),
			AccentText:               style.RGB(255, 255, 255),
			Danger:                   style.RGB(255, 69, 58),
			DangerBg:                 style.RGBA(255, 69, 58, 0.18),
			Warning:                  style.RGB(255, 159, 10),
			WarningBg:                style.RGBA(255, 159, 10, 0.18),
			DirtyDot:                 style.RGB(255, 159, 10),
			GuideLine:                style.RGBA(255, 255, 255, 0.12),
		}
	}
	return ChromeTheme{
		Dark:                     false,
		MacTrafficLightInsetLeft: DefaultMacTrafficLightInsetLeft,
		TopBarHeight:             40,
		TabBarHeight:             32,
		SidebarWidth:             240,
		WindowBg:                 style.RGB(255, 255, 255),
		SurfaceBg:                style.RGB(245, 245, 247),
		SurfaceHover:             style.RGB(232, 232, 237),
		SurfaceActive:            style.RGB(224, 224, 232),
		SidebarBg:                style.RGB(242, 242, 246),
		OverlayBg:                style.RGB(250, 250, 252),
		Border:                   style.RGB(216, 216, 222),
		BorderSubtle:             style.RGB(230, 230, 235),
		Text:                     style.RGB(28, 28, 30),
		TextMuted:                style.RGB(110, 110, 118),
		Accent:                   style.RGB(0, 122, 255),
		AccentText:               style.RGB(255, 255, 255),
		Danger:                   style.RGB(215, 45, 36),
		DangerBg:                 style.RGBA(255, 59, 48, 0.12),
		Warning:                  style.RGB(190, 110, 0),
		WarningBg:                style.RGBA(255, 149, 0, 0.14),
		DirtyDot:                 style.RGB(255, 149, 0),
		GuideLine:                style.RGBA(0, 0, 0, 0.12),
	}
}

// EditorOptions configures a newly created EditorPane.
type EditorOptions struct {
	FilePath   string
	SourceMode bool
	FontSize   int
	LineHeight float64
	MaxWidth   int
	Dark       bool
}

// EditorCallbacks delivers events from an EditorPane back to the shell.
type EditorCallbacks struct {
	OnChange           func()
	OnSelectionChange  func()
	OnLinkClick        func(target string)
	OnFocus            func()
	OnToggleSourceMode func()
}

// EditorPane is the narrow contract between internal/app and an editor view
// implementation (such as internal/editorview in Wave 3).
type EditorPane interface {
	// Render builds the MyGo UI elements for the active editor pane.
	Render()
	// Focus moves keyboard focus to the editor surface.
	Focus()
	// Session returns the authoritative document session.
	Session() *doc.Session
	// SyntaxDoc returns the parsed syntax document reused for outline & anchors.
	SyntaxDoc() *syntax.Document

	CanUndo() bool
	CanRedo() bool
	Undo() bool
	Redo() bool

	// FlushIME commits any active IME preedit composition before save or mode switch.
	FlushIME() error
	// RestoreDraft applies rawDraft as a single undoable transaction.
	RestoreDraft(rawDraft []byte) error
	// ReloadFromDisk replaces document state with rawDisk bytes (OriginRemote).
	ReloadFromDisk(rawDisk []byte) error
	// InsertText inserts text at the current selection as an undoable command.
	InsertText(text string) error

	// JumpToOffset moves the caret and scrolls the viewport to UTF-8 byte offset.
	JumpToOffset(offset int)
	// HighlightMatches updates search match highlights without stealing focus/scroll.
	HighlightMatches(matches []doc.SearchMatch, activeIdx int)

	SourceMode() bool
	SetSourceMode(sourceMode bool) uint64

	SetFontSize(px int)
	SetLineHeight(lineHeight float64)
	SetMaxWidth(maxWidth int)
	SetDark(dark bool)

	ScrollY() float64
	SetScrollY(y float64)
	Dispose()
}

// HTMLCopyPane is an optional extension implemented by EditorPanes that support
// copying the current selection or full document as sanitized HTML.
type HTMLCopyPane interface {
	SelectedPlainAndHTML() (plain, htmlStr string)
	CopyDocumentHTML() string
}

// FormatCommandPane is an optional extension implemented by EditorPanes that
// accept inline/block formatting menu commands.
type FormatCommandPane interface {
	ToggleBold() bool
	ToggleItalic() bool
	ToggleStrike() bool
	ToggleInlineCode() bool
	ToggleHighlight() bool
	SetHeading(level int) bool
}

// TableInsertPane is an optional extension for inserting a GFM table.
type TableInsertPane interface {
	InsertTable(rows, cols int) bool
}

// HTMLClipboardHost is an optional PlatformHost extension for writing rich HTML
// alongside plain text to the system clipboard.
type HTMLClipboardHost interface {
	WriteClipboardHTML(plain, htmlStr string) error
}

// EditorFactory constructs an EditorPane for a document tab.
type EditorFactory func(tabID workspace.TabID, initial []byte, opts EditorOptions, cb EditorCallbacks) EditorPane

// OpenFileDialogOptions configures PlatformHost.OpenFileDialog.
type OpenFileDialogOptions struct {
	Title       string
	DefaultPath string
	Directory   bool
	Multiple    bool
	Filters     []mygo.FileFilter
}

// SaveFileDialogOptions configures PlatformHost.SaveFileDialog.
type SaveFileDialogOptions struct {
	Title       string
	DefaultPath string
	Filters     []mygo.FileFilter
}

// ConfirmOptions configures PlatformHost.Confirm.
type ConfirmOptions struct {
	Title              string
	Message            string
	Detail             string
	Buttons            []string
	DefaultButton      int
	CancelButton       int
	DestructiveButtons []int
}

// UpdateInfo describes the result of checking for an application update.
type UpdateInfo struct {
	Available     bool
	LatestVersion string
	ReleaseURL    string
	Summary       string
}

// PlatformHost abstracts OS dialogs, clipboard, external links, system theme,
// and update checks so the shell runs identically under ui.NewTester and mygo.App.
type PlatformHost interface {
	OpenFileDialog(opts OpenFileDialogOptions) ([]string, error)
	SaveFileDialog(opts SaveFileDialogOptions) (string, error)
	Confirm(opts ConfirmOptions) (int, error)
	OpenExternalURL(rawURL string) error
	ReadClipboardText() (string, error)
	WriteClipboardText(text string) error
	CheckForUpdate(currentVersion string) (UpdateInfo, error)
	IsSystemDark() bool
}

// NativePlatformHost implements PlatformHost on top of real mygo runtime APIs.
type NativePlatformHost struct {
	ParentWindow  func() *mygo.Window
	UpdateChecker func(currentVersion string) (UpdateInfo, error)
}

func (h *NativePlatformHost) parent() *mygo.Window {
	if h != nil && h.ParentWindow != nil {
		return h.ParentWindow()
	}
	return nil
}

// OpenFileDialog opens a native OS file or folder chooser.
func (h *NativePlatformHost) OpenFileDialog(opts OpenFileDialogOptions) ([]string, error) {
	return mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:            h.parent(),
		Title:             opts.Title,
		DefaultPath:       opts.DefaultPath,
		Filters:           opts.Filters,
		Directory:         opts.Directory,
		Multiple:          opts.Multiple,
		CreateDirectories: true,
	})
}

// SaveFileDialog opens a native OS save panel.
func (h *NativePlatformHost) SaveFileDialog(opts SaveFileDialogOptions) (string, error) {
	return mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent:            h.parent(),
		Title:             opts.Title,
		DefaultPath:       opts.DefaultPath,
		Filters:           opts.Filters,
		CreateDirectories: true,
	})
}

// Confirm displays a native message dialog and returns the clicked button index.
func (h *NativePlatformHost) Confirm(opts ConfirmOptions) (int, error) {
	res, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:             h.parent(),
		Type:               mygo.MessageQuestion,
		Title:              opts.Title,
		Message:            opts.Message,
		Detail:             opts.Detail,
		Buttons:            opts.Buttons,
		DefaultButton:      opts.DefaultButton,
		CancelButton:       opts.CancelButton,
		DestructiveButtons: opts.DestructiveButtons,
	})
	if err != nil {
		return opts.CancelButton, err
	}
	return res.Button, nil
}

// OpenExternalURL opens rawURL in the user's default browser or handler.
func (h *NativePlatformHost) OpenExternalURL(rawURL string) error {
	return mygo.Shell.OpenExternal(rawURL)
}

// ReadClipboardText reads plain text from the system clipboard.
func (h *NativePlatformHost) ReadClipboardText() (string, error) {
	return mygo.Clipboard.ReadText(), nil
}

// WriteClipboardText writes plain text to the system clipboard.
func (h *NativePlatformHost) WriteClipboardText(text string) error {
	mygo.Clipboard.WriteText(text)
	return nil
}

// WriteClipboardHTML writes both plain text and HTML representations to the
// system clipboard when HTML is non-empty.
func (h *NativePlatformHost) WriteClipboardHTML(plain, htmlStr string) error {
	if htmlStr == "" {
		mygo.Clipboard.WriteText(plain)
		return nil
	}
	return mygo.Clipboard.Write(transfer.New(transfer.NewItem(
		transfer.Bytes(transfer.Text, []byte(plain)),
		transfer.Bytes(transfer.HTML, []byte(htmlStr)),
	)))
}

// CheckForUpdate delegates to UpdateChecker when configured; before Gate 1
// Go/No-Go, auto-update network hooks remain disabled by default.
func (h *NativePlatformHost) CheckForUpdate(currentVersion string) (UpdateInfo, error) {
	if h != nil && h.UpdateChecker != nil {
		return h.UpdateChecker(currentVersion)
	}
	return UpdateInfo{
		Available:     false,
		LatestVersion: currentVersion,
		Summary:       fmt.Sprintf("当前版本 %s 已是最新", currentVersion),
	}, nil
}

// IsSystemDark reports whether the OS currently uses dark appearance.
func (h *NativePlatformHost) IsSystemDark() bool {
	if !mygo.App.IsReady() {
		return false
	}
	return mygo.Theme.IsDark()
}

// Config configures the Inkpoint shell application.
type Config struct {
	ConfigDir             string
	AppVersion            string
	InitialFiles          []string
	WorkspaceRoot         string
	ThemeForDark          func(dark bool) ChromeTheme
	NewEditor             EditorFactory
	Host                  PlatformHost
	AutoSaveInterval      time.Duration
	ExternalPollInterval  time.Duration
	DisableSingleInstance bool
}

func (c *Config) normalize() {
	if strings.TrimSpace(c.AppVersion) == "" {
		c.AppVersion = "0.0.1"
	}
	if c.ThemeForDark == nil {
		c.ThemeForDark = DefaultChromeTheme
	}
	if c.NewEditor == nil {
		c.NewEditor = defaultPlaceholderEditorFactory
	}
	if c.Host == nil {
		c.Host = &NativePlatformHost{}
	}
	if c.AutoSaveInterval == 0 {
		c.AutoSaveInterval = time.Second
	}
	if c.ExternalPollInterval == 0 {
		c.ExternalPollInterval = 2 * time.Second
	}
}

// placeholderEditorPane provides a minimal fallback EditorPane if Config.NewEditor
// is omitted (such as headless smoke wiring before editorview is plugged in).
type placeholderEditorPane struct {
	sess       *doc.Session
	syntaxDoc  *syntax.Document
	sourceMode bool
	fontSize   int
	lineHeight float64
	maxWidth   int
	dark       bool
	scrollY    float64
	cb         EditorCallbacks
	textSig    *ui.Signal[string]
}

func defaultPlaceholderEditorFactory(_ workspace.TabID, initial []byte, opts EditorOptions, cb EditorCallbacks) EditorPane {
	sess := doc.NewSession(initial)
	sdoc := syntax.New()
	sdoc.Set(sess.Text())
	return &placeholderEditorPane{
		sess:       sess,
		syntaxDoc:  sdoc,
		sourceMode: opts.SourceMode,
		fontSize:   opts.FontSize,
		lineHeight: opts.LineHeight,
		maxWidth:   opts.MaxWidth,
		dark:       opts.Dark,
		cb:         cb,
		textSig:    ui.NewSignal(sess.Text()),
	}
}

func (p *placeholderEditorPane) Render() {
	ui.Column().Style(style.Of(style.Grow(1), style.Width(style.Fill), style.Height(style.Fill), style.Padding(16))).Children(func() {
		ui.Text(func() string { return p.textSig.Get() }).Style(style.FontSize(float32(max(10, p.fontSize))))
	})
}

func (p *placeholderEditorPane) Focus()                                  {}
func (p *placeholderEditorPane) Session() *doc.Session                   { return p.sess }
func (p *placeholderEditorPane) SyntaxDoc() *syntax.Document             { return p.syntaxDoc }
func (p *placeholderEditorPane) CanUndo() bool                           { return p.sess.CanUndo() }
func (p *placeholderEditorPane) CanRedo() bool                           { return p.sess.CanRedo() }
func (p *placeholderEditorPane) FlushIME() error                         { _, _, err := p.sess.FlushComposition(); return err }
func (p *placeholderEditorPane) HighlightMatches([]doc.SearchMatch, int) {}
func (p *placeholderEditorPane) SourceMode() bool                        { return p.sourceMode }
func (p *placeholderEditorPane) SetFontSize(px int)                      { p.fontSize = px }
func (p *placeholderEditorPane) SetLineHeight(lh float64)                { p.lineHeight = lh }
func (p *placeholderEditorPane) SetMaxWidth(mw int)                      { p.maxWidth = mw }
func (p *placeholderEditorPane) SetDark(dark bool)                       { p.dark = dark }
func (p *placeholderEditorPane) ScrollY() float64                        { return p.scrollY }
func (p *placeholderEditorPane) SetScrollY(y float64)                    { p.scrollY = y }
func (p *placeholderEditorPane) Dispose()                                {}
func (p *placeholderEditorPane) JumpToOffset(offset int) {
	p.sess.SetSelection(doc.Selection{Anchor: offset, Head: offset})
}
func (p *placeholderEditorPane) SetSourceMode(source bool) uint64 {
	_, gen, _ := p.sess.ResetForModeSwitch()
	p.sourceMode = source
	return gen
}
func (p *placeholderEditorPane) Undo() bool {
	if _, ok := p.sess.Undo(); ok {
		p.sync()
		return true
	}
	return false
}
func (p *placeholderEditorPane) Redo() bool {
	if _, ok := p.sess.Redo(); ok {
		p.sync()
		return true
	}
	return false
}
func (p *placeholderEditorPane) RestoreDraft(rawDraft []byte) error {
	if _, err := p.sess.ApplyDraftRestore(rawDraft, doc.Selection{}); err != nil {
		return err
	}
	p.sync()
	return nil
}
func (p *placeholderEditorPane) ReloadFromDisk(rawDisk []byte) error {
	if _, _, err := p.sess.ReconcileSourceText(string(doc.NewBufferFromDisk(rawDisk).Text()), doc.Selection{}, doc.OriginRemote); err != nil {
		return err
	}
	p.sess.MarkSaved()
	p.sync()
	return nil
}
func (p *placeholderEditorPane) InsertText(text string) error {
	sel := p.sess.Selection()
	from, to := sel.Ordered()
	caret := from + len(text)
	if _, err := p.sess.Apply([]doc.ByteEdit{{Start: from, End: to, Text: text}}, doc.Selection{Anchor: caret, Head: caret}, doc.OriginCommand); err != nil {
		return err
	}
	p.sync()
	return nil
}
func (p *placeholderEditorPane) sync() {
	p.syntaxDoc.Set(p.sess.Text())
	p.textSig.Set(p.sess.Text())
	if p.cb.OnChange != nil {
		p.cb.OnChange()
	}
}

func isMacOS() bool { return runtime.GOOS == "darwin" }
