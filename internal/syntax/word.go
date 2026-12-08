package syntax

import "unicode"

// CharClass classifies a Unicode rune for CJK-aware word boundary detection.
type CharClass uint8

const (
	ClassSpace CharClass = iota
	ClassWordASCII
	ClassCJKIdeograph
	ClassKana
	ClassHangul
	ClassPunctASCII
	ClassPunctCJK
	ClassOther // Symbols, emoji, non-CJK non-ASCII letters, etc.
)

// ClassifyRune returns the CJK-aware character class of r.
func ClassifyRune(r rune) CharClass {
	if unicode.IsSpace(r) {
		return ClassSpace
	}
	if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' {
		return ClassWordASCII
	}
	if unicode.Is(unicode.Han, r) {
		return ClassCJKIdeograph
	}
	if unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r) {
		return ClassKana
	}
	if unicode.Is(unicode.Hangul, r) {
		return ClassHangul
	}
	if isCJKPunct(r) {
		return ClassPunctCJK
	}
	if r < 0x80 && (unicode.IsPunct(r) || unicode.IsSymbol(r)) {
		return ClassPunctASCII
	}
	return ClassOther
}

func isCJKPunct(r rune) bool {
	if r >= 0x3000 && r <= 0x303F {
		return true
	}
	if r >= 0xFE30 && r <= 0xFE4F {
		return true
	}
	if r >= 0xFF00 && r <= 0xFFEF {
		return unicode.IsPunct(r) || unicode.IsSymbol(r)
	}
	if r >= 0x2000 && r <= 0x206F {
		return unicode.IsPunct(r)
	}
	return false
}

// WordBoundsAt returns the rune-index range [start, end) of the word/token
// containing runeIdx. Contiguous runes of the same CharClass form one unit.
func WordBoundsAt(text string, runeIdx int) (start, end int) {
	runes := []rune(text)
	n := len(runes)
	if n == 0 || runeIdx < 0 || runeIdx >= n {
		if runeIdx >= n {
			return n, n
		}
		return 0, 0
	}
	cls := ClassifyRune(runes[runeIdx])
	start = runeIdx
	for start > 0 && ClassifyRune(runes[start-1]) == cls {
		start--
	}
	end = runeIdx + 1
	for end < n && ClassifyRune(runes[end]) == cls {
		end++
	}
	return start, end
}

// PrevWordRune returns the rune offset of the previous word start from runeIdx
// (Opt+Left behavior: skips trailing whitespace, then skips the preceding CharClass run).
func PrevWordRune(text string, runeIdx int) int {
	runes := []rune(text)
	n := len(runes)
	i := runeIdx
	if i < 0 {
		i = 0
	} else if i > n {
		i = n
	}
	for i > 0 && ClassifyRune(runes[i-1]) == ClassSpace {
		i--
	}
	if i == 0 {
		return 0
	}
	cls := ClassifyRune(runes[i-1])
	for i > 0 && ClassifyRune(runes[i-1]) == cls {
		i--
	}
	return i
}

// NextWordRune returns the rune offset of the next word end from runeIdx
// (Opt+Right behavior: skips leading whitespace, then skips the following CharClass run).
func NextWordRune(text string, runeIdx int) int {
	runes := []rune(text)
	n := len(runes)
	i := runeIdx
	if i < 0 {
		i = 0
	} else if i >= n {
		return n
	}
	for i < n && ClassifyRune(runes[i]) == ClassSpace {
		i++
	}
	if i >= n {
		return n
	}
	cls := ClassifyRune(runes[i])
	for i < n && ClassifyRune(runes[i]) == cls {
		i++
	}
	return i
}
