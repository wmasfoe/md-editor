package geometry

import "fmt"

// DocUTF16Index maintains the global Display UTF-16 offset of every block.
//
// The Display UTF-16 space is the string the platform IME layer sees: block
// bodies concatenated with exactly one "\n" (1 UTF-16 unit) between neighbouring
// blocks and none after the last block. That is what
// ui.TextInputClient.BoundsForRange / AttributedSubstring address, so the
// separator must be part of the index (architecture §4.4).
//
// For N blocks: TotalUTF16() == sum(BlockLen) + (N-1), and for N == 0 it is 0.
//
// All conversions are O(log N) through the wrapped IntFenwick. The zero value is
// a valid empty index, so the type can be embedded in an editor state struct.
type DocUTF16Index struct {
	fen *IntFenwick
}

// NewDocUTF16Index builds the index from per-block Display UTF-16 lengths.
// Negative lengths are clamped to 0; the slice is copied.
func NewDocUTF16Index(blockUTF16Lens []int) *DocUTF16Index {
	d := &DocUTF16Index{}
	d.Reset(blockUTF16Lens)
	return d
}

// Reset replaces every block length, keeping the separator accounting implicit.
func (d *DocUTF16Index) Reset(blockUTF16Lens []int) {
	d.fen = NewIntFenwick(blockUTF16Lens)
}

// Len reports the number of blocks (not the number of UTF-16 units).
func (d *DocUTF16Index) Len() int {
	if d.fen == nil {
		return 0
	}
	return d.fen.Len()
}

// BlockLen returns the Display UTF-16 length of block blockIdx's body, without
// its separator. It panics when blockIdx is out of range.
func (d *DocUTF16Index) BlockLen(blockIdx int) int {
	d.checkIndex(blockIdx, "DocUTF16Index.BlockLen")
	return d.fen.Get(blockIdx)
}

// SetBlockLen updates one block length (negative values clamp to 0). It panics
// when blockIdx is out of range.
func (d *DocUTF16Index) SetBlockLen(blockIdx, utf16Len int) {
	d.checkIndex(blockIdx, "DocUTF16Index.SetBlockLen")
	d.fen.Set(blockIdx, utf16Len)
}

// Splice removes deleteCount blocks at start and inserts insertLens, following
// the same argument rules as IntFenwick.Splice.
func (d *DocUTF16Index) Splice(start, deleteCount int, insertLens []int) {
	if d.fen == nil {
		d.Reset(nil)
	}
	d.fen.Splice(start, deleteCount, insertLens)
}

// TotalUTF16 returns the length of the whole Display UTF-16 document, including
// the N-1 separators. An empty document reports 0.
func (d *DocUTF16Index) TotalUTF16() int {
	n := d.Len()
	if n == 0 {
		return 0
	}
	return d.fen.Total() + n - 1
}

// BlockRange returns the half-open global Display UTF-16 range [start, end) of
// block blockIdx's body. The inter-block "\n" that follows the block sits at
// end and is therefore not part of the range; for an empty body end == start.
func (d *DocUTF16Index) BlockRange(blockIdx int) (start, end int) {
	d.checkIndex(blockIdx, "DocUTF16Index.BlockRange")
	start = d.fen.PrefixSum(blockIdx) + blockIdx // one separator before each preceding block
	return start, start + d.fen.Get(blockIdx)
}

// LocalToGlobal converts a block-local Display UTF-16 offset into the global
// Display UTF-16 offset, clamping localUTF16 to [0, BlockLen(blockIdx)].
func (d *DocUTF16Index) LocalToGlobal(blockIdx, localUTF16 int) int {
	start, _ := d.BlockRange(blockIdx)
	local := localUTF16
	if local < 0 {
		local = 0
	}
	if max := d.fen.Get(blockIdx); local > max {
		local = max
	}
	return start + local
}

// GlobalToLocal converts a global Display UTF-16 offset into a block index plus
// a block-local offset.
//
// Contract:
//   - empty document: (-1, 0)
//   - globalUTF16 <= 0: (0, 0)
//   - an offset equal to a block's end (the position of the "\n" separator)
//     reports that block with local == BlockLen, so the IME can look at the
//     character before the caret;
//   - the separator position + 1 reports the next block at local 0;
//   - offsets beyond TotalUTF16() clamp to the end of the last block.
//
// LocalToGlobal(GlobalToLocal(g)) == g holds for every g in [0, TotalUTF16()].
func (d *DocUTF16Index) GlobalToLocal(globalUTF16 int) (blockIdx, localUTF16 int) {
	n := d.Len()
	if n == 0 {
		return -1, 0
	}
	if globalUTF16 <= 0 {
		return 0, 0
	}
	if total := d.TotalUTF16(); globalUTF16 >= total {
		return n - 1, d.fen.Get(n - 1)
	}
	pos, prefix := d.fen.lastExtPrefixBelow(globalUTF16)
	idx := pos
	if idx > n-1 {
		idx = n - 1
	}
	start := prefix + idx
	local := globalUTF16 - start
	if local < 0 {
		local = 0
	}
	if max := d.fen.Get(idx); local > max {
		local = max
	}
	return idx, local
}

func (d *DocUTF16Index) checkIndex(blockIdx int, op string) {
	if n := d.Len(); blockIdx < 0 || blockIdx >= n {
		panic(fmt.Sprintf("geometry: %s block %d out of range [0,%d)", op, blockIdx, n))
	}
}
