package doc

import (
	"hash/fnv"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// SearchQuery defines search parameters for FindAll, ReplaceMatch, and ReplaceAll.
type SearchQuery struct {
	Pattern       string
	CaseSensitive bool
	WholeWord     bool
	Regex         bool
}

// Hash returns a deterministic 64-bit FNV-1a digest over all SearchQuery fields.
func (q SearchQuery) Hash() uint64 {
	h := fnv.New64a()
	var flags [3]byte
	if q.CaseSensitive {
		flags[0] = 1
	}
	if q.WholeWord {
		flags[1] = 1
	}
	if q.Regex {
		flags[2] = 1
	}
	_, _ = h.Write(flags[:])
	_, _ = h.Write([]byte(q.Pattern))
	return h.Sum64()
}

// SearchMatch represents a single read-only search hit bound to a specific
// SearchQuery digest and document state.
type SearchMatch struct {
	Start      int
	End        int
	Expected   string
	QueryHash  uint64
	DocVersion uint64
}

// FindAll searches s.Text() without mutating selection, composition, or history.
// Empty patterns return (nil, nil); invalid regular expressions return ErrInvalidRegex.
func (s *Session) FindAll(q SearchQuery) ([]SearchMatch, error) {
	if q.Pattern == "" {
		return nil, nil
	}

	text := s.buf.text
	qHash := q.Hash()
	ver := s.curVersion

	var rawSpans [][2]int
	if !q.Regex && q.CaseSensitive {
		rawSpans = findAllLiteral(text, q.Pattern)
	} else {
		re, err := compileSearchRegexp(q)
		if err != nil {
			return nil, err
		}
		indices := re.FindAllStringIndex(text, -1)
		if len(indices) == 0 {
			return nil, nil
		}
		rawSpans = make([][2]int, len(indices))
		for i, pair := range indices {
			rawSpans[i] = [2]int{pair[0], pair[1]}
		}
	}

	if len(rawSpans) == 0 {
		return nil, nil
	}

	matches := make([]SearchMatch, 0, len(rawSpans))
	for _, span := range rawSpans {
		start, end := span[0], span[1]
		if !IsRuneBoundary(text, start) || !IsRuneBoundary(text, end) {
			continue
		}
		if q.WholeWord && !isWholeWordMatch(text, start, end) {
			continue
		}
		matches = append(matches, SearchMatch{
			Start:      start,
			End:        end,
			Expected:   text[start:end],
			QueryHash:  qHash,
			DocVersion: ver,
		})
	}
	return matches, nil
}

func findAllLiteral(text, pattern string) [][2]int {
	var spans [][2]int
	offset := 0
	for offset <= len(text) {
		idx := strings.Index(text[offset:], pattern)
		if idx < 0 {
			break
		}
		start := offset + idx
		end := start + len(pattern)
		spans = append(spans, [2]int{start, end})
		offset = end
	}
	return spans
}

func compileSearchRegexp(q SearchQuery) (*regexp.Regexp, error) {
	if q.Regex {
		re, err := regexp.Compile(q.Pattern)
		if err != nil {
			return nil, ErrInvalidRegex
		}
		if q.CaseSensitive {
			return re, nil
		}
		reCI, err := regexp.Compile("(?i)(?:" + q.Pattern + ")")
		if err != nil {
			return nil, ErrInvalidRegex
		}
		return reCI, nil
	}
	expr := regexp.QuoteMeta(q.Pattern)
	if !q.CaseSensitive {
		expr = "(?i)" + expr
	}
	re, err := regexp.Compile(expr)
	if err != nil {
		return nil, ErrInvalidRegex
	}
	return re, nil
}

func isWholeWordMatch(text string, start, end int) bool {
	if start >= end {
		return false
	}
	firstR, _ := utf8.DecodeRuneInString(text[start:end])
	lastR, _ := utf8.DecodeLastRuneInString(text[start:end])

	if isNonCJKWordRune(firstR) && start > 0 {
		prevR, _ := utf8.DecodeLastRuneInString(text[:start])
		if isNonCJKWordRune(prevR) {
			return false
		}
	}
	if isNonCJKWordRune(lastR) && end < len(text) {
		nextR, _ := utf8.DecodeRuneInString(text[end:])
		if isNonCJKWordRune(nextR) {
			return false
		}
	}
	return true
}

func isNonCJKWordRune(r rune) bool {
	if r == '_' {
		return true
	}
	if unicode.IsDigit(r) {
		return true
	}
	if unicode.IsLetter(r) && !isCJKRune(r) {
		return true
	}
	return false
}

func isCJKRune(r rune) bool {
	return unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul)
}

// ReplaceMatch performs a guarded single-match replacement as an OriginCommand Transaction.
// If q.Hash() != m.QueryHash, the range is invalid/non-UTF8-aligned, or
// s.Text()[m.Start:m.End] != m.Expected, it returns ErrStaleMatch with zero side effects.
func (s *Session) ReplaceMatch(m SearchMatch, replacement string, q SearchQuery) (Transaction, error) {
	if m.QueryHash != q.Hash() {
		return Transaction{}, ErrStaleMatch
	}
	if m.Start < 0 || m.End < m.Start || m.End > len(s.buf.text) {
		return Transaction{}, ErrStaleMatch
	}
	if !IsRuneBoundary(s.buf.text, m.Start) || !IsRuneBoundary(s.buf.text, m.End) {
		return Transaction{}, ErrStaleMatch
	}
	if s.buf.text[m.Start:m.End] != m.Expected {
		return Transaction{}, ErrStaleMatch
	}

	normRepl := NormalizeLineEndings(replacement)
	caret := m.Start + len(normRepl)
	afterSel := Selection{
		Anchor:   caret,
		Head:     caret,
		Upstream: s.sel.Upstream,
	}
	return s.Apply([]ByteEdit{{Start: m.Start, End: m.End, Text: normRepl}}, afterSel, OriginCommand)
}

// ReplaceAll replaces all matches for q in one undoable OriginCommand Transaction,
// returning the resulting Transaction and replacement count.
func (s *Session) ReplaceAll(q SearchQuery, replacement string) (Transaction, int, error) {
	matches, err := s.FindAll(q)
	if err != nil {
		return Transaction{}, 0, err
	}
	if len(matches) == 0 {
		return Transaction{}, 0, nil
	}

	normRepl := NormalizeLineEndings(replacement)
	edits := make([]ByteEdit, len(matches))
	cumDelta := 0
	lastEndAfter := 0
	for i, m := range matches {
		edits[i] = ByteEdit{
			Start: m.Start,
			End:   m.End,
			Text:  normRepl,
		}
		lastEndAfter = m.Start + cumDelta + len(normRepl)
		cumDelta += len(normRepl) - (m.End - m.Start)
	}

	afterSel := Selection{
		Anchor:   lastEndAfter,
		Head:     lastEndAfter,
		Upstream: s.sel.Upstream,
	}
	tx, err := s.Apply(edits, afterSel, OriginCommand)
	if err != nil {
		return Transaction{}, 0, err
	}
	return tx, len(matches), nil
}
