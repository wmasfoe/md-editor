package pdf

import (
	"fmt"
	"hash/fnv"
	"strings"
	"unicode/utf16"
)

// finish assembles every PDF object and serialises the file.
func (e *pdfExporter) finish(title string) ([]byte, error) {
	fontRefs, err := e.addFontObjects()
	if err != nil {
		return nil, err
	}
	pagesRef := e.w.reserveRef()

	// One shared resource dictionary keeps every page object small.
	var res strings.Builder
	res.WriteString("<< /ProcSet [/PDF /Text /ImageB /ImageC] ")
	res.WriteString("/Font <<")
	for _, name := range []string{"F1", "F2", "F3", "F4", "F5"} {
		if ref, ok := fontRefs[name]; ok {
			fmt.Fprintf(&res, " /%s %d 0 R", name, ref)
		}
	}
	res.WriteString(" >>")
	if len(e.imageList) > 0 {
		res.WriteString(" /XObject <<")
		for _, img := range e.imageList {
			fmt.Fprintf(&res, " /%s %d 0 R", img.name, img.ref)
		}
		res.WriteString(" >>")
	}
	res.WriteString(" >>")
	resRef := e.w.addObject(res.String())

	pageRefs := make([]int, 0, len(e.pages))
	for _, pg := range e.pages {
		contentRef := e.w.addStream("", pg.bytes(), true)
		var page strings.Builder
		page.WriteString("<< /Type /Page ")
		fmt.Fprintf(&page, "/Parent %d 0 R ", pagesRef)
		fmt.Fprintf(&page, "/MediaBox [0 0 %s %s] ", fnum(e.opts.PageSize.WidthPt), fnum(e.opts.PageSize.HeightPt))
		fmt.Fprintf(&page, "/Resources %d 0 R ", resRef)
		fmt.Fprintf(&page, "/Contents %d 0 R >>", contentRef)
		pageRefs = append(pageRefs, e.w.addObject(page.String()))
	}

	var pages strings.Builder
	pages.WriteString("<< /Type /Pages /Kids [")
	for i, ref := range pageRefs {
		if i > 0 {
			pages.WriteString(" ")
		}
		fmt.Fprintf(&pages, "%d 0 R", ref)
	}
	fmt.Fprintf(&pages, "] /Count %d >>", len(pageRefs))
	e.w.setObject(pagesRef, []byte(pages.String()))

	outlinesRef := 0
	if nodes := buildOutlineTree(e.books); len(nodes) > 0 {
		outlinesRef = e.addOutlines(nodes, pageRefs)
	}

	var catalog strings.Builder
	catalog.WriteString("<< /Type /Catalog ")
	fmt.Fprintf(&catalog, "/Pages %d 0 R ", pagesRef)
	if outlinesRef > 0 {
		fmt.Fprintf(&catalog, "/Outlines %d 0 R /PageMode /UseOutlines ", outlinesRef)
	}
	catalog.WriteString(">>")
	rootRef := e.w.addObject(catalog.String())

	var info strings.Builder
	info.WriteString("<< ")
	if t := strings.TrimSpace(title); t != "" {
		fmt.Fprintf(&info, "/Title %s ", pdfTextString(t))
	}
	if a := strings.TrimSpace(e.opts.Author); a != "" {
		fmt.Fprintf(&info, "/Author %s ", pdfTextString(a))
	}
	info.WriteString("/Creator (Inkpoint Pure-Go PDF Engine) /Producer (Inkpoint Pure-Go PDF Engine)")
	info.WriteString(" >>")
	infoRef := e.w.addObject(info.String())

	return e.w.serialize(rootRef, infoRef), nil
}

// addFontObjects embeds the subsetted fonts (or the Type1 fallbacks) and
// returns their resource names.
func (e *pdfExporter) addFontObjects() (map[string]int, error) {
	refs := make(map[string]int, 2)
	if e.bodyFace == nil {
		for name, base := range map[string]string{
			"F1": "Helvetica",
			"F2": "Helvetica-Bold",
			"F3": "Helvetica-Oblique",
			"F4": "Helvetica-BoldOblique",
			"F5": "Courier",
		} {
			refs[name] = e.w.addObject(fmt.Sprintf(
				"<< /Type /Font /Subtype /Type1 /BaseFont /%s /Encoding /WinAnsiEncoding >>", base))
		}
		return refs, nil
	}
	ref, err := e.addTrueTypeFont(e.bodyFace)
	if err != nil {
		// Text was already encoded as CIDs against this face, so the only
		// consistent recovery is to embed the unpruned program, not to swap in
		// a Type1 face the glyph strings no longer match.
		e.warnf("字体子集化失败（%v），已嵌入完整字体文件（体积较大）", err)
		e.bodyFace.subset = e.bodyFace.ttf.data
		e.bodyFace.rawLen = len(e.bodyFace.ttf.data)
		e.bodyFace.count = int(e.bodyFace.ttf.numGlyphs)
		ref, err = e.addTrueTypeFont(e.bodyFace)
		if err != nil {
			return nil, err
		}
	}
	refs["F1"] = ref
	if e.monoFace != nil && e.monoFace != e.bodyFace {
		monoRef, monoErr := e.addTrueTypeFont(e.monoFace)
		if monoErr != nil {
			e.warnf("等宽字体子集化失败（%v），代码块复用正文字体", monoErr)
			e.monoFace.subset = e.monoFace.ttf.data
			e.monoFace.rawLen = len(e.monoFace.ttf.data)
			e.monoFace.count = int(e.monoFace.ttf.numGlyphs)
			monoRef, monoErr = e.addTrueTypeFont(e.monoFace)
			if monoErr != nil {
				return nil, monoErr
			}
		}
		refs["F2"] = monoRef
	} else {
		refs["F2"] = ref
	}
	return refs, nil
}

// addTrueTypeFont writes the Type0 / CIDFontType2 / FontDescriptor / FontFile2
// / ToUnicode object chain for one prepared face.
func (e *pdfExporter) addTrueTypeFont(tf *textFace) (int, error) {
	if err := tf.prepareSubset(); err != nil {
		return 0, err
	}
	if tf.rawLen == 0 {
		return 0, fmt.Errorf("empty subset")
	}
	baseName := "/" + subsetTag(tf.path) + "+" + tf.ttf.nameBase

	fontFileRef := e.w.addStream(fmt.Sprintf("/Length1 %d", tf.rawLen), tf.subset, true)
	asc, desc := tf.ttf.metricsEm()
	capHeight := min32(asc*0.7, 1) * 1000
	descriptor := fmt.Sprintf(
		"<< /Type /FontDescriptor /FontName %s /Flags 4 /FontBBox %s /ItalicAngle 0 /Ascent %s /Descent %s /CapHeight %s /StemV 80 /FontFile2 %d 0 R >>",
		baseName, tf.pdfFontBBox(), fnum(asc*1000), fnum(-desc*1000), fnum(capHeight), fontFileRef)
	descRef := e.w.addObject(descriptor)

	cidFont := fmt.Sprintf(
		"<< /Type /Font /Subtype /CIDFontType2 /BaseFont %s /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor %d 0 R /CIDToGIDMap /Identity /DW 1000 /W %s >>",
		baseName, descRef, tf.pdfWidths())
	cidRef := e.w.addObject(cidFont)

	toUniRef := e.w.addStream("", tf.toUnicodeCMap(), true)

	type0 := fmt.Sprintf(
		"<< /Type /Font /Subtype /Type0 /BaseFont %s /Encoding /Identity-H /DescendantFonts [%d 0 R] /ToUnicode %d 0 R >>",
		baseName, cidRef, toUniRef)
	return e.w.addObject(type0), nil
}

// subsetTag derives the six-letter PDF subset tag from the font path, so the
// same input always produces the same document bytes.
func subsetTag(path string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(path))
	v := h.Sum32()
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	var b strings.Builder
	for i := 0; i < 6; i++ {
		b.WriteByte(alphabet[(v>>(i*5))%26])
	}
	return b.String()
}

// outlineNode is one bookmark with its children.
type outlineNode struct {
	title    string
	page     int
	y        float32
	level    int
	parent   *outlineNode
	children []*outlineNode
	ref      int
}

// buildOutlineTree nests bookmarks by heading level (H1 > H2 > H3 …).
func buildOutlineTree(books []bookmark) []*outlineNode {
	var roots []*outlineNode
	type frame struct {
		node  *outlineNode
		level int
	}
	var stack []frame
	for _, b := range books {
		n := &outlineNode{title: b.title, page: b.page, y: b.y, level: b.level}
		for len(stack) > 0 && stack[len(stack)-1].level >= b.level {
			stack = stack[:len(stack)-1]
		}
		if len(stack) == 0 {
			roots = append(roots, n)
		} else {
			parent := stack[len(stack)-1].node
			n.parent = parent
			parent.children = append(parent.children, n)
		}
		stack = append(stack, frame{node: n, level: b.level})
	}
	return roots
}

// addOutlines writes the bookmark tree and returns the root outline reference.
func (e *pdfExporter) addOutlines(roots []*outlineNode, pageRefs []int) int {
	// Reserve a reference for every node first: the sibling and parent links
	// form a cyclic graph, so all numbers must exist before dicts are written.
	var all []*outlineNode
	var collect func(nodes []*outlineNode)
	collect = func(nodes []*outlineNode) {
		for _, n := range nodes {
			all = append(all, n)
			collect(n.children)
		}
	}
	collect(roots)
	for _, n := range all {
		n.ref = e.w.reserveRef()
	}
	rootRef := e.w.reserveRef()

	pageOf := func(idx int) int {
		if idx < 0 || idx >= len(pageRefs) {
			return pageRefs[len(pageRefs)-1]
		}
		return pageRefs[idx]
	}

	for _, n := range all {
		var body strings.Builder
		body.WriteString("<< ")
		fmt.Fprintf(&body, "/Title %s ", pdfTextString(n.title))
		parentRef := rootRef
		if n.parent != nil {
			parentRef = n.parent.ref
		}
		fmt.Fprintf(&body, "/Parent %d 0 R ", parentRef)
		siblings := roots
		if n.parent != nil {
			siblings = n.parent.children
		}
		for i, sib := range siblings {
			if sib != n {
				continue
			}
			if i > 0 {
				fmt.Fprintf(&body, "/Prev %d 0 R ", siblings[i-1].ref)
			}
			if i+1 < len(siblings) {
				fmt.Fprintf(&body, "/Next %d 0 R ", siblings[i+1].ref)
			}
			break
		}
		if len(n.children) > 0 {
			fmt.Fprintf(&body, "/First %d 0 R /Last %d 0 R /Count %d ",
				n.children[0].ref, n.children[len(n.children)-1].ref, subtreeCount(n))
		}
		fmt.Fprintf(&body, "/Dest [%d 0 R /XYZ %s %s 0]", pageOf(n.page),
			fnum(e.margin), fnum(san(e.opts.PageSize.HeightPt-n.y)))
		body.WriteString(" >>")
		e.w.setObject(n.ref, []byte(body.String()))
	}

	var root strings.Builder
	root.WriteString("<< /Type /Outlines ")
	fmt.Fprintf(&root, "/First %d 0 R /Last %d 0 R /Count %d >>",
		roots[0].ref, roots[len(roots)-1].ref, len(roots)+countSiblingsChildren(roots))
	e.w.setObject(rootRef, []byte(root.String()))
	return rootRef
}

// subtreeCount counts every descendant of one node.
func subtreeCount(n *outlineNode) int {
	total := 0
	for _, c := range n.children {
		total += 1 + subtreeCount(c)
	}
	return total
}

// countSiblingsChildren counts every descendant of the given roots.
func countSiblingsChildren(roots []*outlineNode) int {
	total := 0
	var walk func(n *outlineNode)
	walk = func(n *outlineNode) {
		for _, c := range n.children {
			total++
			walk(c)
		}
	}
	for _, r := range roots {
		walk(r)
	}
	return total
}

// pdfTextString encodes a PDF text string: a literal when ASCII, else a
// UTF-16BE hex string with a BOM (required for CJK metadata).
func pdfTextString(s string) string {
	ascii := true
	for _, r := range s {
		if r < 0x20 || r > 0x7e {
			ascii = false
			break
		}
	}
	if ascii {
		var b strings.Builder
		b.WriteByte('(')
		b.WriteString(escapeWinAnsi(s))
		b.WriteByte(')')
		return b.String()
	}
	var b strings.Builder
	b.WriteString("<FEFF")
	for _, u := range utf16.Encode([]rune(s)) {
		fmt.Fprintf(&b, "%04X", u)
	}
	b.WriteByte('>')
	return b.String()
}
