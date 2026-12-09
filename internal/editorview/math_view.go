package editorview

import (
	"container/list"
	"hash/fnv"
	"math"
	"strings"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/wmasfoe/md-editor/internal/tex"
	"github.com/wmasfoe/md-editor/internal/typeset"
)

// widgetCache is a bounded LRU cache of derived widget layouts: TeX display
// lists, Mermaid scenes and GFM table grids.
//
// Keys deliberately never carry a color, so switching between the light and the
// dark theme repaints a cached value through the palette without rebuilding it.
// Layouts counts the builds and Hits the lookups that needed no build, which is
// what the zero-reflow test asserts on a theme switch.
type widgetCache[K comparable, V any] struct {
	cap       int
	ll        *list.List
	items     map[K]*list.Element
	Layouts   int
	Hits      int
	Evictions int
}

// widgetCacheEntry is one value of a widgetCache.
type widgetCacheEntry[K comparable, V any] struct {
	key   K
	value V
}

// newWidgetCache returns a widgetCache holding at most capacity entries.
func newWidgetCache[K comparable, V any](capacity int) *widgetCache[K, V] {
	if capacity <= 0 {
		capacity = 64
	}
	return &widgetCache[K, V]{
		cap:   capacity,
		ll:    list.New(),
		items: make(map[K]*list.Element, capacity),
	}
}

// Get returns the cached value of key, counting a hit.
func (c *widgetCache[K, V]) Get(key K) (V, bool) {
	if elem, ok := c.items[key]; ok {
		c.ll.MoveToFront(elem)
		c.Hits++
		return elem.Value.(*widgetCacheEntry[K, V]).value, true
	}
	var zero V
	return zero, false
}

// GetOrBuild returns the cached value of key, or builds and caches it.
func (c *widgetCache[K, V]) GetOrBuild(key K, build func() V) V {
	if elem, ok := c.items[key]; ok {
		c.ll.MoveToFront(elem)
		c.Hits++
		return elem.Value.(*widgetCacheEntry[K, V]).value
	}
	c.Layouts++
	val := build()
	elem := c.ll.PushFront(&widgetCacheEntry[K, V]{key: key, value: val})
	c.items[key] = elem
	if c.ll.Len() > c.cap {
		if tail := c.ll.Back(); tail != nil {
			c.ll.Remove(tail)
			delete(c.items, tail.Value.(*widgetCacheEntry[K, V]).key)
			c.Evictions++
		}
	}
	return val
}

// texCacheKey identifies one laid-out display formula. Dark is deliberately
// absent: a theme switch repaints the display list with the new palette.
type texCacheKey struct {
	expr      string
	fontSizeQ uint16
	display   bool
}

// texCacheCapacity bounds the TeX display lists kept between frames.
const texCacheCapacity = 256

// mygoTexMeasurer measures TeX text through MyGo's shaper, so the layout engine
// and the painter agree on every advance and baseline.
type mygoTexMeasurer struct{}

// Measure implements tex.TextMeasurer.
func (mygoTexMeasurer) Measure(text string, fontSize float32, st tex.StyleKind) (width, ascent, descent float32) {
	if text == "" {
		return 0, 0, 0
	}
	l := ui.ShapeText(text, texStyleAttr(st, fontSize), 0)
	if l != nil && len(l.Lines) > 0 {
		return l.Width, l.Lines[0].Ascent, l.Lines[0].Descent
	}
	return tex.DefaultMeasurer{}.Measure(text, fontSize, st)
}

// texStyleAttr maps a TeX font style onto the MyGo text attributes that shape
// and paint it.
func texStyleAttr(st tex.StyleKind, fontSize float32) style.Attr {
	switch st {
	case tex.StyleMathItalic:
		return style.Of(style.FontSize(fontSize), style.Italic(true))
	case tex.StyleBold:
		return style.Of(style.FontSize(fontSize), style.FontWeight(style.Bold))
	case tex.StyleMono:
		return style.Of(style.FontSize(fontSize), style.Font("monospace"))
	default:
		return style.Of(style.FontSize(fontSize))
	}
}

// layoutTex lays a TeX fragment out, through the canvas cache when it can.
// fontSizeQ quantizes the size to a quarter of a point so a sub-point font
// animation does not flood the cache.
func (c *WYSIWYGCanvas) layoutTex(expr string, fontSize float32, display bool) tex.Layout {
	fs := fontSize
	if !(fs > 0) || math.IsInf(float64(fs), 0) {
		fs = 16
	}
	key := texCacheKey{
		expr:      expr,
		fontSizeQ: uint16(math.Round(float64(fs * 4))),
		display:   display,
	}
	if ml, ok := c.texCache.Get(key); ok {
		return ml
	}
	return c.texCache.GetOrBuild(key, func() tex.Layout {
		return tex.LayoutMath(expr, display, fs, mygoTexMeasurer{})
	})
}

// paintTexLayout paints a TeX display list with its origin at (ox, oy): every
// text primitive keeps its exact baseline, every rule its rectangle and every
// polyline its points.
func paintTexLayout(p *ui.Painter, ml tex.Layout, ox, oy float32, color style.Color) {
	for _, pr := range ml.Primitives {
		switch pr.Kind {
		case tex.PrimText:
			if pr.Text == "" {
				continue
			}
			l := ui.ShapeText(pr.Text, texStyleAttr(pr.Style, pr.FontSize), 0)
			if l == nil || len(l.Lines) == 0 {
				continue
			}
			// Painter.Text places the top of the line box; the primitive's Y is
			// the baseline of the glyphs, so shift the box up by the layout's
			// own baseline.
			bl := pr.FontSize * 0.76
			if l.Lines[0].Baseline > 0 {
				bl = l.Lines[0].Baseline
			}
			p.Text(l, ox+pr.X, oy+pr.Y-bl, color)
		case tex.PrimRule:
			if pr.W <= 0 {
				continue
			}
			p.Fill(ui.Rect{X: ox + pr.X, Y: oy + pr.Y, W: pr.W, H: max(float32(1), pr.H)}, color, 0)
		case tex.PrimPolyline:
			if len(pr.Points) < 2 {
				continue
			}
			pts := make([][2]float32, len(pr.Points))
			for i, pt := range pr.Points {
				pts[i] = [2]float32{pt[0] + ox, pt[1] + oy}
			}
			p.StrokePolyline(pts, max(float32(1), pr.StrokeWidth), color)
		}
	}
}

// texLayoutForBlock returns the laid-out display formula of a BlockMathBlock,
// whose display text is the TeX source with its fences hidden.
func (c *WYSIWYGCanvas) texLayoutForBlock(blockIdx int, vb *typeset.VisualBlock) tex.Layout {
	proj := c.effectiveInline(blockIdx)
	expr := ""
	if proj != nil {
		expr = strings.TrimSpace(proj.DisplayText)
	}
	return c.layoutTex(expr, c.blockFontSize(vb), true)
}

// mathCardMinH is the height a display formula card keeps even while empty.
const mathCardMinH = 44

// mathCardErrorH is the extra room a parse error message takes under a card.
const mathCardErrorH = 20

// mathPreviewOrigin returns where the display list of a math card is painted:
// horizontally centred inside the card, and 14px below topY.
func mathPreviewOrigin(cardRect ui.Rect, ml tex.Layout, topY float32) (ox, oy float32) {
	ox = cardRect.X + max(12, (cardRect.W-ml.Width)/2)
	oy = cardRect.Y + topY + 14
	return ox, oy
}

// mathPreviewHeight returns the room a formula preview takes: its own height
// plus 28px of breathing room, and never less than mathCardMinH.
func mathPreviewHeight(ml tex.Layout) float32 {
	return max(float32(mathCardMinH), ml.Height+28)
}

// drawMathBlock paints a display formula card. Unfocused it is the typeset
// formula alone; focused it keeps the editable source on top, a divider under
// it and the live preview below, so that typing redraws the formula at once.
func (c *WYSIWYGCanvas) drawMathBlock(p *ui.Painter, blockIdx int, vb *typeset.VisualBlock, cardRect ui.Rect, focused bool, selFrom, selTo int) {
	pal := &c.palette
	ml := c.texLayoutForBlock(blockIdx, vb)
	border := pal.MathCardBorder
	if ml.Err != "" {
		if pal.MathErrorBorder.IsSet() {
			border = pal.MathErrorBorder
		}
	}
	p.Fill(cardRect, pal.MathCardBg, 6)
	p.Border(cardRect, border, 1, 6)

	previewTop := float32(0)
	if focused {
		cl := c.layoutForBlock(blockIdx)
		srcH := c.sourceAreaHeight(vb, cl)
		c.paintBlockText(p, blockIdx, vb, c.effectiveInline(blockIdx), cl, cardRect.X+cardPadX, cardRect.Y+cardPadY, selFrom, selTo)
		divY := cardRect.Y + srcH
		p.Line(cardRect.X, divY, cardRect.X+cardRect.W, divY, 1, pal.Border)
		previewTop = srcH + 1
	}

	ox, oy := mathPreviewOrigin(cardRect, ml, previewTop)
	paint := func() {
		paintTexLayout(p, ml, ox, oy, pal.MathText)
		if ml.Err == "" || !pal.MathErrorText.IsSet() {
			return
		}
		// A compact banner under the formula says what failed to parse, so a
		// half-written expression still reads as a formula being written.
		errW := max(float32(24), cardRect.W-24)
		el := ui.ShapeText(ml.Err, style.Of(style.FontSize(11)), errW)
		if el == nil {
			return
		}
		banner := ui.Rect{
			X: cardRect.X + 8,
			Y: oy + ml.Height + 1,
			W: min(errW, el.Width+8),
			H: el.Height + 2,
		}
		if pal.MathErrorBg.IsSet() {
			p.Fill(banner, pal.MathErrorBg, 3)
		}
		p.Text(el, cardRect.X+12, oy+ml.Height+2, pal.MathErrorText)
	}
	if ml.Width > cardRect.W-24 {
		inner := ui.Rect{X: cardRect.X + 6, Y: cardRect.Y + previewTop + 2, W: max(float32(1), cardRect.W-12), H: max(float32(1), cardRect.H-previewTop-4)}
		p.Clip(inner, 4, paint)
	} else {
		paint()
	}

	if label := ui.ShapeText("math", style.Of(style.FontSize(11)), 0); label != nil {
		p.Text(label, cardRect.X+cardRect.W-label.Width-8, cardRect.Y+6, pal.CodeLangText)
	}
}

// sourceAreaHeight returns the height of the editable source area a focused
// widget card keeps above its live preview.
func (c *WYSIWYGCanvas) sourceAreaHeight(vb *typeset.VisualBlock, cl *CachedLayout) float32 {
	fs := c.blockFontSize(vb)
	minH := max(float32(11), fs) * float32(c.lineHeight)
	h := minH
	if cl != nil {
		h = max(minH, cl.Height)
	}
	return h + 2*cardPadY
}

// inlineMathAtom is one rendered inline formula of a paragraph or heading.
func inlineMathAtom(run *typeset.DisplayRun) bool {
	return run.Format&typeset.FmtMath != 0 && run.Text == "\uFFFC" && run.MathExpr != ""
}

// inlineMathSpan returns the shaping span of an inline formula atom, an object
// replacement character carrying the formula's box. It depends on the font size
// alone, never on the palette, so shaping stays invariant across theme switches.
func (c *WYSIWYGCanvas) inlineMathSpan(run *typeset.DisplayRun, fs float32) ui.Span {
	ml := c.layoutTex(run.MathExpr, fs, false)
	return ui.Span{
		Text:          "\uFFFC",
		ObjectWidth:   max(float32(12), ml.Width+6),
		ObjectHeight:  max(fs*0.8, ml.Ascent+2),
		ObjectDescent: max(float32(2), ml.Descent+1),
	}
}

// paintInlineMath paints the typeset formula of every inline math atom of a
// block over the object box the shaped text left for it.
func (c *WYSIWYGCanvas) paintInlineMath(p *ui.Painter, blockIdx int, vb *typeset.VisualBlock, proj *typeset.InlineProjection, cl *CachedLayout, textX, textY float32) {
	if proj == nil {
		return
	}
	pal := &c.palette
	fs := c.blockFontSize(vb)
	for k := range proj.Runs {
		r := &proj.Runs[k]
		if !inlineMathAtom(r) || c.expandedInlineCovers(blockIdx, r.DispStart) {
			continue
		}
		rects := cl.Selection(r.DispStart, r.DispEnd)
		if len(rects) == 0 {
			continue
		}
		sr := rects[0]
		ml := c.layoutTex(r.MathExpr, fs, false)
		if pal.MathInlineBg.IsSet() {
			p.Fill(ui.Rect{
				X: textX + sr.X,
				Y: textY + sr.Y + 1,
				W: max(sr.W, 4),
				H: max(sr.H-2, 4),
			}, pal.MathInlineBg, 3)
		}
		oy := textY + sr.Y + (sr.H-ml.Height)/2
		paintTexLayout(p, ml, textX+sr.X+3, oy, pal.MathText)
	}
}

// mixExpandedMathRev folds the expanded formula's TeX into a block's content
// revision, so a new expression shapes anew while any other edit keeps its
// cached layout.
func mixExpandedMathRev(base uint64, expr string) uint64 {
	h := fnv.New64a()
	var buf [8]byte
	for i := 0; i < 8; i++ {
		buf[i] = byte(base >> (8 * i))
	}
	_, _ = h.Write(buf[:8])
	_, _ = h.Write([]byte{0x01})
	_, _ = h.Write([]byte(expr))
	return h.Sum64()
}

// refreshExpandedInlineMath expands the inline formula the caret sits inside
// into editable "$...$" source, Typora style, and collapses the formula it left.
// It reports whether the expansion state changed.
func (c *WYSIWYGCanvas) refreshExpandedInlineMath() bool {
	blocks := c.projector.Blocks()
	sel := c.session.Selection()
	hasFocus := c.el != (ui.Element{}) && c.el.Focused()
	activeBlock := c.projector.BlockIndexAtSrc(sel.Head)

	wantIdx := -1
	var wantProj *typeset.InlineProjection
	wantExpr := ""
	var wantDisp [2]int

	if hasFocus && sel.IsCollapsed() && activeBlock >= 0 && activeBlock < len(blocks) {
		vb := &blocks[activeBlock]
		if vb.Kind == typeset.BlockParagraph || vb.Kind == typeset.BlockHeading {
			if proj, mStart, mEnd, expr, ok := typeset.ProjectBlockWithInlineMathExpanded(c.synDoc, vb, sel.Head); ok {
				wantIdx = activeBlock
				wantProj = proj
				wantExpr = expr
				wantDisp = [2]int{mStart, mEnd}
			}
		}
	}

	changed := wantIdx != c.expandedMathBlockIdx
	if !changed && wantIdx >= 0 {
		changed = wantExpr != c.expandedMathExpr || wantDisp != c.expandedMathDisp
	}
	if !changed {
		return false
	}

	prev := c.expandedMathBlockIdx
	c.expandedMathBlockIdx = wantIdx
	c.expandedMathProj = wantProj
	c.expandedMathExpr = wantExpr
	c.expandedMathDisp = wantDisp

	for _, idx := range []int{prev, wantIdx} {
		if idx < 0 || idx >= len(c.meta) {
			continue
		}
		proj := c.effectiveInline(idx)
		if proj == nil {
			continue
		}
		if idx < c.utf16Idx.Len() {
			c.utf16Idx.SetBlockLen(idx, proj.Map.DispUTF16)
		}
		c.meta[idx].key.ContentRev = c.inlineRevFor(idx)
		c.meta[idx].measured = false
	}
	return true
}

// inlineRevFor returns the content revision a block's shaped layout is keyed
// by: its own revision folded with the expanded inline formula and the IME
// composition it currently carries, if any.
func (c *WYSIWYGCanvas) inlineRevFor(blockIdx int) uint64 {
	blocks := c.projector.Blocks()
	if blockIdx < 0 || blockIdx >= len(blocks) {
		return 0
	}
	rev := blocks[blockIdx].ContentRev
	if c.expandedMathBlockIdx == blockIdx {
		rev = mixExpandedMathRev(rev, c.expandedMathExpr)
	}
	if c.compBlockIdx == blockIdx {
		rev = mixCompContentRev(rev, c.compSig)
	}
	return rev
}

// baseInlineForComp returns the projection an IME composition overlays on a
// block: the math-expanded one when the caret is inside an inline formula, so
// that "\text{中文}" takes pinyin input as precisely as plain prose.
func (c *WYSIWYGCanvas) baseInlineForComp(blockIdx int) *typeset.InlineProjection {
	blocks := c.projector.Blocks()
	if blockIdx < 0 || blockIdx >= len(blocks) {
		return nil
	}
	if c.expandedMathBlockIdx == blockIdx && c.expandedMathProj != nil {
		return c.expandedMathProj
	}
	return blocks[blockIdx].Inline
}

// expandedInlineCovers reports whether the expanded inline formula of block
// blockIdx covers display rune dispRune.
func (c *WYSIWYGCanvas) expandedInlineCovers(blockIdx, dispRune int) bool {
	return c.expandedMathBlockIdx == blockIdx &&
		dispRune >= c.expandedMathDisp[0] && dispRune <= c.expandedMathDisp[1]
}

// inlineMathAtomAt returns the inline formula atom under the content point
// (px, py) of block blockIdx, together with the source offset one byte inside
// its opening "$".
func (c *WYSIWYGCanvas) inlineMathAtomAt(blockIdx int, vb *typeset.VisualBlock, proj *typeset.InlineProjection, cl *CachedLayout, m *blockRenderMeta, px, py float32) (int, bool) {
	if proj == nil || vb == nil {
		return 0, false
	}
	if vb.Kind != typeset.BlockParagraph && vb.Kind != typeset.BlockHeading {
		return 0, false
	}
	lx := px - m.indentX - m.padX
	ly := py - m.padY
	for k := range proj.Runs {
		r := &proj.Runs[k]
		if !inlineMathAtom(r) {
			continue
		}
		for _, rect := range cl.Selection(r.DispStart, r.DispEnd) {
			if lx < rect.X || lx > rect.X+rect.W || ly < rect.Y || ly > rect.Y+rect.H {
				continue
			}
			if src, ok := c.inlineMathAtomSrcStart(vb, proj, r); ok {
				return src, true
			}
		}
	}
	return 0, false
}

// inlineMathAtomSrcStart returns the source offset one byte inside the opening
// delimiter of the inline formula run r: a caret there is strictly inside the
// formula, which is what expands it.
func (c *WYSIWYGCanvas) inlineMathAtomSrcStart(vb *typeset.VisualBlock, proj *typeset.InlineProjection, r *typeset.DisplayRun) (int, bool) {
	for i := range proj.Map.Pieces {
		pc := &proj.Map.Pieces[i]
		if pc.Kind != typeset.PieceAtomic || pc.FormatMask&typeset.FmtMath == 0 {
			continue
		}
		if pc.DispStart != r.DispStart || pc.DispEnd != r.DispEnd {
			continue
		}
		// Step past the opening "$" so the caret is strictly inside the span,
		// which is what expands the formula.
		src := vb.SrcStart + pc.RelSrcStart
		pcEnd := vb.SrcStart + pc.RelSrcEnd
		if src < pcEnd && c.synDoc.Source()[src] == '$' {
			src++
		}
		if src >= pcEnd {
			return 0, false
		}
		return src, true
	}
	return 0, false
}

// drawExpandedMathPreview paints the floating live preview of the inline
// formula being edited. It hugs the line the formula is on and changes no block
// height, so editing never makes the page jump.
func (c *WYSIWYGCanvas) drawExpandedMathPreview(p *ui.Painter, box ui.Rect, first, last int, textX, textY float32) {
	blockIdx := c.expandedMathBlockIdx
	if blockIdx < 0 || blockIdx < first || blockIdx >= last {
		return
	}
	blocks := c.projector.Blocks()
	if blockIdx >= len(blocks) {
		return
	}
	vb := &blocks[blockIdx]
	cl := c.layoutForBlock(blockIdx)
	rects := cl.Selection(c.expandedMathDisp[0], c.expandedMathDisp[1])
	if len(rects) == 0 {
		return
	}
	// The preview floats under the last visual line the formula spans.
	sr := rects[len(rects)-1]
	ml := c.layoutTex(c.expandedMathExpr, c.blockFontSize(vb), false)

	pal := &c.palette
	const padX, padY = 10.0, 6.0
	w := max(float32(48), ml.Width+2*padX)
	h := max(float32(24), ml.Height+2*padY)
	x := textX + sr.X
	if maxX := textX + float32(c.contentAvailWidth()); x+w > maxX {
		x = max(textX, maxX-w)
	}
	y := textY + sr.Y + sr.H + 4
	if y+h > box.Y+box.H-4 {
		y = textY + sr.Y - h - 4
	}
	card := ui.Rect{X: x, Y: y, W: w, H: h}
	p.Fill(card, pal.MathCardBg, 6)
	p.Border(card, pal.MathCardBorder, 1, 6)
	paintTexLayout(p, ml, card.X+padX, card.Y+padY+6, pal.MathText)
}
