package editorview

import (
	"fmt"
	"html"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/wmasfoe/md-editor/internal/syntax"
	"github.com/wmasfoe/md-editor/internal/table"
)

// RenderHTML renders either the whole document (when from <= 0 && to >= len(src))
// or the selected byte range [from, to) to clean, XSS-safe HTML suitable for
// rich clipboard copy. It reuses synDoc when synDoc.Source() == src.
func RenderHTML(synDoc *syntax.Document, src string, from, to int) string {
	if len(src) == 0 {
		return ""
	}
	if from < 0 {
		from = 0
	}
	if to > len(src) {
		to = len(src)
	}
	if from >= to {
		return ""
	}
	if synDoc == nil || synDoc.Source() != src {
		d := syntax.New()
		d.Set(src)
		synDoc = d
	}

	raw := synDoc.Raw()
	if raw.Len() == 0 {
		return ""
	}

	fullDoc := from == 0 && to == len(src)

	// Check if selection falls strictly inside a single inline leaf block (not covering the whole block).
	if !fullDoc {
		if bIdx := findEnclosingInlineLeaf(raw, from, to); bIdx > 0 {
			b := raw.Block(bIdx)
			if from > b.Start || to < b.End {
				var sb strings.Builder
				renderInlinesSlice(&sb, raw, src, bIdx, from, to)
				return sb.String()
			}
		}
	}

	var sb strings.Builder
	renderBlockChildren(&sb, synDoc, raw, src, 0, from, to, fullDoc)
	return strings.TrimSpace(sb.String())
}

func findEnclosingInlineLeaf(raw *parser.Document, from, to int) int {
	n := raw.Len()
	for i := 1; i < n; i++ {
		b := raw.Block(i)
		if b.Kind != parser.Paragraph && b.Kind != parser.Heading {
			continue
		}
		if from >= b.Start && to <= b.End {
			return i
		}
	}
	return -1
}

func renderBlockChildren(sb *strings.Builder, synDoc *syntax.Document, raw *parser.Document, src string, parentIdx, from, to int, fullDoc bool) {
	parent := raw.Block(parentIdx)
	for idx := parentIdx + 1; idx < parent.Next; idx = raw.Block(idx).Next {
		b := raw.Block(idx)
		if !fullDoc && (b.End <= from || b.Start >= to) {
			continue
		}
		switch b.Kind {
		case parser.Quote:
			if b.Alert != parser.NoAlert {
				kindLower := strings.ToLower(b.Alert.String())
				fmt.Fprintf(sb, "<div class=\"markdown-alert markdown-alert-%s\">\n", html.EscapeString(kindLower))
				fmt.Fprintf(sb, "<p class=\"markdown-alert-title\">%s</p>\n", html.EscapeString(b.Alert.String()))
				renderBlockChildren(sb, synDoc, raw, src, idx, from, to, fullDoc)
				sb.WriteString("</div>\n")
			} else {
				sb.WriteString("<blockquote>\n")
				renderBlockChildren(sb, synDoc, raw, src, idx, from, to, fullDoc)
				sb.WriteString("</blockquote>\n")
			}

		case parser.List:
			if b.Ordered {
				if b.Number != 1 && b.Number > 0 {
					fmt.Fprintf(sb, "<ol start=\"%d\">\n", b.Number)
				} else {
					sb.WriteString("<ol>\n")
				}
			} else {
				sb.WriteString("<ul>\n")
			}
			renderBlockChildren(sb, synDoc, raw, src, idx, from, to, fullDoc)
			if b.Ordered {
				sb.WriteString("</ol>\n")
			} else {
				sb.WriteString("</ul>\n")
			}

		case parser.Item:
			if b.Task != parser.NoTask {
				sb.WriteString("<li class=\"task-list-item\">")
				if b.Task == parser.Checked {
					sb.WriteString("<input type=\"checkbox\" checked disabled> ")
				} else {
					sb.WriteString("<input type=\"checkbox\" disabled> ")
				}
			} else {
				sb.WriteString("<li>")
			}
			renderBlockChildren(sb, synDoc, raw, src, idx, from, to, fullDoc)
			sb.WriteString("</li>\n")

		case parser.Paragraph:
			// Skip empty GitHub Alert marker paragraph.
			if raw.LineCount(idx) == 0 && b.Parent > 0 && raw.Block(b.Parent).Alert != parser.NoAlert {
				continue
			}
			if dest, title, alt, ok := synDoc.IsStandaloneImageParagraph(idx); ok {
				sb.WriteString("<p>")
				writeHTMLImage(sb, dest, alt, title)
				sb.WriteString("</p>\n")
				continue
			}
			sb.WriteString("<p>")
			renderInlinesSlice(sb, raw, src, idx, from, to)
			sb.WriteString("</p>\n")

		case parser.Heading:
			lvl := b.Level
			if lvl < 1 {
				lvl = 1
			} else if lvl > 6 {
				lvl = 6
			}
			fmt.Fprintf(sb, "<h%d>", lvl)
			renderInlinesSlice(sb, raw, src, idx, from, to)
			fmt.Fprintf(sb, "</h%d>\n", lvl)

		case parser.CodeBlock:
			lang := b.Language()
			if lang != "" {
				fmt.Fprintf(sb, "<pre><code class=\"language-%s\">", html.EscapeString(lang))
			} else {
				sb.WriteString("<pre><code>")
			}
			lc := raw.LineCount(idx)
			for k := range lc {
				line, lOff := raw.Line(idx, k)
				lEnd := lOff + len(line)
				if !fullDoc {
					a := max(lOff, from)
					z := min(lEnd, to)
					if a < z {
						sb.WriteString(html.EscapeString(src[a:z]))
						sb.WriteByte('\n')
					}
				} else {
					sb.WriteString(html.EscapeString(line))
					sb.WriteByte('\n')
				}
			}
			sb.WriteString("</code></pre>\n")

		case parser.ThematicBreak:
			sb.WriteString("<hr>\n")

		case parser.HTMLBlock:
			sb.WriteString("<pre><code>")
			lc := raw.LineCount(idx)
			for k := range lc {
				line, lOff := raw.Line(idx, k)
				lEnd := lOff + len(line)
				if !fullDoc {
					a := max(lOff, from)
					z := min(lEnd, to)
					if a < z {
						sb.WriteString(html.EscapeString(src[a:z]))
						sb.WriteByte('\n')
					}
				} else {
					sb.WriteString(html.EscapeString(line))
					sb.WriteByte('\n')
				}
			}
			sb.WriteString("</code></pre>\n")

		case parser.MathBlock:
			sb.WriteString("<pre><code class=\"language-math\">")
			lc := raw.LineCount(idx)
			for k := range lc {
				line, _ := raw.Line(idx, k)
				sb.WriteString(html.EscapeString(line))
				sb.WriteByte('\n')
			}
			sb.WriteString("</code></pre>\n")

		case parser.Frontmatter:
			// Omit YAML/TOML frontmatter from rendered HTML copy unless only frontmatter selected.
			if !fullDoc {
				sb.WriteString("<pre><code>")
				lc := raw.LineCount(idx)
				for k := range lc {
					line, _ := raw.Line(idx, k)
					sb.WriteString(html.EscapeString(line))
					sb.WriteByte('\n')
				}
				sb.WriteString("</code></pre>\n")
			}

		case parser.Table:
			renderHTMLTable(sb, raw, src, idx, from, to, fullDoc)

		case parser.FootnoteDefinition:
			sb.WriteString("<div class=\"footnote-definition\">")
			renderBlockChildren(sb, synDoc, raw, src, idx, from, to, fullDoc)
			sb.WriteString("</div>\n")
		}
	}
}

// renderHTMLTable renders a GFM table as the sanitized <table> the clipboard
// carries: a <thead> of <th> cells, a <tbody> of <td> cells, and the column
// alignment the delimiter row declares.
func renderHTMLTable(sb *strings.Builder, raw *parser.Document, src string, tableIdx, from, to int, fullDoc bool) {
	block := raw.Block(tableIdx)
	var parsed *table.Table
	if pt, ok := table.Parse(src, block.Start, block.End); ok {
		parsed = pt
	}
	sb.WriteString("<table>\n")
	inHead := false
	inBody := false
	rowIdx := 0
	for rIdx := tableIdx + 1; rIdx < block.Next; rIdx = raw.Block(rIdx).Next {
		row := raw.Block(rIdx)
		if row.Kind != parser.TableRow {
			continue
		}
		if !fullDoc && (row.End <= from || row.Start >= to) {
			continue
		}
		if row.Header {
			if !inHead {
				sb.WriteString("<thead>\n")
				inHead = true
			}
		} else {
			if inHead {
				sb.WriteString("</thead>\n")
				inHead = false
			}
			if !inBody {
				sb.WriteString("<tbody>\n")
				inBody = true
			}
		}
		sb.WriteString("<tr>")
		tag := "td"
		if row.Header {
			tag = "th"
		}
		colIdx := 0
		for cIdx := rIdx + 1; cIdx < row.Next; cIdx = raw.Block(cIdx).Next {
			cell := raw.Block(cIdx)
			if cell.Kind != parser.TableCell {
				continue
			}
			fmt.Fprintf(sb, "<%s%s>", tag, tableAlignAttr(parsed, rowIdx, colIdx))
			renderInlinesSlice(sb, raw, src, cIdx, from, to)
			fmt.Fprintf(sb, "</%s>", tag)
			colIdx++
		}
		sb.WriteString("</tr>\n")
		rowIdx++
	}
	if inHead {
		sb.WriteString("</thead>\n")
	}
	if inBody {
		sb.WriteString("</tbody>\n")
	}
	sb.WriteString("</table>\n")
}

// tableAlignAttr returns the style attribute that carries the alignment of cell
// (row, col), or an empty string for a column without markers.
func tableAlignAttr(parsed *table.Table, row, col int) string {
	if parsed == nil || row < 0 || row >= parsed.RowCount() || col < 0 || col >= parsed.ColCount() {
		return ""
	}
	switch parsed.Aligns[col] {
	case table.AlignLeft, table.AlignCenter, table.AlignRight:
		return fmt.Sprintf(` style="text-align:%s"`, parsed.Aligns[col].String())
	default:
		return ""
	}
}

func renderInlinesSlice(sb *strings.Builder, raw *parser.Document, src string, blockIdx, from, to int) {
	inls := raw.Inlines(blockIdx)
	if len(inls) == 0 {
		return
	}
	renderInlineRange(sb, src, inls, 0, len(inls), from, to, false)
}

func renderInlineRange(sb *strings.Builder, src string, inls []parser.Inline, idxFrom, idxTo, srcFrom, srcTo int, inLink bool) {
	for k := idxFrom; k < idxTo; k = inls[k].Next {
		inl := &inls[k]
		if inl.End <= srcFrom || inl.Start >= srcTo {
			continue
		}
		switch inl.Kind {
		case parser.Text:
			renderHTMLTextInline(sb, src, inl, srcFrom, srcTo, inLink)

		case parser.SoftBreak:
			sb.WriteByte('\n')

		case parser.LineBreak:
			sb.WriteString("<br>\n")

		case parser.Code:
			sb.WriteString("<code>")
			sb.WriteString(html.EscapeString(clipInlineText(src, inl, srcFrom, srcTo)))
			sb.WriteString("</code>")

		case parser.Emphasis:
			sb.WriteString("<em>")
			renderInlineRange(sb, src, inls, k+1, inl.Next, srcFrom, srcTo, inLink)
			sb.WriteString("</em>")

		case parser.Strong:
			sb.WriteString("<strong>")
			renderInlineRange(sb, src, inls, k+1, inl.Next, srcFrom, srcTo, inLink)
			sb.WriteString("</strong>")

		case parser.Strikethrough:
			sb.WriteString("<del>")
			renderInlineRange(sb, src, inls, k+1, inl.Next, srcFrom, srcTo, inLink)
			sb.WriteString("</del>")

		case parser.Link:
			safeDest := sanitizeHTMLURL(inl.Dest)
			fmt.Fprintf(sb, "<a href=\"%s\"", html.EscapeString(safeDest))
			if inl.Title != "" {
				fmt.Fprintf(sb, " title=\"%s\"", html.EscapeString(inl.Title))
			}
			sb.WriteByte('>')
			renderInlineRange(sb, src, inls, k+1, inl.Next, srcFrom, srcTo, true)
			sb.WriteString("</a>")

		case parser.Image:
			alt := parser.PlainText(inls[k+1 : inl.Next])
			writeHTMLImage(sb, inl.Dest, alt, inl.Title)

		case parser.HTML:
			// Escape raw HTML so clipboard copy cannot inject active scripts/markup.
			a := max(inl.Start, srcFrom)
			z := min(inl.End, srcTo)
			if a < z {
				sb.WriteString(html.EscapeString(src[a:z]))
			}

		case parser.Math:
			sb.WriteString("<code>")
			sb.WriteString(html.EscapeString(inl.Text))
			sb.WriteString("</code>")

		case parser.Mention, parser.Reference:
			sb.WriteString(html.EscapeString(inl.Text))

		case parser.FootnoteRef:
			fmt.Fprintf(sb, "<sup>[%s]</sup>", html.EscapeString(inl.Text))
		}
	}
}

func renderHTMLTextInline(sb *strings.Builder, src string, inl *parser.Inline, srcFrom, srcTo int, inLink bool) {
	if inl.Start >= 0 && inl.End <= len(src) && src[inl.Start:inl.End] == inl.Text {
		a := max(inl.Start, srcFrom)
		z := min(inl.End, srcTo)
		if a >= z {
			return
		}
		seg := src[a:z]
		if !inLink && strings.Contains(seg, "==") {
			spans := syntax.ScanHighlights(seg)
			if len(spans) > 0 {
				pos := 0
				for _, sp := range spans {
					if sp.Start > pos {
						sb.WriteString(html.EscapeString(seg[pos:sp.Start]))
					}
					sb.WriteString("<mark>")
					sb.WriteString(html.EscapeString(seg[sp.ContentStart:sp.ContentEnd]))
					sb.WriteString("</mark>")
					pos = sp.End
				}
				if pos < len(seg) {
					sb.WriteString(html.EscapeString(seg[pos:]))
				}
				return
			}
		}
		sb.WriteString(html.EscapeString(seg))
		return
	}

	// Decoded escapes / HTML entities or line-clipped partial text.
	txt := clipInlineText(src, inl, srcFrom, srcTo)
	if !inLink && strings.Contains(txt, "==") {
		spans := syntax.ScanHighlights(txt)
		if len(spans) > 0 {
			pos := 0
			for _, sp := range spans {
				if sp.Start > pos {
					sb.WriteString(html.EscapeString(txt[pos:sp.Start]))
				}
				sb.WriteString("<mark>")
				sb.WriteString(html.EscapeString(txt[sp.ContentStart:sp.ContentEnd]))
				sb.WriteString("</mark>")
				pos = sp.End
			}
			if pos < len(txt) {
				sb.WriteString(html.EscapeString(txt[pos:]))
			}
			return
		}
	}
	sb.WriteString(html.EscapeString(txt))
}

func clipInlineText(src string, inl *parser.Inline, srcFrom, srcTo int) string {
	if srcFrom <= inl.Start && srcTo >= inl.End {
		return inl.Text
	}
	if inl.Start >= 0 && inl.End <= len(src) && src[inl.Start:inl.End] == inl.Text {
		a := max(inl.Start, srcFrom)
		z := min(inl.End, srcTo)
		if a >= z {
			return ""
		}
		return src[a:z]
	}
	// Approximate proportionally on rune boundaries when source had escapes/entities.
	totalBytes := max(1, inl.End-inl.Start)
	a := max(inl.Start, srcFrom)
	z := min(inl.End, srcTo)
	if a >= z {
		return ""
	}
	if a == inl.Start && z == inl.End {
		return inl.Text
	}
	runes := []rune(inl.Text)
	rStart := (a - inl.Start) * len(runes) / totalBytes
	rEnd := (z - inl.Start) * len(runes) / totalBytes
	if rEnd <= rStart && rStart < len(runes) {
		rEnd = rStart + 1
	}
	rStart = max(0, min(rStart, len(runes)))
	rEnd = max(rStart, min(rEnd, len(runes)))
	return string(runes[rStart:rEnd])
}

func writeHTMLImage(sb *strings.Builder, dest, alt, title string) {
	safe := sanitizeHTMLURL(dest)
	fmt.Fprintf(sb, "<img src=\"%s\" alt=\"%s\"", html.EscapeString(safe), html.EscapeString(alt))
	if title != "" {
		fmt.Fprintf(sb, " title=\"%s\"", html.EscapeString(title))
	}
	sb.WriteByte('>')
}

func sanitizeHTMLURL(rawURL string) string {
	trimmed := strings.TrimSpace(rawURL)
	var norm strings.Builder
	for _, r := range trimmed {
		if r <= 0x20 || !utf8.ValidRune(r) {
			continue
		}
		norm.WriteRune(r)
	}
	lower := strings.ToLower(norm.String())
	if strings.HasPrefix(lower, "javascript:") ||
		strings.HasPrefix(lower, "vbscript:") ||
		strings.HasPrefix(lower, "data:text/html") {
		return ""
	}
	return rawURL
}
