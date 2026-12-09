package pdf

import (
	"html"
	"strconv"
	"strings"

	"github.com/wmasfoe/md-editor/internal/mermaid"
	"github.com/wmasfoe/md-editor/internal/tex"
)

// svgEscape escapes text for SVG character data and attribute values.
func svgEscape(s string) string { return html.EscapeString(s) }

// svgNum formats a coordinate compactly and safely (no NaN/Inf, no exponent).
func svgNum(v float32) string {
	if !finite(v) {
		v = 0
	}
	s := strconv.FormatFloat(float64(v), 'f', 2, 32)
	s = strings.TrimRight(s, "0")
	s = strings.TrimRight(s, ".")
	if s == "" || s == "-0" || s == "-" {
		return "0"
	}
	return s
}

// mathFontFamily returns the SVG font-family list for a tex style.
func mathFontFamily(st tex.StyleKind) string {
	switch st {
	case tex.StyleMono:
		return "'SF Mono','DejaVu Sans Mono',Menlo,Consolas,monospace"
	case tex.StyleBlackboard, tex.StyleSymbol:
		return "'STIX Two Math','Cambria Math','Latin Modern Math',serif"
	case tex.StyleCalligraphic:
		return "'Apple Chancery','Zapf Chancery','STIX Two Text',serif"
	default:
		return "'Times New Roman','STIX Two Text','Songti SC','Noto Serif CJK SC',serif"
	}
}

// mathFontStyleAndWeight maps a tex style onto CSS font-style/font-weight.
func mathFontStyleAndWeight(st tex.StyleKind) (style, weight string) {
	switch st {
	case tex.StyleMathItalic, tex.StyleCalligraphic:
		return "italic", ""
	case tex.StyleBold:
		return "", "700"
	default:
		return "", ""
	}
}

// mathPaint returns the fill paint of one tex primitive.
func mathPaint(p *tex.Primitive, pal *docPalette) string {
	if p.IsError {
		return pal.MathErrorText.Hex()
	}
	return "currentColor"
}

// RenderMathSVG renders a single LaTeX math expression to standalone <svg>.
// Reused by ExportHTML and exposed for MCP inkpoint_render_diagram tool.
//
// The output is a nested, JS-free vector drawing that inherits the surrounding
// text color through fill="currentColor", so it reads correctly in both themes.
// Malformed TeX never panics: the engine emits a readable fallback and the
// error is reported both in errMsg and as an SVG <title>.
func RenderMathSVG(expr string, display bool, fontSize float32, theme ThemeMode) (svg string, errMsg string) {
	if !finite(fontSize) || fontSize <= 0 {
		fontSize = 16
	}
	pal := paletteFor(theme)
	lay := tex.LayoutMath(expr, display, fontSize, tex.DefaultMeasurer{})

	const pad = 1.5
	w := max32(lay.Width, 1) + 2*pad
	h := max32(lay.Height, 1) + 2*pad

	var b strings.Builder
	b.Grow(1024)
	class := "ink-math"
	align := ""
	if display {
		class = "ink-math ink-math-display"
	} else {
		// Inline SVG sits on the baseline; shift it down so the formula's own
		// baseline lands on the text baseline.
		shift := max32(lay.Height-lay.BaselineY, 0) + pad
		align = ` style="vertical-align:-` + svgNum(shift) + `px"`
	}
	b.WriteString(`<svg xmlns="http://www.w3.org/2000/svg" class="` + class + `" role="img"
`)
	b.WriteString(`  width="` + svgNum(w) + `" height="` + svgNum(h) + `" viewBox="0 0 ` + svgNum(w) + ` ` + svgNum(h) + `"` + align + ` data-display="` + strconv.FormatBool(display) + `">` + "\n")

	title := strings.TrimSpace(expr)
	if lay.Err != "" {
		errMsg = lay.Err
		b.WriteString(`  <title>` + svgEscape(title) + ` (LaTeX 解析失败: ` + svgEscape(lay.Err) + `)</title>` + "\n")
	} else if title != "" {
		b.WriteString(`  <title>` + svgEscape(title) + `</title>` + "\n")
	}
	b.WriteString(`  <g transform="translate(` + svgNum(pad) + `,` + svgNum(pad) + `)">` + "\n")
	for i := range lay.Primitives {
		p := &lay.Primitives[i]
		switch p.Kind {
		case tex.PrimText:
			if p.Text == "" {
				continue
			}
			style, weight := mathFontStyleAndWeight(p.Style)
			b.WriteString(`    <text x="` + svgNum(p.X) + `" y="` + svgNum(p.Y) + `"`)
			b.WriteString(` font-size="` + svgNum(max32(p.FontSize, 0.5)) + `"`)
			if style != "" {
				b.WriteString(` font-style="` + style + `"`)
			}
			if weight != "" {
				b.WriteString(` font-weight="` + weight + `"`)
			}
			b.WriteString(` font-family="` + mathFontFamily(p.Style) + `"`)
			b.WriteString(` fill="` + mathPaint(p, pal) + `" xml:space="preserve">`)
			b.WriteString(svgEscape(p.Text))
			b.WriteString(`</text>` + "\n")
		case tex.PrimRule:
			rh := max32(p.H, 0.4)
			b.WriteString(`    <rect x="` + svgNum(p.X) + `" y="` + svgNum(p.Y) + `" width="` + svgNum(max32(p.W, 0.2)) +
				`" height="` + svgNum(rh) + `" fill="` + mathPaint(p, pal) + `"/>` + "\n")
		case tex.PrimPolyline:
			if len(p.Points) < 2 {
				continue
			}
			var pts strings.Builder
			for j, pt := range p.Points {
				if j > 0 {
					pts.WriteByte(' ')
				}
				pts.WriteString(svgNum(pt[0]))
				pts.WriteByte(',')
				pts.WriteString(svgNum(pt[1]))
			}
			b.WriteString(`    <polyline points="` + pts.String() + `" fill="none" stroke="` + mathPaint(p, pal) +
				`" stroke-width="` + svgNum(max32(p.StrokeWidth, 0.5)) +
				`" stroke-linecap="round" stroke-linejoin="round"/>` + "\n")
		}
	}
	b.WriteString(`  </g>` + "\n")
	b.WriteString(`</svg>` + "\n")
	return b.String(), errMsg
}

// svgPaint returns the SVG paint value of a color role; an empty string means
// the channel must not be painted.
func svgPaint(role mermaid.ColorRole, theme ThemeMode) string {
	if role == mermaid.RoleNone {
		return ""
	}
	if theme == ThemeAuto {
		return cssVarFor(role)
	}
	return mermaidRoleRGB(role, paletteFor(theme)).Hex()
}

// RenderMermaidSVG renders a single Mermaid diagram source to standalone <svg>.
// Reused by ExportHTML and exposed for MCP inkpoint_render_diagram tool.
//
// Every one of the engine's eight primitive kinds is emitted: rects, rounded
// rects (with rx/ry and dash arrays), circles, diamonds and polygons, lines,
// polylines and multi-line centred text. Unsupported or malformed diagrams
// become a readable error card, and errMsg explains why.
func RenderMermaidSVG(source string, maxWidth, fontSize float32, theme ThemeMode) (svg string, kind string, errMsg string) {
	sc := mermaid.Layout(source, maxWidth, fontSize, mermaid.DefaultMeasurer{})
	kind = sc.Kind.String()
	if sc.Err != "" {
		errMsg = sc.Err
	}
	w := max32(sc.Width, 40)
	h := max32(sc.Height, 30)

	var b strings.Builder
	b.Grow(4096)
	b.WriteString(`<svg xmlns="http://www.w3.org/2000/svg" class="ink-mermaid ink-mermaid-` + kind + `" role="img"` + "\n")
	b.WriteString(`  width="` + svgNum(w) + `" height="` + svgNum(h) + `" viewBox="0 0 ` + svgNum(w) + ` ` + svgNum(h) + `">` + "\n")
	b.WriteString(`  <title>` + svgEscape(mermaidTitle(kind, sc.Err)) + `</title>` + "\n")
	b.WriteString(`  <g class="ink-mermaid-scene">` + "\n")

	const swDefault = 1.4
	for i := range sc.Primitives {
		p := &sc.Primitives[i]
		if p.Kind == mermaid.ShapeText {
			writeSVGText(&b, p, theme)
			continue
		}
		fill := svgPaint(p.FillRole, theme)
		stroke := svgPaint(p.StrokeRole, theme)
		sw := p.StrokeWidth
		if sw <= 0 {
			sw = swDefault
		}
		if fill == "" && stroke == "" {
			continue
		}
		attrs := ""
		if fill != "" {
			attrs += ` fill="` + fill + `"`
		} else {
			attrs += ` fill="none"`
		}
		if stroke != "" {
			attrs += ` stroke="` + stroke + `" stroke-width="` + svgNum(sw) + `" stroke-linecap="round" stroke-linejoin="round"`
			if p.Dashed {
				attrs += ` stroke-dasharray="6 4"`
			}
		}
		switch p.Kind {
		case mermaid.ShapeRect:
			b.WriteString(`    <rect x="` + svgNum(p.X) + `" y="` + svgNum(p.Y) + `" width="` + svgNum(max32(p.W, 0.5)) +
				`" height="` + svgNum(max32(p.H, 0.5)) + `"` + attrs + `/>` + "\n")
		case mermaid.ShapeRoundRect:
			rx := max32(p.Radius, 2)
			b.WriteString(`    <rect x="` + svgNum(p.X) + `" y="` + svgNum(p.Y) + `" width="` + svgNum(max32(p.W, 0.5)) +
				`" height="` + svgNum(max32(p.H, 0.5)) + `" rx="` + svgNum(rx) + `" ry="` + svgNum(rx) + `"` + attrs + `/>` + "\n")
		case mermaid.ShapeCircle:
			cx, cy, rx, ry := p.X, p.Y, p.W/2, p.H/2
			if p.W <= 0 || p.H <= 0 {
				rx, ry = max32(p.Radius, 1), max32(p.Radius, 1)
				cx, cy = p.X+rx, p.Y+ry
			}
			b.WriteString(`    <ellipse cx="` + svgNum(cx) + `" cy="` + svgNum(cy) + `" rx="` + svgNum(max32(rx, 0.5)) +
				`" ry="` + svgNum(max32(ry, 0.5)) + `"` + attrs + `/>` + "\n")
		case mermaid.ShapeDiamond, mermaid.ShapePolygon:
			if len(p.Points) < 3 {
				continue
			}
			writeSVGPolygon(&b, p.Points, "polygon", attrs)
		case mermaid.ShapeLine:
			b.WriteString(`    <line x1="` + svgNum(p.X) + `" y1="` + svgNum(p.Y) + `" x2="` + svgNum(p.W) +
				`" y2="` + svgNum(p.H) + `"` + attrs + `/>` + "\n")
		case mermaid.ShapePolyline:
			if len(p.Points) < 2 {
				continue
			}
			writeSVGPolygon(&b, p.Points, "polyline", attrs)
		}
	}
	b.WriteString(`  </g>` + "\n")
	b.WriteString(`</svg>` + "\n")
	return b.String(), kind, errMsg
}

// mermaidTitle builds an accessible <title> for a diagram.
func mermaidTitle(kind, errMsg string) string {
	name := kind
	switch kind {
	case "flowchart":
		name = "流程图"
	case "sequenceDiagram":
		name = "时序图"
	case "stateDiagram":
		name = "状态图"
	case "pie":
		name = "饼图"
	default:
		name = "Mermaid 图表"
	}
	if strings.TrimSpace(errMsg) != "" {
		return name + "（渲染失败）：" + errMsg
	}
	return name
}

// writeSVGPolygon emits a polygon or polyline from a point list.
func writeSVGPolygon(b *strings.Builder, pts [][2]float32, tag, attrs string) {
	var sb strings.Builder
	for i, pt := range pts {
		if i > 0 {
			sb.WriteByte(' ')
		}
		sb.WriteString(svgNum(pt[0]))
		sb.WriteByte(',')
		sb.WriteString(svgNum(pt[1]))
	}
	b.WriteString(`    <` + tag + ` points="` + sb.String() + `"` + attrs + `/>` + "\n")
}

// writeSVGText emits one mermaid text primitive as multi-line, optionally
// centred <tspan> text.
func writeSVGText(b *strings.Builder, p *mermaid.Primitive, theme ThemeMode) {
	fill := svgPaint(p.TextRole, theme)
	if fill == "" {
		fill = svgPaint(mermaid.RoleNodeText, theme)
	}
	if fill == "" {
		return
	}
	fs := max32(p.FontSize, 5)
	const lineFactor = 1.34
	lines := strings.Split(strings.TrimRight(p.Text, "\n"), "\n")
	lineH := fs * lineFactor
	total := lineH * float32(len(lines))
	top := p.Y
	if p.H > 0 {
		top = p.Y + (p.H-total)/2
	}
	firstBaseline := top + lineH*0.78

	x := p.X
	anchor := "start"
	if p.AlignCenter {
		x = p.X + p.W/2
		anchor = "middle"
	}
	weight := ""
	if p.Bold {
		weight = ` font-weight="600"`
	}
	b.WriteString(`    <text x="` + svgNum(x) + `" y="` + svgNum(firstBaseline) + `" font-size="` + svgNum(fs) +
		`" font-family="'Noto Sans CJK SC','PingFang SC','Helvetica Neue',Arial,sans-serif"` + weight +
		` fill="` + fill + `" text-anchor="` + anchor + `" xml:space="preserve">`)
	for i, line := range lines {
		dy := float32(0)
		if i > 0 {
			dy = lineH
		}
		b.WriteString(`<tspan x="` + svgNum(x) + `" dy="` + svgNum(dy) + `">` + svgEscape(line) + `</tspan>`)
	}
	b.WriteString(`</text>` + "\n")
}
