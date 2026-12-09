package typeset

import (
	"fmt"
	"math/rand"
	"reflect"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/wmasfoe/md-editor/internal/syntax"
)

func projectSingle(t *testing.T, src string) []VisualBlock {
	t.Helper()
	d := syntax.New()
	d.Set(src)
	p := NewProjector()
	blocks := p.Set(d)
	for i := range blocks {
		vb := &blocks[i]
		if err := vb.Inline.Validate(src[vb.SrcStart:vb.SrcEnd]); err != nil {
			t.Fatalf("block[%d] (%+v) Validate failed: %v\nsrc=%q", i, vb.Kind, err, src[vb.SrcStart:vb.SrcEnd])
		}
	}
	return blocks
}

func TestOffsetMapValidateAndSpecialInlines(t *testing.T) {
	samples := []struct {
		name     string
		src      string
		wantDisp string
	}{
		{"backslash_escape", `hello \*world\* end`, "hello *world* end"},
		{"html_entity", `A &amp; B &lt; C &#x1F389;`, "A & B < C 🎉"},
		{"multiline_quote_softbreak_code", "> first line\n> second line\n> `code\n> cont`", "first line\nsecond line\ncode cont"},
		{"highlight", "中文 ==高亮== 与 \\==转义==", "中文 高亮 与 ==转义=="},
		{"cjk_emphasis", `**“简单”** 和 **「a」**到**「b」**`, "“简单” 和 「a」到「b」"},
		{"fullwidth_link", `[文档](文件「甲」.md)`, "文档"},
	}

	for _, sc := range samples {
		t.Run(sc.name, func(t *testing.T) {
			blocks := projectSingle(t, sc.src)
			if len(blocks) != 1 {
				t.Fatalf("expected 1 block, got %d", len(blocks))
			}
			got := blocks[0].Inline.DisplayText
			if got != sc.wantDisp {
				t.Errorf("DisplayText = %q, want %q", got, sc.wantDisp)
			}
			if sc.name == "fullwidth_link" {
				if len(blocks[0].Inline.Runs) != 1 || blocks[0].Inline.Runs[0].LinkDest != "文件「甲」.md" {
					t.Errorf("link destination altered: %+v", blocks[0].Inline.Runs)
				}
			}
		})
	}

	// Standalone image block (angle-bracket destination for spaces in path).
	imgBlocks := projectSingle(t, "![logo](<dir/图 片.png> \"标题\")")
	if len(imgBlocks) != 1 || imgBlocks[0].Kind != BlockImage || imgBlocks[0].IsTextEditable {
		t.Fatalf("standalone image block unexpected: %+v", imgBlocks)
	}
	if imgBlocks[0].ImageDest != "dir/图 片.png" || imgBlocks[0].ImageAlt != "logo" || imgBlocks[0].ImageTitle != "标题" {
		t.Errorf("image metadata mismatch: %+v", imgBlocks[0])
	}
}

func TestUTF16AndTypingBias(t *testing.T) {
	s := "你好 世界🎉！"
	if u := DispRuneToUTF16(s, 7); u != 8 {
		t.Errorf("DispRuneToUTF16(7) = %d, want 8", u)
	}
	if r := UTF16ToDispRune(s, 8); r != 7 {
		t.Errorf("UTF16ToDispRune(8) = %d, want 7", r)
	}
	// Middle of surrogate pair for 🎉 (UTF-16 units 5..7) clamps to rune 5.
	if r := UTF16ToDispRune(s, 6); r != 5 {
		t.Errorf("UTF16ToDispRune(6) = %d, want 5", r)
	}

	// TypingBias around **世界**:
	src := "你好 **世界**！"
	blocks := projectSingle(t, src)
	m := &blocks[0].Inline.Map
	const base = 100
	// "你好 " is 7 bytes (3 runes); "**" is 2 bytes; "世界" is 6 bytes (2 runes); "**" is 2 bytes.
	if got := m.DispToSrc(base, 3, BiasOutside); got != base+7 {
		t.Errorf("disp=3 BiasOutside = %d, want %d", got, base+7)
	}
	if got := m.DispToSrc(base, 3, BiasInside); got != base+9 {
		t.Errorf("disp=3 BiasInside = %d, want %d", got, base+9)
	}
	if got := m.DispToSrc(base, 5, BiasInside); got != base+15 {
		t.Errorf("disp=5 BiasInside = %d, want %d", got, base+15)
	}
	if got := m.DispToSrc(base, 5, BiasOutside); got != base+17 {
		t.Errorf("disp=5 BiasOutside = %d, want %d", got, base+17)
	}
	if got := m.SrcToDisp(base, base+12); got != 4 {
		t.Errorf("SrcToDisp(base+12) = %d, want 4", got)
	}

	// Heading prefix bias:
	hBlocks := projectSingle(t, "# 标题")
	hm := &hBlocks[0].Inline.Map
	if got := hm.DispToSrc(0, 0, BiasOutside); got != 0 {
		t.Errorf("heading disp=0 BiasOutside = %d, want 0", got)
	}
	if got := hm.DispToSrc(0, 0, BiasDefault); got != 2 {
		t.Errorf("heading disp=0 BiasDefault = %d, want 2", got)
	}
	if got := hm.DispToSrc(0, 0, BiasInside); got != 2 {
		t.Errorf("heading disp=0 BiasInside = %d, want 2", got)
	}
}

func TestEmptyLinesAlertsContainersAndThematicBreak(t *testing.T) {
	// Empty doc
	empty := projectSingle(t, "")
	if len(empty) != 1 || empty[0].Kind != BlockEmptyLine || !empty[0].IsTextEditable || empty[0].SrcStart != 0 || empty[0].SrcEnd != 0 {
		t.Fatalf("empty doc unexpected: %+v", empty)
	}

	// Trailing empty line after quote & paragraph. A document that ends with a
	// line terminator keeps one more, empty line for the caret to land on.
	// Exiting a top-level quote costs exactly one blank line: the quote line's own
	// "\n" plus the bare "\n" that ends the quote as a block are syntax, so only
	// the caret's empty last line is left to see.
	qTrail := projectSingle(t, "> xxx\n\n")
	if len(qTrail) != 2 || qTrail[0].Kind != BlockParagraph || qTrail[0].QuoteDepth != 1 ||
		qTrail[1].Kind != BlockEmptyLine || !qTrail[1].IsTextEditable || qTrail[1].QuoteDepth != 0 {
		t.Fatalf("> xxx\\n\\n unexpected: %+v", qTrail)
	}
	if qTrail[1].SrcStart != 7 || qTrail[1].SrcEnd != 7 {
		t.Fatalf("> xxx\\n\\n trailing block = [%d,%d), want [7,7)",
			qTrail[1].SrcStart, qTrail[1].SrcEnd)
	}
	if qTrail[1].Inline.Map.DispToSrc(qTrail[1].SrcStart, 0, BiasDefault) != qTrail[1].SrcStart {
		t.Errorf("trailing blank line caret landed after \\n")
	}

	pTrail := projectSingle(t, "hello\n\n")
	if len(pTrail) != 3 || pTrail[1].Kind != BlockEmptyLine || pTrail[1].SrcStart != 6 || pTrail[1].SrcEnd != 7 {
		t.Fatalf("hello\\n\\n unexpected: %+v", pTrail)
	}
	if pTrail[2].Kind != BlockEmptyLine || pTrail[2].SrcStart != 7 || pTrail[2].SrcEnd != 7 || !pTrail[2].IsTextEditable {
		t.Fatalf("hello\\n\\n last block unexpected: %+v", pTrail[2])
	}

	// Empty quote line "> " and ">"
	for _, q := range []string{"> ", ">"} {
		qb := projectSingle(t, q)
		if len(qb) != 1 || qb[0].Kind != BlockEmptyLine || qb[0].QuoteDepth != 1 || !qb[0].IsTextEditable || qb[0].Inline.DisplayText != "" {
			t.Fatalf("empty quote %q unexpected: %+v", q, qb)
		}
		if got := qb[0].Inline.Map.DispToSrc(0, 0, BiasDefault); got != len(q) {
			t.Errorf("empty quote %q BiasDefault caret = %d, want %d", q, got, len(q))
		}
	}

	// Empty list items: "- ", "1. ", "- [ ] "
	for _, li := range []string{"- ", "1. ", "- [ ] "} {
		lb := projectSingle(t, li)
		if len(lb) != 1 || lb[0].Kind != BlockEmptyLine || lb[0].ListIndent != 1 || !lb[0].IsTextEditable || lb[0].Inline.DisplayText != "" {
			t.Fatalf("empty list %q unexpected: %+v", li, lb)
		}
	}

	// GitHub Alert with LineCount==0 Paragraph (> [!NOTE]\n>\n> body) and (> [!NOTE]\n> body)
	a1 := projectSingle(t, "> [!NOTE]\n> body")
	if len(a1) != 2 || a1[0].Kind != BlockAlertHeader || a1[0].Alert != parser.AlertNote || !a1[0].IsTextEditable || a1[0].Inline.DisplayText != "[!NOTE]" {
		t.Fatalf("alert > [!NOTE]\\n> body unexpected: %+v", a1)
	}
	if a1[1].Kind != BlockParagraph || a1[1].Alert != parser.AlertNote || a1[1].Inline.DisplayText != "body" {
		t.Fatalf("alert body unexpected: %+v", a1[1])
	}

	a2 := projectSingle(t, "> [!NOTE]\n>\n> body")
	if len(a2) != 3 || a2[0].Kind != BlockAlertHeader || a2[1].Kind != BlockEmptyLine || a2[1].QuoteDepth != 1 || a2[1].Alert != parser.AlertNote || a2[2].Kind != BlockParagraph {
		t.Fatalf("alert with empty quote line unexpected: %+v", a2)
	}

	a3 := projectSingle(t, "> [!NOTE]\n> - item")
	if len(a3) != 2 || a3[0].Kind != BlockAlertHeader || a3[1].Kind != BlockParagraph || a3[1].ListIndent != 1 || a3[1].QuoteDepth != 1 || a3[1].Alert != parser.AlertNote {
		t.Fatalf("alert with list unexpected: %+v", a3)
	}

	// Loose list internal blank line
	loose := projectSingle(t, "- a\n\n- b")
	if len(loose) != 3 || loose[1].Kind != BlockEmptyLine || !loose[1].IsTextEditable {
		t.Fatalf("loose list unexpected: %+v", loose)
	}

	// ThematicBreak must not be text editable
	hr := projectSingle(t, "---")
	if len(hr) != 1 || hr[0].Kind != BlockThematicBreak || hr[0].IsTextEditable {
		t.Fatalf("thematic break unexpected: %+v", hr)
	}
}

func TestProjectBlockWithComp(t *testing.T) {
	// 1. Bold boundary: **世界**| (caret at end, outside bold marker)
	src := "你好 **世界**"
	blocks := projectSingle(t, src)
	vb := blocks[0]
	caretOff := len(src)

	for _, preedit := range []string{"p", "pi", "拼", "拼音"} {
		proj := ProjectBlockWithComp(vb, src, CompOverlay{
			Active:      true,
			ReplaceFrom: caretOff,
			ReplaceTo:   caretOff,
			Text:        preedit,
			SelStart:    len(preedit),
			SelEnd:      len(preedit),
		})
		if err := proj.Validate(src); err != nil {
			t.Fatalf("bold boundary comp Validate(%q) failed: %v", preedit, err)
		}
		if proj.DisplayText != "你好 世界"+preedit {
			t.Errorf("DisplayText = %q, want %q", proj.DisplayText, "你好 世界"+preedit)
		}
		lastPiece := proj.Map.Pieces[len(proj.Map.Pieces)-1]
		if lastPiece.Kind != PieceComposed || lastPiece.FormatMask&FmtComposed == 0 || lastPiece.FormatMask&FmtBold != 0 {
			t.Errorf("composed piece swallowed into bold/hidden marker: %+v", lastPiece)
		}
	}

	// 2. Empty quote line: "> "
	qSrc := "> "
	qBlocks := projectSingle(t, qSrc)
	qVB := qBlocks[0]
	for _, preedit := range []string{"c", "ce", "测试"} {
		proj := ProjectBlockWithComp(qVB, qSrc, CompOverlay{
			Active:      true,
			ReplaceFrom: 2,
			ReplaceTo:   2,
			Text:        preedit,
		})
		if err := proj.Validate(qSrc); err != nil {
			t.Fatalf("empty quote comp Validate(%q) failed: %v", preedit, err)
		}
		if proj.DisplayText != preedit {
			t.Errorf("empty quote comp DisplayText = %q, want %q", proj.DisplayText, preedit)
		}
		if len(proj.Map.Pieces) != 2 || proj.Map.Pieces[0].Kind != PieceHidden || proj.Map.Pieces[1].Kind != PieceComposed {
			t.Errorf("empty quote comp pieces unexpected: %+v", proj.Map.Pieces)
		}
	}

	// 3. Range replacement inside bold text ("**世界**" -> replace "界" with "界观")
	rangeProj := ProjectBlockWithComp(vb, src, CompOverlay{
		Active:      true,
		ReplaceFrom: len("你好 **世"),
		ReplaceTo:   len("你好 **世界"),
		Text:        "界观",
	})
	if err := rangeProj.Validate(src); err != nil {
		t.Fatalf("range comp Validate failed: %v", err)
	}
	if rangeProj.DisplayText != "你好 世界观" {
		t.Errorf("range comp DisplayText = %q, want %q", rangeProj.DisplayText, "你好 世界观")
	}
}

func TestHeadEditReusesTailInlinePointers(t *testing.T) {
	src := "# Head\n\nFirst para\n\n> Quote **bold**\n\n- item 1\n- item 2\n\n```go\nx := 1\n```\n"
	d := syntax.New()
	d.Set(src)
	p := NewProjector()
	before := p.Set(d)

	// Capture pointers and SrcStarts of all blocks after the first heading.
	oldPtrs := make([]*InlineProjection, len(before))
	oldStarts := make([]int, len(before))
	for i := range before {
		oldPtrs[i] = before[i].Inline
		oldStarts[i] = before[i].SrcStart
	}

	// Insert 1 byte inside heading "# Head" -> "# XHead".
	d.Edit(2, 2, "X")
	after := p.Update(d, 2, 2, 1)

	if len(after) != len(before) {
		t.Fatalf("block count changed: %d -> %d", len(before), len(after))
	}
	if after[0].Inline == oldPtrs[0] {
		t.Errorf("edited heading block should not reuse old Inline pointer")
	}
	for i := 1; i < len(after); i++ {
		if after[i].Inline != oldPtrs[i] {
			t.Errorf("tail block %d did NOT reuse Inline pointer (got %p, want %p)", i, after[i].Inline, oldPtrs[i])
		}
		if after[i].SrcStart != oldStarts[i]+1 {
			t.Errorf("tail block %d SrcStart = %d, want %d", i, after[i].SrcStart, oldStarts[i]+1)
		}
	}
}

func TestProperty300RandomEditsIncrementalEqualsFull(t *testing.T) {
	initial := strings.Join([]string{
		"# Title **「标题」** ==重点==",
		"",
		"段落 A &amp; B \\*转义\\* 🎉，以及 [文档](文件「甲」.md) 与 `code`。",
		"",
		"Setext 标题",
		"---",
		"",
		"> [!NOTE]",
		"> 引用第一行",
		"> 引用第二行 `multi",
		"> line`",
		"> ",
		"",
		"- 无序 **“简单”**",
		"  - [ ] ",
		"  - [x] 任务完成",
		"1. 有序一",
		"",
		"```go",
		"func main() {}",
		"```",
		"",
		"---",
		"",
	}, "\n")

	rng := rand.New(rand.NewSource(20261208))
	doc := syntax.New()
	doc.Set(initial)
	incProj := NewProjector()
	incProj.Set(doc)

	snippets := []string{
		"a", "中", "🎉", "\n", "\n\n", "**", "==", " ", "> ", "- ", "1. ", "`", "\\*", "&amp;", "===", "---",
	}

	for step := range 300 {
		src := doc.Source()
		// Pick valid UTF-8 rune boundaries for start/end.
		bounds := runeByteBoundaries(src)
		r := rng.Intn(10)
		var si, ei int
		switch {
		case r < 3: // head
			limit := min(len(bounds)-1, max(1, len(bounds)/6))
			si = rng.Intn(limit + 1)
		case r < 7: // middle
			si = rng.Intn(len(bounds))
		default: // tail
			lo := max(0, len(bounds)-max(2, len(bounds)/6))
			si = lo + rng.Intn(len(bounds)-lo)
		}
		delRunes := 0
		if si < len(bounds)-1 && rng.Intn(3) != 0 {
			delRunes = rng.Intn(min(4, len(bounds)-1-si) + 1)
		}
		ei = si + delRunes
		start := bounds[si]
		end := bounds[ei]

		text := ""
		if rng.Intn(4) != 0 || start == end {
			text = snippets[rng.Intn(len(snippets))]
		}

		doc.Edit(start, end, text)
		incBlocks := incProj.Update(doc, start, end, len(text))

		freshDoc := syntax.New()
		freshDoc.Set(doc.Source())
		fullProj := NewProjector()
		fullBlocks := fullProj.Set(freshDoc)

		if !reflect.DeepEqual(incBlocks, fullBlocks) {
			t.Fatalf("step %d: incremental Update() != full Set() (len %d vs %d)\nedit=[%d,%d)->%q\nsrc=%q",
				step, len(incBlocks), len(fullBlocks), start, end, text, doc.Source())
		}

		curSrc := doc.Source()
		for i := range incBlocks {
			vb := &incBlocks[i]
			if err := vb.Inline.Validate(curSrc[vb.SrcStart:vb.SrcEnd]); err != nil {
				t.Fatalf("step %d block %d Validate failed: %v\nsrc=%q", step, i, err, curSrc)
			}
			if pIdx := incProj.BlockIndexAtSrc(vb.SrcStart); pIdx != i {
				// Allow empty zero-width block edge only if adjacent empty doc
				t.Fatalf("step %d BlockIndexAtSrc(%d) = %d, want %d", step, vb.SrcStart, pIdx, i)
			}
		}
	}
}

func runeByteBoundaries(s string) []int {
	out := make([]int, 0, len(s)+1)
	for i := range s {
		out = append(out, i)
	}
	out = append(out, len(s))
	return out
}

// TestBlankLineBetweenAlertAndTaskListHasNoListIndent pins the container state
// of the line between an Alert and the task list under it: the bare "\n" that
// closes the Alert is syntax, so no list-indented blank block may appear there,
// and the canvas neither draws a bullet nor treats it as a list item's first
// line.
func TestBlankLineBetweenAlertAndTaskListHasNoListIndent(t *testing.T) {
	const src = "> [!NOTE]\n> body\n\n- [ ] task1\n- [x] task2"
	blocks := projectSingle(t, src)

	for i := range blocks {
		vb := &blocks[i]
		if vb.Kind != BlockEmptyLine {
			continue
		}
		// A blank line before the list may only belong to the container around
		// the list; with the Alert's separator absorbed there is none at all.
		if vb.ListIndent != 0 {
			t.Fatalf("block %d blank line ListIndent = %d, want 0 (it belongs to the container around the list, not to the list)", i, vb.ListIndent)
		}
		if vb.Alert != parser.NoAlert || vb.QuoteDepth != 0 {
			t.Fatalf("block %d blank line = %+v, want a top-level, non-alert blank line", i, vb)
		}
	}

	// The Alert ends where its body line ends: the following list starts directly
	// after the absorbed separator, so the canvas needs no empty paragraph there.
	lastAlert := -1
	firstList := -1
	for i := range blocks {
		if blocks[i].Alert != parser.NoAlert {
			lastAlert = i
		}
		if firstList < 0 && blocks[i].Kind == BlockParagraph && blocks[i].ListIndent == 1 {
			firstList = i
		}
	}
	if lastAlert < 0 || firstList != lastAlert+1 {
		t.Fatalf("expected the list to follow the Alert directly, blocks=%+v", blocks)
	}
	if blocks[lastAlert].SrcEnd != 16 || blocks[firstList].SrcStart != 18 {
		t.Fatalf("alert ends at %d, list starts at %d, want 16 and 18 (the bare \"\\n\" at 17 is the alert's separator)",
			blocks[lastAlert].SrcEnd, blocks[firstList].SrcStart)
	}

	// The list's own lines keep their indent and their task state.
	var tasks []*VisualBlock
	for i := range blocks {
		if blocks[i].Kind == BlockParagraph && blocks[i].ListIndent == 1 {
			tasks = append(tasks, &blocks[i])
		}
	}
	if len(tasks) != 2 {
		t.Fatalf("expected two task items with ListIndent 1, blocks=%+v", blocks)
	}
	if tasks[0].Task != parser.Unchecked || tasks[1].Task != parser.Checked {
		t.Fatalf("task states = %v/%v, want Unchecked/Checked", tasks[0].Task, tasks[1].Task)
	}
}

// TestBlankLinesInsideAListKeepTheListIndent keeps the other side of the same
// rule: a loose list's blank line is the list's, indented with it.
func TestBlankLinesInsideAListKeepTheListIndent(t *testing.T) {
	blocks := projectSingle(t, "- a\n\n- b")
	if len(blocks) != 3 || blocks[1].Kind != BlockEmptyLine {
		t.Fatalf("- a\\n\\n- b unexpected: %+v", blocks)
	}
	if blocks[1].ListIndent != 1 {
		t.Fatalf("loose list blank line ListIndent = %d, want 1", blocks[1].ListIndent)
	}
}

// TestSpaceVisibilityAcrossContainers pins the rule that only Markdown syntax is
// hidden: every space the user typed after the quote marker, list marker, task
// box or heading marker stays in DisplayText, so the caret moves when a space is
// typed at the end of any of them.
func TestSpaceVisibilityAcrossContainers(t *testing.T) {
	samples := []struct {
		name     string
		src      string
		wantDisp string
	}{
		{"paragraph_trailing_space", "hello ", "hello "},
		{"paragraph_trailing_spaces", "hello   ", "hello   "},
		{"paragraph_leading_spaces", "  hello", "  hello"},
		{"heading_trailing_space", "# 标题 ", "标题 "},
		{"heading_extra_leading_space", "#  hello", " hello"},
		{"heading_empty", "# ", ""},
		{"heading_empty_one_space", "#  ", " "},
		{"heading_empty_two_spaces", "#    ", "   "},
		{"empty_quote", "> ", ""},
		{"empty_quote_one_space", ">  ", " "},
		{"empty_quote_tab", ">\t", ""},
		{"empty_list_item", "- ", ""},
		{"empty_list_item_space", "-  ", " "},
		{"empty_ordered_item_space", "1.  ", " "},
		{"empty_task_item", "- [ ] ", ""},
		{"empty_task_item_space", "- [ ]  ", " "},
		{"quote_extra_leading_space", ">  hello", " hello"},
		{"list_extra_leading_space", "-  hello", " hello"},
		{"quote_softbreak_keeps_trailing_space", "> hello \n> world", "hello \nworld"},
		{"paragraph_softbreak_keeps_trailing_space", "hello \nworld", "hello \nworld"},
		{"closed_heading_markers_stay_hidden", "# Title ## ", "Title"},
		{"quote_softbreak_is_newline", "> 第一行\n> 第二行", "第一行\n第二行"},
	}
	for _, sc := range samples {
		t.Run(sc.name, func(t *testing.T) {
			blocks := projectSingle(t, sc.src)
			if len(blocks) != 1 {
				t.Fatalf("expected 1 block for %q, got %d: %+v", sc.src, len(blocks), blocks)
			}
			if got := blocks[0].Inline.DisplayText; got != sc.wantDisp {
				t.Errorf("DisplayText = %q, want %q (src=%q)", got, sc.wantDisp, sc.src)
			}
		})
	}

	// The empty heading's caret must sit after "# ", not before it, and the extra
	// space must be addressable as its own display column.
	head := projectSingle(t, "#  ")[0]
	if got := head.Inline.Map.DispToSrc(0, 0, BiasDefault); got != 2 {
		t.Errorf("#  DispToSrc(0, BiasDefault) = %d, want 2", got)
	}
	if got := head.Inline.Map.DispRunes; got != 1 {
		t.Errorf("#  DispRunes = %d, want 1", got)
	}

	// A trailing space must change the block revision so the layout cache misses.
	revPlain := projectSingle(t, "hello")[0].ContentRev
	revSpaced := projectSingle(t, "hello ")[0].ContentRev
	if revPlain == revSpaced {
		t.Errorf("trailing space left ContentRev unchanged (%d)", revPlain)
	}
	revEmptyQuote := projectSingle(t, "> ")[0].ContentRev
	revEmptyQuoteSpaced := projectSingle(t, ">  ")[0].ContentRev
	if revEmptyQuote == revEmptyQuoteSpaced {
		t.Errorf("space on an empty quote line left ContentRev unchanged (%d)", revEmptyQuote)
	}
	revEmptyHeading := projectSingle(t, "# ")[0].ContentRev
	revEmptyHeadingSpaced := projectSingle(t, "#  ")[0].ContentRev
	if revEmptyHeading == revEmptyHeadingSpaced {
		t.Errorf("space on an empty heading left ContentRev unchanged (%d)", revEmptyHeading)
	}
}

// TestQuoteExitShowsExactlyOneBlankLine pins the block layout a top-level quote
// leaves behind. The quote line's own "\n" plus the bare "\n" that ends the
// quote as a block are Markdown syntax (CommonMark needs that blank line so the
// next line is not a lazy continuation), so they must not each become a
// full-height empty line: exiting a quote showed two blank lines under it,
// because emitGaps emitted the separator and the trailing "\n" opened a second
// empty line on top of it.
func TestQuoteExitShowsExactlyOneBlankLine(t *testing.T) {
	cases := []struct {
		name string
		src  string
		want string
	}{
		{"quote_only", "> xxx\n", "0[0,5)q1 | 2[6,6)q0"},
		{"quote_exit", "> xxx\n\n", "0[0,5)q1 | 2[7,7)q0"},
		{"quote_exit_typed", "> xxx\n\noutside", "0[0,5)q1 | 0[7,14)q0"},
		{"quote_exit_extra_newline", "> xxx\n\n\n", "0[0,5)q1 | 2[7,8)q0 | 2[8,8)q0"},
		{"quote_exit_extra_newline_typed", "> xxx\n\n\noutside", "0[0,5)q1 | 2[7,8)q0 | 0[8,15)q0"},
		{"quote_blank_quote_line_then_paragraph", "> hello\n> \nnext", "0[0,7)q1 | 2[8,10)q1 | 0[11,15)q0"},
		{"quote_exited_between_quotes", "> hello\n\n\nnext", "0[0,7)q1 | 2[9,10)q0 | 0[10,14)q0"},
	}
	for _, sc := range cases {
		t.Run(sc.name, func(t *testing.T) {
			blocks := projectSingle(t, sc.src)
			if got := blockSpans(blocks); got != sc.want {
				t.Fatalf("%q blocks = %s, want %s", sc.src, got, sc.want)
			}
			// The caret after exiting the quote must sit in the empty line below it,
			// never at the end of the quote's own line.
			last := blocks[len(blocks)-1]
			if last.Kind == BlockEmptyLine && last.SrcStart != len(sc.src) {
				t.Fatalf("last block starts at %d, want EOF %d", last.SrcStart, len(sc.src))
			}
			if got := blocks[len(blocks)-1].Inline.Map.DispToSrc(last.SrcStart, 0, BiasDefault); got < last.SrcStart {
				t.Fatalf("last block caret = %d, want >= %d", got, last.SrcStart)
			}
		})
	}
}

// TestQuoteExitIncrementalUpdateMatchesFullSet walks the keystrokes that exit a
// quote one byte at a time and requires the incremental projector to land on the
// same blocks a full re-projection produces after every step, including the step
// that absorbs the quote's syntax separator.
func TestQuoteExitIncrementalUpdateMatchesFullSet(t *testing.T) {
	type step struct {
		at   int
		text string
	}
	// "> xxx" -> Enter inside the quote -> Enter exits -> type "outside".
	steps := []step{
		{5, "\n> "},
		{8, "\n"},
		{7, "o"}, {8, "u"}, {9, "t"}, {10, "s"}, {11, "i"}, {12, "d"}, {13, "e"},
	}

	d := syntax.New()
	d.Set("> xxx")
	p := NewProjector()
	p.Set(d)

	src := "> xxx"
	for i, st := range steps {
		d.Edit(st.at, st.at, st.text)
		src = src[:st.at] + st.text + src[st.at:]
		inc := p.Update(d, st.at, st.at, len(st.text))

		fresh := syntax.New()
		fresh.Set(src)
		want := NewProjector().Set(fresh)
		if len(inc) != len(want) {
			t.Fatalf("step %d (%q): Update produced %d blocks, Set produced %d\nsrc=%q",
				i, st.text, len(inc), len(want), src)
		}
		for j := range want {
			if inc[j].Kind != want[j].Kind || inc[j].SrcStart != want[j].SrcStart ||
				inc[j].SrcEnd != want[j].SrcEnd || inc[j].QuoteDepth != want[j].QuoteDepth ||
				inc[j].ContentRev != want[j].ContentRev ||
				inc[j].Inline.DisplayText != want[j].Inline.DisplayText {
				t.Fatalf("step %d (%q): block %d Update %+v != Set %+v\nsrc=%q",
					i, st.text, j, inc[j], want[j], src)
			}
			if err := inc[j].Inline.Validate(src[inc[j].SrcStart:inc[j].SrcEnd]); err != nil {
				t.Fatalf("step %d (%q): block %d Validate failed: %v", i, st.text, j, err)
			}
		}
	}
}

// blockSpans renders a block layout compactly: kind[start,end)qQuoteDepth.
func blockSpans(blocks []VisualBlock) string {
	var sb strings.Builder
	for i := range blocks {
		if i > 0 {
			sb.WriteString(" | ")
		}
		fmt.Fprintf(&sb, "%d[%d,%d)q%d", blocks[i].Kind, blocks[i].SrcStart, blocks[i].SrcEnd, blocks[i].QuoteDepth)
	}
	return sb.String()
}

// TestTrailingNewlineOpensEmptyLastBlock pins the empty last line a trailing line
// terminator opens: without it the caret had nowhere to land after pressing
// Enter at the end of the document, or below a trailing code block.
func TestTrailingNewlineOpensEmptyLastBlock(t *testing.T) {
	samples := []struct {
		name string
		src  string
	}{
		{"paragraph", "hello\n"},
		{"paragraph_blank_line", "hello\n\n"},
		{"quote", "> xxx\n\n"},
		{"code_fence", "```go\nx\n```\n"},
		{"thematic_break", "---\n"},
		{"image", "![a](b.png)\n"},
	}
	for _, sc := range samples {
		t.Run(sc.name, func(t *testing.T) {
			d := syntax.New()
			d.Set(sc.src)
			p := NewProjector()
			blocks := p.Set(d)
			last := blocks[len(blocks)-1]
			if last.Kind != BlockEmptyLine || last.SrcStart != len(sc.src) || last.SrcEnd != len(sc.src) || !last.IsTextEditable {
				t.Fatalf("last block = %+v, want BlockEmptyLine at [%d,%d)", last, len(sc.src), len(sc.src))
			}
			if got := p.BlockIndexAtSrc(len(sc.src)); got != len(blocks)-1 {
				t.Fatalf("BlockIndexAtSrc(%d) = %d, want the last block %d", len(sc.src), got, len(blocks)-1)
			}
			for i := range blocks {
				vb := &blocks[i]
				if err := vb.Inline.Validate(sc.src[vb.SrcStart:vb.SrcEnd]); err != nil {
					t.Fatalf("block %d Validate failed: %v", i, err)
				}
			}
			// A full re-projection must agree with the incremental path.
			p2 := NewProjector()
			p2.Set(d)
			edited := sc.src + "x"
			d.Edit(len(sc.src), len(sc.src), "x")
			got := p.Update(d, len(sc.src), len(sc.src), 1)
			fresh := syntax.New()
			fresh.Set(edited)
			want := NewProjector().Set(fresh)
			if len(got) != len(want) {
				t.Fatalf("Update produced %d blocks, Set produced %d", len(got), len(want))
			}
			for i := range want {
				if got[i].SrcStart != want[i].SrcStart || got[i].SrcEnd != want[i].SrcEnd ||
					got[i].Kind != want[i].Kind || got[i].ContentRev != want[i].ContentRev ||
					got[i].Inline.DisplayText != want[i].Inline.DisplayText {
					t.Fatalf("block %d: Update %+v does not match Set %+v", i, got[i], want[i])
				}
			}
		})
	}
}

// TestQuoteParagraphSoftBreakIsNewline keeps the display text of a paragraph that
// commonmark parses as one paragraph with a soft break: the new line must stay a
// new line, not collapse into a space.
func TestQuoteParagraphSoftBreakIsNewline(t *testing.T) {
	blocks := projectSingle(t, "> 第一行\n> 第二行")
	if len(blocks) != 1 {
		t.Fatalf("expected one paragraph block, got %+v", blocks)
	}
	ib := blocks[0].Inline
	if ib.DisplayText != "第一行\n第二行" {
		t.Fatalf("DisplayText = %q, want %q", ib.DisplayText, "第一行\n第二行")
	}
	// The soft break's marker must stay addressable: display offset 3 (after
	// "第一行") maps before the "\n> " it stands for, the next offset past it.
	if got := ib.Map.DispToSrc(0, 3, BiasDefault); got != 11 {
		t.Errorf("DispToSrc(3) = %d, want 11 (start of the soft break)", got)
	}
	if got := ib.Map.DispToSrc(0, 4, BiasDefault); got != 14 {
		t.Errorf("DispToSrc(4) = %d, want 14 (after the soft break)", got)
	}
}
