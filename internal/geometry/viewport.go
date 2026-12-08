package geometry

import "math"

// Point is a position in DIPs.
type Point struct {
	X, Y float64
}

// Rect is an axis-aligned rectangle in DIPs; (X, Y) is its top-left corner.
type Rect struct {
	X, Y, W, H float64
}

// Viewport is the single source of truth for the three coordinate spaces the
// editor needs (architecture invariant #4):
//
//   - content: relative to the document's top-left corner, excluding padding
//     and not yet scrolled. Layout and selection math lives here.
//   - element: relative to the canvas element's top-left corner,
//     elem = content + padding - scroll. Pointer events arrive here.
//   - window: relative to the window's top-left corner, win = origin + elem.
//     ui.TextInputClient.BoundsForRange (the IME candidate window) needs this.
//
// Because every hit test, caret paint and IME rect goes through these methods,
// scrolling can never make them disagree with each other.
type Viewport struct {
	OriginX, OriginY float64
	Width, Height    float64

	PaddingLeft, PaddingTop, PaddingRight, PaddingBottom float64

	ScrollX, ScrollY float64
}

// ContentToElement converts a content-space point into element space.
func (v Viewport) ContentToElement(p Point) Point {
	return Point{X: p.X + v.PaddingLeft - v.ScrollX, Y: p.Y + v.PaddingTop - v.ScrollY}
}

// ElementToContent converts an element-space point into content space.
func (v Viewport) ElementToContent(p Point) Point {
	return Point{X: p.X - v.PaddingLeft + v.ScrollX, Y: p.Y - v.PaddingTop + v.ScrollY}
}

// ContentRectToElement converts a content-space rect into element space.
func (v Viewport) ContentRectToElement(r Rect) Rect {
	p := v.ContentToElement(Point{X: r.X, Y: r.Y})
	return Rect{X: p.X, Y: p.Y, W: r.W, H: r.H}
}

// ElementRectToContent converts an element-space rect into content space.
func (v Viewport) ElementRectToContent(r Rect) Rect {
	p := v.ElementToContent(Point{X: r.X, Y: r.Y})
	return Rect{X: p.X, Y: p.Y, W: r.W, H: r.H}
}

// ContentToWindow converts a content-space point into window space.
func (v Viewport) ContentToWindow(p Point) Point {
	e := v.ContentToElement(p)
	return Point{X: v.OriginX + e.X, Y: v.OriginY + e.Y}
}

// WindowToContent converts a window-space point into content space.
func (v Viewport) WindowToContent(p Point) Point {
	return v.ElementToContent(Point{X: p.X - v.OriginX, Y: p.Y - v.OriginY})
}

// ContentRectToWindow converts a content-space rect into window space.
func (v Viewport) ContentRectToWindow(r Rect) Rect {
	p := v.ContentToWindow(Point{X: r.X, Y: r.Y})
	return Rect{X: p.X, Y: p.Y, W: r.W, H: r.H}
}

// WindowRectToContent converts a window-space rect into content space.
func (v Viewport) WindowRectToContent(r Rect) Rect {
	p := v.WindowToContent(Point{X: r.X, Y: r.Y})
	return Rect{X: p.X, Y: p.Y, W: r.W, H: r.H}
}

// InnerWidth is the usable text width: Width minus horizontal padding, clamped
// at 0 so a collapsed window never yields a negative layout width.
func (v Viewport) InnerWidth() float64 {
	w := v.Width - v.PaddingLeft - v.PaddingRight
	if !(w > 0) { // also catches NaN
		return 0
	}
	return w
}

// InnerHeight is the usable text height: Height minus vertical padding, clamped
// at 0.
func (v Viewport) InnerHeight() float64 {
	h := v.Height - v.PaddingTop - v.PaddingBottom
	if !(h > 0) {
		return 0
	}
	return h
}

// MaxScrollY is the largest useful vertical scroll for the given content
// height: the padded document height minus the viewport height, never negative.
func (v Viewport) MaxScrollY(contentHeight float64) float64 {
	max := contentHeight + v.PaddingTop + v.PaddingBottom - v.Height
	if !(max > 0) {
		return 0
	}
	return max
}

// ClampScrollY clamps scrollY into [0, MaxScrollY(contentHeight)].
func (v Viewport) ClampScrollY(scrollY, contentHeight float64) float64 {
	if !(scrollY > 0) { // also catches NaN
		return 0
	}
	if max := v.MaxScrollY(contentHeight); scrollY > max {
		return max
	}
	return scrollY
}

// ScrollToReveal returns the smallest scroll delta applied to v.ScrollY that
// brings target fully inside the viewport, keeping margin DIPs away from the
// top and bottom edges.
//
// margin is clamped to [0, Height/2] so the safe band never inverts. A target
// taller than the safe band is aligned to the top of that band (so its first
// line is visible). A target that is already fully visible leaves the scroll
// position untouched. The result is clamped to [0, MaxScrollY(contentHeight)].
func (v Viewport) ScrollToReveal(target Rect, contentHeight, margin float64) float64 {
	if math.IsNaN(margin) || margin < 0 {
		margin = 0
	}
	if half := v.Height / 2; margin > half {
		margin = half
	}
	safeTop := margin
	safeBottom := v.Height - margin

	targetTop := target.Y + v.PaddingTop - v.ScrollY
	targetBottom := targetTop + target.H

	var next float64
	switch {
	case target.H > safeBottom-safeTop:
		next = target.Y + v.PaddingTop - safeTop
	case targetTop < safeTop:
		next = target.Y + v.PaddingTop - safeTop
	case targetBottom > safeBottom:
		next = target.Y + target.H + v.PaddingTop - safeBottom
	default:
		return v.ScrollY
	}
	return v.ClampScrollY(next, contentHeight)
}

// AutoScrollDelta returns the per-frame scroll step for cross-block drag
// selection: negative near the top edge, positive near the bottom edge and 0 in
// the middle band.
//
// pointerElemY is in element space. depth inside the edge zone is normalized to
// t in [0, 1] and eased with t*t, so the step stays continuous at the zone
// boundary and grows smoothly towards |maxStep| at (and beyond) the edge.
// Degenerate inputs (edgeZone <= 0, maxStep <= 0, Height <= 0) return 0, and
// edgeZone is clamped to Height/2 so the two zones can never overlap.
func (v Viewport) AutoScrollDelta(pointerElemY, edgeZone, maxStep float64) float64 {
	if !(edgeZone > 0) || !(maxStep > 0) || !(v.Height > 0) {
		return 0
	}
	zone := edgeZone
	if half := v.Height / 2; zone > half {
		zone = half
	}
	var depth, sign float64
	switch {
	case pointerElemY < zone:
		depth, sign = zone-pointerElemY, -1
	case pointerElemY > v.Height-zone:
		depth, sign = pointerElemY-(v.Height-zone), +1
	default:
		return 0
	}
	t := depth / zone
	if t > 1 {
		t = 1
	}
	return sign * maxStep * t * t
}

// VisibleRange returns the half-open block range [first, last) that intersects
// the band [scrollY-overscanPx, scrollY+viewportH+overscanPx].
//
// Blocks are treated as closed extents, so a zero-height block sitting exactly
// on the band boundary is included (it still owns a caret line). Contract:
//   - nil tree or an empty document: (0, 0);
//   - no block intersects the band (the band is entirely outside the document):
//     (Len(), Len()), i.e. an empty range anchored past the end;
//   - a huge overscanPx covers the whole document: (0, Len()).
//
// scrollY below 0 (and NaN) is treated as 0 so the top of the document stays
// visible; a negative overscanPx is treated as 0 and a negative or NaN
// viewportH as 0. Cost is O(log N).
func VisibleRange(heights *FloatFenwick, scrollY, viewportH, overscanPx float64) (first, last int) {
	if heights == nil {
		return 0, 0
	}
	n := heights.Len()
	if n == 0 {
		return 0, 0
	}
	if math.IsNaN(overscanPx) || overscanPx < 0 {
		overscanPx = 0
	}
	if math.IsInf(overscanPx, 1) {
		return 0, n
	}
	if math.IsNaN(scrollY) || scrollY < 0 {
		// A scroll offset below zero is not representable in the viewport model
		// (see ClampScrollY), so degrade to "showing the top of the document"
		// instead of returning a range that renders nothing.
		scrollY = 0
	}
	if math.IsNaN(viewportH) || viewportH < 0 {
		viewportH = 0
	}
	top := scrollY - overscanPx
	bottom := scrollY + viewportH + overscanPx

	// first: the smallest i whose extent end PrefixSum(i+1) reaches top.
	first = n
	if j := heights.lastPrefixBelow(top); j < n {
		first = j
	}

	// last: one past the largest i whose extent start PrefixSum(i) is <= bottom.
	last = 0
	if bottom >= 0 { // PrefixSum(0) == 0, so nothing qualifies when bottom < 0
		k := heights.lastPrefixAtMost(bottom)
		if k+1 > n {
			last = n
		} else {
			last = k + 1
		}
	}

	if first >= last {
		return n, n
	}
	return first, last
}
