package editorview

import (
	"fmt"
	"hash/fnv"
	"math"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/geometry"
	"github.com/wmasfoe/md-editor/internal/mermaid"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/tex"
	"github.com/wmasfoe/md-editor/internal/typeset"
)

const (
	defaultViewportW = 760.0
	defaultViewportH = 560.0
	overscanPx       = 240.0
	quoteIndentStep  = 18.0
	listIndentStep   = 22.0
	cardPadX         = 12.0
	cardPadY         = 8.0
	hrBlockHeight    = 20.0
	imageBlockHeight = 96.0
	blockGapPx       = 6.0
	clickMaxDeltaMs  = 450
	clickMaxDistPx   = 6.0
)

type blockRenderMeta struct {
	srcStart        int
	srcEnd          int
	key             LayoutKey
	blockH          float32
	gap             float32
	totalH          float64
	indentX         float32
	padX            float32
	padY            float32
	measured        bool
	isFirstListItem bool
	codeTokens      []syntax.CodeToken
}

// WYSIWYGCanvas is the virtualized Typora-style WYSIWYG Markdown editor canvas.
// It implements ui.TextInputClient in global Display UTF-16 coordinates and
// renders only blocks intersecting the viewport + overscan via CachedLayout.
type WYSIWYGCanvas struct {
	session   *doc.Session
	synDoc    *syntax.Document
	projector *typeset.Projector
	cmd       *commandDriver
	cache     *LayoutCache

	palette    Palette
	callbacks  Callbacks
	fontSize   *ui.Signal[float32]
	lineHeight float64
	maxWidth   float32

	heights  *geometry.FloatFenwick
	utf16Idx *geometry.DocUTF16Index
	viewport geometry.Viewport
	goalX    geometry.GoalX

	meta           []blockRenderMeta
	compBlockIdx   int
	compOverlay    *typeset.InlineProjection
	compSig        doc.Composition
	searchMatches  []doc.SearchMatch
	activeMatchIdx int

	// Derived widget layouts: TeX display lists, Mermaid scenes and GFM table
	// grids. Their keys carry no color, so a theme switch repaints them.
	texCache     *widgetCache[texCacheKey, tex.Layout]
	mermaidCache *widgetCache[mermaidCacheKey, mermaid.Scene]
	tableCache   *widgetCache[tableCacheKey, *tableLayout]

	// The inline formula the caret is inside, expanded into editable "$...$"
	// source, and the display rune span it occupies.
	expandedMathBlockIdx int
	expandedMathProj     *typeset.InlineProjection
	expandedMathExpr     string
	expandedMathDisp     [2]int

	// The focus state the widget cards were last measured in: entering or
	// leaving a math, Mermaid or table block changes its height.
	lastActiveBlock int
	lastFocused     bool

	// The table toolbar button the pointer is over, for its hover plate.
	hoverTableBlock  int
	hoverTableAction tableToolbarAction
	hoverTableOn     bool

	caretVisible bool
	dragging     bool
	dragUnit     int
	dragAnchor   [2]int // word/para bounds at drag start
	pressPos     ui.Point
	pressLink    string
	lastClickAt  time.Time
	lastClickPos ui.Point
	clickCount   int

	onToggleSourceMode func()
	onUndo             func() bool
	onRedo             func() bool

	ctx     *ui.Context
	el      ui.Element
	boxRect ui.Rect

	imageCache map[string]cachedImage
}

type cachedImage struct {
	src ui.ImageSource
	err error
}

func newWYSIWYGCanvas(
	session *doc.Session,
	synDoc *syntax.Document,
	projector *typeset.Projector,
	cmd *commandDriver,
	palette Palette,
	fontSize *ui.Signal[float32],
	lineHeight float64,
	maxWidth int,
	callbacks Callbacks,
) *WYSIWYGCanvas {
	if lineHeight <= 0 {
		lineHeight = 1.6
	}
	mw := float32(maxWidth)
	if mw < 0 {
		mw = 0
	}
	c := &WYSIWYGCanvas{
		session:              session,
		synDoc:               synDoc,
		projector:            projector,
		cmd:                  cmd,
		cache:                NewLayoutCache(512),
		palette:              palette,
		callbacks:            callbacks,
		fontSize:             fontSize,
		lineHeight:           lineHeight,
		maxWidth:             mw,
		heights:              geometry.NewFloatFenwick(nil),
		utf16Idx:             geometry.NewDocUTF16Index(nil),
		caretVisible:         true,
		compBlockIdx:         -1,
		expandedMathBlockIdx: -1,
		lastActiveBlock:      -1,
		hoverTableBlock:      -1,
		texCache:             newWidgetCache[texCacheKey, tex.Layout](texCacheCapacity),
		mermaidCache:         newWidgetCache[mermaidCacheKey, mermaid.Scene](mermaidCacheCapacity),
		tableCache:           newWidgetCache[tableCacheKey, *tableLayout](tableCacheCapacity),
		imageCache:           make(map[string]cachedImage),
		viewport: geometry.Viewport{
			Width:         defaultViewportW,
			Height:        defaultViewportH,
			PaddingLeft:   24,
			PaddingRight:  24,
			PaddingTop:    28,
			PaddingBottom: 24,
		},
	}
	c.syncFull()
	return c
}

// View builds and returns the MyGo UI element for the WYSIWYG canvas.
func (c *WYSIWYGCanvas) View() ui.Element {
	c.ctx = ui.Current()
	el := ui.Box().
		Style(style.Of(
			style.Grow(1),
			style.Width(style.Fill),
			style.Height(style.Fill),
		)).
		Label("Inkpoint WYSIWYG Editor").
		Role(ui.RoleTextField).
		Focusable().
		TextInputClient(c).
		OnKey(c.onKey).
		OnPointer(c.onPointer).
		OnScroll(c.onScroll).
		Draw(c.draw)
	c.el = el

	ui.Effect(func() {
		_ = c.fontSize.Get()
		c.invalidateMeasurements()
		if c.el != (ui.Element{}) {
			c.el.Repaint()
		}
	})

	return el
}

// Focus moves keyboard focus to the WYSIWYG canvas element.
func (c *WYSIWYGCanvas) Focus() {
	if c.el != (ui.Element{}) {
		c.el.Focus()
	}
}

// SetCaretVisible sets paint-only caret blink visibility without shaping.
func (c *WYSIWYGCanvas) SetCaretVisible(visible bool) {
	if c.caretVisible == visible {
		return
	}
	c.caretVisible = visible
	if c.el != (ui.Element{}) {
		c.el.Repaint()
	}
}

// SetPalette updates colors and repaints without clearing LayoutCache or re-shaping.
func (c *WYSIWYGCanvas) SetPalette(p Palette) {
	c.palette = p
	if c.el != (ui.Element{}) {
		c.el.Repaint()
	}
}

// SetLineHeight updates line height multiplier and triggers relayout.
func (c *WYSIWYGCanvas) SetLineHeight(lh float64) {
	if lh <= 0 || lh == c.lineHeight {
		return
	}
	c.lineHeight = lh
	c.invalidateMeasurements()
	if c.el != (ui.Element{}) {
		c.el.Repaint()
	}
}

// SetMaxWidth updates maximum content width and triggers relayout.
func (c *WYSIWYGCanvas) SetMaxWidth(px int) {
	mw := float32(max(0, px))
	if mw == c.maxWidth {
		return
	}
	c.maxWidth = mw
	c.invalidateMeasurements()
	if c.el != (ui.Element{}) {
		c.el.Repaint()
	}
}

// SetSearchHighlights updates live search highlights and repaints without shaping.
func (c *WYSIWYGCanvas) SetSearchHighlights(matches []doc.SearchMatch, activeIdx int) {
	c.searchMatches = matches
	c.activeMatchIdx = activeIdx
	if c.el != (ui.Element{}) {
		c.el.Repaint()
	}
}

// ScrollY returns the current vertical scroll offset in DIPs.
func (c *WYSIWYGCanvas) ScrollY() float64 {
	return c.viewport.ScrollY
}

// SetScrollY sets the vertical scroll offset, clamped to content height.
func (c *WYSIWYGCanvas) SetScrollY(y float64) {
	c.viewport.ScrollY = c.viewport.ClampScrollY(y, c.heights.Total())
	c.ensureVisibleMeasured()
	if c.el != (ui.Element{}) {
		c.el.Repaint()
	}
}

// RevealCaret scrolls the viewport minimally so the current caret is visible.
func (c *WYSIWYGCanvas) RevealCaret() {
	r, ok := c.caretContentRect()
	if !ok {
		return
	}
	next := c.viewport.ScrollToReveal(r, c.heights.Total(), 24)
	if next != c.viewport.ScrollY {
		c.viewport.ScrollY = next
		c.ensureVisibleMeasured()
		if c.el != (ui.Element{}) {
			c.el.Repaint()
		}
	}
}

// LayoutStats returns cumulative LayoutCache Shaping, Hit, and Eviction counters.
func (c *WYSIWYGCanvas) LayoutStats() (shapes, hits, evictions int) {
	return c.cache.Shapes, c.cache.Hits, c.cache.Evictions
}

func (c *WYSIWYGCanvas) invalidateMeasurements() {
	c.syncFull()
}

// isQuoteTailBlock reports whether blocks[i] is the last line of a quote or Alert:
// it sits at quote depth > 0 and the next line is outside that quote (or the
// document ends there).
func isQuoteTailBlock(blocks []typeset.VisualBlock, i int) bool {
	if i < 0 || i >= len(blocks) || blocks[i].QuoteDepth == 0 {
		return false
	}
	return i+1 >= len(blocks) || blocks[i+1].QuoteDepth == 0
}

func (c *WYSIWYGCanvas) syncFull() {
	blocks := c.projector.Blocks()
	n := len(blocks)
	meta := make([]blockRenderMeta, n)
	hVals := make([]float64, n)
	u16Vals := make([]int, n)

	prevItemIdx := -1
	for i := range blocks {
		vb := &blocks[i]
		isFirst := c.detectFirstListItemLine(vb, &prevItemIdx)
		m := c.buildBlockMeta(vb, isFirst, isQuoteTailBlock(blocks, i))
		// A widget card's height depends on its rendered diagram, formula or
		// grid and on the focus, so it is measured once the frame knows both,
		// never from the source shaping alone.
		if cl, ok := c.cache.Peek(m.key); ok && vb.IsTextEditable && !hasWidgetFocusState(vb) {
			m.blockH = c.blockHeightFromLayout(vb, cl)
			m.totalH = float64(m.blockH + m.gap)
			m.measured = true
		} else {
			m.blockH = c.estimateBlockHeight(vb)
			m.totalH = float64(m.blockH + m.gap)
		}
		meta[i] = m
		hVals[i] = m.totalH
		if vb.Inline != nil {
			u16Vals[i] = vb.Inline.Map.DispUTF16
		}
	}
	c.meta = meta
	c.heights.Reset(hVals)
	c.utf16Idx.Reset(u16Vals)
	c.refreshInlineState()
	c.ensureVisibleMeasured()
}

// syncAfterEdit updates block metadata, heights, and UTF-16 lengths in O(N)
// without re-shaping untouched blocks outside the visible viewport.
func (c *WYSIWYGCanvas) syncAfterEdit(editStart, editEnd, newLen int) {
	blocks := c.projector.Blocks()
	oldMeta := c.meta
	if len(oldMeta) == 0 {
		c.syncFull()
		return
	}

	delta := newLen - (editEnd - editStart)
	n := len(blocks)
	newMeta := make([]blockRenderMeta, n)
	hVals := make([]float64, n)
	u16Vals := make([]int, n)

	oi := 0
	prevItemIdx := -1
	for ni := range blocks {
		nb := &blocks[ni]
		isFirst := c.detectFirstListItemLine(nb, &prevItemIdx)
		m := c.buildBlockMeta(nb, isFirst, isQuoteTailBlock(blocks, ni))

		for oi < len(oldMeta) {
			om := &oldMeta[oi]
			if om.srcEnd < editStart {
				if om.srcEnd < nb.SrcStart {
					oi++
					continue
				}
				break
			}
			if om.srcStart >= editEnd {
				if om.srcStart+delta < nb.SrcStart {
					oi++
					continue
				}
				break
			}
			oi++
		}

		reused := false
		if oi < len(oldMeta) {
			om := &oldMeta[oi]
			if om.srcEnd < editStart {
				if om.srcStart == nb.SrcStart && om.srcEnd == nb.SrcEnd && om.key == m.key && om.isFirstListItem == m.isFirstListItem {
					m.blockH = om.blockH
					m.totalH = om.totalH
					m.measured = om.measured
					m.codeTokens = om.codeTokens
					reused = true
					oi++
				}
			} else if om.srcStart >= editEnd {
				if om.srcStart+delta == nb.SrcStart && om.srcEnd+delta == nb.SrcEnd && om.key == m.key && om.isFirstListItem == m.isFirstListItem {
					m.blockH = om.blockH
					m.totalH = om.totalH
					m.measured = om.measured
					m.codeTokens = om.codeTokens
					reused = true
					oi++
				}
			}
		}

		if !reused {
			if cl, ok := c.cache.Peek(m.key); ok && nb.IsTextEditable && !hasWidgetFocusState(nb) {
				m.blockH = c.blockHeightFromLayout(nb, cl)
				m.totalH = float64(m.blockH + m.gap)
				m.measured = true
			} else {
				m.blockH = c.estimateBlockHeight(nb)
				m.totalH = float64(m.blockH + m.gap)
			}
		}

		newMeta[ni] = m
		hVals[ni] = m.totalH
		if nb.Inline != nil {
			u16Vals[ni] = nb.Inline.Map.DispUTF16
		}
	}

	c.meta = newMeta
	c.heights.Reset(hVals)
	c.utf16Idx.Reset(u16Vals)
	c.refreshInlineState()
	c.ensureVisibleMeasured()
}

func (c *WYSIWYGCanvas) detectFirstListItemLine(vb *typeset.VisualBlock, prevItemIdx *int) bool {
	if vb.ListIndent == 0 {
		*prevItemIdx = -1
		return false
	}
	if vb.ParserBlockIdx <= 0 || vb.ParserBlockIdx >= c.synDoc.Len() {
		// Not a parsed block: an empty list item line ("- ", "1. ", "- [ ] ")
		// the projector emitted for the caret to sit on (invariant #1), or a
		// blank line that only inherited the list's indent. Draw the marker
		// only where the source line really holds one: a blank line between
		// a block and the list under it must never get a bullet.
		return c.firstLineHasListMarker(vb)
	}
	raw := c.synDoc.Raw()
	itemIdx := -1
	for cur := raw.Block(vb.ParserBlockIdx).Parent; cur > 0; cur = raw.Block(cur).Parent {
		if raw.Block(cur).Kind == parser.Item {
			itemIdx = cur
			break
		}
	}
	if itemIdx < 0 {
		return false
	}
	if itemIdx != *prevItemIdx {
		*prevItemIdx = itemIdx
		return true
	}
	return false
}

// firstLineHasListMarker reports whether the source line vb starts on holds a
// list marker, as an emitted empty item line ("- ", "- [ ] ") does and a blank
// line that merely inherited the list's indent does not.
func (c *WYSIWYGCanvas) firstLineHasListMarker(vb *typeset.VisualBlock) bool {
	src := c.synDoc.Source()
	if vb.SrcStart < 0 || vb.SrcStart >= len(src) {
		return false
	}
	end := len(src)
	if i := strings.IndexAny(src[vb.SrcStart:], "\r\n"); i >= 0 {
		end = vb.SrcStart + i
	}
	return hasListMarker(src[vb.SrcStart:end])
}

// hasListMarker reports whether line holds a Markdown list marker where its
// content starts: a bullet ("-", "*", "+") or an ordered number ("1.",
// "1)"), alone on the line or followed by a space or a tab, past up to three
// spaces of indent and any quote markers.
func hasListMarker(line string) bool {
	i := 0
	for {
		j := i
		for j < len(line) && (line[j] == ' ' || line[j] == '\t') {
			j++
		}
		if j-i > 3 {
			// Four spaces of indent start a code block, never a list.
			return false
		}
		if j < len(line) && line[j] == '>' {
			i = j + 1
			continue
		}
		i = j
		break
	}
	switch {
	case i < len(line) && (line[i] == '-' || line[i] == '*' || line[i] == '+'):
		i++
	case i < len(line) && line[i] >= '0' && line[i] <= '9':
		digits := 0
		for i < len(line) && line[i] >= '0' && line[i] <= '9' && digits < 9 {
			i++
			digits++
		}
		if i >= len(line) || (line[i] != '.' && line[i] != ')') {
			return false
		}
		i++
	default:
		return false
	}
	return i == len(line) || line[i] == ' ' || line[i] == '\t'
}

func (c *WYSIWYGCanvas) contentAvailWidth() float32 {
	w := float32(c.viewport.InnerWidth())
	if c.maxWidth > 0 && w > c.maxWidth {
		w = c.maxWidth
	}
	return max(float32(120), w)
}

func (c *WYSIWYGCanvas) buildBlockMeta(vb *typeset.VisualBlock, isFirstListItem, isQuoteTail bool) blockRenderMeta {
	indentX := float32(vb.QuoteDepth)*quoteIndentStep + float32(vb.ListIndent)*listIndentStep
	var padX, padY float32
	if isCardBlock(vb.Kind) {
		padX = cardPadX
		padY = cardPadY
	}
	availW := max(float32(80), c.contentAvailWidth()-indentX-2*padX)
	fs := c.blockFontSize(vb)
	lh := float32(c.lineHeight)
	gap := float32(blockGapPx)
	if vb.Kind == typeset.BlockHeading {
		gap = 10
	} else if vb.Kind == typeset.BlockThematicBreak {
		gap = 8
	} else if isQuoteTail {
		// The last line of a quote or Alert says goodbye to the paragraph under
		// it; a 6px block gap reads as if the next paragraph still belongs to the
		// quote. Match the heading's breathing room instead.
		gap = 10
	}

	return blockRenderMeta{
		srcStart:        vb.SrcStart,
		srcEnd:          vb.SrcEnd,
		gap:             gap,
		indentX:         indentX,
		padX:            padX,
		padY:            padY,
		isFirstListItem: isFirstListItem,
		key: LayoutKey{
			Kind:        vb.Kind,
			Level:       vb.Level,
			Alert:       uint8(vb.Alert),
			QuoteDepth:  vb.QuoteDepth,
			ListIndent:  vb.ListIndent,
			ContentRev:  vb.ContentRev,
			WidthPx:     int32(math.Round(float64(availW))),
			FontSizeQ:   uint16(math.Round(float64(fs * 4))),
			LineHeightQ: uint16(math.Round(float64(lh * 100))),
			HasComp:     false,
		},
	}
}

func isCardBlock(k typeset.BlockKind) bool {
	switch k {
	case typeset.BlockCodeBlock, typeset.BlockFrontmatter, typeset.BlockHTMLBlock, typeset.BlockMathBlock, typeset.BlockTableRaw:
		return true
	default:
		return false
	}
}

func (c *WYSIWYGCanvas) baseFontSize() float32 {
	fs := c.fontSize.Peek()
	if fs <= 0 {
		fs = 16
	}
	return fs
}

func (c *WYSIWYGCanvas) blockFontSize(vb *typeset.VisualBlock) float32 {
	base := c.baseFontSize()
	switch vb.Kind {
	case typeset.BlockHeading:
		scales := [6]float32{1.85, 1.50, 1.25, 1.10, 1.00, 0.92}
		lvl := int(vb.Level)
		if lvl < 1 {
			lvl = 1
		} else if lvl > 6 {
			lvl = 6
		}
		return base * scales[lvl-1]
	case typeset.BlockCodeBlock, typeset.BlockFrontmatter, typeset.BlockHTMLBlock, typeset.BlockMathBlock, typeset.BlockTableRaw:
		return max(11, base*0.88)
	default:
		return base
	}
}

func (c *WYSIWYGCanvas) estimateBlockHeight(vb *typeset.VisualBlock) float32 {
	switch vb.Kind {
	case typeset.BlockThematicBreak:
		return hrBlockHeight
	case typeset.BlockImage:
		return imageBlockHeight
	}
	fs := c.blockFontSize(vb)
	lineH := fs * float32(c.lineHeight)
	if vb.Inline == nil || vb.Inline.DisplayText == "" {
		return lineH
	}
	availW := max(float32(80), c.contentAvailWidth()-float32(vb.QuoteDepth)*quoteIndentStep-float32(vb.ListIndent)*listIndentStep)
	charsPerLine := max(10, int(availW/(fs*0.58)))
	lines := 1
	cur := 0
	for _, r := range vb.Inline.DisplayText {
		if r == '\n' {
			lines++
			cur = 0
			continue
		}
		if r > 0x7F {
			cur += 2
		} else {
			cur++
		}
		if cur >= charsPerLine {
			lines++
			cur = 0
		}
	}
	h := float32(lines) * lineH
	if isCardBlock(vb.Kind) {
		h += 2 * cardPadY
	}
	return h
}

func (c *WYSIWYGCanvas) blockHeightFromLayout(vb *typeset.VisualBlock, cl *CachedLayout) float32 {
	fs := c.blockFontSize(vb)
	minH := fs * float32(c.lineHeight)
	h := max(minH, cl.Height)
	if isCardBlock(vb.Kind) {
		h += 2 * cardPadY
	}
	return h
}

func (c *WYSIWYGCanvas) ensureVisibleMeasured() {
	n := len(c.meta)
	if n == 0 {
		return
	}
	first, last := geometry.VisibleRange(c.heights, c.viewport.ScrollY, c.viewport.Height, overscanPx)
	if first >= last {
		return
	}
	blocks := c.projector.Blocks()
	for i := first; i < last && i < len(blocks); i++ {
		if c.meta[i].measured {
			continue
		}
		vb := &blocks[i]
		if vb.Kind == typeset.BlockThematicBreak {
			c.meta[i].blockH = hrBlockHeight
			c.meta[i].totalH = float64(hrBlockHeight + c.meta[i].gap)
			c.meta[i].measured = true
			c.heights.Set(i, c.meta[i].totalH)
			continue
		}
		if vb.Kind == typeset.BlockImage {
			c.meta[i].blockH = imageBlockHeight
			c.meta[i].totalH = float64(imageBlockHeight + c.meta[i].gap)
			c.meta[i].measured = true
			c.heights.Set(i, c.meta[i].totalH)
			continue
		}
		cl := c.layoutForBlock(i)
		h := c.computeBlockHeight(i, vb, cl)
		c.meta[i].blockH = h
		c.meta[i].totalH = float64(h + c.meta[i].gap)
		c.meta[i].measured = true
		c.heights.Set(i, c.meta[i].totalH)
	}
}

// refreshInlineState re-derives both overlays a block can carry, the expanded
// inline formula and the IME composition, in the order they nest: the
// composition overlays the expanded projection. It reports whether either
// changed, which is when the affected blocks must be measured again.
func (c *WYSIWYGCanvas) refreshInlineState() bool {
	changed := c.refreshExpandedInlineMath()
	if c.refreshCompOverlay() {
		changed = true
	}
	return changed
}

// refreshCompOverlay overlays the session's active IME composition onto the
// block it replaces, reporting whether the overlay changed.
func (c *WYSIWYGCanvas) refreshCompOverlay() bool {
	comp := c.session.Composition()
	blocks := c.projector.Blocks()
	prevIdx := c.compBlockIdx
	changed := false

	if prevIdx >= 0 && prevIdx < len(blocks) && prevIdx < len(c.meta) {
		// Restore the block's own display length and content revision before
		// deciding what it carries now. The composition index is cleared first,
		// so inlineRevFor no longer folds this composition in.
		c.compBlockIdx = -1
		c.compOverlay = nil
		if proj := c.effectiveInline(prevIdx); proj != nil && prevIdx < c.utf16Idx.Len() {
			c.utf16Idx.SetBlockLen(prevIdx, proj.Map.DispUTF16)
		}
		c.meta[prevIdx].key.HasComp = false
		c.meta[prevIdx].key.ContentRev = c.inlineRevFor(prevIdx)
		c.meta[prevIdx].measured = false
		changed = true
	}

	c.compBlockIdx = -1
	c.compOverlay = nil
	c.compSig = comp

	if !comp.Active || len(blocks) == 0 {
		return changed
	}
	idx := c.projector.BlockIndexAtSrc(comp.ReplaceFrom)
	if idx < 0 || idx >= len(blocks) {
		return changed
	}
	vb := &blocks[idx]
	if !vb.IsTextEditable {
		return changed
	}
	overlay := typeset.ProjectInlineWithComp(c.baseInlineForComp(idx), *vb, c.session.Text(), typeset.CompOverlay{
		Active:      true,
		ReplaceFrom: comp.ReplaceFrom,
		ReplaceTo:   comp.ReplaceTo,
		Text:        comp.Text,
		SelStart:    comp.SelStart,
		SelEnd:      comp.SelEnd,
	})
	c.compBlockIdx = idx
	c.compOverlay = overlay
	if idx < c.utf16Idx.Len() {
		c.utf16Idx.SetBlockLen(idx, overlay.Map.DispUTF16)
	}
	c.meta[idx].key.HasComp = true
	c.meta[idx].key.ContentRev = c.inlineRevFor(idx)
	c.meta[idx].measured = false
	return true
}

func mixCompContentRev(base uint64, comp doc.Composition) uint64 {
	h := fnv.New64a()
	var buf [16]byte
	for i := 0; i < 8; i++ {
		buf[i] = byte(base >> (8 * i))
	}
	_, _ = h.Write(buf[:8])
	_, _ = h.Write([]byte(comp.Text))
	return h.Sum64()
}

func (c *WYSIWYGCanvas) effectiveInline(blockIdx int) *typeset.InlineProjection {
	if blockIdx == c.compBlockIdx && c.compOverlay != nil {
		return c.compOverlay
	}
	if blockIdx == c.expandedMathBlockIdx && c.expandedMathProj != nil {
		return c.expandedMathProj
	}
	blocks := c.projector.Blocks()
	if blockIdx < 0 || blockIdx >= len(blocks) {
		return nil
	}
	return blocks[blockIdx].Inline
}

// blockFocused reports whether block blockIdx is the block the caret sits in
// while the canvas holds keyboard focus: the state in which a math, Mermaid or
// table card opens up into its editable source plus live preview.
func (c *WYSIWYGCanvas) blockFocused(blockIdx int) bool {
	return c.lastFocused && c.lastActiveBlock == blockIdx
}

// hasWidgetFocusState reports whether block vb is one of the blocks whose height
// depends on being focused.
func hasWidgetFocusState(vb *typeset.VisualBlock) bool {
	return vb.Kind == typeset.BlockMathBlock || vb.Kind == typeset.BlockTableRaw || isMermaidBlock(vb)
}

// syncFocusState refreshes the focus-dependent widget state before a frame is
// measured: the expanded inline formula, the IME overlay, and the heights of the
// math, Mermaid and table cards the caret just entered or left, so expanding a
// card and collapsing it again both keep every later block in place.
func (c *WYSIWYGCanvas) syncFocusState() (hasFocus bool, activeBlock int) {
	hasFocus = c.el != (ui.Element{}) && c.el.Focused()
	activeBlock = c.projector.BlockIndexAtSrc(c.session.Selection().Head)
	prevFocused, prevActive := c.lastFocused, c.lastActiveBlock
	c.lastFocused, c.lastActiveBlock = hasFocus, activeBlock

	changed := c.refreshInlineState()

	blocks := c.projector.Blocks()
	if prevFocused != hasFocus || prevActive != activeBlock {
		for _, idx := range []int{prevActive, activeBlock} {
			if idx < 0 || idx >= len(blocks) || idx >= len(c.meta) {
				continue
			}
			if hasWidgetFocusState(&blocks[idx]) {
				c.meta[idx].measured = false
				changed = true
			}
		}
	}
	if changed {
		c.ensureVisibleMeasured()
	}
	return hasFocus, activeBlock
}

func (c *WYSIWYGCanvas) layoutForBlock(blockIdx int) *CachedLayout {
	blocks := c.projector.Blocks()
	vb := &blocks[blockIdx]
	m := &c.meta[blockIdx]
	proj := c.effectiveInline(blockIdx)

	cl := c.cache.GetOrShape(m.key, func() *CachedLayout {
		fs := c.blockFontSize(vb)
		baseAttr := c.blockShapingStyle(vb, fs)
		availW := float32(m.key.WidthPx)
		shapeSpans := c.buildShapingSpans(vb, proj)
		isEmpty := len(shapeSpans) == 0
		if isEmpty {
			shapeSpans = []ui.Span{{Text: " "}}
		}
		res := ShapeRichCached(shapeSpans, baseAttr, ui.TextShape{Width: availW})
		if isEmpty {
			res.DispRunes = 0
			res.DispUTF16Len = 0
		}
		return res
	})
	if !m.measured && vb.Kind != typeset.BlockThematicBreak && vb.Kind != typeset.BlockImage {
		h := c.computeBlockHeight(blockIdx, vb, cl)
		m.blockH = h
		m.totalH = float64(h + m.gap)
		m.measured = true
		c.heights.Set(blockIdx, m.totalH)
	}
	return cl
}

// computeBlockHeight returns the height of block blockIdx: the shaped source
// area for a plain block, and the measured widget card for a math, Mermaid or
// table block, whose live preview can be taller than its source.
func (c *WYSIWYGCanvas) computeBlockHeight(blockIdx int, vb *typeset.VisualBlock, cl *CachedLayout) float32 {
	fs := c.blockFontSize(vb)
	switch {
	case vb.Kind == typeset.BlockMathBlock:
		return c.mathBlockHeight(blockIdx, vb, cl)
	case vb.Kind == typeset.BlockTableRaw:
		if h, ok := c.tableBlockHeight(blockIdx, vb); ok {
			return h
		}
	case isMermaidBlock(vb):
		return c.mermaidBlockHeight(blockIdx, vb, cl)
	}
	minH := fs * float32(c.lineHeight)
	h := max(minH, cl.Height)
	if isCardBlock(vb.Kind) {
		h += 2 * cardPadY
	}
	return h
}

// mathBlockHeight returns the height of a display formula card: the card alone
// when it is not focused, and the source area, divider and live preview when it
// is.
func (c *WYSIWYGCanvas) mathBlockHeight(blockIdx int, vb *typeset.VisualBlock, cl *CachedLayout) float32 {
	ml := c.texLayoutForBlock(blockIdx, vb)
	h := mathPreviewHeight(ml)
	if ml.Err != "" {
		h += mathCardErrorH
	}
	if c.blockFocused(blockIdx) {
		return c.sourceAreaHeight(vb, cl) + 1 + h
	}
	return h
}

// mermaidBlockHeight returns the height of a Mermaid card: the diagram alone
// when it is not focused, and the source area, divider and live diagram when it
// is.
func (c *WYSIWYGCanvas) mermaidBlockHeight(blockIdx int, vb *typeset.VisualBlock, cl *CachedLayout) float32 {
	sc := c.mermaidSceneForBlock(blockIdx, vb, max(float32(80), c.tableCardWidth(blockIdx)-24))
	h := mermaidPreviewHeight(sc)
	if c.blockFocused(blockIdx) {
		return c.sourceAreaHeight(vb, cl) + 1 + h
	}
	return h
}

func (c *WYSIWYGCanvas) blockShapingStyle(vb *typeset.VisualBlock, fs float32) style.Attr {
	lh := float32(c.lineHeight)
	switch vb.Kind {
	case typeset.BlockHeading:
		return style.Of(style.FontSize(fs), style.FontWeight(style.Bold), style.LineHeight(lh))
	case typeset.BlockCodeBlock, typeset.BlockFrontmatter, typeset.BlockHTMLBlock, typeset.BlockMathBlock, typeset.BlockTableRaw:
		return style.Of(style.Font("monospace"), style.FontSize(fs), style.LineHeight(lh))
	default:
		return style.Of(style.FontSize(fs), style.LineHeight(lh))
	}
}

// buildShapingSpans creates color-free spans whose font/weight/italic/padding
// match buildPaintSpans so shaping is invariant across light/dark theme switches.
func (c *WYSIWYGCanvas) buildShapingSpans(vb *typeset.VisualBlock, proj *typeset.InlineProjection) []ui.Span {
	if proj == nil || proj.DisplayText == "" {
		return nil
	}
	if isCardBlock(vb.Kind) {
		return []ui.Span{{Text: proj.DisplayText}}
	}
	fs := c.blockFontSize(vb)
	spans := make([]ui.Span, len(proj.Runs))
	for i := range proj.Runs {
		r := &proj.Runs[i]
		spans[i] = ui.Span{
			Text:  r.Text,
			Style: runShapeAttr(vb, r.Format),
		}
		if inlineMathAtom(r) {
			// An inline formula stands in the line as a native object box of the
			// typeset formula's size. Nothing here depends on the palette, so a
			// theme switch shapes nothing again.
			obj := c.inlineMathSpan(r, fs)
			spans[i].ObjectWidth = obj.ObjectWidth
			spans[i].ObjectHeight = obj.ObjectHeight
			spans[i].ObjectDescent = obj.ObjectDescent
		}
	}
	return spans
}

func runShapeAttr(vb *typeset.VisualBlock, f typeset.FormatFlags) style.Attr {
	var attrs [4]style.Attr
	n := 0
	if f&typeset.FmtBold != 0 || vb.Kind == typeset.BlockHeading {
		attrs[n] = style.FontWeight(style.Bold)
		n++
	}
	if f&typeset.FmtItalic != 0 {
		attrs[n] = style.Italic(true)
		n++
	}
	if f&typeset.FmtCode != 0 {
		attrs[n] = style.Font("monospace")
		n++
	}
	if n == 0 {
		return style.Attr{}
	}
	return style.Of(attrs[:n]...)
}

func (c *WYSIWYGCanvas) buildPaintSpans(blockIdx int, vb *typeset.VisualBlock, proj *typeset.InlineProjection) ([]ui.Span, style.Color) {
	p := &c.palette
	fallback := p.Text
	if vb.QuoteDepth > 0 && vb.Alert == parser.NoAlert {
		fallback = p.QuoteText
	}
	if proj == nil || proj.DisplayText == "" {
		return nil, fallback
	}

	if vb.Kind == typeset.BlockCodeBlock {
		m := &c.meta[blockIdx]
		if m.codeTokens == nil {
			m.codeTokens = syntax.HighlightCode(vb.Language, proj.DisplayText)
		}
		spans := make([]ui.Span, 0, len(m.codeTokens))
		for _, tok := range m.codeTokens {
			if tok.End > tok.Start && tok.End <= len(proj.DisplayText) {
				spans = append(spans, ui.Span{
					Text:  proj.DisplayText[tok.Start:tok.End],
					Style: style.TextColor(p.TokenColor(tok.RawKind)),
				})
			}
		}
		if len(spans) == 0 {
			spans = []ui.Span{{Text: proj.DisplayText, Style: style.TextColor(p.CodeText)}}
		}
		return spans, p.CodeText
	}

	if isCardBlock(vb.Kind) {
		return []ui.Span{{Text: proj.DisplayText, Style: style.TextColor(p.CodeText)}}, p.CodeText
	}

	spans := make([]ui.Span, len(proj.Runs))
	fs := c.blockFontSize(vb)
	for i := range proj.Runs {
		r := &proj.Runs[i]
		spans[i] = ui.Span{
			Text:  r.Text,
			Style: c.runPaintAttr(vb, r.Format, fallback),
		}
		if inlineMathAtom(r) {
			// Exactly the object box buildShapingSpans shaped: same formula,
			// same font size, no colour, so the layout stays valid.
			obj := c.inlineMathSpan(r, fs)
			spans[i].ObjectWidth = obj.ObjectWidth
			spans[i].ObjectHeight = obj.ObjectHeight
			spans[i].ObjectDescent = obj.ObjectDescent
		}
	}
	return spans, fallback
}

func (c *WYSIWYGCanvas) runPaintAttr(vb *typeset.VisualBlock, f typeset.FormatFlags, baseColor style.Color) style.Attr {
	p := &c.palette
	var attrs [8]style.Attr
	n := 0

	if f&typeset.FmtBold != 0 || vb.Kind == typeset.BlockHeading {
		attrs[n] = style.FontWeight(style.Bold)
		n++
	}
	if f&typeset.FmtItalic != 0 {
		attrs[n] = style.Italic(true)
		n++
	}
	if f&typeset.FmtCode != 0 {
		attrs[n] = style.Font("monospace")
		n++
		attrs[n] = style.Background(p.CodeBackground)
		n++
		attrs[n] = style.Radius(3)
		n++
	}
	if f&typeset.FmtHighlight != 0 {
		attrs[n] = style.Background(p.HighlightBg)
		n++
		attrs[n] = style.TextColor(p.HighlightText)
		n++
	} else if f&typeset.FmtLink != 0 {
		attrs[n] = style.TextColor(p.Link)
		n++
		attrs[n] = style.Underline(true)
		n++
	} else if f&typeset.FmtCode != 0 {
		attrs[n] = style.TextColor(p.CodeText)
		n++
	} else if vb.Kind == typeset.BlockAlertHeader && vb.Alert != parser.NoAlert {
		attrs[n] = style.TextColor(p.Alerts[vb.Alert].Accent)
		n++
		attrs[n] = style.FontWeight(style.Bold)
		n++
	} else {
		attrs[n] = style.TextColor(baseColor)
		n++
	}
	if f&typeset.FmtStrike != 0 {
		attrs[n] = style.Strikethrough(true)
		n++
	}
	if f&typeset.FmtComposed != 0 {
		attrs[n] = style.Underline(true)
		n++
	}
	return style.Of(attrs[:n]...)
}

// --- Rendering ---

func (c *WYSIWYGCanvas) draw(p *ui.Painter, box ui.Rect) {
	c.boxRect = box
	if box.W > 0 && box.H > 0 {
		changedW := math.Abs(float64(box.W)-c.viewport.Width) > 0.5
		c.viewport.OriginX = float64(box.X)
		c.viewport.OriginY = float64(box.Y)
		c.viewport.Width = float64(box.W)
		c.viewport.Height = float64(box.H)
		if changedW {
			c.invalidateMeasurements()
		}
	}
	c.viewport.ScrollY = c.viewport.ClampScrollY(c.viewport.ScrollY, c.heights.Total())

	pal := &c.palette
	p.Fill(box, pal.Background, 0)

	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return
	}

	// Widget cards (math, Mermaid, tables) grow and shrink with the focus, and
	// an inline formula expands into its source under the caret: settle both
	// before the frame is measured, so the visible range and every block below
	// stay exact.
	hasFocus, activeBlock := c.syncFocusState()
	c.ensureVisibleMeasured()

	first, last := geometry.VisibleRange(c.heights, c.viewport.ScrollY, c.viewport.Height, overscanPx)
	sel := c.session.Selection()
	selFrom, selTo := sel.Ordered()

	var (
		previewX, previewY float32
		previewOK          bool
	)
	p.Clip(box, 0, func() {
		for i := first; i < last && i < len(blocks); i++ {
			vb := &blocks[i]
			m := &c.meta[i]
			blockTopY := c.heights.PrefixSum(i)
			elemTop := c.viewport.ContentToElement(geometry.Point{X: 0, Y: blockTopY})
			ey := box.Y + float32(elemTop.Y)
			exBase := box.X + float32(elemTop.X)

			// 1. Alert card tint + left accent bar or quote bars.
			if vb.Alert != parser.NoAlert {
				ap := pal.Alerts[vb.Alert]
				// The blocks of one Alert stand one under the other: cover the gap
				// between them with the same tint and leave the corners square
				// there, so that no stripe of the page shows through between the
				// Note row and its body.
				joinedAbove := i > 0 && blocks[i-1].Alert == vb.Alert
				joinedBelow := i+1 < len(blocks) && blocks[i+1].Alert == vb.Alert
				top := ey - 2
				if joinedAbove {
					top -= c.meta[i-1].gap
				}
				bottom := ey + m.blockH + 2
				if joinedBelow {
					bottom += m.gap
				}
				cardRadii := [4]float32{4, 4, 4, 4}
				barRadii := [4]float32{1.5, 1.5, 1.5, 1.5}
				if joinedAbove {
					cardRadii[0], cardRadii[1] = 0, 0
					barRadii[0], barRadii[1] = 0, 0
				}
				if joinedBelow {
					cardRadii[2], cardRadii[3] = 0, 0
					barRadii[2], barRadii[3] = 0, 0
				}
				cardRect := ui.Rect{X: exBase, Y: top, W: c.contentAvailWidth(), H: bottom - top}
				p.FillRadii(cardRect, cardRadii, ap.Background)
				p.FillRadii(ui.Rect{X: exBase, Y: top, W: 3, H: bottom - top}, barRadii, ap.Accent)
			} else if vb.QuoteDepth > 0 {
				for d := 0; d < int(vb.QuoteDepth); d++ {
					barX := exBase + float32(d)*quoteIndentStep + 4
					p.Fill(ui.Rect{X: barX, Y: ey, W: 3, H: m.blockH}, pal.QuoteBar, 1.5)
				}
			}

			// 2. List marker or task checkbox on first block of list item.
			if m.isFirstListItem && vb.ListIndent > 0 {
				c.drawListMarker(p, vb, exBase+m.indentX, ey)
			}

			// 3. Card or widget body. Math, Mermaid and parsed GFM tables paint
			// themselves (unfocused as a rendered card, focused as source plus
			// live preview); every other card keeps the source-card treatment.
			if isCardBlock(vb.Kind) {
				cardW := c.contentAvailWidth() - m.indentX
				cardRect := ui.Rect{X: exBase + m.indentX, Y: ey, W: cardW, H: m.blockH}
				focused := hasFocus && activeBlock == i
				switch {
				case vb.Kind == typeset.BlockMathBlock:
					c.drawMathBlock(p, i, vb, cardRect, focused, selFrom, selTo)
					continue
				case vb.Kind == typeset.BlockTableRaw:
					if c.drawTableBlock(p, i, vb, cardRect, focused, selFrom, selTo) {
						continue
					}
				case isMermaidBlock(vb):
					c.drawMermaidBlock(p, i, vb, cardRect, focused, selFrom, selTo)
					continue
				}
				bg := pal.CardBg
				bd := pal.CardBorder
				if vb.Kind == typeset.BlockCodeBlock {
					bg = pal.CodeBlockBackground
					bd = pal.CodeBlockBorder
				}
				p.Fill(cardRect, bg, 6)
				p.Border(cardRect, bd, 1, 6)
				if label := cardBadgeLabel(vb); label != "" {
					lbl := ui.ShapeText(label, style.Of(style.FontSize(11)), 0)
					p.Text(lbl, cardRect.X+cardRect.W-lbl.Width-8, cardRect.Y+4, pal.CodeLangText)
				}
			}

			// 4. Special non-text blocks: ThematicBreak & Image.
			if vb.Kind == typeset.BlockThematicBreak {
				lineY := ey + m.blockH/2
				lineW := c.contentAvailWidth() - m.indentX
				p.Line(exBase+m.indentX, lineY, exBase+m.indentX+lineW, lineY, 1.5, pal.HrLine)
				continue
			}
			if vb.Kind == typeset.BlockImage {
				c.drawImageBlock(p, vb, exBase+m.indentX, ey, c.contentAvailWidth()-m.indentX, m.blockH)
				continue
			}

			// 5. Alert header unfocused badge vs focused editable [!NOTE].
			textX := exBase + m.indentX + m.padX
			textY := ey + m.padY
			proj := c.effectiveInline(i)
			cl := c.layoutForBlock(i)

			if vb.Kind == typeset.BlockAlertHeader && vb.Alert != parser.NoAlert && !(hasFocus && activeBlock == i) {
				ap := pal.Alerts[vb.Alert]
				badgeText := vb.Alert.String()
				tl := ui.ShapeText(badgeText, style.Of(style.FontSize(c.baseFontSize()*0.9), style.FontWeight(style.Bold)), 0)
				badgeW := tl.Width + 16
				badgeH := tl.Height + 6
				p.Fill(ui.Rect{X: textX, Y: textY, W: badgeW, H: badgeH}, ap.Accent.Alpha(0.15), 4)
				p.Text(tl, textX+8, textY+3, ap.Accent)
				continue
			}

			// 6. Search highlights, selection and rich text spans, inline math
			// objects included.
			c.paintBlockText(p, i, vb, proj, cl, textX, textY, selFrom, selTo)
			// A blank line between selected blocks has no text to paint a
			// selection over; without a bar the selection looked broken there.
			if selFrom < selTo && vb.Kind == typeset.BlockEmptyLine && selFrom <= vb.SrcStart && selTo >= vb.SrcEnd &&
				(selFrom < vb.SrcEnd || selTo > vb.SrcStart) {
				lineH := float32(c.baseFontSize()) * float32(c.lineHeight)
				p.Fill(ui.Rect{X: textX, Y: textY, W: 8, H: lineH}, pal.Selection, 2)
			}

			// 7. The inline formula being edited keeps a floating live preview
			// under its line; it is painted above every block further down.
			if i == c.expandedMathBlockIdx {
				previewX, previewY, previewOK = textX, textY, true
			}

			// 8. Heading subtle divider for H1/H2.
			if vb.Kind == typeset.BlockHeading && (vb.Level == 1 || vb.Level == 2) {
				p.Line(textX, ey+m.blockH+2, exBase+c.contentAvailWidth(), ey+m.blockH+2, 1, pal.HrLine)
			}
		}

		// 10. The floating preview of the inline formula being edited.
		if previewOK {
			c.drawExpandedMathPreview(p, box, first, last, previewX, previewY)
		}

		// 11. Paint caret.
		if hasFocus && c.caretVisible && selFrom == selTo {
			if cr, ok := c.caretContentRect(); ok {
				er := c.viewport.ContentRectToElement(cr)
				p.Fill(ui.Rect{
					X: box.X + float32(er.X),
					Y: box.Y + float32(er.Y),
					W: 2,
					H: float32(er.H),
				}, pal.Caret, 1)
			}
		}
	})

	// 12. Thin scroll indicator: paint only, no shaping.
	c.drawScrollThumb(p, box)
}

// drawScrollThumb paints a slim thumb on the right edge while the content is
// taller than the viewport.
func (c *WYSIWYGCanvas) drawScrollThumb(p *ui.Painter, box ui.Rect) {
	totalH := c.heights.Total()
	if totalH <= c.viewport.Height+1 {
		return
	}
	trackH := box.H
	thumbH := max(float32(24), trackH*float32(c.viewport.Height/totalH))
	frac := 0.0
	if maxScroll := totalH - c.viewport.Height; maxScroll > 0 {
		frac = math.Min(1, math.Max(0, c.viewport.ScrollY/maxScroll))
	}
	y := box.Y + float32(frac)*(trackH-thumbH)
	x := box.X + box.W - 3 - 4
	p.FillRadii(ui.Rect{X: x, Y: y, W: 4, H: thumbH}, [4]float32{2, 2, 2, 2}, c.palette.TextMuted.Alpha(0.28))
}

func cardBadgeLabel(vb *typeset.VisualBlock) string {
	switch vb.Kind {
	case typeset.BlockCodeBlock:
		return vb.Language
	case typeset.BlockFrontmatter:
		if vb.Language != "" {
			return vb.Language
		}
		return "yaml"
	case typeset.BlockHTMLBlock:
		return "html"
	case typeset.BlockMathBlock:
		return "math"
	case typeset.BlockTableRaw:
		return "table"
	default:
		return ""
	}
}

func (c *WYSIWYGCanvas) drawListMarker(p *ui.Painter, vb *typeset.VisualBlock, textLeftX, ey float32) {
	pal := &c.palette
	fs := c.baseFontSize()
	if vb.Task != parser.NoTask {
		boxSize := float32(14)
		bx := textLeftX - 18
		by := ey + max(0, (fs*float32(c.lineHeight)-boxSize)/2)
		r := ui.Rect{X: bx, Y: by, W: boxSize, H: boxSize}
		if vb.Task == parser.Checked {
			p.Fill(r, pal.CheckboxFill, 3)
			// One polyline, not two Painter.Line calls: Line paints only a
			// horizontal or a vertical line (it keeps the longer axis and puts
			// the width on the other), so the two diagonals of a check came out
			// as two bars crossing. StrokePolyline draws the tick itself.
			p.StrokePolyline([][2]float32{
				{bx + 3.2, by + 7.2},
				{bx + 5.8, by + 10.0},
				{bx + 10.8, by + 4.2},
			}, 1.5, pal.Checkmark)
		} else {
			p.Border(r, pal.CheckboxBorder, 1.5, 3)
		}
		return
	}
	marker := "•"
	if vb.ListOrdered {
		delim := vb.ListMarker
		if delim != '.' && delim != ')' {
			delim = '.'
		}
		marker = fmt.Sprintf("%d%c", vb.ListNumber, delim)
	}
	tl := ui.ShapeText(marker, style.FontSize(fs), 0)
	p.Text(tl, textLeftX-tl.Width-6, ey, pal.TextMuted)
}

func (c *WYSIWYGCanvas) drawImageBlock(p *ui.Painter, vb *typeset.VisualBlock, x, y, w, h float32) {
	pal := &c.palette
	card := ui.Rect{X: x, Y: y, W: w, H: h}
	p.Fill(card, pal.ImageBg, 6)
	p.Border(card, pal.ImageBorder, 1, 6)

	if c.callbacks.ResolveImage != nil && vb.ImageDest != "" {
		ci, ok := c.imageCache[vb.ImageDest]
		if !ok {
			src, err := c.callbacks.ResolveImage(vb.ImageDest)
			ci = cachedImage{src: src, err: err}
			c.imageCache[vb.ImageDest] = ci
		}
		if ci.err == nil && ci.src != nil {
			inner := ui.Rect{X: x + 6, Y: y + 6, W: max(1, w-12), H: max(1, h-12)}
			p.Image(ci.src, inner, ui.ScaleDown)
			return
		}
	}

	label := vb.ImageAlt
	if label == "" {
		label = vb.ImageDest
	} else if vb.ImageDest != "" {
		label = fmt.Sprintf("%s (%s)", vb.ImageAlt, vb.ImageDest)
	}
	if label == "" {
		label = "Image"
	}
	tl := ui.ShapeText("🖼 "+label, style.FontSize(max(12, c.baseFontSize()*0.88)), max(40, w-24))
	p.Text(tl, x+12, y+(h-tl.Height)/2, pal.ImageText)
}

func (c *WYSIWYGCanvas) drawSearchHighlights(p *ui.Painter, vb *typeset.VisualBlock, proj *typeset.InlineProjection, cl *CachedLayout, textX, textY float32) {
	if len(c.searchMatches) == 0 || proj == nil {
		return
	}
	pal := &c.palette
	for idx, m := range c.searchMatches {
		if m.End <= vb.SrcStart {
			continue
		}
		if m.Start >= vb.SrcEnd {
			break
		}
		a := max(m.Start, vb.SrcStart)
		z := min(m.End, vb.SrcEnd)
		dA := proj.Map.SrcToDisp(vb.SrcStart, a)
		dZ := proj.Map.SrcToDisp(vb.SrcStart, z)
		col := pal.SearchMatchBg
		if idx == c.activeMatchIdx {
			col = pal.SearchActiveMatchBg
		}
		for _, sr := range cl.Selection(dA, dZ) {
			p.Fill(ui.Rect{X: textX + sr.X, Y: textY + sr.Y, W: max(sr.W, 4), H: sr.H}, col, 2)
		}
	}
}

// paintBlockText paints one block's search highlights, its selection, its rich
// text spans and the typeset formulas of its inline math atoms, from
// (textX, textY). Both the plain block loop and the focused source area of a
// widget card paint with it.
func (c *WYSIWYGCanvas) paintBlockText(p *ui.Painter, blockIdx int, vb *typeset.VisualBlock, proj *typeset.InlineProjection, cl *CachedLayout, textX, textY float32, selFrom, selTo int) {
	if proj == nil {
		return
	}
	pal := &c.palette
	c.drawSearchHighlights(p, vb, proj, cl, textX, textY)
	if selFrom < selTo && selTo > vb.SrcStart && selFrom < vb.SrcEnd {
		a := max(selFrom, vb.SrcStart)
		z := min(selTo, vb.SrcEnd)
		dA := proj.Map.SrcToDisp(vb.SrcStart, a)
		dZ := proj.Map.SrcToDisp(vb.SrcStart, z)
		for _, sr := range cl.Selection(dA, dZ) {
			p.Fill(ui.Rect{X: textX + sr.X, Y: textY + sr.Y, W: max(sr.W, 4), H: sr.H}, pal.Selection, 2)
		}
	}
	paintSpans, fallback := c.buildPaintSpans(blockIdx, vb, proj)
	if len(paintSpans) > 0 {
		cl.Paint(p, paintSpans, textX, textY, fallback)
	}
	c.paintInlineMath(p, blockIdx, vb, proj, cl, textX, textY)
}

// --- Unified Geometry & Coordinate Helpers (Invariant #4) ---

func (c *WYSIWYGCanvas) caretContentRect() (geometry.Rect, bool) {
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return geometry.Rect{}, false
	}
	sel := c.session.Selection()
	comp := c.session.Composition()

	// A GFM table paints a grid of cells, so the caret sits in the active
	// cell's text box: that is also what puts the macOS IME candidate window
	// right under the cell instead of under the raw source card.
	if bIdx := c.projector.BlockIndexAtSrc(sel.Head); bIdx >= 0 && bIdx < len(blocks) && blocks[bIdx].Kind == typeset.BlockTableRaw {
		if _, ok := c.parsedTable(&blocks[bIdx]); ok {
			if r, ok := c.tableCaretContentRect(bIdx); ok {
				return r, true
			}
		}
	}

	var bIdx int
	var dispRune int
	var aff ui.TextAffinity = ui.TextDownstream
	if sel.Upstream {
		aff = ui.TextUpstream
	}

	if comp.Active && c.compBlockIdx >= 0 && c.compOverlay != nil {
		bIdx = c.compBlockIdx
		compStartDisp := c.compStartDispRune(c.compOverlay)
		relRune := utf8.RuneCountInString(comp.Text[:min(comp.SelEnd, len(comp.Text))])
		dispRune = compStartDisp + relRune
	} else {
		bIdx = c.projector.BlockIndexAtSrc(sel.Head)
		if bIdx < 0 || bIdx >= len(blocks) {
			return geometry.Rect{}, false
		}
		vb := &blocks[bIdx]
		if !vb.IsTextEditable && vb.Kind == typeset.BlockThematicBreak {
			topY := c.heights.PrefixSum(bIdx)
			return geometry.Rect{X: float64(c.meta[bIdx].indentX), Y: topY, W: 2, H: float64(c.meta[bIdx].blockH)}, true
		}
		proj := c.effectiveInline(bIdx)
		if proj == nil {
			topY := c.heights.PrefixSum(bIdx)
			return geometry.Rect{X: float64(c.meta[bIdx].indentX), Y: topY, W: 2, H: float64(c.baseFontSize() * float32(c.lineHeight))}, true
		}
		dispRune = proj.Map.SrcToDisp(vb.SrcStart, sel.Head)
	}

	m := &c.meta[bIdx]
	cl := c.layoutForBlock(bIdx)
	cx, cy, ch := cl.CaretAt(ui.TextCaretPosition{Index: dispRune, Affinity: aff})
	if ch <= 0 {
		ch = c.baseFontSize() * float32(c.lineHeight)
	}
	topY := c.heights.PrefixSum(bIdx)
	return geometry.Rect{
		X: float64(m.indentX + m.padX + cx),
		Y: topY + float64(m.padY+cy),
		W: 2,
		H: float64(ch),
	}, true
}

func (c *WYSIWYGCanvas) compStartDispRune(overlay *typeset.InlineProjection) int {
	if overlay == nil {
		return 0
	}
	for _, pc := range overlay.Map.Pieces {
		if pc.Kind == typeset.PieceComposed {
			return pc.DispStart
		}
	}
	return overlay.Map.DispRunes
}

func (c *WYSIWYGCanvas) srcToDispUTF16(srcOff int) int {
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return 0
	}
	srcOff = max(0, min(srcOff, c.session.Len()))
	bIdx := c.projector.BlockIndexAtSrc(srcOff)
	if bIdx < 0 {
		return 0
	}
	vb := &blocks[bIdx]
	proj := c.effectiveInline(bIdx)
	if proj == nil {
		return c.utf16Idx.LocalToGlobal(bIdx, 0)
	}
	dispRune := proj.Map.SrcToDisp(vb.SrcStart, srcOff)
	localU16 := typeset.DispRuneToUTF16(proj.DisplayText, dispRune)
	return c.utf16Idx.LocalToGlobal(bIdx, localU16)
}

func (c *WYSIWYGCanvas) dispUTF16ToSrc(globalU16 int, bias doc.TypingBias) int {
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return 0
	}
	bIdx, localU16 := c.utf16Idx.GlobalToLocal(globalU16)
	if bIdx < 0 || bIdx >= len(blocks) {
		return 0
	}
	vb := &blocks[bIdx]
	proj := c.effectiveInline(bIdx)
	if proj == nil {
		return vb.SrcStart
	}
	dispRune := typeset.UTF16ToDispRune(proj.DisplayText, localU16)
	return proj.Map.DispToSrc(vb.SrcStart, dispRune, typeset.Bias(bias))
}

func (c *WYSIWYGCanvas) hitTestContent(pt geometry.Point) (blockIdx, dispRune int, aff ui.TextAffinity, srcOff int) {
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return 0, 0, ui.TextDownstream, 0
	}
	bIdx, blockTop := c.heights.FindByOffset(pt.Y)
	if bIdx < 0 {
		bIdx = 0
		blockTop = 0
	}
	vb := &blocks[bIdx]
	m := &c.meta[bIdx]
	if !vb.IsTextEditable {
		return bIdx, 0, ui.TextDownstream, vb.SrcStart
	}
	proj := c.effectiveInline(bIdx)
	cl := c.layoutForBlock(bIdx)

	// A parsed GFM table paints a grid of cells: a click maps into the cell it
	// lands in, not into the raw source lines behind the grid.
	if vb.Kind == typeset.BlockTableRaw {
		if tbl, ok := c.parsedTable(vb); ok {
			if src, ok := c.tableHitTest(bIdx, vb, tbl, float32(pt.X)-m.indentX, float32(pt.Y-blockTop)); ok {
				dispRune = 0
				if proj != nil {
					dispRune = proj.Map.SrcToDisp(vb.SrcStart, src)
				}
				return bIdx, dispRune, ui.TextDownstream, src
			}
		}
	}

	// An unopened math or Mermaid card is a picture: clicking it focuses the
	// canvas and puts the caret at the start of its source, which opens the
	// editable state at once.
	if proj != nil && !c.blockFocused(bIdx) && (vb.Kind == typeset.BlockMathBlock || isMermaidBlock(vb)) {
		return bIdx, 0, ui.TextDownstream, proj.Map.DispToSrc(vb.SrcStart, 0, typeset.BiasDefault)
	}

	lx := max(float32(0), float32(pt.X)-m.indentX-m.padX)
	ly := max(float32(0), float32(pt.Y-blockTop)-m.padY)
	pos := cl.PositionAt(lx, ly)
	if pt.Y > blockTop+float64(m.blockH) && bIdx == len(blocks)-1 && proj != nil {
		// A click below the last block belongs to the last line's end: without
		// this the caret stayed inside the block's final rendered line.
		return bIdx, proj.Map.DispRunes, ui.TextDownstream, vb.SrcEnd
	}
	if proj != nil {
		pos.Index = max(0, min(pos.Index, proj.Map.DispRunes))
		srcOff = proj.Map.DispToSrc(vb.SrcStart, pos.Index, typeset.BiasDefault)
	} else {
		pos.Index = 0
		srcOff = vb.SrcStart
	}
	return bIdx, pos.Index, pos.Affinity, srcOff
}

// --- ui.TextInputClient (Display UTF-16 Contract) ---

// TextForRange implements ui.TextInputClient in Display UTF-16 coordinates.
func (c *WYSIWYGCanvas) TextForRange(r ui.TextInputRange) (string, ui.TextInputRange) {
	total := c.utf16Idx.TotalUTF16()
	if total == 0 || c.utf16Idx.Len() == 0 {
		return "", ui.TextInputRange{}
	}
	lo := max(0, min(min(r.Start, r.End), total))
	hi := max(lo, min(max(r.Start, r.End), total))

	bStart, u16Start := c.utf16Idx.GlobalToLocal(lo)
	bEnd, u16End := c.utf16Idx.GlobalToLocal(hi)
	if bStart < 0 || bEnd < 0 {
		return "", ui.TextInputRange{}
	}

	var sb strings.Builder
	actualLo := c.utf16Idx.LocalToGlobal(bStart, snapUTF16Down(c.blockDisplayText(bStart), u16Start))
	actualHi := c.utf16Idx.LocalToGlobal(bEnd, snapUTF16Down(c.blockDisplayText(bEnd), u16End))

	for bi := bStart; bi <= bEnd; bi++ {
		if bi > bStart {
			sb.WriteByte('\n')
		}
		txt := c.blockDisplayText(bi)
		fromU16 := 0
		toU16 := ui.UTF16Len(txt)
		if bi == bStart {
			fromU16 = u16Start
		}
		if bi == bEnd {
			toU16 = u16End
		}
		a := ui.UTF16ByteOffset(txt, fromU16)
		z := ui.UTF16ByteOffset(txt, toU16)
		if a <= z && z <= len(txt) {
			sb.WriteString(txt[a:z])
		}
	}
	return sb.String(), ui.TextInputRange{Start: actualLo, End: actualHi}
}

func (c *WYSIWYGCanvas) blockDisplayText(bIdx int) string {
	proj := c.effectiveInline(bIdx)
	if proj == nil {
		return ""
	}
	return proj.DisplayText
}

func snapUTF16Down(s string, u16 int) int {
	bOff := ui.UTF16ByteOffset(s, u16)
	return ui.UTF16Len(s[:bOff])
}

// Selection implements ui.TextInputClient in Display UTF-16 coordinates.
func (c *WYSIWYGCanvas) Selection() ui.TextInputSelection {
	comp := c.session.Composition()
	if comp.Active && c.compBlockIdx >= 0 && c.compOverlay != nil {
		startDisp := c.compStartDispRune(c.compOverlay)
		base := c.utf16Idx.LocalToGlobal(c.compBlockIdx, typeset.DispRuneToUTF16(c.compOverlay.DisplayText, startDisp))
		s := base + ui.UTF16Len(comp.Text[:min(comp.SelStart, len(comp.Text))])
		e := base + ui.UTF16Len(comp.Text[:min(comp.SelEnd, len(comp.Text))])
		return ui.TextInputSelection{
			Range:    ui.TextInputRange{Start: min(s, e), End: max(s, e)},
			Reversed: e < s,
		}
	}
	sel := c.session.Selection()
	a := c.srcToDispUTF16(sel.Anchor)
	h := c.srcToDispUTF16(sel.Head)
	return ui.TextInputSelection{
		Range:    ui.TextInputRange{Start: min(a, h), End: max(a, h)},
		Reversed: h < a,
	}
}

// MarkedRange implements ui.TextInputClient in Display UTF-16 coordinates.
func (c *WYSIWYGCanvas) MarkedRange() (ui.TextInputRange, bool) {
	comp := c.session.Composition()
	if !comp.Active || c.compBlockIdx < 0 || c.compOverlay == nil {
		return ui.TextInputRange{}, false
	}
	startDisp := c.compStartDispRune(c.compOverlay)
	base := c.utf16Idx.LocalToGlobal(c.compBlockIdx, typeset.DispRuneToUTF16(c.compOverlay.DisplayText, startDisp))
	return ui.TextInputRange{
		Start: base,
		End:   base + ui.UTF16Len(comp.Text),
	}, true
}

func (c *WYSIWYGCanvas) resolveRangeForIME(r *ui.TextInputRange) (from, to int) {
	comp := c.session.Composition()
	if r != nil {
		lo := min(r.Start, r.End)
		hi := max(r.Start, r.End)
		if mr, ok := c.MarkedRange(); ok && lo >= mr.Start && hi <= mr.End {
			return comp.ReplaceFrom, comp.ReplaceTo
		}
		bias := c.session.Selection().Bias
		from = c.dispUTF16ToSrc(lo, bias)
		to = c.dispUTF16ToSrc(hi, bias)
		if to < from {
			from, to = to, from
		}
		return from, to
	}
	if comp.Active {
		return comp.ReplaceFrom, comp.ReplaceTo
	}
	return c.session.Selection().Ordered()
}

// SetMarkedText updates the temporary IME composition overlay without mutating
// Buffer, undo history, or Dirty().
func (c *WYSIWYGCanvas) SetMarkedText(r *ui.TextInputRange, s string, selected ui.TextInputRange) {
	from, to := c.resolveRangeForIME(r)
	selStart := ui.UTF16ByteOffset(s, selected.Start)
	selEnd := ui.UTF16ByteOffset(s, selected.End)
	if selEnd < selStart {
		selStart, selEnd = selEnd, selStart
	}
	_ = c.session.SetMarkedText(from, to, s, selStart, selEnd)
	c.refreshInlineState()
	c.ensureVisibleMeasured()
	c.RevealCaret()
	c.notifyUIOnly()
}

// UnmarkText commits active preedit text as OriginIMECommit on blur/end.
func (c *WYSIWYGCanvas) UnmarkText() {
	tx, ok, err := c.session.UnmarkText()
	if err != nil {
		c.session.CancelComposition()
		c.refreshInlineState()
		c.notifyUIOnly()
		return
	}
	if ok && len(tx.Edits) > 0 {
		syncProjectionWithEdits(c.synDoc, c.projector, tx.Edits)
		if c.cmd.onMutate != nil {
			c.cmd.onMutate(tx)
		}
		return
	}
	c.refreshInlineState()
	c.notifyUIOnly()
}

// ReplaceText commits IME text (or deletes on empty string) as an isolated transaction.
func (c *WYSIWYGCanvas) ReplaceText(r *ui.TextInputRange, s string) {
	c.goalX.Clear()
	comp := c.session.Composition()
	if r == nil && comp.Active {
		tx, ok, err := c.session.CommitComposition(s)
		if err == nil && ok && len(tx.Edits) > 0 {
			syncProjectionWithEdits(c.synDoc, c.projector, tx.Edits)
			if c.cmd.onMutate != nil {
				c.cmd.onMutate(tx)
			}
			return
		}
		c.refreshInlineState()
		c.notifyUIOnly()
		return
	}

	from, to := c.resolveRangeForIME(r)
	c.session.CancelComposition()
	norm := doc.NormalizeLineEndings(s)
	// A bare pipe committed inside a table cell is escaped, exactly as
	// InsertText does, so typing one never splits the row.
	norm = c.cmd.escapeTablePipeAt(norm, from)
	origin := doc.OriginIMECommit
	if norm == "" && from < to {
		origin = doc.OriginDelete
	}
	caret := from + len(norm)
	afterSel := doc.Selection{
		Anchor: caret,
		Head:   caret,
		Bias:   c.session.Selection().Bias,
	}
	if norm == " " {
		// A typed space goes after the hidden syntax it follows, as InsertText does.
		afterSel.Bias = doc.BiasDefault
	}
	if !c.cmd.applyEdits([]doc.ByteEdit{{Start: from, End: to, Text: norm}}, afterSel, origin) {
		c.refreshInlineState()
		c.notifyUIOnly()
	}
}

// BoundsForRange implements ui.TextInputClient using ContentRectToElement.
func (c *WYSIWYGCanvas) BoundsForRange(r ui.TextInputRange) (ui.Rect, ui.TextInputRange, bool) {
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return ui.Rect{}, ui.TextInputRange{}, false
	}
	total := c.utf16Idx.TotalUTF16()
	lo := max(0, min(min(r.Start, r.End), total))
	hi := max(lo, min(max(r.Start, r.End), total))

	bIdx, u16Start := c.utf16Idx.GlobalToLocal(lo)
	if bIdx < 0 || bIdx >= len(blocks) {
		return ui.Rect{}, ui.TextInputRange{}, false
	}
	vb := &blocks[bIdx]
	m := &c.meta[bIdx]
	proj := c.effectiveInline(bIdx)
	topY := c.heights.PrefixSum(bIdx)

	if !vb.IsTextEditable || proj == nil {
		cr := geometry.Rect{
			X: float64(m.indentX),
			Y: topY,
			W: 2,
			H: float64(max(m.blockH, c.baseFontSize()*float32(c.lineHeight))),
		}
		er := c.viewport.ContentRectToElement(cr)
		return ui.Rect{X: float32(er.X), Y: float32(er.Y), W: float32(er.W), H: float32(er.H)}, ui.TextInputRange{Start: lo, End: hi}, true
	}

	if vb.Kind == typeset.BlockTableRaw {
		if _, ok := c.parsedTable(vb); ok {
			bias := c.session.Selection().Bias
			fromSrc := c.dispUTF16ToSrc(lo, bias)
			toSrc := c.dispUTF16ToSrc(hi, bias)
			if cr, ok := c.tableCellContentRect(bIdx, fromSrc, toSrc); ok {
				er := c.viewport.ContentRectToElement(cr)
				return ui.Rect{
					X: float32(er.X),
					Y: float32(er.Y),
					W: float32(er.W),
					H: float32(er.H),
				}, ui.TextInputRange{Start: lo, End: hi}, true
			}
		}
	}

	cl := c.layoutForBlock(bIdx)
	runeStart := typeset.UTF16ToDispRune(proj.DisplayText, u16Start)
	cx, cy, ch := cl.CaretAt(ui.TextCaretPosition{Index: runeStart, Affinity: ui.TextDownstream})
	cw := float32(1)
	if hi > lo {
		bEnd, u16End := c.utf16Idx.GlobalToLocal(hi)
		if bEnd == bIdx {
			runeEnd := typeset.UTF16ToDispRune(proj.DisplayText, u16End)
			if rects := cl.Selection(runeStart, runeEnd); len(rects) > 0 {
				cx, cy, cw, ch = rects[0].X, rects[0].Y, rects[0].W, rects[0].H
			}
		}
	}
	if ch <= 0 {
		ch = c.baseFontSize() * float32(c.lineHeight)
	}
	cr := geometry.Rect{
		X: float64(m.indentX + m.padX + cx),
		Y: topY + float64(m.padY+cy),
		W: float64(max(cw, 1)),
		H: float64(ch),
	}
	er := c.viewport.ContentRectToElement(cr)
	return ui.Rect{
		X: float32(er.X),
		Y: float32(er.Y),
		W: float32(er.W),
		H: float32(er.H),
	}, ui.TextInputRange{Start: lo, End: hi}, true
}

// IndexForPoint implements ui.TextInputClient using ElementToContent.
func (c *WYSIWYGCanvas) IndexForPoint(pt ui.Point) (int, bool) {
	if len(c.projector.Blocks()) == 0 {
		return 0, false
	}
	cp := c.viewport.ElementToContent(geometry.Point{X: float64(pt.X), Y: float64(pt.Y)})
	bIdx, dispRune, _, _ := c.hitTestContent(cp)
	proj := c.effectiveInline(bIdx)
	localU16 := 0
	if proj != nil {
		localU16 = typeset.DispRuneToUTF16(proj.DisplayText, dispRune)
	}
	return c.utf16Idx.LocalToGlobal(bIdx, localU16), true
}

// PointerCursor returns the appropriate mouse cursor shape at element-local (x, y).
func (c *WYSIWYGCanvas) PointerCursor(x, y float32) style.CursorShape {
	cp := c.viewport.ElementToContent(geometry.Point{X: float64(x), Y: float64(y)})
	if _, ok := c.taskBoxAtContent(cp); ok {
		return style.CursorDefault
	}
	if dest := c.linkAtContent(cp); dest != "" {
		return style.CursorPointer
	}
	bIdx, blockTop := c.heights.FindByOffset(cp.Y)
	blocks := c.projector.Blocks()
	if bIdx >= 0 && bIdx < len(blocks) {
		vb := &blocks[bIdx]
		if !vb.IsTextEditable {
			return style.CursorDefault
		}
		// An unopened widget card is a picture, and the toolbar of a focused
		// table is a row of buttons: neither takes a text cursor.
		if !c.blockFocused(bIdx) && (vb.Kind == typeset.BlockMathBlock || isMermaidBlock(vb)) {
			return style.CursorDefault
		}
		if vb.Kind == typeset.BlockTableRaw && c.blockFocused(bIdx) {
			m := &c.meta[bIdx]
			if _, ok := c.tableToolbarActionAt(bIdx, float32(cp.X)-m.indentX, float32(cp.Y-blockTop)); ok {
				return style.CursorDefault
			}
		}
	}
	return style.CursorText
}

// Command handles Edit menu commands when the WYSIWYG canvas has focus.
func (c *WYSIWYGCanvas) Command(name string, run bool) bool {
	switch name {
	case "copy":
		if !run {
			return true
		}
		return c.copySelection()
	case "cut":
		if !run {
			return true
		}
		return c.cutSelection()
	case "paste", "pasteAndMatchStyle":
		if !run {
			return true
		}
		return c.pasteFromClipboard()
	case "selectAll":
		if !run {
			return true
		}
		c.selectAll()
		return true
	case "undo":
		if !run {
			return c.session.CanUndo()
		}
		if c.onUndo != nil {
			return c.onUndo()
		}
		return false
	case "redo":
		if !run {
			return c.session.CanRedo()
		}
		if c.onRedo != nil {
			return c.onRedo()
		}
		return false
	case "delete":
		if !run {
			return !c.session.Selection().IsCollapsed()
		}
		return c.cmd.HandleBackspace()
	default:
		return false
	}
}

// --- Keyboard Navigation & Shortcuts ---

func (c *WYSIWYGCanvas) onKey(ev ui.KeyEvent) bool {
	mods := ev.Mods
	shift := mods&ui.Shift != 0
	m := mods &^ ui.Shift

	// Cmd+Option+T inserts a fresh 3x3 GFM table at the caret and drops the
	// caret into its first header cell.
	if m == ui.Cmd|ui.Alt && ev.Key == ui.KeyT {
		c.goalX.Clear()
		return c.cmd.InsertTable(3, 3)
	}

	// Cmd shortcuts
	if m == ui.Cmd {
		switch ev.Key {
		case ui.KeyZ:
			c.goalX.Clear()
			if shift {
				if c.onRedo != nil {
					return c.onRedo()
				}
			} else {
				if c.onUndo != nil {
					return c.onUndo()
				}
			}
			return true
		case ui.KeyA:
			c.selectAll()
			return true
		case ui.KeyC:
			return c.copySelection()
		case ui.KeyX:
			if shift {
				return c.cmd.ToggleStrike()
			}
			return c.cutSelection()
		case ui.KeyV:
			return c.pasteFromClipboard()
		case ui.KeyB:
			return c.cmd.ToggleBold()
		case ui.KeyI:
			return c.cmd.ToggleItalic()
		case ui.KeyE:
			return c.cmd.ToggleInlineCode()
		case ui.KeyK:
			return c.cmd.InsertLink("")
		case ui.KeyH:
			if shift {
				return c.cmd.ToggleHighlight()
			}
		case ui.KeySlash:
			if c.onToggleSourceMode != nil {
				c.onToggleSourceMode()
				return true
			}
		case ui.Key0:
			return c.cmd.SetHeading(0)
		case ui.Key1:
			return c.cmd.SetHeading(1)
		case ui.Key2:
			return c.cmd.SetHeading(2)
		case ui.Key3:
			return c.cmd.SetHeading(3)
		case ui.Key4:
			return c.cmd.SetHeading(4)
		case ui.Key5:
			return c.cmd.SetHeading(5)
		case ui.Key6:
			return c.cmd.SetHeading(6)
		case ui.KeyLeft:
			c.goalX.Clear()
			c.moveLineEdge(true, shift)
			return true
		case ui.KeyRight:
			c.goalX.Clear()
			c.moveLineEdge(false, shift)
			return true
		case ui.KeyUp:
			c.goalX.Clear()
			c.moveToOffset(0, false, doc.BiasDefault, shift)
			return true
		case ui.KeyDown:
			c.goalX.Clear()
			c.moveToOffset(c.session.Len(), false, doc.BiasDefault, shift)
			return true
		}
	}

	// Cocoa Ctrl bindings: the emacs-style keys macOS text views support.
	if m == ui.Ctrl {
		switch ev.Key {
		case ui.KeyA:
			c.goalX.Clear()
			c.moveLineEdge(true, shift)
			return true
		case ui.KeyE:
			c.goalX.Clear()
			c.moveLineEdge(false, shift)
			return true
		case ui.KeyB:
			c.goalX.Clear()
			c.moveHorizontal(-1, shift)
			return true
		case ui.KeyF:
			c.goalX.Clear()
			c.moveHorizontal(1, shift)
			return true
		case ui.KeyP:
			c.moveVertical(-1, shift)
			return true
		case ui.KeyN:
			c.moveVertical(1, shift)
			return true
		case ui.KeyH:
			c.goalX.Clear()
			return c.cmd.HandleBackspace()
		case ui.KeyD:
			c.goalX.Clear()
			return c.cmd.HandleDelete()
		case ui.KeyK:
			c.goalX.Clear()
			return c.killToLineEnd()
		}
	}

	// Non-Cmd editing and navigation keys
	switch ev.Key {
	case ui.KeyEnter:
		c.goalX.Clear()
		if c.session.Composition().Active {
			c.UnmarkText()
		}
		if shift {
			return c.cmd.HandleShiftEnter()
		}
		return c.cmd.HandleEnter()
	case ui.KeyBackspace:
		c.goalX.Clear()
		if c.session.Composition().Active {
			c.session.CancelComposition()
			c.refreshInlineState()
			c.notifyUIOnly()
			return true
		}
		switch m {
		case ui.Alt:
			return c.deleteWord(-1)
		case ui.Cmd:
			return c.deleteToLineEdge(true)
		}
		return c.cmd.HandleBackspace()
	case ui.KeyDelete:
		c.goalX.Clear()
		switch m {
		case ui.Alt:
			return c.deleteWord(1)
		case ui.Cmd:
			return c.deleteToLineEdge(false)
		}
		return c.cmd.HandleDelete()
	case ui.KeyTab:
		c.goalX.Clear()
		return c.cmd.HandleTab(shift)
	case ui.KeyLeft:
		c.goalX.Clear()
		if m == ui.Alt {
			c.moveWord(-1, shift)
		} else {
			c.moveHorizontal(-1, shift)
		}
		return true
	case ui.KeyRight:
		c.goalX.Clear()
		if m == ui.Alt {
			c.moveWord(1, shift)
		} else {
			c.moveHorizontal(1, shift)
		}
		return true
	case ui.KeyHome:
		c.goalX.Clear()
		c.moveLineEdge(true, shift)
		return true
	case ui.KeyEnd:
		c.goalX.Clear()
		c.moveLineEdge(false, shift)
		return true
	case ui.KeyUp:
		c.moveVertical(-1, shift)
		return true
	case ui.KeyDown:
		c.moveVertical(1, shift)
		return true
	case ui.KeyPageUp:
		c.SetScrollY(c.viewport.ScrollY - max(40, c.viewport.Height*0.85))
		return true
	case ui.KeyPageDown:
		c.SetScrollY(c.viewport.ScrollY + max(40, c.viewport.Height*0.85))
		return true
	}

	return false
}

func (c *WYSIWYGCanvas) moveToOffset(off int, upstream bool, bias doc.TypingBias, extend bool) {
	sel := c.session.Selection()
	anchor := off
	if extend {
		anchor = sel.Anchor
	}
	c.session.SetSelection(doc.Selection{
		Anchor:   anchor,
		Head:     off,
		Upstream: upstream,
		Bias:     bias,
	})
	c.RevealCaret()
	c.notifyUIOnly()
}

func (c *WYSIWYGCanvas) selectAll() {
	c.goalX.Clear()
	c.session.SetSelection(doc.Selection{Anchor: 0, Head: c.session.Len()})
	c.notifyUIOnly()
}

func (c *WYSIWYGCanvas) moveHorizontal(dir int, extend bool) {
	sel := c.session.Selection()
	if !extend && !sel.IsCollapsed() {
		if dir < 0 {
			c.moveToOffset(sel.Min(), false, doc.BiasDefault, false)
		} else {
			c.moveToOffset(sel.Max(), false, doc.BiasDefault, false)
		}
		return
	}

	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return
	}
	bIdx := c.projector.BlockIndexAtSrc(sel.Head)
	if bIdx < 0 {
		bIdx = 0
	}
	vb := &blocks[bIdx]
	proj := c.effectiveInline(bIdx)
	if !vb.IsTextEditable || proj == nil {
		nextIdx := c.findAdjacentEditableBlock(bIdx, dir)
		if nextIdx >= 0 {
			target := &blocks[nextIdx]
			off := target.SrcStart
			if dir < 0 {
				off = target.SrcEnd
			}
			c.moveToOffset(off, false, doc.BiasDefault, extend)
		}
		return
	}

	cl := c.layoutForBlock(bIdx)
	curDisp := proj.Map.SrcToDisp(vb.SrcStart, sel.Head)
	if !extend && dir > 0 {
		// A hidden closing marker ("**bold|**") has no display unit to step
		// over: MoveCaret returns the same position and Right jumped a block.
		// Card blocks (code fences, tables) end in a fence, not in a marker, and
		// stepping into it would only look like a dead key.
		if curDisp == proj.Map.DispRunes && sel.Head < vb.SrcEnd && !isCardBlock(vb.Kind) {
			c.moveToOffset(vb.SrcEnd, false, doc.BiasDefault, false)
			return
		}
		if curDisp < proj.Map.DispRunes {
			if after := proj.Map.DispToSrc(vb.SrcStart, curDisp, typeset.BiasDefault); after > sel.Head {
				c.moveToOffset(after, false, doc.BiasDefault, false)
				return
			}
		}
	}
	aff := ui.TextDownstream
	if sel.Upstream {
		aff = ui.TextUpstream
	}
	pos := ui.TextCaretPosition{Index: curDisp, Affinity: aff}
	nextPos := cl.MoveCaret(pos, dir)
	if nextPos != pos {
		off := proj.Map.DispToSrc(vb.SrcStart, nextPos.Index, typeset.BiasDefault)
		c.moveToOffset(off, nextPos.Affinity == ui.TextUpstream, doc.BiasDefault, extend)
		return
	}

	// Cross block boundary, skipping non-editable ThematicBreak.
	nextIdx := c.findAdjacentEditableBlock(bIdx, dir)
	if nextIdx < 0 {
		return
	}
	nb := &blocks[nextIdx]
	nProj := c.effectiveInline(nextIdx)
	if nProj == nil {
		c.moveToOffset(nb.SrcStart, false, doc.BiasDefault, extend)
		return
	}
	targetDisp := 0
	if dir < 0 {
		targetDisp = nProj.Map.DispRunes
	}
	off := nProj.Map.DispToSrc(nb.SrcStart, targetDisp, typeset.BiasDefault)
	c.moveToOffset(off, false, doc.BiasDefault, extend)
}

func (c *WYSIWYGCanvas) moveWord(dir int, extend bool) {
	sel := c.session.Selection()
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return
	}
	bIdx := c.projector.BlockIndexAtSrc(sel.Head)
	if bIdx < 0 {
		bIdx = 0
	}
	vb := &blocks[bIdx]
	proj := c.effectiveInline(bIdx)
	if !vb.IsTextEditable || proj == nil {
		c.moveHorizontal(dir, extend)
		return
	}
	curDisp := proj.Map.SrcToDisp(vb.SrcStart, sel.Head)
	var nextDisp int
	if dir < 0 {
		if curDisp == 0 {
			prevIdx := c.findAdjacentEditableBlock(bIdx, -1)
			if prevIdx < 0 {
				return
			}
			pb := &blocks[prevIdx]
			pProj := c.effectiveInline(prevIdx)
			endDisp := 0
			if pProj != nil {
				endDisp = pProj.Map.DispRunes
			}
			c.moveToOffset(pProj.Map.DispToSrc(pb.SrcStart, endDisp, typeset.BiasDefault), false, doc.BiasDefault, extend)
			return
		}
		nextDisp = syntax.PrevWordRune(proj.DisplayText, curDisp)
	} else {
		if curDisp >= proj.Map.DispRunes {
			nextIdx := c.findAdjacentEditableBlock(bIdx, 1)
			if nextIdx < 0 {
				return
			}
			nb := &blocks[nextIdx]
			nProj := c.effectiveInline(nextIdx)
			c.moveToOffset(nProj.Map.DispToSrc(nb.SrcStart, 0, typeset.BiasDefault), false, doc.BiasDefault, extend)
			return
		}
		nextDisp = syntax.NextWordRune(proj.DisplayText, curDisp)
	}
	off := proj.Map.DispToSrc(vb.SrcStart, nextDisp, typeset.BiasDefault)
	c.moveToOffset(off, false, doc.BiasDefault, extend)
}

// caretLineContext returns the text-editable block the caret sits in together
// with its display offset and the display edges of the visual line it is on.
func (c *WYSIWYGCanvas) caretLineContext() (vb *typeset.VisualBlock, proj *typeset.InlineProjection, curDisp, lineStart, lineEnd int, ok bool) {
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return nil, nil, 0, 0, 0, false
	}
	sel := c.session.Selection()
	bIdx := c.projector.BlockIndexAtSrc(sel.Head)
	if bIdx < 0 || bIdx >= len(blocks) {
		return nil, nil, 0, 0, 0, false
	}
	vb = &blocks[bIdx]
	proj = c.effectiveInline(bIdx)
	if !vb.IsTextEditable || proj == nil {
		return nil, nil, 0, 0, 0, false
	}
	cl := c.layoutForBlock(bIdx)
	curDisp = proj.Map.SrcToDisp(vb.SrcStart, sel.Head)
	aff := ui.TextDownstream
	if sel.Upstream {
		aff = ui.TextUpstream
	}
	lineIdx := cl.CaretLine(ui.TextCaretPosition{Index: curDisp, Affinity: aff})
	lineStart, lineEnd = cl.LineEdges(lineIdx)
	return vb, proj, curDisp, lineStart, lineEnd, true
}

// deleteWord deletes the word before (dir < 0) or after (dir > 0) the caret,
// falling back to the plain single-unit delete at a block boundary.
func (c *WYSIWYGCanvas) deleteWord(dir int) bool {
	sel := c.session.Selection()
	if !sel.IsCollapsed() {
		if dir < 0 {
			return c.cmd.HandleBackspace()
		}
		return c.cmd.HandleDelete()
	}
	vb, proj, curDisp, _, _, ok := c.caretLineContext()
	if !ok {
		if dir < 0 {
			return c.cmd.HandleBackspace()
		}
		return c.cmd.HandleDelete()
	}
	src := c.session.Text()
	caret := sel.Head
	if dir < 0 {
		if curDisp == 0 {
			return c.cmd.HandleBackspace()
		}
		prev := syntax.PrevWordRune(proj.DisplayText, curDisp)
		delStart := proj.Map.DispToSrc(vb.SrcStart, prev, typeset.BiasDefault)
		if delStart >= caret {
			return c.cmd.HandleBackspace()
		}
		return c.cmd.deleteWithEmptyMarkerCleanup(src, delStart, caret)
	}
	if curDisp >= proj.Map.DispRunes {
		return c.cmd.HandleDelete()
	}
	next := syntax.NextWordRune(proj.DisplayText, curDisp)
	delEnd := proj.Map.DispToSrc(vb.SrcStart, next, typeset.BiasDefault)
	if delEnd <= caret {
		return c.cmd.HandleDelete()
	}
	return c.cmd.deleteWithEmptyMarkerCleanup(src, caret, delEnd)
}

// deleteToLineEdge deletes from the caret to the start (toStart) or the end of
// the visual line it sits on, and falls back to Backspace/Delete at the edge.
func (c *WYSIWYGCanvas) deleteToLineEdge(toStart bool) bool {
	vb, proj, curDisp, lineStart, lineEnd, ok := c.caretLineContext()
	if !ok {
		if toStart {
			return c.cmd.HandleBackspace()
		}
		return c.cmd.HandleDelete()
	}
	src := c.session.Text()
	caret := c.session.Selection().Head
	if toStart {
		if curDisp <= lineStart {
			return c.cmd.HandleBackspace()
		}
		delStart := proj.Map.DispToSrc(vb.SrcStart, lineStart, typeset.BiasDefault)
		if delStart >= caret {
			return c.cmd.HandleBackspace()
		}
		return c.cmd.deleteWithEmptyMarkerCleanup(src, delStart, caret)
	}
	if curDisp >= lineEnd {
		return c.cmd.HandleDelete()
	}
	delEnd := proj.Map.DispToSrc(vb.SrcStart, lineEnd, typeset.BiasInside)
	if delEnd <= caret {
		return c.cmd.HandleDelete()
	}
	return c.cmd.deleteWithEmptyMarkerCleanup(src, caret, delEnd)
}

// killToLineEnd is Ctrl+K: delete to the visual line's end, or the line break
// itself when the caret already sits at the end.
func (c *WYSIWYGCanvas) killToLineEnd() bool {
	_, _, curDisp, _, lineEnd, ok := c.caretLineContext()
	if !ok || curDisp >= lineEnd {
		return c.cmd.HandleDelete()
	}
	return c.deleteToLineEdge(false)
}

func (c *WYSIWYGCanvas) moveLineEdge(toStart, extend bool) {
	sel := c.session.Selection()
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return
	}
	bIdx := c.projector.BlockIndexAtSrc(sel.Head)
	if bIdx < 0 {
		bIdx = 0
	}
	vb := &blocks[bIdx]
	proj := c.effectiveInline(bIdx)
	if !vb.IsTextEditable || proj == nil {
		return
	}
	cl := c.layoutForBlock(bIdx)
	curDisp := proj.Map.SrcToDisp(vb.SrcStart, sel.Head)
	aff := ui.TextDownstream
	if sel.Upstream {
		aff = ui.TextUpstream
	}
	lineIdx := cl.CaretLine(ui.TextCaretPosition{Index: curDisp, Affinity: aff})
	ls, le := cl.LineEdges(lineIdx)
	if toStart {
		off := proj.Map.DispToSrc(vb.SrcStart, ls, typeset.BiasDefault)
		c.moveToOffset(off, false, doc.BiasDefault, extend)
	} else {
		off := proj.Map.DispToSrc(vb.SrcStart, le, typeset.BiasDefault)
		c.moveToOffset(off, le < proj.Map.DispRunes, doc.BiasDefault, extend)
	}
}

func (c *WYSIWYGCanvas) moveVertical(dir int, extend bool) {
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return
	}
	sel := c.session.Selection()
	if !extend && !sel.IsCollapsed() {
		edge := sel.Max()
		if dir < 0 {
			edge = sel.Min()
		}
		c.session.SetSelection(doc.Selection{Anchor: edge, Head: edge})
		sel = c.session.Selection()
		c.goalX.Clear()
	}

	// Inside a parsed table, Up and Down walk the same column; above the header
	// row or below the last row they fall through and leave the table.
	if !extend && c.moveTableVertical(sel.Head, dir) {
		return
	}

	bIdx := c.projector.BlockIndexAtSrc(sel.Head)
	if bIdx < 0 {
		bIdx = 0
	}
	vb := &blocks[bIdx]
	m := &c.meta[bIdx]
	proj := c.effectiveInline(bIdx)

	var curX float64
	if vb.IsTextEditable && proj != nil {
		cl := c.layoutForBlock(bIdx)
		curDisp := proj.Map.SrcToDisp(vb.SrcStart, sel.Head)
		aff := ui.TextDownstream
		if sel.Upstream {
			aff = ui.TextUpstream
		}
		pos := ui.TextCaretPosition{Index: curDisp, Affinity: aff}
		cx, _, _ := cl.CaretAt(pos)
		curX = float64(m.indentX + m.padX + cx)
		targetX := c.goalX.Ensure(curX)

		lineIdx := cl.CaretLine(pos)
		nextLine := lineIdx + dir
		if nextLine >= 0 && nextLine < cl.LineCount() {
			ly, lh := cl.LineBounds(nextLine)
			hit := cl.PositionAt(float32(targetX)-m.indentX-m.padX, ly+lh/2)
			off := proj.Map.DispToSrc(vb.SrcStart, hit.Index, typeset.BiasDefault)
			c.moveToOffset(off, hit.Affinity == ui.TextUpstream, doc.BiasDefault, extend)
			return
		}
	} else {
		curX = float64(m.indentX + m.padX)
		c.goalX.Ensure(curX)
	}

	targetX := c.goalX.Get(curX)
	nextIdx := c.findAdjacentEditableBlock(bIdx, dir)
	if nextIdx < 0 {
		// At top or bottom boundary of document: clamp to start or end.
		if dir < 0 {
			c.moveToOffset(0, false, doc.BiasDefault, extend)
		} else {
			c.moveToOffset(c.session.Len(), false, doc.BiasDefault, extend)
		}
		return
	}

	nb := &blocks[nextIdx]
	nm := &c.meta[nextIdx]
	nProj := c.effectiveInline(nextIdx)
	if nProj == nil {
		c.moveToOffset(nb.SrcStart, false, doc.BiasDefault, extend)
		return
	}
	nCl := c.layoutForBlock(nextIdx)
	targetLine := 0
	if dir < 0 {
		targetLine = max(0, nCl.LineCount()-1)
	}
	ly, lh := nCl.LineBounds(targetLine)
	hit := nCl.PositionAt(float32(targetX)-nm.indentX-nm.padX, ly+lh/2)
	off := nProj.Map.DispToSrc(nb.SrcStart, hit.Index, typeset.BiasDefault)
	c.moveToOffset(off, hit.Affinity == ui.TextUpstream, doc.BiasDefault, extend)
}

func (c *WYSIWYGCanvas) findAdjacentEditableBlock(fromIdx, dir int) int {
	blocks := c.projector.Blocks()
	for idx := fromIdx + dir; idx >= 0 && idx < len(blocks); idx += dir {
		if blocks[idx].Kind == typeset.BlockThematicBreak {
			continue
		}
		if blocks[idx].IsTextEditable || blocks[idx].Kind == typeset.BlockImage {
			return idx
		}
	}
	return -1
}

// --- Clipboard Helpers ---

// SelectedPlainAndHTML returns the selected plain text and sanitized HTML fragment.
func (c *WYSIWYGCanvas) SelectedPlainAndHTML() (plain, htmlStr string) {
	sel := c.session.Selection()
	from, to := sel.Ordered()
	src := c.session.Text()
	if from >= to {
		return "", ""
	}
	plain = src[from:to]
	htmlStr = RenderHTML(c.synDoc, src, from, to)
	return plain, htmlStr
}

func (c *WYSIWYGCanvas) copySelection() bool {
	plain, htmlStr := c.SelectedPlainAndHTML()
	if plain == "" {
		return false
	}
	if c.callbacks.OnCopy != nil {
		c.callbacks.OnCopy(plain, htmlStr)
	}
	if c.ctx != nil {
		c.ctx.Clipboard().SetText(plain)
	}
	return true
}

func (c *WYSIWYGCanvas) cutSelection() bool {
	sel := c.session.Selection()
	from, to := sel.Ordered()
	if from >= to {
		return false
	}
	c.copySelection()
	return c.cmd.applyEdits(
		[]doc.ByteEdit{{Start: from, End: to, Text: ""}},
		doc.Selection{Anchor: from, Head: from, Bias: doc.BiasDefault},
		doc.OriginDelete,
	)
}

func (c *WYSIWYGCanvas) pasteFromClipboard() bool {
	var text string
	if c.callbacks.OnPaste != nil {
		text = c.callbacks.OnPaste()
	} else if c.ctx != nil {
		text = c.ctx.Clipboard().Text()
	}
	if text == "" {
		return false
	}
	norm := doc.NormalizeLineEndings(text)
	sel := c.session.Selection()
	from, to := sel.Ordered()
	caret := from + len(norm)
	return c.cmd.applyEdits(
		[]doc.ByteEdit{{Start: from, End: to, Text: norm}},
		doc.Selection{Anchor: caret, Head: caret, Bias: doc.BiasDefault},
		doc.OriginCommand,
	)
}

// --- Pointer & Scroll Handling ---

func (c *WYSIWYGCanvas) onPointer(ev ui.PointerEvent) {
	switch ev.Kind {
	case ui.PointerPress:
		if ev.Button != 0 {
			return
		}
		c.goalX.Clear()
		if c.session.Composition().Active {
			c.UnmarkText()
		}
		if c.el != (ui.Element{}) {
			c.el.Focus(ui.FocusOptions{PreventScroll: true})
		}

		cp := c.viewport.ElementToContent(geometry.Point{X: float64(ev.X), Y: float64(ev.Y)})

		// 1. Task checkbox click.
		if bIdx, ok := c.taskBoxAtContent(cp); ok && ev.Clicks <= 1 {
			c.cmd.ToggleTask(bIdx)
			return
		}

		blocks := c.projector.Blocks()

		// 2. The inline toolbar of the focused table: a click runs its command
		// and consumes the event, so it never moves the caret.
		if bIdx := c.projector.BlockIndexAtSrc(c.session.Selection().Head); bIdx >= 0 && bIdx < len(blocks) &&
			blocks[bIdx].Kind == typeset.BlockTableRaw && c.blockFocused(bIdx) {
			m := &c.meta[bIdx]
			blockTop := c.heights.PrefixSum(bIdx)
			if action, ok := c.tableToolbarActionAt(bIdx, float32(cp.X)-m.indentX, float32(cp.Y-blockTop)); ok {
				if c.runTableToolbarAction(bIdx, action) {
					return
				}
			}
		}

		// 3. A click inside a rendered inline formula opens it for editing: the
		// caret lands one byte inside its opening "$", Typora style.
		if ev.Clicks <= 1 {
			if bIdx, blockTop := c.heights.FindByOffset(cp.Y); bIdx >= 0 && bIdx < len(blocks) {
				vb := &blocks[bIdx]
				proj := c.effectiveInline(bIdx)
				if proj != nil && (vb.Kind == typeset.BlockParagraph || vb.Kind == typeset.BlockHeading) {
					cl := c.layoutForBlock(bIdx)
					m := &c.meta[bIdx]
					if src, ok := c.inlineMathAtomAt(bIdx, vb, proj, cl, m, float32(cp.X), float32(cp.Y-blockTop)); ok {
						c.moveToOffset(src, false, doc.BiasInside, false)
						return
					}
				}
			}
		}

		// 4. Cmd+Click on a link opens it; normal click edits it (Invariant #8).
		c.pressLink = ""
		c.pressPos = ui.Point{X: ev.X, Y: ev.Y}
		if ev.Mods&ui.Cmd != 0 && ev.Mods&ui.Shift == 0 && ev.Clicks <= 1 {
			if dest := c.linkAtContent(cp); dest != "" {
				c.pressLink = dest
			}
		}

		clicks := ev.Clicks
		if clicks <= 0 {
			now := time.Now()
			dx := float64(ev.X - c.lastClickPos.X)
			dy := float64(ev.Y - c.lastClickPos.Y)
			if now.Sub(c.lastClickAt) <= clickMaxDeltaMs*time.Millisecond && dx*dx+dy*dy <= clickMaxDistPx*clickMaxDistPx {
				c.clickCount++
			} else {
				c.clickCount = 1
			}
			c.lastClickAt = now
			c.lastClickPos = ui.Point{X: ev.X, Y: ev.Y}
			clicks = c.clickCount
		}

		bIdx, dispRune, aff, srcOff := c.hitTestContent(cp)
		c.dragging = true
		c.dragUnit = min(max(clicks, 1), 3)

		switch c.dragUnit {
		case 1:
			c.moveToOffset(srcOff, aff == ui.TextUpstream, doc.BiasDefault, ev.Mods&ui.Shift != 0)
		case 2:
			a, z := c.wordRangeAt(bIdx, dispRune)
			c.dragAnchor = [2]int{a, z}
			c.session.SetSelection(doc.Selection{Anchor: a, Head: z})
			c.notifyUIOnly()
		default:
			a, z := c.blockRangeAt(bIdx)
			c.dragAnchor = [2]int{a, z}
			c.session.SetSelection(doc.Selection{Anchor: a, Head: z})
			c.notifyUIOnly()
		}

	case ui.PointerMove:
		c.updateTableHover(ev)
		if !c.dragging {
			return
		}
		if c.pressLink != "" {
			dx := float64(ev.X - c.pressPos.X)
			dy := float64(ev.Y - c.pressPos.Y)
			if dx*dx+dy*dy >= 16 {
				c.pressLink = ""
			}
		}
		if step := c.viewport.AutoScrollDelta(float64(ev.Y), 32, 24); step != 0 {
			c.viewport.ScrollY = c.viewport.ClampScrollY(c.viewport.ScrollY+step, c.heights.Total())
			c.ensureVisibleMeasured()
		}
		cp := c.viewport.ElementToContent(geometry.Point{X: float64(ev.X), Y: float64(ev.Y)})
		bIdx, dispRune, aff, srcOff := c.hitTestContent(cp)
		switch c.dragUnit {
		case 2:
			a, z := c.wordRangeAt(bIdx, dispRune)
			if z < c.dragAnchor[0] {
				c.session.SetSelection(doc.Selection{Anchor: c.dragAnchor[1], Head: a})
			} else if a > c.dragAnchor[1] {
				c.session.SetSelection(doc.Selection{Anchor: c.dragAnchor[0], Head: z})
			} else {
				c.session.SetSelection(doc.Selection{Anchor: min(a, c.dragAnchor[0]), Head: max(z, c.dragAnchor[1])})
			}
			c.notifyUIOnly()
		case 3:
			a, z := c.blockRangeAt(bIdx)
			if z < c.dragAnchor[0] {
				c.session.SetSelection(doc.Selection{Anchor: c.dragAnchor[1], Head: a})
			} else {
				c.session.SetSelection(doc.Selection{Anchor: c.dragAnchor[0], Head: max(z, c.dragAnchor[1])})
			}
			c.notifyUIOnly()
		default:
			c.moveToOffset(srcOff, aff == ui.TextUpstream, doc.BiasDefault, true)
		}

	case ui.PointerRelease, ui.PointerCancel:
		if !c.dragging {
			return
		}
		c.dragging = false
		link := c.pressLink
		c.pressLink = ""
		if link != "" && ev.Kind == ui.PointerRelease && ev.Mods&ui.Cmd != 0 {
			cp := c.viewport.ElementToContent(geometry.Point{X: float64(ev.X), Y: float64(ev.Y)})
			if c.linkAtContent(cp) == link && c.callbacks.OnOpenLink != nil {
				c.callbacks.OnOpenLink(link)
			}
		}
	}
}

func (c *WYSIWYGCanvas) onScroll(ev ui.ScrollEvent) bool {
	if ev.DY == 0 {
		return false
	}
	before := c.viewport.ScrollY
	next := c.viewport.ClampScrollY(before+float64(ev.DY), c.heights.Total())
	if next == before {
		return false
	}
	c.viewport.ScrollY = next
	c.ensureVisibleMeasured()
	if c.el != (ui.Element{}) {
		c.el.Repaint()
	}
	return true
}

func (c *WYSIWYGCanvas) taskBoxAtContent(pt geometry.Point) (int, bool) {
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return 0, false
	}
	bIdx, blockTop := c.heights.FindByOffset(pt.Y)
	if bIdx < 0 || bIdx >= len(blocks) {
		return 0, false
	}
	vb := &blocks[bIdx]
	m := &c.meta[bIdx]
	if !m.isFirstListItem || vb.Task == parser.NoTask {
		return 0, false
	}
	lineH := float64(c.baseFontSize()) * c.lineHeight
	boxLeft := float64(m.indentX - 20)
	boxRight := float64(m.indentX - 2)
	if pt.X >= boxLeft && pt.X <= boxRight && pt.Y >= blockTop && pt.Y <= blockTop+lineH {
		return bIdx, true
	}
	return 0, false
}

func (c *WYSIWYGCanvas) linkAtContent(pt geometry.Point) string {
	blocks := c.projector.Blocks()
	if len(blocks) == 0 {
		return ""
	}
	bIdx, blockTop := c.heights.FindByOffset(pt.Y)
	if bIdx < 0 || bIdx >= len(blocks) {
		return ""
	}
	vb := &blocks[bIdx]
	m := &c.meta[bIdx]
	if !vb.IsTextEditable {
		return ""
	}
	proj := c.effectiveInline(bIdx)
	if proj == nil {
		return ""
	}
	cl := c.layoutForBlock(bIdx)
	lx := float32(pt.X) - m.indentX - m.padX
	ly := float32(pt.Y-blockTop) - m.padY
	for _, r := range proj.Runs {
		if r.LinkDest == "" || r.DispEnd <= r.DispStart {
			continue
		}
		for _, rect := range cl.Selection(r.DispStart, r.DispEnd) {
			if lx >= rect.X && lx <= rect.X+rect.W && ly >= rect.Y && ly <= rect.Y+rect.H {
				return r.LinkDest
			}
		}
	}
	return ""
}

func (c *WYSIWYGCanvas) wordRangeAt(bIdx, dispRune int) (srcStart, srcEnd int) {
	blocks := c.projector.Blocks()
	if bIdx < 0 || bIdx >= len(blocks) {
		return 0, 0
	}
	vb := &blocks[bIdx]
	proj := c.effectiveInline(bIdx)
	if proj == nil || proj.DisplayText == "" {
		return vb.SrcStart, vb.SrcStart
	}
	runeCount := utf8.RuneCountInString(proj.DisplayText)
	if runeCount == 0 {
		return vb.SrcStart, vb.SrcStart
	}
	idx := min(max(0, dispRune), runeCount-1)
	rs, re := syntax.WordBoundsAt(proj.DisplayText, idx)
	return proj.Map.DispToSrc(vb.SrcStart, rs, typeset.BiasInside), proj.Map.DispToSrc(vb.SrcStart, re, typeset.BiasInside)
}

func (c *WYSIWYGCanvas) blockRangeAt(bIdx int) (srcStart, srcEnd int) {
	blocks := c.projector.Blocks()
	if bIdx < 0 || bIdx >= len(blocks) {
		return 0, 0
	}
	vb := &blocks[bIdx]
	return vb.SrcStart, vb.SrcEnd
}

func (c *WYSIWYGCanvas) notifyUIOnly() {
	if c.el != (ui.Element{}) {
		c.el.Repaint()
	}
	if c.callbacks.OnStateChange != nil {
		c.callbacks.OnStateChange()
	}
}

// Keep unused utf16 import check clean if needed:
var _ = utf16.RuneLen
