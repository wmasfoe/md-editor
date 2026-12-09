package typeset

import (
	"encoding/binary"
	"sort"
	"strings"

	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/wmasfoe/md-editor/internal/syntax"
)

// Projector incrementally maintains a flat slice of VisualBlocks derived from
// a syntax.Document, reusing InlineProjection pointers on unaffected blocks.
type Projector struct {
	blocks []VisualBlock
	srcLen int
}

// NewProjector constructs an empty Projector.
func NewProjector() *Projector {
	return &Projector{}
}

// Blocks returns the current flat slice of VisualBlocks.
func (p *Projector) Blocks() []VisualBlock {
	return p.blocks
}

// BlockIndexAtSrc returns the index of the VisualBlock containing global UTF-8
// source byte offset srcOff in O(log N) time, or -1 if empty.
func (p *Projector) BlockIndexAtSrc(srcOff int) int {
	n := len(p.blocks)
	if n == 0 {
		return -1
	}
	if srcOff <= p.blocks[0].SrcStart {
		return 0
	}
	// Find first block whose SrcStart > srcOff, then check block i-1.
	idx := sort.Search(n, func(i int) bool {
		return p.blocks[i].SrcStart > srcOff
	})
	cand := idx - 1
	if cand < 0 {
		cand = 0
	}
	if srcOff <= p.blocks[cand].SrcEnd {
		// A zero-width block that starts here is the empty last line a trailing
		// line terminator opens: the caret at EOF belongs to it, not to the line
		// before it.
		for cand+1 < n && p.blocks[cand+1].SrcStart == srcOff && p.blocks[cand+1].SrcEnd == srcOff {
			cand++
		}
		return cand
	}
	// If srcOff lies in the line-ending separator right after blocks[cand] and before blocks[idx],
	// associate with cand unless at EOF or idx starts immediately on the next line.
	if idx < n && srcOff >= p.blocks[idx].SrcStart {
		return idx
	}
	return cand
}

// Set performs a full projection over doc and returns the resulting VisualBlocks.
func (p *Projector) Set(doc *syntax.Document) []VisualBlock {
	blocks := buildVisualSkeleton(doc)
	for i := range blocks {
		blocks[i].Inline = projectVisualBlock(doc, &blocks[i])
	}
	p.blocks = blocks
	p.srcLen = len(doc.Source())
	return p.blocks
}

// Update incrementally updates VisualBlocks after edit [editStart, editEnd) -> newLen bytes.
// Unaffected blocks before and after the edit shift their SrcStart/SrcEnd by delta and
// directly reuse their existing *InlineProjection pointer when structural metadata and
// ContentRev match.
func (p *Projector) Update(doc *syntax.Document, editStart, editEnd, newLen int) []VisualBlock {
	if len(p.blocks) == 0 {
		return p.Set(doc)
	}

	delta := newLen - (editEnd - editStart)
	newBlocks := buildVisualSkeleton(doc)
	oldBlocks := p.blocks

	// Two-pointer reuse over oldBlocks:
	// - prefix: old.SrcEnd < editStart (or <= editStart if untouched) -> match exact SrcStart/SrcEnd
	// - suffix: old.SrcStart >= editEnd -> match shifted SrcStart+delta / SrcEnd+delta
	oi := 0
	for ni := range newBlocks {
		nb := &newBlocks[ni]
		nbLen := nb.SrcEnd - nb.SrcStart

		for oi < len(oldBlocks) {
			ob := &oldBlocks[oi]
			if ob.SrcEnd < editStart {
				if ob.SrcEnd < nb.SrcStart {
					oi++
					continue
				}
				break
			}
			if ob.SrcStart >= editEnd {
				shiftedEnd := ob.SrcEnd + delta
				if shiftedEnd < nb.SrcStart {
					oi++
					continue
				}
				break
			}
			// Inside dirty [editStart, editEnd) range in oldBlocks.
			oi++
		}

		reused := false
		if oi < len(oldBlocks) {
			ob := &oldBlocks[oi]
			if ob.SrcEnd < editStart {
				if ob.SrcStart == nb.SrcStart && ob.SrcEnd == nb.SrcEnd && canReuseInline(ob, nb, nbLen) {
					nb.Inline = ob.Inline
					reused = true
					oi++
				}
			} else if ob.SrcStart >= editEnd {
				if ob.SrcStart+delta == nb.SrcStart && ob.SrcEnd+delta == nb.SrcEnd && canReuseInline(ob, nb, nbLen) {
					nb.Inline = ob.Inline
					reused = true
					oi++
				}
			}
		}

		if !reused {
			nb.Inline = projectVisualBlock(doc, nb)
		}
	}

	p.blocks = newBlocks
	p.srcLen = len(doc.Source())
	return p.blocks
}

func canReuseInline(ob, nb *VisualBlock, nbLen int) bool {
	if ob.Inline == nil {
		return false
	}
	return ob.Kind == nb.Kind &&
		ob.Level == nb.Level &&
		ob.Alert == nb.Alert &&
		ob.QuoteDepth == nb.QuoteDepth &&
		ob.ListIndent == nb.ListIndent &&
		ob.ListOrdered == nb.ListOrdered &&
		ob.ListNumber == nb.ListNumber &&
		ob.ListMarker == nb.ListMarker &&
		ob.Task == nb.Task &&
		ob.Language == nb.Language &&
		ob.ImageDest == nb.ImageDest &&
		ob.ImageAlt == nb.ImageAlt &&
		ob.ImageTitle == nb.ImageTitle &&
		ob.IsTextEditable == nb.IsTextEditable &&
		ob.ContentRev == nb.ContentRev &&
		ob.Inline.Map.BlockLen == nbLen
}

type containerState struct {
	quoteDepth  uint8
	alert       parser.Alert
	listIndent  uint8
	listOrdered bool
	listNumber  int
	listMarker  byte
	task        parser.Task
}

func buildVisualSkeleton(doc *syntax.Document) []VisualBlock {
	src := doc.Source()
	raw := doc.Raw()
	if len(src) == 0 {
		return []VisualBlock{{
			Index:          0,
			ParserBlockIdx: -1,
			Kind:           BlockEmptyLine,
			SrcStart:       0,
			SrcEnd:         0,
			ContentRev:     synthContentRev(BlockEmptyLine, 0, parser.NoAlert, 0, false, 0, 0, 0, ""),
			IsTextEditable: true,
		}}
	}

	var out []VisualBlock
	cursor := 0 // Next source offset expected after the previous block's line terminator (0 at BOF)
	hasEmitted := false

	// emitGaps fills any blank lines or empty quote lines between cursor and limit.
	emitGaps := func(limit int, cs containerState, quoteEndLimit int) {
		for cursor < limit {
			lEnd := lineEndOffset(src, cursor)
			lNext := nextLineOffset(src, lEnd)
			if lEnd > limit {
				lEnd = limit
			}
			lineSlice := src[cursor:lEnd]
			if cs.quoteDepth > 0 && cursor <= quoteEndLimit && lineHasQuotePrefix(lineSlice) {
				out = append(out, VisualBlock{
					Index:          len(out),
					ParserBlockIdx: -1,
					Kind:           BlockEmptyLine,
					Alert:          cs.alert,
					QuoteDepth:     cs.quoteDepth,
					ListIndent:     cs.listIndent,
					ListOrdered:    cs.listOrdered,
					ListNumber:     cs.listNumber,
					ListMarker:     cs.listMarker,
					Task:           cs.task,
					SrcStart:       cursor,
					SrcEnd:         lEnd,
					ContentRev:     synthContentRev(BlockEmptyLine, cs.quoteDepth, cs.alert, cs.listIndent, cs.listOrdered, cs.listNumber, cs.listMarker, cs.task, lineSlice),
					IsTextEditable: true,
				})
				hasEmitted = true
				cursor = lNext
				continue
			}
			if lEnd > cursor {
				// Whitespace-only blank line (e.g. "   \n") or non-empty inter-block gap.
				out = append(out, VisualBlock{
					Index:          len(out),
					ParserBlockIdx: -1,
					Kind:           BlockEmptyLine,
					Alert:          cs.alert,
					QuoteDepth:     cs.quoteDepth,
					ListIndent:     cs.listIndent,
					ListOrdered:    cs.listOrdered,
					ListNumber:     cs.listNumber,
					ListMarker:     cs.listMarker,
					Task:           cs.task,
					SrcStart:       cursor,
					SrcEnd:         lEnd,
					ContentRev:     synthContentRev(BlockEmptyLine, cs.quoteDepth, cs.alert, cs.listIndent, cs.listOrdered, cs.listNumber, cs.listMarker, cs.task, lineSlice),
					IsTextEditable: true,
				})
				hasEmitted = true
				cursor = lNext
				continue
			}
			// Bare empty line ("\n" or "\r\n").
			nlEnd := min(lNext, limit)
			if nlEnd > cursor {
				out = append(out, VisualBlock{
					Index:          len(out),
					ParserBlockIdx: -1,
					Kind:           BlockEmptyLine,
					Alert:          cs.alert,
					QuoteDepth:     cs.quoteDepth,
					ListIndent:     cs.listIndent,
					ListOrdered:    cs.listOrdered,
					ListNumber:     cs.listNumber,
					ListMarker:     cs.listMarker,
					Task:           cs.task,
					SrcStart:       cursor,
					SrcEnd:         nlEnd,
					ContentRev:     synthContentRev(BlockEmptyLine, cs.quoteDepth, cs.alert, cs.listIndent, cs.listOrdered, cs.listNumber, cs.listMarker, cs.task, src[cursor:nlEnd]),
					IsTextEditable: true,
				})
				hasEmitted = true
				cursor = nlEnd
				continue
			}
			break
		}
	}

	var walkChildren func(parentIdx int, cs containerState, quoteEndLimit int)
	walkChildren = func(parentIdx int, cs containerState, quoteEndLimit int) {
		parent := raw.Block(parentIdx)
		for idx := parentIdx + 1; idx < parent.Next; idx = raw.Block(idx).Next {
			b := raw.Block(idx)
			switch b.Kind {
			case parser.Quote:
				nextCS := cs
				if nextCS.quoteDepth < 255 {
					nextCS.quoteDepth++
				}
				if b.Alert != parser.NoAlert {
					nextCS.alert = b.Alert
				}
				qLineStart := lineStartOffset(src, b.Start)
				emitGaps(qLineStart, cs, quoteEndLimit)
				qExtEnd := extendedQuoteEnd(src, raw, idx)

				if b.Alert != parser.NoAlert {
					hdrEnd := lineEndOffset(src, qLineStart)
					hdrSlice := src[qLineStart:hdrEnd]
					out = append(out, VisualBlock{
						Index:          len(out),
						ParserBlockIdx: -1,
						Kind:           BlockAlertHeader,
						Alert:          b.Alert,
						QuoteDepth:     nextCS.quoteDepth,
						ListIndent:     nextCS.listIndent,
						ListOrdered:    nextCS.listOrdered,
						ListNumber:     nextCS.listNumber,
						ListMarker:     nextCS.listMarker,
						Task:           nextCS.task,
						SrcStart:       qLineStart,
						SrcEnd:         hdrEnd,
						ContentRev:     synthContentRev(BlockAlertHeader, nextCS.quoteDepth, b.Alert, nextCS.listIndent, nextCS.listOrdered, nextCS.listNumber, nextCS.listMarker, nextCS.task, hdrSlice),
						IsTextEditable: true,
					})
					hasEmitted = true
					cursor = nextLineOffset(src, hdrEnd)
				}

				walkChildren(idx, nextCS, qExtEnd)
				// Emit any trailing empty quote lines ("> " / ">") inside this quote.
				qTailLimit := min(len(src), nextLineOffset(src, qExtEnd))
				emitGaps(qTailLimit, nextCS, qExtEnd)

				// Leaving a top-level quote ends with one bare "\n" of syntax: the
				// blank line CommonMark needs so the next line is not a lazy
				// continuation of the quote. Emitting it as a visible empty line put a
				// second full-height blank line under the quote - "\n\n" after a quote
				// read as two blank lines - while the quote's own gap already supplies
				// that space. Any further blank line the user typed stays visible.
				if cs.quoteDepth == 0 && cursor < len(src) {
					if sepEnd := lineEndOffset(src, cursor); sepEnd == cursor {
						cursor = nextLineOffset(src, sepEnd)
					}
				}

			case parser.List:
				nextCS := cs
				if nextCS.listIndent < 255 {
					nextCS.listIndent++
				}
				nextCS.listOrdered = b.Ordered
				nextCS.listMarker = b.Marker
				nextCS.listNumber = b.Number
				// The blank lines between the list and what came before it belong to
				// the container around the list, not to the list: emit them with the
				// parent state, before listIndent grows. Emitted with the list's own
				// state they took its indent (ListIndent 1) with no item to hang a
				// marker on, and the canvas drew a stray bullet on an empty line
				// between a GitHub Alert and the task list under it.
				emitGaps(lineStartOffset(src, b.Start), cs, quoteEndLimit)
				walkChildren(idx, nextCS, quoteEndLimit)

			case parser.Item:
				nextCS := cs
				if b.Ordered && b.Number != 0 {
					nextCS.listNumber = b.Number
				}
				nextCS.task = b.Task
				itemLineStart := lineStartOffset(src, b.Start)
				emitGaps(itemLineStart, cs, quoteEndLimit)

				// Detect empty task item ("- [ ] " / "- [x] ") where parser left Task==NoTask
				// and created a single child Paragraph containing only "[ ]".
				if isEmptyTaskItem(raw, src, idx, &nextCS.task) {
					itemEnd := min(len(src), lineEndOffset(src, itemLineStart))
					out = append(out, VisualBlock{
						Index:          len(out),
						ParserBlockIdx: -1,
						Kind:           BlockEmptyLine,
						Alert:          nextCS.alert,
						QuoteDepth:     nextCS.quoteDepth,
						ListIndent:     nextCS.listIndent,
						ListOrdered:    nextCS.listOrdered,
						ListNumber:     nextCS.listNumber,
						ListMarker:     nextCS.listMarker,
						Task:           nextCS.task,
						SrcStart:       itemLineStart,
						SrcEnd:         itemEnd,
						ContentRev:     synthContentRev(BlockEmptyLine, nextCS.quoteDepth, nextCS.alert, nextCS.listIndent, nextCS.listOrdered, nextCS.listNumber, nextCS.listMarker, nextCS.task, src[itemLineStart:itemEnd]),
						IsTextEditable: true,
					})
					hasEmitted = true
					cursor = nextLineOffset(src, itemEnd)
					continue
				}

				if b.Next == idx+1 {
					// Childless empty list item (e.g. "- ", "1. ").
					itemEnd := min(len(src), lineEndOffset(src, itemLineStart))
					out = append(out, VisualBlock{
						Index:          len(out),
						ParserBlockIdx: -1,
						Kind:           BlockEmptyLine,
						Alert:          nextCS.alert,
						QuoteDepth:     nextCS.quoteDepth,
						ListIndent:     nextCS.listIndent,
						ListOrdered:    nextCS.listOrdered,
						ListNumber:     nextCS.listNumber,
						ListMarker:     nextCS.listMarker,
						Task:           nextCS.task,
						SrcStart:       itemLineStart,
						SrcEnd:         itemEnd,
						ContentRev:     synthContentRev(BlockEmptyLine, nextCS.quoteDepth, nextCS.alert, nextCS.listIndent, nextCS.listOrdered, nextCS.listNumber, nextCS.listMarker, nextCS.task, src[itemLineStart:itemEnd]),
						IsTextEditable: true,
					})
					hasEmitted = true
					cursor = nextLineOffset(src, itemEnd)
					continue
				}

				// If item's first child starts on a later line (e.g. "-\n  para"), emit empty item line first.
				firstChildStart := lineStartOffset(src, raw.Block(idx+1).Start)
				if firstChildStart > itemLineStart {
					itemLineEnd := lineEndOffset(src, itemLineStart)
					out = append(out, VisualBlock{
						Index:          len(out),
						ParserBlockIdx: -1,
						Kind:           BlockEmptyLine,
						Alert:          nextCS.alert,
						QuoteDepth:     nextCS.quoteDepth,
						ListIndent:     nextCS.listIndent,
						ListOrdered:    nextCS.listOrdered,
						ListNumber:     nextCS.listNumber,
						ListMarker:     nextCS.listMarker,
						Task:           nextCS.task,
						SrcStart:       itemLineStart,
						SrcEnd:         itemLineEnd,
						ContentRev:     synthContentRev(BlockEmptyLine, nextCS.quoteDepth, nextCS.alert, nextCS.listIndent, nextCS.listOrdered, nextCS.listNumber, nextCS.listMarker, nextCS.task, src[itemLineStart:itemLineEnd]),
						IsTextEditable: true,
					})
					hasEmitted = true
					cursor = nextLineOffset(src, itemLineEnd)
				}
				walkChildren(idx, nextCS, quoteEndLimit)

			case parser.FootnoteDefinition:
				walkChildren(idx, cs, quoteEndLimit)

			default:
				// Alert marker paragraph alone leaves LineCount==0; BlockAlertHeader already emitted.
				if b.Kind == parser.Paragraph && doc.LineCount(idx) == 0 && cs.alert != parser.NoAlert {
					continue
				}

				bLineStart := lineStartOffset(src, b.Start)
				if bLineStart < cursor {
					// Rare edge: keep monotonic start at cursor.
					bLineStart = cursor
				}
				emitGaps(bLineStart, cs, quoteEndLimit)

				bEnd := min(len(src), max(bLineStart, lineEndOffset(src, b.End)))
				vb := VisualBlock{
					Index:          len(out),
					ParserBlockIdx: idx,
					Alert:          cs.alert,
					QuoteDepth:     cs.quoteDepth,
					ListIndent:     cs.listIndent,
					ListOrdered:    cs.listOrdered,
					ListNumber:     cs.listNumber,
					ListMarker:     cs.listMarker,
					Task:           cs.task,
					SrcStart:       bLineStart,
					SrcEnd:         bEnd,
					ContentRev:     blockEdgesRev(doc.ContentRev(idx), src, bLineStart, b.Start, b.End, bEnd),
					IsTextEditable: true,
				}
				switch b.Kind {
				case parser.Paragraph:
					if dest, title, alt, ok := doc.IsStandaloneImageParagraph(idx); ok {
						vb.Kind = BlockImage
						vb.ImageDest = dest
						vb.ImageTitle = title
						vb.ImageAlt = alt
						vb.IsTextEditable = false
					} else {
						vb.Kind = BlockParagraph
					}
				case parser.Heading:
					vb.Kind = BlockHeading
					vb.Level = uint8(b.Level)
				case parser.ThematicBreak:
					vb.Kind = BlockThematicBreak
					vb.IsTextEditable = false
				case parser.CodeBlock:
					vb.Kind = BlockCodeBlock
					vb.Language = b.Language()
				case parser.Frontmatter:
					vb.Kind = BlockFrontmatter
					vb.Language = b.Info()
				case parser.HTMLBlock:
					vb.Kind = BlockHTMLBlock
				case parser.MathBlock:
					vb.Kind = BlockMathBlock
				case parser.Table:
					vb.Kind = BlockTableRaw
				default:
					vb.Kind = BlockParagraph
				}
				out = append(out, vb)
				hasEmitted = true
				cursor = nextLineOffset(src, bEnd)
			}
		}
	}

	walkChildren(0, containerState{}, 0)
	emitGaps(len(src), containerState{}, 0)

	// A document that ends with a line terminator has a last, empty line after
	// it. Without a block there the caret has nowhere to land: pressing Enter at
	// the end of "hello" produced "hello\n" and the caret stayed on the first
	// line, and no caret could ever be placed under a trailing code block.
	if len(src) > 0 {
		last := src[len(src)-1]
		if last == '\n' || last == '\r' {
			// Every line terminator ends a line, so the terminator itself opens
			// one more: the empty last line the caret can sit on.
			out = append(out, VisualBlock{
				Index:          len(out),
				ParserBlockIdx: -1,
				Kind:           BlockEmptyLine,
				SrcStart:       len(src),
				SrcEnd:         len(src),
				ContentRev:     synthContentRev(BlockEmptyLine, 0, parser.NoAlert, 0, false, 0, 0, 0, ""),
				IsTextEditable: true,
			})
		}
	}

	// If document had e.g. only link reference definitions that parser removed from paragraphs,
	// ensure non-empty slice fallback if nothing was emitted.
	if !hasEmitted && len(out) == 0 {
		out = append(out, VisualBlock{
			Index:          0,
			ParserBlockIdx: -1,
			Kind:           BlockEmptyLine,
			SrcStart:       0,
			SrcEnd:         len(src),
			ContentRev:     synthContentRev(BlockEmptyLine, 0, parser.NoAlert, 0, false, 0, 0, 0, src),
			IsTextEditable: true,
		})
	}
	return out
}

func isEmptyTaskItem(raw *parser.Document, src string, itemIdx int, outTask *parser.Task) bool {
	item := raw.Block(itemIdx)
	if item.Task != parser.NoTask || item.Next != itemIdx+2 {
		return false
	}
	child := raw.Block(itemIdx + 1)
	if child.Kind != parser.Paragraph || child.Start < 0 || child.End > len(src) {
		return false
	}
	// Must be on the same first line as item and have trailing space after "]" (e.g. "- [ ] ").
	lineStart := lineStartOffset(src, item.Start)
	lineEnd := lineEndOffset(src, lineStart)
	if child.End > lineEnd {
		return false
	}
	txt := strings.Trim(src[child.Start:lineEnd], " \t")
	switch txt {
	case "[ ]":
		if child.Start+3 <= lineEnd && src[child.Start:child.Start+3] == "[ ]" && lineEnd > child.Start+3 {
			*outTask = parser.Unchecked
			return true
		}
	case "[x]", "[X]":
		if child.Start+3 <= lineEnd && lineEnd > child.Start+3 {
			*outTask = parser.Checked
			return true
		}
	}
	return false
}

func extendedQuoteEnd(src string, raw *parser.Document, quoteIdx int) int {
	b := raw.Block(quoteIdx)
	end := max(b.End, lineEndOffset(src, b.End))
	limit := len(src)
	if b.Next < raw.Len() {
		nextStart := lineStartOffset(src, raw.Block(b.Next).Start)
		if nextStart < limit {
			limit = nextStart
		}
	}
	depth := 0
	for cur := quoteIdx; cur > 0; cur = raw.Block(cur).Parent {
		if raw.Block(cur).Kind == parser.Quote {
			depth++
		}
	}
	pos := nextLineOffset(src, end)
	for pos < limit {
		lEnd := lineEndOffset(src, pos)
		if !lineHasNQuotePrefixes(src[pos:lEnd], depth) {
			break
		}
		end = lEnd
		pos = nextLineOffset(src, lEnd)
	}
	return end
}

func lineHasQuotePrefix(line string) bool {
	return lineHasNQuotePrefixes(line, 1)
}

// blockEdgesRev folds the bytes a parser block does not own but its visual
// block shows into rev: the line's leading container syntax (quote markers, a
// list marker) and the trailing spaces or closing '#'s trimmed from the block's
// content. They decide layout and caret geometry, so any change to them must
// miss the LayoutCache instead of reusing a stale shaping.
func blockEdgesRev(rev uint64, src string, vbStart, bStart, bEnd, vbEnd int) uint64 {
	const prime64 = 1099511628211
	if bStart <= vbStart && bEnd >= vbEnd {
		return rev
	}
	h := rev
	mix := func(lo, hi int) {
		lo = max(lo, 0)
		hi = min(hi, len(src))
		for i := lo; i < hi; i++ {
			h ^= uint64(src[i])
			h *= prime64
		}
		h ^= 0xff
		h *= prime64
	}
	mix(vbStart, bStart)
	mix(bEnd, vbEnd)
	return h
}

func lineHasNQuotePrefixes(line string, depth int) bool {
	pos := 0
	for range depth {
		spaces := 0
		for pos < len(line) && spaces < 3 && line[pos] == ' ' {
			pos++
			spaces++
		}
		if pos >= len(line) || line[pos] != '>' {
			return false
		}
		pos++
		if pos < len(line) && (line[pos] == ' ' || line[pos] == '\t') {
			pos++
		}
	}
	return true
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

func nextLineOffset(src string, lineEnd int) int {
	if lineEnd >= len(src) {
		return len(src)
	}
	if src[lineEnd] == '\r' && lineEnd+1 < len(src) && src[lineEnd+1] == '\n' {
		return lineEnd + 2
	}
	return lineEnd + 1
}

func synthContentRev(kind BlockKind, qd uint8, alert parser.Alert, li uint8, lo bool, ln int, lm byte, task parser.Task, raw string) uint64 {
	const (
		offset64 = 14695981039346656037
		prime64  = 1099511628211
	)
	h := uint64(offset64)
	mixByte := func(b byte) {
		h ^= uint64(b)
		h *= prime64
	}
	mixByte(byte(kind))
	mixByte(qd)
	mixByte(byte(alert))
	mixByte(li)
	if lo {
		mixByte(1)
	} else {
		mixByte(0)
	}
	var buf [8]byte
	binary.LittleEndian.PutUint64(buf[:], uint64(ln))
	for _, b := range buf {
		mixByte(b)
	}
	mixByte(lm)
	mixByte(byte(task))
	binary.LittleEndian.PutUint32(buf[:4], uint32(len(raw)))
	for _, b := range buf[:4] {
		mixByte(b)
	}
	for i := 0; i < len(raw); i++ {
		mixByte(raw[i])
	}
	return h
}
