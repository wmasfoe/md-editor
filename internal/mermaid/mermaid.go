package mermaid

import (
	"fmt"
	"math"
	"strings"
)

// Hard safety limits. They keep a pathological or hostile diagram from
// allocating unbounded memory or stalling the caller's paint loop.
const (
	maxNodes               = 500
	maxEdges               = 2000
	maxStatements          = 5000
	maxSourceBytes         = 512 << 10
	scenePad       float32 = 10
)

// renderOpts bundles the sanitised Layout inputs.
type renderOpts struct {
	maxWidth float32
	fontSize float32
	measurer TextMeasurer
}

// Layout parses Mermaid source and emits a positioned vector Scene.
//
// maxWidth caps the returned width by uniformly scaling the finished scene; pass
// a value <= 0 for the natural size. baseFontSize <= 0 falls back to 14. A nil
// measurer uses DefaultMeasurer. Layout never panics on any input: unsupported
// diagrams and syntax errors become an error card whose Scene.Err explains why,
// and every emitted coordinate is finite.
func Layout(source string, maxWidth float32, baseFontSize float32, m TextMeasurer) Scene {
	opts := renderOpts{maxWidth: maxWidth, fontSize: baseFontSize, measurer: m}
	if opts.measurer == nil {
		opts.measurer = DefaultMeasurer{}
	}
	if !(opts.fontSize >= 5) || opts.fontSize > maxFontSize || math.IsInf(float64(opts.fontSize), 0) {
		opts.fontSize = defaultFontSize
	}
	if math.IsInf(float64(opts.maxWidth), 0) || math.IsNaN(float64(opts.maxWidth)) || opts.maxWidth <= 0 {
		opts.maxWidth = 0
	} else if opts.maxWidth < minMaxWidth {
		opts.maxWidth = minMaxWidth
	}
	sc := safeRender(source, opts)
	finalizeScene(&sc)
	fitScene(&sc, opts.maxWidth)
	return sc
}

// maxFontSize caps the caller-supplied base font size.
const maxFontSize float32 = 96

// minMaxWidth is the smallest usable fit width; smaller requests are widened so
// the result never collapses to a sub-pixel strip.
const minMaxWidth float32 = 40

// safeRender converts an unexpected panic into a readable error card.
func safeRender(source string, opts renderOpts) (sc Scene) {
	defer func() {
		if r := recover(); r != nil {
			sc = errorScene(KindUnknown, "Mermaid 渲染失败", fmt.Sprint(r), opts)
		}
	}()
	return render(source, opts)
}

// render dispatches on the diagram header.
func render(source string, opts renderOpts) Scene {
	src := normalizeSource(source)
	kind, header := detectKind(src)
	if kind == KindUnknown {
		if header == "" {
			return errorScene(KindUnknown, "空的 Mermaid 图表",
				"请在代码块中编写 flowchart、sequenceDiagram、stateDiagram-v2 或 pie 图表。", opts)
		}
		name := header
		if fields := strings.Fields(header); len(fields) > 0 {
			name = fields[0]
		}
		return errorScene(KindUnknown, "暂不支持的图表类型",
			fmt.Sprintf("「%s」尚未支持；当前支持 flowchart、sequenceDiagram、stateDiagram-v2 与 pie。", name), opts)
	}
	switch kind {
	case KindFlowchart:
		g, err := parseFlowchart(src, opts.measurer, opts.fontSize)
		if err != nil {
			return errorScene(kind, "流程图渲染失败", err.Error(), opts)
		}
		return renderGraph(g, kind, opts.measurer, opts.fontSize)
	case KindState:
		g, err := parseState(src, opts.measurer, opts.fontSize)
		if err != nil {
			return errorScene(kind, "状态图渲染失败", err.Error(), opts)
		}
		return renderGraph(g, kind, opts.measurer, opts.fontSize)
	case KindSequence:
		lay, err := layoutSequence(src, opts.measurer, opts.fontSize)
		if err != nil {
			return errorScene(kind, "时序图渲染失败", err.Error(), opts)
		}
		return renderSequence(lay, opts.measurer, opts.fontSize)
	case KindPie:
		sc, _, err := layoutPie(src, opts.measurer, opts.fontSize)
		if err != nil {
			return errorScene(kind, "饼图渲染失败", err.Error(), opts)
		}
		return sc
	}
	return errorScene(KindUnknown, "空的 Mermaid 图表", "没有可渲染的内容。", opts)
}

// normalizeSource canonicalises newlines and truncates oversized input.
func normalizeSource(source string) string {
	src := strings.ReplaceAll(source, "\r\n", "\n")
	src = strings.ReplaceAll(src, "\r", "\n")
	if len(src) > maxSourceBytes {
		src = src[:maxSourceBytes]
	}
	return src
}

// detectKind returns the diagram family and its header line.
func detectKind(src string) (DiagramKind, string) {
	header := firstMeaningfulLine(src)
	if header == "" {
		return KindUnknown, ""
	}
	lower := strings.ToLower(header)
	switch {
	case hasKeyword(lower, "flowchart"), hasKeyword(lower, "graph"):
		return KindFlowchart, header
	case hasKeyword(lower, "sequencediagram"):
		return KindSequence, header
	case hasKeyword(lower, "statediagram"):
		return KindState, header
	case hasKeyword(lower, "pie"):
		return KindPie, header
	}
	return KindUnknown, header
}

// firstMeaningfulLine skips blanks and Mermaid comments/init directives.
func firstMeaningfulLine(src string) string {
	for _, raw := range strings.Split(src, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "%%") {
			continue
		}
		return line
	}
	return ""
}

// errorScene builds the friendly error card: still a valid, sized Scene.
func errorScene(kind DiagramKind, title, detail string, opts renderOpts) Scene {
	fs := opts.fontSize
	width := float32(380)
	if opts.maxWidth > 0 && opts.maxWidth < width {
		width = max32(opts.maxWidth, 160)
	}
	const inset = float32(16)
	inner := max32(width-2*inset, 60)
	titleTB := measureText(opts.measurer, title, fs*1.05, true, inner)
	detailTB := measureText(opts.measurer, detail, fs*0.95, false, inner)
	height := inset + titleTB.h + 8 + detailTB.h + inset
	sc := Scene{Kind: kind, Err: title + "：" + detail}
	sc.Primitives = append(sc.Primitives, Primitive{
		Kind:        ShapeRoundRect,
		X:           0,
		Y:           0,
		W:           width,
		H:           height,
		Radius:      10,
		FillRole:    RoleErrorFill,
		StrokeRole:  RoleErrorStroke,
		StrokeWidth: 1.4,
	})
	y := inset
	appendTextBlockLeft(&sc, titleTB, inset, y, RoleErrorText, fs*1.05, true)
	y += titleTB.h + 8
	appendTextBlockLeft(&sc, detailTB, inset, y, RoleErrorText, fs*0.95, false)
	return sc
}

// finalizeScene sanitises every number, shifts the drawing so its top-left sits
// at scenePad, and sets a strictly positive Width/Height.
func finalizeScene(sc *Scene) {
	if sc == nil {
		return
	}
	sanitizePrimitives(sc)
	minX, minY := float32(math.Inf(1)), float32(math.Inf(1))
	maxX, maxY := float32(math.Inf(-1)), float32(math.Inf(-1))
	for i := range sc.Primitives {
		x0, y0, x1, y1 := primitiveBounds(sc.Primitives[i])
		minX = min32(minX, x0)
		minY = min32(minY, y0)
		maxX = max32(maxX, x1)
		maxY = max32(maxY, y1)
	}
	if !finite(minX) || !finite(minY) || !finite(maxX) || !finite(maxY) || maxX < minX || maxY < minY {
		sc.Width = 48
		sc.Height = 36
		return
	}
	dx := scenePad - minX
	dy := scenePad - minY
	if dx != 0 || dy != 0 {
		for i := range sc.Primitives {
			translateInPlace(&sc.Primitives[i], dx, dy)
		}
	}
	sc.Width = max32(maxX-minX+2*scenePad, 24)
	sc.Height = max32(maxY-minY+2*scenePad, 18)
	if !finite(sc.Width) || sc.Width <= 0 {
		sc.Width = 24
	}
	if !finite(sc.Height) || sc.Height <= 0 {
		sc.Height = 18
	}
}

// sanitizePrimitives replaces NaN/Inf/absurd numbers with safe finite values.
func sanitizePrimitives(sc *Scene) {
	out := sc.Primitives[:0]
	for _, p := range sc.Primitives {
		p.X = safeFloat(p.X)
		p.Y = safeFloat(p.Y)
		p.W = safeFloat(p.W)
		p.H = safeFloat(p.H)
		p.Radius = safeFloat(p.Radius)
		p.StrokeWidth = safeFloat(p.StrokeWidth)
		p.FontSize = safeFloat(p.FontSize)
		if !finite(p.FontSize) || p.FontSize <= 0 {
			p.FontSize = defaultFontSize
		}
		if len(p.Points) > 0 {
			pts := make([][2]float32, len(p.Points))
			for i, pt := range p.Points {
				pts[i] = [2]float32{safeFloat(pt[0]), safeFloat(pt[1])}
			}
			p.Points = pts
		}
		out = append(out, p)
	}
	sc.Primitives = out
}

// safeFloat clamps to a finite, drawable magnitude.
func safeFloat(v float32) float32 {
	if !finite(v) {
		return 0
	}
	const limit = 1e7
	if v > limit {
		return limit
	}
	if v < -limit {
		return -limit
	}
	return v
}

// primitiveBounds returns the axis-aligned bounds of one primitive.
func primitiveBounds(p Primitive) (float32, float32, float32, float32) {
	switch p.Kind {
	case ShapeLine:
		x0, x1 := p.X, p.W
		y0, y1 := p.Y, p.H
		if x1 < x0 {
			x0, x1 = x1, x0
		}
		if y1 < y0 {
			y0, y1 = y1, y0
		}
		return x0, y0, x1, y1
	case ShapePolyline, ShapePolygon:
		if len(p.Points) == 0 {
			return p.X, p.Y, p.X, p.Y
		}
		minX, minY := p.Points[0][0], p.Points[0][1]
		maxX, maxY := minX, minY
		for _, pt := range p.Points[1:] {
			minX = min32(minX, pt[0])
			minY = min32(minY, pt[1])
			maxX = max32(maxX, pt[0])
			maxY = max32(maxY, pt[1])
		}
		return minX, minY, maxX, maxY
	default:
		x0, y0 := p.X, p.Y
		w, h := p.W, p.H
		if w < 0 {
			x0 += w
			w = -w
		}
		if h < 0 {
			y0 += h
			h = -h
		}
		return x0, y0, x0 + w, y0 + h
	}
}

// translateInPlace shifts one primitive.
func translateInPlace(p *Primitive, dx, dy float32) {
	p.X += dx
	p.Y += dy
	if p.Kind == ShapeLine {
		p.W += dx
		p.H += dy
	}
	for i := range p.Points {
		p.Points[i][0] += dx
		p.Points[i][1] += dy
	}
}

// fitScene uniformly scales a finished scene down to maxWidth. Everything —
// geometry, stroke widths, radii and font sizes — scales together, so the
// returned Width never exceeds the request.
func fitScene(sc *Scene, maxWidth float32) {
	if sc == nil || maxWidth <= 0 || sc.Width <= 0 || sc.Width <= maxWidth {
		return
	}
	scale := maxWidth / sc.Width
	if !finite(scale) || scale <= 0 {
		return
	}
	sc.Width *= scale
	sc.Height *= scale
	for i := range sc.Primitives {
		p := &sc.Primitives[i]
		p.X *= scale
		p.Y *= scale
		p.W *= scale
		p.H *= scale
		p.Radius *= scale
		p.StrokeWidth *= scale
		p.FontSize = safeFloat(p.FontSize * scale)
		for k := range p.Points {
			p.Points[k][0] *= scale
			p.Points[k][1] *= scale
		}
	}
}
