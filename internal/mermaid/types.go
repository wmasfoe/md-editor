// Package mermaid is Inkpoint's self-contained Mermaid layout engine.
//
// It parses a deliberately frozen subset of Mermaid syntax and turns it into a
// flat, painter-friendly vector Scene. Primitives carry no colours, only
// ColorRole values, so switching between the light and dark theme re-paints a
// cached Scene without re-running layout.
//
// The package is [零 UI]: it imports the Go standard library only and never
// touches MyGo, CGO or the network. Every entry point is total — malformed input
// yields a readable error card instead of a panic — and every emitted coordinate
// is finite.
//
// Layout pipeline:
//
//	source ──detect──▶ flowchart│sequence│state│pie ──layout──▶ Scene
//
// Scenes are emitted in paint order: group backgrounds first, then edges and
// arrowheads, then edge labels, and finally nodes, so a renderer can stroke the
// slice in order without extra sorting.
package mermaid

import (
	"math"
	"strings"
)

// defaultFontSize is used when a caller passes a non-positive or non-finite
// baseFontSize.
const defaultFontSize float32 = 14

// TextMeasurer measures one line of text. Inkpoint injects a real text shaper
// (CJK-aware, platform font metrics) in the editor; tests and headless callers
// use DefaultMeasurer. Implementations must return finite, non-negative values;
// the layout engine sanitises whatever it receives.
type TextMeasurer interface {
	Measure(text string, fontSize float32, bold bool) (width, height float32)
}

// DefaultMeasurer provides CJK-aware fallback text sizing. It approximates
// advance widths from rune classes (narrow Latin, wide CJK/emoji, digits), which
// is accurate enough for layout without a font backend.
type DefaultMeasurer struct{}

// Measure implements TextMeasurer.
func (DefaultMeasurer) Measure(text string, fontSize float32, bold bool) (float32, float32) {
	if !(fontSize > 0) || math.IsInf(float64(fontSize), 0) {
		fontSize = defaultFontSize
	}
	var maxW, cur float32
	lines := 1
	for _, r := range text {
		switch r {
		case '\n':
			lines++
			if cur > maxW {
				maxW = cur
			}
			cur = 0
			continue
		case '\r':
			continue
		}
		cur += fallbackAdvance(r, fontSize)
	}
	if cur > maxW {
		maxW = cur
	}
	if bold {
		maxW *= 1.06
	}
	return maxW, fontSize * 1.32 * float32(lines)
}

// fallbackAdvance estimates the advance width of a single rune in em fractions.
func fallbackAdvance(r rune, fs float32) float32 {
	switch r {
	case ' ', '\u00a0':
		return fs * 0.28
	case '\t':
		return fs * 1.68
	}
	if r < 0x80 {
		switch {
		case strings.ContainsRune("iljtfrI.,;:'|!`", r):
			return fs * 0.30
		case strings.ContainsRune("mwMW@%&", r):
			return fs * 0.86
		case r >= 'A' && r <= 'Z':
			return fs * 0.66
		case r >= '0' && r <= '9':
			return fs * 0.56
		default:
			return fs * 0.53
		}
	}
	if isWideRune(r) {
		return fs * 1.0
	}
	return fs * 0.62
}

// isWideRune reports whether r belongs to a full-width (CJK-style) block.
func isWideRune(r rune) bool {
	switch {
	case r >= 0x1100 && r <= 0x115F, // Hangul Jamo
		r >= 0x2E80 && r <= 0x303E, // CJK radicals, punctuation
		r >= 0x3041 && r <= 0x33FF, // Hiragana, Katakana, CJK compatibility
		r >= 0x3400 && r <= 0x4DBF, // CJK ext A
		r >= 0x4E00 && r <= 0x9FFF, // CJK unified
		r >= 0xA000 && r <= 0xA4CF, // Yi
		r >= 0xAC00 && r <= 0xD7A3, // Hangul syllables
		r >= 0xF900 && r <= 0xFAFF, // CJK compatibility ideographs
		r >= 0xFE30 && r <= 0xFE4F, // CJK compatibility forms
		r >= 0xFF00 && r <= 0xFF60, // Full-width forms
		r >= 0xFFE0 && r <= 0xFFE6,
		r >= 0x1F300 && r <= 0x1FAFF, // emoji
		r >= 0x20000 && r <= 0x3FFFD: // CJK ext B+
		return true
	}
	return false
}

// DiagramKind identifies the parsed Mermaid diagram family.
type DiagramKind uint8

const (
	KindUnknown DiagramKind = iota
	KindFlowchart
	KindSequence
	KindState
	KindPie
)

// String returns the Mermaid header keyword for k.
func (k DiagramKind) String() string {
	switch k {
	case KindFlowchart:
		return "flowchart"
	case KindSequence:
		return "sequenceDiagram"
	case KindState:
		return "stateDiagram"
	case KindPie:
		return "pie"
	default:
		return "unknown"
	}
}

// ColorRole decouples layout from light/dark theme colors so theme toggles
// re-paint a cached Scene with zero re-layout.
type ColorRole uint8

const (
	RoleNone ColorRole = iota
	RoleCanvasBg
	RoleNodeFill
	RoleNodeStroke
	RoleNodeText
	RoleAccentFill
	RoleAccentStroke
	RoleSubgraphFill
	RoleSubgraphStroke
	RoleSubgraphTitle
	RoleEdgeStroke
	RoleEdgeLabelBg
	RoleEdgeLabelText
	RoleNoteFill
	RoleNoteStroke
	RoleNoteText
	RoleLifeline
	RoleErrorFill
	RoleErrorStroke
	RoleErrorText
	RolePie1
	RolePie2
	RolePie3
	RolePie4
	RolePie5
	RolePie6
	RolePie7
	RolePie8
)

// ShapeKind is the primitive silhouette a renderer must stroke or fill.
type ShapeKind uint8

const (
	ShapeRect ShapeKind = iota
	ShapeRoundRect
	ShapeDiamond  // uses Points (4 vertices)
	ShapeCircle   // X,Y,W,H bounding box (or Radius)
	ShapeLine     // X,Y -> W,H as (x0,y0)->(x1,y1), OR use Points[0..1]
	ShapePolyline // open stroked polyline (Points)
	ShapePolygon  // closed filled/stroked polygon (Points: arrowheads, diamonds, pie slices)
	ShapeText     // positioned text at X,Y (if AlignCenter, centered inside [X, X+W] x [Y, Y+H])
)

// Primitive is one painter instruction. RoleNone means "do not paint that
// channel"; a zero StrokeWidth means the renderer default.
type Primitive struct {
	Kind        ShapeKind
	X, Y, W, H  float32
	Radius      float32
	Points      [][2]float32
	Dashed      bool
	StrokeWidth float32
	FillRole    ColorRole
	StrokeRole  ColorRole
	TextRole    ColorRole
	Text        string
	FontSize    float32
	Bold        bool
	AlignCenter bool
}

// Scene is the platform-independent vector diagram emitted by Layout.
type Scene struct {
	Kind       DiagramKind
	Width      float32
	Height     float32
	Primitives []Primitive
	Err        string // non-empty if unsupported or syntax error (still emits readable error card)
}
