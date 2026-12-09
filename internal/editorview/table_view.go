package editorview

import (
	"math"
	"unicode/utf8"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/geometry"
	"github.com/wmasfoe/md-editor/internal/table"
	"github.com/wmasfoe/md-editor/internal/typeset"
)

// Table grid geometry, in DIPs.
const (
	tableCellPadX      = 10.0
	tableCellPadY      = 6.0
	tableToolbarH      = 28.0
	tableToolbarBtnH   = 20.0
	tableMinColW       = 64.0
	tableMinColWNarrow = 48.0
	tableCacheCapacity = 128
)

// tableCacheKey identifies one laid-out table grid. Dark is deliberately absent:
// a theme switch repaints the cached grid with the new palette.
type tableCacheKey struct {
	contentRev uint64
	widthPx    int32
	fontSizeQ  uint16
	focused    bool
	activeRow  int
	activeCol  int
}

// tableToolbarAction is one button of the inline table toolbar.
type tableToolbarAction uint8

const (
	tableActionInsertRow tableToolbarAction = iota
	tableActionDeleteRow
	tableActionInsertCol
	tableActionDeleteCol
	tableActionAlignLeft
	tableActionAlignCenter
	tableActionAlignRight
	tableActionFormat
)

// tableToolbarButton is a laid-out toolbar button. Its rect is relative to the
// table card.
type tableToolbarButton struct {
	label  string
	action tableToolbarAction
	rect   ui.Rect
	active bool
}

// tableCellLayout is one laid-out cell of a GFM table grid.
type tableCellLayout struct {
	layout *CachedLayout
	// raw tells that the cell lays out its raw Markdown (the active cell), so
	// a rune index maps one to one onto source bytes; otherwise it lays out the
	// unescaped text and "\|" counts as one rune.
	displayedRaw bool
	raw          string
	display      string
	empty        bool
	srcStart     int
	srcEnd       int
	x, y, w, h   float32
	alignOffsetX float32
}

// tableLayout is a laid-out GFM table grid: column widths, row heights, the
// cells the pointer hits and the toolbar buttons a focused table shows.
type tableLayout struct {
	height, toolbarH     float32
	colWs                []float32
	rowHs                []float32
	cells                [][]*tableCellLayout
	buttons              []tableToolbarButton
	aligns               []table.Align
	activeRow, activeCol int
}

// tableCellAttr returns the shaping attributes of a table cell: bold for the
// header row, the table's monospace-free body face otherwise.
func tableCellAttr(fs, lineHeight float32, header bool) style.Attr {
	if header {
		return style.Of(style.FontSize(fs), style.FontWeight(style.Bold), style.LineHeight(lineHeight))
	}
	return style.Of(style.FontSize(fs), style.LineHeight(lineHeight))
}

// buildTableLayout lays a parsed table out at cardW DIPs wide: natural column
// widths distributed over the card, one CachedLayout per cell, row heights that
// hold the tallest cell, and the inline toolbar of a focused table.
func buildTableLayout(tbl *table.Table, cardW, fs, lineHeight float32, focused bool, activeR, activeC int) *tableLayout {
	cols := tbl.ColCount()
	rows := tbl.RowCount()
	lay := &tableLayout{
		aligns:    tbl.Aligns,
		activeRow: activeR,
		activeCol: activeC,
	}
	if focused {
		lay.toolbarH = tableToolbarH
	}
	if cols <= 0 || rows <= 0 {
		lay.height = lay.toolbarH
		return lay
	}

	// Natural width: the widest cell of the column at no wrap, at least
	// tableMinColW.
	nat := make([]float32, cols)
	total := float32(0)
	for c := range cols {
		widest := float32(0)
		for r := range rows {
			cell := tbl.Rows[r].Cells[c]
			text := cell.Text
			if text == "" {
				text = " "
			}
			if l := ui.ShapeText(text, tableCellAttr(fs, lineHeight, r == 0), 0); l != nil {
				widest = max(widest, l.Width)
			}
		}
		nat[c] = max(float32(tableMinColW), widest+2*tableCellPadX)
		total += nat[c]
	}
	if total <= 0 {
		total = 1
	}
	lay.colWs = make([]float32, cols)
	for c := range cols {
		if total <= cardW {
			lay.colWs[c] = nat[c] / total * cardW
		} else {
			// Compress proportionally with a floor, so a wide table stays
			// readable inside its card; the paint clip keeps any overflow in.
			lay.colWs[c] = max(float32(tableMinColWNarrow), nat[c]*cardW/total)
		}
	}

	singleLineH := float32(0)
	if l := ui.ShapeText(" ", tableCellAttr(fs, lineHeight, false), 0); l != nil {
		singleLineH = l.Height
	}
	lay.rowHs = make([]float32, rows)
	lay.cells = make([][]*tableCellLayout, rows)

	y := lay.toolbarH
	for r := range rows {
		x := float32(0)
		rowH := singleLineH + 2*tableCellPadY
		cells := make([]*tableCellLayout, cols)
		for c := range cols {
			cell := tbl.Rows[r].Cells[c]
			cl := &tableCellLayout{
				raw:      cell.Raw,
				srcStart: cell.SrcStart,
				srcEnd:   cell.SrcEnd,
				x:        x,
				y:        y,
				w:        lay.colWs[c],
			}
			cl.display = cell.Text
			if r == activeR && c == activeC {
				// The active cell shows its raw Markdown, so a rune index in it
				// maps one to one onto source bytes and IME preedit can be laid
				// over the cell without drifting.
				cl.display = cell.Raw
				cl.displayedRaw = true
			}
			if cl.display == "" {
				cl.display = " "
				cl.empty = true
			}
			innerW := max(float32(8), lay.colWs[c]-2*tableCellPadX)
			cl.layout = ShapeRichCached(
				[]ui.Span{{Text: cl.display}},
				tableCellAttr(fs, lineHeight, r == 0),
				ui.TextShape{Width: innerW},
			)
			switch tbl.Aligns[c] {
			case table.AlignCenter:
				cl.alignOffsetX = max(0, (innerW-cl.layout.Width)/2)
			case table.AlignRight:
				cl.alignOffsetX = max(0, innerW-cl.layout.Width)
			}
			rowH = max(rowH, cl.layout.Height+2*tableCellPadY)
			cells[c] = cl
			x += lay.colWs[c]
		}
		for c := range cells {
			cells[c].h = rowH
		}
		lay.rowHs[r] = rowH
		lay.cells[r] = cells
		y += rowH
	}
	lay.height = y

	if focused {
		lay.buttons = buildTableToolbar(activeC, lay.aligns)
	}
	return lay
}

// buildTableToolbar lays the eight inline buttons out from the card's left
// edge, highlighting the alignment button of the active column.
func buildTableToolbar(activeC int, aligns []table.Align) []tableToolbarButton {
	items := [...]struct {
		label  string
		action tableToolbarAction
	}{
		{"+行", tableActionInsertRow},
		{"−行", tableActionDeleteRow},
		{"+列", tableActionInsertCol},
		{"−列", tableActionDeleteCol},
		{"左", tableActionAlignLeft},
		{"中", tableActionAlignCenter},
		{"右", tableActionAlignRight},
		{"格式化", tableActionFormat},
	}
	cur := table.AlignNone
	if activeC >= 0 && activeC < len(aligns) {
		cur = aligns[activeC]
	}
	y := float32((tableToolbarH - tableToolbarBtnH) / 2)
	x := float32(6)
	buttons := make([]tableToolbarButton, 0, len(items))
	for _, it := range items {
		w := float32(0)
		if l := ui.ShapeText(it.label, style.Of(style.FontSize(12)), 0); l != nil {
			w = l.Width
		}
		b := tableToolbarButton{
			label:  it.label,
			action: it.action,
			rect:   ui.Rect{X: x, Y: y, W: w + 14, H: tableToolbarBtnH},
		}
		switch it.action {
		case tableActionAlignLeft:
			b.active = cur == table.AlignLeft
		case tableActionAlignCenter:
			b.active = cur == table.AlignCenter
		case tableActionAlignRight:
			b.active = cur == table.AlignRight
		}
		buttons = append(buttons, b)
		x += b.rect.W + 4
	}
	return buttons
}

// parsedTable parses the GFM table of a BlockTableRaw. It reports false for
// half-written input, which is drawn as the plain source card instead.
func (c *WYSIWYGCanvas) parsedTable(vb *typeset.VisualBlock) (*table.Table, bool) {
	if vb == nil || vb.Kind != typeset.BlockTableRaw {
		return nil, false
	}
	src := c.synDoc.Source()
	if vb.SrcStart < 0 || vb.SrcEnd > len(src) || vb.SrcStart >= vb.SrcEnd {
		return nil, false
	}
	return table.Parse(src, vb.SrcStart, vb.SrcEnd)
}

// tableCaretCell returns the row and column of the cell the caret is shown in.
//
// It starts from Table.CellAtOffset's nearest-cell rule and keeps a caret in the
// padding after a cell with that cell: the source range of an empty cell is zero
// wide, so the parser's "nearest cell to the right" would otherwise draw the
// caret in the next cell while typing still lands in the empty one.
func tableCaretCell(tbl *table.Table, caret int) (row, col int, ok bool) {
	if tbl == nil {
		return 0, 0, false
	}
	row, col, ok = tbl.CellAtOffset(caret)
	if !ok || col <= 0 || row < 0 || row >= tbl.RowCount() {
		return row, col, ok
	}
	cell := tbl.Rows[row].Cells[col]
	if caret < cell.SrcStart {
		return row, col - 1, true
	}
	return row, col, true
}

// activeTableCell returns the cell the caret sits in for block blockIdx.
func (c *WYSIWYGCanvas) activeTableCell(tbl *table.Table) (row, col int, ok bool) {
	return tableCaretCell(tbl, c.session.Selection().Head)
}

// tableLayoutFor returns the laid-out grid of block blockIdx, built on demand
// and cached by content, width, font size, focus and active cell.
func (c *WYSIWYGCanvas) tableLayoutFor(blockIdx int, vb *typeset.VisualBlock, tbl *table.Table, cardW float32) *tableLayout {
	fs := c.blockFontSize(vb)
	row, col, ok := c.activeTableCell(tbl)
	if !ok {
		row, col = -1, -1
	}
	key := tableCacheKey{
		contentRev: vb.ContentRev,
		widthPx:    int32(math.Round(float64(cardW))),
		fontSizeQ:  uint16(math.Round(float64(fs * 4))),
		focused:    c.blockFocused(blockIdx),
		activeRow:  row,
		activeCol:  col,
	}
	return c.tableCache.GetOrBuild(key, func() *tableLayout {
		return buildTableLayout(tbl, cardW, fs, float32(c.lineHeight), key.focused, key.activeRow, key.activeCol)
	})
}

// tableCardWidth returns the width of block blockIdx's table card.
func (c *WYSIWYGCanvas) tableCardWidth(blockIdx int) float32 {
	if blockIdx < 0 || blockIdx >= len(c.meta) {
		return max(float32(80), c.contentAvailWidth())
	}
	return max(float32(80), c.contentAvailWidth()-c.meta[blockIdx].indentX)
}

// tableBlockHeight returns the measured height of a parseable table block.
func (c *WYSIWYGCanvas) tableBlockHeight(blockIdx int, vb *typeset.VisualBlock) (float32, bool) {
	tbl, ok := c.parsedTable(vb)
	if !ok {
		return 0, false
	}
	lay := c.tableLayoutFor(blockIdx, vb, tbl, c.tableCardWidth(blockIdx))
	return lay.height, true
}

// cellAtContentPoint returns the cell under the content point (lx, ly) of block
// blockIdx, its coordinates relative to the table card.
func tableCellAtPoint(lay *tableLayout, lx, ly float32) *tableCellLayout {
	for r := range lay.cells {
		for c := range lay.cells[r] {
			cell := lay.cells[r][c]
			if lx < cell.x || lx > cell.x+cell.w || ly < cell.y || ly > cell.y+cell.h {
				continue
			}
			return cell
		}
	}
	return nil
}

// cellHit returns the source offset a point inside a cell maps to.
func tableCellHit(cell *tableCellLayout, lx, ly float32) int {
	clx := lx - cell.x - tableCellPadX - cell.alignOffsetX
	cly := ly - cell.y - tableCellPadY
	pos := cell.layout.PositionAt(clx, cly)
	return cell.srcOffForRune(pos.Index)
}

// unescapedPrefixRunes counts the runes raw[:n] shows once "\|" is unescaped.
func unescapedPrefixRunes(raw string, n int) int {
	n = max(0, min(n, len(raw)))
	count := 0
	for i := 0; i < n; {
		if raw[i] == '\\' && i+1 < len(raw) && raw[i+1] == '|' {
			count++
			i += 2
			continue
		}
		_, size := utf8.DecodeRuneInString(raw[i:])
		if size <= 0 {
			size = 1
		}
		i += size
		count++
	}
	return count
}

// rawByteForUnescapedRune returns the raw byte offset just past runeIdx runes of
// the unescaped text: the inverse of unescapedPrefixRunes.
func rawByteForUnescapedRune(raw string, runeIdx int) int {
	if runeIdx <= 0 {
		return 0
	}
	count, i := 0, 0
	for i < len(raw) {
		if count == runeIdx {
			return i
		}
		if raw[i] == '\\' && i+1 < len(raw) && raw[i+1] == '|' {
			count++
			i += 2
			continue
		}
		_, size := utf8.DecodeRuneInString(raw[i:])
		if size <= 0 {
			size = 1
		}
		i += size
		count++
	}
	return len(raw)
}

// runeIndexForSrc maps a source byte offset inside the cell to a rune index in
// the text the cell lays out.
func (cell *tableCellLayout) runeIndexForSrc(srcOff int) int {
	off := max(0, min(srcOff-cell.srcStart, len(cell.raw)))
	if cell.displayedRaw {
		return utf8.RuneCountInString(cell.raw[:off])
	}
	return unescapedPrefixRunes(cell.raw, off)
}

// srcOffForRune maps a rune index in the cell's laid-out text back to a source
// byte offset inside [SrcStart, SrcEnd].
func (cell *tableCellLayout) srcOffForRune(runeIdx int) int {
	if cell.displayedRaw {
		return cell.srcStart + runeToByteOffset(cell.raw, runeIdx)
	}
	return cell.srcStart + rawByteForUnescapedRune(cell.raw, runeIdx)
}

// tableCellContentRect returns the caret or selection rectangle of a table
// block in content coordinates, so the caret and the macOS IME candidate window
// sit exactly in the cell the caret is in.
func (c *WYSIWYGCanvas) tableCellContentRect(blockIdx int, fromSrc, toSrc int) (geometry.Rect, bool) {
	blocks := c.projector.Blocks()
	if blockIdx < 0 || blockIdx >= len(blocks) {
		return geometry.Rect{}, false
	}
	vb := &blocks[blockIdx]
	tbl, ok := c.parsedTable(vb)
	if !ok {
		return geometry.Rect{}, false
	}
	m := &c.meta[blockIdx]
	lay := c.tableLayoutFor(blockIdx, vb, tbl, c.tableCardWidth(blockIdx))
	row, col, ok := tableCaretCell(tbl, fromSrc)
	if !ok {
		return geometry.Rect{}, false
	}
	if row >= len(lay.cells) || col >= len(lay.cells[row]) {
		return geometry.Rect{}, false
	}
	cell := lay.cells[row][col]
	pos := ui.TextCaretPosition{Index: cell.runeIndexForSrc(fromSrc)}
	cx, cy, ch := cell.layout.CaretAt(pos)
	cw := float32(1)
	if toSrc > fromSrc {
		if row2, col2, ok2 := tableCaretCell(tbl, toSrc); ok2 && row2 == row && col2 == col {
			toRune := cell.runeIndexForSrc(toSrc)
			if rects := cell.layout.Selection(pos.Index, toRune); len(rects) > 0 {
				cx, cy, cw, ch = rects[0].X, rects[0].Y, rects[0].W, rects[0].H
			}
		}
	}
	if ch <= 0 {
		ch = c.baseFontSize() * float32(c.lineHeight)
	}
	topY := c.heights.PrefixSum(blockIdx)
	return geometry.Rect{
		X: float64(m.indentX + cell.x + tableCellPadX + cell.alignOffsetX + cx),
		Y: topY + float64(cell.y+tableCellPadY+cy),
		W: float64(max(cw, 1)),
		H: float64(ch),
	}, true
}

// tableHitTest maps a content point (lx, ly) of block blockIdx, relative to the
// block's card, to the source offset of the cell under it.
func (c *WYSIWYGCanvas) tableHitTest(blockIdx int, vb *typeset.VisualBlock, tbl *table.Table, lx, ly float32) (int, bool) {
	lay := c.tableLayoutFor(blockIdx, vb, tbl, c.tableCardWidth(blockIdx))
	cell := tableCellAtPoint(lay, lx, ly)
	if cell == nil {
		return 0, false
	}
	return tableCellHit(cell, lx, ly), true
}

// tableToolbarActionAt returns the toolbar button at a content point of block
// blockIdx, relative to the block's card.
func (c *WYSIWYGCanvas) tableToolbarActionAt(blockIdx int, lx, ly float32) (tableToolbarAction, bool) {
	blocks := c.projector.Blocks()
	if blockIdx < 0 || blockIdx >= len(blocks) || !c.blockFocused(blockIdx) {
		return 0, false
	}
	tbl, ok := c.parsedTable(&blocks[blockIdx])
	if !ok {
		return 0, false
	}
	lay := c.tableLayoutFor(blockIdx, &blocks[blockIdx], tbl, c.tableCardWidth(blockIdx))
	if lay.toolbarH <= 0 || ly < 0 || ly > lay.toolbarH {
		return 0, false
	}
	for _, b := range lay.buttons {
		if lx >= b.rect.X && lx <= b.rect.X+b.rect.W && ly >= b.rect.Y && ly <= b.rect.Y+b.rect.H {
			return b.action, true
		}
	}
	return 0, false
}

// drawTableBlock paints the GFM grid of a parsed table block. It reports false
// when the block does not parse, so the caller draws the plain source card.
func (c *WYSIWYGCanvas) drawTableBlock(p *ui.Painter, blockIdx int, vb *typeset.VisualBlock, cardRect ui.Rect, focused bool, selFrom, selTo int) bool {
	tbl, ok := c.parsedTable(vb)
	if !ok {
		return false
	}
	pal := &c.palette
	lay := c.tableLayoutFor(blockIdx, vb, tbl, cardRect.W)
	fs := c.blockFontSize(vb)

	p.Fill(cardRect, pal.TableRowBg, 6)
	p.Border(cardRect, pal.TableBorder, 1, 6)

	p.Clip(cardRect, 6, func() {
		// Row backgrounds: header, then zebra body rows.
		for r := range lay.cells {
			if len(lay.cells[r]) == 0 {
				continue
			}
			cell := lay.cells[r][0]
			bg := pal.TableRowBg
			if r == 0 {
				bg = pal.TableHeaderBg
			} else if r%2 == 0 {
				bg = pal.TableRowAltBg
			}
			if bg.IsSet() {
				p.Fill(ui.Rect{X: cardRect.X, Y: cardRect.Y + cell.y, W: cardRect.W, H: lay.rowHs[r]}, bg, 0)
			}
		}

		if focused {
			c.drawTableToolbar(p, blockIdx, lay, cardRect)
		}

		// Grid lines.
		gridTop := cardRect.Y + lay.toolbarH
		for r := 1; r < len(lay.cells); r++ {
			if len(lay.cells[r]) == 0 {
				continue
			}
			y := cardRect.Y + lay.cells[r][0].y
			p.Line(cardRect.X, y, cardRect.X+cardRect.W, y, 1, pal.TableBorder)
		}
		x := cardRect.X
		for c := 0; c+1 < len(lay.colWs); c++ {
			x += lay.colWs[c]
			p.Line(x, max(gridTop, cardRect.Y), x, cardRect.Y+lay.height, 1, pal.TableBorder)
		}

		// The active cell: a soft plate and a 2px ring, so the caret is
		// unmistakably inside it.
		if focused && lay.activeRow >= 0 && lay.activeRow < len(lay.cells) {
			if lay.activeCol >= 0 && lay.activeCol < len(lay.cells[lay.activeRow]) {
				cell := lay.cells[lay.activeRow][lay.activeCol]
				r := ui.Rect{X: cardRect.X + cell.x, Y: cardRect.Y + cell.y, W: cell.w, H: cell.h}
				if pal.TableCellFocusBg.IsSet() {
					p.Fill(r, pal.TableCellFocusBg, 2)
				}
				if pal.TableCellFocusRing.IsSet() {
					p.Border(r, pal.TableCellFocusRing, 2, 2)
				}
			}
		}

		// Cell text, its selection and an IME preedit over the active cell.
		for r := range lay.cells {
			for col := range lay.cells[r] {
				cell := lay.cells[r][col]
				color := pal.Text
				if r == 0 {
					color = pal.TableHeaderText
				}
				if !color.IsSet() {
					color = pal.Text
				}
				cellX := cardRect.X + cell.x + tableCellPadX + cell.alignOffsetX
				cellY := cardRect.Y + cell.y + tableCellPadY

				if selFrom < selTo && selTo > cell.srcStart && selFrom < cell.srcEnd {
					a := max(selFrom, cell.srcStart)
					z := min(selTo, cell.srcEnd)
					rA := cell.runeIndexForSrc(a)
					rZ := cell.runeIndexForSrc(z)
					for _, sr := range cell.layout.Selection(rA, rZ) {
						p.Fill(ui.Rect{X: cellX + sr.X, Y: cellY + sr.Y, W: max(sr.W, 2), H: sr.H}, pal.Selection, 2)
					}
				}

				cell.layout.Paint(p, []ui.Span{{Text: cell.display}}, cellX, cellY, color)
				active := focused && r == lay.activeRow && col == lay.activeCol
				c.drawTableCellComp(p, blockIdx, cell, cellX, cellY, fs, r == 0, active)
			}
		}
	})
	return true
}

// drawTableToolbar paints the inline toolbar of a focused table.
func (c *WYSIWYGCanvas) drawTableToolbar(p *ui.Painter, blockIdx int, lay *tableLayout, cardRect ui.Rect) {
	pal := &c.palette
	if pal.TableToolbarBg.IsSet() {
		p.Fill(ui.Rect{X: cardRect.X, Y: cardRect.Y, W: cardRect.W, H: lay.toolbarH}, pal.TableToolbarBg, 6)
	}
	p.Line(cardRect.X, cardRect.Y+lay.toolbarH, cardRect.X+cardRect.W, cardRect.Y+lay.toolbarH, 1, pal.TableToolbarBorder)
	for _, b := range lay.buttons {
		r := ui.Rect{X: cardRect.X + b.rect.X, Y: cardRect.Y + b.rect.Y, W: b.rect.W, H: b.rect.H}
		if c.tableButtonHovered(blockIdx, b) && pal.TableToolbarHoverBg.IsSet() {
			p.Fill(r, pal.TableToolbarHoverBg, 4)
		}
		if b.active {
			p.Fill(r, pal.Accent.Alpha(0.16), 4)
			p.Border(r, pal.Accent.Alpha(0.55), 1, 4)
		}
		l := ui.ShapeText(b.label, style.Of(style.FontSize(12)), 0)
		if l == nil {
			continue
		}
		p.Text(l, r.X+(r.W-l.Width)/2, r.Y+(r.H-l.Height)/2, pal.TableToolbarText)
	}
}

// drawTableCellComp overlays the active IME composition text, underlined, over
// the cell it replaces, so pinyin input inside a cell shows where the platform
// will commit it.
func (c *WYSIWYGCanvas) drawTableCellComp(p *ui.Painter, blockIdx int, cell *tableCellLayout, cellX, cellY, fs float32, header, active bool) {
	comp := c.session.Composition()
	if !comp.Active || c.compBlockIdx != blockIdx || comp.Text == "" {
		return
	}
	if comp.ReplaceFrom > cell.srcEnd || comp.ReplaceTo < cell.srcStart {
		return
	}
	pal := &c.palette
	fromSrc := max(comp.ReplaceFrom, cell.srcStart)
	toSrc := max(fromSrc, min(comp.ReplaceTo, cell.srcEnd))
	startRune := cell.runeIndexForSrc(fromSrc)
	endRune := cell.runeIndexForSrc(toSrc)
	sx, sy, sh := cell.layout.CaretAt(ui.TextCaretPosition{Index: startRune})
	rw := float32(0)
	if rects := cell.layout.Selection(startRune, max(startRune, endRune)); len(rects) > 0 {
		rw = rects[0].W
	}
	cl := ui.ShapeText(comp.Text, style.Of(style.FontSize(fs), style.Underline(true)), 0)
	if cl == nil {
		return
	}
	bg := pal.TableRowBg
	if header {
		bg = pal.TableHeaderBg
	}
	if active && pal.TableCellFocusBg.IsSet() {
		bg = pal.TableCellFocusBg
	}
	// Mask the raw text the preedit replaces, then show the preedit itself.
	p.Fill(ui.Rect{X: cellX + sx, Y: cellY + sy, W: max(rw, cl.Width), H: max(sh, cl.Height)}, bg, 0)
	p.Text(cl, cellX+sx, cellY+sy+(sh-cl.Height)/2, pal.Text)
}

// tableCaretContentRect returns the caret rectangle of the table block the
// caret is in, with an active IME preedit carried to its end.
func (c *WYSIWYGCanvas) tableCaretContentRect(blockIdx int) (geometry.Rect, bool) {
	sel := c.session.Selection()
	comp := c.session.Composition()
	src := sel.Head
	if comp.Active && c.compBlockIdx == blockIdx {
		src = max(src, comp.ReplaceTo)
	}
	r, ok := c.tableCellContentRect(blockIdx, src, src)
	if !ok {
		return geometry.Rect{}, false
	}
	if comp.Active && c.compBlockIdx == blockIdx && comp.Text != "" {
		blocks := c.projector.Blocks()
		fs := c.baseFontSize()
		if blockIdx >= 0 && blockIdx < len(blocks) {
			fs = c.blockFontSize(&blocks[blockIdx])
		}
		pre := comp.Text[:min(comp.SelEnd, len(comp.Text))]
		if l := ui.ShapeText(pre, style.Of(style.FontSize(fs)), 0); l != nil {
			r.X += float64(l.Width)
		}
	}
	return r, true
}

// moveTableVertical moves the caret one row up or down in the same column of the
// table it sits in, reporting whether it stayed inside the table. Above the
// header row and below the last row it reports false, so the plain vertical
// motion carries the caret out of the table.
func (c *WYSIWYGCanvas) moveTableVertical(caret, dir int) bool {
	blocks := c.projector.Blocks()
	bIdx := c.projector.BlockIndexAtSrc(caret)
	if bIdx < 0 || bIdx >= len(blocks) || blocks[bIdx].Kind != typeset.BlockTableRaw {
		return false
	}
	tbl, ok := c.parsedTable(&blocks[bIdx])
	if !ok {
		return false
	}
	row, col, ok := tableCaretCell(tbl, caret)
	if !ok {
		return false
	}
	next, ok := table.MoveVertical(tbl, row, col, dir)
	if !ok {
		return false
	}
	c.session.SetSelection(next)
	c.notifyUIOnly()
	return true
}

// runTableToolbarAction applies one inline toolbar command to the table at
// blockIdx as a single undoable transaction.
func (c *WYSIWYGCanvas) runTableToolbarAction(blockIdx int, action tableToolbarAction) bool {
	blocks := c.projector.Blocks()
	if blockIdx < 0 || blockIdx >= len(blocks) {
		return false
	}
	vb := &blocks[blockIdx]
	tbl, ok := c.parsedTable(vb)
	if !ok {
		return false
	}
	src := c.session.Text()
	row, col, ok := c.activeTableCell(tbl)
	if !ok {
		row, col = 0, 0
	}
	var (
		edit doc.ByteEdit
		sel  doc.Selection
		done bool
	)
	switch action {
	case tableActionInsertRow:
		edit, sel, done = table.InsertRow(src, tbl, row, true)
	case tableActionDeleteRow:
		edit, sel, done = table.DeleteRow(src, tbl, row)
	case tableActionInsertCol:
		edit, sel, done = table.InsertCol(src, tbl, col, true)
	case tableActionDeleteCol:
		edit, sel, done = table.DeleteCol(src, tbl, col)
	case tableActionAlignLeft:
		edit, sel, done = table.SetAlign(src, tbl, col, table.AlignLeft)
	case tableActionAlignCenter:
		edit, sel, done = table.SetAlign(src, tbl, col, table.AlignCenter)
	case tableActionAlignRight:
		edit, sel, done = table.SetAlign(src, tbl, col, table.AlignRight)
	case tableActionFormat:
		edit, sel, done = table.FormatTable(src, tbl, row, col)
	}
	if !done {
		return false
	}
	return c.cmd.applyEdits([]doc.ByteEdit{edit}, sel, doc.OriginCommand)
}

// updateTableHover tracks the table toolbar button under the pointer and
// repaints only when that changes, so the hover plate is cheap.
func (c *WYSIWYGCanvas) updateTableHover(ev ui.PointerEvent) {
	cp := c.viewport.ElementToContent(geometry.Point{X: float64(ev.X), Y: float64(ev.Y)})
	blockIdx, blockTop := c.heights.FindByOffset(cp.Y)
	blocks := c.projector.Blocks()
	on := false
	var action tableToolbarAction
	if blockIdx >= 0 && blockIdx < len(blocks) && blocks[blockIdx].Kind == typeset.BlockTableRaw {
		m := &c.meta[blockIdx]
		if a, ok := c.tableToolbarActionAt(blockIdx, float32(cp.X)-m.indentX, float32(cp.Y-blockTop)); ok {
			action, on = a, true
		}
	}
	if !on {
		blockIdx = -1
	}
	if c.hoverTableOn == on && c.hoverTableBlock == blockIdx && (!on || c.hoverTableAction == action) {
		return
	}
	c.hoverTableOn, c.hoverTableBlock, c.hoverTableAction = on, blockIdx, action
	if c.el != (ui.Element{}) {
		c.el.Repaint()
	}
}

// tableButtonHovered reports whether the pointer is over button b of table
// block blockIdx.
func (c *WYSIWYGCanvas) tableButtonHovered(blockIdx int, b tableToolbarButton) bool {
	return c.hoverTableOn && c.hoverTableBlock == blockIdx && c.hoverTableAction == b.action
}
