package gate0

import (
	"math"
	"strings"
	"testing"

	"github.com/egoist/mygo/plugins/glass"
	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func TestSpike3TextInputClientDisplayUTF16Contract(t *testing.T) {
	t.Run("normal_line_and_bold_boundary", func(t *testing.T) {
		doc := NewIMEDocCanvas("你好 **世界**！")
		// Caret inside closing **: right after "世界" (before "**！")
		afterWorldSrc := strings.Index(doc.Source, "**！")
		doc.MoveCaretToSrc(afterWorldSrc)

		sel := doc.Selection()
		if sel.Range.Start != 5 || sel.Range.End != 5 {
			t.Fatalf("Display UTF-16 caret at **世界| = %+v, want {5 5}", sel.Range)
		}
		prev, gotRange := doc.TextForRange(ui.TextInputRange{Start: 4, End: 5})
		if prev != "界" || gotRange != (ui.TextInputRange{Start: 4, End: 5}) {
			t.Fatalf("TextForRange(4..5) = (%q, %+v), want (\"界\", {4 5})", prev, gotRange)
		}

		// Repeated SetMarkedText at bold boundary must NOT swallow preedit or dirty source.
		doc.SetMarkedText(nil, "ni", ui.TextInputRange{Start: 2, End: 2})
		doc.SetMarkedText(nil, "nih", ui.TextInputRange{Start: 3, End: 3})
		doc.SetMarkedText(nil, "测试", ui.TextInputRange{Start: 2, End: 2})
		if doc.Dirty || len(doc.History) != 0 || doc.Source != "你好 **世界**！" {
			t.Fatalf("SetMarkedText polluted buffer: dirty=%v hist=%d src=%q", doc.Dirty, len(doc.History), doc.Source)
		}
		mr, ok := doc.MarkedRange()
		if !ok || mr != (ui.TextInputRange{Start: 5, End: 7}) {
			t.Fatalf("MarkedRange = (%+v, %v), want ({5 7}, true)", mr, ok)
		}
		// Verify preedit shows after 界 without exposing "**".
		around, _ := doc.TextForRange(ui.TextInputRange{Start: 3, End: 8})
		if around != "世界测试！" {
			t.Fatalf("Display text around bold+preedit = %q, want \"世界测试！\"", around)
		}

		// UnmarkText (blur commit) commits as single OriginIMECommit step.
		doc.UnmarkText()
		if !doc.Dirty || len(doc.History) != 1 || doc.History[0].Origin != OriginIMECommit {
			t.Fatalf("UnmarkText commit mismatch: dirty=%v hist=%+v", doc.Dirty, doc.History)
		}
		if doc.Source != "你好 **世界测试**！" {
			t.Fatalf("after UnmarkText source = %q, want \"你好 **世界测试**！\"", doc.Source)
		}
		if !doc.Undo() || doc.Source != "你好 **世界**！" || doc.Dirty {
			t.Fatalf("Undo after OriginIMECommit failed: src=%q dirty=%v", doc.Source, doc.Dirty)
		}
	})

	t.Run("empty_quote_line_continuous_ime", func(t *testing.T) {
		doc := NewIMEDocCanvas("> ")
		doc.MoveCaretToSrc(2)
		if sel := doc.Selection(); sel.Range != (ui.TextInputRange{Start: 0, End: 0}) {
			t.Fatalf("empty quote caret = %+v, want {0 0}", sel.Range)
		}
		doc.SetMarkedText(nil, "p", ui.TextInputRange{Start: 1, End: 1})
		doc.SetMarkedText(nil, "pi", ui.TextInputRange{Start: 2, End: 2})
		doc.SetMarkedText(nil, "pin", ui.TextInputRange{Start: 3, End: 3})
		if doc.Source != "> " || doc.Dirty {
			t.Fatalf("preedit on empty quote dirtied buffer: %q", doc.Source)
		}
		if mr, ok := doc.MarkedRange(); !ok || mr != (ui.TextInputRange{Start: 0, End: 3}) {
			t.Fatalf("empty quote MarkedRange = (%+v, %v)", mr, ok)
		}
		doc.ReplaceText(nil, "拼")
		if doc.Source != "> 拼" || len(doc.History) != 1 || doc.History[0].Origin != OriginIMECommit {
			t.Fatalf("ReplaceText on empty quote = %q hist=%+v", doc.Source, doc.History)
		}
	})

	t.Run("emoji_surrogate_pair_and_scroll_coords", func(t *testing.T) {
		doc := NewIMEDocCanvas("hi🎉end\nline2\nline3")
		afterEmoji := strings.Index(doc.Source, "end")
		doc.MoveCaretToSrc(afterEmoji)
		// "hi" (2) + "🎉" (2 UTF-16 units) = 4
		if sel := doc.Selection(); sel.Range != (ui.TextInputRange{Start: 4, End: 4}) {
			t.Fatalf("caret after emoji = %+v, want {4 4}", sel.Range)
		}
		emo, _ := doc.TextForRange(ui.TextInputRange{Start: 2, End: 4})
		if emo != "🎉" {
			t.Fatalf("TextForRange(2..4) = %q, want \"🎉\"", emo)
		}

		// BoundsForRange & IndexForPoint consistency before and after scroll.
		r0, _, ok0 := doc.BoundsForRange(ui.TextInputRange{Start: 4, End: 4})
		if !ok0 {
			t.Fatal("BoundsForRange before scroll returned false")
		}
		doc.ScrollY = 24
		r1, _, ok1 := doc.BoundsForRange(ui.TextInputRange{Start: 4, End: 4})
		if !ok1 {
			t.Fatal("BoundsForRange after scroll returned false")
		}
		if math.Abs(float64((r0.Y-r1.Y)-24)) > 0.01 {
			t.Fatalf("scroll delta mismatch: before=%v after=%v", r0.Y, r1.Y)
		}
		idx, okIdx := doc.IndexForPoint(ui.Point{X: r1.X, Y: r1.Y + r1.H/2})
		if !okIdx || idx != 4 {
			t.Fatalf("IndexForPoint roundtrip after scroll = (%d, %v), want (4, true)", idx, okIdx)
		}
	})
}

func TestSpike3TesterNativeGlassSidebarAndIME(t *testing.T) {
	doc := NewIMEDocCanvas("你好 **世界**🎉\n> ")
	afterWorld := strings.Index(doc.Source, "**🎉")
	doc.MoveCaretToSrc(afterWorld)
	useGlass := ui.NewSignal(true)

	tt := ui.NewTester(func() {
		ui.Row().Style(style.Of(style.Width(style.Fill), style.Height(style.Fill))).Children(func() {
			ui.Column().Style(style.Of(style.Width(180), style.Height(style.Fill), style.Padding(12), style.Gap(8))).
				MaterialFunc(func() ui.Material {
					if useGlass.Get() {
						return glass.Glass{Native: true}
					}
					return nil
				}).
				Children(func() {
					ui.Text("Sidebar")
					ui.Button("Toggle Glass").OnClick(func() { useGlass.Set(!useGlass.Get()) })
				})
			doc.El = ui.Box().
				Style(style.Of(style.Grow(1), style.Height(style.Fill))).
				Label("IME Canvas").
				Role(ui.RoleTextField).
				TextInputClient(doc).
				Draw(doc.Draw)
			doc.El.Focus()
		})
	}, 720, 420)
	defer tt.Close()

	tt.SetNativeGlass(true)
	tt.Frame()
	if !tt.Focused("IME Canvas") {
		t.Fatal("IME Canvas did not receive focus")
	}

	// Compose & commit via ui.Tester (drives clientEditor -> TextInputClient).
	tt.Compose("拼音", 2)
	if _, marked := doc.MarkedRange(); !marked || doc.Dirty || doc.Source != "你好 **世界**🎉\n> " {
		t.Fatalf("Tester.Compose failed: marked=%v dirty=%v src=%q", marked, doc.Dirty, doc.Source)
	}
	tt.Type("中文")
	if _, marked := doc.MarkedRange(); marked || doc.Source != "你好 **世界中文**🎉\n> " {
		t.Fatalf("Tester.Type commit failed: marked=%v src=%q", marked, doc.Source)
	}

	// Toggle glass off and verify frame renders cleanly without panic or untracked reads.
	if err := tt.Click("Toggle Glass"); err != nil {
		t.Fatalf("Click Toggle Glass: %v", err)
	}
	if useGlass.Peek() {
		t.Fatal("Toggle Glass did not switch signal to false")
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("untracked signal reads: %v", u)
	}
}
