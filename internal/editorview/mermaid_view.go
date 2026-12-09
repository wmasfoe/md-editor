package editorview

import (
	"hash/fnv"
	"math"
	"strings"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/wmasfoe/md-editor/internal/mermaid"
	"github.com/wmasfoe/md-editor/internal/typeset"
)

// mermaidCacheKey identifies one laid-out Mermaid scene. Dark is deliberately
// absent: a theme switch repaints a cached scene with the new palette.
type mermaidCacheKey struct {
	srcHash   uint64
	widthPx   int32
	fontSizeQ uint16
}

// mermaidCacheCapacity bounds the diagram scenes kept between frames.
const mermaidCacheCapacity = 128

// mermaidCardMinH is the height a diagram card keeps even while empty.
const mermaidCardMinH = 80

// isMermaidBlock reports whether vb is a fenced code block whose info string
// asks for a Mermaid diagram.
func isMermaidBlock(vb *typeset.VisualBlock) bool {
	return vb != nil && vb.Kind == typeset.BlockCodeBlock && strings.EqualFold(strings.TrimSpace(vb.Language), "mermaid")
}

// mygoMermaidMeasurer measures diagram labels through MyGo's shaper, so the
// layout engine and the painter agree on every label box.
type mygoMermaidMeasurer struct{}

// Measure implements mermaid.TextMeasurer.
func (mygoMermaidMeasurer) Measure(text string, fontSize float32, bold bool) (width, height float32) {
	if text == "" {
		return 0, 0
	}
	var attrs [2]style.Attr
	attrs[0] = style.FontSize(fontSize)
	n := 1
	if bold {
		attrs[1] = style.FontWeight(style.Bold)
		n = 2
	}
	l := ui.ShapeText(text, style.Of(attrs[:n]...), 0)
	if l == nil {
		return mermaid.DefaultMeasurer{}.Measure(text, fontSize, bold)
	}
	return l.Width, l.Height
}

// layoutMermaid lays a diagram out, through the canvas cache when it can: the
// key folds the source, the available width and the quantized font size, so an
// edit re-lays out and every other frame repaints.
func (c *WYSIWYGCanvas) layoutMermaid(src string, maxWidth, fontSize float32) mermaid.Scene {
	fs := fontSize
	if !(fs > 0) || math.IsInf(float64(fs), 0) {
		fs = 14
	}
	w := maxWidth
	if !(w > 0) || math.IsInf(float64(w), 0) {
		w = 320
	}
	h := fnv.New64a()
	_, _ = h.Write([]byte(src))
	key := mermaidCacheKey{
		srcHash:   h.Sum64(),
		widthPx:   int32(math.Round(float64(w))),
		fontSizeQ: uint16(math.Round(float64(fs * 4))),
	}
	return c.mermaidCache.GetOrBuild(key, func() mermaid.Scene {
		return mermaid.Layout(src, w, fs, mygoMermaidMeasurer{})
	})
}

// mermaidSceneForBlock returns the laid-out scene of a Mermaid code block, whose
// display text is the diagram source with its fences hidden.
func (c *WYSIWYGCanvas) mermaidSceneForBlock(blockIdx int, vb *typeset.VisualBlock, maxWidth float32) mermaid.Scene {
	proj := c.effectiveInline(blockIdx)
	src := ""
	if proj != nil {
		src = strings.TrimSpace(proj.DisplayText)
	}
	return c.layoutMermaid(src, maxWidth, c.blockFontSize(vb))
}

// mermaidPreviewHeight returns the room a diagram preview takes: its own height
// plus 28px of breathing room, and never less than mermaidCardMinH.
func mermaidPreviewHeight(sc mermaid.Scene) float32 {
	return max(float32(mermaidCardMinH), sc.Height+28)
}

// paintMermaidScene paints a layout scene shifted by (ox, oy), resolving every
// ColorRole through the palette as it goes, so a theme switch changes no layout.
func paintMermaidScene(p *ui.Painter, sc mermaid.Scene, ox, oy float32, pal *Palette) {
	if pal == nil {
		return
	}
	for i := range sc.Primitives {
		pr := &sc.Primitives[i]
		fill := pal.MermaidColor(pr.FillRole)
		stroke := pal.MermaidColor(pr.StrokeRole)
		txtCol := pal.MermaidColor(pr.TextRole)
		sw := pr.StrokeWidth
		if sw <= 0 {
			sw = 1.5
		}
		r := ui.Rect{X: ox + pr.X, Y: oy + pr.Y, W: pr.W, H: pr.H}
		radius := pr.Radius

		switch pr.Kind {
		case mermaid.ShapeRect, mermaid.ShapeRoundRect:
			if fill.IsSet() {
				p.Fill(r, fill, radius)
			}
			if stroke.IsSet() {
				if pr.Dashed {
					p.StrokeDashed(r, stroke, radius, sw)
				} else {
					p.Border(r, stroke, sw, radius)
				}
			}

		case mermaid.ShapeCircle:
			var path ui.Path
			cx := ox + pr.X + pr.W/2
			cy := oy + pr.Y + pr.H/2
			rad := pr.Radius
			if rad <= 0 {
				rad = min(pr.W, pr.H) / 2
			}
			path.Circle(cx, cy, rad)
			if fill.IsSet() {
				p.FillPath(&path, fill)
			}
			if stroke.IsSet() {
				if pr.Dashed {
					path.Dash(0, 6, 4)
				}
				p.StrokePath(&path, sw, stroke)
			}

		case mermaid.ShapeDiamond, mermaid.ShapePolygon:
			if len(pr.Points) < 2 {
				continue
			}
			var path ui.Path
			for k, pt := range pr.Points {
				if k == 0 {
					path.MoveTo(ox+pt[0], oy+pt[1])
				} else {
					path.LineTo(ox+pt[0], oy+pt[1])
				}
			}
			path.Close()
			if fill.IsSet() {
				p.FillPath(&path, fill)
			}
			if stroke.IsSet() {
				if pr.Dashed {
					path.Dash(0, 6, 4)
				}
				p.StrokePath(&path, sw, stroke)
			}

		case mermaid.ShapeLine:
			// Painter.Line keeps only the longer axis, so it paints no diagonal:
			// every edge goes through a path instead.
			x0, y0, x1, y1 := pr.X, pr.Y, pr.W, pr.H
			if len(pr.Points) >= 2 {
				x0, y0 = pr.Points[0][0], pr.Points[0][1]
				x1, y1 = pr.Points[1][0], pr.Points[1][1]
			}
			if !stroke.IsSet() || (x0 == x1 && y0 == y1) {
				continue
			}
			var path ui.Path
			path.MoveTo(ox+x0, oy+y0)
			path.LineTo(ox+x1, oy+y1)
			if pr.Dashed {
				path.Dash(0, 6, 4)
			}
			p.StrokePath(&path, sw, stroke)

		case mermaid.ShapePolyline:
			if len(pr.Points) < 2 || !stroke.IsSet() {
				continue
			}
			pts := make([][2]float32, len(pr.Points))
			for k, pt := range pr.Points {
				pts[k] = [2]float32{ox + pt[0], oy + pt[1]}
			}
			if pr.Dashed {
				var path ui.Path
				for k, pt := range pts {
					if k == 0 {
						path.MoveTo(pt[0], pt[1])
					} else {
						path.LineTo(pt[0], pt[1])
					}
				}
				path.Dash(0, 6, 4)
				p.StrokePath(&path, sw, stroke)
			} else {
				p.StrokePolyline(pts, sw, stroke)
			}

		case mermaid.ShapeText:
			if pr.Text == "" || !txtCol.IsSet() {
				continue
			}
			fs := pr.FontSize
			if fs <= 0 {
				fs = 13
			}
			var attrs [2]style.Attr
			attrs[0] = style.FontSize(fs)
			n := 1
			if pr.Bold {
				attrs[1] = style.FontWeight(style.Bold)
				n = 2
			}
			l := ui.ShapeText(pr.Text, style.Of(attrs[:n]...), 0)
			if l == nil {
				continue
			}
			tx := ox + pr.X
			ty := oy + pr.Y
			if pr.AlignCenter && pr.W > 0 && pr.H > 0 {
				tx = ox + pr.X + (pr.W-l.Width)/2
				ty = oy + pr.Y + (pr.H-l.Height)/2
			}
			p.Text(l, tx, ty, txtCol)
		}
	}
}

// mermaidPreviewOrigin returns where a scene is painted inside a card: centred,
// and 14px below topY.
func mermaidPreviewOrigin(cardRect ui.Rect, sc mermaid.Scene, topY float32) (ox, oy float32) {
	ox = cardRect.X + max(12, (cardRect.W-sc.Width)/2)
	oy = cardRect.Y + topY + 14
	return ox, oy
}

// drawMermaidBlock paints a Mermaid code block. Unfocused it is the vector
// diagram alone; focused it keeps the syntax-highlighted source on top, a
// divider under it and the live diagram below, so every keystroke redraws it.
func (c *WYSIWYGCanvas) drawMermaidBlock(p *ui.Painter, blockIdx int, vb *typeset.VisualBlock, cardRect ui.Rect, focused bool, selFrom, selTo int) {
	pal := &c.palette
	sc := c.mermaidSceneForBlock(blockIdx, vb, max(float32(80), cardRect.W-24))
	border := pal.CardBorder
	if sc.Err != "" && pal.MathErrorBorder.IsSet() {
		border = pal.MathErrorBorder
	}
	bg := pal.CodeBlockBackground
	if !bg.IsSet() {
		bg = pal.CardBg
	}
	p.Fill(cardRect, bg, 6)
	p.Border(cardRect, border, 1, 6)

	previewTop := float32(0)
	if focused {
		cl := c.layoutForBlock(blockIdx)
		srcH := c.sourceAreaHeight(vb, cl)
		c.paintBlockText(p, blockIdx, vb, c.effectiveInline(blockIdx), cl, cardRect.X+cardPadX, cardRect.Y+cardPadY, selFrom, selTo)
		divY := cardRect.Y + srcH
		p.Line(cardRect.X, divY, cardRect.X+cardRect.W, divY, 1, pal.Border)
		previewTop = srcH + 1
	}

	ox, oy := mermaidPreviewOrigin(cardRect, sc, previewTop)
	inner := ui.Rect{
		X: cardRect.X + 6,
		Y: cardRect.Y + previewTop + 2,
		W: max(float32(1), cardRect.W-12),
		H: max(float32(1), cardRect.H-previewTop-4),
	}
	p.Clip(inner, 4, func() {
		paintMermaidScene(p, sc, ox, oy, pal)
	})

	if label := ui.ShapeText("mermaid", style.Of(style.FontSize(11)), 0); label != nil {
		p.Text(label, cardRect.X+cardRect.W-label.Width-8, cardRect.Y+6, pal.CodeLangText)
	}
}
