package gate0

import (
	"fmt"
	"hash/fnv"
	"strings"

	"github.com/egoist/mygo/ui/markdown/parser"
)

// FixtureStats captures deterministic identity of a generated mixed-structure Markdown fixture.
type FixtureStats struct {
	Name        string
	TotalBlocks int // d.Len() - 1 (excluding Root)
	TopBlocks   int
	Bytes       int
	FNV1a64     uint64
}

var mixedTemplates = []string{
	"# 一级 ATX 标题：Inkpoint 混合基准\n\n",
	"这是包含 **“简单”** 与 **「a」**到**「b」** 的中文段落，以及 [文档](文件「甲」.md) 与 *斜体* 和 `inlineCode()`。\n\n",
	"Setext 一级标题示例\n===\n\n",
	"Setext 二级标题示例\n---\n\n",
	"包含 \\*转义\\* 与 &amp; 实体以及 ***粗斜体*** 的混合行内文本，附带 [链接](https://example.com/a%20b)。\n\n\n",
	"- 无序列表项一：普通文本\n- 无序列表项二：**“重要”**标记\n\n",
	"1. 有序列表项一\n2. 有序列表项二\n\n",
	"- [ ] 待办任务项（未完成）\n- [x] 已完成任务项（含 `tag`）\n\n",
	"> 一级引用段落\n>\n> > 二级嵌套引用：**「甲」**到**「乙」**与 [参考](ref.md)\n\n",
	"```go\nfunc editSample(pos int) int {\n\treturn pos + 1\n}\n```\n\n",
	"***\n\n",
	"<div class=\"callout\">\n<p>HTML 块内容 &amp; 原始标签</p>\n</div>\n\n",
	"$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$\n\n",
}

// GenerateMixedFixture builds a deterministic mixed-structure Markdown document.
// If targetBlocks > 0, it stops once parsed block count (excluding Root) reaches targetBlocks (approx).
// If targetBytes > 0, it stops once byte length reaches targetBytes.
func GenerateMixedFixture(name string, targetBlocks, targetBytes int) (string, FixtureStats) {
	var sb strings.Builder
	sb.WriteString("---\ntitle: Inkpoint Gate 0 Mixed Fixture\nlang: zh-CN\n---\n\n")

	i := 0
	for {
		if targetBytes > 0 && sb.Len() >= targetBytes {
			break
		}
		if targetBlocks > 0 && i > 0 && i%10 == 0 {
			// Check parsed block count periodically to avoid quadratic reparsing during generation.
			d := parser.New(parser.Default | parser.ExtFrontmatter)
			d.Set(sb.String())
			if d.Len()-1 >= targetBlocks {
				break
			}
		}
		sb.WriteString(mixedTemplates[i%len(mixedTemplates)])
		// Every ~50 templates insert an extra heading and explicit blank lines to keep 50-block rhythm varied.
		if (i+1)%25 == 0 {
			fmt.Fprintf(&sb, "## 小节 %d：**「节标题」**\n\n\n", i+1)
		}
		i++
	}

	// Fine-tune if targetBlocks > 0 and we exceeded or need exact match? No, exact parsed count is reported cleanly.
	src := sb.String()
	d := parser.New(parser.Default | parser.ExtFrontmatter)
	d.Set(src)
	top := 0
	for range d.Children(0) {
		top++
	}
	h := fnv.New64a()
	_, _ = h.Write([]byte(src))
	return src, FixtureStats{
		Name:        name,
		TotalBlocks: d.Len() - 1,
		TopBlocks:   top,
		Bytes:       len(src),
		FNV1a64:     h.Sum64(),
	}
}

// EditKind identifies the edit operation in Spike 2.
type EditKind uint8

const (
	EditInsertChar EditKind = iota
	EditBackspaceChar
	EditInsertNewline
)

func (k EditKind) String() string {
	switch k {
	case EditInsertChar:
		return "insert_char"
	case EditBackspaceChar:
		return "backspace"
	case EditInsertNewline:
		return "insert_newline"
	default:
		return "unknown"
	}
}

// EditRegion identifies head / middle / tail edit location.
type EditRegion uint8

const (
	RegionHead EditRegion = iota
	RegionMiddle
	RegionTail
)

func (r EditRegion) String() string {
	switch r {
	case RegionHead:
		return "head"
	case RegionMiddle:
		return "middle"
	case RegionTail:
		return "tail"
	default:
		return "unknown"
	}
}

func isASCIIAlphaNum(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
}

// findEditableOffset locates a safe ASCII alphanumeric byte offset inside a Paragraph near the requested region.
func findEditableOffset(src string, d *parser.Document, reg EditRegion) int {
	n := d.Len()
	var startIdx, endIdx, step int
	switch reg {
	case RegionHead:
		// Skip frontmatter if present; pick first paragraph near offset 0.
		startIdx, endIdx, step = 1, n, 1
	case RegionMiddle:
		mid := n / 2
		startIdx, endIdx, step = mid, n, 1
	case RegionTail:
		startIdx, endIdx, step = n-1, 0, -1
	}
	for i := startIdx; i != endIdx; i += step {
		b := d.Block(i)
		if b.Kind == parser.Paragraph && b.End-b.Start > 10 {
			for off := b.Start + 2; off < b.End-2; off++ {
				if isASCIIAlphaNum(src[off-1]) && isASCIIAlphaNum(src[off]) {
					return off
				}
			}
		}
	}
	return max(0, len(src)-2)
}
