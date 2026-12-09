package editorview

import (
	"math/rand"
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
//     subsequent typing / Enter / Backspace / Delete are never swallowed, and
//     the text typed after the exit does not slide back into the quote through
//     CommonMark's lazy continuation.
func TestQuoteExitToRealBlankLineNeverSwallowsKeys(t *testing.T) {
	ctrl, tt := mountController(t, "> xxx", Options{})
	ctrl.JumpToOffset(len("> xxx"))
	tt.Frame()

	// 1st Enter continues quote.
	tt.Key(0, ui.KeyEnter)
	if got := ctrl.Text(); got != "> xxx\n> " {
		t.Fatalf("after 1st Enter: got %q, want %q", got, "> xxx\n> ")
	}

	// 2nd Enter exits quote into a real trailing empty line and leaves the caret
	// past the newline, on the empty last block.
	tt.Key(0, ui.KeyEnter)
	if got := ctrl.Text(); got != "> xxx\n\n" {
		t.Fatalf("after 2nd Enter: got %q, want %q", got, "> xxx\n\n")
	}
	blocks := ctrl.Projector().Blocks()
	if len(blocks) < 2 || blocks[1].Kind != typeset.BlockEmptyLine || blocks[1].QuoteDepth != 0 {
		t.Fatalf("expected real top-level BlockEmptyLine after exiting quote, got %+v", blocks)
	}
	last := blocks[len(blocks)-1]
	if last.Kind != typeset.BlockEmptyLine || last.SrcStart != 7 || last.SrcEnd != 7 || !last.IsTextEditable {
		t.Fatalf("expected zero-width BlockEmptyLine{7,7} at EOF, got %+v", last)
	}
	if sel := ctrl.Session().Selection(); sel.Head != 7 {
		t.Fatalf("caret after exiting quote = %d, want 7", sel.Head)
	}

	// Typing right after the exit must land on the new line, outside the quote.
	tt.Type("outside")
	if got := ctrl.Text(); got != "> xxx\n\noutside" {
		t.Fatalf("typing after quote exit got %q, want %q", got, "> xxx\n\noutside")
	}
	outside := strings.Index(ctrl.Text(), "outside")
	if bIdx := ctrl.Projector().BlockIndexAtSrc(outside); bIdx < 0 || ctrl.Projector().Blocks()[bIdx].QuoteDepth != 0 {
		t.Fatalf("typed text fell back into the quote (block %d of %+v)", bIdx, ctrl.Projector().Blocks())
	}

	// Subsequent Enter must NOT be swallowed.
	ctrl2, tt2 := mountController(t, "> xxx", Options{})
	ctrl2.JumpToOffset(len("> xxx"))
	tt2.Frame()
	tt2.Key(0, ui.KeyEnter)
	tt2.Key(0, ui.KeyEnter)
	tt2.Key(0, ui.KeyEnter)
	if got := ctrl2.Text(); got != "> xxx\n\n\n" {
		t.Fatalf("3rd Enter was swallowed or wrong: got %q, want %q", got, "> xxx\n\n\n")
	}

	// Backspace must delete 1 newline cleanly, not get swallowed.
	tt2.Key(0, ui.KeyBackspace)
	if got := ctrl2.Text(); got != "> xxx\n\n" {
		t.Fatalf("Backspace after 3rd Enter failed: got %q, want %q", got, "> xxx\n\n")
	}

	// Delete on the trailing blank line deletes 1 newline cleanly.
	ctrl2.JumpToOffset(6)
	tt2.Frame()
	tt2.Key(0, ui.KeyDelete)
	if got := ctrl2.Text(); got != "> xxx\n" {
		t.Fatalf("Delete on trailing blank line failed: got %q, want %q", got, "> xxx\n")
	}

	// Delete at EOF (the empty last line) changes nothing.
	ctrl4, tt4 := mountController(t, "> xxx\n\n", Options{})
	ctrl4.JumpToOffset(7)
	tt4.Frame()
	tt4.Key(0, ui.KeyDelete)
	if got := ctrl4.Text(); got != "> xxx\n\n" {
		t.Fatalf("Delete at EOF mangled the document: %q", got)
	}

	// ArrowUp from trailing blank line moves cleanly without selecting whole quote atomically.
	ctrl3, tt3 := mountController(t, "> xxx\n\n", Options{})
	ctrl3.JumpToOffset(6)
	tt3.Frame()
	tt3.Key(0, ui.KeyUp)
	sel := ctrl3.Session().Selection()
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
// state on the reported document: the bare "\n" that closes the Note alert is
// the alert's separator, so no top-level blank block may stand between the alert
// and the task list, and neither that boundary nor anything near it may draw a
// list marker while both task lines still do.
func TestNoStrayBulletOnBlankLineBetweenAlertAndTaskList(t *testing.T) {
	const src = "> [!NOTE]\n> body\n\n- [ ] task1\n- [x] task2"
	ctrl, _ := mountController(t, src, Options{FontSize: 16})
	canvas := ctrl.Canvas()
	blocks := canvas.projector.Blocks()

	listLines := 0
	for i := range blocks {
		vb := &blocks[i]
		if canvas.meta[i].isFirstListItem {
			if vb.Kind != typeset.BlockParagraph || vb.ListIndent == 0 {
				t.Fatalf("block %d draws a list marker although it is not a list line: %+v", i, *vb)
			}
			listLines++
			continue
		}
		if vb.Kind == typeset.BlockEmptyLine && vb.QuoteDepth == 0 && vb.Alert == 0 {
			t.Fatalf("block %d is a top-level blank line between the alert and the list; the alert's closing \"\\n\" is syntax, not an empty paragraph: %+v", i, *vb)
		}
	}
	if listLines != 2 {
		t.Fatalf("expected both task list lines to keep their marker, got %d", listLines)
	}
	for i := 1; i < len(blocks); i++ {
		if blocks[i].SrcStart < blocks[i-1].SrcStart {
			t.Fatalf("block %d starts at %d, before block %d at %d", i, blocks[i].SrcStart, i-1, blocks[i-1].SrcStart)
		}
	}
}

// assertProjectionInStep fails when any incremental projection has fallen out of
// step with the authoritative Session: the syntax document, the visual block
// list, the per-block offset maps and the canvas' parallel meta/heights/UTF-16
// arrays must all describe exactly the text the Session holds.
func assertProjectionInStep(t *testing.T, ctrl *Controller, step string) {
	t.Helper()
	src := ctrl.Text()
	if got := ctrl.SyntaxDoc().Source(); got != src {
		t.Fatalf("%s: syntax document drifted from the session (syn len %d, session len %d)\nsyn=%q\nsession=%q",
			step, len(got), len(src), got, src)
	}
	blocks := ctrl.Projector().Blocks()
	canvas := ctrl.Canvas()
	if len(blocks) == 0 {
		t.Fatalf("%s: empty block list", step)
	}
	if len(canvas.meta) != len(blocks) || canvas.heights.Len() != len(blocks) || canvas.utf16Idx.Len() != len(blocks) {
		t.Fatalf("%s: canvas out of step: meta=%d heights=%d utf16=%d blocks=%d",
			step, len(canvas.meta), canvas.heights.Len(), canvas.utf16Idx.Len(), len(blocks))
	}
	for i := range blocks {
		vb := &blocks[i]
		if vb.SrcStart < 0 || vb.SrcEnd < vb.SrcStart || vb.SrcEnd > len(src) {
			t.Fatalf("%s: block %d covers [%d,%d) of a %d byte document: %+v", step, i, vb.SrcStart, vb.SrcEnd, len(src), *vb)
		}
		if vb.Inline == nil {
			t.Fatalf("%s: block %d has no inline projection: %+v", step, i, *vb)
		}
		if err := vb.Inline.Validate(src[vb.SrcStart:vb.SrcEnd]); err != nil {
			t.Fatalf("%s: block %d offset map invalid: %v (src=%q)", step, i, err, src[vb.SrcStart:vb.SrcEnd])
		}
		if i > 0 && vb.SrcStart < blocks[i-1].SrcStart {
			t.Fatalf("%s: block %d starts at %d, before block %d at %d", step, i, vb.SrcStart, i-1, blocks[i-1].SrcStart)
		}
	}
	sel := ctrl.Session().Selection()
	if sel.Anchor < 0 || sel.Anchor > len(src) || sel.Head < 0 || sel.Head > len(src) {
		t.Fatalf("%s: selection %+v outside the %d byte document", step, sel, len(src))
	}
	// Both must agree on their own, not only after the defensive rebuild: the
	// incremental path has to be correct, not merely repaired.
	if ctrl.projectionResyncs != 0 {
		t.Fatalf("%s: incremental sync drifted from the session and needed the full-rebuild fallback %d time(s)", step, ctrl.projectionResyncs)
	}
}

// TestCoalescedEditsKeepProjectionInStep is the regression for the reported
// crash: edits inside the 800 ms undo coalescing window used to return the
// merged, cumulative edit range while only applying this step's bytes, so the
// syntax document and visual blocks drifted ahead of the Session text and the
// next slice of it panicked with "slice bounds out of range".
func TestCoalescedEditsKeepProjectionInStep(t *testing.T) {
	base := func() (*Controller, *ui.Tester) { return mountController(t, "abcdef", Options{}) }

	t.Run("backspace_mid_word", func(t *testing.T) {
		ctrl, tt := base()
		ctrl.JumpToOffset(3)
		tt.Frame()
		for i := 0; i < 3; i++ {
			ctrl.HandleBackspace()
			assertProjectionInStep(t, ctrl, "backspace")
		}
		if got := ctrl.Text(); got != "def" {
			t.Fatalf("after 3 Backspaces got %q, want %q", got, "def")
		}
		if ctrl.Session().UndoLen() != 1 {
			t.Fatalf("3 merged Backspaces left %d undo steps, want 1", ctrl.Session().UndoLen())
		}
		if !ctrl.Undo() {
			t.Fatal("Undo after merged Backspaces failed")
		}
		assertProjectionInStep(t, ctrl, "undo")
		if got := ctrl.Text(); got != "abcdef" {
			t.Fatalf("one Undo restored %q, want %q", got, "abcdef")
		}
	})

	t.Run("forward_delete_mid_word", func(t *testing.T) {
		ctrl, tt := base()
		ctrl.JumpToOffset(2)
		tt.Frame()
		for i := 0; i < 3; i++ {
			ctrl.HandleDelete()
			assertProjectionInStep(t, ctrl, "delete")
		}
		if got := ctrl.Text(); got != "abf" {
			t.Fatalf("after 3 Forward Deletes got %q, want %q", got, "abf")
		}
		if !ctrl.Undo() || ctrl.Text() != "abcdef" {
			t.Fatalf("one Undo restored %q, want %q", ctrl.Text(), "abcdef")
		}
		assertProjectionInStep(t, ctrl, "undo")
	})

	t.Run("insert_text_run", func(t *testing.T) {
		ctrl, tt := base()
		ctrl.JumpToOffset(6)
		tt.Frame()
		for _, ch := range []string{"1", "2", "3", "4", "5"} {
			ctrl.InsertText(ch)
			assertProjectionInStep(t, ctrl, "insert")
		}
		if got := ctrl.Text(); got != "abcdef12345" {
			t.Fatalf("after typing got %q, want %q", got, "abcdef12345")
		}
		if !ctrl.Undo() || ctrl.Text() != "abcdef" {
			t.Fatalf("one Undo restored %q, want %q", ctrl.Text(), "abcdef")
		}
	})

	t.Run("backspace_at_document_end", func(t *testing.T) {
		ctrl, _ := mountController(t, "abcdef", Options{})
		ctrl.JumpToOffset(6)
		for i := 0; i < 4; i++ {
			ctrl.HandleBackspace()
			assertProjectionInStep(t, ctrl, "backspace_eof")
		}
		if got := ctrl.Text(); got != "ab" {
			t.Fatalf("after 4 Backspaces at EOF got %q, want %q", got, "ab")
		}
	})

	t.Run("copy_and_slice_after_coalesced_run", func(t *testing.T) {
		// The panic happened when slicing after a merged run: exercise the paths
		// that slice the Session text with offsets taken from the blocks.
		ctrl, tt := base()
		ctrl.JumpToOffset(6)
		tt.Frame()
		for i := 0; i < 3; i++ {
			ctrl.HandleBackspace()
		}
		assertProjectionInStep(t, ctrl, "before copy")
		ctrl.Session().SetSelection(doc.Selection{Anchor: 0, Head: ctrl.Session().Len()})
		if plain, htmlStr := ctrl.SelectedPlainAndHTML(); htmlStr == "" || plain == "" {
			t.Fatalf("copy after merged deletes produced no output (plain=%q html=%q)", plain, htmlStr)
		}
		ctrl.JumpToOffset(ctrl.Session().Len())
		if out := ctrl.CopyDocumentHTML(); out == "" {
			t.Fatalf("document HTML after merged deletes is empty")
		}
		ctrl.ToggleBold()
		assertProjectionInStep(t, ctrl, "after bold")
		tt.Type("xy")
		assertProjectionInStep(t, ctrl, "after typing")
	})
}

// TestQuoteExitShowsOneBlankLineAndBackspaceCollapsesIt covers the reported
// double blank line under an exited quote and the two-key-swallowing siblings:
// Backspace on the blank line removes the quote's separator in one press, and
// Delete on the quote's last line removes it in one press too.
func TestQuoteExitShowsOneBlankLineAndBackspaceCollapsesIt(t *testing.T) {
	blankLines := func(blocks []typeset.VisualBlock) int {
		n := 0
		for i := range blocks {
			if blocks[i].Kind == typeset.BlockEmptyLine {
				n++
			}
		}
		return n
	}

	ctrl, tt := mountController(t, "> xxx", Options{})
	ctrl.JumpToOffset(len("> xxx"))
	tt.Frame()

	// 1st Enter continues the quote.
	tt.Key(0, ui.KeyEnter)
	if got := ctrl.Text(); got != "> xxx\n> " {
		t.Fatalf("after 1st Enter: got %q, want %q", got, "> xxx\n> ")
	}
	if blocks := ctrl.Projector().Blocks(); len(blocks) != 2 || blocks[0].QuoteDepth != 1 || blocks[1].QuoteDepth != 1 {
		t.Fatalf("empty quote line should stay inside the quote: %+v", blocks)
	}

	// 2nd Enter exits the quote: exactly one visible blank line, not two.
	tt.Key(0, ui.KeyEnter)
	if got := ctrl.Text(); got != "> xxx\n\n" {
		t.Fatalf("after 2nd Enter: got %q, want %q", got, "> xxx\n\n")
	}
	assertProjectionInStep(t, ctrl, "after quote exit")
	blocks := ctrl.Projector().Blocks()
	if len(blocks) != 2 {
		t.Fatalf("exiting a quote must leave 2 blocks (quote + one empty line), got %d: %+v", len(blocks), blocks)
	}
	if blocks[0].QuoteDepth != 1 || blocks[1].Kind != typeset.BlockEmptyLine || blocks[1].QuoteDepth != 0 {
		t.Fatalf("expected the blank line outside the quote, got %+v", blocks)
	}
	if got := blankLines(blocks); got != 1 {
		t.Fatalf("exiting a quote shows %d blank lines, want exactly 1", got)
	}
	if sel := ctrl.Session().Selection(); sel.Head != 7 {
		t.Fatalf("caret after exiting quote = %d, want 7 (the empty line)", sel.Head)
	}

	// Typing lands outside the quote and adds no extra newline.
	tt.Type("outside")
	if got := ctrl.Text(); got != "> xxx\n\noutside" {
		t.Fatalf("typing after quote exit got %q, want %q", got, "> xxx\n\noutside")
	}
	assertProjectionInStep(t, ctrl, "typed outside")
	blocks = ctrl.Projector().Blocks()
	if len(blocks) != 2 || blocks[1].QuoteDepth != 0 {
		t.Fatalf("typed text must leave the quote: %+v", blocks)
	}

	// Backspace on the empty line collapses the whole separator in one press.
	t.Run("backspace_removes_separator", func(t *testing.T) {
		c2, t2 := mountController(t, "> xxx\n\n", Options{})
		c2.JumpToOffset(7)
		t2.Frame()
		t2.Key(0, ui.KeyBackspace)
		if got := c2.Text(); got != "> xxx" {
			t.Fatalf("one Backspace on the blank line gave %q, want %q", got, "> xxx")
		}
		assertProjectionInStep(t, c2, "backspace collapsed")
		if blocks := c2.Projector().Blocks(); len(blocks) != 1 || blocks[0].QuoteDepth != 1 {
			t.Fatalf("back inside the quote expected 1 block, got %+v", blocks)
		}

		// Enter there continues the quote again, one newline at a time.
		t2.Key(0, ui.KeyEnter)
		if got := c2.Text(); got != "> xxx\n> " {
			t.Fatalf("Enter inside the quote gave %q, want %q", got, "> xxx\n> ")
		}
	})

	t.Run("backspace_merges_into_following_text", func(t *testing.T) {
		c2, t2 := mountController(t, "> hello\n\noutside", Options{})
		c2.JumpToOffset(9)
		t2.Frame()
		t2.Key(0, ui.KeyBackspace)
		if got := c2.Text(); got != "> hellooutside" {
			t.Fatalf("Backspace before the paragraph gave %q, want %q", got, "> hellooutside")
		}
		assertProjectionInStep(t, c2, "merged outside")
	})

	t.Run("extra_enter_adds_one_more_line", func(t *testing.T) {
		c2, t2 := mountController(t, "> xxx\n\n", Options{})
		c2.JumpToOffset(7)
		t2.Frame()
		t2.Key(0, ui.KeyEnter)
		if got := c2.Text(); got != "> xxx\n\n\n" {
			t.Fatalf("Enter on the blank line gave %q, want %q", got, "> xxx\n\n\n")
		}
		if blocks := c2.Projector().Blocks(); len(blocks) != 3 {
			t.Fatalf("expected 3 blocks after an extra Enter, got %+v", blocks)
		}
		assertProjectionInStep(t, c2, "extra blank line")
	})

	t.Run("forward_delete_removes_separator", func(t *testing.T) {
		c2, t2 := mountController(t, "> xxx\n\n", Options{})
		c2.JumpToOffset(len("> xxx"))
		t2.Frame()
		t2.Key(0, ui.KeyDelete)
		if got := c2.Text(); got != "> xxx" {
			t.Fatalf("one Forward Delete at the quote's line end gave %q, want %q", got, "> xxx")
		}
		assertProjectionInStep(t, c2, "forward delete")
	})

	// The separator shortcut must never glue another block's own syntax onto the
	// quote line: a heading's "# ", a list marker or a fence has to survive.
	t.Run("keeps_block_syntax_of_the_next_line", func(t *testing.T) {
		cases := []struct {
			name  string
			src   string
			caret int
			key   ui.Key
			want  string
		}{
			{"backspace_before_heading", "> q\n\n# foo", 5, ui.KeyBackspace, "> q\n# foo"},
			{"backspace_before_list_item", "> q\n\n- b", 5, ui.KeyBackspace, "> q\n- b"},
			{"backspace_before_task_item", "> q\n\n- [ ] t", 5, ui.KeyBackspace, "> q\n- [ ] t"},
			{"backspace_before_fence", "> q\n\n```go", 5, ui.KeyBackspace, "> q\n```go"},
			{"delete_before_heading", "> q\n\n# foo", 3, ui.KeyDelete, "> q\n# foo"},
			{"delete_before_list_item", "> q\n\n- b", 3, ui.KeyDelete, "> q\n- b"},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				c2, t2 := mountController(t, tc.src, Options{})
				c2.JumpToOffset(tc.caret)
				t2.Frame()
				t2.Key(0, tc.key)
				if got := c2.Text(); got != tc.want {
					t.Fatalf("got %q, want %q (block syntax must stay intact)", got, tc.want)
				}
				assertProjectionInStep(t, c2, tc.name)
			})
		}
	})
}

// TestWYSIWYGRapidTypingAndEditingNoPanicOrDesync drives 500 mixed editing
// steps - typed characters, fast Backspace/Delete runs, block shortcuts, IME
// composition, formatting shortcuts, undo/redo, mode switches and pointer/
// keyboard caret moves - and requires every single step to keep the syntax
// document, projections and canvas arrays in step with the Session, with no
// panic anywhere.
func TestWYSIWYGRapidTypingAndEditingNoPanicOrDesync(t *testing.T) {
	const src = "> 引用段落 **加粗** 与 `code`\n\n# 标题\n\n第一段 abcdef，第二段。\n\n- 列表项\n- [ ] 任务\n\n```go\nfunc f() int { return 1 }\n```\n"
	ctrl, tt := mountController(t, src, Options{FontSize: 16})
	rng := rand.New(rand.NewSource(20241209))

	const steps = 500
	for step := 0; step < steps; step++ {
		switch rng.Intn(14) {
		case 0: // typed character
			ctrl.InsertText(string(rune('a' + rng.Intn(26))))
		case 1: // typed CJK character
			ctrl.InsertText([]string{"中", "文", "测", "试", "好"}[rng.Intn(5)])
		case 2: // space, which also triggers block shortcuts after a marker
			ctrl.InsertText(" ")
		case 3: // fast Backspace run inside the coalescing window
			for n := 1 + rng.Intn(4); n > 0; n-- {
				ctrl.HandleBackspace()
				assertProjectionInStep(t, ctrl, "backspace run")
			}
		case 4: // fast Forward Delete run
			for n := 1 + rng.Intn(4); n > 0; n-- {
				ctrl.HandleDelete()
				assertProjectionInStep(t, ctrl, "delete run")
			}
		case 5: // Enter / Shift+Enter after a block marker
			ctrl.JumpToOffset(lineStartOf(ctrl.Text(), rng.Intn(len(ctrl.Text())+1)))
			ctrl.InsertText([]string{">", "#", "-", "- [ ]"}[rng.Intn(4)])
			assertProjectionInStep(t, ctrl, "marker")
			ctrl.HandleEnter()
		case 6: // Shift+Enter soft break
			ctrl.HandleShiftEnter()
		case 7: // IME composition then commit
			caret := ctrl.Session().Selection().Head
			if err := ctrl.Session().SetMarkedText(caret, caret, "nihao", 5, 5); err == nil {
				if err := ctrl.Session().SetMarkedText(caret, caret, "你好", 2, 2); err == nil {
					ctrl.Canvas().refreshCompOverlay()
					assertProjectionInStep(t, ctrl, "composing")
					ctrl.FlushIME()
				}
			}
		case 8: // formatting shortcuts
			switch rng.Intn(4) {
			case 0:
				ctrl.ToggleBold()
			case 1:
				ctrl.ToggleItalic()
			case 2:
				ctrl.ToggleInlineCode()
			case 3:
				ctrl.ToggleHighlight()
			}
		case 9: // undo / redo
			if rng.Intn(2) == 0 {
				ctrl.Undo()
			} else {
				ctrl.Redo()
			}
		case 10: // source mode round trip
			ctrl.ToggleSourceMode()
			assertProjectionInStep(t, ctrl, "source mode on")
			ctrl.ToggleSourceMode()
		case 11: // arrow keys
			tt.Key(0, []ui.Key{ui.KeyLeft, ui.KeyRight, ui.KeyUp, ui.KeyDown}[rng.Intn(4)])
		case 12: // pointer click somewhere in the canvas
			bounds, ok := tt.Find("Inkpoint WYSIWYG Editor")
			if ok && bounds.W > 20 && bounds.H > 20 {
				tt.ClickAt(ui.Point{
					X: bounds.X + bounds.W*float32(rng.Float64()),
					Y: bounds.Y + bounds.H*float32(rng.Float64()),
				})
			}
		case 13: // caret jumps
			ctrl.JumpToOffset(rng.Intn(len(ctrl.Text()) + 1))
		}
		assertProjectionInStep(t, ctrl, "step")
	}

	// The document must still be editable, copyable and undoable afterwards.
	ctrl.JumpToOffset(len(ctrl.Text()))
	ctrl.InsertText(" tail")
	assertProjectionInStep(t, ctrl, "final insert")
	ctrl.Session().SetSelection(doc.Selection{Anchor: 0, Head: ctrl.Session().Len()})
	if plain, htmlStr := ctrl.SelectedPlainAndHTML(); htmlStr == "" || plain == "" {
		t.Fatalf("copy at the end of the stress run produced no output (plain=%q html=%q)", plain, htmlStr)
	}
	if out := ctrl.CopyDocumentHTML(); out == "" {
		t.Fatalf("document HTML at the end of the stress run is empty")
	}
	if !ctrl.Undo() {
		t.Fatal("Undo at the end of the stress run failed")
	}
	assertProjectionInStep(t, ctrl, "final undo")
}

// lineStartOf returns the byte offset of the line containing off.
func lineStartOf(src string, off int) int {
	off = max(0, min(off, len(src)))
	return lineStartOffset(src, off)
}

// caretRectAt returns the caret's content-space rect after moving the caret to
// srcOff, so tests can assert that typing actually advances it.
func caretRectAt(t *testing.T, ctrl *Controller, tt *ui.Tester, srcOff int) (x, y float64) {
	t.Helper()
	ctrl.JumpToOffset(srcOff)
	tt.Frame()
	r, ok := ctrl.Canvas().caretContentRect()
	if !ok {
		t.Fatalf("no caret rect at source offset %d", srcOff)
	}
	return r.X, r.Y
}

// TestSpaceTypingAdvancesCaret covers the reported "space does nothing" feel: a
// space typed at the end of a paragraph, a heading, an empty quote line, an empty
// list item, and an empty task item must land in the display text and push the
// caret right by one column.
func TestSpaceTypingAdvancesCaret(t *testing.T) {
	cases := []struct {
		name      string
		initial   string
		caret     int
		wantAfter string
		wantDisp  string
	}{
		{"paragraph", "hello", 5, "hello ", "hello "},
		{"cjk_paragraph", "你好", len("你好"), "你好 ", "你好 "},
		{"heading", "# 标题", len("# 标题"), "# 标题 ", "标题 "},
		{"empty_heading", "# ", 2, "#  ", " "},
		{"empty_quote", "> ", 2, ">  ", " "},
		{"empty_list_item", "- ", 2, "-  ", " "},
		{"empty_task_item", "- [ ] ", 6, "- [ ]  ", " "},
		{"quote_paragraph", "> hello", len("> hello"), "> hello ", "hello "},
		{"list_paragraph", "- hello", len("- hello"), "- hello ", "hello "},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctrl, tt := mountController(t, tc.initial, Options{})
			beforeX, beforeY := caretRectAt(t, ctrl, tt, tc.caret)
			tt.Type(" ")
			if got := ctrl.Text(); got != tc.wantAfter {
				t.Fatalf("after typing a space: got %q, want %q", got, tc.wantAfter)
			}
			blocks := ctrl.Projector().Blocks()
			if got := blocks[0].Inline.DisplayText; got != tc.wantDisp {
				t.Fatalf("DisplayText = %q, want %q", got, tc.wantDisp)
			}
			after, ok := ctrl.Canvas().caretContentRect()
			if !ok {
				t.Fatal("no caret rect after typing a space")
			}
			if after.X <= beforeX {
				t.Errorf("caret X did not advance: before=%.2f after=%.2f", beforeX, after.X)
			}
			if after.Y != beforeY {
				t.Errorf("caret jumped to another line: before Y=%.2f after Y=%.2f", beforeY, after.Y)
			}
		})
	}

	// Spaces at the end of a heading make the block taller? No: only wider, but
	// the block revision must change so the cache re-shapes it.
	t.Run("heading_trailing_space_reshapes", func(t *testing.T) {
		ctrl, tt := mountController(t, "# 标题", Options{})
		caretRectAt(t, ctrl, tt, len("# 标题"))
		revBefore := ctrl.Projector().Blocks()[0].ContentRev
		tt.Type(" ")
		revAfter := ctrl.Projector().Blocks()[0].ContentRev
		if revBefore == revAfter {
			t.Error("ContentRev did not change after typing a space in a heading")
		}
	})

	// Space before the soft break of a multi-line paragraph stays visible.
	t.Run("multi_line_paragraph_first_line", func(t *testing.T) {
		ctrl, tt := mountController(t, "hello\nworld", Options{})
		caretRectAt(t, ctrl, tt, len("hello"))
		tt.Type(" ")
		if got := ctrl.Text(); got != "hello \nworld" {
			t.Fatalf("got %q, want %q", got, "hello \nworld")
		}
		if got := ctrl.Projector().Blocks()[0].Inline.DisplayText; got != "hello \nworld" {
			t.Fatalf("DisplayText = %q, want %q", got, "hello \nworld")
		}
	})

	// The closing '#'s of an ATX heading stay hidden.
	t.Run("closed_heading_markers_hidden", func(t *testing.T) {
		ctrl, _ := mountController(t, "# Title ## ", Options{})
		if got := ctrl.Projector().Blocks()[0].Inline.DisplayText; got != "Title" {
			t.Fatalf("DisplayText = %q, want %q", got, "Title")
		}
	})
}

// TestEnterThenTypeKeepsTheNewLine covers the reported "line break vanishes" feel
// in quotes and plain paragraphs.
func TestEnterThenTypeKeepsTheNewLine(t *testing.T) {
	t.Run("quote", func(t *testing.T) {
		ctrl, tt := mountController(t, "> 第一行", Options{})
		ctrl.JumpToOffset(len("> 第一行"))
		tt.Frame()
		tt.Key(0, ui.KeyEnter)
		if got := ctrl.Text(); got != "> 第一行\n> " {
			t.Fatalf("after Enter: got %q, want %q", got, "> 第一行\n> ")
		}
		tt.Type("第二行")
		if got := ctrl.Text(); got != "> 第一行\n> 第二行" {
			t.Fatalf("typing on the new quote line: got %q, want %q", got, "> 第一行\n> 第二行")
		}
		blocks := ctrl.Projector().Blocks()
		if len(blocks) != 1 || blocks[0].Kind != typeset.BlockParagraph {
			t.Fatalf("expected one quote paragraph block, got %+v", blocks)
		}
		if got := blocks[0].Inline.DisplayText; got != "第一行\n第二行" {
			t.Fatalf("DisplayText = %q, want %q", got, "第一行\n第二行")
		}
		cl := ctrl.Canvas().layoutForBlock(0)
		if cl.LineCount() != 2 {
			t.Fatalf("layout line count = %d, want 2", cl.LineCount())
		}
		_, cy0, _ := cl.CaretAt(ui.TextCaretPosition{Index: 3})
		_, cy1, _ := cl.CaretAt(ui.TextCaretPosition{Index: 4})
		if cy1 <= cy0 {
			t.Fatalf("caret did not move to line 1: cy0=%.2f cy1=%.2f", cy0, cy1)
		}
		// Backspace at the start of line 1 must merge the two lines in one step.
		ctrl.JumpToOffset(len("> 第一行\n> "))
		tt.Frame()
		tt.Key(0, ui.KeyBackspace)
		if got := ctrl.Text(); got != "> 第一行第二行" {
			t.Fatalf("Backspace at line 1 start: got %q, want %q", got, "> 第一行第二行")
		}
	})

	t.Run("paragraph", func(t *testing.T) {
		ctrl, tt := mountController(t, "hello", Options{})
		_, beforeY := caretRectAt(t, ctrl, tt, len("hello"))
		tt.Key(0, ui.KeyEnter)
		if got := ctrl.Text(); got != "hello\n" {
			t.Fatalf("after Enter: got %q, want %q", got, "hello\n")
		}
		blocks := ctrl.Projector().Blocks()
		if len(blocks) != 2 || blocks[1].Kind != typeset.BlockEmptyLine || blocks[1].SrcStart != 6 || blocks[1].SrcEnd != 6 {
			t.Fatalf("Enter did not open a second, empty block: %+v", blocks)
		}
		after, ok := ctrl.Canvas().caretContentRect()
		if !ok {
			t.Fatal("no caret rect after Enter")
		}
		if after.Y <= beforeY {
			t.Fatalf("caret did not move down to the new line: before Y=%.2f after Y=%.2f", beforeY, after.Y)
		}
		tt.Type("world")
		if got := ctrl.Text(); got != "hello\nworld" {
			t.Fatalf("typing after Enter: got %q, want %q", got, "hello\nworld")
		}
		blocks = ctrl.Projector().Blocks()
		if len(blocks) != 1 || blocks[0].Inline.DisplayText != "hello\nworld" {
			t.Fatalf("expected one two-line paragraph, got %+v", blocks)
		}
		if cl := ctrl.Canvas().layoutForBlock(0); cl.LineCount() != 2 {
			t.Fatalf("layout line count = %d, want 2", cl.LineCount())
		}
	})

	t.Run("text_after_quote_exit_is_outside", func(t *testing.T) {
		ctrl, tt := mountController(t, "> xxx", Options{})
		ctrl.JumpToOffset(len("> xxx"))
		tt.Frame()
		tt.Key(0, ui.KeyEnter)
		tt.Key(0, ui.KeyEnter)
		tt.Type("outside")
		if got := ctrl.Text(); got != "> xxx\n\noutside" {
			t.Fatalf("got %q, want %q", got, "> xxx\n\noutside")
		}
		outside := strings.Index(ctrl.Text(), "outside")
		bIdx := ctrl.Projector().BlockIndexAtSrc(outside)
		if bIdx < 0 {
			t.Fatal("outside text has no block")
		}
		if got := ctrl.Projector().Blocks()[bIdx].QuoteDepth; got != 0 {
			t.Fatalf("text typed after the quote exit has QuoteDepth %d, want 0", got)
		}
	})

	t.Run("trailing_code_block_has_writable_line", func(t *testing.T) {
		const src = "```go\nx\n```\n"
		ctrl, tt := mountController(t, src, Options{})
		blocks := ctrl.Projector().Blocks()
		last := blocks[len(blocks)-1]
		if last.Kind != typeset.BlockEmptyLine || last.SrcStart != len(src) || !last.IsTextEditable {
			t.Fatalf("trailing block after a code fence = %+v, want an empty line at %d", last, len(src))
		}
		box, found := tt.Find("Inkpoint WYSIWYG Editor")
		if !found {
			t.Fatal("canvas element not found")
		}
		tt.ClickAt(ui.Point{X: box.X + 80, Y: box.Y + box.H - 20})
		if got := ctrl.Session().Selection().Head; got != len(src) {
			t.Fatalf("click below the document put the caret at %d, want %d", got, len(src))
		}
		tt.Type("y")
		if got := ctrl.Text(); got != src+"y" {
			t.Fatalf("typing after the code fence: got %q, want %q", got, src+"y")
		}
	})
}

// TestQuoteBackspaceAndDeleteMergeMarkers keeps quote markers whole: never
// ">line2" from eating one byte, and never "> line1> " from gluing markers.
func TestQuoteBackspaceAndDeleteMergeMarkers(t *testing.T) {
	t.Run("backspace_merges_blank_quote_line", func(t *testing.T) {
		const src = "> line1\n> \n> line2"
		ctrl, tt := mountController(t, src, Options{})
		ctrl.JumpToOffset(strings.Index(src, "line2"))
		tt.Frame()
		tt.Key(0, ui.KeyBackspace)
		if got := ctrl.Text(); got != "> line1\n> line2" {
			t.Fatalf("got %q, want %q", got, "> line1\n> line2")
		}
		if strings.Contains(ctrl.Text(), ">line2") {
			t.Fatalf("quote marker was nibbled: %q", ctrl.Text())
		}
	})

	t.Run("delete_takes_next_marker", func(t *testing.T) {
		const src = "> line1\n> \n> line2"
		ctrl, tt := mountController(t, src, Options{})
		ctrl.JumpToOffset(len("> line1"))
		tt.Frame()
		tt.Key(0, ui.KeyDelete)
		if got := ctrl.Text(); got != "> line1\n> line2" {
			t.Fatalf("got %q, want %q", got, "> line1\n> line2")
		}
	})

	t.Run("backspace_inside_quote_paragraph_deletes_one_rune", func(t *testing.T) {
		const src = "> line1\n> \n> line2"
		ctrl, tt := mountController(t, src, Options{})
		ctrl.JumpToOffset(len(src))
		tt.Frame()
		tt.Key(0, ui.KeyBackspace)
		if got := ctrl.Text(); got != "> line1\n> \n> line" {
			t.Fatalf("got %q, want %q", got, "> line1\n> \n> line")
		}
	})
}

// TestShiftEnterKeepsContainers covers Soft Return: it continues the current list
// item or quote instead of opening a new block.
func TestShiftEnterKeepsContainers(t *testing.T) {
	t.Run("list_item", func(t *testing.T) {
		ctrl, tt := mountController(t, "- item", Options{})
		ctrl.JumpToOffset(len("- item"))
		tt.Frame()
		tt.Key(ui.Shift, ui.KeyEnter)
		if got := ctrl.Text(); got != "- item\n  " {
			t.Fatalf("Shift+Enter in a list got %q, want %q", got, "- item\n  ")
		}
		tt.Type("cont")
		if strings.Contains(ctrl.Text(), "- cont") {
			t.Fatalf("Shift+Enter opened a new list item: %q", ctrl.Text())
		}
	})

	t.Run("quote", func(t *testing.T) {
		ctrl, tt := mountController(t, "> quote", Options{})
		ctrl.JumpToOffset(len("> quote"))
		tt.Frame()
		tt.Key(ui.Shift, ui.KeyEnter)
		if got := ctrl.Text(); got != "> quote\n> " {
			t.Fatalf("Shift+Enter in a quote got %q, want %q", got, "> quote\n> ")
		}
	})

	t.Run("empty_quote", func(t *testing.T) {
		ctrl, tt := mountController(t, "> ", Options{})
		ctrl.JumpToOffset(2)
		tt.Frame()
		tt.Key(ui.Shift, ui.KeyEnter)
		if got := ctrl.Text(); got != "> \n> " {
			t.Fatalf("Shift+Enter on an empty quote line got %q, want %q", got, "> \n> ")
		}
	})

	t.Run("code_block", func(t *testing.T) {
		ctrl, tt := mountController(t, "```go\nx\n```", Options{})
		ctrl.JumpToOffset(len("```go\nx"))
		tt.Frame()
		tt.Key(ui.Shift, ui.KeyEnter)
		if got := ctrl.Text(); got != "```go\nx\n\n```" {
			t.Fatalf("Shift+Enter in a fence got %q, want %q", got, "```go\nx\n\n```")
		}
	})

	t.Run("paragraph", func(t *testing.T) {
		ctrl, tt := mountController(t, "para", Options{})
		ctrl.JumpToOffset(4)
		tt.Frame()
		tt.Key(ui.Shift, ui.KeyEnter)
		if got := ctrl.Text(); got != "para\n" {
			t.Fatalf("Shift+Enter in a paragraph got %q, want %q", got, "para\n")
		}
	})
}

// TestEscapeClosingInlineMarker covers the reported Right-arrow dead end and the
// stray "****" that Cmd+B inserted when it was pressed before a closing marker.
func TestEscapeClosingInlineMarker(t *testing.T) {
	t.Run("right_arrow_leaves_bold", func(t *testing.T) {
		ctrl, tt := mountController(t, "", Options{})
		tt.Frame()
		tt.Key(ui.Cmd, ui.KeyB)
		tt.Type("bold")
		if got := ctrl.Text(); got != "**bold**" {
			t.Fatalf("typed %q, want %q", got, "**bold**")
		}
		if sel := ctrl.Session().Selection(); sel.Head != 6 {
			t.Fatalf("caret = %d, want 6 (before the closing **)", sel.Head)
		}
		tt.Key(0, ui.KeyRight)
		if sel := ctrl.Session().Selection(); sel.Head != 8 {
			t.Fatalf("Right did not leave the closing marker: caret = %d, want 8", sel.Head)
		}
		tt.Type(" x")
		if got := ctrl.Text(); got != "**bold** x" {
			t.Fatalf("got %q, want %q", got, "**bold** x")
		}
	})

	t.Run("right_arrow_before_trailing_text", func(t *testing.T) {
		ctrl, tt := mountController(t, "**bold** x", Options{})
		ctrl.JumpToOffset(6)
		tt.Frame()
		tt.Key(0, ui.KeyRight)
		if sel := ctrl.Session().Selection(); sel.Head != 8 {
			t.Fatalf("Right inside bold did not step past the marker: caret = %d, want 8", sel.Head)
		}
	})

	t.Run("cmd_b_before_closing_marker_moves_out", func(t *testing.T) {
		ctrl, tt := mountController(t, "**bold**", Options{})
		ctrl.JumpToOffset(6)
		tt.Frame()
		tt.Key(ui.Cmd, ui.KeyB)
		if got := ctrl.Text(); got != "**bold**" {
			t.Fatalf("Cmd+B before a closing marker changed source to %q", got)
		}
		if sel := ctrl.Session().Selection(); sel.Head != 8 {
			t.Fatalf("caret = %d, want 8 (past the closing marker)", sel.Head)
		}
	})
}

// TestMacOSEditingShortcuts covers the Cocoa word/line delete keys and the Ctrl
// navigation keys.
func TestMacOSEditingShortcuts(t *testing.T) {
	t.Run("alt_backspace_deletes_word", func(t *testing.T) {
		ctrl, tt := mountController(t, "hello world", Options{})
		ctrl.JumpToOffset(len("hello world"))
		tt.Frame()
		tt.Key(ui.Alt, ui.KeyBackspace)
		if got := ctrl.Text(); got != "hello " {
			t.Fatalf("Alt+Backspace got %q, want %q", got, "hello ")
		}
	})

	t.Run("alt_backspace_at_block_start_falls_back", func(t *testing.T) {
		ctrl, tt := mountController(t, "hello\n\nworld", Options{})
		ctrl.JumpToOffset(len("hello\n\n"))
		tt.Frame()
		tt.Key(ui.Alt, ui.KeyBackspace)
		if got := ctrl.Text(); got != "hello\nworld" {
			t.Fatalf("Alt+Backspace at block start got %q, want %q", got, "hello\nworld")
		}
	})

	t.Run("alt_delete_deletes_word", func(t *testing.T) {
		ctrl, tt := mountController(t, "hello world", Options{})
		ctrl.JumpToOffset(6)
		tt.Frame()
		tt.Key(ui.Alt, ui.KeyDelete)
		if got := ctrl.Text(); got != "hello " {
			t.Fatalf("Alt+Delete got %q, want %q", got, "hello ")
		}
	})

	t.Run("cmd_backspace_deletes_to_line_start", func(t *testing.T) {
		ctrl, tt := mountController(t, "hello world", Options{})
		ctrl.JumpToOffset(8)
		tt.Frame()
		tt.Key(ui.Cmd, ui.KeyBackspace)
		if got := ctrl.Text(); got != "rld" {
			t.Fatalf("Cmd+Backspace got %q, want %q", got, "rld")
		}
	})

	t.Run("cmd_delete_deletes_to_line_end", func(t *testing.T) {
		ctrl, tt := mountController(t, "hello world", Options{})
		ctrl.JumpToOffset(3)
		tt.Frame()
		tt.Key(ui.Cmd, ui.KeyDelete)
		if got := ctrl.Text(); got != "hel" {
			t.Fatalf("Cmd+Delete got %q, want %q", got, "hel")
		}
	})

	t.Run("ctrl_navigation_and_kill", func(t *testing.T) {
		ctrl, tt := mountController(t, "hello world", Options{})
		ctrl.JumpToOffset(8)
		tt.Frame()
		tt.Key(ui.Ctrl, ui.KeyA)
		if got := ctrl.Session().Selection().Head; got != 0 {
			t.Fatalf("Ctrl+A moved to %d, want 0", got)
		}
		tt.Key(ui.Ctrl, ui.KeyE)
		if got := ctrl.Session().Selection().Head; got != len("hello world") {
			t.Fatalf("Ctrl+E moved to %d, want %d", got, len("hello world"))
		}
		tt.Key(ui.Ctrl, ui.KeyB)
		if got := ctrl.Session().Selection().Head; got != len("hello world")-1 {
			t.Fatalf("Ctrl+B moved to %d", got)
		}
		tt.Key(ui.Ctrl, ui.KeyF)
		if got := ctrl.Session().Selection().Head; got != len("hello world") {
			t.Fatalf("Ctrl+F moved to %d", got)
		}
		ctrl.JumpToOffset(5)
		tt.Frame()
		tt.Key(ui.Ctrl, ui.KeyK)
		if got := ctrl.Text(); got != "hello" {
			t.Fatalf("Ctrl+K got %q, want %q", got, "hello")
		}
		tt.Key(ui.Ctrl, ui.KeyH)
		if got := ctrl.Text(); got != "hell" {
			t.Fatalf("Ctrl+H got %q, want %q", got, "hell")
		}
	})

	t.Run("ctrl_shift_e_extends", func(t *testing.T) {
		ctrl, tt := mountController(t, "hello world", Options{})
		ctrl.JumpToOffset(5)
		tt.Frame()
		tt.Key(ui.Ctrl|ui.Shift, ui.KeyE)
		sel := ctrl.Session().Selection()
		if sel.Min() != 5 || sel.Max() != len("hello world") {
			t.Fatalf("Ctrl+Shift+E selection = [%d,%d), want [5,%d)", sel.Min(), sel.Max(), len("hello world"))
		}
	})
}

// TestUnfocusedCanvasDrawsNoCaret checks the caret is invisible while the editor
// does not hold the keyboard focus.
func TestUnfocusedCanvasDrawsNoCaret(t *testing.T) {
	ctrl := NewController([]byte("hello"), Options{})
	tt := ui.NewTester(func() {
		ui.Column().
			Style(style.Of(style.Grow(1), style.Width(style.Fill), style.Height(style.Fill))).
			Children(func() {
				ui.Box().Label("focus sink").Focusable()
				ctrl.View()
			})
	}, 800, 600)
	t.Cleanup(tt.Close)
	if err := tt.Focus("focus sink"); err != nil {
		t.Fatalf("focus sink: %v", err)
	}
	tt.Frame()
	ctrl.Session().SetSelection(doc.Selection{Anchor: 2, Head: 2})
	ctrl.Canvas().notifyUIOnly()
	tt.Frame()
	if ctrl.Canvas().el.Focused() {
		t.Fatal("canvas kept the focus; the test cannot check the blurred state")
	}
	box, found := tt.Find("Inkpoint WYSIWYG Editor")
	if !found {
		t.Fatal("canvas element not found")
	}
	r, ok := ctrl.Canvas().caretContentRect()
	if !ok {
		t.Fatal("no caret rect")
	}
	er := ctrl.Canvas().viewport.ContentRectToElement(r)
	px := int(box.X + float32(er.X) + 1)
	py := int(box.Y + float32(er.Y) + float32(er.H)/2)
	blurred := tt.Image()
	blurredPx := blurred.RGBAAt(px, py)
	if d := int(blurredPx.B) - int(blurredPx.R); d > 40 || d < -40 {
		t.Errorf("blurred canvas painted an accent-coloured caret at (%d,%d): %v", px, py, blurredPx)
	}

	ctrl.Focus()
	ctrl.Canvas().notifyUIOnly()
	tt.Frame()
	if !ctrl.Canvas().el.Focused() {
		t.Fatal("canvas did not take the focus back")
	}
	focusedPx := tt.Image().RGBAAt(px, py)
	if focusedPx == blurredPx {
		t.Errorf("focused canvas painted no caret at (%d,%d): pixel=%v", px, py, focusedPx)
	}
	if d := int(focusedPx.B) - int(focusedPx.R); d < 40 {
		t.Errorf("pixel at (%d,%d) is not the caret colour: %v", px, py, focusedPx)
	}
}

// TestTrailingEmptyLineTextInputContract keeps the display UTF-16 contract and
// the TextInputClient range in agreement once a document ends with a line
// terminator and carries the empty last line.
func TestTrailingEmptyLineTextInputContract(t *testing.T) {
	for _, src := range []string{"hello\n", "hello\n\n", "> xxx\n\n", "```go\nx\n```\n", "hello"} {
		t.Run(strings.ReplaceAll(src, "\n", "_"), func(t *testing.T) {
			ctrl, _ := mountController(t, src, Options{})
			client := ctrl.Canvas()
			total := client.utf16Idx.TotalUTF16()
			text, rng := client.TextForRange(ui.TextInputRange{Start: 0, End: total})
			if rng != (ui.TextInputRange{Start: 0, End: total}) {
				t.Fatalf("TextForRange clamped [0,%d) to %+v", total, rng)
			}
			if got := ui.UTF16Len(text); got != total {
				t.Fatalf("TotalUTF16 = %d but TextForRange returned %d UTF-16 units (%q)", total, got, text)
			}
			if got := client.srcToDispUTF16(len(src)); got != total {
				t.Fatalf("srcToDispUTF16(len(src)) = %d, want %d", got, total)
			}
		})
	}
}
