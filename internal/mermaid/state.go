package mermaid

import (
	"errors"
	"fmt"
	"strings"
)

const (
	stateStartID = "\x00start"
	stateEndID   = "\x00end"
)

// stateNodeDef is one declared state, optionally composite.
type stateNodeDef struct {
	id    string
	label string
	inner *stateScope
}

// stateTransDef is one parsed transition.
type stateTransDef struct {
	from, to string
	label    string
}

// stateScope is one nesting level of a state diagram.
type stateScope struct {
	title  string
	order  []*stateNodeDef
	byID   map[string]*stateNodeDef
	trans  []stateTransDef
	dir    direction
	dirSet bool
}

func newStateScope() *stateScope {
	return &stateScope{byID: make(map[string]*stateNodeDef), dir: dirTD}
}

// node returns the state, declaring it on first reference.
func (sc *stateScope) node(id, label string) *stateNodeDef {
	if id == "" {
		return nil
	}
	if def, ok := sc.byID[id]; ok {
		if label != "" && label != id && def.label == def.id {
			def.label = label
		}
		return def
	}
	def := &stateNodeDef{id: id, label: id}
	if label != "" {
		def.label = label
	}
	sc.byID[id] = def
	sc.order = append(sc.order, def)
	return def
}

// parseState parses and lays out a stateDiagram block.
func parseState(src string, m TextMeasurer, fs float32) (*graph, error) {
	root := newStateScope()
	if err := parseStateInto(src, root); err != nil {
		return nil, err
	}
	if len(root.order) == 0 && len(root.trans) == 0 {
		return nil, errors.New("没有可绘制的状态")
	}
	return buildStateGraph(root, m, fs, root.dir), nil
}

// parseStateInto walks the source, expanding nested `state X { ... }` scopes.
func parseStateInto(src string, root *stateScope) error {
	scope := root
	headerSeen := false
	inNote := false
	lines := 0
	for _, raw := range strings.Split(src, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(line, "%%") {
			continue
		}
		if inNote {
			lower := strings.ToLower(line)
			if lower == "end note" || lower == "endnote" || lower == "end\n" {
				inNote = false
			}
			continue
		}
		if !headerSeen {
			headerSeen = true
			if strings.HasPrefix(strings.ToLower(line), "statediagram") {
				continue
			}
		}
		lines++
		if lines > maxStatements {
			return errors.New("语句数量超过上限")
		}
		lower := strings.ToLower(line)
		switch {
		case line == "}":
			if scope != root {
				// close the innermost composite: we resolved ownership eagerly
				scope = parentScopeOf(root, scope)
			}
			continue
		case strings.HasPrefix(lower, "note"):
			if !strings.Contains(line, ":") {
				inNote = true
			}
			continue
		case strings.HasPrefix(lower, "--"):
			continue
		case strings.HasPrefix(lower, "direction"):
			if d, ok := directionFromWords(line); ok {
				scope.dir = d
				scope.dirSet = true
			}
			continue
		case isIgnoredDirective(lower):
			continue
		}
		if strings.HasPrefix(lower, "state ") || lower == "state" {
			if next, ok := parseCompositeHeader(scope, line); ok {
				scope = next
			}
			continue
		}
		// Transition or description line.
		if from, to, label, ok := splitStateTransition(line); ok {
			if from != "[*]" {
				scope.node(from, "")
			}
			if to != "[*]" {
				scope.node(to, "")
			}
			scope.trans = append(scope.trans, stateTransDef{from: from, to: to, label: label})
			if len(scope.trans) > maxEdges {
				return fmt.Errorf("转换数量 %d 超过上限 %d", len(scope.trans), maxEdges)
			}
			continue
		}
		if id, desc, ok := splitStateDescription(line); ok {
			if id != "[*]" {
				scope.node(id, desc)
			}
		}
	}
	return nil
}

// parentScopeOf walks the tree to find the parent of target.
func parentScopeOf(root, target *stateScope) *stateScope {
	if target == root {
		return root
	}
	var walk func(sc *stateScope) *stateScope
	walk = func(sc *stateScope) *stateScope {
		for _, def := range sc.order {
			if def.inner == nil {
				continue
			}
			if def.inner == target {
				return sc
			}
			if found := walk(def.inner); found != nil {
				return found
			}
		}
		return nil
	}
	if found := walk(root); found != nil {
		return found
	}
	return root
}

// parseCompositeHeader opens `state "标签" as id {` scopes.
func parseCompositeHeader(parent *stateScope, line string) (*stateScope, bool) {
	if !strings.HasSuffix(strings.TrimSpace(line), "{") {
		id, label, ok := parseStateDecl(line)
		if ok {
			parent.node(id, label)
		}
		return nil, false
	}
	body := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(line), "{"))
	body = strings.TrimSpace(body[len("state"):])
	id, label := body, body
	if idx := strings.LastIndex(strings.ToLower(body), " as "); idx >= 0 {
		label = strings.TrimSpace(body[:idx])
		id = strings.TrimSpace(body[idx+len(" as "):])
	}
	id = stripWrappingQuotes(id)
	label = stripWrappingQuotes(label)
	if id == "" {
		return nil, false
	}
	def := parent.node(id, label)
	def.inner = newStateScope()
	def.inner.title = label
	return def.inner, true
}

// parseStateDecl parses `state "标签" as id` and `state id`.
func parseStateDecl(line string) (id, label string, ok bool) {
	body := strings.TrimSpace(line)
	if !strings.HasPrefix(strings.ToLower(body), "state") {
		return "", "", false
	}
	body = strings.TrimSpace(body[len("state"):])
	if body == "" {
		return "", "", false
	}
	id, label = body, body
	if idx := strings.LastIndex(strings.ToLower(body), " as "); idx >= 0 {
		label = strings.TrimSpace(body[:idx])
		id = strings.TrimSpace(body[idx+len(" as "):])
	}
	id = stripWrappingQuotes(id)
	label = stripWrappingQuotes(label)
	if id == "" {
		return "", "", false
	}
	return id, label, true
}

// splitStateTransition parses `A --> B : 事件`.
func splitStateTransition(line string) (from, to, label string, ok bool) {
	arrow := ""
	for _, tok := range []string{"-->", "<--", "->", "-->"} {
		if strings.Contains(line, tok) {
			arrow = tok
			break
		}
	}
	if arrow == "" {
		return "", "", "", false
	}
	idx := strings.Index(line, arrow)
	from = strings.TrimSpace(line[:idx])
	rest := strings.TrimSpace(line[idx+len(arrow):])
	if i := strings.Index(rest, ":"); i >= 0 {
		label = strings.TrimSpace(rest[i+1:])
		rest = strings.TrimSpace(rest[:i])
	}
	to = rest
	from = stripWrappingQuotes(from)
	to = stripWrappingQuotes(to)
	label = stripWrappingQuotes(label)
	if from == "" || to == "" {
		return "", "", "", false
	}
	if arrow == "<--" {
		from, to = to, from
	}
	return from, to, label, true
}

// splitStateDescription parses `s1 : 描述`.
func splitStateDescription(line string) (id, desc string, ok bool) {
	idx := strings.Index(line, ":")
	if idx <= 0 {
		return "", "", false
	}
	id = strings.TrimSpace(line[:idx])
	desc = strings.TrimSpace(line[idx+1:])
	if id == "" || desc == "" || strings.Contains(id, "{") || strings.Contains(id, "}") {
		return "", "", false
	}
	return stripWrappingQuotes(id), stripWrappingQuotes(desc), true
}

// buildStateGraph converts one scope into a laid-out graph. Composite states are
// laid out recursively and stored as inner primitives, so the composite's size
// already accounts for its contents.
func buildStateGraph(sc *stateScope, m TextMeasurer, fs float32, dir direction) *graph {
	if sc.dirSet {
		dir = sc.dir
	}
	g := newGraph()
	needStart, needEnd := false, false
	for _, t := range sc.trans {
		if t.from == "[*]" {
			needStart = true
		}
		if t.to == "[*]" {
			needEnd = true
		}
	}
	if needStart {
		start := &gnode{id: stateStartID, shape: nsPoint}
		start.w, start.h = 16, 16
		g.addNode(start)
	}
	if needEnd {
		end := &gnode{id: stateEndID, shape: nsEnd}
		end.w, end.h = 22, 22
		g.addNode(end)
	}
	for _, def := range sc.order {
		nd := &gnode{id: def.id}
		if def.inner != nil {
			inner := buildStateGraph(def.inner, m, fs, dir)
			prims, w, h := renderGraphScene(inner, m, fs)
			nd.shape = nsComposite
			nd.label = def.label
			nd.inner = prims
			nd.innerW, nd.innerH = w, h
			nd.w = w + 2*compositePadX
			nd.h = h + compositeTitleHeight(fs) + compositePadX
		} else {
			nd.shape = nsRound
			nd.label = def.label
			measureNode(nd, m, fs)
		}
		g.addNode(nd)
	}
	for _, t := range sc.trans {
		fromID, toID := t.from, t.to
		if fromID == "[*]" {
			fromID = stateStartID
		}
		if toID == "[*]" {
			toID = stateEndID
		}
		from, to := g.byID[fromID], g.byID[toID]
		if from == nil || to == nil {
			continue
		}
		g.addEdge(from, to, linkSpec{end: markArrow, label: t.label})
	}
	primeEdgeLabels(g, m, fs)
	layoutNodes(g.nodes, g.edges, layoutOpts{
		horizontal: dir.horizontal(),
		reverse:    dir.reversed(),
		crossGap:   36,
		rankGap:    56,
	})
	return g
}

// renderGraphScene emits g and returns its normalised primitives and size.
func renderGraphScene(g *graph, m TextMeasurer, fs float32) (prims []Primitive, w, h float32) {
	sc := Scene{}
	emitGraph(&sc, g, fs, m)
	finalizeScene(&sc)
	return sc.Primitives, sc.Width, sc.Height
}
