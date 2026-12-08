package syntax

// HighlightSpan represents a ==highlighted== range in an input string
// using byte offsets relative to that string.
type HighlightSpan struct {
	Start        int // Byte offset of opening "=="
	End          int // Byte offset after closing "=="
	ContentStart int // Byte offset after opening "=="
	ContentEnd   int // Byte offset before closing "=="
}

// ScanHighlights finds paired ==...== highlight spans inside text (intended
// for parser.Text runs; callers must skip Code, HTML, and Math inlines).
// Backslash escapes (\==), empty runs (====), and unclosed == markers are
// left as literal text.
func ScanHighlights(text string) []HighlightSpan {
	var spans []HighlightSpan
	n := len(text)
	for i := 0; i < n; {
		if text[i] == '\\' && i+1 < n {
			i += 2
			continue
		}
		if text[i] != '=' || i+1 >= n || text[i+1] != '=' {
			i++
			continue
		}
		// Reject empty "====" (or longer runs immediately starting with 4+ '=').
		if i+3 < n && text[i+2] == '=' && text[i+3] == '=' {
			for i < n && text[i] == '=' {
				i++
			}
			continue
		}
		openStart := i
		contentStart := i + 2
		j := contentStart
		closed := false
		for j < n {
			if text[j] == '\\' && j+1 < n {
				j += 2
				continue
			}
			if text[j] == '=' && j+1 < n && text[j+1] == '=' {
				if j > contentStart {
					spans = append(spans, HighlightSpan{
						Start:        openStart,
						End:          j + 2,
						ContentStart: contentStart,
						ContentEnd:   j,
					})
					i = j + 2
					closed = true
					break
				}
				// Empty content between "==" and "==".
				break
			}
			j++
		}
		if !closed {
			// No closing "==" exists anywhere ahead; no subsequent opener can close either.
			break
		}
	}
	return spans
}

// stripHighlights removes matched ==...== delimiters from text while keeping
// escaped characters and unclosed == intact.
func stripHighlights(text string) string {
	spans := ScanHighlights(text)
	if len(spans) == 0 {
		return text
	}
	var out []byte
	pos := 0
	for _, sp := range spans {
		out = append(out, text[pos:sp.Start]...)
		out = append(out, text[sp.ContentStart:sp.ContentEnd]...)
		pos = sp.End
	}
	out = append(out, text[pos:]...)
	return string(out)
}
