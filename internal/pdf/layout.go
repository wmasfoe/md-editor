package pdf

import (
	"fmt"
	"strings"

	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/tex"
)

// ExportPDF renders Markdown source to a pure-Go vector PDF 1.4 document using
// Inkpoint's own parser, table engine, pure-Go LaTeX vector layout, and
// pure-Go Mermaid vector scene.
//
// Text is drawn with an embedded, subsetted TrueType font (CID-keyed Type0 with
// /Identity-H and a /ToUnicode CMap) so CJK and Latin text stays selectable and
// searchable. When no system TrueType font can be found the exporter degrades
// to Type1 Helvetica/Courier instead of failing.
func ExportPDF(markdown string, opts PDFOptions) (*ExportResult, error) {
	opts = sanitizePDFOptions(opts)
	bodyFont, monoFont, bodyPath, monoPath, warnings := discoverFonts(opts)

	e := &pdfExporter{
		opts:        opts,
		doc:         syntax.New(),
		pal:         paletteFor(opts.Theme),
		w:           newPDFWriter(opts.PageSize.WidthPt, opts.PageSize.HeightPt),
		slugs:       make(map[int]string),
		warnings:    append([]string(nil), warnings...),
		imageByPath: make(map[string]*embeddedImage),
	}
	e.be = &textBackend{}
	if bodyFont != nil {
		e.bodyFace = newTextFace(bodyFont, bodyPath, "body")
		e.be.body = e.bodyFace
	}
	if monoFont != nil {
		e.monoFace = newTextFace(monoFont, monoPath, "mono")
		e.be.mono = e.monoFace
	}
	e.doc.Set(markdown)
	e.outline = e.doc.Outline()
	for _, h := range e.outline {
		e.slugs[h.BlockIdx] = h.Slug
	}
	title := e.resolveTitle()

	e.margin = opts.MarginPt
	e.contentW = opts.PageSize.WidthPt - 2*opts.MarginPt
	if e.contentW < 40 {
		e.contentW = opts.PageSize.WidthPt * 0.8
	}
	e.newPage()

	e.renderBlocks(0, 0)

	if len(e.pages) == 0 {
		e.newPage()
	}
	if opts.ShowPageNumbers {
		e.drawPageNumbers()
	}

	bytesOut, err := e.finish(title)
	if err != nil {
		return nil, err
	}
	// Repair the fallback font label now that every glyph has been measured.
	fontUsed := "Helvetica (Type1 fallback)"
	if e.bodyFace != nil {
		fontUsed = e.bodyFace.familyLabel()
	}
	return &ExportResult{
		Bytes:     bytesOut,
		PageCount: len(e.pages),
		Title:     title,
		FontUsed:  fontUsed,
		Warnings:  e.warnings,
	}, nil
}

// bookmark is one recorded heading target.
type bookmark struct {
	level int
	title string
	page  int
	y     float32
}

// pdfExporter carries one ExportPDF invocation: the parsed document, the
// paginated canvases, the font faces and the accumulated warnings.
type pdfExporter struct {
	opts PDFOptions
	pal  *docPalette
	doc  *syntax.Document
	be   *textBackend
	w    *pdfWriter

	bodyFace *textFace
	monoFace *textFace
	bodyPath string
	monoPath string

	outline []syntax.HeadingItem
	slugs   map[int]string
	books   []bookmark

	pages []*canvas
	cur   *canvas
	y     float32

	margin   float32
	contentW float32
	indent   float32

	warnings    []string
	imageByPath map[string]*embeddedImage
	imageList   []*embeddedImage

	// atomic counts how many card painters are buffering into a scratch canvas.
	// While it is positive, ensureSpace must not start a new page: the buffered
	// operators belong to the page that is already open.
	atomic int
}

// warnf records one non-fatal warning, de-duplicated and bounded.
func (e *pdfExporter) warnf(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	for _, w := range e.warnings {
		if w == msg {
			return
		}
	}
	if len(e.warnings) < 64 {
		e.warnings = append(e.warnings, msg)
	}
}

// baseSize is the body font size in points.
func (e *pdfExporter) baseSize() float32 { return e.opts.BaseFontSizePt }

// contentX is the left edge of the current (indented) column.
func (e *pdfExporter) contentX() float32 { return e.margin + e.indent }

// availW is the width of the current (indented) column.
func (e *pdfExporter) availW() float32 { return max32(e.contentW-e.indent, 60) }

// bottom is the last usable baseline-free y coordinate.
func (e *pdfExporter) bottom() float32 { return e.opts.PageSize.HeightPt - e.margin }

// remaining is the free vertical space on the current page.
func (e *pdfExporter) remaining() float32 { return e.bottom() - e.y }

// newPage starts a fresh page and resets the cursor.
func (e *pdfExporter) newPage() {
	e.cur = newCanvas(e.opts.PageSize.HeightPt)
	// The paper colour is painted first so both themes look like Inkpoint and a
	// dark export is not light text on a stock white page.
	e.cur.FillRect(0, 0, e.opts.PageSize.WidthPt, e.opts.PageSize.HeightPt, e.pal.Bg)
	e.pages = append(e.pages, e.cur)
	e.y = e.margin
}

// ensureSpace breaks to a new page when h does not fit, unless already at the
// top of a page (which would otherwise loop forever).
func (e *pdfExporter) ensureSpace(h float32) {
	if h <= 0 || e.atomic > 0 {
		return
	}
	if e.remaining() >= h {
		return
	}
	if e.y <= e.margin+0.5 {
		return
	}
	e.newPage()
}

// renderBlocks renders the children of block parent at the current cursor.
func (e *pdfExporter) renderBlocks(parent, depth int) {
	if depth > 48 {
		return
	}
	for i := range e.doc.Raw().Children(parent) {
		e.renderBlock(i, depth)
	}
}

// renderBlock dispatches on the block kind.
func (e *pdfExporter) renderBlock(idx, depth int) {
	b := e.doc.Raw().Block(idx)
	switch b.Kind {
	case parser.Paragraph:
		if e.doc.LineCount(idx) == 0 {
			return
		}
		if e.drawStandaloneImage(idx) {
			return
		}
		e.drawParagraph(idx)
	case parser.Heading:
		e.drawHeading(idx)
	case parser.ThematicBreak:
		e.drawRule()
	case parser.CodeBlock:
		e.drawCodeBlock(idx)
	case parser.Quote:
		e.drawQuote(idx, depth)
	case parser.List:
		e.drawList(idx, depth)
	case parser.Item:
		e.drawItem(idx, depth, 0, "", false)
	case parser.Table:
		e.drawTable(idx)
	case parser.MathBlock:
		e.drawMathBlock(idx)
	case parser.FootnoteDefinition:
		e.drawFootnote(idx, depth)
	case parser.HTMLBlock, parser.TableRow, parser.TableCell, parser.Root, parser.Frontmatter:
		// Raw HTML has no vector rendering; front matter is metadata only.
	}
}

// resolveTitle picks the document title: explicit option, then first H1, then
// the Inkpoint default.
func (e *pdfExporter) resolveTitle() string {
	if t := strings.TrimSpace(e.opts.Title); t != "" {
		return t
	}
	for _, h := range e.outline {
		if h.Level == 1 {
			if t := strings.TrimSpace(h.Text); t != "" {
				return t
			}
		}
	}
	if len(e.outline) > 0 {
		if t := strings.TrimSpace(e.outline[0].Text); t != "" {
			return t
		}
	}
	return defaultDocTitle
}

// drawPageNumbers renders the "i / N" footer on every page.
func (e *pdfExporter) drawPageNumbers() {
	total := len(e.pages)
	size := max32(e.baseSize()*0.78, 6)
	face := e.fontName(runRegular)
	for i, pg := range e.pages {
		label := fmt.Sprintf("%d / %d", i+1, total)
		w := e.be.advance(label, size, runRegular)
		x := (e.opts.PageSize.WidthPt - w) / 2
		y := e.opts.PageSize.HeightPt - e.margin*0.45
		pg.DrawText(e.be, face, x, y, label, size, runRegular, e.pal.Muted)
	}
}

// fontName returns the resource name of the face a run style uses. With an
// embedded font every style shares one Type0 face (bold and italic are applied
// synthetically); in the Type1 fallback each style gets its real file.
func (e *pdfExporter) fontName(st runStyle) string {
	if e.bodyFace == nil {
		switch st {
		case runBold:
			return "/F2"
		case runItalic:
			return "/F3"
		case runBoldItalic:
			return "/F4"
		case runMono:
			return "/F5"
		default:
			return "/F1"
		}
	}
	if st == runMono && e.monoFace != nil && e.monoFace != e.bodyFace {
		return "/F2"
	}
	return "/F1"
}

// ---------------------------------------------------------------------------
// Inline content

// inlineState is the inherited style while walking the inline tree.
type inlineState struct {
	st        runStyle
	color     rgb
	bg        rgb
	hasBg     bool
	underline bool
	strike    bool
	sizeMul   float32
}

// inlineSeg is one styled text or math fragment before line breaking.
type inlineSeg struct {
	text      string
	st        runStyle
	size      float32
	color     rgb
	bg        rgb
	hasBg     bool
	underline bool
	strike    bool
	math      *tex.Layout
}

// collectSegs walks the inline tree and appends styled segments.
func (e *pdfExporter) collectSegs(in []parser.Inline, from, to int, st inlineState, out *[]inlineSeg) {
	if from < 0 {
		from = 0
	}
	if to > len(in) {
		to = len(in)
	}
	if st.sizeMul <= 0 {
		st.sizeMul = 1
	}
	size := e.baseSize() * st.sizeMul
	for k := from; k < to && k < len(in); k = in[k].Next {
		if in[k].Next <= k {
			break
		}
		n := &in[k]
		childTo := n.Next
		if childTo > len(in) {
			childTo = len(in)
		}
		switch n.Kind {
		case parser.Text, parser.Mention, parser.Reference:
			e.appendTextSegs(n.Text, st, size, out)
		case parser.SoftBreak, parser.LineBreak:
			*out = append(*out, inlineSeg{text: " ", st: st.st, size: size, color: st.color})
		case parser.Code:
			for _, chunk := range e.splitMonoText(n.Text) {
				rs := runMono
				if !chunk.mono {
					rs = runRegular
				}
				*out = append(*out, inlineSeg{
					text: chunk.text, st: rs, size: size * 0.94,
					color: e.pal.InlineCodeFg, bg: e.pal.InlineCodeBg, hasBg: true,
				})
			}
		case parser.Emphasis:
			s := st
			s.st = mergeStyle(st.st, runItalic)
			e.collectSegs(in, k+1, childTo, s, out)
		case parser.Strong:
			s := st
			s.st = mergeStyle(st.st, runBold)
			e.collectSegs(in, k+1, childTo, s, out)
		case parser.Strikethrough:
			s := st
			s.strike = true
			e.collectSegs(in, k+1, childTo, s, out)
		case parser.Link:
			s := st
			s.color = e.pal.Link
			s.underline = true
			e.collectSegs(in, k+1, childTo, s, out)
		case parser.Image:
			alt := inlineText(in, k+1, childTo)
			if alt == "" {
				alt = shortLabel(n.Dest)
			}
			*out = append(*out, inlineSeg{text: "[" + alt + "]", st: st.st, size: size, color: e.pal.Muted})
		case parser.HTML:
			// Raw HTML is drawn as literal text so an export never injects markup.
			*out = append(*out, inlineSeg{text: n.Text, st: runMono, size: size * 0.92, color: e.pal.Muted})
		case parser.Math:
			lay := tex.LayoutMath(n.Text, n.Display, e.baseSize(), pdfTexMeasurer{be: e.be})
			if lay.Err != "" {
				e.warnf("公式 (%s) 渲染警告: %s", shortLabel(n.Text), lay.Err)
			}
			l := lay
			*out = append(*out, inlineSeg{math: &l, st: st.st, size: size, color: st.color})
		case parser.FootnoteRef:
			*out = append(*out, inlineSeg{text: "[^" + n.Text + "]", st: st.st, size: size * 0.8, color: e.pal.Muted})
		}
	}
}

// appendTextSegs splits text into segments, turning ==highlight== spans into
// tinted background segments.
func (e *pdfExporter) appendTextSegs(text string, st inlineState, size float32, out *[]inlineSeg) {
	if text == "" {
		return
	}
	spans := syntax.ScanHighlights(text)
	if len(spans) == 0 {
		*out = append(*out, inlineSeg{
			text: text, st: st.st, size: size, color: st.color,
			bg: st.bg, hasBg: st.hasBg, underline: st.underline, strike: st.strike,
		})
		return
	}
	pos := 0
	for _, sp := range spans {
		if sp.Start > pos {
			*out = append(*out, inlineSeg{
				text: text[pos:sp.Start], st: st.st, size: size, color: st.color,
				bg: st.bg, hasBg: st.hasBg, underline: st.underline, strike: st.strike,
			})
		}
		*out = append(*out, inlineSeg{
			text: text[sp.ContentStart:sp.ContentEnd], st: st.st, size: size,
			color: e.pal.HighlightFg, bg: e.pal.HighlightBg, hasBg: true,
		})
		pos = sp.End
	}
	if pos < len(text) {
		*out = append(*out, inlineSeg{
			text: text[pos:], st: st.st, size: size, color: st.color,
			bg: st.bg, hasBg: st.hasBg, underline: st.underline, strike: st.strike,
		})
	}
}

// mergeStyle folds an emphasis onto an existing run style.
func mergeStyle(base, add runStyle) runStyle {
	switch add {
	case runBold:
		if base == runItalic || base == runBoldItalic {
			return runBoldItalic
		}
		return runBold
	case runItalic:
		if base == runBold || base == runBoldItalic {
			return runBoldItalic
		}
		return runItalic
	}
	return base
}

// inlineAtom is one unbreakable unit on a line.
type inlineAtom struct {
	text      string
	st        runStyle
	size      float32
	color     rgb
	bg        rgb
	hasBg     bool
	underline bool
	strike    bool
	math      *tex.Layout
	width     float32
	space     bool
}

// atomsFrom converts segments into breakable atoms: Latin words stay whole,
// every CJK character is its own break opportunity, spaces hang at line ends.
func (e *pdfExporter) atomsFrom(segs []inlineSeg) []inlineAtom {
	atoms := make([]inlineAtom, 0, len(segs)*3)
	for i := range segs {
		s := &segs[i]
		if s.math != nil {
			atoms = append(atoms, inlineAtom{
				st: s.st, size: s.size, color: s.color, math: s.math,
				width: s.math.Width,
			})
			continue
		}
		for _, chunk := range splitTextAtoms(s.text) {
			space := strings.TrimSpace(chunk) == ""
			a := inlineAtom{
				text: chunk, st: s.st, size: s.size, color: s.color,
				bg: s.bg, hasBg: s.hasBg, underline: s.underline, strike: s.strike,
				space: space,
			}
			a.width = e.be.advance(chunk, s.size, s.st)
			if a.hasBg {
				a.width += chunkPadding(s.size) * 2
			}
			if space && !a.hasBg {
				// Trailing spaces must not push the line over the edge.
				a.width = e.be.advance(" ", s.size, s.st)
			}
			atoms = append(atoms, a)
		}
	}
	return atoms
}

// chunkPadding is the horizontal padding of an inline code pill.
func chunkPadding(size float32) float32 { return size * 0.16 }

// splitTextAtoms splits one text run into break-opportunity chunks.
func splitTextAtoms(text string) []string {
	if text == "" {
		return nil
	}
	var out []string
	var cur strings.Builder
	flush := func() {
		if cur.Len() > 0 {
			out = append(out, cur.String())
			cur.Reset()
		}
	}
	runes := []rune(text)
	for i := 0; i < len(runes); i++ {
		r := runes[i]
		switch syntax.ClassifyRune(r) {
		case syntax.ClassSpace:
			flush()
			j := i
			for j < len(runes) && syntax.ClassifyRune(runes[j]) == syntax.ClassSpace {
				j++
			}
			out = append(out, string(runes[i:j]))
			i = j - 1
		case syntax.ClassCJKIdeograph, syntax.ClassKana, syntax.ClassHangul, syntax.ClassPunctCJK:
			flush()
			out = append(out, string(r))
		default:
			cur.WriteRune(r)
		}
	}
	flush()
	return out
}

// inlineLine is one typeset line.
type inlineLine struct {
	atoms   []inlineAtom
	width   float32
	ascent  float32
	descent float32
}

// buildLines greedily wraps atoms into lines of at most maxW.
func (e *pdfExporter) buildLines(atoms []inlineAtom, maxW float32) []inlineLine {
	var lines []inlineLine
	var cur inlineLine
	finish := func() {
		for len(cur.atoms) > 0 && cur.atoms[len(cur.atoms)-1].space {
			cur.atoms = cur.atoms[:len(cur.atoms)-1]
		}
		if len(cur.atoms) > 0 {
			cur.width = 0
			for i := range cur.atoms {
				cur.width += cur.atoms[i].width
			}
			lines = append(lines, cur)
		}
		cur = inlineLine{}
	}
	for _, a := range atoms {
		if a.space && len(cur.atoms) == 0 {
			continue
		}
		if len(cur.atoms) > 0 && cur.width+a.width > maxW && !a.space {
			finish()
			if a.space {
				continue
			}
		}
		if len(cur.atoms) == 0 && a.width > maxW && a.math == nil && !a.space {
			// A single overlong word: split it per rune so it cannot overflow.
			for _, piece := range splitOverlong(a, maxW, e) {
				cur.atoms = append(cur.atoms, piece)
				cur.width += piece.width
				if cur.width >= maxW*0.98 {
					finish()
				}
			}
			continue
		}
		cur.atoms = append(cur.atoms, a)
		cur.width += a.width
	}
	finish()
	for i := range lines {
		e.measureLine(&lines[i])
	}
	return lines
}

// splitOverlong breaks one atom into width-bounded pieces.
func splitOverlong(a inlineAtom, maxW float32, e *pdfExporter) []inlineAtom {
	var out []inlineAtom
	var cur strings.Builder
	var w float32
	for _, r := range a.text {
		pw := e.be.advance(string(r), a.size, a.st)
		if w+pw > maxW && cur.Len() > 0 {
			piece := a
			piece.text = cur.String()
			piece.width = w
			out = append(out, piece)
			cur.Reset()
			w = 0
		}
		cur.WriteRune(r)
		w += pw
	}
	if cur.Len() > 0 {
		piece := a
		piece.text = cur.String()
		piece.width = w
		out = append(out, piece)
	}
	return out
}

// measureLine fills in the ascent/descent of a line.
func (e *pdfExporter) measureLine(l *inlineLine) {
	asc, desc := float32(0), float32(0)
	for i := range l.atoms {
		a := &l.atoms[i]
		if a.math != nil {
			asc = max32(asc, a.math.Ascent)
			desc = max32(desc, a.math.Descent)
			continue
		}
		a1 := e.be.ascent(a.size)
		d1 := e.be.descent(a.size)
		if a.hasBg {
			a1 += a.size * 0.16
			d1 += a.size * 0.16
		}
		asc = max32(asc, a1)
		desc = max32(desc, d1)
	}
	if asc <= 0 {
		asc = e.be.ascent(e.baseSize())
	}
	if desc <= 0 {
		desc = e.be.descent(e.baseSize())
	}
	l.ascent = asc
	l.descent = desc
}

// lineAdvance is the vertical distance a line consumes.
func (e *pdfExporter) lineAdvance(l *inlineLine) float32 {
	return l.ascent + l.descent + e.baseSize()*0.16
}

// drawLine paints one typeset line with its baseline at baselineY.
func (e *pdfExporter) drawLine(l *inlineLine, x, baselineY float32, align textAlign) {
	startX := x
	switch align {
	case alignCenter:
		startX = x + (e.availW()-l.width)/2
	case alignRight:
		startX = x + e.availW() - l.width
	}
	cx := startX
	for i := range l.atoms {
		a := &l.atoms[i]
		if a.space && a.text == "" {
			continue
		}
		if a.math != nil {
			e.drawMathLayout(a.math, cx, baselineY, a.color)
			cx += a.math.Width
			continue
		}
		pad := float32(0)
		if a.hasBg {
			pad = chunkPadding(a.size)
			e.cur.FillRoundRect(cx, baselineY-l.ascent+1, a.width, l.ascent+l.descent-2,
				max32(a.size*0.24, 1), a.bg)
		}
		if a.text != "" {
			e.cur.DrawText(e.be, e.fontName(a.st), cx+pad, baselineY, a.text, a.size, a.st, a.color)
		}
		if a.underline {
			e.cur.Line(cx+pad, baselineY+max32(a.size*0.16, 0.7), cx+pad+a.width-2*pad,
				baselineY+max32(a.size*0.16, 0.7), a.color, max32(a.size*0.05, 0.4))
		}
		if a.strike {
			y := baselineY - a.size*0.28
			e.cur.Line(cx+pad, y, cx+pad+a.width-2*pad, y, a.color, max32(a.size*0.05, 0.4))
		}
		cx += a.width
	}
}

// textAlign is the horizontal alignment of a paragraph or table cell.
type textAlign uint8

const (
	alignLeft textAlign = iota
	alignCenter
	alignRight
)

// drawMathLayout paints a tex display list at a pen position and baseline.
func (e *pdfExporter) drawMathLayout(lay *tex.Layout, x, baselineY float32, col rgb) {
	e.drawMathScaled(lay, x, baselineY, 1, col)
}

// ---------------------------------------------------------------------------
// Blocks

// drawParagraph typesets one paragraph block.
func (e *pdfExporter) drawParagraph(idx int) {
	in := e.doc.Inlines(idx)
	segs := make([]inlineSeg, 0, len(in))
	e.collectSegs(in, 0, len(in), inlineState{st: runRegular, color: e.pal.Text, sizeMul: 1}, &segs)
	if len(segs) == 0 {
		return
	}
	atoms := e.atomsFrom(segs)
	lines := e.buildLines(atoms, e.availW())
	for i := range lines {
		h := e.lineAdvance(&lines[i])
		e.ensureSpace(h)
		base := e.y + lines[i].ascent
		e.drawLine(&lines[i], e.contentX(), base, alignLeft)
		e.y += h
	}
	e.y += e.baseSize() * 0.62
}

// headingScale returns the font scale of a heading level.
func headingScale(level int) float32 {
	switch level {
	case 1:
		return 1.92
	case 2:
		return 1.5
	case 3:
		return 1.26
	case 4:
		return 1.1
	case 5:
		return 1.0
	default:
		return 0.92
	}
}

// drawHeading typesets a heading, records a bookmark and rules H1/H2.
func (e *pdfExporter) drawHeading(idx int) {
	b := e.doc.Raw().Block(idx)
	level := b.Level
	if level < 1 {
		level = 1
	} else if level > 6 {
		level = 6
	}
	scale := headingScale(level)
	size := e.baseSize() * scale
	st := inlineState{st: runBold, color: e.pal.Heading, sizeMul: scale}
	in := e.doc.Inlines(idx)
	segs := make([]inlineSeg, 0, len(in))
	e.collectSegs(in, 0, len(in), st, &segs)
	atoms := e.atomsFrom(segs)
	lines := e.buildLines(atoms, e.availW())

	before := size * 0.85
	if level == 1 {
		before = size * 0.3
	}
	// Keep a heading with at least two following lines: no orphan headings.
	need := before + float32(len(lines))*e.be.lineHeight(size) + e.baseSize()*2.4
	if e.y > e.margin+0.5 {
		e.ensureSpace(need)
	}
	e.y += before
	// Only H1–H3 become PDF bookmarks: deeper levels would bury the outline.
	if level <= 3 {
		title := strings.TrimSpace(inlineText(in, 0, len(in)))
		e.books = append(e.books, bookmark{level: level, title: title, page: len(e.pages) - 1, y: e.y})
	}
	for i := range lines {
		lines[i].ascent = e.be.ascent(size)
		lines[i].descent = e.be.descent(size)
		base := e.y + lines[i].ascent
		e.drawLine(&lines[i], e.contentX(), base, alignLeft)
		e.y += e.be.lineHeight(size)
	}
	if level <= 2 {
		ruleY := e.y + size*0.22
		thickness := float32(0.9)
		if level == 1 {
			thickness = 1.2
		}
		e.cur.FillRect(e.contentX(), ruleY, e.availW(), thickness, e.pal.Rule)
		e.y = ruleY + thickness + size*0.35
	} else {
		e.y += size * 0.3
	}
}

// drawRule paints a thematic break.
func (e *pdfExporter) drawRule() {
	e.ensureSpace(e.baseSize() * 2)
	e.y += e.baseSize() * 0.6
	e.cur.FillRect(e.contentX(), e.y, e.availW(), 0.9, e.pal.Rule)
	e.y += e.baseSize() * 1.1
}

// drawQuote renders a block quote, or the GitHub alert card it may be.
func (e *pdfExporter) drawQuote(idx, depth int) {
	b := e.doc.Raw().Block(idx)
	startY := e.y
	indentBefore := e.indent
	e.indent += e.baseSize() * 1.1
	if b.Alert != parser.NoAlert {
		e.drawAlert(idx, int(b.Alert), depth)
		e.indent = indentBefore
		return
	}
	e.renderBlocks(idx, depth+1)
	// The bar is painted after the body so its height is known.
	endY := e.y
	e.indent = indentBefore
	barX := indentBefore + e.margin + e.baseSize()*0.28
	e.cur.FillRect(barX, startY+1, max32(e.baseSize()*0.14, 1.1), max32(endY-startY-2, 1), e.pal.QuoteBar)
	e.y = endY + e.baseSize()*0.4
}

// drawAlert renders one GitHub alert card. The body is painted into a scratch
// canvas first so the card background lands behind the text instead of over it.
func (e *pdfExporter) drawAlert(idx, kind, depth int) {
	ap := e.pal.Alerts[alertRoleFor(uint8(kind))]
	size := e.baseSize()
	padX := size * 0.7
	padY := size * 0.5
	indentBefore := e.indent
	availW := e.availW()
	// An alert card paints atomically (its background is buffered behind the
	// text), so give it a fresh page rather than a sliver at the bottom.
	if e.remaining() < e.opts.PageSize.HeightPt*0.35 {
		e.newPage()
	}
	startY := e.y

	scratch := newCanvas(e.opts.PageSize.HeightPt)
	real := e.cur
	e.atomic++
	e.cur = scratch
	title := alertDisplayName(kind)
	titleBaseline := startY + padY + size*0.9
	scratch.DrawText(e.be, e.fontName(runBold), e.margin+indentBefore+padX+size*1.15, titleBaseline,
		title, size*0.78, runBold, ap.Title)
	e.indent = indentBefore + padX*2
	e.y = startY + padY + size*1.35
	e.renderBlocks(idx, depth+1)
	e.indent = indentBefore
	e.atomic--
	e.cur = real

	endY := e.y
	height := max32(endY-startY, size*1.6)
	e.cur.FillRoundRect(e.margin+indentBefore, startY, availW, height, 4, ap.Bg)
	e.cur.FillRect(e.margin+indentBefore, startY, max32(size*0.16, 1.4), height, ap.Accent)
	e.cur.buf.Write(scratch.bytes())
	e.cur.invalidateState()
	e.y = startY + height + size*0.5
}

// drawList renders a bullet or ordered list.
func (e *pdfExporter) drawList(idx, depth int) {
	b := e.doc.Raw().Block(idx)
	number := b.Number
	if number <= 0 {
		number = 1
	}
	for i := range e.doc.Raw().Children(idx) {
		if e.doc.Raw().Block(i).Kind != parser.Item {
			continue
		}
		marker := "•"
		if b.Ordered {
			marker = fmt.Sprintf("%d.", number)
			number++
		} else if e.bodyFace == nil {
			marker = "-"
		}
		e.drawItem(i, depth, number-1, marker, b.Ordered)
	}
	e.y += e.baseSize() * 0.3
}

// drawItem renders one list item with its marker.
func (e *pdfExporter) drawItem(idx, depth, number int, marker string, ordered bool) {
	b := e.doc.Raw().Block(idx)
	if marker == "" {
		marker = "•"
		if ordered {
			marker = fmt.Sprintf("%d.", number+1)
		}
		if !ordered && e.bodyFace == nil {
			marker = "-"
		}
	}
	label := marker
	size := e.baseSize()
	markerW := size * 1.25
	indentBefore := e.indent
	e.ensureSpace(e.be.lineHeight(size) * 1.6)
	startY := e.y
	e.indent += markerW

	if b.Task != parser.NoTask {
		box := size * 0.72
		by := startY + e.be.ascent(size)*0.72
		e.cur.StrokeRect(e.margin+indentBefore, by-box*0.82, box, box, e.pal.CheckboxBorder, 0.8)
		if b.Task == parser.Checked {
			e.cur.FillRect(e.margin+indentBefore, by-box*0.82, box, box, e.pal.CheckboxFill)
			x0 := e.margin + indentBefore + box*0.18
			y0 := by - box*0.45
			e.cur.Polyline([][2]float32{
				{x0, y0},
				{x0 + box*0.24, y0 + box*0.3},
				{x0 + box*0.62, y0 - box*0.28},
			}, e.pal.CheckboxMark, max32(size*0.09, 0.8), false)
		}
	} else {
		markerSize := size
		mw := e.be.advance(label, markerSize, runRegular)
		e.cur.DrawText(e.be, e.fontName(runRegular), e.margin+indentBefore+markerW-mw-size*0.35,
			startY+e.be.ascent(size), label, markerSize, runRegular, e.pal.Muted)
	}
	e.renderBlocks(idx, depth+1)
	e.indent = indentBefore
	e.y += e.baseSize() * 0.1
}

// drawFootnote renders a footnote definition.
func (e *pdfExporter) drawFootnote(idx, depth int) {
	b := e.doc.Raw().Block(idx)
	e.ensureSpace(e.be.lineHeight(e.baseSize()) * 2)
	size := e.baseSize() * 0.85
	e.cur.DrawText(e.be, e.fontName(runRegular), e.contentX(), e.y+e.be.ascent(size),
		"[^"+b.Label()+"]", size, runRegular, e.pal.Muted)
	e.y += e.be.lineHeight(size)
	e.indent += e.baseSize()
	e.renderBlocks(idx, depth+1)
	e.indent -= e.baseSize()
	e.y += e.baseSize() * 0.3
}

// drawStandaloneImage paints a paragraph that is only one image.
func (e *pdfExporter) drawStandaloneImage(idx int) bool {
	in := e.doc.Inlines(idx)
	if len(in) == 0 || in[0].Kind != parser.Image || in[0].Next != len(in) {
		return false
	}
	n := in[0]
	if !e.drawImageFile(n.Dest) {
		alt := inlineText(in, 1, n.Next)
		if alt == "" {
			alt = shortLabel(n.Dest)
		}
		e.ensureSpace(e.be.lineHeight(e.baseSize()) * 1.6)
		e.cur.DrawText(e.be, e.fontName(runRegular), e.contentX(), e.y+e.be.ascent(e.baseSize()),
			"["+alt+"]", e.baseSize(), runRegular, e.pal.Muted)
		e.y += e.be.lineHeight(e.baseSize()) + e.baseSize()*0.4
	}
	return true
}

// drawImageFile embeds and places a local image, returning false when the image
// cannot be embedded safely.
func (e *pdfExporter) drawImageFile(dest string) bool {
	if e.opts.BaseDir == "" {
		return false
	}
	if hasURIScheme(dest) {
		e.warnf("已跳过远程图片（PDF 导出仅嵌入本地图片）: %s", shortLabel(dest))
		return false
	}
	path, err := resolveLocalAsset(e.opts.BaseDir, dest)
	if err != nil {
		e.warnf("已跳过越界或不存在的本地图片: %s", shortLabel(dest))
		return false
	}
	img, ok := e.imageByPath[path]
	if !ok {
		img, err = e.w.addImageFile(path)
		if err != nil {
			e.warnf("PDF 无法嵌入该图片格式: %s", shortLabel(dest))
			return false
		}
		e.imageByPath[path] = img
		e.imageList = append(e.imageList, img)
	}
	wPt := float32(img.width)
	hPt := float32(img.height)
	if img.width <= 0 || img.height <= 0 {
		return false
	}
	// Fit images to the column: 1 px = 0.75 pt at most, never wider than the text.
	maxW := e.availW()
	if wPt > maxW {
		scale := maxW / wPt
		wPt *= scale
		hPt *= scale
	}
	e.ensureSpace(hPt + e.baseSize())
	e.cur.DrawImage(img.name, e.contentX()+(max32(e.availW()-wPt, 0))/2, e.y, wPt, hPt)
	e.y += hPt + e.baseSize()*0.8
	return true
}

// resolveLocalAsset guards a local image target against directory traversal.
func resolveLocalAsset(baseDir, dest string) (string, error) {
	return safeResolveAsset(baseDir, dest)
}
