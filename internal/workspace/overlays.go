package workspace

import "sync"

// OverlayID identifies an explicit floating layer (finder, replace bar,
// settings sheet, command palette, context menu, dialog).
type OverlayID string

// Overlay IDs used by the M1b shell.
const (
	OverlayFind           OverlayID = "find"
	OverlayReplace        OverlayID = "replace"
	OverlaySettings       OverlayID = "settings"
	OverlayCommandPalette OverlayID = "command-palette"
	OverlayContextMenu    OverlayID = "context-menu"
	OverlayDialog         OverlayID = "dialog"
)

// OverlayStack is the explicit draw/close stack of floating layers. Escape only
// ever closes the top-most layer, and only when the focused input did not
// consume the key first (invariant #9).
//
// It is safe for concurrent use.
type OverlayStack struct {
	mu    sync.Mutex
	stack []OverlayID
}

// Push adds id on top. Pushing an already-open overlay moves it to the top
// instead of duplicating it. Empty IDs are ignored.
func (s *OverlayStack) Push(id OverlayID) {
	if id == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, existing := range s.stack {
		if existing == id {
			copy(s.stack[i:], s.stack[i+1:])
			s.stack = s.stack[:len(s.stack)-1]
			break
		}
	}
	s.stack = append(s.stack, id)
}

// Remove drops id from the stack, reporting whether it was present.
func (s *OverlayStack) Remove(id OverlayID) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, existing := range s.stack {
		if existing == id {
			copy(s.stack[i:], s.stack[i+1:])
			s.stack = s.stack[:len(s.stack)-1]
			return true
		}
	}
	return false
}

// Clear empties the stack.
func (s *OverlayStack) Clear() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.stack = nil
}

// Top returns the top-most overlay.
func (s *OverlayStack) Top() (OverlayID, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.stack) == 0 {
		return "", false
	}
	return s.stack[len(s.stack)-1], true
}

// Contains reports whether id is open.
func (s *OverlayStack) Contains(id OverlayID) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, existing := range s.stack {
		if existing == id {
			return true
		}
	}
	return false
}

// Len returns the number of open overlays.
func (s *OverlayStack) Len() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.stack)
}

// List returns the stack bottom-to-top.
func (s *OverlayStack) List() []OverlayID {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]OverlayID, len(s.stack))
	copy(out, s.stack)
	return out
}

// HandleEscape routes an Escape key press.
//
// When inputConsumed is true the focused input already handled the key: nothing
// is closed and handled is true. Otherwise only the top-most overlay is closed;
// an empty stack reports handled == false.
func (s *OverlayStack) HandleEscape(inputConsumed bool) (OverlayID, bool) {
	if inputConsumed {
		return "", true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.stack) == 0 {
		return "", false
	}
	top := s.stack[len(s.stack)-1]
	s.stack = s.stack[:len(s.stack)-1]
	return top, true
}
