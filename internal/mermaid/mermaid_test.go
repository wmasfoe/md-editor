package mermaid

import (
	"math"
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

// assertFiniteScene fails when any emitted number is NaN/Inf or the scene has no
// usable extent.
func assertFiniteScene(t *testing.T, sc Scene) {
	t.Helper()
	if sc.Width <= 0 || sc.Height <= 0 {
		t.Fatalf("scene extent must be positive, got %v x %v", sc.Width, sc.Height)
	}
	if !finite(sc.Width) || !finite(sc.Height) {
		t.Fatalf("scene extent must be finite, got %v x %v", sc.Width, sc.Height)
	}
	check := func(what string, v float32) {
		if !finite(v) {
			t.Fatalf("non-finite %s: %v", what, v)
		}
	}
	for i, p := range sc.Primitives {
		check("X", p.X)
		check("Y", p.Y)
		check("W", p.W)
		check("H", p.H)
		check("Radius", p.Radius)
		check("StrokeWidth", p.StrokeWidth)
		check("FontSize", p.FontSize)
		for j, pt := range p.Points {
			check("point x", pt[0])
			check("point y", pt[1])
			if math.Abs(float64(pt[0])) > 1e6 || math.Abs(float64(pt[1])) > 1e6 {
				t.Fatalf("primitive %d point %d is absurdly far away: %v", i, j, pt)
			}
		}
		if p.Kind == ShapeText && p.Text == "" {
			t.Fatalf("primitive %d is an empty text run", i)
		}
	}
}

func nodeBox(nd *gnode) (x, y, w, h float32) {
	return nd.cx - nd.w/2, nd.cy - nd.h/2, nd.w, nd.h
}

// nodesOverlap reports whether two node boxes intersect with a tolerance.
func nodesOverlap(a, b *gnode) bool {
	const eps = 0.01
	if a.dummy || b.dummy {
		return false
	}
	if math.Abs(float64(a.cx-b.cx)) >= float64(a.w+b.w)/2-eps {
		return false
	}
	if math.Abs(float64(a.cy-b.cy)) >= float64(a.h+b.h)/2-eps {
		return false
	}
	return true
}

func assertNoNodeOverlap(t *testing.T, g *graph) {
	t.Helper()
	for i := 0; i < len(g.nodes); i++ {
		for j := i + 1; j < len(g.nodes); j++ {
			if nodesOverlap(g.nodes[i], g.nodes[j]) {
				ax, ay, aw, ah := nodeBox(g.nodes[i])
				bx, by, bw, bh := nodeBox(g.nodes[j])
				t.Fatalf("nodes %q[%.1f,%.1f %.1fx%.1f] and %q[%.1f,%.1f %.1fx%.1f] overlap",
					g.nodes[i].id, ax, ay, aw, ah, g.nodes[j].id, bx, by, bw, bh)
			}
		}
	}
}

// firstPrimIndex returns the index of the first primitive matching pred.
func firstPrimIndex(sc Scene, pred func(Primitive) bool) int {
	for i, p := range sc.Primitives {
		if pred(p) {
			return i
		}
	}
	return -1
}

func textsOf(sc Scene, role ColorRole) []string {
	var out []string
	for _, p := range sc.Primitives {
		if p.Kind == ShapeText && p.TextRole == role {
			out = append(out, p.Text)
		}
	}
	return out
}

// anyContains reports whether any element contains substr.
func anyContains(list []string, substr string) bool {
	for _, s := range list {
		if strings.Contains(s, substr) {
			return true
		}
	}
	return false
}

func containsString(list []string, want string) bool {
	for _, s := range list {
		if s == want {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------------------
// API surface
// ---------------------------------------------------------------------------

// TestAPISurfaceIsStable pins the exported contract the editor and the theme
// layer compile against. Every assignment is a compile-time check.
func TestAPISurfaceIsStable(t *testing.T) {
	var (
		_ func(source string, maxWidth, baseFontSize float32, m TextMeasurer) Scene = Layout
		_ TextMeasurer                                                              = DefaultMeasurer{}
		_ func(DefaultMeasurer, string, float32, bool) (float32, float32)           = DefaultMeasurer.Measure
		_ func(DiagramKind) string                                                  = DiagramKind.String
	)

	names := map[DiagramKind]string{
		KindUnknown:   "unknown",
		KindFlowchart: "flowchart",
		KindSequence:  "sequenceDiagram",
		KindState:     "stateDiagram",
		KindPie:       "pie",
	}
	for kind, want := range names {
		if got := kind.String(); got != want {
			t.Fatalf("DiagramKind(%d).String() = %q, want %q", kind, got, want)
		}
	}

	// Ordinals are part of the frozen contract: a renderer switch-case maps them
	// by value, so reordering silently repaints every cached scene.
	if KindUnknown != 0 || KindFlowchart != 1 || KindSequence != 2 || KindState != 3 || KindPie != 4 {
		t.Fatalf("DiagramKind ordinals changed")
	}
	if RoleNone != 0 || RoleCanvasBg != 1 || RoleNodeFill != 2 || RoleNodeText != 4 ||
		RoleSubgraphFill != 7 || RoleSubgraphTitle != 9 || RoleEdgeStroke != 10 ||
		RoleEdgeLabelBg != 11 || RoleNoteFill != 13 || RoleLifeline != 16 ||
		RoleErrorFill != 17 || RoleErrorText != 19 || RolePie1 != 20 || RolePie8 != 27 {
		t.Fatalf("ColorRole ordinals changed")
	}
	if ShapeRect != 0 || ShapeRoundRect != 1 || ShapeDiamond != 2 || ShapeCircle != 3 ||
		ShapeLine != 4 || ShapePolyline != 5 || ShapePolygon != 6 || ShapeText != 7 {
		t.Fatalf("ShapeKind ordinals changed")
	}
}

// TestDefaultMeasurer covers the CJK-aware fallback sizing.
func TestDefaultMeasurer(t *testing.T) {
	m := DefaultMeasurer{}
	ascii, ah := m.Measure("abcd", 14, false)
	cjk, ch := m.Measure("中文内容", 14, false)
	if ascii <= 0 || ah <= 0 || cjk <= 0 || ch <= 0 {
		t.Fatalf("measure must be positive: ascii=%v,%v cjk=%v,%v", ascii, ah, cjk, ch)
	}
	// Four CJK glyphs are full-width; four latin glyphs are roughly half.
	if cjk <= ascii {
		t.Fatalf("CJK text must measure wider than latin: cjk=%v ascii=%v", cjk, ascii)
	}
	bold, _ := m.Measure("abcd", 14, true)
	if bold <= ascii {
		t.Fatalf("bold must measure wider: bold=%v ascii=%v", bold, ascii)
	}
	_, two := m.Measure("a\nb", 14, false)
	_, one := m.Measure("a", 14, false)
	if two <= one {
		t.Fatalf("two lines must be taller than one: %v vs %v", two, one)
	}
	// Non-finite / non-positive font sizes must not produce garbage.
	for _, fs := range []float32{0, -3, float32(math.NaN()), float32(math.Inf(1))} {
		w, h := m.Measure("x", fs, false)
		if !finite(w) || !finite(h) || w <= 0 || h <= 0 {
			t.Fatalf("font size %v produced %v,%v", fs, w, h)
		}
	}
}

// TestLabelNormalisation covers quote stripping, <br> variants, entities and the
// rune clamp.
func TestLabelNormalisation(t *testing.T) {
	cases := []struct {
		in   string
		want []string
	}{
		{`"带引号的标签"`, []string{"带引号的标签"}},
		{"第一行<br>第二行", []string{"第一行", "第二行"}},
		{"第一行<br/>第二行<br />第三行", []string{"第一行", "第二行", "第三行"}},
		{"a &amp; b &lt;c&gt;", []string{"a & b <c>"}},
		{"#quot;x#quot;", []string{`"x"`}},
		{"  前后空格  ", []string{"前后空格"}},
		{"", []string{""}},
	}
	for _, c := range cases {
		got := labelLines(c.in)
		if len(got) != len(c.want) {
			t.Fatalf("labelLines(%q) = %q, want %q", c.in, got, c.want)
		}
		for i := range got {
			if got[i] != c.want[i] {
				t.Fatalf("labelLines(%q)[%d] = %q, want %q", c.in, i, got[i], c.want[i])
			}
		}
	}
	long := labelLines(strings.Repeat("字", maxLabelRunes+60))
	if len([]rune(strings.Join(long, ""))) > maxLabelRunes+1 {
		t.Fatalf("label was not clamped: %d runes", len([]rune(strings.Join(long, ""))))
	}
}

// ---------------------------------------------------------------------------
// dispatch / error cards
// ---------------------------------------------------------------------------

func TestLayoutDispatch(t *testing.T) {
	cases := []struct {
		name string
		src  string
		kind DiagramKind
		err  bool
	}{
		{"flowchart", "flowchart TD\n A-->B\n", KindFlowchart, false},
		{"graph", "graph LR\n A-->B\n", KindFlowchart, false},
		{"sequence", "sequenceDiagram\n A->>B: hi\n", KindSequence, false},
		{"state", "stateDiagram-v2\n [*] --> A\n", KindState, false},
		{"state-legacy", "stateDiagram\n [*] --> A\n A --> [*]\n", KindState, false},
		{"pie", "pie\n \"A\" : 1\n", KindPie, false},
		{"unknown", "gantt\n title x\n", KindUnknown, true},
		{"empty", "", KindUnknown, true},
		{"blank", "   \n\n\t\n", KindUnknown, true},
		{"init-directive", "%%{init: {'theme':'dark'}}%%\nflowchart TD\n A-->B\n", KindFlowchart, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			sc := Layout(c.src, 0, 14, DefaultMeasurer{})
			assertFiniteScene(t, sc)
			if sc.Kind != c.kind {
				t.Fatalf("kind = %v, want %v", sc.Kind, c.kind)
			}
			if got := sc.Err != ""; got != c.err {
				t.Fatalf("Err = %q, want error=%v", sc.Err, c.err)
			}
		})
	}
}

// TestErrorCardShape checks the error card uses the dedicated error roles and
// stays readable (title + detail text, bounded width).
func TestErrorCardShape(t *testing.T) {
	for _, src := range []string{"gantt\n title x\n", "", "pie\n nothing here\n"} {
		sc := Layout(src, 0, 14, DefaultMeasurer{})
		assertFiniteScene(t, sc)
		if sc.Err == "" {
			t.Fatalf("expected Err for %q", src)
		}
		if firstPrimIndex(sc, func(p Primitive) bool { return p.FillRole == RoleErrorFill }) < 0 {
			t.Fatalf("missing RoleErrorFill card for %q", src)
		}
		if firstPrimIndex(sc, func(p Primitive) bool { return p.StrokeRole == RoleErrorStroke }) < 0 {
			t.Fatalf("missing RoleErrorStroke card for %q", src)
		}
		if len(textsOf(sc, RoleErrorText)) == 0 {
			t.Fatalf("missing RoleErrorText for %q", src)
		}
		if sc.Width > 460 {
			t.Fatalf("error card too wide: %v", sc.Width)
		}
	}
}

// TestSyntaxErrorCardKeepsScene verifies a malformed flowchart still yields a
// sized, finite scene with an explanation.
func TestSyntaxErrorCardKeepsScene(t *testing.T) {
	sc := Layout("flowchart TD\n  --> ???\n", 320, 14, DefaultMeasurer{})
	assertFiniteScene(t, sc)
	if sc.Err == "" {
		t.Fatal("expected a syntax error")
	}
	if sc.Kind != KindFlowchart {
		t.Fatalf("kind = %v, want flowchart", sc.Kind)
	}
	if sc.Width > 320 {
		t.Fatalf("error card ignored maxWidth: %v", sc.Width)
	}
}

// TestSafetyLimits covers the node/edge ceilings.
func TestSafetyLimits(t *testing.T) {
	var b strings.Builder
	b.WriteString("flowchart TD\n")
	b.WriteString("  N0")
	for i := 1; i <= maxNodes; i++ {
		b.WriteString(" --> N")
		b.WriteString(itoa(i))
	}
	sc := Layout(b.String(), 0, 14, DefaultMeasurer{})
	assertFiniteScene(t, sc)
	if sc.Err == "" {
		t.Fatalf("expected node-limit error for %d nodes", maxNodes+1)
	}

	// Multi-source lines explode the edge count without exceeding the node limit.
	b.Reset()
	b.WriteString("flowchart LR\n")
	for i := 0; i < 50; i++ {
		b.WriteString("S")
		b.WriteString(itoa(i))
		if i < 49 {
			b.WriteString(" & ")
		}
	}
	b.WriteString(" --> T0\n")
	for i := 1; i <= 45; i++ {
		b.WriteString("S0")
		for j := 1; j < 50; j++ {
			b.WriteString(" & S")
			b.WriteString(itoa(j))
		}
		b.WriteString(" --> T")
		b.WriteString(itoa(i))
		b.WriteString("\n")
	}
	sc = Layout(b.String(), 0, 14, DefaultMeasurer{})
	assertFiniteScene(t, sc)
	if sc.Err == "" {
		t.Fatal("expected edge-limit error")
	}
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var buf [8]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return string(buf[i:])
}

// ---------------------------------------------------------------------------
// flowchart
// ---------------------------------------------------------------------------

// TestFlowchartNodeShapes covers every documented silhouette plus quoted and
// multi-line labels.
func TestFlowchartNodeShapes(t *testing.T) {
	src := `flowchart TD
  R[矩形]
  Q(圆角)
  S([胶囊])
  D{菱形判断}
  C((圆形))
  Y[(圆柱)]
  P["含空格/中文(说明)"]
  M[第一行<br/>第二行]
  R --> Q
`
	g, err := parseFlowchart(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parseFlowchart: %v", err)
	}
	want := map[string]nodeShape{
		"R": nsRect, "Q": nsRound, "S": nsStadium, "D": nsDiamond,
		"C": nsCircle, "Y": nsCylinder, "P": nsRect, "M": nsRect,
	}
	for id, shape := range want {
		nd := g.byID[id]
		if nd == nil {
			t.Fatalf("missing node %q", id)
		}
		if nd.shape != shape {
			t.Fatalf("node %q shape = %d, want %d", id, nd.shape, shape)
		}
		if nd.w <= 0 || nd.h <= 0 {
			t.Fatalf("node %q has no size", id)
		}
	}
	if got := g.byID["P"].label; got != "含空格/中文(说明)" {
		t.Fatalf("quoted label = %q", got)
	}
	if got := g.byID["M"].label; got != "第一行\n第二行" {
		t.Fatalf("<br> label = %q", got)
	}

	// Multi-line labels emit one text primitive per line inside the node box.
	sc := Layout(src, 0, 14, DefaultMeasurer{})
	assertFiniteScene(t, sc)
	if !containsString(textsOf(sc, RoleNodeText), "第一行") || !containsString(textsOf(sc, RoleNodeText), "第二行") {
		t.Fatalf("multi-line label not split: %v", textsOf(sc, RoleNodeText))
	}
}

// TestFlowchartEdgeSyntax covers the arrow grammar, both label forms, chains and
// multi-source / multi-target fan-out.
func TestFlowchartEdgeSyntax(t *testing.T) {
	cases := []struct {
		name string
		src  string
		want int // expected number of edges
		chk  func(t *testing.T, e *gedge)
	}{
		{"solid-arrow", "flowchart TD\n A --> B\n", 1, func(t *testing.T, e *gedge) {
			if e.spec.end != markArrow || e.spec.dashed || e.spec.thick {
				t.Fatalf("unexpected spec %+v", e.spec)
			}
		}},
		{"solid-line", "flowchart TD\n A --- B\n", 1, func(t *testing.T, e *gedge) {
			if e.spec.end != markNone || e.spec.dashed {
				t.Fatalf("unexpected spec %+v", e.spec)
			}
		}},
		{"dashed-arrow", "flowchart TD\n A -.-> B\n", 1, func(t *testing.T, e *gedge) {
			if e.spec.end != markArrow || !e.spec.dashed {
				t.Fatalf("unexpected spec %+v", e.spec)
			}
		}},
		{"dashed-line", "flowchart TD\n A -.- B\n", 1, func(t *testing.T, e *gedge) {
			if e.spec.end != markNone || !e.spec.dashed {
				t.Fatalf("unexpected spec %+v", e.spec)
			}
		}},
		{"thick-arrow", "flowchart TD\n A ==> B\n", 1, func(t *testing.T, e *gedge) {
			if e.spec.end != markArrow || !e.spec.thick {
				t.Fatalf("unexpected spec %+v", e.spec)
			}
		}},
		{"thick-line", "flowchart TD\n A === B\n", 1, func(t *testing.T, e *gedge) {
			if e.spec.end != markNone || !e.spec.thick {
				t.Fatalf("unexpected spec %+v", e.spec)
			}
		}},
		{"bidirectional", "flowchart TD\n A <--> B\n", 1, func(t *testing.T, e *gedge) {
			if e.spec.start != markArrow || e.spec.end != markArrow {
				t.Fatalf("unexpected spec %+v", e.spec)
			}
		}},
		{"pipe-label", "flowchart TD\n A -->|是| B\n", 1, func(t *testing.T, e *gedge) {
			if e.label != "是" {
				t.Fatalf("label = %q", e.label)
			}
		}},
		{"inline-label", "flowchart TD\n A -- 是 --> B\n", 1, func(t *testing.T, e *gedge) {
			if e.label != "是" {
				t.Fatalf("label = %q", e.label)
			}
		}},
		{"dashed-inline-label", "flowchart TD\n A -. 稍后 .-> B\n", 1, func(t *testing.T, e *gedge) {
			if e.label != "稍后" || !e.spec.dashed || e.spec.end != markArrow {
				t.Fatalf("unexpected spec %+v", e.spec)
			}
		}},
		{"thick-inline-label", "flowchart TD\n A == 强调 ==> B\n", 1, func(t *testing.T, e *gedge) {
			if e.label != "强调" || !e.spec.thick || e.spec.end != markArrow {
				t.Fatalf("unexpected spec %+v", e.spec)
			}
		}},
		{"chain", "flowchart TD\n A --> B --> C\n", 2, nil},
		{"fan-out", "flowchart TD\n A & B --> C\n", 2, nil},
		{"fan-in", "flowchart TD\n A --> B & C\n", 2, nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			g, err := parseFlowchart(c.src, DefaultMeasurer{}, 14)
			if err != nil {
				t.Fatalf("parse: %v", err)
			}
			if len(g.edges) != c.want {
				t.Fatalf("edges = %d, want %d", len(g.edges), c.want)
			}
			if c.chk != nil {
				c.chk(t, g.edges[0])
			}
			assertFiniteScene(t, renderGraph(g, KindFlowchart, DefaultMeasurer{}, 14))
		})
	}
}

// TestFlowchartDirections covers TD/TB/LR/RL/BT orientation of the rank axis.
func TestFlowchartDirections(t *testing.T) {
	src := "flowchart %s\n A --> B --> C\n"
	for _, dir := range []string{"TD", "TB", "LR", "RL", "BT"} {
		g, err := parseFlowchart("flowchart "+dir+"\n A --> B --> C\n", DefaultMeasurer{}, 14)
		if err != nil {
			t.Fatalf("%s: %v", dir, err)
		}
		a, b, c := g.byID["A"], g.byID["B"], g.byID["C"]
		horizontal := dir == "LR" || dir == "RL"
		if horizontal {
			if !(a.cx < b.cx && b.cx < c.cx) && !(a.cx > b.cx && b.cx > c.cx) {
				t.Fatalf("%s: rank axis must be monotonic in x: %.1f %.1f %.1f", dir, a.cx, b.cx, c.cx)
			}
			if dir == "LR" && !(a.cx < b.cx && b.cx < c.cx) {
				t.Fatalf("LR must run left to right: %.1f %.1f %.1f", a.cx, b.cx, c.cx)
			}
			if dir == "RL" && !(a.cx > b.cx && b.cx > c.cx) {
				t.Fatalf("RL must run right to left: %.1f %.1f %.1f", a.cx, b.cx, c.cx)
			}
		} else {
			if dir == "BT" && !(a.cy > b.cy && b.cy > c.cy) {
				t.Fatalf("BT must run bottom to top: %.1f %.1f %.1f", a.cy, b.cy, c.cy)
			}
			if (dir == "TD" || dir == "TB") && !(a.cy < b.cy && b.cy < c.cy) {
				t.Fatalf("%s must run top to bottom: %.1f %.1f %.1f", dir, a.cy, b.cy, c.cy)
			}
		}
		_ = src
	}
}

// TestFlowchartNoNodeOverlap is the layout invariant: whatever the direction,
// shape mix, CJK labels or cycles, node boxes never intersect.
func TestFlowchartNoNodeOverlap(t *testing.T) {
	sources := map[string]string{
		"td-cycle": `flowchart TD
  A[开始] --> B{判断}
  B -->|是| C[处理数据并写回结果]
  B -->|否| D((结束))
  C --> E[(数据库)]
  E --> B
  C --> D
  A --> C
  E --> A
`,
		"lr-dense": `graph LR
  需求 --> 设计 --> 开发 --> 测试 --> 发布
  测试 --> 开发
  发布 --> 需求
  设计 --> 测试
  开发 --> 发布
`,
		"rl-cjk": `flowchart RL
  甲[第一步] --> 乙[第二步]
  乙 --> 丙[第三步]
  丙 --> 甲
  丁[孤立节点] 
`,
		"bt-shapes": `flowchart BT
  A([胶囊]) --> B((圆形))
  B --> C{菱形}
  C --> D[(圆柱)]
  D --> A
`,
		"subgraphs": `flowchart TD
  A[入口] --> B[步骤一]
  subgraph 左组 [左侧分组]
    B --> C[步骤二]
    C --> D[步骤三]
  end
  subgraph 右组 [右侧分组]
    B --> E[步骤四]
    E --> F[步骤五]
  end
  D --> G[汇总]
  F --> G
`,
	}
	for name, src := range sources {
		t.Run(name, func(t *testing.T) {
			g, err := parseFlowchart(src, DefaultMeasurer{}, 14)
			if err != nil {
				t.Fatalf("parse: %v", err)
			}
			assertNoNodeOverlap(t, g)
			sc := renderGraph(g, KindFlowchart, DefaultMeasurer{}, 14)
			assertFiniteScene(t, sc)
		})
	}
}

// TestFlowchartSelfLoopAndParallelEdges makes sure degenerate edges still render.
func TestFlowchartSelfLoopAndParallelEdges(t *testing.T) {
	src := "flowchart TD\n A[自环] --> A\n A -->|一次| B\n A -->|二次| B\n"
	g, err := parseFlowchart(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(g.edges) != 3 {
		t.Fatalf("edges = %d, want 3", len(g.edges))
	}
	sc := renderGraph(g, KindFlowchart, DefaultMeasurer{}, 14)
	assertFiniteScene(t, sc)
	if firstPrimIndex(sc, func(p Primitive) bool { return p.Kind == ShapePolyline }) < 0 {
		t.Fatal("no edge polyline emitted")
	}
	if labels := textsOf(sc, RoleEdgeLabelText); !containsString(labels, "一次") || !containsString(labels, "二次") {
		t.Fatalf("edge labels missing: %v", labels)
	}
}

// TestFlowchartSubgraphLayerOrder pins the documented paint order: subgraph
// background, then edges, then edge labels, then nodes.
func TestFlowchartSubgraphLayerOrder(t *testing.T) {
	src := `flowchart TD
  A[入口] --> B[处理]
  subgraph 分组 [子流程]
    B --> C[完成]
  end
`
	sc := Layout(src, 0, 14, DefaultMeasurer{})
	assertFiniteScene(t, sc)
	clusterIdx := firstPrimIndex(sc, func(p Primitive) bool {
		return p.Kind == ShapeRoundRect && p.FillRole == RoleSubgraphFill
	})
	edgeIdx := firstPrimIndex(sc, func(p Primitive) bool { return p.Kind == ShapePolyline })
	labelIdx := firstPrimIndex(sc, func(p Primitive) bool { return p.FillRole == RoleEdgeLabelBg })
	nodeIdx := firstPrimIndex(sc, func(p Primitive) bool {
		return (p.Kind == ShapeRect || p.Kind == ShapeRoundRect) && p.FillRole == RoleNodeFill
	})
	if clusterIdx < 0 || edgeIdx < 0 || nodeIdx < 0 {
		t.Fatalf("missing layer: cluster=%d edge=%d node=%d", clusterIdx, edgeIdx, nodeIdx)
	}
	if !(clusterIdx < edgeIdx && edgeIdx < nodeIdx) {
		t.Fatalf("paint order must be cluster(%d) < edge(%d) < node(%d)", clusterIdx, edgeIdx, nodeIdx)
	}
	if labelIdx >= 0 && !(edgeIdx < labelIdx && labelIdx < nodeIdx) {
		t.Fatalf("edge label(%d) must sit between edges(%d) and nodes(%d)", labelIdx, edgeIdx, nodeIdx)
	}
	if !containsString(textsOf(sc, RoleSubgraphTitle), "子流程") {
		t.Fatalf("subgraph title missing: %v", textsOf(sc, RoleSubgraphTitle))
	}
}

// TestFlowchartEdgeClipping verifies edge endpoints land on the node silhouette
// rather than in its centre.
func TestFlowchartEdgeClipping(t *testing.T) {
	src := "flowchart TD\n A[起点] --> B[终点]\n B --> C[第三步]\n"
	g, err := parseFlowchart(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	for _, e := range g.edges {
		pts := edgePoints(e)
		if len(pts) < 2 {
			t.Fatalf("edge %s->%s has no path", e.from.id, e.to.id)
		}
		checkOnBoundary := func(nd *gnode, p [2]float32) {
			t.Helper()
			if nd.shape != nsRect && nd.shape != nsRound {
				return
			}
			dx := math.Abs(float64(p[0] - nd.cx))
			dy := math.Abs(float64(p[1] - nd.cy))
			hw := float64(nd.w) / 2
			hh := float64(nd.h) / 2
			onX := math.Abs(dx-hw) <= 1.6 && dy <= hh+1.6
			onY := math.Abs(dy-hh) <= 1.6 && dx <= hw+1.6
			if !onX && !onY {
				t.Fatalf("edge endpoint (%.2f,%.2f) is not on %q boundary (hw=%.2f hh=%.2f dx=%.2f dy=%.2f)",
					p[0], p[1], nd.id, hw, hh, dx, dy)
			}
		}
		checkOnBoundary(e.from, pts[0])
		checkOnBoundary(e.to, pts[len(pts)-1])
	}
}

// TestFlowchartIgnoresDirectives makes sure cosmetic statements never break a
// render and never invent nodes.
func TestFlowchartIgnoresDirectives(t *testing.T) {
	src := `flowchart TD
  %% a comment
  A --> B
  classDef warn fill:#f96,stroke:#333
  class A warn
  style B fill:#bbf
  click A "https://example.com"
  linkStyle 0 stroke:#f00
  accTitle: 图表标题
  accDescr: 图表说明
`
	g, err := parseFlowchart(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(g.nodes) != 2 {
		t.Fatalf("nodes = %d, want 2: %v", len(g.nodes), g.nodes)
	}
	assertFiniteScene(t, renderGraph(g, KindFlowchart, DefaultMeasurer{}, 14))
}

// ---------------------------------------------------------------------------
// sequence diagram
// ---------------------------------------------------------------------------

func TestSequenceDiagram(t *testing.T) {
	src := `sequenceDiagram
  title 登录流程
  participant A as 客户端
  actor B as 用户
  A->>B: 请求验证码
  B-->>A: 返回验证码
  A->>A: 自检
  Note left of A: 左注记
  Note right of B: 右注记
  Note over A,B: 跨越注记
  alt 成功
    A->>B: ok
  else 失败
    A->>B: fail
  end
  loop 轮询
    A->>B: ping
  end
  par 并行一
    A->>B: p1
  and 并行二
    B->>A: p2
  end
`
	lay, err := layoutSequence(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("layoutSequence: %v", err)
	}
	if len(lay.participants) != 2 {
		t.Fatalf("participants = %d, want 2", len(lay.participants))
	}
	if lay.participants[0].label != "客户端" || lay.participants[1].label != "用户" {
		t.Fatalf("participant labels = %q / %q", lay.participants[0].label, lay.participants[1].label)
	}
	if !lay.participants[1].actor {
		t.Fatal("B must be an actor")
	}
	if lay.title == "" {
		t.Fatal("title not captured")
	}

	// Message rows must be strictly increasing in y.
	last := float32(-1)
	messages, selfLoops := 0, 0
	for _, ev := range lay.events {
		if ev.kind != seqEventMessage {
			continue
		}
		messages++
		if ev.y <= last {
			t.Fatalf("message y not strictly increasing: %v after %v", ev.y, last)
		}
		last = ev.y
		if ev.from == ev.to {
			selfLoops++
		}
	}
	if messages < 8 {
		t.Fatalf("messages = %d, want at least 8", messages)
	}
	if selfLoops != 1 {
		t.Fatalf("self loops = %d, want 1", selfLoops)
	}
	if len(lay.frames) < 3 {
		t.Fatalf("frames = %d, want at least 3 (alt/loop/par)", len(lay.frames))
	}
	notes := 0
	for _, ev := range lay.events {
		if ev.kind == seqEventNote {
			notes++
			if ev.nw <= 0 || ev.nh <= 0 {
				t.Fatalf("note has no box: %+v", ev)
			}
		}
	}
	if notes != 3 {
		t.Fatalf("notes = %d, want 3", notes)
	}

	sc := renderSequence(lay, DefaultMeasurer{}, 14)
	finalizeScene(&sc)
	assertFiniteScene(t, sc)

	// Every lifeline sits exactly on its participant's centre column. The scene
	// was normalised, so compare against a single common x offset.
	var lifelineX []float32
	for _, p := range sc.Primitives {
		if p.Kind != ShapeLine || p.StrokeRole != RoleLifeline {
			continue
		}
		if math.Abs(float64(p.X-p.W)) > 0.001 {
			t.Fatalf("lifeline is not vertical: x=%.2f..%.2f", p.X, p.W)
		}
		lifelineX = append(lifelineX, p.X)
	}
	if len(lifelineX) != len(lay.participants) {
		t.Fatalf("lifelines = %d, want %d", len(lifelineX), len(lay.participants))
	}
	offset := lifelineX[0] - lay.participants[0].cx
	for i, part := range lay.participants {
		if got := lifelineX[i] - part.cx; math.Abs(float64(got-offset)) > 0.001 {
			t.Fatalf("lifeline %d off centre by %.3f (offset %.3f)", i, got, offset)
		}
	}

	// Top and bottom participant boxes both exist.
	boxes := 0
	for _, p := range sc.Primitives {
		if p.Kind == ShapeRoundRect && p.FillRole == RoleNodeFill {
			boxes++
		}
	}
	if boxes < 2*len(lay.participants) {
		t.Fatalf("participant boxes = %d, want %d", boxes, 2*len(lay.participants))
	}
}

// TestSequenceArrowVariants covers every supported message arrow.
func TestSequenceArrowVariants(t *testing.T) {
	src := `sequenceDiagram
  A->>B: solid arrow
  A-->>B: dashed arrow
  A->B: solid line
  A-->B: dashed line
  A-xB: cross
  A--xB: dashed cross
  A-)B: async
  A--)B: dashed async
`
	lay, err := layoutSequence(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("layout: %v", err)
	}
	msg := 0
	styles := map[string]bool{}
	for _, ev := range lay.events {
		if ev.kind == seqEventMessage {
			msg++
			styles[ev.label] = true
			if ev.spec.end == markNone {
				t.Fatalf("message %q has no endpoint mark", ev.label)
			}
		}
	}
	if msg != 8 {
		t.Fatalf("messages = %d, want 8", msg)
	}
	for _, want := range []string{"solid arrow", "dashed arrow", "solid line", "dashed line", "cross", "dashed cross", "async", "dashed async"} {
		if !styles[want] {
			t.Fatalf("missing message %q", want)
		}
	}
	dashed := 0
	for _, ev := range lay.events {
		if ev.kind == seqEventMessage && ev.spec.dashed {
			dashed++
		}
	}
	if dashed != 4 {
		t.Fatalf("dashed messages = %d, want 4", dashed)
	}
	sc := renderSequence(lay, DefaultMeasurer{}, 14)
	finalizeScene(&sc)
	assertFiniteScene(t, sc)
}

// TestSequenceImplicitParticipants covers actors/participants declared only by
// their first message.
func TestSequenceImplicitParticipants(t *testing.T) {
	src := "sequenceDiagram\n  Alice->>Bob: 你好\n  Bob->>Carol: 转发\n"
	lay, err := layoutSequence(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("layout: %v", err)
	}
	if len(lay.participants) != 3 {
		t.Fatalf("participants = %d, want 3", len(lay.participants))
	}
	if lay.participants[0].id != "Alice" || lay.participants[2].id != "Carol" {
		t.Fatalf("unexpected participant order: %v", lay.participants)
	}
}

// TestSequenceEmptyFails ensures a header-only sequence diagram reports an error
// instead of emitting an empty scene.
func TestSequenceEmptyFails(t *testing.T) {
	sc := Layout("sequenceDiagram\n", 0, 14, DefaultMeasurer{})
	assertFiniteScene(t, sc)
	if sc.Err == "" {
		t.Fatal("expected an error for a participant-less sequence diagram")
	}
}

// ---------------------------------------------------------------------------
// state diagram
// ---------------------------------------------------------------------------

func TestStateDiagram(t *testing.T) {
	src := `stateDiagram-v2
  [*] --> Idle
  Idle --> Active : 启动
  state Active {
    [*] --> Running
    Running --> Paused : 暂停
    Paused --> Running : 恢复
    Paused --> [*]
  }
  Active --> Idle : 停止
  state "中文名" as Named
  Active --> Named
  Named --> [*]
`
	g, err := parseState(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parseState: %v", err)
	}
	start := g.byID[stateStartID]
	if start == nil || start.shape != nsPoint {
		t.Fatalf("missing start marker: %+v", start)
	}
	end := g.byID[stateEndID]
	if end == nil || end.shape != nsEnd {
		t.Fatalf("missing end marker: %+v", end)
	}
	active := g.byID["Active"]
	if active == nil || active.shape != nsComposite {
		t.Fatalf("composite state missing: %+v", active)
	}
	if len(active.inner) == 0 || active.innerW <= 0 || active.innerH <= 0 {
		t.Fatalf("composite state has no inner diagram: %d/%v/%v", len(active.inner), active.innerW, active.innerH)
	}
	if active.w <= active.innerW || active.h <= active.innerH {
		t.Fatalf("composite box must contain its inner diagram: %.1fx%.1f vs %.1fx%.1f",
			active.w, active.h, active.innerW, active.innerH)
	}
	if named := g.byID["Named"]; named == nil || named.label != "中文名" {
		t.Fatalf("quoted state label not applied: %+v", named)
	}
	if idle := g.byID["Idle"]; idle == nil || idle.shape != nsRound {
		t.Fatalf("plain state must be rounded: %+v", idle)
	}
	// Idle -> Active carries its transition text.
	found := false
	for _, e := range g.edges {
		if e.from.id == "Idle" && e.to.id == "Active" && e.label == "启动" {
			found = true
		}
	}
	if !found {
		t.Fatal("transition label 启动 not captured")
	}
	assertNoNodeOverlap(t, g)

	sc := Layout(src, 0, 14, DefaultMeasurer{})
	assertFiniteScene(t, sc)
	if sc.Kind != KindState {
		t.Fatalf("kind = %v", sc.Kind)
	}
	if !containsString(textsOf(sc, RoleSubgraphTitle), "Active") {
		t.Fatalf("composite title missing: %v", textsOf(sc, RoleSubgraphTitle))
	}
	if !containsString(textsOf(sc, RoleEdgeLabelText), "暂停") {
		t.Fatalf("transition label missing: %v", textsOf(sc, RoleEdgeLabelText))
	}
}

// TestStateDiagramDirectionsAndCleanup covers direction keywords, notes and
// comments.
func TestStateDiagramDirectionsAndCleanup(t *testing.T) {
	src := `stateDiagram
  direction LR
  %% comment
  note left of A
    multi line note
  end note
  [*] --> A
  A --> B : 事件
  A : 状态描述
  B --> [*]
`
	g, err := parseState(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	a, b := g.byID["A"], g.byID["B"]
	if a == nil || b == nil {
		t.Fatalf("states missing: %v", g.byID)
	}
	if !(a.cx < b.cx) {
		t.Fatalf("direction LR must place A left of B: %.1f vs %.1f", a.cx, b.cx)
	}
	if a.label != "状态描述" {
		t.Fatalf("state description not applied: %q", a.label)
	}
	assertFiniteScene(t, renderGraph(g, KindState, DefaultMeasurer{}, 14))
}

// TestStateDiagramEmptyFails reports an error for a header-only state diagram.
func TestStateDiagramEmptyFails(t *testing.T) {
	sc := Layout("stateDiagram-v2\n", 0, 14, DefaultMeasurer{})
	assertFiniteScene(t, sc)
	if sc.Err == "" {
		t.Fatal("expected an error for an empty state diagram")
	}
}

// ---------------------------------------------------------------------------
// pie chart
// ---------------------------------------------------------------------------

func TestPieChart(t *testing.T) {
	src := `pie showData
  title 编程语言占比
  "Go" : 45
  "Rust" : 30
  "TypeScript" : 25
`
	sc, slices, err := layoutPie(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("layoutPie: %v", err)
	}
	if len(slices) != 3 {
		t.Fatalf("slices = %d, want 3", len(slices))
	}
	sum := 0.0
	for _, s := range slices {
		if s.pct <= 0 {
			t.Fatalf("slice %q has no share", s.label)
		}
		sum += s.pct
	}
	if math.Abs(sum-100) > 1e-6 {
		t.Fatalf("percentages sum to %v, want 100", sum)
	}
	if pcts := []float64{slices[0].pct, slices[1].pct, slices[2].pct}; pcts[0] != 45 || pcts[1] != 30 || pcts[2] != 25 {
		t.Fatalf("unexpected shares: %v", pcts)
	}

	finalizeScene(&sc)
	assertFiniteScene(t, sc)

	// One closed pie polygon per declared slice, cycling through RolePie1..8.
	polygons := 0
	for _, p := range sc.Primitives {
		if p.Kind != ShapePolygon {
			continue
		}
		if p.FillRole < RolePie1 || p.FillRole > RolePie8 {
			continue
		}
		polygons++
		if len(p.Points) < 4 {
			t.Fatalf("pie polygon has only %d points", len(p.Points))
		}
		first, last := p.Points[0], p.Points[len(p.Points)-1]
		if first != last {
			t.Fatalf("pie polygon is not closed: %v != %v", first, last)
		}
		// The centre point must coincide with the fan origin (first point).
		cx, cy := first[0], first[1]
		if math.Abs(float64(p.Points[1][0]-cx)) > float64(pieRadius)+1 || math.Abs(float64(p.Points[1][1]-cy)) > float64(pieRadius)+1 {
			t.Fatalf("pie polygon does not start at the centre: %v", p.Points[1])
		}
	}
	if polygons != len(slices) {
		t.Fatalf("pie polygons = %d, want %d", polygons, len(slices))
	}

	// Legend: labels, percentage text and the raw value (showData).
	labels := textsOf(sc, RoleNodeText)
	if !containsString(labels, "Go") || !containsString(labels, "TypeScript") {
		t.Fatalf("legend labels missing: %v", labels)
	}
	values := textsOf(sc, RoleEdgeLabelText)
	if !anyContains(values, "45.0%") {
		t.Fatalf("legend percentage missing: %v", values)
	}
	if !anyContains(values, "45  45.0%") {
		t.Fatalf("showData value missing: %v", values)
	}
	if !containsString(labels, "编程语言占比") {
		t.Fatalf("title missing: %v", labels)
	}
}

// TestPiePercentagesRoundTo100 checks the largest-remainder distribution keeps
// the printed shares summing to exactly 100.0 even for awkward fractions.
func TestPiePercentagesRoundTo100(t *testing.T) {
	inputs := [][]float64{
		{1, 1, 1},
		{1, 2, 3, 4, 5, 6, 7},
		{0.1, 0.2, 99.7},
		{33.3, 33.3, 33.4},
		{1, 1, 1, 1, 1, 1, 1, 1, 1},
	}
	for _, vals := range inputs {
		slices := make([]pieSlice, len(vals))
		for i, v := range vals {
			slices[i] = pieSlice{label: itoa(i), value: v}
		}
		pcts := piePercentages(slices)
		sum := 0.0
		for i, p := range pcts {
			if p <= 0 {
				t.Fatalf("share %d for %v is not positive: %v", i, vals, p)
			}
			sum += p
		}
		if math.Abs(sum-100) > 1e-9 {
			t.Fatalf("%v produced shares summing to %v", vals, sum)
		}
	}
}

// TestPieInvalidData covers the "no usable data" path.
func TestPieInvalidData(t *testing.T) {
	for _, src := range []string{
		"pie\n",
		"pie\n  \"零\" : 0\n  \"负\" : -5\n  \"文字\" : abc\n",
	} {
		sc := Layout(src, 0, 14, DefaultMeasurer{})
		assertFiniteScene(t, sc)
		if sc.Err == "" {
			t.Fatalf("expected an error for %q", src)
		}
		if sc.Kind != KindPie {
			t.Fatalf("kind = %v, want pie", sc.Kind)
		}
	}

	// Bad rows are skipped, good rows still render.
	sc, slices, err := layoutPie("pie\n  \"有效\" : 3\n  \"无效\" : abc\n", DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("layoutPie: %v", err)
	}
	if len(slices) != 1 || slices[0].label != "有效" {
		t.Fatalf("unexpected slices: %v", slices)
	}
	if slices[0].pct != 100 {
		t.Fatalf("single slice share = %v, want 100", slices[0].pct)
	}
	finalizeScene(&sc)
	assertFiniteScene(t, sc)
}

// ---------------------------------------------------------------------------
// sizing / robustness
// ---------------------------------------------------------------------------

// TestMaxWidthFit verifies uniform down-scaling and aspect preservation.
func TestMaxWidthFit(t *testing.T) {
	src := "flowchart LR\n N0-->N1-->N2-->N3-->N4-->N5-->N6-->N7-->N8\n"
	natural := Layout(src, 0, 14, DefaultMeasurer{})
	fitted := Layout(src, 320, 14, DefaultMeasurer{})
	assertFiniteScene(t, natural)
	assertFiniteScene(t, fitted)
	if natural.Width <= 320 {
		t.Fatalf("fixture is not wide enough to exercise fitting: %v", natural.Width)
	}
	if fitted.Width > 320.001 {
		t.Fatalf("fitted width = %v, want <= 320", fitted.Width)
	}
	ratioNatural := float64(natural.Height / natural.Width)
	ratioFitted := float64(fitted.Height / fitted.Width)
	if math.Abs(ratioNatural-ratioFitted) > 0.01 {
		t.Fatalf("aspect ratio changed: %v -> %v", ratioNatural, ratioFitted)
	}
	if len(fitted.Primitives) != len(natural.Primitives) {
		t.Fatalf("scaling changed the primitive count: %d -> %d", len(natural.Primitives), len(fitted.Primitives))
	}
}

// TestCustomMeasurer verifies the injected measurer drives the geometry.
func TestCustomMeasurer(t *testing.T) {
	narrow := fixedMeasurer{w: 6, h: 12}
	wide := fixedMeasurer{w: 90, h: 12}
	a := Layout("flowchart TD\n A[标签] --> B\n", 0, 14, narrow)
	b := Layout("flowchart TD\n A[标签] --> B\n", 0, 14, wide)
	assertFiniteScene(t, a)
	assertFiniteScene(t, b)
	if b.Width <= a.Width {
		t.Fatalf("a wider measurer must widen the scene: %v vs %v", b.Width, a.Width)
	}
}

type fixedMeasurer struct{ w, h float32 }

func (f fixedMeasurer) Measure(text string, _ float32, _ bool) (float32, float32) {
	lines := float32(1 + strings.Count(text, "\n"))
	return f.w * float32(len([]rune(text))), f.h * lines
}

// TestLayoutIsDeterministic pins the absence of map-iteration nondeterminism.
func TestLayoutIsDeterministic(t *testing.T) {
	src := `flowchart TD
  A --> B
  A --> C
  B --> D
  C --> D
  D --> E
  subgraph 组 [分组]
    C --> F
    F --> E
  end
`
	first := Layout(src, 0, 14, DefaultMeasurer{})
	for i := 0; i < 5; i++ {
		next := Layout(src, 0, 14, DefaultMeasurer{})
		if next.Width != first.Width || next.Height != first.Height || len(next.Primitives) != len(first.Primitives) {
			t.Fatalf("run %d differs: %vx%v/%d vs %vx%v/%d", i,
				next.Width, next.Height, len(next.Primitives),
				first.Width, first.Height, len(first.Primitives))
		}
		for j := range first.Primitives {
			a, b := next.Primitives[j], first.Primitives[j]
			if a.X != b.X || a.Y != b.Y || a.W != b.W || a.H != b.H || a.Text != b.Text ||
				a.Kind != b.Kind || len(a.Points) != len(b.Points) {
				t.Fatalf("run %d primitive %d differs", i, j)
			}
		}
	}
}

// TestLayoutToleratesGarbage feeds half-broken sources and only requires a
// finite, sized scene: no panic, no NaN.
func TestLayoutToleratesGarbage(t *testing.T) {
	sources := []string{
		"flowchart TD\n subgraph\n end\n end\n end\n",
		"flowchart TD\n A[\n",
		"flowchart TD\n A -->|\n",
		"flowchart TD\n A & & B --> C\n",
		"flowchart\n",
		"graph\n A\n",
		"sequenceDiagram\n A->>B\n",
		"sequenceDiagram\n alt\n end\n",
		"sequenceDiagram\n end\n else\n",
		"stateDiagram-v2\n -->\n",
		"stateDiagram-v2\n state {\n}\n",
		"stateDiagram-v2\n A --> B : \n",
		"pie\n : 1\n",
		"pie showData title\n",
		"\"\"\"\n",
		"%%{init: {}}%%\n",
	}
	for _, src := range sources {
		sc := Layout(src, 400, 14, DefaultMeasurer{})
		assertFiniteScene(t, sc)
	}
}

// TestSceneTextNeverEmpty pins the renderer-friendly guarantee that every text
// primitive carries a string.
func TestSceneTextNeverEmpty(t *testing.T) {
	sources := []string{
		"flowchart TD\n A[空<br>] --> B\n",
		"flowchart TD\n A[\"\"] --> B\n",
		"pie\n \"\" : 1\n",
	}
	for _, src := range sources {
		sc := Layout(src, 0, 14, DefaultMeasurer{})
		assertFiniteScene(t, sc)
	}
}

// TestNodeSpacingRespectsGap checks that neighbouring boxes in a layer keep the
// configured gap instead of merely not overlapping.
func TestNodeSpacingRespectsGap(t *testing.T) {
	g, err := parseFlowchart("flowchart TD\n A --> B & C & D & E\n", DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	rank1 := make([]*gnode, 0, 4)
	for _, nd := range g.nodes {
		if nd.rank == 1 {
			rank1 = append(rank1, nd)
		}
	}
	if len(rank1) != 4 {
		t.Fatalf("rank 1 has %d nodes, want 4", len(rank1))
	}
	for i := 0; i < len(rank1); i++ {
		for j := i + 1; j < len(rank1); j++ {
			gap := math.Abs(float64(rank1[i].cx-rank1[j].cx)) - float64(rank1[i].w+rank1[j].w)/2
			if gap < 8 {
				t.Fatalf("siblings %q/%q are only %.1fpx apart", rank1[i].id, rank1[j].id, gap)
			}
		}
	}
}

// TestFlowchartCircleAndCrossEnds covers the `--o` / `--x` decorations.
func TestFlowchartCircleAndCrossEnds(t *testing.T) {
	g, err := parseFlowchart("flowchart TD\n A --o B\n A --x C\n", DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(g.edges) != 2 {
		t.Fatalf("edges = %d, want 2", len(g.edges))
	}
	if g.edges[0].spec.end != markCircle {
		t.Fatalf("--o end mark = %d, want circle", g.edges[0].spec.end)
	}
	if g.edges[1].spec.end != markCross {
		t.Fatalf("--x end mark = %d, want cross", g.edges[1].spec.end)
	}
	sc := renderGraph(g, KindFlowchart, DefaultMeasurer{}, 14)
	finalizeScene(&sc)
	assertFiniteScene(t, sc)
	if firstPrimIndex(sc, func(p Primitive) bool { return p.Kind == ShapeCircle }) < 0 {
		t.Fatal("--o must emit a circle end mark")
	}
}

// TestFlowchartLongLabelWraps keeps a very long label inside its node instead of
// letting it stretch the diagram without bound.
func TestFlowchartLongLabelWraps(t *testing.T) {
	long := strings.Repeat("很长的标签内容", 30)
	src := "flowchart TD\n A[" + long + "] --> B[短]\n"
	g, err := parseFlowchart(src, DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	nd := g.byID["A"]
	if nd.w > 480.001 {
		t.Fatalf("node width %v exceeds the 480 cap", nd.w)
	}
	sc := renderGraph(g, KindFlowchart, DefaultMeasurer{}, 14)
	finalizeScene(&sc)
	assertFiniteScene(t, sc)
	lines := 0
	for _, p := range sc.Primitives {
		if p.Kind == ShapeText && p.TextRole == RoleNodeText && p.FontSize < 14.5 {
			lines++
		}
	}
	if lines < 2 {
		t.Fatalf("long label was not wrapped: %d lines", lines)
	}
}

// TestPieManySlices covers colour cycling past RolePie8.
func TestPieManySlices(t *testing.T) {
	var b strings.Builder
	b.WriteString("pie\n")
	for i := 0; i < 9; i++ {
		b.WriteString("  \"片")
		b.WriteString(itoa(i))
		b.WriteString("\" : ")
		b.WriteString(itoa(i + 1))
		b.WriteString("\n")
	}
	sc, slices, err := layoutPie(b.String(), DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("layoutPie: %v", err)
	}
	if len(slices) != 9 {
		t.Fatalf("slices = %d, want 9", len(slices))
	}
	finalizeScene(&sc)
	assertFiniteScene(t, sc)
	// The ninth slice must wrap back to RolePie1.
	if got := pieRole(8); got != RolePie1 {
		t.Fatalf("pieRole(8) = %d, want RolePie1", got)
	}
	sum := 0.0
	for _, s := range slices {
		sum += s.pct
	}
	if math.Abs(sum-100) > 1e-6 {
		t.Fatalf("shares sum to %v", sum)
	}
}

// TestFlowchartSpacedShapeLabel accepts `A [x]` as well as `A[x]`.
func TestFlowchartSpacedShapeLabel(t *testing.T) {
	g, err := parseFlowchart("flowchart TD\n A [带空格] --> B\n", DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if got := g.byID["A"].label; got != "带空格" {
		t.Fatalf("label = %q", got)
	}
}

// TestFlowchartSemicolonStatements covers statements packed on one line, which
// Mermaid allows and which must not split a quoted label.
func TestFlowchartSemicolonStatements(t *testing.T) {
	g, err := parseFlowchart("flowchart TD; A-->B; B-->C\n", DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(g.nodes) != 3 || len(g.edges) != 2 {
		t.Fatalf("nodes/edges = %d/%d, want 3/2", len(g.nodes), len(g.edges))
	}
	g, err = parseFlowchart("flowchart TD\n A[含;分号] --> B\n", DefaultMeasurer{}, 14)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if got := g.byID["A"].label; got != "含;分号" {
		t.Fatalf("quoted semicolon split the label: %q", got)
	}
	assertFiniteScene(t, renderGraph(g, KindFlowchart, DefaultMeasurer{}, 14))
}

// TestFlowchartStrokeStyles pins the emitted stroke styling: dashed edges carry
// Dashed=true and thick edges use a heavier StrokeWidth.
func TestFlowchartStrokeStyles(t *testing.T) {
	sc := Layout("flowchart TD\n A -.-> B\n C ==> D\n", 0, 14, DefaultMeasurer{})
	assertFiniteScene(t, sc)
	dashed, thick := 0, 0
	for _, p := range sc.Primitives {
		if p.Kind != ShapePolyline {
			continue
		}
		if p.Dashed {
			dashed++
		}
		if p.StrokeWidth >= 3 {
			thick++
		}
	}
	if dashed != 1 {
		t.Fatalf("dashed polylines = %d, want 1", dashed)
	}
	if thick != 1 {
		t.Fatalf("thick polylines = %d, want 1", thick)
	}
}
