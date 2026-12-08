package geometry

import "testing"

// TestAPISurfaceIsStable pins the exported surface this package owes the rest of
// the editor (invariant #4). Every assignment below is a compile-time check: a
// drifted parameter or return type fails the build instead of silently breaking
// internal/editorview, internal/typeset or the IME bridge.
func TestAPISurfaceIsStable(t *testing.T) {
	var (
		_ func([]float64) *FloatFenwick               = NewFloatFenwick
		_ func(*FloatFenwick, []float64)              = (*FloatFenwick).Reset
		_ func(*FloatFenwick) int                     = (*FloatFenwick).Len
		_ func(*FloatFenwick, int) float64            = (*FloatFenwick).Get
		_ func(*FloatFenwick, int, float64)           = (*FloatFenwick).Set
		_ func(*FloatFenwick, int, float64)           = (*FloatFenwick).Add
		_ func(*FloatFenwick, int) float64            = (*FloatFenwick).PrefixSum
		_ func(*FloatFenwick) float64                 = (*FloatFenwick).Total
		_ func(*FloatFenwick, float64) (int, float64) = (*FloatFenwick).FindByOffset
		_ func(*FloatFenwick, int, int, []float64)    = (*FloatFenwick).Splice

		_ func([]int) *IntFenwick            = NewIntFenwick
		_ func(*IntFenwick, []int)           = (*IntFenwick).Reset
		_ func(*IntFenwick) int              = (*IntFenwick).Len
		_ func(*IntFenwick, int) int         = (*IntFenwick).Get
		_ func(*IntFenwick, int, int)        = (*IntFenwick).Set
		_ func(*IntFenwick, int, int)        = (*IntFenwick).Add
		_ func(*IntFenwick, int) int         = (*IntFenwick).PrefixSum
		_ func(*IntFenwick) int              = (*IntFenwick).Total
		_ func(*IntFenwick, int) (int, int)  = (*IntFenwick).FindByOffset
		_ func(*IntFenwick, int, int, []int) = (*IntFenwick).Splice

		_ func([]int) *DocUTF16Index            = NewDocUTF16Index
		_ func(*DocUTF16Index, []int)           = (*DocUTF16Index).Reset
		_ func(*DocUTF16Index) int              = (*DocUTF16Index).Len
		_ func(*DocUTF16Index, int) int         = (*DocUTF16Index).BlockLen
		_ func(*DocUTF16Index, int, int)        = (*DocUTF16Index).SetBlockLen
		_ func(*DocUTF16Index, int, int, []int) = (*DocUTF16Index).Splice
		_ func(*DocUTF16Index) int              = (*DocUTF16Index).TotalUTF16
		_ func(*DocUTF16Index, int) (int, int)  = (*DocUTF16Index).BlockRange
		_ func(*DocUTF16Index, int, int) int    = (*DocUTF16Index).LocalToGlobal
		_ func(*DocUTF16Index, int) (int, int)  = (*DocUTF16Index).GlobalToLocal

		_ func(Viewport, Point) Point                       = Viewport.ContentToElement
		_ func(Viewport, Point) Point                       = Viewport.ElementToContent
		_ func(Viewport, Rect) Rect                         = Viewport.ContentRectToElement
		_ func(Viewport, Rect) Rect                         = Viewport.ElementRectToContent
		_ func(Viewport, Point) Point                       = Viewport.ContentToWindow
		_ func(Viewport, Point) Point                       = Viewport.WindowToContent
		_ func(Viewport, Rect) Rect                         = Viewport.ContentRectToWindow
		_ func(Viewport, Rect) Rect                         = Viewport.WindowRectToContent
		_ func(Viewport) float64                            = Viewport.InnerWidth
		_ func(Viewport) float64                            = Viewport.InnerHeight
		_ func(Viewport, float64) float64                   = Viewport.MaxScrollY
		_ func(Viewport, float64, float64) float64          = Viewport.ClampScrollY
		_ func(Viewport, Rect, float64, float64) float64    = Viewport.ScrollToReveal
		_ func(Viewport, float64, float64, float64) float64 = Viewport.AutoScrollDelta

		_ func(*FloatFenwick, float64, float64, float64) (int, int) = VisibleRange

		_ func(*GoalX, float64)         = (*GoalX).Set
		_ func(*GoalX)                  = (*GoalX).Clear
		_ func(*GoalX) bool             = (*GoalX).Valid
		_ func(*GoalX, float64) float64 = (*GoalX).Get
		_ func(*GoalX, float64) float64 = (*GoalX).Ensure
	)

	// Field names and types are part of the contract too.
	p := Point{X: 1, Y: 2}
	r := Rect{X: 1, Y: 2, W: 3, H: 4}
	v := Viewport{
		OriginX: 1, OriginY: 2, Width: 3, Height: 4,
		PaddingLeft: 5, PaddingTop: 6, PaddingRight: 7, PaddingBottom: 8,
		ScrollX: 9, ScrollY: 10,
	}
	if p.X != 1 || p.Y != 2 || r.W != 3 || r.H != 4 || v.ScrollY != 10 || v.PaddingBottom != 8 {
		t.Fatalf("struct literals drifted: %+v %+v %+v", p, r, v)
	}
}
