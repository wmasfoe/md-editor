package doc

import (
	"slices"
	"strings"
)

func canCoalesce(
	prev Transaction,
	origin EditOrigin,
	edits []ByteEdit,
	inverse []ByteEdit,
	now int64,
	windowMs int64,
	modeGen uint64,
	atSavePoint bool,
) bool {
	if atSavePoint {
		return false
	}
	if prev.modeGen != modeGen {
		return false
	}
	if origin != OriginInput && origin != OriginDelete && origin != OriginSourceMode {
		return false
	}
	if prev.Origin != origin {
		return false
	}
	if len(edits) != 1 || len(inverse) != 1 || len(prev.Edits) != 1 || len(prev.Inverse) != 1 {
		return false
	}
	if windowMs <= 0 || now < prev.Timestamp || now-prev.Timestamp > windowMs {
		return false
	}
	e := edits[0]
	inv := inverse[0]
	pe := prev.Edits[0]
	pinv := prev.Inverse[0]
	if strings.ContainsRune(e.Text, '\n') ||
		strings.ContainsRune(inv.Text, '\n') ||
		strings.ContainsRune(pe.Text, '\n') ||
		strings.ContainsRune(pinv.Text, '\n') {
		return false
	}

	// Pure insertion coalescing (continues right after previous inserted text).
	if e.Start == e.End && e.Text != "" && pe.Text != "" && e.Start == pinv.End {
		return true
	}
	// Pure deletion coalescing (Backspace or Forward Delete).
	if e.Text == "" && e.Start < e.End && pe.Text == "" {
		if e.End == pinv.Start || e.Start == pinv.Start {
			return true
		}
	}
	return false
}

func mergeCoalescedTransaction(
	prev *Transaction,
	e ByteEdit,
	inv ByteEdit,
	afterSel Selection,
	now int64,
	newVersion uint64,
) {
	if e.Start == e.End && e.Text != "" {
		prev.Edits[0].Text += e.Text
		prev.Inverse[0].End += len(e.Text)
	} else if e.End == prev.Inverse[0].Start {
		// Backspace (extending deletion backward).
		prev.Edits[0].Start = e.Start
		prev.Inverse[0].Start = e.Start
		prev.Inverse[0].End = e.Start
		prev.Inverse[0].Text = inv.Text + prev.Inverse[0].Text
	} else {
		// Forward Delete (extending deletion forward).
		prev.Edits[0].End += e.End - e.Start
		prev.Inverse[0].Text += inv.Text
	}
	prev.AfterSel = afterSel
	prev.Timestamp = now
	prev.Version = newVersion
}

func trimUndoHistory(stack []Transaction, maxHistory int) []Transaction {
	if maxHistory > 0 && len(stack) > maxHistory {
		excess := len(stack) - maxHistory
		return slices.Delete(stack, 0, excess)
	}
	return stack
}
