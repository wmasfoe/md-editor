package editorview

import (
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/typeset"
)

func mountController(t *testing.T, initial string, opts Options) (*Controller, *ui.Tester) {
	t.Helper()
	ctrl := NewController([]byte(initial), opts)
	tt := ui.NewTester(func() {
		ctrl.View()
	}, 800, 600)
	t.Cleanup(tt.Close)
	ctrl.Focus()
	tt.Frame()
	return ctrl, tt
}

// 1. Dark/Light switching & SetPalette + Repaint produce ZERO redundant shaping.
func TestDarkLightToggleZeroRedundantShaping(t *testing.T) {
	src := "# Heading 1\n\nParagraph with **bold** and `code` and ==highlight==.\n\n> Quote line\n\n```go\nfunc f() int { return 1 }\n```\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})

	shapes0, hits0, _ := ctrl.LayoutStats()
	if shapes0 == 0 {
		t.Fatalf("expected initial shaping > 0, got 0")
	}

	ctrl.SetDark(true)
	tt.Frame()
	shapes1, hits1, _ := ctrl.LayoutStats()
	if shapes1 != shapes0 {
		t.Fatalf("SetDark(true) triggered redundant shaping: before=%d after=%d", shapes0, shapes1)
	}
	if hits1 <= hits0 {
		t.Fatalf("expected cache hits to increase on dark repaint: before=%d after=%d", hits0, hits1)
	}

	custom := DefaultLightPalette()
	custom.Accent = style.Hex("#ff0066")
	ctrl.SetPalette(custom)
	tt.Frame()
	ctrl.SetDark(false)
	tt.Frame()

	shapes2, _, _ := ctrl.LayoutStats()
	if shapes2 != shapes0 {
		t.Fatalf("SetPalette/SetDark(false) triggered redundant shaping: before=%d after=%d", shapes0, shapes2)
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("unexpected untracked signal reads: %v", u)
	}
}

//  2. Quote exit invariant #1: > xxx -> Enter -> Enter -> real blank line,
//     subsequent Enter / Backspace / Delete are never swallowed.
func TestQuoteExitToRealBlankLineNeverSwallowsKeys(t *testing.T) {
	ctrl, tt := mountController(t, "> xxx", Options{})
	ctrl.JumpToOffset(len("> xxx"))
	tt.Frame()

	// 1st Enter continues quote.
	tt.Key(0, ui.KeyEnter)
	if got := ctrl.Text(); got != "> xxx\n> " {
		t.Fatalf("after 1st Enter: got %q, want %q", got, "> xxx\n> ")
	}

	// 2nd Enter exits quote into real trailing empty line.
	tt.Key(0, ui.KeyEnter)
	if got := ctrl.Text(); got != "> xxx\n\n" {
		t.Fatalf("after 2nd Enter: got %q, want %q", got, "> xxx\n\n")
	}
	blocks := ctrl.Projector().Blocks()
	if len(blocks) != 2 || blocks[1].Kind != typeset.BlockEmptyLine || blocks[1].QuoteDepth != 0 {
		t.Fatalf("expected real top-level BlockEmptyLine after exiting quote, got %+v", blocks)
	}

	// Subsequent Enter must NOT be swallowed.
	tt.Key(0, ui.KeyEnter)
	if got := ctrl.Text(); got != "> xxx\n\n\n" {
		t.Fatalf("3rd Enter was swallowed or wrong: got %q, want %q", got, "> xxx\n\n\n")
	}

	// Backspace must delete 1 newline cleanly, not get swallowed.
	tt.Key(0, ui.KeyBackspace)
	if got := ctrl.Text(); got != "> xxx\n\n" {
		t.Fatalf("Backspace after 3rd Enter failed: got %q, want %q", got, "> xxx\n\n")
	}

	// Delete at offset 6 (the trailing blank line) must delete 1 newline cleanly.
	tt.Key(0, ui.KeyDelete)
	if got := ctrl.Text(); got != "> xxx\n" {
		t.Fatalf("Delete on trailing blank line failed: got %q, want %q", got, "> xxx\n")
	}

	// ArrowUp from trailing blank line moves cleanly without selecting whole quote atomically.
	ctrl2, tt2 := mountController(t, "> xxx\n\n", Options{})
	ctrl2.JumpToOffset(6)
	tt2.Frame()
	tt2.Key(0, ui.KeyUp)
	sel := ctrl2.Session().Selection()
	if !sel.IsCollapsed() || sel.Head > 5 {
		t.Fatalf("ArrowUp from blank line should collapse inside quote line, got %+v", sel)
	}
}

//  3. Fenced code block first-content-byte Backspace guard (Invariant #5):
//     top-level, quote-nested, and list-nested fences.
func TestCodeFenceFirstContentByteBackspaceGuard(t *testing.T) {
	src := "```go\nfmt.Println()\n```\n\n> ```rust\n> fn main()\n> ```\n\n- ```js\n  const x = 1\n  ```\n"
	ctrl, tt := mountController(t, src, Options{})

	targets := []string{"fmt.Println()", "fn main()", "const x = 1"}
	for _, marker := range targets {
		off := strings.Index(ctrl.Text(), marker)
		if off < 0 {
			t.Fatalf("marker %q not found", marker)
		}
		ctrl.JumpToOffset(off)
		tt.Frame()
		tt.Key(0, ui.KeyBackspace)
		if ctrl.Text() != src {
			t.Fatalf("Backspace at first byte of %q modified source:\ngot:  %q\nwant: %q", marker, ctrl.Text(), src)
		}
	}

	// Auto-closing fenced code block on ```lang + Enter.
	ctrl2, tt2 := mountController(t, "```rust", Options{})
	ctrl2.JumpToOffset(len("```rust"))
	tt2.Frame()
	tt2.Key(0, ui.KeyEnter)
	if got := ctrl2.Text(); got != "```rust\n\n```" {
		t.Fatalf("fence auto-close got %q, want %q", got, "```rust\n\n```")
	}
	if sel := ctrl2.Session().Selection(); sel.Head != len("```rust\n") {
		t.Fatalf("fence auto-close caret = %d, want %d", sel.Head, len("```rust\n"))
	}
	// Immediate Backspace at body first byte must also be guarded!
	tt2.Key(0, ui.KeyBackspace)
	if got := ctrl2.Text(); got != "```rust\n\n```" {
		t.Fatalf("guarded Backspace right after fence auto-close modified source: %q", got)
	}
}

// 4. CJK emphasis and fullwidth link byte fidelity (Invariant #7).
func TestCJKEmphasisAndFullwidthLinkByteFidelity(t *testing.T) {
	src := `**“简单”** 和 **「a」**到**「b」** 以及 [文档](文件「甲」.md)`
	ctrl, tt := mountController(t, src, Options{})

	// Type at end without altering existing CJK emphasis or fullwidth link bytes.
	ctrl.JumpToOffset(len(src))
	tt.Frame()
	tt.Type("。")
	want := src + "。"
	if got := ctrl.Text(); got != want {
		t.Fatalf("CJK emphasis / fullwidth link bytes altered:\ngot:  %q\nwant: %q", got, want)
	}

	// Verify VisualBlock preserved exact link destination bytes.
	blocks := ctrl.Projector().Blocks()
	if len(blocks) != 1 || blocks[0].Inline == nil {
		t.Fatalf("unexpected blocks: %+v", blocks)
	}
	foundLink := false
	for _, r := range blocks[0].Inline.Runs {
		if r.LinkDest == "文件「甲」.md" {
			foundLink = true
		}
	}
	if !foundLink {
		t.Fatalf("fullwidth link destination not preserved in DisplayRuns: %+v", blocks[0].Inline.Runs)
	}
}

// 5. Normal click on link does NOT trigger OnOpenLink; Cmd+Click DOES trigger OnOpenLink (Invariant #8).
func TestLinkClickVsCmdClick(t *testing.T) {
	var opened []string
	src := "Visit [Inkpoint](https://inkpoint.example/docs) now"
	ctrl, tt := mountController(t, src, Options{
		Callbacks: Callbacks{
			OnOpenLink: func(dest string) {
				opened = append(opened, dest)
			},
		},
	})

	// Find display UTF-16 range of "Inkpoint" ("Visit " is 6).
	r, _, ok := ctrl.Canvas().BoundsForRange(ui.TextInputRange{Start: 6, End: 14})
	if !ok {
		t.Fatal("BoundsForRange for link failed")
	}
	box, found := tt.Find("Inkpoint WYSIWYG Editor")
	if !found {
		t.Fatal("canvas element not found")
	}
	pt := ui.Point{X: box.X + r.X + r.W/2, Y: box.Y + r.Y + r.H/2}

	// Normal click: should place caret inside link, NOT open link.
	tt.ClickAt(pt)
	if len(opened) != 0 {
		t.Fatalf("normal click triggered OnOpenLink: %v", opened)
	}

	// Cmd+Click: should trigger OnOpenLink.
	tt.HoldModifiers(ui.Cmd)
	tt.ClickAt(pt)
	tt.HoldModifiers(0)
	if len(opened) != 1 || opened[0] != "https://inkpoint.example/docs" {
		t.Fatalf("Cmd+Click opened = %v, want [https://inkpoint.example/docs]", opened)
	}
}

//  6. IME contract (Invariant #3): bold boundary (**世界**|) & empty quote line (> ),
//     consecutive SetMarkedText does not pollute source/Dirty, UnmarkText commits OriginIMECommit.
func TestIMEBoldBoundaryAndEmptyQuoteContinuousComposition(t *testing.T) {
	t.Run("bold_boundary", func(t *testing.T) {
		src := "你好 **世界**！"
		ctrl, tt := mountController(t, src, Options{})
		beforeClose := strings.Index(src, "**！")
		ctrl.JumpToOffset(beforeClose)
		tt.Frame()

		client := ctrl.Canvas()
		sel := client.Selection()
		if sel.Range != (ui.TextInputRange{Start: 5, End: 5}) {
			t.Fatalf("initial Display UTF-16 selection = %+v, want {5 5}", sel.Range)
		}
		prev, _ := client.TextForRange(ui.TextInputRange{Start: 4, End: 5})
		if prev != "界" {
			t.Fatalf("TextForRange(4..5) = %q, want \"界\"", prev)
		}

		// Consecutive SetMarkedText calls.
		client.SetMarkedText(nil, "p", ui.TextInputRange{Start: 1, End: 1})
		client.SetMarkedText(nil, "pi", ui.TextInputRange{Start: 2, End: 2})
		client.SetMarkedText(nil, "测试", ui.TextInputRange{Start: 2, End: 2})

		if ctrl.Dirty() || ctrl.Text() != src || ctrl.CanUndo() {
			t.Fatalf("SetMarkedText polluted buffer: dirty=%v canUndo=%v src=%q", ctrl.Dirty(), ctrl.CanUndo(), ctrl.Text())
		}
		mr, marked := client.MarkedRange()
		if !marked || mr != (ui.TextInputRange{Start: 5, End: 7}) {
			t.Fatalf("MarkedRange = (%+v, %v), want ({5 7}, true)", mr, marked)
		}
		around, _ := client.TextForRange(ui.TextInputRange{Start: 3, End: 8})
		if around != "世界测试！" {
			t.Fatalf("display text around preedit = %q, want \"世界测试！\"", around)
		}

		// UnmarkText commits as single OriginIMECommit step.
		client.UnmarkText()
		if !ctrl.Dirty() || ctrl.Text() != "你好 **世界测试**！" {
			t.Fatalf("after UnmarkText: dirty=%v src=%q", ctrl.Dirty(), ctrl.Text())
		}
		if !ctrl.Undo() || ctrl.Text() != src {
			t.Fatalf("Undo after OriginIMECommit failed: %q", ctrl.Text())
		}
	})

	t.Run("empty_quote_line", func(t *testing.T) {
		ctrl, tt := mountController(t, "> ", Options{})
		ctrl.JumpToOffset(2)
		tt.Frame()

		client := ctrl.Canvas()
		client.SetMarkedText(nil, "c", ui.TextInputRange{Start: 1, End: 1})
		client.SetMarkedText(nil, "ce", ui.TextInputRange{Start: 2, End: 2})
		client.SetMarkedText(nil, "测试", ui.TextInputRange{Start: 2, End: 2})
		if ctrl.Dirty() || ctrl.Text() != "> " {
			t.Fatalf("empty quote preedit dirtied buffer: %q", ctrl.Text())
		}
		client.ReplaceText(nil, "测试")
		if ctrl.Text() != "> 测试" {
			t.Fatalf("empty quote IME commit got %q, want %q", ctrl.Text(), "> 测试")
		}
	})
}

//  7. Cmd+/ dual-mode switching, shared Undo stack, ModeGen increment, TypingBias reset,
//     and Source Mode non-selection ReplaceText reconciled via st.Version() (Invariant #2 + Candidate 1).
func TestDualModeSwitchSharedUndoAndSourceVersionReconcile(t *testing.T) {
	ctrl, tt := mountController(t, "hello", Options{})

	// Make a WYSIWYG edit with BiasInside.
	ctrl.JumpToOffset(5)
	ctrl.ToggleBold() // "hello****" with BiasInside
	if ctrl.Session().Selection().Bias != doc.BiasInside {
		t.Fatalf("expected BiasInside after ToggleBold, got %v", ctrl.Session().Selection().Bias)
	}
	ctrl.InsertText("!") // "hello**!**"
	if ctrl.Text() != "hello**!**" {
		t.Fatalf("unexpected text before mode switch: %q", ctrl.Text())
	}

	gen0 := ctrl.ModeGen()
	tt.Key(ui.Cmd, ui.KeySlash)
	tt.Frame()

	if !ctrl.SourceMode() {
		t.Fatal("Cmd+/ did not enter Source Mode")
	}
	if ctrl.ModeGen() != gen0+1 {
		t.Fatalf("ModeGen = %d, want %d", ctrl.ModeGen(), gen0+1)
	}
	if ctrl.Session().Selection().Bias != doc.BiasDefault {
		t.Fatalf("TypingBias was not reset to BiasDefault on mode switch: %v", ctrl.Session().Selection().Bias)
	}

	// Non-selection ReplaceText in Source Mode (bypassing OnInput) reconciled via st.Version().
	client := tt.TextInputState().Client
	if client == nil {
		t.Fatal("Source Mode TextInputState().Client is nil")
	}
	client.ReplaceText(&ui.TextInputRange{Start: 4, End: 5}, "ó")
	tt.Frame()

	if ctrl.Text() != "helló**!**" {
		t.Fatalf("Source Mode st.Version() reconcile failed: got %q, want %q", ctrl.Text(), "helló**!**")
	}
	if ctrl.SourceView().Buffer().CanUndo() {
		t.Fatalf("SourceView Buffer should have local undo rolled back (Candidate 1)")
	}

	// Undo inside Source Mode reverts Source edit, then WYSIWYG edits via shared stack.
	tt.Key(ui.Cmd, ui.KeyZ)
	tt.Frame()
	if ctrl.Text() != "hello**!**" {
		t.Fatalf("1st Undo in Source Mode got %q, want %q", ctrl.Text(), "hello**!**")
	}

	// Toggle back to WYSIWYG via Cmd+/ and undo remaining WYSIWYG edits.
	tt.Key(ui.Cmd, ui.KeySlash)
	tt.Frame()
	if ctrl.SourceMode() || ctrl.ModeGen() != gen0+2 {
		t.Fatalf("2nd Cmd+/ failed: sourceMode=%v modeGen=%d", ctrl.SourceMode(), ctrl.ModeGen())
	}

	tt.Key(ui.Cmd, ui.KeyZ)
	if ctrl.Text() != "hello****" {
		t.Fatalf("2nd Undo in WYSIWYG got %q, want %q", ctrl.Text(), "hello****")
	}
	tt.Key(ui.Cmd, ui.KeyZ)
	if ctrl.Text() != "hello" {
		t.Fatalf("3rd Undo in WYSIWYG got %q, want %q", ctrl.Text(), "hello")
	}
}

// 8. Formatting shortcuts, empty marker cleanup (one-step Undo), Tab/Shift+Tab, and Task toggle.
func TestFormattingShortcutsCleanupTabAndTaskToggle(t *testing.T) {
	// Format toggles & Heading levels.
	ctrl, tt := mountController(t, "word", Options{})
	ctrl.Session().SetSelection(doc.Selection{Anchor: 0, Head: 4})

	tt.Key(ui.Cmd, ui.KeyB)
	if ctrl.Text() != "**word**" {
		t.Fatalf("Cmd+B got %q", ctrl.Text())
	}
	tt.Key(ui.Cmd, ui.KeyI)
	if ctrl.Text() != "***word***" {
		t.Fatalf("Cmd+I got %q", ctrl.Text())
	}
	tt.Key(ui.Cmd|ui.Shift, ui.KeyX)
	if ctrl.Text() != "***~~word~~***" {
		t.Fatalf("Cmd+Shift+X got %q", ctrl.Text())
	}
	tt.Key(ui.Cmd|ui.Shift, ui.KeyH)
	if ctrl.Text() != "***~~==word==~~***" {
		t.Fatalf("Cmd+Shift+H got %q", ctrl.Text())
	}
	tt.Key(ui.Cmd, ui.Key2)
	if ctrl.Text() != "## ***~~==word==~~***" {
		t.Fatalf("Cmd+2 got %q", ctrl.Text())
	}
	tt.Key(ui.Cmd, ui.Key0)
	if ctrl.Text() != "***~~==word==~~***" {
		t.Fatalf("Cmd+0 got %q", ctrl.Text())
	}
	// Toggle highlight off, strike off, italic off, bold off -> back to "word".
	tt.Key(ui.Cmd|ui.Shift, ui.KeyH)
	tt.Key(ui.Cmd|ui.Shift, ui.KeyX)
	tt.Key(ui.Cmd, ui.KeyI)
	tt.Key(ui.Cmd, ui.KeyB)
	if ctrl.Text() != "word" {
		t.Fatalf("unwrap toggles got %q, want \"word\"", ctrl.Text())
	}
	tt.Key(ui.Cmd, ui.KeyE)
	if ctrl.Text() != "`word`" {
		t.Fatalf("Cmd+E got %q", ctrl.Text())
	}
	tt.Key(ui.Cmd, ui.KeyE)
	tt.Key(ui.Cmd, ui.KeyK)
	if ctrl.Text() != "[word]()" {
		t.Fatalf("Cmd+K got %q", ctrl.Text())
	}

	// Empty marker cleanup: deleting 'a' inside "**a**" cleans up "****" in 1 Undo step.
	ctrl2, tt2 := mountController(t, "**a**", Options{})
	ctrl2.JumpToOffset(len("**a**"))
	tt2.Frame()
	tt2.Key(0, ui.KeyBackspace)
	if ctrl2.Text() != "" {
		t.Fatalf("empty marker cleanup got %q, want \"\"", ctrl2.Text())
	}
	if !ctrl2.Undo() || ctrl2.Text() != "**a**" {
		t.Fatalf("1-step Undo after empty marker cleanup got %q, want %q", ctrl2.Text(), "**a**")
	}

	// Tab / Shift+Tab in list vs plain paragraph.
	ctrl3, tt3 := mountController(t, "- item\nplain", Options{})
	ctrl3.JumpToOffset(len("- item"))
	tt3.Frame()
	tt3.Key(0, ui.KeyTab)
	if !strings.HasPrefix(ctrl3.Text(), "  - item") {
		t.Fatalf("Tab in list got %q", ctrl3.Text())
	}
	tt3.Key(ui.Shift, ui.KeyTab)
	if !strings.HasPrefix(ctrl3.Text(), "- item") {
		t.Fatalf("Shift+Tab in list got %q", ctrl3.Text())
	}
	ctrl3.JumpToOffset(strings.Index(ctrl3.Text(), "plain"))
	tt3.Key(0, ui.KeyTab)
	if !strings.HasSuffix(ctrl3.Text(), "  plain") {
		t.Fatalf("Tab in plain paragraph got %q", ctrl3.Text())
	}

	// Task checkbox toggle.
	ctrl4, _ := mountController(t, "- [ ] todo", Options{})
	if !ctrl4.ToggleTask(0) || ctrl4.Text() != "- [x] todo" {
		t.Fatalf("ToggleTask 1 got %q", ctrl4.Text())
	}
	if !ctrl4.ToggleTask(0) || ctrl4.Text() != "- [ ] todo" {
		t.Fatalf("ToggleTask 2 got %q", ctrl4.Text())
	}
}

// 9. Double-click CJK word selection, Triple-click paragraph selection, Shift+Click, and GoalX vertical move.
func TestSelectionGesturesAndGoalX(t *testing.T) {
	src := "hello 世界和平 end\n\nshort\n\nvery long line at the bottom"
	ctrl, tt := mountController(t, src, Options{})
	box, found := tt.Find("Inkpoint WYSIWYG Editor")
	if !found {
		t.Fatal("canvas element not found")
	}

	// Double-click inside "世界和平" (display UTF-16 index ~7: "hello "(6) + "世"(1)).
	rWord, _, ok := ctrl.Canvas().BoundsForRange(ui.TextInputRange{Start: 7, End: 8})
	if !ok {
		t.Fatal("BoundsForRange failed")
	}
	wordPt := ui.Point{X: box.X + rWord.X + rWord.W/2, Y: box.Y + rWord.Y + rWord.H/2}
	tt.ClickCount(wordPt, 2)
	sel := ctrl.Session().Selection()
	from, to := sel.Ordered()
	if got := src[from:to]; got != "世界和平" {
		t.Fatalf("double-click CJK selected %q, want %q", got, "世界和平")
	}

	// Triple-click selects whole paragraph.
	tt.ClickCount(wordPt, 3)
	sel = ctrl.Session().Selection()
	from, to = sel.Ordered()
	if got := src[from:to]; got != "hello 世界和平 end" {
		t.Fatalf("triple-click selected %q, want %q", got, "hello 世界和平 end")
	}

	// Shift+Click extends selection from start of doc to end of first paragraph.
	ctrl.JumpToOffset(0)
	tt.Frame()
	rEnd, _, _ := ctrl.Canvas().BoundsForRange(ui.TextInputRange{Start: 14, End: 14})
	tt.HoldModifiers(ui.Shift)
	tt.ClickAt(ui.Point{X: box.X + rEnd.X, Y: box.Y + rEnd.Y + rEnd.H/2})
	tt.HoldModifiers(0)
	sel = ctrl.Session().Selection()
	from, to = sel.Ordered()
	if from != 0 || to != len("hello 世界和平 end") {
		t.Fatalf("Shift+Click got [%d, %d), want [0, %d)", from, to, len("hello 世界和平 end"))
	}

	// GoalX: move down from col ~10 of line 1 through blank line, "short", blank line, to "very long line at the bottom".
	ctrl.JumpToOffset(len("hello 世界和平")) // display col 10
	tt.Frame()
	for range 4 {
		tt.Key(0, ui.KeyDown)
	}
	sel = ctrl.Session().Selection()
	lastLineStart := strings.Index(src, "very long line at the bottom")
	colOnLast := sel.Head - lastLineStart
	if colOnLast <= len("short") {
		t.Fatalf("GoalX was lost passing through short line: colOnLast=%d (sel=%+v)", colOnLast, sel)
	}
}

// 10. ThematicBreak is non-editable and Up/Down arrows safely cross it (Invariant #11).
func TestThematicBreakNonEditableAndArrowCrossing(t *testing.T) {
	src := "above\n\n---\n\nbelow"
	ctrl, tt := mountController(t, src, Options{})
	blocks := ctrl.Projector().Blocks()
	hrFound := false
	for _, b := range blocks {
		if b.Kind == typeset.BlockThematicBreak {
			hrFound = true
			if b.IsTextEditable {
				t.Fatalf("ThematicBreak must have IsTextEditable=false")
			}
		}
	}
	if !hrFound {
		t.Fatal("expected BlockThematicBreak in projection")
	}

	ctrl.JumpToOffset(2) // inside "above"
	tt.Frame()
	// Move Down across HR to "below".
	for range 4 {
		tt.Key(0, ui.KeyDown)
	}
	if ctrl.Session().Selection().Head < strings.Index(src, "below") {
		t.Fatalf("ArrowDown got stuck before/on ThematicBreak: sel=%+v", ctrl.Session().Selection())
	}
	// Move Up back across HR to "above".
	for range 4 {
		tt.Key(0, ui.KeyUp)
	}
	if ctrl.Session().Selection().Head >= strings.Index(src, "---") {
		t.Fatalf("ArrowUp got stuck on ThematicBreak: sel=%+v", ctrl.Session().Selection())
	}
}

// 11. RenderHTML XSS escaping and ==highlight== <mark> output.
func TestRenderHTMLSecurityAndHighlight(t *testing.T) {
	src := "# Title <script>alert(1)</script>\n\nHello ==高亮== & [xss](javascript:alert(2)) and **bold** `code`.\n\n> [!NOTE]\n> note body\n\n- [x] done\n"
	ctrl, _ := mountController(t, src, Options{})
	out := ctrl.CopyDocumentHTML()

	checks := []string{
		"<h1>Title &lt;script&gt;alert(1)&lt;/script&gt;</h1>",
		"<mark>高亮</mark>",
		"<strong>bold</strong>",
		"<code>code</code>",
		`class="markdown-alert markdown-alert-note"`,
		`<input type="checkbox" checked disabled>`,
	}
	for _, want := range checks {
		if !strings.Contains(out, want) {
			t.Errorf("RenderHTML output missing %q\nfull output:\n%s", want, out)
		}
	}
	for _, forbidden := range []string{"<script>", "javascript:alert"} {
		if strings.Contains(strings.ToLower(out), forbidden) {
			t.Errorf("RenderHTML leaked unescaped/unsafe %q:\n%s", forbidden, out)
		}
	}

	// Selection fragment rendering.
	fragFrom := strings.Index(src, "==高亮==")
	fragTo := fragFrom + len("==高亮==")
	frag := RenderHTML(ctrl.SyntaxDoc(), src, fragFrom, fragTo)
	if frag != "<mark>高亮</mark>" {
		t.Errorf("selection RenderHTML = %q, want %q", frag, "<mark>高亮</mark>")
	}
}

// 12. Shared FontSize updates both WYSIWYG and Source Mode.
func TestSharedFontSizeAffectsBothModes(t *testing.T) {
	ctrl, tt := mountController(t, "# Heading\n\nBody text", Options{FontSize: 16})
	shapes0, _, _ := ctrl.LayoutStats()

	ctrl.SetFontSize(22)
	tt.Frame()
	if got := ctrl.Canvas().baseFontSize(); got != 22 {
		t.Fatalf("WYSIWYG fontSize = %v, want 22", got)
	}
	if got := ctrl.SourceView().State().Font.Size; got != 22 {
		t.Fatalf("Source Mode fontSize = %v, want 22", got)
	}
	shapes1, _, _ := ctrl.LayoutStats()
	if shapes1 <= shapes0 {
		t.Fatalf("expected visible WYSIWYG blocks to re-shape after font size change: before=%d after=%d", shapes0, shapes1)
	}

	ctrl.SetSourceMode(true)
	tt.Frame()
	ctrl.SetFontSize(18)
	tt.Frame()
	if got := ctrl.SourceView().State().Font.Size; got != 18 || ctrl.Canvas().baseFontSize() != 18 {
		t.Fatalf("shared fontSize mismatch after source-mode update: source=%v wysiwyg=%v",
			ctrl.SourceView().State().Font.Size, ctrl.Canvas().baseFontSize())
	}
}

// Additional check: Instant Markdown space shortcuts & ReloadFromDisk / RestoreDraft.
func TestInstantShortcutsAndReloadRestore(t *testing.T) {
	ctrl, tt := mountController(t, "", Options{})
	for _, ch := range []string{"#", "#", " ", "H", "2"} {
		tt.Type(ch)
	}
	if ctrl.Text() != "## H2" {
		t.Fatalf("instant heading shortcut got %q", ctrl.Text())
	}
	blocks := ctrl.Projector().Blocks()
	if len(blocks) != 1 || blocks[0].Kind != typeset.BlockHeading || blocks[0].Level != 2 || blocks[0].Inline.DisplayText != "H2" {
		t.Fatalf("heading projection mismatch: %+v", blocks)
	}

	// ReloadFromDisk (OriginRemote) preserves undo stack and rebases selection.
	if err := ctrl.ReloadFromDisk([]byte("# Prefix\n\n## H2")); err != nil {
		t.Fatalf("ReloadFromDisk: %v", err)
	}
	if !ctrl.CanUndo() {
		t.Fatal("ReloadFromDisk cleared undo stack")
	}

	// RestoreDraft is a single undoable OriginCommand.
	if err := ctrl.RestoreDraft([]byte("draft content")); err != nil {
		t.Fatalf("RestoreDraft: %v", err)
	}
	if ctrl.Text() != "draft content" {
		t.Fatalf("after RestoreDraft: %q", ctrl.Text())
	}
	if !ctrl.Undo() || ctrl.Text() != "# Prefix\n\n## H2" {
		t.Fatalf("Undo after RestoreDraft failed: %q", ctrl.Text())
	}
	_ = slices.Equal([]int{1}, []int{1})
}

// TestHasListMarkerOnlyRealListLines pins the guard the canvas asks before it
// paints a bullet: only a line that really starts a list item gets a marker.
func TestHasListMarkerOnlyRealListLines(t *testing.T) {
	for _, tc := range []struct {
		line string
		want bool
	}{
		{"- item", true},
		{"* item", true},
		{"+ item", true},
		{"1. item", true},
		{"1) item", true},
		{"12. item", true},
		{"- ", true},
		{"1. ", true},
		{"- [ ] task", true},
		{"- [x] task", true},
		{"   - three spaces", true},
		{"> - quoted item", true},
		{">\t1. quoted ordered", true},
		{"  > - nested quote", true},
		{"    - four spaces is code", false},
		{"---", false},
		{"***", false},
		{"*emphasis*", false},
		{"1.no space", false},
		{"", false},
		{"   ", false},
		{"plain text", false},
		{"> plain quote", false},
		{"> ", false},
		{"# heading", false},
		{"", false},
	} {
		if got := hasListMarker(tc.line); got != tc.want {
			t.Errorf("hasListMarker(%q) = %v, want %v", tc.line, got, tc.want)
		}
	}
}

// TestNoStrayBulletOnBlankLineBetweenAlertAndTaskList pins the drawn marker
// state on the reported document: the blank line between the Note alert and
// the task list is no list item's first line, while both task lines still are.
func TestNoStrayBulletOnBlankLineBetweenAlertAndTaskList(t *testing.T) {
	const src = "> [!NOTE]\n> body\n\n- [ ] task1\n- [x] task2"
	ctrl, _ := mountController(t, src, Options{FontSize: 16})
	canvas := ctrl.Canvas()
	blocks := canvas.projector.Blocks()

	blankSeen, listLines := 0, 0
	for i := range blocks {
		vb := &blocks[i]
		if canvas.meta[i].isFirstListItem {
			if vb.Kind == typeset.BlockEmptyLine && vb.ListIndent == 0 {
				t.Fatalf("block %d (blank line at [%d,%d)) draws a list marker, want none: %+v",
					i, vb.SrcStart, vb.SrcEnd, *vb)
			}
			listLines++
			continue
		}
		if vb.Kind == typeset.BlockEmptyLine && vb.QuoteDepth == 0 && vb.Alert == 0 {
			blankSeen++
		}
	}
	if blankSeen != 1 {
		t.Fatalf("expected exactly one blank line between the alert and the list, got %d (blocks=%+v)", blankSeen, blocks)
	}
	if listLines != 2 {
		t.Fatalf("expected both task list lines to keep their marker, got %d", listLines)
	}
}
