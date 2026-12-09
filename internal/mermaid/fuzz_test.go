package mermaid

import (
	"math"
	"testing"
	"time"
	"unicode/utf8"
)

// FuzzLayout asserts the Layout contract for arbitrary UTF-8 input:
//
//   - it never panics;
//   - Width/Height are finite and strictly positive;
//   - every emitted coordinate, radius, stroke width, font size and polygon
//     point is finite and bounded;
//   - text primitives always carry a string;
//   - the run stays inside a generous wall-clock budget.
func FuzzLayout(f *testing.F) {
	seeds := []string{
		"",
		"\n\n\n",
		"flowchart TD\n A-->B\n",
		"flowchart LR\n A[开始] -->|是| B{判断}\n B -.-> C((结束))\n",
		"graph BT\n A & B --> C & D\n",
		"flowchart TD\n subgraph 组 [中文分组]\n A --> B\n end\n",
		"flowchart TD\n A[(圆柱)] --> B([胶囊])\n B --> C[\"含空格 标签<br/>第二行\"]\n",
		"flowchart TD\n A --> A\n A --> B\n B --> A\n",
		"flowchart TD\n \"quoted\" --> A\n",
		"sequenceDiagram\n participant A as 客户端\n A->>A: 自检\n Note over A: 注记\n alt 分支\n A->>A: x\n else 否\n A->>A: y\n end\n",
		"sequenceDiagram\n A-->>B: hi\n B-)A: async\n",
		"stateDiagram-v2\n [*] --> S\n state S {\n [*] --> T\n }\n S --> [*]\n",
		"stateDiagram\n A --> B : 事件\n",
		"pie\n title 占比\n \"甲\" : 3\n \"乙\" : 7\n",
		"pie showData\n \"only\" : 1\n",
		"gantt\n title unsupported\n",
		"%%{init: {'theme':'dark'}}%%\nflowchart TD\n A-->B\n",
		"flowchart TD\n A -->|\n",
		"flowchart TD\n subgraph\n end\n",
		"sequenceDiagram\n end\n else\n",
		"stateDiagram-v2\n state {\n}\n",
		"pie\n : 0\n",
	}
	for _, seed := range seeds {
		f.Add(seed, float32(0), float32(14))
	}
	f.Add("flowchart TD\n A-->B\n", float32(200), float32(18))
	f.Add("flowchart LR\n A-->B\n", float32(-5), float32(-1))

	f.Fuzz(func(t *testing.T, src string, maxWidth, fontSize float32) {
		if !utf8.ValidString(src) {
			return
		}
		if len(src) > 1<<16 {
			return
		}
		start := time.Now()
		sc := Layout(src, maxWidth, fontSize, DefaultMeasurer{})
		if elapsed := time.Since(start); elapsed > 5*time.Second {
			t.Fatalf("layout of %d bytes took %v", len(src), elapsed)
		}

		if !finite(sc.Width) || !finite(sc.Height) {
			t.Fatalf("non-finite extent: %v x %v", sc.Width, sc.Height)
		}
		if sc.Width <= 0 || sc.Height <= 0 {
			t.Fatalf("non-positive extent: %v x %v", sc.Width, sc.Height)
		}
		if sc.Width > 1e6 || sc.Height > 1e6 {
			t.Fatalf("absurd extent: %v x %v", sc.Width, sc.Height)
		}
		if maxWidth > 0 && finite(maxWidth) {
			effective := maxWidth
			if effective < minMaxWidth {
				effective = minMaxWidth
			}
			if sc.Width > effective+0.01 {
				t.Fatalf("width %v exceeds maxWidth %v", sc.Width, effective)
			}
		}

		for i, p := range sc.Primitives {
			for _, v := range []float32{p.X, p.Y, p.W, p.H, p.Radius, p.StrokeWidth, p.FontSize} {
				if !finite(v) {
					t.Fatalf("primitive %d has non-finite field %v", i, v)
				}
				if math.Abs(float64(v)) > 1e7 {
					t.Fatalf("primitive %d has out-of-range field %v", i, v)
				}
			}
			if p.FontSize <= 0 {
				t.Fatalf("primitive %d has font size %v", i, p.FontSize)
			}
			if p.Kind == ShapeText && p.Text == "" {
				t.Fatalf("primitive %d is an empty text run", i)
			}
			for j, pt := range p.Points {
				if !finite(pt[0]) || !finite(pt[1]) {
					t.Fatalf("primitive %d point %d is non-finite: %v", i, j, pt)
				}
			}
		}
	})
}
