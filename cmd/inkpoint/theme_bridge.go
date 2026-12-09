package main

import (
	"github.com/egoist/mygo/ui/markdown/parser"
	mygosyntax "github.com/egoist/mygo/ui/syntax"

	"github.com/wmasfoe/md-editor/internal/app"
	"github.com/wmasfoe/md-editor/internal/editorview"
	"github.com/wmasfoe/md-editor/internal/theme"
)

func chromeThemeForDark(dark bool) app.ChromeTheme {
	tp := theme.ForMode(dark)
	return app.ChromeTheme{
		Dark:                     dark,
		MacTrafficLightInsetLeft: theme.MacTrafficLightInsetLeft,
		TopBarHeight:             theme.TitleBarHeight,
		TabBarHeight:             theme.TabBarHeight,
		SidebarWidth:             240,

		WindowBg:      tp.Background,
		SurfaceBg:     tp.SurfaceElevated,
		SurfaceHover:  tp.BorderSubtle,
		SurfaceActive: tp.AccentSoft,
		SidebarBg:     tp.SidebarFallback,
		OverlayBg:     tp.Surface,
		Border:        tp.Border,
		BorderSubtle:  tp.BorderSubtle,
		Text:          tp.Text,
		TextMuted:     tp.TextMuted,
		Accent:        tp.Accent,
		AccentText:    tp.CheckboxCheck,
		Danger:        tp.Danger,
		DangerBg:      tp.AlertCaution.Background,
		Warning:       tp.Warning,
		WarningBg:     tp.WarningBg,
		DirtyDot:      tp.DirtyDot,
		GuideLine:     tp.IndentGuide,
	}
}

func editorPaletteForDark(dark bool) editorview.Palette {
	tp := theme.ForMode(dark)
	p := editorview.Palette{
		Dark:                dark,
		Background:          tp.Background,
		Surface:             tp.Surface,
		Border:              tp.Border,
		Text:                tp.Text,
		TextMuted:           tp.TextMuted,
		Accent:              tp.Accent,
		Selection:           tp.SelectionBg,
		Caret:               tp.Caret,
		Link:                tp.Link,
		HighlightBg:         tp.HighlightBg,
		HighlightText:       tp.HighlightFg,
		CodeText:            tp.InlineCodeFg,
		CodeBackground:      tp.InlineCodeBg,
		CodeBlockBackground: tp.CodeBlockBg,
		CodeBlockBorder:     tp.CodeBlockBorder,
		CodeLangText:        tp.CodeLangBadge,
		QuoteBar:            tp.QuoteBar,
		QuoteText:           tp.QuoteText,
		HrLine:              tp.ThematicBreak,
		CheckboxBorder:      tp.CheckboxBorder,
		CheckboxFill:        tp.CheckboxFill,
		Checkmark:           tp.CheckboxCheck,
		SearchMatchBg:       tp.FindMatchBg,
		SearchActiveMatchBg: tp.FindActiveMatchBg,
		ImageBg:             tp.SurfaceElevated,
		ImageBorder:         tp.Border,
		ImageText:           tp.TextMuted,
		CardBg:              tp.FrontmatterBg,
		CardBorder:          tp.Border,
		CardLabel:           tp.TextMuted,

		TableHeaderBg:       tp.Table.HeaderBg,
		TableHeaderText:     tp.Table.HeaderText,
		TableRowBg:          tp.Table.RowBg,
		TableRowAltBg:       tp.Table.RowAltBg,
		TableBorder:         tp.Table.Border,
		TableCellFocusBg:    tp.Table.CellFocusBg,
		TableCellFocusRing:  tp.Table.CellFocusRing,
		TableToolbarBg:      tp.Table.ToolbarBg,
		TableToolbarBorder:  tp.Table.ToolbarBorder,
		TableToolbarText:    tp.Table.ToolbarText,
		TableToolbarHoverBg: tp.Table.ToolbarHoverBg,

		MathText:        tp.Math.Text,
		MathCardBg:      tp.Math.CardBg,
		MathCardBorder:  tp.Math.CardBorder,
		MathInlineBg:    tp.Math.InlineBg,
		MathErrorBg:     tp.Math.ErrorBg,
		MathErrorBorder: tp.Math.ErrorBorder,
		MathErrorText:   tp.Math.ErrorText,
	}

	// The Mermaid role indices mirror mermaid.ColorRole without this bridge
	// importing that zero-UI package: 1 is CanvasBg through 27 for Pie8.
	for role := uint8(1); role < uint8(len(p.MermaidColors)); role++ {
		p.MermaidColors[role] = tp.Mermaid.ColorByRoleIndex(role)
	}

	for kind := parser.AlertNote; kind <= parser.AlertCaution; kind++ {
		ac := tp.AlertByIndex(uint8(kind))
		p.Alerts[kind] = editorview.AlertPalette{
			Accent:     ac.Accent,
			Background: ac.Background,
		}
	}

	p.SyntaxTokens[mygosyntax.TokenText] = tp.Syntax.Plain
	p.SyntaxTokens[mygosyntax.TokenKeyword] = tp.Syntax.ColorForToken("keyword")
	p.SyntaxTokens[mygosyntax.TokenType] = tp.Syntax.ColorForToken("type")
	p.SyntaxTokens[mygosyntax.TokenFunction] = tp.Syntax.ColorForToken("function")
	p.SyntaxTokens[mygosyntax.TokenVariable] = tp.Syntax.Plain
	p.SyntaxTokens[mygosyntax.TokenProperty] = tp.Syntax.ColorForToken("property")
	p.SyntaxTokens[mygosyntax.TokenConstant] = tp.Syntax.ColorForToken("constant")
	p.SyntaxTokens[mygosyntax.TokenNumber] = tp.Syntax.ColorForToken("number")
	p.SyntaxTokens[mygosyntax.TokenString] = tp.Syntax.ColorForToken("string")
	p.SyntaxTokens[mygosyntax.TokenEscape] = tp.Syntax.ColorForToken("constant")
	p.SyntaxTokens[mygosyntax.TokenRegexp] = tp.Syntax.ColorForToken("string")
	p.SyntaxTokens[mygosyntax.TokenComment] = tp.Syntax.ColorForToken("comment")
	p.SyntaxTokens[mygosyntax.TokenOperator] = tp.Syntax.ColorForToken("operator")
	p.SyntaxTokens[mygosyntax.TokenPunctuation] = tp.Syntax.ColorForToken("punctuation")
	p.SyntaxTokens[mygosyntax.TokenTag] = tp.Syntax.ColorForToken("tag")
	p.SyntaxTokens[mygosyntax.TokenAttribute] = tp.Syntax.ColorForToken("property")
	p.SyntaxTokens[mygosyntax.TokenMeta] = tp.Syntax.ColorForToken("function")
	p.SyntaxTokens[mygosyntax.TokenHeading] = tp.Heading
	p.SyntaxTokens[mygosyntax.TokenEmphasis] = tp.Text
	p.SyntaxTokens[mygosyntax.TokenStrong] = tp.Text
	p.SyntaxTokens[mygosyntax.TokenLink] = tp.Link
	p.SyntaxTokens[mygosyntax.TokenCode] = tp.InlineCodeFg
	p.SyntaxTokens[mygosyntax.TokenInserted] = tp.Success
	p.SyntaxTokens[mygosyntax.TokenDeleted] = tp.Danger
	p.SyntaxTokens[mygosyntax.TokenInvalid] = tp.Danger

	return p
}
