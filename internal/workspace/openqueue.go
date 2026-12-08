package workspace

import (
	"path/filepath"
	"strings"
	"sync"
)

// OpenFileQueue is the FIFO queue behind the macOS OnOpenFile hook
// (invariant #11): every system-open request is enqueued, deduplicated by
// canonical path and never dropped while the app is busy or minimised.
//
// It is safe for concurrent use.
type OpenFileQueue struct {
	mu    sync.Mutex
	items []string
	seen  map[string]struct{}
}

// NewOpenFileQueue creates an empty queue.
func NewOpenFileQueue() *OpenFileQueue {
	return &OpenFileQueue{seen: make(map[string]struct{})}
}

// Enqueue appends paths in FIFO order, ignoring empty strings and skipping
// paths that are already queued. It returns the number of paths actually added.
func (q *OpenFileQueue) Enqueue(paths ...string) int {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.seen == nil {
		q.seen = make(map[string]struct{})
	}
	added := 0
	for _, path := range paths {
		if strings.TrimSpace(path) == "" {
			continue
		}
		key := canonicalPath(path)
		if _, ok := q.seen[key]; ok {
			continue
		}
		q.seen[key] = struct{}{}
		q.items = append(q.items, filepath.Clean(path))
		added++
	}
	return added
}

// Drain returns the queued paths in FIFO order and empties the queue.
func (q *OpenFileQueue) Drain() []string {
	q.mu.Lock()
	defer q.mu.Unlock()
	out := make([]string, len(q.items))
	copy(out, q.items)
	q.items = nil
	q.seen = nil
	return out
}

// Peek returns the oldest queued path without removing it.
func (q *OpenFileQueue) Peek() (string, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.items) == 0 {
		return "", false
	}
	return q.items[0], true
}

// Len returns the number of queued paths.
func (q *OpenFileQueue) Len() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.items)
}
