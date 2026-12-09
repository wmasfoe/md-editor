package pdf

import (
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/wmasfoe/md-editor/internal/mermaid"
)

// rgb is an sRGB color. The zero value is black.
type rgb struct {
	R, G, B uint8
}

// hexColor parses "#rrggbb" / "#rgb" and returns black for anything else, so a
// malformed palette constant can never panic the exporter.
func hexColor(s string) rgb {
	s = strings.TrimPrefix(strings.TrimSpace(s), "#")
	if len(s) == 3 {
		s = string([]byte{s[0], s[0], s[1], s[1], s[2], s[2]})
	}
	if len(s) != 6 {
		return rgb{}
	}
	v, err := strconv.ParseUint(s, 16, 32)
	if err != nil {
		return rgb{}
	}
	return rgb{R: uint8(v >> 16), G: uint8(v >> 8), B: uint8(v)}
}

// Hex renders the color as "#rrggbb".
func (c rgb) Hex() string {
	return fmt.Sprintf("#%02x%02x%02x", c.R, c.G, c.B)
}

// fillOp renders the PDF fill-color operator (non-stroking color space).
func (c rgb) fillOp() string {
	return fmt.Sprintf("%s %s %s rg", fnum(float32(c.R)/255), fnum(float32(c.G)/255), fnum(float32(c.B)/255))
}

// strokeOp renders the PDF stroke-color operator.
func (c rgb) strokeOp() string {
	return fmt.Sprintf("%s %s %s RG", fnum(float32(c.R)/255), fnum(float32(c.G)/255), fnum(float32(c.B)/255))
}

// alertPalette colors one GitHub alert kind.
type alertPalette struct {
	Accent rgb
	Bg     rgb
	Title  rgb
}

// docPalette is the full export palette: the same warm-paper/graphite tokens
// the WYSIWYG canvas uses (internal/theme/palette.go), restated here so the
// [零 UI] exporter never imports a GUI package.
type docPalette struct {
	Dark bool

	Bg, Surface, Text, Heading, Muted, Link rgb

	Rule, QuoteBar, QuoteText rgb

	CodeBg, CodeBorder, CodeText, CodeLang rgb
	InlineCodeBg, InlineCodeFg             rgb
	HighlightBg, HighlightFg               rgb

	TableHeaderBg, TableHeaderText, TableRowBg, TableAltBg, TableBorder rgb

	MathCardBg, MathCardBorder, MathErrorBg, MathErrorText rgb

	CheckboxBorder, CheckboxFill, CheckboxMark rgb

	Alerts [6]alertPalette

	syntax SyntaxPalette

	Mermaid [28]rgb
}

// SyntaxPalette holds the resolved code-highlighting colors.
type SyntaxPalette struct {
	Keyword, String, Comment, Number, Type, Function rgb
	Operator, Punctuation, Property, Constant, Tag   rgb
	Plain                                            rgb
}

// ColorFor returns the color of a canonical token kind name, defaulting to Plain.
func (p SyntaxPalette) ColorFor(kindName string) rgb {
	switch strings.ToLower(strings.TrimSpace(kindName)) {
	case "keyword":
		return p.Keyword
	case "string":
		return p.String
	case "comment":
		return p.Comment
	case "number", "numeric":
		return p.Number
	case "type", "typename", "class", "struct", "enum", "interface":
		return p.Type
	case "function", "func", "method":
		return p.Function
	case "operator":
		return p.Operator
	case "punctuation", "punct", "delimiter":
		return p.Punctuation
	case "property", "field", "attribute":
		return p.Property
	case "constant", "boolean", "bool", "literal":
		return p.Constant
	case "tag", "element":
		return p.Tag
	default:
		return p.Plain
	}
}

// lightPalette mirrors theme.Light(): warm paper under dark ink.
var lightPalette = docPalette{
	Bg:      hexColor("#faf7f2"),
	Surface: hexColor("#ffffff"),
	Text:    hexColor("#16181b"),
	Heading: hexColor("#111316"),
	Muted:   hexColor("#5a5f66"),
	Link:    hexColor("#2b5c8a"),

	Rule:      hexColor("#ded7cb"),
	QuoteBar:  hexColor("#d8cdbc"),
	QuoteText: hexColor("#5a5f66"),

	CodeBg:          hexColor("#f4f0e9"),
	CodeBorder:      hexColor("#e2dacc"),
	CodeText:        hexColor("#2a2c2f"),
	CodeLang:        hexColor("#8a8f96"),
	InlineCodeBg:    hexColor("#f1eae0"),
	InlineCodeFg:    hexColor("#6b3a22"),
	HighlightBg:     hexColor("#fbefc9"),
	HighlightFg:     hexColor("#3b2e14"),
	TableHeaderBg:   hexColor("#f1ece3"),
	TableHeaderText: hexColor("#22252a"),
	TableRowBg:      hexColor("#ffffff"),
	TableAltBg:      hexColor("#f8f5ef"),
	TableBorder:     hexColor("#d9d2c5"),

	MathCardBg:     hexColor("#f4f0e9"),
	MathCardBorder: hexColor("#e2dacc"),
	MathErrorBg:    hexColor("#fbeae7"),
	MathErrorText:  hexColor("#8f2117"),

	CheckboxBorder: hexColor("#b9b0a2"),
	CheckboxFill:   hexColor("#8a4b2a"),
	CheckboxMark:   hexColor("#ffffff"),

	Alerts: [6]alertPalette{
		{},
		{Accent: hexColor("#2e5c8a"), Bg: hexColor("#eaf1f9"), Title: hexColor("#234a70")},
		{Accent: hexColor("#2f6b3a"), Bg: hexColor("#eaf4ea"), Title: hexColor("#25552e")},
		{Accent: hexColor("#4b4f8a"), Bg: hexColor("#eeedf7"), Title: hexColor("#3a3d6e")},
		{Accent: hexColor("#8a5a00"), Bg: hexColor("#fbf0d7"), Title: hexColor("#6b4600")},
		{Accent: hexColor("#a82a1e"), Bg: hexColor("#fbeae7"), Title: hexColor("#842015")},
	},

	syntax: SyntaxPalette{
		Keyword:     hexColor("#a0402f"),
		String:      hexColor("#2f6b3a"),
		Comment:     hexColor("#8a8f96"),
		Number:      hexColor("#8a5a00"),
		Type:        hexColor("#2e5c8a"),
		Function:    hexColor("#5e3b8c"),
		Operator:    hexColor("#5a5f66"),
		Punctuation: hexColor("#74797f"),
		Property:    hexColor("#2f6b5e"),
		Constant:    hexColor("#8a5a00"),
		Tag:         hexColor("#a3402f"),
		Plain:       hexColor("#2a2c2f"),
	},

	Mermaid: [28]rgb{
		{},
		hexColor("#faf7f2"), // CanvasBg
		hexColor("#ffffff"), // NodeFill
		hexColor("#cfc7b8"), // NodeStroke
		hexColor("#16181b"), // NodeText
		hexColor("#f2e5dc"), // AccentFill
		hexColor("#8a4b2a"), // AccentStroke
		hexColor("#f3efe7"), // SubgraphFill
		hexColor("#ddd5c7"), // SubgraphStroke
		hexColor("#4a4f55"), // SubgraphTitle
		hexColor("#8a8275"), // EdgeStroke
		hexColor("#fbf8f2"), // EdgeLabelBg
		hexColor("#3a3f45"), // EdgeLabelText
		hexColor("#fbf3dc"), // NoteFill
		hexColor("#d8c48a"), // NoteStroke
		hexColor("#4a3a12"), // NoteText
		hexColor("#c7bfb1"), // Lifeline
		hexColor("#fbeae7"), // ErrorFill
		hexColor("#c4786d"), // ErrorStroke
		hexColor("#8f2117"), // ErrorText
		hexColor("#8a4b2a"), // Pie1 rust
		hexColor("#2b5c8a"), // Pie2 ink blue
		hexColor("#386b3a"), // Pie3 moss
		hexColor("#9c7508"), // Pie4 ochre
		hexColor("#6a3d96"), // Pie5 plum
		hexColor("#2f7168"), // Pie6 teal
		hexColor("#97304d"), // Pie7 wine
		hexColor("#6e7278"), // Pie8 slate
	},
}

// darkPalette mirrors theme.Dark(): graphite under warm ink.
var darkPalette = docPalette{
	Dark:    true,
	Bg:      hexColor("#17191c"),
	Surface: hexColor("#1f2226"),
	Text:    hexColor("#e8e5de"),
	Heading: hexColor("#f2efe8"),
	Muted:   hexColor("#a3a9b0"),
	Link:    hexColor("#7fb0de"),

	Rule:      hexColor("#33383d"),
	QuoteBar:  hexColor("#3f454b"),
	QuoteText: hexColor("#a3a9b0"),

	CodeBg:          hexColor("#1b1e22"),
	CodeBorder:      hexColor("#2e3338"),
	CodeText:        hexColor("#d6d3cc"),
	CodeLang:        hexColor("#8a9198"),
	InlineCodeBg:    hexColor("#2a2621"),
	InlineCodeFg:    hexColor("#e0b08a"),
	HighlightBg:     hexColor("#3d3320"),
	HighlightFg:     hexColor("#f3e6c8"),
	TableHeaderBg:   hexColor("#21242a"),
	TableHeaderText: hexColor("#edeae3"),
	TableRowBg:      hexColor("#181b1f"),
	TableAltBg:      hexColor("#1b1e23"),
	TableBorder:     hexColor("#33383d"),

	MathCardBg:     hexColor("#1b1e22"),
	MathCardBorder: hexColor("#2e3338"),
	MathErrorBg:    hexColor("#331c1b"),
	MathErrorText:  hexColor("#f0a79e"),

	CheckboxBorder: hexColor("#4a5057"),
	CheckboxFill:   hexColor("#d98b5f"),
	CheckboxMark:   hexColor("#17191c"),

	Alerts: [6]alertPalette{
		{},
		{Accent: hexColor("#6fa6d6"), Bg: hexColor("#1b2530"), Title: hexColor("#a8c8e8")},
		{Accent: hexColor("#6faf7a"), Bg: hexColor("#1a261c"), Title: hexColor("#a9d3af")},
		{Accent: hexColor("#9c93d4"), Bg: hexColor("#22202e"), Title: hexColor("#c3bce6")},
		{Accent: hexColor("#e0a94a"), Bg: hexColor("#2b2413"), Title: hexColor("#efce8a")},
		{Accent: hexColor("#e3695c"), Bg: hexColor("#2c1b1a"), Title: hexColor("#f0a79e")},
	},

	syntax: SyntaxPalette{
		Keyword:     hexColor("#e0a272"),
		String:      hexColor("#9bc77f"),
		Comment:     hexColor("#767c84"),
		Number:      hexColor("#e8c479"),
		Type:        hexColor("#8fb8de"),
		Function:    hexColor("#c4a6e8"),
		Operator:    hexColor("#b9bfc7"),
		Punctuation: hexColor("#8a9198"),
		Property:    hexColor("#86c6b4"),
		Constant:    hexColor("#e8c479"),
		Tag:         hexColor("#e88b7b"),
		Plain:       hexColor("#d6d3cc"),
	},

	Mermaid: [28]rgb{
		{},
		hexColor("#17191c"), // CanvasBg
		hexColor("#22262d"), // NodeFill
		hexColor("#3b414c"), // NodeStroke
		hexColor("#e8e5de"), // NodeText
		hexColor("#33261f"), // AccentFill
		hexColor("#d98b5f"), // AccentStroke
		hexColor("#1c1f25"), // SubgraphFill
		hexColor("#333944"), // SubgraphStroke
		hexColor("#a3a9b0"), // SubgraphTitle
		hexColor("#7c838c"), // EdgeStroke
		hexColor("#23272d"), // EdgeLabelBg
		hexColor("#cfd4da"), // EdgeLabelText
		hexColor("#2d281b"), // NoteFill
		hexColor("#5a4d2b"), // NoteStroke
		hexColor("#e7d6a6"), // NoteText
		hexColor("#444b54"), // Lifeline
		hexColor("#331c1b"), // ErrorFill
		hexColor("#6e3b34"), // ErrorStroke
		hexColor("#f0a79e"), // ErrorText
		hexColor("#d98b5f"), // Pie1 rust
		hexColor("#7fb0de"), // Pie2 ink blue
		hexColor("#9cb873"), // Pie3 moss
		hexColor("#d2b062"), // Pie4 ochre
		hexColor("#b39ae0"), // Pie5 plum
		hexColor("#78c3b0"), // Pie6 teal
		hexColor("#e0799c"), // Pie7 wine
		hexColor("#a8aeb6"), // Pie8 slate
	},
}

// paletteFor returns the palette for a resolved (light/dark) theme.
func paletteFor(t ThemeMode) *docPalette {
	if resolveTheme(t) == ThemeDark {
		return &darkPalette
	}
	return &lightPalette
}

// alertRoleFor maps a parser-alert value (1..5) onto a palette index.
func alertRoleFor(alert uint8) int {
	if alert < 1 || alert > 5 {
		return 1
	}
	return int(alert)
}

// mermaidRoleRGB maps a mermaid.ColorRole onto the resolved palette.
func mermaidRoleRGB(role mermaid.ColorRole, pal *docPalette) rgb {
	if int(role) >= 0 && int(role) < len(pal.Mermaid) {
		return pal.Mermaid[role]
	}
	return pal.Text
}

// roleIndex clamps a role to the palette array bounds.
func roleIndex(role mermaid.ColorRole) int {
	if role >= 0 && role < mermaid.ColorRole(len(lightPalette.Mermaid)) {
		return int(role)
	}
	return int(mermaid.RoleNodeText)
}

// mermaidRoleNames is the kebab-case name per ColorRole, in declaration order.
var mermaidRoleNames = [28]string{
	"none",
	"canvas-bg",
	"node-fill",
	"node-stroke",
	"node-text",
	"accent-fill",
	"accent-stroke",
	"subgraph-fill",
	"subgraph-stroke",
	"subgraph-title",
	"edge-stroke",
	"edge-label-bg",
	"edge-label-text",
	"note-fill",
	"note-stroke",
	"note-text",
	"lifeline",
	"error-fill",
	"error-stroke",
	"error-text",
	"pie-1",
	"pie-2",
	"pie-3",
	"pie-4",
	"pie-5",
	"pie-6",
	"pie-7",
	"pie-8",
}

// mermaidRoleName returns the stable CSS name of a role.
func mermaidRoleName(role mermaid.ColorRole) string {
	if i := roleIndex(role); i >= 0 && i < len(mermaidRoleNames) {
		return mermaidRoleNames[i]
	}
	return "node-text"
}

// cssVarFor returns the CSS variable reference (with light fallback) of a role.
func cssVarFor(role mermaid.ColorRole) string {
	return "var(--ink-m-" + mermaidRoleName(role) + ", " + lightPalette.Mermaid[roleIndex(role)].Hex() + ")"
}

// cssVarsBlock renders the :root custom properties of one palette for HTML.
func cssVarsBlock(p *docPalette, indent string) string {
	var b strings.Builder
	add := func(name, value string) {
		b.WriteString(indent)
		b.WriteString("--ink-")
		b.WriteString(name)
		b.WriteString(": ")
		b.WriteString(value)
		b.WriteString(";\n")
	}
	add("bg", p.Bg.Hex())
	add("surface", p.Surface.Hex())
	add("text", p.Text.Hex())
	add("heading", p.Heading.Hex())
	add("muted", p.Muted.Hex())
	add("link", p.Link.Hex())
	add("rule", p.Rule.Hex())
	add("quote-bar", p.QuoteBar.Hex())
	add("quote-text", p.QuoteText.Hex())
	add("code-bg", p.CodeBg.Hex())
	add("code-border", p.CodeBorder.Hex())
	add("code-text", p.CodeText.Hex())
	add("code-lang", p.CodeLang.Hex())
	add("inline-code-bg", p.InlineCodeBg.Hex())
	add("inline-code-fg", p.InlineCodeFg.Hex())
	add("highlight-bg", p.HighlightBg.Hex())
	add("highlight-fg", p.HighlightFg.Hex())
	add("table-header-bg", p.TableHeaderBg.Hex())
	add("table-header-text", p.TableHeaderText.Hex())
	add("table-row-bg", p.TableRowBg.Hex())
	add("table-alt-bg", p.TableAltBg.Hex())
	add("table-border", p.TableBorder.Hex())
	add("math-bg", p.MathCardBg.Hex())
	add("math-border", p.MathCardBorder.Hex())
	add("math-error-bg", p.MathErrorBg.Hex())
	add("math-error-text", p.MathErrorText.Hex())
	add("checkbox-border", p.CheckboxBorder.Hex())
	add("checkbox-fill", p.CheckboxFill.Hex())
	add("checkbox-mark", p.CheckboxMark.Hex())
	for name, c := range map[string]rgb{
		"tok-keyword":     p.syntax.Keyword,
		"tok-string":      p.syntax.String,
		"tok-comment":     p.syntax.Comment,
		"tok-number":      p.syntax.Number,
		"tok-type":        p.syntax.Type,
		"tok-function":    p.syntax.Function,
		"tok-operator":    p.syntax.Operator,
		"tok-punctuation": p.syntax.Punctuation,
		"tok-property":    p.syntax.Property,
		"tok-constant":    p.syntax.Constant,
		"tok-tag":         p.syntax.Tag,
		"tok-plain":       p.syntax.Plain,
	} {
		add(name, c.Hex())
	}
	for i := 1; i <= 5; i++ {
		add("alert-"+alertNameLower(i)+"-accent", p.Alerts[i].Accent.Hex())
		add("alert-"+alertNameLower(i)+"-bg", p.Alerts[i].Bg.Hex())
		add("alert-"+alertNameLower(i)+"-title", p.Alerts[i].Title.Hex())
	}
	for i := 1; i < len(mermaidRoleNames); i++ {
		add("m-"+mermaidRoleNames[i], p.Mermaid[i].Hex())
	}
	return strings.TrimSuffix(b.String(), "\n")
}

// alertNameLower maps an alert index (1..5) to its lower-case GitHub name.
func alertNameLower(alert int) string {
	switch alert {
	case 2:
		return "tip"
	case 3:
		return "important"
	case 4:
		return "warning"
	case 5:
		return "caution"
	default:
		return "note"
	}
}

// alertDisplayName maps an alert index (1..5) to its GitHub display name.
func alertDisplayName(alert int) string {
	switch alert {
	case 2:
		return "TIP"
	case 3:
		return "IMPORTANT"
	case 4:
		return "WARNING"
	case 5:
		return "CAUTION"
	default:
		return "NOTE"
	}
}

// Numeric helpers shared by the layout and writer code.

// finite reports whether v is neither NaN nor infinite.
func finite(v float32) bool {
	return !math.IsNaN(float64(v)) && !math.IsInf(float64(v), 0)
}

// san replaces NaN/Inf with 0 so no PDF operator can leak an invalid number.
func san(v float32) float32 {
	if finite(v) {
		return v
	}
	return 0
}

// clamp32 bounds v into [lo, hi] and is NaN-safe.
func clamp32(v, lo, hi float32) float32 {
	v = san(v)
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// min32 / max32 return the smaller/larger value, NaN-safe.
func min32(a, b float32) float32 {
	if !finite(a) {
		return san(b)
	}
	if !finite(b) {
		return a
	}
	if a < b {
		return a
	}
	return b
}

func max32(a, b float32) float32 {
	if !finite(a) {
		return san(b)
	}
	if !finite(b) {
		return a
	}
	if a > b {
		return a
	}
	return b
}

// fnum formats a float for a PDF operator with 3 decimals and no exponent,
// which keeps content streams compact and locale independent.
func fnum(v float32) string {
	v = san(v)
	s := strconv.FormatFloat(float64(v), 'f', 3, 32)
	s = strings.TrimRight(s, "0")
	s = strings.TrimRight(s, ".")
	if s == "" || s == "-0" || s == "-" {
		return "0"
	}
	return s
}
