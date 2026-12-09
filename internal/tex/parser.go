package tex

import (
	"fmt"
	"strings"
)

// AST node types. Every node is immutable once built; the layout pass never
// mutates the tree, so a parsed document can be laid out repeatedly at
// different sizes.

// node is one parsed math construct. The concrete types are declared below and
// consumed by the layout pass through a type switch.
type node interface{}

// nList is a horizontal sequence of sibling nodes (a group or a cell).
type nList struct{ items []node }

// nSym is one measured glyph run that behaves as a single TeX atom.
type nSym struct {
	text  string
	style StyleKind
	class symClass
	big   bool
}

// nText is literal text from \text{...} and friends; spaces are preserved.
type nText struct {
	text  string
	style StyleKind
}

// nSpace is explicit math spacing such as \, or \quad, measured in mu.
type nSpace struct{ mu float32 }

// nFrac is \frac and friends. binom renders without a bar and with parentheses.
type nFrac struct {
	num, den node
	bar      bool
	binom    bool
	kind     fracKind
}

// fracKind selects the style used for the numerator and denominator.
type fracKind uint8

const (
	fracNormal fracKind = iota
	fracDisplay
	fracText
	fracContinued
)

// nSqrt is \sqrt{x} or \sqrt[n]{x}.
type nSqrt struct {
	index node
	body  node
}

// limitsMode is the script placement hint attached to an atom.
type limitsMode uint8

const (
	limitsDefault limitsMode = iota
	limitsAlways
	limitsNever
)

// nScript is a base with optional super/subscripts.
type nScript struct {
	base     node
	sup, sub node
	limits   limitsMode
}

// nDelim is a \left...\right pair with stretchy delimiters.
type nDelim struct {
	left, right delimID
	body        node
}

// nEnv is a matrix-like environment. Each row holds one node per cell, and each
// cell node is an *nList.
type nEnv struct {
	name string
	rows [][]node
}

// accentKind enumerates the combining decorations above or below a nucleus.
type accentKind uint8

const (
	accentHat accentKind = iota
	accentBar
	accentOverline
	accentUnderline
	accentVec
	accentTilde
	accentDot
	accentDDot
	accentCheck
	accentAcute
	accentGrave
	accentBreve
)

// nAccent is a combining accent applied to body.
type nAccent struct {
	kind accentKind
	body node
	wide bool
}

// nOverUnder is \overset, \underset or \stackrel.
type nOverUnder struct {
	over, under node
	body        node
}

// nManualDelim is a size-forced delimiter such as \big( or \Bigg\rfloor.
type nManualDelim struct {
	d      delimID
	height float32 // total height in em
}

// nStyleSwitch changes the math style for the remainder of its enclosing list.
type nStyleSwitch struct{ style mathStyle }

// stopFlags tells parseSeq which tokens terminate the current sequence.
type stopFlags uint8

const (
	stopGroup stopFlags = 1 << iota
	stopAlign
	stopRight
)

// parser is a recursive-descent TeX math parser with bounded depth and size.
type parser struct {
	toks     []token
	i        int
	errs     []string
	depth    int
	nodes    int
	overflow bool
}

// maxErrs caps collected diagnostics so hostile input cannot allocate forever.
const maxErrs = 8

// newParser wraps a token stream.
func newParser(toks []token) *parser { return &parser{toks: toks} }

// peek returns the current token.
func (p *parser) peek() token {
	if p.i >= len(p.toks) {
		return token{kind: tkEOF}
	}
	return p.toks[p.i]
}

// peekAt returns the token n positions ahead.
func (p *parser) peekAt(n int) token {
	if p.i+n >= len(p.toks) {
		return token{kind: tkEOF}
	}
	return p.toks[p.i+n]
}

// advance consumes one token.
func (p *parser) advance() {
	if p.i < len(p.toks) {
		p.i++
	}
}

// errf records a diagnostic, capped at maxErrs entries.
func (p *parser) errf(format string, args ...any) {
	if len(p.errs) >= maxErrs {
		if len(p.errs) == maxErrs {
			p.errs = append(p.errs, "further math diagnostics suppressed")
		}
		return
	}
	p.errs = append(p.errs, fmt.Sprintf(format, args...))
}

// bail trips the node budget and jumps to the end of the stream.
func (p *parser) bail() {
	if !p.overflow {
		p.overflow = true
		p.errf("math input exceeds %d nodes", maxNodes)
	}
	p.i = len(p.toks) - 1
	if p.i < 0 {
		p.i = 0
	}
}

// parseDocument parses the whole input, folding top-level \\ breaks into a
// gather environment.
func (p *parser) parseDocument() node {
	var rows [][]node
loop:
	for {
		seq := p.parseSeq(stopAlign)
		rows = append(rows, seq.items)
		t := p.peek()
		switch t.kind {
		case tkEOF:
			break loop
		case tkNewline:
			p.advance()
		case tkAmp:
			p.errf("misplaced '&' outside an environment")
			p.advance()
		case tkRBrace:
			p.errf("unbalanced '}'")
			p.advance()
		case tkCommand:
			switch t.text {
			case "right":
				p.errf("\\right without matching \\left")
				p.advance()
				p.consumeDelim()
			case "end":
				p.errf("\\end without matching \\begin")
				p.advance()
				p.parseRawGroup("\\end")
			default:
				p.advance()
			}
		default:
			p.advance()
		}
	}
	for len(rows) > 1 && len(rows[len(rows)-1]) == 0 {
		rows = rows[:len(rows)-1]
	}
	if len(rows) == 1 {
		return &nList{items: rows[0]}
	}
	cells := make([][]node, 0, len(rows))
	for _, r := range rows {
		cells = append(cells, []node{&nList{items: r}})
	}
	return &nEnv{name: "gathered", rows: cells}
}

// parseSeq parses sibling atoms until a terminator for the given stop flags.
func (p *parser) parseSeq(stop stopFlags) *nList {
	list := &nList{}
	if p.overflow {
		p.bail()
		return list
	}
	if p.depth >= maxNestingDepth {
		p.errf("math nesting exceeds %d levels", maxNestingDepth)
		return list
	}
	p.depth++
	defer func() { p.depth-- }()
	for {
		t := p.peek()
		switch t.kind {
		case tkEOF:
			if stop&stopGroup != 0 {
				p.errf("missing '}'")
			}
			return list
		case tkSpace:
			p.advance()
			continue
		case tkRBrace:
			if stop&stopGroup != 0 {
				p.advance()
				return list
			}
			p.errf("unbalanced '}'")
			p.advance()
			continue
		case tkAmp:
			if stop&stopAlign != 0 {
				return list
			}
			p.errf("misplaced '&'")
			p.advance()
			continue
		case tkNewline:
			if stop&stopAlign != 0 {
				return list
			}
			p.errf("misplaced '\\\\'")
			p.advance()
			continue
		case tkCommand:
			switch t.text {
			case "right":
				if stop&stopRight != 0 {
					return list
				}
				p.errf("\\right without matching \\left")
				p.advance()
				p.consumeDelim()
				continue
			case "end":
				return list
			}
		}
		if t.kind == tkSup || t.kind == tkSub {
			// A script with no nucleus still renders, attached to an empty base.
			p.errf("script without a base")
			list.items = append(list.items, p.parseScripts(&nList{}))
			continue
		}
		atom := p.parseAtom()
		if atom == nil {
			p.advance()
			continue
		}
		list.items = append(list.items, p.parseScripts(atom))
	}
}

// parseAtom parses one nucleus.
func (p *parser) parseAtom() node {
	if p.overflow {
		return nil
	}
	p.nodes++
	if p.nodes > maxNodes {
		p.bail()
		return nil
	}
	t := p.peek()
	switch t.kind {
	case tkLBrace:
		p.advance()
		return p.parseSeq(stopGroup)
	case tkChar:
		p.advance()
		return p.parseCharAtom(t)
	case tkCommand:
		return p.parseCommandAtom()
	}
	return nil
}

// isDigitRune reports ASCII decimal digits.
func isDigitRune(r rune) bool { return r >= '0' && r <= '9' }

// parseCharAtom turns one character token into an atom, absorbing decimal
// numerals into a single roman run.
func (p *parser) parseCharAtom(t token) node {
	runes := []rune(t.text)
	if len(runes) != 1 {
		return &nSym{text: t.text, style: StyleRoman, class: classOrd}
	}
	r := runes[0]
	if isDigitRune(r) {
		var b strings.Builder
		b.WriteRune(r)
		for {
			nt := p.peek()
			if nt.kind != tkChar {
				break
			}
			nr := []rune(nt.text)
			if len(nr) != 1 {
				break
			}
			if isDigitRune(nr[0]) {
				b.WriteRune(nr[0])
				p.advance()
				continue
			}
			if nr[0] == '.' {
				after := p.peekAt(1)
				ar := []rune(after.text)
				if after.kind == tkChar && len(ar) == 1 && isDigitRune(ar[0]) {
					b.WriteRune('.')
					p.advance()
					continue
				}
			}
			break
		}
		return &nSym{text: b.String(), style: StyleRoman, class: classOrd}
	}
	return &nSym{text: glyphForChar(r), style: autoStyleForRune(r), class: charClassForRune(r)}
}

// parseScripts attaches any ^/_ scripts (and explicit \limits switches) to base.
func (p *parser) parseScripts(base node) node {
	if p.overflow {
		return base
	}
	limits := limitsDefault
	var sup, sub node
	changed := false
	for {
		t := p.peek()
		if t.kind == tkCommand && (t.text == "limits" || t.text == "nolimits") {
			if t.text == "limits" {
				limits = limitsAlways
			} else {
				limits = limitsNever
			}
			changed = true
			p.advance()
			continue
		}
		if t.kind == tkSup {
			p.advance()
			arg := p.parseArg("superscript")
			if sup != nil {
				p.errf("double superscript")
				continue
			}
			sup = arg
			changed = true
			continue
		}
		if t.kind == tkSub {
			p.advance()
			arg := p.parseArg("subscript")
			if sub != nil {
				p.errf("double subscript")
				continue
			}
			sub = arg
			changed = true
			continue
		}
		break
	}
	if !changed {
		return base
	}
	return &nScript{base: base, sup: sup, sub: sub, limits: limits}
}

// parseArg parses one mandatory argument: a braced group or a single atom.
func (p *parser) parseArg(what string) node {
	if p.overflow {
		return &nList{}
	}
	if p.peek().kind == tkLBrace {
		p.advance()
		return p.parseSeq(stopGroup)
	}
	// Exactly one atom: scripts that follow belong to the enclosing nucleus,
	// so x^2_i attaches both scripts to x rather than nesting them.
	atom := p.parseAtom()
	if atom == nil {
		p.errf("missing %s argument", what)
		return &nList{}
	}
	return atom
}

// parseCommandAtom dispatches a backslash command to its construct.
func (p *parser) parseCommandAtom() node {
	t := p.peek()
	name := t.text
	p.advance()

	switch name {
	case "frac", "dfrac", "tfrac", "cfrac":
		kind := fracNormal
		switch name {
		case "dfrac":
			kind = fracDisplay
		case "tfrac":
			kind = fracText
		case "cfrac":
			kind = fracContinued
		}
		num := p.parseArg(name)
		den := p.parseArg(name)
		return &nFrac{num: num, den: den, bar: true, kind: kind}
	case "binom", "dbinom", "tbinom":
		kind := fracNormal
		if name == "dbinom" {
			kind = fracDisplay
		} else if name == "tbinom" {
			kind = fracText
		}
		num := p.parseArg(name)
		den := p.parseArg(name)
		return &nFrac{num: num, den: den, bar: false, binom: true, kind: kind}
	case "sqrt":
		var index node
		if p.peek().kind == tkChar && p.peek().text == "[" {
			p.advance()
			index = p.parseUntilBracket()
		}
		return &nSqrt{index: index, body: p.parseArg("radical")}
	case "left":
		left, okLeft := p.parseDelimArg()
		if !okLeft {
			p.errf("\\left expects a delimiter")
		}
		body := p.parseSeq(stopRight)
		right := dNone
		if p.peek().kind == tkCommand && p.peek().text == "right" {
			p.advance()
			var okRight bool
			right, okRight = p.parseDelimArg()
			if !okRight {
				p.errf("\\right expects a delimiter")
			}
		} else {
			p.errf("missing \\right for \\left")
		}
		return &nDelim{left: left, right: right, body: body}
	case "begin":
		return p.parseEnv()
	case "end":
		p.errf("\\end without matching \\begin")
		p.parseRawGroup("\\end")
		return nil
	case "text", "textrm", "textnormal", "mbox", "textsf", "texttt", "textbf", "textit":
		style := StyleRoman
		if name == "texttt" {
			style = StyleMono
		} else if name == "textbf" {
			style = StyleBold
		} else if name == "textit" {
			style = StyleMathItalic
		}
		return &nText{text: p.parseRawText(name), style: style}
	case "mathrm", "mathbf", "boldsymbol", "bm", "mathit", "mathsf", "mathtt",
		"mathbb", "mathcal", "mathscr", "operatorname", "operatornamewithlimits":
		body := p.parseArg(name)
		if name == "operatorname" || name == "operatornamewithlimits" {
			if l, ok := body.(*nList); ok {
				text := flattenText(l)
				class := classOrd
				if name == "operatornamewithlimits" {
					class = classOp
				}
				return &nSym{text: text, style: StyleRoman, class: class}
			}
		}
		return &nFont{font: fontForCommand(name), body: body}
	case "hat", "widehat", "bar", "overline", "underline", "vec", "overrightarrow",
		"overleftarrow", "tilde", "widetilde", "dot", "ddot", "check", "acute",
		"grave", "breve":
		return &nAccent{kind: accentForCommand(name), body: p.parseArg(name), wide: isWideAccent(name)}
	case "overset", "underset", "stackrel":
		first := p.parseArg(name)
		second := p.parseArg(name)
		switch name {
		case "overset":
			return &nOverUnder{over: first, body: second}
		case "underset":
			return &nOverUnder{under: first, body: second}
		default:
			return &nOverUnder{over: first, body: second}
		}
	case "big", "bigl", "bigr", "bigm", "Big", "Bigl", "Bigr", "Bigm",
		"bigg", "biggl", "biggr", "biggm", "Bigg", "Biggl", "Biggr", "Biggm":
		d, ok := p.parseDelimArg()
		if !ok {
			p.errf("\\%s expects a delimiter", name)
		}
		return &nManualDelim{d: d, height: manualDelimHeight(name)}
	case "middle":
		d, _ := p.parseDelimArg()
		if g, ok := delimiterRunes[d]; ok {
			return &nSym{text: g, style: StyleSymbol, class: classOrd}
		}
		return &nList{}
	case "displaystyle":
		return &nStyleSwitch{style: mDisplay}
	case "textstyle":
		return &nStyleSwitch{style: mText}
	case "scriptstyle":
		return &nStyleSwitch{style: mScript}
	case "scriptscriptstyle":
		return &nStyleSwitch{style: mScriptScript}
	case "limits", "nolimits", "mathstrut", "relax", "allowbreak", "not":
		return &nList{}
	case ",", "thinspace", "narrowspace":
		return &nSpace{mu: 3}
	case ":", ">", "medspace":
		return &nSpace{mu: 4}
	case ";", "thickspace":
		return &nSpace{mu: 5}
	case "!", "negthinspace":
		return &nSpace{mu: -3}
	case " ", "space", "nobreakspace":
		return &nSpace{mu: 6}
	case "quad":
		return &nSpace{mu: 18}
	case "qquad":
		return &nSpace{mu: 36}
	case "enspace":
		return &nSpace{mu: 9}
	case "{":
		return &nSym{text: "{", style: StyleRoman, class: classOpen}
	case "}":
		return &nSym{text: "}", style: StyleRoman, class: classClose}
	case "%":
		return &nSym{text: "%", style: StyleRoman, class: classOrd}
	case "_":
		return &nSym{text: "_", style: StyleRoman, class: classOrd}
	case "#":
		return &nSym{text: "#", style: StyleRoman, class: classOrd}
	case "$":
		return &nSym{text: "$", style: StyleRoman, class: classOrd}
	case "|":
		return &nSym{text: "‖", style: StyleSymbol, class: classOrd}
	}

	if sym, ok := lookupSymbol(name); ok {
		return &nSym{text: sym.text, style: sym.style, class: sym.class, big: sym.big}
	}
	p.errf("unknown command \\%s", name)
	return &nSym{text: "\\" + name, style: StyleRoman, class: classOrd}
}

// manualDelimHeight returns the \big family height in em.
func manualDelimHeight(name string) float32 {
	switch {
	case name == "big" || name == "bigl" || name == "bigr" || name == "bigm":
		return 1.2
	case name == "Big" || name == "Bigl" || name == "Bigr" || name == "Bigm":
		return 1.8
	case name == "bigg" || name == "biggl" || name == "biggr" || name == "biggm":
		return 2.4
	default:
		return 3
	}
}

// nFont is a font-family override such as \mathbf{...}.
type nFont struct {
	font fontMode
	body node
}

// fontForCommand maps a font command to its override.
func fontForCommand(name string) fontMode {
	switch name {
	case "mathrm":
		return fontRoman
	case "mathbf", "boldsymbol", "bm":
		return fontBold
	case "mathit":
		return fontItalic
	case "mathsf":
		return fontSans
	case "mathtt":
		return fontMono
	case "mathbb":
		return fontBlackboard
	case "mathcal", "mathscr":
		return fontCalligraphic
	}
	return fontAuto
}

// accentForCommand maps an accent command to its decoration kind.
func accentForCommand(name string) accentKind {
	switch name {
	case "hat", "widehat":
		return accentHat
	case "bar":
		return accentBar
	case "overline":
		return accentOverline
	case "underline":
		return accentUnderline
	case "vec", "overrightarrow", "overleftarrow":
		return accentVec
	case "tilde", "widetilde":
		return accentTilde
	case "dot":
		return accentDot
	case "ddot":
		return accentDDot
	case "check":
		return accentCheck
	case "acute":
		return accentAcute
	case "grave":
		return accentGrave
	case "breve":
		return accentBreve
	}
	return accentHat
}

// isWideAccent reports the stretchy variants of hat and tilde.
func isWideAccent(name string) bool { return name == "widehat" || name == "widetilde" }

// flattenText renders a parsed group as plain text for \operatorname and text
// collections.
func flattenText(n node) string {
	var b strings.Builder
	var walk func(node)
	walk = func(n node) {
		switch v := n.(type) {
		case *nList:
			for _, it := range v.items {
				walk(it)
			}
		case *nSym:
			b.WriteString(v.text)
		case *nText:
			b.WriteString(v.text)
		case *nSpace:
			if v.mu > 0 {
				b.WriteByte(' ')
			}
		case *nFont:
			walk(v.body)
		}
	}
	walk(n)
	return b.String()
}

// parseUntilBracket parses a \sqrt[...] index up to the closing bracket.
func (p *parser) parseUntilBracket() node {
	list := &nList{}
	for {
		t := p.peek()
		if t.kind == tkEOF {
			p.errf("missing ']' for \\sqrt index")
			return list
		}
		if t.kind == tkChar && t.text == "]" {
			p.advance()
			return list
		}
		if t.kind == tkSpace {
			p.advance()
			continue
		}
		if t.kind == tkSup || t.kind == tkSub {
			// A script with no nucleus still renders, attached to an empty base.
			p.errf("script without a base")
			list.items = append(list.items, p.parseScripts(&nList{}))
			continue
		}
		atom := p.parseAtom()
		if atom == nil {
			p.advance()
			continue
		}
		list.items = append(list.items, p.parseScripts(atom))
	}
}

// parseRawText collects the literal text of a \text{...} argument, preserving
// spaces and nested braces.
func (p *parser) parseRawText(what string) string {
	if p.peek().kind != tkLBrace {
		if p.peek().kind == tkEOF {
			p.errf("\\%s expects {...}", what)
			return ""
		}
		t := p.peek()
		p.advance()
		if t.kind == tkCommand {
			return "\\" + t.text
		}
		return t.text
	}
	p.advance()
	depth := 1
	var b strings.Builder
	for {
		t := p.peek()
		if t.kind == tkEOF {
			p.errf("missing '}' for \\%s", what)
			return b.String()
		}
		p.advance()
		switch t.kind {
		case tkLBrace:
			depth++
			b.WriteByte('{')
		case tkRBrace:
			depth--
			if depth == 0 {
				return b.String()
			}
			b.WriteByte('}')
		case tkCommand:
			runes := []rune(t.text)
			if t.text == "\\" {
				b.WriteString("\\\\")
			} else if len(runes) == 1 && !isCommandLetter(runes[0]) {
				if t.text != " " {
					b.WriteString(t.text)
				}
			} else {
				b.WriteByte('\\')
				b.WriteString(t.text)
			}
		case tkSpace:
			b.WriteByte(' ')
		case tkSup:
			b.WriteByte('^')
		case tkSub:
			b.WriteByte('_')
		case tkAmp:
			b.WriteByte('&')
		case tkNewline:
			b.WriteString("\\\\")
		case tkChar:
			b.WriteString(t.text)
		}
	}
}

// parseRawGroup reads a braced argument and returns its raw text, tolerating a
// missing opening brace.
func (p *parser) parseRawGroup(what string) string {
	if p.peek().kind != tkLBrace {
		p.errf("%s expects {...}", what)
		return ""
	}
	p.advance()
	depth := 1
	var b strings.Builder
	for {
		t := p.peek()
		if t.kind == tkEOF {
			p.errf("missing '}' for %s", what)
			return strings.TrimSpace(b.String())
		}
		p.advance()
		switch t.kind {
		case tkLBrace:
			depth++
			b.WriteByte('{')
		case tkRBrace:
			depth--
			if depth == 0 {
				return strings.TrimSpace(b.String())
			}
			b.WriteByte('}')
		case tkCommand:
			b.WriteByte('\\')
			b.WriteString(t.text)
		case tkSpace:
			b.WriteByte(' ')
		case tkChar:
			b.WriteString(t.text)
		}
	}
}

// trimTrailingEmptyRow drops the phantom row a dangling \\\\ leaves behind.
func trimTrailingEmptyRow(rows [][]node) [][]node {
	if len(rows) < 2 {
		return rows
	}
	last := rows[len(rows)-1]
	if len(last) != 1 {
		return rows
	}
	if l, ok := last[0].(*nList); ok && len(l.items) == 0 {
		return rows[:len(rows)-1]
	}
	return rows
}

// parseDelimArg reads one delimiter token.
func (p *parser) parseDelimArg() (delimID, bool) {
	t := p.peek()
	d, ok := delimFromToken(t)
	if ok {
		p.advance()
	}
	return d, ok
}

// consumeDelim skips a delimiter after an unmatched \right.
func (p *parser) consumeDelim() {
	t := p.peek()
	if _, ok := delimFromToken(t); ok {
		p.advance()
	}
}

// parseEnv parses \begin{name} ... \end{name} into cells and rows.
func (p *parser) parseEnv() node {
	name := p.parseRawGroup("\\begin")
	if name == "" {
		name = "matrix"
	}
	if _, known := envSpecFor(name); !known {
		p.errf("unknown environment %s", name)
	}
	if name == "array" || name == "subarray" || name == "alignedat" || name == "alignat" {
		// Column specifications are accepted and ignored: every column is
		// aligned by the environment's own rule.
		if p.peek().kind == tkLBrace {
			p.parseRawGroup("\\begin{" + name + "}")
		}
	}
	var rows [][]node
	var row []node
	appendRow := func() {
		if len(row) == 0 {
			row = []node{&nList{}}
		}
		rows = append(rows, row)
		row = nil
	}
	for {
		cell := p.parseSeq(stopAlign)
		row = append(row, cell)
		t := p.peek()
		switch t.kind {
		case tkAmp:
			p.advance()
			continue
		case tkNewline:
			p.advance()
			appendRow()
			continue
		case tkEOF:
			p.errf("missing \\end{%s}", name)
			appendRow()
			return &nEnv{name: name, rows: trimTrailingEmptyRow(rows)}
		case tkCommand:
			if t.text == "end" {
				p.advance()
				endName := p.parseRawGroup("\\end")
				if endName != name {
					p.errf("\\begin{%s} closed by \\end{%s}", name, endName)
				}
				appendRow()
				return &nEnv{name: name, rows: trimTrailingEmptyRow(rows)}
			}
			p.errf("unexpected \\%s inside \\begin{%s}", t.text, name)
			p.advance()
			continue
		default:
			p.errf("unexpected %s inside \\begin{%s}", t.String(), name)
			p.advance()
			continue
		}
	}
}
