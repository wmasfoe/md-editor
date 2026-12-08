package workspace

import (
	"encoding/json"
	"fmt"
	"os"
	"sync"
)

// DefaultRecentFilesMax is the capacity used when NewRecentFiles is called with
// a non-positive limit.
const DefaultRecentFilesMax = 20

// RecentFiles is a most-recently-used list of file paths.
//
// It is safe for concurrent use.
type RecentFiles struct {
	mu    sync.Mutex
	max   int
	items []string
}

// recentFilesJSON is the on-disk/JSON shape of RecentFiles.
type recentFilesJSON struct {
	Items []string `json:"items"`
	Max   int      `json:"max"`
}

// NewRecentFiles creates an empty list capped at max entries (<= 0 means
// DefaultRecentFilesMax).
func NewRecentFiles(max int) *RecentFiles {
	if max <= 0 {
		max = DefaultRecentFilesMax
	}
	return &RecentFiles{max: max}
}

func (r *RecentFiles) capacity() int {
	if r.max <= 0 {
		return DefaultRecentFilesMax
	}
	return r.max
}

// Add pushes path to the front, de-duplicating by canonical path, and truncates
// the list to its capacity. Empty paths are ignored.
func (r *RecentFiles) Add(path string) {
	if path == "" {
		return
	}
	key := canonicalPath(path)
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.max <= 0 {
		r.max = DefaultRecentFilesMax
	}
	next := make([]string, 0, len(r.items)+1)
	next = append(next, path)
	for _, existing := range r.items {
		if canonicalPath(existing) == key {
			continue
		}
		next = append(next, existing)
	}
	if len(next) > r.capacity() {
		next = next[:r.capacity()]
	}
	r.items = next
}

// Remove drops path (and its canonical duplicates) from the list.
func (r *RecentFiles) Remove(path string) {
	key := canonicalPath(path)
	r.mu.Lock()
	defer r.mu.Unlock()
	next := make([]string, 0, len(r.items))
	for _, existing := range r.items {
		if canonicalPath(existing) == key {
			continue
		}
		next = append(next, existing)
	}
	r.items = next
}

// Clear empties the list.
func (r *RecentFiles) Clear() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.items = nil
}

// PruneMissing removes entries that no longer exist on disk.
func (r *RecentFiles) PruneMissing() {
	r.mu.Lock()
	defer r.mu.Unlock()
	next := make([]string, 0, len(r.items))
	for _, existing := range r.items {
		if _, err := os.Stat(existing); err != nil {
			continue
		}
		next = append(next, existing)
	}
	r.items = next
}

// Items returns a copy of the list, most recent first.
func (r *RecentFiles) Items() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]string, len(r.items))
	copy(out, r.items)
	return out
}

// MarshalJSON encodes the list as {"items": [...], "max": n}.
func (r *RecentFiles) MarshalJSON() ([]byte, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	items := make([]string, len(r.items))
	copy(items, r.items)
	return json.Marshal(recentFilesJSON{Items: items, Max: r.capacity()})
}

// UnmarshalJSON accepts both the {"items","max"} object and a bare array of
// paths, de-duplicating and truncating as it loads.
func (r *RecentFiles) UnmarshalJSON(data []byte) error {
	r.mu.Lock()
	currentMax := r.capacity()
	r.mu.Unlock()

	var payload recentFilesJSON
	array := false
	if err := json.Unmarshal(data, &payload); err != nil {
		if err := json.Unmarshal(data, &payload.Items); err != nil {
			return fmt.Errorf("workspace: decode recent files: %w", err)
		}
		array = true
	}
	// A bare array carries no capacity: keep the receiver's.
	max := currentMax
	if !array && payload.Max > 0 {
		max = payload.Max
	}
	loaded := NewRecentFiles(max)
	// Items are stored most-recent-first, while Add prepends: walk backwards so
	// the original MRU order is reconstructed.
	for i := len(payload.Items) - 1; i >= 0; i-- {
		if payload.Items[i] == "" {
			continue
		}
		loaded.Add(payload.Items[i])
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.max = loaded.max
	r.items = loaded.items
	return nil
}
