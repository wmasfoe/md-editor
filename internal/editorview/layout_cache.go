package editorview

import (
	"container/list"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/wmasfoe/md-editor/internal/typeset"
)

// LayoutKey uniquely identifies the shaping geometry of a rendered block.
// Dark is intentionally omitted so light/dark theme switching only repaints
// without re-shaping text.
type LayoutKey struct {
	Kind        typeset.BlockKind
	Level       uint8
	Alert       uint8
	QuoteDepth  uint8
	ListIndent  uint8
	ContentRev  uint64
	WidthPx     int32
	FontSizeQ   uint16
	LineHeightQ uint16
	HasComp     bool
}

// CachedLayout wraps an unexported *internal/text.Layout via closures.
type CachedLayout struct {
	Width, Height   float32
	DispRunes       int
	DispUTF16Len    int
	Paint           func(p *ui.Painter, spans []ui.Span, x, y float32, fallback style.Color)
	CaretAt         func(pos ui.TextCaretPosition) (x, y, h float32)
	PositionAt      func(x, y float32) ui.TextCaretPosition
	MoveCaret       func(pos ui.TextCaretPosition, dir int) ui.TextCaretPosition
	SelectionRanges func(anchor, caret ui.TextCaretPosition) []ui.RuneRange
	Selection       func(from, to int) []ui.Rect
	CaretLine       func(pos ui.TextCaretPosition) int
	LineCount       func() int
	LineBounds      func(lineIdx int) (y, h float32)
	LineEdges       func(lineIdx int) (startRune, endRune int)
}

// ShapeRichCached shapes spans using ui.ShapeRichTextWith and captures the
// unexported *internal/text.Layout inside closures.
func ShapeRichCached(spans []ui.Span, st style.Attr, shape ui.TextShape) *CachedLayout {
	l := ui.ShapeRichTextWith(spans, st, shape)
	utf16Len := 0
	for i := range spans {
		utf16Len += ui.UTF16Len(spans[i].Text)
	}
	return &CachedLayout{
		Width:        l.Width,
		Height:       l.Height,
		DispRunes:    len(l.Runes),
		DispUTF16Len: utf16Len,
		Paint: func(p *ui.Painter, curSpans []ui.Span, x, y float32, fallback style.Color) {
			p.TextSpans(l, curSpans, x, y, fallback)
		},
		CaretAt: func(pos ui.TextCaretPosition) (x, y, h float32) {
			return l.CaretAt(pos)
		},
		PositionAt: func(x, y float32) ui.TextCaretPosition {
			return l.PositionAt(x, y)
		},
		MoveCaret: func(pos ui.TextCaretPosition, dir int) ui.TextCaretPosition {
			return l.MoveCaret(pos, dir)
		},
		SelectionRanges: func(anchor, caret ui.TextCaretPosition) []ui.RuneRange {
			return l.SelectionRanges(anchor, caret)
		},
		Selection: func(from, to int) []ui.Rect {
			raw := l.Selection(from, to)
			out := make([]ui.Rect, len(raw))
			for i, r := range raw {
				out[i] = ui.Rect(r)
			}
			return out
		},
		CaretLine: func(pos ui.TextCaretPosition) int {
			return l.CaretLine(pos)
		},
		LineCount: func() int {
			return len(l.Lines)
		},
		LineBounds: func(lineIdx int) (y, h float32) {
			if lineIdx < 0 || lineIdx >= len(l.Lines) {
				return 0, 0
			}
			return l.Lines[lineIdx].Y, l.Lines[lineIdx].Height
		},
		LineEdges: func(lineIdx int) (startRune, endRune int) {
			if lineIdx < 0 || lineIdx >= len(l.Lines) {
				return 0, 0
			}
			return l.Lines[lineIdx].Start, l.Lines[lineIdx].End
		},
	}
}

type cacheEntry struct {
	key   LayoutKey
	value *CachedLayout
}

// LayoutCache is an LRU cache of CachedLayout entries with explicit shaping,
// hit, and eviction counters.
type LayoutCache struct {
	cap       int
	ll        *list.List
	items     map[LayoutKey]*list.Element
	Shapes    int
	Hits      int
	Evictions int
}

// NewLayoutCache creates an LRU LayoutCache with capacity entries (default 512 when <= 0).
func NewLayoutCache(capacity int) *LayoutCache {
	if capacity <= 0 {
		capacity = 512
	}
	return &LayoutCache{
		cap:   capacity,
		ll:    list.New(),
		items: make(map[LayoutKey]*list.Element, capacity),
	}
}

// Peek returns a cached layout without modifying LRU order or counters.
func (c *LayoutCache) Peek(key LayoutKey) (*CachedLayout, bool) {
	if elem, ok := c.items[key]; ok {
		return elem.Value.(*cacheEntry).value, true
	}
	return nil, false
}

// GetOrShape returns the cached layout for key, or invokes build() and inserts
// the result while evicting the least-recently-used entry if over capacity.
func (c *LayoutCache) GetOrShape(key LayoutKey, build func() *CachedLayout) *CachedLayout {
	if elem, ok := c.items[key]; ok {
		c.ll.MoveToFront(elem)
		c.Hits++
		return elem.Value.(*cacheEntry).value
	}
	c.Shapes++
	val := build()
	elem := c.ll.PushFront(&cacheEntry{key: key, value: val})
	c.items[key] = elem
	if c.ll.Len() > c.cap {
		tail := c.ll.Back()
		if tail != nil {
			c.ll.Remove(tail)
			delete(c.items, tail.Value.(*cacheEntry).key)
			c.Evictions++
		}
	}
	return val
}

// Clear empties the cache without resetting lifetime counters.
func (c *LayoutCache) Clear() {
	c.ll.Init()
	clear(c.items)
}

// Len returns the current number of cached layouts.
func (c *LayoutCache) Len() int { return c.ll.Len() }
