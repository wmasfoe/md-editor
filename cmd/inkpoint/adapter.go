package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/app"
	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/editorview"
	"github.com/wmasfoe/md-editor/internal/storage"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

type editorPaneAdapter struct {
	ctrl *editorview.Controller
}

var (
	_ app.EditorPane        = (*editorPaneAdapter)(nil)
	_ app.HTMLCopyPane      = (*editorPaneAdapter)(nil)
	_ app.FormatCommandPane = (*editorPaneAdapter)(nil)
	_ app.TableInsertPane   = (*editorPaneAdapter)(nil)
)

func newEditorFactory(host app.PlatformHost, fallbackBaseDir func() string) app.EditorFactory {
	return func(_ workspace.TabID, initial []byte, opts app.EditorOptions, cb app.EditorCallbacks) app.EditorPane {
		pal := editorPaletteForDark(opts.Dark)

		baseDir := ""
		if strings.TrimSpace(opts.FilePath) != "" {
			baseDir = filepath.Dir(opts.FilePath)
		} else if fallbackBaseDir != nil {
			baseDir = fallbackBaseDir()
		}

		ctrl := editorview.NewController(initial, editorview.Options{
			FontSize:   opts.FontSize,
			LineHeight: opts.LineHeight,
			MaxWidth:   opts.MaxWidth,
			Dark:       opts.Dark,
			Palette:    &pal,
			Callbacks: editorview.Callbacks{
				OnCopy: func(plain, htmlStr string) {
					writeClipboardWithHost(host, plain, htmlStr)
				},
				OnPaste: func() string {
					return readClipboardWithHost(host)
				},
				OnOpenLink: func(dest string) {
					if cb.OnLinkClick != nil {
						cb.OnLinkClick(dest)
					}
				},
				OnStateChange: func() {
					if cb.OnChange != nil {
						cb.OnChange()
					}
					if cb.OnSelectionChange != nil {
						cb.OnSelectionChange()
					}
				},
				OnToggleSourceMode: func() {
					if cb.OnToggleSourceMode != nil {
						cb.OnToggleSourceMode()
					}
				},
				ResolveImage: func(dest string) (ui.ImageSource, error) {
					dir := baseDir
					if dir == "" && fallbackBaseDir != nil {
						dir = fallbackBaseDir()
					}
					return resolveLocalImage(dir, dest)
				},
			},
		})
		if opts.SourceMode {
			ctrl.SetSourceMode(true)
		}
		return &editorPaneAdapter{ctrl: ctrl}
	}
}

func writeClipboardWithHost(host app.PlatformHost, plain, htmlStr string) {
	if hc, ok := host.(app.HTMLClipboardHost); ok {
		if _, isNative := host.(*app.NativePlatformHost); !isNative || mygo.App.IsReady() {
			_ = hc.WriteClipboardHTML(plain, htmlStr)
			return
		}
	}
	if host != nil {
		if _, isNative := host.(*app.NativePlatformHost); !isNative || mygo.App.IsReady() {
			_ = host.WriteClipboardText(plain)
			return
		}
	}
	if mygo.App.IsReady() {
		if htmlStr != "" {
			_ = mygo.Clipboard.Write(transfer.New(transfer.NewItem(
				transfer.Bytes(transfer.Text, []byte(plain)),
				transfer.Bytes(transfer.HTML, []byte(htmlStr)),
			)))
			return
		}
		mygo.Clipboard.WriteText(plain)
	}
}

func readClipboardWithHost(host app.PlatformHost) string {
	if host != nil {
		if _, isNative := host.(*app.NativePlatformHost); !isNative || mygo.App.IsReady() {
			text, _ := host.ReadClipboardText()
			return text
		}
	}
	if mygo.App.IsReady() {
		return mygo.Clipboard.ReadText()
	}
	return ""
}

func resolveLocalImage(baseDir, dest string) (ui.ImageSource, error) {
	if strings.TrimSpace(baseDir) == "" {
		return nil, errors.New("inkpoint: no base directory for relative image")
	}
	resolved, err := storage.SafeResolveRelative(baseDir, dest)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(resolved)
	if err != nil {
		return nil, err
	}
	return ui.DecodeImage(data)
}

func (p *editorPaneAdapter) Render() {
	p.ctrl.View()
}

func (p *editorPaneAdapter) Focus() {
	p.ctrl.Focus()
}

func (p *editorPaneAdapter) Session() *doc.Session {
	return p.ctrl.Session()
}

func (p *editorPaneAdapter) SyntaxDoc() *syntax.Document {
	return p.ctrl.SyntaxDoc()
}

func (p *editorPaneAdapter) CanUndo() bool {
	return p.ctrl.CanUndo()
}

func (p *editorPaneAdapter) CanRedo() bool {
	return p.ctrl.CanRedo()
}

func (p *editorPaneAdapter) Undo() bool {
	return p.ctrl.Undo()
}

func (p *editorPaneAdapter) Redo() bool {
	return p.ctrl.Redo()
}

func (p *editorPaneAdapter) FlushIME() error {
	p.ctrl.FlushIME()
	return nil
}

func (p *editorPaneAdapter) RestoreDraft(rawDraft []byte) error {
	return p.ctrl.RestoreDraft(rawDraft)
}

func (p *editorPaneAdapter) ReloadFromDisk(rawDisk []byte) error {
	return p.ctrl.ReloadFromDisk(rawDisk)
}

func (p *editorPaneAdapter) InsertText(text string) error {
	p.ctrl.InsertText(text)
	return nil
}

func (p *editorPaneAdapter) JumpToOffset(offset int) {
	p.ctrl.JumpToOffset(offset)
}

func (p *editorPaneAdapter) HighlightMatches(matches []doc.SearchMatch, activeIdx int) {
	p.ctrl.SetSearchHighlights(matches, activeIdx)
}

func (p *editorPaneAdapter) SourceMode() bool {
	return p.ctrl.SourceMode()
}

func (p *editorPaneAdapter) SetSourceMode(sourceMode bool) uint64 {
	return p.ctrl.SetSourceMode(sourceMode)
}

func (p *editorPaneAdapter) SetFontSize(px int) {
	p.ctrl.SetFontSize(px)
}

func (p *editorPaneAdapter) SetLineHeight(lh float64) {
	p.ctrl.SetLineHeight(lh)
}

func (p *editorPaneAdapter) SetMaxWidth(maxWidth int) {
	p.ctrl.SetMaxWidth(maxWidth)
}

func (p *editorPaneAdapter) SetDark(dark bool) {
	if p.ctrl.Palette().Dark == dark {
		return
	}
	p.ctrl.SetPalette(editorPaletteForDark(dark))
	p.ctrl.SetDark(dark)
}

func (p *editorPaneAdapter) ScrollY() float64 {
	return p.ctrl.ScrollY()
}

func (p *editorPaneAdapter) SetScrollY(y float64) {
	p.ctrl.SetScrollY(y)
}

func (p *editorPaneAdapter) Dispose() {}

func (p *editorPaneAdapter) SelectedPlainAndHTML() (string, string) {
	return p.ctrl.SelectedPlainAndHTML()
}

func (p *editorPaneAdapter) CopyDocumentHTML() string {
	return p.ctrl.CopyDocumentHTML()
}

func (p *editorPaneAdapter) ToggleBold() bool        { return p.ctrl.ToggleBold() }
func (p *editorPaneAdapter) ToggleItalic() bool      { return p.ctrl.ToggleItalic() }
func (p *editorPaneAdapter) ToggleStrike() bool      { return p.ctrl.ToggleStrike() }
func (p *editorPaneAdapter) ToggleInlineCode() bool  { return p.ctrl.ToggleInlineCode() }
func (p *editorPaneAdapter) ToggleHighlight() bool   { return p.ctrl.ToggleHighlight() }
func (p *editorPaneAdapter) SetHeading(lvl int) bool { return p.ctrl.SetHeading(lvl) }

// InsertTable inserts a fresh GFM table (格式 → 插入表格).
func (p *editorPaneAdapter) InsertTable(rows, cols int) bool { return p.ctrl.InsertTable(rows, cols) }
