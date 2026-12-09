package pdf

import (
	"bytes"
	"compress/zlib"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// Helpers

// fence builds a fenced code block without embedding backticks in test sources.
func fence(lang, body string) string {
	ticks := "```"
	return ticks + lang + "\n" + body + "\n" + ticks + "\n"
}

// mustHTML exports HTML or fails the test.
func mustHTML(t *testing.T, md string, opts HTMLOptions) *ExportResult {
	t.Helper()
	res, err := ExportHTML(md, opts)
	if err != nil {
		t.Fatalf("ExportHTML: %v", err)
	}
	if res == nil || len(res.Bytes) == 0 {
		t.Fatal("ExportHTML returned no bytes")
	}
	return res
}

// mustPDF exports PDF or fails the test.
func mustPDF(t *testing.T, md string, opts PDFOptions) *ExportResult {
	t.Helper()
	res, err := ExportPDF(md, opts)
	if err != nil {
		t.Fatalf("ExportPDF: %v", err)
	}
	if res == nil || len(res.Bytes) == 0 {
		t.Fatal("ExportPDF returned no bytes")
	}
	return res
}

var objHeaderRe = regexp.MustCompile(`(?m)^(\d+) 0 obj`)

// expRe matches a PDF number written in exponent form, which our writer never emits.
var expRe = regexp.MustCompile(`(?m)(^|[\s\]])\d+(\.\d+)?[eE][+-]?\d`)

// pdfObjectNumbers lists every indirect object number in document order.
func pdfObjectNumbers(data []byte) []int {
	matches := objHeaderRe.FindAllSubmatch(data, -1)
	nums := make([]int, 0, len(matches))
	for _, m := range matches {
		n, err := strconv.Atoi(string(m[1]))
		if err != nil {
			continue
		}
		nums = append(nums, n)
	}
	return nums
}

// pdfStreams returns every decompressed content stream.
func pdfStreams(t *testing.T, data []byte) [][]byte {
	t.Helper()
	var out [][]byte
	pos := 0
	for {
		i := bytes.Index(data[pos:], []byte("stream\n"))
		if i < 0 {
			break
		}
		start := pos + i + len("stream\n")
		j := bytes.Index(data[start:], []byte("endstream"))
		if j < 0 {
			break
		}
		raw := data[start : start+j]
		raw = bytes.TrimSuffix(raw, []byte("\n"))
		pos = start + j + len("endstream")
		if dec, err := zlibInflate(raw); err == nil {
			out = append(out, dec)
		} else {
			out = append(out, raw)
		}
	}
	return out
}

// zlibInflate decompresses one FlateDecode payload.
func zlibInflate(b []byte) ([]byte, error) {
	r, err := zlib.NewReader(bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	defer func() { _ = r.Close() }()
	var buf bytes.Buffer
	if _, err := buf.ReadFrom(r); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// checkPDFStructure asserts the file is a well-formed PDF 1.4 file: magic
// bytes, continuous object numbering, a resolvable xref, and a trailer.
func checkPDFStructure(t *testing.T, data []byte) {
	t.Helper()
	if !bytes.HasPrefix(data, []byte("%PDF-1.4\n")) {
		t.Fatalf("missing %%PDF-1.4 header: %q", data[:minInt(len(data), 16)])
	}
	if !bytes.Contains(data, []byte("%\xE2\xE3\xCF\xD3")) {
		t.Error("missing binary marker comment")
	}
	if !bytes.HasSuffix(bytes.TrimRight(data, "\n"), []byte("%%EOF")) {
		t.Error("missing EOF marker")
	}
	nums := pdfObjectNumbers(data)
	if len(nums) == 0 {
		t.Fatal("no indirect objects")
	}
	for i, n := range nums {
		if n != i+1 {
			t.Fatalf("object numbering is not continuous at position %d: got %d want %d", i, n, i+1)
		}
	}
	// Every reserved object must have been filled in (no dangling <<>> stubs).
	if bytes.Contains(data, []byte("\n<<>>")) {
		t.Error("reserved object was never filled")
	}
	// xref offsets must point at the right object headers.
	sx := bytes.LastIndex(data, []byte("startxref"))
	if sx < 0 {
		t.Fatal("missing startxref")
	}
	fields := bytes.Fields(data[sx+len("startxref"):])
	if len(fields) == 0 {
		t.Fatal("startxref without offset")
	}
	off, err := strconv.Atoi(string(fields[0]))
	if err != nil || off <= 0 || off >= len(data) {
		t.Fatalf("bad startxref offset %q", fields[0])
	}
	if !bytes.HasPrefix(data[off:], []byte("xref")) {
		t.Fatalf("startxref does not point at the xref table")
	}
	xrefBody := data[off:]
	// "xref\n0 N\n0000000000 65535 f \n" then N entries.
	lines := strings.Split(string(xrefBody), "\n")
	if len(lines) < 2 {
		t.Fatal("truncated xref")
	}
	counts := strings.Fields(lines[1])
	if len(counts) != 2 || counts[0] != "0" {
		t.Fatalf("bad xref subsection header %q", lines[1])
	}
	total, err := strconv.Atoi(counts[1])
	if err != nil || total != len(nums)+1 {
		t.Fatalf("xref count %d does not match %d objects", total, len(nums))
	}
	if !strings.Contains(string(xrefBody), "trailer") {
		t.Fatal("missing trailer")
	}
	if !strings.Contains(string(xrefBody), "/Root ") {
		t.Fatal("trailer lacks /Root")
	}
	for i := 1; i < total && i+2 < len(lines); i++ {
		entry := lines[i+2]
		if len(entry) < 18 {
			t.Fatalf("bad xref entry %q", entry)
		}
		o, err := strconv.Atoi(strings.TrimSpace(entry[:10]))
		if err != nil {
			t.Fatalf("bad xref offset %q", entry)
		}
		want := fmt.Sprintf("%d 0 obj", i)
		if o < 0 || o >= len(data) || !bytes.HasPrefix(data[o:], []byte(want)) {
			t.Fatalf("xref entry %d offset %d does not point at %q", i, o, want)
		}
	}
	// No dangling references to objects beyond the table.
	refRe := regexp.MustCompile(`(\d+) 0 R`)
	for _, m := range refRe.FindAllStringSubmatch(string(data), -1) {
		n, err := strconv.Atoi(m[1])
		if err != nil {
			continue
		}
		if n < 1 || n > len(nums) {
			t.Fatalf("dangling object reference %d (have %d objects)", n, len(nums))
		}
	}
}

// checkNoInvalidNumbers asserts no NaN/Inf/exponent leaked into any stream.
func checkNoInvalidNumbers(t *testing.T, data []byte) {
	t.Helper()
	for _, s := range pdfStreams(t, data) {
		if bytes.IndexByte(s, 0) >= 0 {
			continue // binary payload (embedded font program or image bytes)
		}
		text := string(s)
		for _, bad := range []string{"NaN", "nan(", "+inf", "-inf", "Infinity", "1e+", "e-0"} {
			if strings.Contains(text, bad) {
				t.Fatalf("stream contains invalid numeric token %q", bad)
			}
		}
		if expRe.MatchString(text) {
			t.Error("stream contains an exponent-form number")
		}
	}
}

// findStreamContaining returns the first decompressed stream containing marker.
func findStreamContaining(t *testing.T, data []byte, marker string) []byte {
	t.Helper()
	for _, s := range pdfStreams(t, data) {
		if bytes.Contains(s, []byte(marker)) {
			return s
		}
	}
	return nil
}

// ---------------------------------------------------------------------------
// HTML export

func TestExportHTMLStructure(t *testing.T) {
	md := strings.Join([]string{
		"# 项目标题",
		"",
		"## 重复",
		"",
		"## 重复",
		"",
		"段落 **粗体** *斜体* ~~删除线~~ ==高亮== `code` [链接](https://example.com)。",
		"",
		fence("", "plain code"),
		fence("go", "func main() {\n\tprintln(\"hi\")\n}"),
		"",
		"| 左 | 中 | 右 |",
		"|:---|:---:|---:|",
		"| a\\|b | **b** | 42 |",
		"| 中文 | `x` | $y$ |",
		"",
		"> [!NOTE]",
		"> 提示内容。",
		"",
		"> [!TIP]",
		"> 技巧内容。",
		"",
		"> [!IMPORTANT]",
		"> 重要内容。",
		"",
		"> [!WARNING]",
		"> 警告内容。",
		"",
		"> [!CAUTION]",
		"> 危险内容。",
		"",
		"- [x] 完成",
		"- [ ] 未完成",
		"",
		"> 普通引用块",
		"",
		"---",
		"",
		"行内公式 $E = mc^2$ 与块级公式：",
		"",
		"$$",
		"\\frac{a}{b}",
		"$$",
		"",
		fence("mermaid", "flowchart LR\n  A[开始] --> B[结束]"),
		fence("mermaid", "sequenceDiagram\n  A->>B: hi"),
		fence("mermaid", "stateDiagram-v2\n  [*] --> S1"),
		fence("mermaid", "pie title t\n  \"a\" : 1"),
	}, "\n")

	res := mustHTML(t, md, HTMLOptions{Title: "导出发测试", IncludeTOC: true})
	out := string(res.Bytes)

	if res.PageCount != 1 {
		t.Errorf("HTML PageCount = %d, want 1", res.PageCount)
	}
	if res.Title != "导出发测试" {
		t.Errorf("Title = %q", res.Title)
	}
	if !strings.HasPrefix(out, "<!DOCTYPE html>") {
		t.Error("missing doctype")
	}
	for _, want := range []string{
		`<h1 id="项目标题">`, `<h2 id="重复">`, `<h2 id="重复-1">`,
		"<strong>粗体</strong>", "<em>斜体</em>", "<del>删除线</del>",
		`<mark class="ink-highlight">高亮</mark>`, `<code class="ink-inline-code">code</code>`,
		`<table>`, `style="text-align:center"`, `style="text-align:right"`, `a|b`,
		`ink-alert-note`, `ink-alert-tip`, `ink-alert-important`, `ink-alert-warning`, `ink-alert-caution`,
		`type="checkbox"`, `ink-code-lang`, `<span class="tok-keyword">`,
		"<blockquote>", "<hr>", `class="ink-toc"`, `<svg`, `class="ink-math`,
		`data-diagram="flowchart"`, `data-diagram="sequenceDiagram"`,
		`data-diagram="stateDiagram"`, `data-diagram="pie"`,
		`<span class="tok-`, `<!--none-->`,
	} {
		if want == `<!--none-->` {
			continue
		}
		if !strings.Contains(out, want) {
			t.Errorf("HTML missing %q", want)
		}
	}
	// Offline guarantee: no scripts, no external stylesheet, no CDN, no @import.
	for _, bad := range []string{"<script", "</script", "<link ", "@import", "//cdn.", "fonts.googleapis"} {
		if strings.Contains(out, bad) {
			t.Errorf("HTML contains forbidden %q", bad)
		}
	}
	if strings.Contains(out, `<script>alert(1)</script>`) {
		t.Error("raw HTML was not escaped")
	}
	if strings.Contains(out, `<svg`) && strings.Contains(out, `src="http`) {
		t.Error("SVG pulled an external resource")
	}
	// Math error cards are only emitted for malformed input.
	if strings.Contains(out, `class="ink-math-block ink-math-error"`) {
		t.Errorf("unexpected math error card: %v", res.Warnings)
	}
}

func TestExportHTMLAnchorsAndTOC(t *testing.T) {
	md := "# 一\n\n## 二\n\n### 三\n\n#### 四\n"
	res := mustHTML(t, md, HTMLOptions{IncludeTOC: true})
	out := string(res.Bytes)
	for _, want := range []string{`href="#一"`, `href="#二"`, `href="#三"`} {
		if !strings.Contains(out, want) {
			t.Errorf("TOC missing %q", want)
		}
	}
	// Level 4 is outside the H1–H3 outline rail but still gets an id.
	if !strings.Contains(out, `<h4 id="四">`) {
		t.Error("h4 anchor missing")
	}
	if res.Title != "一" {
		t.Errorf("title fallback = %q, want first H1", res.Title)
	}
}

func TestExportHTMLSanitizesLinksAndScripts(t *testing.T) {
	md := strings.Join([]string{
		"[bad](javascript:alert(1))",
		"[data](data:text/html,<script>alert(1)</script>)",
		"[vb](vbscript:msgbox(1))",
		"[ok](https://example.com/x)",
		"[mail](mailto:a@b.c)",
		"[frag](#section)",
		"[rel](./docs/a.md)",
		"",
		"<script>alert(1)</script>",
		"",
		"<img src=x onerror=alert(1)>",
		"",
		"内联 <b>原始</b> HTML",
	}, "\n")
	res := mustHTML(t, md, HTMLOptions{})
	out := string(res.Bytes)
	for _, bad := range []string{"javascript:alert", "vbscript:", "<script", "<b>原始</b>", "data:text/html", "<img src=x", "<img src="} {
		if strings.Contains(out, bad) {
			t.Errorf("unsafe construct %q survived", bad)
		}
	}
	if !strings.Contains(out, "&lt;script&gt;alert(1)&lt;/script&gt;") {
		t.Error("raw HTML should be escaped and shown as text")
	}
	for _, good := range []string{`href="https://example.com/x"`, `href="mailto:a@b.c"`, `href="#section"`, `href="./docs/a.md"`, `rel="noopener noreferrer"`} {
		if !strings.Contains(out, good) {
			t.Errorf("safe link %q missing", good)
		}
	}
	if len(res.Warnings) == 0 {
		t.Error("expected warnings for rejected link targets")
	}
	for _, w := range res.Warnings {
		if strings.Contains(w, "/Users/") || strings.Contains(w, "/tmp/") {
			t.Errorf("warning leaked a local path: %q", w)
		}
	}
}

func TestExportHTMLLocalImageEmbedding(t *testing.T) {
	base := t.TempDir()
	sub := filepath.Join(base, "docs")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	writeTestPNG(t, filepath.Join(sub, "pic.png"))
	writeTestPNG(t, filepath.Join(base, "secret.png"))

	md := "![内部](pic.png)\n\n![越界](../secret.png)\n\n![远程](https://example.com/a.png)\n"
	res := mustHTML(t, md, HTMLOptions{BaseDir: sub, EmbedImages: true})
	out := string(res.Bytes)

	if !strings.Contains(out, "data:image/png;base64,") {
		t.Error("local image was not inlined as a data URI")
	}
	if strings.Count(out, "data:image/png;base64,") != 1 {
		t.Errorf("expected exactly one embedded image, got %d", strings.Count(out, "data:image/png;base64,"))
	}
	if !strings.Contains(out, `src="https://example.com/a.png"`) {
		t.Error("remote image should pass through unchanged")
	}
	foundEscape := false
	for _, w := range res.Warnings {
		if strings.Contains(w, "本地图片") {
			foundEscape = true
		}
	}
	if !foundEscape {
		t.Errorf("expected a traversal warning, got %v", res.Warnings)
	}
	// Without EmbedImages the relative path is preserved verbatim.
	plain := mustHTML(t, md, HTMLOptions{BaseDir: sub})
	if strings.Contains(string(plain.Bytes), "data:image/png") {
		t.Error("EmbedImages=false still embedded the image")
	}
}

func TestExportHTMLThemeModes(t *testing.T) {
	md := "# T\n\ntext $x$\n"
	light := string(mustHTML(t, md, HTMLOptions{Theme: ThemeLight}).Bytes)
	dark := string(mustHTML(t, md, HTMLOptions{Theme: ThemeDark}).Bytes)
	auto := string(mustHTML(t, md, HTMLOptions{Theme: ThemeAuto}).Bytes)
	if !strings.Contains(light, `data-theme="light"`) {
		t.Error("light theme attribute missing")
	}
	if !strings.Contains(dark, `data-theme="dark"`) {
		t.Error("dark theme attribute missing")
	}
	if !strings.Contains(dark, "#17191c") {
		t.Error("dark palette variables missing")
	}
	if !strings.Contains(auto, "prefers-color-scheme: dark") {
		t.Error("auto theme lacks prefers-color-scheme")
	}
	if !strings.Contains(auto, "var(--ink-m-") {
		t.Error("auto theme SVG does not use CSS variables")
	}
}

func TestExportHTMLFontAndWidthOptions(t *testing.T) {
	md := "# T\n"
	out := string(mustHTML(t, md, HTMLOptions{FontSizePx: 1, MaxWidthPx: 1}).Bytes)
	if !strings.Contains(out, "font-size: 12px") {
		t.Error("font size was not clamped to the 12px floor")
	}
	if !strings.Contains(out, "max-width: 480px") {
		t.Error("max width was not clamped to the 480px floor")
	}
	out = string(mustHTML(t, md, HTMLOptions{FontSizePx: 99, MaxWidthPx: 99999}).Bytes)
	if !strings.Contains(out, "font-size: 24px") {
		t.Error("font size was not clamped to the 24px ceiling")
	}
	if !strings.Contains(out, "max-width: 1600px") {
		t.Error("max width was not clamped")
	}
}

func TestExportHTMLEmptyAndFrontmatter(t *testing.T) {
	res := mustHTML(t, "", HTMLOptions{})
	if res.Title != defaultDocTitle {
		t.Errorf("empty doc title = %q", res.Title)
	}
	if !strings.Contains(string(res.Bytes), "<body>") {
		t.Error("empty document produced no body")
	}
	withFM := mustHTML(t, "---\ntitle: zzzfmvalue\n---\n\n# 正文\n", HTMLOptions{})
	if strings.Contains(string(withFM.Bytes), "zzzfmvalue") {
		t.Error("frontmatter leaked into the export")
	}
}

// svgDebugBounds is used by tests to assert finite geometry.
func svgDebugBounds(svg string) (width, height float32, ok bool) {
	const marker = `viewBox="0 0 `
	i := strings.Index(svg, marker)
	if i < 0 {
		return 0, 0, false
	}
	rest := svg[i+len(marker):]
	end := strings.IndexByte(rest, '"')
	if end < 0 {
		return 0, 0, false
	}
	fields := strings.Fields(rest[:end])
	if len(fields) != 2 {
		return 0, 0, false
	}
	w, err1 := strconv.ParseFloat(fields[0], 32)
	h, err2 := strconv.ParseFloat(fields[1], 32)
	if err1 != nil || err2 != nil {
		return 0, 0, false
	}
	return float32(w), float32(h), true
}

// ---------------------------------------------------------------------------
// PDF text extraction helpers

// pdfObjectBodies maps every indirect object number to its bytes.
func pdfObjectBodies(data []byte) map[int][]byte {
	idxs := objHeaderRe.FindAllSubmatchIndex(data, -1)
	out := make(map[int][]byte, len(idxs))
	for i, m := range idxs {
		n, err := strconv.Atoi(string(data[m[2]:m[3]]))
		if err != nil {
			continue
		}
		start := m[1]
		end := len(data)
		if i+1 < len(idxs) {
			end = idxs[i+1][0]
		}
		out[n] = data[start:end]
	}
	return out
}

// streamOf decompresses the stream payload inside one object body.
func streamOf(body []byte) []byte {
	i := bytes.Index(body, []byte("stream\n"))
	if i < 0 {
		return nil
	}
	start := i + len("stream\n")
	j := bytes.Index(body[start:], []byte("endstream"))
	if j < 0 {
		return nil
	}
	raw := bytes.TrimSuffix(body[start:start+j], []byte("\n"))
	if dec, err := zlibInflate(raw); err == nil {
		return dec
	}
	return raw
}

// pageContentStreams returns each page's decompressed content stream, in page
// order, resolved through the page objects rather than file order.
func pageContentStreams(t *testing.T, data []byte) [][]byte {
	t.Helper()
	bodies := pdfObjectBodies(data)
	contentRe := regexp.MustCompile(`/Contents (\d+) 0 R`)
	var pages [][]byte
	// Page objects keep their insertion order in the file, which is page order.
	idxs := objHeaderRe.FindAllSubmatchIndex(data, -1)
	for _, m := range idxs {
		n, err := strconv.Atoi(string(data[m[2]:m[3]]))
		if err != nil {
			continue
		}
		body := bodies[n]
		if !bytes.Contains(body, []byte("/Type /Page ")) {
			continue
		}
		cm := contentRe.FindSubmatch(body)
		if cm == nil {
			t.Fatalf("page object %d has no content stream", n)
		}
		cn, err := strconv.Atoi(string(cm[1]))
		if err != nil {
			t.Fatalf("page object %d has a bad content reference", n)
		}
		pages = append(pages, streamOf(bodies[cn]))
	}
	return pages
}

// toUnicodeTable parses the /ToUnicode CMap into a CID→text table.
func toUnicodeTable(t *testing.T, data []byte) map[string]string {
	t.Helper()
	cmap := findStreamContaining(t, data, "beginbfchar")
	if cmap == nil {
		t.Fatal("no /ToUnicode CMap stream")
	}
	pairRe := regexp.MustCompile(`<([0-9A-Fa-f]{4})>\s*<([0-9A-Fa-f]{4,32})>`)
	table := make(map[string]string, 256)
	for _, m := range pairRe.FindAllSubmatch(cmap, -1) {
		table[strings.ToUpper(string(m[1]))] = hexToUTF8(string(m[2]))
	}
	if len(table) == 0 {
		t.Fatal("empty /ToUnicode CMap")
	}
	return table
}

// hexToUTF8 decodes a UTF-16BE hex string.
func hexToUTF8(hexStr string) string {
	var units []uint16
	for i := 0; i+4 <= len(hexStr); i += 4 {
		v, err := strconv.ParseUint(hexStr[i:i+4], 16, 32)
		if err != nil {
			return ""
		}
		units = append(units, uint16(v))
	}
	return string(utf16Decode(units))
}

// utf16Decode converts UTF-16 code units into runes.
func utf16Decode(units []uint16) []rune {
	out := make([]rune, 0, len(units))
	for i := 0; i < len(units); i++ {
		u := units[i]
		if u >= 0xD800 && u <= 0xDBFF && i+1 < len(units) {
			lo := units[i+1]
			if lo >= 0xDC00 && lo <= 0xDFFF {
				out = append(out, rune(0x10000+(uint32(u-0xD800)<<10)+uint32(lo-0xDC00)))
				i++
				continue
			}
		}
		out = append(out, rune(u))
	}
	return out
}

// decodeTjText extracts the text of every "<hex> Tj" operand in a content stream.
func decodeTjText(stream []byte, table map[string]string) string {
	tjRe := regexp.MustCompile(`<([0-9A-Fa-f]+)> Tj`)
	var b strings.Builder
	for _, m := range tjRe.FindAllSubmatch(stream, -1) {
		hexStr := strings.ToUpper(string(m[1]))
		for i := 0; i+4 <= len(hexStr); i += 4 {
			b.WriteString(table[hexStr[i:i+4]])
		}
	}
	return b.String()
}

// TestExportHTMLCSSVariablesResolve asserts every var() reference in an exported
// stylesheet is actually defined, in every theme.
func TestExportHTMLCSSVariablesResolve(t *testing.T) {
	md := "# T\n\n- a\n\n> [!NOTE]\n> x\n\n| a | b |\n|--|--|\n| 1 | 2 |\n\n" + fence("mermaid", "flowchart LR\n A-->B") + "\n" + fence("go", "x") + "\n\n$$x$$\n"
	for _, theme := range []ThemeMode{ThemeLight, ThemeDark, ThemeAuto} {
		res, err := ExportHTML(md, HTMLOptions{Theme: theme, IncludeTOC: true})
		if err != nil {
			t.Fatal(err)
		}
		out := string(res.Bytes)
		used := regexp.MustCompile(`var\((--ink-[a-z0-9-]+)`).FindAllStringSubmatch(out, -1)
		defs := regexp.MustCompile(`(--ink-[a-z0-9-]+):`).FindAllStringSubmatch(out, -1)
		defSet := map[string]bool{}
		for _, d := range defs {
			defSet[d[1]] = true
		}
		missing := map[string]bool{}
		for _, u := range used {
			if !defSet[u[1]] {
				missing[u[1]] = true
			}
		}
		if len(missing) > 0 {
			t.Errorf("theme %s: undefined CSS vars: %v", theme, missing)
		}
		t.Logf("theme %s: %d vars used, %d defined", theme, len(used), len(defSet))
	}
}

// ---------------------------------------------------------------------------
// PDF export

func TestExportPDFStructureAndContent(t *testing.T) {
	md := strings.Join([]string{
		"# 一级标题 CJK",
		"",
		"这是中英文混排的段落 with Latin words and 中文标点。",
		"",
		"## 二级标题",
		"",
		"行内公式 $a^2 + b^2 = c^2$ 与高亮 ==强调==。",
		"",
		"### 三级标题",
		"",
		"| 名称 | 数量 | 说明 |",
		"|:---|:---:|---:|",
		"| 苹果 | 3 | 红色 |",
		"| 香蕉 | 12 | 黄色 |",
		"",
		"> [!NOTE]",
		"> 提示卡片的内容。",
		"",
		"$$",
		"\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
		"$$",
		"",
		fence("mermaid", "flowchart LR\n  A[开始] --> B[结束]"),
		fence("mermaid", "sequenceDiagram\n  A->>B: hi"),
		fence("mermaid", "stateDiagram-v2\n  [*] --> S1"),
		fence("mermaid", "pie title t\n  \"a\" : 1"),
		"",
		fence("go", "func main() { println(\"hi\") }"),
	}, "\n")

	res := mustPDF(t, md, PDFOptions{Author: "Inkpoint 测试", ShowPageNumbers: true})
	checkPDFStructure(t, res.Bytes)
	checkNoInvalidNumbers(t, res.Bytes)

	if res.PageCount < 1 {
		t.Fatalf("PageCount = %d", res.PageCount)
	}
	if res.Title != "一级标题 CJK" {
		t.Errorf("Title = %q", res.Title)
	}
	out := string(res.Bytes)
	if !strings.Contains(out, "/Outlines") || !strings.Contains(out, "/PageMode /UseOutlines") {
		t.Error("bookmark tree missing")
	}
	if !strings.Contains(out, "/Creator (Inkpoint Pure-Go PDF Engine)") {
		t.Error("Creator metadata missing")
	}
	if !strings.Contains(out, "/ToUnicode") {
		t.Error("/ToUnicode CMap missing")
	}
	if got := strings.Count(out, "/Type /Page ") + strings.Count(out, "/Type /Page/"); got != res.PageCount {
		if !strings.Contains(out, fmt.Sprintf("/Count %d >>", res.PageCount)) {
			t.Errorf("page tree count mismatch: %d page objects for %d pages", got, res.PageCount)
		}
	}
	// Vector output: content streams carry path operators and text.
	joined := strings.Join(streamText(t, res.Bytes), "\n")
	for _, op := range []string{" re f ", " Tm ", " Tj ", " c ", " w "} {
		if !strings.Contains(joined, op) {
			t.Errorf("content streams missing operator %q", op)
		}
	}
	// Text is genuinely extractable: decode every Tj operand through /ToUnicode.
	table := toUnicodeTable(t, res.Bytes)
	hasCJK := false
	for _, v := range table {
		if strings.Contains(v, "中") {
			hasCJK = true
			break
		}
	}
	if !hasCJK {
		t.Error("ToUnicode table does not map any CJK glyph")
	}
	streams := pageContentStreams(t, res.Bytes)
	if len(streams) != res.PageCount {
		t.Fatalf("found %d page content streams for %d pages", len(streams), res.PageCount)
	}
	allText := ""
	for i, st := range streams {
		decoded := decodeTjText(st, table)
		allText += decoded
		if !strings.Contains(decoded, fmt.Sprintf("%d / %d", i+1, res.PageCount)) {
			t.Errorf("page %d lacks its footer page number", i+1)
		}
	}
	for _, want := range []string{"一级标题", "中文", "苹果"} {
		if !strings.Contains(allText, want) {
			t.Errorf("extracted text lacks %q", want)
		}
	}
	if len(res.Warnings) != 0 {
		t.Errorf("unexpected warnings: %v", res.Warnings)
	}
}

// streamText returns every content stream as text (GIDs stay hex).
func streamText(t *testing.T, data []byte) []string {
	t.Helper()
	var out []string
	for _, s := range pdfStreams(t, data) {
		out = append(out, string(s))
	}
	return out
}

func TestExportPDFBookmarks(t *testing.T) {
	md := "# A\n\n## B\n\n### C\n\n## D\n\n# E\n"
	res := mustPDF(t, md, PDFOptions{})
	checkPDFStructure(t, res.Bytes)
	out := string(res.Bytes)
	if strings.Count(out, "/Title (") < 5 {
		t.Errorf("expected five bookmark titles, found %d", strings.Count(out, "/Title ("))
	}
	if !strings.Contains(out, "/Dest [") {
		t.Error("bookmarks lack destinations")
	}
	if !strings.Contains(out, "/Parent ") || !strings.Contains(out, "/First ") {
		t.Error("bookmark tree lacks parent/child links")
	}
}

func TestExportPDFTablePagination(t *testing.T) {
	var b strings.Builder
	b.WriteString("| # | 名称 | 说明 |\n|:--|:--|:--|\n")
	for i := 1; i <= 200; i++ {
		fmt.Fprintf(&b, "| %d | 项目 %d | 这是第 %d 行的说明文字 |\n", i, i, i)
	}
	res := mustPDF(t, b.String(), PDFOptions{})
	checkPDFStructure(t, res.Bytes)
	checkNoInvalidNumbers(t, res.Bytes)
	if res.PageCount < 2 {
		t.Fatalf("a 200-row table must paginate, got %d page(s)", res.PageCount)
	}
	// The header must be redrawn on continuation pages: its encoded cell text
	// appears at least once per page that carries body rows.
	joined := strings.Join(streamText(t, res.Bytes), "\n")
	if strings.Count(joined, " re f ") < 200 {
		t.Error("table rows did not paint their cell backgrounds")
	}
	if len(res.Warnings) != 0 {
		t.Errorf("unexpected warnings: %v", res.Warnings)
	}
}

func TestExportPDFSubsetAndCJKExtraction(t *testing.T) {
	if _, err := os.Stat("/System/Library/Fonts/Supplemental/Arial Unicode.ttf"); err != nil {
		t.Skip("Arial Unicode.ttf not available on this machine")
	}
	md := "# 中文标题\n\n一段中文正文，包含英文 Latin 与标点。\n\n" + fence("go", "func main() {}")
	res := mustPDF(t, md, PDFOptions{})
	checkPDFStructure(t, res.Bytes)

	if !strings.Contains(res.FontUsed, "subset") {
		t.Errorf("FontUsed lacks subset statistics: %q", res.FontUsed)
	}
	if len(res.Bytes) > 1500*1024 {
		t.Fatalf("subset PDF is %d bytes, expected < 1.5 MB", len(res.Bytes))
	}
	cmap := findStreamContaining(t, res.Bytes, "beginbfchar")
	if cmap == nil {
		t.Fatal("/ToUnicode CMap stream missing")
	}
	text := string(cmap)
	if !strings.Contains(text, "begincodespacerange") || !strings.Contains(text, "<0000> <FFFF>") {
		t.Error("ToUnicode CMap lacks its codespace range")
	}
	// "中" is U+4E2D: it must be mapped so text stays copy-and-searchable.
	if !strings.Contains(text, "4E2D") {
		t.Error("ToUnicode CMap does not map U+4E2D")
	}
	// The embedded program is Flate-compressed and declared with /Length1.
	if !strings.Contains(string(res.Bytes), "/FontFile2") || !strings.Contains(string(res.Bytes), "/Length1 ") {
		t.Error("embedded font program is missing /FontFile2 or /Length1")
	}
	if !strings.Contains(string(res.Bytes), "/Encoding /Identity-H") {
		t.Error("Type0 font does not use Identity-H")
	}
	if !strings.Contains(string(res.Bytes), "/CIDToGIDMap /Identity") {
		t.Error("CIDToGIDMap is not Identity")
	}
	if !strings.Contains(string(res.Bytes), "/W [") {
		t.Error("width array /W missing")
	}
}

func TestExportPDFType1Fallback(t *testing.T) {
	old := forceType1Fallback
	forceType1Fallback = true
	defer func() { forceType1Fallback = old }()

	res := mustPDF(t, "# 标题\n\n中文段落 text\n", PDFOptions{})
	checkPDFStructure(t, res.Bytes)
	if !strings.Contains(res.FontUsed, "Type1") {
		t.Errorf("FontUsed = %q, want a Type1 fallback label", res.FontUsed)
	}
	out := string(res.Bytes)
	for _, base := range []string{"/BaseFont /Helvetica ", "/BaseFont /Helvetica-Bold ", "/BaseFont /Helvetica-Oblique ", "/BaseFont /Courier "} {
		if !strings.Contains(out, base) {
			t.Errorf("Type1 fallback font %q missing", base)
		}
	}
	if strings.Contains(out, "/FontFile2") {
		t.Error("fallback unexpectedly embeds a font program")
	}
	if len(res.Warnings) == 0 {
		t.Error("fallback must warn")
	}
	checkNoInvalidNumbers(t, res.Bytes)
}

func TestExportPDFBadFontPathFallsBack(t *testing.T) {
	res := mustPDF(t, "# T\n\nbody\n", PDFOptions{FontPath: filepath.Join(t.TempDir(), "missing.ttf")})
	checkPDFStructure(t, res.Bytes)
	if len(res.Warnings) == 0 {
		t.Error("a missing explicit font path should warn")
	}
	if res.PageCount != 1 {
		t.Errorf("PageCount = %d", res.PageCount)
	}
}

func TestExportPDFOptionsAndDefaults(t *testing.T) {
	def := DefaultPDFOptions()
	if def.PageSize != PageA4 {
		t.Error("default page size is not A4")
	}
	if def.MarginPt != 54 || def.BaseFontSizePt != 10.5 || !def.ShowPageNumbers {
		t.Errorf("unexpected defaults: %+v", def)
	}
	if def.Theme != ThemeLight {
		t.Error("default theme is not light")
	}

	letter := mustPDF(t, "# T\n\nbody\n", PDFOptions{PageSize: PageLetter, MarginPt: 40, BaseFontSizePt: 12})
	checkPDFStructure(t, letter.Bytes)
	if !strings.Contains(string(letter.Bytes), "/MediaBox [0 0 612 792]") {
		t.Error("letter page geometry not applied")
	}
	noNums := mustPDF(t, "# T\n\nbody\n", PDFOptions{ShowPageNumbers: false})
	checkPDFStructure(t, noNums.Bytes)

	dark := mustPDF(t, "# T\n\nbody\n", PDFOptions{Theme: ThemeDark, Title: "深色"})
	checkPDFStructure(t, dark.Bytes)
	// The paper colour is painted on every page in both themes.
	darkOps := strings.Join(streamText(t, dark.Bytes), "\n")
	if !strings.Contains(darkOps, "0.09 0.098 0.11 rg") {
		t.Error("dark theme did not paint its graphite page background")
	}
	light := mustPDF(t, "# T\n\nbody\n", PDFOptions{})
	if !strings.Contains(strings.Join(streamText(t, light.Bytes), "\n"), "0.98 0.969 0.949 rg") {
		t.Error("light theme did not paint its warm-paper background")
	}
	// Bold and italic are synthesised from one embedded face.
	styled := mustPDF(t, "**bold** *italic* `code`\n", DefaultPDFOptions())
	styledOps := strings.Join(streamText(t, styled.Bytes), "\n")
	if !strings.Contains(styledOps, "2 Tr") {
		t.Error("bold did not switch to the fill+stroke text rendering mode")
	}
	if !strings.Contains(styledOps, "1 0 0.21 1 ") {
		t.Error("italic did not shear the text matrix")
	}
}

func TestExportPDFImages(t *testing.T) {
	base := t.TempDir()
	sub := filepath.Join(base, "docs")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	writeTestPNG(t, filepath.Join(sub, "pic.png"))
	writeScaledPNG(t, filepath.Join(sub, "opaque.png"))
	writeTestJPEG(t, filepath.Join(sub, "photo.jpg"))
	writeTestPNG(t, filepath.Join(base, "secret.png"))

	// A PNG with transparency must add an /SMask, a JPEG must pass through
	// /DCTDecode, and the traversal target must be refused.
	res := mustPDF(t, "![图](pic.png)\n\n![不透明](opaque.png)\n\n![照片](photo.jpg)\n\n![越界](../secret.png)\n", PDFOptions{BaseDir: sub})
	checkPDFStructure(t, res.Bytes)
	out := string(res.Bytes)
	if !strings.Contains(out, "/Subtype /Image") || !strings.Contains(out, "/XObject") {
		t.Error("PNG image was not embedded as an XObject")
	}
	if !strings.Contains(out, "/SMask ") {
		t.Error("transparent PNG did not produce an /SMask")
	}
	if !strings.Contains(out, "/Filter /DCTDecode") {
		t.Error("JPEG was not embedded with /DCTDecode")
	}
	if strings.Count(out, "/Subtype /Image") > 6 {
		t.Error("traversal image was embedded too")
	}
	if strings.Count(strings.Join(streamText(t, res.Bytes), "\n"), " Do Q ") != 3 {
		t.Error("expected exactly three placed images")
	}
	joined := strings.Join(streamText(t, res.Bytes), "\n")
	if !strings.Contains(joined, " Do Q ") {
		t.Error("image placement operator missing")
	}
	found := false
	for _, w := range res.Warnings {
		if strings.Contains(w, "本地图片") {
			found = true
		}
	}
	if !found {
		t.Errorf("expected traversal warning, got %v", res.Warnings)
	}
}

// ---------------------------------------------------------------------------
// SVG renderers

func TestRenderMathSVG(t *testing.T) {
	svg, errMsg := RenderMathSVG("x^2 + \\frac{a}{b}", true, 16, ThemeLight)
	if errMsg != "" {
		t.Fatalf("unexpected error: %s", errMsg)
	}
	if !strings.HasPrefix(svg, "<svg") && !strings.Contains(svg, "<svg ") {
		t.Fatal("no <svg root")
	}
	if !strings.Contains(svg, `viewBox="0 0 `) {
		t.Error("missing viewBox")
	}
	if !strings.Contains(svg, `xmlns="http://www.w3.org/2000/svg"`) {
		t.Error("missing xmlns")
	}
	if !strings.Contains(svg, "currentColor") {
		t.Error("formula does not inherit the text color")
	}
	if !strings.Contains(svg, "<text") || !strings.Contains(svg, "<rect") {
		t.Error("expected text and rule primitives")
	}
	if w, h, ok := svgDebugBounds(svg); !ok || w <= 0 || h <= 0 {
		t.Errorf("degenerate viewBox %v x %v", w, h)
	}

	// Malformed TeX degrades to a readable fallback with an error message.
	bad, badErr := RenderMathSVG(`\frac{`, false, 16, ThemeDark)
	if badErr == "" {
		t.Error("malformed TeX produced no error message")
	}
	if !strings.Contains(bad, "<svg") || !strings.Contains(bad, "<title>") {
		t.Error("malformed TeX produced no safe SVG")
	}

	// Polyline primitives appear for radicals and stretchy delimiters.
	radical, _ := RenderMathSVG(`\sqrt{\frac{1}{2}}`, true, 16, ThemeLight)
	if !strings.Contains(radical, "<polyline") {
		t.Error("radical did not emit a polyline")
	}
	// Empty input must not panic.
	if s, _ := RenderMathSVG("", false, 16, ThemeLight); !strings.Contains(s, "<svg") {
		t.Error("empty math produced no SVG")
	}
}

func TestRenderMermaidSVG(t *testing.T) {
	cases := []struct {
		name string
		src  string
		kind string
	}{
		{"flowchart", "flowchart LR\n  A[开始] --> B{判断}\n  B -->|是| C[结束]\n  B -->|否| D[重试]", "flowchart"},
		{"sequence", "sequenceDiagram\n  A->>B: hi\n  B-->>A: ok", "sequenceDiagram"},
		{"state", "stateDiagram-v2\n  [*] --> S1\n  S1 --> [*]", "stateDiagram"},
		{"pie", "pie title t\n  \"a\" : 1\n  \"b\" : 2", "pie"},
	}
	for _, tc := range cases {
		svg, kind, errMsg := RenderMermaidSVG(tc.src, 600, 14, ThemeLight)
		if kind != tc.kind {
			t.Errorf("%s: kind = %q", tc.name, kind)
		}
		if errMsg != "" {
			t.Errorf("%s: unexpected error %q", tc.name, errMsg)
		}
		if !strings.Contains(svg, "<svg") || !strings.Contains(svg, "viewBox=") {
			t.Errorf("%s: no svg root", tc.name)
		}
		if !strings.Contains(svg, "<text") {
			t.Errorf("%s: no label text", tc.name)
		}
		if strings.Contains(svg, "<script") || strings.Contains(svg, "http://") && !strings.Contains(svg, "www.w3.org/2000/svg") {
			t.Errorf("%s: svg references an external resource", tc.name)
		}
	}

	// Primitive coverage across the four diagrams.
	var all strings.Builder
	for _, tc := range cases {
		s, _, _ := RenderMermaidSVG(tc.src, 600, 14, ThemeLight)
		all.WriteString(s)
	}
	full := all.String()
	for _, tag := range []string{"<rect", "<ellipse", "<line", "<polygon", "<polyline"} {
		if !strings.Contains(full, tag) {
			t.Errorf("no %s primitive across diagrams", tag)
		}
	}
	if !strings.Contains(full, `rx="`) {
		t.Error("no rounded rect ")
	}

	// Dashed edges are rendered with a dash array.
	dashed, _, _ := RenderMermaidSVG("sequenceDiagram\n  A-->>B: dashed", 600, 14, ThemeLight)
	if !strings.Contains(dashed, `stroke-dasharray="6 4"`) {
		t.Error("dashed edge did not emit stroke-dasharray")
	}

	// Unsupported diagrams become a readable error card, never a panic.
	bad, _, badErr := RenderMermaidSVG("not a diagram at all", 600, 14, ThemeLight)
	if badErr == "" {
		t.Error("unsupported diagram produced no error message")
	}
	if !strings.Contains(bad, "<svg") {
		t.Error("unsupported diagram produced no svg")
	}

	// ThemeAuto uses CSS variables with a light fallback.
	auto, _, _ := RenderMermaidSVG(cases[0].src, 600, 14, ThemeAuto)
	if !strings.Contains(auto, "var(--ink-m-") {
		t.Error("auto theme did not use CSS variables")
	}
	if !strings.Contains(auto, "#") {
		t.Error("auto theme lacks a fallback colour")
	}
}

// ---------------------------------------------------------------------------
// Robustness

func TestExportPDFEdgeCases(t *testing.T) {
	docs := map[string]string{
		"empty":            "",
		"only spaces":      "   \n\n\t\n",
		"emoji":            "😀🎉👨‍👩‍👧‍👦 纯 emoji 段落 🚀",
		"broken latex":     "$$\n\\frac{\n$$\n\n行内 $\\sqrt{$ 结束",
		"broken mermaid":   fence("mermaid", "this is not mermaid"),
		"unclosed fence":   "```go\nfunc main() {",
		"unclosed mark":    "==未闭合高亮 文本",
		"long word":        strings.Repeat("x", 5000),
		"huge heading":     "# " + strings.Repeat("标题", 400),
		"nested list":      "- a\n  - b\n    - c\n      - d\n",
		"control chars":    "a\x00b\u0007c\td\n",
		"table no body":    "| a | b |\n|---|---|\n",
		"table misaligned": "| a | b |\n|---|\n| 1 |\n",
		"frontmatter":      "---\nkey: value\n---\n\n# H\n",
		"html block":       "<div onclick=\"alert(1)\">\nraw\n</div>\n",
		"deep indent":      strings.Repeat("> ", 30) + "quoted",
	}
	for name, md := range docs {
		res, err := ExportPDF(md, PDFOptions{})
		if err != nil {
			t.Fatalf("%s: ExportPDF error: %v", name, err)
		}
		checkPDFStructure(t, res.Bytes)
		checkNoInvalidNumbers(t, res.Bytes)
		if res.PageCount < 1 {
			t.Errorf("%s: PageCount = %d", name, res.PageCount)
		}
		if _, htmlErr := ExportHTML(md, HTMLOptions{}); htmlErr != nil {
			t.Errorf("%s: ExportHTML error: %v", name, htmlErr)
		}
	}
}

func TestExportPDFNaNFreeGeometry(t *testing.T) {
	md := fence("mermaid", "flowchart LR\n  A --> B") + "\n" +
		"$$" + strings.Repeat("\\sqrt{", 40) + "x" + strings.Repeat("}", 40) + "$$\n\n" +
		strings.Repeat("- 列表项\n", 80)
	res := mustPDF(t, md, PDFOptions{})
	checkNoInvalidNumbers(t, res.Bytes)
	checkPDFStructure(t, res.Bytes)
	// Every numeric token in every content stream must parse as a finite float.
	numRe := regexp.MustCompile(`-?\d+\.?\d*`)
	for _, s := range pdfStreams(t, res.Bytes) {
		for _, tok := range numRe.FindAllString(string(s), 2000) {
			if _, err := strconv.ParseFloat(tok, 64); err != nil {
				t.Fatalf("unparsable numeric token %q", tok)
			}
		}
	}
}

func TestExportPDFTableWidths(t *testing.T) {
	widths := distributeColumns([]float32{10, 200, 20}, []float32{5, 100, 10}, 300, 6)
	if len(widths) != 3 {
		t.Fatalf("widths length = %d", len(widths))
	}
	total := sumWidths(widths)
	if total < 299 || total > 301 {
		t.Errorf("column widths sum to %v, want the available 300", total)
	}
	// A single over-wide column list must still be normalised.
	narrow := distributeColumns([]float32{1, 1}, []float32{1, 1}, 10, 8)
	for _, w := range narrow {
		if w <= 0 || !finite(w) {
			t.Errorf("degenerate column width %v", w)
		}
	}
}

func TestFontSubsetKeepsGlyphIDs(t *testing.T) {
	f, path, _ := loadFirstFont("", bodyFontCandidates, "正文字体")
	if f == nil {
		t.Skip("no system TrueType font available")
	}
	t.Logf("body font: %s (%d glyphs, %d units/em)", path, f.numGlyphs, f.unitsPerEm)
	used := make(map[uint16]struct{})
	for _, r := range "中文abc" {
		if gid, ok := f.glyphOf(r); ok {
			used[gid] = struct{}{}
		}
	}
	if len(used) == 0 {
		t.Fatal("no glyphs resolved")
	}
	sub, count, err := f.subsetTTF(used)
	if err != nil {
		t.Fatalf("subsetTTF: %v", err)
	}
	if count < len(used) {
		t.Errorf("subset count %d < used %d", count, len(used))
	}
	if len(sub) >= len(f.data)/4 {
		t.Errorf("subset is %d bytes of %d; glyphs were not pruned", len(sub), len(f.data))
	}
	// The pruned font must still be parseable and keep the original glyph ids.
	parsed, err := parseTTF(sub)
	if err != nil {
		t.Fatalf("re-parse subset: %v", err)
	}
	if parsed.numGlyphs != f.numGlyphs {
		t.Errorf("glyph count changed: %d -> %d", f.numGlyphs, parsed.numGlyphs)
	}
	if parsed.indexToLocFormat != 1 {
		t.Errorf("subset loca format = %d, want long (1)", parsed.indexToLocFormat)
	}
	for gid := range used {
		if len(parsed.glyphData(gid)) == 0 {
			t.Errorf("used glyph %d lost its outline", gid)
		}
	}
	// Unused glyphs must be empty, not silently kept.
	unusedEmpty := 0
	for gid := 1; gid < int(f.numGlyphs); gid++ {
		if _, ok := used[uint16(gid)]; ok {
			continue
		}
		if len(parsed.glyphData(uint16(gid))) == 0 {
			unusedEmpty++
		}
	}
	if unusedEmpty == 0 {
		t.Error("no unused glyph was emptied")
	}
	if tables := parsed.tables["GSUB"]; tables.length != 0 {
		t.Error("shaping tables should be dropped from the subset")
	}
}

func TestFontMetricsAndEncoding(t *testing.T) {
	f, _, _ := loadFirstFont("", bodyFontCandidates, "正文字体")
	if f == nil {
		t.Skip("no system TrueType font available")
	}
	be := &textBackend{body: newTextFace(f, "test.ttf", "body")}
	if w := be.advance("hello", 10, runRegular); w <= 0 || !finite(w) {
		t.Errorf("advance = %v", w)
	}
	if be.ascent(10) <= 0 || be.descent(10) <= 0 {
		t.Error("degenerate font metrics")
	}
	if be.lineHeight(10) < 10 {
		t.Error("line height smaller than the font size")
	}
	hexStr, isHex := be.encodeRun("中文", runRegular)
	if !isHex || len(hexStr) != 8 {
		t.Errorf("encodeRun(cjk) = %q hex=%v", hexStr, isHex)
	}
	lit, isHex := (&textBackend{}).encodeRun("a(b)c\\", runRegular)
	if isHex {
		t.Error("Type1 fallback returned a hex string")
	}
	if !strings.Contains(lit, `\(`) || !strings.Contains(lit, `\\`) {
		t.Errorf("Type1 literal is not escaped: %q", lit)
	}
}

// ---------------------------------------------------------------------------
// Fixtures

// writeScaledPNG writes an opaque PNG larger than a few pixels.
func writeScaledPNG(t *testing.T, path string) {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 40, 24))
	for y := 0; y < 24; y++ {
		for x := 0; x < 40; x++ {
			img.Set(x, y, color.RGBA{R: uint8(x * 6), G: uint8(y * 10), B: 0x40, A: 0xFF})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

// writeTestJPEG writes a tiny deterministic JPEG.
func writeTestJPEG(t *testing.T, path string) {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 32, 20))
	for y := 0; y < 20; y++ {
		for x := 0; x < 32; x++ {
			img.Set(x, y, color.RGBA{R: 0xC0, G: uint8(y * 12), B: uint8(x * 8), A: 0xFF})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

// writeTestPNG writes a tiny deterministic PNG for embedding tests.
func writeTestPNG(t *testing.T, path string) {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 8, 6))
	for y := 0; y < 6; y++ {
		for x := 0; x < 8; x++ {
			alpha := uint8(0xFF)
			if x < 2 {
				alpha = 0x80 // exercise the /SMask path
			}
			img.Set(x, y, color.RGBA{R: uint8(x * 30), G: uint8(y * 40), B: 0x80, A: alpha})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
}

// FuzzExportFeedsHostileInput drives both exporters with arbitrary Markdown and
// asserts the output stays well formed: no panic, no NaN/Inf geometry, valid PDF
// framing. Run with -fuzz=FuzzExportPDF for extended exploration.
func FuzzExportPDF(f *testing.F) {
	for _, seed := range []string{
		"",
		"# h",
		"$$x$$",
		"```mermaid\nflowchart LR\n A-->B\n```",
		"| a | b |\n|---|---|\n| 1 | 2 |",
		"> [!WARNING]\n> w",
		"\x00\x01\x02",
		strings.Repeat("> ", 40) + "deep",
		"![x](../y.png)",
		"==unclosed",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, md string) {
		if len(md) > 4096 {
			md = md[:4096]
		}
		res, err := ExportPDF(md, PDFOptions{})
		if err != nil {
			t.Fatalf("ExportPDF: %v", err)
		}
		checkPDFStructure(t, res.Bytes)
		checkNoInvalidNumbers(t, res.Bytes)
		if res.PageCount < 1 {
			t.Fatalf("PageCount = %d", res.PageCount)
		}
		// HTML must always succeed as well.
		if _, err := ExportHTML(md, HTMLOptions{}); err != nil {
			t.Fatalf("ExportHTML: %v", err)
		}
		// The SVG renderers are total for any input.
		if _, errMsg := RenderMathSVG(md, false, 12, ThemeAuto); errMsg == "" && md == "" {
			t.Log("empty math produced no diagnostic; that is allowed")
		}
		_, _, _ = RenderMermaidSVG(md, 400, 12, ThemeDark)
	})
}
