package mermaid

import (
	"math"
	"strings"
)

// Bounds for label text. Labels are clamped so a hostile or accidental giant
// label can neither exhaust memory nor blow up a diagram's width.
const (
	maxLabelRunes   = 240
	maxNodeTextWide = 320
	maxTextLines    = 24
)

// lineHeightFactor is the fallback line advance relative to the font size.
const lineHeightFactor float32 = 1.34

// textBlock is a measured, line-broken label.
type textBlock struct {
	lines []string
	w, h  float32
	lineH float32
}

// labelLines normalises a Mermaid label into display lines: it strips wrapping
// quotes, converts <br> variants to newlines, decodes the HTML-ish entities
// Mermaid allows, clamps the length and drops trailing empty lines.
func labelLines(raw string) []string {
	s := strings.TrimSpace(strings.ReplaceAll(raw, "\r", ""))
	s = stripWrappingQuotes(s)
	s = replaceBR(s)
	s = decodeEntities(s)
	s = strings.TrimSpace(s)
	s = clampRunes(s, maxLabelRunes)
	if s == "" {
		return []string{""}
	}
	lines := strings.Split(s, "\n")
	for i := range lines {
		lines[i] = strings.TrimSpace(lines[i])
	}
	for len(lines) > 1 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) > maxTextLines {
		lines = lines[:maxTextLines]
		lines[maxTextLines-1] += "…"
	}
	return lines
}

// stripWrappingQuotes removes one pair of matching quotes around the whole label.
func stripWrappingQuotes(s string) string {
	if len(s) < 2 {
		return s
	}
	if (s[0] == '"' && s[len(s)-1] == '"') || (s[0] == '\'' && s[len(s)-1] == '\'') {
		return strings.TrimSpace(s[1 : len(s)-1])
	}
	return s
}

// replaceBR rewrites case-insensitive <br>, <br/>, <br /> into newlines while
// leaving every other angle-bracket sequence untouched.
func replaceBR(s string) string {
	if !strings.Contains(strings.ToLower(s), "<br") {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); {
		if n := matchBR(s[i:]); n > 0 {
			b.WriteByte('\n')
			i += n
			continue
		}
		b.WriteByte(s[i])
		i++
	}
	return b.String()
}

func matchBR(s string) int {
	if len(s) >= 4 && s[0] == '<' && s[3] == '>' && ciEqualASCII(s[1:3], "br") {
		return 4
	}
	if len(s) >= 5 && s[0] == '<' && s[4] == '>' && ciEqualASCII(s[1:4], "br/") {
		return 5
	}
	if len(s) >= 6 && s[0] == '<' && s[5] == '>' && ciEqualASCII(s[1:5], "br /") {
		return 6
	}
	return 0
}

func ciEqualASCII(got, want string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := 0; i < len(got); i++ {
		c := got[i]
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		if c != want[i] {
			return false
		}
	}
	return true
}

var entityReplacer = strings.NewReplacer(
	"#quot;", `"`,
	"#amp;", "&",
	"#lt;", "<",
	"#gt;", ">",
	"#nbsp;", " ",
	"#39;", "'",
	"&quot;", `"`,
	"&apos;", "'",
	"&amp;", "&",
	"&lt;", "<",
	"&gt;", ">",
	"&nbsp;", " ",
)

func decodeEntities(s string) string {
	if !strings.ContainsAny(s, "&#") {
		return s
	}
	return entityReplacer.Replace(s)
}

// clampRunes truncates s to at most n runes, appending an ellipsis when cut.
func clampRunes(s string, n int) string {
	if n <= 0 {
		return ""
	}
	count := 0
	for i := range s {
		if count == n {
			return s[:i] + "…"
		}
		count++
	}
	return s
}

// measureText measures raw after normalisation and optional word wrapping.
// wrapW <= 0 disables wrapping.
func measureText(m TextMeasurer, raw string, fs float32, bold bool, wrapW float32) textBlock {
	if m == nil {
		m = DefaultMeasurer{}
	}
	if !(fs > 0) || math.IsInf(float64(fs), 0) {
		fs = defaultFontSize
	}
	lines := labelLines(raw)
	out := make([]string, 0, len(lines))
	lineH := fs * lineHeightFactor
	for _, ln := range lines {
		w, h := m.Measure(ln, fs, bold)
		if finite(h) && h > lineH {
			lineH = h
		}
		if wrapW > 0 && finite(w) && w > wrapW+0.6 {
			out = append(out, wrapText(m, ln, fs, bold, wrapW)...)
			continue
		}
		out = append(out, ln)
	}
	if len(out) == 0 {
		out = []string{""}
	}
	best := float32(0)
	for _, ln := range out {
		w, _ := m.Measure(ln, fs, bold)
		if finite(w) && w > best {
			best = w
		}
	}
	return textBlock{lines: out, w: best, h: lineH * float32(len(out)), lineH: lineH}
}

// runeSizer caches single-rune advances so wrapping stays linear in label size
// even with an expensive platform measurer.
type runeSizer struct {
	m     TextMeasurer
	fs    float32
	bold  bool
	cache map[rune]float32
}

func (r *runeSizer) width(ch rune) float32 {
	if w, ok := r.cache[ch]; ok {
		return w
	}
	w, _ := r.m.Measure(string(ch), r.fs, r.bold)
	if !finite(w) || w <= 0 {
		w = r.fs * 0.5
	}
	r.cache[ch] = w
	return w
}

// wrapText greedily breaks one line at spaces, or anywhere for CJK-like runs,
// so that each piece is at most maxW wide by the per-rune estimate.
func wrapText(m TextMeasurer, line string, fs float32, bold bool, maxW float32) []string {
	runes := []rune(line)
	if len(runes) == 0 {
		return []string{""}
	}
	sz := &runeSizer{m: m, fs: fs, bold: bold, cache: make(map[rune]float32)}
	out := make([]string, 0, len(runes)/8+1)
	start := 0
	lastSpace := -1
	var cur float32
	for i, ch := range runes {
		w := sz.width(ch)
		if cur+w > maxW && i > start {
			cut := i
			if lastSpace >= start {
				cut = lastSpace
			}
			if cut <= start {
				cut = i
			}
			if seg := strings.TrimSpace(string(runes[start:cut])); seg != "" {
				out = append(out, seg)
			}
			start = cut
			cur = 0
			lastSpace = -1
			for _, r2 := range runes[start:i] {
				cur += sz.width(r2)
			}
		}
		cur += w
		if ch == ' ' || ch == '\t' {
			lastSpace = i
		}
	}
	if seg := strings.TrimSpace(string(runes[start:])); seg != "" {
		out = append(out, seg)
	}
	if len(out) == 0 {
		out = append(out, strings.TrimSpace(line))
	}
	return out
}

// finite reports whether v is neither NaN nor an infinity.
func finite(v float32) bool {
	f := float64(v)
	return !math.IsNaN(f) && !math.IsInf(f, 0)
}

// max32 / min32 are float32 helpers that keep NaN out of comparisons.
func max32(a, b float32) float32 {
	if a > b {
		return a
	}
	return b
}

func min32(a, b float32) float32 {
	if a < b {
		return a
	}
	return b
}

// hypot32 is math.Hypot for float32.
func hypot32(dx, dy float32) float32 {
	return float32(math.Hypot(float64(dx), float64(dy)))
}

func sin32(v float64) float32 { return float32(math.Sin(v)) }
func cos32(v float64) float32 { return float32(math.Cos(v)) }
