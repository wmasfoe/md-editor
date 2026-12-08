package doc

import (
	"slices"
	"sort"
	"strings"
)

// Buffer holds normalized UTF-8 Markdown source text ('\n' line separators)
// together with per-line original LineEndings for lossless disk serialization.
type Buffer struct {
	text       string
	lineStarts []int
	lineEOLs   []LineEnding
	defaultEOL LineEnding
}

// NewBufferFromDisk constructs a Buffer from raw disk bytes, preserving UTF-8 BOM
// and per-line LF / CRLF / CR line endings.
func NewBufferFromDisk(raw []byte) *Buffer {
	text, starts, eols, defEOL := scanDiskBytes(raw)
	return &Buffer{
		text:       text,
		lineStarts: starts,
		lineEOLs:   eols,
		defaultEOL: defEOL,
	}
}

// NewBuffer constructs a Buffer from text (normalizing any "\r\n" or "\r" to "\n"
// with EOLLF line endings and defaultEOL = EOLLF).
func NewBuffer(normalized string) *Buffer {
	norm := NormalizeLineEndings(normalized)
	starts := computeLineStarts(norm)
	eols := make([]LineEnding, len(starts))
	for i := 0; i < len(eols)-1; i++ {
		eols[i] = EOLLF
	}
	eols[len(eols)-1] = EOLNone
	return &Buffer{
		text:       norm,
		lineStarts: starts,
		lineEOLs:   eols,
		defaultEOL: EOLLF,
	}
}

// Clone returns an independent copy of the Buffer.
func (b *Buffer) Clone() *Buffer {
	return &Buffer{
		text:       b.text,
		lineStarts: slices.Clone(b.lineStarts),
		lineEOLs:   slices.Clone(b.lineEOLs),
		defaultEOL: b.defaultEOL,
	}
}

// Text returns the normalized UTF-8 source text ('\n' line separators).
func (b *Buffer) Text() string {
	return b.text
}

// Bytes returns a fresh byte slice of the normalized UTF-8 source text.
func (b *Buffer) Bytes() []byte {
	return []byte(b.text)
}

// Len returns the byte length of the normalized source text.
func (b *Buffer) Len() int {
	return len(b.text)
}

// Slice returns Text()[from:to] after validating bounds and UTF-8 rune boundaries.
func (b *Buffer) Slice(from, to int) (string, error) {
	if from < 0 || to < from || to > len(b.text) {
		return "", ErrInvalidRange
	}
	if !IsRuneBoundary(b.text, from) || !IsRuneBoundary(b.text, to) {
		return "", ErrInvalidUTF8Boundary
	}
	return b.text[from:to], nil
}

// DefaultEOL returns the default LineEnding used for newly inserted '\n' newlines.
func (b *Buffer) DefaultEOL() LineEnding {
	return b.defaultEOL
}

// LineCount returns the number of lines in the buffer (at least 1).
func (b *Buffer) LineCount() int {
	return len(b.lineStarts)
}

// LineRange returns the byte range [start, end) of the 0-based line, excluding its trailing '\n'.
// Out-of-range line indices return (0, 0).
func (b *Buffer) LineRange(line int) (start, end int) {
	if line < 0 || line >= len(b.lineStarts) {
		return 0, 0
	}
	start = b.lineStarts[line]
	if line+1 < len(b.lineStarts) {
		end = b.lineStarts[line+1] - 1
	} else {
		end = len(b.text)
	}
	return start, end
}

// LineEndingAt returns the LineEnding for the 0-based line index, or EOLNone if out of range.
func (b *Buffer) LineEndingAt(line int) LineEnding {
	if line < 0 || line >= len(b.lineEOLs) {
		return EOLNone
	}
	return b.lineEOLs[line]
}

// OffsetToLineCol converts a UTF-8 byte offset to a 0-based line index and a
// 0-based UTF-8 byte column offset (off - lineStart) within that line.
// Out-of-range offsets are clamped to [0, Len()].
func (b *Buffer) OffsetToLineCol(off int) (line, col int) {
	off = clampInt(off, 0, len(b.text))
	line = lineIndexAt(b.lineStarts, off)
	return line, off - b.lineStarts[line]
}

// SerializeToDisk reconstructs the exact disk byte representation using per-line LineEndings.
func (b *Buffer) SerializeToDisk() []byte {
	return serializeLines(b.text, b.lineStarts, b.lineEOLs)
}

type indexedEdit struct {
	edit     ByteEdit
	normText string
	origIdx  int
}

func (b *Buffer) validateAndPrepareEdits(edits []ByteEdit) ([]indexedEdit, error) {
	if len(edits) == 0 {
		return nil, nil
	}
	prepared := make([]indexedEdit, len(edits))
	for i, e := range edits {
		if e.Start < 0 || e.End < e.Start || e.End > len(b.text) {
			return nil, ErrInvalidRange
		}
		if !IsRuneBoundary(b.text, e.Start) || !IsRuneBoundary(b.text, e.End) {
			return nil, ErrInvalidUTF8Boundary
		}
		prepared[i] = indexedEdit{
			edit:     e,
			normText: NormalizeLineEndings(e.Text),
			origIdx:  i,
		}
	}
	if len(prepared) > 1 {
		sort.SliceStable(prepared, func(i, j int) bool {
			if prepared[i].edit.Start != prepared[j].edit.Start {
				return prepared[i].edit.Start < prepared[j].edit.Start
			}
			return prepared[i].edit.End < prepared[j].edit.End
		})
		for i := 1; i < len(prepared); i++ {
			prev := prepared[i-1].edit
			curr := prepared[i].edit
			if curr.Start < prev.End {
				return nil, ErrOverlappingEdits
			}
			if curr.Start == prev.End && prev.Start == prev.End && curr.Start == curr.End {
				return nil, ErrOverlappingEdits
			}
		}
	}
	return prepared, nil
}

// Apply validates and atomically applies edits to the Buffer, returning the
// inverse edits in the post-edit coordinate system.
//
// Line endings in each e.Text are normalized to '\n'; newly inserted lines receive
// DefaultEOL(), while untouched lines preserve their existing per-line LineEnding.
// (Note: when restoring via Buffer.Apply(inverse) directly, re-inserted newlines
// use DefaultEOL(); Session.Undo/Redo additionally preserve exact mixed per-line EOLs.)
func (b *Buffer) Apply(edits []ByteEdit) ([]ByteEdit, error) {
	_, inv, _, err := b.applyWithPatches(edits, nil)
	return inv, err
}

func (b *Buffer) applyWithPatches(edits []ByteEdit, explicitInserted [][]LineEnding) (normEdits []ByteEdit, inverse []ByteEdit, patches []eolEditPatch, err error) {
	prepared, err := b.validateAndPrepareEdits(edits)
	if err != nil {
		return nil, nil, nil, err
	}
	if len(prepared) == 0 {
		return nil, nil, nil, nil
	}

	normEdits = make([]ByteEdit, len(prepared))
	inverse = make([]ByteEdit, len(prepared))
	patches = make([]eolEditPatch, len(prepared))

	// Compute normalized sorted edits and inverse edits in post-edit coordinates.
	cumDelta := 0
	for i, item := range prepared {
		e := item.edit
		normEdits[i] = ByteEdit{
			Start: e.Start,
			End:   e.End,
			Text:  item.normText,
		}
		oldText := b.text[e.Start:e.End]
		afterStart := e.Start + cumDelta
		afterEnd := afterStart + len(item.normText)
		inverse[i] = ByteEdit{
			Start: afterStart,
			End:   afterEnd,
			Text:  oldText,
		}
		cumDelta += len(item.normText) - (e.End - e.Start)
	}

	// Build updated text in a single forward pass.
	if len(prepared) == 1 {
		e := prepared[0].edit
		b.text = b.text[:e.Start] + prepared[0].normText + b.text[e.End:]
	} else {
		var sb strings.Builder
		sb.Grow(len(b.text) + cumDelta)
		pos := 0
		for _, item := range prepared {
			sb.WriteString(b.text[pos:item.edit.Start])
			sb.WriteString(item.normText)
			pos = item.edit.End
		}
		sb.WriteString(b.text[pos:])
		b.text = sb.String()
	}

	// Update lineStarts and lineEOLs back-to-front so earlier indices stay valid.
	for i := len(prepared) - 1; i >= 0; i-- {
		item := prepared[i]
		var exp []LineEnding
		if explicitInserted != nil && item.origIdx < len(explicitInserted) {
			exp = explicitInserted[item.origIdx]
		}
		patches[i] = b.updateLinesBackToFront(item.edit.Start, item.edit.End, item.normText, exp)
	}

	return normEdits, inverse, patches, nil
}

func (b *Buffer) updateLinesBackToFront(start, end int, normText string, explicitEOLs []LineEnding) eolEditPatch {
	startLine := lineIndexAt(b.lineStarts, start)
	endLine := lineIndexAt(b.lineStarts, end)

	deletedCount := endLine - startLine
	var deletedEOLs []LineEnding
	if deletedCount > 0 {
		deletedEOLs = slices.Clone(b.lineEOLs[startLine:endLine])
	}

	// Find offsets of '\n' inside normText to compute inserted line starts and EOLs.
	var insertedStarts []int
	for i := 0; i < len(normText); i++ {
		if normText[i] == '\n' {
			insertedStarts = append(insertedStarts, start+i+1)
		}
	}
	insertedCount := len(insertedStarts)
	var insertedEOLs []LineEnding
	if insertedCount > 0 {
		insertedEOLs = make([]LineEnding, insertedCount)
		if len(explicitEOLs) == insertedCount {
			copy(insertedEOLs, explicitEOLs)
		} else {
			for i := range insertedEOLs {
				insertedEOLs[i] = b.defaultEOL
			}
		}
	}

	// Splice b.lineEOLs[startLine:endLine] -> insertedEOLs.
	if deletedCount > 0 || insertedCount > 0 {
		b.lineEOLs = slices.Replace(b.lineEOLs, startLine, endLine, insertedEOLs...)
	}

	// Shift remaining lineStarts after endLine, then splice new lineStarts.
	delta := len(normText) - (end - start)
	if delta != 0 {
		for i := endLine + 1; i < len(b.lineStarts); i++ {
			b.lineStarts[i] += delta
		}
	}
	if deletedCount > 0 || insertedCount > 0 {
		b.lineStarts = slices.Replace(b.lineStarts, startLine+1, endLine+1, insertedStarts...)
	}

	if deletedCount == 0 && insertedCount == 0 {
		return eolEditPatch{}
	}
	return eolEditPatch{
		deletedEOLs:  deletedEOLs,
		insertedEOLs: insertedEOLs,
	}
}

func lineIndexAt(lineStarts []int, off int) int {
	// Return largest i such that lineStarts[i] <= off.
	idx := sort.Search(len(lineStarts), func(i int) bool {
		return lineStarts[i] > off
	})
	if idx == 0 {
		return 0
	}
	return idx - 1
}
