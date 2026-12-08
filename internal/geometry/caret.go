package geometry

import "math"

// GoalX is the horizontal caret memory used by vertical caret motion
// (ArrowUp / ArrowDown, PageUp / PageDown, Home / End on adjacent lines).
//
// On the first vertical move the caret column is recorded with Ensure; every
// following move targets the remembered column instead of the possibly shorter
// current line, so passing through a short line does not permanently pull the
// caret left. Any horizontal motion or a new selection must call Clear.
//
// The zero value is a valid, empty memory: Valid reports false, Get returns the
// fallback column and Ensure records on first use.
type GoalX struct {
	x     float64
	valid bool
}

// Set records x as the remembered column. Non-finite values (NaN, +/-Inf) have
// no column semantics and are sanitized to 0, matching the rest of this package.
func (g *GoalX) Set(x float64) {
	if math.IsNaN(x) || math.IsInf(x, 0) {
		x = 0
	}
	g.x = x
	g.valid = true
}

// Clear forgets the remembered column.
func (g *GoalX) Clear() {
	g.x = 0
	g.valid = false
}

// Valid reports whether a column is currently remembered.
func (g *GoalX) Valid() bool { return g.valid }

// Get returns the remembered column, or fallback when nothing is remembered.
func (g *GoalX) Get(fallback float64) float64 {
	if g.valid {
		return g.x
	}
	return fallback
}

// Ensure records currentX when nothing is remembered yet and returns the column
// to move to: currentX on the first call, the remembered column afterwards.
func (g *GoalX) Ensure(currentX float64) float64 {
	if !g.valid {
		g.Set(currentX)
	}
	return g.x
}
