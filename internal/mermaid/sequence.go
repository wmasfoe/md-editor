package mermaid

import (
	"errors"
	"fmt"
	"sort"
	"strings"
)

// maxSequenceParticipants bounds a sequence diagram's column count.
const maxSequenceParticipants = 60

// seqParticipant is one lifeline column.
type seqParticipant struct {
	id     string
	label  string
	actor  bool
	w, h   float32
	cx     float32
	top    float32 // top participant box origin
	bottom float32 // bottom participant box origin
}

// seqEventKind distinguishes message rows from note boxes.
type seqEventKind uint8

const (
	seqEventMessage seqEventKind = iota
	seqEventNote
)

// seqEvent is one positioned row of a sequence diagram.
type seqEvent struct {
	kind  seqEventKind
	from  int
	to    int
	y     float32
	label string
	spec  linkSpec

	nx, ny, nw, nh float32
}

// seqSectionMark is an `else` / `and` divider inside a frame.
type seqSectionMark struct {
	label string
	y     float32
}

// seqFrame is one alt/opt/loop/par block frame.
type seqFrame struct {
	label    string
	top      float32
	bottom   float32
	left     float32
	right    float32
	sections []seqSectionMark
}

// seqLayout is the fully positioned sequence diagram.
type seqLayout struct {
	participants []*seqParticipant
	events       []*seqEvent
	frames       []*seqFrame
	title        string
	width        float32
	height       float32
}

// seqStmtKind is the parsed statement family.
type seqStmtKind uint8

const (
	seqParticipantDecl seqStmtKind = iota
	seqActorDecl
	seqMessage
	seqNoteLeft
	seqNoteRight
	seqNoteOver
	seqBlockStart
	seqBlockSection
	seqBlockEnd
	seqTitle
)

// seqStmt is one parsed sequence statement.
type seqStmt struct {
	kind seqStmtKind
	a, b string
	text string
	spec linkSpec
}

// seqArrowTable lists sequence arrows, longest token first.
var seqArrowTable = []struct {
	tok  string
	spec linkSpec
}{
	{"-->>", linkSpec{end: markArrow, dashed: true}},
	{"->>", linkSpec{end: markArrow}},
	{"--x", linkSpec{end: markCross, dashed: true}},
	{"--)", linkSpec{end: markOpen, dashed: true}},
	{"-->", linkSpec{end: markOpen, dashed: true}},
	{"->", linkSpec{end: markOpen}},
	{"-x", linkSpec{end: markCross}},
	{"-)", linkSpec{end: markOpen}},
}

func init() {
	sort.SliceStable(seqArrowTable, func(i, j int) bool { return len(seqArrowTable[i].tok) > len(seqArrowTable[j].tok) })
}

// hasKeyword reports whether line starts with keyword as a whole word. A
// keyword ends at any non-identifier byte, so `stateDiagram-v2` and
// `pie showData` both match their keyword.
func hasKeyword(line, keyword string) bool {
	if !strings.HasPrefix(line, keyword) {
		return false
	}
	if len(line) == len(keyword) {
		return true
	}
	c := line[len(keyword)]
	if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' {
		return false
	}
	return true
}

// layoutSequence parses and positions a sequenceDiagram block.
func layoutSequence(src string, m TextMeasurer, fs float32) (*seqLayout, error) {
	stmts := parseSequenceStmts(src)
	if len(stmts) == 0 {
		return nil, errors.New("没有可绘制的内容")
	}
	parts, index := buildParticipants(stmts)
	if len(parts) == 0 {
		return nil, errors.New("没有参与者")
	}
	if len(parts) > maxSequenceParticipants {
		return nil, fmt.Errorf("参与者数量 %d 超过上限 %d", len(parts), maxSequenceParticipants)
	}

	const (
		pad    = float32(18)
		colGap = float32(40)
	)
	lay := &seqLayout{}
	for _, st := range stmts {
		if st.kind == seqTitle {
			lay.title = st.text
			break
		}
	}
	// Notes hanging off the outer lifelines need horizontal room of their own.
	var leftReserve, rightReserve float32
	for _, st := range stmts {
		switch st.kind {
		case seqNoteLeft, seqNoteRight:
			tb := measureText(m, st.text, fs*0.95, false, 220)
			need := tb.w + 20 + 12
			if st.kind == seqNoteLeft {
				leftReserve = max32(leftReserve, need)
			} else {
				rightReserve = max32(rightReserve, need)
			}
		}
	}
	// `title` reserves a strip above the participant boxes.
	topPad := pad
	if lay.title != "" {
		titleTB := measureText(m, lay.title, fs*1.05, true, 480)
		topPad = pad + titleTB.h + 14
	}
	x := pad + leftReserve
	maxBoxH := float32(0)
	for _, p := range parts {
		tb := measureText(m, p.label, fs, false, 200)
		p.w = max32(tb.w+30, 92)
		p.h = max32(tb.h+20, 38)
		maxBoxH = max32(maxBoxH, p.h)
	}
	// Widen the gaps crossed by a long message before fixing the columns, so its
	// text never reaches past the alt/else frame.
	gaps := seqColumnGaps(stmts, parts, index, m, fs, colGap)
	for i, p := range parts {
		if i > 0 {
			x += gaps[i-1]
		}
		p.cx = x + p.w/2
		x += p.w
	}
	width := x + pad + rightReserve
	for _, p := range parts {
		p.top = topPad + (maxBoxH-p.h)/2
	}

	lay.participants = parts
	cursor := topPad + maxBoxH + 26

	type frameState struct{ f *seqFrame }
	var stack []*frameState

	// Frames span the participant band, not just the events inside them.
	left, right := float32(0), width
	if len(parts) > 0 {
		left = parts[0].cx - parts[0].w/2 - 26
		last := parts[len(parts)-1]
		right = last.cx + last.w/2 + 26
	}
	if left < 8 {
		left = 8
	}
	if right > width-8 && width > 24 {
		right = width - 8
	}
	if right < left+40 {
		right = left + 40
	}

	for _, st := range stmts {
		switch st.kind {
		case seqMessage:
			from, ok1 := index[st.a]
			to, ok2 := index[st.b]
			if !ok1 || !ok2 {
				continue
			}
			tb := measureText(m, st.text, fs, false, 280)
			labelH := float32(0)
			if tb.w > 0 {
				labelH = tb.h + 6
			}
			y := cursor + labelH + 8
			lay.events = append(lay.events, &seqEvent{
				kind: seqEventMessage, from: from, to: to, y: y, label: st.text, spec: st.spec,
			})
			cursor = y + 20
			if from == to {
				// A self loop paints its label to the right of the lifeline; a wide
				// one must still end inside the enclosing alt/else frame.
				if lb := measureText(m, st.text, fs*0.95, false, 260); lb.w > 0 {
					labelRight := parts[from].cx + 40 + lb.w + 8
					for _, open := range stack {
						open.f.right = max32(open.f.right, labelRight)
					}
				}
				cursor += 10
			}
		case seqNoteLeft, seqNoteRight, seqNoteOver:
			i, ok := index[st.a]
			if !ok {
				continue
			}
			tb := measureText(m, st.text, fs*0.95, false, 220)
			nw := tb.w + 20
			nh := tb.h + 14
			var nx, anchorLo, anchorHi float32
			anchorLo, anchorHi = parts[i].cx, parts[i].cx
			switch st.kind {
			case seqNoteLeft:
				nx = parts[i].cx - parts[i].w/2 - 12 - nw
			case seqNoteRight:
				nx = parts[i].cx + parts[i].w/2 + 12
			default:
				if j, ok := index[st.b]; ok {
					anchorHi = parts[j].cx
					if anchorHi < anchorLo {
						anchorLo, anchorHi = anchorHi, anchorLo
					}
					nw = max32(nw, anchorHi-anchorLo+44)
				}
				nx = (anchorLo+anchorHi)/2 - nw/2
			}
			if nx < 8 {
				nx = 8
			}
			lay.events = append(lay.events, &seqEvent{
				kind: seqEventNote, from: i, to: i,
				y: cursor + nh/2, label: st.text,
				nx: nx, ny: cursor, nw: nw, nh: nh,
			})
			// A note inside an open alt/else block grows that block: a note may
			// never punch through its frame.
			for _, open := range stack {
				open.f.left = min32(open.f.left, nx-8)
				open.f.right = max32(open.f.right, nx+nw+8)
			}
			cursor += nh + 14
		case seqBlockStart:
			stack = append(stack, &frameState{f: &seqFrame{label: st.text, top: cursor, left: left, right: right}})
			cursor += 24
		case seqBlockSection:
			if len(stack) > 0 {
				top := stack[len(stack)-1]
				top.f.sections = append(top.f.sections, seqSectionMark{label: st.text, y: cursor})
			}
			cursor += 24
		case seqBlockEnd:
			if len(stack) > 0 {
				top := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				top.f.bottom = cursor + 8
				lay.frames = append(lay.frames, top.f)
			}
		}
	}
	// Tolerate unterminated frames instead of dropping their contents.
	for i := len(stack) - 1; i >= 0; i-- {
		stack[i].f.bottom = cursor + 8
		lay.frames = append(lay.frames, stack[i].f)
	}

	bottomTop := cursor + 26
	for _, p := range parts {
		p.bottom = bottomTop
	}
	lay.width = width
	lay.height = bottomTop + maxBoxH + pad
	return lay, nil
}

// seqColumnGaps sizes the gap between each neighbouring pair of lifelines. Any
// message spanning several columns widens every gap it crosses, so its text can
// never stick out of the frame the participants define.
func seqColumnGaps(stmts []seqStmt, parts []*seqParticipant, index map[string]int, m TextMeasurer, fs, base float32) []float32 {
	if len(parts) < 2 {
		return nil
	}
	gaps := make([]float32, len(parts)-1)
	for i := range gaps {
		gaps[i] = base
	}
	const (
		labelPad = float32(32)
		maxGap   = float32(240)
	)
	for _, st := range stmts {
		if st.kind != seqMessage {
			continue
		}
		from, ok1 := index[st.a]
		to, ok2 := index[st.b]
		if !ok1 || !ok2 || from == to {
			continue
		}
		lo, hi := from, to
		if hi < lo {
			lo, hi = hi, lo
		}
		tb := measureText(m, st.text, fs, false, 280)
		if !finite(tb.w) || tb.w <= 0 {
			continue
		}
		need := tb.w + labelPad
		// The label is centred between the two lifelines; the centre distance
		// already includes the participant boxes and the intermediate gaps.
		span := parts[lo].w/2 + parts[hi].w/2
		for i := lo + 1; i < hi; i++ {
			span += parts[i].w
		}
		for i := lo; i < hi; i++ {
			span += gaps[i]
		}
		deficit := need - span
		// Three passes: a gap that hits the ceiling stops absorbing and the
		// remainder is shared by the gaps that still have room.
		for pass := 0; pass < 3 && deficit > 0.01; pass++ {
			open := 0
			for i := lo; i < hi; i++ {
				if gaps[i] < maxGap {
					open++
				}
			}
			if open == 0 {
				break
			}
			share := deficit / float32(open)
			for i := lo; i < hi; i++ {
				if gaps[i] >= maxGap {
					continue
				}
				add := min32(share, maxGap-gaps[i])
				gaps[i] += add
				deficit -= add
			}
		}
	}
	return gaps
}

// buildParticipants collects declared participants first, then implicit ones in
// first-use order, and applies `as` labels.
func buildParticipants(stmts []seqStmt) ([]*seqParticipant, map[string]int) {
	parts := make([]*seqParticipant, 0, 8)
	index := make(map[string]int, 8)
	add := func(id string, actor bool) {
		if id == "" || id == "[*]" {
			return
		}
		if _, ok := index[id]; ok {
			return
		}
		index[id] = len(parts)
		parts = append(parts, &seqParticipant{id: id, label: id, actor: actor})
	}
	for _, st := range stmts {
		switch st.kind {
		case seqParticipantDecl:
			add(st.a, false)
		case seqActorDecl:
			add(st.a, true)
		}
	}
	for _, st := range stmts {
		switch st.kind {
		case seqMessage:
			add(st.a, false)
			add(st.b, false)
		case seqNoteLeft, seqNoteRight:
			add(st.a, false)
		case seqNoteOver:
			add(st.a, false)
			add(st.b, false)
		}
	}
	for _, st := range stmts {
		if st.kind != seqParticipantDecl && st.kind != seqActorDecl {
			continue
		}
		if i, ok := index[st.a]; ok && st.text != "" {
			parts[i].label = st.text
		}
	}
	return parts, index
}

// parseSequenceStmts turns the source into a flat statement list.
func parseSequenceStmts(src string) []seqStmt {
	out := make([]seqStmt, 0, 32)
	headerSeen := false
	for _, raw := range strings.Split(src, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(line, "%%") {
			continue
		}
		lower := strings.ToLower(line)
		if !headerSeen {
			headerSeen = true
			if strings.HasPrefix(lower, "sequencediagram") {
				continue
			}
		}
		switch {
		case hasKeyword(lower, "title"):
			out = append(out, seqStmt{kind: seqTitle, text: strings.TrimSpace(line[len("title"):])})
		case hasKeyword(lower, "participant"):
			id, label, ok := parseParticipantDecl(line[len("participant"):])
			if ok {
				out = append(out, seqStmt{kind: seqParticipantDecl, a: id, text: label})
			}
		case hasKeyword(lower, "actor"):
			id, label, ok := parseParticipantDecl(line[len("actor"):])
			if ok {
				out = append(out, seqStmt{kind: seqActorDecl, a: id, text: label})
			}
		case hasKeyword(lower, "note"):
			if kind, a, b, text, ok := parseSeqNote(line[len("note"):]); ok {
				out = append(out, seqStmt{kind: kind, a: a, b: b, text: text})
			}
		case hasKeyword(lower, "activate"), hasKeyword(lower, "deactivate"),
			hasKeyword(lower, "destroy"), hasKeyword(lower, "create"),
			hasKeyword(lower, "autonumber"), hasKeyword(lower, "box"),
			hasKeyword(lower, "links"), hasKeyword(lower, "link"),
			hasKeyword(lower, "properties"):
			// State that carries no geometry.
		case hasKeyword(lower, "alt"), hasKeyword(lower, "opt"), hasKeyword(lower, "loop"),
			hasKeyword(lower, "par"), hasKeyword(lower, "critical"), hasKeyword(lower, "option"),
			hasKeyword(lower, "break"), hasKeyword(lower, "rect"):
			out = append(out, seqStmt{kind: seqBlockStart, text: line})
		case hasKeyword(lower, "else"), hasKeyword(lower, "and"):
			out = append(out, seqStmt{kind: seqBlockSection, text: line})
		case lower == "end":
			out = append(out, seqStmt{kind: seqBlockEnd})
		default:
			if from, to, text, spec, ok := splitSeqMessage(line); ok {
				out = append(out, seqStmt{kind: seqMessage, a: from, b: to, text: text, spec: spec})
			}
		}
	}
	return out
}

// parseParticipantDecl parses `A` / `A as 名称`.
func parseParticipantDecl(rest string) (id, label string, ok bool) {
	rest = strings.TrimSpace(rest)
	lower := strings.ToLower(rest)
	if idx := strings.Index(lower, " as "); idx >= 0 {
		id = strings.TrimSpace(rest[:idx])
		label = strings.TrimSpace(rest[idx+len(" as "):])
	} else {
		id = rest
		label = rest
	}
	id = stripWrappingQuotes(id)
	label = stripWrappingQuotes(label)
	if id == "" {
		return "", "", false
	}
	if label == "" {
		label = id
	}
	return id, label, true
}

// parseSeqNote parses `left of A: …`, `right of A: …`, `over A,B: …`.
func parseSeqNote(rest string) (kind seqStmtKind, a, b, text string, ok bool) {
	idx := strings.Index(rest, ":")
	if idx < 0 {
		return 0, "", "", "", false
	}
	head := strings.TrimSpace(rest[:idx])
	text = strings.TrimSpace(rest[idx+1:])
	lower := strings.ToLower(head)
	switch {
	case strings.HasPrefix(lower, "left of"):
		return seqNoteLeft, stripWrappingQuotes(strings.TrimSpace(head[len("left of"):])), "", text, true
	case strings.HasPrefix(lower, "right of"):
		return seqNoteRight, stripWrappingQuotes(strings.TrimSpace(head[len("right of"):])), "", text, true
	case strings.HasPrefix(lower, "over"):
		spec := strings.TrimSpace(head[len("over"):])
		fields := strings.SplitN(spec, ",", 2)
		a = stripWrappingQuotes(strings.TrimSpace(fields[0]))
		if len(fields) > 1 {
			b = stripWrappingQuotes(strings.TrimSpace(fields[1]))
		}
		return seqNoteOver, a, b, text, true
	}
	return 0, "", "", "", false
}

// splitSeqMessage finds the first sequence arrow and splits the line around it.
func splitSeqMessage(line string) (from, to, text string, spec linkSpec, ok bool) {
	for i := 0; i < len(line); i++ {
		for _, a := range seqArrowTable {
			if !strings.HasPrefix(line[i:], a.tok) {
				continue
			}
			left := strings.TrimSpace(line[:i])
			right := strings.TrimSpace(line[i+len(a.tok):])
			if left == "" {
				return "", "", "", linkSpec{}, false
			}
			to = right
			if idx := strings.Index(right, ":"); idx >= 0 {
				to = strings.TrimSpace(right[:idx])
				text = strings.TrimSpace(right[idx+1:])
			}
			to = stripWrappingQuotes(to)
			if to == "" {
				return "", "", "", linkSpec{}, false
			}
			return stripWrappingQuotes(left), to, text, a.spec, true
		}
	}
	return "", "", "", linkSpec{}, false
}

// renderSequence paints a positioned sequence diagram.
func renderSequence(lay *seqLayout, m TextMeasurer, fs float32) Scene {
	sc := Scene{Kind: KindSequence}
	for _, f := range lay.frames {
		w := f.right - f.left
		h := f.bottom - f.top
		if w <= 0 || h <= 0 {
			continue
		}
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapeRect, X: f.left, Y: f.top, W: w, H: h,
			StrokeRole: RoleSubgraphStroke, StrokeWidth: 1.1,
		})
		tabFS := fs * 0.9
		tb := measureText(m, f.label, tabFS, true, 240)
		tabW := tb.w + 16
		tabH := tb.h + 8
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapeRect, X: f.left, Y: f.top, W: tabW, H: tabH,
			FillRole: RoleSubgraphFill, StrokeRole: RoleSubgraphStroke, StrokeWidth: 1,
		})
		appendTextBlockLeft(&sc, tb, f.left+8, f.top+4, RoleSubgraphTitle, tabFS, true)
		for _, sec := range f.sections {
			sc.Primitives = append(sc.Primitives, Primitive{
				Kind: ShapeLine, X: f.left, Y: sec.y, W: f.right, H: sec.y,
				Dashed: true, StrokeRole: RoleSubgraphStroke, StrokeWidth: 1,
			})
			if sec.label != "" {
				stb := measureText(m, sec.label, tabFS, false, 240)
				appendTextBlockLeft(&sc, stb, f.left+10, sec.y+3, RoleSubgraphTitle, tabFS, false)
			}
		}
	}
	if lay.title != "" {
		tb := measureText(m, lay.title, fs*1.05, true, max32(lay.width-36, 80))
		appendTextBlock(&sc, tb, lay.width/2-tb.w/2, 4, RoleNodeText, fs*1.05, true)
	}
	for _, p := range lay.participants {
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapeLine, X: p.cx, Y: p.top + p.h, W: p.cx, H: p.bottom,
			Dashed: true, StrokeRole: RoleLifeline, StrokeWidth: 1.2,
		})
	}
	for _, ev := range lay.events {
		if ev.kind == seqEventNote {
			if ev.nw <= 0 || ev.nh <= 0 {
				continue
			}
			sc.Primitives = append(sc.Primitives, Primitive{
				Kind: ShapeRoundRect, X: ev.nx, Y: ev.ny, W: ev.nw, H: ev.nh, Radius: 4,
				FillRole: RoleNoteFill, StrokeRole: RoleNoteStroke, StrokeWidth: 1.1,
			})
			tb := measureText(m, ev.label, fs*0.95, false, max32(ev.nw-16, 24))
			appendTextBlock(&sc, tb, ev.nx+(ev.nw-tb.w)/2, ev.ny+(ev.nh-tb.h)/2, RoleNoteText, fs*0.95, false)
			continue
		}
		if ev.from < 0 || ev.from >= len(lay.participants) || ev.to < 0 || ev.to >= len(lay.participants) {
			continue
		}
		from := lay.participants[ev.from]
		to := lay.participants[ev.to]
		if ev.from == ev.to {
			x := from.cx
			pts := [][2]float32{
				{x, ev.y - 9},
				{x + 32, ev.y - 9},
				{x + 32, ev.y + 9},
				{x + 2, ev.y + 9},
			}
			appendPolyline(&sc, pts, ev.spec)
			if ev.spec.end != markNone {
				appendMark(&sc, pts[len(pts)-2], pts[len(pts)-1], ev.spec.end)
			}
			if ev.label != "" {
				tb := measureText(m, ev.label, fs*0.95, false, 260)
				appendTextBlockLeft(&sc, tb, x+40, ev.y-9-tb.h, RoleNodeText, fs*0.95, false)
			}
			continue
		}
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapeLine, X: from.cx, Y: ev.y, W: to.cx, H: ev.y,
			Dashed: ev.spec.dashed, StrokeRole: RoleEdgeStroke, StrokeWidth: 1.4,
		})
		if ev.spec.end != markNone {
			appendMark(&sc, [2]float32{from.cx, ev.y}, [2]float32{to.cx, ev.y}, ev.spec.end)
		}
		if ev.label != "" {
			tb := measureText(m, ev.label, fs*0.95, false, 280)
			mid := (from.cx + to.cx) / 2
			appendTextBlock(&sc, tb, mid-tb.w/2, ev.y-tb.h-5, RoleNodeText, fs*0.95, false)
		}
	}
	for _, p := range lay.participants {
		for _, y := range []float32{p.top, p.bottom} {
			sc.Primitives = append(sc.Primitives, Primitive{
				Kind: ShapeRoundRect, X: p.cx - p.w/2, Y: y, W: p.w, H: p.h, Radius: 5,
				FillRole: RoleNodeFill, StrokeRole: RoleNodeStroke, StrokeWidth: 1.3,
			})
			tb := measureText(m, p.label, fs, false, max32(p.w-16, 24))
			appendTextBlock(&sc, tb, p.cx-tb.w/2, y+(p.h-tb.h)/2, RoleNodeText, fs, p.actor)
		}
	}
	return sc
}
