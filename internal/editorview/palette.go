// Package editorview provides the [MyGo UI] editor surface for Inkpoint,
// including the virtualized WYSIWYG Markdown canvas, editing commands,
// HTML copy rendering, and the synchronized Source Mode adapter.
package editorview

import (
	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui/markdown/parser"
	mygosyntax "github.com/egoist/mygo/ui/syntax"
)

// AlertPalette holds the accent bar and subtle background tint for a GitHub Alert kind.
type AlertPalette struct {
	Accent     style.Color
	Background style.Color
}

// Palette defines all surface, text, decoration, and syntax-highlighting colors
// used by WYSIWYGCanvas and SourceViewAdapter. It is self-contained with zero
// dependency on internal/theme or internal/app.
type Palette struct {
	Dark bool

	Background style.Color
	Surface    style.Color
	Border     style.Color

	Text      style.Color
	TextMuted style.Color
	Accent    style.Color
	Selection style.Color
	Caret     style.Color

	Link           style.Color
	HighlightBg    style.Color
	HighlightText  style.Color
	CodeText       style.Color
	CodeBackground style.Color

	CodeBlockBackground style.Color
	CodeBlockBorder     style.Color
	CodeLangText        style.Color

	QuoteBar  style.Color
	QuoteText style.Color

	HrLine         style.Color
	CheckboxBorder style.Color
	CheckboxFill   style.Color
	Checkmark      style.Color

	SearchMatchBg       style.Color
	SearchActiveMatchBg style.Color

	ImageBg     style.Color
	ImageBorder style.Color
	ImageText   style.Color

	CardBg     style.Color
	CardBorder style.Color
	CardLabel  style.Color

	Alerts       [6]AlertPalette
	SyntaxTokens [mygosyntax.TokenKinds]style.Color
}

// DefaultLightPalette returns the default light-mode color palette.
func DefaultLightPalette() Palette {
	p := Palette{
		Dark:                false,
		Background:          style.Hex("#ffffff"),
		Surface:             style.Hex("#f6f8fa"),
		Border:              style.Hex("#d0d7de"),
		Text:                style.Hex("#1f2328"),
		TextMuted:           style.Hex("#656d76"),
		Accent:              style.Hex("#0969da"),
		Selection:           style.RGBA(9, 105, 218, 0.22),
		Caret:               style.Hex("#0969da"),
		Link:                style.Hex("#0969da"),
		HighlightBg:         style.RGBA(255, 212, 59, 0.48),
		HighlightText:       style.Hex("#1f2328"),
		CodeText:            style.Hex("#1f2328"),
		CodeBackground:      style.RGBA(175, 184, 193, 0.24),
		CodeBlockBackground: style.Hex("#f6f8fa"),
		CodeBlockBorder:     style.Hex("#d8dee4"),
		CodeLangText:        style.Hex("#656d76"),
		QuoteBar:            style.Hex("#d0d7de"),
		QuoteText:           style.Hex("#59636e"),
		HrLine:              style.Hex("#d8dee4"),
		CheckboxBorder:      style.Hex("#8c959f"),
		CheckboxFill:        style.Hex("#0969da"),
		Checkmark:           style.Hex("#ffffff"),
		SearchMatchBg:       style.RGBA(255, 212, 0, 0.35),
		SearchActiveMatchBg: style.RGBA(255, 140, 0, 0.55),
		ImageBg:             style.Hex("#f6f8fa"),
		ImageBorder:         style.Hex("#d0d7de"),
		ImageText:           style.Hex("#59636e"),
		CardBg:              style.Hex("#f6f8fa"),
		CardBorder:          style.Hex("#d8dee4"),
		CardLabel:           style.Hex("#656d76"),
	}
	p.Alerts[parser.AlertNote] = AlertPalette{Accent: style.Hex("#0969da"), Background: style.RGBA(9, 105, 218, 0.08)}
	p.Alerts[parser.AlertTip] = AlertPalette{Accent: style.Hex("#1a7f37"), Background: style.RGBA(26, 127, 55, 0.08)}
	p.Alerts[parser.AlertImportant] = AlertPalette{Accent: style.Hex("#8250df"), Background: style.RGBA(130, 80, 223, 0.08)}
	p.Alerts[parser.AlertWarning] = AlertPalette{Accent: style.Hex("#9a6700"), Background: style.RGBA(154, 103, 0, 0.09)}
	p.Alerts[parser.AlertCaution] = AlertPalette{Accent: style.Hex("#cf222e"), Background: style.RGBA(207, 34, 46, 0.08)}

	p.SyntaxTokens[mygosyntax.TokenKeyword] = style.Hex("#cf222e")
	p.SyntaxTokens[mygosyntax.TokenOperator] = style.Hex("#cf222e")
	p.SyntaxTokens[mygosyntax.TokenType] = style.Hex("#953800")
	p.SyntaxTokens[mygosyntax.TokenFunction] = style.Hex("#8250df")
	p.SyntaxTokens[mygosyntax.TokenMeta] = style.Hex("#8250df")
	p.SyntaxTokens[mygosyntax.TokenProperty] = style.Hex("#0550ae")
	p.SyntaxTokens[mygosyntax.TokenConstant] = style.Hex("#0550ae")
	p.SyntaxTokens[mygosyntax.TokenNumber] = style.Hex("#0550ae")
	p.SyntaxTokens[mygosyntax.TokenAttribute] = style.Hex("#0550ae")
	p.SyntaxTokens[mygosyntax.TokenString] = style.Hex("#0a3069")
	p.SyntaxTokens[mygosyntax.TokenEscape] = style.Hex("#0550ae")
	p.SyntaxTokens[mygosyntax.TokenRegexp] = style.Hex("#116329")
	p.SyntaxTokens[mygosyntax.TokenTag] = style.Hex("#116329")
	p.SyntaxTokens[mygosyntax.TokenComment] = style.Hex("#6e7781")
	p.SyntaxTokens[mygosyntax.TokenHeading] = style.Hex("#0550ae")
	p.SyntaxTokens[mygosyntax.TokenEmphasis] = style.Hex("#1f2328")
	p.SyntaxTokens[mygosyntax.TokenStrong] = style.Hex("#1f2328")
	p.SyntaxTokens[mygosyntax.TokenLink] = style.Hex("#0969da")
	p.SyntaxTokens[mygosyntax.TokenCode] = style.Hex("#0a3069")
	p.SyntaxTokens[mygosyntax.TokenInserted] = style.Hex("#116329")
	p.SyntaxTokens[mygosyntax.TokenDeleted] = style.Hex("#82071e")
	p.SyntaxTokens[mygosyntax.TokenInvalid] = style.Hex("#d1242f")
	return p
}

// DefaultDarkPalette returns the default dark-mode color palette.
func DefaultDarkPalette() Palette {
	p := Palette{
		Dark:                true,
		Background:          style.Hex("#0d1117"),
		Surface:             style.Hex("#161b22"),
		Border:              style.Hex("#30363d"),
		Text:                style.Hex("#e6edf3"),
		TextMuted:           style.Hex("#8b949e"),
		Accent:              style.Hex("#58a6ff"),
		Selection:           style.RGBA(56, 139, 253, 0.30),
		Caret:               style.Hex("#58a6ff"),
		Link:                style.Hex("#58a6ff"),
		HighlightBg:         style.RGBA(210, 153, 34, 0.35),
		HighlightText:       style.Hex("#f0f6fc"),
		CodeText:            style.Hex("#e6edf3"),
		CodeBackground:      style.RGBA(110, 118, 129, 0.28),
		CodeBlockBackground: style.Hex("#161b22"),
		CodeBlockBorder:     style.Hex("#30363d"),
		CodeLangText:        style.Hex("#8b949e"),
		QuoteBar:            style.Hex("#3d444d"),
		QuoteText:           style.Hex("#9198a1"),
		HrLine:              style.Hex("#30363d"),
		CheckboxBorder:      style.Hex("#6e7681"),
		CheckboxFill:        style.Hex("#58a6ff"),
		Checkmark:           style.Hex("#0d1117"),
		SearchMatchBg:       style.RGBA(255, 210, 60, 0.24),
		SearchActiveMatchBg: style.RGBA(255, 160, 40, 0.50),
		ImageBg:             style.Hex("#161b22"),
		ImageBorder:         style.Hex("#30363d"),
		ImageText:           style.Hex("#8b949e"),
		CardBg:              style.Hex("#161b22"),
		CardBorder:          style.Hex("#30363d"),
		CardLabel:           style.Hex("#8b949e"),
	}
	p.Alerts[parser.AlertNote] = AlertPalette{Accent: style.Hex("#58a6ff"), Background: style.RGBA(56, 139, 253, 0.12)}
	p.Alerts[parser.AlertTip] = AlertPalette{Accent: style.Hex("#3fb950"), Background: style.RGBA(63, 185, 80, 0.12)}
	p.Alerts[parser.AlertImportant] = AlertPalette{Accent: style.Hex("#a371f7"), Background: style.RGBA(163, 113, 247, 0.12)}
	p.Alerts[parser.AlertWarning] = AlertPalette{Accent: style.Hex("#d29922"), Background: style.RGBA(210, 153, 34, 0.12)}
	p.Alerts[parser.AlertCaution] = AlertPalette{Accent: style.Hex("#f85149"), Background: style.RGBA(248, 81, 73, 0.12)}

	p.SyntaxTokens[mygosyntax.TokenKeyword] = style.Hex("#ff7b72")
	p.SyntaxTokens[mygosyntax.TokenOperator] = style.Hex("#ff7b72")
	p.SyntaxTokens[mygosyntax.TokenType] = style.Hex("#ffa657")
	p.SyntaxTokens[mygosyntax.TokenFunction] = style.Hex("#d2a8ff")
	p.SyntaxTokens[mygosyntax.TokenMeta] = style.Hex("#d2a8ff")
	p.SyntaxTokens[mygosyntax.TokenProperty] = style.Hex("#79c0ff")
	p.SyntaxTokens[mygosyntax.TokenConstant] = style.Hex("#79c0ff")
	p.SyntaxTokens[mygosyntax.TokenNumber] = style.Hex("#79c0ff")
	p.SyntaxTokens[mygosyntax.TokenAttribute] = style.Hex("#79c0ff")
	p.SyntaxTokens[mygosyntax.TokenString] = style.Hex("#a5d6ff")
	p.SyntaxTokens[mygosyntax.TokenEscape] = style.Hex("#79c0ff")
	p.SyntaxTokens[mygosyntax.TokenRegexp] = style.Hex("#7ee787")
	p.SyntaxTokens[mygosyntax.TokenTag] = style.Hex("#7ee787")
	p.SyntaxTokens[mygosyntax.TokenComment] = style.Hex("#8b949e")
	p.SyntaxTokens[mygosyntax.TokenHeading] = style.Hex("#79c0ff")
	p.SyntaxTokens[mygosyntax.TokenEmphasis] = style.Hex("#e6edf3")
	p.SyntaxTokens[mygosyntax.TokenStrong] = style.Hex("#e6edf3")
	p.SyntaxTokens[mygosyntax.TokenLink] = style.Hex("#a5d6ff")
	p.SyntaxTokens[mygosyntax.TokenCode] = style.Hex("#a5d6ff")
	p.SyntaxTokens[mygosyntax.TokenInserted] = style.Hex("#7ee787")
	p.SyntaxTokens[mygosyntax.TokenDeleted] = style.Hex("#ffa198")
	p.SyntaxTokens[mygosyntax.TokenInvalid] = style.Hex("#f85149")
	return p
}

// TokenColor returns the syntax highlighting color for k, falling back to p.CodeText.
func (p *Palette) TokenColor(k mygosyntax.TokenKind) style.Color {
	if int(k) < len(p.SyntaxTokens) {
		if c := p.SyntaxTokens[k]; c.IsSet() {
			return c
		}
	}
	if p.CodeText.IsSet() {
		return p.CodeText
	}
	return p.Text
}
