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
		blockSrcStart: srcStart,
		blockLen:      srcEnd - srcStart,
		src:           src,
		cursor:        srcStart,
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
			if last.Format == mask && last.LinkDest == linkDest && last.LinkTitle == linkTitle {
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
		})
	}
doneRun:
	b.dispRunes += rc
	b.dispUTF16 += u16
	b.cursor = globalEnd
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
			// Empty container line ("> ", ">", "- ", "- [ ] "): hide entire prefix.
			pb.emitHidden(vb.SrcEnd, 0)
			return pb.finish(vb.SrcEnd-vb.SrcStart, false)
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
	prefixBytes := 0
	if doc.LineCount(idx) > 0 {
		_, line0Start := doc.Line(idx, 0)
		if line0Start > vb.SrcStart && line0Start <= vb.SrcEnd {
			pb.emitHidden(line0Start, 0)
			prefixBytes = line0Start - vb.SrcStart
		}
	}
	if len(inls) > 0 {
		if inls[0].Start > pb.cursor && inls[0].Start <= vb.SrcEnd {
			pb.emitHidden(inls[0].Start, 0)
			if prefixBytes == 0 {
				prefixBytes = inls[0].Start - vb.SrcStart
			}
		}
		emitInlines(doc, idx, inls, 0, len(inls), 0, "", "", pb)
	}
	return pb.finish(prefixBytes, false)
}

func emitInlines(doc *syntax.Document, blockIdx int, inls []parser.Inline, from, to int, mask FormatFlags, linkDest, linkTitle string, pb *projBuilder) {
	src := doc.Source()
	for k := from; k < to; k = inls[k].Next {
		inl := &inls[k]
		if inl.Start > pb.cursor {
			pb.emitHidden(inl.Start, mask)
		}
		switch inl.Kind {
		case parser.Text:
			emitTextInline(src, inl, mask, linkDest, linkTitle, linkDest != "" && inl.Start >= 0, pb)

		case parser.SoftBreak:
			pb.emitPiece(inl.End, PieceEntity, " ", mask, linkDest, linkTitle)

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
			pb.emitPiece(inl.End, PieceAtomic, "\uFFFC", mask|FmtMath, linkDest, linkTitle)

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

	// Trim trailing spaces only if parser stripped them before a hard LineBreak.
	effEnd := inl.End
	if len(raw) > len(inl.Text) && strings.HasSuffix(raw, " ") && (len(inl.Text) == 0 || inl.Text[len(inl.Text)-1] != ' ') {
		// Check if trailing spaces in raw are unescaped spaces trimmed by parseNewline.
		t := strings.TrimRight(raw, " ")
		if !(len(t) > 0 && t[len(t)-1] == '\\') {
			effEnd = inl.Start + len(t)
		}
	}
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
	if !comp.Active || !b.IsTextEditable {
		return b.Inline
	}
	from := comp.ReplaceFrom
	to := comp.ReplaceTo
	if from > to {
		from, to = to, from
	}
	if to < b.SrcStart || from > b.SrcEnd {
		return b.Inline
	}

	relFrom := max(0, from-b.SrcStart)
	relTo := min(b.SrcEnd-b.SrcStart, to-b.SrcStart)
	blockLen := b.SrcEnd - b.SrcStart
	if blockLen < 0 {
		blockLen = 0
	}

	if b.Inline == nil || len(b.Inline.Map.Pieces) == 0 {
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

	orig := b.Inline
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
	if b.SrcStart >= 0 && b.SrcEnd <= len(docSrc) {
		blockSrc = docSrc[b.SrcStart:b.SrcEnd]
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
			if n := len(runs); n > 0 {
				last := &runs[n-1]
				if last.Format == mask && last.LinkDest == meta.dest && last.LinkTitle == meta.title {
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
