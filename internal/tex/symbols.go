package tex

import "strings"

// symClass is the TeX atom class that drives inter-atom spacing.
type symClass uint8

const (
	classOrd symClass = iota
	classOp
	classBin
	classRel
	classOpen
	classClose
	classPunct
	classInner
	// classNone marks the "no previous atom" state used by layoutList.
	classNone symClass = 255
)

// spaceKind is one entry of the TeX inter-atom spacing table.
type spaceKind int8

const (
	spaceNone spaceKind = iota
	spaceThin
	spaceMedium
	spaceThick
	spaceForbidden
)

// spacingTable is the TeXbook inter-atom spacing table (page 170), indexed as
// spacingTable[left][right].
var spacingTable = [8][8]spaceKind{
	/* Ord   */ {spaceNone, spaceThin, spaceMedium, spaceThick, spaceNone, spaceNone, spaceNone, spaceThin},
	/* Op    */ {spaceThin, spaceThin, spaceForbidden, spaceThick, spaceNone, spaceNone, spaceNone, spaceThin},
	/* Bin   */ {spaceMedium, spaceMedium, spaceForbidden, spaceForbidden, spaceMedium, spaceForbidden, spaceForbidden, spaceMedium},
	/* Rel   */ {spaceThick, spaceThick, spaceForbidden, spaceNone, spaceThick, spaceNone, spaceNone, spaceThick},
	/* Open  */ {spaceNone, spaceNone, spaceForbidden, spaceNone, spaceNone, spaceNone, spaceNone, spaceNone},
	/* Close */ {spaceNone, spaceThin, spaceMedium, spaceThick, spaceNone, spaceNone, spaceNone, spaceThin},
	/* Punct */ {spaceThin, spaceThin, spaceForbidden, spaceThin, spaceThin, spaceThin, spaceThin, spaceThin},
	/* Inner */ {spaceThin, spaceThin, spaceMedium, spaceThick, spaceThin, spaceNone, spaceThin, spaceThin},
}

// spacingMu returns the em-relative space between two atom classes. Script
// styles keep only thin spaces, matching TeX's \nonscript behaviour.
func spacingMu(left, right symClass, st mathStyle) float32 {
	if left == classNone {
		return 0
	}
	if left > classInner || right > classInner {
		return 0
	}
	switch spacingTable[left][right] {
	case spaceThin:
		return 3 * muUnit
	case spaceMedium:
		if st >= mScript {
			return 0
		}
		return 4 * muUnit
	case spaceThick:
		if st >= mScript {
			return 0
		}
		return 5 * muUnit
	default:
		return 0
	}
}

// symEntry describes one symbol-table entry.
type symEntry struct {
	text  string
	class symClass
	style StyleKind
	// big marks large operators (\sum, \int, \bigcup ...) that grow in display
	// style and stack their limits above/below.
	big bool
}

// limitsArg describes whether a function name takes limits.
type limitsArg uint8

const (
	limitsNo limitsArg = iota
	limitsYes
)

var greekLower = map[string]string{
	"alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ",
	"epsilon": "ϵ", "varepsilon": "ε", "zeta": "ζ", "eta": "η",
	"theta": "θ", "vartheta": "ϑ", "iota": "ι", "kappa": "κ",
	"varkappa": "ϰ", "lambda": "λ", "mu": "μ", "nu": "ν",
	"xi": "ξ", "omicron": "ο", "pi": "π", "varpi": "ϖ",
	"rho": "ρ", "varrho": "ϱ", "sigma": "σ", "varsigma": "ς",
	"tau": "τ", "upsilon": "υ", "phi": "ϕ", "varphi": "φ",
	"chi": "χ", "psi": "ψ", "omega": "ω", "digamma": "ϝ",
}

var greekUpper = map[string]string{
	"Gamma": "Γ", "Delta": "Δ", "Theta": "Θ", "Lambda": "Λ",
	"Xi": "Ξ", "Pi": "Π", "Sigma": "Σ", "Upsilon": "Υ",
	"Phi": "Φ", "Psi": "Ψ", "Omega": "Ω",
}

// binaryOps holds \command -> glyph for TeX bin atoms.
var binaryOps = map[string]string{
	"pm": "±", "mp": "∓", "times": "×", "div": "÷", "cdot": "⋅",
	"ast": "∗", "star": "⋆", "circ": "∘", "bullet": "∙", "oplus": "⊕",
	"ominus": "⊖", "otimes": "⊗", "oslash": "⊘", "odot": "⊙",
	"dagger": "†", "ddagger": "‡", "amalg": "⨿", "cap": "∩", "cup": "∪",
	"sqcap": "⊓", "sqcup": "⊔", "vee": "∨", "wedge": "∧", "land": "∧",
	"lor": "∨", "setminus": "∖", "smallsetminus": "∖", "wr": "≀",
	"diamond": "⋄", "triangleleft": "⊲", "triangleright": "⊳",
	"bigtriangleup": "△", "bigtriangledown": "▽", "uplus": "⊎",
	"lhd": "⊲", "rhd": "⊳", "boxplus": "⊞", "boxminus": "⊟",
	"boxtimes": "⊠", "boxdot": "⊡", "ltimes": "⋉", "rtimes": "⋊",
	"curlyvee": "⋎", "curlywedge": "⋏", "intercal": "⊺",
}

// relations holds \command -> glyph for TeX rel atoms.
var relations = map[string]string{
	"leq": "≤", "le": "≤", "geq": "≥", "ge": "≥", "neq": "≠", "ne": "≠",
	"approx": "≈", "equiv": "≡", "sim": "∼", "simeq": "≃", "cong": "≅",
	"propto": "∝", "ll": "≪", "gg": "≫", "lll": "⋘", "ggg": "⋙",
	"in": "∈", "notin": "∉", "ni": "∋", "owns": "∋",
	"subset": "⊂", "supset": "⊃", "subseteq": "⊆", "supseteq": "⊇",
	"sqsubset": "⊏", "sqsupset": "⊐", "sqsubseteq": "⊑", "sqsupseteq": "⊒",
	"prec": "≺", "succ": "≻", "preceq": "⪯", "succeq": "⪰",
	"parallel": "∥", "nparallel": "∦", "perp": "⊥", "mid": "∣",
	"nmid": "∤", "vdash": "⊢", "dashv": "⊣", "models": "⊨",
	"vDash": "⊩", "Vdash": "⊪", "asymp": "≍", "doteq": "≐",
	"bowtie": "⋈", "smile": "⌣", "frown": "⌢", "triangleq": "≜",
	"leqslant": "⩽", "geqslant": "⩾", "lesssim": "≲", "gtrsim": "≳",
	"nleq": "≰", "ngeq": "≱", "nless": "≮", "ngtr": "≯",
	"subsetneq": "⊊", "supsetneq": "⊋", "approxeq": "≊", "coloneqq": "≔",
	"eqqcolon": "≕", "risingdotseq": "≓", "fallingdotseq": "≒",
	"vartriangleleft": "⊲", "vartriangleright": "⊳",
	"between": "≬", "pitchfork": "⋔", "shortmid": "∣", "shortparallel": "∥",
}

// arrows holds \command -> glyph for TeX rel atoms (arrows are relations).
var arrows = map[string]string{
	"to": "→", "rightarrow": "→", "leftarrow": "←", "gets": "←",
	"leftrightarrow": "↔", "Rightarrow": "⇒", "Leftarrow": "⇐",
	"Leftrightarrow": "⇔", "mapsto": "↦", "longmapsto": "⟼",
	"uparrow": "↑", "downarrow": "↓", "updownarrow": "↕",
	"Uparrow": "⇑", "Downarrow": "⇓", "Updownarrow": "⇕",
	"longrightarrow": "⟶", "longleftarrow": "⟵",
	"Longrightarrow": "⟹", "Longleftarrow": "⟸",
	"longleftrightarrow": "⟷", "Longleftrightarrow": "⟺",
	"implies": "⟹", "impliedby": "⟸", "iff": "⟺",
	"nearrow": "↗", "searrow": "↘", "swarrow": "↙", "nwarrow": "↖",
	"hookrightarrow": "↪", "hookleftarrow": "↩", "rightsquigarrow": "⇝",
	"leftharpoonup": "↼", "leftharpoondown": "↽",
	"rightharpoonup": "⇀", "rightharpoondown": "⇁",
	"rightleftharpoons": "⇌", "leftrightharpoons": "⇋",
	"leadsto": "↝", "nrightarrow": "↛", "nleftarrow": "↚",
	"circlearrowleft": "↺", "circlearrowright": "↻",
	"twoheadrightarrow": "↠", "twoheadleftarrow": "↞",
}

// ordinals holds \command -> glyph for TeX ord atoms (misc symbols).
var ordinals = map[string]string{
	"infty": "∞", "partial": "∂", "nabla": "∇", "hbar": "ℏ", "hslash": "ℏ",
	"ell": "ℓ", "Re": "ℜ", "Im": "ℑ", "aleph": "ℵ", "beth": "ℶ",
	"gimel": "ℷ", "daleth": "ℸ", "wp": "℘", "imath": "ı", "jmath": "ȷ",
	"emptyset": "∅", "varnothing": "∅", "forall": "∀", "exists": "∃",
	"nexists": "∄", "neg": "¬", "lnot": "¬", "top": "⊤", "bot": "⊥",
	"angle": "∠", "measuredangle": "∡", "sphericalangle": "∢",
	"triangle": "△", "square": "□", "blacksquare": "■", "Box": "□",
	"Diamond": "◇", "blacklozenge": "⧫", "lozenge": "◊",
	"clubsuit": "♣", "diamondsuit": "♢", "heartsuit": "♡", "spadesuit": "♠",
	"prime": "′", "degree": "°", "therefore": "∴", "because": "∵",
	"cdots": "⋯", "ldots": "…", "dots": "…", "vdots": "⋮", "ddots": "⋱",
	"dotsb": "⋯", "dotsc": "…", "dotsm": "⋯", "dotsi": "⋯", "dotso": "…",
	"colon": ":", "lbrace": "{", "rbrace": "}", "backslash": "\\",
	"vert": "|", "Vert": "‖", "lvert": "|", "rvert": "|",
	"lVert": "‖", "rVert": "‖", "langle": "⟨", "rangle": "⟩",
	"lfloor": "⌊", "rfloor": "⌋", "lceil": "⌈", "rceil": "⌉",
	"sharp": "♯", "flat": "♭", "natural": "♮", "mho": "℧",
	"complement": "∁", "eth": "ð", "Finv": "Ⅎ", "Game": "⅁",
	"Bbbk": "𝕜", "S": "§", "P": "¶", "copyright": "©", "pounds": "£",
	"yen": "¥", "euro": "€", "surd": "√", "circledR": "®", "checkmark": "✓",
	"dag": "†", "ddag": "‡", "squarebullet": "▪", "triangledown": "▽",
	"triangleup": "△", "vartriangle": "△", "blacktriangle": "▲",
	"blacktriangledown": "▼", "diamondsuitblack": "♦", "cdotp": "·",
}

// largeOps holds \command -> glyph for large operators. They grow in display
// style and stack their limits above/below.
var largeOps = map[string]string{
	"sum": "∑", "prod": "∏", "coprod": "∐", "int": "∫", "iint": "∬",
	"iiint": "∭", "iiiint": "⨌", "oint": "∮", "oiint": "∯",
	"oiiint": "∰", "smallint": "∫", "bigcup": "⋃", "bigcap": "⋂",
	"bigoplus": "⨁", "bigotimes": "⨂", "bigodot": "⨀", "bigvee": "⋁",
	"bigwedge": "⋀", "bigsqcup": "⨆", "biguplus": "⨄", "bigtimes": "⨉",
}

// opNames holds \command -> rendered name for operator-name functions.
var opNames = map[string]string{
	"sin": "sin", "cos": "cos", "tan": "tan", "cot": "cot", "sec": "sec",
	"csc": "csc", "arcsin": "arcsin", "arccos": "arccos", "arctan": "arctan",
	"sinh": "sinh", "cosh": "cosh", "tanh": "tanh", "coth": "coth",
	"log": "log", "ln": "ln", "lg": "lg", "exp": "exp", "det": "det",
	"dim": "dim", "gcd": "gcd", "arg": "arg", "deg": "deg", "ker": "ker",
	"Pr": "Pr", "hom": "hom", "lim": "lim", "liminf": "lim inf",
	"limsup": "lim sup", "max": "max", "min": "min", "sup": "sup",
	"inf": "inf", "varlimsup": "lim sup", "varliminf": "lim inf",
}

// limitOps is the set of operator names whose scripts stack in display style.
var limitOps = map[string]bool{
	"lim": true, "liminf": true, "limsup": true, "max": true, "min": true,
	"sup": true, "inf": true, "det": true, "gcd": true, "Pr": true,
	"varlimsup": true, "varliminf": true,
}

// lookupSymbol resolves a backslash command to a symbol entry.
func lookupSymbol(name string) (symEntry, bool) {
	if g, ok := greekLower[name]; ok {
		return symEntry{text: g, class: classOrd, style: StyleMathItalic}, true
	}
	if g, ok := greekUpper[name]; ok {
		return symEntry{text: g, class: classOrd, style: StyleRoman}, true
	}
	if g, ok := largeOps[name]; ok {
		return symEntry{text: g, class: classOp, style: StyleSymbol, big: true}, true
	}
	if g, ok := binaryOps[name]; ok {
		return symEntry{text: g, class: classBin, style: StyleRoman}, true
	}
	if g, ok := relations[name]; ok {
		return symEntry{text: g, class: classRel, style: StyleRoman}, true
	}
	if g, ok := arrows[name]; ok {
		return symEntry{text: g, class: classRel, style: StyleSymbol}, true
	}
	if n, ok := opNames[name]; ok {
		class := classOp
		if !limitOps[name] {
			class = classOrd
		}
		return symEntry{text: n, class: class, style: StyleRoman}, true
	}
	if g, ok := ordinals[name]; ok {
		return symEntry{text: g, class: classOrd, style: StyleSymbol}, true
	}
	return symEntry{}, false
}

// delimiterRunes maps a delimiter class to its unstretched glyph.
var delimiterRunes = map[delimID]string{
	dParenL: "(", dParenR: ")", dBrackL: "[", dBrackR: "]",
	dBraceL: "{", dBraceR: "}", dBar: "|", dDoubleBar: "‖",
	dAngleL: "⟨", dAngleR: "⟩", dFloorL: "⌊", dFloorR: "⌋",
	dCeilL: "⌈", dCeilR: "⌉",
}

// blackboardUpper maps A-Z to Mathematical Double-Struck capitals.
var blackboardUpper = [26]rune{
	'𝔸', '𝔹', 'ℂ', '𝔻', '𝔼', '𝔽', '𝔾', 'ℍ', '𝕀', '𝕁', '𝕂', '𝕃', '𝕄',
	'ℕ', '𝕆', 'ℙ', 'ℚ', 'ℝ', '𝕊', '𝕋', '𝕌', '𝕍', '𝕎', '𝕏', '𝕐', 'ℤ',
}

// calligraphicUpper maps A-Z to Mathematical Script capitals.
var calligraphicUpper = [26]rune{
	'𝒜', 'ℬ', '𝒞', '𝒟', 'ℰ', 'ℱ', '𝒢', 'ℋ', 'ℐ', '𝒥', '𝒦', 'ℒ', 'ℳ',
	'𝒩', '𝒪', '𝒫', '𝒬', 'ℛ', '𝒮', '𝒯', '𝒰', '𝒱', '𝒲', '𝒳', '𝒴', '𝒵',
}

// mapGlyphs rewrites Latin letters/digits into the target math alphanumeric
// block for blackboard bold and calligraphic faces.
func mapGlyphs(text string, font fontMode) string {
	switch font {
	case fontBlackboard:
		var b strings.Builder
		b.Grow(len(text))
		for _, r := range text {
			switch {
			case r >= 'A' && r <= 'Z':
				b.WriteRune(blackboardUpper[r-'A'])
			case r >= 'a' && r <= 'z':
				b.WriteRune(0x1D552 + (r - 'a'))
			case r >= '0' && r <= '9':
				b.WriteRune(0x1D7D8 + (r - '0'))
			default:
				b.WriteRune(r)
			}
		}
		return b.String()
	case fontCalligraphic:
		var b strings.Builder
		b.Grow(len(text))
		for _, r := range text {
			switch {
			case r >= 'A' && r <= 'Z':
				b.WriteRune(calligraphicUpper[r-'A'])
			case r >= 'a' && r <= 'z':
				b.WriteRune(0x1D4B6 + (r - 'a'))
			default:
				b.WriteRune(r)
			}
		}
		return b.String()
	default:
		return text
	}
}

// fontMode is a font override pushed by \mathrm, \mathbf and friends.
type fontMode uint8

const (
	fontAuto fontMode = iota
	fontRoman
	fontBold
	fontItalic
	fontMono
	fontBlackboard
	fontCalligraphic
	fontSans
)

// styleFor maps a font override to the text face.
func (f fontMode) styleFor(fallback StyleKind) StyleKind {
	switch f {
	case fontRoman, fontSans:
		return StyleRoman
	case fontBold:
		return StyleBold
	case fontItalic:
		return StyleMathItalic
	case fontMono:
		return StyleMono
	case fontBlackboard:
		return StyleBlackboard
	case fontCalligraphic:
		return StyleCalligraphic
	default:
		return fallback
	}
}

// autoStyleForRune picks the default face for a bare character.
func autoStyleForRune(r rune) StyleKind {
	switch {
	case r >= '0' && r <= '9':
		return StyleRoman
	case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z':
		return StyleMathItalic
	case r >= 0x370 && r <= 0x3FF: // Greek
		return StyleMathItalic
	case isWideRune(r):
		return StyleRoman
	case r < 0x80:
		return StyleRoman
	}
	return StyleRoman
}

// charClassForRune classifies bare ASCII characters.
func charClassForRune(r rune) symClass {
	switch r {
	case '+', '-', '*', '/':
		return classBin
	case '=', '<', '>':
		return classRel
	case '(', '[':
		return classOpen
	case ')', ']':
		return classClose
	case ',', ';':
		return classPunct
	}
	return classOrd
}

// glyphForChar rewrites a bare source rune into its math glyph.
func glyphForChar(r rune) string {
	switch r {
	case '-':
		return "\u2212"
	case '*':
		return "∗"
	case '\'':
		return "′"
	case '~':
		return " "
	}
	return string(r)
}
