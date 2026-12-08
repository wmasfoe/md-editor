package geometry

import (
	"math"
	"testing"
)

func TestGoalXZeroValue(t *testing.T) {
	var g GoalX
	if g.Valid() {
		t.Fatalf("zero GoalX reports Valid()")
	}
	if got, want := g.Get(12.5), 12.5; got != want {
		t.Fatalf("Get(fallback)=%v, want %v", got, want)
	}
	if got := g.Get(0); got != 0 {
		t.Fatalf("Get(0)=%v, want 0", got)
	}
	if g.Valid() {
		t.Fatalf("Get must not make the memory valid")
	}
}

func TestGoalXSetClear(t *testing.T) {
	var g GoalX
	g.Set(42.75)
	if !g.Valid() {
		t.Fatalf("Valid()=false after Set")
	}
	if got := g.Get(-1); got != 42.75 {
		t.Fatalf("Get()=%v, want 42.75", got)
	}
	g.Set(7)
	if got := g.Get(-1); got != 7 {
		t.Fatalf("Get()=%v after overwrite, want 7", got)
	}
	g.Clear()
	if g.Valid() {
		t.Fatalf("Valid()=true after Clear")
	}
	if got := g.Get(-1); got != -1 {
		t.Fatalf("Get(fallback)=%v after Clear, want -1", got)
	}
	// Clearing twice is a no-op.
	g.Clear()
	if g.Valid() {
		t.Fatalf("Valid()=true after a second Clear")
	}
}

func TestGoalXEnsure(t *testing.T) {
	var g GoalX
	if got := g.Ensure(88.5); got != 88.5 {
		t.Fatalf("first Ensure=%v, want 88.5", got)
	}
	if !g.Valid() {
		t.Fatalf("Ensure must record the column")
	}
	// A short line must not pull the remembered column left.
	if got := g.Ensure(3); got != 88.5 {
		t.Fatalf("second Ensure=%v, want the remembered 88.5", got)
	}
	g.Clear()
	if got := g.Ensure(0); got != 0 {
		t.Fatalf("Ensure after Clear=%v, want 0", got)
	}
	if !g.Valid() {
		t.Fatalf("Ensure(0) must be a valid remembered column")
	}
}

func TestGoalXSanitizesNonFinite(t *testing.T) {
	var g GoalX
	g.Set(math.NaN())
	if !g.Valid() {
		t.Fatalf("Set(NaN) must still leave a valid memory")
	}
	if got := g.Get(-1); got != 0 {
		t.Fatalf("Set(NaN) stored %v, want 0", got)
	}
	g.Set(math.Inf(1))
	if got := g.Get(-1); got != 0 {
		t.Fatalf("Set(+Inf) stored %v, want 0", got)
	}
	g.Set(math.Inf(-1))
	if got := g.Get(-1); got != 0 {
		t.Fatalf("Set(-Inf) stored %v, want 0", got)
	}
}

// TestGoalXVerticalMotion drives a short-line/narrow-short-line/normal sequence
// the way the caret motion code does: remember on the first vertical move, then
// reuse the column until a horizontal move clears it.
func TestGoalXVerticalMotion(t *testing.T) {
	var g GoalX
	// Start at x=120 on a wide line, move down twice through narrow lines.
	target := g.Ensure(120)
	if target != 120 {
		t.Fatalf("first vertical move target=%v, want 120", target)
	}
	for i := 0; i < 5; i++ {
		if target = g.Ensure(8); target != 120 {
			t.Fatalf("vertical move %d target=%v, want the remembered 120", i, target)
		}
	}
	// A horizontal move restarts the memory from the new column.
	g.Clear()
	if target = g.Ensure(8); target != 8 {
		t.Fatalf("after Clear target=%v, want 8", target)
	}
	// Even a Set to the current column is remembered verbatim.
	g.Set(0)
	if target = g.Ensure(999); target != 0 {
		t.Fatalf("explicit Set(0) lost: target=%v", target)
	}
}
