package gate0

import (
	"fmt"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
	"unsafe"

	"github.com/egoist/mygo/ui/markdown/parser"
)

func gitCommitSHA() string {
	out, err := exec.Command("git", "rev-parse", "--short", "HEAD").Output()
	if err != nil {
		return "unknown"
	}
	return strings.TrimSpace(string(out))
}

type latencyResult struct {
	offset             int
	p50, p95, p99, max time.Duration
	bytesPerOp         uint64
	allocsPerOp        uint64
}

func measureEditCell(t *testing.T, src string, reg EditRegion, kind EditKind, samples int) latencyResult {
	t.Helper()
	d := parser.New(parser.Default | parser.ExtFrontmatter)
	d.Set(src)
	off := findEditableOffset(src, d, reg)
	if off <= 0 || off >= len(src) {
		t.Fatalf("invalid offset %d for region %s", off, reg)
	}

	deleted := src[off-1 : off]
	durations := make([]time.Duration, 0, samples)
	var totalBytes, totalAllocs uint64
	var msBefore, msAfter runtime.MemStats

	for i := range samples + 5 {
		var t0 time.Time
		switch kind {
		case EditInsertChar:
			if i >= 5 {
				runtime.ReadMemStats(&msBefore)
			}
			t0 = time.Now()
			d.Edit(off, off, "x")
			dt := time.Since(t0)
			if i >= 5 {
				runtime.ReadMemStats(&msAfter)
				durations = append(durations, dt)
				totalBytes += msAfter.TotalAlloc - msBefore.TotalAlloc
				totalAllocs += msAfter.Mallocs - msBefore.Mallocs
			}
			d.Edit(off, off+1, "")
		case EditBackspaceChar:
			if i >= 5 {
				runtime.ReadMemStats(&msBefore)
			}
			t0 = time.Now()
			d.Edit(off-1, off, "")
			dt := time.Since(t0)
			if i >= 5 {
				runtime.ReadMemStats(&msAfter)
				durations = append(durations, dt)
				totalBytes += msAfter.TotalAlloc - msBefore.TotalAlloc
				totalAllocs += msAfter.Mallocs - msBefore.Mallocs
			}
			d.Edit(off-1, off-1, deleted)
		case EditInsertNewline:
			if i >= 5 {
				runtime.ReadMemStats(&msBefore)
			}
			t0 = time.Now()
			d.Edit(off, off, "\n\n")
			dt := time.Since(t0)
			if i >= 5 {
				runtime.ReadMemStats(&msAfter)
				durations = append(durations, dt)
				totalBytes += msAfter.TotalAlloc - msBefore.TotalAlloc
				totalAllocs += msAfter.Mallocs - msBefore.Mallocs
			}
			d.Edit(off, off+2, "")
		}
	}

	slices.Sort(durations)
	pct := func(p float64) time.Duration {
		idx := int(float64(len(durations)-1) * p)
		return durations[idx]
	}

	return latencyResult{
		offset:      off,
		p50:         pct(0.50),
		p95:         pct(0.95),
		p99:         pct(0.99),
		max:         durations[len(durations)-1],
		bytesPerOp:  totalBytes / uint64(samples),
		allocsPerOp: totalAllocs / uint64(samples),
	}
}

func TestSpike2ParserEditLatencyMatrix(t *testing.T) {
	sha := gitCommitSHA()
	t.Logf("sizeof(parser.Block)=%d bytes", unsafe.Sizeof(parser.Block{}))
	scales := []struct {
		name         string
		targetBlocks int
		targetBytes  int
	}{
		{"1k_blocks", 1000, 0},
		{"2k_blocks", 2000, 0},
		{"1mb_mixed", 0, 1024 * 1024},
	}
	regions := []EditRegion{RegionHead, RegionMiddle, RegionTail}
	kinds := []EditKind{EditInsertChar, EditBackspaceChar, EditInsertNewline}

	for _, sc := range scales {
		src, stats := GenerateMixedFixture(sc.name, sc.targetBlocks, sc.targetBytes)
		t.Logf("FIXTURE name=%s commit=%s total_blocks=%d top_blocks=%d bytes=%d fnv1a64=0x%016x",
			stats.Name, sha, stats.TotalBlocks, stats.TopBlocks, stats.Bytes, stats.FNV1a64)

		for _, reg := range regions {
			for _, kind := range kinds {
				res := measureEditCell(t, src, reg, kind, 60)
				t.Logf("  [%s | %-6s@%-7d | %-14s] p50=%7.3fms p95=%7.3fms p99=%7.3fms max=%7.3fms | B/op=%8d allocs/op=%5d",
					sc.name, reg, res.offset, kind,
					float64(res.p50.Microseconds())/1000.0,
					float64(res.p95.Microseconds())/1000.0,
					float64(res.p99.Microseconds())/1000.0,
					float64(res.max.Microseconds())/1000.0,
					res.bytesPerOp, res.allocsPerOp)
			}
		}
	}
}

func TestSpike2ParserRevisionBehaviorAndSetextLevelChange(t *testing.T) {
	src := "---\ntitle: demo\n---\n\nParagraph **one**\n\nSetext Heading\n---\n\n```go\nfmt.Println(1)\n```\n\n<div>html</div>\n\n$$\nx^2\n$$\n\n***\n"
	d := parser.New(parser.Default | parser.ExtFrontmatter)
	d.Set(src)

	var fmIdx, paraIdx, setextIdx, codeIdx, htmlIdx, mathIdx, hrIdx int
	for i := 1; i < d.Len(); i++ {
		b := d.Block(i)
		switch b.Kind {
		case parser.Frontmatter:
			fmIdx = i
		case parser.Paragraph:
			if paraIdx == 0 {
				paraIdx = i
			}
		case parser.Heading:
			setextIdx = i
		case parser.CodeBlock:
			codeIdx = i
		case parser.HTMLBlock:
			htmlIdx = i
		case parser.MathBlock:
			mathIdx = i
		case parser.ThematicBreak:
			hrIdx = i
		}
		_ = d.Inlines(i)
	}

	if rev := d.Block(paraIdx).Revision(); rev == 0 {
		t.Errorf("Paragraph inline block expected non-zero Revision after Inlines(), got 0")
	}
	if rev := d.Block(setextIdx).Revision(); rev == 0 {
		t.Errorf("Setext heading expected non-zero Revision after Inlines(), got 0")
	}
	for _, tc := range []struct {
		name string
		idx  int
	}{
		{"Frontmatter", fmIdx},
		{"CodeBlock", codeIdx},
		{"HTMLBlock", htmlIdx},
		{"MathBlock", mathIdx},
		{"ThematicBreak", hrIdx},
	} {
		if tc.idx == 0 {
			t.Fatalf("missing block kind %s", tc.name)
		}
		if rev := d.Block(tc.idx).Revision(); rev != 0 {
			t.Errorf("%s Revision() = %d, expected 0 (no inlines)", tc.name, rev)
		}
	}

	// Verify Setext heading level change (--- -> === -> paragraph) vs Revision().
	beforeSetext := d.Block(setextIdx)
	beforeLevel := beforeSetext.Level
	beforeRev := beforeSetext.Revision()
	dashOff := strings.Index(d.Source(), "\n---\n\n```go") + 1
	d.Edit(dashOff, dashOff+3, "===")
	_ = d.Inlines(setextIdx)
	afterLevel := d.Block(setextIdx).Level
	afterRev := d.Block(setextIdx).Revision()
	t.Logf("Setext '---' -> '===': Level %d -> %d, Revision %d -> %d", beforeLevel, afterLevel, beforeRev, afterRev)
	if beforeLevel != 2 || afterLevel != 1 {
		t.Errorf("Setext level change expected 2 -> 1, got %d -> %d", beforeLevel, afterLevel)
	}
	if afterRev != beforeRev {
		t.Errorf("unexpected Setext Revision change (%d -> %d)", beforeRev, afterRev)
	}

	// Replace "===" with "x  " -> becomes Paragraph
	d.Edit(dashOff, dashOff+3, "x  ")
	_ = d.Inlines(setextIdx)
	t.Logf("Setext '===' -> 'x  ': Kind=%s Revision=%d (was %d)", d.Block(setextIdx).Kind, d.Block(setextIdx).Revision(), afterRev)
}

func TestSpike2JoinTextsMismatchAndLineAPI(t *testing.T) {
	samples := []struct {
		name string
		src  string
	}{
		{"backslash_escape", `hello \*world\* end`},
		{"html_entity", `A &amp; B &lt; C`},
		{"multiline_quote", "> first line\n> second line\n> `code\n> cont`"},
	}

	for _, sc := range samples {
		d := parser.New(parser.Default | parser.ExtFrontmatter)
		d.Set(sc.src)
		foundLeaf := false
		for i := 1; i < d.Len(); i++ {
			b := d.Block(i)
			if b.Kind != parser.Paragraph {
				continue
			}
			foundLeaf = true
			inls := d.Inlines(i)
			lc := d.LineCount(i)
			var lineInfo []string
			for k := range lc {
				txt, off := d.Line(i, k)
				lineInfo = append(lineInfo, fmt.Sprintf("line[%d]@%d=%q", k, off, txt))
			}
			mismatch := false
			for _, inl := range inls {
				if len(inl.Text) != inl.End-inl.Start {
					mismatch = true
					t.Logf("Sample %-16s kind=%d: len(inl.Text)=%d != inl.End-inl.Start=%d (inl.Text=%q raw=%q) | %s",
						sc.name, inl.Kind, len(inl.Text), inl.End-inl.Start, inl.Text, sc.src[inl.Start:inl.End], strings.Join(lineInfo, ", "))
				}
			}
			if !mismatch {
				t.Errorf("Sample %s: expected at least one inline with len(inl.Text) != inl.End-inl.Start", sc.name)
			}
		}
		if !foundLeaf {
			t.Fatalf("Sample %s: no Paragraph found", sc.name)
		}
	}
}
