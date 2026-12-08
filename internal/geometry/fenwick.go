// Package geometry is the [零 UI] document geometry core for Inkpoint.
//
// It owns the two Fenwick trees that turn per-block visual heights (float64
// DIPs) and per-block Display UTF-16 lengths (int) into O(log N) global
// offsets, the single content <-> element <-> window coordinate conversion
// reused by every hit test, caret paint and ui.TextInputClient.BoundsForRange
// call (architecture invariant #4), and the horizontal caret memory (goalX)
// shared by vertical motion.
//
// Hard dependency rule: this package must stay importable from non-GUI code,
// so only the Go standard library may be imported here (verified by
// internal/boundary_test.go).
package geometry

import (
	"fmt"
	"math"
)

// sanitizeExtent normalizes one block extent (height in DIPs, or a Display
// UTF-16 length) so the Fenwick invariants hold: only finite, non-negative
// values are ever stored, everything else collapses to 0.
func sanitizeExtent(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
		return 0
	}
	return v
}

// highestPowerOfTwo returns the largest power of two <= n. n must be >= 1;
// callers always guard the empty case first.
func highestPowerOfTwo(n int) int {
	p := 1
	for p <= n/2 {
		p <<= 1
	}
	return p
}

// FloatFenwick is a binary indexed tree over non-negative block extents
// (heights in DIPs) supporting O(log N) point update and prefix query.
//
// Invariants:
//   - len(vals) == Len() == the number of blocks.
//   - every stored value is finite and >= 0 (non-finite or negative inputs are
//     sanitized to 0 by Reset, Set and Add).
//
// It is not safe for concurrent mutation; the owning editor mutates it from the
// UI goroutine only.
type FloatFenwick struct {
	vals  []float64
	tree  []float64 // 1-indexed Fenwick layout
	total float64
}

// NewFloatFenwick builds a tree from vals. Negative, NaN and infinite entries
// are sanitized to 0; the input slice is copied and may be reused by callers.
func NewFloatFenwick(vals []float64) *FloatFenwick {
	f := &FloatFenwick{}
	f.Reset(vals)
	return f
}

// Reset replaces every block extent with vals, rebuilding the tree in O(n).
// vals is copied and sanitized; a nil slice yields an empty tree.
func (f *FloatFenwick) Reset(vals []float64) {
	n := len(vals)
	f.vals = make([]float64, n)
	f.tree = make([]float64, n+1)
	total := 0.0
	for i, v := range vals {
		v = sanitizeExtent(v)
		f.vals[i] = v
		total += v
	}
	f.total = total
	// O(n) bottom-up build: push each node's sum into its parent.
	for i := 1; i <= n; i++ {
		f.tree[i] += f.vals[i-1]
		if parent := i + i&-i; parent <= n {
			f.tree[parent] += f.tree[i]
		}
	}
}

// Len reports the number of blocks.
func (f *FloatFenwick) Len() int { return len(f.vals) }

// Get returns the stored extent of block i. It panics when i is out of range,
// matching Go slice semantics.
func (f *FloatFenwick) Get(i int) float64 {
	f.checkIndex(i, "FloatFenwick.Get")
	return f.vals[i]
}

// Set stores val as the extent of block i, sanitizing it so the stored extent
// stays finite and >= 0. It panics when i is out of range.
func (f *FloatFenwick) Set(i int, val float64) {
	f.checkIndex(i, "FloatFenwick.Set")
	f.setAt(i, sanitizeExtent(val))
}

// Add applies delta to block i and re-sanitizes the result, so a delta that
// would push the extent below zero (or into NaN/Inf) collapses it to 0 instead
// of violating the tree invariants. It panics when i is out of range.
func (f *FloatFenwick) Add(i int, delta float64) {
	f.checkIndex(i, "FloatFenwick.Add")
	f.setAt(i, sanitizeExtent(f.vals[i]+delta))
}

// PrefixSum returns the sum of extents in [0, count).
// count <= 0 returns 0; count >= Len() returns Total().
func (f *FloatFenwick) PrefixSum(count int) float64 {
	if count <= 0 {
		return 0
	}
	if count >= len(f.vals) {
		return f.total
	}
	sum := 0.0
	for i := count; i > 0; i -= i & -i {
		sum += f.tree[i]
	}
	return sum
}

// Total returns the sum of every block extent (the document height).
func (f *FloatFenwick) Total() float64 { return f.total }

// FindByOffset maps a vertical content offset y to the block that owns it.
//
// The returned index is the unique i with PrefixSum(i) <= y < PrefixSum(i+1),
// i.e. the first non-zero-height block at that offset (zero-height blocks are
// skipped because their half-open range is empty). blockTop is exactly
// PrefixSum(idx), so y-blockTop is always >= 0 on a normal return.
//
// Contract:
//   - empty tree: (-1, 0)
//   - y <= 0 (and NaN): (0, 0)
//   - y >= Total(): (Len()-1, PrefixSum(Len()-1))
//
// Cost is O(log N): Fenwick binary lifting plus a bounded fix-up that keeps the
// answer self-consistent with PrefixSum even when accumulated tree sums drift
// by an ULP from a fresh prefix query.
func (f *FloatFenwick) FindByOffset(y float64) (idx int, blockTop float64) {
	n := len(f.vals)
	if n == 0 {
		return -1, 0
	}
	if !(y > 0) { // also catches NaN
		return 0, 0
	}
	if y >= f.total {
		return n - 1, f.PrefixSum(n - 1)
	}
	idx = f.lastPrefixAtMost(y)
	if idx > n-1 {
		idx = n - 1
	}
	blockTop = f.PrefixSum(idx)
	// Light correction: binary lifting accumulates tree nodes in a different
	// order than PrefixSum, so a value sitting exactly on a block boundary can
	// land one block off by a single ULP. Walk at most a few neighbours.
	for k := 0; k < 8; k++ {
		if idx > 0 && blockTop > y {
			idx--
			blockTop = f.PrefixSum(idx)
			continue
		}
		if idx+1 < n && f.PrefixSum(idx+1) <= y {
			idx++
			blockTop = f.PrefixSum(idx)
			continue
		}
		break
	}
	return idx, blockTop
}

// Splice removes deleteCount blocks starting at start and inserts insertVals in
// their place, then rebuilds the tree in O(n).
//
// start outside [0, Len()] panics (Go slice semantics for s[start:]). A
// negative deleteCount is treated as 0, and deleteCount is clamped to the
// number of blocks available after start, mirroring s[start:start+deleteCount].
func (f *FloatFenwick) Splice(start, deleteCount int, insertVals []float64) {
	if start < 0 || start > len(f.vals) {
		panic(fmt.Sprintf("geometry: FloatFenwick.Splice start %d out of range [0,%d]", start, len(f.vals)))
	}
	if deleteCount < 0 {
		deleteCount = 0
	}
	if start+deleteCount > len(f.vals) {
		deleteCount = len(f.vals) - start
	}
	next := make([]float64, 0, len(f.vals)-deleteCount+len(insertVals))
	next = append(next, f.vals[:start]...)
	for _, v := range insertVals {
		next = append(next, sanitizeExtent(v))
	}
	next = append(next, f.vals[start+deleteCount:]...)
	f.Reset(next)
}

func (f *FloatFenwick) checkIndex(i int, op string) {
	if i < 0 || i >= len(f.vals) {
		panic(fmt.Sprintf("geometry: %s index %d out of range [0,%d)", op, i, len(f.vals)))
	}
}

// setAt stores v as the extent of block i and propagates the delta through the
// tree. Callers must have sanitized v and validated i.
func (f *FloatFenwick) setAt(i int, v float64) {
	delta := v - f.vals[i]
	if delta == 0 {
		return
	}
	f.vals[i] = v
	f.total += delta
	for j := i + 1; j <= len(f.vals); j += j & -j {
		f.tree[j] += delta
	}
}

// lastPrefixBelow returns the largest j in [0, Len()] with PrefixSum(j) < limit.
func (f *FloatFenwick) lastPrefixBelow(limit float64) int {
	return f.lastPrefixMatch(limit, false)
}

// lastPrefixAtMost returns the largest j in [0, Len()] with PrefixSum(j) <= limit.
func (f *FloatFenwick) lastPrefixAtMost(limit float64) int {
	return f.lastPrefixMatch(limit, true)
}

func (f *FloatFenwick) lastPrefixMatch(limit float64, inclusive bool) int {
	n := len(f.vals)
	ok := func(sum float64) bool {
		if inclusive {
			return sum <= limit
		}
		return sum < limit
	}
	pos, sum := 0, 0.0
	for step := highestPowerOfTwo(n); step > 0; step >>= 1 {
		np := pos + step
		if np > n {
			continue
		}
		ns := sum + f.tree[np]
		if ok(ns) {
			pos, sum = np, ns
		}
	}
	for k := 0; k < 8; k++ {
		if pos > 0 && !ok(f.PrefixSum(pos)) {
			pos--
			continue
		}
		if pos < n && ok(f.PrefixSum(pos+1)) {
			pos++
			continue
		}
		break
	}
	return pos
}

// IntFenwick is the integer twin of FloatFenwick, used for Display UTF-16
// prefix sums. Values are clamped to >= 0 by Reset, Set and Add.
//
// Sums must stay inside the int range; callers own that responsibility (a
// document would need ~4 GiB of text to break it on 64-bit platforms).
type IntFenwick struct {
	vals  []int
	tree  []int
	total int
}

// NewIntFenwick builds a tree from vals. Negative entries are clamped to 0.
func NewIntFenwick(vals []int) *IntFenwick {
	f := &IntFenwick{}
	f.Reset(vals)
	return f
}

// Reset replaces every value with vals, rebuilding the tree in O(n).
func (f *IntFenwick) Reset(vals []int) {
	n := len(vals)
	f.vals = make([]int, n)
	f.tree = make([]int, n+1)
	total := 0
	for i, v := range vals {
		if v < 0 {
			v = 0
		}
		f.vals[i] = v
		total += v
	}
	f.total = total
	for i := 1; i <= n; i++ {
		f.tree[i] += f.vals[i-1]
		if parent := i + i&-i; parent <= n {
			f.tree[parent] += f.tree[i]
		}
	}
}

// Len reports the number of blocks.
func (f *IntFenwick) Len() int { return len(f.vals) }

// Get returns the stored value of block i, panicking when i is out of range.
func (f *IntFenwick) Get(i int) int {
	f.checkIndex(i, "IntFenwick.Get")
	return f.vals[i]
}

// Set stores val as the value of block i, clamping negatives to 0.
func (f *IntFenwick) Set(i int, val int) {
	f.checkIndex(i, "IntFenwick.Set")
	if val < 0 {
		val = 0
	}
	f.setAt(i, val)
}

// Add applies delta to block i and clamps a negative result to 0.
func (f *IntFenwick) Add(i int, delta int) {
	f.checkIndex(i, "IntFenwick.Add")
	next := f.vals[i] + delta
	if next < 0 {
		next = 0
	}
	f.setAt(i, next)
}

// PrefixSum returns the sum of [0, count); count <= 0 returns 0 and
// count >= Len() returns Total().
func (f *IntFenwick) PrefixSum(count int) int {
	if count <= 0 {
		return 0
	}
	if count >= len(f.vals) {
		return f.total
	}
	sum := 0
	for i := count; i > 0; i -= i & -i {
		sum += f.tree[i]
	}
	return sum
}

// Total returns the sum of every block value.
func (f *IntFenwick) Total() int { return f.total }

// FindByOffset maps an integer offset to the block that owns it, using the same
// contract as FloatFenwick.FindByOffset:
//   - empty tree: (-1, 0)
//   - off <= 0: (0, 0)
//   - off >= Total(): (Len()-1, PrefixSum(Len()-1))
//   - otherwise: (i, PrefixSum(i)) with PrefixSum(i) <= off < PrefixSum(i+1)
func (f *IntFenwick) FindByOffset(off int) (idx int, blockStart int) {
	n := len(f.vals)
	if n == 0 {
		return -1, 0
	}
	if off <= 0 {
		return 0, 0
	}
	if off >= f.total {
		return n - 1, f.PrefixSum(n - 1)
	}
	idx = f.lastPrefixAtMost(off)
	if idx > n-1 {
		idx = n - 1
	}
	return idx, f.PrefixSum(idx)
}

// Splice removes deleteCount values starting at start and inserts insertVals,
// following the same argument rules as FloatFenwick.Splice.
func (f *IntFenwick) Splice(start, deleteCount int, insertVals []int) {
	if start < 0 || start > len(f.vals) {
		panic(fmt.Sprintf("geometry: IntFenwick.Splice start %d out of range [0,%d]", start, len(f.vals)))
	}
	if deleteCount < 0 {
		deleteCount = 0
	}
	if start+deleteCount > len(f.vals) {
		deleteCount = len(f.vals) - start
	}
	next := make([]int, 0, len(f.vals)-deleteCount+len(insertVals))
	next = append(next, f.vals[:start]...)
	for _, v := range insertVals {
		if v < 0 {
			v = 0
		}
		next = append(next, v)
	}
	next = append(next, f.vals[start+deleteCount:]...)
	f.Reset(next)
}

func (f *IntFenwick) checkIndex(i int, op string) {
	if i < 0 || i >= len(f.vals) {
		panic(fmt.Sprintf("geometry: %s index %d out of range [0,%d)", op, i, len(f.vals)))
	}
}

func (f *IntFenwick) setAt(i int, v int) {
	delta := v - f.vals[i]
	if delta == 0 {
		return
	}
	f.vals[i] = v
	f.total += delta
	for j := i + 1; j <= len(f.vals); j += j & -j {
		f.tree[j] += delta
	}
}

// lastPrefixAtMost returns the largest j in [0, Len()] with PrefixSum(j) <= limit.
func (f *IntFenwick) lastPrefixAtMost(limit int) int {
	n := len(f.vals)
	pos, sum := 0, 0
	for step := highestPowerOfTwo(n); step > 0; step >>= 1 {
		np := pos + step
		if np > n {
			continue
		}
		ns := sum + f.tree[np]
		if ns <= limit {
			pos, sum = np, ns
		}
	}
	return pos
}

// lastExtPrefixBelow returns the largest pos in [0, Len()] whose
// separator-aware prefix PrefixSum(pos) + pos - 1 is < limit, together with
// PrefixSum(pos). It is the O(log N) primitive behind DocUTF16Index.GlobalToLocal,
// where every block except the last is followed by one "\n" (= 1 UTF-16 unit).
func (f *IntFenwick) lastExtPrefixBelow(limit int) (int, int) {
	n := len(f.vals)
	pos, sum := 0, 0
	for step := highestPowerOfTwo(n); step > 0; step >>= 1 {
		np := pos + step
		if np > n {
			continue
		}
		ns := sum + f.tree[np]
		if ns+np-1 < limit {
			pos, sum = np, ns
		}
	}
	return pos, sum
}
