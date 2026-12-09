package typeset

import (
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/wmasfoe/md-editor/internal/syntax"
)

type projBuilder struct {
	blockSrcStart  int
	blockLen       int
	src            string
	cursor         int
	pieces         []MapPiece
	pieceDispBytes []int
	runs           []DisplayRun
	dispBuf        strings.Builder
	dispRunes      int
	dispUTF16      int

	// expandMathStart/expandMathEnd name the single inline parser.Math span
	// [Start, End) that is projected as editable "$...$" text instead of an
	// atomic atom. Both are -1 unless ProjectBlockWithInlineMathExpanded set
	// them.
	expandMathStart int
	expandMathEnd   int
}

func newProjBuilder(src string, srcStart, srcEnd int) *projBuilder {
	if srcStart < 0 {
		srcStart = 0
	}
	if srcEnd < srcStart {
		srcEnd = srcStart
	}
	if srcEnd > len(src) {
		srcEnd = len(src)
	}
	return &projBuilder{
		blockSrcStart:   srcStart,
		blockLen:        srcEnd - srcStart,
		src:             src,
		cursor:          srcStart,
		expandMathStart: -1,
		expandMathEnd:   -1,
	}
}

func (b *projBuilder) emitHidden(globalEnd int, mask FormatFlags) {
	limit := b.blockSrcStart + b.blockLen
	if globalEnd > limit {
		globalEnd = limit
	}
	if globalEnd <= b.cursor {
		return
	}
	b.pieces = append(b.pieces, MapPiece{
		RelSrcStart: b.cursor - b.blockSrcStart,
		RelSrcEnd:   globalEnd - b.blockSrcStart,
		DispStart:   b.dispRunes,
		DispEnd:     b.dispRunes,
		Kind:        PieceHidden,
		FormatMask:  mask,
	})
	b.pieceDispBytes = append(b.pieceDispBytes, b.dispBuf.Len())
	b.cursor = globalEnd
}

func (b *projBuilder) emitPiece(globalEnd int, kind PieceKind, dispStr string, mask FormatFlags, linkDest, linkTitle string) {
	b.emitPieceWithMath(globalEnd, kind, dispStr, mask, linkDest, linkTitle, "")
}

// emitPieceWithMath emits one mapping piece and its DisplayRun. mathExpr is the
// raw TeX of an inline atomic formula and is empty for every other piece.
func (b *projBuilder) emitPieceWithMath(globalEnd int, kind PieceKind, dispStr string, mask FormatFlags, linkDest, linkTitle, mathExpr string) {
	limit := b.blockSrcStart + b.blockLen
	if globalEnd > limit {
		globalEnd = limit
	}
	if globalEnd < b.cursor {
		return
	}
	if kind == PieceHidden {
		b.emitHidden(globalEnd, mask)
		return
	}
	if globalEnd == b.cursor && dispStr == "" {
		return
	}
	dispByteStart := b.dispBuf.Len()
	b.dispBuf.WriteString(dispStr)
	rc := utf8.RuneCountInString(dispStr)
	u16 := utf16Len(dispStr)

	b.pieces = append(b.pieces, MapPiece{
		RelSrcStart: b.cursor - b.blockSrcStart,
		RelSrcEnd:   globalEnd - b.blockSrcStart,
		DispStart:   b.dispRunes,
		DispEnd:     b.dispRunes + rc,
		Kind:        kind,
		FormatMask:  mask,
	})
	b.pieceDispBytes = append(b.pieceDispBytes, dispByteStart)

	if rc > 0 {
		if n := len(b.runs); n > 0 {
			last := &b.runs[n-1]
			if !standaloneMathPiece(kind, mask, mathExpr) && !isStandaloneMathRun(last) &&
				last.Format == mask && last.LinkDest == linkDest && last.LinkTitle == linkTitle {
				last.Text += dispStr
				last.DispEnd += rc
				goto doneRun
			}
		}
		b.runs = append(b.runs, DisplayRun{
			Text:      dispStr,
			DispStart: b.dispRunes,
			DispEnd:   b.dispRunes + rc,
			Format:    mask,
			LinkDest:  linkDest,
			LinkTitle: linkTitle,
			MathExpr:  mathExpr,
		})
	}
doneRun:
	b.dispRunes += rc
	b.dispUTF16 += u16
	b.cursor = globalEnd
}

// standaloneMathPiece reports whether one emitted piece is an inline atomic
// formula that must own a whole DisplayRun. The canvas locates the rendered
// formula with cl.Selection(r.DispStart, r.DispEnd), so no other rune may ever
// be folded into that run (or into the run the atom would grow).
func standaloneMathPiece(kind PieceKind, mask FormatFlags, mathExpr string) bool {
	return kind == PieceAtomic && (mask&FmtMath != 0 || mathExpr != "")
}

// isStandaloneMathRun reports whether r is an inline atomic math run produced by
// standaloneMathPiece, which a following piece must not merge into.
func isStandaloneMathRun(r *DisplayRun) bool {
	return r.Text == "\uFFFC" && (r.Format&FmtMath != 0 || r.MathExpr != "")
}

func (b *projBuilder) finish(blockPrefixBytes int, trailingBlankNL bool) *InlineProjection {
	b.emitHidden(b.blockSrcStart+b.blockLen, 0)
	dispText := b.dispBuf.String()
	return &InlineProjection{
		DisplayText: dispText,
		Runs:        b.runs,
		Map: OffsetMap{
			Pieces:           b.pieces,
			BlockLen:         b.blockLen,
			DispRunes:        b.dispRunes,
			DispUTF16:        b.dispUTF16,
			dispText:         dispText,
			pieceDispBytes:   b.pieceDispBytes,
			blockPrefixBytes: blockPrefixBytes,
			trailingBlankNL:  trailingBlankNL,
		},
	}
}

func projectVisualBlock(doc *syntax.Document, vb *VisualBlock) *InlineProjection {
	src := doc.Source()
	pb := newProjBuilder(src, vb.SrcStart, vb.SrcEnd)

	switch vb.Kind {
	case BlockEmptyLine:
		if vb.SrcStart == vb.SrcEnd {
			return pb.finish(0, false)
		}
		raw := src[vb.SrcStart:vb.SrcEnd]
		if raw == "\n" || raw == "\r\n" || raw == "\r" {
			pb.emitHidden(vb.SrcEnd, 0)
			return pb.finish(0, true)
		}
		if vb.QuoteDepth > 0 || vb.ListIndent > 0 {
			// Empty container line ("> ", ">  ", "- ", "- [ ] "): hide the
			// mandatory container syntax, but keep every space the user typed
			// after it visible, so that pressing Space on an empty quote or
			// list line moves the caret instead of typing into the void.
			prefixEnd := emptyContainerContentStart(src, vb.SrcStart, vb.SrcEnd, vb.QuoteDepth, vb.ListIndent, vb.Task)
			prefixEnd = max(vb.SrcStart, min(prefixEnd, vb.SrcEnd))
			pb.emitHidden(prefixEnd, 0)
			if prefixEnd < vb.SrcEnd {
				if isSpacesOrTabs(src[prefixEnd:vb.SrcEnd]) {
					pb.emitPiece(vb.SrcEnd, PieceText, src[prefixEnd:vb.SrcEnd], 0, "", "")
				} else {
					pb.emitHidden(vb.SrcEnd, 0)
				}
			}
			return pb.finish(prefixEnd-vb.SrcStart, false)
		}
		// Whitespace-only blank line.
		pb.emitPiece(vb.SrcEnd, PieceText, raw, 0, "", "")
		return pb.finish(0, false)

	case BlockAlertHeader:
		// Hide "> " prefix, show exact [!NOTE] text as editable PieceText.
		prefixEnd := alertHeaderContentStart(src, vb.SrcStart, vb.SrcEnd)
		pb.emitHidden(prefixEnd, 0)
		if prefixEnd < vb.SrcEnd {
			pb.emitPiece(vb.SrcEnd, PieceText, src[prefixEnd:vb.SrcEnd], 0, "", "")
		}
		return pb.finish(prefixEnd-vb.SrcStart, false)

	case BlockThematicBreak:
		pb.emitHidden(vb.SrcEnd, 0)
		return pb.finish(0, false)

	case BlockImage:
		pb.emitPiece(vb.SrcEnd, PieceAtomic, "\uFFFC", FmtImage, vb.ImageDest, vb.ImageTitle)
		return pb.finish(0, false)

	case BlockCodeBlock, BlockFrontmatter, BlockMathBlock, BlockHTMLBlock, BlockTableRaw:
		return projectLineBlock(doc, vb, pb)

	case BlockParagraph, BlockHeading:
		return projectInlineBlock(doc, vb, pb)

	default:
		pb.emitPiece(vb.SrcEnd, PieceText, src[vb.SrcStart:vb.SrcEnd], 0, "", "")
		return pb.finish(0, false)
	}
}

func projectLineBlock(doc *syntax.Document, vb *VisualBlock, pb *projBuilder) *InlineProjection {
	src := doc.Source()
	idx := vb.ParserBlockIdx
	if idx < 1 || idx >= doc.Len() {
		pb.emitPiece(vb.SrcEnd, PieceText, src[vb.SrcStart:vb.SrcEnd], 0, "", "")
		return pb.finish(0, false)
	}
	block := doc.Block(idx)
	lc := doc.LineCount(idx)

	var mask FormatFlags
	if vb.Kind == BlockMathBlock {
		mask = FmtMath
	} else if vb.Kind == BlockHTMLBlock {
		mask = FmtHTML
	}

	// TableRaw: emit raw source lines while hiding enclosing quote prefixes if any.
	if vb.Kind == BlockTableRaw {
		return emitLinesWithContainerPrefixHidden(src, vb, pb, mask, vb.QuoteDepth)
	}

	// Fenced blocks (CodeBlock with Fenced, Frontmatter, MathBlock) hide opening/closing fences
	// and expose the recorded content lines separated by '\n'.
	if lc == 0 {
		// e.g. empty "```go\n```" or "---\n---" or "$$\n$$"
		pb.emitHidden(vb.SrcEnd, mask)
		return pb.finish(vb.SrcEnd-vb.SrcStart, false)
	}

	prefixBytes := 0
	for k := range lc {
		line, lineOff := doc.Line(idx, k)
		if lineOff < vb.SrcStart {
			lineOff = vb.SrcStart
		}
		lineEnd := min(lineOff+len(line), vb.SrcEnd)
		if k == 0 {
			pb.emitHidden(lineOff, mask)
			prefixBytes = lineOff - vb.SrcStart
		} else {
			// Preserve a single '\n' between body lines while hiding any quote/list/fence indent prefix.
			emitInterLineNewlineAndHidePrefix(src, pb, lineOff, mask)
		}
		if lineEnd > pb.cursor {
			pb.emitPiece(lineEnd, PieceText, src[pb.cursor:lineEnd], mask, "", "")
		}
	}
	// Hide closing fence line (if present, e.g., "\n```", "\n---", "\n$$").
	_ = block
	pb.emitHidden(vb.SrcEnd, mask)
	return pb.finish(prefixBytes, false)
}

func emitInterLineNewlineAndHidePrefix(src string, pb *projBuilder, nextLineOff int, mask FormatFlags) {
	if pb.cursor >= nextLineOff {
		return
	}
	// Find line ending immediately after pb.cursor.
	if pb.cursor < len(src) && (src[pb.cursor] == '\n' || src[pb.cursor] == '\r') {
		nlEnd := pb.cursor + 1
		if src[pb.cursor] == '\r' && nlEnd < len(src) && src[nlEnd] == '\n' {
			nlEnd++
		}
		if nlEnd <= nextLineOff {
			if nlEnd-pb.cursor == 1 && src[pb.cursor] == '\n' {
				pb.emitPiece(nlEnd, PieceText, "\n", mask, "", "")
			} else {
				pb.emitPiece(nlEnd, PieceEntity, "\n", mask, "", "")
			}
		}
	}
	pb.emitHidden(nextLineOff, mask)
}

func emitLinesWithContainerPrefixHidden(src string, vb *VisualBlock, pb *projBuilder, mask FormatFlags, quoteDepth uint8) *InlineProjection {
	pos := vb.SrcStart
	prefixBytes := 0
	first := true
	for pos < vb.SrcEnd {
		lEnd := pos
		for lEnd < vb.SrcEnd && src[lEnd] != '\n' && src[lEnd] != '\r' {
			lEnd++
		}
		contentStart := pos
		if quoteDepth > 0 {
			contentStart = stripNQuotePrefixes(src, pos, lEnd, int(quoteDepth))
		}
		if first {
			pb.emitHidden(contentStart, mask)
			prefixBytes = contentStart - vb.SrcStart
			first = false
		} else {
			emitInterLineNewlineAndHidePrefix(src, pb, contentStart, mask)
		}
		if lEnd > pb.cursor {
			pb.emitPiece(lEnd, PieceText, src[pb.cursor:lEnd], mask, "", "")
		}
		if lEnd >= vb.SrcEnd {
			break
		}
		pos = lEnd + 1
		if src[lEnd] == '\r' && pos < vb.SrcEnd && src[pos] == '\n' {
			pos++
		}
	}
	return pb.finish(prefixBytes, false)
}

func projectInlineBlock(doc *syntax.Document, vb *VisualBlock, pb *projBuilder) *InlineProjection {
	src := doc.Source()
	idx := vb.ParserBlockIdx
	if idx < 1 || idx >= doc.Len() {
		pb.emitPiece(vb.SrcEnd, PieceText, src[vb.SrcStart:vb.SrcEnd], 0, "", "")
		return pb.finish(0, false)
	}
	inls := doc.Inlines(idx)

	// Hide only the syntax that decorates the first line: quote markers, the
	// list marker (drawn by the canvas) and the ATX heading marker. The spaces
	// the user typed past that syntax are content and stay visible.
	prefixEnd := blockSyntaxPrefixEnd(src, vb)
	prefixBytes := 0
	if prefixEnd > vb.SrcStart {
		pb.emitHidden(prefixEnd, 0)
		prefixBytes = prefixEnd - vb.SrcStart
	}

	if len(inls) == 0 {
		// "# ", "#  ": no inline survives the parser's trimming, yet the empty
		// heading line and any extra spaces on it must stay addressable.
		if prefixEnd < vb.SrcEnd && isSpacesOrTabs(src[prefixEnd:vb.SrcEnd]) {
			pb.emitPiece(vb.SrcEnd, PieceText, src[prefixEnd:vb.SrcEnd], 0, "", "")
		}
		return pb.finish(prefixBytes, false)
	}

	if inls[0].Start > pb.cursor && inls[0].Start <= vb.SrcEnd {
		// Leading spaces the user typed after the syntax prefix are content;
		// the parser trimmed them from the inline, so show them here. A gap
		// that is not plain spacing (a container's indent, for example) stays
		// hidden as before.
		if (prefixEnd > vb.SrcStart || (vb.QuoteDepth == 0 && vb.ListIndent == 0)) &&
			isSpacesOrTabs(src[pb.cursor:inls[0].Start]) {
			pb.emitPiece(inls[0].Start, PieceText, src[pb.cursor:inls[0].Start], 0, "", "")
		} else {
			pb.emitHidden(inls[0].Start, 0)
			if prefixBytes == 0 {
				prefixBytes = inls[0].Start - vb.SrcStart
			}
		}
	}
	emitInlines(doc, idx, inls, 0, len(inls), 0, "", "", pb)
	// Spaces at the end of the line ("hello ", "# 标题 ") are content the
	// parser trimmed off; without them a trailing Space is invisible.
	if pb.cursor < vb.SrcEnd && isSpacesOrTabs(src[pb.cursor:vb.SrcEnd]) {
		pb.emitPiece(vb.SrcEnd, PieceText, src[pb.cursor:vb.SrcEnd], 0, "", "")
	}
	return pb.finish(prefixBytes, false)
}

// ProjectBlockWithInlineMathExpanded re-projects a Paragraph or Heading block
// with the single parser.Math inline containing activeSrc (strictly
// inl.Start < activeSrc && activeSrc < inl.End, which is what a click inside the
// formula or a caret on inl.Start+1 produces) expanded into editable PieceText
// ("$...$") with FmtMath|FmtCode instead of the atomic PieceAtomic "\uFFFC".
//
// The outer boundaries are deliberately excluded: a caret that only passes the
// formula (activeSrc == inl.Start or activeSrc == inl.End) keeps it rendered,
// so the formula expands only when the user explicitly enters or clicks it.
//
// It returns (proj, mathStart, mathEnd, mathExpr, true) when an inline math span
// is expanded; otherwise (nil, 0, 0, "", false). mathStart and mathEnd are the
// block-local display rune offsets of the expanded "$...$" span inside proj.
func ProjectBlockWithInlineMathExpanded(doc *syntax.Document, vb *VisualBlock, activeSrc int) (proj *InlineProjection, mathStart, mathEnd int, mathExpr string, ok bool) {
	if doc == nil || vb == nil || (vb.Kind != BlockParagraph && vb.Kind != BlockHeading) {
		return nil, 0, 0, "", false
	}
	idx := vb.ParserBlockIdx
	if idx <= 0 || idx >= doc.Len() {
		return nil, 0, 0, "", false
	}

	src := doc.Source()
	inls := doc.Inlines(idx)
	hit := -1
	for k := range inls {
		inl := &inls[k]
		if inl.Kind != parser.Math || inl.Start < vb.SrcStart || inl.End > vb.SrcEnd {
			continue
		}
		if inl.Start < activeSrc && activeSrc < inl.End {
			hit = k
			break
		}
	}
	if hit < 0 {
		return nil, 0, 0, "", false
	}
	inl := &inls[hit]

	pb := newProjBuilder(src, vb.SrcStart, vb.SrcEnd)
	pb.expandMathStart = inl.Start
	pb.expandMathEnd = inl.End
	proj = projectInlineBlock(doc, vb, pb)

	mathStart = proj.Map.SrcToDisp(vb.SrcStart, inl.Start)
	mathEnd = proj.Map.SrcToDisp(vb.SrcStart, inl.End)
	return proj, mathStart, mathEnd, inlineMathExpr(src, inl), true
}

// inlineMathExpr returns the raw TeX of an inline parser.Math span with its
// outer "$" / "$$" delimiters removed. Any other delimiter form (\(...\),
// \[...\]) keeps its source text as written.
func inlineMathExpr(src string, inl *parser.Inline) string {
	if inl.Start < 0 || inl.End > len(src) || inl.Start >= inl.End {
		return inl.Text
	}
	raw := src[inl.Start:inl.End]
	if len(raw) >= 4 && strings.HasPrefix(raw, "$$") && strings.HasSuffix(raw, "$$") {
		return strings.TrimSpace(raw[2 : len(raw)-2])
	}
	if len(raw) >= 2 && raw[0] == '$' && raw[len(raw)-1] == '$' {
		return raw[1 : len(raw)-1]
	}
	return raw
}

// blockSyntaxPrefixEnd returns the source offset just past the quote markers,
// list marker and ATX heading marker that decorate the first line of vb.
func blockSyntaxPrefixEnd(src string, vb *VisualBlock) int {
	p := vb.SrcStart
	if vb.QuoteDepth > 0 || vb.ListIndent > 0 {
		p = emptyContainerContentStart(src, vb.SrcStart, vb.SrcEnd, vb.QuoteDepth, vb.ListIndent, vb.Task)
	}
	if vb.Kind == BlockHeading {
		p = headingPrefixEnd(src, p, vb.SrcEnd)
	}
	return max(vb.SrcStart, min(p, vb.SrcEnd))
}

// headingPrefixEnd returns the source offset just past the ATX heading marker
// that opens the line [p, end): up to three spaces of indent, one to six '#',
// and the single space or tab after them.
func headingPrefixEnd(src string, p, end int) int {
	s := p
	spaces := 0
	for s < end && spaces < 3 && src[s] == ' ' {
		s++
		spaces++
	}
	hashes := 0
	for s < end && hashes <= 6 && src[s] == '#' {
		s++
		hashes++
	}
	if hashes == 0 || hashes > 6 {
		return p
	}
	if s < end && (src[s] == ' ' || src[s] == '\t') {
		s++
	}
	return s
}

// emptyContainerContentStart returns the source offset where an empty container
// line's content starts: past quoteDepth quote markers and, when the line holds
// one, its list marker with the optional task checkbox.
func emptyContainerContentStart(src string, start, end int, quoteDepth, listIndent uint8, task parser.Task) int {
	p := start
	if quoteDepth > 0 {
		p = stripNQuotePrefixes(src, start, end, int(quoteDepth))
	}
	if listIndent > 0 {
		p = listMarkerEnd(src, p, end, task != parser.NoTask)
	}
	return p
}

// listMarkerEnd advances from p past the list marker of the line [p, end): its
// indentation, "-"/"*"/"+" or "1."/"1)", the space after it, and (when the
// line's item is a task) the checkbox with its space.
func listMarkerEnd(src string, p, end int, hasTask bool) int {
	s := p
	for s < end && (src[s] == ' ' || src[s] == '\t') {
		s++
	}
	if s >= end {
		return p
	}
	switch {
	case src[s] == '-' || src[s] == '*' || src[s] == '+':
		s++
	case src[s] >= '0' && src[s] <= '9':
		for s < end && src[s] >= '0' && src[s] <= '9' {
			s++
		}
		if s >= end || (src[s] != '.' && src[s] != ')') {
			return p
		}
		s++
	default:
		return p
	}
	if s >= end || (src[s] != ' ' && src[s] != '\t') {
		return p
	}
	s++
	if hasTask && s+3 < end && src[s] == '[' && (src[s+1] == ' ' || src[s+1] == 'x' || src[s+1] == 'X') &&
		src[s+2] == ']' && (src[s+3] == ' ' || src[s+3] == '\t') {
		s += 4
	}
	return s
}

// isSpacesOrTabs reports whether s is non-empty and holds only spaces or tabs.
func isSpacesOrTabs(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] != ' ' && s[i] != '\t' {
			return false
		}
	}
	return true
}

func emitInlines(doc *syntax.Document, blockIdx int, inls []parser.Inline, from, to int, mask FormatFlags, linkDest, linkTitle string, pb *projBuilder) {
	src := doc.Source()
	for k := from; k < to; k = inls[k].Next {
		inl := &inls[k]
		if inl.Start > pb.cursor {
			// Spaces just before a line break are content the parser trimmed:
			// showing them keeps "hello " + Enter + "world" faithful.
			if (inl.Kind == parser.SoftBreak || inl.Kind == parser.LineBreak) && isSpacesOrTabs(src[pb.cursor:inl.Start]) {
				pb.emitPiece(inl.Start, PieceText, src[pb.cursor:inl.Start], mask, linkDest, linkTitle)
			} else {
				pb.emitHidden(inl.Start, mask)
			}
		}
		switch inl.Kind {
		case parser.Text:
			emitTextInline(src, inl, mask, linkDest, linkTitle, linkDest != "" && inl.Start >= 0, pb)

		case parser.SoftBreak:
			// A soft break is a real line break on screen: rendering it as a
			// space made "- Enter - type" look like the new line vanished.
			pb.emitPiece(inl.End, PieceEntity, "\n", mask, linkDest, linkTitle)

		case parser.LineBreak:
			pb.emitPiece(inl.End, PieceEntity, "\n", mask, linkDest, linkTitle)

		case parser.Code:
			emitCodeInline(doc, blockIdx, inl, mask|FmtCode, linkDest, linkTitle, pb)

		case parser.Emphasis, parser.Strong, parser.Strikethrough:
			added := FmtItalic
			if inl.Kind == parser.Strong {
				added = FmtBold
			} else if inl.Kind == parser.Strikethrough {
				added = FmtStrike
			}
			childMask := mask | added
			if k+1 < inl.Next {
				pb.emitHidden(inls[k+1].Start, childMask)
				emitInlines(doc, blockIdx, inls, k+1, inl.Next, childMask, linkDest, linkTitle, pb)
			}
			pb.emitHidden(inl.End, childMask)

		case parser.Link:
			childMask := mask | FmtLink
			if k+1 < inl.Next {
				pb.emitHidden(inls[k+1].Start, childMask)
				emitInlines(doc, blockIdx, inls, k+1, inl.Next, childMask, inl.Dest, inl.Title, pb)
			}
			pb.emitHidden(inl.End, childMask)

		case parser.Image:
			pb.emitPiece(inl.End, PieceAtomic, "\uFFFC", mask|FmtImage, inl.Dest, inl.Title)

		case parser.Math:
			if inl.Start == pb.expandMathStart && inl.End == pb.expandMathEnd {
				// Focused formula: show the editable "$...$" source instead of the
				// atomic atom; every byte of the span stays 1:1 on screen.
				pb.emitPiece(inl.End, PieceText, src[pb.cursor:inl.End], mask|FmtMath|FmtCode, linkDest, linkTitle)
			} else {
				pb.emitPieceWithMath(inl.End, PieceAtomic, "\uFFFC", mask|FmtMath, linkDest, linkTitle,
					inlineMathExpr(src, inl))
			}

		case parser.HTML:
			pb.emitPiece(inl.End, PieceText, src[pb.cursor:inl.End], mask|FmtHTML, linkDest, linkTitle)

		case parser.Mention, parser.Reference:
			pb.emitPiece(inl.End, PieceText, src[pb.cursor:inl.End], mask, linkDest, linkTitle)

		case parser.FootnoteRef:
			pb.emitPiece(inl.End, PieceText, src[pb.cursor:inl.End], mask|FmtLink, linkDest, linkTitle)
		}
	}
}

func emitTextInline(src string, inl *parser.Inline, mask FormatFlags, linkDest, linkTitle string, inLink bool, pb *projBuilder) {
	if inl.Start >= inl.End || inl.Start < pb.cursor {
		return
	}
	raw := src[inl.Start:inl.End]
	// Fast path: 1:1 literal text with no highlight markers.
	if raw == inl.Text && !strings.Contains(raw, "==") {
		pb.emitPiece(inl.End, PieceText, inl.Text, mask, linkDest, linkTitle)
		return
	}

	// Every byte in [inl.Start, inl.End) is displayed: trailing spaces the user
	// typed inside the inline are text, not a marker to hide.
	effEnd := inl.End
	effRaw := src[inl.Start:effEnd]

	var hlSpans []syntax.HighlightSpan
	if !inLink && strings.Contains(effRaw, "==") {
		hlSpans = syntax.ScanHighlights(effRaw)
	}
	if len(hlSpans) == 0 {
		emitTextSegment(src, inl.Start, effEnd, mask, linkDest, linkTitle, pb)
		pb.emitHidden(inl.End, mask)
		return
	}

	pos := 0
	for _, sp := range hlSpans {
		if sp.Start > pos {
			emitTextSegment(src, inl.Start+pos, inl.Start+sp.Start, mask, linkDest, linkTitle, pb)
		}
		pb.emitHidden(inl.Start+sp.ContentStart, mask|FmtHighlight)
		emitTextSegment(src, inl.Start+sp.ContentStart, inl.Start+sp.ContentEnd, mask|FmtHighlight, linkDest, linkTitle, pb)
		pb.emitHidden(inl.Start+sp.End, mask|FmtHighlight)
		pos = sp.End
	}
	if pos < len(effRaw) {
		emitTextSegment(src, inl.Start+pos, effEnd, mask, linkDest, linkTitle, pb)
	}
	pb.emitHidden(inl.End, mask)
}

func emitTextSegment(src string, start, end int, mask FormatFlags, linkDest, linkTitle string, pb *projBuilder) {
	if start >= end {
		return
	}
	p := start
	for p < end {
		plainStart := p
		for p < end && src[p] != '\\' && src[p] != '&' {
			p++
		}
		if p > plainStart {
			pb.emitPiece(p, PieceText, src[plainStart:p], mask, linkDest, linkTitle)
		}
		if p >= end {
			break
		}
		if src[p] == '\\' {
			if p+1 < end && isASCIIPunct(src[p+1]) {
				pb.emitPiece(p+2, PieceEntity, src[p+1:p+2], mask, linkDest, linkTitle)
				p += 2
			} else {
				pb.emitPiece(p+1, PieceText, "\\", mask, linkDest, linkTitle)
				p++
			}
			continue
		}
		if src[p] == '&' {
			if n, decoded := parser.Entity(src[p:end]); n > 0 {
				pb.emitPiece(p+n, PieceEntity, decoded, mask, linkDest, linkTitle)
				p += n
			} else {
				pb.emitPiece(p+1, PieceText, "&", mask, linkDest, linkTitle)
				p++
			}
		}
	}
}

func emitCodeInline(doc *syntax.Document, blockIdx int, inl *parser.Inline, mask FormatFlags, linkDest, linkTitle string, pb *projBuilder) {
	src := doc.Source()
	raw := src[inl.Start:inl.End]
	ticks := 0
	for ticks < len(raw) && raw[ticks] == '`' {
		ticks++
	}
	innerStart := inl.Start + ticks
	innerEnd := inl.End - ticks
	if innerEnd < innerStart {
		pb.emitHidden(inl.End, mask)
		return
	}
	pb.emitHidden(innerStart, mask)

	// Fast path: 1:1 match inside backticks.
	if src[innerStart:innerEnd] == inl.Text {
		pb.emitPiece(innerEnd, PieceText, inl.Text, mask, linkDest, linkTitle)
		pb.emitHidden(inl.End, mask)
		return
	}

	// Slow path: strip single leading/trailing CommonMark space and map multiline "> " gaps.
	lc := doc.LineCount(blockIdx)
	// Determine whether CommonMark stripped 1 leading and 1 trailing space from collapsed content.
	collapsed := collapseLinesForCodeCheck(doc, blockIdx, innerStart, innerEnd)
	stripOuterSpaces := len(collapsed) >= 2 && collapsed[0] == ' ' && collapsed[len(collapsed)-1] == ' ' && strings.Trim(collapsed, " ") != ""

	pos := innerStart
	if stripOuterSpaces {
		if pos < innerEnd && src[pos] == ' ' {
			pos++
			pb.emitHidden(pos, mask)
		} else {
			// Leading space came from a line break at innerStart.
			for k := range lc {
				line, lOff := doc.Line(blockIdx, k)
				lEnd := lOff + len(line)
				if lEnd == pos && k+1 < lc {
					_, nextOff := doc.Line(blockIdx, k+1)
					if nextOff <= innerEnd {
						pos = nextOff
						pb.emitHidden(pos, mask)
					}
					break
				}
			}
		}
	}

	bodyEnd := innerEnd
	trailStart := innerEnd
	if stripOuterSpaces {
		if bodyEnd > pos && src[bodyEnd-1] == ' ' {
			bodyEnd--
			trailStart = bodyEnd
		} else {
			for k := range lc {
				line, lOff := doc.Line(blockIdx, k)
				lEnd := lOff + len(line)
				if k+1 < lc {
					_, nextOff := doc.Line(blockIdx, k+1)
					if nextOff == bodyEnd && lEnd >= pos {
						bodyEnd = lEnd
						trailStart = lEnd
						break
					}
				}
			}
		}
	}

	// Walk segments of [pos, bodyEnd) across block lines.
	for k := 0; k < lc && pos < bodyEnd; k++ {
		line, lOff := doc.Line(blockIdx, k)
		lEnd := lOff + len(line)
		if lEnd <= pos {
			if k+1 < lc {
				_, nextOff := doc.Line(blockIdx, k+1)
				if pos < nextOff && nextOff <= bodyEnd {
					pb.emitPiece(nextOff, PieceEntity, " ", mask, linkDest, linkTitle)
					pos = nextOff
				}
			}
			continue
		}
		segStart := max(pos, lOff)
		if segStart > pos {
			pb.emitPiece(segStart, PieceEntity, " ", mask, linkDest, linkTitle)
			pos = segStart
		}
		segEnd := min(bodyEnd, lEnd)
		if segEnd > pos {
			pb.emitPiece(segEnd, PieceText, src[pos:segEnd], mask, linkDest, linkTitle)
			pos = segEnd
		}
		if pos < bodyEnd && k+1 < lc {
			_, nextOff := doc.Line(blockIdx, k+1)
			gapEnd := min(bodyEnd, nextOff)
			if gapEnd > pos {
				pb.emitPiece(gapEnd, PieceEntity, " ", mask, linkDest, linkTitle)
				pos = gapEnd
			}
		}
	}
	if pos < bodyEnd {
		pb.emitPiece(bodyEnd, PieceText, src[pos:bodyEnd], mask, linkDest, linkTitle)
	}
	if trailStart < innerEnd {
		pb.emitHidden(innerEnd, mask)
	}
	pb.emitHidden(inl.End, mask)
}

func collapseLinesForCodeCheck(doc *syntax.Document, blockIdx, innerStart, innerEnd int) string {
	src := doc.Source()
	lc := doc.LineCount(blockIdx)
	if lc <= 1 {
		return src[innerStart:innerEnd]
	}
	var sb strings.Builder
	pos := innerStart
	for k := 0; k < lc && pos < innerEnd; k++ {
		line, lOff := doc.Line(blockIdx, k)
		lEnd := lOff + len(line)
		if lEnd < pos {
			continue
		}
		if lOff > pos {
			sb.WriteByte(' ')
			pos = lOff
		}
		segEnd := min(innerEnd, lEnd)
		if segEnd > pos {
			sb.WriteString(src[pos:segEnd])
			pos = segEnd
		}
		if pos < innerEnd && k+1 < lc {
			_, nextOff := doc.Line(blockIdx, k+1)
			if nextOff <= innerEnd {
				sb.WriteByte(' ')
				pos = nextOff
			}
		}
	}
	if pos < innerEnd {
		sb.WriteString(src[pos:innerEnd])
	}
	return sb.String()
}

// ProjectBlockWithComp overlays an active IME composition onto b's InlineProjection
// without mutating b.Inline or letting adjacent PieceHidden markers swallow comp.Text.
func ProjectBlockWithComp(b VisualBlock, docSrc string, comp CompOverlay) *InlineProjection {
	return ProjectInlineWithComp(b.Inline, b, docSrc, comp)
}

// ProjectInlineWithComp overlays comp onto base, which is either the block's own
// InlineProjection or a re-projection of it such as the math-expanded one from
// ProjectBlockWithInlineMathExpanded. It reuses the exact core of
// ProjectBlockWithComp, so an expanded "$...$" accepts IME input (\text{中文})
// with no duplicated overlay logic, and it never mutates base.
func ProjectInlineWithComp(base *InlineProjection, vb VisualBlock, src string, comp CompOverlay) *InlineProjection {
	if !comp.Active || !vb.IsTextEditable {
		return base
	}
	from := comp.ReplaceFrom
	to := comp.ReplaceTo
	if from > to {
		from, to = to, from
	}
	if to < vb.SrcStart || from > vb.SrcEnd {
		return base
	}

	relFrom := max(0, from-vb.SrcStart)
	relTo := min(vb.SrcEnd-vb.SrcStart, to-vb.SrcStart)
	blockLen := vb.SrcEnd - vb.SrcStart
	if blockLen < 0 {
		blockLen = 0
	}

	if base == nil || len(base.Map.Pieces) == 0 {
		compRunes := utf8.RuneCountInString(comp.Text)
		compU16 := utf16Len(comp.Text)
		var runs []DisplayRun
		if compRunes > 0 {
			runs = []DisplayRun{{
				Text:      comp.Text,
				DispStart: 0,
				DispEnd:   compRunes,
				Format:    FmtComposed,
			}}
		}
		return &InlineProjection{
			DisplayText: comp.Text,
			Runs:        runs,
			Map: OffsetMap{
				Pieces: []MapPiece{{
					RelSrcStart: 0,
					RelSrcEnd:   blockLen,
					DispStart:   0,
					DispEnd:     compRunes,
					Kind:        PieceComposed,
					FormatMask:  FmtComposed,
				}},
				BlockLen:       blockLen,
				DispRunes:      compRunes,
				DispUTF16:      compU16,
				dispText:       comp.Text,
				pieceDispBytes: []int{0},
			},
		}
	}

	orig := base
	origPieces := orig.Map.Pieces
	var outPieces []MapPiece
	var outPieceTexts []string
	var outPieceMeta []struct {
		dest, title string
	}

	appendSeg := func(rs, re int, kind PieceKind, text string, mask FormatFlags, dest, title string) {
		if rs > re {
			return
		}
		if kind == PieceHidden && rs == re {
			return
		}
		outPieces = append(outPieces, MapPiece{
			RelSrcStart: rs,
			RelSrcEnd:   re,
			Kind:        kind,
			FormatMask:  mask,
		})
		outPieceTexts = append(outPieceTexts, text)
		outPieceMeta = append(outPieceMeta, struct{ dest, title string }{dest, title})
	}

	pieceRunMeta := func(p MapPiece) (FormatFlags, string, string) {
		if p.DispStart < p.DispEnd {
			for _, r := range orig.Runs {
				if p.DispStart >= r.DispStart && p.DispStart < r.DispEnd {
					return p.FormatMask, r.LinkDest, r.LinkTitle
				}
			}
		}
		return p.FormatMask, "", ""
	}

	blockSrc := ""
	if vb.SrcStart >= 0 && vb.SrcEnd <= len(src) {
		blockSrc = src[vb.SrcStart:vb.SrcEnd]
	}

	// An atomic formula keeps its TeX through the overlay: the runs below are
	// rebuilt from pieces alone, which would otherwise drop MathExpr and make
	// the canvas paint a bare atom next to the composed text.
	pieceMathExpr := make(map[[2]int]string, len(origPieces))
	for _, p := range origPieces {
		if p.Kind != PieceAtomic || p.DispStart >= p.DispEnd {
			continue
		}
		for _, r := range orig.Runs {
			if r.MathExpr == "" {
				continue
			}
			if p.DispStart >= r.DispStart && p.DispStart < r.DispEnd {
				pieceMathExpr[[2]int{p.RelSrcStart, p.RelSrcEnd}] = r.MathExpr
			}
		}
	}

	if relFrom == relTo {
		// Caret insertion composition: keep all PieceHidden markers intact;
		// place PieceComposed after pieces with RelSrcEnd <= relFrom and before
		// pieces with RelSrcStart >= relFrom.
		inserted := false
		inheritFormat := FmtComposed
		var inheritDest, inheritTitle string

		for i, p := range origPieces {
			pText := orig.Map.pieceDisplaySlice(i)
			mask, dest, title := pieceRunMeta(p)
			if p.RelSrcEnd <= relFrom {
				appendSeg(p.RelSrcStart, p.RelSrcEnd, p.Kind, pText, mask, dest, title)
				if p.Kind != PieceHidden && p.RelSrcEnd == relFrom {
					inheritFormat = mask | FmtComposed
					inheritDest, inheritTitle = dest, title
				}
				continue
			}
			if !inserted && p.RelSrcStart >= relFrom {
				appendSeg(relFrom, relFrom, PieceComposed, comp.Text, inheritFormat, inheritDest, inheritTitle)
				inserted = true
			}
			if p.RelSrcStart < relFrom && relFrom < p.RelSrcEnd {
				if p.Kind == PieceText && len(blockSrc) == blockLen {
					leftText := blockSrc[p.RelSrcStart:relFrom]
					rightText := blockSrc[relFrom:p.RelSrcEnd]
					appendSeg(p.RelSrcStart, relFrom, PieceText, leftText, mask, dest, title)
					appendSeg(relFrom, relFrom, PieceComposed, comp.Text, mask|FmtComposed, dest, title)
					appendSeg(relFrom, p.RelSrcEnd, PieceText, rightText, mask, dest, title)
					inserted = true
					continue
				}
			}
			appendSeg(p.RelSrcStart, p.RelSrcEnd, p.Kind, pText, mask, dest, title)
		}
		if !inserted {
			appendSeg(relFrom, relFrom, PieceComposed, comp.Text, inheritFormat, inheritDest, inheritTitle)
		}
	} else {
		// Range replacement [relFrom, relTo) -> PieceComposed.
		inserted := false
		inheritFormat := FmtComposed
		var inheritDest, inheritTitle string

		for i, p := range origPieces {
			pText := orig.Map.pieceDisplaySlice(i)
			mask, dest, title := pieceRunMeta(p)
			if p.RelSrcEnd <= relFrom {
				appendSeg(p.RelSrcStart, p.RelSrcEnd, p.Kind, pText, mask, dest, title)
				continue
			}
			if p.RelSrcStart >= relTo {
				if !inserted {
					appendSeg(relFrom, relTo, PieceComposed, comp.Text, inheritFormat, inheritDest, inheritTitle)
					inserted = true
				}
				appendSeg(p.RelSrcStart, p.RelSrcEnd, p.Kind, pText, mask, dest, title)
				continue
			}
			// Piece overlaps [relFrom, relTo).
			if p.RelSrcStart < relFrom {
				if p.Kind == PieceText && len(blockSrc) == blockLen {
					appendSeg(p.RelSrcStart, relFrom, PieceText, blockSrc[p.RelSrcStart:relFrom], mask, dest, title)
				} else {
					appendSeg(p.RelSrcStart, relFrom, p.Kind, "", mask, dest, title)
				}
			}
			if !inserted {
				if p.Kind != PieceHidden {
					inheritFormat = mask | FmtComposed
					inheritDest, inheritTitle = dest, title
				}
				appendSeg(relFrom, relTo, PieceComposed, comp.Text, inheritFormat, inheritDest, inheritTitle)
				inserted = true
			}
			if p.RelSrcEnd > relTo {
				if p.Kind == PieceText && len(blockSrc) == blockLen {
					appendSeg(relTo, p.RelSrcEnd, PieceText, blockSrc[relTo:p.RelSrcEnd], mask, dest, title)
				} else {
					appendSeg(relTo, p.RelSrcEnd, p.Kind, "", mask, dest, title)
				}
			}
		}
		if !inserted {
			appendSeg(relFrom, relTo, PieceComposed, comp.Text, inheritFormat, inheritDest, inheritTitle)
		}
	}

	// Build final DisplayText, Runs, DispStart/DispEnd, and pieceDispBytes.
	var dispBuf strings.Builder
	var runs []DisplayRun
	pieceDispBytes := make([]int, len(outPieces))
	dispRunes := 0
	dispUTF16 := 0

	for i := range outPieces {
		pieceDispBytes[i] = dispBuf.Len()
		txt := outPieceTexts[i]
		if outPieces[i].Kind == PieceHidden {
			txt = ""
		}
		rc := utf8.RuneCountInString(txt)
		u16 := utf16Len(txt)
		outPieces[i].DispStart = dispRunes
		outPieces[i].DispEnd = dispRunes + rc
		if rc > 0 {
			dispBuf.WriteString(txt)
			meta := outPieceMeta[i]
			mask := outPieces[i].FormatMask
			mathExpr := pieceMathExpr[[2]int{outPieces[i].RelSrcStart, outPieces[i].RelSrcEnd}]
			if n := len(runs); n > 0 {
				last := &runs[n-1]
				if !standaloneMathPiece(outPieces[i].Kind, mask, mathExpr) && !isStandaloneMathRun(last) &&
					last.Format == mask && last.LinkDest == meta.dest && last.LinkTitle == meta.title {
					last.Text += txt
					last.DispEnd += rc
					goto nextPiece
				}
			}
			runs = append(runs, DisplayRun{
				Text:      txt,
				DispStart: dispRunes,
				DispEnd:   dispRunes + rc,
				Format:    mask,
				LinkDest:  meta.dest,
				LinkTitle: meta.title,
				MathExpr:  mathExpr,
			})
		}
	nextPiece:
		dispRunes += rc
		dispUTF16 += u16
	}

	dispText := dispBuf.String()
	return &InlineProjection{
		DisplayText: dispText,
		Runs:        runs,
		Map: OffsetMap{
			Pieces:           outPieces,
			BlockLen:         blockLen,
			DispRunes:        dispRunes,
			DispUTF16:        dispUTF16,
			dispText:         dispText,
			pieceDispBytes:   pieceDispBytes,
			blockPrefixBytes: orig.Map.blockPrefixBytes,
			trailingBlankNL:  orig.Map.trailingBlankNL,
		},
	}
}

func alertHeaderContentStart(src string, start, end int) int {
	p := start
	spaces := 0
	for p < end && spaces < 3 && src[p] == ' ' {
		p++
		spaces++
	}
	if p < end && src[p] == '>' {
		p++
		if p < end && (src[p] == ' ' || src[p] == '\t') {
			p++
		}
	}
	return p
}

func stripNQuotePrefixes(src string, pos, lineEnd, depth int) int {
	for range depth {
		s := pos
		spaces := 0
		for s < lineEnd && spaces < 3 && src[s] == ' ' {
			s++
			spaces++
		}
		if s < lineEnd && src[s] == '>' {
			pos = s + 1
			if pos < lineEnd && (src[pos] == ' ' || src[pos] == '\t') {
				pos++
			}
		} else {
			break
		}
	}
	return pos
}

func isASCIIPunct(c byte) bool {
	return c >= '!' && c <= '/' || c >= ':' && c <= '@' || c >= '[' && c <= '`' || c >= '{' && c <= '~'
}
