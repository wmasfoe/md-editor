package mermaid

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
)

// Pie geometry constants.
const (
	pieRadius      float32 = 96
	piePad         float32 = 20
	pieLegendGap   float32 = 48
	pieLegendRowH  float32 = 23
	pieLegendBox   float32 = 14
	maxPieSlices           = 64
	pieArcSegments         = 24
)

// pieSlice is one parsed slice with its resolved share.
type pieSlice struct {
	label string
	value float64
	pct   float64
}

// layoutPie parses and lays out a pie chart, returning the scene and the slices
// so callers (and tests) can reason about the data independently of geometry.
func layoutPie(src string, m TextMeasurer, fs float32) (Scene, []pieSlice, error) {
	title, showData, slices, err := parsePie(src)
	if err != nil {
		return Scene{}, nil, err
	}
	sc := Scene{Kind: KindPie}

	// Title block.
	titleFS := fs * 1.1
	titleTB := measureText(m, title, titleFS, true, 420)
	titleH := float32(0)
	if title != "" {
		titleH = titleTB.h + 16
	}

	// Legend rows: swatch, label, share (plus the raw value with showData).
	labelTBs := make([]textBlock, len(slices))
	valueTBs := make([]textBlock, len(slices))
	maxLabelW, maxValueW := float32(0), float32(0)
	for i, s := range slices {
		labelTBs[i] = measureText(m, s.label, fs, false, 220)
		text := fmt.Sprintf("%.1f%%", s.pct)
		if showData {
			text = fmt.Sprintf("%s  %s", formatPieValue(s.value), text)
		}
		valueTBs[i] = measureText(m, text, fs, false, 220)
		maxLabelW = max32(maxLabelW, labelTBs[i].w)
		maxValueW = max32(maxValueW, valueTBs[i].w)
	}
	legendW := pieLegendBox + 10 + maxLabelW + 14 + maxValueW

	contentW := 2*pieRadius + pieLegendGap + legendW
	width := contentW + 2*piePad
	if title != "" {
		width = max32(width, titleTB.w+2*piePad)
	}
	offsetX := (width - contentW) / 2
	cx := offsetX + piePad + pieRadius
	cy := piePad + titleH + pieRadius

	if title != "" {
		appendTextBlock(&sc, titleTB, width/2-titleTB.w/2, piePad, RoleNodeText, titleFS, true)
	}

	// Slices: clockwise from 12 o'clock, 24 segments per arc for a smooth edge.
	angle := -math.Pi / 2
	for i, s := range slices {
		sweep := s.pct / 100 * 2 * math.Pi
		if !(sweep > 0) {
			continue
		}
		pts := make([][2]float32, 0, pieArcSegments+3)
		pts = append(pts, [2]float32{cx, cy})
		for k := 0; k <= pieArcSegments; k++ {
			a := angle + sweep*float64(k)/pieArcSegments
			pts = append(pts, [2]float32{
				cx + pieRadius*cos32(a),
				cy + pieRadius*sin32(a),
			})
		}
		pts = append(pts, [2]float32{cx, cy})
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind:        ShapePolygon,
			Points:      pts,
			FillRole:    pieRole(i),
			StrokeRole:  RoleCanvasBg,
			StrokeWidth: 1.5,
		})
		angle += sweep
	}

	// Legend, vertically centred against the disc.
	legendX := offsetX + piePad + 2*pieRadius + pieLegendGap
	rowsH := pieLegendRowH * float32(len(slices))
	rowY := cy - rowsH/2
	for i := range slices {
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind:     ShapeRect,
			X:        legendX,
			Y:        rowY + (pieLegendRowH-pieLegendBox)/2,
			W:        pieLegendBox,
			H:        pieLegendBox,
			Radius:   3,
			FillRole: pieRole(i),
		})
		appendTextBlockLeft(&sc, labelTBs[i], legendX+pieLegendBox+10,
			rowY+(pieLegendRowH-labelTBs[i].h)/2, RoleNodeText, fs, false)
		appendTextBlockLeft(&sc, valueTBs[i], legendX+pieLegendBox+10+maxLabelW+14,
			rowY+(pieLegendRowH-valueTBs[i].h)/2, RoleEdgeLabelText, fs, false)
		rowY += pieLegendRowH
	}
	return sc, slices, nil
}

// pieRole maps a slice index onto the eight cyclic pie colour roles.
func pieRole(i int) ColorRole {
	return RolePie1 + ColorRole(i%8)
}

// formatPieValue prints a slice value without a trailing ".0" for integers.
func formatPieValue(v float64) string {
	if math.Abs(v-math.Round(v)) < 1e-9 {
		return strconv.FormatInt(int64(math.Round(v)), 10)
	}
	return strconv.FormatFloat(v, 'f', 1, 64)
}

// parsePie reads `pie [showData]`, `title …` and `"label" : value` lines.
func parsePie(src string) (title string, showData bool, slices []pieSlice, err error) {
	headerSeen := false
	for _, raw := range strings.Split(src, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(line, "%%") {
			continue
		}
		lower := strings.ToLower(line)
		if !headerSeen {
			headerSeen = true
			if hasKeyword(lower, "pie") {
				rest := strings.TrimSpace(line[len("pie"):])
				for rest != "" {
					lowerRest := strings.ToLower(rest)
					switch {
					case hasKeyword(lowerRest, "showdata"):
						showData = true
						rest = strings.TrimSpace(rest[len("showdata"):])
					case hasKeyword(lowerRest, "title"):
						title = stripWrappingQuotes(strings.TrimSpace(rest[len("title"):]))
						rest = ""
					default:
						rest = ""
					}
				}
				continue
			}
		}
		switch {
		case hasKeyword(lower, "title"):
			title = stripWrappingQuotes(strings.TrimSpace(line[len("title"):]))
			continue
		case hasKeyword(lower, "acctitle"), hasKeyword(lower, "accdescr"):
			continue
		}
		idx := strings.LastIndex(line, ":")
		if idx <= 0 {
			continue
		}
		label := stripWrappingQuotes(strings.TrimSpace(line[:idx]))
		rawValue := strings.TrimSpace(line[idx+1:])
		value, perr := strconv.ParseFloat(rawValue, 64)
		if perr != nil || math.IsNaN(value) || math.IsInf(value, 0) || value <= 0 || label == "" {
			continue
		}
		if len(slices) >= maxPieSlices {
			return "", false, nil, fmt.Errorf("饼图分片数量超过上限 %d", maxPieSlices)
		}
		slices = append(slices, pieSlice{label: label, value: value})
	}
	if len(slices) == 0 {
		return "", false, nil, errors.New(`没有有效的分片数据（形如 "分类" : 30）`)
	}
	pcts := piePercentages(slices)
	for i := range slices {
		slices[i].pct = pcts[i]
	}
	return title, showData, slices, nil
}

// piePercentages distributes 1000 tenths of a percent with the largest-remainder
// method, so the printed shares always add up to exactly 100.0.
func piePercentages(slices []pieSlice) []float64 {
	n := len(slices)
	out := make([]float64, n)
	if n == 0 {
		return out
	}
	total := 0.0
	for _, s := range slices {
		total += s.value
	}
	if total <= 0 || math.IsNaN(total) || math.IsInf(total, 0) {
		return out
	}
	units := make([]int, n)
	remainders := make([]float64, n)
	sum := 0
	for i, s := range slices {
		exact := s.value / total * 1000
		floor := math.Floor(exact)
		u := int(floor)
		if u < 1 {
			u = 1 // keep a hairline so every declared slice is drawn
		}
		units[i] = u
		remainders[i] = exact - floor
		sum += u
	}
	for sum > 1000 {
		hi := 0
		for i := 1; i < n; i++ {
			if units[i] > units[hi] {
				hi = i
			}
		}
		if units[hi] <= 1 {
			break
		}
		units[hi]--
		sum--
	}
	order := make([]int, n)
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(a, b int) bool { return remainders[order[a]] > remainders[order[b]] })
	for k := 0; sum < 1000; k++ {
		units[order[k%n]]++
		sum++
	}
	for i := range out {
		out[i] = float64(units[i]) / 10
	}
	return out
}
