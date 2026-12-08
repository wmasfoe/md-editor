package syntax

import (
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui/markdown/parser"
)

func TestDocumentContentRevAndSetextAndRefResolution(t *testing.T) {
	src := "---\ntitle: demo\n---\n\nParagraph **one**\n\nSetext Heading\n---\n\n```go\nfmt.Println(1)\n```\n\n<div>html</div>\n\n$$\nx^2\n$$\n\n***\n"
	d := New()
	d.Set(src)

	findKind := func(doc *Document, kind parser.Kind) int {
		for i := 1; i < doc.Len(); i++ {
			if doc.Block(i).Kind == kind {
				return i
			}
		}
		t.Fatalf("missing block kind %s", kind)
		return 0
	}

	fmIdx := findKind(d, parser.Frontmatter)
	paraIdx := findKind(d, parser.Paragraph)
	setextIdx := findKind(d, parser.Heading)
	codeIdx := findKind(d, parser.CodeBlock)
	htmlIdx := findKind(d, parser.HTMLBlock)
	mathIdx := findKind(d, parser.MathBlock)
	hrIdx := findKind(d, parser.ThematicBreak)

	// Non-inline blocks must all produce non-zero, distinct ContentRevs that react to edits.
	for _, tc := range []struct {
		name string
		idx  int
	}{
		{"Frontmatter", fmIdx},
		{"CodeBlock", codeIdx},
		{"HTMLBlock", htmlIdx},
		{"MathBlock", mathIdx},
		{"ThematicBreak", hrIdx},
	} {
		if rev := d.ContentRev(tc.idx); rev == 0 {
			t.Errorf("%s ContentRev = 0, expected non-zero", tc.name)
		}
	}

	// Changing CodeBlock content must change its ContentRev even though parser Revision() stays 0.
	oldCodeRev := d.ContentRev(codeIdx)
	codeOff := strings.Index(d.Source(), "fmt.Println(1)")
	d.Edit(codeOff, codeOff+len("fmt.Println(1)"), "fmt.Println(2)")
	if got := d.ContentRev(codeIdx); got == oldCodeRev {
		t.Errorf("CodeBlock ContentRev did not change after body edit (%d == %d)", got, oldCodeRev)
	}

	// Setext heading: --- -> === -> plain text must change ContentRev every time.
	setextIdx = findKind(d, parser.Heading)
	revH2 := d.ContentRev(setextIdx)
	dashOff := strings.Index(d.Source(), "\n---\n\n```go") + 1
	d.Edit(dashOff, dashOff+3, "===")
	revH1 := d.ContentRev(setextIdx)
	if revH1 == revH2 {
		t.Errorf("Setext ContentRev unchanged across --- -> === (%d)", revH1)
	}
	d.Edit(dashOff, dashOff+3, "sub")
	revPara := d.ContentRev(setextIdx)
	if revPara == revH1 || d.Block(setextIdx).Kind != parser.Paragraph {
		t.Errorf("Setext -> Paragraph failed: kind=%s revPara=%d revH1=%d", d.Block(setextIdx).Kind, revPara, revH1)
	}

	// Head edit before an unchanged paragraph must keep that paragraph's ContentRev invariant,
	// and match a freshly parsed Document on identical source.
	tailParaIdx := paraIdx
	revTailBefore := d.ContentRev(tailParaIdx)
	// Edit inside Frontmatter (before Paragraph)
	titleOff := strings.Index(d.Source(), "demo")
	d.Edit(titleOff, titleOff+4, "demo2")
	revTailAfter := d.ContentRev(tailParaIdx)
	if revTailAfter != revTailBefore {
		t.Errorf("tail ContentRev shifted after head edit: before=%d after=%d", revTailBefore, revTailAfter)
	}

	fresh := New()
	fresh.Set(d.Source())
	if d.Len() != fresh.Len() {
		t.Fatalf("incremental Len=%d != fresh Len=%d", d.Len(), fresh.Len())
	}
	for i := 1; i < d.Len(); i++ {
		if d.ContentRev(i) != fresh.ContentRev(i) {
			t.Errorf("block %d ContentRev mismatch: inc=%d fresh=%d", i, d.ContentRev(i), fresh.ContentRev(i))
		}
	}

	// Link reference added later in document must change ContentRev of earlier [ref] paragraph.
	refDoc := New()
	refDoc.Set("See [guide] for details.\n\n")
	beforeRef := refDoc.ContentRev(1)
	end := len(refDoc.Source())
	refDoc.Edit(end, end, "[guide]: https://example.com\n")
	afterRef := refDoc.ContentRev(1)
	if afterRef == beforeRef {
		t.Errorf("expected ContentRev to change when [guide] resolves to Link (%d == %d)", beforeRef, afterRef)
	}
}

type countingStrategy struct {
	*DirectStrategy
	setCalls  int
	editCalls int
}

func (s *countingStrategy) Set(src string) {
	s.setCalls++
	s.DirectStrategy.Set(src)
}

func (s *countingStrategy) Edit(start, end int, text string) {
	s.editCalls++
	s.DirectStrategy.Edit(start, end, text)
}

func TestOutlineAndFragmentResolution(t *testing.T) {
	strat := &countingStrategy{DirectStrategy: NewDirectStrategy(DefaultExtensions)}
	d := New(WithStrategy(strat), WithShardThreshold(ShardThreshold{MaxBlocks: 2, MaxBytes: 100}))

	src := "# 中文标题：测试「Alpha」\n\n## A &amp; B \\*Star\\* ==Hi==\n\n## 重名标题\n\n### 重名标题\n\n### 重名标题\n"
	d.Set(src)
	setBefore := strat.setCalls
	editBefore := strat.editCalls

	outline := d.Outline()
	if strat.setCalls != setBefore || strat.editCalls != editBefore {
		t.Fatalf("Outline() triggered reparse: set=%d->%d edit=%d->%d", setBefore, strat.setCalls, editBefore, strat.editCalls)
	}
	if len(outline) != 5 {
		t.Fatalf("expected 5 headings, got %d: %+v", len(outline), outline)
	}
	if outline[0].Level != 1 || outline[0].Text != "中文标题：测试「Alpha」" || outline[0].Slug != "中文标题测试alpha" {
		t.Errorf("heading 0 unexpected: %+v", outline[0])
	}
	if outline[1].Text != "A & B *Star* Hi" {
		t.Errorf("heading 1 plain text = %q, want %q", outline[1].Text, "A & B *Star* Hi")
	}
	if outline[2].Slug != "重名标题" || outline[3].Slug != "重名标题-1" || outline[4].Slug != "重名标题-2" {
		t.Errorf("duplicate slugs unexpected: %q, %q, %q", outline[2].Slug, outline[3].Slug, outline[4].Slug)
	}

	// Resolve percent-encoded Chinese, full-width punctuation, and duplicate suffixes.
	cases := []struct {
		frag     string
		wantIdx  int
		wantSlug string
		wantOK   bool
	}{
		{"#%E4%B8%AD%E6%96%87%E6%A0%87%E9%A2%98%E6%B5%8B%E8%AF%95alpha", 0, "中文标题测试alpha", true},
		{"#中文标题：测试「Alpha」", 0, "中文标题测试alpha", true},
		{"#重名标题", 2, "重名标题", true},
		{"#%E9%87%8D%E5%90%8D%E6%A0%87%E9%A2%98-1", 3, "重名标题-1", true},
		{"#重名标题-2", 4, "重名标题-2", true},
		{"#nonexistent", 0, "", false},
		{"#", 0, "", false},
	}
	for _, tc := range cases {
		got, ok := d.ResolveFragment(tc.frag)
		if ok != tc.wantOK {
			t.Errorf("ResolveFragment(%q) ok=%v, want %v", tc.frag, ok, tc.wantOK)
			continue
		}
		if ok && (got.Slug != tc.wantSlug || got.BlockIdx != outline[tc.wantIdx].BlockIdx) {
			t.Errorf("ResolveFragment(%q) = %+v, want %+v", tc.frag, got, outline[tc.wantIdx])
		}
	}

	if !d.ExceedsShardThreshold() {
		t.Errorf("expected ExceedsShardThreshold() == true for custom threshold")
	}
}

func TestScanHighlights(t *testing.T) {
	cases := []struct {
		in   string
		want []HighlightSpan
	}{
		{"hello ==world==!", []HighlightSpan{{Start: 6, End: 15, ContentStart: 8, ContentEnd: 13}}},
		{`\==not\== and ==yes==`, []HighlightSpan{{Start: 14, End: 21, ContentStart: 16, ContentEnd: 19}}},
		{`\==not==`, nil},
		{`\\==yes==`, []HighlightSpan{{Start: 2, End: 9, ContentStart: 4, ContentEnd: 7}}},
		{"====", nil},
		{"====foo==", nil},
		{"==unclosed only", nil},
		{"==a== and ==b", []HighlightSpan{{Start: 0, End: 5, ContentStart: 2, ContentEnd: 3}}},
		{`==a\==b==`, []HighlightSpan{{Start: 0, End: 9, ContentStart: 2, ContentEnd: 7}}},
		{"==中文高亮== 与 ==two==", []HighlightSpan{
			{Start: 0, End: 16, ContentStart: 2, ContentEnd: 14},
			{Start: 21, End: 28, ContentStart: 23, ContentEnd: 26},
		}},
	}
	for _, tc := range cases {
		got := ScanHighlights(tc.in)
		if !slices.Equal(got, tc.want) {
			t.Errorf("ScanHighlights(%q) = %+v, want %+v", tc.in, got, tc.want)
		}
	}
}

func TestCJKWordBounds(t *testing.T) {
	if got := ClassifyRune(' '); got != ClassSpace {
		t.Errorf("space = %v", got)
	}
	if got := ClassifyRune('A'); got != ClassWordASCII {
		t.Errorf("A = %v", got)
	}
	if got := ClassifyRune('中'); got != ClassCJKIdeograph {
		t.Errorf("中 = %v", got)
	}
	if got := ClassifyRune('あ'); got != ClassKana {
		t.Errorf("あ = %v", got)
	}
	if got := ClassifyRune('한'); got != ClassHangul {
		t.Errorf("한 = %v", got)
	}
	if got := ClassifyRune(','); got != ClassPunctASCII {
		t.Errorf(", = %v", got)
	}
	if got := ClassifyRune('，'); got != ClassPunctCJK {
		t.Errorf("， = %v", got)
	}
	if got := ClassifyRune('🎉'); got != ClassOther {
		t.Errorf("🎉 = %v", got)
	}

	s := "hello_1 世界！あいう🎉"
	// Runes: h(0)e(1)l(2)l(3)o(4)_(5)1(6) ' '(7) 世(8)界(9) ！(10) あ(11)い(12)う(13) 🎉(14)
	if a, b := WordBoundsAt(s, 2); a != 0 || b != 7 {
		t.Errorf("WordBoundsAt(2) = (%d, %d), want (0, 7)", a, b)
	}
	if a, b := WordBoundsAt(s, 8); a != 8 || b != 10 {
		t.Errorf("WordBoundsAt(8) = (%d, %d), want (8, 10)", a, b)
	}
	if a, b := WordBoundsAt(s, 10); a != 10 || b != 11 {
		t.Errorf("WordBoundsAt(10) = (%d, %d), want (10, 11)", a, b)
	}
	if a, b := WordBoundsAt(s, 12); a != 11 || b != 14 {
		t.Errorf("WordBoundsAt(12) = (%d, %d), want (11, 14)", a, b)
	}
	if a, b := WordBoundsAt(s, 14); a != 14 || b != 15 {
		t.Errorf("WordBoundsAt(14) = (%d, %d), want (14, 15)", a, b)
	}

	if got := PrevWordRune(s, 15); got != 14 {
		t.Errorf("PrevWordRune(15) = %d, want 14", got)
	}
	if got := PrevWordRune(s, 10); got != 8 {
		t.Errorf("PrevWordRune(10) = %d, want 8", got)
	}
	if got := PrevWordRune(s, 8); got != 0 {
		t.Errorf("PrevWordRune(8) = %d, want 0", got)
	}
	if got := NextWordRune(s, 0); got != 7 {
		t.Errorf("NextWordRune(0) = %d, want 7", got)
	}
	if got := NextWordRune(s, 7); got != 10 {
		t.Errorf("NextWordRune(7) = %d, want 10", got)
	}
}

func TestGuardsAndContexts(t *testing.T) {
	// 1. Code fence first content byte: top-level, Quote-nested, List-nested.
	fenceDoc := New()
	fenceSrc := "```go\nfmt.Println()\n```\n\n> ```rust\n> let a = 1;\n> ```\n\n- ```js\n  const x = 1;\n  ```\n"
	fenceDoc.Set(fenceSrc)

	topOff := strings.Index(fenceSrc, "fmt.Println")
	if _, ok := fenceDoc.IsCodeFenceFirstContentByte(topOff); !ok {
		t.Errorf("expected IsCodeFenceFirstContentByte=true at topOff=%d", topOff)
	}
	if _, ok := fenceDoc.IsCodeFenceFirstContentByte(topOff + 1); ok {
		t.Errorf("expected IsCodeFenceFirstContentByte=false at topOff+1")
	}

	quoteCodeOff := strings.Index(fenceSrc, "let a = 1")
	if _, ok := fenceDoc.IsCodeFenceFirstContentByte(quoteCodeOff); !ok {
		t.Errorf("expected IsCodeFenceFirstContentByte=true inside quote at %d", quoteCodeOff)
	}

	listCodeOff := strings.Index(fenceSrc, "const x = 1")
	if _, ok := fenceDoc.IsCodeFenceFirstContentByte(listCodeOff); !ok {
		t.Errorf("expected IsCodeFenceFirstContentByte=true inside list at %d", listCodeOff)
	}

	// 2. QuoteContextAt: nested quote, empty quote line, exited blank line.
	qDoc := New()
	qSrc := "> [!NOTE]\n> outer\n> > inner\n> \n\noutside\n"
	qDoc.Set(qSrc)
	outerOff := strings.Index(qSrc, "outer")
	if qc, ok := qDoc.QuoteContextAt(outerOff); !ok || qc.Depth != 1 || qc.Alert != parser.AlertNote || qc.ContentStart != outerOff || qc.IsEmptyLine {
		t.Errorf("outer quote context unexpected: %+v ok=%v", qc, ok)
	}
	innerOff := strings.Index(qSrc, "inner")
	if qc, ok := qDoc.QuoteContextAt(innerOff); !ok || qc.Depth != 2 || qc.ContentStart != innerOff || qc.IsEmptyLine {
		t.Errorf("inner quote context unexpected: %+v ok=%v", qc, ok)
	}
	emptyQOff := strings.Index(qSrc, "> \n\n") + 2
	if qc, ok := qDoc.QuoteContextAt(emptyQOff); !ok || qc.Depth != 1 || !qc.IsEmptyLine || qc.ContentStart != emptyQOff {
		t.Errorf("empty quote line context unexpected: %+v ok=%v", qc, ok)
	}
	blankAfterQuote := strings.Index(qSrc, "\n\noutside") + 1
	if qc, ok := qDoc.QuoteContextAt(blankAfterQuote); ok {
		t.Errorf("expected no quote context on exited blank line, got %+v", qc)
	}

	// 3. ListContextAt: ordered, nested, task, empty task item "- [ ] ", exited blank line.
	lDoc := New()
	lSrc := "3. first\n   - [ ] \n   - [x] done\n\noutside\n"
	lDoc.Set(lSrc)
	firstOff := strings.Index(lSrc, "first")
	if lc, ok := lDoc.ListContextAt(firstOff); !ok || lc.Indent != 1 || !lc.Ordered || lc.Number != 3 || lc.Marker != '.' || lc.IsEmptyItem || lc.ContentStart != firstOff {
		t.Errorf("ordered list context unexpected: %+v ok=%v", lc, ok)
	}
	emptyTaskOff := strings.Index(lSrc, "- [ ] ") + len("- [ ] ")
	if lc, ok := lDoc.ListContextAt(emptyTaskOff); !ok || lc.Indent != 2 || lc.Task != parser.Unchecked || !lc.IsEmptyItem || lc.ContentStart != emptyTaskOff || lc.LeadingSpaces != 3 {
		t.Errorf("empty task item context unexpected: %+v ok=%v", lc, ok)
	}
	doneTaskOff := strings.Index(lSrc, "done")
	if lc, ok := lDoc.ListContextAt(doneTaskOff); !ok || lc.Indent != 2 || lc.Task != parser.Checked || lc.IsEmptyItem || lc.ContentStart != doneTaskOff {
		t.Errorf("done task item context unexpected: %+v ok=%v", lc, ok)
	}
	outOff := strings.Index(lSrc, "outside")
	if _, ok := lDoc.ListContextAt(outOff); ok {
		t.Errorf("expected no list context on outside paragraph")
	}

	// 4. IsStandaloneImageParagraph.
	imgDoc := New()
	imgDoc.Set("  ![logo](assets/logo.png \"Inkpoint\")  \n\n![a](a.png) and text\n")
	if dest, title, alt, ok := imgDoc.IsStandaloneImageParagraph(1); !ok || dest != "assets/logo.png" || title != "Inkpoint" || alt != "logo" {
		t.Errorf("standalone image unexpected: dest=%q title=%q alt=%q ok=%v", dest, title, alt, ok)
	}
	if _, _, _, ok := imgDoc.IsStandaloneImageParagraph(2); ok {
		t.Errorf("expected non-standalone image paragraph to return false")
	}
}

func TestHighlightCode(t *testing.T) {
	goSrc := "package main\n/* block\ncomment */\nfunc f() int { return 42 }\n"
	toks := HighlightCode("go", goSrc)
	if len(toks) == 0 {
		t.Fatalf("expected non-empty Go tokens")
	}
	pos := 0
	var hasKeyword, hasComment, hasNumber bool
	for _, tk := range toks {
		if tk.Start != pos || tk.End <= tk.Start {
			t.Fatalf("non-contiguous or empty token %+v (expected start=%d)", tk, pos)
		}
		pos = tk.End
		switch tk.Kind {
		case "keyword":
			hasKeyword = true
		case "comment":
			hasComment = true
		case "number":
			hasNumber = true
		}
	}
	if pos != len(goSrc) {
		t.Fatalf("tokens ended at %d, want %d", pos, len(goSrc))
	}
	if !hasKeyword || !hasComment || !hasNumber {
		t.Errorf("missing expected token kinds: kw=%v comment=%v num=%v", hasKeyword, hasComment, hasNumber)
	}

	// Unknown language must fall back safely to single plain-text token.
	unknown := HighlightCode("nonexistent-lang-xyz", "hello 世界")
	if len(unknown) != 1 || unknown[0].Start != 0 || unknown[0].End != len("hello 世界") || unknown[0].Kind != "text" {
		t.Errorf("unknown language fallback unexpected: %+v", unknown)
	}
	if got := HighlightCode("go", ""); got != nil {
		t.Errorf("empty code expected nil, got %+v", got)
	}
}
