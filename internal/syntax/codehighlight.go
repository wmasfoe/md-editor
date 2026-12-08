package syntax

import mygosyntax "github.com/egoist/mygo/ui/syntax"

// CodeToken represents a byte-range syntax token inside a highlighted code block.
type CodeToken struct {
	Start   int
	End     int
	Kind    string
	RawKind mygosyntax.TokenKind
}

var tokenKindNames = [...]string{
	mygosyntax.TokenText:        "text",
	mygosyntax.TokenKeyword:     "keyword",
	mygosyntax.TokenType:        "type",
	mygosyntax.TokenFunction:    "function",
	mygosyntax.TokenVariable:    "variable",
	mygosyntax.TokenProperty:    "property",
	mygosyntax.TokenConstant:    "constant",
	mygosyntax.TokenNumber:      "number",
	mygosyntax.TokenString:      "string",
	mygosyntax.TokenEscape:      "escape",
	mygosyntax.TokenRegexp:      "regexp",
	mygosyntax.TokenComment:     "comment",
	mygosyntax.TokenOperator:    "operator",
	mygosyntax.TokenPunctuation: "punctuation",
	mygosyntax.TokenTag:         "tag",
	mygosyntax.TokenAttribute:   "attribute",
	mygosyntax.TokenMeta:        "meta",
	mygosyntax.TokenHeading:     "heading",
	mygosyntax.TokenEmphasis:    "emphasis",
	mygosyntax.TokenStrong:      "strong",
	mygosyntax.TokenLink:        "link",
	mygosyntax.TokenCode:        "code",
	mygosyntax.TokenInserted:    "inserted",
	mygosyntax.TokenDeleted:     "deleted",
	mygosyntax.TokenInvalid:     "invalid",
}

// TokenKindName returns the canonical string name of a mygo/ui/syntax.TokenKind.
func TokenKindName(k mygosyntax.TokenKind) string {
	if int(k) < len(tokenKindNames) {
		if name := tokenKindNames[k]; name != "" {
			return name
		}
	}
	return "text"
}

// HighlightCode tokenizes code according to lang using mygo/ui/syntax.
// Unknown languages safely fall back to a single plain-text token without panicking.
func HighlightCode(lang, code string) []CodeToken {
	if code == "" {
		return nil
	}
	l := mygosyntax.LanguageNamed(lang)
	if l == nil || l.Tokenizer == nil {
		return []CodeToken{{
			Start:   0,
			End:     len(code),
			Kind:    "text",
			RawKind: mygosyntax.TokenText,
		}}
	}

	var out []CodeToken
	var lineToks []mygosyntax.Token
	var state uint64

	pos := 0
	for pos < len(code) {
		end := pos
		for end < len(code) && code[end] != '\n' && code[end] != '\r' {
			end++
		}
		next := end
		if next < len(code) {
			if code[next] == '\r' && next+1 < len(code) && code[next+1] == '\n' {
				next += 2
			} else {
				next++
			}
		}

		line := code[pos:end]
		if line != "" {
			lineToks, state = l.Tokenizer.Tokenize(line, state, lineToks[:0])
			prev := 0
			for _, tk := range lineToks {
				tkEnd := tk.End
				if tkEnd <= prev {
					continue
				}
				if tkEnd > len(line) {
					tkEnd = len(line)
				}
				out = appendMergedCodeToken(out, CodeToken{
					Start:   pos + prev,
					End:     pos + tkEnd,
					Kind:    TokenKindName(tk.Kind),
					RawKind: tk.Kind,
				})
				prev = tkEnd
			}
			if prev < len(line) {
				out = appendMergedCodeToken(out, CodeToken{
					Start:   pos + prev,
					End:     end,
					Kind:    "text",
					RawKind: mygosyntax.TokenText,
				})
			}
		} else {
			_, state = l.Tokenizer.Tokenize("", state, lineToks[:0])
		}

		if next > end {
			out = appendMergedCodeToken(out, CodeToken{
				Start:   end,
				End:     next,
				Kind:    "text",
				RawKind: mygosyntax.TokenText,
			})
		}
		pos = next
	}
	return out
}

func appendMergedCodeToken(out []CodeToken, tok CodeToken) []CodeToken {
	if tok.End <= tok.Start {
		return out
	}
	if n := len(out); n > 0 {
		last := &out[n-1]
		if last.End == tok.Start && last.RawKind == tok.RawKind {
			last.End = tok.End
			return out
		}
	}
	return append(out, tok)
}
