// Package typeset projects parsed Markdown blocks into flat VisualBlocks with
// block-relative OffsetMaps, DisplayRuns, explicit empty lines, and IME
// composition overlays. It has zero UI dependencies.
package typeset

import "github.com/egoist/mygo/ui/markdown/parser"

// Bias controls caret placement when a display offset sits at a hidden marker boundary.
// Values 0, 1, 2 align with internal/doc.TypingBias.
type Bias uint8

const (
	BiasDefault Bias = iota
	BiasOutside      // Prefer outside hidden formatting markers
	BiasInside       // Prefer inside hidden formatting markers
)

// BlockKind classifies a flattened visual block.
type BlockKind uint8

const (
	BlockParagraph BlockKind = iota
	BlockHeading
	BlockEmptyLine
	BlockCodeBlock
	BlockThematicBreak
	BlockImage
	BlockFrontmatter
	BlockHTMLBlock
	BlockMathBlock
	BlockAlertHeader
	BlockTableRaw
)

// FormatFlags is a bitmask of inline visual formatting attributes.
type FormatFlags uint16

const (
	FmtBold FormatFlags = 1 << iota
	FmtItalic
	FmtStrike
	FmtCode
	FmtHighlight
	FmtLink
	FmtImage
	FmtMath
	FmtHTML
	FmtComposed
)

// PieceKind classifies a mapping segment between block-relative source bytes and display runes.
type PieceKind uint8

const (
	PieceText     PieceKind = iota // 1:1 UTF-8 mapping between source and display
	PieceHidden                    // Hidden Markdown marker ("**", "## ", "> ", "](url)"), DispLen == 0
	PieceAtomic                    // Atomic inline object (inline math / inline image), 1 U+FFFC rune
	PieceEntity                    // Backslash escape or HTML entity ("\\*" -> "*", "&amp;" -> "&") or normalized break
	PieceComposed                  // Temporary IME preedit overlay (present during composition only)
)

// MapPiece maps a block-relative UTF-8 source byte range [RelSrcStart, RelSrcEnd)
// to a block-local display rune range [DispStart, DispEnd).
type MapPiece struct {
	RelSrcStart int
	RelSrcEnd   int
	DispStart   int
	DispEnd     int
	Kind        PieceKind
	FormatMask  FormatFlags
}

// DisplayRun represents a styled run of DisplayText in display rune coordinates.
type DisplayRun struct {
	Text      string
	DispStart int
	DispEnd   int
	Format    FormatFlags
	LinkDest  string
	LinkTitle string
	// MathExpr holds the raw TeX of an inline atomic formula. It is set only
	// when Format&FmtMath != 0 and the run is the atomic "\uFFFC" atom of one
	// inline $...$ (or $$...$$) span, with the outer dollar delimiters removed.
	MathExpr string
}

// OffsetMap holds block-relative source <-> display rune mappings.
type OffsetMap struct {
	Pieces    []MapPiece
	BlockLen  int
	DispRunes int
	DispUTF16 int

	dispText         string
	pieceDispBytes   []int
	blockPrefixBytes int
	trailingBlankNL  bool
}

// InlineProjection stores the display representation and OffsetMap of one VisualBlock.
type InlineProjection struct {
	DisplayText string
	Runs        []DisplayRun
	Map         OffsetMap
}

// CompOverlay describes an active IME composition overlay in global source byte offsets.
type CompOverlay struct {
	Active      bool
	ReplaceFrom int
	ReplaceTo   int
	Text        string
	SelStart    int
	SelEnd      int
}

// VisualBlock is one flattened visual block produced by Projector.
type VisualBlock struct {
	Index          int
	ParserBlockIdx int // -1 for synthesized empty lines / gaps
	Kind           BlockKind
	Level          uint8
	Alert          parser.Alert

	QuoteDepth  uint8
	ListIndent  uint8
	ListOrdered bool
	ListNumber  int
	ListMarker  byte
	Task        parser.Task

	Language   string
	ImageDest  string
	ImageAlt   string
	ImageTitle string

	SrcStart int
	SrcEnd   int

	ContentRev     uint64
	IsTextEditable bool
	Inline         *InlineProjection
}
