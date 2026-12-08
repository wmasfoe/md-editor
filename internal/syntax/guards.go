package syntax

import (
	"strings"

	"github.com/egoist/mygo/ui/markdown/parser"
)

// QuoteContext describes the deepest blockquote containing a source offset.
type QuoteContext struct {
	BlockIdx     int
	Depth        int
	Alert        parser.Alert
	LineStart    int
	LineEnd      int
	ContentStart int
	IsEmptyLine  bool
}

// ListContext describes the deepest list item containing a source offset.
// Indent is the 1-based list nesting depth (matching VisualBlock.ListIndent),
// while LeadingSpaces is the raw leading whitespace byte count before the marker.
type ListContext struct {
	ListIdx       int
	ItemIdx       int
	Indent        int // 1-based list nesting depth (1 = top-level, 2 = nested, ...)
	LeadingSpaces int // Leading spaces/tabs before the list marker on the first line
	Ordered       bool
	Number        int
	Marker        byte
	Task          parser.Task
	LineStart     int
	LineEnd       int
	ContentStart  int
	IsEmptyItem   bool
}

// IsCodeFenceFirstContentByte reports whether srcOff is the exact first byte of
// a fenced code block's content (immediately after the opening fence newline, and
// after any enclosing Quote/List continuation prefix on that line).
func (d *Document) IsCodeFenceFirstContentByte(srcOff int) (blockIdx int, ok bool) {
	raw := d.Raw()
	src := raw.Source()
	if srcOff < 0 || srcOff > len(src) {
		return 0, false
	}
	n := raw.Len()
	for i := 1; i < n; i++ {
		b := raw.Block(i)
		if b.Kind != parser.CodeBlock || !b.Fenced {
			continue
		}
		if srcOff < b.Start {
			break
		}
		if raw.LineCount(i) > 0 {
			_, firstOff := raw.Line(i, 0)
			if srcOff == firstOff {
				return i, true
			}
			continue
		}
		// Empty fenced code block (no body lines yet): byte right after opening fence line's newline.
		openEnd := lineEndOffset(src, b.Start)
		if openEnd < len(src) {
			afterNL := nextLineOffset(src, openEnd)
			if srcOff == afterNL {
				return i, true
			}
		}
	}
	return 0, false
}

// QuoteContextAt returns the deepest QuoteContext containing srcOff on its line.
func (d *Document) QuoteContextAt(srcOff int) (QuoteContext, bool) {
	raw := d.Raw()
	src := raw.Source()
	if srcOff < 0 || srcOff > len(src) {
		return QuoteContext{}, false
	}
	lineStart := lineStartOffset(src, srcOff)
	lineEnd := lineEndOffset(src, lineStart)

	bestIdx := -1
	n := raw.Len()
	for i := 1; i < n; i++ {
		b := raw.Block(i)
		if b.Kind != parser.Quote {
			continue
		}
		bLineStart := lineStartOffset(src, b.Start)
		if bLineStart > lineStart {
			break
		}
		qEnd := extendedQuoteEnd(src, raw, i)
		if lineStart <= qEnd {
			bestIdx = i
		}
	}
	if bestIdx < 0 {
		return QuoteContext{}, false
	}

	depth := 0
	for cur := bestIdx; cur > 0; cur = raw.Block(cur).Parent {
		if raw.Block(cur).Kind == parser.Quote {
			depth++
		}
	}
	q := raw.Block(bestIdx)
	contentStart := stripQuotePrefixesOnLine(src, lineStart, lineEnd, raw, bestIdx)
	isEmpty := strings.Trim(src[contentStart:lineEnd], " \t") == ""
	return QuoteContext{
		BlockIdx:     bestIdx,
		Depth:        depth,
		Alert:        q.Alert,
		LineStart:    lineStart,
		LineEnd:      lineEnd,
		ContentStart: contentStart,
		IsEmptyLine:  isEmpty,
	}, true
}

// stripQuotePrefixesOnLine advances from lineStart past ancestor Quote/Item prefixes
// on the current line to locate ContentStart.
func stripQuotePrefixesOnLine(src string, lineStart, lineEnd int, raw *parser.Document, quoteIdx int) int {
	// Collect container chain from outermost to quoteIdx.
	var chain []int
	for cur := quoteIdx; cur > 0; cur = raw.Block(cur).Parent {
		chain = append(chain, cur)
	}
	pos := lineStart
	for idx := len(chain) - 1; idx >= 0; idx-- {
		b := raw.Block(chain[idx])
		switch b.Kind {
		case parser.Quote:
			// Up to 3 spaces, '>', optional 1 space or tab.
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
			}
		case parser.Item:
			// Skip item prefix / continuation indent on this line if present.
			bLineStart := lineStartOffset(src, b.Start)
			if lineStart == bLineStart && pos < b.Start {
				pos = b.Start
			}
			pos = skipListMarkerOrIndent(src, pos, lineEnd, raw, chain[idx])
		}
	}
	return pos
}

func skipListMarkerOrIndent(src string, pos, lineEnd int, raw *parser.Document, itemIdx int) int {
	b := raw.Block(itemIdx)
	bLineStart := lineStartOffset(src, b.Start)
	if pos >= lineEnd {
		return lineEnd
	}
	if bLineStart == lineStartOffset(src, pos) && pos <= b.Start {
		p := b.Start
		if b.Ordered {
			for p < lineEnd && src[p] >= '0' && src[p] <= '9' {
				p++
			}
			if p < lineEnd && (src[p] == '.' || src[p] == ')') {
				p++
			}
		} else if p < lineEnd && (src[p] == '-' || src[p] == '*' || src[p] == '+') {
			p++
		}
		if p < lineEnd && (src[p] == ' ' || src[p] == '\t') {
			p++
		}
		return min(p, lineEnd)
	}
	// Continuation line: skip up to 4 spaces of list indent.
	for k := 0; k < 4 && pos < lineEnd && src[pos] == ' '; k++ {
		pos++
	}
	return pos
}

// ListContextAt returns the deepest ListContext containing srcOff on its line.
func (d *Document) ListContextAt(srcOff int) (ListContext, bool) {
	raw := d.Raw()
	src := raw.Source()
	if srcOff < 0 || srcOff > len(src) {
		return ListContext{}, false
	}
	lineStart := lineStartOffset(src, srcOff)
	lineEnd := lineEndOffset(src, lineStart)

	bestItem := -1
	n := raw.Len()
	for i := 1; i < n; i++ {
		b := raw.Block(i)
		if b.Kind != parser.Item {
			continue
		}
		bLineStart := lineStartOffset(src, b.Start)
		if bLineStart > lineStart {
			break
		}
		if lineStart <= b.End {
			bestItem = i
		}
	}
	if bestItem < 0 {
		return ListContext{}, false
	}

	item := raw.Block(bestItem)
	listIdx := item.Parent
	if listIdx <= 0 || raw.Block(listIdx).Kind != parser.List {
		return ListContext{}, false
	}
	list := raw.Block(listIdx)

	depth := 0
	for cur := listIdx; cur > 0; cur = raw.Block(cur).Parent {
		if raw.Block(cur).Kind == parser.List {
			depth++
		}
	}

	itemLineStart := lineStartOffset(src, item.Start)
	leadingSpaces := item.Start - itemLineStart
	if leadingSpaces < 0 {
		leadingSpaces = 0
	}

	// Find ContentStart and check empty item (including empty task marker "- [ ] ").
	contentStart := lineStart
	task := item.Task
	isFirstLine := lineStart == itemLineStart
	if isFirstLine {
		p := item.Start
		if item.Ordered {
			for p < lineEnd && src[p] >= '0' && src[p] <= '9' {
				p++
			}
			if p < lineEnd && (src[p] == '.' || src[p] == ')') {
				p++
			}
		} else if p < lineEnd && (src[p] == '-' || src[p] == '*' || src[p] == '+') {
			p++
		}
		// Standard single-space padding after marker (or up to 4 spaces).
		spaceStart := p
		spaces := 0
		for p < lineEnd && spaces < 4 && src[p] == ' ' {
			p++
			spaces++
		}
		if spaces == 0 && p < lineEnd && src[p] == '\t' {
			p++
		}
		if p == spaceStart && p < lineEnd {
			p = spaceStart
		}
		// Check task checkbox: either parsed by parser (item.Task != NoTask) or empty task item "- [ ] ".
		if p+3 < lineEnd && src[p] == '[' && (src[p+1] == ' ' || src[p+1] == 'x' || src[p+1] == 'X') && src[p+2] == ']' && (src[p+3] == ' ' || src[p+3] == '\t') {
			if task == parser.NoTask {
				if src[p+1] == ' ' {
					task = parser.Unchecked
				} else {
					task = parser.Checked
				}
			}
			p += 4
		} else if task != parser.NoTask && p+3 <= lineEnd && src[p] == '[' && src[p+2] == ']' {
			p += 3
			if p < lineEnd && (src[p] == ' ' || src[p] == '\t') {
				p++
			}
		}
		contentStart = p
	} else {
		// Continuation line inside list item: skip enclosing quote prefixes & list indent.
		p := lineStart
		if qCtx, ok := d.QuoteContextAt(srcOff); ok {
			p = qCtx.ContentStart
		}
		for k := 0; k < 4 && p < lineEnd && src[p] == ' '; k++ {
			p++
		}
		contentStart = p
	}

	isEmptyItem := strings.Trim(src[contentStart:lineEnd], " \t") == "" && isItemEmptyOrTaskOnly(raw, src, bestItem, task != item.Task)
	num := item.Number
	if list.Ordered && num == 0 {
		num = list.Number
	}

	return ListContext{
		ListIdx:       listIdx,
		ItemIdx:       bestItem,
		Indent:        depth,
		LeadingSpaces: leadingSpaces,
		Ordered:       list.Ordered,
		Number:        num,
		Marker:        list.Marker,
		Task:          task,
		LineStart:     lineStart,
		LineEnd:       lineEnd,
		ContentStart:  contentStart,
		IsEmptyItem:   isEmptyItem,
	}, true
}

// IsStandaloneImageParagraph reports whether blockIdx is a Paragraph whose only
// non-whitespace inline content is a single Image inline.
func (d *Document) IsStandaloneImageParagraph(blockIdx int) (dest, title, alt string, ok bool) {
	raw := d.Raw()
	if blockIdx < 1 || blockIdx >= raw.Len() {
		return "", "", "", false
	}
	b := raw.Block(blockIdx)
	if b.Kind != parser.Paragraph {
		return "", "", "", false
	}
	inls := raw.Inlines(blockIdx)
	if len(inls) == 0 {
		return "", "", "", false
	}
	imgIdx := -1
	for k := 0; k < len(inls); k = inls[k].Next {
		inl := &inls[k]
		switch inl.Kind {
		case parser.Image:
			if imgIdx >= 0 {
				return "", "", "", false
			}
			imgIdx = k
		case parser.Text:
			if strings.TrimSpace(inl.Text) != "" {
				return "", "", "", false
			}
		case parser.SoftBreak, parser.LineBreak:
			// Allow surrounding whitespace/breaks? No, a standalone image paragraph has no extra line breaks.
			return "", "", "", false
		default:
			return "", "", "", false
		}
	}
	if imgIdx < 0 {
		return "", "", "", false
	}
	img := &inls[imgIdx]
	altText := parser.PlainText(inls[imgIdx+1 : img.Next])
	return img.Dest, img.Title, altText, true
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

// extendedQuoteEnd extends a Quote block's End past trailing blank quote lines
// (such as "> " or ">") that parser.finalize does not advance b.End over.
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
	// Count how many ancestor Quotes (including quoteIdx) wrap this block.
	depth := 0
	for cur := quoteIdx; cur > 0; cur = raw.Block(cur).Parent {
		if raw.Block(cur).Kind == parser.Quote {
			depth++
		}
	}
	pos := nextLineOffset(src, end)
	for pos < limit {
		lEnd := lineEndOffset(src, pos)
		if !lineHasQuoteMarkers(src[pos:lEnd], depth) {
			break
		}
		end = lEnd
		pos = nextLineOffset(src, lEnd)
	}
	return end
}

func lineHasQuoteMarkers(line string, depth int) bool {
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

func isItemEmptyOrTaskOnly(raw *parser.Document, src string, itemIdx int, emptyTaskDetected bool) bool {
	item := raw.Block(itemIdx)
	if item.Next == itemIdx+1 {
		return true
	}
	if emptyTaskDetected && item.Next == itemIdx+2 {
		child := raw.Block(itemIdx + 1)
		if child.Kind == parser.Paragraph && child.Start >= 0 && child.End <= len(src) {
			txt := strings.Trim(src[child.Start:child.End], " \t")
			return txt == "[ ]" || txt == "[x]" || txt == "[X]"
		}
	}
	return false
}
