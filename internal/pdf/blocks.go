package pdf

import (
	"strings"
	"unicode/utf8"

	"github.com/wmasfoe/md-editor/internal/mermaid"
	"github.com/wmasfoe/md-editor/internal/storage"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/tex"
)

// safeResolveAsset resolves a local image target, guaranteeing it stays inside
// the export's base directory (no "..", no symlink escape, no URI scheme).
func safeResolveAsset(baseDir, dest string) (string, error) {
	return storage.SafeResolveRelative(baseDir, dest)
}

// pdfTexMeasurer implements tex.TextMeasurer with the export's real font
// metrics, so formulas and body text share one metric system.
type pdfTexMeasurer struct{ be *textBackend }

// Measure reports the advance width plus ascent/descent of text at fontSize.
func (m pdfTexMeasurer) Measure(text string, fontSize float32, st tex.StyleKind) (width, ascent, descent float32) {
	if m.be == nil {
		return 0, 0, 0
	}
	rs := runRegular
	switch st {
	case tex.StyleBold:
		rs = runBold
	case tex.StyleMathItalic, tex.StyleCalligraphic:
		rs = runItalic
	case tex.StyleMono:
		rs = runMono
	}
	return m.be.advance(text, fontSize, rs), m.be.ascent(fontSize), m.be.descent(fontSize)
}

// pdfMermaidMeasurer implements mermaid.TextMeasurer with the same font.
type pdfMermaidMeasurer struct{ be *textBackend }

// Measure reports the widest line and the block height of a label.
func (m pdfMermaidMeasurer) Measure(text string, fontSize float32, bold bool) (width, height float32) {
	if m.be == nil {
		return 0, 0
	}
	rs := runRegular
	if bold {
		rs = runBold
	}
	lines := strings.Split(text, "\n")
	for _, line := range lines {
		width = max32(width, m.be.advance(line, fontSize, rs))
	}
	if width <= 0 {
		width = fontSize * 0.5
	}
	height = m.be.lineHeight(fontSize) * float32(len(lines))
	return width, height
}

// flushCard paints a card behind already-drawn scratch content and appends it.
func (e *pdfExporter) flushCard(scratch *canvas, startY, height, radius float32, bg, border rgb) {
	if height <= 0 {
		return
	}
	real := e.cur
	real.FillRoundRect(e.contentX(), startY, e.availW(), height, radius, bg)
	if border != (rgb{}) {
		real.StrokeRoundRect(e.contentX(), startY, e.availW(), height, radius, border, 0.8)
	}
	real.buf.Write(scratch.bytes())
	real.invalidateState()
}

// drawMathBlock paints display math in a card, centered and scaled to fit.
func (e *pdfExporter) drawMathBlock(idx int) {
	src := blockContent(e.doc, idx)
	size := e.baseSize() * 1.12
	lay := tex.LayoutMath(src, true, size, pdfTexMeasurer{be: e.be})
	if lay.Err != "" {
		e.warnf("公式 (%s) 渲染警告: %s", shortLabel(src), lay.Err)
	}
	padX, padY := e.baseSize()*0.9, e.baseSize()*0.6
	scale := float32(1)
	avail := e.availW() - 2*padX
	if lay.Width > avail && lay.Width > 0 {
		scale = avail / lay.Width
	}
	w := lay.Width * scale
	h := (lay.Ascent + lay.Descent) * scale
	cardH := h + 2*padY
	e.ensureSpace(cardH + e.baseSize())
	startY := e.y
	scratch := newCanvas(e.opts.PageSize.HeightPt)
	prev := e.cur
	e.cur = scratch
	baseline := startY + padY + lay.Ascent*scale
	x := e.contentX() + padX + (avail-w)/2
	e.drawMathScaled(&lay, x, baseline, scale, e.pal.Text)
	e.cur = prev
	bg, border := e.pal.MathCardBg, e.pal.MathCardBorder
	if lay.Err != "" {
		bg, border = e.pal.MathErrorBg, e.pal.MathErrorText
	}
	e.flushCard(scratch, startY, cardH, 6, bg, border)
	e.y = startY + cardH + e.baseSize()*0.6
}

// drawMathScaled paints a tex layout with an extra uniform scale factor.
func (e *pdfExporter) drawMathScaled(lay *tex.Layout, x, baseline, scale float32, col rgb) {
	if lay == nil || scale <= 0 {
		return
	}
	top := baseline - lay.Ascent*scale
	for i := range lay.Primitives {
		p := &lay.Primitives[i]
		switch p.Kind {
		case tex.PrimText:
			if p.Text == "" {
				continue
			}
			st := runRegular
			switch p.Style {
			case tex.StyleBold:
				st = runBold
			case tex.StyleMathItalic, tex.StyleCalligraphic:
				st = runItalic
			case tex.StyleMono:
				st = runMono
			}
			e.cur.DrawText(e.be, e.fontName(st), x+p.X*scale, top+p.Y*scale, p.Text, p.FontSize*scale, st, col)
		case tex.PrimRule:
			e.cur.FillRect(x+p.X*scale, top+p.Y*scale, max32(p.W*scale, 0.2), max32(p.H*scale, 0.4), col)
		case tex.PrimPolyline:
			pts := make([][2]float32, len(p.Points))
			for j, pt := range p.Points {
				pts[j] = [2]float32{x + pt[0]*scale, top + pt[1]*scale}
			}
			e.cur.Polyline(pts, col, max32(p.StrokeWidth*scale, 0.4), false)
		}
	}
}

// drawMermaid renders a mermaid code block as a vector scene in a card.
func (e *pdfExporter) drawMermaid(src string) {
	size := e.baseSize() * 0.92
	padX, padY := e.baseSize()*0.8, e.baseSize()*0.6
	inner := e.availW() - 2*padX
	sc := mermaid.Layout(src, inner, size, pdfMermaidMeasurer{be: e.be})
	if sc.Err != "" {
		e.warnf("Mermaid (%s) 渲染警告: %s", sc.Kind.String(), sc.Err)
	}
	scale := float32(1)
	if sc.Width > inner && sc.Width > 0 {
		scale = inner / sc.Width
	}
	w := sc.Width * scale
	h := sc.Height * scale
	cardH := h + 2*padY
	e.ensureSpace(cardH + e.baseSize())
	startY := e.y
	scratch := newCanvas(e.opts.PageSize.HeightPt)
	prev := e.cur
	e.cur = scratch
	x := e.contentX() + padX + (inner-w)/2
	e.drawMermaidScene(&sc, x, startY+padY, scale)
	e.cur = prev
	bg, border := e.pal.Bg, e.pal.Rule
	if sc.Err != "" {
		bg, border = e.pal.MathErrorBg, e.pal.MathErrorText
	}
	e.flushCard(scratch, startY, cardH, 6, bg, border)
	e.y = startY + cardH + e.baseSize()*0.6
}

// drawMermaidScene paints every primitive kind of a mermaid scene.
func (e *pdfExporter) drawMermaidScene(sc *mermaid.Scene, x, y, scale float32) {
	if sc == nil || scale <= 0 {
		return
	}
	po := func(px, py float32) (float32, float32) { return x + px*scale, y + py*scale }
	for i := range sc.Primitives {
		p := &sc.Primitives[i]
		fillSet := p.FillRole != mermaid.RoleNone
		strokeSet := p.StrokeRole != mermaid.RoleNone
		fill := mermaidRoleRGB(p.FillRole, e.pal)
		stroke := mermaidRoleRGB(p.StrokeRole, e.pal)
		sw := p.StrokeWidth
		if sw <= 0 {
			sw = 1.3
		}
		sw *= scale
		switch p.Kind {
		case mermaid.ShapeText:
			e.drawMermaidText(p, x, y, scale)
		case mermaid.ShapeRect:
			px, py := po(p.X, p.Y)
			w, h := max32(p.W*scale, 0.4), max32(p.H*scale, 0.4)
			if fillSet {
				e.cur.FillRect(px, py, w, h, fill)
			}
			if strokeSet {
				e.cur.StrokeRect(px, py, w, h, stroke, sw)
			}
		case mermaid.ShapeRoundRect:
			px, py := po(p.X, p.Y)
			w, h := max32(p.W*scale, 0.4), max32(p.H*scale, 0.4)
			r := max32(p.Radius, 3) * scale
			if fillSet {
				e.cur.FillRoundRect(px, py, w, h, r, fill)
			}
			if strokeSet {
				e.cur.StrokeRoundRect(px, py, w, h, r, stroke, sw)
			}
		case mermaid.ShapeCircle:
			cx, cy := po(p.X+p.W/2, p.Y+p.H/2)
			r := max32(p.W/2, p.H/2) * scale
			if r <= 0 {
				r = max32(p.Radius, 1) * scale
			}
			if fillSet {
				e.cur.FillCircle(cx, cy, r, fill)
			}
			if strokeSet {
				e.cur.StrokeCircle(cx, cy, r, stroke, sw)
			}
		case mermaid.ShapeDiamond, mermaid.ShapePolygon:
			pts := e.scaledPoints(p.Points, x, y, scale)
			if len(pts) < 3 {
				continue
			}
			if fillSet {
				e.cur.FillPolygon(pts, fill)
			}
			if strokeSet {
				e.cur.StrokePolygon(pts, stroke, sw, p.Dashed)
			}
		case mermaid.ShapeLine:
			x0, y0 := po(p.X, p.Y)
			x1, y1 := po(p.W, p.H)
			if strokeSet {
				e.cur.Line(x0, y0, x1, y1, stroke, sw)
			}
		case mermaid.ShapePolyline:
			pts := e.scaledPoints(p.Points, x, y, scale)
			if len(pts) < 2 {
				continue
			}
			if strokeSet {
				e.cur.Polyline(pts, stroke, sw, p.Dashed)
			}
		}
	}
}

// scaledPoints maps a mermaid point list into page space.
func (e *pdfExporter) scaledPoints(pts [][2]float32, x, y, scale float32) [][2]float32 {
	if len(pts) == 0 {
		return nil
	}
	out := make([][2]float32, len(pts))
	for i, p := range pts {
		out[i] = [2]float32{x + p[0]*scale, y + p[1]*scale}
	}
	return out
}

// drawMermaidText paints one label with centred multi-line text.
func (e *pdfExporter) drawMermaidText(p *mermaid.Primitive, x, y, scale float32) {
	text := strings.TrimRight(p.Text, "\n")
	if text == "" {
		return
	}
	col := mermaidRoleRGB(p.TextRole, e.pal)
	if p.TextRole == mermaid.RoleNone {
		col = mermaidRoleRGB(mermaid.RoleNodeText, e.pal)
	}
	fs := max32(p.FontSize*scale, 4)
	st := runRegular
	if p.Bold {
		st = runBold
	}
	lines := strings.Split(text, "\n")
	lineH := e.be.lineHeight(fs)
	total := lineH * float32(len(lines))
	top := y + p.Y*scale
	if p.H > 0 {
		top = y + p.Y*scale + (p.H*scale-total)/2
	}
	for i, line := range lines {
		baseline := top + float32(i)*lineH + e.be.ascent(fs)
		var drawX float32
		if p.AlignCenter {
			w := e.be.advance(line, fs, st)
			drawX = x + p.X*scale + (p.W*scale-w)/2
		} else {
			drawX = x + p.X*scale
		}
		e.cur.DrawText(e.be, e.fontName(st), drawX, baseline, line, fs, st, col)
	}
}

// codeGlyph is one code rune with its token color and the face that draws it.
type codeGlyph struct {
	r     rune
	color rgb
	mono  bool
}

// monoChunk is a run of text the monospace face can (or cannot) draw.
type monoChunk struct {
	text string
	mono bool
}

// monoHasGlyph reports whether the monospace face can draw r. When no separate
// mono face exists the run keeps runMono and the body face draws it.
func (e *pdfExporter) monoHasGlyph(r rune) bool {
	if e.monoFace == nil || e.monoFace == e.bodyFace {
		return true
	}
	_, ok := e.monoFace.ttf.glyphOf(r)
	return ok
}

// splitMonoText splits text into mono-drawable and fallback runs, so CJK inside
// an inline code span still finds glyphs in the body face instead of '?'.
func (e *pdfExporter) splitMonoText(text string) []monoChunk {
	if text == "" {
		return nil
	}
	if e.monoFace == nil || e.monoFace == e.bodyFace {
		return []monoChunk{{text: text, mono: true}}
	}
	var out []monoChunk
	var cur strings.Builder
	curMono := false
	started := false
	flush := func() {
		if cur.Len() > 0 {
			out = append(out, monoChunk{text: cur.String(), mono: curMono})
			cur.Reset()
		}
	}
	for _, r := range text {
		has := e.monoHasGlyph(r)
		if started && has != curMono {
			flush()
		}
		curMono = has
		started = true
		cur.WriteRune(r)
	}
	flush()
	return out
}

// drawCodeBlock renders a fenced code block with syntax colors, as a card that
// may span pages.
func (e *pdfExporter) drawCodeBlock(idx int) {
	code := blockContent(e.doc, idx)
	lang := strings.ToLower(strings.TrimSpace(e.doc.Raw().Block(idx).Language()))
	if lang == "mermaid" {
		e.drawMermaid(code)
		return
	}
	size := e.baseSize() * 0.88
	lineH := e.be.lineHeight(size)
	padX, padY := e.baseSize()*0.8, e.baseSize()*0.55
	badgeH := float32(0)
	if lang != "" {
		badgeH = size * 1.35
	}

	glyphs := e.codeGlyphs(code, lang)
	innerW := e.availW() - 2*padX
	rows := wrapCodeRows(glyphs, innerW, func(g codeGlyph) float32 {
		st := runRegular
		if g.mono {
			st = runMono
		}
		return e.be.advance(string(g.r), size, st)
	})

	// Paginate the rows, painting one card segment per page.
	startY := e.y
	scratch := newCanvas(e.opts.PageSize.HeightPt)
	real := e.cur
	e.cur = scratch
	rowY := startY + padY + badgeH
	flush := func(endY float32) {
		e.cur = real
		if endY > startY {
			e.flushCard(scratch, startY, endY-startY, 6, e.pal.CodeBg, e.pal.CodeBorder)
		}
	}
	if badgeH > 0 {
		e.cur.DrawText(e.be, e.fontName(runMono), e.contentX()+padX, startY+padY+size*0.95,
			strings.ToUpper(lang), size*0.76, runMono, e.pal.CodeLang)
	}
	for _, row := range rows {
		if rowY+lineH > e.bottom() {
			flush(rowY - padY*0.35)
			e.newPage()
			real = e.cur
			scratch = newCanvas(e.opts.PageSize.HeightPt)
			e.cur = scratch
			startY = e.y
			rowY = startY + padY
		}
		e.drawCodeRow(row, e.contentX()+padX, rowY+lineH-size*0.24, size)
		rowY += lineH
	}
	endY := rowY + padY
	flush(endY)
	e.y = endY + e.baseSize()*0.7
}

// drawCodeRow paints one wrapped code row, splitting runs whenever the token
// color or the drawing face changes.
func (e *pdfExporter) drawCodeRow(row []codeGlyph, x, baseline, size float32) {
	if len(row) == 0 {
		return
	}
	var run strings.Builder
	var col rgb
	var mono bool
	flush := func() {
		if run.Len() == 0 {
			return
		}
		st := runRegular
		if mono {
			st = runMono
		}
		text := run.String()
		e.cur.DrawText(e.be, e.fontName(st), x, baseline, text, size, st, col)
		x += e.be.advance(text, size, st)
		run.Reset()
	}
	for i := range row {
		g := row[i]
		if i > 0 && (g.color != col || g.mono != mono) {
			flush()
		}
		col = g.color
		mono = g.mono
		run.WriteRune(g.r)
	}
	flush()
}

// codeGlyphs assigns a color to every rune of a code block.
func (e *pdfExporter) codeGlyphs(code, lang string) []codeGlyph {
	runes := []rune(code)
	out := make([]codeGlyph, len(runes))
	for i, r := range runes {
		out[i] = codeGlyph{r: r, color: e.pal.CodeText, mono: e.monoHasGlyph(r)}
	}
	if len(code) == 0 {
		return out
	}
	toks := syntax.HighlightCode(lang, code)
	if len(toks) == 0 {
		return out
	}
	// Map byte offsets to rune indexes once.
	byteToRune := make([]int, len(code)+1)
	ri := 0
	for bi := 0; bi < len(code); {
		_, sz := utf8.DecodeRuneInString(code[bi:])
		if sz <= 0 {
			sz = 1
		}
		for k := 0; k < sz && bi+k <= len(code); k++ {
			byteToRune[bi+k] = ri
		}
		bi += sz
		ri++
	}
	byteToRune[len(code)] = ri
	for _, t := range toks {
		start, end := clampRange(t.Start, t.End, len(code))
		r0 := byteToRune[start]
		r1 := byteToRune[end]
		col := e.pal.syntax.ColorFor(t.Kind)
		for i := r0; i < r1 && i < len(out); i++ {
			out[i].color = col
		}
	}
	return out
}

// wrapCodeRows splits glyphs into visual rows that fit width.
func wrapCodeRows(glyphs []codeGlyph, maxW float32, measure func(codeGlyph) float32) [][]codeGlyph {
	var rows [][]codeGlyph
	start := 0
	for i := 0; i <= len(glyphs); i++ {
		if i == len(glyphs) || glyphs[i].r == '\n' {
			rows = append(rows, wrapCodeRow(glyphs[start:i], maxW, measure)...)
			start = i + 1
			continue
		}
	}
	if len(rows) == 0 {
		rows = append(rows, nil)
	}
	return rows
}

// wrapCodeRow splits one logical code line into width-bounded rows.
func wrapCodeRow(line []codeGlyph, maxW float32, measure func(codeGlyph) float32) [][]codeGlyph {
	if len(line) == 0 {
		return [][]codeGlyph{nil}
	}
	var rows [][]codeGlyph
	var cur []codeGlyph
	var w float32
	for _, g := range line {
		gw := measure(g)
		if w+gw > maxW && len(cur) > 0 {
			rows = append(rows, cur)
			cur = nil
			w = 0
			if g.r == '\t' {
				continue
			}
		}
		if g.r == '\t' {
			g.r = ' '
		}
		cur = append(cur, g)
		w += gw
	}
	if len(cur) > 0 || len(rows) == 0 {
		rows = append(rows, cur)
	}
	return rows
}
