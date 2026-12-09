package doc

import (
	"bytes"
	"slices"
	"strings"
)

type sessionConfig struct {
	clock            Clock
	coalesceWindowMs int64
	maxHistory       int
}

// Option configures a Session.
type Option func(*sessionConfig)

// WithClock overrides the timestamp source used for undo coalescing.
func WithClock(c Clock) Option {
	return func(cfg *sessionConfig) {
		if c != nil {
			cfg.clock = c
		}
	}
}

// WithCoalesceWindowMs sets the maximum milliseconds between adjacent single-line
// edits that can coalesce into one undo step (default 800).
func WithCoalesceWindowMs(ms int64) Option {
	return func(cfg *sessionConfig) {
		cfg.coalesceWindowMs = ms
	}
}

// WithMaxHistory sets the maximum number of undo steps retained (default 500;
// non-positive values disable trimming).
func WithMaxHistory(n int) Option {
	return func(cfg *sessionConfig) {
		cfg.maxHistory = n
	}
}

// Session is the authoritative document state owning the Buffer, Selection,
// shared WYSIWYG/Source undo-redo history, and temporary IME Composition overlay.
type Session struct {
	buf              *Buffer
	sel              Selection
	comp             Composition
	undoStack        []Transaction
	redoStack        []Transaction
	curVersion       uint64
	savedVersion     uint64
	nextVersion      uint64
	curEpoch         uint64
	savedEpoch       uint64
	modeGen          uint64
	clock            Clock
	coalesceWindowMs int64
	maxHistory       int
}

// NewSession initializes a Session from raw disk bytes.
func NewSession(rawDisk []byte, opts ...Option) *Session {
	cfg := sessionConfig{
		clock:            defaultClock,
		coalesceWindowMs: 800,
		maxHistory:       500,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}
	return &Session{
		buf:              NewBufferFromDisk(rawDisk),
		nextVersion:      1,
		clock:            cfg.clock,
		coalesceWindowMs: cfg.coalesceWindowMs,
		maxHistory:       cfg.maxHistory,
	}
}

// Text returns the normalized UTF-8 source text.
func (s *Session) Text() string { return s.buf.Text() }

// SerializeToDisk returns the exact disk bytes preserving per-line LineEndings.
func (s *Session) SerializeToDisk() []byte { return s.buf.SerializeToDisk() }

// Len returns the UTF-8 byte length of the normalized source text.
func (s *Session) Len() int { return s.buf.Len() }

// Buffer returns a read-only snapshot clone of the underlying Buffer.
func (s *Session) Buffer() *Buffer { return s.buf.Clone() }

// Version returns the current document state version.
func (s *Session) Version() uint64 { return s.curVersion }

// SavedVersion returns the version recorded by the latest MarkSaved (or 0 initially).
func (s *Session) SavedVersion() uint64 { return s.savedVersion }

// Dirty reports whether the current document state differs from the last saved state.
func (s *Session) Dirty() bool {
	return s.curVersion != s.savedVersion || s.curEpoch != s.savedEpoch
}

// ModeGen returns the mode-switch generation counter.
func (s *Session) ModeGen() uint64 { return s.modeGen }

// Selection returns the current Selection.
func (s *Session) Selection() Selection { return s.sel }

// Composition returns the current IME Composition overlay.
func (s *Session) Composition() Composition { return s.comp }

// CanUndo reports whether Undo has at least one transaction available.
func (s *Session) CanUndo() bool { return len(s.undoStack) > 0 }

// CanRedo reports whether Redo has at least one transaction available.
func (s *Session) CanRedo() bool { return len(s.redoStack) > 0 }

// UndoLen returns the number of entries in the undo stack.
func (s *Session) UndoLen() int { return len(s.undoStack) }

// RedoLen returns the number of entries in the redo stack.
func (s *Session) RedoLen() int { return len(s.redoStack) }

// MarkSaved records the current state as clean.
func (s *Session) MarkSaved() {
	s.savedVersion = s.curVersion
	s.savedEpoch = s.curEpoch
}

// SetSelection updates the selection, clamping to [0, Len()] and snapping to UTF-8 rune boundaries.
func (s *Session) SetSelection(sel Selection) {
	s.sel = s.clampSnapSel(sel)
}

func (s *Session) clampSnapSel(sel Selection) Selection {
	clamped := sel.Clamp(s.buf.Len())
	clamped.Anchor = SnapToRuneStart(s.buf.text, clamped.Anchor)
	clamped.Head = SnapToRuneStart(s.buf.text, clamped.Head)
	return clamped
}

func (s *Session) clampSnapComp(comp Composition) Composition {
	if !comp.Active {
		return comp
	}
	n := s.buf.Len()
	comp.ReplaceFrom = SnapToRuneStart(s.buf.text, clampInt(comp.ReplaceFrom, 0, n))
	comp.ReplaceTo = SnapToRuneStart(s.buf.text, clampInt(comp.ReplaceTo, 0, n))
	if comp.ReplaceTo < comp.ReplaceFrom {
		comp.ReplaceTo = comp.ReplaceFrom
	}
	return comp
}

// ResetForModeSwitch flushes any active IME composition (committing as OriginIMECommit),
// resets Selection.Bias to BiasDefault, and increments ModeGen.
func (s *Session) ResetForModeSwitch() (flushedTx *Transaction, newModeGen uint64, err error) {
	tx, ok, err := s.FlushComposition()
	if err != nil {
		return nil, s.modeGen, err
	}
	s.sel.Bias = BiasDefault
	s.modeGen++
	if ok {
		return &tx, s.modeGen, nil
	}
	return nil, s.modeGen, nil
}

// Apply validates and applies edits to the Session under the given EditOrigin.
func (s *Session) Apply(edits []ByteEdit, afterSel Selection, origin EditOrigin) (Transaction, error) {
	return s.applyInternal(edits, nil, afterSel, origin, false, 0, 0)
}

func (s *Session) applyInternal(
	edits []ByteEdit,
	explicitInserted [][]LineEnding,
	afterSel Selection,
	origin EditOrigin,
	hasDefaultEOL bool,
	beforeDefault LineEnding,
	afterDefault LineEnding,
) (Transaction, error) {
	prepared, err := s.buf.validateAndPrepareEdits(edits)
	if err != nil {
		return Transaction{}, err
	}
	if len(prepared) == 0 {
		return Transaction{}, nil
	}
	allNoOp := true
	for _, item := range prepared {
		if item.edit.Start != item.edit.End || item.normText != "" {
			allNoOp = false
			break
		}
	}
	if allNoOp && !hasDefaultEOL {
		return Transaction{}, nil
	}

	normEdits, inverse, patches, err := s.buf.applyWithPatches(edits, explicitInserted)
	if err != nil {
		return Transaction{}, err
	}

	now := s.clock()
	beforeSel := s.sel
	prevVer := s.curVersion
	newVer := s.nextVersion
	s.nextVersion++
	s.curVersion = newVer

	if origin == OriginRemote {
		s.curEpoch++
		if hasDefaultEOL {
			s.buf.defaultEOL = afterDefault
		}
		s.sel = s.clampSnapSel(RebaseSelection(s.sel, normEdits))
		s.comp = s.clampSnapComp(RebaseComposition(s.comp, normEdits))
		sortedRemote := prepareRemoteEdits(normEdits)
		s.rebaseHistoryStacks(sortedRemote)
		return Transaction{
			Version:     newVer,
			Edits:       normEdits,
			Inverse:     inverse,
			BeforeSel:   beforeSel,
			AfterSel:    s.sel,
			Origin:      origin,
			Timestamp:   now,
			prevVersion: prevVer,
			modeGen:     s.modeGen,
			eolPatches:  patches,
		}, nil
	}

	if hasDefaultEOL {
		s.buf.defaultEOL = afterDefault
	}
	clampedAfter := s.clampSnapSel(afterSel)
	s.sel = clampedAfter
	s.redoStack = nil

	if !hasDefaultEOL && len(s.undoStack) > 0 {
		atSavePoint := prevVer == s.savedVersion && s.curEpoch == s.savedEpoch
		if canCoalesce(s.undoStack[len(s.undoStack)-1], origin, normEdits, inverse, now, s.coalesceWindowMs, s.modeGen, atSavePoint) {
			mergeCoalescedTransaction(&s.undoStack[len(s.undoStack)-1], normEdits[0], inverse[0], clampedAfter, now, newVer)
			// The undo stack keeps the merged, cumulative transaction so one Undo
			// reverts the whole run of typing, but the caller must only be told about
			// the bytes this call applied. Returning the merged Edits (e.g. Start 1,
			// End 3 after two Backspaces) made every incremental consumer - syntax
			// document, projector, canvas sync, source view - advance by the wrong
			// amount, and the first later slice of Session.Text() panicked.
			return cloneTransaction(Transaction{
				Version:     newVer,
				Edits:       normEdits,
				Inverse:     inverse,
				BeforeSel:   beforeSel,
				AfterSel:    clampedAfter,
				Origin:      origin,
				Timestamp:   now,
				prevVersion: prevVer,
				modeGen:     s.modeGen,
				eolPatches:  patches,
			}), nil
		}
	}

	tx := Transaction{
		Version:       newVer,
		Edits:         normEdits,
		Inverse:       inverse,
		BeforeSel:     beforeSel,
		AfterSel:      clampedAfter,
		Origin:        origin,
		Timestamp:     now,
		prevVersion:   prevVer,
		modeGen:       s.modeGen,
		eolPatches:    patches,
		hasDefaultEOL: hasDefaultEOL,
		beforeDefault: beforeDefault,
		afterDefault:  afterDefault,
	}
	s.undoStack = append(s.undoStack, tx)
	s.undoStack = trimUndoHistory(s.undoStack, s.maxHistory)
	return cloneTransaction(tx), nil
}

func (s *Session) rebaseHistoryStacks(sortedRemote []preparedRemoteEdit) {
	if len(s.undoStack) > 0 {
		kept := s.undoStack[:0]
		for _, tx := range s.undoStack {
			if rebased, ok := rebaseAppliedTransactionPrepared(tx, sortedRemote); ok {
				kept = append(kept, rebased)
			}
		}
		s.undoStack = kept
	}
	if len(s.redoStack) > 0 {
		kept := s.redoStack[:0]
		for _, tx := range s.redoStack {
			if rebased, ok := rebaseRedoTransactionPrepared(tx, sortedRemote); ok {
				kept = append(kept, rebased)
			}
		}
		s.redoStack = kept
	}
}

// ApplyDraftRestore replaces the document contents with rawDraft as a single
// undoable OriginCommand Transaction while preserving per-line EOL restoration on Undo.
func (s *Session) ApplyDraftRestore(rawDraft []byte, afterSel Selection) (Transaction, error) {
	s.CancelComposition()
	if bytes.Equal(rawDraft, s.buf.SerializeToDisk()) {
		return Transaction{}, nil
	}
	draftBuf := NewBufferFromDisk(rawDraft)
	insertedEOLs := slices.Clone(draftBuf.lineEOLs[:len(draftBuf.lineEOLs)-1])
	beforeDef := s.buf.defaultEOL
	afterDef := draftBuf.defaultEOL

	edits := []ByteEdit{{
		Start: 0,
		End:   s.buf.Len(),
		Text:  draftBuf.text,
	}}
	return s.applyInternal(edits, [][]LineEnding{insertedEOLs}, afterSel, OriginCommand, true, beforeDef, afterDef)
}

// Undo reverts the latest transaction on the undo stack.
// If an IME composition is active, Undo cancels the un-committed composition first;
// callers (such as mode switch or save) that want preedit committed must call
// FlushComposition before Undo.
func (s *Session) Undo() (Transaction, bool) {
	if s.comp.Active {
		s.CancelComposition()
	}
	if len(s.undoStack) == 0 {
		return Transaction{}, false
	}
	tx := s.undoStack[len(s.undoStack)-1]
	s.undoStack = s.undoStack[:len(s.undoStack)-1]

	explicitEOLs := make([][]LineEnding, len(tx.eolPatches))
	for i, p := range tx.eolPatches {
		explicitEOLs[i] = p.deletedEOLs
	}
	if _, _, _, err := s.buf.applyWithPatches(tx.Inverse, explicitEOLs); err != nil {
		// Restore stack on unexpected failure.
		s.undoStack = append(s.undoStack, tx)
		return Transaction{}, false
	}
	if tx.hasDefaultEOL {
		s.buf.defaultEOL = tx.beforeDefault
	}
	s.redoStack = append(s.redoStack, tx)
	s.curVersion = tx.prevVersion
	s.sel = s.clampSnapSel(tx.BeforeSel)
	return cloneTransaction(tx), true
}

// Redo re-applies the latest undone transaction on the redo stack.
// If an IME composition is active, Redo cancels the un-committed composition first.
func (s *Session) Redo() (Transaction, bool) {
	if s.comp.Active {
		s.CancelComposition()
	}
	if len(s.redoStack) == 0 {
		return Transaction{}, false
	}
	tx := s.redoStack[len(s.redoStack)-1]
	s.redoStack = s.redoStack[:len(s.redoStack)-1]

	explicitEOLs := make([][]LineEnding, len(tx.eolPatches))
	for i, p := range tx.eolPatches {
		explicitEOLs[i] = p.insertedEOLs
	}
	if _, _, _, err := s.buf.applyWithPatches(tx.Edits, explicitEOLs); err != nil {
		s.redoStack = append(s.redoStack, tx)
		return Transaction{}, false
	}
	if tx.hasDefaultEOL {
		s.buf.defaultEOL = tx.afterDefault
	}
	s.undoStack = append(s.undoStack, tx)
	s.curVersion = tx.Version
	s.sel = s.clampSnapSel(tx.AfterSel)
	return cloneTransaction(tx), true
}

// SetMarkedText updates the temporary IME composition overlay without modifying
// Buffer, Version, undo history, or Dirty(). Consecutive calls replace the preedit state.
func (s *Session) SetMarkedText(replaceFrom, replaceTo int, text string, selStart, selEnd int) error {
	if replaceFrom < 0 || replaceTo < replaceFrom || replaceTo > s.buf.Len() {
		return ErrInvalidRange
	}
	if !IsRuneBoundary(s.buf.text, replaceFrom) || !IsRuneBoundary(s.buf.text, replaceTo) {
		return ErrInvalidUTF8Boundary
	}
	if selStart < 0 || selEnd < selStart || selEnd > len(text) {
		return ErrInvalidRange
	}
	if !IsRuneBoundary(text, selStart) || !IsRuneBoundary(text, selEnd) {
		return ErrInvalidUTF8Boundary
	}
	s.comp = Composition{
		Active:      true,
		ReplaceFrom: replaceFrom,
		ReplaceTo:   replaceTo,
		Text:        text,
		SelStart:    selStart,
		SelEnd:      selEnd,
	}
	return nil
}

// CommitComposition commits text as an isolated OriginIMECommit transaction,
// replacing [comp.ReplaceFrom, comp.ReplaceTo) if active (or current Selection otherwise),
// and clears the active composition overlay.
func (s *Session) CommitComposition(text string) (Transaction, bool, error) {
	var from, to int
	if s.comp.Active {
		from, to = s.comp.ReplaceFrom, s.comp.ReplaceTo
		s.comp = Composition{}
	} else {
		from, to = s.sel.Ordered()
	}
	norm := NormalizeLineEndings(text)
	if from == to && norm == "" {
		return Transaction{}, false, nil
	}
	afterOff := from + len(norm)
	afterSel := Selection{
		Anchor:   afterOff,
		Head:     afterOff,
		Upstream: s.sel.Upstream,
		Bias:     s.sel.Bias,
	}
	tx, err := s.Apply([]ByteEdit{{Start: from, End: to, Text: norm}}, afterSel, OriginIMECommit)
	if err != nil {
		return Transaction{}, false, err
	}
	return tx, true, nil
}

// UnmarkText commits the active Composition.Text as OriginIMECommit and clears
// the overlay. If no composition is active, it returns (Transaction{}, false, nil).
func (s *Session) UnmarkText() (Transaction, bool, error) {
	if !s.comp.Active {
		return Transaction{}, false, nil
	}
	return s.CommitComposition(s.comp.Text)
}

// CancelComposition discards the active IME composition without modifying Buffer or Dirty().
func (s *Session) CancelComposition() {
	s.comp = Composition{}
}

// FlushComposition commits any active IME preedit text via UnmarkText.
func (s *Session) FlushComposition() (Transaction, bool, error) {
	return s.UnmarkText()
}

// ReconcileSourceText diffs normalized newText against s.Text() using minimal
// UTF-8 rune-aligned common prefix and suffix, and commits a single Transaction
// if they differ.
func (s *Session) ReconcileSourceText(newText string, afterSel Selection, origin EditOrigin) (Transaction, bool, error) {
	oldText := s.buf.text
	newNorm := NormalizeLineEndings(newText)
	if oldText == newNorm {
		return Transaction{}, false, nil
	}

	maxPrefix := min(len(oldText), len(newNorm))
	prefixLen := 0
	for prefixLen < maxPrefix && oldText[prefixLen] == newNorm[prefixLen] {
		prefixLen++
	}
	for prefixLen > 0 && (!IsRuneBoundary(oldText, prefixLen) || !IsRuneBoundary(newNorm, prefixLen)) {
		prefixLen--
	}

	maxSuffix := min(len(oldText)-prefixLen, len(newNorm)-prefixLen)
	suffixLen := 0
	for suffixLen < maxSuffix && oldText[len(oldText)-1-suffixLen] == newNorm[len(newNorm)-1-suffixLen] {
		suffixLen++
	}
	for suffixLen > 0 && (!IsRuneBoundary(oldText, len(oldText)-suffixLen) || !IsRuneBoundary(newNorm, len(newNorm)-suffixLen)) {
		suffixLen--
	}

	edit := ByteEdit{
		Start: prefixLen,
		End:   len(oldText) - suffixLen,
		Text:  newNorm[prefixLen : len(newNorm)-suffixLen],
	}
	tx, err := s.Apply([]ByteEdit{edit}, afterSel, origin)
	if err != nil {
		return Transaction{}, false, err
	}
	return tx, true, nil
}

type emptyMarkerSpec struct {
	token string
	ch    byte
}

var emptyMarkerSpecs = []emptyMarkerSpec{
	{token: "**", ch: '*'},
	{token: "~~", ch: '~'},
	{token: "==", ch: '='},
	{token: "`", ch: '`'},
}

// CleanupEmptyMarkers checks whether caret sits directly in the middle of an
// empty inline marker pair ("****", "~~~~", "====", or two backticks) and returns the
// ByteEdit to delete it along with the updated caret offset.
// It avoids touching valid marker openings ("**bold**"), fenced code blocks
// ("```"), horizontal rules ("***"/"---"), escaped markers, and adjacent pairs
// ("**a****b**").
func CleanupEmptyMarkers(src string, caret int) (edit ByteEdit, newCaret int, ok bool) {
	if caret <= 0 || caret >= len(src) {
		return ByteEdit{}, 0, false
	}
	for _, spec := range emptyMarkerSpecs {
		n := len(spec.token)
		if caret < n || caret+n > len(src) {
			continue
		}
		markerStart := caret - n
		markerEnd := caret + n
		if src[markerStart:caret] != spec.token || src[caret:markerEnd] != spec.token {
			continue
		}
		if markerStart > 0 && src[markerStart-1] == spec.ch {
			continue
		}
		if markerEnd < len(src) && src[markerEnd] == spec.ch {
			continue
		}
		if isEscapedAt(src, markerStart) {
			continue
		}
		lineStart := strings.LastIndexByte(src[:markerStart], '\n') + 1
		if countStandaloneMarkers(src[lineStart:markerStart], spec.token, spec.ch)%2 != 0 {
			continue
		}
		return ByteEdit{Start: markerStart, End: markerEnd, Text: ""}, markerStart, true
	}
	return ByteEdit{}, 0, false
}

func isEscapedAt(s string, pos int) bool {
	bs := 0
	for i := pos - 1; i >= 0 && s[i] == '\\'; i-- {
		bs++
	}
	return bs%2 == 1
}

func countStandaloneMarkers(segment string, token string, ch byte) int {
	n := len(token)
	count := 0
	for i := 0; i <= len(segment)-n; {
		if segment[i] == ch {
			runEnd := i + 1
			for runEnd < len(segment) && segment[runEnd] == ch {
				runEnd++
			}
			if runEnd-i == n && !isEscapedAt(segment, i) {
				count++
			}
			i = runEnd
			continue
		}
		i++
	}
	return count
}
