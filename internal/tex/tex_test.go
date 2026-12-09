package tex

import (
	"math"
	"reflect"
	"strings"
	"testing"
)

// ---------------------------------------------------------------- helpers ---

// mustLayout lays out src and fails the test if the engine reports an error.
func mustLayout(t *testing.T, src string, display bool) Layout {
	t.Helper()
	l := LayoutMath(src, display, 16, nil)
	if l.Err != "" {
		t.Fatalf("LayoutMath(%q) unexpected Err: %q", src, l.Err)
	}
	checkInvariants(t, src, l)
	return l
}

// checkInvariants enforces the layout contract for non-empty formulas.
func checkInvariants(t *testing.T, src string, l Layout) {
	t.Helper()
	finite := func(name string, v float32) {
		if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
			t.Fatalf("%q: %s is not finite: %v", src, name, v)
		}
	}
	finite("Width", l.Width)
	finite("Height", l.Height)
	finite("Ascent", l.Ascent)
	finite("Descent", l.Descent)
	finite("BaselineY", l.BaselineY)

	if l.Width < 0 || l.Height < 0 || l.Ascent < 0 || l.Descent < 0 {
		t.Fatalf("%q: negative metrics W=%v H=%v asc=%v desc=%v", src, l.Width, l.Height, l.Ascent, l.Descent)
	}
	if d := l.Ascent + l.Descent - l.Height; math.Abs(float64(d)) > 1e-3 {
		t.Fatalf("%q: Height %v != Ascent+Descent %v", src, l.Height, l.Ascent+l.Descent)
	}
	if l.BaselineY != l.Ascent {
		t.Fatalf("%q: BaselineY %v != Ascent %v", src, l.BaselineY, l.Ascent)
	}
	if strings.TrimSpace(src) != "" {
		if !(l.Width > 0) || !(l.Height > 0) || !(l.BaselineY > 0) {
			t.Fatalf("%q: expected positive W/H/Baseline, got %v/%v/%v (err %q)", src, l.Width, l.Height, l.BaselineY, l.Err)
		}
	}
	for i, p := range l.Primitives {
		finite("primitive X", p.X)
		finite("primitive Y", p.Y)
		finite("primitive W", p.W)
		finite("primitive H", p.H)
		finite("primitive StrokeWidth", p.StrokeWidth)
		switch p.Kind {
		case PrimText:
			if p.Text == "" {
				t.Fatalf("%q: text primitive %d has empty Text", src, i)
			}
			if p.FontSize <= 0 {
				t.Fatalf("%q: text primitive %d has FontSize %v", src, i, p.FontSize)
			}
			// The pen origin must sit inside the layout box.
			if p.X < -1e-3 || p.Y < -1e-3 || p.X > l.Width+1e-3 || p.Y > l.Height+1e-3 {
				t.Fatalf("%q: text primitive %d origin (%v,%v) outside [0,%v]x[0,%v]", src, i, p.X, p.Y, l.Width, l.Height)
			}
		case PrimRule:
			if p.W < 0 || p.H < 0 {
				t.Fatalf("%q: rule primitive %d has negative size", src, i)
			}
			if p.X < -1e-3 || p.Y < -1e-3 || p.X+p.W > l.Width+1e-3 || p.Y+p.H > l.Height+1e-3 {
				t.Fatalf("%q: rule primitive %d rect (%v,%v,%v,%v) outside [0,%v]x[0,%v]",
					src, i, p.X, p.Y, p.W, p.H, l.Width, l.Height)
			}
		case PrimPolyline:
			if len(p.Points) < 2 {
				t.Fatalf("%q: polyline primitive %d has %d points", src, i, len(p.Points))
			}
			for _, pt := range p.Points {
				finite("polyline point", pt[0])
				finite("polyline point", pt[1])
				if pt[0] < -1e-3 || pt[1] < -1e-3 || pt[0] > l.Width+1e-3 || pt[1] > l.Height+1e-3 {
					t.Fatalf("%q: polyline primitive %d point (%v,%v) outside [0,%v]x[0,%v]",
						src, i, pt[0], pt[1], l.Width, l.Height)
				}
			}
		default:
			t.Fatalf("%q: primitive %d has unknown kind %v", src, i, p.Kind)
		}
	}
}

// findText returns the first text primitive whose content equals want.
func findText(t *testing.T, l Layout, want string) Primitive {
	t.Helper()
	for _, p := range l.Primitives {
		if p.Kind == PrimText && p.Text == want {
			return p
		}
	}
	t.Fatalf("no text primitive %q in %v", want, textsOf(l))
	return Primitive{}
}

// findTextContaining returns the first text primitive containing want.
func findTextContaining(t *testing.T, l Layout, want string) Primitive {
	t.Helper()
	for _, p := range l.Primitives {
		if p.Kind == PrimText && strings.Contains(p.Text, want) {
			return p
		}
	}
	t.Fatalf("no text primitive containing %q in %v", want, textsOf(l))
	return Primitive{}
}

// textsOf lists the text content of a layout for diagnostics.
func textsOf(l Layout) []string {
	out := make([]string, 0, len(l.Primitives))
	for _, p := range l.Primitives {
		if p.Kind == PrimText {
			out = append(out, p.Text)
		}
	}
	return out
}

// countKind counts primitives of one kind.
func countKind(l Layout, k PrimitiveKind) int {
	n := 0
	for _, p := range l.Primitives {
		if p.Kind == k {
			n++
		}
	}
	return n
}

// widestRule returns the widest horizontal rule.
func widestRule(t *testing.T, l Layout) Primitive {
	t.Helper()
	var best Primitive
	found := false
	for _, p := range l.Primitives {
		if p.Kind == PrimRule && (!found || p.W > best.W) {
			best, found = p, true
		}
	}
	if !found {
		t.Fatalf("no rule primitive in %v", l.Primitives)
	}
	return best
}

// ------------------------------------------------------- formula coverage ---

func TestQuadraticFormula(t *testing.T) {
	src := `x = \frac{-b \pm \sqrt{b^2-4ac}}{2a}`
	l := mustLayout(t, src, true)

	bar := widestRule(t, l)
	num := findTextContaining(t, l, "b")
	if !(num.Y < bar.Y) {
		t.Fatalf("numerator baseline %v should be above the fraction bar %v", num.Y, bar.Y)
	}
	var den Primitive
	foundDen := false
	for _, p := range l.Primitives {
		if p.Kind == PrimText && p.Text == "2" && p.Y > bar.Y {
			den, foundDen = p, true
		}
	}
	if !foundDen {
		t.Fatalf("no denominator digit below the fraction bar in %v", textsOf(l))
	}
	if !(bar.Y < den.Y) {
		t.Fatalf("fraction bar %v should be above the denominator baseline %v", bar.Y, den.Y)
	}
	if countKind(l, PrimPolyline) == 0 {
		t.Fatal("expected a vector radical polyline")
	}
	// The radical's overbar must be the top-most rule.
	overbar := false
	for _, p := range l.Primitives {
		if p.Kind == PrimRule && p.Y < num.Y && p.W > 0 {
			overbar = true
		}
	}
	if !overbar {
		t.Fatal("expected a radical overbar rule above the radicand")
	}
}

func TestFracBarOrderingSimple(t *testing.T) {
	l := mustLayout(t, `\frac{a}{b}`, true)
	bar := widestRule(t, l)
	a := findText(t, l, "a")
	b := findText(t, l, "b")
	if !(a.Y < bar.Y && bar.Y < b.Y) {
		t.Fatalf("expected numeratorY %v < barY %v < denominatorY %v", a.Y, bar.Y, b.Y)
	}
	if !(bar.X <= a.X && a.X+a.W <= bar.X+bar.W+1e-3) {
		t.Fatalf("numerator should be horizontally centred inside the bar: num=%v bar=%v", a, bar)
	}
	if !(bar.X <= b.X && b.X+b.W <= bar.X+bar.W+1e-3) {
		t.Fatalf("denominator should be horizontally centred inside the bar")
	}
}

func TestGaussianIntegral(t *testing.T) {
	l := mustLayout(t, `\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}`, true)
	op := findTextContaining(t, l, "∫")
	// Display style stacks limits: the superscript ∞ sits above the operator.
	upper, lower := 0, 0
	for _, p := range l.Primitives {
		if p.Kind != PrimText || p.Text != "∞" {
			continue
		}
		if p.Y < op.Y {
			upper++
		}
		if p.Y > op.Y {
			lower++
		}
	}
	if upper != 1 || lower != 1 {
		t.Fatalf("expected one limit above and one below the integral, got %d/%d", upper, lower)
	}
	if op.FontSize <= 16 {
		t.Fatalf("display large operator should grow beyond the base size, got %v", op.FontSize)
	}
	if countKind(l, PrimPolyline) == 0 {
		t.Fatal("expected the \\sqrt{π} radical polyline")
	}
}

func TestSumLimitsDisplayVsInline(t *testing.T) {
	src := `\sum_{i=1}^{n}`
	display := mustLayout(t, src, true)
	inline := mustLayout(t, src, false)

	sumD := findText(t, display, "∑")
	supD := findText(t, display, "n")
	subD := findText(t, display, "i")
	if !(supD.Y < sumD.Y) {
		t.Fatalf("display superscript baseline %v should be above the operator %v", supD.Y, sumD.Y)
	}
	if !(subD.Y > sumD.Y) {
		t.Fatalf("display subscript baseline %v should be below the operator %v", subD.Y, sumD.Y)
	}
	// Limits are centred on the operator, not appended to its right.
	if !(supD.X < sumD.X+sumD.W && sumD.X < supD.X+supD.W) {
		t.Fatalf("display limits should be centred on the operator: sum=%v sup=%v", sumD, supD)
	}

	sumI := findText(t, inline, "∑")
	supI := findText(t, inline, "n")
	if !(supI.X >= sumI.X+sumI.W-1e-3) {
		t.Fatalf("inline superscript should sit to the right of the operator: sum=%v sup=%v", sumI, supI)
	}
	if display.Height <= inline.Height {
		t.Fatalf("display layout (%v) should be taller than inline (%v)", display.Height, inline.Height)
	}
}

func TestPMatrix(t *testing.T) {
	l := mustLayout(t, `\begin{pmatrix} a & b \\ c & d \end{pmatrix}`, true)
	if got := countKind(l, PrimPolyline); got < 2 {
		t.Fatalf("expected two stretched parentheses, got %d polylines", got)
	}
	a := findText(t, l, "a")
	b := findText(t, l, "b")
	c := findText(t, l, "c")
	if !(a.X < b.X) {
		t.Fatalf("column b (%v) should be right of column a (%v)", b.X, a.X)
	}
	if !(a.Y < c.Y) {
		t.Fatalf("row c (%v) should be below row a (%v)", c.Y, a.Y)
	}
	if math.Abs(float64(a.X-c.X)) > 1e-3 {
		t.Fatalf("matrix columns must share an alignment: a.X=%v c.X=%v", a.X, c.X)
	}
}

func TestMatrixFamilyDelimiters(t *testing.T) {
	cases := []struct {
		env   string
		glyph string
		rules int // minimum polylines expected
	}{
		{"bmatrix", "", 2},
		{"Bmatrix", "", 2},
		{"vmatrix", "", 2},
		{"Vmatrix", "", 2},
		{"matrix", "", 0},
	}
	for _, tc := range cases {
		src := `\begin{` + tc.env + `} a & b \\ c & d \end{` + tc.env + `}`
		l := mustLayout(t, src, true)
		if got := countKind(l, PrimPolyline); got < tc.rules {
			t.Fatalf("%s: expected at least %d delimiter polylines, got %d", tc.env, tc.rules, got)
		}
	}
}

func TestCasesEnvironment(t *testing.T) {
	l := mustLayout(t, `f(x) = \begin{cases} x & x > 0 \\ -x & x \le 0 \end{cases}`, true)

	var brace *Primitive
	for i := range l.Primitives {
		p := &l.Primitives[i]
		if p.Kind != PrimPolyline {
			continue
		}
		xs := make([]float32, 0, len(p.Points))
		for _, pt := range p.Points {
			xs = append(xs, pt[0])
		}
		// A curly brace is the only left delimiter whose stroke doubles back.
		minX, maxX := xs[0], xs[0]
		for _, x := range xs {
			minX = min(minX, x)
			maxX = max(maxX, x)
		}
		if maxX-minX > 4 {
			brace = p
			break
		}
	}
	if brace == nil {
		t.Fatalf("cases must emit a stretched left brace polyline, got %v", l.Primitives)
	}
	if len(brace.Points) < 8 {
		t.Fatalf("stretched brace needs a smooth outline, got %d points", len(brace.Points))
	}
	// The brace must span both rows.
	var topY, botY float32 = math.MaxFloat32, -math.MaxFloat32
	for _, pt := range brace.Points {
		topY = min(topY, pt[1])
		botY = max(botY, pt[1])
	}
	if botY-topY < 30 {
		t.Fatalf("brace should span both rows, spans only %v", botY-topY)
	}
	if brace.Points[0][0] <= brace.Points[len(brace.Points)/2][0] {
		t.Fatal("left brace tips should be to the right of its cusp")
	}
}

func TestAlignedEnvironment(t *testing.T) {
	l := mustLayout(t, `\begin{aligned} a &= b + c \\ d &= e \end{aligned}`, true)
	eq1 := findText(t, l, "=")
	a := findText(t, l, "a")
	d := findText(t, l, "d")
	if a.X+a.W > eq1.X+1e-3 {
		t.Fatalf("right-aligned column should end before the equals sign: a=%v eq=%v", a, eq1)
	}
	if math.Abs(float64(a.X-d.X)) > 1e-3 {
		t.Fatalf("first column must be right aligned: a.X=%v d.X=%v", a.X, d.X)
	}
	if !(a.Y < d.Y) {
		t.Fatalf("second row should be below the first: %v %v", a.Y, d.Y)
	}
}

func TestGatherEnvironment(t *testing.T) {
	l := mustLayout(t, `\begin{gathered} a = b \\ c = d \end{gathered}`, true)
	var eqs []Primitive
	for _, p := range l.Primitives {
		if p.Kind == PrimText && p.Text == "=" {
			eqs = append(eqs, p)
		}
	}
	if len(eqs) != 2 {
		t.Fatalf("expected two equals signs, got %v", textsOf(l))
	}
	if math.Abs(float64(eqs[0].X-eqs[1].X)) > 1e-3 {
		t.Fatalf("single gather column should be centred: %v vs %v", eqs[0].X, eqs[1].X)
	}
	if !(eqs[0].Y < eqs[1].Y) {
		t.Fatalf("gather rows should stack downward")
	}
}

func TestNestedFractionsAndRoots(t *testing.T) {
	l := mustLayout(t, `\sqrt{\frac{1+\sqrt{2}}{\frac{a}{b}}}`, true)
	if got := countKind(l, PrimPolyline); got != 2 {
		t.Fatalf("expected two radicals, got %d polylines", got)
	}
	if got := countKind(l, PrimRule); got < 4 {
		t.Fatalf("expected nested fraction bars and radical overbars, got %d rules", got)
	}
	// The innermost fraction is laid out at script size.
	minSize := float32(math.MaxFloat32)
	for _, p := range l.Primitives {
		if p.Kind == PrimText {
			minSize = min(minSize, p.FontSize)
		}
	}
	if !(minSize <= 16*scriptScale+0.01) {
		t.Fatalf("nested content should shrink to script size, got %v", minSize)
	}
}

func TestScriptScaling(t *testing.T) {
	l := mustLayout(t, `e^{x^{2}}`, false)
	// Outer superscript at 0.72x, inner at 0.55x of the 16pt base.
	if got := findText(t, l, "x").FontSize; math.Abs(float64(got-16*scriptScale)) > 0.01 {
		t.Fatalf("first level script size = %v, want %v", got, 16*scriptScale)
	}
	if got := findText(t, l, "2").FontSize; math.Abs(float64(got-16*scriptScriptScale)) > 0.01 {
		t.Fatalf("second level script size = %v, want %v", got, 16*scriptScriptScale)
	}
}

func TestBlackboardBold(t *testing.T) {
	l := mustLayout(t, `\mathbb{R}^n \subset \mathbb{C}`, false)
	re := findText(t, l, "ℝ")
	if re.Style != StyleBlackboard {
		t.Fatalf("\\mathbb{R} style = %v, want blackboard", re.Style)
	}
	findText(t, l, "ℂ")
	n := findText(t, l, "n")
	if n.Style != StyleMathItalic {
		t.Fatalf("superscript outside \\mathbb stays math italic, got %v", n.Style)
	}
}

func TestChineseText(t *testing.T) {
	l := mustLayout(t, `\text{中文说明} + x`, false)
	txt := findText(t, l, "中文说明")
	if txt.Style != StyleRoman {
		t.Fatalf("\\text style = %v, want roman", txt.Style)
	}
	if !(txt.W >= 4*15.9) {
		t.Fatalf("CJK run %q should be about four ems wide, got %v", txt.Text, txt.W)
	}
	// ASCII text preserves inner spaces.
	sp := mustLayout(t, `\text{hello, world}`, false)
	hello := findText(t, sp, "hello, world")
	if !(hello.W > 60) {
		t.Fatalf("text with spaces should keep them, got width %v", hello.W)
	}
}

func TestFontCommands(t *testing.T) {
	l := mustLayout(t, `\mathbf{v} \mathrm{w} \mathtt{u} \mathit{t} \mathcal{L}`, false)
	checks := []struct {
		text  string
		style StyleKind
	}{
		{"v", StyleBold},
		{"w", StyleRoman},
		{"u", StyleMono},
		{"t", StyleMathItalic},
		{"ℒ", StyleCalligraphic},
	}
	for _, c := range checks {
		p := findText(t, l, c.text)
		if p.Style != c.style {
			t.Fatalf("%q style = %v, want %v", c.text, p.Style, c.style)
		}
	}
}

func TestFunctionNames(t *testing.T) {
	l := mustLayout(t, `\sin x + \cos y + \log z + \lim_{n \to \infty} a_n`, false)
	for _, want := range []string{"sin", "cos", "log", "lim"} {
		findText(t, l, want)
	}
	sin := findText(t, l, "sin")
	if sin.Style != StyleRoman {
		t.Fatalf("function names are upright, got %v", sin.Style)
	}
	// \lim never takes stacked limits inline.
	lim := findText(t, l, "lim")
	for _, p := range l.Primitives {
		if p.Kind == PrimText && p.Y > lim.Y+1 && p.X < lim.X+lim.W {
			t.Fatalf("inline \\lim should not stack its subscript: %q at y=%v", p.Text, p.Y)
		}
	}
}

func TestAccentsAndDecorations(t *testing.T) {
	l := mustLayout(t, `\hat{x} \bar{y} \vec{v} \tilde{z} \dot{a} \overline{AB} \underline{C}`, false)
	if got := countKind(l, PrimPolyline); got < 4 {
		t.Fatalf("expected hat/vec/tilde decorations as polylines, got %d", got)
	}
	if got := countKind(l, PrimRule); got < 3 {
		t.Fatalf("expected bar/overline/underline rules, got %d", got)
	}
	x := findText(t, l, "x")
	above := false
	for _, p := range l.Primitives {
		if p.Kind == PrimPolyline && p.Points[0][1] < x.Y {
			above = true
		}
	}
	if !above {
		t.Fatal("\\hat should draw above the nucleus")
	}
}

func TestOverUnderSet(t *testing.T) {
	l := mustLayout(t, `\overset{def}{=} \underset{i}{\max}`, true)
	eq := findText(t, l, "=")
	def := findText(t, l, "def")
	if !(def.Y < eq.Y) {
		t.Fatalf("\\overset material belongs above: def=%v eq=%v", def.Y, eq.Y)
	}
	if def.FontSize >= eq.FontSize {
		t.Fatalf("overset material should be script sized: %v vs %v", def.FontSize, eq.FontSize)
	}
}

func TestLargeOperators(t *testing.T) {
	ops := []string{
		`\sum`, `\prod`, `\coprod`, `\int`, `\iint`, `\iiint`, `\oint`,
		`\bigcup`, `\bigcap`, `\bigoplus`, `\bigotimes`,
	}
	for _, op := range ops {
		l := mustLayout(t, op+`_{i=1}^{n} x`, true)
		if got := countKind(l, PrimText); got < 2 {
			t.Fatalf("%s: expected operator and limits, got %d texts", op, got)
		}
	}
}

func TestLargeOperatorLimitsStack(t *testing.T) {
	for _, op := range []string{`\sum`, `\prod`, `\coprod`, `\int`, `\iint`, `\iiint`,
		`\oint`, `\bigcup`, `\bigcap`, `\bigoplus`, `\bigotimes`, `\lim`, `\max`, `\min`, `\sup`, `\inf`} {
		l := mustLayout(t, op+`_{i=1}^{n}`, true)
		// The first primitive is the operator; limits must straddle it.
		var opY float32
		found := false
		for _, p := range l.Primitives {
			if p.Kind == PrimText && p.FontSize >= 16 && !found {
				opY, found = p.Y, true
			}
		}
		if !found {
			t.Fatalf("%s: no operator primitive", op)
		}
		above, below := false, false
		for _, p := range l.Primitives {
			if p.Kind != PrimText || p.FontSize >= 16 {
				continue
			}
			if p.Y < opY {
				above = true
			}
			if p.Y > opY {
				below = true
			}
		}
		if !above || !below {
			t.Fatalf("%s in display style must stack limits above and below (above=%v below=%v)", op, above, below)
		}
	}
}

func TestNoLimitsSwitch(t *testing.T) {
	l := mustLayout(t, `\sum\nolimits_{i=1}^{n}`, true)
	sum := findText(t, l, "∑")
	sup := findText(t, l, "n")
	if sup.X < sum.X+sum.W-1e-3 {
		t.Fatalf("\\nolimits should push the script right of the operator: sum=%v sup=%v", sum, sup)
	}
	l2 := mustLayout(t, `\int\limits_{0}^{1} f`, true)
	op := findText(t, l2, "∫")
	zero := findText(t, l2, "0")
	if zero.Y <= op.Y {
		t.Fatal("\\limits should stack the lower limit below the operator")
	}
}

func TestBinom(t *testing.T) {
	l := mustLayout(t, `\binom{n}{k}`, false)
	if got := countKind(l, PrimPolyline); got != 2 {
		t.Fatalf("\\binom needs two stretched parentheses, got %d", got)
	}
	if got := countKind(l, PrimRule); got != 0 {
		t.Fatalf("\\binom draws no bar, got %d rules", got)
	}
	n := findText(t, l, "n")
	k := findText(t, l, "k")
	if !(n.Y < k.Y) {
		t.Fatalf("binom numerator above denominator: %v %v", n.Y, k.Y)
	}
}

func TestDelimiterStretchThreshold(t *testing.T) {
	// Short content keeps the glyph; tall content switches to vector strokes.
	short := mustLayout(t, `\left( x \right)`, false)
	shortText := false
	for _, p := range short.Primitives {
		if p.Kind == PrimText && p.Text == "(" {
			shortText = true
		}
	}
	if !shortText {
		t.Fatalf("short \\left( should use the glyph, primitives=%v", short.Primitives)
	}
	tall := mustLayout(t, `\left( \frac{a}{b} \right)`, true)
	tallVec := false
	for _, p := range tall.Primitives {
		if p.Kind == PrimPolyline && len(p.Points) > 4 {
			tallVec = true
		}
	}
	if !tallVec {
		t.Fatalf("tall \\left( must stretch vectorially, primitives=%v", tall.Primitives)
	}
	// The stretched paren must cover the fraction height.
	var minY, maxY = float32(math.MaxFloat32), float32(-math.MaxFloat32)
	for _, p := range tall.Primitives {
		if p.Kind == PrimPolyline {
			for _, pt := range p.Points {
				minY = min(minY, pt[1])
				maxY = max(maxY, pt[1])
			}
		}
	}
	if maxY-minY < 1.35*16 {
		t.Fatalf("stretched paren spans only %v", maxY-minY)
	}
}

func TestDelimiterShapes(t *testing.T) {
	srcs := []string{
		`\left( x \right)`, `\left[ x \right]`, `\left\{ x \right\}`,
		`\left| x \right|`, `\left\| x \right\|`,
		`\left\langle x \right\rangle`,
		`\left\lfloor x \right\rfloor`, `\left\lceil x \right\rceil`,
		`\left. x \right.`,
		`\big( \Big[ \bigg\{ \Bigg\langle`,
	}
	for _, src := range srcs {
		l := mustLayout(t, src, true)
		if len(l.Primitives) == 0 {
			t.Fatalf("%q produced no primitives", src)
		}
	}
	// An empty delimiter contributes no drawing.
	l := mustLayout(t, `\left. x \right.`, true)
	if len(l.Primitives) != 1 {
		t.Fatalf("empty delimiters should be invisible, got %v", l.Primitives)
	}
}

func TestSymbolTableCoverage(t *testing.T) {
	total := len(greekLower) + len(greekUpper) + len(binaryOps) + len(relations) +
		len(arrows) + len(ordinals) + len(largeOps) + len(opNames)
	if total < 100 {
		t.Fatalf("symbol table should cover at least 100 commands, got %d", total)
	}
	all := make([]string, 0, total)
	for m := range greekLower {
		all = append(all, `\`+m)
	}
	for m := range greekUpper {
		all = append(all, `\`+m)
	}
	for m := range binaryOps {
		all = append(all, `\`+m)
	}
	for m := range relations {
		all = append(all, `\`+m)
	}
	for m := range arrows {
		all = append(all, `\`+m)
	}
	for m := range ordinals {
		all = append(all, `\`+m)
	}
	for m := range largeOps {
		all = append(all, `\`+m)
	}
	for m := range opNames {
		all = append(all, `\`+m)
	}
	for _, cmd := range all {
		l := LayoutMath(cmd, false, 16, nil)
		if l.Err != "" {
			t.Fatalf("%s reported %q", cmd, l.Err)
		}
		checkInvariants(t, cmd, l)
	}
}

func TestGreekVariants(t *testing.T) {
	l := mustLayout(t, `\varepsilon \varphi \vartheta \varrho \varsigma \epsilon \phi`, false)
	joined := strings.Join(textsOf(l), "")
	for _, w := range []string{"ε", "φ", "ϑ", "ϱ", "ς", "ϵ", "ϕ"} {
		if !strings.Contains(joined, w) {
			t.Fatalf("missing Greek variant %q in %q", w, joined)
		}
	}
}

func TestSpacingCommands(t *testing.T) {
	base := mustLayout(t, `ab`, false)
	thin := mustLayout(t, `a\,b`, false)
	med := mustLayout(t, `a\:b`, false)
	thick := mustLayout(t, `a\;b`, false)
	quad := mustLayout(t, `a\quad b`, false)
	qq := mustLayout(t, `a\qquad b`, false)
	if !(base.Width < thin.Width && thin.Width < med.Width && med.Width < thick.Width) {
		t.Fatalf("thin<med<thick expected: %v %v %v", thin.Width, med.Width, thick.Width)
	}
	if !(thick.Width < quad.Width && quad.Width < qq.Width) {
		t.Fatalf("quad<qquad expected: %v %v", quad.Width, qq.Width)
	}
	if d := float64(qq.Width - quad.Width - 16); math.Abs(d) > 1 {
		t.Fatalf("qquad should add exactly 1em over quad, got %v vs %v", quad.Width, qq.Width)
	}
}

func TestSpacingClasses(t *testing.T) {
	// Relations get thick spaces, binary operators medium ones.
	rel := mustLayout(t, `a=b`, false)
	bin := mustLayout(t, `a+b`, false)
	ord := mustLayout(t, `ab`, false)
	if !(ord.Width < bin.Width && bin.Width < rel.Width) {
		t.Fatalf("expected ord<bin<rel widths, got %v %v %v", ord.Width, bin.Width, rel.Width)
	}
}

func TestOperatorSpacingAtLineStart(t *testing.T) {
	// A leading '-' is a unary sign, so it hugs its operand.
	l := mustLayout(t, `-x`, false)
	minus := findText(t, l, "−")
	x := findText(t, l, "x")
	if math.Abs(float64(minus.X+minus.W-x.X)) > 0.01 {
		t.Fatalf("unary minus should abut its operand: minus ends %v, x starts %v", minus.X+minus.W, x.X)
	}
}

func TestNestedScriptsAndBothOrders(t *testing.T) {
	a := mustLayout(t, `x_i^2`, false)
	b := mustLayout(t, `x^2_i`, false)
	if math.Abs(float64(a.Width-b.Width)) > 0.01 || math.Abs(float64(a.Height-b.Height)) > 0.01 {
		t.Fatalf("x_i^2 and x^2_i should share a layout: %v/%v vs %v/%v", a.Width, a.Height, b.Width, b.Height)
	}
}

func TestInlineVsDisplayScale(t *testing.T) {
	inline := mustLayout(t, `\frac{a}{b}`, false)
	display := mustLayout(t, `\frac{a}{b}`, true)
	if !(display.Height > inline.Height) {
		t.Fatalf("display fractions are taller: %v vs %v", display.Height, inline.Height)
	}
	if !(display.Width > inline.Width) {
		t.Fatalf("display fractions are wider: %v vs %v", display.Width, inline.Width)
	}
}

func TestMalformedInputFallsBack(t *testing.T) {
	cases := []string{
		`\frac{`,
		`\left( x`,
		`\begin{matrix} a`,
		`\sqrt[3{x}`,
		`}{`,
		`\text{unclosed`,
		`^^^`,
		`\`,
		`\frac\frac\frac`,
		`\begin{unknown} x \end{unknown}`,
	}
	for _, src := range cases {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("%q panicked: %v", src, r)
				}
			}()
			l := LayoutMath(src, true, 16, nil)
			checkInvariants(t, src, l)
			if l.Err == "" {
				t.Fatalf("%q should report a syntax error", src)
			}
			if len(l.Primitives) == 0 {
				t.Fatalf("%q must still emit safe fallback primitives", src)
			}
		}()
	}
}

func TestRawFallbackMarksError(t *testing.T) {
	// Input whose recovered AST draws nothing must still echo the source back,
	// flagged so the GUI can render it with an error style.
	for _, src := range []string{`}`, `\end{matrix}`, `\right)`, `&`} {
		l := LayoutMath(src, false, 16, nil)
		checkInvariants(t, src, l)
		if l.Err == "" {
			t.Fatalf("%q should report an error", src)
		}
		if len(l.Primitives) != 1 {
			t.Fatalf("%q: expected one raw fallback primitive, got %v", src, l.Primitives)
		}
		if !l.Primitives[0].IsError || l.Primitives[0].Kind != PrimText {
			t.Fatalf("%q: fallback must be a PrimText marked IsError, got %+v", src, l.Primitives[0])
		}
	}
	// A partially recovered formula keeps normal primitives and only sets Err.
	l := LayoutMath(`\frac{`, false, 16, nil)
	for _, p := range l.Primitives {
		if p.IsError {
			t.Fatalf("recovered layout should not be flagged as raw fallback: %+v", p)
		}
	}
}

func TestUnknownCommandIsTolerated(t *testing.T) {
	l := LayoutMath(`\notarealcommand{x}`, false, 16, nil)
	checkInvariants(t, `\notarealcommand{x}`, l)
	if l.Err == "" {
		t.Fatal("unknown command should be reported")
	}
	if len(textsOf(l)) == 0 {
		t.Fatal("unknown command should still render as text")
	}
}

func TestEmptyInput(t *testing.T) {
	for _, src := range []string{"", "   ", "\n\t "} {
		l := LayoutMath(src, true, 16, nil)
		if l.Err != "" {
			t.Fatalf("%q: unexpected error %q", src, l.Err)
		}
		if len(l.Primitives) != 0 {
			t.Fatalf("%q: expected no primitives, got %v", src, l.Primitives)
		}
		if !(l.Height > 0) {
			t.Fatalf("%q: empty input still needs a line height", src)
		}
		if l.BaselineY != l.Ascent {
			t.Fatalf("%q: BaselineY must equal Ascent", src)
		}
	}
}

func TestDeepNestingIsBounded(t *testing.T) {
	src := strings.Repeat(`\frac{1}{`, 120) + "1" + strings.Repeat("}", 120)
	l := LayoutMath(src, true, 16, nil)
	checkInvariants(t, src, l)
	if l.Err == "" {
		t.Fatal("expected a nesting-limit diagnostic")
	}

	groups := strings.Repeat("{", 300) + "x" + strings.Repeat("}", 300)
	l2 := LayoutMath(groups, true, 16, nil)
	checkInvariants(t, groups, l2)

	lefts := strings.Repeat(`\left(`, 200) + "x" + strings.Repeat(`\right)`, 200)
	l3 := LayoutMath(lefts, true, 16, nil)
	checkInvariants(t, lefts, l3)
}

func TestHugeInputIsBounded(t *testing.T) {
	src := strings.Repeat("x^2 + ", 4000) + "1"
	l := LayoutMath(src, true, 16, nil)
	checkInvariants(t, src, l)
	if l.Width <= 0 {
		t.Fatal("expected a positive width")
	}
}

func TestUnicodePassthrough(t *testing.T) {
	l := mustLayout(t, `α + β = 中文`, false)
	findText(t, l, "α")
	if len(l.Primitives) < 4 {
		t.Fatalf("unicode math should pass through: %v", l.Primitives)
	}
}

func TestDeterministicLayout(t *testing.T) {
	src := `\sum_{k=0}^{n} \binom{n}{k} x^k y^{n-k}`
	first := LayoutMath(src, true, 16, nil)
	for i := 0; i < 4; i++ {
		again := LayoutMath(src, true, 16, nil)
		if !reflect.DeepEqual(first, again) {
			t.Fatal("layout must be deterministic")
		}
	}
}

// doubleMeasurer proves LayoutMath honours a caller supplied TextMeasurer.
type doubleMeasurer struct{ DefaultMeasurer }

func (d doubleMeasurer) Measure(text string, size float32, st StyleKind) (float32, float32, float32) {
	w, a, desc := d.DefaultMeasurer.Measure(text, size, st)
	return w * 2, a, desc
}

func TestCustomMeasurerIsUsed(t *testing.T) {
	src := `abc + \frac{d}{e}`
	base := LayoutMath(src, false, 16, nil)
	wide := LayoutMath(src, false, 16, doubleMeasurer{})
	checkInvariants(t, src, wide)
	if !(wide.Width > base.Width*1.5) {
		t.Fatalf("custom measurer should widen the layout: base=%v wide=%v", base.Width, wide.Width)
	}
}

func TestZeroAndNegativeSizes(t *testing.T) {
	for _, size := range []float32{0, -3, float32(math.NaN()), float32(math.Inf(1))} {
		l := LayoutMath(`x^2`, false, size, nil)
		checkInvariants(t, `x^2`, l)
		if !(l.Width > 0 && l.Height > 0) {
			t.Fatalf("size %v: degenerate layout %v/%v", size, l.Width, l.Height)
		}
	}
}

// badMeasurer returns garbage to prove metrics are sanitised.
type badMeasurer struct{}

func (badMeasurer) Measure(string, float32, StyleKind) (float32, float32, float32) {
	return float32(math.NaN()), float32(math.Inf(1)), -5
}

func TestBrokenMeasurerIsSanitised(t *testing.T) {
	l := LayoutMath(`\frac{a}{b} + \sqrt{x}`, true, 16, badMeasurer{})
	checkInvariants(t, `\frac{a}{b} + \sqrt{x}`, l)
	if !(l.Width > 0 && l.Height > 0) {
		t.Fatalf("sanitised layout must stay drawable: %v/%v", l.Width, l.Height)
	}
}

func TestNilMeasurerFallsBack(t *testing.T) {
	a := LayoutMath(`x+y`, false, 16, nil)
	b := LayoutMath(`x+y`, false, 16, DefaultMeasurer{})
	if !reflect.DeepEqual(a, b) {
		t.Fatal("nil measurer must behave like DefaultMeasurer")
	}
}

func TestDocumentsFromRealPapers(t *testing.T) {
	docs := []string{
		`E = mc^2`,
		`\nabla \cdot \vec{E} = \frac{\rho}{\varepsilon_0}`,
		`\nabla \times \vec{B} = \mu_0 \vec{J} + \mu_0 \varepsilon_0 \frac{\partial \vec{E}}{\partial t}`,
		`\hat{H}\psi = E\psi`,
		`\Delta x \Delta p \geq \frac{\hbar}{2}`,
		`\mathcal{L} = \frac{1}{2} m \dot{x}^2 - V(x)`,
		`P(A \mid B) = \frac{P(B \mid A) P(A)}{P(B)}`,
		`\mathcal{O}(n \log n)`,
		`\int_0^1 x^\alpha (1-x)^\beta \, dx = \frac{\Gamma(\alpha+1)\Gamma(\beta+1)}{\Gamma(\alpha+\beta+2)}`,
		`\begin{pmatrix} 1 & 0 \\ 0 & 1 \end{pmatrix} \begin{bmatrix} a \\ b \end{bmatrix}`,
		`\sum_{k=1}^{\infty} \frac{1}{k^s} = \prod_p \frac{1}{1-p^{-s}}`,
		`f(x) = \begin{cases} 1 & x \in \mathbb{Q} \\ 0 & \text{otherwise} \end{cases}`,
		`\left\| A \right\|_2 = \sqrt{\lambda_{\max}(A^T A)}`,
		`\lim_{n \to \infty} \left(1 + \frac{1}{n}\right)^n = e`,
		`\frac{d}{dx}\left[\int_a^x f(t)\,dt\right] = f(x)`,
		`\log_{b} x = \frac{\ln x}{\ln b}`,
		`\forall \epsilon > 0, \exists \delta > 0 : |x - x_0| < \delta \implies |f(x) - L| < \epsilon`,
		`\begin{aligned} u_t &= u_{xx} \\ u(0,t) &= 0 \end{aligned}`,
		`\frac{\partial^2 u}{\partial t^2} = c^2 \nabla^2 u`,
		`\mathbf{J} = \sigma \mathbf{E}`,
		`\binom{n}{k} = \frac{n!}{k!(n-k)!}`,
		`\mathbb{E}[X] = \sum_{i} x_i p_i`,
		`\sqrt[n]{a b}`,
		`\overrightarrow{AB}`,
	}
	for _, src := range docs {
		l := LayoutMath(src, true, 16, nil)
		checkInvariants(t, src, l)
		if l.Width <= 0 {
			t.Fatalf("%q: expected a positive width", src)
		}
	}
	for _, src := range docs {
		l := LayoutMath(src, false, 16, nil)
		checkInvariants(t, src, l)
	}
}

func TestStyleAndKindStrings(t *testing.T) {
	for s := StyleRoman; s <= StyleSymbol; s++ {
		if s.String() == "" {
			t.Fatalf("style %d has no name", s)
		}
	}
	for k := PrimText; k <= PrimPolyline; k++ {
		if k.String() == "" {
			t.Fatalf("kind %d has no name", k)
		}
	}
}
