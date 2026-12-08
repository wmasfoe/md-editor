package doc

import (
	"slices"
	"sort"
)

type preparedRemoteEdit struct {
	start   int
	end     int
	text    string
	normLen int
	delta   int
}

func prepareRemoteEdits(remoteEdits []ByteEdit) []preparedRemoteEdit {
	if len(remoteEdits) == 0 {
		return nil
	}
	out := make([]preparedRemoteEdit, len(remoteEdits))
	for i, e := range remoteEdits {
		norm := NormalizeLineEndings(e.Text)
		out[i] = preparedRemoteEdit{
			start:   e.Start,
			end:     e.End,
			text:    norm,
			normLen: len(norm),
			delta:   len(norm) - (e.End - e.Start),
		}
	}
	if len(out) > 1 {
		sort.SliceStable(out, func(i, j int) bool {
			if out[i].start != out[j].start {
				return out[i].start < out[j].start
			}
			return out[i].end < out[j].end
		})
	}
	return out
}

// RebaseOffset maps a source byte offset off across simultaneous pre-edit remoteEdits.
// biasRight controls placement when off lies at a pure insertion point or strictly
// inside a replaced range.
func RebaseOffset(off int, remoteEdits []ByteEdit, biasRight bool) int {
	if len(remoteEdits) == 0 {
		return off
	}
	return rebaseOffsetPrepared(off, prepareRemoteEdits(remoteEdits), biasRight)
}

func rebaseOffsetPrepared(off int, sorted []preparedRemoteEdit, biasRight bool) int {
	cumDelta := 0
	for _, r := range sorted {
		if off < r.start {
			return max(0, off+cumDelta)
		}
		if r.start == r.end {
			if off == r.start {
				if biasRight {
					return max(0, off+cumDelta+r.normLen)
				}
				return max(0, off+cumDelta)
			}
			cumDelta += r.delta
			continue
		}
		if off == r.start {
			return max(0, off+cumDelta)
		}
		if off < r.end {
			if biasRight {
				return max(0, r.start+cumDelta+r.normLen)
			}
			return max(0, r.start+cumDelta)
		}
		cumDelta += r.delta
	}
	return max(0, off+cumDelta)
}

// RebaseSelection maps a Selection across remoteEdits, preserving direction,
// Upstream affinity, and TypingBias.
func RebaseSelection(sel Selection, remoteEdits []ByteEdit) Selection {
	if len(remoteEdits) == 0 {
		return sel
	}
	return rebaseSelectionPrepared(sel, prepareRemoteEdits(remoteEdits))
}

func rebaseSelectionPrepared(sel Selection, sorted []preparedRemoteEdit) Selection {
	if sel.IsCollapsed() {
		pos := rebaseOffsetPrepared(sel.Anchor, sorted, false)
		sel.Anchor = pos
		sel.Head = pos
		return sel
	}
	from, to := sel.Ordered()
	newFrom := rebaseOffsetPrepared(from, sorted, true)
	newTo := rebaseOffsetPrepared(to, sorted, false)
	if newTo < newFrom {
		newTo = newFrom
	}
	if sel.Anchor <= sel.Head {
		sel.Anchor = newFrom
		sel.Head = newTo
	} else {
		sel.Anchor = newTo
		sel.Head = newFrom
	}
	return sel
}

// RebaseComposition maps an active Composition's source replacement span across remoteEdits.
func RebaseComposition(comp Composition, remoteEdits []ByteEdit) Composition {
	if !comp.Active || len(remoteEdits) == 0 {
		return comp
	}
	sorted := prepareRemoteEdits(remoteEdits)
	if comp.ReplaceFrom == comp.ReplaceTo {
		pos := rebaseOffsetPrepared(comp.ReplaceFrom, sorted, false)
		comp.ReplaceFrom = pos
		comp.ReplaceTo = pos
		return comp
	}
	newFrom := rebaseOffsetPrepared(comp.ReplaceFrom, sorted, true)
	newTo := rebaseOffsetPrepared(comp.ReplaceTo, sorted, false)
	if newTo < newFrom {
		newTo = newFrom
	}
	comp.ReplaceFrom = newFrom
	comp.ReplaceTo = newTo
	return comp
}

func rangesConflict(target ByteEdit, r preparedRemoteEdit) bool {
	if target.Start < target.End {
		if r.start == r.end {
			return target.Start < r.start && r.start < target.End
		}
		return r.start < target.End && r.end > target.Start
	}
	// Empty target range (pure deletion inverse / pure insertion redo):
	// conflict only when remote strictly spans across the point.
	return r.start < target.Start && r.end > target.Start
}

func isRemoteBeforeEdit(r preparedRemoteEdit, e ByteEdit) bool {
	if e.Start < e.End {
		return r.end <= e.Start
	}
	return r.end <= e.Start && r.start < e.Start
}

func mapRemoteAcrossApplied(sortedRemote []preparedRemoteEdit, applied []ByteEdit) []preparedRemoteEdit {
	mapped := make([]preparedRemoteEdit, len(sortedRemote))
	for i, r := range sortedRemote {
		shift := 0
		for _, e := range applied {
			if !isRemoteBeforeEdit(r, e) {
				shift += len(e.Text) - (e.End - e.Start)
			}
		}
		mapped[i] = preparedRemoteEdit{
			start:   r.start + shift,
			end:     r.end + shift,
			text:    r.text,
			normLen: r.normLen,
			delta:   r.delta,
		}
	}
	return mapped
}

func cloneTransaction(tx Transaction) Transaction {
	out := tx
	out.Edits = slices.Clone(tx.Edits)
	out.Inverse = slices.Clone(tx.Inverse)
	if len(tx.eolPatches) > 0 {
		out.eolPatches = make([]eolEditPatch, len(tx.eolPatches))
		for i, p := range tx.eolPatches {
			out.eolPatches[i] = eolEditPatch{
				deletedEOLs:  slices.Clone(p.deletedEOLs),
				insertedEOLs: slices.Clone(p.insertedEOLs),
			}
		}
	}
	return out
}

// RebaseTransaction shifts an already-applied Transaction (whose Inverse is in current
// buffer coordinates) across remoteEdits. It returns (rebased, true) when remoteEdits do
// not overlap or invalidate any inverse range, or (Transaction{}, false) on conflict.
func RebaseTransaction(tx Transaction, remoteEdits []ByteEdit) (Transaction, bool) {
	if len(remoteEdits) == 0 {
		return cloneTransaction(tx), true
	}
	sorted := prepareRemoteEdits(remoteEdits)
	return rebaseAppliedTransactionPrepared(tx, sorted)
}

func rebaseAppliedTransactionPrepared(tx Transaction, sorted []preparedRemoteEdit) (Transaction, bool) {
	for _, inv := range tx.Inverse {
		for _, r := range sorted {
			if rangesConflict(inv, r) {
				return Transaction{}, false
			}
		}
	}

	out := cloneTransaction(tx)
	newInv := make([]ByteEdit, len(tx.Inverse))
	for i, inv := range tx.Inverse {
		if inv.Start == inv.End {
			pos := rebaseOffsetPrepared(inv.Start, sorted, false)
			newInv[i] = ByteEdit{Start: pos, End: pos, Text: inv.Text}
		} else {
			ns := rebaseOffsetPrepared(inv.Start, sorted, true)
			ne := rebaseOffsetPrepared(inv.End, sorted, false)
			newInv[i] = ByteEdit{Start: ns, End: ne, Text: inv.Text}
		}
	}

	newEdits := make([]ByteEdit, len(tx.Edits))
	cumDelta := 0
	for i := range tx.Edits {
		inv := newInv[i]
		oldEd := tx.Edits[i]
		start := inv.Start - cumDelta
		end := start + len(inv.Text)
		newEdits[i] = ByteEdit{Start: start, End: end, Text: oldEd.Text}
		cumDelta += len(oldEd.Text) - len(inv.Text)
	}

	preRemote := mapRemoteAcrossApplied(sorted, tx.Inverse)
	out.Inverse = newInv
	out.Edits = newEdits
	out.AfterSel = rebaseSelectionPrepared(tx.AfterSel, sorted)
	out.BeforeSel = rebaseSelectionPrepared(tx.BeforeSel, preRemote)
	return out, true
}

func rebaseRedoTransactionPrepared(tx Transaction, sorted []preparedRemoteEdit) (Transaction, bool) {
	for _, ed := range tx.Edits {
		for _, r := range sorted {
			if rangesConflict(ed, r) {
				return Transaction{}, false
			}
		}
	}

	out := cloneTransaction(tx)
	newEdits := make([]ByteEdit, len(tx.Edits))
	for i, ed := range tx.Edits {
		if ed.Start == ed.End {
			pos := rebaseOffsetPrepared(ed.Start, sorted, false)
			newEdits[i] = ByteEdit{Start: pos, End: pos, Text: ed.Text}
		} else {
			ns := rebaseOffsetPrepared(ed.Start, sorted, true)
			ne := rebaseOffsetPrepared(ed.End, sorted, false)
			newEdits[i] = ByteEdit{Start: ns, End: ne, Text: ed.Text}
		}
	}

	newInv := make([]ByteEdit, len(tx.Inverse))
	cumDelta := 0
	for i := range tx.Inverse {
		ed := newEdits[i]
		oldInv := tx.Inverse[i]
		start := ed.Start + cumDelta
		end := start + len(ed.Text)
		newInv[i] = ByteEdit{Start: start, End: end, Text: oldInv.Text}
		cumDelta += len(ed.Text) - (ed.End - ed.Start)
	}

	postRemote := mapRemoteAcrossApplied(sorted, tx.Edits)
	out.Edits = newEdits
	out.Inverse = newInv
	out.BeforeSel = rebaseSelectionPrepared(tx.BeforeSel, sorted)
	out.AfterSel = rebaseSelectionPrepared(tx.AfterSel, postRemote)
	return out, true
}
