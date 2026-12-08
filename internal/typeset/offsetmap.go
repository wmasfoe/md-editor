package typeset

import (
	"fmt"
	"sort"
	"unicode/utf16"
	"unicode/utf8"
)

// Validate verifies all OffsetMap monotonic, continuity, and rune/UTF-16 invariants
// against srcBlock (and optionally displayText when passed).
func (m *OffsetMap) Validate(srcBlock string, displayText ...string) error {
	if m.BlockLen != len(srcBlock) {
		return fmt.Errorf("BlockLen=%d != len(srcBlock)=%d", m.BlockLen, len(srcBlock))
	}
	hasDisp := len(displayText) > 0
	var disp string
	var dispRunes []rune
	if hasDisp {
		disp = displayText[0]
		dispRunes = []rune(disp)
		if len(dispRunes) != m.DispRunes {
			return fmt.Errorf("DispRunes=%d != runeCount(displayText)=%d", m.DispRunes, len(dispRunes))
		}
		if gotU16 := utf16Len(disp); gotU16 != m.DispUTF16 {
			return fmt.Errorf("DispUTF16=%d != utf16Len(displayText)=%d", m.DispUTF16, gotU16)
		}
	}

	if len(m.Pieces) == 0 {
		if m.BlockLen != 0 || m.DispRunes != 0 || m.DispUTF16 != 0 {
			return fmt.Errorf("empty Pieces requires BlockLen=0, DispRunes=0, DispUTF16=0 (got %d, %d, %d)",
				m.BlockLen, m.DispRunes, m.DispUTF16)
		}
		return nil
	}

	if m.Pieces[0].RelSrcStart != 0 {
		return fmt.Errorf("piece[0].RelSrcStart=%d != 0", m.Pieces[0].RelSrcStart)
	}
	if m.Pieces[0].DispStart != 0 {
		return fmt.Errorf("piece[0].DispStart=%d != 0", m.Pieces[0].DispStart)
	}

	for i, p := range m.Pieces {
		if p.RelSrcStart < 0 || p.RelSrcStart > p.RelSrcEnd || p.RelSrcEnd > m.BlockLen {
			return fmt.Errorf("piece[%d] invalid RelSrc [%d, %d) for BlockLen=%d", i, p.RelSrcStart, p.RelSrcEnd, m.BlockLen)
		}
		if p.DispStart < 0 || p.DispStart > p.DispEnd || p.DispEnd > m.DispRunes {
			return fmt.Errorf("piece[%d] invalid Disp [%d, %d) for DispRunes=%d", i, p.DispStart, p.DispEnd, m.DispRunes)
		}
		if i > 0 {
			prev := m.Pieces[i-1]
			if p.RelSrcStart != prev.RelSrcEnd {
				return fmt.Errorf("piece[%d].RelSrcStart=%d != prev.RelSrcEnd=%d", i, p.RelSrcStart, prev.RelSrcEnd)
			}
			if p.DispStart != prev.DispEnd {
				return fmt.Errorf("piece[%d].DispStart=%d != prev.DispEnd=%d", i, p.DispStart, prev.DispEnd)
			}
		}
		switch p.Kind {
		case PieceHidden:
			if p.DispStart != p.DispEnd {
				return fmt.Errorf("piece[%d] PieceHidden has Disp [%d, %d)", i, p.DispStart, p.DispEnd)
			}
		case PieceText:
			srcSlice := srcBlock[p.RelSrcStart:p.RelSrcEnd]
			if utf8.RuneCountInString(srcSlice) != p.DispEnd-p.DispStart {
				return fmt.Errorf("piece[%d] PieceText rune count mismatch: src=%d disp=%d",
					i, utf8.RuneCountInString(srcSlice), p.DispEnd-p.DispStart)
			}
			if hasDisp {
				dispSlice := string(dispRunes[p.DispStart:p.DispEnd])
				if srcSlice != dispSlice {
					return fmt.Errorf("piece[%d] PieceText content mismatch: src=%q disp=%q", i, srcSlice, dispSlice)
				}
			}
		case PieceAtomic:
			if p.DispEnd-p.DispStart != 1 {
				return fmt.Errorf("piece[%d] PieceAtomic dispLen=%d != 1", i, p.DispEnd-p.DispStart)
			}
		case PieceEntity:
			if p.DispEnd <= p.DispStart {
				return fmt.Errorf("piece[%d] PieceEntity dispLen=%d <= 0", i, p.DispEnd-p.DispStart)
			}
		}
	}

	last := m.Pieces[len(m.Pieces)-1]
	if last.RelSrcEnd != m.BlockLen {
		return fmt.Errorf("last piece RelSrcEnd=%d != BlockLen=%d", last.RelSrcEnd, m.BlockLen)
	}
	if last.DispEnd != m.DispRunes {
		return fmt.Errorf("last piece DispEnd=%d != DispRunes=%d", last.DispEnd, m.DispRunes)
	}
	return nil
}

// Validate verifies both OffsetMap invariants and DisplayRun consistency on InlineProjection.
func (p *InlineProjection) Validate(srcBlock string) error {
	if p == nil {
		return fmt.Errorf("nil InlineProjection")
	}
	if err := p.Map.Validate(srcBlock, p.DisplayText); err != nil {
		return err
	}
	if len(p.Runs) == 0 {
		if p.Map.DispRunes != 0 || p.DisplayText != "" {
			return fmt.Errorf("empty Runs with non-empty DisplayText %q", p.DisplayText)
		}
		return nil
	}
	dispRunes := []rune(p.DisplayText)
	if p.Runs[0].DispStart != 0 {
		return fmt.Errorf("runs[0].DispStart=%d != 0", p.Runs[0].DispStart)
	}
	for i, r := range p.Runs {
		if r.DispStart < 0 || r.DispStart > r.DispEnd || r.DispEnd > p.Map.DispRunes {
			return fmt.Errorf("run[%d] invalid Disp [%d, %d) for DispRunes=%d", i, r.DispStart, r.DispEnd, p.Map.DispRunes)
		}
		if i > 0 && r.DispStart != p.Runs[i-1].DispEnd {
			return fmt.Errorf("run[%d].DispStart=%d != prev.DispEnd=%d", i, r.DispStart, p.Runs[i-1].DispEnd)
		}
		if got := string(dispRunes[r.DispStart:r.DispEnd]); r.Text != got {
			return fmt.Errorf("run[%d].Text=%q != DisplayText slice %q", i, r.Text, got)
		}
	}
	if p.Runs[len(p.Runs)-1].DispEnd != p.Map.DispRunes {
		return fmt.Errorf("last run DispEnd=%d != DispRunes=%d", p.Runs[len(p.Runs)-1].DispEnd, p.Map.DispRunes)
	}
	return nil
}

// SrcToDisp converts a global source UTF-8 byte offset to a block-local display
// rune offset in O(log P) time.
func (m *OffsetMap) SrcToDisp(blockSrcStart, globalSrcOff int) int {
	rel := globalSrcOff - blockSrcStart
	if rel <= 0 {
		return 0
	}
	if rel >= m.BlockLen {
		return m.DispRunes
	}
	if len(m.Pieces) == 0 {
		return 0
	}
	idx := sort.Search(len(m.Pieces), func(i int) bool {
		return m.Pieces[i].RelSrcEnd > rel
	})
	if idx >= len(m.Pieces) {
		return m.DispRunes
	}
	p := m.Pieces[idx]
	if rel <= p.RelSrcStart {
		return p.DispStart
	}
	if p.Kind == PieceText {
		srcLen := p.RelSrcEnd - p.RelSrcStart
		dispLen := p.DispEnd - p.DispStart
		if srcLen == dispLen {
			return p.DispStart + (rel - p.RelSrcStart)
		}
		if pieceText := m.pieceDisplaySlice(idx); pieceText != "" {
			byteDelta := min(rel-p.RelSrcStart, len(pieceText))
			return p.DispStart + utf8.RuneCountInString(pieceText[:byteDelta])
		}
	}
	return p.DispStart
}

// DispToSrc converts a block-local display rune offset to a global source UTF-8
// byte offset in O(log P) time, respecting Bias at hidden-marker boundaries.
func (m *OffsetMap) DispToSrc(blockSrcStart, dispRune int, bias Bias) int {
	if m.trailingBlankNL {
		return blockSrcStart
	}
	if dispRune <= 0 {
		dispRune = 0
	} else if dispRune >= m.DispRunes {
		dispRune = m.DispRunes
	}
	if len(m.Pieces) == 0 {
		return blockSrcStart
	}

	// Check if dispRune sits strictly inside a visible piece.
	idx := sort.Search(len(m.Pieces), func(i int) bool {
		return m.Pieces[i].DispEnd > dispRune
	})
	if idx < len(m.Pieces) {
		p := m.Pieces[idx]
		if p.DispStart < dispRune && dispRune < p.DispEnd {
			if p.Kind == PieceText {
				runeOff := dispRune - p.DispStart
				srcLen := p.RelSrcEnd - p.RelSrcStart
				dispLen := p.DispEnd - p.DispStart
				if srcLen == dispLen {
					return blockSrcStart + p.RelSrcStart + runeOff
				}
				if pieceText := m.pieceDisplaySlice(idx); pieceText != "" {
					return blockSrcStart + p.RelSrcStart + byteOffsetOfRune(pieceText, runeOff)
				}
			}
			return blockSrcStart + p.RelSrcStart
		}
	}

	// Boundary: collect all pieces touching dispRune [lo, hi).
	lo := sort.Search(len(m.Pieces), func(i int) bool {
		return m.Pieces[i].DispEnd >= dispRune
	})
	hi := sort.Search(len(m.Pieces), func(i int) bool {
		return m.Pieces[i].DispStart > dispRune
	})

	if dispRune == 0 {
		afterHidden := 0
		for i := lo; i < hi && m.Pieces[i].DispStart == 0 && m.Pieces[i].DispEnd == 0; i++ {
			afterHidden = m.Pieces[i].RelSrcEnd
		}
		prefix := min(m.blockPrefixBytes, afterHidden)
		switch bias {
		case BiasInside:
			return blockSrcStart + afterHidden
		case BiasOutside:
			if afterHidden > prefix && prefix > 0 {
				return blockSrcStart + prefix
			}
			return blockSrcStart
		default:
			return blockSrcStart + prefix
		}
	}

	if dispRune == m.DispRunes {
		beforeTrailing := m.BlockLen
		for i := hi - 1; i >= lo && m.Pieces[i].DispStart == m.DispRunes && m.Pieces[i].DispEnd == m.DispRunes; i-- {
			beforeTrailing = m.Pieces[i].RelSrcStart
		}
		if bias == BiasInside {
			return blockSrcStart + beforeTrailing
		}
		return blockSrcStart + m.BlockLen
	}

	// Interior boundary (0 < dispRune < DispRunes).
	var hasPrev, hasNext bool
	var prev, next MapPiece
	hiddenStart, hiddenEnd := lo, hi
	if lo < hi && m.Pieces[lo].DispStart < m.Pieces[lo].DispEnd {
		prev = m.Pieces[lo]
		hasPrev = true
		hiddenStart = lo + 1
	}
	if hi > hiddenStart && m.Pieces[hi-1].DispStart < m.Pieces[hi-1].DispEnd {
		next = m.Pieces[hi-1]
		hasNext = true
		hiddenEnd = hi - 1
	}
	if hiddenStart >= hiddenEnd {
		if hasNext {
			return blockSrcStart + next.RelSrcStart
		}
		if hasPrev {
			return blockSrcStart + prev.RelSrcEnd
		}
		return blockSrcStart
	}

	hidden := m.Pieces[hiddenStart:hiddenEnd]
	beforeHidden := hidden[0].RelSrcStart
	afterHidden := hidden[len(hidden)-1].RelSrcEnd

	entersFormat := hasNext && hasPrev && (next.FormatMask&^prev.FormatMask) != 0
	exitsFormat := hasNext && hasPrev && (prev.FormatMask&^next.FormatMask) != 0
	if !entersFormat && !exitsFormat {
		// Check link boundary or format mask carried on hidden pieces themselves.
		if hasNext && !hasPrev && next.FormatMask != 0 {
			entersFormat = true
		} else if hasPrev && !hasNext && prev.FormatMask != 0 {
			exitsFormat = true
		}
	}

	switch {
	case entersFormat && !exitsFormat:
		if bias == BiasInside {
			return blockSrcStart + afterHidden
		}
		return blockSrcStart + beforeHidden
	case exitsFormat && !entersFormat:
		if bias == BiasInside {
			return blockSrcStart + beforeHidden
		}
		return blockSrcStart + afterHidden
	case len(hidden) >= 2:
		if bias == BiasInside {
			return blockSrcStart + beforeHidden
		}
		return blockSrcStart + hidden[0].RelSrcEnd
	default:
		if bias == BiasInside {
			return blockSrcStart + beforeHidden
		}
		return blockSrcStart + afterHidden
	}
}

func (m *OffsetMap) pieceDisplaySlice(idx int) string {
	if idx < 0 || idx >= len(m.Pieces) || m.dispText == "" {
		return ""
	}
	if len(m.pieceDispBytes) == len(m.Pieces) {
		start := m.pieceDispBytes[idx]
		end := len(m.dispText)
		if idx+1 < len(m.pieceDispBytes) {
			end = m.pieceDispBytes[idx+1]
		}
		if start >= 0 && end >= start && end <= len(m.dispText) {
			return m.dispText[start:end]
		}
	}
	p := m.Pieces[idx]
	s := byteOffsetOfRune(m.dispText, p.DispStart)
	e := byteOffsetOfRune(m.dispText, p.DispEnd)
	if s <= e && e <= len(m.dispText) {
		return m.dispText[s:e]
	}
	return ""
}

// DispRuneToUTF16 converts a display rune offset inside displayText to a UTF-16 code-unit offset.
func DispRuneToUTF16(displayText string, dispRune int) int {
	if dispRune <= 0 || displayText == "" {
		return 0
	}
	u16 := 0
	idx := 0
	for _, r := range displayText {
		if idx >= dispRune {
			break
		}
		n := utf16.RuneLen(r)
		if n < 0 {
			n = 1
		}
		u16 += n
		idx++
	}
	return u16
}

// UTF16ToDispRune converts a UTF-16 code-unit offset inside displayText to a display rune offset.
// Offsets landing in the middle of a surrogate pair clamp down to the rune start.
func UTF16ToDispRune(displayText string, utf16Off int) int {
	if utf16Off <= 0 || displayText == "" {
		return 0
	}
	u16 := 0
	idx := 0
	for _, r := range displayText {
		n := utf16.RuneLen(r)
		if n < 0 {
			n = 1
		}
		if u16+n > utf16Off {
			break
		}
		u16 += n
		idx++
	}
	return idx
}

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		l := utf16.RuneLen(r)
		if l < 0 {
			l = 1
		}
		n += l
	}
	return n
}

func byteOffsetOfRune(s string, runeTarget int) int {
	if runeTarget <= 0 {
		return 0
	}
	idx := 0
	for i := range s {
		if idx == runeTarget {
			return i
		}
		idx++
	}
	return len(s)
}
