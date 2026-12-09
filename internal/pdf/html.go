package pdf

import (
	"encoding/base64"
	"fmt"
	htmlpkg "html"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/wmasfoe/md-editor/internal/storage"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/table"
)

// ExportHTML renders Markdown source to a self-contained offline HTML5 document
// using Inkpoint's own parser, table engine, pure-Go LaTeX SVG renderer, and
// pure-Go Mermaid SVG renderer. Zero external JS/CSS/CDN links.
//
// Raw HTML written in the Markdown is shown as escaped text rather than
// injected, links with unsafe schemes (javascript:, data:, vbscript:, …) are
// dropped, and local images are only inlined after storage.SafeResolveRelative
// proves they stay inside BaseDir.
func ExportHTML(markdown string, opts HTMLOptions) (*ExportResult, error) {
	opts = sanitizeHTMLOptions(opts)
	r := &htmlRenderer{
		opts:  opts,
		doc:   syntax.New(),
		slugs: make(map[int]string),
	}
	r.doc.Set(markdown)
	r.outline = r.doc.Outline()
	for _, h := range r.outline {
		r.slugs[h.BlockIdx] = h.Slug
	}
	title := r.resolveTitle()

	var body strings.Builder
	body.WriteString(`<div class="ink-doc-wrap">` + "\n")
	if opts.IncludeTOC {
		body.WriteString(r.renderTOC())
	}
	body.WriteString(`<main class="ink-doc" role="main">` + "\n")
	r.out = &body
	r.renderBlocks(0)
	body.WriteString("</main>\n</div>\n")

	var page strings.Builder
	page.Grow(body.Len() + 8192)
	page.WriteString("<!DOCTYPE html>\n")
	page.WriteString(`<html lang="zh-CN" data-theme="` + string(opts.Theme) + `">` + "\n<head>\n")
	page.WriteString(`<meta charset="utf-8">` + "\n")
	page.WriteString(`<meta name="viewport" content="width=device-width, initial-scale=1">` + "\n")
	page.WriteString(`<meta name="generator" content="Inkpoint Offline HTML Export">` + "\n")
	page.WriteString(`<title>` + htmlpkg.EscapeString(title) + `</title>` + "\n")
	page.WriteString("<style>\n")
	page.WriteString(r.stylesheet())
	page.WriteString("</style>\n</head>\n<body>\n")
	page.WriteString(body.String())
	page.WriteString("</body>\n</html>\n")

	return &ExportResult{
		Bytes:     []byte(page.String()),
		PageCount: 1,
		Title:     title,
		FontUsed:  "system-ui (HTML)",
		Warnings:  r.warnings,
	}, nil
}

// htmlRenderer renders one Markdown document to standalone HTML.
type htmlRenderer struct {
	opts     HTMLOptions
	doc      *syntax.Document
	outline  []syntax.HeadingItem
	slugs    map[int]string
	out      *strings.Builder
	warnings []string
}

// warnf records one non-fatal export warning.
func (r *htmlRenderer) warnf(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	for _, w := range r.warnings {
		if w == msg {
			return
		}
	}
	if len(r.warnings) < 64 {
		r.warnings = append(r.warnings, msg)
	}
}

// resolveTitle picks the document title: explicit option, then first H1, then
// the Inkpoint default.
func (r *htmlRenderer) resolveTitle() string {
	if t := strings.TrimSpace(r.opts.Title); t != "" {
		return t
	}
	for _, h := range r.outline {
		if h.Level == 1 {
			if t := strings.TrimSpace(h.Text); t != "" {
				return t
			}
		}
	}
	if len(r.outline) > 0 {
		if t := strings.TrimSpace(r.outline[0].Text); t != "" {
			return t
		}
	}
	return defaultDocTitle
}

// renderTOC renders the optional table of contents.
func (r *htmlRenderer) renderTOC() string {
	if len(r.outline) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString(`<nav class="ink-toc" aria-label="目录">` + "\n")
	b.WriteString(`<p class="ink-toc-title">目录</p>` + "\n")
	b.WriteString("<ul>\n")
	for _, h := range r.outline {
		if h.Level > 3 {
			continue
		}
		depth := int(h.Level) - 1
		b.WriteString(`<li class="ink-toc-l` + strconv.Itoa(depth) + `"><a href="#` + htmlpkg.EscapeString(h.Slug) + `">` +
			htmlpkg.EscapeString(h.Text) + `</a></li>` + "\n")
	}
	b.WriteString("</ul>\n</nav>\n")
	return b.String()
}

// renderBlocks renders the children of block parent.
func (r *htmlRenderer) renderBlocks(parent int) {
	for i := range r.doc.Raw().Children(parent) {
		r.renderBlock(i)
	}
}

// renderBlock dispatches on the block kind.
func (r *htmlRenderer) renderBlock(idx int) {
	raw := r.doc.Raw()
	b := raw.Block(idx)
	switch b.Kind {
	case parser.Paragraph:
		if r.doc.LineCount(idx) == 0 {
			return // an alert's bare marker line
		}
		if fig := r.standaloneImage(idx); fig != "" {
			r.out.WriteString(fig)
			return
		}
		r.out.WriteString("<p>")
		r.renderInlines(r.doc.Inlines(idx))
		r.out.WriteString("</p>\n")
	case parser.Heading:
		level := b.Level
		if level < 1 {
			level = 1
		} else if level > 6 {
			level = 6
		}
		id := r.slugs[idx]
		attr := ""
		if id != "" {
			attr = ` id="` + htmlpkg.EscapeString(id) + `"`
		}
		tag := "h" + strconv.Itoa(level)
		r.out.WriteString("<" + tag + attr + ">")
		r.renderInlines(r.doc.Inlines(idx))
		r.out.WriteString("</" + tag + ">\n")
	case parser.ThematicBreak:
		r.out.WriteString("<hr>\n")
	case parser.CodeBlock:
		r.renderCodeBlock(idx)
	case parser.HTMLBlock:
		r.out.WriteString(`<pre class="ink-raw-html" aria-label="原始 HTML（已转义）"><code>` +
			htmlpkg.EscapeString(blockContent(r.doc, idx)) + "</code></pre>\n")
	case parser.Quote:
		r.renderQuote(idx)
	case parser.List:
		r.renderList(idx)
	case parser.Item:
		r.renderItem(idx)
	case parser.Table:
		r.renderTable(idx)
	case parser.MathBlock:
		r.renderMathBlock(idx)
	case parser.FootnoteDefinition:
		r.renderFootnote(idx)
	case parser.TableRow, parser.TableCell, parser.Root, parser.Frontmatter:
		// Frontmatter is metadata for the caller: an export hides it.
	}
}

// renderQuote renders a block quote, or the GitHub alert card it may be.
func (r *htmlRenderer) renderQuote(idx int) {
	b := r.doc.Raw().Block(idx)
	if b.Alert == parser.NoAlert {
		r.out.WriteString("<blockquote>\n")
		r.renderBlocks(idx)
		r.out.WriteString("</blockquote>\n")
		return
	}
	name := alertNameLower(int(b.Alert))
	tag := strings.ToUpper(name)
	r.out.WriteString(`<div class="ink-alert ink-alert-` + name + `" role="note">` + "\n")
	r.out.WriteString(`<p class="ink-alert-title"><span class="ink-alert-icon" aria-hidden="true">` +
		alertGlyph(int(b.Alert)) + `</span>` + tag + `</p>` + "\n")
	r.out.WriteString(`<div class="ink-alert-body">` + "\n")
	r.renderBlocks(idx)
	r.out.WriteString("</div>\n</div>\n")
}

// alertGlyph returns a text glyph for an alert kind (no icon font, no CDN).
func alertGlyph(alert int) string {
	switch alert {
	case 2:
		return "◆"
	case 3:
		return "❕"
	case 4:
		return "⚠"
	case 5:
		return "⛔"
	default:
		return "ℹ"
	}
}

// renderList renders a bullet or ordered list.
func (r *htmlRenderer) renderList(idx int) {
	b := r.doc.Raw().Block(idx)
	tag := "ul"
	attr := ""
	if b.Ordered {
		tag = "ol"
		if b.Number > 1 {
			attr = ` start="` + strconv.Itoa(b.Number) + `"`
		}
	}
	if !b.Tight {
		attr += ` class="ink-loose"`
	}
	r.out.WriteString("<" + tag + attr + ">\n")
	r.renderBlocks(idx)
	r.out.WriteString("</" + tag + ">\n")
}

// renderItem renders one list item, its task checkbox included.
func (r *htmlRenderer) renderItem(idx int) {
	b := r.doc.Raw().Block(idx)
	hasTask := b.Task != parser.NoTask
	check := ""
	if b.Task == parser.Checked {
		check = " checked"
	}
	r.out.WriteString("<li>")
	if hasTask {
		r.out.WriteString(`<input type="checkbox" class="ink-task" disabled` + check + `> `)
	}
	if b.Parent >= 0 {
		parent := r.doc.Raw().Block(b.Parent)
		if parent.Kind == parser.List && parent.Tight {
			r.renderTightChildren(idx)
			r.out.WriteString("</li>\n")
			return
		}
	}
	r.out.WriteString("\n")
	r.renderBlocks(idx)
	r.out.WriteString("</li>\n")
}

// renderTightChildren renders a tight item's paragraphs without <p> wrappers.
func (r *htmlRenderer) renderTightChildren(parent int) {
	for i := range r.doc.Raw().Children(parent) {
		b := r.doc.Raw().Block(i)
		if b.Kind == parser.Paragraph && r.doc.LineCount(i) > 0 {
			r.renderInlines(r.doc.Inlines(i))
			continue
		}
		r.renderBlock(i)
	}
}

// renderTable renders a GFM table through Inkpoint's table engine.
func (r *htmlRenderer) renderTable(idx int) {
	b := r.doc.Raw().Block(idx)
	src := r.doc.Source()
	tbl, ok := table.Parse(src, b.Start, b.End)
	if !ok {
		r.warnf("表格解析失败，已按普通段落输出（块 #%d）", idx)
		r.renderBlocks(idx)
		return
	}
	r.out.WriteString("<div class=\"ink-table-wrap\">\n<table>\n")
	if len(tbl.Rows) > 0 && tbl.Rows[0].Header {
		r.out.WriteString("<thead><tr>")
		for col, cell := range tbl.Rows[0].Cells {
			r.out.WriteString("<th" + tableAlignStyle(tbl, col) + ">" + r.renderInlineMarkdown(cell.Raw) + "</th>")
		}
		r.out.WriteString("</tr></thead>\n")
	}
	r.out.WriteString("<tbody>\n")
	for _, row := range tbl.Rows {
		if row.Header {
			continue
		}
		r.out.WriteString("<tr>")
		for col, cell := range row.Cells {
			r.out.WriteString("<td" + tableAlignStyle(tbl, col) + ">" + r.renderInlineMarkdown(cell.Raw) + "</td>")
		}
		r.out.WriteString("</tr>\n")
	}
	r.out.WriteString("</tbody>\n</table>\n</div>\n")
}

// tableAlignStyle returns the text-align style attribute of column col.
func tableAlignStyle(tbl *table.Table, col int) string {
	if tbl == nil || col < 0 || col >= len(tbl.Aligns) {
		return ""
	}
	switch tbl.Aligns[col] {
	case table.AlignCenter:
		return ` style="text-align:center"`
	case table.AlignRight:
		return ` style="text-align:right"`
	case table.AlignLeft:
		return ` style="text-align:left"`
	}
	return ""
}

// renderCodeBlock renders a fenced or indented code block, dispatching mermaid
// diagrams to the pure-Go Mermaid SVG renderer.
func (r *htmlRenderer) renderCodeBlock(idx int) {
	code := strings.TrimRight(blockContent(r.doc, idx), "\n")
	lang := strings.ToLower(strings.TrimSpace(r.doc.Raw().Block(idx).Language()))
	if lang == "mermaid" {
		svg, kind, errMsg := RenderMermaidSVG(code, 0, 14, r.opts.Theme)
		if errMsg != "" {
			r.warnf("Mermaid (%s) 渲染警告: %s", kind, errMsg)
			r.out.WriteString(`<div class="ink-mermaid-error" role="note">` + "\n")
			r.out.WriteString(`<p class="ink-mermaid-error-title">Mermaid 渲染失败</p>` + "\n")
			r.out.WriteString("<pre><code>" + htmlpkg.EscapeString(code) + "</code></pre>\n")
			r.out.WriteString(`<p class="ink-mermaid-error-detail">` + htmlpkg.EscapeString(errMsg) + "</p>\n</div>\n")
			return
		}
		r.out.WriteString(`<figure class="ink-mermaid" data-diagram="` + htmlpkg.EscapeString(kind) + `">` + "\n")
		r.out.WriteString(svg)
		r.out.WriteString("</figure>\n")
		return
	}
	badge := ""
	if lang != "" {
		badge = `<span class="ink-code-lang">` + htmlpkg.EscapeString(lang) + `</span>`
	}
	r.out.WriteString(`<div class="ink-code-block">` + badge + `<pre><code class="language-` +
		htmlpkg.EscapeString(lang) + `">`)
	toks := syntax.HighlightCode(lang, code)
	if len(toks) == 0 {
		r.out.WriteString(htmlpkg.EscapeString(code))
	}
	for _, t := range toks {
		start, end := clampRange(t.Start, t.End, len(code))
		if start >= end {
			continue
		}
		cls := "tok-" + t.Kind
		r.out.WriteString(`<span class="` + htmlpkg.EscapeString(cls) + `">` + htmlpkg.EscapeString(code[start:end]) + "</span>")
	}
	r.out.WriteString("</code></pre></div>\n")
}

// renderMathBlock renders display math as an inline SVG card.
func (r *htmlRenderer) renderMathBlock(idx int) {
	texSrc := strings.TrimRight(blockContent(r.doc, idx), "\n")
	svg, errMsg := RenderMathSVG(texSrc, true, float32(r.opts.FontSizePx)*1.05, r.opts.Theme)
	cls := "ink-math-block"
	detail := ""
	if errMsg != "" {
		r.warnf("公式 (%s) 渲染警告: %s", shortLabel(texSrc), errMsg)
		cls += " ink-math-error"
		detail = `<p class="ink-math-error-detail">` + htmlpkg.EscapeString(errMsg) + `</p>`
	}
	r.out.WriteString(`<div class="` + cls + `">` + "\n")
	r.out.WriteString(svg)
	r.out.WriteString(detail)
	r.out.WriteString("</div>\n")
}

// renderFootnote renders a footnote definition.
func (r *htmlRenderer) renderFootnote(idx int) {
	b := r.doc.Raw().Block(idx)
	label := b.Label()
	r.out.WriteString(`<aside class="ink-footnote" id="fn-` + htmlpkg.EscapeString(label) + `">` + "\n")
	r.out.WriteString(`<p class="ink-footnote-label">[^` + htmlpkg.EscapeString(label) + `]</p>` + "\n")
	r.renderBlocks(idx)
	r.out.WriteString("</aside>\n")
}

// standaloneImage renders a paragraph that is only a single image as a figure.
func (r *htmlRenderer) standaloneImage(idx int) string {
	in := r.doc.Inlines(idx)
	if len(in) == 0 || in[0].Kind != parser.Image || in[0].Next != len(in) {
		return ""
	}
	n := in[0]
	src, ok := r.imageSrc(n.Dest)
	if !ok {
		return `<figure class="ink-figure ink-figure-missing"><figcaption>` + htmlpkg.EscapeString(inlineRangeText(in, 1, n.Next)) +
			`</figcaption></figure>` + "\n"
	}
	alt := inlineRangeText(in, 1, n.Next)
	if alt == "" {
		alt = shortLabel(n.Dest)
	}
	title := ""
	if n.Title != "" {
		title = ` title="` + htmlpkg.EscapeString(n.Title) + `"`
	}
	return `<figure class="ink-figure"><img src="` + htmlpkg.EscapeString(src) + `" alt="` +
		htmlpkg.EscapeString(alt) + `"` + title + ` loading="lazy"></figure>` + "\n"
}

// renderInlines renders the inline content of block inlines.
func (r *htmlRenderer) renderInlines(in []parser.Inline) {
	r.inlines(in, 0, len(in))
}

// inlines renders inlines [from, to) honoring the Next child links.
func (r *htmlRenderer) inlines(in []parser.Inline, from, to int) {
	if r.out == nil {
		return
	}
	for k := from; k < to && k < len(in); k = in[k].Next {
		if in[k].Next <= k {
			break
		}
		n := &in[k]
		childTo := n.Next
		if childTo > len(in) {
			childTo = len(in)
		}
		switch n.Kind {
		case parser.Text, parser.Mention, parser.Reference:
			r.writeText(n.Text)
		case parser.SoftBreak:
			r.out.WriteString("\n")
		case parser.LineBreak:
			r.out.WriteString("<br>\n")
		case parser.Code:
			r.out.WriteString(`<code class="ink-inline-code">` + htmlpkg.EscapeString(n.Text) + `</code>`)
		case parser.Emphasis:
			r.out.WriteString("<em>")
			r.inlines(in, k+1, childTo)
			r.out.WriteString("</em>")
		case parser.Strong:
			r.out.WriteString("<strong>")
			r.inlines(in, k+1, childTo)
			r.out.WriteString("</strong>")
		case parser.Strikethrough:
			r.out.WriteString("<del>")
			r.inlines(in, k+1, childTo)
			r.out.WriteString("</del>")
		case parser.Link:
			href, ok := safeLinkDest(n.Dest)
			if !ok {
				r.warnf("已拒绝不安全的链接目标: %s", shortLabel(n.Dest))
				r.inlines(in, k+1, childTo)
				break
			}
			rel := ""
			if isExternalHref(href) {
				rel = ` rel="noopener noreferrer"`
			}
			r.out.WriteString(`<a href="` + htmlpkg.EscapeString(href) + `"` + rel + `>`)
			r.inlines(in, k+1, childTo)
			r.out.WriteString("</a>")
		case parser.Image:
			alt := ""
			if childTo > k+1 {
				alt = inlineRangeText(in, k+1, childTo)
			}
			src, ok := r.imageSrc(n.Dest)
			if !ok {
				r.out.WriteString(`<span class="ink-img-missing">` + htmlpkg.EscapeString(alt) + `</span>`)
				break
			}
			title := ""
			if n.Title != "" {
				title = ` title="` + htmlpkg.EscapeString(n.Title) + `"`
			}
			r.out.WriteString(`<img src="` + htmlpkg.EscapeString(src) + `" alt="` + htmlpkg.EscapeString(alt) + `"` + title + `>`)
		case parser.HTML:
			// Raw HTML is shown, never executed: the exported document stays
			// script-free and cannot be used for injection.
			r.out.WriteString(`<span class="ink-raw-html">` + htmlpkg.EscapeString(n.Text) + `</span>`)
		case parser.Math:
			svg, errMsg := RenderMathSVG(n.Text, n.Display, float32(r.opts.FontSizePx)*1.05, r.opts.Theme)
			if errMsg != "" {
				r.warnf("公式 (%s) 渲染警告: %s", shortLabel(n.Text), errMsg)
			}
			if n.Display {
				r.out.WriteString(`<span class="ink-math-block inline">` + svg + `</span>`)
				break
			}
			r.out.WriteString(svg)
		case parser.FootnoteRef:
			r.out.WriteString(`<sup class="ink-fn-ref"><a href="#fn-` + htmlpkg.EscapeString(n.Text) + `">[^` +
				htmlpkg.EscapeString(n.Text) + `]</a></sup>`)
		}
	}
}

// writeText writes literal text, decoding ==highlight== spans into <mark>.
func (r *htmlRenderer) writeText(text string) {
	if text == "" {
		return
	}
	spans := syntax.ScanHighlights(text)
	if len(spans) == 0 {
		r.out.WriteString(htmlpkg.EscapeString(text))
		return
	}
	pos := 0
	for _, sp := range spans {
		if sp.Start > pos {
			r.out.WriteString(htmlpkg.EscapeString(text[pos:sp.Start]))
		}
		r.out.WriteString(`<mark class="ink-highlight">` + htmlpkg.EscapeString(text[sp.ContentStart:sp.ContentEnd]) + `</mark>`)
		pos = sp.End
	}
	if pos < len(text) {
		r.out.WriteString(htmlpkg.EscapeString(text[pos:]))
	}
}

// renderInlineMarkdown renders a table cell's inline Markdown (its raw cell
// text) through the same parser, so nested emphasis, code, links and inline
// math all work inside cells.
func (r *htmlRenderer) renderInlineMarkdown(src string) string {
	src = strings.TrimSpace(src)
	if src == "" {
		return ""
	}
	sub := syntax.New()
	sub.Set(src)
	raw := sub.Raw()
	for i := 1; i < raw.Len(); i++ {
		b := raw.Block(i)
		if b.Kind != parser.Paragraph && b.Kind != parser.Heading {
			// Non-paragraph content (rare in a cell): fall back to plain text.
			return htmlpkg.EscapeString(table.EscapeCellContent(src))
		}
		prevOut := r.out
		var buf strings.Builder
		r.out = &buf
		prevDoc := r.doc
		r.doc = sub
		r.renderInlines(sub.Inlines(i))
		r.doc = prevDoc
		r.out = prevOut
		return buf.String()
	}
	return htmlpkg.EscapeString(table.EscapeCellContent(src))
}

// imageSrc resolves an image target and, when embedding is enabled, turns a
// local file into a data: URI.
func (r *htmlRenderer) imageSrc(dest string) (string, bool) {
	d := strings.TrimSpace(dest)
	if d == "" {
		return "", false
	}
	if isRemoteImage(d) {
		return d, true
	}
	if !r.opts.EmbedImages || r.opts.BaseDir == "" || hasURIScheme(d) {
		return d, true
	}
	path, err := storage.SafeResolveRelative(r.opts.BaseDir, d)
	if err != nil {
		r.warnf("已跳过越界或不存在的本地图片: %s", shortLabel(d))
		return "", false
	}
	data, err := readImageLimited(path)
	if err != nil {
		r.warnf("已跳过无法读取的本地图片: %s", shortLabel(d))
		return "", false
	}
	mime := imageMime(path, data)
	if mime == "" {
		r.warnf("已跳过不受支持的图片类型: %s", shortLabel(d))
		return "", false
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data), true
}

// readImageLimited reads a file, refusing anything above the embed size cap.
func readImageLimited(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, fmt.Errorf("is a directory")
	}
	if info.Size() > maxEmbeddedImageSize {
		return nil, fmt.Errorf("image too large")
	}
	return os.ReadFile(path)
}

// imageMime guesses the MIME type of an image from its extension and magic.
func imageMime(path string, data []byte) string {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".svg":
		return "image/svg+xml"
	case ".webp":
		return "image/webp"
	case ".bmp":
		return "image/bmp"
	}
	switch {
	case len(data) >= 8 && string(data[1:4]) == "PNG":
		return "image/png"
	case len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8:
		return "image/jpeg"
	case len(data) >= 6 && string(data[0:3]) == "GIF":
		return "image/gif"
	case len(data) >= 4 && string(data[0:4]) == "RIFF":
		return "image/webp"
	}
	return ""
}

// isRemoteImage reports an http(s) image reference.
func isRemoteImage(dest string) bool {
	lower := strings.ToLower(dest)
	return strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://")
}

// hasURIScheme reports whether dest begins with a URI scheme.
func hasURIScheme(dest string) bool {
	for i := 0; i < len(dest); i++ {
		c := dest[i]
		switch {
		case c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z':
		case c >= '0' && c <= '9' || c == '+' || c == '-' || c == '.':
			if i == 0 {
				return false
			}
		case c == ':':
			return i > 0
		default:
			return false
		}
	}
	return false
}

// safeLinkDest filters a link destination: the open schemes and plain relative
// paths pass, everything else (javascript:, data:, vbscript:, file: …) is
// rejected so an exported document cannot run script.
func safeLinkDest(dest string) (string, bool) {
	d := strings.TrimSpace(dest)
	if d == "" {
		return "", false
	}
	d = strings.Trim(d, "\x00\r\n\t")
	if strings.HasPrefix(d, "#") {
		return d, true
	}
	if !hasURIScheme(d) {
		return d, true
	}
	colon := strings.IndexByte(d, ':')
	scheme := strings.ToLower(strings.TrimSpace(d[:colon]))
	switch scheme {
	case "http", "https", "mailto":
		return d, true
	}
	return "", false
}

// isExternalHref reports whether href points off-document.
func isExternalHref(href string) bool {
	lower := strings.ToLower(href)
	return strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://")
}

// inlineRangeText flattens the text of inlines [from, to).
func inlineRangeText(in []parser.Inline, from, to int) string {
	var b strings.Builder
	for k := from; k < to && k < len(in); k = in[k].Next {
		if in[k].Next <= k {
			break
		}
		switch in[k].Kind {
		case parser.Text, parser.Code, parser.Math, parser.Mention, parser.Reference:
			b.WriteString(in[k].Text)
		case parser.SoftBreak, parser.LineBreak:
			b.WriteByte(' ')
		}
	}
	return b.String()
}

// clampRange bounds [start, end) to [0, n] and orders them.
func clampRange(start, end, n int) (int, int) {
	if start < 0 {
		start = 0
	} else if start > n {
		start = n
	}
	if end < start {
		end = start
	} else if end > n {
		end = n
	}
	return start, end
}

// shortLabel truncates a label used only inside warning text, so a warning
// never echoes a full local path or a multi-line document fragment.
func shortLabel(s string) string {
	s = strings.TrimSpace(strings.ReplaceAll(s, "\n", " "))
	runes := []rune(s)
	if len(runes) > 48 {
		return string(runes[:48]) + "…"
	}
	return s
}
