package table

import (
	"slices"
	"strings"
	"testing"

	"github.com/wmasfoe/md-editor/internal/doc"
)

// FuzzParseAndFormat checks that no input makes the parser or the formatter
// panic, that a table's cells always hold the source they claim, that
// formatting is idempotent and that every command returns an edit inside the
// source with a selection inside the edited text.
func FuzzParseAndFormat(f *testing.F) {
	seeds := []string{
		"| a | b |\n| --- | --- |\n| 1 | 2 |\n",
		"a|b\n-|-\n1|2\n",
		"| 名称 | 值 |\n| :--- | ---: |\n| 张三 | 42 |\n",
		"> | a | b |\n> | --- | :---: |\n> | 1 | 2 |\n",
		"> > | `x|y` | b |\n> > | --- | --- |\n> > | a\\|b | 2 |\n",
		"| a | b |\n| :-: | --- |\n| 1 |\n| 1 | 2 | 3 |\n",
		"| a | b |\n| --- | --- |\n",
		"| | |\n| --- | --- |\n| | |\n",
		"",
		"|",
		"| --- |",
		"| a |\n| --- |\n\t\t\n",
		"0|0\n-|-\n0",
	}
	for _, s := range seeds {
		f.Add(s)
	}

	f.Fuzz(func(t *testing.T, src string) {
		tbl, ok := Parse(src, 0, len(src))
		if !ok {
			// Any range must be safe to probe even when the block is no table.
			for _, span := range [][2]int{{0, len(src)}, {len(src) / 2, len(src)}, {-1, len(src) + 1}} {
				if tbl, ok := Parse(src, span[0], span[1]); ok {
					checkTableInvariants(t, src, tbl)
				}
			}
			return
		}
		checkTableInvariants(t, src, tbl)
		checkFormatIsCanonical(t, src, tbl)
		checkCommands(t, src, tbl)
	})
}

// checkTableInvariants fails when the parsed table contradicts its source.
func checkTableInvariants(t *testing.T, src string, tbl *Table) {
	t.Helper()
	if tbl.ColCount() < 1 || tbl.RowCount() < 1 {
		t.Fatalf("table of %d columns and %d rows", tbl.ColCount(), tbl.RowCount())
	}
	if !tbl.Rows[0].Header {
		t.Fatalf("the first row is not the header")
	}
	if tbl.SrcStart < 0 || tbl.SrcEnd > len(src) || tbl.SrcEnd < tbl.SrcStart {
		t.Fatalf("region [%d,%d) is outside a source of %d bytes", tbl.SrcStart, tbl.SrcEnd, len(src))
	}
	if len(src) > 0 && tbl.SrcStart < len(src) && src[tbl.SrcStart] == '\n' {
		t.Fatalf("the region starts on a line terminator at %d", tbl.SrcStart)
	}
	for c, a := range tbl.Aligns {
		if a > AlignRight {
			t.Fatalf("column %d aligns %d, beyond AlignRight", c, a)
		}
	}
	for r, row := range tbl.Rows {
		if len(row.Cells) != tbl.ColCount() {
			t.Fatalf("row %d holds %d cells, want %d", r, len(row.Cells), tbl.ColCount())
		}
		if row.LineStart > row.LineEnd || row.LineEnd > len(src) {
			t.Fatalf("row %d spans [%d,%d) of a source of %d bytes", r, row.LineStart, row.LineEnd, len(src))
		}
		if r > 0 && row.LineStart <= tbl.Rows[r-1].LineEnd {
			t.Fatalf("row %d starts at %d, not after row %d ending at %d", r, row.LineStart, r-1, tbl.Rows[r-1].LineEnd)
		}
		for c, cell := range row.Cells {
			if cell.SrcStart < tbl.SrcStart || cell.SrcEnd > tbl.SrcEnd || cell.SrcStart > cell.SrcEnd {
				t.Fatalf("cell (%d,%d) spans [%d,%d) outside [%d,%d)", r, c, cell.SrcStart, cell.SrcEnd, tbl.SrcStart, tbl.SrcEnd)
			}
			if got := src[cell.SrcStart:cell.SrcEnd]; got != cell.Raw {
				t.Fatalf("cell (%d,%d) reads %q, want %q", r, c, got, cell.Raw)
			}
			if strings.Trim(cell.Raw, " \t") != cell.Raw {
				t.Fatalf("cell (%d,%d) raw %q keeps its padding", r, c, cell.Raw)
			}
			if strings.ContainsAny(cell.Raw, "\r\n") {
				t.Fatalf("cell (%d,%d) raw %q holds a line break", r, c, cell.Raw)
			}
			if got := DisplayWidth(cell.Raw); got < 0 {
				t.Fatalf("cell (%d,%d) has width %d", r, c, got)
			}
			// A cell padded in after the last one shares its offset with the
			// cell before it, so only a cell with text must map back to itself.
			if cell.Raw == "" {
				continue
			}
			if gotRow, gotCol, ok := tbl.CellAtOffset(cell.SrcStart); !ok || gotRow != r || gotCol != c {
				t.Fatalf("cell (%d,%d) at %d maps to (%d,%d, %v)", r, c, cell.SrcStart, gotRow, gotCol, ok)
			}
		}
	}
}

// checkFormatIsCanonical fails when Format's output does not parse back to the
// same table, or when formatting it again changes it.
func checkFormatIsCanonical(t *testing.T, src string, tbl *Table) {
	t.Helper()
	out := tbl.Format()
	if strings.HasSuffix(out, "\n") {
		t.Fatalf("Format ends with a line terminator: %q", out)
	}
	again, ok := Parse(out, 0, len(out))
	if !ok {
		t.Fatalf("Format output is no table:\n%s\nfrom %q", out, src)
	}
	checkTableInvariants(t, out, again)
	if !slices.Equal(again.Aligns, tbl.Aligns) {
		t.Fatalf("aligns changed to %v from %v:\n%s", again.Aligns, tbl.Aligns, out)
	}
	if again.RowCount() != tbl.RowCount() {
		t.Fatalf("rows changed to %d from %d:\n%s", again.RowCount(), tbl.RowCount(), out)
	}
	if !slices.EqualFunc(rawsOf(again), escapedRawsOf(tbl), slices.Equal[[]string, string]) {
		t.Fatalf("cells changed to %q from %q:\n%s", rawsOf(again), escapedRawsOf(tbl), out)
	}
	if got := again.Format(); got != out {
		t.Fatalf("Format is not idempotent:\n%q\n%q", out, got)
	}

	// Every cell is written escaped, so mygo's parser splits the same rows and
	// reads the same cells back, where the two parsers agree on the block at
	// all.
	if !mygoReadsQuotePrefix(tbl.QuotePrefix) {
		return
	}
	aligns, rows, ok := mygoTable(t, out)
	if !ok {
		t.Fatalf("mygo's parser finds no table in:\n%s\nfrom %q", out, src)
	}
	if len(aligns) != tbl.ColCount() || len(rows) != tbl.RowCount() {
		t.Fatalf("mygo reads %d columns and %d rows, want %d and %d:\n%s", len(aligns), len(rows), tbl.ColCount(), tbl.RowCount(), out)
	}
	for c := range aligns {
		if Align(aligns[c]) != tbl.Aligns[c] {
			t.Fatalf("mygo aligns column %d %v, want %v:\n%s", c, Align(aligns[c]), tbl.Aligns[c], out)
		}
	}
	if !slices.EqualFunc(rows, escapedRawsOf(tbl), slices.Equal[[]string, string]) {
		t.Fatalf("mygo reads cells %q, want %q:\n%s", rows, escapedRawsOf(tbl), out)
	}
}

// mygoReadsQuotePrefix reports whether mygo's parser can be expected to read a
// table under quote at all. It parts ways with Parse in two places, both on
// where a block quote's content begins: mygo expands a tab after a quote marker
// to the next tab stop, so that a row two columns past it is indented code to
// it, where Parse reads the tab as part of the marker, as cmark's block quote
// section has it; and mygo bounds nested quotes at 100 levels, as cmark does,
// where Parse reads any depth.
func mygoReadsQuotePrefix(quote string) bool {
	return !strings.ContainsRune(quote, '\t') && strings.Count(quote, ">") < mygoMaxQuoteDepth
}

// mygoMaxQuoteDepth is the deepest quote mygo's parser nests, its maxDepth.
const mygoMaxQuoteDepth = 100

// checkCommands fails when a command panics, returns an edit outside the source
// or a selection outside the edited text, or leaves a table that does not parse
// or whose shape is not what the command promises.
func checkCommands(t *testing.T, src string, tbl *Table) {
	t.Helper()
	rows, cols := tbl.RowCount(), tbl.ColCount()
	lastRow, lastCol := rows-1, cols-1

	checkEdit := func(name string, edit doc.ByteEdit, sel doc.Selection) string {
		t.Helper()
		if edit.Start < 0 || edit.End < edit.Start || edit.End > len(src) {
			t.Fatalf("%s: edit [%d,%d) is outside a source of %d bytes", name, edit.Start, edit.End, len(src))
		}
		out := src[:edit.Start] + edit.Text + src[edit.End:]
		if sel.Anchor < 0 || sel.Anchor > len(out) || sel.Head < 0 || sel.Head > len(out) {
			t.Fatalf("%s: selection %+v is outside the edited text of %d bytes", name, sel, len(out))
		}
		return out
	}
	checkShape := func(name, out string, wantCols, wantRows int) {
		t.Helper()
		after, ok := Parse(out, 0, len(out))
		if !ok {
			t.Fatalf("%s: the edited text is no table:\n%s", name, out)
		}
		checkTableInvariants(t, out, after)
		if after.ColCount() != wantCols || after.RowCount() != wantRows {
			t.Fatalf("%s: %d columns and %d rows, want %d and %d:\n%s", name, after.ColCount(), after.RowCount(), wantCols, wantRows, out)
		}
	}

	if edit, sel, ok := InsertRow(src, tbl, 0, false); ok {
		checkShape("InsertRow(0, false)", checkEdit("InsertRow", edit, sel), cols, rows+1)
	}
	if edit, sel, ok := InsertRow(src, tbl, lastRow, true); ok {
		checkShape("InsertRow(last, true)", checkEdit("InsertRow", edit, sel), cols, rows+1)
	}
	if _, sel, ok := InsertRow(src, tbl, rows, true); ok {
		t.Fatalf("InsertRow past the last row = true with selection %+v", sel)
	}
	if rows > 1 {
		if edit, sel, ok := DeleteRow(src, tbl, lastRow); ok {
			checkShape("DeleteRow(last)", checkEdit("DeleteRow", edit, sel), cols, rows-1)
		}
	}
	if _, _, ok := DeleteRow(src, tbl, 0); ok {
		t.Fatalf("DeleteRow(0) = true, want the header protected")
	}
	if edit, sel, ok := InsertCol(src, tbl, lastCol, true); ok {
		checkShape("InsertCol(last, true)", checkEdit("InsertCol", edit, sel), cols+1, rows)
	}
	if edit, sel, ok := InsertCol(src, tbl, 0, false); ok {
		checkShape("InsertCol(0, false)", checkEdit("InsertCol", edit, sel), cols+1, rows)
	}
	if cols > 1 {
		if edit, sel, ok := DeleteCol(src, tbl, lastCol); ok {
			checkShape("DeleteCol(last)", checkEdit("DeleteCol", edit, sel), cols-1, rows)
		}
	}
	if _, _, ok := DeleteCol(src, tbl, 0); ok && cols <= 1 {
		t.Fatalf("DeleteCol of the only column = true, want false")
	}
	if edit, sel, ok := CycleAlign(src, tbl, lastCol); ok {
		checkShape("CycleAlign", checkEdit("CycleAlign", edit, sel), cols, rows)
	}
	if edit, sel, ok := SetAlign(src, tbl, 0, AlignCenter); ok {
		out := checkEdit("SetAlign", edit, sel)
		checkShape("SetAlign", out, cols, rows)
		if after, ok := Parse(out, 0, len(out)); ok && after.Aligns[0] != AlignCenter {
			t.Fatalf("SetAlign(0, center) left column 0 at %v", after.Aligns[0])
		}
	}
	if edit, sel, ok := SetCell(src, tbl, lastRow, lastCol, "x|y\nz"); ok {
		checkShape("SetCell", checkEdit("SetCell", edit, sel), cols, rows)
	}
	// A cell's injected text may hold a backtick that pairs with a stray one of
	// the cell before it and swallows a separator, so only the bounds of this
	// edit are promised: SetCell escapes pipes, not backticks.
	if edit, sel, ok := SetCell(src, tbl, lastRow, lastCol, "`a|b`"); ok {
		checkEdit("SetCell(code span)", edit, sel)
	}
	if edit, sel, ok := FormatTable(src, tbl, lastRow, lastCol); ok {
		checkShape("FormatTable", checkEdit("FormatTable", edit, sel), cols, rows)
	}
	if edit, _, ok := FormatTable(src, tbl, 0, 0); ok && edit.Text == "" {
		t.Fatalf("FormatTable returned an empty edit")
	}

	if edit, sel, ok := MoveCell(src, tbl, lastRow, lastCol, 1); ok {
		if edit == nil {
			t.Fatalf("MoveCell from the last cell = true without an edit, want a new row")
		}
		checkShape("MoveCell(last)", checkEdit("MoveCell", *edit, sel), cols, rows+1)
	}
	if _, _, ok := MoveCell(src, tbl, 0, 0, 1); ok && rows > 0 && cols > 0 {
		// Selection only, no edit.
	}
	if _, _, ok := MoveCell(src, tbl, 0, 0, -1); ok {
		t.Fatalf("MoveCell(0, 0, -1) = true, want false")
	}
	if sel, ok := MoveVertical(tbl, lastRow, lastCol, 1); ok {
		if sel.Anchor < 0 || sel.Anchor > len(src) || sel.Head < 0 || sel.Head > len(src) {
			t.Fatalf("MoveVertical selection %+v is outside the source", sel)
		}
	}
	if _, ok := MoveVertical(tbl, 0, 0, -1); ok {
		t.Fatalf("MoveVertical above the header = true, want false")
	}
}
