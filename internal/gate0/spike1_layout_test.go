package gate0

import (
	"testing"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func TestSpike1CachedLayoutZeroRedundantShapingOnThemeToggleAndRepaint(t *testing.T) {
	cache := NewLayoutCache(512)
	dark := ui.NewSignal(false)

	spansLight := []ui.Span{
		{Text: "你好 ", Style: style.TextColor(style.RGB(24, 24, 27))},
		{Text: "世界", Style: style.Of(style.FontWeight(style.Bold), style.TextColor(style.RGB(15, 23, 42)))},
		{Text: "🎉！", Style: style.TextColor(style.RGB(24, 24, 27))},
	}
	spansDark := []ui.Span{
		{Text: "你好 ", Style: style.TextColor(style.RGB(244, 244, 245))},
		{Text: "世界", Style: style.Of(style.FontWeight(style.Bold), style.TextColor(style.RGB(248, 250, 252)))},
		{Text: "🎉！", Style: style.TextColor(style.RGB(244, 244, 245))},
	}

	key := LayoutKey{
		Kind:       BlockParagraph,
		ContentRev: 0xdeadbeef,
		WidthPx:    640,
		FontSizeQ:  16 * 4,
	}

	var box ui.Element
	var lastLayout *CachedLayout

	tt := ui.NewTester(func() {
		ctx := ui.Current()
		box = ui.Box().Style(style.Of(style.Width(640), style.Height(120), style.Background(style.Palette.Background))).Draw(func(p *ui.Painter, r ui.Rect) {
			isDark := dark.Peek()
			curSpans := spansLight
			fallback := style.RGB(24, 24, 27)
			if isDark {
				curSpans = spansDark
				fallback = style.RGB(244, 244, 245)
			}
			cl := cache.GetOrShape(key, func() *CachedLayout {
				return ShapeRichCached(curSpans, style.FontSize(16), ui.TextShape{Width: r.W})
			})
			lastLayout = cl
			cl.Paint(p, curSpans, r.X, r.Y, fallback)
		})
		ui.Effect(func() {
			if dark.Get() {
				ctx.SetTheme(ui.DarkTheme())
			} else {
				ctx.SetTheme(ui.LightTheme())
			}
			box.Repaint()
		})
	}, 800, 300)
	defer tt.Close()

	// Initial light frame -> 1 shape.
	if cache.Shapes != 1 || cache.Hits != 0 {
		t.Fatalf("after initial frame: got Shapes=%d Hits=%d, want 1/0", cache.Shapes, cache.Hits)
	}

	// Switch to dark mode -> repaint only, 0 extra shaping.
	dark.Set(true)
	tt.Frame()
	if cache.Shapes != 1 || cache.Hits != 1 {
		t.Fatalf("after dark toggle: got Shapes=%d Hits=%d, want 1/1", cache.Shapes, cache.Hits)
	}

	// Switch back to light mode and repaint twice -> still 0 extra shaping.
	dark.Set(false)
	tt.Frame()
	box.Repaint()
	tt.Frame()
	if cache.Shapes != 1 || cache.Hits != 3 {
		t.Fatalf("after repeated repaints: got Shapes=%d Hits=%d, want 1/3", cache.Shapes, cache.Hits)
	}

	if lastLayout == nil {
		t.Fatal("lastLayout is nil")
	}
	if lastLayout.DispRunes != 7 {
		t.Errorf("DispRunes = %d, want 7 (你好 世界🎉！)", lastLayout.DispRunes)
	}
	if lastLayout.DispUTF16Len != 8 {
		t.Errorf("DispUTF16Len = %d, want 8 (emoji 🎉 takes 2 UTF-16 code units)", lastLayout.DispUTF16Len)
	}
	if lastLayout.Width <= 0 || lastLayout.Height <= 0 {
		t.Errorf("invalid layout dimensions: %vx%v", lastLayout.Width, lastLayout.Height)
	}

	pos := ui.TextCaretPosition{Index: 3, Affinity: ui.TextDownstream}
	cx, cy, ch := lastLayout.CaretAt(pos)
	if ch <= 0 {
		t.Errorf("CaretAt returned non-positive height %v", ch)
	}
	hit := lastLayout.PositionAt(cx, cy+ch/2)
	if hit.Index != 3 {
		t.Errorf("PositionAt(%v, %v) = %d, want 3", cx, cy+ch/2, hit.Index)
	}
	moved := lastLayout.MoveCaret(pos, 1)
	if moved.Index != 4 {
		t.Errorf("MoveCaret(+1) from 3 = %d, want 4", moved.Index)
	}
	ranges := lastLayout.SelectionRanges(ui.TextCaretPosition{Index: 3}, ui.TextCaretPosition{Index: 5})
	if len(ranges) == 0 || ranges[0].Start != 3 || ranges[0].End != 5 {
		t.Errorf("SelectionRanges(3, 5) = %+v, want [{3 5}]", ranges)
	}
	rects := lastLayout.Selection(3, 5)
	if len(rects) == 0 || rects[0].W <= 0 || rects[0].H <= 0 {
		t.Errorf("Selection(3, 5) = %+v, want non-empty rect", rects)
	}

	stats := tt.Stats()
	t.Logf("Spike 1 Tester.Stats: Frames=%d Painted=%d Shaped(ui.Text)=%d Bindings=%d | CacheShapes=%d CacheHits=%d",
		stats.Frames, stats.Painted, stats.Shaped, stats.Bindings, cache.Shapes, cache.Hits)
}

func TestSpike1LayoutCacheLRUEviction(t *testing.T) {
	cache := NewLayoutCache(2)
	build := func() *CachedLayout {
		return ShapeRichCached([]ui.Span{{Text: "hello"}}, style.FontSize(14), ui.TextShape{Width: 200})
	}
	k1 := LayoutKey{Kind: BlockParagraph, ContentRev: 1, WidthPx: 200, FontSizeQ: 56}
	k2 := LayoutKey{Kind: BlockParagraph, ContentRev: 2, WidthPx: 200, FontSizeQ: 56}
	k3 := LayoutKey{Kind: BlockParagraph, ContentRev: 3, WidthPx: 200, FontSizeQ: 56}

	cache.GetOrShape(k1, build)
	cache.GetOrShape(k2, build)
	cache.GetOrShape(k1, build) // promote k1 so k2 is LRU
	cache.GetOrShape(k3, build) // evicts k2

	if cache.Len() != 2 || cache.Evictions != 1 || cache.Shapes != 3 || cache.Hits != 1 {
		t.Fatalf("unexpected cache state: len=%d evict=%d shapes=%d hits=%d",
			cache.Len(), cache.Evictions, cache.Shapes, cache.Hits)
	}
	cache.GetOrShape(k1, build) // k1 must still be cached
	if cache.Hits != 2 || cache.Shapes != 3 {
		t.Fatalf("k1 should have stayed cached: hits=%d shapes=%d", cache.Hits, cache.Shapes)
	}
}
