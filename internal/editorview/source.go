package editorview

import (
	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
	"github.com/wmasfoe/md-editor/internal/doc"
)

// SourceViewAdapter wraps mygo/ui/editor (Gate 0 Candidate 1) and keeps its
// editor.Buffer synchronized with the authoritative doc.Session via EditRemote
// and reactive st.Version() reconciliation.
type SourceViewAdapter struct {
	session  *doc.Session
	buf      *editor.Buffer
	st       *editor.State
	fontSize *ui.Signal[float32]
	palette  Palette

	syncing bool
	el      ui.Element

	onUndo             func() bool
	onRedo             func() bool
	onToggleSourceMode func()
	onReconciled       func(tx doc.Transaction)
}

func newSourceViewAdapter(
	session *doc.Session,
	palette Palette,
	fontSize *ui.Signal[float32],
	lineHeight float64,
	onUndo func() bool,
	onRedo func() bool,
	onToggleSourceMode func(),
	onReconciled func(tx doc.Transaction),
) *SourceViewAdapter {
	buf := editor.NewBuffer(session.Text())
	if lang := editor.LanguageNamed("markdown"); lang != nil {
		buf.SetLanguage(lang)
	}
	fs := fontSize.Peek()
	if fs <= 0 {
		fs = 16
	}
	lh := float32(lineHeight)
	if lh <= 0 {
		lh = 1.6
	}
	s := &SourceViewAdapter{
		session:            session,
		buf:                buf,
		fontSize:           fontSize,
		palette:            palette,
		onUndo:             onUndo,
		onRedo:             onRedo,
		onToggleSourceMode: onToggleSourceMode,
		onReconciled:       onReconciled,
	}
	s.st = &editor.State{
		Buffer:     buf,
		Font:       editor.Font{Family: "monospace", Size: fs},
		LineHeight: lh,
		SoftWrap:   true,
		Theme:      editorThemeFromPalette(palette),
		Label:      "Inkpoint Source Editor",
		OnInput:    s.onInput,
	}
	return s
}

// State returns the underlying *editor.State.
func (s *SourceViewAdapter) State() *editor.State { return s.st }

// Buffer returns the underlying *editor.Buffer.
func (s *SourceViewAdapter) Buffer() *editor.Buffer { return s.buf }

// View builds the ui/editor element and mounts the reactive st.Version()
// reconciler and font-size synchronization effects.
func (s *SourceViewAdapter) View() ui.Element {
	ui.Effect(func() {
		_ = s.st.Version()
		s.ReconcileFromBuffer()
	})
	ui.Effect(func() {
		fs := s.fontSize.Get()
		if fs > 0 && s.st.Font.Size != fs {
			s.st.Font.Size = fs
			s.st.Refresh()
		}
	})
	s.el = editor.View(s.st).
		Style(style.Of(style.Grow(1), style.Width(style.Fill), style.Height(style.Fill))).
		Label("Inkpoint Source Editor")
	return s.el
}

// Focus moves keyboard focus to the source editor element.
func (s *SourceViewAdapter) Focus() {
	if s.el != (ui.Element{}) {
		s.el.Focus()
	}
}

// SetPalette updates the source editor theme colors.
func (s *SourceViewAdapter) SetPalette(p Palette) {
	s.palette = p
	s.st.Theme = editorThemeFromPalette(p)
	s.st.Refresh()
}

// SetLineHeight updates the source editor line height.
func (s *SourceViewAdapter) SetLineHeight(lh float64) {
	if lh <= 0 {
		return
	}
	s.st.LineHeight = float32(lh)
	s.st.Refresh()
}

// SyncFromSession pushes session edits (or full text on mismatch) into
// editor.Buffer via EditRemote without pushing onto Buffer's local undo stack.
func (s *SourceViewAdapter) SyncFromSession(edits []doc.ByteEdit) {
	if s.syncing {
		return
	}
	s.syncing = true
	defer func() { s.syncing = false }()

	target := s.session.Text()
	if s.buf.String() != target {
		if len(edits) > 0 {
			edEdits := make([]editor.Edit, len(edits))
			for i, e := range edits {
				edEdits[i] = editor.Edit{Start: e.Start, End: e.End, Text: e.Text}
			}
			// Validate pre-edit bounds against current buffer length before applying.
			bufLen := s.buf.Len()
			valid := true
			for _, e := range edEdits {
				if e.Start < 0 || e.End < e.Start || e.End > bufLen {
					valid = false
					break
				}
			}
			if valid {
				s.buf.EditRemote(edEdits...)
			}
		}
		if s.buf.String() != target {
			s.buf.EditRemote(editor.Edit{Start: 0, End: s.buf.Len(), Text: target})
		}
	}

	sel := s.session.Selection()
	s.st.Select(sel.Anchor, sel.Head)
}

// ReconcileFromBuffer captures edits in editor.Buffer that differ from Session
// (including non-selection IME ReplaceText that bypassed OnInput), rolls back
// Buffer's local undo history, and reconciles into Session's single undo stack.
func (s *SourceViewAdapter) ReconcileFromBuffer() bool {
	if s.syncing {
		return false
	}
	cur := s.buf.String()
	if cur == s.session.Text() {
		return false
	}

	s.syncing = true
	defer func() { s.syncing = false }()

	edSel := s.st.Selection()
	for s.buf.CanUndo() {
		s.buf.Undo()
	}
	if s.buf.String() != cur {
		s.buf.EditRemote(editor.Edit{Start: 0, End: s.buf.Len(), Text: cur})
	}
	s.st.Select(edSel.Anchor, edSel.Head)

	afterSel := doc.Selection{
		Anchor: edSel.Anchor,
		Head:   edSel.Head,
	}
	tx, ok, err := s.session.ReconcileSourceText(cur, afterSel, doc.OriginSourceMode)
	if err != nil || !ok {
		return false
	}
	if s.onReconciled != nil {
		s.onReconciled(tx)
	}
	return true
}

func (s *SourceViewAdapter) onInput(ev editor.InputEvent) bool {
	switch ev.Kind {
	case editor.InputCommand:
		switch ev.Text {
		case "undo":
			if s.onUndo != nil {
				return s.onUndo()
			}
		case "redo":
			if s.onRedo != nil {
				return s.onRedo()
			}
		}
	case editor.InputKeyDown:
		mods := ev.Mods &^ ui.Shift
		shift := ev.Mods&ui.Shift != 0
		if mods == ui.Cmd && ev.Key == ui.KeyZ {
			if shift {
				if s.onRedo != nil {
					return s.onRedo()
				}
			} else {
				if s.onUndo != nil {
					return s.onUndo()
				}
			}
			return true
		}
		if mods == ui.Cmd && ev.Key == ui.KeySlash {
			if s.onToggleSourceMode != nil {
				s.onToggleSourceMode()
				return true
			}
		}
	}
	return false
}

func editorThemeFromPalette(p Palette) *editor.Theme {
	th := &editor.Theme{
		Background: p.Background,
		Text:       p.Text,
		LineNumber: p.TextMuted.Alpha(0.75),
		Selection:  p.Selection,
		Cursor:     p.Caret,
	}
	th.ActiveLineNumber = p.Text
	th.InactiveSelection = p.Selection.Alpha(0.55)
	if p.Dark {
		th.ActiveLine = style.RGBA(255, 255, 255, 0.045)
	} else {
		th.ActiveLine = style.RGBA(0, 0, 0, 0.035)
	}
	for i := range p.SyntaxTokens {
		if i < len(th.Tokens) && p.SyntaxTokens[i].IsSet() {
			th.Tokens[i].Color = p.SyntaxTokens[i]
		}
	}
	return th
}
