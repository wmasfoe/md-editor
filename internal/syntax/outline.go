package syntax

import (
	"fmt"
	"net/url"
	"strings"
	"unicode"

	"github.com/egoist/mygo/ui/markdown/parser"
)

// HeadingItem describes a parsed heading in document order without re-parsing.
type HeadingItem struct {
	BlockIdx int
	Level    uint8
	Text     string
	Slug     string
	SrcStart int
	SrcEnd   int
}

// Outline extracts all headings directly from the already-parsed Document
// without triggering a re-parse. Duplicate heading slugs receive -1, -2, ... suffixes.
func (d *Document) Outline() []HeadingItem {
	raw := d.Raw()
	n := raw.Len()
	var items []HeadingItem
	used := make(map[string]bool)
	dupCounts := make(map[string]int)

	for i := 1; i < n; i++ {
		b := raw.Block(i)
		if b.Kind != parser.Heading {
			continue
		}
		text := headingPlainText(raw, raw.Inlines(i))
		base := SlugifyHeading(text)
		slug := base
		if used[slug] {
			count := dupCounts[base]
			for {
				count++
				candidate := fmt.Sprintf("%s-%d", base, count)
				if !used[candidate] {
					slug = candidate
					dupCounts[base] = count
					break
				}
			}
		}
		used[slug] = true
		items = append(items, HeadingItem{
			BlockIdx: i,
			Level:    uint8(b.Level),
			Text:     text,
			Slug:     slug,
			SrcStart: b.Start,
			SrcEnd:   b.End,
		})
	}
	return items
}

// headingPlainText extracts readable plain text from heading inlines, stripping
// inline formatting markers (and ==highlight== delimiters / raw HTML tags) while
// preserving decoded escapes/entities and CJK text.
func headingPlainText(raw *parser.Document, inls []parser.Inline) string {
	src := raw.Source()
	var b strings.Builder
	for k := range inls {
		n := &inls[k]
		switch n.Kind {
		case parser.Text:
			// If source had ==...== (and not escaped \==), strip == delimiters.
			if n.Start >= 0 && n.End <= len(src) && src[n.Start:n.End] == n.Text {
				b.WriteString(stripHighlights(n.Text))
			} else if n.Start >= 0 && n.End <= len(src) && strings.Contains(src[n.Start:n.End], "==") {
				// Strip == spans only where unescaped in source; keep decoded text otherwise.
				b.WriteString(stripHighlightsFromEscapedText(src[n.Start:n.End], n.Text))
			} else {
				b.WriteString(n.Text)
			}
		case parser.Code, parser.Math, parser.Mention, parser.Reference:
			b.WriteString(n.Text)
		case parser.SoftBreak, parser.LineBreak:
			b.WriteByte(' ')
		case parser.FootnoteRef:
			b.WriteString("[^" + n.Text + "]")
		case parser.HTML:
			// Strip inline HTML tags from readable heading text.
		}
	}
	return b.String()
}

func stripHighlightsFromEscapedText(rawSlice, decoded string) string {
	// If rawSlice contains only unescaped ==...== and entities/escapes, check spans on rawSlice.
	spans := ScanHighlights(rawSlice)
	if len(spans) == 0 {
		return decoded
	}
	// If decoded == rawSlice after stripping highlights, fast path already handled above;
	// otherwise rebuild by unescaping rawSlice pieces outside == markers.
	var b strings.Builder
	pos := 0
	for _, sp := range spans {
		b.WriteString(unescapeSegment(rawSlice[pos:sp.Start]))
		b.WriteString(unescapeSegment(rawSlice[sp.ContentStart:sp.ContentEnd]))
		pos = sp.End
	}
	b.WriteString(unescapeSegment(rawSlice[pos:]))
	return b.String()
}

func unescapeSegment(s string) string {
	if strings.IndexByte(s, '\\') < 0 && strings.IndexByte(s, '&') < 0 {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '\\' && i+1 < len(s) && isASCIIPunct(s[i+1]) {
			b.WriteByte(s[i+1])
			i++
			continue
		}
		if c == '&' {
			if n, txt := parser.Entity(s[i:]); n > 0 {
				b.WriteString(txt)
				i += n - 1
				continue
			}
		}
		b.WriteByte(c)
	}
	return b.String()
}

func isASCIIPunct(c byte) bool {
	return c >= '!' && c <= '/' || c >= ':' && c <= '@' || c >= '[' && c <= '`' || c >= '{' && c <= '~'
}

// SlugifyHeading converts heading text into a GitHub/CJK-compatible anchor slug:
// ASCII letters are lowercased, Unicode letters/digits (including CJK), '-' and '_'
// are kept, spaces become '-', and punctuation/symbols are stripped.
func SlugifyHeading(text string) string {
	var b strings.Builder
	b.Grow(len(text))
	for _, r := range text {
		switch {
		case r == '-' || r == '_':
			b.WriteRune(r)
		case r == ' ' || r == '\t' || unicode.IsSpace(r):
			b.WriteByte('-')
		case unicode.IsLetter(r) || unicode.IsNumber(r):
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return b.String()
}

// ResolveFragment resolves a URL #fragment (with or without leading '#') to a
// heading in d.Outline(). It supports percent-decoding (%E4%B8%AD%E6%96%87),
// full-width punctuation normalization, and duplicate -1/-2 suffixes.
func (d *Document) ResolveFragment(rawFragment string) (HeadingItem, bool) {
	frag := strings.TrimPrefix(rawFragment, "#")
	if frag == "" {
		return HeadingItem{}, false
	}
	decoded, err := url.PathUnescape(frag)
	if err != nil {
		decoded = frag
	}
	outline := d.Outline()
	if len(outline) == 0 {
		return HeadingItem{}, false
	}

	lower := strings.ToLower(decoded)
	for _, item := range outline {
		if item.Slug == lower {
			return item, true
		}
	}

	slug := SlugifyHeading(decoded)
	if slug != "" {
		for _, item := range outline {
			if item.Slug == slug {
				return item, true
			}
		}
	}
	return HeadingItem{}, false
}
