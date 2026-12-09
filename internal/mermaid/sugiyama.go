package mermaid

import (
	"math"
	"sort"
	"strings"
)

// nodeShape is the internal node silhouette driving both sizing and painting.
type nodeShape uint8

const (
	nsRect nodeShape = iota
	nsRound
	nsStadium
	nsDiamond
	nsCircle
	nsCylinder
	nsPoint // state-diagram start marker: small filled circle
	nsEnd   // state-diagram end marker: double circle
	nsComposite
)

// gnode is one laid-out graph vertex. Dummies are virtual vertices inserted on
// long edges so the layout reserves a corridor for them.
type gnode struct {
	id    string
	label string
	shape nodeShape
	w, h  float32

	rank, order int
	cx, cy      float32

	dummy bool
	group int32

	// nsComposite carries a fully laid-out inner diagram.
	inner  []Primitive
	innerW float32
	innerH float32
}

// gedge is one connection. chain is filled by layoutNodes and lists every vertex
// the polyline passes through (endpoints plus dummies), ordered by rank.
type gedge struct {
	from, to *gnode
	label    string
	spec     linkSpec
	reversed bool
	chain    []*gnode

	// labelW/labelH are pre-measured by primeEdgeLabels so layoutNodes can
	// size the rank gap a label has to fit into.
	labelW, labelH float32

	// bow, nx, ny describe the symmetric offset of one member of a multi-edge
	// pair: the polyline apex moves bow pixels along the unit normal (nx, ny)
	// and the label capsule is pushed further out along the same normal.
	bow    float32
	nx, ny float32
}

// pairBow is the symmetric offset applied to each member of a multi-edge pair.
// A forward and a back edge between the same two nodes never share a stroke
// corridor, so both arrowheads and both label capsules stay visible.
const pairBow float32 = 18

// gcluster is a draggable group box (Mermaid subgraph or nested composite state).
type gcluster struct {
	title string
	depth int
	nodes []*gnode
}

// graph is a laid-out or to-be-laid-out diagram graph.
type graph struct {
	nodes    []*gnode
	byID     map[string]*gnode
	edges    []*gedge
	clusters []*gcluster
}

func newGraph() *graph { return &graph{byID: make(map[string]*gnode)} }

func (g *graph) addNode(nd *gnode) *gnode {
	if g.byID == nil {
		g.byID = make(map[string]*gnode)
	}
	g.nodes = append(g.nodes, nd)
	g.byID[nd.id] = nd
	return nd
}

func (g *graph) addEdge(from, to *gnode, spec linkSpec) *gedge {
	e := &gedge{from: from, to: to, spec: spec, label: spec.label}
	g.edges = append(g.edges, e)
	return e
}

// markStyle selects the decoration drawn at an edge endpoint.
type markStyle uint8

const (
	markNone markStyle = iota
	markArrow
	markCircle
	markCross
	markOpen
)

// linkSpec describes one arrow: endpoint decorations, stroke style and label.
type linkSpec struct {
	start  markStyle
	end    markStyle
	dashed bool
	thick  bool
	label  string
}

// direction is the flowchart / state flow direction keyword.
type direction uint8

const (
	dirTD direction = iota
	dirBT
	dirLR
	dirRL
)

func (d direction) horizontal() bool { return d == dirLR || d == dirRL }
func (d direction) reversed() bool   { return d == dirBT || d == dirRL }

// layoutOpts tunes the Sugiyama pass.
type layoutOpts struct {
	horizontal bool
	// reverse mirrors the diagram along its main axis (Mermaid's BT and RL).
	reverse  bool
	crossGap float32
	rankGap  float32
}

// Node sizing constants.
const (
	nodePadX      float32 = 16
	nodePadY      float32 = 10
	nodeMinWidth  float32 = 44
	nodeMinHeight float32 = 30

	compositePadX float32 = 14
)

// compositeTitleHeight returns the reserved title strip of a composite state.
func compositeTitleHeight(fs float32) float32 { return fs*0.95*lineHeightFactor + 12 }

// measureNode sizes nd from its label. Composite nodes are sized by their
// caller after the inner diagram has been laid out.
func measureNode(nd *gnode, m TextMeasurer, fs float32) {
	if nd == nil {
		return
	}
	nd.label = strings.TrimSpace(nd.label)
	switch nd.shape {
	case nsPoint:
		nd.w, nd.h = 16, 16
		return
	case nsEnd:
		nd.w, nd.h = 22, 22
		return
	case nsComposite:
		if nd.w <= 0 || nd.h <= 0 {
			nd.w, nd.h = 120, 80
		}
		return
	}
	wrapW := float32(maxNodeTextWide)
	tb := measureText(m, nd.label, fs, false, wrapW)
	nd.w = max32(tb.w+2*nodePadX, nodeMinWidth)
	nd.h = max32(tb.h+2*nodePadY, nodeMinHeight)
	switch nd.shape {
	case nsDiamond:
		// A label inside a rhombus needs extra room on both diagonals.
		nd.w = tb.w + 2*nodePadX + 30
		nd.h = tb.h + 2*nodePadY + 22
	case nsCircle:
		d := hypot32(tb.w, tb.h) + 24
		d = max32(d, nodeMinWidth)
		nd.w, nd.h = d, d
	case nsCylinder:
		nd.h = tb.h + 2*nodePadY + 16
	}
	nd.w = min32(nd.w, 480)
	nd.h = min32(nd.h, 320)
}

// layoutNodes runs the full Sugiyama pipeline over nodes and edges and stores
// final centre coordinates on every node (0,0 is the diagram's top-left).
//
// Pipeline: DFS cycle breaking (back edges are reversed), longest-path ranking,
// dummy vertices for multi-rank edges, four barycenter ordering sweeps keeping
// the crossing-minimal ordering, then a deterministic priority-based cross-axis
// placement that never lets two boxes in a layer overlap.
func layoutNodes(nodes []*gnode, edges []*gedge, opt layoutOpts) {
	if len(nodes) == 0 {
		return
	}
	if !(opt.crossGap > 0) {
		opt.crossGap = 30
	}
	if !(opt.rankGap > 0) {
		opt.rankGap = 48
	}
	opt.crossGap = min32(opt.crossGap, 160)
	opt.rankGap = min32(opt.rankGap, 240)

	idx := make(map[*gnode]int, len(nodes))
	for i, nd := range nodes {
		idx[nd] = i
	}
	n := len(nodes)

	// live edges: every non-self-loop edge with mutable orientation.
	type werk struct {
		e    *gedge
		u, v *gnode
	}
	live := make([]werk, 0, len(edges))
	for _, e := range edges {
		if e == nil || e.from == nil || e.to == nil {
			continue
		}
		if e.from == e.to {
			e.chain = []*gnode{e.from, e.from}
			e.reversed = false
			continue
		}
		live = append(live, werk{e: e, u: e.from, v: e.to})
	}

	// 1. Cycle detection: reverse depth-first back edges so ranking terminates.
	adj := make([][]int, n)
	for i, w := range live {
		adj[idx[w.u]] = append(adj[idx[w.u]], i)
	}
	state := make([]uint8, n)
	var visit func(u int, depth int)
	visit = func(u int, depth int) {
		if depth > n+4 {
			return
		}
		state[u] = 1
		for _, ei := range adj[u] {
			v := idx[live[ei].v]
			switch state[v] {
			case 1:
				live[ei].u, live[ei].v = live[ei].v, live[ei].u
				live[ei].e.reversed = true
			case 0:
				visit(v, depth+1)
			}
		}
		state[u] = 2
	}
	for i := 0; i < n; i++ {
		if state[i] == 0 {
			visit(i, 0)
		}
	}

	// 2. Longest-path ranking over the resulting DAG.
	rank := make([]int, n)
	indeg := make([]int, n)
	fadj := make([][]int, n)
	for _, w := range live {
		a, b := idx[w.u], idx[w.v]
		if a == b {
			continue
		}
		fadj[a] = append(fadj[a], b)
		indeg[b]++
	}
	queue := make([]int, 0, n)
	for i := 0; i < n; i++ {
		if indeg[i] == 0 {
			queue = append(queue, i)
		}
	}
	processed := 0
	for head := 0; head < len(queue); head++ {
		u := queue[head]
		processed++
		for _, v := range fadj[u] {
			if rank[v] < rank[u]+1 {
				rank[v] = rank[u] + 1
			}
			indeg[v]--
			if indeg[v] == 0 {
				queue = append(queue, v)
			}
		}
	}
	if processed < n {
		// Should not happen, but never let a residual cycle hang the layout.
		for i := 0; i < n; i++ {
			rank[i] = i
		}
	}

	// 3. Virtual vertices for edges that span more than one rank.
	all := make([]*gnode, 0, n+len(live))
	all = append(all, nodes...)
	allRank := make([]int, 0, cap(all))
	allRank = append(allRank, rank...)

	chainIdx := make([][]int, len(live))
	for i := range live {
		u, v := idx[live[i].u], idx[live[i].v]
		ru, rv := rank[u], rank[v]
		if rv < ru {
			ru, rv = rv, ru
		}
		chain := make([]int, 0, rv-ru+1)
		chain = append(chain, u)
		group := live[i].u.group
		if live[i].u.group != live[i].v.group {
			group = 0
		}
		for r := ru + 1; r < rv; r++ {
			d := &gnode{dummy: true, group: group}
			all = append(all, d)
			allRank = append(allRank, r)
			chain = append(chain, len(all)-1)
		}
		chain = append(chain, v)
		chainIdx[i] = chain

		ptr := make([]*gnode, len(chain))
		for k, id := range chain {
			ptr[k] = all[id]
		}
		live[i].e.chain = ptr
	}

	numRanks := 0
	for _, r := range allRank {
		if r+1 > numRanks {
			numRanks = r + 1
		}
	}
	layers := make([][]int, numRanks)
	for id := range all {
		r := allRank[id]
		layers[r] = append(layers[r], id)
	}

	// Cluster affinity first, so a subgraph's members start out contiguous.
	grouped := false
	for _, nd := range all {
		if nd.group != 0 {
			grouped = true
			break
		}
	}
	if grouped {
		for _, layer := range layers {
			sort.SliceStable(layer, func(a, b int) bool { return all[layer[a]].group < all[layer[b]].group })
		}
	}

	crossExtent := func(id int) float32 {
		nd := all[id]
		if nd.dummy {
			return 7
		}
		if opt.horizontal {
			return nd.h
		}
		return nd.w
	}
	mainExtent := func(id int) float32 {
		nd := all[id]
		if nd.dummy {
			return 0
		}
		if opt.horizontal {
			return nd.w
		}
		return nd.h
	}

	pos := make([]int, len(all))
	refreshPos := func() {
		for _, layer := range layers {
			for k, id := range layer {
				pos[id] = k
			}
		}
	}
	refreshPos()

	// Neighbour lists in chain order (always low rank -> high rank).
	nbrDown := make([][]int, len(all))
	nbrUp := make([][]int, len(all))
	for i := range live {
		ch := chainIdx[i]
		for k := 0; k+1 < len(ch); k++ {
			a, b := ch[k], ch[k+1]
			nbrDown[b] = append(nbrDown[b], a)
			nbrUp[a] = append(nbrUp[a], b)
		}
	}

	crossings := func() int {
		total := 0
		type pair struct{ a, b int }
		pairs := make([]pair, 0, len(live))
		for r := 0; r+1 < numRanks; r++ {
			pairs = pairs[:0]
			for _, id := range layers[r] {
				for _, o := range nbrUp[id] {
					if allRank[o] == r+1 {
						pairs = append(pairs, pair{pos[id], pos[o]})
					}
				}
			}
			if len(pairs) < 2 {
				continue
			}
			sort.Slice(pairs, func(i, j int) bool {
				if pairs[i].a != pairs[j].a {
					return pairs[i].a < pairs[j].a
				}
				return pairs[i].b < pairs[j].b
			})
			bs := make([]int, len(pairs))
			for i := range pairs {
				bs[i] = pairs[i].b
			}
			total += countInversions(bs)
		}
		return total
	}

	cloneLayers := func() [][]int {
		out := make([][]int, len(layers))
		for i := range layers {
			out[i] = append([]int(nil), layers[i]...)
		}
		return out
	}

	// 4. Barycenter sweeps. Keep the ordering with the fewest crossings.
	best := cloneLayers()
	bestCross := crossings()
	for iter := 0; iter < 4; iter++ {
		down := iter%2 == 0
		if down {
			for r := 1; r < numRanks; r++ {
				barycenter(layers[r], all, pos, nbrDown)
			}
		} else {
			for r := numRanks - 2; r >= 0; r-- {
				barycenter(layers[r], all, pos, nbrUp)
			}
		}
		refreshPos()
		if c := crossings(); c < bestCross {
			bestCross = c
			best = cloneLayers()
		}
	}
	layers = best
	refreshPos()

	// Cluster compaction: keep related nodes adjacent when it does not cost
	// substantially more crossings, so subgraph boxes stay tight.
	if grouped {
		compacted := cloneLayers()
		for _, layer := range compacted {
			sort.SliceStable(layer, func(a, b int) bool { return all[layer[a]].group < all[layer[b]].group })
		}
		saved := layers
		layers = compacted
		refreshPos()
		if c := crossings(); c > bestCross*2+4 {
			layers = saved
			refreshPos()
		}
	}

	// 5. Cross-axis placement: barycenter targets resolved into an overlap-free,
	// order-preserving arrangement by a left-to-right then right-to-left sweep.
	xpos := make([]float32, len(all))
	for _, layer := range layers {
		if len(layer) == 0 {
			continue
		}
		total := opt.crossGap * float32(len(layer)-1)
		for _, id := range layer {
			total += crossExtent(id)
		}
		cur := -total / 2
		for _, id := range layer {
			xpos[id] = cur + crossExtent(id)/2
			cur += crossExtent(id) + opt.crossGap
		}
	}
	desired := make([]float32, 0, 32)
	for iter := 0; iter < 6; iter++ {
		down := iter%2 == 0
		ranks := make([]int, 0, numRanks)
		if down {
			for r := 1; r < numRanks; r++ {
				ranks = append(ranks, r)
			}
		} else {
			for r := numRanks - 2; r >= 0; r-- {
				ranks = append(ranks, r)
			}
		}
		for _, r := range ranks {
			layer := layers[r]
			if len(layer) == 0 {
				continue
			}
			desired = desired[:0]
			for _, id := range layer {
				nb := nbrDown[id]
				if !down {
					nb = nbrUp[id]
				}
				var sum float32
				var cnt int
				for _, o := range nb {
					sum += xpos[o]
					cnt++
				}
				if cnt > 0 {
					desired = append(desired, sum/float32(cnt))
				} else {
					desired = append(desired, xpos[id])
				}
			}
			placeLayer(layer, desired, xpos, crossExtent, opt.crossGap)
		}
	}

	// 5b. Cluster band separation: keep every cluster's members inside one
	// column band so a subgraph box cannot enclose nodes from another group.
	if grouped {
		for round := 0; round < 3; round++ {
			alignClusterLeftEdges(layers, all, xpos, crossExtent)
			separateClusterBands(layers, all, xpos, crossExtent, opt.crossGap)
		}
	}

	// 6. Main axis: each rank gets the tallest member plus the rank gap. A gap
	// widens when a label crossing it would otherwise touch both rank borders,
	// so a long CJK label always keeps a visible stretch of arrow on each side.
	rankGaps := make([]float32, numRanks-1)
	for r := range rankGaps {
		rankGaps[r] = opt.rankGap
	}
	for i := range live {
		e := live[i].e
		if e == nil || (e.labelW <= 0 && e.labelH <= 0) {
			continue
		}
		ch := chainIdx[i]
		if len(ch) < 2 {
			continue
		}
		ru, rv := allRank[ch[0]], allRank[ch[len(ch)-1]]
		if rv < ru {
			ru, rv = rv, ru
		}
		if rv-ru < 1 {
			continue
		}
		var need, ceiling float32
		if opt.horizontal {
			// Ranks are columns: the label's width is what projects onto the gap.
			need, ceiling = e.labelW+36, 180
		} else {
			// Ranks are rows: only the label's line height consumes the gap.
			need, ceiling = e.labelH+28, 140
		}
		ceiling = max32(opt.rankGap, ceiling)
		need = min32(max32(need, opt.rankGap), ceiling)
		// A multi-rank edge parks its label near the middle of its corridor.
		gap := (ru + rv - 1) / 2
		if gap >= 0 && gap < len(rankGaps) {
			rankGaps[gap] = max32(rankGaps[gap], need)
		}
	}
	linePos := make([]float32, numRanks)
	cur := float32(0)
	for r := 0; r < numRanks; r++ {
		ext := float32(0)
		for _, id := range layers[r] {
			ext = max32(ext, mainExtent(id))
		}
		linePos[r] = cur + ext/2
		gap := opt.rankGap
		if r < len(rankGaps) {
			gap = rankGaps[r]
		}
		cur += ext + gap
	}

	for id, nd := range all {
		main := linePos[allRank[id]]
		cross := xpos[id]
		if opt.horizontal {
			nd.cx, nd.cy = main, cross
		} else {
			nd.cx, nd.cy = cross, main
		}
		nd.rank = allRank[id]
	}
	for _, layer := range layers {
		for k, id := range layer {
			all[id].order = k
		}
	}

	// 7. Normalise so the diagram starts at the origin.
	minX, minY := float32(math.Inf(1)), float32(math.Inf(1))
	for _, nd := range all {
		if nd.dummy {
			continue
		}
		minX = min32(minX, nd.cx-nd.w/2)
		minY = min32(minY, nd.cy-nd.h/2)
	}
	if !finite(minX) || !finite(minY) {
		minX, minY = 0, 0
	}
	for _, nd := range all {
		nd.cx -= minX
		nd.cy -= minY
	}

	// 8. BT / RL mirror: flip the main axis about the laid-out extent so edges
	// keep pointing the way the author wrote them.
	if opt.reverse {
		loMain, hiMain := float32(math.Inf(1)), float32(math.Inf(-1))
		for _, nd := range all {
			if nd.dummy {
				continue
			}
			if opt.horizontal {
				loMain = min32(loMain, nd.cx-nd.w/2)
				hiMain = max32(hiMain, nd.cx+nd.w/2)
			} else {
				loMain = min32(loMain, nd.cy-nd.h/2)
				hiMain = max32(hiMain, nd.cy+nd.h/2)
			}
		}
		if finite(loMain) && finite(hiMain) && hiMain > loMain {
			for _, nd := range all {
				if opt.horizontal {
					nd.cx = loMain + hiMain - nd.cx
				} else {
					nd.cy = loMain + hiMain - nd.cy
				}
			}
		}
	}
}

// barycenter reorders one layer by the mean position of its neighbours.
func barycenter(layer []int, all []*gnode, pos []int, nbrs [][]int) {
	if len(layer) < 2 {
		return
	}
	keys := make([]float32, len(layer))
	idxOf := make(map[int]int, len(layer))
	for k, id := range layer {
		idxOf[id] = k
		nb := nbrs[id]
		if len(nb) == 0 {
			keys[k] = float32(pos[id])
			continue
		}
		var sum float32
		for _, o := range nb {
			sum += float32(pos[o])
		}
		keys[k] = sum / float32(len(nb))
	}
	order := make([]int, len(layer))
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(a, b int) bool { return keys[order[a]] < keys[order[b]] })
	next := make([]int, len(layer))
	for k, o := range order {
		next[k] = layer[o]
	}
	copy(layer, next)
	for k, id := range layer {
		pos[id] = k
	}
}

// placeLayer resolves desired cross coordinates into a strict left-to-right
// order with at least gap between neighbouring boxes. The right-to-left pass
// pulls the block back toward its targets without ever breaking separation.
func placeLayer(layer []int, desired, xpos []float32, extent func(int) float32, gap float32) {
	if len(layer) == 0 {
		return
	}
	target := make([]float32, len(layer))
	copy(target, desired)
	for k := 1; k < len(layer); k++ {
		minX := target[k-1] + extent(layer[k-1])/2 + gap + extent(layer[k])/2
		if target[k] < minX {
			target[k] = minX
		}
	}
	for k := len(layer) - 2; k >= 0; k-- {
		maxX := target[k+1] - extent(layer[k+1])/2 - gap - extent(layer[k])/2
		if target[k] > maxX {
			target[k] = maxX
		}
	}
	for k, id := range layer {
		xpos[id] = target[k]
	}
}

// countInversions counts pairs (i<j) with bs[i] > bs[j] via merge sort.
func countInversions(bs []int) int {
	if len(bs) < 2 {
		return 0
	}
	buf := make([]int, len(bs))
	var sortCount func(lo, hi int) int
	sortCount = func(lo, hi int) int {
		if hi-lo < 2 {
			return 0
		}
		mid := (lo + hi) / 2
		total := sortCount(lo, mid) + sortCount(mid, hi)
		i, j, k := lo, mid, lo
		for i < mid && j < hi {
			if bs[i] <= bs[j] {
				buf[k] = bs[i]
				i++
			} else {
				buf[k] = bs[j]
				j++
				total += mid - i
			}
			k++
		}
		for i < mid {
			buf[k] = bs[i]
			i++
			k++
		}
		for j < hi {
			buf[k] = bs[j]
			j++
			k++
		}
		copy(bs[lo:hi], buf[lo:hi])
		return total
	}
	return sortCount(0, len(bs))
}

// renderGraph emits a laid-out graph into a normalised Scene of the given kind.
func renderGraph(g *graph, kind DiagramKind, m TextMeasurer, fs float32) Scene {
	sc := Scene{Kind: kind}
	emitGraph(&sc, g, fs, m)
	finalizeScene(&sc)
	return sc
}

// primeEdgeLabels measures every labelled edge before layout, so layoutNodes can
// widen the rank gap each label has to fit into. Without it a CJK label such as
// 「否，命中缓存」 covers the whole arrow body and the dashed stroke disappears.
func primeEdgeLabels(g *graph, m TextMeasurer, fs float32) {
	if g == nil {
		return
	}
	for _, e := range g.edges {
		if e == nil {
			continue
		}
		e.labelW, e.labelH = 0, 0
		if e.label == "" {
			continue
		}
		tb := measureText(m, e.label, fs, false, 200)
		e.labelW, e.labelH = tb.w, tb.h
	}
}

// emitGraph paints clusters, then edges, then edge labels, then nodes.
func emitGraph(sc *Scene, g *graph, fs float32, m TextMeasurer) {
	if g == nil {
		return
	}
	emitClusters(sc, g, fs, m)
	for _, lb := range emitEdges(sc, g, fs, m) {
		tb := measureText(m, lb.text, fs, false, 200)
		if tb.w <= 0 || tb.h <= 0 {
			continue
		}
		cx, cy := lb.cx, lb.cy
		if lb.nx != 0 || lb.ny != 0 {
			// Push the capsule clear of its own bow by the capsule's half extent
			// projected onto the normal. Members of a pair bow to opposite sides,
			// so the two capsules can never intersect — whatever the layout axis
			// and however wide the CJK label is.
			projHalf := absf(lb.nx)*(tb.w+12)/2 + absf(lb.ny)*(tb.h+6)/2
			d := projHalf + 10
			cx += lb.nx * d
			cy += lb.ny * d
		}
		appendEdgeLabel(sc, tb, cx, cy, fs)
	}
	for _, nd := range g.nodes {
		emitNode(sc, nd, fs, m)
	}
}

// edgeLabel is a deferred edge label position (labels paint above all edges).
// nx/ny optionally push the capsule clear of its own bow; members of a multi-edge
// pair carry antiparallel normals so their capsules never intersect.
type edgeLabel struct {
	text   string
	cx, cy float32
	nx, ny float32
}

// emitClusters draws subgraph / composite boxes behind everything else.
func emitClusters(sc *Scene, g *graph, fs float32, m TextMeasurer) {
	if len(g.clusters) == 0 {
		return
	}
	order := make([]*gcluster, len(g.clusters))
	copy(order, g.clusters)
	sort.SliceStable(order, func(i, j int) bool { return order[i].depth < order[j].depth })
	for _, cl := range order {
		x, y, w, h, ok := clusterBox(cl, fs)
		if !ok {
			continue
		}
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind:        ShapeRoundRect,
			X:           x,
			Y:           y,
			W:           w,
			H:           h,
			Radius:      10,
			FillRole:    RoleSubgraphFill,
			StrokeRole:  RoleSubgraphStroke,
			StrokeWidth: 1.2,
		})
		if cl.title != "" {
			titleFS := fs * 0.95
			tb := measureText(m, cl.title, titleFS, true, max32(w-24, 40))
			appendTextBlockLeft(sc, tb, x+12, y+7, RoleSubgraphTitle, titleFS, true)
		}
	}
}

// clusterBox unions its members' boxes and reserves room for the title strip.
func clusterBox(cl *gcluster, fs float32) (x, y, w, h float32, ok bool) {
	if cl == nil {
		return 0, 0, 0, 0, false
	}
	minX, minY := float32(math.Inf(1)), float32(math.Inf(1))
	maxX, maxY := float32(math.Inf(-1)), float32(math.Inf(-1))
	for _, nd := range cl.nodes {
		if nd == nil || nd.dummy {
			continue
		}
		minX = min32(minX, nd.cx-nd.w/2)
		minY = min32(minY, nd.cy-nd.h/2)
		maxX = max32(maxX, nd.cx+nd.w/2)
		maxY = max32(maxY, nd.cy+nd.h/2)
	}
	if !finite(minX) || !finite(minY) || !finite(maxX) || !finite(maxY) {
		return 0, 0, 0, 0, false
	}
	const pad = 14
	titleH := fs*0.95*lineHeightFactor + 10
	x = minX - pad
	y = minY - pad - titleH
	w = (maxX - minX) + 2*pad
	h = (maxY - minY) + 2*pad + titleH
	if w <= 0 || h <= 0 {
		return 0, 0, 0, 0, false
	}
	return x, y, w, h, true
}

// emitEdges draws every edge polyline and endpoint mark, returning the labels
// that still have to be painted on top.
func emitEdges(sc *Scene, g *graph, fs float32, m TextMeasurer) []edgeLabel {
	planEdgeBows(g)
	labels := make([]edgeLabel, 0, len(g.edges))
	for _, e := range g.edges {
		if e.from == nil || e.to == nil {
			continue
		}
		if e.from == e.to {
			pts := selfLoopPoints(e.from)
			spec := e.spec
			appendPolyline(sc, pts, spec)
			if spec.end != markNone {
				appendMark(sc, pts[len(pts)-2], pts[len(pts)-1], spec.end)
				spec.end = markNone
			}
			if spec.start != markNone {
				appendMark(sc, pts[1], pts[0], spec.start)
			}
			if e.label != "" {
				tb := measureText(m, e.label, fs, false, 200)
				labels = append(labels, edgeLabel{
					text: e.label,
					cx:   e.from.cx + e.from.w/2 + 26 + tb.w/2 + 6,
					cy:   e.from.cy + 1,
				})
			}
			continue
		}
		pts := edgePoints(e)
		if len(pts) < 2 {
			continue
		}
		spec := e.spec
		if e.reversed {
			spec.start, spec.end = spec.end, spec.start
		}
		appendPolyline(sc, pts, spec)
		if spec.end != markNone {
			appendMark(sc, pts[len(pts)-2], pts[len(pts)-1], spec.end)
		}
		if spec.start != markNone {
			appendMark(sc, pts[1], pts[0], spec.start)
		}
		if e.label != "" {
			mid := polylineMidpoint(pts)
			labels = append(labels, edgeLabel{
				text: e.label,
				cx:   mid[0],
				cy:   mid[1],
				nx:   e.nx,
				ny:   e.ny,
			})
		}
	}
	return labels
}

// planEdgeBows assigns the symmetric bow of every multi-edge pair: the k-th
// edge between the same two nodes is offset by pairBow on alternating sides of
// the pair axis, one extra label-sized step per pair of slots. Its label normal
// points to the outside of that bow, so the label capsules of a forward/back
// edge pair never intersect.
func planEdgeBows(g *graph) {
	if g == nil {
		return
	}
	type pairKey struct{ a, b string }
	groups := make(map[pairKey][]*gedge, 8)
	order := make([]pairKey, 0, 8)
	for _, e := range g.edges {
		e.bow, e.nx, e.ny = 0, 0, 0
		if e.from == nil || e.to == nil || e.from == e.to {
			continue
		}
		a, b := e.from.id, e.to.id
		if b < a {
			a, b = b, a
		}
		k := pairKey{a: a, b: b}
		if _, ok := groups[k]; !ok {
			order = append(order, k)
		}
		groups[k] = append(groups[k], e)
	}
	for _, k := range order {
		list := groups[k]
		if len(list) < 2 {
			continue
		}
		first := list[0]
		if len(first.chain) < 2 {
			continue
		}
		hd, tl := first.chain[0], first.chain[len(first.chain)-1]
		if hd == nil || tl == nil {
			continue
		}
		dx, dy := tl.cx-hd.cx, tl.cy-hd.cy
		l := hypot32(dx, dy)
		if !finite(l) || l < 1 {
			continue
		}
		// Unit normal of the pair axis; every member bows along ±this vector.
		nx, ny := -dy/l, dx/l
		// Two parallel strokes only need the base bow, but a third or fourth
		// stroke on the same side has to clear the capsule already parked there.
		step := float32(16)
		for _, e := range list {
			if e.labelW <= 0 && e.labelH <= 0 {
				continue
			}
			proj := absf(nx)*(e.labelW+12)/2 + absf(ny)*(e.labelH+6)/2
			step = max32(step, 2*proj+12)
		}
		for i, e := range list {
			side := float32(1)
			if i%2 == 1 {
				side = -1
			}
			e.nx, e.ny = nx*side, ny*side
			e.bow = pairBow + float32(i/2)*step
		}
	}
}

// edgePoints builds the polyline of an edge and clips both ends to the node
// silhouettes so the stroke never pokes into a node's fill.
func edgePoints(e *gedge) [][2]float32 {
	ch := e.chain
	if len(ch) < 2 {
		return nil
	}
	pts := make([][2]float32, len(ch))
	for i, nd := range ch {
		if nd == nil {
			return nil
		}
		pts[i] = [2]float32{nd.cx, nd.cy}
	}
	pts[0] = clipPoint(ch[0], pts[0], pts[1])
	last := len(pts) - 1
	pts[last] = clipPoint(ch[last], pts[last], pts[last-1])
	pts = dedupePoints(pts)
	// Members of a multi-edge pair bow to opposite sides so both strokes, both
	// arrowheads and both labels stay readable.
	if e.bow > 0 && (e.nx != 0 || e.ny != 0) && len(pts) == 2 {
		bow := min32(e.bow, 160)
		mx := (pts[0][0] + pts[1][0]) / 2
		my := (pts[0][1] + pts[1][1]) / 2
		pts = [][2]float32{pts[0], {mx + e.nx*bow, my + e.ny*bow}, pts[1]}
	}
	return pts
}

// selfLoopPoints routes a self edge out of and back into a node's right side.
func selfLoopPoints(nd *gnode) [][2]float32 {
	x := nd.cx + nd.w/2
	top := nd.cy - 9
	bot := nd.cy + 11
	reach := float32(26)
	return [][2]float32{
		{x, top},
		{x + reach, top},
		{x + reach, bot},
		{x + 2, bot},
	}
}

// clipPoint moves from (a point inside nd) toward `toward` until it leaves nd.
func clipPoint(nd *gnode, from, toward [2]float32) [2]float32 {
	if nd == nil {
		return from
	}
	cx, cy := nd.cx, nd.cy
	dx, dy := toward[0]-cx, toward[1]-cy
	if hypot32(dx, dy) < 0.01 {
		return from
	}
	hx, hy := nd.w/2, nd.h/2
	if hx <= 0 || hy <= 0 {
		return from
	}
	var t float32
	switch nd.shape {
	case nsDiamond:
		ax := absf(dx) / hx
		ay := absf(dy) / hy
		if s := ax + ay; s > 0 {
			t = 1 / s
		}
	case nsCircle, nsPoint, nsEnd:
		t = min32(hx, hy) / hypot32(dx, dy)
	default:
		tx, ty := float32(math.Inf(1)), float32(math.Inf(1))
		if absf(dx) > 1e-4 {
			tx = hx / absf(dx)
		}
		if absf(dy) > 1e-4 {
			ty = hy / absf(dy)
		}
		t = min32(tx, ty)
	}
	if !finite(t) || t <= 0 {
		return from
	}
	return [2]float32{cx + dx*t, cy + dy*t}
}

// appendPolyline emits one stroked edge path.
func appendPolyline(sc *Scene, pts [][2]float32, spec linkSpec) {
	pts = dedupePoints(pts)
	if len(pts) < 2 {
		return
	}
	sw := float32(1.5)
	if spec.thick {
		sw = 3
	}
	sc.Primitives = append(sc.Primitives, Primitive{
		Kind:        ShapePolyline,
		Points:      pts,
		Dashed:      spec.dashed,
		StrokeWidth: sw,
		StrokeRole:  RoleEdgeStroke,
	})
}

// appendMark draws an endpoint decoration with the edge colour: arrowheads and
// circles fill with RoleEdgeStroke so no extra colour role is needed.
func appendMark(sc *Scene, from, tip [2]float32, style markStyle) {
	dx, dy := tip[0]-from[0], tip[1]-from[1]
	l := hypot32(dx, dy)
	if l < 0.001 || !finite(l) {
		return
	}
	ux, uy := dx/l, dy/l
	switch style {
	case markArrow:
		const size, half = 9, 4.2
		bx, by := tip[0]-ux*size, tip[1]-uy*size
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapePolygon,
			Points: [][2]float32{
				{tip[0], tip[1]},
				{bx - uy*half, by + ux*half},
				{bx + uy*half, by - ux*half},
				{tip[0], tip[1]},
			},
			FillRole:    RoleEdgeStroke,
			StrokeRole:  RoleEdgeStroke,
			StrokeWidth: 1,
		})
	case markCircle:
		const r = 4
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind:        ShapeCircle,
			X:           tip[0] - r,
			Y:           tip[1] - r,
			W:           2 * r,
			H:           2 * r,
			Radius:      r,
			FillRole:    RoleCanvasBg,
			StrokeRole:  RoleEdgeStroke,
			StrokeWidth: 1.5,
		})
	case markCross:
		const s = 4.5
		sc.Primitives = append(sc.Primitives,
			Primitive{
				Kind:        ShapePolyline,
				Points:      [][2]float32{{tip[0] - s, tip[1] - s}, {tip[0] + s, tip[1] + s}},
				StrokeRole:  RoleEdgeStroke,
				StrokeWidth: 1.5,
			},
			Primitive{
				Kind:        ShapePolyline,
				Points:      [][2]float32{{tip[0] - s, tip[1] + s}, {tip[0] + s, tip[1] - s}},
				StrokeRole:  RoleEdgeStroke,
				StrokeWidth: 1.5,
			})
	case markOpen:
		const size, half = 9, 4.5
		bx, by := tip[0]-ux*size, tip[1]-uy*size
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapePolyline,
			Points: [][2]float32{
				{bx - uy*half, by + ux*half},
				{tip[0], tip[1]},
				{bx + uy*half, by - ux*half},
			},
			StrokeRole:  RoleEdgeStroke,
			StrokeWidth: 1.5,
		})
	}
}

// emitNode paints one vertex: silhouette first, then its centred label.
func emitNode(sc *Scene, nd *gnode, fs float32, m TextMeasurer) {
	if nd == nil || nd.dummy {
		return
	}
	x0 := nd.cx - nd.w/2
	y0 := nd.cy - nd.h/2
	switch nd.shape {
	case nsRect:
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapeRect, X: x0, Y: y0, W: nd.w, H: nd.h,
			FillRole: RoleNodeFill, StrokeRole: RoleNodeStroke, StrokeWidth: 1.4,
		})
	case nsRound:
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapeRoundRect, X: x0, Y: y0, W: nd.w, H: nd.h, Radius: 8,
			FillRole: RoleNodeFill, StrokeRole: RoleNodeStroke, StrokeWidth: 1.4,
		})
	case nsStadium:
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapeRoundRect, X: x0, Y: y0, W: nd.w, H: nd.h, Radius: nd.h / 2,
			FillRole: RoleNodeFill, StrokeRole: RoleNodeStroke, StrokeWidth: 1.4,
		})
	case nsDiamond:
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapePolygon,
			Points: [][2]float32{
				{nd.cx, y0},
				{x0 + nd.w, nd.cy},
				{nd.cx, y0 + nd.h},
				{x0, nd.cy},
				{nd.cx, y0},
			},
			FillRole: RoleNodeFill, StrokeRole: RoleNodeStroke, StrokeWidth: 1.4,
		})
	case nsCircle:
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapeCircle, X: x0, Y: y0, W: nd.w, H: nd.h, Radius: min32(nd.w, nd.h) / 2,
			FillRole: RoleNodeFill, StrokeRole: RoleNodeStroke, StrokeWidth: 1.4,
		})
	case nsCylinder:
		emitCylinder(sc, nd)
	case nsPoint:
		r := min32(nd.w, nd.h) / 2
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind: ShapeCircle, X: x0, Y: y0, W: nd.w, H: nd.h, Radius: r,
			FillRole: RoleNodeStroke, StrokeRole: RoleNodeStroke, StrokeWidth: 1,
		})
	case nsEnd:
		r := min32(nd.w, nd.h) / 2
		sc.Primitives = append(sc.Primitives,
			Primitive{
				Kind: ShapeCircle, X: x0, Y: y0, W: nd.w, H: nd.h, Radius: r,
				FillRole: RoleCanvasBg, StrokeRole: RoleNodeStroke, StrokeWidth: 1.4,
			},
			Primitive{
				Kind: ShapeCircle,
				X:    nd.cx - r*0.55, Y: nd.cy - r*0.55, W: r * 1.1, H: r * 1.1, Radius: r * 0.55,
				FillRole: RoleNodeStroke, StrokeRole: RoleNodeStroke, StrokeWidth: 1,
			})
	case nsComposite:
		emitComposite(sc, nd, fs, m)
		return
	}
	if nd.label == "" || nd.shape == nsPoint || nd.shape == nsEnd {
		return
	}
	wrapW := max32(nd.w-2*nodePadX+2, 24)
	switch nd.shape {
	case nsDiamond:
		wrapW = max32(nd.w*0.62, 24)
	case nsCircle:
		wrapW = max32(nd.w*0.66, 24)
	}
	tb := measureText(m, nd.label, fs, false, wrapW)
	appendTextBlock(sc, tb, nd.cx-tb.w/2, nd.cy-tb.h/2, RoleNodeText, fs, false)
}

// emitCylinder paints the database silhouette: body polygon plus an ellipse cap.
func emitCylinder(sc *Scene, nd *gnode) {
	x0 := nd.cx - nd.w/2
	y0 := nd.cy - nd.h/2
	hw := nd.w / 2
	ry := min32(10, nd.h*0.16)
	if ry <= 0 {
		ry = 1
	}
	topCy := y0 + ry
	botCy := y0 + nd.h - ry

	body := make([][2]float32, 0, 16)
	body = append(body, [2]float32{x0, topCy})
	body = append(body, [2]float32{x0 + nd.w, topCy})
	body = append(body, [2]float32{x0 + nd.w, botCy})
	const seg = 12
	for k := 1; k <= seg; k++ {
		a := math.Pi * float64(k) / seg
		body = append(body, [2]float32{nd.cx + hw*cos32(a), botCy + ry*sin32(a)})
	}
	sc.Primitives = append(sc.Primitives, Primitive{
		Kind: ShapePolygon, Points: body,
		FillRole: RoleNodeFill, StrokeRole: RoleNodeStroke, StrokeWidth: 1.4,
	})

	capSeg := 24
	capPts := make([][2]float32, 0, capSeg+1)
	for k := 0; k <= capSeg; k++ {
		a := 2 * math.Pi * float64(k) / float64(capSeg)
		capPts = append(capPts, [2]float32{nd.cx + hw*cos32(a), topCy + ry*sin32(a)})
	}
	sc.Primitives = append(sc.Primitives, Primitive{
		Kind: ShapePolygon, Points: capPts,
		FillRole: RoleNodeFill, StrokeRole: RoleNodeStroke, StrokeWidth: 1.4,
	})
}

// emitComposite paints a nested state and its already laid-out contents.
func emitComposite(sc *Scene, nd *gnode, fs float32, m TextMeasurer) {
	x0 := nd.cx - nd.w/2
	y0 := nd.cy - nd.h/2
	sc.Primitives = append(sc.Primitives, Primitive{
		Kind: ShapeRoundRect, X: x0, Y: y0, W: nd.w, H: nd.h, Radius: 10,
		FillRole: RoleSubgraphFill, StrokeRole: RoleSubgraphStroke, StrokeWidth: 1.3,
	})
	if nd.label != "" {
		titleFS := fs * 0.95
		tb := measureText(m, nd.label, titleFS, true, max32(nd.w-2*compositePadX, 40))
		appendTextBlockLeft(sc, tb, x0+compositePadX, y0+6, RoleSubgraphTitle, titleFS, true)
	}
	dx := x0 + compositePadX
	dy := y0 + compositeTitleHeight(fs)
	for _, p := range nd.inner {
		sc.Primitives = append(sc.Primitives, translatePrimitive(p, dx, dy))
	}
}

// translatePrimitive returns p shifted by (dx, dy).
func translatePrimitive(p Primitive, dx, dy float32) Primitive {
	p.X += dx
	p.Y += dy
	if p.Kind == ShapeLine {
		// ShapeLine stores its second endpoint in W,H.
		p.W += dx
		p.H += dy
	}
	if len(p.Points) > 0 {
		pts := make([][2]float32, len(p.Points))
		for i, pt := range p.Points {
			pts[i] = [2]float32{pt[0] + dx, pt[1] + dy}
		}
		p.Points = pts
	}
	return p
}

// appendTextBlock centres every line inside [left, left+tb.w].
func appendTextBlock(sc *Scene, tb textBlock, left, top float32, role ColorRole, fs float32, bold bool) {
	appendTextBlockAligned(sc, tb, left, top, role, fs, bold, true)
}

// appendTextBlockLeft left-aligns every line at left.
func appendTextBlockLeft(sc *Scene, tb textBlock, left, top float32, role ColorRole, fs float32, bold bool) {
	appendTextBlockAligned(sc, tb, left, top, role, fs, bold, false)
}

func appendTextBlockAligned(sc *Scene, tb textBlock, left, top float32, role ColorRole, fs float32, bold, centered bool) {
	for i, ln := range tb.lines {
		if ln == "" {
			continue
		}
		sc.Primitives = append(sc.Primitives, Primitive{
			Kind:        ShapeText,
			X:           left,
			Y:           top + float32(i)*tb.lineH,
			W:           tb.w,
			H:           tb.lineH,
			Text:        ln,
			FontSize:    fs,
			Bold:        bold,
			TextRole:    role,
			AlignCenter: centered,
		})
	}
}

// appendEdgeLabel paints the capsule behind an edge label first, then the text.
func appendEdgeLabel(sc *Scene, tb textBlock, cx, cy float32, fs float32) {
	w := tb.w + 12
	h := tb.h + 6
	sc.Primitives = append(sc.Primitives, Primitive{
		Kind:     ShapeRoundRect,
		X:        cx - w/2,
		Y:        cy - h/2,
		W:        w,
		H:        h,
		Radius:   4,
		FillRole: RoleEdgeLabelBg,
	})
	appendTextBlock(sc, tb, cx-tb.w/2, cy-tb.h/2, RoleEdgeLabelText, fs*0.95, false)
}

// dedupePoints drops consecutive duplicate vertices.
func dedupePoints(pts [][2]float32) [][2]float32 {
	if len(pts) < 2 {
		return pts
	}
	out := make([][2]float32, 0, len(pts))
	for _, p := range pts {
		if len(out) > 0 {
			prev := out[len(out)-1]
			if absf(p[0]-prev[0]) < 0.01 && absf(p[1]-prev[1]) < 0.01 {
				continue
			}
		}
		out = append(out, p)
	}
	return out
}

// polylineMidpoint returns the point half way along the polyline's length.
func polylineMidpoint(pts [][2]float32) [2]float32 {
	if len(pts) == 0 {
		return [2]float32{}
	}
	if len(pts) == 1 {
		return pts[0]
	}
	total := float32(0)
	for i := 1; i < len(pts); i++ {
		total += hypot32(pts[i][0]-pts[i-1][0], pts[i][1]-pts[i-1][1])
	}
	if total <= 0 {
		return pts[0]
	}
	half := total / 2
	acc := float32(0)
	for i := 1; i < len(pts); i++ {
		d := hypot32(pts[i][0]-pts[i-1][0], pts[i][1]-pts[i-1][1])
		if d <= 0 {
			continue
		}
		if acc+d >= half {
			t := (half - acc) / d
			return [2]float32{
				pts[i-1][0] + (pts[i][0]-pts[i-1][0])*t,
				pts[i-1][1] + (pts[i][1]-pts[i-1][1])*t,
			}
		}
		acc += d
	}
	return pts[len(pts)-1]
}

// absf is math.Abs for float32.
func absf(v float32) float32 {
	if v < 0 {
		return -v
	}
	return v
}

// bandID names the rigid band a node belongs to: a cluster group, or the node
// itself when it is ungrouped.
type bandID struct {
	group int32
	node  *gnode
}

func bandKey(nd *gnode) bandID {
	if nd.group != 0 {
		return bandID{group: nd.group}
	}
	return bandID{node: nd}
}

// separateClusterBands pushes whole clusters (and lone nodes) apart inside every
// layer until each cluster occupies its own contiguous column band. Members move
// rigidly, so intra-cluster geometry and layer ordering are preserved.
func separateClusterBands(layers [][]int, all []*gnode, xpos []float32, extent func(int) float32, gap float32) {
	clusterGap := max32(22, gap*0.6)
	type band struct {
		key        bandID
		minX, maxX float32
	}
	bands := make([]band, 0, 16)
	for iter := 0; iter < 8; iter++ {
		shift := make(map[bandID]float32, 16)
		for _, layer := range layers {
			if len(layer) < 2 {
				continue
			}
			bands = bands[:0]
			for _, id := range layer {
				key := bandKey(all[id])
				lo := xpos[id] - extent(id)/2
				hi := xpos[id] + extent(id)/2
				if n := len(bands); n > 0 && bands[n-1].key == key {
					bands[n-1].minX = min32(bands[n-1].minX, lo)
					bands[n-1].maxX = max32(bands[n-1].maxX, hi)
					continue
				}
				bands = append(bands, band{key: key, minX: lo, maxX: hi})
			}
			for k := 1; k < len(bands); k++ {
				prev, cur := &bands[k-1], &bands[k]
				if prev.key == cur.key {
					continue
				}
				need := prev.maxX + clusterGap - cur.minX
				if need <= 0 {
					continue
				}
				cur.minX += need
				cur.maxX += need
				if need > shift[cur.key] {
					shift[cur.key] = need
				}
			}
		}
		if len(shift) == 0 {
			return
		}
		for _, layer := range layers {
			for _, id := range layer {
				if d := shift[bandKey(all[id])]; d != 0 {
					xpos[id] += d
				}
			}
		}
	}
}

// alignClusterLeftEdges gives every layer of a cluster the same left edge, so the
// cluster's bounding box cannot reach back across a neighbouring column. Layers
// only ever move right, which keeps the per-layer ordering intact.
func alignClusterLeftEdges(layers [][]int, all []*gnode, xpos []float32, extent func(int) float32) {
	type bandRef struct {
		ids  []int
		minX float32
	}
	groups := make(map[int32][]*bandRef, 8)
	order := make([]int32, 0, 8)
	for _, layer := range layers {
		for k := 0; k < len(layer); {
			g := all[layer[k]].group
			if g == 0 {
				k++
				continue
			}
			j := k
			minX := float32(math.Inf(1))
			for j < len(layer) && all[layer[j]].group == g {
				minX = min32(minX, xpos[layer[j]]-extent(layer[j])/2)
				j++
			}
			if _, ok := groups[g]; !ok {
				order = append(order, g)
			}
			groups[g] = append(groups[g], &bandRef{ids: append([]int(nil), layer[k:j]...), minX: minX})
			k = j
		}
	}
	for _, g := range order {
		refs := groups[g]
		if len(refs) < 2 {
			continue
		}
		target := float32(math.Inf(-1))
		for _, r := range refs {
			target = max32(target, r.minX)
		}
		for _, r := range refs {
			if d := target - r.minX; d > 0 && finite(d) {
				for _, id := range r.ids {
					xpos[id] += d
				}
			}
		}
	}
}
