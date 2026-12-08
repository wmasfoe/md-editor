// Package syntax provides zero-UI Markdown parsing, deterministic block
// content revision hashing, outline extraction, ==highlight== scanning,
// CJK-aware word boundaries, container editing guards, and syntax highlighting
// on top of mygo/ui/markdown/parser and mygo/ui/syntax.
package syntax

import (
	"encoding/binary"

	"github.com/egoist/mygo/ui/markdown/parser"
)

// DefaultExtensions enables GFM, footnotes, math (including single-dollar inline math),
// GitHub alerts, mentions, references, and document frontmatter.
const DefaultExtensions = parser.Default | parser.ExtDollarMath | parser.ExtFrontmatter

// ShardThreshold defines document scale thresholds for optional sharded reparse
// strategies on large documents.
type ShardThreshold struct {
	MaxBlocks int
	MaxBytes  int
}

// DefaultShardThreshold freezes the Gate 0 threshold (5,000 blocks or 256 KB).
var DefaultShardThreshold = ShardThreshold{
	MaxBlocks: 5000,
	MaxBytes:  256 * 1024,
}

// ReparseStrategy abstracts how source text and incremental edits are fed to
// the underlying Markdown parser (direct incremental Edit vs future sharded windows).
type ReparseStrategy interface {
	Set(src string)
	Edit(start, end int, text string)
	Raw() *parser.Document
	Source() string
}

// DirectStrategy connects directly to parser.Document.Set / Edit.
type DirectStrategy struct {
	raw *parser.Document
}

// NewDirectStrategy constructs a DirectStrategy using the given parser extensions.
func NewDirectStrategy(ext parser.Extensions) *DirectStrategy {
	return &DirectStrategy{raw: parser.New(ext)}
}

// Set replaces the entire document source.
func (s *DirectStrategy) Set(src string) {
	s.raw.Set(src)
}

// Edit applies an incremental byte-range edit [start, end) -> text.
func (s *DirectStrategy) Edit(start, end int, text string) {
	n := len(s.raw.Source())
	if start < 0 {
		start = 0
	} else if start > n {
		start = n
	}
	if end < start {
		end = start
	} else if end > n {
		end = n
	}
	s.raw.Edit(start, end, text)
}

// Raw returns the underlying *parser.Document.
func (s *DirectStrategy) Raw() *parser.Document {
	return s.raw
}

// Source returns the current document UTF-8 source string.
func (s *DirectStrategy) Source() string {
	return s.raw.Source()
}

// Option configures a Document instance.
type Option func(*Document)

// WithExtensions overrides the parser extensions used when no custom strategy is set.
func WithExtensions(ext parser.Extensions) Option {
	return func(d *Document) {
		d.ext = ext
	}
}

// WithStrategy injects a custom ReparseStrategy (for sharded reparsing or testing).
func WithStrategy(s ReparseStrategy) Option {
	return func(d *Document) {
		d.strategy = s
	}
}

// WithShardThreshold overrides the large-document shard threshold.
func WithShardThreshold(t ShardThreshold) Option {
	return func(d *Document) {
		d.threshold = t
	}
}

type revCacheEntry struct {
	gen       uint64
	parserRev uint32
	rev       uint64
}

// Document wraps parser.Document with a reparsing strategy, shard threshold
// checks, and deterministic per-block ContentRev caching.
type Document struct {
	ext       parser.Extensions
	threshold ShardThreshold
	strategy  ReparseStrategy
	docGen    uint64
	revCache  []revCacheEntry
}

// New creates a new Document with DefaultExtensions and DirectStrategy unless overridden.
func New(opts ...Option) *Document {
	d := &Document{
		ext:       DefaultExtensions,
		threshold: DefaultShardThreshold,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(d)
		}
	}
	if d.strategy == nil {
		d.strategy = NewDirectStrategy(d.ext)
	}
	return d
}

// Set replaces the entire document text and invalidates the generation cache.
func (d *Document) Set(src string) {
	d.strategy.Set(src)
	d.docGen++
}

// Edit applies a UTF-8 byte edit [start, end) -> text and advances the generation.
func (d *Document) Edit(start, end int, text string) {
	d.strategy.Edit(start, end, text)
	d.docGen++
}

// Raw returns the underlying *parser.Document. Callers must treat it as read-only.
func (d *Document) Raw() *parser.Document {
	return d.strategy.Raw()
}

// Source returns the full UTF-8 source text of the document.
func (d *Document) Source() string {
	return d.strategy.Source()
}

// Len returns the number of parser blocks (including Root at index 0).
func (d *Document) Len() int {
	return d.strategy.Raw().Len()
}

// Block returns parser block i (0 is Root).
func (d *Document) Block(i int) *parser.Block {
	return d.strategy.Raw().Block(i)
}

// Inlines returns the parsed inlines of block i (cached inside parser.Document).
func (d *Document) Inlines(i int) []parser.Inline {
	return d.strategy.Raw().Inlines(i)
}

// LineCount returns the number of content lines recorded for block i.
func (d *Document) LineCount(i int) int {
	return d.strategy.Raw().LineCount(i)
}

// Line returns content line k of block i (without newline) and its source byte offset.
func (d *Document) Line(i, k int) (string, int) {
	return d.strategy.Raw().Line(i, k)
}

// ExceedsShardThreshold reports whether the document exceeds MaxBlocks or MaxBytes.
func (d *Document) ExceedsShardThreshold() bool {
	if d.threshold.MaxBlocks > 0 && d.Len()-1 > d.threshold.MaxBlocks {
		return true
	}
	if d.threshold.MaxBytes > 0 && len(d.Source()) > d.threshold.MaxBytes {
		return true
	}
	return false
}

// ContentRev returns a deterministic 64-bit FNV-1a hash representing the content,
// block attributes, and (for inline-bearing blocks) resolved inlines of blockIdx.
// It is invariant to absolute block offset shifts (so head edits preserve tail ContentRev)
// and identical between incrementally edited and freshly parsed documents.
func (d *Document) ContentRev(blockIdx int) uint64 {
	raw := d.strategy.Raw()
	n := raw.Len()
	if blockIdx < 0 || blockIdx >= n {
		return 0
	}
	if len(d.revCache) < n {
		grown := make([]revCacheEntry, n)
		copy(grown, d.revCache)
		d.revCache = grown
	}

	b := raw.Block(blockIdx)
	var inls []parser.Inline
	hasInlines := b.Kind == parser.Paragraph || b.Kind == parser.Heading || b.Kind == parser.TableCell
	if hasInlines {
		inls = raw.Inlines(blockIdx)
		b = raw.Block(blockIdx)
	}

	entry := &d.revCache[blockIdx]
	if entry.gen == d.docGen && entry.parserRev == b.Revision() && entry.gen != 0 {
		return entry.rev
	}

	h := fnv64aInit()
	h = fnv64aByte(h, byte(b.Kind))
	h = fnv64aUint32(h, uint32(b.Level))
	h = fnv64aByte(h, byte(b.Alert))
	h = fnv64aByte(h, byte(b.Task))
	if b.Ordered {
		h = fnv64aByte(h, 1)
	} else {
		h = fnv64aByte(h, 0)
	}
	h = fnv64aUint64(h, uint64(b.Number))
	h = fnv64aByte(h, b.Marker)
	if b.Fenced {
		h = fnv64aByte(h, 1)
	} else {
		h = fnv64aByte(h, 0)
	}
	if b.Header {
		h = fnv64aByte(h, 1)
	} else {
		h = fnv64aByte(h, 0)
	}
	if b.Tight {
		h = fnv64aByte(h, 1)
	} else {
		h = fnv64aByte(h, 0)
	}
	h = fnv64aString(h, b.Info())
	h = fnv64aString(h, b.Label())
	h = fnv64aUint32(h, uint32(len(b.Align)))
	for _, a := range b.Align {
		h = fnv64aByte(h, byte(a))
	}
	h = fnv64aUint32(h, uint32(raw.LineCount(blockIdx)))

	src := raw.Source()
	start, end := b.Start, b.End
	if start < 0 {
		start = 0
	} else if start > len(src) {
		start = len(src)
	}
	if end < start {
		end = start
	} else if end > len(src) {
		end = len(src)
	}
	h = fnv64aString(h, src[start:end])

	if hasInlines {
		h = fnv64aUint32(h, uint32(len(inls)))
		for idx := range inls {
			inl := &inls[idx]
			h = fnv64aByte(h, byte(inl.Kind))
			h = fnv64aString(h, inl.Text)
			h = fnv64aString(h, inl.Dest)
			h = fnv64aString(h, inl.Title)
			var flags byte
			if inl.Auto {
				flags |= 1
			}
			if inl.Display {
				flags |= 2
			}
			if inl.Pending {
				flags |= 4
			}
			h = fnv64aByte(h, flags)
			h = fnv64aUint32(h, uint32(inl.Next))
			h = fnv64aUint64(h, uint64(inl.Start-b.Start))
			h = fnv64aUint64(h, uint64(inl.End-b.Start))
		}
	}

	if d.docGen == 0 {
		d.docGen = 1
	}
	entry.gen = d.docGen
	entry.parserRev = b.Revision()
	entry.rev = h
	return h
}

const (
	fnvOffset64 = 14695981039346656037
	fnvPrime64  = 1099511628211
)

func fnv64aInit() uint64 { return fnvOffset64 }

func fnv64aByte(h uint64, b byte) uint64 {
	h ^= uint64(b)
	return h * fnvPrime64
}

func fnv64aUint32(h uint64, v uint32) uint64 {
	var buf [4]byte
	binary.LittleEndian.PutUint32(buf[:], v)
	return fnv64aBytes(h, buf[:])
}

func fnv64aUint64(h uint64, v uint64) uint64 {
	var buf [8]byte
	binary.LittleEndian.PutUint64(buf[:], v)
	return fnv64aBytes(h, buf[:])
}

func fnv64aBytes(h uint64, p []byte) uint64 {
	for _, b := range p {
		h ^= uint64(b)
		h *= fnvPrime64
	}
	return h
}

func fnv64aString(h uint64, s string) uint64 {
	h = fnv64aUint32(h, uint32(len(s)))
	for i := 0; i < len(s); i++ {
		h ^= uint64(s[i])
		h *= fnvPrime64
	}
	return h
}
