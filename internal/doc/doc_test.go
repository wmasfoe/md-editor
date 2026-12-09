package doc

import (
	"bytes"
	"errors"
	"math/rand"
	"strings"
	"testing"
	"unicode/utf8"
)

type fakeClock struct {
	now int64
}

func (c *fakeClock) Now() int64      { return c.now }
func (c *fakeClock) Advance(d int64) { c.now += d }

func assertLineInvariants(t *testing.T, b *Buffer) {
	t.Helper()
	wantStarts := computeLineStarts(b.text)
	if len(b.lineStarts) != len(wantStarts) {
		t.Fatalf("lineStarts len = %d, want %d (text=%q)", len(b.lineStarts), len(wantStarts), b.text)
	}
	for i := range wantStarts {
		if b.lineStarts[i] != wantStarts[i] {
			t.Fatalf("lineStarts[%d] = %d, want %d", i, b.lineStarts[i], wantStarts[i])
		}
	}
	if len(b.lineEOLs) != len(b.lineStarts) {
		t.Fatalf("lineEOLs len = %d, want %d", len(b.lineEOLs), len(b.lineStarts))
	}
	for i := 0; i < len(b.lineEOLs)-1; i++ {
		if b.lineEOLs[i] == EOLNone {
			t.Fatalf("non-final line %d has EOLNone", i)
		}
	}
	if b.lineEOLs[len(b.lineEOLs)-1] != EOLNone {
		t.Fatalf("final line has %v, want EOLNone", b.lineEOLs[len(b.lineEOLs)-1])
	}
}

func TestBufferRoundTripAndLineMetadata(t *testing.T) {
	cases := []struct {
		name        string
		raw         []byte
		wantNorm    string
		wantLines   int
		wantDefault LineEnding
		wantEOLs    []LineEnding
	}{
		{
			name:        "empty",
			raw:         []byte{},
			wantNorm:    "",
			wantLines:   1,
			wantDefault: EOLLF,
			wantEOLs:    []LineEnding{EOLNone},
		},
		{
			name:        "only_newlines_mixed",
			raw:         []byte("\r\n\n\r"),
			wantNorm:    "\n\n\n",
			wantLines:   4,
			wantDefault: EOLCRLF,
			wantEOLs:    []LineEnding{EOLCRLF, EOLLF, EOLCR, EOLNone},
		},
		{
			name:        "no_trailing_newline_mixed",
			raw:         []byte("alpha\r\nbeta\ngamma\rdelta"),
			wantNorm:    "alpha\nbeta\ngamma\ndelta",
			wantLines:   4,
			wantDefault: EOLCRLF,
			wantEOLs:    []LineEnding{EOLCRLF, EOLLF, EOLCR, EOLNone},
		},
		{
			name:        "utf8_bom_cjk_emoji",
			raw:         []byte("\xEF\xBB\xBF# 你好😀\r\n世界🚀\n结尾\r"),
			wantNorm:    "\xEF\xBB\xBF# 你好😀\n世界🚀\n结尾\n",
			wantLines:   4,
			wantDefault: EOLCRLF,
			wantEOLs:    []LineEnding{EOLCRLF, EOLLF, EOLCR, EOLNone},
		},
		{
			name:        "single_line_no_eol",
			raw:         []byte("单行无换行👋"),
			wantNorm:    "单行无换行👋",
			wantLines:   1,
			wantDefault: EOLLF,
			wantEOLs:    []LineEnding{EOLNone},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			b := NewBufferFromDisk(tc.raw)
			assertLineInvariants(t, b)

			if b.Text() != tc.wantNorm {
				t.Fatalf("Text() = %q, want %q", b.Text(), tc.wantNorm)
			}
			if !bytes.Equal(b.Bytes(), []byte(tc.wantNorm)) {
				t.Fatalf("Bytes() mismatch")
			}
			if b.Len() != len(tc.wantNorm) {
				t.Fatalf("Len() = %d, want %d", b.Len(), len(tc.wantNorm))
			}
			if b.LineCount() != tc.wantLines {
				t.Fatalf("LineCount() = %d, want %d", b.LineCount(), tc.wantLines)
			}
			if b.DefaultEOL() != tc.wantDefault {
				t.Fatalf("DefaultEOL() = %v, want %v", b.DefaultEOL(), tc.wantDefault)
			}
			for i, want := range tc.wantEOLs {
				if got := b.LineEndingAt(i); got != want {
					t.Fatalf("LineEndingAt(%d) = %v, want %v", i, got, want)
				}
			}
			gotDisk := b.SerializeToDisk()
			if !bytes.Equal(gotDisk, tc.raw) {
				t.Fatalf("SerializeToDisk() = %q, want %q", gotDisk, tc.raw)
			}
		})
	}
}

func TestBufferLineRangeOffsetToLineColAndSlice(t *testing.T) {
	b := NewBufferFromDisk([]byte("ab\r\n你好\n😀"))
	assertLineInvariants(t, b)

	// Normalized: "ab\n你好\n😀"
	// Line 0: [0, 2) "ab"
	// Line 1: [3, 9) "你好"
	// Line 2: [10, 14) "😀"
	if s, e := b.LineRange(0); s != 0 || e != 2 {
		t.Fatalf("LineRange(0) = (%d,%d), want (0,2)", s, e)
	}
	if s, e := b.LineRange(1); s != 3 || e != 9 {
		t.Fatalf("LineRange(1) = (%d,%d), want (3,9)", s, e)
	}
	if s, e := b.LineRange(2); s != 10 || e != 14 {
		t.Fatalf("LineRange(2) = (%d,%d), want (10,14)", s, e)
	}
	if s, e := b.LineRange(99); s != 0 || e != 0 {
		t.Fatalf("LineRange(99) = (%d,%d), want (0,0)", s, e)
	}
	if got := b.LineEndingAt(99); got != EOLNone {
		t.Fatalf("LineEndingAt(99) = %v, want EOLNone", got)
	}

	// OffsetToLineCol (0-based line, 0-based UTF-8 byte col, clamped)
	colTests := []struct {
		off      int
		wantLine int
		wantCol  int
	}{
		{-5, 0, 0},
		{0, 0, 0},
		{2, 0, 2},
		{3, 1, 0},
		{6, 1, 3},
		{10, 2, 0},
		{14, 2, 4},
		{100, 2, 4},
	}
	for _, ct := range colTests {
		l, c := b.OffsetToLineCol(ct.off)
		if l != ct.wantLine || c != ct.wantCol {
			t.Fatalf("OffsetToLineCol(%d) = (%d,%d), want (%d,%d)", ct.off, l, c, ct.wantLine, ct.wantCol)
		}
	}

	if sub, err := b.Slice(3, 9); err != nil || sub != "你好" {
		t.Fatalf("Slice(3,9) = (%q, %v), want (\"你好\", nil)", sub, err)
	}
	if _, err := b.Slice(4, 9); !errors.Is(err, ErrInvalidUTF8Boundary) {
		t.Fatalf("Slice(4,9) err = %v, want ErrInvalidUTF8Boundary", err)
	}
	if _, err := b.Slice(5, 3); !errors.Is(err, ErrInvalidRange) {
		t.Fatalf("Slice(5,3) err = %v, want ErrInvalidRange", err)
	}
}

func TestBufferApplyValidationAndUnsortedMultiEditInverse(t *testing.T) {
	b := NewBufferFromDisk([]byte("hello\r\n世界\nend"))
	origDisk := slicesCloneBytes(b.SerializeToDisk())

	// Error cases must not mutate Buffer
	errCases := []struct {
		name  string
		edits []ByteEdit
		want  error
	}{
		{"negative_start", []ByteEdit{{Start: -1, End: 0, Text: "x"}}, ErrInvalidRange},
		{"start_gt_end", []ByteEdit{{Start: 3, End: 2, Text: "x"}}, ErrInvalidRange},
		{"end_gt_len", []ByteEdit{{Start: 0, End: 999, Text: "x"}}, ErrInvalidRange},
		{"split_utf8_start", []ByteEdit{{Start: 7, End: 9, Text: "x"}}, ErrInvalidUTF8Boundary},
		{"split_utf8_end", []ByteEdit{{Start: 6, End: 7, Text: "x"}}, ErrInvalidUTF8Boundary},
		{"overlapping_ranges", []ByteEdit{{Start: 0, End: 3, Text: "a"}, {Start: 2, End: 4, Text: "b"}}, ErrOverlappingEdits},
		{"colliding_inserts", []ByteEdit{{Start: 2, End: 2, Text: "a"}, {Start: 2, End: 2, Text: "b"}}, ErrOverlappingEdits},
	}
	for _, tc := range errCases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := b.Apply(tc.edits)
			if !errors.Is(err, tc.want) {
				t.Fatalf("Apply() err = %v, want %v", err, tc.want)
			}
			if !bytes.Equal(b.SerializeToDisk(), origDisk) {
				t.Fatalf("Buffer mutated on failed Apply")
			}
		})
	}

	// Unsorted non-overlapping multi-edit preserving untouched line EOLs
	// Normalized: "hello\n世界\nend" (line 0 CRLF, line 1 LF, line 2 None)
	// Edit A (later): replace "end" [13,16) -> "FINISH"
	// Edit B (earlier): replace "hello" [0,5) -> "hi\r\nthere" (normalized to "hi\nthere", new \n uses defaultEOL = CRLF)
	edits := []ByteEdit{
		{Start: 13, End: 16, Text: "FINISH"},
		{Start: 0, End: 5, Text: "hi\r\nthere"},
	}
	inv, err := b.Apply(edits)
	if err != nil {
		t.Fatalf("Apply(unsorted) err = %v", err)
	}
	assertLineInvariants(t, b)

	wantDisk := []byte("hi\r\nthere\r\n世界\nFINISH")
	if !bytes.Equal(b.SerializeToDisk(), wantDisk) {
		t.Fatalf("SerializeToDisk() = %q, want %q", b.SerializeToDisk(), wantDisk)
	}

	// Apply(inverse) restores Text() and per-line EOLs
	if _, err := b.Apply(inv); err != nil {
		t.Fatalf("Apply(inverse) err = %v", err)
	}
	assertLineInvariants(t, b)
	if !bytes.Equal(b.SerializeToDisk(), origDisk) {
		t.Fatalf("after inverse SerializeToDisk() = %q, want %q", b.SerializeToDisk(), origDisk)
	}
}

func TestSessionDirtyStateMachine(t *testing.T) {
	clk := &fakeClock{now: 1000}
	s := NewSession([]byte("init"), WithClock(clk.Now))

	if s.Dirty() {
		t.Fatalf("initial session should not be dirty")
	}

	// Edit -> Dirty
	if _, err := s.Apply([]ByteEdit{{Start: 4, End: 4, Text: "1"}}, Selection{Anchor: 5, Head: 5}, OriginInput); err != nil {
		t.Fatal(err)
	}
	if !s.Dirty() {
		t.Fatalf("expected Dirty()==true after edit")
	}

	// Undo back to initial save point -> Clean
	if _, ok := s.Undo(); !ok || s.Dirty() {
		t.Fatalf("expected Dirty()==false after Undo to save point")
	}

	// Redo -> Dirty, then MarkSaved -> Clean
	if _, ok := s.Redo(); !ok || !s.Dirty() {
		t.Fatalf("expected Dirty()==true after Redo")
	}
	s.MarkSaved()
	if s.Dirty() || s.SavedVersion() != s.Version() {
		t.Fatalf("expected clean after MarkSaved")
	}

	// Edit after save -> must not coalesce across save point -> Undo returns to save point
	clk.Advance(100) // still within 800ms window
	if _, err := s.Apply([]ByteEdit{{Start: 5, End: 5, Text: "2"}}, Selection{Anchor: 6, Head: 6}, OriginInput); err != nil {
		t.Fatal(err)
	}
	if !s.Dirty() {
		t.Fatalf("expected Dirty()==true after post-save edit")
	}
	if _, ok := s.Undo(); !ok {
		t.Fatalf("expected Undo to succeed")
	}
	if s.Dirty() || s.Text() != "init1" {
		t.Fatalf("expected clean at save point \"init1\", got Dirty=%v Text=%q", s.Dirty(), s.Text())
	}

	// Branching from save point: new edit -> Dirty -> Undo back to pre-branch save point -> Clean
	clk.Advance(1000)
	if _, err := s.Apply([]ByteEdit{{Start: 5, End: 5, Text: "3"}}, Selection{Anchor: 6, Head: 6}, OriginInput); err != nil {
		t.Fatal(err)
	}
	if !s.Dirty() || s.CanRedo() {
		t.Fatalf("branch edit should be Dirty and clear Redo")
	}
	if _, ok := s.Undo(); !ok || s.Dirty() || s.Text() != "init1" {
		t.Fatalf("Undo back to pre-branch save point should be clean")
	}

	// Save at v2, Undo to v1, Branch to v4 -> v2 discarded -> Dirty stays true unless MarkSaved
	s.Apply([]ByteEdit{{Start: 5, End: 5, Text: "X"}}, Selection{Anchor: 6, Head: 6}, OriginInput)
	s.MarkSaved() // saved at "init1X"
	s.Undo()      // back to "init1", Dirty == true
	if !s.Dirty() {
		t.Fatalf("undoing past save point must be dirty")
	}
	s.Apply([]ByteEdit{{Start: 5, End: 5, Text: "Y"}}, Selection{Anchor: 6, Head: 6}, OriginInput)
	if !s.Dirty() {
		t.Fatalf("branching away from saved version must remain dirty")
	}
	s.Undo()
	if !s.Dirty() {
		t.Fatalf("old save point was on discarded branch, must remain dirty")
	}
}

func TestSessionCoalescingAndOrigins(t *testing.T) {
	clk := &fakeClock{now: 1000}
	s := NewSession([]byte(""), WithClock(clk.Now), WithCoalesceWindowMs(800))

	// Within window, adjacent insertions coalesce
	s.Apply([]ByteEdit{{Start: 0, End: 0, Text: "a"}}, Selection{Anchor: 1, Head: 1}, OriginInput)
	clk.Advance(200)
	s.Apply([]ByteEdit{{Start: 1, End: 1, Text: "b"}}, Selection{Anchor: 2, Head: 2}, OriginInput)
	clk.Advance(200)
	s.Apply([]ByteEdit{{Start: 2, End: 2, Text: "c"}}, Selection{Anchor: 3, Head: 3}, OriginInput)
	if s.UndoLen() != 1 || s.Text() != "abc" {
		t.Fatalf("expected 1 coalesced step \"abc\", got UndoLen=%d Text=%q", s.UndoLen(), s.Text())
	}

	// Exceeding window splits
	clk.Advance(801)
	s.Apply([]ByteEdit{{Start: 3, End: 3, Text: "d"}}, Selection{Anchor: 4, Head: 4}, OriginInput)
	if s.UndoLen() != 2 {
		t.Fatalf("expected split after coalesce window, got UndoLen=%d", s.UndoLen())
	}

	// Newline splits
	clk.Advance(10)
	s.Apply([]ByteEdit{{Start: 4, End: 4, Text: "\n"}}, Selection{Anchor: 5, Head: 5}, OriginInput)
	clk.Advance(10)
	s.Apply([]ByteEdit{{Start: 5, End: 5, Text: "e"}}, Selection{Anchor: 6, Head: 6}, OriginInput)
	if s.UndoLen() != 4 {
		t.Fatalf("expected newline to split coalescing, got UndoLen=%d", s.UndoLen())
	}

	// OriginIMECommit & OriginCommand never coalesce
	clk.Advance(10)
	s.Apply([]ByteEdit{{Start: 6, End: 6, Text: "你"}}, Selection{Anchor: 9, Head: 9}, OriginIMECommit)
	clk.Advance(10)
	s.Apply([]ByteEdit{{Start: 9, End: 9, Text: "好"}}, Selection{Anchor: 12, Head: 12}, OriginIMECommit)
	clk.Advance(10)
	s.Apply([]ByteEdit{{Start: 12, End: 12, Text: "!"}}, Selection{Anchor: 13, Head: 13}, OriginCommand)
	clk.Advance(10)
	s.Apply([]ByteEdit{{Start: 13, End: 13, Text: "?"}}, Selection{Anchor: 14, Head: 14}, OriginCommand)
	if s.UndoLen() != 8 {
		t.Fatalf("IMECommit and Command must never coalesce, got UndoLen=%d", s.UndoLen())
	}

	// Backspace coalescing within window
	clk.Advance(1000)
	s.Apply([]ByteEdit{{Start: 13, End: 14, Text: ""}}, Selection{Anchor: 13, Head: 13}, OriginDelete)
	clk.Advance(100)
	s.Apply([]ByteEdit{{Start: 12, End: 13, Text: ""}}, Selection{Anchor: 12, Head: 12}, OriginDelete)
	if s.UndoLen() != 9 || s.Text() != "abcd\ne你好" {
		t.Fatalf("expected coalesced backspace, got UndoLen=%d Text=%q", s.UndoLen(), s.Text())
	}
	s.Undo()
	if s.Text() != "abcd\ne你好!?" {
		t.Fatalf("undo coalesced backspace got %q, want %q", s.Text(), "abcd\ne你好!?")
	}

	// No-op edit does not pollute history
	beforeLen := s.UndoLen()
	beforeVer := s.Version()
	if _, err := s.Apply([]ByteEdit{{Start: 0, End: 0, Text: ""}}, s.Selection(), OriginInput); err != nil {
		t.Fatal(err)
	}
	if s.UndoLen() != beforeLen || s.Version() != beforeVer {
		t.Fatalf("no-op edit mutated history or version")
	}
}

// TestSessionCoalesceReturnsDeltaEdits is the regression for the reported crash.
//
// Within the 800 ms coalescing window Session.Apply merges the new edit into the
// previous undo step, but it used to return that merged, cumulative edit as the
// Transaction. Callers advance the syntax document, visual projector, canvas
// geometry and source view by tx.Edits, so after two Backspaces they applied a
// two-byte range while only one byte had changed: the projections drifted ahead
// of Session.Text(), and the next slice of it panicked with "slice bounds out of
// range". Every returned transaction must describe exactly the bytes this call
// applied, while the undo stack keeps the merged step so one Undo still reverts
// the whole run.
func TestSessionCoalesceReturnsDeltaEdits(t *testing.T) {
	type step struct {
		edit ByteEdit
		sel  int
	}
	cases := []struct {
		name   string
		init   string
		origin EditOrigin
		steps  []step
	}{
		{
			name: "input_run", origin: OriginInput,
			steps: []step{{ByteEdit{0, 0, "a"}, 1}, {ByteEdit{1, 1, "b"}, 2}, {ByteEdit{2, 2, "c"}, 3}},
		},
		{
			name: "cjk_input_run", origin: OriginInput,
			steps: []step{{ByteEdit{0, 0, "中"}, 3}, {ByteEdit{3, 3, "文"}, 6}, {ByteEdit{6, 6, "字"}, 9}},
		},
		{
			name: "source_mode_input_run", init: "x", origin: OriginSourceMode,
			steps: []step{{ByteEdit{1, 1, "1"}, 2}, {ByteEdit{2, 2, "2"}, 3}, {ByteEdit{3, 3, "3"}, 4}},
		},
		{
			name: "backspace_mid_word", init: "abcdef", origin: OriginDelete,
			steps: []step{{ByteEdit{2, 3, ""}, 2}, {ByteEdit{1, 2, ""}, 1}, {ByteEdit{0, 1, ""}, 0}},
		},
		{
			name: "backspace_at_end", init: "abcdef", origin: OriginDelete,
			steps: []step{{ByteEdit{5, 6, ""}, 5}, {ByteEdit{4, 5, ""}, 4}, {ByteEdit{3, 4, ""}, 3}},
		},
		{
			name: "forward_delete_run", init: "abcdef", origin: OriginDelete,
			steps: []step{{ByteEdit{1, 2, ""}, 1}, {ByteEdit{1, 2, ""}, 1}, {ByteEdit{1, 2, ""}, 1}},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			clk := &fakeClock{now: 1000}
			s := NewSession([]byte(tc.init), WithClock(clk.Now), WithCoalesceWindowMs(800))
			s.SetSelection(Selection{Anchor: s.Len(), Head: s.Len()})

			mirror := s.Text()
			for i, st := range tc.steps {
				before := mirror
				e := st.edit
				s.SetSelection(Selection{Anchor: st.sel, Head: st.sel})
				tx, err := s.Apply([]ByteEdit{e}, Selection{Anchor: st.sel, Head: st.sel}, tc.origin)
				if err != nil {
					t.Fatalf("step %d: Apply(%+v): %v", i, e, err)
				}
				mirror = before[:e.Start] + e.Text + before[e.End:]

				if len(tx.Edits) != 1 || tx.Edits[0] != e {
					t.Fatalf("step %d: returned Edits = %+v, want exactly this step's %+v (a merged cumulative range means the projections drift)",
						i, tx.Edits, e)
				}
				if len(tx.Inverse) != 1 {
					t.Fatalf("step %d: returned %d inverse edits, want 1", i, len(tx.Inverse))
				}
				if got := s.Text(); got != mirror {
					t.Fatalf("step %d: replaying the returned Edits gives %q, session holds %q", i, mirror, got)
				}

				// The inverse must also be this step's own delta: replaying it on the
				// post-edit text has to give back the pre-edit text.
				inv := tx.Inverse[0]
				if inv.Start < 0 || inv.End < inv.Start || inv.End > len(mirror) {
					t.Fatalf("step %d: inverse %+v out of range of a %d byte text", i, inv, len(mirror))
				}
				if replayed := mirror[:inv.Start] + inv.Text + mirror[inv.End:]; replayed != before {
					t.Fatalf("step %d: replaying the inverse gives %q, want the pre-edit %q", i, replayed, before)
				}
				if tx.AfterSel != s.Selection() {
					t.Fatalf("step %d: tx.AfterSel = %+v, session selection = %+v", i, tx.AfterSel, s.Selection())
				}
				clk.Advance(10)
			}

			if s.UndoLen() != 1 {
				t.Fatalf("coalesced run of %d steps left %d undo steps, want 1", len(tc.steps), s.UndoLen())
			}
			final := s.Text()
			if _, ok := s.Undo(); !ok {
				t.Fatal("Undo of the coalesced step failed")
			}
			if got := s.Text(); got != tc.init {
				t.Fatalf("one Undo restored %q, want the original %q", got, tc.init)
			}
			if _, ok := s.Redo(); !ok {
				t.Fatal("Redo of the coalesced step failed")
			}
			if got := s.Text(); got != final {
				t.Fatalf("Redo restored %q, want %q", got, final)
			}
		})
	}
}

func TestSessionIMEAndModeSwitch(t *testing.T) {
	s := NewSession([]byte("> "))
	s.SetSelection(Selection{Anchor: 2, Head: 2, Bias: BiasInside})

	// Consecutive SetMarkedText calls must not mutate Buffer, Version, History, or Dirty
	if err := s.SetMarkedText(2, 2, "n", 1, 1); err != nil {
		t.Fatal(err)
	}
	if err := s.SetMarkedText(2, 2, "ni", 2, 2); err != nil {
		t.Fatal(err)
	}
	if err := s.SetMarkedText(2, 2, "nihao", 5, 5); err != nil {
		t.Fatal(err)
	}
	if s.Text() != "> " || s.Version() != 0 || s.Dirty() || s.UndoLen() != 0 || !s.Composition().Active {
		t.Fatalf("SetMarkedText leaked into Buffer/History/Dirty")
	}

	// CommitComposition commits as OriginIMECommit and clears composition
	tx, ok, err := s.CommitComposition("你好")
	if err != nil || !ok {
		t.Fatalf("CommitComposition failed: ok=%v err=%v", ok, err)
	}
	if tx.Origin != OriginIMECommit || s.Text() != "> 你好" || s.Composition().Active {
		t.Fatalf("unexpected post-commit state: origin=%v text=%q comp=%+v", tx.Origin, s.Text(), s.Composition())
	}

	// UnmarkText when inactive returns false, nil
	if _, ok, err := s.UnmarkText(); err != nil || ok {
		t.Fatalf("inactive UnmarkText should return false, nil; got ok=%v err=%v", ok, err)
	}

	// CancelComposition discards without dirtying
	s.MarkSaved()
	if err := s.SetMarkedText(8, 8, "shijie", 6, 6); err != nil {
		t.Fatal(err)
	}
	s.CancelComposition()
	if s.Composition().Active || s.Dirty() || s.Text() != "> 你好" {
		t.Fatalf("CancelComposition left state dirty or modified")
	}

	// ResetForModeSwitch flushes active composition, resets Bias, increments ModeGen
	if err := s.SetMarkedText(8, 8, "世界", 6, 6); err != nil {
		t.Fatal(err)
	}
	flushed, gen, err := s.ResetForModeSwitch()
	if err != nil || flushed == nil || flushed.Origin != OriginIMECommit {
		t.Fatalf("ResetForModeSwitch expected flushed IME tx, got tx=%v err=%v", flushed, err)
	}
	if gen != 1 || s.ModeGen() != 1 || s.Selection().Bias != BiasDefault || s.Text() != "> 你好世界" || s.Composition().Active {
		t.Fatalf("unexpected post-mode-switch state: gen=%d sel=%+v text=%q comp=%+v", gen, s.Selection(), s.Text(), s.Composition())
	}

	// Undo when composition is active cancels composition first without corrupting Buffer
	if err := s.SetMarkedText(8, 8, "temp", 4, 4); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.Undo(); !ok || s.Composition().Active || s.Text() != "> 你好" {
		t.Fatalf("Undo with active composition failed: ok=%v text=%q comp=%+v", ok, s.Text(), s.Composition())
	}
}

func TestOriginRemoteRebaseAndConflictHandling(t *testing.T) {
	// Mixed EOL doc: "aaa\r\nbbb\nccc\rddd"
	s := NewSession([]byte("aaa\r\nbbb\nccc\rddd"))
	// Normalized: "aaa\nbbb\nccc\nddd"
	// Offsets: aaa(0..3)\n(3) bbb(4..7)\n(7) ccc(8..11)\n(11) ddd(12..15)

	// tx0 (earlier): insert "11" at offset 2 ("aa11a")
	s.Apply([]ByteEdit{{Start: 2, End: 2, Text: "11"}}, Selection{Anchor: 4, Head: 4}, OriginCommand)
	// tx1 (middle, will conflict with remote): insert "XX" at offset 10 ("bXXbb" -> actually "bbb" shifted +2 => 6..9, so offset 11 is "ccc")
	// Current text: "aa11a\nbbb\nccc\nddd" -> ccc is at [10,13)
	s.Apply([]ByteEdit{{Start: 10, End: 13, Text: "CCC"}}, Selection{Anchor: 13, Head: 13}, OriginCommand)
	// tx2 (tail): replace "ddd" [14,17) with "DDD"
	s.Apply([]ByteEdit{{Start: 14, End: 17, Text: "DDD"}}, Selection{Anchor: 17, Head: 17}, OriginCommand)
	// Current text: "aa11a\nbbb\nCCC\nDDD"
	// Selection inside/after + active composition at "DDD" [14, 17)
	s.SetSelection(Selection{Anchor: 14, Head: 17})
	if err := s.SetMarkedText(14, 17, "pre", 3, 3); err != nil {
		t.Fatal(err)
	}

	// Remote edit:
	// 1) inserts "HDR\n" at offset 0 (before tx0, tx1, tx2, sel, comp)
	// 2) overwrites "CCC" [10, 13) with "REMOTE" (directly conflicts with tx1!)
	remote := []ByteEdit{
		{Start: 0, End: 0, Text: "HDR\n"},
		{Start: 10, End: 13, Text: "REMOTE"},
	}
	if _, err := s.Apply(remote, Selection{}, OriginRemote); err != nil {
		t.Fatalf("OriginRemote Apply err = %v", err)
	}

	// "HDR\naa11a\nbbb\nREMOTE\nDDD"
	wantText := "HDR\naa11a\nbbb\nREMOTE\nDDD"
	if s.Text() != wantText {
		t.Fatalf("after OriginRemote Text() = %q, want %q", s.Text(), wantText)
	}

	// Selection and composition rebased cleanly to "DDD" (shifted by +4 +3 = +7 -> [21, 24))
	if s.Selection().Anchor != 21 || s.Selection().Head != 24 {
		t.Fatalf("rebased selection = %+v, want [21,24)", s.Selection())
	}
	if !s.Composition().Active || s.Composition().ReplaceFrom != 21 || s.Composition().ReplaceTo != 24 {
		t.Fatalf("rebased composition = %+v, want [21,24)", s.Composition())
	}

	// Only conflicting tx1 should have been dropped; tx0 and tx2 remain undoable!
	if s.UndoLen() != 2 {
		t.Fatalf("expected 2 non-conflicting undo transactions kept, got %d", s.UndoLen())
	}

	// Undo tx2 ("DDD" -> "ddd") and tx0 ("aa11a" -> "aaa") while preserving HDR, REMOTE, and original mixed EOLs!
	if _, ok := s.Undo(); !ok {
		t.Fatal("undo tx2 failed")
	}
	if _, ok := s.Undo(); !ok {
		t.Fatal("undo tx0 failed")
	}
	if s.Text() != "HDR\naaa\nbbb\nREMOTE\nddd" {
		t.Fatalf("after undoing non-conflicting txs got %q", s.Text())
	}
	// Line 0 ("HDR") got defaultEOL (CRLF), Line 1 ("aaa") CRLF, Line 2 ("bbb") LF, Line 3 ("REMOTE") CR, Line 4 ("ddd") None!
	wantDisk := []byte("HDR\r\naaa\r\nbbb\nREMOTE\rddd")
	if !bytes.Equal(s.SerializeToDisk(), wantDisk) {
		t.Fatalf("after remote+undo SerializeToDisk() = %q, want %q", s.SerializeToDisk(), wantDisk)
	}
}

func TestRebaseHelpersDirect(t *testing.T) {
	edits := []ByteEdit{{Start: 5, End: 5, Text: "XX"}, {Start: 8, End: 10, Text: "Y"}}
	if got := RebaseOffset(5, edits, false); got != 5 {
		t.Fatalf("RebaseOffset(5, false) = %d, want 5", got)
	}
	if got := RebaseOffset(5, edits, true); got != 7 {
		t.Fatalf("RebaseOffset(5, true) = %d, want 7", got)
	}
	if got := RebaseOffset(9, edits, false); got != 10 {
		t.Fatalf("RebaseOffset(9, false) = %d, want 10 (8+2)", got)
	}
	if got := RebaseOffset(9, edits, true); got != 11 {
		t.Fatalf("RebaseOffset(9, true) = %d, want 11 (8+2+1)", got)
	}
	if got := RebaseOffset(12, edits, false); got != 13 {
		t.Fatalf("RebaseOffset(12, false) = %d, want 13 (12+2-1)", got)
	}

	// RebaseTransaction conflict returns ok=false
	tx := Transaction{
		Edits:   []ByteEdit{{Start: 2, End: 2, Text: "hello"}},
		Inverse: []ByteEdit{{Start: 2, End: 7, Text: ""}},
	}
	if _, ok := RebaseTransaction(tx, []ByteEdit{{Start: 4, End: 4, Text: "Z"}}); ok {
		t.Fatalf("expected RebaseTransaction conflict when remote inserts inside tx.Inverse")
	}
	if rebased, ok := RebaseTransaction(tx, []ByteEdit{{Start: 0, End: 0, Text: "AB"}}); !ok || rebased.Inverse[0].Start != 4 || rebased.Inverse[0].End != 9 {
		t.Fatalf("expected clean rebase, got ok=%v inv=%+v", ok, rebased.Inverse)
	}
}

func TestApplyDraftRestoreSingleUndoAndEOLPreservation(t *testing.T) {
	orig := []byte("line1\r\nline2\nline3\r")
	draft := []byte("draft1\ndraft2\r\ndraft3")
	s := NewSession(orig)
	s.MarkSaved()

	tx, err := s.ApplyDraftRestore(draft, Selection{Anchor: 3, Head: 3})
	if err != nil {
		t.Fatalf("ApplyDraftRestore err = %v", err)
	}
	if tx.Origin != OriginCommand {
		t.Fatalf("expected OriginCommand, got %v", tx.Origin)
	}
	if !bytes.Equal(s.SerializeToDisk(), draft) || !s.Dirty() || s.UndoLen() != 1 {
		t.Fatalf("unexpected post-draft state: disk=%q dirty=%v undoLen=%d", s.SerializeToDisk(), s.Dirty(), s.UndoLen())
	}

	// Single Undo restores original mixed EOLs byte-for-byte and returns to clean state
	if _, ok := s.Undo(); !ok {
		t.Fatal("Undo draft restore failed")
	}
	if !bytes.Equal(s.SerializeToDisk(), orig) || s.Dirty() {
		t.Fatalf("after Undo draft restore: disk=%q dirty=%v", s.SerializeToDisk(), s.Dirty())
	}

	// Redo restores draft byte-for-byte
	if _, ok := s.Redo(); !ok {
		t.Fatal("Redo draft restore failed")
	}
	if !bytes.Equal(s.SerializeToDisk(), draft) {
		t.Fatalf("after Redo draft restore: disk=%q, want %q", s.SerializeToDisk(), draft)
	}
}

func TestReconcileSourceTextUTF8Safety(t *testing.T) {
	cases := []struct {
		name string
		init string
		next string
	}{
		{"emoji_shared_prefix", "😀", "😁"},    // F0 9F 98 80 vs F0 9F 98 81
		{"emoji_shared_suffix", "😀", "🚀"},    // F0 9F 98 80 vs F0 9F 9A 80
		{"cjk_shared_bytes", "你好世界", "你号世界"}, // '好' E5 A5 BD vs '号' E5 8F B7
		{"crlf_and_emoji_mid", "前😀后", "前\r\n🚀后"},
		{"append_cjk", "测试", "测试追加"},
		{"delete_middle_cjk", "甲乙丙丁", "甲丁"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := NewSession([]byte(tc.init))
			tx, changed, err := s.ReconcileSourceText(tc.next, Selection{Anchor: len(NormalizeLineEndings(tc.next))}, OriginSourceMode)
			if err != nil {
				t.Fatalf("ReconcileSourceText err = %v", err)
			}
			if !changed {
				t.Fatalf("expected changed=true")
			}
			if !utf8.ValidString(s.Text()) || s.Text() != NormalizeLineEndings(tc.next) {
				t.Fatalf("Text() = %q, want %q", s.Text(), NormalizeLineEndings(tc.next))
			}
			for _, e := range tx.Edits {
				if !utf8.ValidString(e.Text) {
					t.Fatalf("edit split UTF-8 rune: %x", e.Text)
				}
			}
			for _, inv := range tx.Inverse {
				if !utf8.ValidString(inv.Text) {
					t.Fatalf("inverse split UTF-8 rune: %x", inv.Text)
				}
			}
			if _, ok := s.Undo(); !ok || s.Text() != tc.init {
				t.Fatalf("Undo failed to restore %q, got %q", tc.init, s.Text())
			}
		})
	}

	// Identical text (even after CRLF normalization) returns changed=false, nil
	s := NewSession([]byte("a\r\nb"))
	if _, changed, err := s.ReconcileSourceText("a\nb", Selection{}, OriginSourceMode); err != nil || changed {
		t.Fatalf("expected (false, nil) for normalized identical text, got (%v, %v)", changed, err)
	}
}

func TestCleanupEmptyMarkers(t *testing.T) {
	positives := []struct {
		src       string
		caret     int
		wantText  string
		wantCaret int
	}{
		{"****", 2, "", 0},
		{"~~~~", 2, "", 0},
		{"====", 2, "", 0},
		{"``", 1, "", 0},
		{"hello **** world", 8, "hello  world", 6},
		{"中文~~~~测试", 8, "中文测试", 6},
		{"**x** ====", 8, "**x** ", 6},
		{"**x** ****", 8, "**x** ", 6},
		{"`a` ``", 5, "`a` ", 4},
	}
	for _, tc := range positives {
		edit, newCaret, ok := CleanupEmptyMarkers(tc.src, tc.caret)
		if !ok {
			t.Fatalf("CleanupEmptyMarkers(%q, %d) expected ok=true", tc.src, tc.caret)
		}
		got := tc.src[:edit.Start] + edit.Text + tc.src[edit.End:]
		if got != tc.wantText || newCaret != tc.wantCaret {
			t.Fatalf("CleanupEmptyMarkers(%q, %d) -> (%q, %d), want (%q, %d)", tc.src, tc.caret, got, newCaret, tc.wantText, tc.wantCaret)
		}
	}

	negatives := []struct {
		src   string
		caret int
	}{
		{"**bold**", 1},
		{"**bold**", 2},
		{"```", 1},
		{"```", 2},
		{"```go\ncode\n```", 1},
		{"***", 1},
		{"***", 2},
		{"---", 1},
		{"*****", 2},
		{`\****`, 3},
		{"**a****b**", 5},
		{"`a``b`", 3},
		{"", 0},
	}
	for _, tc := range negatives {
		if _, _, ok := CleanupEmptyMarkers(tc.src, tc.caret); ok {
			t.Fatalf("CleanupEmptyMarkers(%q, %d) expected ok=false, but matched", tc.src, tc.caret)
		}
	}
}

func TestSearchGuardedFindAndReplace(t *testing.T) {
	s := NewSession([]byte("Foo foo foobar\n今天天气真好 hello世界"))

	// Empty pattern
	if m, err := s.FindAll(SearchQuery{Pattern: ""}); err != nil || len(m) != 0 {
		t.Fatalf("empty pattern should return nil, nil; got (%v, %v)", m, err)
	}

	// Invalid regex
	if _, err := s.FindAll(SearchQuery{Pattern: "[unclosed", Regex: true}); !errors.Is(err, ErrInvalidRegex) {
		t.Fatalf("expected ErrInvalidRegex, got %v", err)
	}

	// WholeWord ASCII + CJK
	qASCII := SearchQuery{Pattern: "foo", CaseSensitive: false, WholeWord: true}
	mASCII, err := s.FindAll(qASCII)
	if err != nil || len(mASCII) != 2 {
		t.Fatalf("WholeWord ASCII matches = %d, err = %v; want 2", len(mASCII), err)
	}

	qCJK := SearchQuery{Pattern: "天气", WholeWord: true}
	mCJK, err := s.FindAll(qCJK)
	if err != nil || len(mCJK) != 1 || mCJK[0].Expected != "天气" {
		t.Fatalf("WholeWord CJK matches = %+v, err = %v", mCJK, err)
	}

	qHello := SearchQuery{Pattern: "hello", WholeWord: true}
	mHello, err := s.FindAll(qHello)
	if err != nil || len(mHello) != 1 || mHello[0].Expected != "hello" {
		t.Fatalf("WholeWord hello+CJK matches = %+v, err = %v", mHello, err)
	}

	// Stale match checks (query mismatch, bounds, content changed)
	wrongQ := SearchQuery{Pattern: "foo", CaseSensitive: true, WholeWord: true}
	if _, err := s.ReplaceMatch(mASCII[0], "bar", wrongQ); !errors.Is(err, ErrStaleMatch) {
		t.Fatalf("expected ErrStaleMatch on wrong query hash, got %v", err)
	}
	badBounds := mASCII[0]
	badBounds.End = 999
	if _, err := s.ReplaceMatch(badBounds, "bar", qASCII); !errors.Is(err, ErrStaleMatch) {
		t.Fatalf("expected ErrStaleMatch on out-of-range bounds, got %v", err)
	}

	// Edit first match so second match shifts/changes -> ErrStaleMatch with zero side effects
	if _, err := s.ReplaceMatch(mASCII[0], "BAZ", qASCII); err != nil {
		t.Fatalf("ReplaceMatch valid failed: %v", err)
	}
	beforeText := s.Text()
	beforeVer := s.Version()
	// mASCII[1] is now shifted or stale ("foo" at old offset 4..7 still holds "foo" because "Foo"->"BAZ" same len, so mutate offset 4..7)
	s.Apply([]ByteEdit{{Start: 4, End: 7, Text: "qux"}}, Selection{}, OriginInput)
	beforeText = s.Text()
	beforeVer = s.Version()
	if _, err := s.ReplaceMatch(mASCII[1], "Z", qASCII); !errors.Is(err, ErrStaleMatch) {
		t.Fatalf("expected ErrStaleMatch when text mutated, got %v", err)
	}
	if s.Text() != beforeText || s.Version() != beforeVer {
		t.Fatalf("stale ReplaceMatch had side effects")
	}

	// ReplaceAll in single undoable OriginCommand step
	s2 := NewSession([]byte("cat dog cat bird cat"))
	tx, count, err := s2.ReplaceAll(SearchQuery{Pattern: "cat", CaseSensitive: true, WholeWord: true}, "fox")
	if err != nil || count != 3 || tx.Origin != OriginCommand {
		t.Fatalf("ReplaceAll got count=%d tx=%+v err=%v", count, tx, err)
	}
	if s2.Text() != "fox dog fox bird fox" || s2.UndoLen() != 1 {
		t.Fatalf("ReplaceAll text=%q undoLen=%d", s2.Text(), s2.UndoLen())
	}
	s2.Undo()
	if s2.Text() != "cat dog cat bird cat" {
		t.Fatalf("Undo ReplaceAll got %q", s2.Text())
	}
}

func TestSession300StepPropertyUndoRedoRoundTrip(t *testing.T) {
	rng := rand.New(rand.NewSource(42))
	clk := &fakeClock{now: 10_000}
	initialDisk := []byte("\xEF\xBB\xBF# 标题😀\r\n第一行 **加粗** 🚀\nsecond line\rthird")
	s := NewSession(initialDisk, WithClock(clk.Now), WithCoalesceWindowMs(800), WithMaxHistory(1000))
	s.MarkSaved()

	snippets := []string{
		"a", "bc", " ", "\n", "中文", "😀", "🚀", "世界\n下一行", "**", "~~", "end",
	}

	runeBoundaries := func(str string) []int {
		offs := make([]int, 0, len(str)+1)
		for i := range str {
			offs = append(offs, i)
		}
		offs = append(offs, len(str))
		return offs
	}

	const steps = 300
	for step := 0; step < steps; step++ {
		clk.Advance(int64(rng.Intn(1200))) // mix inside/outside coalesce window
		action := rng.Intn(10)
		bounds := runeBoundaries(s.Text())

		switch {
		case action < 4: // input/insert
			pos := bounds[rng.Intn(len(bounds))]
			txt := snippets[rng.Intn(len(snippets))]
			origin := OriginInput
			if rng.Intn(3) == 0 {
				origin = OriginSourceMode
			}
			_, err := s.Apply([]ByteEdit{{Start: pos, End: pos, Text: txt}}, Selection{Anchor: pos + len(NormalizeLineEndings(txt)), Head: pos + len(NormalizeLineEndings(txt))}, origin)
			if err != nil {
				t.Fatalf("step %d insert err: %v", step, err)
			}
		case action < 6: // delete/replace
			i := rng.Intn(len(bounds))
			j := rng.Intn(len(bounds))
			if i > j {
				i, j = j, i
			}
			txt := ""
			origin := OriginDelete
			if rng.Intn(2) == 0 {
				txt = snippets[rng.Intn(len(snippets))]
				origin = OriginCommand
			}
			_, err := s.Apply([]ByteEdit{{Start: bounds[i], End: bounds[j], Text: txt}}, Selection{Anchor: bounds[i], Head: bounds[i]}, origin)
			if err != nil {
				t.Fatalf("step %d replace err: %v", step, err)
			}
		case action == 6: // IME SetMarkedText + Commit/Unmark/Cancel
			pos := bounds[rng.Intn(len(bounds))]
			if err := s.SetMarkedText(pos, pos, "pinyin", 6, 6); err != nil {
				t.Fatalf("step %d SetMarkedText err: %v", step, err)
			}
			switch rng.Intn(3) {
			case 0:
				if _, _, err := s.CommitComposition("拼音"); err != nil {
					t.Fatalf("step %d CommitComposition err: %v", step, err)
				}
			case 1:
				if _, _, err := s.UnmarkText(); err != nil {
					t.Fatalf("step %d UnmarkText err: %v", step, err)
				}
			case 2:
				s.CancelComposition()
			}
		case action == 7: // Draft restore or ReconcileSourceText
			if rng.Intn(2) == 0 {
				if _, err := s.ApplyDraftRestore([]byte("草稿\r\n内容😀\n"), Selection{}); err != nil {
					t.Fatalf("step %d ApplyDraftRestore err: %v", step, err)
				}
			} else {
				newTxt := s.Text() + "追加👋"
				if _, _, err := s.ReconcileSourceText(newTxt, Selection{Anchor: len(newTxt), Head: len(newTxt)}, OriginSourceMode); err != nil {
					t.Fatalf("step %d ReconcileSourceText err: %v", step, err)
				}
			}
		case action == 8: // Undo
			s.Undo()
		case action == 9: // Redo
			s.Redo()
		}

		assertLineInvariants(t, s.buf)
		if !utf8.ValidString(s.Text()) {
			t.Fatalf("step %d produced invalid UTF-8", step)
		}
		sel := s.Selection()
		if !IsRuneBoundary(s.Text(), sel.Anchor) || !IsRuneBoundary(s.Text(), sel.Head) {
			t.Fatalf("step %d selection not on rune boundary: %+v", step, sel)
		}
	}

	finalDisk := slicesCloneBytes(s.SerializeToDisk())
	finalText := s.Text()

	// Undo all the way back to initial saved state
	for s.CanUndo() {
		if _, ok := s.Undo(); !ok {
			t.Fatalf("Undo returned false while CanUndo()==true")
		}
		assertLineInvariants(t, s.buf)
	}
	if !bytes.Equal(s.SerializeToDisk(), initialDisk) {
		t.Fatalf("full Undo disk = %q, want %q", s.SerializeToDisk(), initialDisk)
	}
	if s.Dirty() {
		t.Fatalf("expected Dirty()==false after full Undo to initial save point")
	}

	// Redo all the way back to final state
	for s.CanRedo() {
		if _, ok := s.Redo(); !ok {
			t.Fatalf("Redo returned false while CanRedo()==true")
		}
		assertLineInvariants(t, s.buf)
	}
	if s.Text() != finalText || !bytes.Equal(s.SerializeToDisk(), finalDisk) {
		t.Fatalf("full Redo mismatch:\ngot:  %q\nwant: %q", s.SerializeToDisk(), finalDisk)
	}
	if !strings.HasPrefix(s.Text(), "\xEF\xBB\xBF") && bytes.Equal(finalDisk, initialDisk) {
		t.Fatalf("unexpected BOM loss")
	}
}

func slicesCloneBytes(b []byte) []byte {
	out := make([]byte, len(b))
	copy(out, b)
	return out
}
