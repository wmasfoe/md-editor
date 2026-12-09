// Package pdf is Inkpoint's [零 UI] export engine: a standalone offline HTML5
// renderer and a pure Go vector PDF 1.4 writer built on Inkpoint's own Markdown
// parser, table engine, LaTeX layout engine and Mermaid layout engine.
//
// The package imports only the Go standard library, golang.org/x/image/font/sfnt
// (for TrueType cmap lookups), the pure Go MyGo parser subpackages and other
// [零 UI] Inkpoint packages. It never imports MyGo GUI packages, never uses cgo,
// embeds no third-party fonts, and emits zero external scripts, stylesheets,
// fonts or CDN requests.
package pdf

import "strings"

// ThemeMode controls export color palette ("light", "dark", "auto"; default "light").
type ThemeMode string

const (
	// ThemeLight is Inkpoint's warm-paper palette.
	ThemeLight ThemeMode = "light"
	// ThemeDark is Inkpoint's graphite palette.
	ThemeDark ThemeMode = "dark"
	// ThemeAuto renders HTML with prefers-color-scheme support; PDF exports
	// cannot depend on the reader's UI, so they fall back to light.
	ThemeAuto ThemeMode = "auto"
)

// PageSize defines PDF page dimensions in PostScript points (1 pt = 1/72 inch).
type PageSize struct {
	WidthPt  float32
	HeightPt float32
}

var (
	// PageA4 is the ISO A4 page (210 x 297 mm).
	PageA4 = PageSize{WidthPt: 595.28, HeightPt: 841.89}
	// PageLetter is the US Letter page (8.5 x 11 in).
	PageLetter = PageSize{WidthPt: 612.0, HeightPt: 792.0}
)

// Export defaults.
const (
	defaultFontSizePx    = 16
	minFontSizePx        = 12
	maxFontSizePx        = 24
	defaultMaxWidthPx    = 780
	minMaxWidthPx        = 480
	maxMaxWidthPx        = 1600
	defaultMarginPt      = 54
	defaultBaseFontSize  = 10.5
	defaultDocTitle      = "Inkpoint Document"
	maxEmbeddedImageSize = 10 << 20 // 10 MB per embedded local image
)

// HTMLOptions configures standalone HTML export.
type HTMLOptions struct {
	Title       string    // Document <title>; falls back to first H1 or "Inkpoint Document"
	Theme       ThemeMode // light (default), dark, auto
	BaseDir     string    // Optional base dir for resolving relative local images safely
	EmbedImages bool      // When true and BaseDir != "", inline local PNG/JPEG/GIF/SVG/WebP as data: URIs (size cap 10 MB per image)
	IncludeTOC  bool      // Optional table of contents sidebar/header
	FontSizePx  int       // Base body font size (default 16, clamped 12..24)
	MaxWidthPx  int       // Content column max width (default 780)
}

// PDFOptions configures pure-Go vector PDF export.
type PDFOptions struct {
	Title           string    // PDF metadata /Title
	Author          string    // PDF metadata /Author
	Theme           ThemeMode // light (default) or dark
	BaseDir         string    // Optional base dir for embedding local PNG/JPEG images safely
	PageSize        PageSize  // Default PageA4
	MarginPt        float32   // Page margin in pt (default 54 pt = 0.75 in)
	BaseFontSizePt  float32   // Body font size in pt (default 10.5)
	ShowPageNumbers bool      // Render footer "1 / N" (enabled by DefaultPDFOptions)
	FontPath        string    // Optional explicit TTF/TTC path for body text (otherwise auto-discover system CJK+Latin TTF)
	MonoFontPath    string    // Optional explicit TTF/TTC path for code (otherwise auto-discover or fallback)
}

// DefaultPDFOptions returns recommended defaults (A4, 54pt margin, 10.5pt font, light theme, page numbers on).
func DefaultPDFOptions() PDFOptions {
	return PDFOptions{
		Theme:           ThemeLight,
		PageSize:        PageA4,
		MarginPt:        defaultMarginPt,
		BaseFontSizePt:  defaultBaseFontSize,
		ShowPageNumbers: true,
	}
}

// ExportResult summarizes a completed HTML or PDF export.
type ExportResult struct {
	Bytes     []byte
	PageCount int // 1 for HTML, actual page count (>=1) for PDF
	Title     string
	FontUsed  string   // PDF font family/path used (e.g. "Arial Unicode.ttf (subset 142 glyphs)" or "Helvetica (Type1 fallback)")
	Warnings  []string // Non-fatal warnings (e.g. missing image, malformed formula fallback)
}

// resolveTheme folds "auto" (and any unknown value) onto a concrete palette.
// PDF output cannot follow the reader's UI preference, so auto means light.
func resolveTheme(t ThemeMode) ThemeMode {
	if strings.EqualFold(string(t), string(ThemeDark)) {
		return ThemeDark
	}
	return ThemeLight
}

// clampInt bounds v into [lo, hi], falling back to def when v is zero or
// outside a sane range.
func clampInt(v, def, lo, hi int) int {
	if v < lo || v > hi {
		if v == 0 {
			return def
		}
		if v < lo {
			return lo
		}
		return hi
	}
	return v
}

// sanitizeHTMLOptions normalises caller options into a renderable set.
func sanitizeHTMLOptions(opts HTMLOptions) HTMLOptions {
	if opts.Theme == "" {
		opts.Theme = ThemeLight
	}
	switch {
	case strings.EqualFold(string(opts.Theme), string(ThemeDark)):
		opts.Theme = ThemeDark
	case strings.EqualFold(string(opts.Theme), string(ThemeAuto)):
		opts.Theme = ThemeAuto
	default:
		opts.Theme = ThemeLight
	}
	opts.FontSizePx = clampInt(opts.FontSizePx, defaultFontSizePx, minFontSizePx, maxFontSizePx)
	opts.MaxWidthPx = clampInt(opts.MaxWidthPx, defaultMaxWidthPx, minMaxWidthPx, maxMaxWidthPx)
	opts.BaseDir = strings.TrimSpace(opts.BaseDir)
	return opts
}

// sanitizePDFOptions normalises caller options, filling every zero value with
// DefaultPDFOptions and repairing nonsense geometry.
func sanitizePDFOptions(opts PDFOptions) PDFOptions {
	def := DefaultPDFOptions()
	if opts.PageSize.WidthPt <= 0 || opts.PageSize.HeightPt <= 0 {
		opts.PageSize = def.PageSize
	}
	if !finite(opts.MarginPt) || opts.MarginPt <= 0 {
		opts.MarginPt = def.MarginPt
	}
	// Leave room for content on any paper: never let margins eat the page.
	if maxMargin := min32(opts.PageSize.WidthPt, opts.PageSize.HeightPt) / 3; opts.MarginPt > maxMargin {
		opts.MarginPt = maxMargin
	}
	if !finite(opts.BaseFontSizePt) || opts.BaseFontSizePt <= 0 {
		opts.BaseFontSizePt = def.BaseFontSizePt
	}
	if opts.BaseFontSizePt < 4 {
		opts.BaseFontSizePt = 4
	} else if opts.BaseFontSizePt > 48 {
		opts.BaseFontSizePt = 48
	}
	opts.Theme = resolveTheme(opts.Theme)
	opts.BaseDir = strings.TrimSpace(opts.BaseDir)
	opts.FontPath = strings.TrimSpace(opts.FontPath)
	opts.MonoFontPath = strings.TrimSpace(opts.MonoFontPath)
	return opts
}
