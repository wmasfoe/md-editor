package tex

import "math"

// item is an internal drawing primitive expressed in box-local coordinates: x
// grows to the right, y grows upwards from the baseline. It is converted to the
// public y-down Primitive form exactly once, in lengine.finish.
type item struct {
	kind   PrimitiveKind
	x, y   float32 // text: pen origin; rule: bottom-left corner; polyline: first point
	w, h   float32 // text: advance width; rule: rectangle size
	asc    float32 // text: elevation above the pen baseline
	desc   float32 // text: depth below the pen baseline
	text   string
	size   float32
	style  StyleKind
	pts    [][2]float32
	stroke float32
	// px, py accumulate the polyline translation so nesting never rewrites the
	// stroke points; they are added to pts exactly once, in lengine.finish.
	px, py float32
}

// shifted returns a copy translated by (dx, dy). Polyline translation is
// deferred to keep re-parenting a box allocation free.
func (it item) shifted(dx, dy float32) item {
	it.x += dx
	it.y += dy
	if len(it.pts) > 0 {
		it.px += dx
		it.py += dy
	}
	return it
}

// extent returns the axis-aligned bounds of the item in box-local coordinates.
func (it item) extent() (x0, y0, x1, y1 float32) {
	switch it.kind {
	case PrimText:
		return it.x, it.y - it.desc, it.x + it.w, it.y + it.asc
	case PrimRule:
		return it.x, it.y, it.x + it.w, it.y + it.h
	default:
		if len(it.pts) == 0 {
			return it.x, it.y, it.x, it.y
		}
		x0, y0 = it.pts[0][0]+it.px, it.pts[0][1]+it.py
		x1, y1 = x0, y0
		for _, p := range it.pts[1:] {
			x0 = min(x0, p[0]+it.px)
			y0 = min(y0, p[1]+it.py)
			x1 = max(x1, p[0]+it.px)
			y1 = max(y1, p[1]+it.py)
		}
		half := it.stroke * 0.5
		return x0 - half, y0 - half, x1 + half, y1 + half
	}
}

// box is a TeX-style layout box: a width plus the extents above and below its
// own baseline plus the primitives that draw it.
type box struct {
	w, asc, desc float32
	items        []item
}

// place appends child translated by (dx, dy), growing the receiver's bounds.
// dy is measured upwards from the receiver baseline, so placing at dy==0 aligns
// the two baselines.
func (b *box) place(child box, dx, dy float32) {
	if n := len(b.items) + len(child.items); cap(b.items) < n {
		// Grow once with slack: nesting appends a large child to a tiny slice,
		// and append's doubling would otherwise re-copy the whole run per level.
		grown := make([]item, len(b.items), n+n/4+8)
		copy(grown, b.items)
		b.items = grown
	}
	for _, it := range child.items {
		b.items = append(b.items, it.shifted(dx, dy))
	}
	if dx+child.w > b.w {
		b.w = dx + child.w
	}
	if dy+child.asc > b.asc {
		b.asc = dy + child.asc
	}
	if d := child.desc - dy; d > b.desc {
		b.desc = d
	}
}

// textBox measures text and returns a box drawing it on the baseline.
func (e *lengine) textBox(text string, size float32, st StyleKind) box {
	w, asc, desc := measureWith(e.m, text, size, st)
	b := box{w: w, asc: asc, desc: desc}
	if text != "" && w > 0 {
		b.items = append(b.items, item{
			kind:  PrimText,
			w:     w,
			asc:   asc,
			desc:  desc,
			text:  text,
			size:  size,
			style: st,
		})
	}
	return b
}

// ruleBox returns a filled rectangle of the given size sitting above the
// baseline at height y (y is the rectangle's bottom edge).
func ruleBox(x, y, w, h float32) box {
	if w <= 0 || h <= 0 {
		return box{}
	}
	return box{
		w:    w,
		asc:  max(y+h, 0),
		desc: max(-y, 0),
		items: []item{{
			kind: PrimRule,
			x:    x,
			y:    y,
			w:    w,
			h:    h,
		}},
	}
}

// lineBox returns a stroked open polyline box.
func lineBox(pts [][2]float32, stroke float32) box {
	if len(pts) < 2 {
		return box{}
	}
	it := item{kind: PrimPolyline, pts: pts, stroke: stroke}
	_, y0, x1, y1 := it.extent()
	return box{
		w:     x1,
		asc:   max(y1, 0),
		desc:  max(-y0, 0),
		items: []item{it},
	}
}

// clampSize keeps deeply nested script sizes positive and finite.
func clampSize(v float32) float32 {
	if !(v > minFontSize) || math.IsInf(float64(v), 0) {
		return minFontSize
	}
	return v
}
