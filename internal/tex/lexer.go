package tex

import (
	"fmt"
	"unicode"
	"unicode/utf8"
)

// tokKind enumerates lexer token kinds.
type tokKind uint8

const (
	tkEOF tokKind = iota
	tkCommand
	tkLBrace
	tkRBrace
	tkSup
	tkSub
	tkAmp
	tkNewline
	tkSpace
	tkChar
)

// token is one lexical unit. text holds the command name without the leading
// backslash for tkCommand, and the single rune for tkChar.
type token struct {
	kind tokKind
	text string
	pos  int
}

// String renders the token for diagnostics.
func (t token) String() string {
	switch t.kind {
	case tkEOF:
		return "end of input"
	case tkCommand:
		return "\\" + t.text
	case tkLBrace:
		return "{"
	case tkRBrace:
		return "}"
	case tkSup:
		return "^"
	case tkSub:
		return "_"
	case tkAmp:
		return "&"
	case tkNewline:
		return "\\\\"
	case tkSpace:
		return "space"
	case tkChar:
		return t.text
	}
	return "token"
}

// lex converts src into a token stream plus non-fatal diagnostics.
func lex(src string) ([]token, []string) {
	var toks []token
	var errs []string
	runes := []rune(src)
	i := 0
	for i < len(runes) {
		if len(toks) >= maxTokens {
			errs = append(errs, fmt.Sprintf("math input exceeds %d tokens", maxTokens))
			break
		}
		r := runes[i]
		pos := i
		switch {
		case r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '\f' || r == '\u00a0':
			j := i
			for j < len(runes) && isSpaceRune(runes[j]) {
				j++
			}
			toks = append(toks, token{kind: tkSpace, text: " ", pos: pos})
			i = j
		case r == '%':
			// TeX comment: skip to end of line.
			j := i
			for j < len(runes) && runes[j] != '\n' {
				j++
			}
			i = j
		case r == '\\':
			if i+1 >= len(runes) {
				errs = append(errs, fmt.Sprintf("trailing backslash at offset %d", pos))
				i++
				continue
			}
			next := runes[i+1]
			if next == '\\' {
				toks = append(toks, token{kind: tkNewline, text: "\\\\", pos: pos})
				i += 2
				continue
			}
			if isCommandLetter(next) {
				j := i + 1
				for j < len(runes) && isCommandLetter(runes[j]) {
					j++
				}
				name := string(runes[i+1 : j])
				// TeX skips whitespace after a control word.
				for j < len(runes) && isSpaceRune(runes[j]) {
					j++
				}
				toks = append(toks, token{kind: tkCommand, text: name, pos: pos})
				i = j
				continue
			}
			name := string(next)
			if isSpaceRune(next) {
				// "\ " is TeX's explicit inter-word math space.
				name = " "
			}
			toks = append(toks, token{kind: tkCommand, text: name, pos: pos})
			i += 2
		case r == '{':
			toks = append(toks, token{kind: tkLBrace, text: "{", pos: pos})
			i++
		case r == '}':
			toks = append(toks, token{kind: tkRBrace, text: "}", pos: pos})
			i++
		case r == '^':
			toks = append(toks, token{kind: tkSup, text: "^", pos: pos})
			i++
		case r == '_':
			toks = append(toks, token{kind: tkSub, text: "_", pos: pos})
			i++
		case r == '&':
			toks = append(toks, token{kind: tkAmp, text: "&", pos: pos})
			i++
		case r == '~':
			toks = append(toks, token{kind: tkSpace, text: " ", pos: pos})
			i++
		case r == '$':
			// Stray math shift: ignore so pasted "$...$" still renders.
			i++
		default:
			if r == utf8.RuneError {
				i++
				continue
			}
			if !utf8.ValidRune(r) {
				i++
				continue
			}
			toks = append(toks, token{kind: tkChar, text: string(r), pos: pos})
			i++
		}
	}
	toks = append(toks, token{kind: tkEOF, text: "", pos: len(runes)})
	return toks, errs
}

// isSpaceRune reports TeX horizontal/vertical space characters.
func isSpaceRune(r rune) bool {
	switch r {
	case ' ', '\t', '\n', '\r', '\f', '\v', '\u00a0':
		return true
	}
	return false
}

// isCommandLetter reports characters allowed in a control word.
func isCommandLetter(r rune) bool {
	if r == '@' {
		return true
	}
	return unicode.IsLetter(r) && r < 0x250
}
