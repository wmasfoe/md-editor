package geometry

import (
	"math"
	"math/rand/v2"
	"testing"
)

// --- helpers ---------------------------------------------------------------

func mustPanic(t *testing.T, name string, fn func()) {
	t.Helper()
	defer func() {
		if recover() == nil {
			t.Fatalf("%s: expected panic, got none", name)
		}
	}()
	fn()
}

func naiveFloatPrefix(vals []float64, count int) float64 {
	if count <= 0 {
		return 0
	}
	if count > len(vals) {
		count = len(vals)
	}
	sum := 0.0
	for i := 0; i < count; i++ {
		sum += vals[i]
	}
	return sum
}

func naiveIntPrefix(vals []int, count int) int {
	if count <= 0 {
		return 0
	}
	if count > len(vals) {
		count = len(vals)
	}
	sum := 0
	for i := 0; i < count; i++ {
		sum += vals[i]
	}
	return sum
}

// naiveFloatFind is the linear reference implementation of the
// FloatFenwick.FindByOffset contract.
func naiveFloatFind(vals []float64, y float64) (int, float64) {
	n := len(vals)
	if n == 0 {
		return -1, 0
	}
	if !(y > 0) { // catches NaN too
		return 0, 0
	}
	cum := make([]float64, n+1)
	for i, v := range vals {
		cum[i+1] = cum[i] + v
	}
	if y >= cum[n] {
		return n - 1, cum[n-1]
	}
	for i := 0; i < n; i++ {
		if cum[i+1] > y {
			return i, cum[i]
		}
	}
	return n - 1, cum[n-1]
}

// naiveIntFind is the linear reference implementation of the
// IntFenwick.FindByOffset contract.
func naiveIntFind(vals []int, off int) (int, int) {
	n := len(vals)
	if n == 0 {
		return -1, 0
	}
	if off <= 0 {
		return 0, 0
	}
	cum := make([]int, n+1)
	for i, v := range vals {
		cum[i+1] = cum[i] + v
	}
	if off >= cum[n] {
		return n - 1, cum[n-1]
	}
	for i := 0; i < n; i++ {
		if cum[i+1] > off {
			return i, cum[i]
		}
	}
	return n - 1, cum[n-1]
}

// checkFloatInvariants asserts the stored values, the 1-indexed Fenwick layout
// and the cached total against a plain model slice.
func checkFloatInvariants(t *testing.T, f *FloatFenwick, model []float64, step int) {
	t.Helper()
	if got, want := f.Len(), len(model); got != want {
		t.Fatalf("step %d: Len()=%d, want %d", step, got, want)
	}
	for i, want := range model {
		got := f.Get(i)
		if got != want {
			t.Fatalf("step %d: Get(%d)=%v, want %v", step, i, got, want)
		}
		if math.IsNaN(got) || math.IsInf(got, 0) || got < 0 {
			t.Fatalf("step %d: Get(%d)=%v violates the finite/non-negative invariant", step, i, got)
		}
	}
	for i := 1; i <= len(model); i++ {
		want := naiveFloatPrefix(model[i-(i&-i):i], i&(-i))
		if got := f.tree[i]; got != want {
			t.Fatalf("step %d: tree[%d]=%v, want %v (Fenwick layout broken)", step, i, got, want)
		}
	}
	if got, want := f.Total(), naiveFloatPrefix(model, len(model)); got != want {
		t.Fatalf("step %d: Total()=%v, want %v", step, got, want)
	}
}

func checkIntInvariants(t *testing.T, f *IntFenwick, model []int, step int) {
	t.Helper()
	if got, want := f.Len(), len(model); got != want {
		t.Fatalf("step %d: Len()=%d, want %d", step, got, want)
	}
	for i, want := range model {
		if got := f.Get(i); got != want {
			t.Fatalf("step %d: Get(%d)=%d, want %d", step, i, got, want)
		} else if got < 0 {
			t.Fatalf("step %d: Get(%d)=%d violates the non-negative invariant", step, i, got)
		}
	}
	for i := 1; i <= len(model); i++ {
		want := naiveIntPrefix(model[i-(i&-i):i], i&(-i))
		if got := f.tree[i]; got != want {
			t.Fatalf("step %d: tree[%d]=%d, want %d (Fenwick layout broken)", step, i, got, want)
		}
	}
	if got, want := f.Total(), naiveIntPrefix(model, len(model)); got != want {
		t.Fatalf("step %d: Total()=%d, want %d", step, got, want)
	}
}

// randomHeight returns a mix of exact half-DIP heights (so all sums stay
// bit-exact) and hostile inputs that must be sanitized to 0.
func randomHeight(rng *rand.Rand) float64 {
	switch rng.IntN(16) {
	case 0:
		return math.NaN()
	case 1:
		return math.Inf(1)
	case 2:
		return math.Inf(-1)
	case 3, 4:
		return -float64(rng.IntN(40)) / 2
	default:
		return float64(rng.IntN(40)) / 2 // 0 .. 19.5, zero included on purpose
	}
}

func randomDelta(rng *rand.Rand) float64 {
	switch rng.IntN(20) {
	case 0:
		return math.NaN()
	case 1:
		return math.Inf(1)
	default:
		return float64(rng.IntN(21)-10) / 2
	}
}

// --- FloatFenwick ----------------------------------------------------------

func TestFloatFenwickEmpty(t *testing.T) {
	for _, f := range []*FloatFenwick{NewFloatFenwick(nil), NewFloatFenwick([]float64{})} {
		if f.Len() != 0 {
			t.Fatalf("Len()=%d, want 0", f.Len())
		}
		if f.Total() != 0 {
			t.Fatalf("Total()=%v, want 0", f.Total())
		}
		for _, count := range []int{-3, 0, 1, 7} {
			if got := f.PrefixSum(count); got != 0 {
				t.Fatalf("PrefixSum(%d)=%v, want 0", count, got)
			}
		}
		if idx, top := f.FindByOffset(12.5); idx != -1 || top != 0 {
			t.Fatalf("FindByOffset on empty = (%d, %v), want (-1, 0)", idx, top)
		}
		if idx, top := f.FindByOffset(-1); idx != -1 || top != 0 {
			t.Fatalf("FindByOffset(-1) on empty = (%d, %v), want (-1, 0)", idx, top)
		}
		f.Splice(0, 0, nil) // no-op, must not panic
		if f.Len() != 0 {
			t.Fatalf("Splice on empty grew to %d", f.Len())
		}
	}
}

func TestFloatFenwickBasicMutations(t *testing.T) {
	f := NewFloatFenwick([]float64{1, 2, 4})
	if f.Len() != 3 || f.Total() != 7 {
		t.Fatalf("Len()=%d Total()=%v, want 3/7", f.Len(), f.Total())
	}
	if got := f.Get(2); got != 4 {
		t.Fatalf("Get(2)=%v, want 4", got)
	}
	f.Set(1, 10)
	if f.Total() != 15 || f.Get(1) != 10 {
		t.Fatalf("after Set: Total()=%v Get(1)=%v, want 15/10", f.Total(), f.Get(1))
	}
	f.Add(0, 4)
	if f.Total() != 19 || f.Get(0) != 5 {
		t.Fatalf("after Add: Total()=%v Get(0)=%v, want 19/5", f.Total(), f.Get(0))
	}
	cases := []struct {
		count int
		want  float64
	}{
		{-5, 0}, {0, 0}, {1, 5}, {2, 15}, {3, 19}, {4, 19}, {99, 19},
	}
	for _, c := range cases {
		if got := f.PrefixSum(c.count); got != c.want {
			t.Fatalf("PrefixSum(%d)=%v, want %v", c.count, got, c.want)
		}
	}
	f.Reset([]float64{3})
	if f.Len() != 1 || f.Total() != 3 || f.PrefixSum(1) != 3 {
		t.Fatalf("after Reset: Len=%d Total=%v PrefixSum(1)=%v, want 1/3/3", f.Len(), f.Total(), f.PrefixSum(1))
	}
	f.Reset(nil)
	if f.Len() != 0 || f.Total() != 0 {
		t.Fatalf("after Reset(nil): Len=%d Total=%v, want 0/0", f.Len(), f.Total())
	}
}

func TestFloatFenwickSanitizesHostileValues(t *testing.T) {
	f := NewFloatFenwick([]float64{-1, math.NaN(), math.Inf(1), math.Inf(-1), 0, 2.5})
	want := []float64{0, 0, 0, 0, 0, 2.5}
	for i, w := range want {
		if got := f.Get(i); got != w {
			t.Fatalf("Get(%d)=%v, want %v", i, got, w)
		}
	}
	if f.Total() != 2.5 {
		t.Fatalf("Total()=%v, want 2.5", f.Total())
	}

	f.Set(5, -3)
	if got := f.Get(5); got != 0 {
		t.Fatalf("Set(-3) stored %v, want 0", got)
	}
	f.Set(5, math.NaN())
	if got := f.Get(5); got != 0 {
		t.Fatalf("Set(NaN) stored %v, want 0", got)
	}
	f.Set(5, math.Inf(-1))
	if got := f.Get(5); got != 0 {
		t.Fatalf("Set(-Inf) stored %v, want 0", got)
	}
	f.Set(5, 2)
	f.Add(5, -10) // would go negative -> clamps to 0
	if got := f.Get(5); got != 0 {
		t.Fatalf("Add(-10) on 2 stored %v, want 0", got)
	}
	f.Add(5, 3)
	f.Add(5, math.NaN())
	if got := f.Get(5); got != 0 {
		t.Fatalf("Add(NaN) stored %v, want 0", got)
	}
	f.Add(5, 3)
	f.Add(5, math.Inf(1))
	if got := f.Get(5); got != 0 {
		t.Fatalf("Add(+Inf) stored %v, want 0", got)
	}
	if f.Total() != 0 {
		t.Fatalf("Total()=%v, want 0 after every value collapsed", f.Total())
	}
}

func TestFloatFenwickPanics(t *testing.T) {
	f := NewFloatFenwick([]float64{1, 2})
	mustPanic(t, "Get(-1)", func() { f.Get(-1) })
	mustPanic(t, "Get(2)", func() { f.Get(2) })
	mustPanic(t, "Set(-1)", func() { f.Set(-1, 1) })
	mustPanic(t, "Set(2)", func() { f.Set(2, 1) })
	mustPanic(t, "Add(2)", func() { f.Add(2, 1) })
	mustPanic(t, "Splice(-1)", func() { f.Splice(-1, 0, nil) })
	mustPanic(t, "Splice(3)", func() { f.Splice(3, 0, nil) })

	empty := NewFloatFenwick(nil)
	mustPanic(t, "empty Get(0)", func() { empty.Get(0) })
	mustPanic(t, "empty Set(0)", func() { empty.Set(0, 1) })
}

func TestFloatFenwickSplice(t *testing.T) {
	f := NewFloatFenwick([]float64{1, 2, 3})
	f.Splice(1, 1, []float64{9, 9})
	if got, want := len(f.vals), 4; got != want {
		t.Fatalf("len=%d, want %d", got, want)
	}
	for i, want := range []float64{1, 9, 9, 3} {
		if got := f.Get(i); got != want {
			t.Fatalf("after mid splice Get(%d)=%v, want %v", i, got, want)
		}
	}
	if f.Total() != 22 {
		t.Fatalf("Total()=%v, want 22", f.Total())
	}

	f.Splice(0, 0, []float64{5}) // pure insert at head
	for i, want := range []float64{5, 1, 9, 9, 3} {
		if got := f.Get(i); got != want {
			t.Fatalf("after head insert Get(%d)=%v, want %v", i, got, want)
		}
	}

	f.Splice(f.Len(), 0, []float64{7, 8}) // append
	if got := f.Get(f.Len() - 1); got != 8 {
		t.Fatalf("append tail=%v, want 8", got)
	}

	f.Splice(1, 99, nil) // deleteCount clamped
	if f.Len() != 1 || f.Get(0) != 5 {
		t.Fatalf("after clamped delete: Len=%d Get(0)=%v, want 1/5", f.Len(), f.Get(0))
	}

	f.Splice(1, -5, []float64{4}) // negative deleteCount treated as 0
	for i, want := range []float64{5, 4} {
		if got := f.Get(i); got != want {
			t.Fatalf("after negative deleteCount Get(%d)=%v, want %v", i, got, want)
		}
	}

	f.Splice(0, 2, nil) // clear
	if f.Len() != 0 || f.Total() != 0 {
		t.Fatalf("after clear: Len=%d Total=%v, want 0/0", f.Len(), f.Total())
	}

	f.Splice(0, 0, []float64{-1, math.NaN(), 2})
	for i, want := range []float64{0, 0, 2} {
		if got := f.Get(i); got != want {
			t.Fatalf("splice must sanitize inserted values: Get(%d)=%v, want %v", i, got, want)
		}
	}
}

func TestFloatFenwickFindByOffsetZeroHeightBlocks(t *testing.T) {
	vals := []float64{0, 0, 5, 0, 0, 3}
	f := NewFloatFenwick(vals)
	cases := []struct {
		y        float64
		wantIdx  int
		wantTop  float64
		describe string
	}{
		{math.Inf(-1), 0, 0, "negative infinity"},
		{-5, 0, 0, "negative"},
		{0, 0, 0, "exactly zero"},
		{0.001, 2, 0, "just inside the first non-empty block"},
		{4.999, 2, 0, "end of the first non-empty block"},
		{5, 5, 5, "exact top of the second non-empty block"},
		{7.999, 5, 5, "end of the last block"},
		{8, 5, 5, "exactly total"},
		{math.Inf(1), 5, 5, "positive infinity"},
	}
	for _, c := range cases {
		idx, top := f.FindByOffset(c.y)
		if idx != c.wantIdx || top != c.wantTop {
			t.Fatalf("FindByOffset(%v) [%s] = (%d, %v), want (%d, %v)", c.y, c.describe, idx, top, c.wantIdx, c.wantTop)
		}
	}
}

func TestFloatFenwickFindByOffsetDegenerateTrees(t *testing.T) {
	allZero := NewFloatFenwick([]float64{0, 0, 0})
	if idx, top := allZero.FindByOffset(0); idx != 0 || top != 0 {
		t.Fatalf("all-zero y=0 = (%d,%v), want (0,0)", idx, top)
	}
	if idx, top := allZero.FindByOffset(3); idx != 2 || top != 0 {
		t.Fatalf("all-zero y=3 = (%d,%v), want (2,0)", idx, top)
	}
	if idx, top := allZero.FindByOffset(math.NaN()); idx != 0 || top != 0 {
		t.Fatalf("NaN y = (%d,%v), want (0,0)", idx, top)
	}

	single := NewFloatFenwick([]float64{7})
	if idx, top := single.FindByOffset(3.5); idx != 0 || top != 0 {
		t.Fatalf("single y=3.5 = (%d,%v), want (0,0)", idx, top)
	}

	// Every block zero except a trailing one: the leading zero blocks are never
	// reported for 0 < y.
	trailing := NewFloatFenwick([]float64{0, 0, 0, 4})
	if idx, top := trailing.FindByOffset(0.5); idx != 3 || top != 0 {
		t.Fatalf("trailing y=0.5 = (%d,%v), want (3,0)", idx, top)
	}
}

func TestFloatFenwickFindByOffsetGrid(t *testing.T) {
	vals := []float64{0, 3, 0, 0.5, 12, 0, 0, 1.5, 7, 0}
	f := NewFloatFenwick(vals)
	n := f.Len()
	cum := make([]float64, n+1)
	for i := 0; i < n; i++ {
		cum[i+1] = cum[i] + f.Get(i)
	}
	total := cum[n]

	var ys []float64
	for i := 0; i <= n; i++ {
		ys = append(ys, cum[i], cum[i]-0.25, cum[i]+0.25)
	}
	for k := -2; k <= 3; k++ {
		ys = append(ys, total+float64(k))
	}
	for _, y := range ys {
		idx, top := f.FindByOffset(y)
		if idx < 0 || idx >= n {
			t.Fatalf("FindByOffset(%v) returned out-of-range idx %d", y, idx)
		}
		switch {
		case !(y > 0):
			if idx != 0 || top != 0 {
				t.Fatalf("FindByOffset(%v) = (%d,%v), want (0,0)", y, idx, top)
			}
		case y >= total:
			if idx != n-1 || top != cum[n-1] {
				t.Fatalf("FindByOffset(%v) = (%d,%v), want (%d,%v)", y, idx, top, n-1, cum[n-1])
			}
		default:
			if top != cum[idx] {
				t.Fatalf("FindByOffset(%v) blockTop=%v, want PrefixSum(%d)=%v", y, top, idx, cum[idx])
			}
			if cum[idx] > y || y >= cum[idx+1] {
				t.Fatalf("FindByOffset(%v) = %d does not satisfy cum[%d]=%v <= y < cum[%d]=%v", y, idx, idx, cum[idx], idx+1, cum[idx+1])
			}
		}
	}
}

func TestFloatFenwickRandomizedAgainstLinear(t *testing.T) {
	const steps = 2000
	rng := rand.New(rand.NewPCG(0x9e3779b97f4a7c15, 0xbf58476d1ce4e5b9))
	f := NewFloatFenwick(nil)
	var model []float64

	for step := 0; step < steps; step++ {
		switch rng.IntN(6) {
		case 0, 1: // Set
			if len(model) == 0 {
				continue
			}
			i := rng.IntN(len(model))
			v := randomHeight(rng)
			f.Set(i, v)
			model[i] = sanitizeExtent(v)
		case 2: // Add
			if len(model) == 0 {
				continue
			}
			i := rng.IntN(len(model))
			d := randomDelta(rng)
			f.Add(i, d)
			model[i] = sanitizeExtent(model[i] + d)
		case 3: // Splice
			start := rng.IntN(len(model) + 1)
			del := rng.IntN(len(model) - start + 1)
			ins := make([]float64, rng.IntN(4))
			for j := range ins {
				ins[j] = randomHeight(rng)
			}
			f.Splice(start, del, ins)
			next := make([]float64, 0, len(model)-del+len(ins))
			next = append(next, model[:start]...)
			for _, v := range ins {
				next = append(next, sanitizeExtent(v))
			}
			next = append(next, model[start+del:]...)
			model = next
		case 4: // PrefixSum
			count := rng.IntN(len(model)+3) - 1
			if got, want := f.PrefixSum(count), naiveFloatPrefix(model, count); got != want {
				t.Fatalf("step %d: PrefixSum(%d)=%v, want %v", step, count, got, want)
			}
		case 5: // FindByOffset
			var y float64
			switch rng.IntN(6) {
			case 0:
				k := rng.IntN(len(model) + 1)
				y = naiveFloatPrefix(model, k) // exact block boundary
			case 1:
				y = naiveFloatPrefix(model, len(model)) + float64(rng.IntN(5)-2)
			case 2:
				y = math.NaN()
			case 3:
				y = math.Inf(-1)
			case 4:
				y = math.Inf(1)
			default:
				y = float64(rng.IntN(400)-40) / 2
			}
			gotIdx, gotTop := f.FindByOffset(y)
			wantIdx, wantTop := naiveFloatFind(model, y)
			if gotIdx != wantIdx || gotTop != wantTop {
				t.Fatalf("step %d: FindByOffset(%v) = (%d,%v), want (%d,%v) over %v", step, y, gotIdx, gotTop, wantIdx, wantTop, model)
			}
		}
		checkFloatInvariants(t, f, model, step)
	}
}

// --- IntFenwick ------------------------------------------------------------

func TestIntFenwickEmpty(t *testing.T) {
	f := NewIntFenwick(nil)
	if f.Len() != 0 || f.Total() != 0 {
		t.Fatalf("Len=%d Total=%d, want 0/0", f.Len(), f.Total())
	}
	for _, count := range []int{-2, 0, 3} {
		if got := f.PrefixSum(count); got != 0 {
			t.Fatalf("PrefixSum(%d)=%d, want 0", count, got)
		}
	}
	if idx, start := f.FindByOffset(4); idx != -1 || start != 0 {
		t.Fatalf("FindByOffset on empty = (%d,%d), want (-1,0)", idx, start)
	}
	f.Splice(0, 0, nil)
	if f.Len() != 0 {
		t.Fatalf("Splice on empty grew to %d", f.Len())
	}
}

func TestIntFenwickBasicMutations(t *testing.T) {
	f := NewIntFenwick([]int{1, -2, 3}) // negatives clamp to 0
	for i, want := range []int{1, 0, 3} {
		if got := f.Get(i); got != want {
			t.Fatalf("Get(%d)=%d, want %d", i, got, want)
		}
	}
	if f.Total() != 4 {
		t.Fatalf("Total()=%d, want 4", f.Total())
	}
	f.Set(1, -9)
	if got := f.Get(1); got != 0 {
		t.Fatalf("Set(-9) stored %d, want 0", got)
	}
	f.Set(1, 5)
	f.Add(1, -2)
	if got := f.Get(1); got != 3 {
		t.Fatalf("after Add Get(1)=%d, want 3", got)
	}
	f.Add(1, -100) // clamps to 0
	if got := f.Get(1); got != 0 {
		t.Fatalf("clamped Add stored %d, want 0", got)
	}
	if got, want := f.Total(), 4; got != want {
		t.Fatalf("Total()=%d, want %d", got, want)
	}
	for _, c := range []struct{ count, want int }{{-1, 0}, {0, 0}, {1, 1}, {2, 1}, {3, 4}, {4, 4}} {
		if got := f.PrefixSum(c.count); got != c.want {
			t.Fatalf("PrefixSum(%d)=%d, want %d", c.count, got, c.want)
		}
	}
}

func TestIntFenwickPanics(t *testing.T) {
	f := NewIntFenwick([]int{1})
	mustPanic(t, "Get(-1)", func() { f.Get(-1) })
	mustPanic(t, "Get(1)", func() { f.Get(1) })
	mustPanic(t, "Set(1)", func() { f.Set(1, 2) })
	mustPanic(t, "Add(1)", func() { f.Add(1, 2) })
	mustPanic(t, "Splice(-1)", func() { f.Splice(-1, 0, nil) })
	mustPanic(t, "Splice(2)", func() { f.Splice(2, 0, nil) })
}

func TestIntFenwickSplice(t *testing.T) {
	f := NewIntFenwick([]int{1, 2, 3})
	f.Splice(1, 1, []int{9, -9})
	for i, want := range []int{1, 9, 0, 3} {
		if got := f.Get(i); got != want {
			t.Fatalf("after splice Get(%d)=%d, want %d", i, got, want)
		}
	}
	f.Splice(4, 0, []int{7})
	if got := f.Get(4); got != 7 {
		t.Fatalf("append stored %d, want 7", got)
	}
	f.Splice(1, 99, nil) // deleteCount clamped to what is available
	if f.Len() != 1 || f.Get(0) != 1 {
		t.Fatalf("after clamped delete Len=%d Get(0)=%d, want 1/1", f.Len(), f.Get(0))
	}
	f.Splice(1, -5, []int{4}) // negative deleteCount treated as 0
	for i, want := range []int{1, 4} {
		if got := f.Get(i); got != want {
			t.Fatalf("after negative deleteCount Get(%d)=%d, want %d", i, got, want)
		}
	}
	f.Splice(0, 2, nil)
	if f.Len() != 0 || f.Total() != 0 {
		t.Fatalf("after clear Len=%d Total=%d, want 0/0", f.Len(), f.Total())
	}
}

func TestIntFenwickFindByOffsetEdges(t *testing.T) {
	f := NewIntFenwick([]int{0, 0, 5, 0, 0, 3})
	cases := []struct {
		off                int
		wantIdx, wantStart int
		describe           string
	}{
		{-3, 0, 0, "negative"},
		{0, 0, 0, "zero"},
		{1, 2, 0, "inside the first non-empty block"},
		{4, 2, 0, "last unit of the first non-empty block"},
		{5, 5, 5, "exact top of the next block"},
		{7, 5, 5, "last unit of the document"},
		{8, 5, 5, "exactly total"},
		{99, 5, 5, "beyond total"},
	}
	for _, c := range cases {
		idx, start := f.FindByOffset(c.off)
		if idx != c.wantIdx || start != c.wantStart {
			t.Fatalf("FindByOffset(%d) [%s] = (%d,%d), want (%d,%d)", c.off, c.describe, idx, start, c.wantIdx, c.wantStart)
		}
	}
	allZero := NewIntFenwick([]int{0, 0})
	if idx, start := allZero.FindByOffset(3); idx != 1 || start != 0 {
		t.Fatalf("all-zero FindByOffset(3) = (%d,%d), want (1,0)", idx, start)
	}
}

func TestIntFenwickRandomizedAgainstLinear(t *testing.T) {
	const steps = 2000
	rng := rand.New(rand.NewPCG(0x2545f4914f6cdd1d, 0x9e3779b97f4a7c15))
	f := NewIntFenwick(nil)
	var model []int

	for step := 0; step < steps; step++ {
		switch rng.IntN(6) {
		case 0, 1:
			if len(model) == 0 {
				continue
			}
			i := rng.IntN(len(model))
			v := rng.IntN(60) - 10
			f.Set(i, v)
			if v < 0 {
				v = 0
			}
			model[i] = v
		case 2:
			if len(model) == 0 {
				continue
			}
			i := rng.IntN(len(model))
			d := rng.IntN(41) - 20
			f.Add(i, d)
			next := model[i] + d
			if next < 0 {
				next = 0
			}
			model[i] = next
		case 3:
			start := rng.IntN(len(model) + 1)
			del := rng.IntN(len(model) - start + 1)
			ins := make([]int, rng.IntN(4))
			for j := range ins {
				ins[j] = rng.IntN(60) - 10
			}
			f.Splice(start, del, ins)
			next := make([]int, 0, len(model)-del+len(ins))
			next = append(next, model[:start]...)
			for _, v := range ins {
				if v < 0 {
					v = 0
				}
				next = append(next, v)
			}
			next = append(next, model[start+del:]...)
			model = next
		case 4:
			count := rng.IntN(len(model)+3) - 1
			if got, want := f.PrefixSum(count), naiveIntPrefix(model, count); got != want {
				t.Fatalf("step %d: PrefixSum(%d)=%d, want %d", step, count, got, want)
			}
		case 5:
			var off int
			switch rng.IntN(4) {
			case 0:
				off = naiveIntPrefix(model, rng.IntN(len(model)+1))
			case 1:
				off = naiveIntPrefix(model, len(model)) + rng.IntN(7) - 3
			default:
				off = rng.IntN(400) - 40
			}
			gotIdx, gotStart := f.FindByOffset(off)
			wantIdx, wantStart := naiveIntFind(model, off)
			if gotIdx != wantIdx || gotStart != wantStart {
				t.Fatalf("step %d: FindByOffset(%d) = (%d,%d), want (%d,%d) over %v", step, off, gotIdx, gotStart, wantIdx, wantStart, model)
			}
		}
		checkIntInvariants(t, f, model, step)
	}
}

// TestFloatFenwickFindByOffsetToleratesTreeDrift covers the ULP fix-up path: a
// long-lived session accumulates Set/Add deltas into the tree, so a prefix query
// can disagree with binary lifting by one ULP. The answer must stay consistent
// with PrefixSum regardless.
func TestFloatFenwickFindByOffsetToleratesTreeDrift(t *testing.T) {
	f := NewFloatFenwick([]float64{1, 2, 3, 4, 5, 6, 7, 8, 9})
	// Nudge every node up by one ULP without touching vals or total.
	for i := 1; i <= f.Len(); i++ {
		f.tree[i] = math.Nextafter(f.tree[i], math.Inf(1))
	}
	n := f.Len()
	total := f.Total()
	for _, y := range []float64{0.5, 1, 1.5, 3, 3.5, 6, 10, 15, 21, 28, 36, 44.5} {
		idx, top := f.FindByOffset(y)
		if top != f.PrefixSum(idx) {
			t.Fatalf("FindByOffset(%v) blockTop=%v != PrefixSum(%d)=%v", y, top, idx, f.PrefixSum(idx))
		}
		if y <= 0 || y >= total {
			continue
		}
		if f.PrefixSum(idx) > y {
			t.Fatalf("FindByOffset(%v) = %d but PrefixSum(%d)=%v > y", y, idx, idx, f.PrefixSum(idx))
		}
		if idx+1 < n && f.PrefixSum(idx+1) <= y {
			t.Fatalf("FindByOffset(%v) = %d but PrefixSum(%d)=%v <= y", y, idx, idx+1, f.PrefixSum(idx+1))
		}
	}
}

// TestFloatFenwickFindByOffsetWithInexactHeights probes every block top of a
// long tree built from heights that are not representable exactly in binary
// (0.1 DIP steps), where prefix sums genuinely accumulate float error.
func TestFloatFenwickFindByOffsetWithInexactHeights(t *testing.T) {
	const n = 1000
	vals := make([]float64, n)
	for i := range vals {
		vals[i] = float64(i%17) * 0.1 // zeros every 17th block, plus real drift
	}
	f := NewFloatFenwick(vals)
	for i := 0; i < n; i++ {
		for _, y := range []float64{f.PrefixSum(i), f.PrefixSum(i) + 0.05} {
			idx, top := f.FindByOffset(y)
			if top != f.PrefixSum(idx) {
				t.Fatalf("FindByOffset(%v) blockTop=%v != PrefixSum(%d)=%v", y, top, idx, f.PrefixSum(idx))
			}
			if y <= 0 || y >= f.Total() {
				continue
			}
			if f.PrefixSum(idx) > y {
				t.Fatalf("FindByOffset(%v) = %d but PrefixSum(%d)=%v > y", y, idx, idx, f.PrefixSum(idx))
			}
			if idx+1 < n && f.PrefixSum(idx+1) <= y {
				t.Fatalf("FindByOffset(%v) = %d but PrefixSum(%d)=%v <= y", y, idx, idx+1, f.PrefixSum(idx+1))
			}
		}
	}
}
