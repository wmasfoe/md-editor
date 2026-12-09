// Package table implements Inkpoint's zero-UI GFM pipe table engine: parsing a
// table block out of a document's UTF-8 source, CJK aware formatting, and the
// Typora style editing commands as pure functions that return doc.ByteEdit and
// doc.Selection values for the caller to apply.
//
// A table is parsed out of one source region [blockStart, blockEnd). Parse
// records the exact byte range of every cell, so a caller can map a caret to a
// cell, or replace only [Table.SrcStart, Table.SrcEnd) with Table.Format's
// output without disturbing the lines around it.
//
// The package is [零 UI]: it imports the standard library and internal/doc
// only, never a MyGo GUI package.
package table

import (
	"sort"
	"strings"
	"unicode"
)

// Align is how a table's column aligns its cells.
type Align uint8

// Column alignments, matching the GFM delimiter row markers.
const (
	// AlignNone is a column without markers: ---.
	AlignNone Align = iota
	// AlignLeft is :---.
	AlignLeft
	// AlignCenter is :---:.
	AlignCenter
	// AlignRight is ---:.
	AlignRight
)

var alignNames = [...]string{"none", "left", "center", "right"}

// String returns the alignment's name.
func (a Align) String() string {
	if int(a) < len(alignNames) {
		return alignNames[a]
	}
	return "unknown"
}

// minWidth returns the narrowest delimiter cell that carries the alignment's
// markers: three dashes, plus one byte per colon.
func (a Align) minWidth() int {
	switch a {
	case AlignLeft, AlignRight:
		return 4
	case AlignCenter:
		return 5
	default:
		return 3
	}
}

// delimiterCell renders the column's delimiter cell in a column of the given
// width, filling with dashes so the row's pipes line up with the other rows.
func (a Align) delimiterCell(width int) string {
	left := a == AlignLeft || a == AlignCenter
	right := a == AlignRight || a == AlignCenter
	dashes := width
	if left {
		dashes--
	}
	if right {
		dashes--
	}
	if dashes < 3 {
		dashes = 3
	}
	var b strings.Builder
	b.Grow(dashes + 2)
	if left {
		b.WriteByte(':')
	}
	b.WriteString(strings.Repeat("-", dashes))
	if right {
		b.WriteByte(':')
	}
	return b.String()
}

// Cell is one cell of a table row.
type Cell struct {
	// Raw is the cell's Markdown exactly as written, without the outer pipes
	// and their single space of padding: inline syntax and \| escapes are
	// preserved.
	Raw string
	// Text is Raw with \| unescaped to |, for width estimation and plain text
	// display.
	Text string
	// SrcStart is the offset of the cell's editable text in the whole source,
	// its leading padding excluded.
	SrcStart int
	// SrcEnd is the offset just past the cell's editable text, its trailing
	// padding excluded.
	SrcEnd int
}

// Row is one row of a table.
type Row struct {
	// Header tells the table's header row.
	Header bool
	// Cells holds one cell per column.
	Cells []Cell
	// LineStart is the offset of the row's line in the source, its outer quote
	// prefix included.
	LineStart int
	// LineEnd is the offset of the row's line end, the \r or \n excluded.
	LineEnd int
}

// Table is a parsed GFM pipe table.
type Table struct {
	// SrcStart is the offset where the table block starts: the first byte of
	// the header row's line, its quote prefix included.
	SrcStart int
	// SrcEnd is the offset where the table block ends: the end of the last
	// row's line, its quote prefix included, the line terminator excluded.
	SrcEnd int
	// QuotePrefix is the outer block quote and indentation prefix the rows
	// share, as in "", "> " or "> > ".
	QuotePrefix string
	// Aligns holds one alignment per column; it always has at least one entry.
	Aligns []Align
	// Rows holds the header row first (Header true), then the data rows. The
	// delimiter row is not a row of the table.
	Rows []Row
}

// ColCount returns the table's number of columns.
func (t *Table) ColCount() int {
	if t == nil {
		return 0
	}
	return len(t.Aligns)
}

// RowCount returns the table's number of rows, the header included.
func (t *Table) RowCount() int {
	if t == nil {
		return 0
	}
	return len(t.Rows)
}

// CellAtOffset maps a source byte offset to the cell that holds it.
//
// An offset on the delimiter row, on a line that is not a row of the table, or
// outside the table reports ok false. An offset in a row's padding, on one of
// its pipes, or in its quote prefix maps to the nearest cell of that row, so a
// caret anywhere on a row always resolves to a cell. A cell padded in after a
// row's last one shares its offset with the end of the cell before it, which
// then wins.
func (t *Table) CellAtOffset(srcOff int) (row, col int, ok bool) {
	if t == nil {
		return 0, 0, false
	}
	for r := range t.Rows {
		line := &t.Rows[r]
		if srcOff < line.LineStart || srcOff > line.LineEnd {
			continue
		}
		best := len(line.Cells) - 1
		for c := range line.Cells {
			cell := &line.Cells[c]
			if srcOff >= cell.SrcStart && srcOff <= cell.SrcEnd {
				return r, c, true
			}
			if cell.SrcStart > srcOff {
				best = c
				break
			}
		}
		// In the padding before the first cell, between cells, or after the
		// last cell: nearest cell to the right, else the last one.
		return r, best, true
	}
	return 0, 0, false
}

// Parse parses the GFM pipe table that fills [blockStart, blockEnd) of src.
//
// The block may carry an outer block quote prefix on its lines ("> ", "> > "),
// with or without outer pipes, with CRLF, LF or CR line endings, with escaped
// \| and with pipes inside code spans. Data rows with more cells than the
// header are trimmed and rows with fewer are padded with empty cells.
//
// It reports false when the block holds no delimiter row under a header row
// with the same number of cells, when there is no column at all, or when the
// offsets are outside src.
func Parse(src string, blockStart, blockEnd int) (*Table, bool) {
	if blockStart < 0 {
		blockStart = 0
	}
	if blockEnd > len(src) {
		blockEnd = len(src)
	}
	if blockStart >= blockEnd {
		return nil, false
	}

	// A block may start past the quote prefix of its first line (a block quote
	// table's block starts after "> "): read the whole line anyway, so the rows
	// share one prefix and SrcStart is a line start.
	first := lineStartIndex(src, blockStart)
	content, indent := scanPrefix(src, first)
	if content < blockStart {
		// The block starts after something that is no line prefix, a list
		// bullet say: its rows could not be written back with one shared
		// prefix, so it is no table.
		return nil, false
	}
	if indent >= 4 {
		// Four columns in is indented code, not a table.
		return nil, false
	}
	quote := src[first:content]

	type lineSpan struct{ start, end int }
	lines := make([]lineSpan, 0, 8)
	for start := first; start < blockEnd; {
		end := lineEndIndex(src, start)
		lines = append(lines, lineSpan{start: start, end: end})
		next := nextLineStart(src, end)
		if next <= start {
			break
		}
		start = next
	}
	if len(lines) < 2 {
		return nil, false
	}

	header := lines[0]
	headerText := src[content:header.end]
	headerCells := splitRowCells(headerText)
	if len(headerCells) == 0 {
		return nil, false
	}

	delim := lines[1]
	delimStart, delimIndent := scanPrefix(src, delim.start)
	if delimIndent >= 4 {
		// The delimiter row is indented code, not a row: no table.
		return nil, false
	}
	delimText := src[delimStart:delim.end]
	aligns, ok := parseAligns(delimText)
	if !ok || len(aligns) != len(headerCells) {
		return nil, false
	}
	// Without a pipe the two lines are a heading and its underline, not a
	// table: "a" over "---" is a setext heading.
	if !strings.ContainsRune(headerText, '|') && !strings.ContainsRune(delimText, '|') {
		return nil, false
	}

	cols := len(aligns)
	t := &Table{
		SrcStart:    first,
		QuotePrefix: quote,
		Aligns:      aligns,
		Rows:        make([]Row, 0, len(lines)-1),
	}
	t.Rows = append(t.Rows, makeRow(src, header.start, header.end, content, true, cols))
	for _, line := range lines[2:] {
		cs, indent := scanPrefix(src, line.start)
		if isBlank(src[cs:line.end]) {
			// An empty line ends the table.
			break
		}
		if indent >= 4 {
			// A row four columns in is indented code, where the table ends.
			break
		}
		t.Rows = append(t.Rows, makeRow(src, line.start, line.end, cs, false, cols))
	}

	t.SrcEnd = t.Rows[len(t.Rows)-1].LineEnd
	if t.SrcEnd < delim.end {
		// A table of a header and its delimiter alone ends on the delimiter.
		t.SrcEnd = delim.end
	}
	return t, true
}

// makeRow builds a row from its source line, padding and trimming the cells to
// cols.
func makeRow(src string, lineStart, lineEnd, contentStart int, header bool, cols int) Row {
	row := Row{Header: header, LineStart: lineStart, LineEnd: lineEnd, Cells: make([]Cell, cols)}
	ranges := splitRowCells(src[contentStart:lineEnd])
	for c := 0; c < cols; c++ {
		if c >= len(ranges) {
			// A short row is padded with empty cells after its last cell.
			row.Cells[c] = Cell{SrcStart: lineEnd, SrcEnd: lineEnd}
			continue
		}
		start := contentStart + ranges[c][0]
		end := contentStart + ranges[c][1]
		raw := src[start:end]
		row.Cells[c] = Cell{Raw: raw, Text: unescapePipes(raw), SrcStart: start, SrcEnd: end}
	}
	return row
}

// Format renders the table as aligned GFM Markdown: every column is as wide as
// its widest cell, three characters at least, and the rows are separated by
// "\n" with no trailing one, so that replacing [SrcStart, SrcEnd) with the
// result keeps the line endings around the table.
//
// Every cell is written through EscapeCellContent, so a bare pipe, one inside
// a code span included, comes out escaped as \|: mygo's Markdown parser splits
// a row on a bare pipe before it reads inline code at all, so a table formatted
// with the pipes of its cells unescaped would lose its shape there.
func (t *Table) Format() string {
	text, _ := t.render()
	return text
}

// cellSpan is a cell's editable text within rendered Markdown.
type cellSpan struct{ start, end int }

// grid is the text of the table's rows. rows[0] is the header.
type grid [][]string

// render returns the table's canonical Markdown and where each cell's text
// lands in it. A cell's Raw is written escaped by EscapeCellContent: one
// already safe to put in a cell comes back unchanged, and one that holds a bare
// pipe, as Parse keeps it inside a code span, is normalized to \|, so that
// mygo/ui/markdown/parser reads the same cells and the table never falls apart.
func (t *Table) render() (string, [][]cellSpan) {
	if t == nil {
		return "", nil
	}
	g := make(grid, 0, len(t.Rows))
	for _, row := range t.Rows {
		cells := make([]string, len(t.Aligns))
		for c := range cells {
			if c < len(row.Cells) {
				cells[c] = EscapeCellContent(row.Cells[c].Raw)
			}
		}
		g = append(g, cells)
	}
	return renderGrid(t.QuotePrefix, t.Aligns, g)
}

// renderGrid renders rows over aligns with the given quote prefix, returning
// the Markdown and the span of every cell's text within it.
func renderGrid(quote string, aligns []Align, rows grid) (string, [][]cellSpan) {
	cols := len(aligns)
	if cols == 0 || len(rows) == 0 {
		return "", nil
	}
	widths := make([]int, cols)
	for c := range widths {
		widths[c] = 3
	}
	for _, row := range rows {
		for c := 0; c < cols && c < len(row); c++ {
			if w := DisplayWidth(row[c]); w > widths[c] {
				widths[c] = w
			}
		}
	}
	// The delimiter row's markers must fit their column, so that its pipes
	// line up with the other rows.
	for c, a := range aligns {
		if w := a.minWidth(); w > widths[c] {
			widths[c] = w
		}
	}

	var b strings.Builder
	spans := make([][]cellSpan, len(rows))
	newline := func() {
		if b.Len() > 0 {
			b.WriteByte('\n')
		}
	}
	writeRow := func(r int) {
		b.WriteString(quote)
		spans[r] = make([]cellSpan, cols)
		for c := 0; c < cols; c++ {
			cell := ""
			if c < len(rows[r]) {
				cell = rows[r][c]
			}
			b.WriteString("| ")
			start := b.Len()
			b.WriteString(cell)
			spans[r][c] = cellSpan{start: start, end: b.Len()}
			if pad := widths[c] - DisplayWidth(cell); pad > 0 {
				b.WriteString(strings.Repeat(" ", pad))
			}
			b.WriteString(" ")
		}
		b.WriteByte('|')
	}
	writeDelimiter := func() {
		b.WriteString(quote)
		for c := 0; c < cols; c++ {
			cell := aligns[c].delimiterCell(widths[c])
			b.WriteString("| ")
			b.WriteString(cell)
			b.WriteString(" ")
		}
		b.WriteByte('|')
	}

	newline()
	writeRow(0)
	newline()
	writeDelimiter()
	for r := 1; r < len(rows); r++ {
		newline()
		writeRow(r)
	}
	return b.String(), spans
}

// splitRowCells splits a row's text, the quote prefix already cut, into the
// trimmed ranges of its cells: an optional leading pipe, then cells between
// pipes that are neither escaped nor inside a code span.
func splitRowCells(content string) [][2]int {
	content = strings.TrimRight(content, " \t")
	i := 0
	for i < len(content) && (content[i] == ' ' || content[i] == '\t') {
		i++
	}
	if i < len(content) && content[i] == '|' {
		i++
	}
	tk := indexBackticks(content)
	cells := make([][2]int, 0, 4)
	for {
		j := rowCellEnd(content, tk, i)
		switch {
		case j > i:
			cells = append(cells, trimCellRange(content, i, j))
		case j < len(content):
			// Two pipes in a row hold an empty cell.
			cells = append(cells, [2]int{j, j})
		default:
			return cells
		}
		i = j + 1
	}
}

// rowCellEnd returns the offset of the pipe that ends the cell starting at i,
// or len(s) when the cell runs to the end.
func rowCellEnd(s string, tk tickIndex, i int) int {
	for i < len(s) {
		switch c := s[i]; {
		case c == '|' && !escapedAt(s, i):
			return i
		case c == '`' && !escapedAt(s, i):
			n := runLen(s, i)
			if end := tk.spanEnd(i, n); end > 0 {
				i = end
				continue
			}
			// A run no run of its length closes is literal text.
			i += n
		default:
			i++
		}
	}
	return i
}

// trimCellRange trims the spaces and tabs around a cell's text. The trailing
// padding is cut first, so that a cell of blanks alone keeps the offset where
// its text would start, right after the opening pipe.
func trimCellRange(s string, start, end int) [2]int {
	for end > start && (s[end-1] == ' ' || s[end-1] == '\t') {
		end--
	}
	for start < end && (s[start] == ' ' || s[start] == '\t') {
		start++
	}
	return [2]int{start, end}
}

// escapedAt reports whether the byte at i is escaped by the backslash just
// before it. A pipe right after a backslash does not split a row, whatever
// precedes the backslash, as mygo/ui/markdown/parser has it.
func escapedAt(s string, i int) bool {
	return i > 0 && s[i-1] == '\\'
}

// runLen returns the length of the run of backticks that starts at i.
func runLen(s string, i int) int {
	n := 0
	for i+n < len(s) && s[i+n] == '`' {
		n++
	}
	return n
}

// tickIndex indexes a text's runs of backticks by length, so that a code span's
// closing run is found without rescanning the text for every opener, which
// would take quadratic time on a cell of many unmatched backticks.
type tickIndex struct {
	runs map[int][]int
}

// indexBackticks indexes the backtick runs of s, the escaped ones left out: a
// backtick a backslash escapes is no delimiter.
func indexBackticks(s string) tickIndex {
	var tk tickIndex
	for i := 0; i < len(s); {
		if s[i] != '`' {
			i++
			continue
		}
		n := runLen(s, i)
		if !escapedAt(s, i) {
			if tk.runs == nil {
				tk.runs = make(map[int][]int, 4)
			}
			tk.runs[n] = append(tk.runs[n], i)
		}
		i += n
	}
	return tk
}

// spanEnd returns the offset just past the code span that the run of n
// backticks at i opens, closed by the next run of as many backticks, or 0 when
// no run of that length closes it.
func (tk tickIndex) spanEnd(i, n int) int {
	runs := tk.runs[n]
	k := sort.SearchInts(runs, i+n)
	if k >= len(runs) {
		return 0
	}
	return runs[k] + n
}

// parseAligns reads a delimiter row into one alignment per column.
func parseAligns(text string) ([]Align, bool) {
	text = strings.Trim(text, " \t")
	if text == "" {
		return nil, false
	}
	if strings.HasPrefix(text, "|") {
		text = text[1:]
	}
	if strings.HasSuffix(text, "|") {
		text = text[:len(text)-1]
	}
	parts := strings.Split(text, "|")
	aligns := make([]Align, 0, len(parts))
	for _, part := range parts {
		a, ok := parseAlignCell(strings.Trim(part, " \t"))
		if !ok {
			return nil, false
		}
		aligns = append(aligns, a)
	}
	if len(aligns) == 0 {
		return nil, false
	}
	return aligns, true
}

// parseAlignCell reads one delimiter cell: dashes with an optional colon on
// either side.
func parseAlignCell(part string) (Align, bool) {
	left := strings.HasPrefix(part, ":")
	right := strings.HasSuffix(part, ":") && len(part) > 1
	body := part
	if left {
		body = body[1:]
	}
	if right && len(body) > 0 {
		body = body[:len(body)-1]
	}
	if body == "" || strings.Trim(body, "-") != "" {
		return AlignNone, false
	}
	switch {
	case left && right:
		return AlignCenter, true
	case left:
		return AlignLeft, true
	case right:
		return AlignRight, true
	}
	return AlignNone, true
}

// unescapePipes turns the row's escaped pipes back into plain ones.
func unescapePipes(s string) string {
	if !strings.Contains(s, `\|`) {
		return s
	}
	return strings.ReplaceAll(s, `\|`, `|`)
}

// DisplayWidth returns the number of columns s takes on a terminal: one per
// printable ASCII character, two per CJK ideograph, fullwidth punctuation,
// kana, Hangul syllable or emoji, and none per combining mark, control
// character or invisible format character.
func DisplayWidth(s string) int {
	w := 0
	for _, r := range s {
		w += runeWidth(r)
	}
	return w
}

// runeWidth returns the number of columns r takes.
func runeWidth(r rune) int {
	switch {
	case r < 0x20 || (r >= 0x7f && r < 0xa0):
		// Control characters show nothing, a tab included.
		return 0
	case r < 0x7f:
		return 1
	}
	if unicode.Is(unicode.Mn, r) || unicode.Is(unicode.Me, r) || unicode.Is(unicode.Cf, r) {
		// Combining marks, enclosing marks and format characters, as the zero
		// width joiner and variation selectors, take no column of their own.
		return 0
	}
	if r >= 0x1100 && unicode.Is(wideRanges, r) {
		return 2
	}
	return 1
}

// wideRanges holds the East Asian Wide and Fullwidth code points, which take
// two terminal columns, and the emoji that do too.
var wideRanges = &unicode.RangeTable{
	R16: []unicode.Range16{
		{Lo: 0x1100, Hi: 0x115f, Stride: 1}, // Hangul Jamo choseong
		{Lo: 0x2e80, Hi: 0x303e, Stride: 1}, // CJK radicals, Kangxi, CJK symbols and punctuation
		{Lo: 0x3041, Hi: 0x33ff, Stride: 1}, // kana, Bopomofo, Hangul compatibility Jamo, kanbun, CJK strokes, enclosed and compatibility CJK
		{Lo: 0x3400, Hi: 0x4dbf, Stride: 1}, // CJK unified ideographs extension A
		{Lo: 0x4e00, Hi: 0x9fff, Stride: 1}, // CJK unified ideographs
		{Lo: 0xa000, Hi: 0xa4cf, Stride: 1}, // Yi syllables and radicals
		{Lo: 0xa960, Hi: 0xa97f, Stride: 1}, // Hangul Jamo extended A
		{Lo: 0xac00, Hi: 0xd7a3, Stride: 1}, // Hangul syllables
		{Lo: 0xf900, Hi: 0xfaff, Stride: 1}, // CJK compatibility ideographs
		{Lo: 0xfe10, Hi: 0xfe19, Stride: 1}, // vertical forms
		{Lo: 0xfe30, Hi: 0xfe6f, Stride: 1}, // CJK compatibility forms, small form variants
		{Lo: 0xff01, Hi: 0xff60, Stride: 1}, // fullwidth forms
		{Lo: 0xffe0, Hi: 0xffe6, Stride: 1}, // fullwidth signs
	},
	R32: []unicode.Range32{
		{Lo: 0x16fe0, Hi: 0x16fe4, Stride: 1}, // ideographic symbols and punctuation
		{Lo: 0x17000, Hi: 0x18cd5, Stride: 1}, // Tangut, Khitan small script
		{Lo: 0x1b000, Hi: 0x1b2fb, Stride: 1}, // kana supplement and extension, small kana, Nushu
		{Lo: 0x1f004, Hi: 0x1f004, Stride: 1}, // mahjong red dragon
		{Lo: 0x1f0cf, Hi: 0x1f0cf, Stride: 1}, // joker
		{Lo: 0x1f18e, Hi: 0x1f18e, Stride: 1}, // AB button
		{Lo: 0x1f191, Hi: 0x1f19a, Stride: 1}, // squared CL to VS
		{Lo: 0x1f200, Hi: 0x1f320, Stride: 1}, // enclosed and squared CJK, weather and sport emoji
		{Lo: 0x1f32d, Hi: 0x1f335, Stride: 1}, // food and plant emoji
		{Lo: 0x1f337, Hi: 0x1f37c, Stride: 1}, // food emoji
		{Lo: 0x1f37e, Hi: 0x1f393, Stride: 1}, // drink and celebration emoji
		{Lo: 0x1f3a0, Hi: 0x1f3ca, Stride: 1}, // activity emoji
		{Lo: 0x1f3cf, Hi: 0x1f3d3, Stride: 1}, // sport emoji
		{Lo: 0x1f3e0, Hi: 0x1f3f0, Stride: 1}, // building emoji
		{Lo: 0x1f3f4, Hi: 0x1f3f4, Stride: 1}, // black flag
		{Lo: 0x1f3f8, Hi: 0x1f43e, Stride: 1}, // sport and animal emoji
		{Lo: 0x1f440, Hi: 0x1f440, Stride: 1}, // eyes
		{Lo: 0x1f442, Hi: 0x1f4fc, Stride: 1}, // body, people and object emoji
		{Lo: 0x1f4ff, Hi: 0x1f53d, Stride: 1}, // object emoji
		{Lo: 0x1f54b, Hi: 0x1f54e, Stride: 1}, // celebration emoji
		{Lo: 0x1f550, Hi: 0x1f567, Stride: 1}, // clock emoji
		{Lo: 0x1f57a, Hi: 0x1f57a, Stride: 1}, // man dancing
		{Lo: 0x1f595, Hi: 0x1f596, Stride: 1}, // hand emoji
		{Lo: 0x1f5a4, Hi: 0x1f5a4, Stride: 1}, // black heart
		{Lo: 0x1f5fb, Hi: 0x1f64f, Stride: 1}, // landmark and smiley emoji
		{Lo: 0x1f680, Hi: 0x1f6c5, Stride: 1}, // transport emoji
		{Lo: 0x1f6cc, Hi: 0x1f6cc, Stride: 1}, // person in bed
		{Lo: 0x1f6d0, Hi: 0x1f6d2, Stride: 1}, // symbol emoji
		{Lo: 0x1f6d5, Hi: 0x1f6d7, Stride: 1}, // symbol emoji
		{Lo: 0x1f6dc, Hi: 0x1f6df, Stride: 1}, // symbol emoji
		{Lo: 0x1f6eb, Hi: 0x1f6ec, Stride: 1}, // flight emoji
		{Lo: 0x1f6f4, Hi: 0x1f6fc, Stride: 1}, // transport emoji
		{Lo: 0x1f7e0, Hi: 0x1f7eb, Stride: 1}, // coloured shapes
		{Lo: 0x1f7f0, Hi: 0x1f7f0, Stride: 1}, // heavy equals sign
		{Lo: 0x1f90c, Hi: 0x1f93a, Stride: 1}, // face, hand and person emoji
		{Lo: 0x1f93c, Hi: 0x1f945, Stride: 1}, // sport emoji
		{Lo: 0x1f947, Hi: 0x1f9ff, Stride: 1}, // award, object and person emoji
		{Lo: 0x1fa70, Hi: 0x1faff, Stride: 1}, // symbol and object emoji
		{Lo: 0x20000, Hi: 0x2fffd, Stride: 1}, // CJK unified ideographs extension B and on
		{Lo: 0x30000, Hi: 0x3fffd, Stride: 1}, // CJK unified ideographs extension G and on
	},
}

// EscapeCellContent makes raw text safe to put in a table cell, as GFM's Tables
// extension and mygo/ui/markdown/parser have it: every pipe that no backslash
// escapes becomes \|, and every line break becomes <br>.
//
// A pipe inside an inline code span is escaped too: a row is split on bare pipes
// before inline code is read at all, so mygo's parser reads the a|b of a code
// span as two cells, and reads the a\|b a single cell holds back as a|b. The
// escapes are idempotent, so text already safe for a cell comes back unchanged.
func EscapeCellContent(raw string) string {
	if strings.ContainsAny(raw, "\r\n") {
		raw = strings.NewReplacer("\r\n", "<br>", "\r", "<br>", "\n", "<br>").Replace(raw)
	}
	if !strings.ContainsRune(raw, '|') {
		return raw
	}
	var b strings.Builder
	b.Grow(len(raw) + 4)
	for i := 0; i < len(raw); i++ {
		if raw[i] == '|' && !escapedAt(raw, i) {
			b.WriteByte('\\')
		}
		b.WriteByte(raw[i])
	}
	return b.String()
}

// lineStartIndex returns the offset of the first byte of the line holding off.
func lineStartIndex(src string, off int) int {
	for off > 0 {
		if c := src[off-1]; c == '\n' || c == '\r' {
			break
		}
		off--
	}
	return off
}

// lineEndIndex returns the offset of the line's \r or \n, or len(src).
func lineEndIndex(src string, start int) int {
	for i := start; i < len(src); i++ {
		if src[i] == '\n' || src[i] == '\r' {
			return i
		}
	}
	return len(src)
}

// nextLineStart returns the offset of the line after the one ending at end.
func nextLineStart(src string, end int) int {
	if end >= len(src) {
		return len(src)
	}
	if src[end] == '\r' && end+1 < len(src) && src[end+1] == '\n' {
		return end + 2
	}
	return end + 1
}

// scanPrefix reads the indentation and block quote markers that begin the line
// at start, as GFM nests them: up to three columns of indentation may hold a
// quote marker. It returns the offset past them and the width of the
// indentation left before the content, a tab counting four columns; four or
// more columns are indented code, not content.
func scanPrefix(src string, start int) (end, indent int) {
	i := start
	for {
		j := i
		w := 0
		for j < len(src) && w < 4 {
			if src[j] == ' ' {
				w++
			} else if src[j] == '\t' {
				w += 4
			} else {
				break
			}
			j++
		}
		if w >= 4 || j >= len(src) || src[j] != '>' {
			return j, w
		}
		i = j + 1
		if i < len(src) && (src[i] == ' ' || src[i] == '\t') {
			i++
		}
	}
}

// isBlank reports whether s holds no text, spaces and tabs aside.
func isBlank(s string) bool {
	return strings.Trim(s, " \t") == ""
}
