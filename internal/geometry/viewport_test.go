package geometry

import (
	"math"
	"math/rand/v2"
	"testing"
)

func naiveVisibleRange(vals []float64, scrollY, viewportH, overscan float64) (int, int) {
	n := len(vals)
	if n == 0 {
		return 0, 0
	}
	if overscan < 0 {
		overscan = 0
	}
	if viewportH < 0 {
		viewportH = 0
	}
	if scrollY < 0 {
		scrollY = 0 // matches VisibleRange: a negative scroll shows the top
	}
	top := scrollY - overscan
	bottom := scrollY + viewportH + overscan
	cum := make([]float64, n+1)
	for i, v := range vals {
		cum[i+1] = cum[i] + v
	}
	first, last := -1, -1
	for i := 0; i < n; i++ {
		// closed-extent intersection, so zero-height blocks on the boundary count
		if cum[i] <= bottom && cum[i+1] >= top {
			if first < 0 {
				first = i
			}
			last = i + 1
		}
	}
	if first < 0 {
		return n, n
	}
	return first, last
}

func TestViewportCoordinateRoundTrips(t *testing.T) {
	rng := rand.New(rand.NewPCG(0xa1b2c3d4e5f60718, 0x0102030405060708))
	// Multiples of 0.25 keep every sum bit-exact, so round trips must be exact.
	q := func() float64 { return float64(rng.IntN(801)-400) / 4 }

	for i := 0; i < 500; i++ {
		v := Viewport{
			OriginX: q(), OriginY: q(),
			Width:       float64(rng.IntN(1600) + 1),
			Height:      float64(rng.IntN(1200) + 1),
			PaddingLeft: q(), PaddingTop: q(), PaddingRight: q(), PaddingBottom: q(),
			ScrollX: q(), ScrollY: q(),
		}
		p := Point{X: q(), Y: q()}

		elem := v.ContentToElement(p)
		wantElem := Point{X: p.X + v.PaddingLeft - v.ScrollX, Y: p.Y + v.PaddingTop - v.ScrollY}
		if elem != wantElem {
			t.Fatalf("ContentToElement(%v)=%v, want %v (viewport %+v)", p, elem, wantElem, v)
		}
		if back := v.ElementToContent(elem); back != p {
			t.Fatalf("content -> element -> content drifted: %v -> %v -> %v", p, elem, back)
		}

		win := v.ContentToWindow(p)
		if want := (Point{X: v.OriginX + elem.X, Y: v.OriginY + elem.Y}); win != want {
			t.Fatalf("ContentToWindow(%v)=%v, want %v", p, win, want)
		}
		if back := v.WindowToContent(win); back != p {
			t.Fatalf("content -> window -> content drifted: %v -> %v -> %v", p, win, back)
		}
		if cross := v.WindowToContent(v.ContentToWindow(p)); cross != p {
			t.Fatalf("cross-space round trip drifted: %v -> %v", p, cross)
		}

		w, h := q(), q()
		r := Rect{X: p.X, Y: p.Y, W: w, H: h}
		er := v.ContentRectToElement(r)
		if er != (Rect{X: elem.X, Y: elem.Y, W: w, H: h}) {
			t.Fatalf("ContentRectToElement(%v)=%v", r, er)
		}
		if back := v.ElementRectToContent(er); back != r {
			t.Fatalf("content -> element -> content rect drifted: %v -> %v -> %v", r, er, back)
		}
		wr := v.ContentRectToWindow(r)
		if wr != (Rect{X: win.X, Y: win.Y, W: w, H: h}) {
			t.Fatalf("ContentRectToWindow(%v)=%v", r, wr)
		}
		if back := v.WindowRectToContent(wr); back != r {
			t.Fatalf("content -> window -> content rect drifted: %v -> %v -> %v", r, wr, back)
		}
	}
}

func TestViewportInnerSize(t *testing.T) {
	v := Viewport{Width: 800, Height: 600, PaddingLeft: 24, PaddingRight: 16, PaddingTop: 12, PaddingBottom: 100}
	if got, want := v.InnerWidth(), 760.0; got != want {
		t.Fatalf("InnerWidth()=%v, want %v", got, want)
	}
	if got, want := v.InnerHeight(), 488.0; got != want {
		t.Fatalf("InnerHeight()=%v, want %v", got, want)
	}
	collapsed := Viewport{Width: 10, Height: 10, PaddingLeft: 24, PaddingRight: 24, PaddingTop: 24, PaddingBottom: 24}
	if got := collapsed.InnerWidth(); got != 0 {
		t.Fatalf("InnerWidth()=%v, want 0 (clamped)", got)
	}
	if got := collapsed.InnerHeight(); got != 0 {
		t.Fatalf("InnerHeight()=%v, want 0 (clamped)", got)
	}
	if got := (Viewport{Width: math.NaN(), Height: math.Inf(1)}).InnerWidth(); got != 0 {
		t.Fatalf("InnerWidth()=%v, want 0 for NaN width", got)
	}
}

func TestViewportScrollLimits(t *testing.T) {
	v := Viewport{Height: 600, PaddingTop: 10, PaddingBottom: 10}
	if got, want := v.MaxScrollY(2000), 1420.0; got != want {
		t.Fatalf("MaxScrollY(2000)=%v, want %v", got, want)
	}
	if got := v.MaxScrollY(100); got != 0 {
		t.Fatalf("MaxScrollY(100)=%v, want 0 (content fits)", got)
	}
	if got := v.MaxScrollY(math.NaN()); got != 0 {
		t.Fatalf("MaxScrollY(NaN)=%v, want 0", got)
	}

	cases := []struct {
		scroll, want float64
	}{
		{-500, 0},
		{math.NaN(), 0},
		{0, 0},
		{700, 700},
		{1420, 1420},
		{99999, 1420},
	}
	for _, c := range cases {
		if got := v.ClampScrollY(c.scroll, 2000); got != c.want {
			t.Fatalf("ClampScrollY(%v, 2000)=%v, want %v", c.scroll, got, c.want)
		}
	}
	// A content height that fits entirely pins the scroll to 0.
	if got := v.ClampScrollY(300, 50); got != 0 {
		t.Fatalf("ClampScrollY(300, 50)=%v, want 0", got)
	}
}

func TestViewportScrollToReveal(t *testing.T) {
	v := Viewport{Height: 100, PaddingTop: 10, PaddingBottom: 10}
	const contentHeight = 1000 // MaxScrollY == 920

	cases := []struct {
		name   string
		vp     Viewport
		target Rect
		margin float64
		want   float64
		why    string
	}{
		{
			name: "already visible", vp: v, target: Rect{Y: 50, H: 20}, margin: 0, want: 0,
			why: "targetTop=60, targetBottom=80 inside [0,100]",
		},
		{
			name: "below the fold", vp: v, target: Rect{Y: 500, H: 20}, margin: 0, want: 430,
			why: "500+20+10-100",
		},
		{
			name: "above the fold", vp: Viewport{Height: 100, PaddingTop: 10, PaddingBottom: 10, ScrollY: 200},
			target: Rect{Y: 100, H: 20}, margin: 0, want: 110,
			why: "targetTop=-90 < 0 -> 100+10-0",
		},
		{
			name: "visible with margin", vp: Viewport{Height: 100, PaddingTop: 10, PaddingBottom: 10, ScrollY: 20},
			target: Rect{Y: 50, H: 20}, margin: 10, want: 20,
			why: "targetTop=40, targetBottom=60 inside [10,90]",
		},
		{
			name: "too close to the top edge with margin", vp: Viewport{Height: 100, PaddingTop: 10, PaddingBottom: 10, ScrollY: 20},
			target: Rect{Y: 15, H: 20}, margin: 10, want: 15,
			why: "targetTop=5 < safeTop=10 -> 15+10-10",
		},
		{
			name: "too close to the bottom edge with margin", vp: Viewport{Height: 100, PaddingTop: 10, PaddingBottom: 10, ScrollY: 20},
			target: Rect{Y: 85, H: 20}, margin: 10, want: 25,
			why: "targetBottom=95 > safeBottom=90 -> 85+20+10-90",
		},
		{
			name: "taller than the viewport aligns top", vp: v, target: Rect{Y: 300, H: 200}, margin: 0, want: 310,
			why: "target.H 200 > safe band 100 -> 300+10-0",
		},
		{
			name: "clamped to the end of the document", vp: v, target: Rect{Y: 1000, H: 500}, margin: 0, want: 920,
			why: "raw target 1410 clamps to MaxScrollY",
		},
		{
			name: "margin clamped to half the height", vp: v, target: Rect{Y: 50, H: 20}, margin: 400, want: 10,
			why: "margin -> 50, safe band collapses to [50,50], target.H 20 > 0 -> 50+10-50",
		},
		{
			name: "negative margin treated as zero", vp: v, target: Rect{Y: 500, H: 20}, margin: -30, want: 430,
			why: "same as margin 0",
		},
	}
	for _, c := range cases {
		if got := c.vp.ScrollToReveal(c.target, contentHeight, c.margin); got != c.want {
			t.Fatalf("%s: ScrollToReveal(%v, %v, %v)=%v, want %v (%s)", c.name, c.target, contentHeight, c.margin, got, c.want, c.why)
		}
	}

	// Bottom reveal with a margin: the target's bottom stops margin DIPs above the edge.
	vp := Viewport{Height: 100, PaddingTop: 10, PaddingBottom: 10}
	target := Rect{Y: 75, H: 20} // targetBottom = 105 > 90
	got := vp.ScrollToReveal(target, contentHeight, 10)
	if want := 15.0; got != want {
		t.Fatalf("bottom reveal got %v, want %v", got, want)
	}
	after := vp
	after.ScrollY = got
	if top := after.ContentToElement(Point{X: 0, Y: target.Y}).Y; top != target.Y+10-got {
		t.Fatalf("element top after reveal = %v", top)
	}
	if bottom := target.Y + target.H + 10 - got; bottom != 100-10 {
		t.Fatalf("target bottom after reveal = %v, want %v", bottom, 90.0)
	}

	// A revealed target must be fully inside after applying the result, unless the
	// clamp to MaxScrollY cut it short.
	const tallContent = 1200 // keeps every probe target inside the document
	for _, ty := range []float64{0, 5, 40, 95, 400, 900, 999} {
		for _, h := range []float64{1, 18, 200} {
			next := vp.ScrollToReveal(Rect{Y: ty, H: h}, tallContent, 0)
			if next < 0 || next > vp.MaxScrollY(tallContent) {
				t.Fatalf("reveal(%v,%v)=%v outside [0,%v]", ty, h, next, vp.MaxScrollY(tallContent))
			}
			revealed := vp
			revealed.ScrollY = next
			top := revealed.ContentToElement(Point{Y: ty}).Y
			bottom := top + h
			if h <= vp.Height && (top < 0 || bottom > vp.Height) {
				t.Fatalf("reveal(%v,%v)=%v leaves [%v,%v] outside [0,%v]", ty, h, next, top, bottom, vp.Height)
			}
		}
	}
}

func TestViewportAutoScrollDelta(t *testing.T) {
	v := Viewport{Height: 100}
	const zone, step = 20.0, 10.0

	cases := []struct {
		y    float64
		want float64
		why  string
	}{
		{50, 0, "middle band"},
		{20, 0, "top zone boundary"},
		{80, 0, "bottom zone boundary"},
		{19, -0.025, "(1/20)^2 * 10"},
		{0, -step, "exactly the top edge"},
		{-50, -step, "beyond the top edge saturates"},
		{81, 0.025, "just inside the bottom zone"},
		{100, step, "exactly the bottom edge"},
		{500, step, "beyond the bottom edge saturates"},
	}
	for _, c := range cases {
		if got := v.AutoScrollDelta(c.y, zone, step); got != c.want {
			t.Fatalf("AutoScrollDelta(%v)=%v, want %v (%s)", c.y, got, c.want, c.why)
		}
	}

	// Symmetric around the vertical centre and monotone towards each edge.
	for d := 0.0; d <= 50; d += 0.5 {
		up := v.AutoScrollDelta(50-d, zone, step)
		down := v.AutoScrollDelta(50+d, zone, step)
		if up != -down {
			t.Fatalf("not symmetric at d=%v: up=%v down=%v", d, up, down)
		}
		if up > 0 || down < 0 {
			t.Fatalf("wrong sign at d=%v: up=%v down=%v", d, up, down)
		}
		if math.Abs(up) > step || math.Abs(down) > step {
			t.Fatalf("step exceeds maxStep at d=%v: up=%v down=%v", d, up, down)
		}
	}
	prev := 0.0
	for y := 50.0; y >= -30; y -= 1 {
		got := v.AutoScrollDelta(y, zone, step)
		if got > prev {
			t.Fatalf("not monotone towards the top at y=%v: %v > %v", y, got, prev)
		}
		prev = got
	}

	// Degenerate parameters.
	if got := v.AutoScrollDelta(0, 0, step); got != 0 {
		t.Fatalf("edgeZone 0 -> %v, want 0", got)
	}
	if got := v.AutoScrollDelta(0, -5, step); got != 0 {
		t.Fatalf("negative edgeZone -> %v, want 0", got)
	}
	if got := v.AutoScrollDelta(0, zone, 0); got != 0 {
		t.Fatalf("maxStep 0 -> %v, want 0", got)
	}
	if got := (Viewport{Height: 0}).AutoScrollDelta(0, zone, step); got != 0 {
		t.Fatalf("zero height -> %v, want 0", got)
	}

	// edgeZone larger than half the height collapses to Height/2, never overlapping.
	got := v.AutoScrollDelta(10, 500, step)
	want := -step * (40.0 / 50.0) * (40.0 / 50.0)
	if got != want {
		t.Fatalf("clamped edgeZone: got %v, want %v", got, want)
	}
	if got := v.AutoScrollDelta(50, 500, step); got != 0 {
		t.Fatalf("clamped edgeZone centre -> %v, want 0", got)
	}
}

func TestVisibleRangeBoundaries(t *testing.T) {
	heights := []float64{10, 10, 0, 10, 10}
	f := NewFloatFenwick(heights)

	cases := []struct {
		scrollY, viewportH, overscan float64
		first, last                  int
		why                          string
	}{
		{0, 0, 0, 0, 1, "a zero-height viewport still shows the block at its top"},
		{0, 20, 0, 0, 4, "closed extents: block 2 (zero height) and block 3 both touch 20"},
		{0, 10, 0, 0, 2, "boundary at the seam counts the next block's top"},
		{5, 10, 0, 0, 2, "straddling the seam"},
		{20, 10, 0, 1, 5, "starts on the seam and ends at the document end"},
		{20, 0, 0, 1, 4, "zero-height band on the seam"},
		{30, 10, 0, 3, 5, "last two blocks"},
		{10, 4, 0, 0, 2, "band inside block 1 only"},
		{0, 1000, 0, 0, 5, "viewport taller than the document"},
		{0, 1, 0, 0, 1, "one DIP"},
		{-50, 10, 0, 0, 2, "negative scroll degrades to the top of the document"},
		{0, 10, 5, 0, 2, "overscan above"},
		{20, 10, 100, 0, 5, "huge overscan covers everything"},
		{0, 10, math.Inf(1), 0, 5, "infinite overscan covers everything"},
		{1000, 10, 0, 5, 5, "past the bottom: empty range anchored at the end"},
	}
	for _, c := range cases {
		first, last := VisibleRange(f, c.scrollY, c.viewportH, c.overscan)
		if first != c.first || last != c.last {
			t.Fatalf("VisibleRange(scroll=%v, h=%v, over=%v)=(%d,%d), want (%d,%d) [%s]",
				c.scrollY, c.viewportH, c.overscan, first, last, c.first, c.last, c.why)
		}
	}

	// Degenerate band inputs must not panic or produce a malformed range.
	for _, h := range []float64{-10, math.NaN()} {
		first, last := VisibleRange(f, 0, h, 0)
		if first != 0 || last != 1 {
			t.Fatalf("VisibleRange(viewportH=%v)=(%d,%d), want (0,1)", h, first, last)
		}
	}
	if first, last := VisibleRange(f, math.NaN(), 10, 0); first != 0 || last != 2 {
		t.Fatalf("VisibleRange(scrollY=NaN)=(%d,%d), want (0,2)", first, last)
	}
	if first, last := VisibleRange(f, 0, 10, -100); first != 0 || last != 2 {
		t.Fatalf("VisibleRange(overscan=-100)=(%d,%d), want (0,2)", first, last)
	}

	if first, last := VisibleRange(nil, 0, 100, 0); first != 0 || last != 0 {
		t.Fatalf("VisibleRange(nil)=(%d,%d), want (0,0)", first, last)
	}
	if first, last := VisibleRange(NewFloatFenwick(nil), 0, 100, 0); first != 0 || last != 0 {
		t.Fatalf("VisibleRange(empty)=(%d,%d), want (0,0)", first, last)
	}
}

func TestVisibleRangeAgainstLinearScan(t *testing.T) {
	rng := rand.New(rand.NewPCG(0xdeadbeefcafebabe, 0x0011223344556677))
	for iter := 0; iter < 400; iter++ {
		n := rng.IntN(40)
		vals := make([]float64, n)
		for i := range vals {
			if rng.IntN(5) == 0 {
				vals[i] = 0 // a fifth of the blocks are zero height
			} else {
				vals[i] = float64(rng.IntN(60)) / 2
			}
		}
		f := NewFloatFenwick(vals)
		total := f.Total()
		for probe := 0; probe < 20; probe++ {
			scrollY := float64(rng.IntN(int(total)*4+40)-80) / 2
			viewportH := float64(rng.IntN(120)) / 2
			var overscan float64
			switch rng.IntN(6) {
			case 0:
				overscan = 0
			case 1:
				overscan = -5
			case 2:
				overscan = 10000
			default:
				overscan = float64(rng.IntN(60)) / 2
			}
			gotFirst, gotLast := VisibleRange(f, scrollY, viewportH, overscan)
			wantFirst, wantLast := naiveVisibleRange(vals, scrollY, viewportH, overscan)
			if gotFirst != wantFirst || gotLast != wantLast {
				t.Fatalf("VisibleRange(vals=%v, scroll=%v, h=%v, over=%v)=(%d,%d), want (%d,%d)",
					vals, scrollY, viewportH, overscan, gotFirst, gotLast, wantFirst, wantLast)
			}
			if gotFirst < 0 || gotLast > n || gotFirst > gotLast {
				t.Fatalf("VisibleRange returned a malformed range [%d,%d) for n=%d", gotFirst, gotLast, n)
			}
		}
	}
}
