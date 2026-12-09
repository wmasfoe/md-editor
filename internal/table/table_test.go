package table

import (
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/wmasfoe/md-editor/internal/doc"
)

// mustParse parses src as a table block and fails when it is not one.
func mustParse(t *testing.T, src string) *Table {
	t.Helper()
	tbl, ok := Parse(src, 0, len(src))
	if !ok {
		t.Fatalf("Parse(%q) = false, want a table", src)
	}
	return tbl
}

// rawsOf returns the raw Markdown of every cell, one row per row.
func rawsOf(tbl *Table) [][]string {
	out := make([][]string, 0, len(tbl.Rows))
	for _, row := range tbl.Rows {
		cells := make([]string, 0, len(row.Cells))
		for _, c := range row.Cells {
			cells = append(cells, c.Raw)
		}
		out = append(out, cells)
	}
	return out
}

// alignsOf returns the table's columns' alignments.
func alignsOf(tbl *Table) []Align { return tbl.Aligns }

// checkRaws fails when the table's cells read other than want.
func checkRaws(t *testing.T, tbl *Table, want [][]string) {
	t.Helper()
	if got := rawsOf(tbl); !slices.EqualFunc(got, want, slices.Equal[[]string, string]) {
		t.Fatalf("cells = %q, want %q", got, want)
	}
}

// checkSpans fails when a cell's span does not hold its raw text.
func checkSpans(t *testing.T, src string, tbl *Table) {
	t.Helper()
	for r, row := range tbl.Rows {
		if len(row.Cells) != tbl.ColCount() {
			t.Fatalf("row %d has %d cells, want %d", r, len(row.Cells), tbl.ColCount())
		}
		for c, cell := range row.Cells {
			if cell.SrcStart < tbl.SrcStart || cell.SrcEnd > tbl.SrcEnd {
				t.Fatalf("cell (%d,%d) span [%d,%d) outside the table [%d,%d)", r, c, cell.SrcStart, cell.SrcEnd, tbl.SrcStart, tbl.SrcEnd)
			}
			if got := src[cell.SrcStart:cell.SrcEnd]; got != cell.Raw {
				t.Fatalf("cell (%d,%d) span reads %q, want %q", r, c, got, cell.Raw)
			}
			if strings.TrimSpace(cell.Raw) != cell.Raw {
				t.Fatalf("cell (%d,%d) raw %q keeps padding", r, c, cell.Raw)
			}
		}
		if r > 0 && row.LineStart < tbl.Rows[r-1].LineEnd {
			t.Fatalf("row %d starts at %d, before row %d ends at %d", r, row.LineStart, r-1, tbl.Rows[r-1].LineEnd)
		}
	}
}

func TestParseBasic(t *testing.T) {
	src := "| Name | Age |\n| --- | ---: |\n| Ada | 36 |\n"
	tbl := mustParse(t, src)
	if got, want := alignsOf(tbl), []Align{AlignNone, AlignRight}; !slices.Equal(got, want) {
		t.Fatalf("aligns = %v, want %v", got, want)
	}
	if got, want := tbl.ColCount(), 2; got != want {
		t.Fatalf("ColCount = %d, want %d", got, want)
	}
	if got, want := tbl.RowCount(), 2; got != want {
		t.Fatalf("RowCount = %d, want %d", got, want)
	}
	if !tbl.Rows[0].Header || tbl.Rows[1].Header {
		t.Fatalf("header flags = %v, %v, want only the first set", tbl.Rows[0].Header, tbl.Rows[1].Header)
	}
	if got, want := tbl.QuotePrefix, ""; got != want {
		t.Fatalf("QuotePrefix = %q, want %q", got, want)
	}
	if got, want := tbl.SrcStart, 0; got != want {
		t.Fatalf("SrcStart = %d, want %d", got, want)
	}
	if got, want := tbl.SrcEnd, len(src)-1; got != want {
		t.Fatalf("SrcEnd = %d, want %d", got, want)
	}
	checkRaws(t, tbl, [][]string{{"Name", "Age"}, {"Ada", "36"}})
	checkSpans(t, src, tbl)
	if got, want := tbl.Rows[0].Cells[0].SrcStart, 2; got != want {
		t.Fatalf("header cell 0 starts at %d, want %d", got, want)
	}
	if got, want := tbl.Rows[0].Cells[0].SrcEnd, 6; got != want {
		t.Fatalf("header cell 0 ends at %d, want %d", got, want)
	}
}

func TestParseNoOuterPipes(t *testing.T) {
	src := "a | b\n--- | ---\n1 | 2\n"
	tbl := mustParse(t, src)
	if got, want := alignsOf(tbl), []Align{AlignNone, AlignNone}; !slices.Equal(got, want) {
		t.Fatalf("aligns = %v, want %v", got, want)
	}
	checkRaws(t, tbl, [][]string{{"a", "b"}, {"1", "2"}})
	checkSpans(t, src, tbl)
	if got, want := tbl.Format(), "| a   | b   |\n| --- | --- |\n| 1   | 2   |"; got != want {
		t.Fatalf("Format =\n%q\nwant\n%q", got, want)
	}
}

func TestParseAligns(t *testing.T) {
	for _, c := range []struct {
		delim string
		want  []Align
	}{
		{"| --- | :--- | :---: | ---: |", []Align{AlignNone, AlignLeft, AlignCenter, AlignRight}},
		{"---|---|:-:|---:", []Align{AlignNone, AlignNone, AlignCenter, AlignRight}},
		{"| :- | - | ::-:: |", nil},
		{"| : | --- |", nil},
		{"| | --- |", nil},
		{"| -x- |", nil},
	} {
		src := "| a | b | c | d |\n" + c.delim + "\n"
		tbl, ok := Parse(src, 0, len(src))
		if c.want == nil {
			if ok {
				t.Fatalf("Parse(%q) = %v, want false", src, rawsOf(tbl))
			}
			continue
		}
		if !ok {
			t.Fatalf("Parse(%q) = false, want aligns %v", src, c.want)
		}
		if got := alignsOf(tbl); !slices.Equal(got, c.want) {
			t.Fatalf("Parse(%q) aligns = %v, want %v", src, got, c.want)
		}
	}
}

// escapedRawsOf returns the raw Markdown of every cell as Format writes it, one
// row per row.
func escapedRawsOf(tbl *Table) [][]string {
	out := make([][]string, 0, len(tbl.Rows))
	for _, row := range tbl.Rows {
		cells := make([]string, 0, len(row.Cells))
		for _, c := range row.Cells {
			cells = append(cells, EscapeCellContent(c.Raw))
		}
		out = append(out, cells)
	}
	return out
}

func TestParseCJK(t *testing.T) {
	src := "| 名称 | 值 |\n| --- | --- |\n| 张三 | 42 |\n"
	tbl := mustParse(t, src)
	checkRaws(t, tbl, [][]string{{"名称", "值"}, {"张三", "42"}})
	checkSpans(t, src, tbl)
	want := "| 名称 | 值  |\n| ---- | --- |\n| 张三 | 42  |"
	if got := tbl.Format(); got != want {
		t.Fatalf("Format =\n%s\nwant\n%s", got, want)
	}
}

func TestParseCodeSpanAndEscapedPipes(t *testing.T) {
	for _, c := range []struct {
		src, raw, text string
		row            int
	}{
		{"| a | b |\n| --- | --- |\n| `x|y` | 2 |\n", "`x|y`", "`x|y`", 1},
		{"| `p|q` | b |\n| --- | --- |\n| 1 | 2 |\n", "`p|q`", "`p|q`", 0},
		{"| a\\|b | b |\n| --- | --- |\n| 1 | 2 |\n", `a\|b`, "a|b", 0},
		{"| ``a|b`` | b |\n| --- | --- |\n| 1 | 2 |\n", "``a|b``", "``a|b``", 0},
		{"| a | b |\n| --- | --- |\n| \\| | 2 |\n", `\|`, "|", 1},
		{"| a | b |\n| --- | --- |\n| `x\\|y` | 2 |\n", "`x\\|y`", "`x|y`", 1},
	} {
		tbl := mustParse(t, c.src)
		if got, want := tbl.ColCount(), 2; got != want {
			t.Fatalf("Parse(%q) ColCount = %d, want %d", c.src, got, want)
		}
		if got := tbl.Rows[c.row].Cells[0].Raw; got != c.raw {
			t.Fatalf("Parse(%q) cell raw = %q, want %q", c.src, got, c.raw)
		}
		if got := tbl.Rows[c.row].Cells[0].Text; got != c.text {
			t.Fatalf("Parse(%q) cell text = %q, want %q", c.src, got, c.text)
		}
		checkSpans(t, c.src, tbl)
	}
}

func TestParseBlockQuote(t *testing.T) {
	for _, c := range []struct{ src, prefix string }{
		{"> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n", "> "},
		{">| a | b |\n>| --- | --- |\n>| 1 | 2 |\n", ">"},
	} {
		tbl := mustParse(t, c.src)
		if got := tbl.QuotePrefix; got != c.prefix {
			t.Fatalf("Parse(%q) QuotePrefix = %q, want %q", c.src, got, c.prefix)
		}
		checkRaws(t, tbl, [][]string{{"a", "b"}, {"1", "2"}})
		checkSpans(t, c.src, tbl)
		want := c.prefix + "| a   | b   |\n" +
			c.prefix + "| --- | --- |\n" +
			c.prefix + "| 1   | 2   |"
		if got := tbl.Format(); got != want {
			t.Fatalf("Format =\n%q\nwant\n%q", got, want)
		}
	}

	nested := "> > | a | b |\n> > | --- | --- |\n> > | 1 | 2 |\n"
	tbl := mustParse(t, nested)
	if got, want := tbl.QuotePrefix, "> > "; got != want {
		t.Fatalf("nested QuotePrefix = %q, want %q", got, want)
	}
	checkRaws(t, tbl, [][]string{{"a", "b"}, {"1", "2"}})
	checkSpans(t, nested, tbl)

	// A quote table's block starts after its prefix on the first line, as the
	// Markdown parser reports it: the table still spans whole lines, so a
	// rewrite keeps the quote around it.
	for _, start := range []int{2, 4} {
		block, ok := Parse(nested, start, len(nested))
		if !ok {
			t.Fatalf("Parse(%d) = false, want a table", start)
		}
		if got, want := block.SrcStart, 0; got != want {
			t.Fatalf("Parse(%d) SrcStart = %d, want %d", start, got, want)
		}
		if got, want := block.QuotePrefix, "> > "; got != want {
			t.Fatalf("Parse(%d) QuotePrefix = %q, want %q", start, got, want)
		}
		if got, want := block.SrcEnd, len(nested)-1; got != want {
			t.Fatalf("Parse(%d) SrcEnd = %d, want %d", start, got, want)
		}
		checkRaws(t, block, [][]string{{"a", "b"}, {"1", "2"}})
		checkSpans(t, nested, block)
	}

	// A block that starts after a list bullet shares no prefix with its
	// rows, so its rows could not be written back: it is no table.
	listed := "- | a | b |\n  | --- | --- |\n"
	if _, ok := Parse(listed, 2, len(listed)); ok {
		t.Fatalf("Parse of a table after a list bullet = true, want false")
	}
}

func TestParseIndentedTable(t *testing.T) {
	src := "  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n"
	tbl := mustParse(t, src)
	if got, want := tbl.QuotePrefix, "  "; got != want {
		t.Fatalf("QuotePrefix = %q, want %q", got, want)
	}
	checkRaws(t, tbl, [][]string{{"a", "b"}, {"1", "2"}})
	checkSpans(t, src, tbl)
	if got, want := tbl.Format(), "  | a   | b   |\n  | --- | --- |\n  | 1   | 2   |"; got != want {
		t.Fatalf("Format =\n%q\nwant\n%q", got, want)
	}
}

func TestParseCRLFAndCR(t *testing.T) {
	for _, eol := range []string{"\r\n", "\n", "\r"} {
		src := strings.Join([]string{"| a | b |", "| --- | --- |", "| 1 | 2 |"}, eol) + eol
		tbl := mustParse(t, src)
		if got, want := tbl.RowCount(), 2; got != want {
			t.Fatalf("EOL %q RowCount = %d, want %d", eol, got, want)
		}
		checkRaws(t, tbl, [][]string{{"a", "b"}, {"1", "2"}})
		checkSpans(t, src, tbl)
		if got, want := tbl.SrcEnd, len(src)-len(eol); got != want {
			t.Fatalf("EOL %q SrcEnd = %d, want %d", eol, got, want)
		}
	}
}

func TestParseRaggedRows(t *testing.T) {
	padded := "| a | b |\n| --- | --- |\n| 1 |\n"
	tbl := mustParse(t, padded)
	checkRaws(t, tbl, [][]string{{"a", "b"}, {"1", ""}})
	checkSpans(t, padded, tbl)
	if got, want := tbl.Rows[1].Cells[1].SrcStart, tbl.Rows[1].LineEnd; got != want {
		t.Fatalf("padded cell starts at %d, want the row end %d", got, want)
	}

	trimmed := "| a | b |\n| --- | --- |\n| 1 | 2 | 3 |\n"
	tbl = mustParse(t, trimmed)
	checkRaws(t, tbl, [][]string{{"a", "b"}, {"1", "2"}})
	checkSpans(t, trimmed, tbl)

	shortHeader := "| a |\n| --- | --- |\n"
	if _, ok := Parse(shortHeader, 0, len(shortHeader)); ok {
		t.Fatalf("Parse(%q) = true, want false: the header must match the delimiter row", shortHeader)
	}
}

func TestParseInvalid(t *testing.T) {
	for _, src := range []string{
		"",
		"| a |",
		"| a | b |\n",
		"a\n---\n",               // a setext heading, no pipe
		"| a |\n| --- | --- |\n", // header and delimiter disagree
		"\n\n",
		"| a | b |\n| ::: | --- |\n",         // a delimiter cell without dashes
		"| a | b |\n| | --- |\n",             // an empty delimiter cell
		"a|b\n    -|-\n",                     // a delimiter row four columns in is code
		"    | a | b |\n    | --- | --- |\n", // an indented code block
	} {
		if tbl, ok := Parse(src, 0, len(src)); ok {
			t.Fatalf("Parse(%q) = %v, want false", src, rawsOf(tbl))
		}
	}

	if _, ok := Parse("| a | b |\n| --- | --- |\n", 0, 0); ok {
		t.Fatalf("Parse with an empty range = true, want false")
	}
	if _, ok := Parse("| a | b |\n| --- | --- |\n", -5, 1000); !ok {
		t.Fatalf("Parse with clamped offsets = false, want the table")
	}
}

func TestParseStopsAtBlankLine(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| 1 | 2 |\n\ntail\n"
	tbl := mustParse(t, src)
	if got, want := tbl.RowCount(), 2; got != want {
		t.Fatalf("RowCount = %d, want %d", got, want)
	}
	if got, want := src[tbl.SrcEnd:], "\n\ntail\n"; got != want {
		t.Fatalf("source after the table = %q, want %q", got, want)
	}
}

func TestParseStopsAtIndentedCode(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n    | 1 | 2 |\n"
	tbl := mustParse(t, src)
	if got, want := tbl.RowCount(), 1; got != want {
		t.Fatalf("RowCount = %d, want %d: a row four columns in is code", got, want)
	}
	if got, want := src[tbl.SrcEnd:], "\n    | 1 | 2 |\n"; got != want {
		t.Fatalf("source after the table = %q, want %q", got, want)
	}
}

func TestParseHeaderAndDelimiterAlone(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n"
	tbl := mustParse(t, src)
	if got, want := tbl.RowCount(), 1; got != want {
		t.Fatalf("RowCount = %d, want %d", got, want)
	}
	if got, want := tbl.SrcEnd, len(src)-1; got != want {
		t.Fatalf("SrcEnd = %d, want %d: the delimiter row is part of the table", got, want)
	}
}

func TestNilTable(t *testing.T) {
	var tbl *Table
	if got := tbl.ColCount(); got != 0 {
		t.Fatalf("nil ColCount = %d, want 0", got)
	}
	if got := tbl.RowCount(); got != 0 {
		t.Fatalf("nil RowCount = %d, want 0", got)
	}
	if _, _, ok := tbl.CellAtOffset(0); ok {
		t.Fatalf("nil CellAtOffset = true, want false")
	}
	if got := tbl.Format(); got != "" {
		t.Fatalf("nil Format = %q, want the empty string", got)
	}
}

func TestCellAtOffset(t *testing.T) {
	src := "| Name | Age |\n| --- | ---: |\n| Ada | 36 |\n"
	tbl := mustParse(t, src)
	for _, c := range []struct {
		off      int
		row, col int
		ok       bool
	}{
		{srcOffset(t, src, "Name"), 0, 0, true},
		{srcOffset(t, src, "Name") + 4, 0, 0, true}, // right after the text
		{srcOffset(t, src, "Age"), 0, 1, true},      // the padding before it maps to it
		{0, 0, 0, true},                             // the opening pipe
		{srcOffset(t, src, "| --- |"), 0, 0, false}, // the delimiter row
		{srcOffset(t, src, "Ada"), 1, 0, true},
		{srcOffset(t, src, "36") + 2, 1, 1, true}, // the closing pipe
		{srcOffset(t, src, "| Ada | 36 |") + 10, 1, 1, true},
		{len(src) - 1, 1, 1, true}, // the final newline maps to the last row
		{-1, 0, 0, false},
		{len(src) + 1, 0, 0, false},
	} {
		row, col, ok := tbl.CellAtOffset(c.off)
		if ok != c.ok || (ok && (row != c.row || col != c.col)) {
			t.Fatalf("CellAtOffset(%d) = (%d, %d, %v), want (%d, %d, %v)", c.off, row, col, ok, c.row, c.col, c.ok)
		}
	}
}

// srcOffset returns the offset of the first occurrence of what in src.
func srcOffset(t *testing.T, src, what string) int {
	t.Helper()
	at := strings.Index(src, what)
	if at < 0 {
		t.Fatalf("%q not in %q", what, src)
	}
	return at
}

func TestDisplayWidth(t *testing.T) {
	for _, c := range []struct {
		s    string
		want int
	}{
		{"", 0},
		{"abc", 3},
		{"|a|", 3},
		{"中文", 4},
		{"あいう", 6},
		{"한글", 4},
		{"아", 2},
		{"😀", 2},
		{"🇯🇵", 2},
		{"ｆｕｌｌ", 8},
		{"。", 2},
		{"e\u0301", 1},
		{"a\u200db", 2},
		{"\uFE0F", 0},
		{"\t", 0},
		{"—", 1},
		{"…", 1},
		{"é", 1},
	} {
		if got := DisplayWidth(c.s); got != c.want {
			t.Fatalf("DisplayWidth(%q) = %d, want %d", c.s, got, c.want)
		}
	}
}

func TestFormatAligns(t *testing.T) {
	src := "| a | b | c | d |\n| --- | :--- | :---: | ---: |\n| 11111 | 2 | 3 | 4 |\n"
	tbl := mustParse(t, src)
	want := "| a     | b    | c     | d    |\n" +
		"| ----- | :--- | :---: | ---: |\n" +
		"| 11111 | 2    | 3     | 4    |"
	if got := tbl.Format(); got != want {
		t.Fatalf("Format =\n%s\nwant\n%s", got, want)
	}
	// A centre column is at least five wide, so its markers fit.
	tbl = mustParse(t, "| a |\n| :-: |\n")
	if got, want := tbl.Format(), "| a     |\n| :---: |"; got != want {
		t.Fatalf("Format =\n%s\nwant\n%s", got, want)
	}
}

func TestFormatRoundTrip(t *testing.T) {
	for _, src := range []string{
		"| Name | Age |\n| --- | ---: |\n| Ada | 36 |\n| Grace | 85 |\n",
		"a|b\n-|-\n1|2\n",
		"| 名称 | 值 |\n| --- | --- |\n| 张三 | 42 |\n",
		"> | a | b |\n> | --- | :---: |\n> | 1 | 2 |\n",
		"| `x|y` | b |\n| --- | --- |\n| 1 | 2 |\n",
		"| a\\|b | b |\n| --- | --- |\n| `c\\|d` | 2 |\n",
		"| a | b |\n| --- | --- |\n",
		"| | |\n| --- | --- |\n| | |\n",
	} {
		first := mustParse(t, src)
		once := first.Format()
		second, ok := Parse(once, 0, len(once))
		if !ok {
			t.Fatalf("Parse(Format(%q)) = false:\n%s", src, once)
		}
		if got, want := once, second.Format(); got != want {
			t.Fatalf("Format is not idempotent for %q:\n%q\n%q", src, got, want)
		}
		if !slices.Equal(alignsOf(first), alignsOf(second)) {
			t.Fatalf("aligns of %q changed over a round trip: %v, %v", src, alignsOf(first), alignsOf(second))
		}
		if !slices.EqualFunc(rawsOf(second), escapedRawsOf(first), slices.Equal[[]string, string]) {
			t.Fatalf("cells of %q changed over a round trip: %q, %q", src, escapedRawsOf(first), rawsOf(second))
		}
		if strings.HasSuffix(once, "\n") {
			t.Fatalf("Format(%q) ends with a newline", src)
		}
	}
}

func TestEscapeCellContent(t *testing.T) {
	for _, c := range []struct{ raw, want string }{
		{"plain", "plain"},
		{"a|b", `a\|b`},
		{"a\\|b", `a\|b`},
		// A pipe inside a code span is escaped too: a row splits on a bare
		// pipe before inline code is read at all.
		{"`a|b`", "`a\\|b`"},
		{"``a|b``", "``a\\|b``"},
		{"`a|b` and c|d", "`a\\|b` and c\\|d"},
		{"a\nb", "a<br>b"},
		{"a\r\nb", "a<br>b"},
		{"a\rb", "a<br>b"},
		{"a\r\nb\nc|d", `a<br>b<br>c\|d`},
		{"", ""},
	} {
		if got := EscapeCellContent(c.raw); got != c.want {
			t.Fatalf("EscapeCellContent(%q) = %q, want %q", c.raw, got, c.want)
		}
		if got := EscapeCellContent(c.want); got != c.want {
			t.Fatalf("EscapeCellContent(%q) = %q, want it idempotent", c.want, got)
		}
	}
}

// TestEscapeCellContentKeepsOneCell checks the escaped form of a cell reads back
// through mygo's parser as a single cell that holds the pipe it stands for.
func TestEscapeCellContentKeepsOneCell(t *testing.T) {
	for _, raw := range []string{"a|b", "`a|b`", "``a|b``", "a|b|c"} {
		cell := EscapeCellContent(raw)
		src := "| " + cell + " | b |\n| --- | --- |\n| 1 | 2 |\n"
		aligns, rows, ok := mygoTable(t, src)
		if !ok {
			t.Fatalf("mygo's parser finds no table in:\n%s", src)
		}
		if got, want := len(aligns), 2; got != want {
			t.Fatalf("mygo sees %d columns in:\n%s\nwant %d", got, src, want)
		}
		if got, want := len(rows), 2; got != want {
			t.Fatalf("mygo sees %d rows in:\n%s\nwant %d", got, src, want)
		}
		if got := rows[0][0]; got != cell {
			t.Fatalf("mygo reads cell %q in:\n%s\nwant %q", got, src, cell)
		}
		if got := unescapePipes(rows[0][0]); got != raw {
			t.Fatalf("mygo reads cell %q, standing for %q, in:\n%s\nwant %q", rows[0][0], got, src, raw)
		}
	}
}

func TestNewTableMarkdown(t *testing.T) {
	md, caret := NewTableMarkdown(2, 2, "")
	want := "|     |     |\n| --- | --- |\n|     |     |\n|     |     |"
	if md != want {
		t.Fatalf("NewTableMarkdown(2, 2) =\n%q\nwant\n%q", md, want)
	}
	if caret != 2 {
		t.Fatalf("caret = %d, want 2", caret)
	}
	tbl, ok := Parse(md, 0, len(md))
	if !ok {
		t.Fatalf("Parse(NewTableMarkdown(2, 2)) = false")
	}
	if got, want := tbl.RowCount(), 3; got != want {
		t.Fatalf("RowCount = %d, want %d", got, want)
	}
	if got, want := tbl.ColCount(), 2; got != want {
		t.Fatalf("ColCount = %d, want %d", got, want)
	}
	// Typing at the caret fills the header's first cell.
	checkCaretInCell(t, md, doc.Selection{Anchor: caret, Head: caret}, 0, 0)

	// Out of range counts fall back to three columns and two data rows.
	md, caret = NewTableMarkdown(0, 0, "")
	tbl = mustParse(t, md)
	if got, want := tbl.ColCount(), 3; got != want {
		t.Fatalf("default ColCount = %d, want %d", got, want)
	}
	if got, want := tbl.RowCount(), 3; got != want {
		t.Fatalf("default RowCount = %d, want %d", got, want)
	}
	checkCaretInCell(t, md, doc.Selection{Anchor: caret, Head: caret}, 0, 0)

	md, caret = NewTableMarkdown(1, 1, "> ")
	if !strings.HasPrefix(md, "> |") {
		t.Fatalf("quoted table = %q, want a quote prefix on the first line", md)
	}
	tbl = mustParse(t, md)
	if got, want := tbl.QuotePrefix, "> "; got != want {
		t.Fatalf("quoted QuotePrefix = %q, want %q", got, want)
	}
	checkCaretInCell(t, md, doc.Selection{Anchor: caret, Head: caret}, 0, 0)
}

// applyText writes an edit over src and returns the result.
func applyText(t *testing.T, src string, edit doc.ByteEdit) string {
	t.Helper()
	if edit.Start < 0 || edit.End < edit.Start || edit.End > len(src) {
		t.Fatalf("edit [%d,%d) is outside %q", edit.Start, edit.End, src)
	}
	return src[:edit.Start] + edit.Text + src[edit.End:]
}

// mustReparse applies edit to src and parses the result as a table.
func mustReparse(t *testing.T, src string, edit doc.ByteEdit) *Table {
	t.Helper()
	out := applyText(t, src, edit)
	tbl, ok := Parse(out, 0, len(out))
	if !ok {
		t.Fatalf("after the edit the source is no table:\n%s", out)
	}
	checkSpans(t, out, tbl)
	return tbl
}

// checkSelection fails when sel is outside [lo, hi].
func checkSelection(t *testing.T, sel doc.Selection, lo, hi int) {
	t.Helper()
	if sel.Anchor < lo || sel.Anchor > hi || sel.Head < lo || sel.Head > hi {
		t.Fatalf("selection %+v is outside [%d,%d]", sel, lo, hi)
	}
}

// typedCell reports the cell a caret types into: it inserts a mark at the caret
// and finds the cell that gained it. It is how the commands' carets are checked,
// since an empty cell may report either edge of its padding as its text start.
func typedCell(t *testing.T, text string, sel doc.Selection) (row, col int) {
	t.Helper()
	if !sel.IsCollapsed() {
		t.Fatalf("selection %+v is not collapsed", sel)
	}
	marked := text[:sel.Head] + "Z" + text[sel.Head:]
	tbl, ok := Parse(marked, 0, len(marked))
	if !ok {
		t.Fatalf("typing at %d broke the table:\n%s", sel.Head, marked)
	}
	for r, line := range tbl.Rows {
		for c, cell := range line.Cells {
			if strings.Contains(cell.Raw, "Z") {
				return r, c
			}
		}
	}
	t.Fatalf("no cell holds the mark typed at %d:\n%s", sel.Head, marked)
	return -1, -1
}

// checkCaretInCell fails when typing at the caret would not land in (row, col).
func checkCaretInCell(t *testing.T, text string, sel doc.Selection, row, col int) {
	t.Helper()
	if gotRow, gotCol := typedCell(t, text, sel); gotRow != row || gotCol != col {
		t.Fatalf("the caret types into (%d, %d), want (%d, %d)", gotRow, gotCol, row, col)
	}
}

func TestMoveCellForward(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| c | d |\n"
	tbl := mustParse(t, src)

	edit, sel, ok := MoveCell(src, tbl, 0, 0, 1)
	if !ok || edit != nil {
		t.Fatalf("MoveCell(0, 0, +1) = %v, %v, want no edit and true", edit, ok)
	}
	if got, want := (sel), (doc.Selection{Anchor: tbl.Rows[0].Cells[1].SrcStart, Head: tbl.Rows[0].Cells[1].SrcEnd}); got != want {
		t.Fatalf("MoveCell(0, 0, +1) selection = %+v, want %+v", got, want)
	}

	// The last cell of a row moves to the first cell of the next one.
	edit, sel, ok = MoveCell(src, tbl, 0, 1, 1)
	if !ok || edit != nil {
		t.Fatalf("MoveCell(0, 1, +1) = %v, %v, want no edit and true", edit, ok)
	}
	if got, want := (sel), (doc.Selection{Anchor: tbl.Rows[1].Cells[0].SrcStart, Head: tbl.Rows[1].Cells[0].SrcEnd}); got != want {
		t.Fatalf("MoveCell(0, 1, +1) selection = %+v, want %+v", got, want)
	}

	// The last cell of the table appends an empty data row.
	edit, sel, ok = MoveCell(src, tbl, 1, 1, 1)
	if !ok || edit == nil {
		t.Fatalf("MoveCell(1, 1, +1) = %v, %v, want an edit and true", edit, ok)
	}
	after := mustReparse(t, src, *edit)
	if got, want := after.RowCount(), 3; got != want {
		t.Fatalf("RowCount after Tab = %d, want %d", got, want)
	}
	checkRaws(t, after, [][]string{{"a", "b"}, {"c", "d"}, {"", ""}})
	checkSelection(t, sel, 0, len(applyText(t, src, *edit)))
	checkCaretInCell(t, applyText(t, src, *edit), sel, 2, 0)

	if _, _, ok := MoveCell(src, tbl, 0, 5, 1); ok {
		t.Fatalf("MoveCell with a column past the end = true, want false")
	}
	if _, _, ok := MoveCell(src, tbl, 0, 0, 2); ok {
		t.Fatalf("MoveCell with delta 2 = true, want false")
	}
	if _, _, ok := MoveCell("", tbl, 0, 0, 1); ok {
		t.Fatalf("MoveCell with a source that does not hold the table = true, want false")
	}
}

func TestMoveCellBackward(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| c | d |\n"
	tbl := mustParse(t, src)

	if _, _, ok := MoveCell(src, tbl, 0, 0, -1); ok {
		t.Fatalf("MoveCell(0, 0, -1) = true, want false: the caller leaves the table")
	}
	prev := tbl.Rows[0].Cells[0]
	edit, sel, ok := MoveCell(src, tbl, 0, 1, -1)
	if !ok || edit != nil {
		t.Fatalf("MoveCell(0, 1, -1) = %v, %v, want no edit and true", edit, ok)
	}
	if got, want := sel, (doc.Selection{Anchor: prev.SrcEnd, Head: prev.SrcStart}); got != want {
		t.Fatalf("MoveCell(0, 1, -1) selection = %+v, want %+v", got, want)
	}

	// The first cell of a row moves back to the last cell of the row above.
	last := tbl.Rows[0].Cells[1]
	edit, sel, ok = MoveCell(src, tbl, 1, 0, -1)
	if !ok || edit != nil {
		t.Fatalf("MoveCell(1, 0, -1) = %v, %v, want no edit and true", edit, ok)
	}
	if got, want := sel, (doc.Selection{Anchor: last.SrcEnd, Head: last.SrcStart}); got != want {
		t.Fatalf("MoveCell(1, 0, -1) selection = %+v, want %+v", got, want)
	}
}

func TestMoveCellEmptyCellCollapses(t *testing.T) {
	src := "| a |  |\n| --- | --- |\n| c | d |\n"
	tbl := mustParse(t, src)
	_, sel, ok := MoveCell(src, tbl, 0, 0, 1)
	if !ok {
		t.Fatalf("MoveCell = false, want true")
	}
	if !sel.IsCollapsed() {
		t.Fatalf("selection in an empty cell = %+v, want a collapsed caret", sel)
	}
	if got, want := sel.Head, tbl.Rows[0].Cells[1].SrcStart; got != want {
		t.Fatalf("caret = %d, want the empty cell at %d", got, want)
	}
}

func TestMoveVertical(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| c | d |\n"
	tbl := mustParse(t, src)

	sel, ok := MoveVertical(tbl, 1, 1, -1)
	if !ok {
		t.Fatalf("MoveVertical(1, 1, -1) = false, want true")
	}
	want := doc.Selection{Anchor: tbl.Rows[0].Cells[1].SrcStart, Head: tbl.Rows[0].Cells[1].SrcEnd}
	if sel != want {
		t.Fatalf("MoveVertical(1, 1, -1) = %+v, want %+v", sel, want)
	}

	// Down from the header skips the delimiter row.
	sel, ok = MoveVertical(tbl, 0, 0, 1)
	if !ok {
		t.Fatalf("MoveVertical(0, 0, +1) = false, want true")
	}
	want = doc.Selection{Anchor: tbl.Rows[1].Cells[0].SrcStart, Head: tbl.Rows[1].Cells[0].SrcEnd}
	if sel != want {
		t.Fatalf("MoveVertical(0, 0, +1) = %+v, want %+v", sel, want)
	}

	if _, ok := MoveVertical(tbl, 0, 0, -1); ok {
		t.Fatalf("MoveVertical above the header = true, want false")
	}
	if _, ok := MoveVertical(tbl, 1, 0, 1); ok {
		t.Fatalf("MoveVertical below the last row = true, want false")
	}
	if _, ok := MoveVertical(tbl, 0, 0, 0); ok {
		t.Fatalf("MoveVertical with dir 0 = true, want false")
	}
	if _, ok := MoveVertical(nil, 0, 0, 1); ok {
		t.Fatalf("MoveVertical on a nil table = true, want false")
	}
}

func TestInsertRow(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| c | d |\n"
	tbl := mustParse(t, src)

	// Above row 0 becomes below the header.
	edit, sel, ok := InsertRow(src, tbl, 0, false)
	if !ok {
		t.Fatalf("InsertRow(0, false) = false, want true")
	}
	after := mustReparse(t, src, edit)
	checkRaws(t, after, [][]string{{"a", "b"}, {"", ""}, {"c", "d"}})
	checkSelection(t, sel, 0, len(applyText(t, src, edit)))
	checkCaretInCell(t, applyText(t, src, edit), sel, 1, 0)

	// Below the header.
	edit, _, ok = InsertRow(src, tbl, 0, true)
	if !ok {
		t.Fatalf("InsertRow(0, true) = false, want true")
	}
	checkRaws(t, mustReparse(t, src, edit), [][]string{{"a", "b"}, {"", ""}, {"c", "d"}})

	// Above the first data row.
	edit, _, ok = InsertRow(src, tbl, 1, false)
	if !ok {
		t.Fatalf("InsertRow(1, false) = false, want true")
	}
	checkRaws(t, mustReparse(t, src, edit), [][]string{{"a", "b"}, {"", ""}, {"c", "d"}})

	// Below the last data row.
	edit, _, ok = InsertRow(src, tbl, 1, true)
	if !ok {
		t.Fatalf("InsertRow(1, true) = false, want true")
	}
	checkRaws(t, mustReparse(t, src, edit), [][]string{{"a", "b"}, {"c", "d"}, {"", ""}})

	if _, _, ok := InsertRow(src, tbl, 2, true); ok {
		t.Fatalf("InsertRow past the last row = true, want false")
	}
	if _, _, ok := InsertRow(src, tbl, -1, true); ok {
		t.Fatalf("InsertRow before the header row = true, want false")
	}
}

func TestDeleteRow(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| c | d |\n| e | f |\n"
	tbl := mustParse(t, src)

	if _, _, ok := DeleteRow(src, tbl, 0); ok {
		t.Fatalf("DeleteRow(0) = true, want false: the header is protected")
	}

	edit, sel, ok := DeleteRow(src, tbl, 1)
	if !ok {
		t.Fatalf("DeleteRow(1) = false, want true")
	}
	after := mustReparse(t, src, edit)
	checkRaws(t, after, [][]string{{"a", "b"}, {"e", "f"}})
	checkCaretInCell(t, applyText(t, src, edit), sel, 1, 0)

	// Deleting the last data row keeps the header and its delimiter row.
	edit, sel, ok = DeleteRow(src, tbl, 2)
	if !ok {
		t.Fatalf("DeleteRow(2) = false, want true")
	}
	after = mustReparse(t, src, edit)
	checkRaws(t, after, [][]string{{"a", "b"}, {"c", "d"}})
	checkSelection(t, sel, 0, len(applyText(t, src, edit)))
	checkCaretInCell(t, applyText(t, src, edit), sel, 1, 0)

	// Every data row can go: the table still parses.
	single := "| a | b |\n| --- | --- |\n| c | d |\n"
	tbl = mustParse(t, single)
	edit, sel, ok = DeleteRow(single, tbl, 1)
	if !ok {
		t.Fatalf("DeleteRow of the only data row = false, want true")
	}
	after = mustReparse(t, single, edit)
	if got, want := after.RowCount(), 1; got != want {
		t.Fatalf("RowCount = %d, want %d", got, want)
	}
	checkCaretInCell(t, applyText(t, single, edit), sel, 0, 0)

	if _, _, ok := DeleteRow(single, tbl, 5); ok {
		t.Fatalf("DeleteRow past the last row = true, want false")
	}
}

func TestInsertCol(t *testing.T) {
	src := "| a | b |\n| --- | ---: |\n| c | d |\n"
	tbl := mustParse(t, src)

	edit, sel, ok := InsertCol(src, tbl, 0, true)
	if !ok {
		t.Fatalf("InsertCol(0, right) = false, want true")
	}
	after := mustReparse(t, src, edit)
	checkRaws(t, after, [][]string{{"a", "", "b"}, {"c", "", "d"}})
	if got, want := alignsOf(after), []Align{AlignNone, AlignNone, AlignRight}; !slices.Equal(got, want) {
		t.Fatalf("aligns = %v, want %v", got, want)
	}
	checkCaretInCell(t, applyText(t, src, edit), sel, 0, 1)

	edit, _, ok = InsertCol(src, tbl, 1, false)
	if !ok {
		t.Fatalf("InsertCol(1, left) = false, want true")
	}
	checkRaws(t, mustReparse(t, src, edit), [][]string{{"a", "", "b"}, {"c", "", "d"}})

	edit, _, ok = InsertCol(src, tbl, 1, true)
	if !ok {
		t.Fatalf("InsertCol(1, right) = false, want true")
	}
	checkRaws(t, mustReparse(t, src, edit), [][]string{{"a", "b", ""}, {"c", "d", ""}})

	if _, _, ok := InsertCol(src, tbl, 2, true); ok {
		t.Fatalf("InsertCol past the last column = true, want false")
	}
}

func TestDeleteCol(t *testing.T) {
	src := "| a | b | c |\n| --- | ---: | :-: |\n| d | e | f |\n"
	tbl := mustParse(t, src)

	edit, sel, ok := DeleteCol(src, tbl, 1)
	if !ok {
		t.Fatalf("DeleteCol(1) = false, want true")
	}
	after := mustReparse(t, src, edit)
	checkRaws(t, after, [][]string{{"a", "c"}, {"d", "f"}})
	if got, want := alignsOf(after), []Align{AlignNone, AlignCenter}; !slices.Equal(got, want) {
		t.Fatalf("aligns = %v, want %v", got, want)
	}
	if got, want := sel.Head, after.Rows[0].Cells[1].SrcEnd; got != want {
		t.Fatalf("caret = %d, want the column that took its place %d", got, want)
	}

	// Deleting the last column puts the caret in the one before it.
	edit, sel, ok = DeleteCol(src, tbl, 2)
	if !ok {
		t.Fatalf("DeleteCol(2) = false, want true")
	}
	after = mustReparse(t, src, edit)
	checkRaws(t, after, [][]string{{"a", "b"}, {"d", "e"}})
	if got, want := sel.Head, after.Rows[0].Cells[1].SrcEnd; got != want {
		t.Fatalf("caret = %d, want %d", got, want)
	}

	single := "| a |\n| --- |\n| b |\n"
	tbl = mustParse(t, single)
	if _, _, ok := DeleteCol(single, tbl, 0); ok {
		t.Fatalf("DeleteCol of the last column = true, want false")
	}
	if _, _, ok := DeleteCol(src, tbl, 3); ok {
		t.Fatalf("DeleteCol past the last column = true, want false")
	}
}

func TestSetAlignAndCycle(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| c | d |\n"
	tbl := mustParse(t, src)

	edit, sel, ok := CycleAlign(src, tbl, 0)
	if !ok {
		t.Fatalf("CycleAlign = false, want true")
	}
	after := mustReparse(t, src, edit)
	if got, want := after.Aligns[0], AlignLeft; got != want {
		t.Fatalf("align = %v, want %v", got, want)
	}
	checkRaws(t, after, [][]string{{"a", "b"}, {"c", "d"}})
	if got, want := sel.Head, after.Rows[0].Cells[0].SrcEnd; got != want {
		t.Fatalf("caret = %d, want the cell end %d", got, want)
	}

	// The cycle goes none, left, centre, right, none.
	text := src
	want := []Align{AlignLeft, AlignCenter, AlignRight, AlignNone}
	for i, w := range want {
		tbl = mustParse(t, text)
		edit, _, ok = CycleAlign(text, tbl, 0)
		if !ok {
			t.Fatalf("CycleAlign step %d = false, want true", i)
		}
		text = applyText(t, text, edit)
		if got := mustParse(t, text).Aligns[0]; got != w {
			t.Fatalf("cycle step %d = %v, want %v", i, got, w)
		}
	}

	tbl = mustParse(t, src)
	if _, _, ok := SetAlign(src, tbl, 0, AlignNone); ok {
		t.Fatalf("SetAlign to the alignment it has = true, want false")
	}
	edit, _, ok = SetAlign(src, tbl, 1, AlignRight)
	if !ok {
		t.Fatalf("SetAlign = false, want true")
	}
	if got, want := mustReparse(t, src, edit).Aligns[1], AlignRight; got != want {
		t.Fatalf("align = %v, want %v", got, want)
	}
	if _, _, ok := SetAlign(src, tbl, 0, Align(9)); ok {
		t.Fatalf("SetAlign with an unknown alignment = true, want false")
	}
	if _, _, ok := SetAlign(src, tbl, 5, AlignLeft); ok {
		t.Fatalf("SetAlign past the last column = true, want false")
	}
}

func TestSetCell(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| c | d |\n"
	tbl := mustParse(t, src)

	edit, sel, ok := SetCell(src, tbl, 1, 0, "x|y\nz")
	if !ok {
		t.Fatalf("SetCell = false, want true")
	}
	after := mustReparse(t, src, edit)
	checkRaws(t, after, [][]string{{"a", "b"}, {`x\|y<br>z`, "d"}})
	if got, want := sel.Head, after.Rows[1].Cells[0].SrcEnd; got != want {
		t.Fatalf("caret = %d, want the cell end %d", got, want)
	}

	// A code span escapes its pipe too, or the row would split there.
	edit, _, ok = SetCell(src, tbl, 1, 1, "`x|y`")
	if !ok {
		t.Fatalf("SetCell with a code span = false, want true")
	}
	codeSpan := src[:edit.Start] + edit.Text + src[edit.End:]
	checkRaws(t, mustParse(t, codeSpan), [][]string{{"a", "b"}, {"c", "`x\\|y`"}})
	// mygo's parser splits a row on a bare pipe, so the escape is what keeps
	// this one cell: it reads back `x|y`, the pipe of the code span restored.
	aligns, rows, found := mygoTable(t, codeSpan)
	if !found {
		t.Fatalf("mygo's parser finds no table in:\n%s", codeSpan)
	}
	if got, want := len(aligns), 2; got != want {
		t.Fatalf("mygo sees %d columns in:\n%s\nwant %d", got, codeSpan, want)
	}
	if got, want := rows, [][]string{{"a", "b"}, {"c", "`x\\|y`"}}; !slices.EqualFunc(got, want, slices.Equal[[]string, string]) {
		t.Fatalf("mygo reads cells %q in:\n%s\nwant %q", got, codeSpan, want)
	}

	// Setting a longer text widens the column.
	edit, _, ok = SetCell(src, tbl, 1, 0, "longer")
	if !ok {
		t.Fatalf("SetCell = false, want true")
	}
	if got, want := mustReparse(t, src, edit).Format(), "| a      | b   |\n| ------ | --- |\n| longer | d   |"; got != want {
		t.Fatalf("Format =\n%s\nwant\n%s", got, want)
	}

	if _, _, ok := SetCell(src, tbl, 0, 0, "a"); !ok {
		// The source is not canonical yet, so setting the same text still
		// rewrites the table.
		t.Fatalf("SetCell on a table that needs formatting = false, want true")
	}
	canonical := mustParse(t, src).Format()
	tbl = mustParse(t, canonical)
	if _, _, ok := SetCell(canonical, tbl, 0, 0, "a"); ok {
		t.Fatalf("SetCell that changes nothing = true, want false")
	}
	if _, _, ok := SetCell(src, tbl, 3, 0, "x"); ok {
		t.Fatalf("SetCell past the last row = true, want false")
	}
}

func TestFormatTable(t *testing.T) {
	src := "|a|b|\n|-|:-:|\n|1|2|\n"
	tbl := mustParse(t, src)

	edit, sel, ok := FormatTable(src, tbl, 1, 1)
	if !ok {
		t.Fatalf("FormatTable = false, want true")
	}
	out := applyText(t, src, edit)
	want := "| a   | b     |\n| --- | :---: |\n| 1   | 2     |\n"
	if out != want {
		t.Fatalf("FormatTable =\n%q\nwant\n%q", out, want)
	}
	after := mustParse(t, out)
	if got, want := sel.Head, after.Rows[1].Cells[1].SrcEnd; got != want {
		t.Fatalf("caret = %d, want the cell end %d", got, want)
	}

	// A canonical table reports false.
	tbl = mustParse(t, out)
	if _, _, ok := FormatTable(out, tbl, 0, 0); ok {
		t.Fatalf("FormatTable of a canonical table = true, want false")
	}

	// Caret coordinates outside the table fall back to its first cell.
	tbl = mustParse(t, src)
	edit, sel, ok = FormatTable(src, tbl, 9, 9)
	if !ok {
		t.Fatalf("FormatTable = false, want true")
	}
	checkCaretInCell(t, applyText(t, src, edit), sel, 0, 0)
}

func TestCommandsOnQuotedTable(t *testing.T) {
	src := "> | a | b |\n> | --- | --- |\n> | c | d |\n"
	tbl := mustParse(t, src)

	edit, sel, ok := InsertRow(src, tbl, 1, true)
	if !ok {
		t.Fatalf("InsertRow on a quoted table = false, want true")
	}
	out := applyText(t, src, edit)
	if got, want := strings.Count(out, "> |"), 4; got != want {
		t.Fatalf("the quote prefix is on %d lines, want %d:\n%s", got, want, out)
	}
	after := mustParse(t, out)
	checkRaws(t, after, [][]string{{"a", "b"}, {"c", "d"}, {"", ""}})
	checkSelection(t, sel, 0, len(out))
	checkCaretInCell(t, out, sel, 2, 0)

	// The quote prefix stays on every row, and nothing before the table moves.
	if got, want := after.SrcStart, 0; got != want {
		t.Fatalf("SrcStart = %d, want %d", got, want)
	}
	if got, want := after.QuotePrefix, "> "; got != want {
		t.Fatalf("QuotePrefix = %q, want %q", got, want)
	}
}

func TestCommandsApplyToBuffer(t *testing.T) {
	src := "before\n\n| a | b |\n| --- | --- |\n| c | d |\n\nafter\n"
	tbl, ok := Parse(src, srcOffset(t, src, "| a | b |"), len(src))
	if !ok {
		t.Fatalf("Parse = false, want a table")
	}
	if got, want := src[tbl.SrcEnd:], "\n\nafter\n"; got != want {
		t.Fatalf("text after the table = %q, want %q", got, want)
	}

	type command struct {
		name string
		run  func() (doc.ByteEdit, doc.Selection, bool)
	}
	commands := []command{
		{"InsertRow", func() (doc.ByteEdit, doc.Selection, bool) { return InsertRow(src, tbl, 1, true) }},
		{"DeleteRow", func() (doc.ByteEdit, doc.Selection, bool) { return DeleteRow(src, tbl, 1) }},
		{"InsertCol", func() (doc.ByteEdit, doc.Selection, bool) { return InsertCol(src, tbl, 0, true) }},
		{"DeleteCol", func() (doc.ByteEdit, doc.Selection, bool) { return DeleteCol(src, tbl, 1) }},
		{"SetAlign", func() (doc.ByteEdit, doc.Selection, bool) { return SetAlign(src, tbl, 0, AlignCenter) }},
		{"CycleAlign", func() (doc.ByteEdit, doc.Selection, bool) { return CycleAlign(src, tbl, 0) }},
		{"SetCell", func() (doc.ByteEdit, doc.Selection, bool) { return SetCell(src, tbl, 1, 1, "e|f") }},
		{"FormatTable", func() (doc.ByteEdit, doc.Selection, bool) { return FormatTable(src, tbl, 1, 1) }},
		{"MoveCell", func() (doc.ByteEdit, doc.Selection, bool) {
			edit, sel, ok := MoveCell(src, tbl, 1, 1, 1)
			if edit == nil {
				return doc.ByteEdit{}, sel, ok
			}
			return *edit, sel, ok
		}},
	}
	for _, c := range commands {
		edit, sel, ok := c.run()
		if !ok {
			t.Fatalf("%s = false, want true", c.name)
		}
		buf := doc.NewBuffer(src)
		if _, err := buf.Apply([]doc.ByteEdit{edit}); err != nil {
			t.Fatalf("%s: Buffer.Apply: %v", c.name, err)
		}
		if got, want := buf.Text()[:len("before\n\n")], "before\n\n"; got != want {
			t.Fatalf("%s: text before the table = %q, want %q", c.name, got, want)
		}
		if got, want := buf.Text()[len(buf.Text())-len("\n\nafter\n"):], "\n\nafter\n"; got != want {
			t.Fatalf("%s: text after the table = %q, want %q", c.name, got, want)
		}
		checkSelection(t, sel, 0, buf.Len())
		text := buf.Text()
		reparsed, ok := Parse(text, len("before\n\n"), len(text))
		if !ok {
			t.Fatalf("%s: the table no longer parses:\n%s", c.name, text)
		}
		if got, want := reparsed.ColCount(), tbl.ColCount(); c.name != "InsertCol" && c.name != "DeleteCol" && got != want {
			t.Fatalf("%s: ColCount = %d, want %d", c.name, got, want)
		}
		checkSpans(t, text, reparsed)
	}
}

// mygoTable parses src with mygo's Markdown parser and returns the alignments
// and the raw text of every cell of the first table it holds.
func mygoTable(t *testing.T, src string) (aligns []parser.Align, rows [][]string, ok bool) {
	t.Helper()
	d := parser.New(parser.Default)
	d.Set(src)
	for i := 0; i < d.Len(); i++ {
		blk := d.Block(i)
		if blk.Kind != parser.Table {
			continue
		}
		aligns = blk.Align
		for r := range d.Children(i) {
			if d.Block(r).Kind != parser.TableRow {
				continue
			}
			cells := make([]string, 0, len(aligns))
			for c := range d.Children(r) {
				cell := d.Block(c)
				if cell.Kind != parser.TableCell {
					continue
				}
				if cell.End <= cell.Start {
					cells = append(cells, "")
					continue
				}
				cells = append(cells, src[cell.Start:cell.End])
			}
			rows = append(rows, cells)
		}
		return aligns, rows, true
	}
	return nil, nil, false
}

func TestParserAgreement(t *testing.T) {
	for _, src := range []string{
		"| Name | Age |\n| --- | ---: |\n| Ada | 36 |\n",
		"a | b\n--- | :---:\n1 | 2\n",
		"| 名称 | 值 |\n| :--- | --- |\n| 张三 | 42 |\n",
		"| a\\|b | b |\n| --- | --- |\n| `c\\|d` | 2 |\n",
		"> | a | b |\n> | --- | :---: |\n> | 1 | 2 |\n",
		"| a | b | c |\n| --- | :-: | ---: |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n",
		"| a | b |\n| --- | --- |\n",
		"| **bold** | `code` |\n| --- | --- |\n| [link](https://example.com) | ==hi== |\n",
	} {
		tbl := mustParse(t, src)
		formatted := tbl.Format()

		mygoAligns, mygoRows, ok := mygoTable(t, formatted)
		if !ok {
			t.Fatalf("mygo's parser finds no table in:\n%s\nfrom %q", formatted, src)
		}
		if got, want := len(mygoAligns), tbl.ColCount(); got != want {
			t.Fatalf("mygo sees %d columns in\n%s\nwant %d", got, formatted, want)
		}
		if got, want := len(mygoRows), tbl.RowCount(); got != want {
			t.Fatalf("mygo sees %d rows in\n%s\nwant %d", got, formatted, want)
		}
		for c := range mygoAligns {
			if got, want := Align(mygoAligns[c]), tbl.Aligns[c]; got != want {
				t.Fatalf("column %d aligns %v in mygo, want %v:\n%s", c, got, want, formatted)
			}
		}
		if !slices.EqualFunc(mygoRows, rawsOf(tbl), slices.Equal[[]string, string]) {
			t.Fatalf("mygo reads cells %q in\n%s\nwant %q", mygoRows, formatted, rawsOf(tbl))
		}
	}
}

func TestFormatWidensForMarkers(t *testing.T) {
	src := "| a | b | c |\n| :-: | :-- | --: |\n"
	tbl := mustParse(t, src)
	want := "| a     | b    | c    |\n| :---: | :--- | ---: |"
	if got := tbl.Format(); got != want {
		t.Fatalf("Format =\n%s\nwant\n%s", got, want)
	}
}

// TestFormatEscapesCellPipes checks Format writes every bare pipe of a cell
// escaped, a code span's included, so that mygo's parser reads the same cells
// back and the table never falls apart there.
func TestFormatEscapesCellPipes(t *testing.T) {
	for _, c := range []struct{ src, want string }{
		{
			"| `x|y` | b |\n| --- | --- |\n| 1 | 2 |\n",
			"| `x\\|y` | b   |\n| ------ | --- |\n| 1      | 2   |",
		},
		{
			"| ``a|b`` | b |\n| --- | :---: |\n| `c|d` | 2 |\n",
			"| ``a\\|b`` | b     |\n| -------- | :---: |\n| `c\\|d`   | 2     |",
		},
		{
			"| a\\|b | b |\n| --- | --- |\n| 1 | 2 |\n",
			"| a\\|b | b   |\n| ---- | --- |\n| 1    | 2   |",
		},
	} {
		tbl := mustParse(t, c.src)
		if got := tbl.Format(); got != c.want {
			t.Fatalf("Format of %q =\n%q\nwant\n%q", c.src, got, c.want)
		}
		aligns, rows, ok := mygoTable(t, c.want)
		if !ok {
			t.Fatalf("mygo's parser finds no table in:\n%s\nfrom %q", c.want, c.src)
		}
		if got, want := len(aligns), tbl.ColCount(); got != want {
			t.Fatalf("mygo sees %d columns in:\n%s\nwant %d", got, c.want, want)
		}
		if want := escapedRawsOf(tbl); !slices.EqualFunc(rows, want, slices.Equal[[]string, string]) {
			t.Fatalf("mygo reads cells %q in:\n%s\nwant %q", rows, c.want, want)
		}
	}
}
