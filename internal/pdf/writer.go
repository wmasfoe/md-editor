package pdf

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"image/png"
	"os"
	"strings"
)

// pdfHeader is the standard PDF 1.4 banner, including the binary comment that
// tells transfer tools the file is not text.
var pdfHeader = []byte("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")

// pdfWriter accumulates numbered indirect objects and serialises them into a
// complete PDF 1.4 file with a correct xref table and trailer.
type pdfWriter struct {
	pageW, pageH float32
	objs         [][]byte
	imageCount   int
}

// newPDFWriter creates a writer for one page geometry.
func newPDFWriter(w, h float32) *pdfWriter {
	return &pdfWriter{pageW: w, pageH: h}
}

// addObject appends one indirect object body and returns its object number.
func (w *pdfWriter) addObject(body string) int {
	w.objs = append(w.objs, []byte(body))
	return len(w.objs)
}

// addRawObject appends an object body that is already bytes.
func (w *pdfWriter) addRawObject(body []byte) int {
	w.objs = append(w.objs, body)
	return len(w.objs)
}

// addStream appends a stream object; compress deflates the payload.
func (w *pdfWriter) addStream(dict string, data []byte, compress bool) int {
	payload := data
	filter := ""
	if compress {
		payload = zlibCompress(data)
		filter = " /Filter /FlateDecode"
	}
	var b bytes.Buffer
	b.Grow(len(payload) + len(dict) + 64)
	b.WriteString("<<")
	if dict != "" {
		b.WriteString(" ")
		b.WriteString(strings.TrimSpace(dict))
	}
	fmt.Fprintf(&b, " /Length %d%s >>\nstream\n", len(payload), filter)
	b.Write(payload)
	b.WriteString("\nendstream")
	return w.addRawObject(b.Bytes())
}

// reserveRef reserves an object number that will be filled in later, which
// lets cyclic references (catalog → pages → page → font) be wired up.
func (w *pdfWriter) reserveRef() int {
	w.objs = append(w.objs, nil)
	return len(w.objs)
}

// setObject fills a previously reserved object number.
func (w *pdfWriter) setObject(ref int, body []byte) {
	if ref >= 1 && ref <= len(w.objs) {
		w.objs[ref-1] = body
	}
}

// serialize writes the complete file: header, objects, xref, trailer.
func (w *pdfWriter) serialize(root, info int) []byte {
	var out bytes.Buffer
	out.Grow(4096)
	out.Write(pdfHeader)
	offsets := make([]int, len(w.objs)+1)
	for i, body := range w.objs {
		offsets[i+1] = out.Len()
		fmt.Fprintf(&out, "%d 0 obj\n", i+1)
		if len(body) == 0 {
			out.WriteString("<<>>")
		} else {
			out.Write(body)
		}
		out.WriteString("\nendobj\n")
	}
	xref := out.Len()
	fmt.Fprintf(&out, "xref\n0 %d\n", len(w.objs)+1)
	out.WriteString("0000000000 65535 f \n")
	for i := 1; i <= len(w.objs); i++ {
		fmt.Fprintf(&out, "%010d 00000 n \n", offsets[i])
	}
	fmt.Fprintf(&out, "trailer\n<< /Size %d /Root %d 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n",
		len(w.objs)+1, root, info, xref)
	return out.Bytes()
}

// canvas is one page's content stream builder. All coordinates are y-down from
// the page's top-left corner; every emitted operator is converted to PDF's
// native y-up space here, once, so callers never flip a sign.
type canvas struct {
	buf       bytes.Buffer
	pageH     float32
	fill      rgb
	hasFill   bool
	stroke    rgb
	hasStroke bool
	lineW     float32
	dashOn    bool
	dashDirty bool
}

// newCanvas starts an empty page content stream.
func newCanvas(pageH float32) *canvas {
	return &canvas{pageH: pageH}
}

// y converts a y-down coordinate into PDF's y-up space.
func (c *canvas) y(v float32) float32 { return san(c.pageH - san(v)) }

// setFill emits a fill color only when it changed.
func (c *canvas) setFill(col rgb) {
	if c.hasFill && c.fill == col {
		return
	}
	c.fill = col
	c.hasFill = true
	c.buf.WriteString(col.fillOp())
	c.buf.WriteString(" ")
}

// setStroke emits a stroke color only when it changed.
func (c *canvas) setStroke(col rgb) {
	if c.hasStroke && c.stroke == col {
		return
	}
	c.stroke = col
	c.hasStroke = true
	c.buf.WriteString(col.strokeOp())
	c.buf.WriteString(" ")
}

// setLineWidth emits a line width only when it changed.
func (c *canvas) setLineWidth(wd float32) {
	wd = clamp32(wd, 0.05, 40)
	if c.lineW == wd {
		return
	}
	c.lineW = wd
	c.buf.WriteString(fnum(wd))
	c.buf.WriteString(" w ")
}

// invalidateState forgets the cached graphics state. It must be called after a
// buffered fragment is appended to this stream: the fragment leaves the real
// colour, line width and dash state at values this canvas cannot know, so every
// later operator has to be emitted unconditionally.
func (c *canvas) invalidateState() {
	c.hasFill = false
	c.hasStroke = false
	c.lineW = -1
	c.dashDirty = true
}

// setDash toggles the "6 4" dash pattern used for dashed diagram edges.
func (c *canvas) setDash(on bool) {
	if c.dashDirty {
		c.dashDirty = false
		c.dashOn = on
		if on {
			c.buf.WriteString("[6 4] 0 d ")
		} else {
			c.buf.WriteString("[] 0 d ")
		}
		return
	}
	if c.dashOn == on {
		return
	}
	c.dashOn = on
	if on {
		c.buf.WriteString("[6 4] 0 d ")
	} else {
		c.buf.WriteString("[] 0 d ")
	}
}

// moveTo / lineTo / closePath emit path construction operators.
func (c *canvas) moveTo(x, y float32) {
	c.buf.WriteString(fnum(san(x)))
	c.buf.WriteString(" ")
	c.buf.WriteString(fnum(c.y(y)))
	c.buf.WriteString(" m ")
}

func (c *canvas) lineTo(x, y float32) {
	c.buf.WriteString(fnum(san(x)))
	c.buf.WriteString(" ")
	c.buf.WriteString(fnum(c.y(y)))
	c.buf.WriteString(" l ")
}

func (c *canvas) curveTo(x1, y1, x2, y2, x3, y3 float32) {
	c.buf.WriteString(fnum(san(x1)))
	c.buf.WriteString(" ")
	c.buf.WriteString(fnum(c.y(y1)))
	c.buf.WriteString(" ")
	c.buf.WriteString(fnum(san(x2)))
	c.buf.WriteString(" ")
	c.buf.WriteString(fnum(c.y(y2)))
	c.buf.WriteString(" ")
	c.buf.WriteString(fnum(san(x3)))
	c.buf.WriteString(" ")
	c.buf.WriteString(fnum(c.y(y3)))
	c.buf.WriteString(" c ")
}

// FillRect fills the axis-aligned rectangle (x, y, w, h).
func (c *canvas) FillRect(x, y, w, h float32, col rgb) {
	if w <= 0 || h <= 0 {
		return
	}
	c.setFill(col)
	fmt.Fprintf(&c.buf, "%s %s %s %s re f ", fnum(san(x)), fnum(c.y(y+h)), fnum(san(w)), fnum(san(h)))
}

// StrokeRect strokes the rectangle (x, y, w, h).
func (c *canvas) StrokeRect(x, y, w, h float32, col rgb, lw float32) {
	if w <= 0 || h <= 0 {
		return
	}
	c.setStroke(col)
	c.setLineWidth(lw)
	c.setDash(false)
	fmt.Fprintf(&c.buf, "%s %s %s %s re S ", fnum(san(x)), fnum(c.y(y+h)), fnum(san(w)), fnum(san(h)))
}

// roundRectPath appends a 4-corner Bézier rounded rectangle, k = 0.55228475.
func (c *canvas) roundRectPath(x, y, w, h, r float32) {
	const k = 0.55228475
	r = clamp32(r, 0, min32(w, h)/2)
	x1, y1 := san(x)+san(w), san(y)+san(h)
	if r <= 0.01 {
		c.moveTo(x, y)
		c.lineTo(x1, y)
		c.lineTo(x1, y1)
		c.lineTo(x, y1)
		c.buf.WriteString("h ")
		return
	}
	kr := r * k
	c.moveTo(x+r, y)
	c.lineTo(x1-r, y)
	c.curveTo(x1-r+kr, y, x1, y+r-kr, x1, y+r)
	c.lineTo(x1, y1-r)
	c.curveTo(x1, y1-r+kr, x1-r+kr, y1, x1-r, y1)
	c.lineTo(x+r, y1)
	c.curveTo(x+r-kr, y1, x, y1-r+kr, x, y1-r)
	c.lineTo(x, y+r)
	c.curveTo(x, y+r-kr, x+r-kr, y, x+r, y)
	c.buf.WriteString("h ")
}

// FillRoundRect fills a rounded rectangle.
func (c *canvas) FillRoundRect(x, y, w, h, r float32, col rgb) {
	if w <= 0 || h <= 0 {
		return
	}
	c.setFill(col)
	c.roundRectPath(x, y, w, h, r)
	c.buf.WriteString("f ")
}

// StrokeRoundRect strokes a rounded rectangle.
func (c *canvas) StrokeRoundRect(x, y, w, h, r float32, col rgb, lw float32) {
	if w <= 0 || h <= 0 {
		return
	}
	c.setStroke(col)
	c.setLineWidth(lw)
	c.setDash(false)
	c.roundRectPath(x, y, w, h, r)
	c.buf.WriteString("S ")
}

// circlePath appends a 4-quadrant Bézier circle centred at (x+r, y+r).
func (c *canvas) circlePath(x, y, r float32) {
	const k = 0.55228475
	cx, cy := san(x)+san(r), san(y)+san(r)
	kr := san(r) * k
	c.moveTo(cx+r, cy)
	c.curveTo(cx+r, cy+kr, cx+kr, cy+r, cx, cy+r)
	c.curveTo(cx-kr, cy+r, cx-r, cy+kr, cx-r, cy)
	c.curveTo(cx-r, cy-kr, cx-kr, cy-r, cx, cy-r)
	c.curveTo(cx+kr, cy-r, cx+r, cy-kr, cx+r, cy)
	c.buf.WriteString("h ")
}

// FillCircle fills a circle of radius r centered at (x, y) in y-down space.
func (c *canvas) FillCircle(x, y, r float32, col rgb) {
	if r <= 0 {
		return
	}
	c.setFill(col)
	c.circlePath(x-r, y-r, r)
	c.buf.WriteString("f ")
}

// StrokeCircle strokes a circle.
func (c *canvas) StrokeCircle(x, y, r float32, col rgb, lw float32) {
	if r <= 0 {
		return
	}
	c.setStroke(col)
	c.setLineWidth(lw)
	c.setDash(false)
	c.circlePath(x-r, y-r, r)
	c.buf.WriteString("S ")
}

// Line strokes a straight segment with round caps.
func (c *canvas) Line(x0, y0, x1, y1 float32, col rgb, lw float32) {
	c.setStroke(col)
	c.setLineWidth(lw)
	c.setDash(false)
	c.buf.WriteString("1 J 1 j ")
	c.moveTo(x0, y0)
	c.lineTo(x1, y1)
	c.buf.WriteString("S ")
}

// Polyline strokes an open polyline, optionally dashed.
func (c *canvas) Polyline(pts [][2]float32, col rgb, lw float32, dashed bool) {
	if len(pts) < 2 {
		return
	}
	c.setStroke(col)
	c.setLineWidth(lw)
	c.setDash(dashed)
	c.buf.WriteString("1 J 1 j ")
	for i, p := range pts {
		if i == 0 {
			c.moveTo(p[0], p[1])
		} else {
			c.lineTo(p[0], p[1])
		}
	}
	c.buf.WriteString("S ")
}

// FillPolygon fills a closed polygon.
func (c *canvas) FillPolygon(pts [][2]float32, col rgb) {
	if len(pts) < 3 {
		return
	}
	c.setFill(col)
	c.setDash(false)
	c.buf.WriteString("1 j ")
	for i, p := range pts {
		if i == 0 {
			c.moveTo(p[0], p[1])
		} else {
			c.lineTo(p[0], p[1])
		}
	}
	c.buf.WriteString("h f ")
}

// StrokePolygon strokes a closed polygon.
func (c *canvas) StrokePolygon(pts [][2]float32, col rgb, lw float32, dashed bool) {
	if len(pts) < 2 {
		return
	}
	c.setStroke(col)
	c.setLineWidth(lw)
	c.setDash(dashed)
	c.buf.WriteString("1 J 1 j ")
	for i, p := range pts {
		if i == 0 {
			c.moveTo(p[0], p[1])
		} else {
			c.lineTo(p[0], p[1])
		}
	}
	c.buf.WriteString("s ")
}

// runStyle selects the face and synthetic styling of one text run.
type runStyle uint8

const (
	runRegular runStyle = iota
	runBold
	runItalic
	runBoldItalic
	runMono
)

// textBackend binds the export's fonts to drawing and measuring. A nil body
// face means the Type1 Helvetica fallback.
type textBackend struct {
	body *textFace
	mono *textFace
}

// faceFor returns the embedded face of a run style, or nil for Type1.
func (b *textBackend) faceFor(st runStyle) *textFace {
	if st == runMono {
		if b.mono != nil {
			return b.mono
		}
		return b.body
	}
	return b.body
}

// isBold reports whether the run must be painted twice (synthetic bold).
func isBold(st runStyle) bool { return st == runBold || st == runBoldItalic }

// isItalic reports whether the run must be sheared (synthetic italic).
func isItalic(st runStyle) bool { return st == runItalic || st == runBoldItalic }

// advance measures one string in the style's face at size points.
func (b *textBackend) advance(s string, size float32, st runStyle) float32 {
	if s == "" || !finite(size) || size <= 0 {
		return 0
	}
	face := b.faceFor(st)
	var em float32
	if face == nil {
		for _, r := range s {
			em += type1AdvanceEm(r)
		}
	} else {
		for _, r := range s {
			em += face.advanceEm(r)
		}
	}
	if isBold(st) {
		em *= 1.02
	}
	return em * size
}

// ascent / descent return the face's line metrics at size points.
func (b *textBackend) ascent(size float32) float32 {
	face := b.body
	if face == nil {
		return size * 0.75
	}
	asc, _ := face.ttf.metricsEm()
	return asc * size
}

func (b *textBackend) descent(size float32) float32 {
	face := b.body
	if face == nil {
		return size * 0.22
	}
	_, desc := face.ttf.metricsEm()
	return desc * size
}

// lineHeight is ascent + descent plus a little leading.
func (b *textBackend) lineHeight(size float32) float32 {
	return b.ascent(size) + b.descent(size) + size*0.16
}

// encodeRun turns a run into a PDF string operand: a Type0 hex string when an
// embedded face handles it, else a WinAnsi literal.
func (b *textBackend) encodeRun(s string, st runStyle) (operand string, hex bool) {
	face := b.faceFor(st)
	if face != nil {
		if hexStr, ok := face.encodeIfPossible(s); ok && hexStr != "" {
			return hexStr, true
		}
	}
	return escapeWinAnsi(s), false
}

// escapeWinAnsi encodes text as a PDF literal string, replacing runes WinAnsi
// cannot represent with '?'.
func escapeWinAnsi(s string) string {
	var b strings.Builder
	b.Grow(len(s) + 8)
	for _, r := range s {
		switch r {
		case '\\', '(', ')':
			b.WriteByte('\\')
			b.WriteRune(r)
		case '\n':
			b.WriteString("\\n")
		case '\r':
			b.WriteString("\\r")
		case '\t':
			b.WriteString("\\t")
		default:
			if r >= 0x20 && r < 0x7f {
				b.WriteRune(r)
			} else if r >= 0xA0 && r <= 0xFF {
				fmt.Fprintf(&b, "\\%03o", r)
			} else {
				b.WriteByte('?')
			}
		}
	}
	return b.String()
}

// DrawText paints one text run with its baseline at y.
func (c *canvas) DrawText(be *textBackend, fontName string, x, baselineY float32, s string, size float32, st runStyle, col rgb) {
	if s == "" || !finite(size) || size <= 0 {
		return
	}
	operand, hex := be.encodeRun(s, st)
	if operand == "" {
		return
	}
	c.setFill(col)
	c.buf.WriteString("BT ")
	c.buf.WriteString(fontName)
	c.buf.WriteString(" ")
	c.buf.WriteString(fnum(size))
	c.buf.WriteString(" Tf ")
	synthetic := be.body != nil
	bold := synthetic && isBold(st)
	italic := synthetic && isItalic(st)
	if bold {
		c.buf.WriteString(col.strokeOp())
		c.buf.WriteString(" ")
		c.buf.WriteString("2 Tr ")
		c.buf.WriteString(fnum(max32(size*0.038, 0.12)))
		c.buf.WriteString(" w ")
	} else {
		c.buf.WriteString("0 Tr ")
	}
	shear := "0"
	if italic {
		shear = fnum(0.21)
	}
	fmt.Fprintf(&c.buf, "1 0 %s 1 %s %s Tm ", shear, fnum(san(x)), fnum(c.y(baselineY)))
	if hex {
		c.buf.WriteString("<")
		c.buf.WriteString(operand)
		c.buf.WriteString("> Tj ")
	} else {
		c.buf.WriteString("(")
		c.buf.WriteString(operand)
		c.buf.WriteString(") Tj ")
	}
	c.buf.WriteString("ET ")
	if bold {
		// Reset the text rendering mode so following draws stay fill-only.
		c.buf.WriteString("0 Tr ")
	}
}

// DrawImage places an embedded image XObject with its top-left corner here.
func (c *canvas) DrawImage(name string, x, y, w, h float32) {
	if name == "" || w <= 0 || h <= 0 {
		return
	}
	c.buf.WriteString("q ")
	fmt.Fprintf(&c.buf, "%s 0 0 %s %s %s cm ", fnum(san(w)), fnum(san(h)), fnum(san(x)), fnum(c.y(y+h)))
	c.buf.WriteString("/")
	c.buf.WriteString(name)
	c.buf.WriteString(" Do Q ")
}

// bytes returns the finished content stream.
func (c *canvas) bytes() []byte { return c.buf.Bytes() }

// embeddedImage is one placed image XObject.
type embeddedImage struct {
	name   string
	width  int
	height int
	ref    int
}

// addImageFile embeds a local PNG or JPEG image, returning what the canvas
// needs to place it. Unsupported formats are reported, never guessed at.
func (w *pdfWriter) addImageFile(path string) (*embeddedImage, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 {
		return w.addJPEG(data)
	}
	if len(data) >= 8 && string(data[1:4]) == "PNG" {
		return w.addPNG(data)
	}
	return nil, fmt.Errorf("unsupported image format")
}

// addJPEG embeds a JPEG stream directly with /DCTDecode.
func (w *pdfWriter) addJPEG(data []byte) (*embeddedImage, error) {
	iw, ih, comps, err := jpegSize(data)
	if err != nil {
		return nil, err
	}
	colorSpace := "/DeviceRGB"
	switch comps {
	case 1:
		colorSpace = "/DeviceGray"
	case 4:
		colorSpace = "/DeviceCMYK"
	}
	dict := fmt.Sprintf("/Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace %s /BitsPerComponent 8 /Filter /DCTDecode",
		iw, ih, colorSpace)
	ref := w.addStream(dict, data, false)
	return w.newImage(ref, iw, ih), nil
}

// addPNG decodes a PNG, splits colour from alpha, and embeds both.
func (w *pdfWriter) addPNG(data []byte) (*embeddedImage, error) {
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	bounds := img.Bounds()
	iw, ih := bounds.Dx(), bounds.Dy()
	if iw <= 0 || ih <= 0 {
		return nil, fmt.Errorf("empty image")
	}
	rgbBuf := make([]byte, 0, iw*ih*3)
	alphaBuf := make([]byte, 0, iw*ih)
	hasAlpha := false
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			r, g, b, a := img.At(x, y).RGBA()
			rgbBuf = append(rgbBuf, byte(r>>8), byte(g>>8), byte(b>>8))
			alphaBuf = append(alphaBuf, byte(a>>8))
			if a != 0xffff {
				hasAlpha = true
			}
		}
	}
	dict := fmt.Sprintf("/Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8", iw, ih)
	extra := ""
	if hasAlpha {
		smask := w.addStream("/Type /XObject /Subtype /Image /ColorSpace /DeviceGray /BitsPerComponent 8", alphaBuf, true)
		// The SMask reference must live in the image dict, so it is appended now
		// that the object number is known.
		extra = fmt.Sprintf(" /SMask %d 0 R", smask)
	}
	ref := w.addStream(dict+extra, rgbBuf, true)
	return w.newImage(ref, iw, ih), nil
}

// newImage assigns the resource name /ImN.
func (w *pdfWriter) newImage(ref, iw, ih int) *embeddedImage {
	w.imageCount++
	return &embeddedImage{name: fmt.Sprintf("Im%d", w.imageCount), width: iw, height: ih, ref: ref}
}

// jpegSize reads the SOF marker for the frame geometry.
func jpegSize(data []byte) (w, h, comps int, err error) {
	for i := 2; i+9 < len(data); {
		if data[i] != 0xFF {
			i++
			continue
		}
		marker := data[i+1]
		i += 2
		if marker == 0xD8 || marker == 0xD9 || (marker >= 0xD0 && marker <= 0xD7) {
			continue
		}
		if i+2 > len(data) {
			break
		}
		length := int(binary.BigEndian.Uint16(data[i : i+2]))
		if length < 2 {
			break
		}
		if marker >= 0xC0 && marker <= 0xCF && marker != 0xC4 && marker != 0xC8 && marker != 0xCC {
			if i+8 > len(data) {
				break
			}
			h = int(binary.BigEndian.Uint16(data[i+3 : i+5]))
			w = int(binary.BigEndian.Uint16(data[i+5 : i+7]))
			comps = int(data[i+7])
			if w > 0 && h > 0 {
				return w, h, comps, nil
			}
			break
		}
		i += length
	}
	return 0, 0, 0, fmt.Errorf("malformed JPEG")
}
