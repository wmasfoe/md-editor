package tex

import (
	"math"
	"strings"
)

// mathStyle is the TeX style of a sub-expression.
type mathStyle uint8

const (
	mDisplay mathStyle = iota
	mText
	mScript
	mScriptScript
)

// scale returns the font scale that belongs to the style, relative to the
// caller supplied base size.
func (s mathStyle) scale() float32 {
	switch s {
	case mScript:
		return scriptScale
	case mScriptScript:
		return scriptScriptScale
	default:
		return 1
	}
}

// fracChildStyle returns the style of a fraction numerator/denominator.
func fracChildStyle(s mathStyle) mathStyle {
	switch s {
	case mDisplay:
		return mText
	case mText:
		return mScript
	default:
		return mScriptScript
	}
}

// scriptStyle returns the style of a super/subscript.
func scriptStyle(s mathStyle) mathStyle {
	switch s {
	case mDisplay, mText:
		return mScript
	default:
		return mScriptScript
	}
}

// displayOpScale enlarges large operators in display style.
const displayOpScale float32 = 1.4

// ctx is the immutable layout context threaded through the layout pass.
type ctx struct {
	style mathStyle
	base  float32
	size  float32
	font  fontMode
}

// withMath enters a new math style, recomputing the font size from the base.
func (c ctx) withMath(s mathStyle) ctx {
	c.style = s
	c.size = clampSize(c.base * s.scale())
	return c
}

// lengine performs one layout pass.
type lengine struct {
	base    float32
	m       TextMeasurer
	display bool
}

// rootCtx returns the top-level context.
func (e *lengine) rootCtx() ctx {
	st := mText
	if e.display {
		st = mDisplay
	}
	size := clampSize(e.base)
	return ctx{style: st, base: size, size: size}
}

// layoutNode lays out one AST node.
func (e *lengine) layoutNode(n node, c ctx) box {
	switch v := n.(type) {
	case nil:
		return box{}
	case *nList:
		return e.layoutList(v, c)
	case *nSym:
		return e.layoutSym(v, c)
	case *nText:
		return e.textBox(v.text, c.size, c.font.styleFor(v.style))
	case *nSpace:
		w := v.mu * muUnit * c.size
		if w == 0 {
			return box{}
		}
		return box{w: w}
	case *nFrac:
		return e.layoutFrac(v, c)
	case *nSqrt:
		return e.layoutSqrt(v, c)
	case *nScript:
		return e.layoutScript(v, c)
	case *nDelim:
		return e.layoutDelim(v, c)
	case *nEnv:
		return e.layoutEnv(v, c)
	case *nAccent:
		return e.layoutAccent(v, c)
	case *nOverUnder:
		return e.layoutOverUnder(v, c)
	case *nFont:
		inner := c
		inner.font = v.font
		return e.layoutNode(v.body, inner)
	case *nManualDelim:
		size := c.size
		axis := mathAxisRatio * size
		return e.delimBox(v.d, size, v.height*size, axis, true)
	case *nStyleSwitch:
		return box{}
	}
	return box{}
}

// layoutSym measures one atom.
func (e *lengine) layoutSym(v *nSym, c ctx) box {
	if v.text == "" {
		return box{}
	}
	st := c.font.styleFor(v.style)
	text := mapGlyphs(v.text, c.font)
	size := c.size
	if v.big && c.style == mDisplay {
		size = clampSize(size * displayOpScale)
	}
	return e.textBox(text, size, st)
}

// layoutList lays out a sibling sequence, inserting TeX inter-atom spacing and
// merging adjacent same-face glyphs into single text runs for correct kerning.
func (e *lengine) layoutList(list *nList, c ctx) box {
	out := box{}
	x := float32(0)
	prev := classNone

	var run strings.Builder
	var runStyle StyleKind
	runSize := c.size
	flush := func() {
		if run.Len() == 0 {
			return
		}
		b := e.textBox(run.String(), runSize, runStyle)
		out.place(b, x, 0)
		x += b.w
		run.Reset()
	}

	for _, item := range list.items {
		if sw, ok := item.(*nStyleSwitch); ok {
			flush()
			c = c.withMath(sw.style)
			continue
		}
		cl := classOf(item)
		if cl == classBin && (prev == classNone || prev == classOp || prev == classRel || prev == classOpen || prev == classPunct) {
			// A leading or post-operator bin atom becomes an ordinary atom
			// (unary minus), matching TeX.
			cl = classOrd
		}
		space := float32(0)
		if prev != classNone {
			space = spacingMu(prev, cl, c.style) * c.size
		}
		if sym, ok := item.(*nSym); ok && c.font == fontAuto && space == 0 &&
			sym.class == classOrd && !sym.big && run.Len() > 0 && sym.style == runStyle && c.size == runSize {
			run.WriteString(sym.text)
			prev = cl
			continue
		}
		flush()
		if sym, ok := item.(*nSym); ok && c.font == fontAuto && sym.class == classOrd && !sym.big && space == 0 {
			runStyle = sym.style
			runSize = c.size
			run.WriteString(sym.text)
			prev = cl
			continue
		}
		if space != 0 {
			x += space
		}
		b := e.layoutNode(item, c)
		out.place(b, x, 0)
		x += b.w
		prev = cl
	}
	flush()
	if x > out.w {
		out.w = x
	}
	if out.w < 0 {
		out.w = 0
	}
	return out
}

// classOf returns the TeX atom class of a node for spacing purposes.
func classOf(n node) symClass {
	switch v := n.(type) {
	case *nSym:
		return v.class
	case *nScript:
		return classOf(v.base)
	case *nFont:
		return classOf(v.body)
	case *nAccent:
		return classOf(v.body)
	case *nFrac, *nEnv, *nDelim:
		return classInner
	case *nText:
		return classOrd
	}
	return classOrd
}

// layoutFrac lays out \frac, \dfrac, \tfrac, \cfrac and \binom.
func (e *lengine) layoutFrac(v *nFrac, c ctx) box {
	child := fracChildStyle(c.style)
	switch v.kind {
	case fracDisplay, fracContinued:
		child = fracChildStyle(mDisplay)
	case fracText:
		child = fracChildStyle(mText)
	}
	cc := c.withMath(child)
	num := e.layoutNode(v.num, cc)
	den := e.layoutNode(v.den, cc)

	size := c.size
	axis := mathAxisRatio * size
	thick := ruleRatio * size
	gap := 0.16 * size
	if v.kind == fracContinued {
		gap = 0.28 * size
	}
	numY := axis + thick/2 + gap + num.desc
	denY := axis - thick/2 - gap - den.asc

	content := max(num.w, den.w)
	barW := content
	if v.bar {
		barW = content + 0.12*size
	}

	out := box{}
	if v.bar {
		out.place(ruleBox(0, axis-thick/2, barW, thick), 0, 0)
	}
	out.place(num, (barW-num.w)/2, numY)
	out.place(den, (barW-den.w)/2, denY)
	out.w = max(out.w, barW)
	if v.binom {
		return e.wrapDelims(out, dParenL, dParenR, size)
	}
	return out
}

// layoutScript lays out super/subscripts, either stacked under a large operator
// or set to the right of the nucleus.
func (e *lengine) layoutScript(v *nScript, c ctx) box {
	base := e.layoutNode(v.base, c)
	ss := c.withMath(scriptStyle(c.style))
	var sup, sub box
	hasSup := v.sup != nil
	hasSub := v.sub != nil
	if hasSup {
		sup = e.layoutNode(v.sup, ss)
	}
	if hasSub {
		sub = e.layoutNode(v.sub, ss)
	}
	size := c.size

	stack := false
	switch v.limits {
	case limitsAlways:
		stack = true
	case limitsDefault:
		stack = c.style == mDisplay && classOf(v.base) == classOp
	}
	if stack {
		return e.stackLimits(base, sup, hasSup, sub, hasSub, size)
	}
	return e.sideScripts(base, sup, hasSup, sub, hasSub, size)
}

// stackLimits centres limits directly above and below the nucleus.
func (e *lengine) stackLimits(base, sup box, hasSup bool, sub box, hasSub bool, size float32) box {
	gap := 0.14 * size
	w := base.w
	if hasSup {
		w = max(w, sup.w)
	}
	if hasSub {
		w = max(w, sub.w)
	}
	out := box{w: w}
	out.place(base, (w-base.w)/2, 0)
	if hasSup {
		y := base.asc + gap + sup.desc
		out.place(sup, (w-sup.w)/2, y)
	}
	if hasSub {
		y := -(base.desc + gap + sub.asc)
		out.place(sub, (w-sub.w)/2, y)
	}
	out.w = w
	return out
}

// sideScripts places scripts to the right of the nucleus.
func (e *lengine) sideScripts(base, sup box, hasSup bool, sub box, hasSub bool, size float32) box {
	supShift := 0.42 * size
	if hasSup {
		if d := sup.desc + 0.14*size; d > supShift {
			supShift = d
		}
	}
	subShift := 0.22 * size
	if hasSub {
		if d := sub.asc - 0.08*size; d > subShift {
			subShift = d
		}
	}
	if hasSup && hasSub {
		need := sup.desc + sub.asc + 0.10*size
		if have := supShift + subShift; have < need {
			delta := (need - have) / 2
			supShift += delta
			subShift += delta
		}
	}
	out := box{}
	out.place(base, 0, 0)
	if hasSup {
		out.place(sup, base.w, supShift)
	}
	if hasSub {
		out.place(sub, base.w, -subShift)
	}
	return out
}

// layoutSqrt lays out \sqrt with a vector radical and an overbar rule.
func (e *lengine) layoutSqrt(v *nSqrt, c ctx) box {
	body := e.layoutNode(v.body, c)
	size := c.size
	thick := ruleRatio * size
	pad := 0.06 * size

	var idx box
	hasIdx := v.index != nil
	if hasIdx {
		idx = e.layoutNode(v.index, c.withMath(scriptStyle(c.style)))
	}

	top := body.asc + pad + thick
	bottom := -body.desc
	height := top - bottom
	if height < 0.5*size {
		height = 0.5 * size
	}
	rw := 0.42*size + 0.05*height
	if rw < 0.45*size {
		rw = 0.45 * size
	}

	xoff := float32(0)
	if hasIdx {
		xoff = idx.w + 0.02*size
	}

	// Radical: short down-stroke, bottom vertex, long up-stroke.
	pts := [][2]float32{
		{xoff, bottom + 0.52*height},
		{xoff + 0.34*rw, bottom},
		{xoff + rw, top - thick/2},
	}
	stroke := 0.07 * size
	out := box{}
	out.place(lineBox(pts, stroke), 0, 0)

	contentX := xoff + rw + 0.02*size
	out.place(body, contentX, 0)

	// Overbar covers the radicand.
	barX := xoff + rw - thick/2
	barW := contentX + body.w + 0.03*size - barX
	if barW < rw*0.5 {
		barW = rw * 0.5
	}
	out.place(ruleBox(barX, top-thick, barW, thick), 0, 0)

	if hasIdx {
		// The index tucks into the notch above the radical's left shoulder.
		out.place(idx, 0, top-idx.desc*0.5)
	}
	return out
}

// layoutDelim lays out \left ... \right with stretchy delimiters.
func (e *lengine) layoutDelim(v *nDelim, c ctx) box {
	body := e.layoutNode(v.body, c)
	return e.wrapDelims(body, v.left, v.right, c.size)
}

// wrapDelims brackets an already laid out box with delimiters sized to it.
func (e *lengine) wrapDelims(inner box, left, right delimID, size float32) box {
	pad := 0.10 * size
	need := inner.asc + inner.desc + 2*pad
	if need < size {
		need = size
	}
	axis := mathAxisRatio * size
	gap := 0.04 * size

	out := box{}
	x := float32(0)
	if left != dNone {
		lb := e.delimBox(left, size, need, axis, false)
		out.place(lb, x, 0)
		x += lb.w + gap
	}
	out.place(inner, x, 0)
	x += inner.w
	if right != dNone {
		rb := e.delimBox(right, size, need, axis, false)
		out.place(rb, x+gap, 0)
		x += gap + rb.w
	}
	out.w = max(out.w, x)
	return out
}

// layoutAccent lays out a combining decoration above or below its nucleus.
func (e *lengine) layoutAccent(v *nAccent, c ctx) box {
	body := e.layoutNode(v.body, c)
	size := c.size
	stroke := 0.06 * size
	out := box{}
	out.place(body, 0, 0)
	w := body.w
	top := body.asc

	switch v.kind {
	case accentBar, accentOverline:
		thick := 0.05 * size
		gap := 0.10 * size
		aw := max(w, 0.4*size)
		out.place(ruleBox((w-aw)/2, top+gap, aw, thick), 0, 0)
	case accentUnderline:
		thick := 0.05 * size
		gap := 0.10 * size
		aw := max(w, 0.4*size)
		out.place(ruleBox((w-aw)/2, -body.desc-gap-thick, aw, thick), 0, 0)
	case accentHat:
		aw := accentWidth(w, size, v.wide)
		h := 0.26 * size
		base := top + 0.08*size
		x0 := (w - aw) / 2
		pts := [][2]float32{{x0, base}, {x0 + aw/2, base + h}, {x0 + aw, base}}
		out.place(lineBox(pts, stroke), 0, 0)
	case accentCheck:
		aw := accentWidth(w, size, v.wide)
		h := 0.22 * size
		base := top + 0.08*size
		x0 := (w - aw) / 2
		pts := [][2]float32{{x0, base}, {x0 + aw/2, base - h}, {x0 + aw, base + h*0.4}}
		out.place(lineBox(pts, stroke), 0, 0)
	case accentAcute:
		aw := max(w, 0.3*size)
		h := 0.2 * size
		base := top + 0.12*size
		x0 := (w - aw) / 2
		pts := [][2]float32{{x0, base}, {x0 + aw, base + h}}
		out.place(lineBox(pts, stroke), 0, 0)
	case accentGrave:
		aw := max(w, 0.3*size)
		h := 0.2 * size
		base := top + 0.12*size
		x0 := (w - aw) / 2
		pts := [][2]float32{{x0, base + h}, {x0 + aw, base}}
		out.place(lineBox(pts, stroke), 0, 0)
	case accentBreve:
		aw := accentWidth(w, size, v.wide)
		h := 0.16 * size
		base := top + 0.14*size
		x0 := (w - aw) / 2
		pts := [][2]float32{{x0, base + h}, {x0 + aw/2, base}, {x0 + aw, base + h}}
		out.place(lineBox(pts, stroke), 0, 0)
	case accentVec:
		aw := accentWidth(w, size, v.wide)
		y0 := top + 0.14*size
		x0 := (w - aw) / 2
		x1 := x0 + aw
		shaft := [][2]float32{{x0, y0}, {x1, y0}}
		head := [][2]float32{{x1 - 0.16*size, y0 + 0.12*size}, {x1, y0}, {x1 - 0.16*size, y0 - 0.12*size}}
		out.place(lineBox(shaft, stroke), 0, 0)
		out.place(lineBox(head, stroke), 0, 0)
	case accentTilde:
		aw := accentWidth(w, size, v.wide)
		amp := 0.075 * size
		y0 := top + 0.18*size
		x0 := (w - aw) / 2
		const samples = 10
		pts := make([][2]float32, 0, samples+1)
		for i := 0; i <= samples; i++ {
			u := float32(i) / samples
			px := x0 + u*aw
			py := y0 + amp*float32(math.Sin(2*math.Pi*float64(u)))
			pts = append(pts, [2]float32{px, py})
		}
		out.place(lineBox(pts, stroke), 0, 0)
	case accentDot, accentDDot:
		d := 0.09 * size
		y := top + 0.10*size
		if v.kind == accentDot {
			out.place(ruleBox(w/2-d/2, y, d, d), 0, 0)
		} else {
			out.place(ruleBox(w/2-d*0.9, y, d, d), 0, 0)
			out.place(ruleBox(w/2+d*0.1, y, d, d), 0, 0)
		}
	}
	return out
}

// accentWidth returns the horizontal span of an accent: narrow accents have a
// minimum width, and the wide variants always overhang the nucleus.
func accentWidth(w, size float32, wide bool) float32 {
	if wide {
		return max(w+0.16*size, 0.6*size)
	}
	return max(w, 0.45*size)
}

// layoutOverUnder lays out \overset, \underset and \stackrel.
func (e *lengine) layoutOverUnder(v *nOverUnder, c ctx) box {
	body := e.layoutNode(v.body, c)
	ss := c.withMath(scriptStyle(c.style))
	var over, under box
	hasOver := v.over != nil
	hasUnder := v.under != nil
	if hasOver {
		over = e.layoutNode(v.over, ss)
	}
	if hasUnder {
		under = e.layoutNode(v.under, ss)
	}
	size := c.size
	gap := 0.10 * size
	w := body.w
	if hasOver {
		w = max(w, over.w)
	}
	if hasUnder {
		w = max(w, under.w)
	}
	out := box{w: w}
	out.place(body, (w-body.w)/2, 0)
	if hasOver {
		out.place(over, (w-over.w)/2, body.asc+gap+over.desc)
	}
	if hasUnder {
		out.place(under, (w-under.w)/2, -(body.desc + gap + under.asc))
	}
	out.w = w
	return out
}

// colAlign selects horizontal alignment inside a table column.
type colAlign uint8

const (
	alignCenter colAlign = iota
	alignLeft
	alignRight
)

// envMode selects the alignment pattern of an environment.
type envMode uint8

const (
	modeMatrix envMode = iota
	modeCases
	modeAligned
	modeGather
)

// envSpec describes one supported environment.
type envSpec struct {
	left, right delimID
	mode        envMode
	colGap      float32 // in em
	rowGap      float32 // in em
}

// alignFor returns the column alignment for a spec.
func (s envSpec) alignFor(col int) colAlign {
	switch s.mode {
	case modeCases:
		return alignLeft
	case modeAligned:
		if col%2 == 0 {
			return alignRight
		}
		return alignLeft
	case modeGather:
		return alignCenter
	}
	return alignCenter
}

// envSpecFor resolves an environment name, reporting whether it is known.
func envSpecFor(name string) (envSpec, bool) {
	switch name {
	case "matrix":
		return envSpec{mode: modeMatrix, colGap: 0.8, rowGap: 0.32}, true
	case "pmatrix":
		return envSpec{left: dParenL, right: dParenR, mode: modeMatrix, colGap: 0.8, rowGap: 0.32}, true
	case "bmatrix":
		return envSpec{left: dBrackL, right: dBrackR, mode: modeMatrix, colGap: 0.8, rowGap: 0.32}, true
	case "Bmatrix":
		return envSpec{left: dBraceL, right: dBraceR, mode: modeMatrix, colGap: 0.8, rowGap: 0.32}, true
	case "vmatrix":
		return envSpec{left: dBar, right: dBar, mode: modeMatrix, colGap: 0.8, rowGap: 0.32}, true
	case "Vmatrix":
		return envSpec{left: dDoubleBar, right: dDoubleBar, mode: modeMatrix, colGap: 0.8, rowGap: 0.32}, true
	case "cases":
		return envSpec{left: dBraceL, mode: modeCases, colGap: 1.0, rowGap: 0.22}, true
	case "aligned", "align", "align*", "split", "alignedat":
		return envSpec{mode: modeAligned, colGap: 0.18, rowGap: 0.22}, true
	case "gather", "gathered", "gather*", "gathered*":
		return envSpec{mode: modeGather, colGap: 0.5, rowGap: 0.28}, true
	case "array", "subarray", "smallmatrix":
		return envSpec{mode: modeMatrix, colGap: 0.7, rowGap: 0.3}, true
	}
	return envSpec{mode: modeMatrix, colGap: 0.8, rowGap: 0.3}, false
}

// layoutEnv lays out a matrix-like environment with column alignment, then
// brackets it with stretchy delimiters when required.
func (e *lengine) layoutEnv(v *nEnv, c ctx) box {
	spec, _ := envSpecFor(v.name)
	size := c.size
	rows := v.rows
	if len(rows) == 0 {
		return box{}
	}
	ncols := 1
	for _, r := range rows {
		if len(r) > ncols {
			ncols = len(r)
		}
	}
	colW := make([]float32, ncols)
	cells := make([][]box, len(rows))
	for i, r := range rows {
		cells[i] = make([]box, ncols)
		for j := 0; j < ncols; j++ {
			var cell box
			if j < len(r) {
				cell = e.layoutNode(r[j], c)
			}
			cells[i][j] = cell
			if cell.w > colW[j] {
				colW[j] = cell.w
			}
		}
	}
	rowAsc := make([]float32, len(rows))
	rowDesc := make([]float32, len(rows))
	for i := range cells {
		for j := range cells[i] {
			rowAsc[i] = max(rowAsc[i], cells[i][j].asc)
			rowDesc[i] = max(rowDesc[i], cells[i][j].desc)
		}
	}
	rowGap := spec.rowGap * size
	colGap := spec.colGap * size

	totalH := float32(0)
	for i := range rows {
		if i > 0 {
			totalH += rowGap
		}
		totalH += rowAsc[i] + rowDesc[i]
	}
	axis := mathAxisRatio * size
	asc := totalH/2 + axis
	desc := totalH/2 - axis

	inner := box{asc: asc, desc: desc}
	yTop := asc
	for i := range rows {
		x := float32(0)
		for j := 0; j < ncols; j++ {
			if j > 0 {
				x += colGap
			}
			dx := x
			switch spec.alignFor(j) {
			case alignCenter:
				dx = x + (colW[j]-cells[i][j].w)/2
			case alignRight:
				dx = x + (colW[j] - cells[i][j].w)
			}
			inner.place(cells[i][j], dx, yTop-rowAsc[i])
			x += colW[j]
		}
		if x > inner.w {
			inner.w = x
		}
		yTop -= rowAsc[i] + rowDesc[i] + rowGap
	}
	inner.asc = asc
	if inner.desc < desc {
		inner.desc = desc
	}
	if spec.left == dNone && spec.right == dNone {
		return inner
	}
	need := totalH + 0.24*size
	return e.wrapRaw(inner, spec.left, spec.right, size, need, axis)
}

// wrapRaw brackets an arbitrary inner box with delimiters of an explicit height.
// Delimiters inside environments always use vector polylines so a one row and a
// five row matrix render consistently.
func (e *lengine) wrapRaw(inner box, left, right delimID, size, need, axis float32) box {
	gap := 0.10 * size
	out := box{}
	x := float32(0)
	if left != dNone {
		lb := e.delimBox(left, size, need, axis, true)
		out.place(lb, x, 0)
		x += lb.w + gap
	}
	out.place(inner, x, 0)
	x += inner.w
	if right != dNone {
		rb := e.delimBox(right, size, need, axis, true)
		out.place(rb, x+gap, 0)
		x += gap + rb.w
	}
	out.w = max(out.w, x)
	return out
}

// finish converts the box tree into the public y-down display list, clamping the
// origin so every primitive lands inside [0, Width] x [0, Height].
func (e *lengine) finish(b box) Layout {
	if len(b.items) == 0 {
		asc, desc := b.asc, b.desc
		if asc <= 0 && desc <= 0 {
			asc = fallbackAscentRatio * e.base
			desc = fallbackDescentRatio * e.base
		}
		return Layout{
			Width:     max(b.w, 0),
			Height:    asc + desc,
			Ascent:    asc,
			Descent:   desc,
			BaselineY: asc,
		}
	}
	minX, maxX := float32(math.Inf(1)), float32(math.Inf(-1))
	maxTop, minBot := float32(math.Inf(-1)), float32(math.Inf(1))
	for _, it := range b.items {
		x0, y0, x1, y1 := it.extent()
		minX = min(minX, x0)
		maxX = max(maxX, x1)
		maxTop = max(maxTop, y1)
		minBot = min(minBot, y0)
	}
	if sanitizeFloat(minX) || sanitizeFloat(maxX) || sanitizeFloat(maxTop) || sanitizeFloat(minBot) {
		minX, maxX, maxTop, minBot = 0, 0, 0, 0
	}
	dx := -minX
	asc := max(maxTop, 0)
	desc := max(-minBot, 0)
	if asc <= 0 && desc <= 0 {
		asc = fallbackAscentRatio * e.base
		desc = fallbackDescentRatio * e.base
	}
	width := max(maxX-minX, 0)

	lay := Layout{
		Width:      san(width),
		Ascent:     san(asc),
		Descent:    san(desc),
		Height:     san(asc + desc),
		BaselineY:  san(asc),
		Primitives: make([]Primitive, 0, len(b.items)),
	}
	for _, it := range b.items {
		switch it.kind {
		case PrimText:
			lay.Primitives = append(lay.Primitives, Primitive{
				Kind:     PrimText,
				X:        san(it.x + dx),
				Y:        san(asc - it.y),
				W:        san(it.w),
				H:        san(it.asc + it.desc),
				Text:     it.text,
				FontSize: san(it.size),
				Style:    it.style,
			})
		case PrimRule:
			lay.Primitives = append(lay.Primitives, Primitive{
				Kind: PrimRule,
				X:    san(it.x + dx),
				Y:    san(asc - (it.y + it.h)),
				W:    san(it.w),
				H:    san(it.h),
			})
		case PrimPolyline:
			if len(it.pts) < 2 {
				continue
			}
			pts := make([][2]float32, len(it.pts))
			for i, p := range it.pts {
				pts[i] = [2]float32{san(p[0] + it.px + dx), san(asc - (p[1] + it.py))}
			}
			lay.Primitives = append(lay.Primitives, Primitive{
				Kind:        PrimPolyline,
				Points:      pts,
				StrokeWidth: san(it.stroke),
			})
		}
	}
	return lay
}
