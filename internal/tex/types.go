// Package tex implements an independently developed LaTeX math typesetting
// engine written in pure Go. It parses a TeX math fragment into an AST, lays it
// out with a small TeX-like box model, and emits a platform independent vector
// display list.
//
// The package is [零 UI]: it imports only the Go standard library, never
// references the mygo GUI packages, and never uses cgo. Font metrics are
// supplied by the caller through TextMeasurer; a GUI front end passes a
// ui.ShapeText based measurer, a PDF exporter passes its embedded font tables.
// All glyphs, rules, radicals, and stretchy delimiters are therefore painted by
// the caller with its own text and vector primitives, so no third-party font or
// rendering code is vendored here.
package tex

import (
	"fmt"
	"math"
	"strings"
)

// StyleKind selects the font face a text primitive should be shaped with.
type StyleKind uint8

const (
	// StyleRoman is the upright text face, used for digits, function names and
	// binary/relation operators.
	StyleRoman StyleKind = iota
	// StyleMathItalic is the math italic face used for variables.
	StyleMathItalic
	// StyleBold is the bold math face.
	StyleBold
	// StyleMono is the typewriter face.
	StyleMono
	// StyleBlackboard is the double-struck face used for number sets.
	StyleBlackboard
	// StyleCalligraphic is the script/calligraphic face.
	StyleCalligraphic
	// StyleSymbol is a symbol fallback face used for large operators, arrows
	// and geometric glyphs that regular text faces usually lack.
	StyleSymbol
)

// String returns a stable debug name for the style.
func (s StyleKind) String() string {
	switch s {
	case StyleRoman:
		return "roman"
	case StyleMathItalic:
		return "math-italic"
	case StyleBold:
		return "bold"
	case StyleMono:
		return "mono"
	case StyleBlackboard:
		return "blackboard"
	case StyleCalligraphic:
		return "calligraphic"
	case StyleSymbol:
		return "symbol"
	default:
		return fmt.Sprintf("style-%d", uint8(s))
	}
}

// TextMeasurer lets GUI (ui.ShapeText) or PDF export supply exact font metrics.
// width is the advance width, ascent the distance above the baseline and
// descent the distance below it, all in the same unit as fontSize.
type TextMeasurer interface {
	Measure(text string, fontSize float32, st StyleKind) (width, ascent, descent float32)
}

// Fallback metric ratios used by DefaultMeasurer and whenever a caller supplied
// measurer returns degenerate values.
const (
	fallbackAscentRatio  = 0.76
	fallbackDescentRatio = 0.24
)

// DefaultMeasurer provides deterministic zero-dependency fallback metrics.
// It approximates a Times-like face using per-rune advance classes so layouts
// stay stable across platforms and in unit tests.
type DefaultMeasurer struct{}

// Measure implements TextMeasurer.
func (DefaultMeasurer) Measure(text string, fontSize float32, st StyleKind) (width, ascent, descent float32) {
	if !(fontSize > 0) || math.IsInf(float64(fontSize), 0) {
		fontSize = defaultFontSize
	}
	var units float32
	for _, r := range text {
		units += runeWidthUnits(r, st)
	}
	width = units * fontSize
	ascent = fallbackAscentRatio * fontSize
	descent = fallbackDescentRatio * fontSize
	return width, ascent, descent
}

// runeWidthUnits returns the advance of one rune in multiples of the font size.
func runeWidthUnits(r rune, st StyleKind) float32 {
	if r == '\u200b' || r == '\u200c' || r == '\u200d' || r == '\ufeff' {
		return 0
	}
	if isCombiningRune(r) {
		return 0
	}
	if isWideRune(r) {
		// CJK and full-width glyphs occupy a full em.
		return 1.0
	}
	base := narrowRuneUnits(r)
	if base == 0 {
		return 0
	}
	switch st {
	case StyleBold:
		base *= 1.055
	case StyleMono:
		base = 0.6
	case StyleBlackboard:
		base *= 1.05
	case StyleCalligraphic:
		base *= 1.02
	case StyleSymbol:
		base *= 1.0
	case StyleMathItalic:
		base *= 1.0
	}
	return base
}

// narrowRuneUnits classifies Latin/ASCII-ish glyph widths.
func narrowRuneUnits(r rune) float32 {
	switch {
	case r >= '0' && r <= '9':
		return 0.5
	case r >= 'A' && r <= 'Z':
		switch r {
		case 'I':
			return 0.33
		case 'J':
			return 0.5
		case 'M':
			return 0.83
		case 'W':
			return 0.94
		}
		return 0.66
	case r >= 'a' && r <= 'z':
		switch r {
		case 'i', 'l', 'j':
			return 0.26
		case 'f', 't', 'r':
			return 0.33
		case 'm':
			return 0.78
		case 'w':
			return 0.72
		}
		return 0.5
	case r == '\u2212': // minus
		return 0.6
	case r >= 0x370 && r <= 0x3FF: // Greek block
		return 0.55
	case r >= 0x2200 && r <= 0x22FF: // mathematical operators
		return 0.72
	case r >= 0x2A00 && r <= 0x2AFF: // supplemental operators
		return 0.85
	case r >= 0x2900 && r <= 0x297F: // supplemental arrows
		return 0.9
	case r >= 0x1D400 && r <= 0x1D7FF: // math alphanumerics
		return 0.6
	case r == ' ' || r == '\u00a0':
		return 0.25
	case r == '.' || r == ',' || r == ';' || r == ':' || r == '\'':
		return 0.25
	case r == '!' || r == '|' || r == 'i':
		return 0.28
	case r >= '!' && r <= '/':
		return 0.45
	}
	return 0.5
}

// isCombiningRune reports zero-width combining marks.
func isCombiningRune(r rune) bool {
	return (r >= 0x0300 && r <= 0x036F) || (r >= 0x1AB0 && r <= 0x1AFF) ||
		(r >= 0x20D0 && r <= 0x20FF) || (r >= 0xD800 && r <= 0xDFFF)
}

// isWideRune reports East-Asian wide glyph ranges without importing
// golang.org/x/text.
func isWideRune(r rune) bool {
	switch {
	case r >= 0x1100 && r <= 0x115F:
		return true
	case r >= 0x2E80 && r <= 0x303E:
		return true
	case r >= 0x3041 && r <= 0x33FF:
		return true
	case r >= 0x3400 && r <= 0x4DBF:
		return true
	case r >= 0x4E00 && r <= 0x9FFF:
		return true
	case r >= 0xA000 && r <= 0xA4CF:
		return true
	case r >= 0xA960 && r <= 0xA97F:
		return true
	case r >= 0xAC00 && r <= 0xD7A3:
		return true
	case r >= 0xF900 && r <= 0xFAFF:
		return true
	case r >= 0xFE10 && r <= 0xFE4F:
		return true
	case r >= 0xFF00 && r <= 0xFF60:
		return true
	case r >= 0xFFE0 && r <= 0xFFE6:
		return true
	case r >= 0x1F300 && r <= 0x1F9FF:
		return true
	case r >= 0x20000 && r <= 0x3FFFD:
		return true
	}
	return false
}

// PrimitiveKind classifies one drawing instruction.
type PrimitiveKind uint8

const (
	// PrimText draws Text with the caller's text backend at (X, Y) using
	// FontSize and Style. X is the pen position (left edge) and Y the baseline.
	PrimText PrimitiveKind = iota
	// PrimRule fills the rectangle (X, Y, W, H). It is used for fraction bars,
	// vincula, over/underlines and dotted accents. X, Y is the top-left corner.
	PrimRule
	// PrimPolyline strokes the open polyline Points with StrokeWidth. It is used
	// for radicals, arrows and stretchy delimiters.
	PrimPolyline
)

// String returns a stable debug name for the primitive kind.
func (k PrimitiveKind) String() string {
	switch k {
	case PrimText:
		return "text"
	case PrimRule:
		return "rule"
	case PrimPolyline:
		return "polyline"
	default:
		return fmt.Sprintf("prim-%d", uint8(k))
	}
}

// Primitive is one positioned vector/text drawing instruction relative to (0, 0).
// Coordinates are y-down: the origin is the top-left corner of the layout box.
//
// The fields mean different things per Kind:
//   - PrimText: X, Y is the pen origin (left edge, baseline); W is the advance
//     width and H the line box height (own ascent + descent).
//   - PrimRule: X, Y is the top-left corner of the filled rectangle.
//   - PrimPolyline: Points are absolute coordinates and StrokeWidth is centred
//     on the path, so a stroked outline may reach StrokeWidth/2 past Points.
type Primitive struct {
	Kind        PrimitiveKind
	X, Y, W, H  float32
	Text        string
	FontSize    float32
	Style       StyleKind
	Points      [][2]float32 // for PrimPolyline
	StrokeWidth float32      // for PrimPolyline
	IsError     bool         // true when rendering raw fallback on syntax error
}

// Layout is the platform-independent display list emitted by LayoutMath.
// All Primitive coordinates lie inside [0, Width] x [0, Height], with
// BaselineY == Ascent.
type Layout struct {
	Width, Height   float32
	Ascent, Descent float32
	BaselineY       float32
	Primitives      []Primitive
	Err             string // non-empty if input had syntax errors (still produces safe fallback Primitives)
}

// Engine tuning constants.
const (
	// defaultFontSize is used when the caller passes a non-positive base size.
	defaultFontSize float32 = 16
	// maxNestingDepth bounds recursive group/atom nesting so hostile input
	// cannot exhaust the goroutine stack.
	maxNestingDepth = 64
	// maxNodes bounds the AST size so layout time stays bounded.
	maxNodes = 20000
	// maxTokens bounds the token stream for the same reason.
	maxTokens = 200000
	// maxFallbackRunes bounds the raw text echoed back on catastrophic errors.
	maxFallbackRunes = 512
	// mathAxisRatio is the height of the math axis above the baseline, in em.
	mathAxisRatio float32 = 0.25
	// scriptScale is the font scale of first level super/subscripts.
	scriptScale float32 = 0.72
	// scriptScriptScale is the font scale of second and deeper scripts.
	scriptScriptScale float32 = 0.55
	// minFontSize keeps deeply nested scripts renderable.
	minFontSize float32 = 1
	// ruleRatio is the vinculum/fraction bar thickness in em.
	ruleRatio float32 = 0.055
	// stretchThreshold (in multiples of the caller base size) above which
	// delimiters switch from glyphs to stretched vector polylines.
	stretchThreshold float32 = 1.35
	// mu is one eighteenth of an em, the TeX math space unit.
	muUnit float32 = 1.0 / 18.0
)

// LayoutMath parses and lays out LaTeX math (inline when display==false, block
// when display==true). It never panics on any input; malformed TeX produces a
// readable fallback with Err set.
func LayoutMath(src string, display bool, baseFontSize float32, m TextMeasurer) (out Layout) {
	if m == nil {
		m = DefaultMeasurer{}
	}
	if !(baseFontSize > 0) || math.IsInf(float64(baseFontSize), 0) {
		baseFontSize = defaultFontSize
	}
	eng := &engine{src: src, display: display, base: baseFontSize, m: m}
	defer func() {
		if r := recover(); r != nil {
			out = eng.fallback(fmt.Sprintf("math layout recovered from panic: %v", r))
		}
	}()
	return eng.run()
}

// engine carries one LayoutMath invocation.
type engine struct {
	src     string
	display bool
	base    float32
	m       TextMeasurer
}

// run lexes, parses and lays out the source, degrading gracefully on errors.
func (e *engine) run() (out Layout) {
	toks, lexErrs := lex(e.src)
	p := newParser(toks)
	root := p.parseDocument()
	le := &lengine{base: e.base, m: e.m, display: e.display}
	lay := le.finish(le.layoutNode(root, le.rootCtx()))

	errs := make([]string, 0, len(lexErrs)+len(p.errs))
	errs = append(errs, lexErrs...)
	errs = append(errs, p.errs...)
	if len(errs) > 0 {
		lay.Err = strings.Join(errs, "; ")
	}
	if len(lay.Primitives) == 0 && lay.Width <= 0 && strings.TrimSpace(e.src) != "" {
		return e.fallback(lay.Err)
	}
	return lay
}

// fallback renders the raw source as one plain text primitive so callers always
// have something safe and readable to paint.
func (e *engine) fallback(msg string) Layout {
	runes := []rune(strings.TrimSpace(e.src))
	truncated := false
	if len(runes) > maxFallbackRunes {
		runes = append(runes[:maxFallbackRunes], '…')
		truncated = true
	}
	text := string(runes)
	if text == "" {
		text = "?"
	}
	if msg == "" {
		msg = "empty math layout"
	}
	if truncated {
		msg += "; source truncated for fallback rendering"
	}

	w, asc, desc := measureWith(e.m, text, e.base, StyleRoman)
	if err := sanitizeFloat(w); err {
		return Layout{Width: e.base, Height: e.base, Ascent: fallbackAscentRatio * e.base, Descent: fallbackDescentRatio * e.base, BaselineY: fallbackAscentRatio * e.base, Err: msg + "; measurement failed"}
	}
	lay := Layout{
		Width:     w,
		Ascent:    asc,
		Descent:   desc,
		Height:    asc + desc,
		BaselineY: asc,
		Err:       msg,
		Primitives: []Primitive{{
			Kind:     PrimText,
			X:        0,
			Y:        asc,
			W:        w,
			H:        asc + desc,
			Text:     text,
			FontSize: e.base,
			Style:    StyleRoman,
			IsError:  true,
		}},
	}
	if lay.Width <= 0 {
		lay.Width = e.base * 0.5
	}
	return lay
}

// measureWith measures text through m and repairs degenerate metrics.
func measureWith(m TextMeasurer, text string, size float32, st StyleKind) (w, asc, desc float32) {
	if text == "" {
		return 0, 0, 0
	}
	w, asc, desc = m.Measure(text, size, st)
	if sanitizeFloat(w) {
		w = 0
	}
	if sanitizeFloat(asc) {
		asc = 0
	}
	if sanitizeFloat(desc) {
		desc = 0
	}
	if w < 0 {
		w = 0
	}
	if asc < 0 {
		asc = 0
	}
	if desc < 0 {
		desc = 0
	}
	if asc == 0 && desc == 0 {
		asc = fallbackAscentRatio * size
		desc = fallbackDescentRatio * size
	} else if asc == 0 {
		asc = fallbackAscentRatio * size
	}
	if w == 0 {
		w = float32(len([]rune(text))) * 0.5 * size
	}
	return w, asc, desc
}

// sanitizeFloat reports whether v is NaN or infinite and must be replaced.
func sanitizeFloat(v float32) bool {
	if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
		return true
	}
	return false
}

// san replaces NaN/Inf with 0 so no display list can leak invalid numbers.
func san(v float32) float32 {
	if sanitizeFloat(v) {
		return 0
	}
	return v
}
