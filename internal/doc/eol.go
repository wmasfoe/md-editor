package doc

import (
	"strings"
	"unicode/utf8"
)

// NormalizeLineEndings converts all "\r\n" and isolated "\r" sequences in s to "\n".
func NormalizeLineEndings(s string) string {
	if !strings.ContainsRune(s, '\r') {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	segStart := 0
	for i := 0; i < len(s); {
		if s[i] == '\r' {
			b.WriteString(s[segStart:i])
			b.WriteByte('\n')
			if i+1 < len(s) && s[i+1] == '\n' {
				i += 2
			} else {
				i++
			}
			segStart = i
			continue
		}
		i++
	}
	b.WriteString(s[segStart:])
	return b.String()
}

// IsRuneBoundary reports whether byte offset off lies on a UTF-8 rune boundary in s.
func IsRuneBoundary(s string, off int) bool {
	if off < 0 || off > len(s) {
		return false
	}
	if off == 0 || off == len(s) {
		return true
	}
	return utf8.RuneStart(s[off])
}

// SnapToRuneStart clamps off to [0, len(s)] and snaps backward to the nearest UTF-8 rune boundary.
func SnapToRuneStart(s string, off int) int {
	if off <= 0 {
		return 0
	}
	if off >= len(s) {
		return len(s)
	}
	for off > 0 && !utf8.RuneStart(s[off]) {
		off--
	}
	return off
}

// scanDiskBytes parses raw file bytes into normalized '\n'-delimited text,
// per-line start offsets, per-line LineEndings, and the defaultEOL.
// UTF-8 BOM and all non-EOL bytes are preserved verbatim.
func scanDiskBytes(raw []byte) (normText string, lineStarts []int, lineEOLs []LineEnding, defaultEOL LineEnding) {
	if len(raw) == 0 {
		return "", []int{0}, []LineEnding{EOLNone}, EOLLF
	}

	var b strings.Builder
	b.Grow(len(raw))
	lineStarts = []int{0}
	defaultEOL = EOLNone

	segStart := 0
	for i := 0; i < len(raw); {
		switch raw[i] {
		case '\r':
			b.Write(raw[segStart:i])
			b.WriteByte('\n')
			eol := EOLCR
			if i+1 < len(raw) && raw[i+1] == '\n' {
				eol = EOLCRLF
				i += 2
			} else {
				i++
			}
			if defaultEOL == EOLNone {
				defaultEOL = eol
			}
			lineEOLs = append(lineEOLs, eol)
			lineStarts = append(lineStarts, b.Len())
			segStart = i
		case '\n':
			b.Write(raw[segStart:i])
			b.WriteByte('\n')
			if defaultEOL == EOLNone {
				defaultEOL = EOLLF
			}
			lineEOLs = append(lineEOLs, EOLLF)
			lineStarts = append(lineStarts, b.Len())
			i++
			segStart = i
		default:
			i++
		}
	}
	b.Write(raw[segStart:])
	lineEOLs = append(lineEOLs, EOLNone)
	if defaultEOL == EOLNone {
		defaultEOL = EOLLF
	}
	return b.String(), lineStarts, lineEOLs, defaultEOL
}

// computeLineStarts scans normalized text (only '\n' line endings) and returns line start offsets.
func computeLineStarts(text string) []int {
	starts := []int{0}
	for i := 0; i < len(text); i++ {
		if text[i] == '\n' {
			starts = append(starts, i+1)
		}
	}
	return starts
}

// serializeLines reconstructs raw disk bytes from normalized text and per-line LineEndings.
func serializeLines(text string, lineStarts []int, lineEOLs []LineEnding) []byte {
	if len(text) == 0 && len(lineEOLs) <= 1 {
		return []byte{}
	}
	out := make([]byte, 0, len(text)+len(lineEOLs))
	nLines := len(lineStarts)
	for i := 0; i < nLines; i++ {
		start := lineStarts[i]
		var end int
		if i+1 < nLines {
			end = lineStarts[i+1] - 1 // exclude '\n'
		} else {
			end = len(text)
		}
		out = append(out, text[start:end]...)
		if i < len(lineEOLs) {
			switch lineEOLs[i] {
			case EOLLF:
				out = append(out, '\n')
			case EOLCRLF:
				out = append(out, '\r', '\n')
			case EOLCR:
				out = append(out, '\r')
			}
		}
	}
	return out
}
