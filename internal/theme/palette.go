package theme

import (
	"strings"

	"github.com/egoist/mygo/plugins/glass"
	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// SidebarMaterial hands the sidebar a glass.Glass, so the glass must satisfy
// ui.Material: this fails to compile if a MyGo upgrade changes the interface.
var _ ui.Material = glass.Glass{}

// AlertColors is the set of colors of one GitHub alert block.
type AlertColors struct {
	// Accent colors the block's left bar and its icon.
	Accent style.Color
	// Background fills the block.
	Background style.Color
	// Title colors the alert's title line, as GitHub's "[!NOTE]" becomes.
	Title style.Color
}

// SyntaxColors is the code-highlighting palette of the editor and of fenced
// code blocks in the WYSIWYG canvas.
type SyntaxColors struct {
	// Keyword colors keywords and declarations: if, return, func.
	Keyword style.Color
	// String colors string and rune literals.
	String style.Color
	// Comment colors comments.
	Comment style.Color
	// Number colors numeric literals.
	Number style.Color
	// Type colors type names and built-in types.
	Type style.Color
	// Function colors function and method names.
	Function style.Color
	// Operator colors operators.
	Operator style.Color
	// Punctuation colors brackets, commas and semicolons.
	Punctuation style.Color
	// Property colors field, key and attribute names.
	Property style.Color
	// Constant colors constants, booleans and nil.
	Constant style.Color
	// Tag colors markup tags and element names.
	Tag style.Color
	// Plain colors every other token, and stands in for an unknown token kind.
	Plain style.Color
}

// ColorForToken returns the color of the token kind named kindName, ignoring
// case: "keyword", "string", "comment", "number", "type", "function",
// "operator", "punctuation", "property", "constant", "tag". A name the palette
// does not know, an empty name included, returns Plain.
func (s SyntaxColors) ColorForToken(kindName string) style.Color {
	switch strings.ToLower(strings.TrimSpace(kindName)) {
	case "keyword":
		return s.Keyword
	case "string":
		return s.String
	case "comment":
		return s.Comment
	case "number", "numeric":
		return s.Number
	case "type", "typename", "class", "struct", "enum", "interface":
		return s.Type
	case "function", "func", "method":
		return s.Function
	case "operator":
		return s.Operator
	case "punctuation", "punct", "delimiter":
		return s.Punctuation
	case "property", "field", "attribute":
		return s.Property
	case "constant", "boolean", "bool", "literal":
		return s.Constant
	case "tag", "element":
		return s.Tag
	default:
		return s.Plain
	}
}

// Palette holds every color the Inkpoint window paints. It has no zero-value
// meaning: take one from Light, Dark or ForMode.
type Palette struct {
	// -- Surfaces and text --------------------------------------------------

	// Background fills the window behind everything else.
	Background style.Color
	// Surface is the face of a document page or a floating panel.
	Surface style.Color
	// SurfaceElevated is a surface lifted off Background: the settings window,
	// a popover, the active tab.
	SurfaceElevated style.Color
	// SidebarFallback is the sidebar's opaque background, used when the liquid
	// glass material is switched off.
	SidebarFallback style.Color
	// Border outlines panes, fields and separators.
	Border style.Color
	// BorderSubtle is a hairline inside a pane, as between rows.
	BorderSubtle style.Color
	// Text colors body text.
	Text style.Color
	// TextMuted colors secondary text: labels, metadata, the status line.
	TextMuted style.Color
	// TextFaint colors placeholders and disabled text.
	TextFaint style.Color
	// Accent colors primary actions, focus rings and the caret of active UI.
	Accent style.Color
	// AccentHover is Accent under the pointer.
	AccentHover style.Color
	// AccentSoft is a wash of Accent: the selected sidebar row.
	AccentSoft style.Color
	// Danger colors destructive actions and errors.
	Danger style.Color
	// Warning colors warnings and their icons.
	Warning style.Color
	// WarningBg fills a warning banner.
	WarningBg style.Color
	// Success colors confirmations.
	Success style.Color

	// -- Editor -------------------------------------------------------------

	// Heading colors heading text.
	Heading style.Color
	// Link colors a hyperlink.
	Link style.Color
	// LinkHover colors a hyperlink under the pointer.
	LinkHover style.Color
	// InlineCodeFg colors inline code text.
	InlineCodeFg style.Color
	// InlineCodeBg fills inline code.
	InlineCodeBg style.Color
	// CodeBlockBg fills a fenced code block.
	CodeBlockBg style.Color
	// CodeBlockBorder outlines a fenced code block.
	CodeBlockBorder style.Color
	// CodeLangBadge colors the language label of a code block.
	CodeLangBadge style.Color
	// HighlightBg fills a ==highlighted== run.
	HighlightBg style.Color
	// HighlightFg colors a ==highlighted== run.
	HighlightFg style.Color
	// QuoteBar colors the bar down a block quote's left edge.
	QuoteBar style.Color
	// QuoteText colors block-quote text.
	QuoteText style.Color
	// ThematicBreak colors a horizontal rule.
	ThematicBreak style.Color
	// SelectionBg fills a text selection.
	SelectionBg style.Color
	// Caret colors the text insertion caret.
	Caret style.Color
	// IMEUnderline underlines text being composed by an input method.
	IMEUnderline style.Color
	// FindMatchBg fills a find-in-document match.
	FindMatchBg style.Color
	// FindActiveMatchBg fills the match the find bar is on.
	FindActiveMatchBg style.Color
	// CheckboxBorder outlines a task-list checkbox.
	CheckboxBorder style.Color
	// CheckboxFill fills a checked task-list checkbox.
	CheckboxFill style.Color
	// CheckboxCheck colors the check mark inside it.
	CheckboxCheck style.Color
	// DirtyDot colors the unsaved-change dot of a document.
	DirtyDot style.Color
	// IndentGuide colors the indent guides of nested lists and quotes.
	IndentGuide style.Color
	// FrontmatterBg fills YAML front matter.
	FrontmatterBg style.Color
	// RawHTMLBg fills raw HTML shown as source.
	RawHTMLBg style.Color
	// DropBannerBg fills the banner shown while a file is dragged over the
	// window.
	DropBannerBg style.Color
	// DropBannerBorder outlines that banner.
	DropBannerBorder style.Color

	// -- GitHub alerts ------------------------------------------------------

	// AlertNote colors a "[!NOTE]" block.
	AlertNote AlertColors
	// AlertTip colors a "[!TIP]" block.
	AlertTip AlertColors
	// AlertImportant colors a "[!IMPORTANT]" block.
	AlertImportant AlertColors
	// AlertWarning colors a "[!WARNING]" block.
	AlertWarning AlertColors
	// AlertCaution colors a "[!CAUTION]" block.
	AlertCaution AlertColors

	// -- Code highlighting --------------------------------------------------

	// Syntax colors highlighted tokens.
	Syntax SyntaxColors
}

// AlertByIndex returns the colors of the GitHub alert with a parser.Alert
// value: 1 through 5 are Note, Tip, Important, Warning and Caution. Any other
// value, 0 (no alert) and anything past 5 included, returns the Note colors, so
// that a quote block still reads as an alert instead of vanishing.
//
// The numeric contract mirrors parser.Alert (NoAlert = 0 ... AlertCaution = 5)
// without importing the parser into a UI package.
func (p Palette) AlertByIndex(kind uint8) AlertColors {
	switch kind {
	case 2:
		return p.AlertTip
	case 3:
		return p.AlertImportant
	case 4:
		return p.AlertWarning
	case 5:
		return p.AlertCaution
	default:
		return p.AlertNote
	}
}

// lightPalette is Inkpoint's light theme: warm paper under dark ink, with a
// rust accent that reads like a stamp rather than a screen glow.
var lightPalette = Palette{
	Background:      style.Hex("#faf7f2"),
	Surface:         style.Hex("#ffffff"),
	SurfaceElevated: style.Hex("#f3efe8"),
	SidebarFallback: style.Hex("#f5f1ea"),
	Border:          style.Hex("#dad3c7"),
	BorderSubtle:    style.Hex("#e8e2d8"),
	Text:            style.Hex("#16181b"),
	TextMuted:       style.Hex("#5a5f66"),
	TextFaint:       style.Hex("#8a8f96"),
	Accent:          style.Hex("#8a4b2a"),
	AccentHover:     style.Hex("#6e3a1f"),
	AccentSoft:      style.Hex("#f2e5dc"),
	Danger:          style.Hex("#a82a1e"),
	Warning:         style.Hex("#8a5a00"),
	WarningBg:       style.Hex("#fbf0d7"),
	Success:         style.Hex("#2f6b3a"),

	Heading:   style.Hex("#111316"),
	Link:      style.Hex("#2b5c8a"),
	LinkHover: style.Hex("#1f4468"),

	InlineCodeFg:      style.Hex("#6b3a22"),
	InlineCodeBg:      style.Hex("#f1eae0"),
	CodeBlockBg:       style.Hex("#f4f0e9"),
	CodeBlockBorder:   style.Hex("#e2dacc"),
	CodeLangBadge:     style.Hex("#8a8f96"),
	HighlightBg:       style.Hex("#fbefc9"),
	HighlightFg:       style.Hex("#3b2e14"),
	QuoteBar:          style.Hex("#d8cdbc"),
	QuoteText:         style.Hex("#5a5f66"),
	ThematicBreak:     style.Hex("#ded7cb"),
	SelectionBg:       style.Hex("#f0e0d2"),
	Caret:             style.Hex("#8a4b2a"),
	IMEUnderline:      style.Hex("#c0703c"),
	FindMatchBg:       style.Hex("#fbebb8"),
	FindActiveMatchBg: style.Hex("#f3c86a"),
	CheckboxBorder:    style.Hex("#b9b0a2"),
	CheckboxFill:      style.Hex("#8a4b2a"),
	CheckboxCheck:     style.Hex("#ffffff"),
	DirtyDot:          style.Hex("#b0663a"),
	IndentGuide:       style.Hex("#e4ded2"),
	FrontmatterBg:     style.Hex("#f4f0e9"),
	RawHTMLBg:         style.Hex("#f1ede6"),
	DropBannerBg:      style.Hex("#f2e5dc"),
	DropBannerBorder:  style.Hex("#c99a6e"),

	AlertNote: AlertColors{
		Accent:     style.Hex("#2e5c8a"),
		Background: style.Hex("#eaf1f9"),
		Title:      style.Hex("#234a70"),
	},
	AlertTip: AlertColors{
		Accent:     style.Hex("#2f6b3a"),
		Background: style.Hex("#eaf4ea"),
		Title:      style.Hex("#25552e"),
	},
	AlertImportant: AlertColors{
		Accent:     style.Hex("#4b4f8a"),
		Background: style.Hex("#eeedf7"),
		Title:      style.Hex("#3a3d6e"),
	},
	AlertWarning: AlertColors{
		Accent:     style.Hex("#8a5a00"),
		Background: style.Hex("#fbf0d7"),
		Title:      style.Hex("#6b4600"),
	},
	AlertCaution: AlertColors{
		Accent:     style.Hex("#a82a1e"),
		Background: style.Hex("#fbeae7"),
		Title:      style.Hex("#842015"),
	},

	Syntax: SyntaxColors{
		Keyword:     style.Hex("#a0402f"),
		String:      style.Hex("#2f6b3a"),
		Comment:     style.Hex("#8a8f96"),
		Number:      style.Hex("#8a5a00"),
		Type:        style.Hex("#2e5c8a"),
		Function:    style.Hex("#5e3b8c"),
		Operator:    style.Hex("#5a5f66"),
		Punctuation: style.Hex("#74797f"),
		Property:    style.Hex("#2f6b5e"),
		Constant:    style.Hex("#8a5a00"),
		Tag:         style.Hex("#a3402f"),
		Plain:       style.Hex("#2a2c2f"),
	},
}

// darkPalette is Inkpoint's dark theme: eye-friendly graphite under warm
// off-white text, the same rust accent lifted until it carries on dark.
var darkPalette = Palette{
	Background:      style.Hex("#17191c"),
	Surface:         style.Hex("#1f2226"),
	SurfaceElevated: style.Hex("#262a2f"),
	SidebarFallback: style.Hex("#1b1e21"),
	Border:          style.Hex("#33383d"),
	BorderSubtle:    style.Hex("#2a2e33"),
	Text:            style.Hex("#e8e5de"),
	TextMuted:       style.Hex("#a3a9b0"),
	TextFaint:       style.Hex("#767c84"),
	Accent:          style.Hex("#d98b5f"),
	AccentHover:     style.Hex("#e8a277"),
	AccentSoft:      style.Hex("#33261f"),
	Danger:          style.Hex("#e3695c"),
	Warning:         style.Hex("#e0a94a"),
	WarningBg:       style.Hex("#33280f"),
	Success:         style.Hex("#6faf7a"),

	Heading:   style.Hex("#f2efe8"),
	Link:      style.Hex("#7fb0de"),
	LinkHover: style.Hex("#a3c8ec"),

	InlineCodeFg:      style.Hex("#e0b08a"),
	InlineCodeBg:      style.Hex("#2a2621"),
	CodeBlockBg:       style.Hex("#1b1e22"),
	CodeBlockBorder:   style.Hex("#2e3338"),
	CodeLangBadge:     style.Hex("#8a9198"),
	HighlightBg:       style.Hex("#3d3320"),
	HighlightFg:       style.Hex("#f3e6c8"),
	QuoteBar:          style.Hex("#3f454b"),
	QuoteText:         style.Hex("#a3a9b0"),
	ThematicBreak:     style.Hex("#33383d"),
	SelectionBg:       style.Hex("#2f3a45"),
	Caret:             style.Hex("#d98b5f"),
	IMEUnderline:      style.Hex("#e0a272"),
	FindMatchBg:       style.Hex("#3f3620"),
	FindActiveMatchBg: style.Hex("#6a5320"),
	CheckboxBorder:    style.Hex("#4a5057"),
	CheckboxFill:      style.Hex("#d98b5f"),
	CheckboxCheck:     style.Hex("#17191c"),
	DirtyDot:          style.Hex("#c98f63"),
	IndentGuide:       style.Hex("#2e3338"),
	FrontmatterBg:     style.Hex("#1d2126"),
	RawHTMLBg:         style.Hex("#22262b"),
	DropBannerBg:      style.Hex("#2c2620"),
	DropBannerBorder:  style.Hex("#8a6a4a"),

	AlertNote: AlertColors{
		Accent:     style.Hex("#6fa6d6"),
		Background: style.Hex("#1b2530"),
		Title:      style.Hex("#a8c8e8"),
	},
	AlertTip: AlertColors{
		Accent:     style.Hex("#6faf7a"),
		Background: style.Hex("#1a261c"),
		Title:      style.Hex("#a9d3af"),
	},
	AlertImportant: AlertColors{
		Accent:     style.Hex("#9c93d4"),
		Background: style.Hex("#22202e"),
		Title:      style.Hex("#c3bce6"),
	},
	AlertWarning: AlertColors{
		Accent:     style.Hex("#e0a94a"),
		Background: style.Hex("#2b2413"),
		Title:      style.Hex("#efce8a"),
	},
	AlertCaution: AlertColors{
		Accent:     style.Hex("#e3695c"),
		Background: style.Hex("#2c1b1a"),
		Title:      style.Hex("#f0a79e"),
	},

	Syntax: SyntaxColors{
		Keyword:     style.Hex("#e0a272"),
		String:      style.Hex("#9bc77f"),
		Comment:     style.Hex("#767c84"),
		Number:      style.Hex("#e8c479"),
		Type:        style.Hex("#8fb8de"),
		Function:    style.Hex("#c4a6e8"),
		Operator:    style.Hex("#b9bfc7"),
		Punctuation: style.Hex("#8a9198"),
		Property:    style.Hex("#86c6b4"),
		Constant:    style.Hex("#e8c479"),
		Tag:         style.Hex("#e88b7b"),
		Plain:       style.Hex("#d6d3cc"),
	},
}

// Light returns the light palette: warm paper and ink.
func Light() Palette { return lightPalette }

// Dark returns the dark palette: graphite under warm off-white, for long
// reading sessions.
func Dark() Palette { return darkPalette }

// ForMode returns the palette of the requested appearance.
func ForMode(dark bool) Palette {
	if dark {
		return Dark()
	}
	return Light()
}

// ResolveDark reports whether the window shows the dark palette, given the
// "theme" setting from internal/settings ("system", "light" or "dark") and
// whether the system appearance is dark. "system" and any unrecognized value
// follow the system; "light" and "dark" override it.
func ResolveDark(themeSetting string, systemDark bool) bool {
	switch strings.ToLower(strings.TrimSpace(themeSetting)) {
	case "light":
		return false
	case "dark":
		return true
	default:
		return systemDark
	}
}

// SidebarMaterial is the material of the left sidebar: with the liquid-glass
// setting on it is the system's own glass, which shows the desktop behind the
// window (macOS 26 and later; earlier versions fall back to the shader inside
// plugins/glass). With the setting off it is nil, and the caller paints the
// opaque Palette.SidebarFallback instead.
func SidebarMaterial(enabled bool) ui.Material {
	if !enabled {
		return nil
	}
	return glass.Glass{Native: true}
}
