package editorview

import (
	"fmt"
	"hash/fnv"
	"os/exec"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/wmasfoe/md-editor/internal/doc"
)

var benchMixedTemplates = []string{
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

func build2kMixedFixture() (src string, parsedBlocks int, fnvHash uint64) {
	var sb strings.Builder
	sb.WriteString("---\ntitle: Inkpoint Gate 1 2k Mixed Benchmark\nlang: zh-CN\n---\n\n")
	i := 0
	for {
		if i > 0 && i%10 == 0 {
			d := parser.New(parser.Default | parser.ExtFrontmatter)
			d.Set(sb.String())
			if d.Len()-1 >= 2000 {
				break
			}
		}
		sb.WriteString(benchMixedTemplates[i%len(benchMixedTemplates)])
		if (i+1)%25 == 0 {
			fmt.Fprintf(&sb, "## 小节 %d：**「节标题」**\n\n\n", i+1)
		}
		i++
	}
	src = sb.String()
	d := parser.New(parser.Default | parser.ExtFrontmatter)
	d.Set(src)
	parsedBlocks = d.Len() - 1
	h := fnv.New64a()
	_, _ = h.Write([]byte(src))
	fnvHash = h.Sum64()
	return src, parsedBlocks, fnvHash
}

func currentCommitSHA() string {
	out, err := exec.Command("git", "rev-parse", "--short", "HEAD").Output()
	if err != nil {
		return "unknown"
	}
	return strings.TrimSpace(string(out))
}

func findRegionOffset(ctrl *Controller, region string) int {
	raw := ctrl.SyntaxDoc().Raw()
	src := ctrl.Text()
	n := raw.Len()
	var start, end, step int
	switch region {
	case "head":
		start, end, step = 1, n, 1
	case "middle":
		start, end, step = n/2, n, 1
	case "tail":
		start, end, step = n-1, 0, -1
	}
	for i := start; i != end; i += step {
		b := raw.Block(i)
		if b.Kind == parser.Paragraph && b.End-b.Start > 12 {
			for off := b.Start + 3; off < b.End-3; off++ {
				if isASCIIAlphaNum(src[off-1]) && isASCIIAlphaNum(src[off]) {
					return off
				}
			}
		}
	}
	return max(0, len(src)-2)
}

func isASCIIAlphaNum(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
}

func percentileMs(samples []time.Duration, p float64) float64 {
	if len(samples) == 0 {
		return 0
	}
	cp := slices.Clone(samples)
	slices.Sort(cp)
	idx := int(float64(len(cp)-1) * p)
	return float64(cp[idx].Nanoseconds()) / 1e6
}

func maxMs(samples []time.Duration) float64 {
	var mx time.Duration
	for _, s := range samples {
		if s > mx {
			mx = s
		}
	}
	return float64(mx.Nanoseconds()) / 1e6
}

// TestMixed2kEditorViewLatencyMatrix measures end-to-end WYSIWYG latency
// (Session.Apply + syntax.Edit + Projector.Update + visible LayoutCache & Fenwick update,
// both with Outline sidebar closed and Outline() refreshed on every edit)
// across Head / Middle / Tail x Type / Backspace / Enter / ArrowDown on a 2,000+ block
// mixed-structure document, asserting Gate 1 p95 <= 16 ms.
func TestMixed2kEditorViewLatencyMatrix(t *testing.T) {
	src, totalBlocks, fnvHash := build2kMixedFixture()
	sha := currentCommitSHA()
	t.Logf("Fixture: commit=%s blocks=%d bytes=%d fnv1a64=0x%016x", sha, totalBlocks, len(src), fnvHash)

	outlineModes := []bool{false, true}
	regions := []string{"head", "middle", "tail"}
	ops := []string{"type", "backspace", "enter", "arrow_down"}

	const warmup = 5
	const iters = 40

	for _, outlineOpen := range outlineModes {
		outlineLabel := "off"
		if outlineOpen {
			outlineLabel = "on"
		}
		for _, reg := range regions {
			for _, op := range ops {
				ctrl := NewController([]byte(src), Options{FontSize: 16})
				tt := ui.NewTester(func() {
					ctrl.View()
				}, 800, 600)
				ctrl.Focus()
				tt.Frame()

				baseOff := findRegionOffset(ctrl, reg)
				ctrl.JumpToOffset(baseOff)
				tt.Frame()

				samples := make([]time.Duration, 0, iters)
				for i := 0; i < warmup+iters; i++ {
					ctrl.Session().SetSelection(doc.Selection{Anchor: baseOff, Head: baseOff})

					t0 := time.Now()
					switch op {
					case "type":
						ctrl.InsertText("x")
					case "backspace":
						ctrl.HandleBackspace()
					case "enter":
						ctrl.HandleEnter()
					case "arrow_down":
						ctrl.Canvas().moveVertical(1, false)
					}
					if outlineOpen {
						_ = ctrl.Outline()
					}
					dt := time.Since(t0)

					if i >= warmup {
						samples = append(samples, dt)
					}
					if op != "arrow_down" {
						ctrl.Undo()
					}
				}
				tt.Close()

				p50 := percentileMs(samples, 0.50)
				p95 := percentileMs(samples, 0.95)
				p99 := percentileMs(samples, 0.99)
				mx := maxMs(samples)
				t.Logf("outline=%-3s | %-6s | %-10s | p50=%6.3fms | p95=%6.3fms | p99=%6.3fms | max=%6.3fms",
					outlineLabel, reg, op, p50, p95, p99, mx)
				if !raceDetectorEnabled && p95 > 16.0 {
					t.Errorf("outline=%s %s/%s p95=%.3fms exceeds Gate 1 16ms limit", outlineLabel, reg, op, p95)
				}
			}
		}
	}
}
