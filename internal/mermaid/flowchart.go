package mermaid

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

// fshape is the Mermaid flowchart node shape family.
type fshape uint8

const (
	fsRect fshape = iota
	fsRound
	fsStadium
	fsDiamond
	fsCircle
	fsCylinder
)

// fnodeDef is one declared or implicit flowchart node.
type fnodeDef struct {
	id       string
	label    string
	shape    fshape
	declared bool
}

// fedgeDef is one parsed connection.
type fedgeDef struct {
	from, to string
	spec     linkSpec
}

// fsubDef is one subgraph scope.
type fsubDef struct {
	id        string
	title     string
	depth     int
	order     int
	members   []string
	memberSet map[string]bool
	children  []*fsubDef
	parent    *fsubDef
}

// fgraphDef is the parse result of a flowchart block.
type fgraphDef struct {
	nodes map[string]*fnodeDef
	order []string
	edges []fedgeDef
	subs  []*fsubDef
	root  *fsubDef
	dir   direction
}

func newFGraph() *fgraphDef {
	root := &fsubDef{memberSet: map[string]bool{}}
	return &fgraphDef{
		nodes: make(map[string]*fnodeDef),
		root:  root,
		dir:   dirTD,
	}
}

// parseFlowchart parses and lays out a flowchart/graph block.
func parseFlowchart(src string, m TextMeasurer, fs float32) (*graph, error) {
	fg := newFGraph()
	if err := fg.parse(src); err != nil {
		return nil, err
	}
	return fg.build(m, fs)
}

// parse walks the source line by line, tolerating unknown directives.
func (fg *fgraphDef) parse(src string) error {
	cur := fg.root
	headerSeen := false
	statements := 0
	for _, raw := range strings.Split(src, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(line, "%%") {
			continue
		}
		if !headerSeen {
			headerSeen = true
			head, rest := line, ""
			if i := strings.Index(line, ";"); i >= 0 {
				head = strings.TrimSpace(line[:i])
				rest = strings.TrimSpace(line[i+1:])
			}
			if d, ok := headerDirection(head); ok {
				fg.dir = d
				if rest == "" {
					continue
				}
				// `flowchart TD; A-->B` keeps the statements after the header.
				line = rest
			}
		}
		for _, stmt := range splitStatements(line) {
			stmt = strings.TrimSpace(stmt)
			if stmt == "" {
				continue
			}
			statements++
			if statements > maxStatements {
				return errors.New("语句数量超过上限")
			}
			lower := strings.ToLower(stmt)
			switch {
			case lower == "end" || strings.HasPrefix(lower, "end "):
				if cur.parent != nil {
					cur = cur.parent
				}
			case strings.HasPrefix(lower, "subgraph"):
				cur = fg.parseSubgraph(cur, stmt)
			case strings.HasPrefix(lower, "direction"):
				if d, ok := directionFromWords(stmt); ok {
					fg.dir = d
				}
			case isIgnoredDirective(lower):
				continue
			default:
				if err := fg.parseStatement(cur, stmt); err != nil {
					return err
				}
			}
		}
	}
	if len(fg.order) > maxNodes {
		return fmt.Errorf("节点数量 %d 超过上限 %d", len(fg.order), maxNodes)
	}
	if len(fg.edges) > maxEdges {
		return fmt.Errorf("连线数量 %d 超过上限 %d", len(fg.edges), maxEdges)
	}
	if len(fg.order) == 0 {
		return errors.New("没有可绘制的节点")
	}
	return nil
}

// headerDirection reports whether line is a flowchart header and returns its
// direction. `graph LR`, `flowchart TD` and bare `graph` are all accepted.
func headerDirection(line string) (direction, bool) {
	fields := strings.Fields(line)
	if len(fields) == 0 {
		return dirTD, false
	}
	switch strings.ToLower(fields[0]) {
	case "flowchart", "graph":
		if len(fields) >= 2 {
			if d, ok := directionFromWord(fields[1]); ok {
				return d, true
			}
			return dirTD, true
		}
		return dirTD, true
	}
	return dirTD, false
}

func directionFromWord(word string) (direction, bool) {
	switch strings.ToUpper(strings.Trim(strings.TrimSpace(word), ";")) {
	case "TD", "TB", "TBD", "T":
		return dirTD, true
	case "BT":
		return dirBT, true
	case "LR":
		return dirLR, true
	case "RL":
		return dirRL, true
	}
	return dirTD, false
}

func directionFromWords(stmt string) (direction, bool) {
	fields := strings.Fields(stmt)
	if len(fields) < 2 {
		return dirTD, false
	}
	return directionFromWord(fields[1])
}

// isIgnoredDirective lists statements that carry no geometry.
func isIgnoredDirective(lower string) bool {
	prefixes := []string{
		"classdef", "class ", "class\t", "style ", "linkstyle ",
		"click ", "acctitle", "accdescr", "%%{",
	}
	for _, p := range prefixes {
		if strings.HasPrefix(lower, p) {
			return true
		}
	}
	return false
}

// parseSubgraph opens a new subgraph scope and returns it.
func (fg *fgraphDef) parseSubgraph(parent *fsubDef, stmt string) *fsubDef {
	rest := strings.TrimSpace(stmt[len("subgraph"):])
	id, title := rest, rest
	if open := strings.Index(rest, "["); open >= 0 {
		id = strings.TrimSpace(rest[:open])
		title = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(rest[open+1:]), "]"))
	}
	id = stripWrappingQuotes(id)
	title = stripWrappingQuotes(title)
	if id == "" {
		id = fmt.Sprintf("sub%d", len(fg.subs)+1)
	}
	if title == "" {
		title = id
	}
	sub := &fsubDef{
		id:        id,
		title:     title,
		depth:     parent.depth + 1,
		order:     len(fg.subs),
		memberSet: make(map[string]bool),
		parent:    parent,
	}
	fg.subs = append(fg.subs, sub)
	parent.children = append(parent.children, sub)
	return sub
}

// splitStatements splits a line on top-level semicolons, ignoring those inside
// quotes or a bracketed node label (`A[含;分号]`).
func splitStatements(line string) []string {
	if !strings.Contains(line, ";") {
		return []string{line}
	}
	out := make([]string, 0, 4)
	inQuote := false
	depth := 0
	start := 0
	for i := 0; i < len(line); i++ {
		switch line[i] {
		case '"':
			inQuote = !inQuote
		case '[', '(', '{':
			if !inQuote {
				depth++
			}
		case ']', ')', '}':
			if !inQuote && depth > 0 {
				depth--
			}
		case ';':
			if !inQuote && depth == 0 {
				out = append(out, line[start:i])
				start = i + 1
			}
		}
	}
	out = append(out, line[start:])
	return out
}

// parseStatement parses `A[x] --> B & C -->|t| D` style statements.
func (fg *fgraphDef) parseStatement(scope *fsubDef, stmt string) error {
	sc := &fscan{s: stmt}
	groups := make([][]fref, 0, 4)
	links := make([]linkSpec, 0, 4)
	for {
		sc.skipSpace()
		if sc.eof() {
			break
		}
		group, ok := sc.parseGroup()
		if !ok || len(group) == 0 {
			return fmt.Errorf("无法解析节点定义 %q", clampRunes(stmt, 48))
		}
		groups = append(groups, group)
		sc.skipSpace()
		if sc.eof() {
			break
		}
		spec, ok := sc.parseLink()
		if !ok {
			return fmt.Errorf("无法解析连线 %q", clampRunes(sc.rest(), 48))
		}
		links = append(links, spec)
		if sc.eof() {
			break
		}
	}
	for _, group := range groups {
		for _, ref := range group {
			fg.register(scope, ref)
			// Cap memory growth during parsing: a single 512 KB line can describe
			// tens of thousands of nodes before the final check runs.
			if len(fg.order) > maxNodes {
				return fmt.Errorf("节点数量超过上限 %d", maxNodes)
			}
		}
	}
	for i := 0; i < len(links) && i+1 < len(groups); i++ {
		for _, from := range groups[i] {
			for _, to := range groups[i+1] {
				fg.edges = append(fg.edges, fedgeDef{from: from.id, to: to.id, spec: links[i]})
				if len(fg.edges) > maxEdges*4 {
					return errors.New("连线数量超过上限")
				}
			}
		}
	}
	return nil
}

// register records a node reference and its subgraph membership.
func (fg *fgraphDef) register(scope *fsubDef, ref fref) {
	def, ok := fg.nodes[ref.id]
	if !ok {
		def = &fnodeDef{id: ref.id, label: ref.id, shape: fsRect}
		fg.nodes[ref.id] = def
		fg.order = append(fg.order, ref.id)
	}
	if ref.explicit {
		def.label = ref.label
		def.shape = ref.shape
		def.declared = true
	}
	if scope != nil && scope.parent != nil {
		if !scope.memberSet[ref.id] {
			scope.memberSet[ref.id] = true
			scope.members = append(scope.members, ref.id)
		}
	}
}

// build converts the parse tree into a laid-out graph.
func (fg *fgraphDef) build(m TextMeasurer, fs float32) (*graph, error) {
	if len(fg.edges) > maxEdges {
		return nil, fmt.Errorf("连线数量 %d 超过上限 %d", len(fg.edges), maxEdges)
	}
	g := newGraph()
	for _, id := range fg.order {
		def := fg.nodes[id]
		nd := &gnode{id: id, label: def.label, shape: shapeFor(def.shape)}
		measureNode(nd, m, fs)
		g.addNode(nd)
	}
	// Cluster affinity: every node inherits the id of its top-level subgraph.
	groupOf := make(map[string]int32, len(fg.order))
	for _, sub := range fg.subs {
		top := sub
		for top.parent != nil && top.parent != fg.root {
			top = top.parent
		}
		gid := int32(top.order) + 1
		for _, id := range collectMembers(sub) {
			if _, exists := groupOf[id]; !exists {
				groupOf[id] = gid
			}
		}
	}
	for id, gid := range groupOf {
		if nd := g.byID[id]; nd != nil {
			nd.group = gid
		}
	}
	for _, e := range fg.edges {
		from, to := g.byID[e.from], g.byID[e.to]
		if from == nil || to == nil {
			continue
		}
		g.addEdge(from, to, e.spec)
	}
	for _, sub := range fg.subs {
		cl := &gcluster{title: sub.title, depth: sub.depth}
		for _, id := range collectMembersDeep(sub) {
			if nd := g.byID[id]; nd != nil {
				cl.nodes = append(cl.nodes, nd)
			}
		}
		if len(cl.nodes) == 0 {
			continue
		}
		g.clusters = append(g.clusters, cl)
	}
	rankGap := float32(54)
	if fg.dir.horizontal() {
		// Horizontal ranks need extra air: a CJK edge label has to fit between
		// two columns without touching either node.
		rankGap = 70
	}
	primeEdgeLabels(g, m, fs)
	layoutNodes(g.nodes, g.edges, layoutOpts{
		horizontal: fg.dir.horizontal(),
		reverse:    fg.dir.reversed(),
		crossGap:   34,
		rankGap:    rankGap,
	})
	return g, nil
}

func shapeFor(s fshape) nodeShape {
	switch s {
	case fsRound:
		return nsRound
	case fsStadium:
		return nsStadium
	case fsDiamond:
		return nsDiamond
	case fsCircle:
		return nsCircle
	case fsCylinder:
		return nsCylinder
	default:
		return nsRect
	}
}

func collectMembers(sub *fsubDef) []string {
	if sub == nil {
		return nil
	}
	return sub.members
}

func collectMembersDeep(sub *fsubDef) []string {
	if sub == nil {
		return nil
	}
	out := append([]string(nil), sub.members...)
	for _, child := range sub.children {
		out = append(out, collectMembersDeep(child)...)
	}
	return out
}

// fscan is a tiny hand-written scanner over one flowchart statement.
type fscan struct {
	s string
	i int
}

func (sc *fscan) eof() bool { return sc.i >= len(sc.s) }

func (sc *fscan) rest() string {
	if sc.eof() {
		return ""
	}
	return sc.s[sc.i:]
}

func (sc *fscan) skipSpace() {
	for sc.i < len(sc.s) {
		switch sc.s[sc.i] {
		case ' ', '\t':
			sc.i++
		default:
			return
		}
	}
}

// fref is one node reference inside a statement.
type fref struct {
	id       string
	label    string
	shape    fshape
	explicit bool
}

// isIDRune accepts the identifier characters Mermaid uses for node ids,
// including CJK letters.
func isIDRune(r rune) bool {
	switch {
	case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		return true
	case r == '_' || r == '$' || r == '/' || r == '.':
		return true
	case r > 0x7f && (unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r)):
		return true
	}
	return false
}

func (sc *fscan) parseID() string {
	start := sc.i
	for sc.i < len(sc.s) {
		r, size := utf8.DecodeRuneInString(sc.s[sc.i:])
		if !isIDRune(r) {
			break
		}
		sc.i += size
	}
	return sc.s[start:sc.i]
}

// parseGroup parses `A & B & C`.
func (sc *fscan) parseGroup() ([]fref, bool) {
	ref, ok := sc.parseRef()
	if !ok {
		return nil, false
	}
	out := []fref{ref}
	for {
		sc.skipSpace()
		if sc.eof() || sc.s[sc.i] != '&' {
			return out, true
		}
		sc.i++
		sc.skipSpace()
		next, ok := sc.parseRef()
		if !ok {
			return out, true
		}
		out = append(out, next)
	}
}

// parseRef parses a node id plus optional shape/label.
func (sc *fscan) parseRef() (fref, bool) {
	id := sc.parseID()
	if id == "" {
		return fref{}, false
	}
	ref := fref{id: id, label: id, shape: fsRect}
	sc.parseShape(&ref)
	return ref, true
}

// parseShape consumes a bracketed label if one follows the id. Whitespace
// before the bracket is tolerated (`A [x]` renders like `A[x]`).
func (sc *fscan) parseShape(ref *fref) {
	sc.skipSpace()
	rest := sc.rest()
	switch {
	case strings.HasPrefix(rest, "[("):
		ref.shape = fsCylinder
		ref.setLabel(sc.readDelimited("[(", ")]"))
	case strings.HasPrefix(rest, "(["):
		ref.shape = fsStadium
		ref.setLabel(sc.readDelimited("([", "])"))
	case strings.HasPrefix(rest, "[["):
		ref.shape = fsRect
		ref.setLabel(sc.readDelimited("[[", "]]"))
	case strings.HasPrefix(rest, "[/"):
		ref.shape = fsRect
		ref.setLabel(sc.readDelimited("[/", "/]"))
	case strings.HasPrefix(rest, "[\\"):
		ref.shape = fsRect
		ref.setLabel(sc.readDelimited("[\\", "\\]"))
	case strings.HasPrefix(rest, "["):
		ref.shape = fsRect
		ref.setLabel(sc.readDelimited("[", "]"))
	case strings.HasPrefix(rest, "(("):
		ref.shape = fsCircle
		ref.setLabel(sc.readDelimited("((", "))"))
	case strings.HasPrefix(rest, "("):
		ref.shape = fsRound
		ref.setLabel(sc.readDelimited("(", ")"))
	case strings.HasPrefix(rest, "{{"):
		ref.shape = fsRect
		ref.setLabel(sc.readDelimited("{{", "}}"))
	case strings.HasPrefix(rest, "{"):
		ref.shape = fsDiamond
		ref.setLabel(sc.readDelimited("{", "}"))
	case strings.HasPrefix(rest, ">"):
		ref.shape = fsRect
		ref.setLabel(sc.readDelimited(">", "]"))
	}
}

func (ref *fref) setLabel(label string) {
	ref.label = strings.TrimSpace(replaceBR(stripWrappingQuotes(strings.TrimSpace(label))))
	ref.explicit = true
}

// readDelimited consumes open..close, honouring double-quoted labels so that
// `["含空格(说明)"]` keeps its brackets intact.
func (sc *fscan) readDelimited(open, close string) string {
	if !strings.HasPrefix(sc.s[sc.i:], open) {
		return ""
	}
	sc.i += len(open)
	start := sc.i
	inQuote := false
	for sc.i < len(sc.s) {
		c := sc.s[sc.i]
		if inQuote {
			if c == '"' {
				inQuote = false
			}
			sc.i++
			continue
		}
		if c == '"' {
			inQuote = true
			sc.i++
			continue
		}
		if strings.HasPrefix(sc.s[sc.i:], close) {
			inner := sc.s[start:sc.i]
			sc.i += len(close)
			return inner
		}
		sc.i++
	}
	return sc.s[start:]
}

// arrowTable lists the fully-written arrow tokens, longest first.
var arrowTable = []struct {
	tok  string
	spec linkSpec
}{
	{"<-.->", linkSpec{start: markArrow, end: markArrow, dashed: true}},
	{"<--->", linkSpec{start: markArrow, end: markArrow, thick: true}},
	{"<-->", linkSpec{start: markArrow, end: markArrow}},
	{"-.->", linkSpec{end: markArrow, dashed: true}},
	{"-.-", linkSpec{dashed: true}},
	{"-->", linkSpec{end: markArrow}},
	{"---", linkSpec{}},
	{"==>", linkSpec{end: markArrow, thick: true}},
	{"===", linkSpec{thick: true}},
	{"<--", linkSpec{start: markArrow}},
	{"<==", linkSpec{start: markArrow, thick: true}},
	{"--o", linkSpec{end: markCircle}},
	{"--x", linkSpec{end: markCross}},
	{"o--o", linkSpec{start: markCircle, end: markCircle}},
	{"x--x", linkSpec{start: markCross, end: markCross}},
	{"o--", linkSpec{start: markCircle}},
	{"x--", linkSpec{start: markCross}},
	{"~~~", linkSpec{}},
	{"--", linkSpec{}},
}

func init() {
	// Longest token first so `-.->` never loses to `-.-`.
	sort.SliceStable(arrowTable, func(i, j int) bool { return len(arrowTable[i].tok) > len(arrowTable[j].tok) })
}

// parseLink recognises one arrow, including `-->|label|` and `-- label -->`.
func (sc *fscan) parseLink() (linkSpec, bool) {
	rest := sc.rest()
	// 1. Complete arrow tokens of three or more characters.
	for _, a := range arrowTable {
		if len(a.tok) < 3 || !strings.HasPrefix(rest, a.tok) {
			continue
		}
		sc.i += len(a.tok)
		spec := a.spec
		sc.readPipeLabel(&spec)
		return spec, true
	}
	// 2. Inline label form: `-- text -->`, `-. text .->`, `== text ==>`.
	if opener, ok := inlineOpener(rest); ok {
		if spec, ok := sc.readInlineLabel(opener); ok {
			return spec, true
		}
	}
	// 3. Plain two-character link.
	if strings.HasPrefix(rest, "--") {
		sc.i += 2
		spec := linkSpec{}
		sc.readPipeLabel(&spec)
		return spec, true
	}
	return linkSpec{}, false
}

// readPipeLabel consumes an optional |label| suffix.
func (sc *fscan) readPipeLabel(spec *linkSpec) {
	sc.skipSpace()
	if sc.eof() || sc.s[sc.i] != '|' {
		return
	}
	sc.i++
	start := sc.i
	for sc.i < len(sc.s) && sc.s[sc.i] != '|' {
		sc.i++
	}
	spec.label = strings.TrimSpace(sc.s[start:sc.i])
	if sc.i < len(sc.s) {
		sc.i++
	}
}

// inlineOpener reports the dashed/solid/thick inline-label prefix.
func inlineOpener(rest string) (string, bool) {
	switch {
	case strings.HasPrefix(rest, "-."):
		return "-.", true
	case strings.HasPrefix(rest, "=="):
		return "==", true
	case strings.HasPrefix(rest, "--"):
		return "--", true
	}
	return "", false
}

// readInlineLabel reads `opener label closer` where closer is one of the
// matching multi-character arrow endings.
func (sc *fscan) readInlineLabel(opener string) (linkSpec, bool) {
	start := sc.i + len(opener)
	closers := []struct {
		tok  string
		spec linkSpec
	}{}
	switch opener {
	case "-.":
		closers = []struct {
			tok  string
			spec linkSpec
		}{
			{".->", linkSpec{end: markArrow, dashed: true}},
			{"-.-", linkSpec{dashed: true}},
			{".-", linkSpec{dashed: true}},
		}
	case "==":
		closers = []struct {
			tok  string
			spec linkSpec
		}{
			{"==>", linkSpec{end: markArrow, thick: true}},
			{"===", linkSpec{thick: true}},
			{"==", linkSpec{thick: true}},
		}
	default:
		closers = []struct {
			tok  string
			spec linkSpec
		}{
			{"-->", linkSpec{end: markArrow}},
			{"---", linkSpec{}},
			{"--", linkSpec{}},
		}
	}
	best := -1
	var bestSpec linkSpec
	bestLen := 0
	for _, c := range closers {
		idx := strings.Index(sc.s[start:], c.tok)
		if idx < 0 {
			continue
		}
		abs := start + idx
		if best < 0 || abs < best || (abs == best && len(c.tok) > bestLen) {
			best = abs
			bestLen = len(c.tok)
			bestSpec = c.spec
		}
	}
	if best < 0 {
		return linkSpec{}, false
	}
	spec := bestSpec
	spec.label = strings.TrimSpace(sc.s[start:best])
	sc.i = best + bestLen
	sc.readPipeLabel(&spec)
	return spec, true
}
