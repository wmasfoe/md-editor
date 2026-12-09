package editorview

import (
	"unicode/utf8"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/typeset"
)

// Callbacks delegates host-provided interactions (clipboard, link opening,
// image resolution, state notifications) so editorview stays decoupled from
// app/window chrome and remains testable headlessly under ui.NewTester.
type Callbacks struct {
	OnCopy             func(plain, htmlStr string)
	OnPaste            func() string
	OnOpenLink         func(dest string)
	OnStateChange      func()
	OnToggleSourceMode func()
	ResolveImage       func(dest string) (ui.ImageSource, error)
}

// Options configures a new Controller instance.
type Options struct {
	FontSize    int
	LineHeight  float64
	MaxWidth    int
	Dark        bool
	Palette     *Palette
	Callbacks   Callbacks
	SessionOpts []doc.Option
}

// Controller is the unified public entry point for Wave 3 (cmd/inkpoint and
// internal/app) owning the authoritative doc.Session, incremental syntax and
// typeset projections, WYSIWYGCanvas, and SourceViewAdapter.
type Controller struct {
	session         *doc.Session
	synDoc          *syntax.Document
	projector       *typeset.Projector
	cmd             *commandDriver
	canvas          *WYSIWYGCanvas
	source          *SourceViewAdapter
	callbacks       Callbacks
	palette         Palette
	sourceMode      *ui.Signal[bool]
	fontSize        *ui.Signal[float32]
	dark            bool
	focusOnNextView bool
	// projectionResyncs counts the defensive full rebuilds of the syntax and
	// typeset projections. A sound incremental path never needs one; tests use it
	// to tell "repaired behind the scenes" from "never drifted".
	projectionResyncs int
}

// NewController initializes a Controller from raw disk bytes.
func NewController(rawDisk []byte, opts Options) *Controller {
	fontSizePx := opts.FontSize
	if fontSizePx <= 0 {
		fontSizePx = 16
	}
	lh := opts.LineHeight
	if lh <= 0 {
		lh = 1.6
	}
	maxW := opts.MaxWidth
	if maxW == 0 {
		maxW = 760
	}
	pal := DefaultLightPalette()
	if opts.Dark {
		pal = DefaultDarkPalette()
	}
	if opts.Palette != nil {
		pal = *opts.Palette
	}

	session := doc.NewSession(rawDisk, opts.SessionOpts...)
	synDoc := syntax.New()
	synDoc.Set(session.Text())
	projector := typeset.NewProjector()
	projector.Set(synDoc)

	fontSizeSig := ui.NewSignal(float32(fontSizePx))
	sourceModeSig := ui.NewSignal(false)

	c := &Controller{
		session:    session,
		synDoc:     synDoc,
		projector:  projector,
		callbacks:  opts.Callbacks,
		palette:    pal,
		sourceMode: sourceModeSig,
		fontSize:   fontSizeSig,
		dark:       pal.Dark,
	}

	c.cmd = &commandDriver{
		session:   session,
		synDoc:    synDoc,
		projector: projector,
		onMutate:  c.handleSessionMutation,
		onResync:  func() { c.projectionResyncs++ },
	}

	c.canvas = newWYSIWYGCanvas(
		session,
		synDoc,
		projector,
		c.cmd,
		pal,
		fontSizeSig,
		lh,
		maxW,
		opts.Callbacks,
	)
	toggleMode := func() {
		if c.callbacks.OnToggleSourceMode != nil {
			c.callbacks.OnToggleSourceMode()
			return
		}
		c.ToggleSourceMode()
	}

	c.canvas.onToggleSourceMode = toggleMode
	c.canvas.onUndo = c.Undo
	c.canvas.onRedo = c.Redo
	c.cmd.onCaretMove = c.canvas.notifyUIOnly

	c.source = newSourceViewAdapter(
		session,
		pal,
		fontSizeSig,
		lh,
		c.Undo,
		c.Redo,
		toggleMode,
		c.handleSourceReconcile,
	)

	return c
}

func (c *Controller) handleSessionMutation(tx doc.Transaction) {
	if c.resyncProjectionIfDrifted() {
		// The incremental projections no longer matched the authoritative text; both
		// were rebuilt from it, so every canvas measurement must be redone as well.
		c.canvas.syncFull()
		c.source.SyncFromSession(nil)
	} else if len(tx.Edits) == 1 {
		e := tx.Edits[0]
		c.canvas.syncAfterEdit(e.Start, e.End, len(e.Text))
		c.source.SyncFromSession(tx.Edits)
	} else {
		c.canvas.syncFull()
		c.source.SyncFromSession(tx.Edits)
	}
	c.canvas.RevealCaret()
	if c.canvas.el != (ui.Element{}) {
		c.canvas.el.Repaint()
	}
	if c.callbacks.OnStateChange != nil {
		c.callbacks.OnStateChange()
	}
}

func (c *Controller) handleSourceReconcile(tx doc.Transaction) {
	if c.syncEditProjection(tx.Edits) {
		c.canvas.syncFull()
	} else if len(tx.Edits) == 1 {
		e := tx.Edits[0]
		c.canvas.syncAfterEdit(e.Start, e.End, len(e.Text))
	} else {
		c.canvas.syncFull()
	}
	if c.callbacks.OnStateChange != nil {
		c.callbacks.OnStateChange()
	}
}

// resyncProjectionIfDrifted verifies that the incremental syntax and typeset
// projections still describe exactly what the Session holds, rebuilding both
// from the Session text when they do not. Byte offsets from a drifted projection
// point past the end of the real text, and the next slice of it panics; this is
// the last line of defence behind the incremental sync paths.
func (c *Controller) resyncProjectionIfDrifted() bool {
	if !resyncProjectionFromSession(c.session, c.synDoc, c.projector) {
		return false
	}
	c.projectionResyncs++
	return true
}

// syncEditProjection applies edits to the syntax and typeset projections and
// reports whether they had to be rebuilt because the incremental result no longer
// matched the Session text. Callers must then sync the whole canvas.
func (c *Controller) syncEditProjection(edits []doc.ByteEdit) bool {
	syncProjectionWithEdits(c.synDoc, c.projector, edits)
	return c.resyncProjectionIfDrifted()
}

// View returns the active editor view (WYSIWYG or Source Mode) switched
// reactively via the sourceMode signal.
func (c *Controller) View() ui.Element {
	return ui.Column().
		Style(style.Of(style.Grow(1), style.Width(style.Fill), style.Height(style.Fill))).
		Children(func() {
			ui.Show(c.sourceMode, func() {
				el := c.source.View()
				if c.focusOnNextView {
					c.focusOnNextView = false
					el.Focus()
				}
			}, func() {
				el := c.canvas.View()
				if c.focusOnNextView {
					c.focusOnNextView = false
					el.Focus()
				}
			})
		})
}

// Canvas returns the WYSIWYGCanvas instance.
func (c *Controller) Canvas() *WYSIWYGCanvas { return c.canvas }

// SourceView returns the SourceViewAdapter instance.
func (c *Controller) SourceView() *SourceViewAdapter { return c.source }

// Session returns the authoritative *doc.Session.
func (c *Controller) Session() *doc.Session { return c.session }

// SyntaxDoc returns the current *syntax.Document.
func (c *Controller) SyntaxDoc() *syntax.Document { return c.synDoc }

// Projector returns the current *typeset.Projector.
func (c *Controller) Projector() *typeset.Projector { return c.projector }

// Outline returns document headings without triggering a re-parse (Invariant #6).
func (c *Controller) Outline() []syntax.HeadingItem { return c.synDoc.Outline() }

// SourceMode reports whether the editor is currently in Source Mode.
func (c *Controller) SourceMode() bool { return c.sourceMode.Peek() }

// SetSourceMode switches between WYSIWYG (false) and Source Mode (true),
// flushing active IME composition, resetting TypingBias to BiasDefault,
// incrementing ModeGen (Invariant #2), and synchronizing buffer/selection state.
func (c *Controller) SetSourceMode(on bool) uint64 {
	if c.sourceMode.Peek() == on {
		return c.session.ModeGen()
	}
	if !on {
		// Leaving source mode: flush any pending buffer edits into Session first.
		c.source.ReconcileFromBuffer()
		edSel := c.source.State().Selection()
		c.session.SetSelection(doc.Selection{Anchor: edSel.Anchor, Head: edSel.Head})
	}
	flushedTx, newGen, _ := c.session.ResetForModeSwitch()
	if flushedTx != nil && len(flushedTx.Edits) > 0 {
		c.syncEditProjection(flushedTx.Edits)
		c.canvas.syncFull()
	}
	c.canvas.goalX.Clear()
	c.canvas.refreshInlineState()
	c.source.SyncFromSession(nil)
	c.focusOnNextView = true
	c.sourceMode.Set(on)
	if c.callbacks.OnStateChange != nil {
		c.callbacks.OnStateChange()
	}
	return newGen
}

// ToggleSourceMode toggles between WYSIWYG and Source Mode (Cmd+/).
func (c *Controller) ToggleSourceMode() uint64 {
	return c.SetSourceMode(!c.sourceMode.Peek())
}

// ModeGen returns the current mode-switch generation counter.
func (c *Controller) ModeGen() uint64 { return c.session.ModeGen() }

// CanUndo reports whether an undoable transaction exists.
func (c *Controller) CanUndo() bool {
	if c.sourceMode.Peek() {
		c.source.ReconcileFromBuffer()
	}
	return c.session.CanUndo()
}

// CanRedo reports whether a redoable transaction exists.
func (c *Controller) CanRedo() bool {
	if c.sourceMode.Peek() {
		c.source.ReconcileFromBuffer()
	}
	return c.session.CanRedo()
}

// Undo reverts the latest transaction on the shared WYSIWYG/Source undo stack.
func (c *Controller) Undo() bool {
	if c.sourceMode.Peek() {
		c.source.ReconcileFromBuffer()
	}
	tx, ok := c.session.Undo()
	if !ok {
		return false
	}
	drifted := c.syncEditProjection(tx.Inverse)
	if drifted || len(tx.Inverse) != 1 {
		c.canvas.syncFull()
	} else {
		e := tx.Inverse[0]
		c.canvas.syncAfterEdit(e.Start, e.End, len(e.Text))
	}
	c.canvas.goalX.Clear()
	c.canvas.RevealCaret()
	c.source.SyncFromSession(tx.Inverse)
	if c.canvas.el != (ui.Element{}) {
		c.canvas.el.Repaint()
	}
	if c.callbacks.OnStateChange != nil {
		c.callbacks.OnStateChange()
	}
	return true
}

// Redo reapplies the latest undone transaction on the shared undo stack.
func (c *Controller) Redo() bool {
	if c.sourceMode.Peek() {
		c.source.ReconcileFromBuffer()
	}
	tx, ok := c.session.Redo()
	if !ok {
		return false
	}
	drifted := c.syncEditProjection(tx.Edits)
	if drifted || len(tx.Edits) != 1 {
		c.canvas.syncFull()
	} else {
		e := tx.Edits[0]
		c.canvas.syncAfterEdit(e.Start, e.End, len(e.Text))
	}
	c.canvas.goalX.Clear()
	c.canvas.RevealCaret()
	c.source.SyncFromSession(tx.Edits)
	if c.canvas.el != (ui.Element{}) {
		c.canvas.el.Repaint()
	}
	if c.callbacks.OnStateChange != nil {
		c.callbacks.OnStateChange()
	}
	return true
}

// Dirty reports whether the document differs from the last saved version.
func (c *Controller) Dirty() bool { return c.session.Dirty() }

// MarkSaved marks the current document state as saved.
func (c *Controller) MarkSaved() { c.session.MarkSaved() }

// SerializeToDisk returns exact disk bytes preserving per-line LineEndings.
func (c *Controller) SerializeToDisk() []byte {
	if c.sourceMode.Peek() {
		c.source.ReconcileFromBuffer()
	}
	return c.session.SerializeToDisk()
}

// Text returns the normalized UTF-8 source text.
func (c *Controller) Text() string { return c.session.Text() }

// FlushIME commits any active IME preedit text as OriginIMECommit.
func (c *Controller) FlushIME() bool {
	tx, ok, err := c.session.FlushComposition()
	if err != nil || !ok {
		return false
	}
	syncProjectionWithEdits(c.synDoc, c.projector, tx.Edits)
	c.handleSessionMutation(tx)
	return true
}

// ReloadFromDisk applies external disk changes as OriginRemote without clearing
// the undo stack, rebasing active selections and history transactions.
func (c *Controller) ReloadFromDisk(raw []byte) error {
	c.FlushIME()
	oldText := c.session.Text()
	newNorm := doc.NormalizeLineEndings(string(raw))
	if oldText == newNorm {
		return nil
	}
	edit := minimalRuneDiffEdit(oldText, newNorm)
	tx, err := c.session.Apply([]doc.ByteEdit{edit}, c.session.Selection(), doc.OriginRemote)
	if err != nil {
		return err
	}
	if len(tx.Edits) > 0 {
		drifted := c.syncEditProjection(tx.Edits)
		if drifted || len(tx.Edits) != 1 {
			c.canvas.syncFull()
		} else {
			e := tx.Edits[0]
			c.canvas.syncAfterEdit(e.Start, e.End, len(e.Text))
		}
		c.source.SyncFromSession(tx.Edits)
		if c.canvas.el != (ui.Element{}) {
			c.canvas.el.Repaint()
		}
		if c.callbacks.OnStateChange != nil {
			c.callbacks.OnStateChange()
		}
	}
	return nil
}

// RestoreDraft replaces the document contents with rawDraft as a single
// undoable OriginCommand transaction (Invariant #10).
func (c *Controller) RestoreDraft(rawDraft []byte) error {
	afterSel := doc.Selection{Anchor: 0, Head: 0}
	tx, err := c.session.ApplyDraftRestore(rawDraft, afterSel)
	if err != nil {
		return err
	}
	if len(tx.Edits) > 0 {
		c.synDoc.Set(c.session.Text())
		c.projector.Set(c.synDoc)
		c.canvas.syncFull()
		c.source.SyncFromSession(nil)
		if c.canvas.el != (ui.Element{}) {
			c.canvas.el.Repaint()
		}
		if c.callbacks.OnStateChange != nil {
			c.callbacks.OnStateChange()
		}
	}
	return nil
}

// SetFontSize updates the shared font size for both WYSIWYG and Source Mode.
func (c *Controller) SetFontSize(px int) {
	if px <= 0 {
		return
	}
	c.fontSize.Set(float32(px))
	c.canvas.invalidateMeasurements()
	if c.canvas.el != (ui.Element{}) {
		c.canvas.el.Repaint()
	}
	c.source.State().Font.Size = float32(px)
	c.source.State().Refresh()
}

// SetLineHeight updates line height for both WYSIWYG and Source Mode.
func (c *Controller) SetLineHeight(lh float64) {
	if lh <= 0 {
		return
	}
	c.canvas.SetLineHeight(lh)
	c.source.SetLineHeight(lh)
}

// SetMaxWidth updates the maximum content width in WYSIWYG mode.
func (c *Controller) SetMaxWidth(px int) {
	c.canvas.SetMaxWidth(px)
}

// SetDark switches between default light and dark palettes without re-shaping.
func (c *Controller) SetDark(dark bool) {
	if c.dark == dark && c.palette.Dark == dark {
		return
	}
	c.dark = dark
	if dark {
		c.SetPalette(DefaultDarkPalette())
	} else {
		c.SetPalette(DefaultLightPalette())
	}
}

// SetPalette applies a custom Palette without re-shaping cached layouts.
func (c *Controller) SetPalette(p Palette) {
	c.palette = p
	c.dark = p.Dark
	c.canvas.SetPalette(p)
	c.source.SetPalette(p)
}

// Palette returns the active Palette.
func (c *Controller) Palette() Palette { return c.palette }

// SetSearchHighlights updates highlighted search matches on the WYSIWYG canvas.
func (c *Controller) SetSearchHighlights(matches []doc.SearchMatch, activeIdx int) {
	c.canvas.SetSearchHighlights(matches, activeIdx)
}

// JumpToOffset moves the caret to srcOff, reveals it in the viewport, and focuses
// the active editor view (used by Outline clicks and search navigation).
func (c *Controller) JumpToOffset(srcOff int) {
	c.session.SetSelection(doc.Selection{Anchor: srcOff, Head: srcOff})
	if c.sourceMode.Peek() {
		sel := c.session.Selection()
		c.source.State().Select(sel.Anchor, sel.Head)
		c.source.Focus()
		return
	}
	c.canvas.goalX.Clear()
	c.canvas.RevealCaret()
	c.canvas.notifyUIOnly()
	c.canvas.Focus()
}

// SelectedPlainAndHTML returns the selected plain text and clean HTML fragment.
func (c *Controller) SelectedPlainAndHTML() (plain, htmlStr string) {
	return c.canvas.SelectedPlainAndHTML()
}

// CopyDocumentHTML renders the entire document to clean, escaped HTML.
func (c *Controller) CopyDocumentHTML() string {
	src := c.session.Text()
	return RenderHTML(c.synDoc, src, 0, len(src))
}

// ScrollY returns the active editor view's vertical scroll offset in DIPs.
func (c *Controller) ScrollY() float64 {
	if c.sourceMode.Peek() {
		return c.source.State().ScrollY()
	}
	return c.canvas.ScrollY()
}

// SetScrollY updates the active editor view's vertical scroll offset in DIPs.
func (c *Controller) SetScrollY(y float64) {
	if c.sourceMode.Peek() {
		c.source.State().SetScrollY(y)
		return
	}
	c.canvas.SetScrollY(y)
}

// Focus gives keyboard focus to whichever editor view is currently active.
func (c *Controller) Focus() {
	if c.sourceMode.Peek() {
		c.source.Focus()
		return
	}
	c.canvas.Focus()
}

// LayoutStats returns LayoutCache (Shapes, Hits, Evictions) counters.
func (c *Controller) LayoutStats() (shapes, hits, evictions int) {
	return c.canvas.LayoutStats()
}

// --- Command Forwarding ---

func (c *Controller) InsertText(text string) bool          { return c.cmd.InsertText(text) }
func (c *Controller) ToggleBold() bool                     { return c.cmd.ToggleBold() }
func (c *Controller) ToggleItalic() bool                   { return c.cmd.ToggleItalic() }
func (c *Controller) ToggleStrike() bool                   { return c.cmd.ToggleStrike() }
func (c *Controller) ToggleInlineCode() bool               { return c.cmd.ToggleInlineCode() }
func (c *Controller) ToggleHighlight() bool                { return c.cmd.ToggleHighlight() }
func (c *Controller) InsertLink(url string) bool           { return c.cmd.InsertLink(url) }
func (c *Controller) SetHeading(level int) bool            { return c.cmd.SetHeading(level) }
func (c *Controller) ToggleTask(blockIdx int) bool         { return c.cmd.ToggleTask(blockIdx) }
func (c *Controller) InsertImageMarkdown(p, a string) bool { return c.cmd.InsertImageMarkdown(p, a) }
func (c *Controller) HandleEnter() bool                    { return c.cmd.HandleEnter() }
func (c *Controller) HandleShiftEnter() bool               { return c.cmd.HandleShiftEnter() }
func (c *Controller) HandleBackspace() bool                { return c.cmd.HandleBackspace() }
func (c *Controller) HandleDelete() bool                   { return c.cmd.HandleDelete() }
func (c *Controller) HandleTab(shift bool) bool            { return c.cmd.HandleTab(shift) }

// InsertTable inserts a new GFM table of rows data rows and cols columns at the
// caret and reports whether the document changed.
func (c *Controller) InsertTable(rows, cols int) bool { return c.cmd.InsertTable(rows, cols) }

func minimalRuneDiffEdit(oldText, newText string) doc.ByteEdit {
	maxPrefix := min(len(oldText), len(newText))
	prefixLen := 0
	for prefixLen < maxPrefix && oldText[prefixLen] == newText[prefixLen] {
		prefixLen++
	}
	for prefixLen > 0 && (!utf8.RuneStart(oldText[prefixLen]) || !utf8.RuneStart(newText[prefixLen])) {
		prefixLen--
	}

	maxSuffix := min(len(oldText)-prefixLen, len(newText)-prefixLen)
	suffixLen := 0
	for suffixLen < maxSuffix && oldText[len(oldText)-1-suffixLen] == newText[len(newText)-1-suffixLen] {
		suffixLen++
	}
	for suffixLen > 0 && (!utf8.RuneStart(oldText[len(oldText)-suffixLen]) || !utf8.RuneStart(newText[len(newText)-suffixLen])) {
		suffixLen--
	}

	return doc.ByteEdit{
		Start: prefixLen,
		End:   len(oldText) - suffixLen,
		Text:  newText[prefixLen : len(newText)-suffixLen],
	}
}
