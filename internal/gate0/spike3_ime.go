package gate0

import (
	"hash/fnv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// EditOrigin tags transactions in the Spike 3 minimal document model.
type EditOrigin uint8

const (
	OriginInput EditOrigin = iota
	OriginIMECommit
)

// HistoryTx records a single undoable step in the Spike 3 canvas.
type HistoryTx struct {
	BeforeSource string
	AfterSource  string
	BeforeAnchor int
	BeforeHead   int
	AfterAnchor  int
	AfterHead    int
	Origin       EditOrigin
}

// Composition holds temporary IME preedit state outside the authoritative buffer & undo stack.
type Composition struct {
	Active      bool
	ReplaceFrom int
	ReplaceTo   int
	Text        string
	SelStart    int // UTF-8 offset within Text
	SelEnd      int // UTF-8 offset within Text
}

// PieceKind classifies a mapping segment between source bytes and display UTF-16/runes.
type PieceKind uint8

const (
	PieceText PieceKind = iota
	PieceHidden
	PieceComposed
)

// MapPiece maps a source byte range within a line to display rune & UTF-16 ranges.
type MapPiece struct {
	SrcStart, SrcEnd         int
	DispRuneStart, DispRuneEnd int
	DispUTF16Start, DispUTF16End int
	Kind                     PieceKind
	Bold                     bool
}

type renderedLine struct {
	SrcStart, SrcEnd   int
	ContentStart       int // after "> " if quoted
	IsQuote            bool
	DispText           string
	DispUTF16Start     int
	DispUTF16End       int
	Spans              []ui.Span
	Pieces             []MapPiece
	Layout             *CachedLayout
	Y                  float32
	Height             float32
	IndentX            float32
}

// IMEDocCanvas implements ui.TextInputClient over a Display UTF-16 projection
// with hidden Markdown markers, empty quote lines, emoji surrogate pairs, and scroll offset.
type IMEDocCanvas struct {
	Source    string
	SelAnchor int
	SelHead   int
	Dirty     bool
	History   []HistoryTx
	Comp      Composition

	ScrollY    float32
	Pad        float32
	LineGap    float32
	Width      float32
	FontSize   float32
	Cache      *LayoutCache
	Lines      []renderedLine
	TotalUTF16 int
	El         ui.Element
	OnChange   func()
}

// NewIMEDocCanvas constructs an IMEDocCanvas with initial source text.
func NewIMEDocCanvas(src string) *IMEDocCanvas {
	c := &IMEDocCanvas{
		Source:   src,
		Pad:      16,
		LineGap:  6,
		Width:    520,
		FontSize: 16,
		Cache:    NewLayoutCache(256),
	}
	c.Rebuild()
	return c
}

// ContentToElement converts content-space coordinates to element-local coordinates.
func (c *IMEDocCanvas) ContentToElement(x, y float32) (float32, float32) {
	return x + c.Pad, y + c.Pad - c.ScrollY
}

// ElementToContent converts element-local coordinates to content-space coordinates.
func (c *IMEDocCanvas) ElementToContent(x, y float32) (float32, float32) {
	return x - c.Pad, y - c.Pad + c.ScrollY
}

// Rebuild projects Source + active Composition into rendered lines and CachedLayouts.
func (c *IMEDocCanvas) Rebuild() {
	c.Lines = c.Lines[:0]
	rawLines := strings.Split(c.Source, "\n")
	srcOffset := 0
	dispU16Offset := 0
	y := float32(0)

	for idx, raw := range rawLines {
		lineStart := srcOffset
		lineEnd := lineStart + len(raw)
		contentStart := lineStart
		isQuote := false
		if strings.HasPrefix(raw, "> ") {
			isQuote = true
			contentStart += 2
		} else if raw == ">" {
			isQuote = true
			contentStart++
		}

		pieces, spans, dispText := c.projectLine(lineStart, lineEnd, contentStart)
		dispU16Len := ui.UTF16Len(dispText)
		for i := range pieces {
			pieces[i].DispUTF16Start += dispU16Offset
			pieces[i].DispUTF16End += dispU16Offset
		}

		indentX := float32(0)
		if isQuote {
			indentX = 18
		}
		availW := max(float32(80), c.Width-2*c.Pad-indentX)

		h := fnv.New64a()
		_, _ = h.Write([]byte(dispText))
		for _, pc := range pieces {
			_, _ = h.Write([]byte{byte(pc.Kind), boolToU8(pc.Bold)})
		}
		kind := BlockParagraph
		if isQuote {
			kind = BlockQuote
		}
		key := LayoutKey{
			Kind:       kind,
			QuoteDepth: boolToU8(isQuote),
			ContentRev: h.Sum64(),
			WidthPx:    int32(availW),
			FontSizeQ:  uint16(c.FontSize * 4),
			HasComp:    c.Comp.Active && c.Comp.ReplaceFrom >= lineStart && c.Comp.ReplaceFrom <= lineEnd,
		}
		layout := c.Cache.GetOrShape(key, func() *CachedLayout {
			shapeSpans := spans
			if len(shapeSpans) == 0 {
				// Empty line / empty quote line still gets a valid caret height from shaping a space placeholder.
				shapeSpans = []ui.Span{{Text: " "}}
			}
			cl := ShapeRichCached(shapeSpans, style.FontSize(c.FontSize), ui.TextShape{Width: availW})
			if len(spans) == 0 {
				cl.DispRunes = 0
				cl.DispUTF16Len = 0
			}
			return cl
		})

		lineH := layout.Height
		if lineH < c.FontSize*1.4 {
			lineH = c.FontSize * 1.4
		}

		c.Lines = append(c.Lines, renderedLine{
			SrcStart:       lineStart,
			SrcEnd:         lineEnd,
			ContentStart:   contentStart,
			IsQuote:        isQuote,
			DispText:       dispText,
			DispUTF16Start: dispU16Offset,
			DispUTF16End:   dispU16Offset + dispU16Len,
			Spans:          spans,
			Pieces:         pieces,
			Layout:         layout,
			Y:              y,
			Height:         lineH,
			IndentX:        indentX,
		})

		dispU16Offset += dispU16Len
		if idx < len(rawLines)-1 {
			dispU16Offset++ // newline separator in Display UTF-16 space
		}
		y += lineH + c.LineGap
		srcOffset = lineEnd + 1
	}
	c.TotalUTF16 = dispU16Offset
}

func boolToU8(b bool) uint8 {
	if b {
		return 1
	}
	return 0
}

func (c *IMEDocCanvas) projectLine(lineStart, lineEnd, contentStart int) ([]MapPiece, []ui.Span, string) {
	var pieces []MapPiece
	var spans []ui.Span
	var dispBuf strings.Builder

	dispRune := 0
	dispU16 := 0

	addPiece := func(srcA, srcB int, text string, kind PieceKind, bold bool) {
		rCount := utf8.RuneCountInString(text)
		uCount := ui.UTF16Len(text)
		pieces = append(pieces, MapPiece{
			SrcStart:       srcA,
			SrcEnd:         srcB,
			DispRuneStart:  dispRune,
			DispRuneEnd:    dispRune + rCount,
			DispUTF16Start: dispU16,
			DispUTF16End:   dispU16 + uCount,
			Kind:           kind,
			Bold:           bold,
		})
		if text != "" {
			dispBuf.WriteString(text)
			var st style.Attr
			if kind == PieceComposed && bold {
				st = style.Of(style.FontWeight(style.Bold), style.Underline(true))
			} else if kind == PieceComposed {
				st = style.Underline(true)
			} else if bold {
				st = style.FontWeight(style.Bold)
			}
			spans = append(spans, ui.Span{Text: text, Style: st})
		}
		dispRune += rCount
		dispU16 += uCount
	}

	if contentStart > lineStart {
		addPiece(lineStart, contentStart, "", PieceHidden, false)
	}

	// Build segments for [contentStart, lineEnd) recognizing **bold** pairs and active Composition overlay.
	raw := c.Source[contentStart:lineEnd]
	compAt := -1
	if c.Comp.Active && c.Comp.ReplaceFrom >= contentStart && c.Comp.ReplaceFrom <= lineEnd {
		compAt = c.Comp.ReplaceFrom
	} else if c.Comp.Active && c.Comp.ReplaceFrom >= lineStart && c.Comp.ReplaceFrom < contentStart {
		compAt = contentStart
	}

	pos := 0
	bold := false
	emitTextWithComp := func(segStart, segEnd int, isBold bool) {
		cur := lineStart + (contentStart - lineStart) + segStart
		end := lineStart + (contentStart - lineStart) + segEnd
		if compAt >= cur && compAt <= end {
			if compAt > cur {
				addPiece(cur, compAt, c.Source[cur:compAt], PieceText, isBold)
			}
			addPiece(compAt, compAt, c.Comp.Text, PieceComposed, isBold)
			if end > compAt {
				addPiece(compAt, end, c.Source[compAt:end], PieceText, isBold)
			}
			compAt = -1 // emitted once
			return
		}
		if end > cur {
			addPiece(cur, end, c.Source[cur:end], PieceText, isBold)
		}
	}

	for pos < len(raw) {
		idx := strings.Index(raw[pos:], "**")
		if idx < 0 {
			emitTextWithComp(pos, len(raw), bold)
			pos = len(raw)
			break
		}
		if idx > 0 {
			emitTextWithComp(pos, pos+idx, bold)
			pos += idx
		}
		// Check if there is a closing "**" if not currently bold.
		if !bold && strings.Index(raw[pos+2:], "**") < 0 {
			emitTextWithComp(pos, len(raw), false)
			break
		}
		mAbs := contentStart + pos
		if compAt == mAbs {
			// Composition sits right at the bold boundary before "**" (or inside).
			addPiece(mAbs, mAbs, c.Comp.Text, PieceComposed, bold)
			compAt = -1
		}
		addPiece(mAbs, mAbs+2, "", PieceHidden, bold)
		bold = !bold
		pos += 2
	}
	if compAt == lineEnd {
		addPiece(lineEnd, lineEnd, c.Comp.Text, PieceComposed, bold)
	}

	return pieces, spans, dispBuf.String()
}

// SrcToDispUTF16 converts a source byte offset to a global Display UTF-16 offset.
func (c *IMEDocCanvas) SrcToDispUTF16(srcOff int) int {
	srcOff = max(0, min(srcOff, len(c.Source)))
	for i := range c.Lines {
		ln := &c.Lines[i]
		if srcOff > ln.SrcEnd && i < len(c.Lines)-1 {
			continue
		}
		if srcOff <= ln.ContentStart {
			return ln.DispUTF16Start
		}
		for _, pc := range ln.Pieces {
			if pc.Kind == PieceComposed {
				continue
			}
			if srcOff <= pc.SrcStart {
				return pc.DispUTF16Start
			}
			if srcOff <= pc.SrcEnd {
				if pc.Kind == PieceHidden {
					return pc.DispUTF16Start
				}
				return pc.DispUTF16Start + ui.UTF16Len(c.Source[pc.SrcStart:srcOff])
			}
		}
		return ln.DispUTF16End
	}
	return c.TotalUTF16
}

// DispUTF16ToSrc converts a global Display UTF-16 offset to a source byte offset.
// It returns the source offset and whether it falls inside active Composition.
func (c *IMEDocCanvas) DispUTF16ToSrc(u16 int) int {
	u16 = max(0, min(u16, c.TotalUTF16))
	for i := range c.Lines {
		ln := &c.Lines[i]
		if u16 > ln.DispUTF16End && i < len(c.Lines)-1 {
			continue
		}
		if u16 <= ln.DispUTF16Start {
			return ln.ContentStart
		}
		for _, pc := range ln.Pieces {
			if u16 <= pc.DispUTF16Start {
				return pc.SrcStart
			}
			if u16 <= pc.DispUTF16End {
				if pc.Kind == PieceComposed {
					return pc.SrcStart
				}
				if pc.Kind == PieceHidden {
					return pc.SrcEnd
				}
				rel := u16 - pc.DispUTF16Start
				byteDelta := ui.UTF16ByteOffset(c.Source[pc.SrcStart:pc.SrcEnd], rel)
				return pc.SrcStart + byteDelta
			}
		}
		return ln.SrcEnd
	}
	return len(c.Source)
}

func (c *IMEDocCanvas) displayString() string {
	var sb strings.Builder
	for i := range c.Lines {
		if i > 0 {
			sb.WriteByte('\n')
		}
		sb.WriteString(c.Lines[i].DispText)
	}
	return sb.String()
}

func (c *IMEDocCanvas) lineAndRuneAtDispUTF16(u16 int) (int, int) {
	u16 = max(0, min(u16, c.TotalUTF16))
	for i := range c.Lines {
		ln := &c.Lines[i]
		if u16 <= ln.DispUTF16End || i == len(c.Lines)-1 {
			relU16 := max(0, min(u16-ln.DispUTF16Start, ln.DispUTF16End-ln.DispUTF16Start))
			byteOff := ui.UTF16ByteOffset(ln.DispText, relU16)
			runeOff := utf8.RuneCountInString(ln.DispText[:byteOff])
			return i, runeOff
		}
	}
	return 0, 0
}

// TextForRange implements ui.TextInputClient in Display UTF-16 coordinates.
func (c *IMEDocCanvas) TextForRange(r ui.TextInputRange) (string, ui.TextInputRange) {
	disp := c.displayString()
	a := ui.UTF16ByteOffset(disp, min(r.Start, r.End))
	z := ui.UTF16ByteOffset(disp, max(r.Start, r.End))
	return disp[a:z], ui.TextInputRange{
		Start: ui.UTF16Len(disp[:a]),
		End:   ui.UTF16Len(disp[:z]),
	}
}

// Selection implements ui.TextInputClient in Display UTF-16 coordinates.
func (c *IMEDocCanvas) Selection() ui.TextInputSelection {
	if c.Comp.Active {
		base := c.SrcToDispUTF16(c.Comp.ReplaceFrom)
		s := base + ui.UTF16Len(c.Comp.Text[:min(c.Comp.SelStart, len(c.Comp.Text))])
		e := base + ui.UTF16Len(c.Comp.Text[:min(c.Comp.SelEnd, len(c.Comp.Text))])
		return ui.TextInputSelection{
			Range:    ui.TextInputRange{Start: min(s, e), End: max(s, e)},
			Reversed: e < s,
		}
	}
	a := c.SrcToDispUTF16(c.SelAnchor)
	h := c.SrcToDispUTF16(c.SelHead)
	return ui.TextInputSelection{
		Range:    ui.TextInputRange{Start: min(a, h), End: max(a, h)},
		Reversed: h < a,
	}
}

// MarkedRange implements ui.TextInputClient in Display UTF-16 coordinates.
func (c *IMEDocCanvas) MarkedRange() (ui.TextInputRange, bool) {
	if !c.Comp.Active {
		return ui.TextInputRange{}, false
	}
	base := c.SrcToDispUTF16(c.Comp.ReplaceFrom)
	return ui.TextInputRange{
		Start: base,
		End:   base + ui.UTF16Len(c.Comp.Text),
	}, true
}

func (c *IMEDocCanvas) commitEdit(from, to int, text string, origin EditOrigin) {
	from = max(0, min(from, len(c.Source)))
	to = max(from, min(to, len(c.Source)))
	beforeSrc := c.Source
	beforeAnchor, beforeHead := c.SelAnchor, c.SelHead

	c.Source = beforeSrc[:from] + text + beforeSrc[to:]
	caret := from + len(text)
	c.SelAnchor, c.SelHead = caret, caret
	c.Dirty = true
	c.History = append(c.History, HistoryTx{
		BeforeSource: beforeSrc,
		AfterSource:  c.Source,
		BeforeAnchor: beforeAnchor,
		BeforeHead:   beforeHead,
		AfterAnchor:  caret,
		AfterHead:    caret,
		Origin:       origin,
	})
}

// Undo reverts the last HistoryTx.
func (c *IMEDocCanvas) Undo() bool {
	if len(c.History) == 0 {
		return false
	}
	tx := c.History[len(c.History)-1]
	c.History = c.History[:len(c.History)-1]
	c.Source = tx.BeforeSource
	c.SelAnchor, c.SelHead = tx.BeforeAnchor, tx.BeforeHead
	c.Comp = Composition{}
	c.Dirty = len(c.History) > 0
	c.Rebuild()
	c.notify()
	return true
}

// ReplaceText implements ui.TextInputClient.
func (c *IMEDocCanvas) ReplaceText(r *ui.TextInputRange, s string) {
	var from, to int
	if r != nil {
		from = c.DispUTF16ToSrc(min(r.Start, r.End))
		to = c.DispUTF16ToSrc(max(r.Start, r.End))
	} else if c.Comp.Active {
		from = c.Comp.ReplaceFrom
		to = c.Comp.ReplaceTo
	} else {
		from = min(c.SelAnchor, c.SelHead)
		to = max(c.SelAnchor, c.SelHead)
	}
	c.Comp = Composition{}
	c.commitEdit(from, to, s, OriginIMECommit)
	c.Rebuild()
	c.notify()
}

// SetMarkedText implements ui.TextInputClient without modifying Source, History, or Dirty.
func (c *IMEDocCanvas) SetMarkedText(r *ui.TextInputRange, s string, selected ui.TextInputRange) {
	var from, to int
	if r != nil {
		from = c.DispUTF16ToSrc(min(r.Start, r.End))
		to = c.DispUTF16ToSrc(max(r.Start, r.End))
	} else if c.Comp.Active {
		from = c.Comp.ReplaceFrom
		to = c.Comp.ReplaceTo
	} else {
		from = min(c.SelAnchor, c.SelHead)
		to = max(c.SelAnchor, c.SelHead)
	}
	selStart := ui.UTF16ByteOffset(s, selected.Start)
	selEnd := ui.UTF16ByteOffset(s, selected.End)
	c.Comp = Composition{
		Active:      true,
		ReplaceFrom: from,
		ReplaceTo:   to,
		Text:        s,
		SelStart:    selStart,
		SelEnd:      selEnd,
	}
	c.Rebuild()
	c.notify()
}

// UnmarkText implements ui.TextInputClient: commits active preedit text as OriginIMECommit on blur/end.
func (c *IMEDocCanvas) UnmarkText() {
	if !c.Comp.Active {
		return
	}
	comp := c.Comp
	c.Comp = Composition{}
	if comp.Text != "" || comp.ReplaceFrom != comp.ReplaceTo {
		c.commitEdit(comp.ReplaceFrom, comp.ReplaceTo, comp.Text, OriginIMECommit)
	}
	c.Rebuild()
	c.notify()
}

// BoundsForRange implements ui.TextInputClient using the single ContentToElement coordinate conversion.
func (c *IMEDocCanvas) BoundsForRange(r ui.TextInputRange) (ui.Rect, ui.TextInputRange, bool) {
	li, runeStart := c.lineAndRuneAtDispUTF16(min(r.Start, r.End))
	ln := &c.Lines[li]
	x, y, h := ln.Layout.CaretAt(ui.TextCaretPosition{Index: runeStart, Affinity: ui.TextDownstream})
	w := float32(1)
	if r.Start != r.End {
		liEnd, runeEnd := c.lineAndRuneAtDispUTF16(max(r.Start, r.End))
		if liEnd == li {
			if rects := ln.Layout.Selection(runeStart, runeEnd); len(rects) > 0 {
				x, y, w, h = rects[0].X, rects[0].Y, rects[0].W, rects[0].H
			}
		}
	}
	ex, ey := c.ContentToElement(ln.IndentX+x, ln.Y+y)
	return ui.Rect{X: ex, Y: ey, W: max(w, 1), H: max(h, c.FontSize*1.4)}, r, true
}

// IndexForPoint implements ui.TextInputClient using the single ElementToContent coordinate conversion.
func (c *IMEDocCanvas) IndexForPoint(p ui.Point) (int, bool) {
	cx, cy := c.ElementToContent(p.X, p.Y)
	for i := range c.Lines {
		ln := &c.Lines[i]
		if cy <= ln.Y+ln.Height || i == len(c.Lines)-1 {
			pos := ln.Layout.PositionAt(max(0, cx-ln.IndentX), max(0, cy-ln.Y))
			runeOff := max(0, min(pos.Index, utf8.RuneCountInString(ln.DispText)))
			u16Delta := 0
			cnt := 0
			for _, rv := range ln.DispText {
				if cnt >= runeOff {
					break
				}
				u16Delta += utf16.RuneLen(rv)
				cnt++
			}
			return ln.DispUTF16Start + u16Delta, true
		}
	}
	return 0, true
}

func (c *IMEDocCanvas) notify() {
	if c.OnChange != nil {
		c.OnChange()
	}
	if c.El != (ui.Element{}) {
		c.El.Repaint()
	}
}

// MoveCaretToSrc moves the caret to a source byte offset.
func (c *IMEDocCanvas) MoveCaretToSrc(srcOff int) {
	srcOff = max(0, min(srcOff, len(c.Source)))
	c.SelAnchor, c.SelHead = srcOff, srcOff
	c.notify()
}

// Draw paints lines, quote bars, selection/marked underline, and caret onto p.
func (c *IMEDocCanvas) Draw(p *ui.Painter, box ui.Rect) {
	th := p.Theme()
	for i := range c.Lines {
		ln := &c.Lines[i]
		ex, ey := c.ContentToElement(ln.IndentX, ln.Y)
		if ey+ln.Height < 0 || ey > box.H {
			continue
		}
		if ln.IsQuote {
			barX, barY := c.ContentToElement(4, ln.Y+2)
			p.Fill(ui.Rect{X: box.X + barX, Y: box.Y + barY, W: 3, H: ln.Height - 4}, th.Accent, 1.5)
		}
		if len(ln.Spans) > 0 {
			ln.Layout.Paint(p, ln.Spans, box.X+ex, box.Y+ey, th.Text)
		}
	}
	// Paint active caret.
	sel := c.Selection()
	if caretRect, _, ok := c.BoundsForRange(ui.TextInputRange{Start: sel.Caret(), End: sel.Caret()}); ok {
		p.Fill(ui.Rect{
			X: box.X + caretRect.X,
			Y: box.Y + caretRect.Y,
			W: 2,
			H: caretRect.H,
		}, th.Accent, 1)
	}
}
