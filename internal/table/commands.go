package table

import (
	"github.com/wmasfoe/md-editor/internal/doc"
)

// The commands below are pure functions: they read a parsed table and return
// the edit that rewrites its region, with the selection to restore afterwards.
// When a command changes nothing, it reports false; when the caller must not
// touch the document at all, it returns a nil edit.
//
// Every edit replaces the whole table region [SrcStart, SrcEnd) with the
// table's canonical Markdown, so a row or column change reflows the table in
// one undoable step, and the returned selection is already in the coordinates
// of the edited document.

// NewTableMarkdown returns the Markdown of a new GFM table of cols columns and
// dataRows data rows, its header empty, and the offset of the caret that starts
// in the first header cell. cols below one becomes three, dataRows below one
// becomes two, and each line of the result carries quotePrefix.
func NewTableMarkdown(dataRows, cols int, quotePrefix string) (md string, firstCellCaret int) {
	if cols < 1 {
		cols = 3
	}
	if dataRows < 1 {
		dataRows = 2
	}
	aligns := make([]Align, cols)
	rows := make(grid, 0, dataRows+1)
	for r := 0; r <= dataRows; r++ {
		rows = append(rows, make([]string, cols))
	}
	text, spans := renderGrid(quotePrefix, aligns, rows)
	if len(spans) == 0 || len(spans[0]) == 0 {
		return text, 0
	}
	return text, spans[0][0].start
}

// MoveCell moves the caret one cell forward (delta +1, Tab) or back (delta -1,
// Shift+Tab) and selects the destination cell's text, a cell without text
// collapsing the caret.
//
// At the table's last cell Tab appends an empty data row: the returned edit
// adds it and the caret starts in the new row's first cell. From the first cell
// Shift+Tab reports false, so the caller can leave the table.
func MoveCell(src string, t *Table, row, col int, delta int) (*doc.ByteEdit, doc.Selection, bool) {
	if delta != 1 && delta != -1 {
		return nil, doc.Selection{}, false
	}
	if !validTable(src, t) || row < 0 || row >= len(t.Rows) || col < 0 || col >= len(t.Aligns) {
		return nil, doc.Selection{}, false
	}
	cols := len(t.Aligns)
	if delta == 1 {
		if next, ok := cellAt(t, row, col+1); ok {
			return nil, selectCell(next), true
		}
		if row+1 < len(t.Rows) {
			if next, ok := cellAt(t, row+1, 0); ok {
				return nil, selectCell(next), true
			}
		}
		// The last cell: append an empty data row and start its first cell.
		g, ok := gridOf(t)
		if !ok {
			return nil, doc.Selection{}, false
		}
		g = append(g, make([]string, cols))
		text, spans := renderGrid(t.QuotePrefix, t.Aligns, g)
		edit, changed := replaceTable(src, t, text)
		if !changed {
			return nil, doc.Selection{}, false
		}
		return &edit, spans[len(g)-1][0].caretStart(t.SrcStart), true
	}
	if row == 0 && col == 0 {
		return nil, doc.Selection{}, false
	}
	if col > 0 {
		prev, ok := cellAt(t, row, col-1)
		if !ok {
			return nil, doc.Selection{}, false
		}
		return nil, selectCellBackward(prev), true
	}
	prev, ok := cellAt(t, row-1, cols-1)
	if !ok {
		return nil, doc.Selection{}, false
	}
	return nil, selectCellBackward(prev), true
}

// MoveVertical moves the selection to the cell above (dir -1) or below (dir +1)
// in the same column, over the delimiter row, and selects its text. It reports
// false above the header row and below the last row.
func MoveVertical(t *Table, row, col int, dir int) (doc.Selection, bool) {
	if t == nil || (dir != -1 && dir != 1) {
		return doc.Selection{}, false
	}
	if row < 0 || row >= len(t.Rows) || col < 0 || col >= len(t.Aligns) {
		return doc.Selection{}, false
	}
	next, ok := cellAt(t, row+dir, col)
	if !ok {
		return doc.Selection{}, false
	}
	return selectCell(next), true
}

// InsertRow inserts an empty data row above atRow, or below it when below is
// true, and puts the caret in its first cell.
//
// No row may go above the header: a request to insert above row 0 inserts the
// row below the header instead, as row 1.
func InsertRow(src string, t *Table, atRow int, below bool) (doc.ByteEdit, doc.Selection, bool) {
	if !validTable(src, t) || atRow < 0 || atRow >= len(t.Rows) {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	g, ok := gridOf(t)
	if !ok {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	at := atRow
	if below {
		at++
	}
	if at == 0 {
		at = 1
	}
	rows := make(grid, 0, len(g)+1)
	rows = append(rows, g[:at]...)
	rows = append(rows, make([]string, len(t.Aligns)))
	rows = append(rows, g[at:]...)
	text, spans := renderGrid(t.QuotePrefix, t.Aligns, rows)
	edit, changed := replaceTable(src, t, text)
	if !changed {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	return edit, spans[at][0].caretStart(t.SrcStart), true
}

// DeleteRow deletes the data row at row and puts the caret in the first cell of
// the row that takes its place, or of the row above when it was the last. The
// header row is protected: row 0 reports false.
func DeleteRow(src string, t *Table, row int) (doc.ByteEdit, doc.Selection, bool) {
	if !validTable(src, t) || row <= 0 || row >= len(t.Rows) {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	g, ok := gridOf(t)
	if !ok {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	g = append(g[:row], g[row+1:]...)
	text, spans := renderGrid(t.QuotePrefix, t.Aligns, g)
	edit, changed := replaceTable(src, t, text)
	if !changed {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	cur := row
	if cur >= len(g) {
		cur = len(g) - 1
	}
	return edit, spans[cur][0].caretStart(t.SrcStart), true
}

// InsertCol inserts an empty, unaligned column left of atCol, or right of it
// when right is true. The caret starts in the new column's header cell.
func InsertCol(src string, t *Table, atCol int, right bool) (doc.ByteEdit, doc.Selection, bool) {
	if !validTable(src, t) || atCol < 0 || atCol >= len(t.Aligns) {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	g, ok := gridOf(t)
	if !ok {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	at := atCol
	if right {
		at++
	}
	cols := len(t.Aligns) + 1
	for r := range g {
		row := make([]string, 0, cols)
		row = append(row, g[r][:at]...)
		row = append(row, "")
		row = append(row, g[r][at:]...)
		g[r] = row
	}
	aligns := make([]Align, 0, cols)
	aligns = append(aligns, t.Aligns[:at]...)
	aligns = append(aligns, AlignNone)
	aligns = append(aligns, t.Aligns[at:]...)
	text, spans := renderGrid(t.QuotePrefix, aligns, g)
	edit, changed := replaceTable(src, t, text)
	if !changed {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	return edit, spans[0][at].caretStart(t.SrcStart), true
}

// DeleteCol deletes the column at col and puts the caret in the header cell of
// the column that takes its place, or of the column to its left when it was the
// last. The last remaining column is protected: a table needs one, so it
// reports false.
func DeleteCol(src string, t *Table, col int) (doc.ByteEdit, doc.Selection, bool) {
	if !validTable(src, t) || len(t.Aligns) <= 1 || col < 0 || col >= len(t.Aligns) {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	g, ok := gridOf(t)
	if !ok {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	for r := range g {
		g[r] = append(g[r][:col], g[r][col+1:]...)
	}
	aligns := append(t.Aligns[:col:col], t.Aligns[col+1:]...)
	text, spans := renderGrid(t.QuotePrefix, aligns, g)
	edit, changed := replaceTable(src, t, text)
	if !changed {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	cur := col
	if cur >= len(aligns) {
		cur = len(aligns) - 1
	}
	return edit, spans[0][cur].caretEnd(t.SrcStart), true
}

// SetAlign aligns the column at col and puts the caret at the end of its header
// cell. Setting the alignment a column already has reports false.
func SetAlign(src string, t *Table, col int, align Align) (doc.ByteEdit, doc.Selection, bool) {
	if align > AlignRight || !validTable(src, t) || col < 0 || col >= len(t.Aligns) {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	if t.Aligns[col] == align {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	g, ok := gridOf(t)
	if !ok {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	aligns := make([]Align, len(t.Aligns))
	copy(aligns, t.Aligns)
	aligns[col] = align
	text, spans := renderGrid(t.QuotePrefix, aligns, g)
	edit, changed := replaceTable(src, t, text)
	if !changed {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	return edit, spans[0][col].caretEnd(t.SrcStart), true
}

// CycleAlign steps the column at col through AlignNone, AlignLeft, AlignCenter,
// AlignRight and back to AlignNone.
func CycleAlign(src string, t *Table, col int) (doc.ByteEdit, doc.Selection, bool) {
	if t == nil || col < 0 || col >= len(t.Aligns) {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	return SetAlign(src, t, col, (t.Aligns[col]+1)%4)
}

// SetCell replaces the text of the cell at (row, col) with rawText, escaped by
// EscapeCellContent, reflows the table, and puts the caret at the cell's end.
func SetCell(src string, t *Table, row, col int, rawText string) (doc.ByteEdit, doc.Selection, bool) {
	if !validTable(src, t) || row < 0 || row >= len(t.Rows) || col < 0 || col >= len(t.Aligns) {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	g, ok := gridOf(t)
	if !ok {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	g[row][col] = EscapeCellContent(rawText)
	text, spans := renderGrid(t.QuotePrefix, t.Aligns, g)
	edit, changed := replaceTable(src, t, text)
	if !changed {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	return edit, spans[row][col].caretEnd(t.SrcStart), true
}

// FormatTable rewrites the table as canonical Markdown and keeps the caret at
// the end of the cell at (curRow, curCol). An already canonical table reports
// false.
func FormatTable(src string, t *Table, curRow, curCol int) (doc.ByteEdit, doc.Selection, bool) {
	if !validTable(src, t) {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	g, ok := gridOf(t)
	if !ok {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	text, spans := renderGrid(t.QuotePrefix, t.Aligns, g)
	edit, changed := replaceTable(src, t, text)
	if !changed {
		return doc.ByteEdit{}, doc.Selection{}, false
	}
	if curRow < 0 || curRow >= len(spans) {
		curRow = 0
	}
	if curCol < 0 || curCol >= len(spans[curRow]) {
		curCol = 0
	}
	return edit, spans[curRow][curCol].caretEnd(t.SrcStart), true
}

// gridOf copies the table's cells into a mutable grid, padding and trimming
// rows whose cell count disagrees with the column count.
func gridOf(t *Table) (grid, bool) {
	if t == nil || len(t.Aligns) == 0 || len(t.Rows) == 0 {
		return nil, false
	}
	cols := len(t.Aligns)
	g := make(grid, 0, len(t.Rows))
	for _, row := range t.Rows {
		cells := make([]string, cols)
		for c := 0; c < cols && c < len(row.Cells); c++ {
			cells[c] = row.Cells[c].Raw
		}
		g = append(g, cells)
	}
	return g, true
}

// validTable reports whether the table's region lies inside src and the table
// has a column and a header row.
func validTable(src string, t *Table) bool {
	return t != nil && len(t.Aligns) > 0 && len(t.Rows) > 0 &&
		t.SrcStart >= 0 && t.SrcEnd >= t.SrcStart && t.SrcEnd <= len(src)
}

// replaceTable returns the edit that writes text over the table's region, and
// false when the region already reads so.
func replaceTable(src string, t *Table, text string) (doc.ByteEdit, bool) {
	if src[t.SrcStart:t.SrcEnd] == text {
		return doc.ByteEdit{}, false
	}
	return doc.ByteEdit{Start: t.SrcStart, End: t.SrcEnd, Text: text}, true
}

// cellAt returns the cell at (row, col), a row shorter than the column count
// reading as empty cells after its last one.
func cellAt(t *Table, row, col int) (Cell, bool) {
	if t == nil || row < 0 || row >= len(t.Rows) || col < 0 || col >= len(t.Aligns) {
		return Cell{}, false
	}
	cells := t.Rows[row].Cells
	if col >= len(cells) {
		end := t.Rows[row].LineEnd
		return Cell{SrcStart: end, SrcEnd: end}, true
	}
	return cells[col], true
}

// selectCell selects a cell's editable text.
func selectCell(c Cell) doc.Selection {
	return doc.Selection{Anchor: c.SrcStart, Head: c.SrcEnd}
}

// selectCellBackward selects a cell's text, its head before its anchor, so that
// another Shift+Tab extends the selection back.
func selectCellBackward(c Cell) doc.Selection {
	return doc.Selection{Anchor: c.SrcEnd, Head: c.SrcStart}
}

// caretStart returns a collapsed caret at the start of a cell's text, which
// begins at base in the edited document.
func (s cellSpan) caretStart(base int) doc.Selection {
	at := base + s.start
	return doc.Selection{Anchor: at, Head: at}
}

// caretEnd returns a collapsed caret at the end of a cell's text, which begins
// at base in the edited document.
func (s cellSpan) caretEnd(base int) doc.Selection {
	at := base + s.end
	return doc.Selection{Anchor: at, Head: at}
}
