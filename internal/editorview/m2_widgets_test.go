package editorview

import (
	"strings"
	"testing"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/wmasfoe/md-editor/internal/geometry"
	"github.com/wmasfoe/md-editor/internal/mermaid"
	"github.com/wmasfoe/md-editor/internal/table"
	"github.com/wmasfoe/md-editor/internal/typeset"
)

// --- Shared helpers for the M2 Wave 2B widget tests ---

// widgetCanvas returns the canvas of a mounted controller.
func widgetCanvas(ctrl *Controller) *WYSIWYGCanvas { return ctrl.Canvas() }

// repaint forces a frame that really paints the canvas.
func repaint(tt *ui.Tester, c *WYSIWYGCanvas) {
	if c.el != (ui.Element{}) {
		c.el.Repaint()
	}
	tt.Frame()
}

// clickContent clicks at a content-space point of the canvas.
func clickContent(t *testing.T, tt *ui.Tester, c *WYSIWYGCanvas, cx, cy float64) {
	t.Helper()
	ep := c.viewport.ContentToElement(geometry.Point{X: cx, Y: cy})
	p := ui.Point{X: float32(ep.X), Y: float32(ep.Y)}
	tt.PressButton(p, 0, 1)
	tt.ReleaseButton(p, 0)
}

// clickBlockContent clicks at a block-relative content-space point.
func clickBlockContent(t *testing.T, tt *ui.Tester, c *WYSIWYGCanvas, blockIdx int, lx, ly float64) {
	t.Helper()
	cx := lx + float64(c.meta[blockIdx].indentX)
	cy := ly + c.heights.PrefixSum(blockIdx)
	clickContent(t, tt, c, cx, cy)
}

// tableBlockIndex returns the index of the first BlockTableRaw of the canvas.
func tableBlockIndex(t *testing.T, c *WYSIWYGCanvas) int {
	t.Helper()
	for i := range c.projector.Blocks() {
		if c.projector.Blocks()[i].Kind == typeset.BlockTableRaw {
			return i
		}
	}
	t.Fatalf("no BlockTableRaw in %+v", c.projector.Blocks())
	return -1
}

// parsedTableOf parses the table of block blockIdx and its layout.
func parsedTableOf(t *testing.T, c *WYSIWYGCanvas, blockIdx int) (*table.Table, *tableLayout) {
	t.Helper()
	blocks := c.projector.Blocks()
	if blockIdx < 0 || blockIdx >= len(blocks) {
		t.Fatalf("block %d out of range", blockIdx)
	}
	vb := &blocks[blockIdx]
	tbl, ok := c.parsedTable(vb)
	if !ok {
		t.Fatalf("table of block %d does not parse: %q", blockIdx, c.synDoc.Source()[vb.SrcStart:vb.SrcEnd])
	}
	lay := c.tableLayoutFor(blockIdx, vb, tbl, c.tableCardWidth(blockIdx))
	return tbl, lay
}

// clickTableCell clicks in the middle of cell (row, col) of block blockIdx.
func clickTableCell(t *testing.T, tt *ui.Tester, c *WYSIWYGCanvas, blockIdx, row, col int) {
	t.Helper()
	_, lay := parsedTableOf(t, c, blockIdx)
	if row >= len(lay.cells) || col >= len(lay.cells[row]) {
		t.Fatalf("cell (%d,%d) out of range", row, col)
	}
	cell := lay.cells[row][col]
	clickBlockContent(t, tt, c, blockIdx, float64(cell.x+cell.w/2), float64(cell.y+cell.h/2))
}

// caretCell returns the table cell of the first parsed table that holds the
// caret. It is the robust way to assert table navigation: an empty cell owns a
// zero-width source range, and the caret may sit in its padding.
func caretCell(t *testing.T, ctrl *Controller) (row, col int, ok bool) {
	t.Helper()
	c := widgetCanvas(ctrl)
	bIdx := tableBlockIndex(t, c)
	blocks := c.projector.Blocks()
	tbl, parsed := table.Parse(ctrl.Text(), blocks[bIdx].SrcStart, blocks[bIdx].SrcEnd)
	if !parsed {
		t.Fatalf("table stopped parsing: %q", ctrl.Text())
	}
	return tableCaretCell(tbl, ctrl.Session().Selection().Head)
}

// requireCaretCell asserts the caret sits in cell (wantRow, wantCol).
func requireCaretCell(t *testing.T, ctrl *Controller, what string, wantRow, wantCol int) {
	t.Helper()
	row, col, ok := caretCell(t, ctrl)
	if !ok || row != wantRow || col != wantCol {
		caret := ctrl.Session().Selection().Head
		t.Fatalf("%s: caret %d is in cell (%d,%d) ok=%v, want (%d,%d)\nsrc=%q",
			what, caret, row, col, ok, wantRow, wantCol, ctrl.Text())
	}
}

// 1. GFM tables: rendering, parsing and click hit testing.
func TestTableGridParsesRendersAndHitTestsCells(t *testing.T) {
	src := "| 名字 | 数量 |\n| :--- | ---: |\n| 苹果 | 3 |\n| 梨 | 12 |\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)

	bIdx := tableBlockIndex(t, c)
	tbl, lay := parsedTableOf(t, c, bIdx)
	if tbl.RowCount() != 3 || tbl.ColCount() != 2 {
		t.Fatalf("parsed %dx%d table, want 3x2", tbl.RowCount(), tbl.ColCount())
	}
	if lay.height <= 0 || len(lay.cells) != 3 || len(lay.cells[0]) != 2 {
		t.Fatalf("layout cells = %dx%d height=%.1f", len(lay.cells), len(lay.cells[0]), lay.height)
	}
	if c.meta[bIdx].blockH < lay.height-0.5 || c.meta[bIdx].blockH > lay.height+0.5 {
		t.Fatalf("blockH = %.1f, want the grid height %.1f", c.meta[bIdx].blockH, lay.height)
	}
	if lay.aligns[0] != table.AlignLeft || lay.aligns[1] != table.AlignRight {
		t.Fatalf("aligns = %v, want [left right]", lay.aligns)
	}
	for r := range lay.cells {
		for col := range lay.cells[r] {
			if lay.cells[r][col].h <= 0 {
				t.Fatalf("cell (%d,%d) has no height", r, col)
			}
		}
	}

	// A click in the middle of the data cell (2,1) lands in that cell.
	clickTableCell(t, tt, c, bIdx, 2, 1)
	requireCaretCell(t, ctrl, "click in (2,1)", 2, 1)

	// The caret rectangle lives inside the cell's own box, which is what the
	// macOS IME candidate window anchors to.
	_, lay = parsedTableOf(t, c, bIdx)
	cr, ok := c.caretContentRect()
	if !ok {
		t.Fatal("caretContentRect reported no caret inside a table cell")
	}
	cellRect := lay.cells[2][1]
	cellLeft := float64(c.meta[bIdx].indentX + cellRect.x)
	cellTop := c.heights.PrefixSum(bIdx) + float64(cellRect.y)
	if cr.X < cellLeft || cr.X > cellLeft+float64(cellRect.w) {
		t.Fatalf("caret X %.1f outside cell [%.1f,%.1f]", cr.X, cellLeft, cellLeft+float64(cellRect.w))
	}
	if cr.Y < cellTop || cr.Y > cellTop+float64(cellRect.h) {
		t.Fatalf("caret Y %.1f outside cell [%.1f,%.1f]", cr.Y, cellTop, cellTop+float64(cellRect.h))
	}

	// BoundsForRange for the same caret stays inside the same cell too (it is
	// in element coordinates, so compare after converting back to content).
	sel2 := c.Selection()
	bounds, _, ok := c.BoundsForRange(sel2.Range)
	if !ok {
		t.Fatal("BoundsForRange reported nothing inside a table cell")
	}
	bContent := c.viewport.ElementRectToContent(geometry.Rect{
		X: float64(bounds.X), Y: float64(bounds.Y), W: float64(bounds.W), H: float64(bounds.H),
	})
	if bContent.X < cellLeft-1 || bContent.X > cellLeft+float64(cellRect.w) {
		t.Fatalf("BoundsForRange X %.1f outside cell [%.1f,%.1f]", bContent.X, cellLeft, cellLeft+float64(cellRect.w))
	}
	if bContent.Y < cellTop-1 || bContent.Y > cellTop+float64(cellRect.h) {
		t.Fatalf("BoundsForRange Y %.1f outside cell [%.1f,%.1f]", bContent.Y, cellTop, cellTop+float64(cellRect.h))
	}

	// A click in the header cell selects header text.
	clickTableCell(t, tt, c, bIdx, 0, 0)
	requireCaretCell(t, ctrl, "click in (0,0)", 0, 0)
}

// 2. Tab / Shift+Tab walk the cells, Tab in the last cell appends a row and a
// single undo takes that row away again.
func TestTableTabNavigationAndUndo(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| c | d |\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	bIdx := tableBlockIndex(t, c)
	tbl, _ := parsedTableOf(t, c, bIdx)
	if tbl.RowCount() != 2 {
		t.Fatalf("fixture parsed %d rows, want 2", tbl.RowCount())
	}

	clickTableCell(t, tt, c, bIdx, 0, 0)
	tt.Key(0, ui.KeyTab)
	requireCaretCell(t, ctrl, "Tab from header a", 0, 1)
	tt.Key(0, ui.KeyTab)
	requireCaretCell(t, ctrl, "Tab to the data row", 1, 0)
	tt.Key(0, ui.KeyTab)
	requireCaretCell(t, ctrl, "Tab to the last cell", 1, 1)

	// Tab in the very last cell appends a row and lands in its first cell.
	rowsBefore := tbl.RowCount()
	tt.Key(0, ui.KeyTab)
	tbl, _ = parsedTableOf(t, c, bIdx)
	if tbl.RowCount() != rowsBefore+1 {
		t.Fatalf("Tab in the last cell left %d rows, want %d\nsrc=%q", tbl.RowCount(), rowsBefore+1, ctrl.Text())
	}
	requireCaretCell(t, ctrl, "Tab in the last cell", rowsBefore, 0)
	if got := ctrl.Text(); got != "| a   | b   |\n| --- | --- |\n| c   | d   |\n|     |     |\n" {
		t.Fatalf("after appending a row:\n%q", got)
	}

	// One Cmd+Z takes the appended row away again.
	tt.Key(ui.Cmd, ui.KeyZ)
	tbl, _ = parsedTableOf(t, c, bIdx)
	if tbl.RowCount() != rowsBefore {
		t.Fatalf("undo left %d rows, want %d", tbl.RowCount(), rowsBefore)
	}

	// Shift+Tab walks back one cell.
	clickTableCell(t, tt, c, bIdx, 1, 1)
	tt.Key(ui.Shift, ui.KeyTab)
	requireCaretCell(t, ctrl, "Shift+Tab", 1, 0)

	// Shift+Tab in the first cell is a no-op inside the table, not an indent.
	clickTableCell(t, tt, c, bIdx, 0, 0)
	before := ctrl.Text()
	tt.Key(ui.Shift, ui.KeyTab)
	if got := ctrl.Text(); got != before {
		t.Fatalf("Shift+Tab in the first cell changed the source:\n%q", got)
	}
	requireCaretCell(t, ctrl, "Shift+Tab in the first cell", 0, 0)
}

// 3. Up and Down walk a table column and leave the table at its edges.
func TestTableArrowUpDownColumnAndExit(t *testing.T) {
	src := "before\n\n| a | b |\n| --- | --- |\n| c | d |\n| e | f |\n\nafter\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	bIdx := tableBlockIndex(t, c)

	clickTableCell(t, tt, c, bIdx, 0, 1)
	tt.Key(0, ui.KeyDown)
	requireCaretCell(t, ctrl, "Down from the header", 1, 1)
	tt.Key(0, ui.KeyDown)
	requireCaretCell(t, ctrl, "Down to the last row", 2, 1)
	// Down on the last row leaves the table.
	tt.Key(0, ui.KeyDown)
	if b := c.projector.BlockIndexAtSrc(ctrl.Session().Selection().Head); b == bIdx {
		t.Fatalf("Down on the last row stayed inside the table (block %d)", b)
	}
	// Up from the first data row goes back to the header; up again leaves.
	clickTableCell(t, tt, c, bIdx, 1, 0)
	tt.Key(0, ui.KeyUp)
	requireCaretCell(t, ctrl, "Up to the header", 0, 0)
	tt.Key(0, ui.KeyUp)
	if b := c.projector.BlockIndexAtSrc(ctrl.Session().Selection().Head); b == bIdx {
		t.Fatalf("Up on the header row stayed inside the table (block %d)", b)
	}
}

// 4. Enter walks down a column and appends a row on the last one; Shift+Enter
// inserts an intra-cell "<br>".
func TestTableEnterAndShiftEnter(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| c | d |\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	bIdx := tableBlockIndex(t, c)

	clickTableCell(t, tt, c, bIdx, 0, 1)
	tt.Key(0, ui.KeyEnter)
	requireCaretCell(t, ctrl, "Enter from the header", 1, 1)

	// Enter on the last row appends one, in the same column.
	tt.Key(0, ui.KeyEnter)
	tbl, _ := parsedTableOf(t, c, bIdx)
	if tbl.RowCount() != 3 {
		t.Fatalf("Enter on the last row left %d rows, want 3\n%q", tbl.RowCount(), ctrl.Text())
	}
	requireCaretCell(t, ctrl, "Enter on the last row", 2, 1)

	// Shift+Enter inserts a line break inside the cell instead of a new row.
	rowsBefore := tbl.RowCount()
	tt.Key(ui.Shift, ui.KeyEnter)
	tbl, _ = parsedTableOf(t, c, bIdx)
	if tbl.RowCount() != rowsBefore {
		t.Fatalf("Shift+Enter changed the row count to %d", tbl.RowCount())
	}
	if !strings.Contains(ctrl.Text(), "<br>") {
		t.Fatalf("Shift+Enter did not insert <br>: %q", ctrl.Text())
	}
}

// 5. The inline toolbar runs every command as one undoable GFM rewrite.
func TestTableToolbarActionsAreSingleUndoableEdits(t *testing.T) {
	src := "| a | b |\n| :--- | ---: |\n| c | d |\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	bIdx := tableBlockIndex(t, c)

	clickTableCell(t, tt, c, bIdx, 1, 0)
	before := ctrl.Text()

	actions := []tableToolbarAction{
		tableActionInsertRow,
		tableActionDeleteRow,
		tableActionInsertCol,
		tableActionDeleteCol,
		tableActionAlignLeft,
		tableActionAlignCenter,
		tableActionAlignRight,
		tableActionFormat,
	}
	applied := 0
	for _, action := range actions {
		start := ctrl.Text()
		if !c.runTableToolbarAction(bIdx, action) {
			// Some commands legitimately report "nothing to do" on a canonical
			// table: formatting it again, or aligning a column the same way.
			continue
		}
		applied++
		after := ctrl.Text()
		blocks := c.projector.Blocks()
		if _, ok := table.Parse(after, blocks[bIdx].SrcStart, blocks[bIdx].SrcEnd); !ok {
			t.Fatalf("action %d produced a table that does not parse:\n%q", action, after)
		}
		tt.Frame()
		if !ctrl.CanUndo() {
			t.Fatalf("action %d left nothing to undo", action)
		}
		tt.Key(ui.Cmd, ui.KeyZ)
		if got := ctrl.Text(); got != start {
			t.Fatalf("action %d was not a single undo step:\n got %q\nwant %q", action, got, start)
		}
	}
	if applied < 6 {
		t.Fatalf("only %d toolbar actions changed the table", applied)
	}
	if got := ctrl.Text(); got != before {
		t.Fatalf("toolbar round trip changed the document:\n got %q\nwant %q", got, before)
	}

	// The buttons are laid out and hit-testable while the table is focused.
	clickTableCell(t, tt, c, bIdx, 0, 0)
	_, lay := parsedTableOf(t, c, bIdx)
	if len(lay.buttons) != 8 {
		t.Fatalf("toolbar has %d buttons, want 8", len(lay.buttons))
	}
	btn := lay.buttons[0]
	cpX := float64(c.meta[bIdx].indentX) + float64(btn.rect.X+btn.rect.W/2)
	cpY := c.heights.PrefixSum(bIdx) + float64(btn.rect.Y+btn.rect.H/2)
	rowsBefore := len(strings.Split(ctrl.Text(), "\n"))
	clickContent(t, tt, c, cpX, cpY)
	if got := len(strings.Split(ctrl.Text(), "\n")); got != rowsBefore+1 {
		t.Fatalf("clicking +行 left %d lines, want %d\n%q", got, rowsBefore+1, ctrl.Text())
	}
	if act, ok := c.tableToolbarActionAt(bIdx, btn.rect.X+btn.rect.W/2, btn.rect.Y+btn.rect.H/2); !ok || act != tableActionInsertRow {
		t.Fatalf("toolbar hit test = (%v,%v), want the insert-row button", act, ok)
	}
	// The alignment buttons highlight the active column's alignment: the
	// caret sits in the left-aligned first column.
	if !lay.buttons[4].active {
		t.Errorf("the left-align button is not highlighted: %+v", lay.buttons)
	}
	if lay.buttons[5].active || lay.buttons[6].active {
		t.Errorf("another alignment button is highlighted too: %+v", lay.buttons)
	}
	clickTableCell(t, tt, c, bIdx, 0, 1)
	_, lay = parsedTableOf(t, c, bIdx)
	if !lay.buttons[6].active || lay.buttons[4].active {
		t.Errorf("the right-align button does not follow the caret's column: %+v", lay.buttons)
	}
}

// 6. Cmd+Option+T inserts a 3x3 table and drops the caret in its first cell.
func TestTableInsertShortcut(t *testing.T) {
	ctrl, tt := mountController(t, "hello", Options{FontSize: 16})
	tt.Key(ui.Cmd|ui.Alt, ui.KeyT)

	txt := ctrl.Text()
	at := strings.Index(txt, "|")
	if at < 0 {
		t.Fatalf("Cmd+Option+T inserted no table: %q", txt)
	}
	tbl, ok := table.Parse(txt, at, len(txt))
	if !ok {
		t.Fatalf("Cmd+Option+T produced no parseable table:\n%q", txt)
	}
	if tbl.RowCount() != 4 || tbl.ColCount() != 3 {
		t.Fatalf("inserted %dx%d table, want 4 rows (header + 3) by 3 columns", tbl.RowCount(), tbl.ColCount())
	}
	requireCaretCell(t, ctrl, "caret after inserting a 3x3 table", 0, 0)
	if !ctrl.CanUndo() || !ctrl.Undo() {
		t.Fatal("inserted table could not be undone")
	}
	if got := ctrl.Text(); got != "hello" {
		t.Fatalf("one undo left %q, want %q", got, "hello")
	}

	// Controller.InsertTable runs the same command.
	ctrl2, _ := mountController(t, "x\n", Options{FontSize: 16})
	if !ctrl2.InsertTable(2, 2) {
		t.Fatal("Controller.InsertTable reported no edit")
	}
	txt2 := ctrl2.Text()
	at2 := strings.Index(txt2, "|")
	if tbl2, ok := table.Parse(txt2, at2, len(txt2)); !ok || tbl2.ColCount() != 2 {
		t.Fatalf("Controller.InsertTable produced %q", txt2)
	}
}

// 7. A bare "|" typed in a cell is escaped; Backspace at the cell start and
// Delete at the cell end never eat the table's own pipes.
func TestTableCellGuardAndPipeEscape(t *testing.T) {
	src := "| a | b |\n| --- | --- |\n| c | d |\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	bIdx := tableBlockIndex(t, c)

	tbl, _ := parsedTableOf(t, c, bIdx)
	cell := tbl.Rows[1].Cells[0]
	ctrl.JumpToOffset(cell.SrcStart)
	tt.Frame()

	// Backspace at the very start of a cell is a no-op: it must not eat "| ".
	before := ctrl.Text()
	tt.Key(0, ui.KeyBackspace)
	if got := ctrl.Text(); got != before {
		t.Fatalf("Backspace at the cell start changed the source:\n%q", got)
	}

	// Delete at the very end of a cell is a no-op as well.
	cell = tbl.Rows[1].Cells[1]
	ctrl.JumpToOffset(cell.SrcEnd)
	tt.Frame()
	before = ctrl.Text()
	tt.Key(0, ui.KeyDelete)
	if got := ctrl.Text(); got != before {
		t.Fatalf("Delete at the cell end changed the source:\n%q", got)
	}

	// A bare pipe typed in a cell is escaped, both through the text input path
	// (ReplaceText) and through InsertText.
	tbl, _ = parsedTableOf(t, c, bIdx)
	cell = tbl.Rows[1].Cells[0]
	ctrl.JumpToOffset(cell.SrcEnd)
	tt.Frame()
	tt.Type("|")
	if !strings.Contains(ctrl.Text(), `c\|`) {
		t.Fatalf("typing a pipe in a cell did not escape it:\n%q", ctrl.Text())
	}
	if tbl2, ok := table.Parse(ctrl.Text(), 0, len(ctrl.Text())); !ok || tbl2.ColCount() != 2 {
		t.Fatalf("the escaped pipe broke the table:\n%q", ctrl.Text())
	}
	// InsertText goes through the same guard.
	if !ctrl.InsertText("|") {
		t.Fatal("InsertText refused a pipe")
	}
	if strings.Count(ctrl.Text(), `\|`) < 2 {
		t.Fatalf("InsertText did not escape its pipe:\n%q", ctrl.Text())
	}
}

// 8. Rich HTML copy renders a GFM table with alignments.
func TestTableRenderHTMLOutput(t *testing.T) {
	src := "| L | C | R |\n| :--- | :---: | ---: |\n| a | **b** | c |\n"
	ctrl, _ := mountController(t, src, Options{FontSize: 16})
	htmlStr := ctrl.CopyDocumentHTML()
	if !strings.Contains(htmlStr, "<table>") || !strings.Contains(htmlStr, "<thead>") || !strings.Contains(htmlStr, "<tbody>") {
		t.Fatalf("no table structure in:\n%s", htmlStr)
	}
	if !strings.Contains(htmlStr, `<th style="text-align:left">`) {
		t.Fatalf("missing left alignment on the header:\n%s", htmlStr)
	}
	if !strings.Contains(htmlStr, `<th style="text-align:center">`) || !strings.Contains(htmlStr, `<td style="text-align:right">`) {
		t.Fatalf("missing center/right alignment:\n%s", htmlStr)
	}
	if !strings.Contains(htmlStr, "<strong>b</strong>") {
		t.Fatalf("cell inline markdown was not rendered:\n%s", htmlStr)
	}
	if !strings.Contains(htmlStr, "</tbody>\n</table>") {
		t.Fatalf("table not closed properly:\n%s", htmlStr)
	}
}

// findBlockKind returns the index of the first block of kind k.
func findBlockKind(t *testing.T, c *WYSIWYGCanvas, k typeset.BlockKind) int {
	t.Helper()
	for i := range c.projector.Blocks() {
		if c.projector.Blocks()[i].Kind == k {
			return i
		}
	}
	t.Fatalf("no block of kind %d in %+v", k, c.projector.Blocks())
	return -1
}

// 9. A display formula renders as vectors when unfocused, opens into source
// plus live preview when clicked, and degrades gracefully when malformed.
func TestBlockMathRendersAndExpandsOnClick(t *testing.T) {
	src := "intro\n\n$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	bIdx := findBlockKind(t, c, typeset.BlockMathBlock)

	// The caret starts in the paragraph, so the formula is rendered as a card.
	if c.blockFocused(bIdx) {
		t.Fatal("the math card is focused while the caret sits in the paragraph")
	}
	blocks := c.projector.Blocks()
	ml := c.texLayoutForBlock(bIdx, &blocks[bIdx])
	if ml.Err != "" {
		t.Fatalf("the fixture formula failed to lay out: %s", ml.Err)
	}
	if ml.Width <= 0 || len(ml.Primitives) == 0 {
		t.Fatalf("empty display list: width=%.1f primitives=%d", ml.Width, len(ml.Primitives))
	}
	if want := mathPreviewHeight(ml); c.meta[bIdx].blockH < want-0.5 || c.meta[bIdx].blockH > want+0.5 {
		t.Fatalf("unfocused math card height %.1f, want %.1f", c.meta[bIdx].blockH, want)
	}

	// A click anywhere on the card focuses the canvas and opens the source.
	layTop := c.heights.PrefixSum(bIdx)
	clickContent(t, tt, c, float64(c.meta[bIdx].indentX)+120, layTop+float64(c.meta[bIdx].blockH)/2)
	if !c.blockFocused(bIdx) {
		t.Fatal("clicking the math card did not focus it")
	}
	if got := c.projector.BlockIndexAtSrc(ctrl.Session().Selection().Head); got != bIdx {
		t.Fatalf("clicking the math card put the caret in block %d, want %d", got, bIdx)
	}
	cl := c.layoutForBlock(bIdx)
	if want := c.sourceAreaHeight(&blocks[bIdx], cl) + 1 + mathPreviewHeight(ml); c.meta[bIdx].blockH < want-0.5 || c.meta[bIdx].blockH > want+0.5 {
		t.Fatalf("focused math card height %.1f, want source+preview %.1f", c.meta[bIdx].blockH, want)
	}

	// Typing inside the source updates the live preview and the cache.
	layoutsBefore := c.texCache.Layouts
	exprBefore := strings.TrimSpace(c.blockDisplayText(bIdx))
	tt.Type("+1")
	if strings.TrimSpace(c.blockDisplayText(bIdx)) == exprBefore {
		t.Fatal("typing inside the math source did not change it")
	}
	if c.texCache.Layouts == layoutsBefore {
		t.Errorf("a changed formula did not re-lay out (Layouts=%d)", c.texCache.Layouts)
	}
	ml2 := c.texLayoutForBlock(bIdx, &blocks[c.projector.BlockIndexAtSrc(ctrl.Session().Selection().Head)])
	_ = ml2
	before := c.texCache.Layouts
	hitsBefore := c.texCache.Hits
	repaint(tt, c)
	repaint(tt, c)
	if c.texCache.Layouts != before {
		t.Errorf("an unchanged formula re-laid out on repaint (Layouts %d -> %d)", before, c.texCache.Layouts)
	}
	if c.texCache.Hits <= hitsBefore {
		t.Errorf("an unchanged formula missed the cache (Hits %d -> %d)", hitsBefore, c.texCache.Hits)
	}

	// Leaving the block collapses it back to the rendered card.
	ctrl.JumpToOffset(0)
	tt.Frame()
	if c.blockFocused(bIdx) {
		t.Error("the math card stayed focused after the caret left it")
	}
}

// 10. A malformed formula degrades to an error card without a panic.
func TestBlockMathMalformedDegradesGracefully(t *testing.T) {
	src := "intro\n\n$$\n\\frac{1}{\n$$\n\nAfter\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	bIdx := findBlockKind(t, c, typeset.BlockMathBlock)

	blocks := c.projector.Blocks()
	ml := c.texLayoutForBlock(bIdx, &blocks[bIdx])
	if ml.Err == "" {
		t.Fatalf("a malformed formula laid out without an error: %+v", ml)
	}
	if want := mathPreviewHeight(ml) + mathCardErrorH; c.meta[bIdx].blockH < want-0.5 || c.meta[bIdx].blockH > want+0.5 {
		t.Fatalf("error card height %.1f, want %.1f", c.meta[bIdx].blockH, want)
	}
	// Painting it (and the whole document around it) must not panic.
	tt.Frame()
	clickContent(t, tt, c, float64(c.meta[bIdx].indentX)+80, c.heights.PrefixSum(bIdx)+30)
	tt.Frame()
	if !c.blockFocused(bIdx) {
		t.Error("the malformed formula did not open for editing")
	}
	tt.Frame()
}

// 11. An inline formula occupies a native object box, opens into "$...$" under
// the caret, takes IME input there and collapses again when the caret leaves.
func TestInlineMathObjectExpandAndIME(t *testing.T) {
	src := "Energy $E=mc^2$ rules.\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	bIdx := c.projector.BlockIndexAtSrc(0)
	blocks := c.projector.Blocks()
	vb := &blocks[bIdx]

	atomIdx, atom := -1, typeset.DisplayRun{}
	for i, r := range vb.Inline.Runs {
		if inlineMathAtom(&r) {
			atomIdx, atom = i, r
		}
	}
	if atomIdx < 0 {
		t.Fatalf("no inline math atom in %+v", vb.Inline.Runs)
	}
	if atom.MathExpr != "E=mc^2" {
		t.Fatalf("atom MathExpr = %q, want E=mc^2", atom.MathExpr)
	}

	// The atom is shaped as an object box, and both span builders agree.
	shapeSpans := c.buildShapingSpans(vb, vb.Inline)
	if atomIdx >= len(shapeSpans) || shapeSpans[atomIdx].ObjectWidth <= 0 {
		t.Fatalf("shaping span %d carries no object box: %+v", atomIdx, shapeSpans)
	}
	paintSpans, _ := c.buildPaintSpans(bIdx, vb, vb.Inline)
	if atomIdx >= len(paintSpans) || paintSpans[atomIdx].ObjectWidth != shapeSpans[atomIdx].ObjectWidth ||
		paintSpans[atomIdx].ObjectHeight != shapeSpans[atomIdx].ObjectHeight ||
		paintSpans[atomIdx].ObjectDescent != shapeSpans[atomIdx].ObjectDescent {
		t.Fatalf("paint span object box %+v disagrees with shaping %+v",
			paintSpans[atomIdx], shapeSpans[atomIdx])
	}

	// Clicking the formula drops the caret inside its "$...$" and expands it.
	cl := c.layoutForBlock(bIdx)
	rects := cl.Selection(atom.DispStart, atom.DispEnd)
	if len(rects) == 0 {
		t.Fatal("the atom has no painted rectangle")
	}
	textX := float64(c.meta[bIdx].indentX + c.meta[bIdx].padX)
	textY := c.heights.PrefixSum(bIdx) + float64(c.meta[bIdx].padY)
	clickContent(t, tt, c, textX+float64(rects[0].X)+float64(rects[0].W/2), textY+float64(rects[0].Y)+float64(rects[0].H/2))

	if c.expandedMathBlockIdx != bIdx {
		t.Fatalf("clicking the inline formula expanded block %d, want %d", c.expandedMathBlockIdx, bIdx)
	}
	caret := ctrl.Session().Selection().Head
	mathStart, mathEnd := strings.Index(src, "$"), strings.LastIndex(src, "$")
	if !(caret > mathStart && caret < mathEnd) {
		t.Fatalf("expanded caret %d is not strictly inside the formula (%d..%d)", caret, mathStart, mathEnd)
	}
	if !strings.Contains(c.blockDisplayText(bIdx), "$E=mc^2$") {
		t.Fatalf("expanded display text %q does not show the source", c.blockDisplayText(bIdx))
	}
	if c.meta[bIdx].key.ContentRev == vb.ContentRev {
		t.Error("the expanded block kept the collapsed content revision")
	}

	// IME preedit over the expanded formula stays inside it.
	tt.Compose("zhongwen", 8)
	if c.compBlockIdx != bIdx {
		t.Fatalf("composition landed in block %d, want %d", c.compBlockIdx, bIdx)
	}
	if proj := c.effectiveInline(bIdx); proj == nil || !strings.Contains(proj.DisplayText, "zhongwen") {
		t.Fatalf("composition overlay %+v does not show the preedit", proj)
	}
	tt.Type("中文")
	if !strings.Contains(ctrl.Text(), "中文") {
		t.Fatalf("committing the preedit lost it: %q", ctrl.Text())
	}
	if !strings.Contains(ctrl.Text(), "$") {
		t.Fatalf("committing the preedit destroyed the formula markers: %q", ctrl.Text())
	}

	// Moving the caret out of the formula collapses it back to the atom.
	ctrl.JumpToOffset(0)
	tt.Frame()
	if c.expandedMathBlockIdx != -1 {
		t.Fatalf("the formula stayed expanded at block %d after the caret left", c.expandedMathBlockIdx)
	}
	if got := c.blockDisplayText(bIdx); strings.Contains(got, "$") && strings.Contains(got, "中") {
		t.Fatalf("collapsed display text still shows source: %q", got)
	}
}

// 12. Every Mermaid family lays out and paints unfocused, and every card opens
// into source plus live preview on a click.
func TestMermaidCardsLayOutPaintAndExpand(t *testing.T) {
	cases := []struct {
		name string
		body string
	}{
		{"flowchart", "flowchart LR\n  A[开始] --> B{可以?}\n  B -->|是| C[完成]\n  B -->|否| A\n"},
		{"sequence", "sequenceDiagram\n  participant A as 甲\n  participant B as 乙\n  A->>B: hello\n  B-->>A: hi\n"},
		{"state", "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Running: start\n  Running --> Idle: stop\n"},
		{"pie", "pie title 占比\n  \"甲\" : 40\n  \"乙\" : 35\n  \"丙\" : 25\n"},
		{"broken", "flowchart LR\n  A[unterminated -->\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			src := "intro\n\n```mermaid\n" + tc.body + "```\n\nAfter\n"
			ctrl, tt := mountController(t, src, Options{FontSize: 16})
			c := widgetCanvas(ctrl)
			bIdx := -1
			for i := range c.projector.Blocks() {
				if isMermaidBlock(&c.projector.Blocks()[i]) {
					bIdx = i
					break
				}
			}
			if bIdx < 0 {
				t.Fatalf("no Mermaid block in %+v", c.projector.Blocks())
			}
			blocks := c.projector.Blocks()
			sc := c.mermaidSceneForBlock(bIdx, &blocks[bIdx], 400)
			if len(sc.Primitives) == 0 {
				t.Fatalf("%s laid out no primitives: %+v", tc.name, sc)
			}
			if want := mermaidPreviewHeight(sc); c.meta[bIdx].blockH < want-0.5 || c.meta[bIdx].blockH > want+0.5 {
				t.Fatalf("unfocused card height %.1f, want %.1f", c.meta[bIdx].blockH, want)
			}
			// A real draw paints the scene without a panic.
			tt.Frame()

			// A click opens the source, which keeps the live diagram below it.
			clickContent(t, tt, c, float64(c.meta[bIdx].indentX)+60, c.heights.PrefixSum(bIdx)+40)
			if !c.blockFocused(bIdx) {
				t.Fatal("clicking the Mermaid card did not focus it")
			}
			if got := c.projector.BlockIndexAtSrc(ctrl.Session().Selection().Head); got != bIdx {
				t.Fatalf("clicking the card put the caret in block %d, want %d", got, bIdx)
			}
			cl := c.layoutForBlock(bIdx)
			if want := c.sourceAreaHeight(&blocks[bIdx], cl) + 1 + mermaidPreviewHeight(sc); c.meta[bIdx].blockH < want-0.5 || c.meta[bIdx].blockH > want+0.5 {
				t.Fatalf("focused card height %.1f, want %.1f", c.meta[bIdx].blockH, want)
			}
			// Typing re-lays the diagram out.
			layoutsBefore := c.mermaidCache.Layouts
			tt.Type("A")
			fresh := c.projector.Blocks()
			editIdx := c.projector.BlockIndexAtSrc(ctrl.Session().Selection().Head)
			c.mermaidSceneForBlock(editIdx, &fresh[editIdx], 400)
			if c.mermaidCache.Layouts == layoutsBefore {
				t.Errorf("editing the diagram did not re-lay it out: %q", ctrl.Text())
			}
			repaint(tt, c)
		})
	}
}

// 13. Theme switching repaints every cached widget without one re-layout.
func TestWidgetThemeSwitchZeroRelayout(t *testing.T) {
	src := strings.Join([]string{
		"# 混合文档",
		"",
		"Paragraph with inline math $E=mc^2$ inside.",
		"",
		"| 名字 | 数量 |",
		"| :--- | ---: |",
		"| 苹果 | 3 |",
		"| 梨 | 12 |",
		"",
		"$$",
		"\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
		"$$",
		"",
		"```mermaid",
		"flowchart LR",
		"  A[Start] --> B{OK?}",
		"  B -->|yes| C[Done]",
		"```",
		"",
		"```mermaid",
		"sequenceDiagram",
		"  A->>B: hello",
		"  B-->>A: hi",
		"```",
		"",
		"```mermaid",
		"stateDiagram-v2",
		"  [*] --> Idle",
		"  Idle --> Running: start",
		"```",
		"",
		"```mermaid",
		"pie title 占比",
		"  \"甲\" : 40",
		"  \"乙\" : 35",
		"  \"丙\" : 25",
		"```",
		"",
	}, "\n")

	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	ctrl.SetScrollY(0)
	tt.Frame()

	if c.cache.Shapes == 0 || c.texCache.Layouts == 0 || c.mermaidCache.Layouts < 4 || c.tableCache.Layouts == 0 {
		t.Fatalf("warm-up did not lay the widgets out: shapes=%d tex=%d mermaid=%d table=%d",
			c.cache.Shapes, c.texCache.Layouts, c.mermaidCache.Layouts, c.tableCache.Layouts)
	}

	type counters struct{ shapes, tex, mermaid, table int }
	snapshot := func() counters {
		return counters{c.cache.Shapes, c.texCache.Layouts, c.mermaidCache.Layouts, c.tableCache.Layouts}
	}
	base := snapshot()

	for _, pal := range []Palette{DefaultDarkPalette(), DefaultLightPalette(), DefaultDarkPalette()} {
		c.SetPalette(pal)
		tt.Frame()
		if got := snapshot(); got != base {
			t.Fatalf("a theme switch re-laid out: before=%+v after=%+v", base, got)
		}
	}

	// The palette really did change what is painted.
	if c.palette.Dark == DefaultLightPalette().Dark {
		t.Error("SetPalette did not take the new palette")
	}

	// A document edit still re-lays out, which proves the counters are live.
	ctrl.JumpToOffset(0)
	tt.Frame()
	tt.Type("x")
	tt.Frame()
	if after := snapshot(); after.shapes == base.shapes {
		t.Errorf("editing did not shape anything again: %+v", after)
	}
}

// 14. The palette carries a color for every Mermaid role and for the table and
// math surfaces, in both themes.
func TestWidgetPaletteTokens(t *testing.T) {
	for name, pal := range map[string]Palette{"light": DefaultLightPalette(), "dark": DefaultDarkPalette()} {
		for role := mermaid.RoleCanvasBg; role <= mermaid.RolePie8; role++ {
			if !pal.MermaidColor(role).IsSet() {
				t.Errorf("%s palette: Mermaid role %d has no color", name, role)
			}
		}
		if c := pal.MermaidColor(mermaid.RoleNone); c.IsSet() {
			t.Errorf("%s palette: RoleNone paints %+v", name, c)
		}
		if c := pal.MermaidColor(mermaid.ColorRole(200)); c.IsSet() {
			t.Errorf("%s palette: an out-of-range role paints %+v", name, c)
		}
		table := []style.Color{pal.TableHeaderBg, pal.TableHeaderText, pal.TableRowBg, pal.TableRowAltBg,
			pal.TableBorder, pal.TableCellFocusBg, pal.TableCellFocusRing, pal.TableToolbarBg,
			pal.TableToolbarBorder, pal.TableToolbarText, pal.TableToolbarHoverBg}
		for i, c := range table {
			if !c.IsSet() {
				t.Errorf("%s palette: table token %d is unset", name, i)
			}
		}
		math := []style.Color{pal.MathText, pal.MathCardBg, pal.MathCardBorder, pal.MathInlineBg,
			pal.MathErrorBg, pal.MathErrorBorder, pal.MathErrorText}
		for i, c := range math {
			if !c.IsSet() {
				t.Errorf("%s palette: math token %d is unset", name, i)
			}
		}
	}

	// The two themes really differ, so a theme switch is visible.
	light, dark := DefaultLightPalette(), DefaultDarkPalette()
	if light.MermaidColor(mermaid.RoleNodeFill) == dark.MermaidColor(mermaid.RoleNodeFill) {
		t.Error("light and dark Mermaid node fills are the same color")
	}
	if light.TableHeaderBg == dark.TableHeaderBg || light.MathCardBg == dark.MathCardBg {
		t.Error("light and dark table/math surfaces are the same color")
	}
}

// 15. A wide table never spills out of its card: the column widths add up to
// cardW, a short column keeps its own narrow width instead of eating the card,
// a long cell wraps instead of overflowing, and the last column's right edge
// stays on the card's edge.
func TestWideTableColumnsFitCardAndWrap(t *testing.T) {
	longOp := strings.Repeat("操作步骤", 10)   // 40 characters
	longWant := strings.Repeat("预期结果", 30) // 120 characters
	src := "| 编号 | 操作 | 预期结果 |\n| --- | --- | --- |\n| D6-01 | " + longOp + " | " + longWant + " |\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	ctrl.JumpToOffset(0)
	tt.Frame()

	bIdx := tableBlockIndex(t, c)
	blocks := c.projector.Blocks()
	tbl, ok := c.parsedTable(&blocks[bIdx])
	if !ok {
		t.Fatalf("the wide table stopped parsing: %q", ctrl.Text())
	}
	const cardW = 712
	lay := c.buildTableLayout(tbl, cardW, c.blockFontSize(&blocks[bIdx]), float32(c.lineHeight), false, -1, -1)
	if len(lay.colWs) != 3 {
		t.Fatalf("laid out %d columns, want 3", len(lay.colWs))
	}

	// The widths add up to the card exactly: no column may push the grid past
	// its right edge.
	sum := float32(0)
	for _, w := range lay.colWs {
		sum += w
	}
	if diff := sum - cardW; diff > 1 || diff < -1 {
		t.Fatalf("column widths sum to %.2f, want cardW %d (widths %v)", sum, cardW, lay.colWs)
	}

	// Every column keeps a readable floor, and the last one ends on the edge.
	floorW := min(float32(tableMinColWNarrow), cardW/float32(len(lay.colWs)))
	for col, w := range lay.colWs {
		if w < floorW-0.5 {
			t.Fatalf("column %d is %.2f wide, under the %.2f floor: %v", col, w, floorW, lay.colWs)
		}
		for row := range lay.cells {
			cell := lay.cells[row][col]
			if right := cell.x + cell.w; right > cardW+0.5 {
				t.Fatalf("cell (%d,%d) ends at %.2f, past the card's %d", row, col, right, cardW)
			}
		}
	}

	// The short number column stays compact rather than being stretched to a
	// third of the card, and it is not squeezed under its natural width either.
	if lay.colWs[0] > 96 {
		t.Errorf("the short 编号 column took %.1f of the %d card", lay.colWs[0], cardW)
	}
	if lay.colWs[0] < tableMinColWNarrow {
		t.Errorf("the short 编号 column was squeezed to %.1f", lay.colWs[0])
	}

	// The 120-character cell really wraps, and nothing of it overflows its cell.
	longCell := lay.cells[1][2]
	if longCell.layout.LineCount() < 2 {
		t.Fatalf("the 120-character cell laid out on %d line(s), want a wrap", longCell.layout.LineCount())
	}
	if longCell.layout.Width > lay.colWs[2]+0.5 {
		t.Fatalf("the 120-character cell is %.1f wide in a %.1f column", longCell.layout.Width, lay.colWs[2])
	}

	// The card is painted through the canvas's own layout, inside its width, and
	// the row grew to hold the wrapped text.
	realLay := c.tableLayoutFor(bIdx, &blocks[bIdx], tbl, cardW)
	if realLay.rowHs[1] < 2*lay.rowHs[0] {
		t.Errorf("the wrapped data row is %.1f high, the header %.1f", realLay.rowHs[1], realLay.rowHs[0])
	}
	tt.Frame()
}

// 16. A cell that is not being edited renders its inline Markdown — bold, inline
// code, strikethrough, highlight, an inline formula and an intra-cell line break
// — while the cell the caret is in shows its raw Markdown for exact editing, and
// a theme switch still re-lays nothing out.
func TestTableCellInlineMarkdownRenders(t *testing.T) {
	src := strings.Join([]string{
		"before",
		"",
		"| 状态 | 说明 |",
		"| --- | --- |",
		"| **通过** | `internal/doc` |",
		"| ~~废弃~~ | ==重点== |",
		"| $E=mc^2$ | 第一行<br>第二行 |",
		"",
		"```mermaid",
		"flowchart LR",
		"  A[Start] --> B[Done]",
		"```",
		"",
	}, "\n")

	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	ctrl.JumpToOffset(0)
	tt.Frame()

	bIdx := tableBlockIndex(t, c)
	if c.blockFocused(bIdx) {
		t.Fatal("the table is focused while the caret sits in the paragraph above it")
	}
	_, lay := parsedTableOf(t, c, bIdx)
	if len(lay.cells) != 4 {
		t.Fatalf("laid out %d rows, want 4", len(lay.cells))
	}
	cellAt := func(row, col int) *tableCellLayout {
		t.Helper()
		if row >= len(lay.cells) || col >= len(lay.cells[row]) {
			t.Fatalf("cell (%d,%d) is outside the %dx%d grid", row, col, len(lay.cells), len(lay.cells[0]))
		}
		return lay.cells[row][col]
	}
	cellText := func(cl *tableCellLayout) string {
		var b strings.Builder
		for i := range cl.runs {
			b.WriteString(cl.runs[i].Text)
		}
		return b.String()
	}
	cellHasFormat := func(cl *tableCellLayout, f typeset.FormatFlags) bool {
		for i := range cl.runs {
			if cl.runs[i].Format&f != 0 {
				return true
			}
		}
		return false
	}

	// Bold: the markers are hidden, so the cell really shows "通过".
	bold := cellAt(1, 0)
	if !cellHasFormat(bold, typeset.FmtBold) {
		t.Fatalf("the **通过** cell has no bold run: %+v", bold.runs)
	}
	if got := cellText(bold); got != "通过" {
		t.Fatalf("the **通过** cell shows %q, want %q", got, "通过")
	}
	if bold.displayedRaw {
		t.Error("a cell the caret is not in laid its raw Markdown out")
	}

	// Inline code: no backticks left in the rendered cell.
	code := cellAt(1, 1)
	if !cellHasFormat(code, typeset.FmtCode) {
		t.Fatalf("the `internal/doc` cell has no code run: %+v", code.runs)
	}
	if got := cellText(code); got != "internal/doc" {
		t.Fatalf("the `internal/doc` cell shows %q, want %q", got, "internal/doc")
	}

	// Strikethrough and highlight.
	if strike := cellAt(2, 0); !cellHasFormat(strike, typeset.FmtStrike) || cellText(strike) != "废弃" {
		t.Errorf("the ~~废弃~~ cell shows %q with runs %+v", cellText(strike), strike.runs)
	}
	if hl := cellAt(2, 1); !cellHasFormat(hl, typeset.FmtHighlight) || cellText(hl) != "重点" {
		t.Errorf("the ==重点== cell shows %q with runs %+v", cellText(hl), hl.runs)
	}

	// An inline formula is the atomic object run of the prose, with its TeX.
	mathCell := cellAt(3, 0)
	foundMath := false
	for i := range mathCell.runs {
		r := &mathCell.runs[i]
		if r.Format&typeset.FmtMath == 0 || r.Text != "\uFFFC" {
			continue
		}
		foundMath = true
		if r.MathExpr != "E=mc^2" {
			t.Fatalf("the formula run carries %q, want E=mc^2", r.MathExpr)
		}
	}
	if !foundMath {
		t.Fatalf("the $E=mc^2$ cell has no math atom: %+v", mathCell.runs)
	}
	if mathCell.layout.Width <= 0 || mathCell.layout.DispRunes != 1 {
		t.Errorf("the formula cell shaped %d runes at width %.1f", mathCell.layout.DispRunes, mathCell.layout.Width)
	}

	// Shift+Enter's "<br>" is a real line break in the rendered cell.
	breakCell := cellAt(3, 1)
	if got := cellText(breakCell); !strings.Contains(got, "\n") {
		t.Fatalf("the 第一行<br>第二行 cell shows %q without a line break", got)
	}
	if breakCell.layout.LineCount() < 2 {
		t.Fatalf("the 第一行<br>第二行 cell laid out on %d line(s), want 2", breakCell.layout.LineCount())
	}

	// Focusing the bold cell shows its raw Markdown again, so it can be edited
	// byte for byte, and gives the cell back its rendered runs when the caret
	// leaves.
	clickTableCell(t, tt, c, bIdx, 1, 0)
	requireCaretCell(t, ctrl, "click in the **通过** cell", 1, 0)
	_, lay = parsedTableOf(t, c, bIdx)
	active := lay.cells[1][0]
	if !active.displayedRaw {
		t.Fatal("the focused cell does not show its raw Markdown")
	}
	if active.display != "**通过**" {
		t.Fatalf("the focused cell shows %q, want the raw %q", active.display, "**通过**")
	}
	if len(active.runs) != 0 {
		t.Errorf("the focused cell kept rich runs: %+v", active.runs)
	}
	ctrl.JumpToOffset(0)
	tt.Frame()
	_, lay = parsedTableOf(t, c, bIdx)
	if cell := lay.cells[1][0]; cell.displayedRaw || !cellHasFormat(cell, typeset.FmtBold) {
		t.Errorf("leaving the cell did not render its Markdown again: %+v", cell.runs)
	}

	// Switching themes repaints the rich cells without shaping or laying
	// anything out again: no cell colour reaches the shaping spans or a cache
	// key.
	if c.cache.Shapes == 0 || c.tableCache.Layouts == 0 || c.texCache.Layouts == 0 || c.mermaidCache.Layouts == 0 {
		t.Fatalf("warm-up did not lay the widgets out: shapes=%d table=%d tex=%d mermaid=%d",
			c.cache.Shapes, c.tableCache.Layouts, c.texCache.Layouts, c.mermaidCache.Layouts)
	}
	type counters struct{ shapes, table, tex, mermaid int }
	snapshot := func() counters {
		return counters{c.cache.Shapes, c.tableCache.Layouts, c.texCache.Layouts, c.mermaidCache.Layouts}
	}
	base := snapshot()
	for _, pal := range []Palette{DefaultDarkPalette(), DefaultLightPalette(), DefaultDarkPalette()} {
		c.SetPalette(pal)
		tt.Frame()
		if got := snapshot(); got != base {
			t.Fatalf("a theme switch re-laid a rich cell out: before=%+v after=%+v", base, got)
		}
	}
}

// 17. A row is as tall as its tallest cell and a cell that shows its raw
// Markdown is usually the tallest one, so moving the caret into another cell can
// change the grid's height: the block's measured height follows the grid, and
// the last row is never cut off at the card's edge nor leaves a gap below it.
func TestTableFocusKeepsGridHeightMeasured(t *testing.T) {
	longOp := strings.Repeat("操作步骤", 10)
	longWant := strings.Repeat("预期结果", 30)
	src := "| 编号 | 操作 | 预期结果 |\n| --- | --- | --- |\n| **通过** | 好 | 好 |\n| D6-01 | " + longOp + " | " + longWant + " |\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	c := widgetCanvas(ctrl)
	bIdx := tableBlockIndex(t, c)
	ctrl.JumpToOffset(0)
	tt.Frame()

	gridHeight := func() float32 {
		blocks := c.projector.Blocks()
		tbl, ok := c.parsedTable(&blocks[bIdx])
		if !ok {
			t.Fatalf("the table stopped parsing: %q", ctrl.Text())
		}
		return c.tableLayoutFor(bIdx, &blocks[bIdx], tbl, c.tableCardWidth(bIdx)).height
	}
	requireMeasured := func(what string) {
		t.Helper()
		grid := gridHeight()
		if got := c.meta[bIdx].blockH; got < grid-0.5 || got > grid+0.5 {
			t.Fatalf("%s: block height %.2f, grid height %.2f", what, got, grid)
		}
	}
	requireMeasured("caret in the header row")

	// The **通过** cell is one rendered line but two lines of raw Markdown in this
	// narrow column, so the row really does grow when the caret enters it.
	headerH := c.meta[bIdx].blockH
	tt.Key(0, ui.KeyDown)
	tt.Frame()
	requireCaretCell(t, ctrl, "Down into the **通过** row", 1, 0)
	if focused := c.meta[bIdx].blockH; focused <= headerH+1 {
		t.Fatalf("focusing the **通过** cell did not grow the row: %.2f -> %.2f", headerH, focused)
	}
	requireMeasured("caret in the **通过** cell")

	tt.Key(0, ui.KeyUp)
	tt.Frame()
	requireCaretCell(t, ctrl, "Up back to the header row", 0, 0)
	requireMeasured("caret back in the header row")
	if got := c.meta[bIdx].blockH; got < headerH-0.5 || got > headerH+0.5 {
		t.Errorf("leaving the tall cell left the row at %.2f, want the header row's %.2f", got, headerH)
	}
}
