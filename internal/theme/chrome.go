// Package theme holds Inkpoint's [MyGo UI] appearance tokens: the macOS window
// chrome metrics, the light and dark palettes, the liquid-glass material helper
// and the editor's typographic proportions.
//
// Boundary contract: this is a [MyGo UI] package, so it may import the GUI
// packages of github.com/egoist/mygo (style, ui, plugins/glass). It must never
// hold editor state or parse Markdown: the zero-UI core packages
// (internal/doc, internal/syntax, internal/typeset, internal/geometry,
// internal/storage, internal/workspace, internal/settings) depend on nothing
// here, and this package depends on nothing of theirs.
package theme

import "github.com/egoist/mygo/style"

// macOS window chrome metrics, in DIP.
//
// Traffic lights sit at a fixed inset the window cannot move them from, so the
// top bar reserves that much room on the left instead of scattering the number
// through the layout code (#3089).
const (
	// MacTrafficLightInsetLeft is the room the top bar leaves clear on the left
	// for the macOS window buttons: wide enough for the green button's edge and
	// the sidebar toggle beside it to breathe.
	MacTrafficLightInsetLeft float32 = 86
	// TitleBarHeight is the height of the hidden-inset title bar.
	TitleBarHeight float32 = 44
	// TabBarHeight is the height of the tab strip under the title bar.
	TabBarHeight float32 = 34
	// SidebarHeaderHeight is the height of the sidebar's own header row: the
	// single files/outline toggle on the left and the centered title (#337).
	SidebarHeaderHeight float32 = 40
	// SidebarRowHeight is the height of one tree or outline row.
	SidebarRowHeight float32 = 28
	// SidebarIndentStep is how far one level of nesting indents a sidebar row.
	SidebarIndentStep float32 = 16
	// SidebarIconColWidth aligns the file-tree icon column so that names in the
	// same folder start on the same x (#339).
	SidebarIconColWidth float32 = 18
	// DirtyDotSlotWidth is the slot the unsaved-change dot always occupies, so
	// that a file name never shifts when the dot appears or clears.
	DirtyDotSlotWidth float32 = 10
	// TopBarUpdateBtnMinWidth keeps the document name and the version-update
	// button visible at the same time (#325).
	TopBarUpdateBtnMinWidth float32 = 84
)

// Settings window typography, in DIP and points (#326 / #328).
const (
	// SettingsSectionFontSize is a first-level section heading, style.Semibold
	// (weight 600).
	SettingsSectionFontSize float32 = 16
	// SettingsFieldFontSize is a field label or value, style.Medium (weight 500).
	SettingsFieldFontSize float32 = 13
	// SettingsSectionGap separates first-level sections.
	SettingsSectionGap float32 = 24
	// SettingsRowGap separates the rows inside a section.
	SettingsRowGap float32 = 12
	// SettingsSectionWeight is the font weight of a section heading: 600,
	// style.Semibold.
	SettingsSectionWeight style.Weight = style.Semibold
	// SettingsFieldWeight is the font weight of a field label or value: 500,
	// style.Medium.
	SettingsFieldWeight style.Weight = style.Medium
)

// The settings window opens at this size, in DIP: wide enough for the longest
// field label plus its control, short enough to show every section at once.
const (
	SettingsWindowWidth  = 620
	SettingsWindowHeight = 520
)

// Editor block spacing and indentation, in DIP.
const (
	// QuoteIndentStep is how far block-quote content is indented from its bar.
	QuoteIndentStep float32 = 18
	// QuoteBarWidth is the width of the bar down a block quote's left edge.
	QuoteBarWidth float32 = 3
	// ListIndentStep is how far one list level indents its marker and content.
	ListIndentStep float32 = 22
	// OverscanPx is how much content beyond the viewport stays laid out, in
	// device-independent pixels, so that scrolling and typing inside the
	// visible range never pay for a full re-layout.
	OverscanPx float64 = 240
	// BlockGapRatio turns a font size into the space between two blocks.
	BlockGapRatio float32 = 0.9
	// MinBlockGap keeps block gaps readable at the smallest font size.
	MinBlockGap float32 = 8
	// defaultBodyFontSize stands in when a caller passes a non-positive size.
	defaultBodyFontSize float32 = 16
)

// HeadingScale returns the size of a heading as a multiple of the body font
// size: H1 through H6 shrink strictly, and any other level is body size.
func HeadingScale(level uint8) float32 {
	switch level {
	case 1:
		return 1.85
	case 2:
		return 1.50
	case 3:
		return 1.28
	case 4:
		return 1.12
	case 5:
		return 1.02
	case 6:
		return 0.95
	default:
		return 1.0
	}
}

// BlockGap returns the space between two blocks for a body font size, in DIP.
// A non-positive size falls back to the default body size, so that layout never
// collapses on a bad settings value.
func BlockGap(fontSize float32) float32 {
	if fontSize <= 0 {
		fontSize = defaultBodyFontSize
	}
	return max(fontSize*BlockGapRatio, MinBlockGap)
}
