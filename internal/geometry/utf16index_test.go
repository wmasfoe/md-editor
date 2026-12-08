package geometry

import (
	"math/rand/v2"
	"testing"
)

func naiveBlockStart(lens []int, blockIdx int) int {
	start := 0
	for j := 0; j < blockIdx; j++ {
		start += lens[j] + 1 // body + the "\n" separator that follows it
	}
	return start
}

func naiveTotalUTF16(lens []int) int {
	n := len(lens)
	if n == 0 {
		return 0
	}
	total := 0
	for _, l := range lens {
		total += l
	}
	return total + n - 1
}

func naiveGlobalToLocal(lens []int, g int) (int, int) {
	n := len(lens)
	if n == 0 {
		return -1, 0
	}
	if g <= 0 {
		return 0, 0
	}
	if total := naiveTotalUTF16(lens); g >= total {
		return n - 1, lens[n-1]
	}
	for i := 0; i < n; i++ {
		start := naiveBlockStart(lens, i)
		if start+lens[i] >= g {
			return i, g - start
		}
	}
	return n - 1, lens[n-1]
}

// checkUTF16AgainstModel compares the index with a plain slice model for the
// given block lengths (all >= 0). It walks every global offset, so totals should
// stay small.
func checkUTF16AgainstModel(t *testing.T, d *DocUTF16Index, lens []int) {
	t.Helper()
	n := len(lens)
	if got := d.Len(); got != n {
		t.Fatalf("Len()=%d, want %d (lens=%v)", got, n, lens)
	}
	if got, want := d.TotalUTF16(), naiveTotalUTF16(lens); got != want {
		t.Fatalf("TotalUTF16()=%d, want %d (lens=%v)", got, want, lens)
	}
	for i := 0; i < n; i++ {
		if got := d.BlockLen(i); got != lens[i] {
			t.Fatalf("BlockLen(%d)=%d, want %d (lens=%v)", i, got, lens[i], lens)
		}
		wantStart := naiveBlockStart(lens, i)
		gotStart, gotEnd := d.BlockRange(i)
		if gotStart != wantStart || gotEnd != wantStart+lens[i] {
			t.Fatalf("BlockRange(%d)=(%d,%d), want (%d,%d) (lens=%v)", i, gotStart, gotEnd, wantStart, wantStart+lens[i], lens)
		}
		if got := d.LocalToGlobal(i, 0); got != wantStart {
			t.Fatalf("LocalToGlobal(%d,0)=%d, want %d", i, got, wantStart)
		}
		if got := d.LocalToGlobal(i, lens[i]); got != wantStart+lens[i] {
			t.Fatalf("LocalToGlobal(%d,%d)=%d, want %d", i, lens[i], got, wantStart+lens[i])
		}
		if i+1 < n {
			startNext := naiveBlockStart(lens, i+1)
			if gotEnd+1 != startNext {
				t.Fatalf("block %d ends at %d, next block starts at %d (want a single separator gap)", i, gotEnd, startNext)
			}
			if idx, local := d.GlobalToLocal(gotEnd + 1); idx != i+1 || local != 0 {
				t.Fatalf("GlobalToLocal(%d)=(%d,%d), want (%d,0)", gotEnd+1, idx, local, i+1)
			}
		}
	}

	total := naiveTotalUTF16(lens)
	for g := 0; g <= total; g++ {
		idx, local := d.GlobalToLocal(g)
		wantIdx, wantLocal := naiveGlobalToLocal(lens, g)
		if idx != wantIdx || local != wantLocal {
			t.Fatalf("GlobalToLocal(%d)=(%d,%d), want (%d,%d) (lens=%v)", g, idx, local, wantIdx, wantLocal, lens)
		}
		if n > 0 {
			if back := d.LocalToGlobal(idx, local); back != g {
				t.Fatalf("round trip broken at %d: got (%d,%d) -> %d (lens=%v)", g, idx, local, back, lens)
			}
		}
	}
	if n > 0 {
		if idx, local := d.GlobalToLocal(-7); idx != 0 || local != 0 {
			t.Fatalf("GlobalToLocal(-7)=(%d,%d), want (0,0)", idx, local)
		}
		if idx, local := d.GlobalToLocal(total + 100); idx != n-1 || local != lens[n-1] {
			t.Fatalf("GlobalToLocal(total+100)=(%d,%d), want (%d,%d)", idx, local, n-1, lens[n-1])
		}
	}
}

func TestDocUTF16IndexEmpty(t *testing.T) {
	for _, d := range []*DocUTF16Index{NewDocUTF16Index(nil), NewDocUTF16Index([]int{})} {
		if d.Len() != 0 {
			t.Fatalf("Len()=%d, want 0", d.Len())
		}
		if d.TotalUTF16() != 0 {
			t.Fatalf("TotalUTF16()=%d, want 0", d.TotalUTF16())
		}
		for _, g := range []int{-3, 0, 1, 100} {
			if idx, local := d.GlobalToLocal(g); idx != -1 || local != 0 {
				t.Fatalf("GlobalToLocal(%d)=(%d,%d), want (-1,0)", g, idx, local)
			}
		}
		mustPanic(t, "BlockLen(0)", func() { d.BlockLen(0) })
		mustPanic(t, "BlockRange(0)", func() { d.BlockRange(0) })
		mustPanic(t, "LocalToGlobal(0,0)", func() { d.LocalToGlobal(0, 0) })
		mustPanic(t, "SetBlockLen(0)", func() { d.SetBlockLen(0, 1) })
	}
}

func TestDocUTF16IndexSingleBlock(t *testing.T) {
	d := NewDocUTF16Index([]int{5})
	if d.TotalUTF16() != 5 {
		t.Fatalf("TotalUTF16()=%d, want 5 (no trailing separator)", d.TotalUTF16())
	}
	if start, end := d.BlockRange(0); start != 0 || end != 5 {
		t.Fatalf("BlockRange(0)=(%d,%d), want (0,5)", start, end)
	}
	cases := []struct {
		g         int
		wantIdx   int
		wantLocal int
	}{
		{-1, 0, 0},
		{0, 0, 0},
		{2, 0, 2},
		{4, 0, 4},
		{5, 0, 5}, // block end
		{6, 0, 5}, // clamped to the last block end
		{500, 0, 5},
	}
	for _, c := range cases {
		if idx, local := d.GlobalToLocal(c.g); idx != c.wantIdx || local != c.wantLocal {
			t.Fatalf("GlobalToLocal(%d)=(%d,%d), want (%d,%d)", c.g, idx, local, c.wantIdx, c.wantLocal)
		}
	}
}

func TestDocUTF16IndexConsecutiveEmptyBlocks(t *testing.T) {
	lens := []int{3, 0, 0, 4}
	d := NewDocUTF16Index(lens)
	if got, want := d.TotalUTF16(), 3+0+0+4+3; got != want {
		t.Fatalf("TotalUTF16()=%d, want %d", got, want)
	}
	cases := []struct {
		g         int
		wantIdx   int
		wantLocal int
		why       string
	}{
		{0, 0, 0, "document start"},
		{2, 0, 2, "inside block 0"},
		{3, 0, 3, "block 0 end (the \\n position)"},
		{4, 1, 0, "block 1, empty body"},
		{5, 2, 0, "block 2, empty body"},
		{6, 3, 0, "block 3 start"},
		{9, 3, 3, "inside block 3"},
		{10, 3, 4, "document end"},
		{11, 3, 4, "past the end clamps"},
	}
	for _, c := range cases {
		if idx, local := d.GlobalToLocal(c.g); idx != c.wantIdx || local != c.wantLocal {
			t.Fatalf("GlobalToLocal(%d) [%s] = (%d,%d), want (%d,%d)", c.g, c.why, idx, local, c.wantIdx, c.wantLocal)
		}
	}
	for i, want := range [][2]int{{0, 3}, {4, 4}, {5, 5}, {6, 10}} {
		if start, end := d.BlockRange(i); start != want[0] || end != want[1] {
			t.Fatalf("BlockRange(%d)=(%d,%d), want (%d,%d)", i, start, end, want[0], want[1])
		}
	}
	// LocalToGlobal clamps out-of-range locals.
	if got := d.LocalToGlobal(0, 99); got != 3 {
		t.Fatalf("LocalToGlobal(0,99)=%d, want 3", got)
	}
	if got := d.LocalToGlobal(0, -99); got != 0 {
		t.Fatalf("LocalToGlobal(0,-99)=%d, want 0", got)
	}
	checkUTF16AgainstModel(t, d, lens)
}

func TestDocUTF16IndexAllEmptyBlocks(t *testing.T) {
	lens := []int{0, 0, 0, 0}
	d := NewDocUTF16Index(lens)
	if got, want := d.TotalUTF16(), 3; got != want {
		t.Fatalf("TotalUTF16()=%d, want %d (only separators)", got, want)
	}
	for g := 0; g <= 3; g++ {
		idx, local := d.GlobalToLocal(g)
		if idx != g || local != 0 {
			t.Fatalf("GlobalToLocal(%d)=(%d,%d), want (%d,0)", g, idx, local, g)
		}
		if back := d.LocalToGlobal(idx, local); back != g {
			t.Fatalf("round trip broken at %d: got %d", g, back)
		}
	}
	checkUTF16AgainstModel(t, d, lens)
}

func TestDocUTF16IndexShapes(t *testing.T) {
	shapes := [][]int{
		{0},
		{7},
		{1, 1},
		{0, 0, 1, 0, 0},
		{2, 0, 3, 0, 0, 0, 5, 0, 1},
		{0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 9},
	}
	for _, lens := range shapes {
		lens := lens
		d := NewDocUTF16Index(lens)
		checkUTF16AgainstModel(t, d, lens)
	}
}

func TestDocUTF16IndexMutations(t *testing.T) {
	d := NewDocUTF16Index([]int{2, 3})
	if got, want := d.TotalUTF16(), 2+3+1; got != want {
		t.Fatalf("TotalUTF16()=%d, want %d", got, want)
	}
	d.SetBlockLen(0, 7)
	if got, want := d.TotalUTF16(), 7+3+1; got != want {
		t.Fatalf("after SetBlockLen TotalUTF16()=%d, want %d", got, want)
	}
	d.SetBlockLen(1, -4) // negative clamps to 0
	if got := d.BlockLen(1); got != 0 {
		t.Fatalf("BlockLen(1)=%d, want 0", got)
	}
	if got, want := d.TotalUTF16(), 7+0+1; got != want {
		t.Fatalf("after negative SetBlockLen TotalUTF16()=%d, want %d", got, want)
	}

	d.Splice(1, 0, []int{2, 0})
	checkUTF16AgainstModel(t, d, []int{7, 2, 0, 0})

	d.Splice(0, 2, nil)
	checkUTF16AgainstModel(t, d, []int{0, 0})

	d.Reset([]int{1, 2, 3})
	checkUTF16AgainstModel(t, d, []int{1, 2, 3})

	d.Reset(nil)
	if d.Len() != 0 || d.TotalUTF16() != 0 {
		t.Fatalf("after Reset(nil) Len=%d Total=%d, want 0/0", d.Len(), d.TotalUTF16())
	}
}

func TestDocUTF16IndexPanics(t *testing.T) {
	d := NewDocUTF16Index([]int{1, 2, 3})
	mustPanic(t, "BlockLen(-1)", func() { d.BlockLen(-1) })
	mustPanic(t, "BlockLen(3)", func() { d.BlockLen(3) })
	mustPanic(t, "BlockRange(3)", func() { d.BlockRange(3) })
	mustPanic(t, "LocalToGlobal(3,0)", func() { d.LocalToGlobal(3, 0) })
	mustPanic(t, "LocalToGlobal(-1,0)", func() { d.LocalToGlobal(-1, 0) })
	mustPanic(t, "SetBlockLen(3)", func() { d.SetBlockLen(3, 1) })
	mustPanic(t, "Splice(-1)", func() { d.Splice(-1, 0, nil) })
	mustPanic(t, "Splice(4)", func() { d.Splice(4, 0, nil) })
}

func TestDocUTF16IndexRandomizedAgainstModel(t *testing.T) {
	const steps = 2000
	rng := rand.New(rand.NewPCG(0x1234567890abcdef, 0x0f0f0f0f0f0f0f0f))
	d := NewDocUTF16Index(nil)
	var lens []int

	for step := 0; step < steps; step++ {
		switch rng.IntN(4) {
		case 0, 1:
			if len(lens) == 0 {
				continue
			}
			i := rng.IntN(len(lens))
			v := rng.IntN(9) - 2 // occasionally negative to exercise clamping
			d.SetBlockLen(i, v)
			if v < 0 {
				v = 0
			}
			lens[i] = v
		case 2, 3:
			start := rng.IntN(len(lens) + 1)
			del := rng.IntN(len(lens) - start + 1)
			ins := make([]int, rng.IntN(3))
			for j := range ins {
				ins[j] = rng.IntN(9)
			}
			d.Splice(start, del, ins)
			next := make([]int, 0, len(lens)-del+len(ins))
			next = append(next, lens[:start]...)
			next = append(next, ins...)
			next = append(next, lens[start+del:]...)
			lens = next
		}
		checkUTF16AgainstModel(t, d, lens)
	}
}

// TestDocUTF16IndexZeroValue asserts the zero value behaves as an empty index so
// the type can be embedded without a constructor call.
func TestDocUTF16IndexZeroValue(t *testing.T) {
	var d DocUTF16Index
	if d.Len() != 0 || d.TotalUTF16() != 0 {
		t.Fatalf("zero value Len=%d Total=%d, want 0/0", d.Len(), d.TotalUTF16())
	}
	if idx, local := d.GlobalToLocal(0); idx != -1 || local != 0 {
		t.Fatalf("zero value GlobalToLocal(0)=(%d,%d), want (-1,0)", idx, local)
	}
	mustPanic(t, "zero value BlockLen(0)", func() { d.BlockLen(0) })
	d.Splice(0, 0, []int{2, 0, 3})
	checkUTF16AgainstModel(t, &d, []int{2, 0, 3})
}
