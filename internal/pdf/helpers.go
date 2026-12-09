package pdf

import (
	"strings"

	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/wmasfoe/md-editor/internal/syntax"
)

// blockContent returns the content lines of a code, HTML, math or front matter
// block, joined with "\n" and without a trailing newline.
func blockContent(d *syntax.Document, idx int) string {
	n := d.LineCount(idx)
	if n <= 0 {
		return ""
	}
	lines := make([]string, 0, n)
	for k := 0; k < n; k++ {
		line, _ := d.Line(idx, k)
		lines = append(lines, line)
	}
	return strings.Join(lines, "\n")
}

// inlineText flattens the text of inlines [from, to), keeping soft/hard breaks
// as single spaces and skipping formatting markers. Used for alt text, PDF
// drawing and diagnostics.
func inlineText(in []parser.Inline, from, to int) string {
	var b strings.Builder
	if from < 0 {
		from = 0
	}
	if to > len(in) {
		to = len(in)
	}
	for k := from; k < to; k = in[k].Next {
		if in[k].Next <= k {
			break
		}
		n := &in[k]
		switch n.Kind {
		case parser.Text, parser.Code, parser.Math, parser.Mention, parser.Reference, parser.HTML:
			b.WriteString(n.Text)
		case parser.SoftBreak, parser.LineBreak:
			b.WriteByte(' ')
		case parser.FootnoteRef:
			b.WriteString("[^")
			b.WriteString(n.Text)
			b.WriteString("]")
		}
	}
	return b.String()
}
