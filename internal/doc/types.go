package doc

import (
	"errors"
	"time"
)

var (
	// ErrInvalidRange indicates a byte range outside [0, Len()] or with Start > End.
	ErrInvalidRange = errors.New("doc: invalid byte range")
	// ErrInvalidUTF8Boundary indicates an offset that does not lie on a UTF-8 rune boundary.
	ErrInvalidUTF8Boundary = errors.New("doc: offset is not on a UTF-8 rune boundary")
	// ErrOverlappingEdits indicates two or more edits in a batch overlap or collide at the same insertion offset.
	ErrOverlappingEdits = errors.New("doc: overlapping edits")
	// ErrStaleMatch indicates a guarded search replacement failed because the query or document text changed.
	ErrStaleMatch = errors.New("doc: stale search match")
	// ErrInvalidRegex indicates a malformed regular expression in SearchQuery.
	ErrInvalidRegex = errors.New("doc: invalid regular expression")
)

// LineEnding represents the original line terminator of a single line on disk.
type LineEnding uint8

const (
	// EOLNone indicates no trailing newline (always used for the final line of a Buffer).
	EOLNone LineEnding = iota
	// EOLLF indicates "\n".
	EOLLF
	// EOLCRLF indicates "\r\n".
	EOLCRLF
	// EOLCR indicates "\r".
	EOLCR
)

// Bytes returns a fresh byte slice representing the line ending, or nil for EOLNone.
func (e LineEnding) Bytes() []byte {
	switch e {
	case EOLLF:
		return []byte{'\n'}
	case EOLCRLF:
		return []byte{'\r', '\n'}
	case EOLCR:
		return []byte{'\r'}
	default:
		return nil
	}
}

// String returns the string representation of the line ending.
func (e LineEnding) String() string {
	switch e {
	case EOLLF:
		return "\n"
	case EOLCRLF:
		return "\r\n"
	case EOLCR:
		return "\r"
	default:
		return ""
	}
}

// ByteEdit describes a replacement in UTF-8 source byte coordinates.
// Line endings in Text are normalized to '\n' inside Buffer.
type ByteEdit struct {
	Start int
	End   int
	Text  string
}

// TypingBias controls cursor affinity at hidden inline syntax boundaries.
type TypingBias uint8

const (
	BiasDefault TypingBias = iota
	BiasOutside
	BiasInside
)

// Selection represents a cursor or range selection in UTF-8 source byte coordinates.
type Selection struct {
	Anchor   int
	Head     int
	Upstream bool
	Bias     TypingBias
}

// IsCollapsed reports whether Anchor and Head point to the same byte offset.
func (s Selection) IsCollapsed() bool {
	return s.Anchor == s.Head
}

// Min returns the smaller of Anchor and Head.
func (s Selection) Min() int {
	if s.Anchor <= s.Head {
		return s.Anchor
	}
	return s.Head
}

// Max returns the larger of Anchor and Head.
func (s Selection) Max() int {
	if s.Anchor >= s.Head {
		return s.Anchor
	}
	return s.Head
}

// Ordered returns (from, to) with from <= to.
func (s Selection) Ordered() (from, to int) {
	if s.Anchor <= s.Head {
		return s.Anchor, s.Head
	}
	return s.Head, s.Anchor
}

// Clamp returns a copy of s with Anchor and Head clamped to [0, maxLen].
func (s Selection) Clamp(maxLen int) Selection {
	if maxLen < 0 {
		maxLen = 0
	}
	s.Anchor = clampInt(s.Anchor, 0, maxLen)
	s.Head = clampInt(s.Head, 0, maxLen)
	return s
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// EditOrigin identifies the source of a Transaction for undo coalescing and rebasing.
type EditOrigin uint8

const (
	OriginInput EditOrigin = iota
	OriginDelete
	OriginIMECommit
	OriginCommand
	OriginSourceMode
	OriginRemote
)

// eolEditPatch stores only the LineEnding values of newlines removed and inserted
// by a single edit within a Transaction so Undo/Redo restores mixed per-line EOLs
// without cloning the entire document line table.
type eolEditPatch struct {
	deletedEOLs  []LineEnding
	insertedEOLs []LineEnding
}

// Transaction represents an atomic, undoable document mutation.
type Transaction struct {
	Version   uint64
	Edits     []ByteEdit
	Inverse   []ByteEdit
	BeforeSel Selection
	AfterSel  Selection
	Origin    EditOrigin
	Timestamp int64

	prevVersion   uint64
	modeGen       uint64
	eolPatches    []eolEditPatch
	hasDefaultEOL bool
	beforeDefault LineEnding
	afterDefault  LineEnding
}

// Composition represents an active IME preedit overlay.
// It is never written to Buffer, does not enter History, and does not mark Dirty.
type Composition struct {
	Active      bool
	ReplaceFrom int
	ReplaceTo   int
	Text        string
	SelStart    int
	SelEnd      int
}

// Clock returns the current timestamp in Unix milliseconds.
type Clock func() int64

func defaultClock() int64 {
	return time.Now().UnixMilli()
}
