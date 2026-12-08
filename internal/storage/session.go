package storage

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

// sessionFileName is the single file owned by SessionStore inside the config
// root. Drafts live in a sibling directory with a different owner
// (invariant #10).
const sessionFileName = "session.json"

// tabSnapshotVersion is the schema version written into every snapshot.
const tabSnapshotVersion = 1

// TabSnapshot is the hot-exit state of one tab. Tabs are keyed by TabID and
// never by their index in the tab strip.
type TabSnapshot struct {
	TabID       string  `json:"tabId"`
	FilePath    string  `json:"filePath"`
	Title       string  `json:"title"`
	Active      bool    `json:"active"`
	ScrollY     float64 `json:"scrollY"`
	CaretOffset int     `json:"caretOffset"`
	SourceMode  bool    `json:"sourceMode"`
	// DraftID points at the recoverable draft for unsaved edits, if any.
	DraftID string `json:"draftId,omitempty"`
}

// WindowBounds is the last window geometry worth restoring.
type WindowBounds struct {
	X         float64 `json:"x"`
	Y         float64 `json:"y"`
	Width     float64 `json:"width"`
	Height    float64 `json:"height"`
	Maximized bool    `json:"maximized"`
}

// SessionSnapshot is the whole hot-exit payload: window, sidebar and tabs.
type SessionSnapshot struct {
	Version       int           `json:"version"`
	WorkspaceRoot string        `json:"workspaceRoot"`
	SidebarOpen   bool          `json:"sidebarOpen"`
	SidebarMode   string        `json:"sidebarMode"`
	Window        *WindowBounds `json:"window,omitempty"`
	Tabs          []TabSnapshot `json:"tabs,omitempty"`
	SavedAtUnixMs int64         `json:"savedAtUnixMs"`
}

// SessionStore persists the hot-exit snapshot. It exclusively owns
// <baseConfigDir>/session.json.
type SessionStore struct {
	path string
}

// NewSessionStore returns a store backed by
// filepath.Join(baseConfigDir, "session.json").
func NewSessionStore(baseConfigDir string) *SessionStore {
	return &SessionStore{path: filepath.Join(baseConfigDir, sessionFileName)}
}

// Path returns the snapshot file path owned by this store.
func (s *SessionStore) Path() string { return s.path }

// Save atomically writes the snapshot, creating the config directory if needed.
func (s *SessionStore) Save(snap SessionSnapshot) error {
	if snap.Version == 0 {
		snap.Version = tabSnapshotVersion
	}

	encoded, err := json.MarshalIndent(snap, "", "  ")
	if err != nil {
		return fmt.Errorf("encode session snapshot: %w", err)
	}
	encoded = append(encoded, '\n')

	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return wrapFSError("create config directory", dir, err)
	}
	if _, err := WriteAtomicForce(s.path, encoded); err != nil {
		return fmt.Errorf("save session snapshot: %w", err)
	}
	return nil
}

// Load reads the hot-exit snapshot. A missing file returns the zero snapshot,
// false and a nil error: not having a session yet is normal on first launch.
func (s *SessionStore) Load() (SessionSnapshot, bool, error) {
	raw, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return SessionSnapshot{}, false, nil
		}
		return SessionSnapshot{}, false, wrapFSError("read session snapshot", s.path, err)
	}

	var snap SessionSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		return SessionSnapshot{}, true, fmt.Errorf("decode session snapshot %q: %w", s.path, err)
	}
	return snap, true, nil
}

// Clear deletes the snapshot. Clearing a missing snapshot is not an error.
func (s *SessionStore) Clear() error {
	return removeIfExists(s.path)
}
