package gate0

import (
	"container/list"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// BlockKind identifies the structural kind of a rendered block in LayoutKey.
type BlockKind uint8

const (
	BlockParagraph BlockKind = iota
	BlockHeading
	BlockCode
	BlockQuote
	BlockList
	BlockHTML
	BlockMath
	BlockFrontmatter
	BlockThematicBreak
	BlockEmptyLine
)

// LayoutKey uniquely identifies shaping geometry for a block.
// Dark is intentionally excluded so light/dark theme switches only repaint without re-shaping.
type LayoutKey struct {
	Kind       BlockKind
	Level      uint8
	Alert      uint8
	QuoteDepth uint8
	ListIndent uint8
	ContentRev uint64
	WidthPx    int32
	FontSizeQ  uint16
	HasComp    bool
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
}

// ShapeRichCached shapes spans using ui.ShapeRichTextWith and captures the unexported layout inside closures.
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
	}
}

type cacheEntry struct {
	key   LayoutKey
	value *CachedLayout
}

// LayoutCache is a minimal LRU cache of CachedLayout entries with explicit shaping counters.
type LayoutCache struct {
	cap       int
	ll        *list.List
	items     map[LayoutKey]*list.Element
	Shapes    int
	Hits      int
	Evictions int
}

// NewLayoutCache creates an LRU LayoutCache with the given capacity (default 512 when <= 0).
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

// GetOrShape returns a cached layout for key or shapes it using build() and inserts it.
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

// Len returns the current number of cached layouts.
func (c *LayoutCache) Len() int { return c.ll.Len() }
