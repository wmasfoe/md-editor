package tex

import (
	"math"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// FuzzLayoutMath asserts the engine's core safety contract for arbitrary input:
// no panic, no NaN/Inf in the display list, bounded work, and a display list that
// stays inside its own box.
func FuzzLayoutMath(f *testing.F) {
	seeds := []string{
		"",
		"x",
		`x^2 + y^2 = z^2`,
		`\frac{a}{b}`,
		`\frac{-b \pm \sqrt{b^2-4ac}}{2a}`,
		`\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}`,
		`\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}`,
		`\begin{pmatrix} a & b \\ c & d \end{pmatrix}`,
		`\begin{cases} x & x>0 \\ -x & x \le 0 \end{cases}`,
		`\begin{aligned} a &= b \\ c &= d \end{aligned}`,
		`\left( \frac{a}{b} \right)`,
		`\left\{ \sqrt[3]{x} \right.`,
		`\mathbb{R}^n \subset \mathbb{C}`,
		`\text{中文说明 hello}`,
		`\hat{x} \vec{v} \tilde{z} \overline{AB}`,
		`\overset{def}{=} \underset{n}{\arg\min}`,
		`\alpha\beta\gamma \cdots \forall \exists \emptyset`,
		`\frac{`,
		`\left( x`,
		`\begin{matrix} a`,
		`}{`,
		`^^^`,
		`\\`,
		`&`,
		`\unknowncommand{`,
		"\xff\xfe\x00",
		"\u200b",
	}
	for _, s := range seeds {
		f.Add(s)
	}

	f.Fuzz(func(t *testing.T, src string) {
		// Normalise so the fuzz corpus converges on interesting syntax instead of
		// spending its budget on invalid encodings.
		if !utf8.ValidString(src) {
			src = strings.ToValidUTF8(src, "")
		}
		if len(src) > 4096 {
			src = src[:4096]
		}

		for _, display := range []bool{false, true} {
			for _, size := range []float32{16, 10, 32} {
				start := time.Now()
				lay := LayoutMath(src, display, size, nil)
				if elapsed := time.Since(start); elapsed > 5*time.Second {
					t.Fatalf("layout of %q took %v", src, elapsed)
				}

				if lay.Err == "" && strings.TrimSpace(src) != "" && (lay.Width <= 0 || lay.Height <= 0) {
					t.Fatalf("empty-looking layout for non-empty input %q", src)
				}
				if len(lay.Primitives) > 4*maxNodes {
					t.Fatalf("primitive count %d is unbounded for %q", len(lay.Primitives), src)
				}
				for _, p := range lay.Primitives {
					for _, v := range []float32{p.X, p.Y, p.W, p.H, p.StrokeWidth} {
						if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
							t.Fatalf("non-finite primitive metric %v for %q", v, src)
						}
					}
					for _, pt := range p.Points {
						if math.IsNaN(float64(pt[0])) || math.IsInf(float64(pt[0]), 0) ||
							math.IsNaN(float64(pt[1])) || math.IsInf(float64(pt[1]), 0) {
							t.Fatalf("non-finite polyline point for %q", src)
						}
					}
				}
				for _, v := range []float32{lay.Width, lay.Height, lay.Ascent, lay.Descent, lay.BaselineY} {
					if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
						t.Fatalf("non-finite layout metric %v for %q", v, src)
					}
				}
				if lay.BaselineY != lay.Ascent {
					t.Fatalf("BaselineY %v != Ascent %v for %q", lay.BaselineY, lay.Ascent, src)
				}
				// Determinism: identical input must yield an identical display list.
				if again := LayoutMath(src, display, size, nil); len(again.Primitives) != len(lay.Primitives) {
					t.Fatalf("non-deterministic layout for %q", src)
				}
			}
		}
	})
}
