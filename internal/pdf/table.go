package pdf

import (
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/table"
)

// tableRow is one laid-out table row: the wrapped lines of every cell plus the
// row's total height.
type tableRow struct {
	header bool
	lines  [][]inlineLine
	height float32
}

// drawTable renders a GFM table with water-filled column widths, a repeating
// header row across page breaks, alignment, zebra striping and cell borders.
func (e *pdfExporter) drawTable(idx int) {
	b := e.doc.Raw().Block(idx)
	tbl, ok := table.Parse(e.doc.Source(), b.Start, b.End)
	if !ok || tbl == nil || len(tbl.Rows) == 0 {
		e.warnf("表格解析失败，已跳过（块 #%d）", idx)
		return
	}
	cols := tbl.ColCount()
	if cols <= 0 {
		return
	}
	size := e.baseSize() * 0.9
	padX := size * 0.55
	padY := size * 0.36

	// Measure every cell at full width to size the columns.
	atomsByRow := make([][][]inlineAtom, len(tbl.Rows))
	minW := make([]float32, cols)
	prefW := make([]float32, cols)
	for r := range tbl.Rows {
		atomsByRow[r] = make([][]inlineAtom, cols)
		row := tbl.Rows[r]
		for c := 0; c < cols; c++ {
			raw := ""
			if c < len(row.Cells) {
				raw = row.Cells[c].Raw
			}
			segs := e.cellSegs(raw, row.Header)
			atoms := e.atomsFrom(segs)
			atomsByRow[r][c] = atoms
			var full float32
			for _, a := range atoms {
				minW[c] = max32(minW[c], a.width)
				full += a.width
			}
			prefW[c] = max32(prefW[c], full)
		}
	}
	for c := 0; c < cols; c++ {
		if minW[c] <= 0 {
			minW[c] = size
		}
		if prefW[c] < minW[c] {
			prefW[c] = minW[c]
		}
	}
	widths := distributeColumns(prefW, minW, e.availW(), padX*2)
	aligns := make([]textAlign, cols)
	for c := 0; c < cols && c < len(tbl.Aligns); c++ {
		switch tbl.Aligns[c] {
		case table.AlignCenter:
			aligns[c] = alignCenter
		case table.AlignRight:
			aligns[c] = alignRight
		}
	}

	// Lay out each row's cells at the resolved column widths.
	rows := make([]tableRow, len(tbl.Rows))
	for r := range tbl.Rows {
		row := tbl.Rows[r]
		tr := tableRow{header: row.Header, lines: make([][]inlineLine, cols)}
		var maxH float32
		for c := 0; c < cols; c++ {
			inner := max32(widths[c]-2*padX, size)
			tr.lines[c] = e.buildLines(atomsByRow[r][c], inner)
			var h float32
			for i := range tr.lines[c] {
				h += e.lineAdvance(&tr.lines[c][i])
			}
			if len(tr.lines[c]) == 0 {
				h = e.be.lineHeight(size)
			}
			maxH = max32(maxH, h)
		}
		tr.height = maxH + 2*padY
		rows[r] = tr
	}

	headerIdx := -1
	if rows[0].header {
		headerIdx = 0
	}
	e.ensureSpace(rows[0].height + e.baseSize())
	paint := func(r int) {
		e.paintTableRow(rows[r], r, widths, aligns, padX, padY)
	}
	for r := 0; r < len(rows); r++ {
		if r > 0 && e.remaining() < rows[r].height {
			e.newPage()
			if headerIdx == 0 {
				e.paintTableRow(rows[0], 0, widths, aligns, padX, padY)
			}
		}
		paint(r)
	}
	e.y += e.baseSize() * 0.75
}

// paintTableRow paints backgrounds, cell text and grid lines for one row.
func (e *pdfExporter) paintTableRow(row tableRow, rowIdx int, widths []float32, aligns []textAlign, padX, padY float32) {
	size := e.baseSize() * 0.9
	x0 := e.contentX()
	top := e.y
	height := row.height

	bg := e.pal.TableRowBg
	textColor := e.pal.Text
	if row.header {
		bg = e.pal.TableHeaderBg
		textColor = e.pal.TableHeaderText
	} else if rowIdx%2 == 0 {
		bg = e.pal.TableAltBg
	}
	e.cur.FillRect(x0, top, sumWidths(widths), height, bg)

	var cx float32 = x0
	for c := range widths {
		inner := max32(widths[c]-2*padX, size)
		align := alignLeft
		if c < len(aligns) {
			align = aligns[c]
		}
		cursor := top + padY
		for i := range row.lines[c] {
			line := &row.lines[c][i]
			base := cursor + line.ascent
			e.drawCellLine(line, cx+padX, base, inner, align, textColor)
			cursor += e.lineAdvance(line)
		}
		cx += widths[c]
	}

	// Grid: vertical separators plus a horizontal rule under each row.
	border := e.pal.TableBorder
	e.cur.FillRect(x0, top+height-0.7, sumWidths(widths), 0.7, border)
	var vx float32 = x0
	for c := 0; c < len(widths)-1; c++ {
		vx += widths[c]
		e.cur.FillRect(vx-0.35, top, 0.7, height, border)
	}
	e.y = top + height
}

// drawCellLine paints one cell line at the given alignment.
func (e *pdfExporter) drawCellLine(line *inlineLine, x, baseline, width float32, align textAlign, color rgb) {
	startX := x
	switch align {
	case alignCenter:
		startX = x + (width-line.width)/2
	case alignRight:
		startX = x + width - line.width
	}
	cursor := startX
	for i := range line.atoms {
		a := &line.atoms[i]
		if a.math != nil {
			e.drawMathLayout(a.math, cursor, baseline, color)
			cursor += a.math.Width
			continue
		}
		col := a.color
		if col == (rgb{}) {
			col = color
		}
		if a.hasBg {
			pad := chunkPadding(a.size)
			e.cur.FillRoundRect(cursor, baseline-line.ascent+1, a.width, line.ascent+line.descent-2,
				max32(a.size*0.24, 1), a.bg)
			e.cur.DrawText(e.be, e.fontName(a.st), cursor+pad, baseline, a.text, a.size, a.st, a.color)
			cursor += a.width
			continue
		}
		e.cur.DrawText(e.be, e.fontName(a.st), cursor, baseline, a.text, a.size, a.st, col)
		cursor += a.width
	}
}

// cellSegs collects inline segments for one table cell's raw Markdown.
func (e *pdfExporter) cellSegs(raw string, header bool) []inlineSeg {
	if raw == "" {
		return nil
	}
	sub := syntax.New()
	sub.Set(raw)
	rawDoc := sub.Raw()
	st := inlineState{st: runRegular, color: e.pal.Text, sizeMul: 1}
	if header {
		st.st = runBold
		st.color = e.pal.TableHeaderText
	}
	for i := 1; i < rawDoc.Len(); i++ {
		b := rawDoc.Block(i)
		if b.Kind != parser.Paragraph && b.Kind != parser.Heading {
			return []inlineSeg{{text: table.EscapeCellContent(raw), st: st.st, size: e.baseSize() * 0.9, color: st.color}}
		}
		segs := make([]inlineSeg, 0, 8)
		e.collectSegs(sub.Inlines(i), 0, len(sub.Inlines(i)), st, &segs)
		return segs
	}
	return []inlineSeg{{text: table.EscapeCellContent(raw), st: st.st, size: e.baseSize() * 0.9, color: st.color}}
}

// sumWidths adds a column width list.
func sumWidths(w []float32) float32 {
	var total float32
	for _, v := range w {
		total += v
	}
	return total
}

// distributeColumns water-fills the available width across columns: preferred
// widths when everything fits, minimum widths when nothing does, and a
// proportional blend in between.
func distributeColumns(pref, minW []float32, avail, pad float32) []float32 {
	n := len(pref)
	out := make([]float32, n)
	if n == 0 {
		return out
	}
	if avail <= 0 {
		return out
	}
	var sumPref, sumMin float32
	for i := 0; i < n; i++ {
		p := pref[i] + pad
		m := minW[i] + pad
		if m > p {
			p = m
		}
		out[i] = p
		sumPref += p
		sumMin += m
	}
	switch {
	case sumPref <= avail:
		scale := avail / sumPref
		for i := 0; i < n; i++ {
			out[i] *= scale
		}
	case sumMin >= avail:
		scale := avail / sumMin
		for i := 0; i < n; i++ {
			out[i] = (minW[i] + pad) * scale
		}
	default:
		flex := sumPref - sumMin
		extra := avail - sumMin
		for i := 0; i < n; i++ {
			m := minW[i] + pad
			share := extra
			if flex > 0 {
				share = extra * (out[i] - m) / flex
			}
			out[i] = m + share
		}
	}
	// Never emit a degenerate column.
	for i := 0; i < n; i++ {
		if out[i] < pad+2 {
			out[i] = pad + 2
		}
	}
	return out
}
