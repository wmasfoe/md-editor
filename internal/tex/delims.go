package tex

import "math"

// delimID identifies one stretchy delimiter shape.
type delimID uint8

const (
	dNone delimID = iota
	dParenL
	dParenR
	dBrackL
	dBrackR
	dBraceL
	dBraceR
	dBar
	dDoubleBar
	dAngleL
	dAngleR
	dFloorL
	dFloorR
	dCeilL
	dCeilR
)

// delimFromToken resolves a delimiter token after \left, \right or \middle.
// The empty delimiter "." is valid and renders nothing.
func delimFromToken(t token) (delimID, bool) {
	switch t.kind {
	case tkChar:
		switch t.text {
		case "(":
			return dParenL, true
		case ")":
			return dParenR, true
		case "[":
			return dBrackL, true
		case "]":
			return dBrackR, true
		case "|":
			return dBar, true
		case ".":
			return dNone, true
		}
	case tkCommand:
		switch t.text {
		case "{":
			return dBraceL, true
		case "}":
			return dBraceR, true
		case "|":
			return dDoubleBar, true
		case "vert":
			return dBar, true
		case "Vert":
			return dDoubleBar, true
		case "lvert":
			return dBar, true
		case "rvert":
			return dBar, true
		case "lVert":
			return dDoubleBar, true
		case "rVert":
			return dDoubleBar, true
		case "langle":
			return dAngleL, true
		case "rangle":
			return dAngleR, true
		case "lfloor":
			return dFloorL, true
		case "rfloor":
			return dFloorR, true
		case "lceil":
			return dCeilL, true
		case "rceil":
			return dCeilR, true
		case "lbrack":
			return dBrackL, true
		case "rbrack":
			return dBrackR, true
		}
	}
	return dNone, false
}

// delimStretchWidth returns the drawing width of a stretched delimiter for a
// requested height, so tall delimiters widen slightly as they grow.
func delimStretchWidth(d delimID, size, h float32) float32 {
	switch d {
	case dBar:
		return max(0.12*size, 0.9)
	case dDoubleBar:
		return max(0.34*size, 1.6)
	case dBraceL, dBraceR:
		return 0.46*size + 0.05*h
	case dAngleL, dAngleR:
		return 0.42*size + 0.03*h
	case dFloorL, dFloorR, dCeilL, dCeilR:
		return 0.34*size + 0.03*h
	}
	return 0.38*size + 0.05*h
}

// delimPolylines returns the vector strokes of a stretched delimiter spanning
// y in [-h/2, +h/2] and x in [0, w].
func delimPolylines(d delimID, w, h float32) [][][2]float32 {
	half := h / 2
	switch d {
	case dParenL:
		return [][][2]float32{arcPoints(w, half, true)}
	case dParenR:
		return [][][2]float32{arcPoints(w, half, false)}
	case dBrackL:
		return [][][2]float32{{{w, half}, {0, half}, {0, -half}, {w, -half}}}
	case dBrackR:
		return [][][2]float32{{{0, half}, {w, half}, {w, -half}, {0, -half}}}
	case dBraceL:
		return [][][2]float32{bracePoints(w, h, false)}
	case dBraceR:
		return [][][2]float32{bracePoints(w, h, true)}
	case dBar:
		return [][][2]float32{{{w / 2, half}, {w / 2, -half}}}
	case dDoubleBar:
		a, b := w*0.28, w*0.72
		return [][][2]float32{
			{{a, half}, {a, -half}},
			{{b, half}, {b, -half}},
		}
	case dAngleL:
		return [][][2]float32{{{w, half}, {0, 0}, {w, -half}}}
	case dAngleR:
		return [][][2]float32{{{0, half}, {w, 0}, {0, -half}}}
	case dFloorL:
		return [][][2]float32{{{w * 0.16, half}, {w * 0.16, -half}, {w, -half}}}
	case dFloorR:
		return [][][2]float32{{{w * 0.84, half}, {w * 0.84, -half}, {0, -half}}}
	case dCeilL:
		return [][][2]float32{{{w * 0.16, -half}, {w * 0.16, half}, {w, half}}}
	case dCeilR:
		return [][][2]float32{{{w * 0.84, -half}, {w * 0.84, half}, {0, half}}}
	}
	return nil
}

// arcPoints samples the left (or right) half of an ellipse, giving a smooth
// parenthesis that scales to any height.
func arcPoints(w, half float32, left bool) [][2]float32 {
	const samples = 12
	pts := make([][2]float32, 0, samples+1)
	for i := 0; i <= samples; i++ {
		t := -math.Pi/2 + math.Pi*float64(i)/samples
		y := half * float32(math.Sin(t))
		c := float32(math.Cos(t))
		var x float32
		if left {
			x = w * (1 - c)
		} else {
			x = w * c
		}
		pts = append(pts, [2]float32{x, y})
	}
	return pts
}

// quadBezier appends samples of a quadratic Bezier curve to dst, skipping the
// shared start point.
func quadBezier(dst [][2]float32, p0, p1, p2 [2]float32, samples int) [][2]float32 {
	for i := 1; i <= samples; i++ {
		t := float32(i) / float32(samples)
		mt := 1 - t
		x := mt*mt*p0[0] + 2*mt*t*p1[0] + t*t*p2[0]
		y := mt*mt*p0[1] + 2*mt*t*p1[1] + t*t*p2[1]
		dst = append(dst, [2]float32{x, y})
	}
	return dst
}

// braceSamples is the curve resolution used for curly braces.
const braceSamples = 6

// bracePoints builds a curly brace silhouette: tips on the outside, a sharp cusp
// pointing at the content. mirrored flips it for "}".
func bracePoints(w, h float32, mirrored bool) [][2]float32 {
	tip := float32(0.5) * h
	hook := float32(0.34) * h
	bodyX := float32(0.42) * w
	pts := make([][2]float32, 0, 24)
	pts = append(pts, [2]float32{w, tip})
	pts = quadBezier(pts, [2]float32{w, tip}, [2]float32{0.60 * w, tip}, [2]float32{bodyX, hook}, braceSamples)
	pts = quadBezier(pts, [2]float32{bodyX, hook}, [2]float32{bodyX, 0.10 * h}, [2]float32{0, 0}, braceSamples)
	pts = quadBezier(pts, [2]float32{0, 0}, [2]float32{bodyX, -0.10 * h}, [2]float32{bodyX, -hook}, braceSamples)
	pts = quadBezier(pts, [2]float32{bodyX, -hook}, [2]float32{0.60 * w, -tip}, [2]float32{w, -tip}, braceSamples)
	if mirrored {
		for i := range pts {
			pts[i][0] = w - pts[i][0]
		}
	}
	return pts
}

// delimBox builds a delimiter box of the requested total height, centred on the
// math axis. force selects vector strokes even for short delimiters.
func (e *lengine) delimBox(d delimID, size, need, axis float32, force bool) box {
	if d == dNone {
		return box{}
	}
	stretched := force || need > stretchThreshold*e.base
	if !stretched {
		if glyph, ok := delimiterRunes[d]; ok {
			b := e.textBox(glyph, size, StyleSymbol)
			dy := axis - (b.asc-b.desc)/2
			out := box{}
			out.place(b, 0, dy)
			if out.w < b.w {
				out.w = b.w
			}
			return out
		}
	}
	w := delimStretchWidth(d, size, need)
	h := max(need, 0.6*size)
	stroke := max(0.065*size, 0.5)
	polys := delimPolylines(d, w, h)
	out := box{w: w, asc: h/2 + axis, desc: h/2 - axis}
	for _, poly := range polys {
		if len(poly) < 2 {
			continue
		}
		pts := make([][2]float32, len(poly))
		for i, p := range poly {
			pts[i] = [2]float32{p[0], p[1] + axis}
		}
		out.items = append(out.items, item{kind: PrimPolyline, pts: pts, stroke: stroke})
	}
	return out
}
