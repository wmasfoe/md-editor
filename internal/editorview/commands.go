package editorview

import (
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/table"
	"github.com/wmasfoe/md-editor/internal/typeset"
)

// commandDriver executes source-backed Markdown editing commands against a shared
// Session, syntax.Document, and typeset.Projector, keeping all three synchronized
// and notifying onMutate after each non-empty transaction.
type commandDriver struct {
	session     *doc.Session
	synDoc      *syntax.Document
	projector   *typeset.Projector
	onMutate    func(tx doc.Transaction)
	onCaretMove func()
	// onResync reports that the projections had to be rebuilt from the Session
	// text because an incremental sync left them describing something else.
	onResync func()
}

func (d *commandDriver) applyEdits(edits []doc.ByteEdit, afterSel doc.Selection, origin doc.EditOrigin) bool {
	tx, err := d.session.Apply(edits, afterSel, origin)
	if err != nil || len(tx.Edits) == 0 {
		return false
	}
	syncProjectionWithEdits(d.synDoc, d.projector, tx.Edits)
	// A single edit chain that ever advances the projections by the wrong amount
	// leaves every later byte offset pointing into the wrong place, and the next
	// slice of Session.Text() panics. Rebuild both projections from the text the
	// Session actually holds instead of letting the drift travel further.
	if resyncProjectionFromSession(d.session, d.synDoc, d.projector) && d.onResync != nil {
		d.onResync()
	}
	if d.onMutate != nil {
		d.onMutate(tx)
	}
	return true
}

// moveCaretOnly moves the selection without touching the source and tells the
// host to repaint, for shortcuts that leave the text as it is.
func (d *commandDriver) moveCaretOnly(off int) bool {
	d.session.SetSelection(doc.Selection{Anchor: off, Head: off, Bias: doc.BiasDefault})
	if d.onCaretMove != nil {
		d.onCaretMove()
	}
	return true
}

// resyncProjectionFromSession rebuilds the syntax and typeset projections from the
// authoritative Session text when they no longer describe it, reporting whether it
// had to. Incremental consumers must never be handed offsets from a stale projection.
func resyncProjectionFromSession(session *doc.Session, synDoc *syntax.Document, projector *typeset.Projector) bool {
	if synDoc.Source() == session.Text() {
		return false
	}
	synDoc.Set(session.Text())
	projector.Set(synDoc)
	return true
}

func syncProjectionWithEdits(synDoc *syntax.Document, projector *typeset.Projector, edits []doc.ByteEdit) {
	if len(edits) == 0 {
		return
	}
	if len(edits) == 1 {
		e := edits[0]
		synDoc.Edit(e.Start, e.End, e.Text)
		projector.Update(synDoc, e.Start, e.End, len(e.Text))
		return
	}
	// Apply multi-edit transactions back-to-front so earlier pre-edit offsets stay valid.
	for i := len(edits) - 1; i >= 0; i-- {
		e := edits[i]
		synDoc.Edit(e.Start, e.End, e.Text)
	}
	projector.Set(synDoc)
}

// InsertText inserts text at the current selection (or replaces it) using OriginInput,
// enabling instant Markdown block shortcuts when typing a space or newline.
func (d *commandDriver) InsertText(text string) bool {
	if text == "" {
		return false
	}
	if text == "\n" || text == "\r\n" || text == "\r" {
		return d.HandleEnter()
	}
	text = d.escapeTablePipe(text)
	sel := d.session.Selection()
	from, to := sel.Ordered()
	caret := from + len(text)
	afterSel := doc.Selection{
		Anchor:   caret,
		Head:     caret,
		Upstream: false,
		Bias:     sel.Bias,
	}
	if text == " " {
		afterSel.Bias = doc.BiasDefault
	}
	return d.applyEdits([]doc.ByteEdit{{Start: from, End: to, Text: text}}, afterSel, doc.OriginInput)
}

// ToggleBold toggles **...** around the selection or inserts empty **|** with BiasInside.
func (d *commandDriver) ToggleBold() bool { return d.toggleInlineMarker("**") }

// ToggleItalic toggles *...* around the selection or inserts empty *|* with BiasInside.
func (d *commandDriver) ToggleItalic() bool { return d.toggleInlineMarker("*") }

// ToggleStrike toggles ~~...~~ around the selection or inserts empty ~~|~~ with BiasInside.
func (d *commandDriver) ToggleStrike() bool { return d.toggleInlineMarker("~~") }

// ToggleInlineCode toggles `...` around the selection or inserts empty `|` with BiasInside.
func (d *commandDriver) ToggleInlineCode() bool { return d.toggleInlineMarker("`") }

// ToggleHighlight toggles ==...== around the selection or inserts empty ==|== with BiasInside.
func (d *commandDriver) ToggleHighlight() bool { return d.toggleInlineMarker("==") }

func (d *commandDriver) toggleInlineMarker(marker string) bool {
	src := d.session.Text()
	sel := d.session.Selection()
	from, to := sel.Ordered()
	m := len(marker)

	if from == to {
		// If caret already sits directly between an empty marker pair, unwrap it.
		if from >= m && from+m <= len(src) &&
			src[from-m:from] == marker && src[from:from+m] == marker &&
			markerBoundaryMatches(src, from, from, marker) {
			after := from - m
			return d.applyEdits(
				[]doc.ByteEdit{{Start: from - m, End: from + m, Text: ""}},
				doc.Selection{Anchor: after, Head: after, Bias: doc.BiasDefault},
				doc.OriginCommand,
			)
		}
		// The caret sits just before a closing marker ("**bold|**"): step over
		// it instead of nesting a second pair inside the word.
		if from+m <= len(src) && src[from:from+m] == marker && markerBoundaryMatches(src, from, from, marker) {
			return d.moveCaretOnly(from + m)
		}
		after := from + m
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from, End: from, Text: marker + marker}},
			doc.Selection{Anchor: after, Head: after, Bias: doc.BiasInside},
			doc.OriginCommand,
		)
	}

	// Non-empty selection: check surrounding markers first.
	if from >= m && to+m <= len(src) &&
		src[from-m:from] == marker && src[to:to+m] == marker &&
		markerBoundaryMatches(src, from, to, marker) {
		inner := src[from:to]
		afterFrom := from - m
		afterTo := to - m
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from - m, End: to + m, Text: inner}},
			doc.Selection{Anchor: afterFrom, Head: afterTo, Bias: doc.BiasDefault},
			doc.OriginCommand,
		)
	}

	// Check if selection itself starts and ends with marker.
	selected := src[from:to]
	if len(selected) >= 2*m && strings.HasPrefix(selected, marker) && strings.HasSuffix(selected, marker) &&
		markerInnerMatches(selected, marker) {
		inner := selected[m : len(selected)-m]
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from, End: to, Text: inner}},
			doc.Selection{Anchor: from, Head: from + len(inner), Bias: doc.BiasDefault},
			doc.OriginCommand,
		)
	}

	wrapped := marker + selected + marker
	return d.applyEdits(
		[]doc.ByteEdit{{Start: from, End: to, Text: wrapped}},
		doc.Selection{Anchor: from + m, Head: to + m, Bias: doc.BiasInside},
		doc.OriginCommand,
	)
}

func markerBoundaryMatches(src string, innerStart, innerEnd int, marker string) bool {
	if marker != "*" {
		return true
	}
	// For single "*", ensure we aren't matching half of a "**" bold delimiter.
	leftStars := 0
	for i := innerStart - 1; i >= 0 && src[i] == '*'; i-- {
		leftStars++
	}
	if leftStars == 2 {
		return false
	}
	rightStars := 0
	for i := innerEnd; i < len(src) && src[i] == '*'; i++ {
		rightStars++
	}
	if rightStars == 2 {
		return false
	}
	return true
}

func markerInnerMatches(selected, marker string) bool {
	if marker != "*" {
		return true
	}
	if strings.HasPrefix(selected, "**") && !strings.HasPrefix(selected, "***") {
		return false
	}
	if strings.HasSuffix(selected, "**") && !strings.HasSuffix(selected, "***") {
		return false
	}
	return true
}

// InsertLink inserts or wraps the selection into Markdown link syntax [text](url).
func (d *commandDriver) InsertLink(url string) bool {
	src := d.session.Text()
	sel := d.session.Selection()
	from, to := sel.Ordered()
	if from < to {
		repl := "[" + src[from:to] + "](" + url + ")"
		caret := from + 1 + (to - from) + 2 + len(url) + 1
		if url == "" {
			caret = from + 1 + (to - from) + 2
		}
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from, End: to, Text: repl}},
			doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
			doc.OriginCommand,
		)
	}
	repl := "[](" + url + ")"
	caret := from + 1
	return d.applyEdits(
		[]doc.ByteEdit{{Start: from, End: from, Text: repl}},
		doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasInside},
		doc.OriginCommand,
	)
}

// SetHeading sets the current line to heading level 1..6, or removes the
// heading prefix when level == 0.
func (d *commandDriver) SetHeading(level int) bool {
	if level < 0 {
		level = 0
	} else if level > 6 {
		level = 6
	}
	src := d.session.Text()
	sel := d.session.Selection()
	lineStart := lineStartOffset(src, sel.Head)
	lineEnd := lineEndOffset(src, lineStart)

	contentAreaStart := d.containerContentStartOnLine(lineStart, lineEnd)
	existingPrefixLen := atxHeadingPrefixLen(src[contentAreaStart:lineEnd])

	var newPrefix string
	if level > 0 {
		newPrefix = strings.Repeat("#", level) + " "
	}
	if existingPrefixLen == 0 && newPrefix == "" {
		return false
	}
	if src[contentAreaStart:contentAreaStart+existingPrefixLen] == newPrefix {
		return false
	}

	delta := len(newPrefix) - existingPrefixLen
	shiftOff := func(off int) int {
		if off < contentAreaStart {
			return off
		}
		if off < contentAreaStart+existingPrefixLen {
			return contentAreaStart + len(newPrefix)
		}
		return off + delta
	}
	afterSel := doc.Selection{
		Anchor:   shiftOff(sel.Anchor),
		Head:     shiftOff(sel.Head),
		Upstream: sel.Upstream,
		Bias:     doc.BiasDefault,
	}
	return d.applyEdits(
		[]doc.ByteEdit{{Start: contentAreaStart, End: contentAreaStart + existingPrefixLen, Text: newPrefix}},
		afterSel,
		doc.OriginCommand,
	)
}

// ToggleTask toggles the task list checkbox ([ ] <-> [x]) of VisualBlock blockIdx.
func (d *commandDriver) ToggleTask(blockIdx int) bool {
	blocks := d.projector.Blocks()
	if blockIdx < 0 || blockIdx >= len(blocks) {
		return false
	}
	vb := blocks[blockIdx]
	if vb.Task == parser.NoTask {
		return false
	}
	src := d.session.Text()
	lineStart := lineStartOffset(src, vb.SrcStart)
	lineEnd := lineEndOffset(src, lineStart)
	line := src[lineStart:lineEnd]
	for i := 0; i+2 < len(line); i++ {
		if line[i] == '[' && (line[i+1] == ' ' || line[i+1] == 'x' || line[i+1] == 'X') && line[i+2] == ']' {
			repl := "x"
			if line[i+1] == 'x' || line[i+1] == 'X' {
				repl = " "
			}
			pos := lineStart + i + 1
			return d.applyEdits(
				[]doc.ByteEdit{{Start: pos, End: pos + 1, Text: repl}},
				d.session.Selection(),
				doc.OriginCommand,
			)
		}
	}
	return false
}

// InsertImageMarkdown inserts ![alt](dest) at the current selection, wrapping
// paths containing spaces, parentheses, or angle brackets in <...> while
// preserving CJK and full-width bytes verbatim.
func (d *commandDriver) InsertImageMarkdown(relPath, alt string) bool {
	dest := formatMarkdownLinkDest(relPath)
	md := fmt.Sprintf("![%s](%s)", alt, dest)
	sel := d.session.Selection()
	from, to := sel.Ordered()
	caret := from + len(md)
	return d.applyEdits(
		[]doc.ByteEdit{{Start: from, End: to, Text: md}},
		doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
		doc.OriginCommand,
	)
}

func formatMarkdownLinkDest(dest string) string {
	needsAngle := dest == ""
	for i := 0; i < len(dest); i++ {
		c := dest[i]
		if c <= 0x20 || c == '(' || c == ')' || c == '<' || c == '>' {
			needsAngle = true
			break
		}
	}
	if !needsAngle {
		return dest
	}
	return "<" + dest + ">"
}

// HandleEnter implements context-aware Enter behavior for quotes, lists,
// thematic breaks, fenced code blocks, and normal paragraphs (Invariant #1).
func (d *commandDriver) HandleEnter() bool {
	src := d.session.Text()
	sel := d.session.Selection()
	from, to := sel.Ordered()

	// Inside a GFM table cell, Enter walks down the column and appends a row
	// below the last one, instead of splitting the table's source line. A
	// selected cell is left as it is: Enter only moves.
	if tableSrc, tbl, _, row, col, inTable := d.tableAtCaret(from); inTable {
		return d.tableEnter(tableSrc, tbl, row, col)
	}

	lineStart := lineStartOffset(src, from)
	lineEnd := lineEndOffset(src, to)

	// 1. Check if caret is inside or on opening line of a fenced CodeBlock.
	if cbIdx, isOpenLine, fenceToken, isClosed := d.codeBlockAt(from); cbIdx > 0 {
		outerPrefix := d.outerContainerPrefixForCodeLine(src, lineStart, cbIdx)
		if isOpenLine && !isClosed {
			// Auto-close fenced code block and put caret on body first byte (OriginCommand).
			insert := "\n" + outerPrefix + "\n" + outerPrefix + fenceToken
			caret := from + 1 + len(outerPrefix)
			return d.applyEdits(
				[]doc.ByteEdit{{Start: from, End: to, Text: insert}},
				doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
				doc.OriginCommand,
			)
		}
		insert := "\n" + outerPrefix
		caret := from + len(insert)
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from, End: to, Text: insert}},
			doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
			doc.OriginInput,
		)
	}

	// 2. Check thematic break shortcut ("---", "***", "___") + Enter.
	if from == to && from == lineEnd {
		contentStart := d.containerContentStartOnLine(lineStart, lineEnd)
		trimmed := strings.Trim(src[contentStart:lineEnd], " \t")
		if isThematicBreakLine(trimmed) {
			outerPrefix := src[lineStart:contentStart]
			insert := "\n" + outerPrefix
			caret := from + len(insert)
			return d.applyEdits(
				[]doc.ByteEdit{{Start: from, End: to, Text: insert}},
				doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
				doc.OriginInput,
			)
		}
	}

	// 3. Container continuation / exit (List vs Quote).
	qCtx, inQuote := d.synDoc.QuoteContextAt(from)
	lCtx, inList := d.synDoc.ListContextAt(from)

	if inList && (!inQuote || lCtx.ItemIdx > qCtx.BlockIdx) {
		outerQuote := ""
		if inQuote {
			outerQuote = extractOuterQuotePrefix(src, lineStart, lCtx.LineEnd, qCtx.Depth)
		}
		if lCtx.IsEmptyItem && from >= lCtx.ContentStart {
			itemPrefixStart := lineStart + len(outerQuote)
			if lCtx.LeadingSpaces >= 2 {
				// Outdent nested empty item by 2 spaces.
				removeEnd := min(itemPrefixStart+2, lCtx.ContentStart)
				newCaret := max(itemPrefixStart, from-(removeEnd-itemPrefixStart))
				return d.applyEdits(
					[]doc.ByteEdit{{Start: itemPrefixStart, End: removeEnd, Text: ""}},
					doc.Selection{Anchor: newCaret, Head: newCaret, Bias: doc.BiasDefault},
					doc.OriginCommand,
				)
			}
			// Exit top-level list item cleanly.
			return d.applyEdits(
				[]doc.ByteEdit{{Start: itemPrefixStart, End: max(lCtx.ContentStart, to), Text: ""}},
				doc.Selection{Anchor: itemPrefixStart, Head: itemPrefixStart, Bias: doc.BiasDefault},
				doc.OriginCommand,
			)
		}

		// Continue list with next marker.
		indent := strings.Repeat(" ", lCtx.LeadingSpaces)
		bullet := lCtx.Marker
		if bullet == 0 {
			bullet = '-'
		}
		var nextMarker string
		switch {
		case lCtx.Ordered:
			delim := bullet
			if delim != '.' && delim != ')' {
				delim = '.'
			}
			nextMarker = fmt.Sprintf("%d%c ", lCtx.Number+1, delim)
		case lCtx.Task != parser.NoTask:
			nextMarker = fmt.Sprintf("%c [ ] ", bullet)
		default:
			nextMarker = fmt.Sprintf("%c ", bullet)
		}
		insert := "\n" + outerQuote + indent + nextMarker
		caret := from + len(insert)
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from, End: to, Text: insert}},
			doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
			doc.OriginInput,
		)
	}

	if inQuote {
		if qCtx.IsEmptyLine {
			if qCtx.Depth > 1 {
				// Exit one nesting level of quote.
				lastQ := lastQuoteMarkerStart(src, lineStart, lineEnd)
				if lastQ >= lineStart {
					return d.applyEdits(
						[]doc.ByteEdit{{Start: lastQ, End: lineEnd, Text: ""}},
						doc.Selection{Anchor: lastQ, Head: lastQ, Bias: doc.BiasDefault},
						doc.OriginCommand,
					)
				}
			}
			// Top-level empty quote line (e.g. "> "): exit the quote into a real
			// blank line. At the start of the document there is no quote above to
			// lazily continue, so the marker simply goes away; below one, the
			// line becomes a real blank line ("\n") and the caret moves past it.
			// Leaving the caret before that "\n" made the next typed character a
			// lazy continuation line of the quote again.
			if lineStart == 0 {
				return d.applyEdits(
					[]doc.ByteEdit{{Start: 0, End: lineEnd, Text: ""}},
					doc.Selection{Anchor: 0, Head: 0, Bias: doc.BiasDefault},
					doc.OriginCommand,
				)
			}
			return d.applyEdits(
				[]doc.ByteEdit{{Start: lineStart, End: lineEnd, Text: "\n"}},
				doc.Selection{Anchor: lineStart + 1, Head: lineStart + 1, Bias: doc.BiasDefault},
				doc.OriginCommand,
			)
		}
		prefix := strings.Repeat("> ", qCtx.Depth)
		insert := "\n" + prefix
		caret := from + len(insert)
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from, End: to, Text: insert}},
			doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
			doc.OriginInput,
		)
	}

	// 4. Plain paragraph / heading / blank line.
	return d.applyEdits(
		[]doc.ByteEdit{{Start: from, End: to, Text: "\n"}},
		doc.Selection{Anchor: from + 1, Head: from + 1, Bias: doc.BiasDefault},
		doc.OriginInput,
	)
}

// HandleShiftEnter inserts a soft line break: a new line that stays inside the
// current list item, quote, or fenced code block instead of opening a new block.
func (d *commandDriver) HandleShiftEnter() bool {
	src := d.session.Text()
	sel := d.session.Selection()
	from, to := sel.Ordered()
	lineStart := lineStartOffset(src, from)

	// Shift+Enter inside a table cell inserts an intra-cell line break, the one
	// thing a table cannot express with a newline.
	if _, _, _, _, _, inTable := d.tableAtCaret(from); inTable {
		caret := from + len(tableLineBreak)
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from, End: to, Text: tableLineBreak}},
			doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
			doc.OriginInput,
		)
	}

	insert := "\n"
	if cbIdx, _, _, _ := d.codeBlockAt(from); cbIdx > 0 {
		insert = "\n" + d.outerContainerPrefixForCodeLine(src, lineStart, cbIdx)
	} else if lCtx, inList := d.synDoc.ListContextAt(from); inList {
		outerQuote := ""
		if qCtx, inQuote := d.synDoc.QuoteContextAt(from); inQuote {
			outerQuote = extractOuterQuotePrefix(src, lineStart, lCtx.LineEnd, qCtx.Depth)
		}
		insert = "\n" + outerQuote + strings.Repeat(" ", lCtx.LeadingSpaces) + "  "
	} else if qCtx, inQuote := d.synDoc.QuoteContextAt(from); inQuote {
		insert = "\n" + strings.Repeat("> ", qCtx.Depth)
	}

	caret := from + len(insert)
	return d.applyEdits(
		[]doc.ByteEdit{{Start: from, End: to, Text: insert}},
		doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
		doc.OriginInput,
	)
}

// HandleBackspace implements WYSIWYG Backspace with fenced code block first-byte
// guard (Invariant #5), container/heading prefix unwrapping, OffsetMap-aware
// marker skipping, and empty inline marker cleanup.
func (d *commandDriver) HandleBackspace() bool {
	src := d.session.Text()
	sel := d.session.Selection()
	from, to := sel.Ordered()

	if from < to {
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from, End: to, Text: ""}},
			doc.Selection{Anchor: from, Head: from, Bias: doc.BiasDefault},
			doc.OriginDelete,
		)
	}
	caret := from
	if caret == 0 {
		return false
	}

	// Guard: a cell boundary is where the table's own "|" lives. Backspace at
	// the start of a cell must never eat into that structure.
	if cell, ok := d.tableCellAt(caret); ok && caret <= cell.SrcStart {
		return true
	}

	// Guard: never swallow the opening fence newline of a fenced code block (Invariant #5).
	if _, ok := d.synDoc.IsCodeFenceFirstContentByte(caret); ok {
		return true
	}

	// Backspace on the blank line that closes a top-level quote: the "\n" under
	// the quote is the quote's own syntax separator (CommonMark needs it so the
	// next line is not a lazy continuation), so remove it together with the quote
	// line's terminator in one press. Deleting only one of the two left the text
	// looking untouched: "> hello\n\n" -> "> hello\n" still shows the same two
	// blocks and the same single blank line under the quote.
	if caret >= 2 && src[caret-1] == '\n' && src[caret-2] == '\n' {
		_, insideQuoteNow := d.synDoc.QuoteContextAt(caret)
		if !insideQuoteNow && d.plainTextBlockAt(caret) {
			if qPrev, ok := d.synDoc.QuoteContextAt(caret - 2); ok && qPrev.Depth > 0 {
				return d.applyEdits(
					[]doc.ByteEdit{{Start: caret - 2, End: caret, Text: ""}},
					doc.Selection{Anchor: caret - 2, Head: caret - 2, Bias: doc.BiasDefault},
					doc.OriginDelete,
				)
			}
		}
	}

	// Check container / heading prefix stripping when caret is right at ContentStart.
	if lCtx, ok := d.synDoc.ListContextAt(caret); ok && caret == lCtx.ContentStart {
		raw := d.synDoc.Raw()
		itemLineStart := lineStartOffset(src, raw.Block(lCtx.ItemIdx).Start)
		if lCtx.LineStart == itemLineStart {
			outerQuoteLen := 0
			if qCtx, inQ := d.synDoc.QuoteContextAt(caret); inQ {
				outerQuoteLen = len(extractOuterQuotePrefix(src, lCtx.LineStart, lCtx.LineEnd, qCtx.Depth))
			}
			stripStart := lCtx.LineStart + outerQuoteLen
			return d.applyEdits(
				[]doc.ByteEdit{{Start: stripStart, End: lCtx.ContentStart, Text: ""}},
				doc.Selection{Anchor: stripStart, Head: stripStart, Bias: doc.BiasDefault},
				doc.OriginCommand,
			)
		}
	}

	if qCtx, ok := d.synDoc.QuoteContextAt(caret); ok && caret == qCtx.ContentStart {
		raw := d.synDoc.Raw()
		qFirstLine := lineStartOffset(src, raw.Block(qCtx.BlockIdx).Start)
		if qCtx.IsEmptyLine || qCtx.LineStart == qFirstLine {
			lastQ := lastQuoteMarkerStart(src, qCtx.LineStart, qCtx.LineEnd)
			if lastQ >= qCtx.LineStart {
				return d.applyEdits(
					[]doc.ByteEdit{{Start: lastQ, End: caret, Text: ""}},
					doc.Selection{Anchor: lastQ, Head: lastQ, Bias: doc.BiasDefault},
					doc.OriginCommand,
				)
			}
		}
		// A later paragraph line inside a quote (the OffsetMap finds no display
		// unit to delete at display offset 0, so Backspace used to eat a single
		// byte and leave ">line2"): merge away a blank quote line above it when
		// there is one, else take the line out of the innermost quote level.
		if !qCtx.IsEmptyLine && qCtx.LineStart > qFirstLine && d.atBlockDisplayStart(caret) {
			if prev, ok := d.synDoc.QuoteContextAt(max(0, qCtx.LineStart-1)); ok &&
				prev.LineStart < qCtx.LineStart && prev.IsEmptyLine && int(prev.Depth) >= int(qCtx.Depth) {
				// Delete the blank quote line with its line terminator and keep the
				// current line's own marker: the two lines join into one paragraph.
				caretHere := prev.LineStart + (caret - qCtx.LineStart)
				return d.applyEdits(
					[]doc.ByteEdit{{Start: prev.LineStart, End: qCtx.LineStart, Text: ""}},
					doc.Selection{Anchor: caretHere, Head: caretHere, Bias: doc.BiasDefault},
					doc.OriginCommand,
				)
			}
			if lastQ := lastQuoteMarkerStart(src, qCtx.LineStart, qCtx.ContentStart); lastQ >= qCtx.LineStart {
				return d.applyEdits(
					[]doc.ByteEdit{{Start: lastQ, End: caret, Text: ""}},
					doc.Selection{Anchor: lastQ, Head: lastQ, Bias: doc.BiasDefault},
					doc.OriginCommand,
				)
			}
		}
	}

	lineStart := lineStartOffset(src, caret)
	lineEnd := lineEndOffset(src, lineStart)
	if hStart, hLen := d.headingPrefixAtCaret(src, lineStart, lineEnd, caret); hLen > 0 && caret == hStart+hLen {
		return d.applyEdits(
			[]doc.ByteEdit{{Start: hStart, End: caret, Text: ""}},
			doc.Selection{Anchor: hStart, Head: hStart, Bias: doc.BiasDefault},
			doc.OriginCommand,
		)
	}

	// OffsetMap-aware backward deletion inside text-editable blocks so hidden markers are not nibbled.
	blocks := d.projector.Blocks()
	if bIdx := d.projector.BlockIndexAtSrc(caret); bIdx >= 0 && bIdx < len(blocks) {
		vb := &blocks[bIdx]
		if vb.IsTextEditable && vb.Inline != nil && caret >= vb.SrcStart && caret <= vb.SrcEnd {
			disp := vb.Inline.Map.SrcToDisp(vb.SrcStart, caret)
			if disp > 0 {
				if delStart, delEnd, ok := d.dispUnitRange(src, vb, disp-1); ok && delStart < delEnd {
					return d.deleteWithEmptyMarkerCleanup(src, delStart, delEnd)
				}
			}
		}
	}

	// Default: delete single UTF-8 rune before caret (e.g., merging across '\n').
	_, size := utf8.DecodeLastRuneInString(src[:caret])
	if size <= 0 {
		size = 1
	}
	return d.deleteWithEmptyMarkerCleanup(src, caret-size, caret)
}

// HandleDelete implements forward Delete (never swallowing trailing empty lines).
func (d *commandDriver) HandleDelete() bool {
	src := d.session.Text()
	sel := d.session.Selection()
	from, to := sel.Ordered()
	if from < to {
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from, End: to, Text: ""}},
			doc.Selection{Anchor: from, Head: from, Bias: doc.BiasDefault},
			doc.OriginDelete,
		)
	}
	caret := from
	if caret >= len(src) {
		return false
	}

	// Guard: Delete at the end of a cell must not eat the "|" that closes it.
	if cell, ok := d.tableCellAt(caret); ok && caret >= cell.SrcEnd {
		return true
	}

	blocks := d.projector.Blocks()
	if bIdx := d.projector.BlockIndexAtSrc(caret); bIdx >= 0 && bIdx < len(blocks) {
		vb := &blocks[bIdx]
		if vb.IsTextEditable && vb.Inline != nil && caret >= vb.SrcStart && caret <= vb.SrcEnd {
			disp := vb.Inline.Map.SrcToDisp(vb.SrcStart, caret)
			if disp < vb.Inline.Map.DispRunes {
				if delStart, delEnd, ok := d.dispUnitRange(src, vb, disp); ok && delStart < delEnd {
					return d.deleteWithEmptyMarkerCleanup(src, delStart, delEnd)
				}
			} else if vb.SrcEnd < len(src) && src[vb.SrcEnd] == '\n' {
				// At end of block display text (even if sitting before trailing hidden "**"):
				// delete the newline separator rather than nibbling the hidden marker.
				// On the last line of a quote the lines below it are that quote's blank
				// separator line, so take "\n\n" at once: a first press that only removed
				// one of them looked like it did nothing at all.
				if vb.QuoteDepth > 0 && vb.SrcEnd+1 < len(src) && src[vb.SrcEnd+1] == '\n' {
					if _, nextInQuote := d.synDoc.QuoteContextAt(vb.SrcEnd + 1); !nextInQuote &&
						d.plainTextBlockAt(vb.SrcEnd+2) {
						return d.deleteWithEmptyMarkerCleanup(src, vb.SrcEnd, vb.SrcEnd+2)
					}
				}
				// Inside a quote the next line carries a "> " that would be glued onto
				// this line's text, so take that marker with the newline.
				if vb.QuoteDepth > 0 {
					if next, ok := d.synDoc.QuoteContextAt(vb.SrcEnd + 1); ok &&
						next.LineStart == vb.SrcEnd+1 && int(next.Depth) >= int(vb.QuoteDepth) {
						if prefixEnd := min(next.ContentStart, len(src)); prefixEnd > vb.SrcEnd+1 {
							return d.deleteWithEmptyMarkerCleanup(src, vb.SrcEnd, prefixEnd)
						}
					}
				}
				return d.deleteWithEmptyMarkerCleanup(src, vb.SrcEnd, vb.SrcEnd+1)
			}
		}
	}

	_, size := utf8.DecodeRuneInString(src[caret:])
	if size <= 0 {
		size = 1
	}
	return d.deleteWithEmptyMarkerCleanup(src, caret, caret+size)
}

func (d *commandDriver) deleteWithEmptyMarkerCleanup(src string, delStart, delEnd int) bool {
	if delStart < 0 || delEnd <= delStart || delEnd > len(src) {
		return false
	}
	afterSrc := src[:delStart] + src[delEnd:]
	if ce, newCaret, ok := doc.CleanupEmptyMarkers(afterSrc, delStart); ok {
		// Merge deletion + empty marker cleanup into a single undoable ByteEdit.
		// ce.Start..ce.End are in afterSrc coordinates; expand back to src coordinates.
		origStart := ce.Start
		origEnd := ce.End + (delEnd - delStart)
		return d.applyEdits(
			[]doc.ByteEdit{{Start: origStart, End: origEnd, Text: ""}},
			doc.Selection{Anchor: newCaret, Head: newCaret, Bias: doc.BiasDefault},
			doc.OriginDelete,
		)
	}
	return d.applyEdits(
		[]doc.ByteEdit{{Start: delStart, End: delEnd, Text: ""}},
		doc.Selection{Anchor: delStart, Head: delStart, Bias: doc.BiasDefault},
		doc.OriginDelete,
	)
}

// plainTextBlockAt reports whether srcOff opens a block whose line is plain
// paragraph text or an empty line. Merging the quote separator away is only safe
// there: gluing a heading's "# ", a list marker, a fence or a table row onto the
// line above would turn block syntax into literal text.
func (d *commandDriver) plainTextBlockAt(srcOff int) bool {
	blocks := d.projector.Blocks()
	bIdx := d.projector.BlockIndexAtSrc(srcOff)
	if bIdx < 0 || bIdx >= len(blocks) {
		return false
	}
	vb := &blocks[bIdx]
	switch vb.Kind {
	case typeset.BlockEmptyLine:
	case typeset.BlockParagraph:
		// Only the line that opens its paragraph is a block start; a later line is
		// a soft break, and the two "\n" before it are not a quote separator.
		if vb.SrcStart != srcOff {
			return false
		}
	default:
		return false
	}
	if _, inList := d.synDoc.ListContextAt(srcOff); inList {
		return false
	}
	if _, inQuote := d.synDoc.QuoteContextAt(srcOff); inQuote {
		return false
	}
	return true
}

// atBlockDisplayStart reports whether srcOff sits at display offset 0 of its
// text-editable block, where the OffsetMap has no display unit to delete.
func (d *commandDriver) atBlockDisplayStart(srcOff int) bool {
	blocks := d.projector.Blocks()
	bIdx := d.projector.BlockIndexAtSrc(srcOff)
	if bIdx < 0 || bIdx >= len(blocks) {
		return false
	}
	vb := &blocks[bIdx]
	if !vb.IsTextEditable || vb.Inline == nil {
		return false
	}
	return vb.Inline.Map.SrcToDisp(vb.SrcStart, srcOff) == 0
}

// dispUnitRange returns the global source byte range [start, end) of display rune dispIdx in vb.
func (d *commandDriver) dispUnitRange(src string, vb *typeset.VisualBlock, dispIdx int) (start, end int, ok bool) {
	if vb.Inline == nil {
		return 0, 0, false
	}
	clampSpan := func(lo, hi int) (int, int, bool) {
		lo = max(lo, 0)
		hi = min(hi, len(src))
		if lo >= hi {
			return 0, 0, false
		}
		return lo, hi, true
	}
	for _, pc := range vb.Inline.Map.Pieces {
		if pc.DispStart <= dispIdx && dispIdx < pc.DispEnd {
			if pc.Kind == typeset.PieceText {
				relRune := dispIdx - pc.DispStart
				pieceStart, pieceEnd, inRange := clampSpan(vb.SrcStart+pc.RelSrcStart, vb.SrcStart+pc.RelSrcEnd)
				if !inRange {
					return 0, 0, false
				}
				pieceSrc := src[pieceStart:pieceEnd]
				bOff := min(runeToByteOffset(pieceSrc, relRune), len(pieceSrc))
				_, sz := utf8.DecodeRuneInString(pieceSrc[bOff:])
				if sz <= 0 {
					sz = 1
				}
				return clampSpan(pieceStart+bOff, pieceStart+bOff+sz)
			}
			// PieceEntity or PieceAtomic: delete whole source span.
			return clampSpan(vb.SrcStart+pc.RelSrcStart, vb.SrcStart+pc.RelSrcEnd)
		}
	}
	return 0, 0, false
}

// HandleTab handles Tab (indent/promote list) and Shift+Tab (outdent/demote list).
func (d *commandDriver) HandleTab(shift bool) bool {
	src := d.session.Text()
	sel := d.session.Selection()
	from, to := sel.Ordered()

	// Tab walks the cells of a GFM table, Shift+Tab walks them back, and Tab in
	// the very last cell appends a row. Anything else is list indent/outdent.
	if tableSrc, tbl, _, row, col, inTable := d.tableAtCaret(from); inTable {
		delta := 1
		if shift {
			delta = -1
		}
		if edit, next, ok := table.MoveCell(tableSrc, tbl, row, col, delta); ok {
			if edit == nil {
				d.session.SetSelection(next)
				if d.onCaretMove != nil {
					d.onCaretMove()
				}
				return true
			}
			return d.applyEdits([]doc.ByteEdit{*edit}, next, doc.OriginCommand)
		}
		// First cell with Shift+Tab: stay inside the table instead of letting
		// the list handler indent the table's source line.
		return true
	}

	if lCtx, ok := d.synDoc.ListContextAt(from); ok {
		lineStart := lCtx.LineStart
		outerLen := 0
		if qCtx, inQ := d.synDoc.QuoteContextAt(from); inQ {
			outerLen = len(extractOuterQuotePrefix(src, lineStart, lCtx.LineEnd, qCtx.Depth))
		}
		indentAt := lineStart + outerLen
		if !shift {
			afterSel := doc.Selection{
				Anchor:   sel.Anchor + 2,
				Head:     sel.Head + 2,
				Upstream: sel.Upstream,
				Bias:     sel.Bias,
			}
			return d.applyEdits(
				[]doc.ByteEdit{{Start: indentAt, End: indentAt, Text: "  "}},
				afterSel,
				doc.OriginCommand,
			)
		}
		rem := removableIndentBytes(src[indentAt:lCtx.LineEnd])
		if rem == 0 {
			return true
		}
		shiftOff := func(off int) int {
			if off <= indentAt {
				return off
			}
			return max(indentAt, off-rem)
		}
		afterSel := doc.Selection{
			Anchor:   shiftOff(sel.Anchor),
			Head:     shiftOff(sel.Head),
			Upstream: sel.Upstream,
			Bias:     sel.Bias,
		}
		return d.applyEdits(
			[]doc.ByteEdit{{Start: indentAt, End: indentAt + rem, Text: ""}},
			afterSel,
			doc.OriginCommand,
		)
	}

	if !shift {
		caret := from + 2
		return d.applyEdits(
			[]doc.ByteEdit{{Start: from, End: to, Text: "  "}},
			doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
			doc.OriginCommand,
		)
	}

	lineStart := lineStartOffset(src, from)
	lineEnd := lineEndOffset(src, lineStart)
	indentAt := lineStart
	if qCtx, inQ := d.synDoc.QuoteContextAt(from); inQ {
		indentAt += len(extractOuterQuotePrefix(src, lineStart, lineEnd, qCtx.Depth))
	}
	rem := removableIndentBytes(src[indentAt:lineEnd])
	if rem == 0 {
		return true
	}
	shiftOff := func(off int) int {
		if off <= indentAt {
			return off
		}
		return max(indentAt, off-rem)
	}
	return d.applyEdits(
		[]doc.ByteEdit{{Start: indentAt, End: indentAt + rem, Text: ""}},
		doc.Selection{Anchor: shiftOff(sel.Anchor), Head: shiftOff(sel.Head), Upstream: sel.Upstream, Bias: sel.Bias},
		doc.OriginCommand,
	)
}

func removableIndentBytes(s string) int {
	if len(s) == 0 {
		return 0
	}
	if s[0] == '\t' {
		return 1
	}
	rem := 0
	for rem < 2 && rem < len(s) && s[rem] == ' ' {
		rem++
	}
	return rem
}

// --- GFM table editing helpers ---

// tableLineBreak is what Shift+Enter inserts inside a table cell.
const tableLineBreak = "<br>"

// tableAtCaret returns the GFM table of the block holding caret together with
// the cell the caret sits in. It reports false outside a parseable table, which
// is how a half-written table keeps the plain source editing behaviour.
func (d *commandDriver) tableAtCaret(caret int) (src string, tbl *table.Table, vb *typeset.VisualBlock, row, col int, inTable bool) {
	blocks := d.projector.Blocks()
	bIdx := d.projector.BlockIndexAtSrc(caret)
	if bIdx < 0 || bIdx >= len(blocks) || blocks[bIdx].Kind != typeset.BlockTableRaw {
		return "", nil, nil, 0, 0, false
	}
	vb = &blocks[bIdx]
	src = d.session.Text()
	if vb.SrcStart < 0 || vb.SrcEnd > len(src) || vb.SrcStart >= vb.SrcEnd {
		return "", nil, nil, 0, 0, false
	}
	tbl, ok := table.Parse(src, vb.SrcStart, vb.SrcEnd)
	if !ok {
		return "", nil, nil, 0, 0, false
	}
	row, col, ok = tableCaretCell(tbl, caret)
	if !ok {
		return "", nil, nil, 0, 0, false
	}
	return src, tbl, vb, row, col, true
}

// tableCellAt returns the cell of the parsed table holding caret.
func (d *commandDriver) tableCellAt(caret int) (table.Cell, bool) {
	_, tbl, _, row, col, ok := d.tableAtCaret(caret)
	if !ok {
		return table.Cell{}, false
	}
	if row < 0 || row >= len(tbl.Rows) || col < 0 || col >= len(tbl.Rows[row].Cells) {
		return table.Cell{}, false
	}
	return tbl.Rows[row].Cells[col], true
}

// escapeTablePipe turns a bare "|" typed inside a table cell into "\|", so that
// typing a pipe cannot split the row into an extra column.
func (d *commandDriver) escapeTablePipe(text string) string {
	return d.escapeTablePipeAt(text, d.session.Selection().Head)
}

// escapeTablePipeAt escapes a bare "|" typed at source offset at inside a
// table cell, and leaves every other insertion alone.
func (d *commandDriver) escapeTablePipeAt(text string, at int) string {
	if text != "|" {
		return text
	}
	if _, ok := d.tableCellAt(at); !ok {
		return text
	}
	return "\\|"
}

// tableEnter walks down one row in the same column of a table, appending a row
// below the last one when the caret is on it.
func (d *commandDriver) tableEnter(src string, tbl *table.Table, row, col int) bool {
	if next, ok := table.MoveVertical(tbl, row, col, 1); ok {
		d.session.SetSelection(next)
		if d.onCaretMove != nil {
			d.onCaretMove()
		}
		return true
	}
	edit, sel, ok := table.InsertRow(src, tbl, row, true)
	if !ok {
		return true
	}
	if d.applyEdits([]doc.ByteEdit{edit}, sel, doc.OriginCommand) {
		// InsertRow puts the caret in the new row's first cell; Enter promises
		// the same column, so step across without another undo step.
		d.selectTableCell(row+1, col)
	}
	return true
}

// selectTableCell moves the caret into the text of cell (row, col) of the table
// the caret is in, without touching the document.
func (d *commandDriver) selectTableCell(row, col int) bool {
	_, tbl, _, _, _, ok := d.tableAtCaret(d.session.Selection().Head)
	if !ok || row < 0 || row >= tbl.RowCount() || col < 0 || col >= tbl.ColCount() {
		return false
	}
	cell := tbl.Rows[row].Cells[col]
	d.session.SetSelection(doc.Selection{Anchor: cell.SrcStart, Head: cell.SrcEnd})
	if d.onCaretMove != nil {
		d.onCaretMove()
	}
	return true
}

// InsertTable inserts a fresh GFM table of rows data rows and cols columns at
// the caret, on its own lines, and puts the caret in its first header cell.
// One transaction, so a single undo takes the whole table away again.
func (d *commandDriver) InsertTable(rows, cols int) bool {
	src := d.session.Text()
	sel := d.session.Selection()
	from, to := sel.Ordered()

	quotePrefix := ""
	if qCtx, ok := d.synDoc.QuoteContextAt(from); ok && qCtx.Depth > 0 {
		quotePrefix = strings.Repeat("> ", int(qCtx.Depth))
	}
	md, firstCell := table.NewTableMarkdown(rows, cols, quotePrefix)
	if md == "" {
		return false
	}

	lineStart := lineStartOffset(src, from)
	lineEnd := lineEndOffset(src, from)
	insertAt := from
	prefix := ""
	if strings.TrimSpace(src[lineStart:lineEnd]) != "" {
		// The caret is in a paragraph: put the table on its own lines under it,
		// with the blank line GFM needs to see a table at all.
		insertAt = lineEnd
		prefix = "\n\n"
	} else {
		insertAt = lineStart
	}
	insert := prefix + md + "\n"
	caret := insertAt + len(prefix) + firstCell
	// A selection that lies at or before the insertion point is replaced by the
	// table; one that runs past the line break is left alone.
	editEnd := insertAt
	if from < to && insertAt <= from {
		editEnd = to
	}
	return d.applyEdits(
		[]doc.ByteEdit{{Start: insertAt, End: editEnd, Text: insert}},
		doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
		doc.OriginCommand,
	)
}

// --- Command context helpers ---

func (d *commandDriver) codeBlockAt(off int) (blockIdx int, isOpenLine bool, fenceToken string, isClosed bool) {
	raw := d.synDoc.Raw()
	src := d.synDoc.Source()
	lineStart := lineStartOffset(src, off)
	n := raw.Len()
	for i := 1; i < n; i++ {
		b := raw.Block(i)
		if b.Kind != parser.CodeBlock || !b.Fenced {
			continue
		}
		bStartLine := lineStartOffset(src, b.Start)
		bEndLine := lineStartOffset(src, b.End)
		if lineStart < bStartLine || lineStart > bEndLine {
			continue
		}
		fenceChar := byte('`')
		fenceLen := 0
		p := b.Start
		for p < len(src) && (src[p] == '`' || src[p] == '~') {
			if fenceLen == 0 {
				fenceChar = src[p]
			} else if src[p] != fenceChar {
				break
			}
			fenceLen++
			p++
		}
		if fenceLen < 3 {
			fenceLen = 3
		}
		return i, lineStart == bStartLine, strings.Repeat(string(fenceChar), fenceLen), !b.Open
	}
	return 0, false, "", false
}

func (d *commandDriver) outerContainerPrefixForCodeLine(src string, lineStart, cbIdx int) string {
	raw := d.synDoc.Raw()
	var chain []int
	for cur := raw.Block(cbIdx).Parent; cur > 0; cur = raw.Block(cur).Parent {
		chain = append(chain, cur)
	}
	var sb strings.Builder
	for i := len(chain) - 1; i >= 0; i-- {
		b := raw.Block(chain[i])
		switch b.Kind {
		case parser.Quote:
			sb.WriteString("> ")
		case parser.Item:
			sb.WriteString("  ")
		}
	}
	_ = src
	_ = lineStart
	return sb.String()
}

func (d *commandDriver) containerContentStartOnLine(lineStart, lineEnd int) int {
	pos := lineStart
	if qCtx, ok := d.synDoc.QuoteContextAt(lineStart); ok {
		pos = max(pos, qCtx.ContentStart)
	}
	if lCtx, ok := d.synDoc.ListContextAt(lineStart); ok {
		pos = max(pos, lCtx.ContentStart)
	}
	return min(pos, lineEnd)
}

func (d *commandDriver) headingPrefixAtCaret(src string, lineStart, lineEnd, caret int) (prefixStart, prefixLen int) {
	raw := d.synDoc.Raw()
	n := raw.Len()
	for i := 1; i < n; i++ {
		b := raw.Block(i)
		if b.Kind != parser.Heading {
			continue
		}
		if lineStartOffset(src, b.Start) == lineStart {
			contentArea := d.containerContentStartOnLine(lineStart, lineEnd)
			pLen := atxHeadingPrefixLen(src[contentArea:lineEnd])
			if pLen > 0 && caret == contentArea+pLen {
				return contentArea, pLen
			}
			return 0, 0
		}
	}
	return 0, 0
}

func atxHeadingPrefixLen(s string) int {
	i := 0
	for i < len(s) && i < 6 && s[i] == '#' {
		i++
	}
	if i == 0 || i >= len(s) || (s[i] != ' ' && s[i] != '\t') {
		return 0
	}
	return i + 1
}

func isThematicBreakLine(trimmed string) bool {
	if len(trimmed) < 3 {
		return false
	}
	ch := trimmed[0]
	if ch != '-' && ch != '*' && ch != '_' {
		return false
	}
	count := 0
	for i := 0; i < len(trimmed); i++ {
		if trimmed[i] == ch {
			count++
		} else if trimmed[i] != ' ' && trimmed[i] != '\t' {
			return false
		}
	}
	return count >= 3
}

func extractOuterQuotePrefix(src string, lineStart, lineEnd, depth int) string {
	pos := lineStart
	for range depth {
		s := pos
		spaces := 0
		for s < lineEnd && spaces < 3 && src[s] == ' ' {
			s++
			spaces++
		}
		if s < lineEnd && src[s] == '>' {
			pos = s + 1
			if pos < lineEnd && (src[pos] == ' ' || src[pos] == '\t') {
				pos++
			}
		} else {
			break
		}
	}
	return src[lineStart:pos]
}

func lastQuoteMarkerStart(src string, lineStart, lineEnd int) int {
	pos := lineStart
	last := -1
	for pos < lineEnd {
		s := pos
		spaces := 0
		for s < lineEnd && spaces < 3 && src[s] == ' ' {
			s++
			spaces++
		}
		if s < lineEnd && src[s] == '>' {
			last = s
			if last > lineStart && src[last-1] == ' ' {
				// Keep preceding space only if it wasn't the separator of an outer '>'
				if !(last-2 >= lineStart && src[last-2] == '>') {
					last = pos
				}
			}
			pos = s + 1
			if pos < lineEnd && (src[pos] == ' ' || src[pos] == '\t') {
				pos++
			}
		} else {
			break
		}
	}
	return last
}

func lineStartOffset(src string, pos int) int {
	if pos < 0 {
		pos = 0
	} else if pos > len(src) {
		pos = len(src)
	}
	for pos > 0 && src[pos-1] != '\n' && src[pos-1] != '\r' {
		pos--
	}
	return pos
}

func lineEndOffset(src string, pos int) int {
	if pos < 0 {
		pos = 0
	}
	for pos < len(src) && src[pos] != '\n' && src[pos] != '\r' {
		pos++
	}
	return pos
}

func runeToByteOffset(s string, runeIdx int) int {
	if runeIdx <= 0 {
		return 0
	}
	cnt := 0
	for i := range s {
		if cnt == runeIdx {
			return i
		}
		cnt++
	}
	return len(s)
}
