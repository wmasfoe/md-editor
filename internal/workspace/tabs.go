package workspace

import (
	"fmt"
	"path/filepath"
	"strings"
	"sync"
)

// TabID is the only identity used to address a tab. Close / dirty checks must
// always be resolved by TabID and never by the active tab (invariant #10).
type TabID string

// DefaultNewTabTitle is the title given to an untitled document.
const DefaultNewTabTitle = "未命名.md"

// TabMeta is the observable state of one open document.
type TabMeta struct {
	ID            TabID  `json:"id"`
	FilePath      string `json:"filePath"`
	Title         string `json:"title"`
	Dirty         bool   `json:"dirty"`
	SourceMode    bool   `json:"sourceMode"`
	ModeGen       uint64 `json:"modeGen"`
	MissingOnDisk bool   `json:"missingOnDisk"`
}

// CloseDecision is the answer to a close request for one specific TabID.
type CloseDecision struct {
	// Allowed reports that the tab can be closed without user confirmation.
	Allowed bool `json:"allowed"`
	// NeedsConfirm reports that the tab is dirty and the user must choose.
	NeedsConfirm bool `json:"needsConfirm"`
	// Tab is the state of the tab the decision was made for.
	Tab TabMeta `json:"tab"`
}

// maxGeneratedIDAttempts bounds retries when a caller-supplied generator keeps
// returning already-used IDs.
const maxGeneratedIDAttempts = 1000

// TabManager holds the open tabs in display order.
//
// It is safe for concurrent use.
type TabManager struct {
	mu     sync.RWMutex
	tabs   []TabMeta
	active TabID
	seq    int
	idGen  func() TabID
}

// NewTabManager creates an empty tab manager. Without an argument it uses a
// monotonic default generator producing "tab-1", "tab-2", ...
func NewTabManager(idGen ...func() TabID) *TabManager {
	m := &TabManager{}
	if len(idGen) > 0 && idGen[0] != nil {
		m.idGen = idGen[0]
	}
	return m
}

func (m *TabManager) generateID() TabID {
	if m.idGen != nil {
		return m.idGen()
	}
	m.seq++
	return TabID(fmt.Sprintf("tab-%d", m.seq))
}

func (m *TabManager) hasLocked(id TabID) bool {
	return m.indexOfLocked(id) >= 0
}

func (m *TabManager) indexOfLocked(id TabID) int {
	for i := range m.tabs {
		if m.tabs[i].ID == id {
			return i
		}
	}
	return -1
}

func (m *TabManager) indexOfKeyLocked(key string) int {
	for i := range m.tabs {
		if m.tabs[i].FilePath == "" {
			continue
		}
		if canonicalPath(m.tabs[i].FilePath) == key {
			return i
		}
	}
	return -1
}

func (m *TabManager) uniqueIDLocked() TabID {
	for i := 0; i < maxGeneratedIDAttempts; i++ {
		id := m.generateID()
		if !m.hasLocked(id) {
			return id
		}
	}
	for {
		m.seq++
		id := TabID(fmt.Sprintf("tab-%d", m.seq))
		if !m.hasLocked(id) {
			return id
		}
	}
}

// OpenNew appends a new untitled tab and makes it active. An empty title falls
// back to DefaultNewTabTitle.
func (m *TabManager) OpenNew(title string) TabMeta {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.openNewLocked(title)
}

func (m *TabManager) openNewLocked(title string) TabMeta {
	if strings.TrimSpace(title) == "" {
		title = DefaultNewTabTitle
	}
	meta := TabMeta{ID: m.uniqueIDLocked(), Title: title}
	m.tabs = append(m.tabs, meta)
	m.active = meta.ID
	return meta
}

// OpenFile opens path, or activates the already-open tab for the same canonical
// path. The second return value reports that the file was already open.
func (m *TabManager) OpenFile(path string) (TabMeta, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.openFileLocked(path)
}

func (m *TabManager) openFileLocked(path string) (TabMeta, bool) {
	if strings.TrimSpace(path) == "" {
		return m.openNewLocked(""), false
	}
	clean := filepath.Clean(path)
	key := canonicalPath(clean)
	if i := m.indexOfKeyLocked(key); i >= 0 {
		m.active = m.tabs[i].ID
		return m.tabs[i], true
	}
	title := filepath.Base(clean)
	if title == "" || title == "." || title == string(filepath.Separator) {
		title = DefaultNewTabTitle
	}
	meta := TabMeta{ID: m.uniqueIDLocked(), FilePath: clean, Title: title}
	m.tabs = append(m.tabs, meta)
	m.active = meta.ID
	return meta, false
}

// Get returns the metadata for id.
func (m *TabManager) Get(id TabID) (TabMeta, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if i := m.indexOfLocked(id); i >= 0 {
		return m.tabs[i], true
	}
	return TabMeta{}, false
}

// Active returns the active tab metadata.
func (m *TabManager) Active() (TabMeta, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if i := m.indexOfLocked(m.active); i >= 0 {
		return m.tabs[i], true
	}
	return TabMeta{}, false
}

// ActiveID returns the active TabID, or "" when no tab is open.
func (m *TabManager) ActiveID() TabID {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.active
}

// SetActive activates id.
func (m *TabManager) SetActive(id TabID) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.indexOfLocked(id) < 0 {
		return ErrTabNotFound
	}
	m.active = id
	return nil
}

// List returns a copy of the tabs in display order.
func (m *TabManager) List() []TabMeta {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]TabMeta, len(m.tabs))
	copy(out, m.tabs)
	return out
}

// Len returns the number of open tabs.
func (m *TabManager) Len() int {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return len(m.tabs)
}

// SetDirty updates the dirty flag of id only.
func (m *TabManager) SetDirty(id TabID, dirty bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := m.indexOfLocked(id)
	if i < 0 {
		return ErrTabNotFound
	}
	m.tabs[i].Dirty = dirty
	return nil
}

// SetMissingOnDisk updates the missing-on-disk flag of id only.
func (m *TabManager) SetMissingOnDisk(id TabID, missing bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := m.indexOfLocked(id)
	if i < 0 {
		return ErrTabNotFound
	}
	m.tabs[i].MissingOnDisk = missing
	return nil
}

// SetPath rebinds a tab (for example after "Save As") to path and title. An
// empty title is derived from the new file name. MissingOnDisk is left untouched
// so the caller stays explicit about it.
func (m *TabManager) SetPath(id TabID, path, title string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := m.indexOfLocked(id)
	if i < 0 {
		return ErrTabNotFound
	}
	clean := ""
	if strings.TrimSpace(path) != "" {
		clean = filepath.Clean(path)
	}
	if strings.TrimSpace(title) == "" && clean != "" {
		title = filepath.Base(clean)
	}
	if strings.TrimSpace(title) == "" {
		title = DefaultNewTabTitle
	}
	m.tabs[i].FilePath = clean
	m.tabs[i].Title = title
	return nil
}

// SetSourceMode switches the rendering mode of id and returns the new mode
// generation. ModeGen is bumped on every call so stale asynchronous results
// from the previous mode can be discarded (invariant #2).
func (m *TabManager) SetSourceMode(id TabID, sourceMode bool) (uint64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := m.indexOfLocked(id)
	if i < 0 {
		return 0, ErrTabNotFound
	}
	m.tabs[i].SourceMode = sourceMode
	m.tabs[i].ModeGen++
	return m.tabs[i].ModeGen, nil
}

// RequestClose inspects the dirty state of the requested TabID itself. It never
// consults the active tab (invariant #10). No tab is removed here.
func (m *TabManager) RequestClose(id TabID) (CloseDecision, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	i := m.indexOfLocked(id)
	if i < 0 {
		return CloseDecision{}, ErrTabNotFound
	}
	meta := m.tabs[i]
	if meta.Dirty {
		return CloseDecision{Allowed: false, NeedsConfirm: true, Tab: meta}, nil
	}
	return CloseDecision{Allowed: true, NeedsConfirm: false, Tab: meta}, nil
}

// CloseConfirmed removes id unconditionally (the caller already handled any
// dirty prompt). It returns the resulting active TabID and ok, where ok reports
// whether the tab was actually removed: an unknown TabID returns the unchanged
// active TabID together with ok == false, and removing the last open tab returns
// ("", true). Callers that need to know whether an active tab remains should
// test the returned TabID for "".
//
// Closing the active tab activates the right neighbour first, then the left one;
// closing a background tab keeps the current active tab untouched.
func (m *TabManager) CloseConfirmed(id TabID) (TabID, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := m.indexOfLocked(id)
	if i < 0 {
		return m.active, false
	}
	wasActive := m.tabs[i].ID == m.active
	m.tabs = append(m.tabs[:i], m.tabs[i+1:]...)
	if wasActive {
		switch {
		case i < len(m.tabs):
			m.active = m.tabs[i].ID
		case i-1 >= 0:
			m.active = m.tabs[i-1].ID
		default:
			m.active = ""
		}
	}
	if _, ok := m.getLocked(m.active); !ok {
		m.active = ""
	}
	return m.active, true
}

func (m *TabManager) getLocked(id TabID) (TabMeta, bool) {
	if i := m.indexOfLocked(id); i >= 0 {
		return m.tabs[i], true
	}
	return TabMeta{}, false
}

// Reorder moves id to toIndex, clamping nothing: an out-of-range index is an
// ErrInvalidIndex.
func (m *TabManager) Reorder(id TabID, toIndex int) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	from := m.indexOfLocked(id)
	if from < 0 {
		return ErrTabNotFound
	}
	if toIndex < 0 || toIndex >= len(m.tabs) {
		return ErrInvalidIndex
	}
	if from == toIndex {
		return nil
	}
	meta := m.tabs[from]
	tabs := make([]TabMeta, 0, len(m.tabs))
	tabs = append(tabs, m.tabs[:from]...)
	tabs = append(tabs, m.tabs[from+1:]...)
	tabs = append(tabs, TabMeta{})
	copy(tabs[toIndex+1:], tabs[toIndex:])
	tabs[toIndex] = meta
	m.tabs = tabs
	return nil
}

// DisplayTitles maps every TabID to a title that is unambiguous inside the tab
// bar. When several open files share a file name (for example a/README.md and
// b/README.md) the shortest distinguishing parent suffix is prepended.
func (m *TabManager) DisplayTitles() map[TabID]string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make(map[TabID]string, len(m.tabs))
	groups := make(map[string][]int, len(m.tabs))
	bases := make([]string, len(m.tabs))
	for i := range m.tabs {
		base := tabBaseName(m.tabs[i])
		bases[i] = base
		groups[base] = append(groups[base], i)
	}
	for base, members := range groups {
		if len(members) == 1 {
			out[m.tabs[members[0]].ID] = base
			continue
		}
		labels := disambiguateTabLabels(m.tabs, members)
		used := make(map[string]bool, len(members))
		for k, member := range members {
			label := labels[k]
			if used[label] {
				label = fmt.Sprintf("%s (%s)", label, m.tabs[member].ID)
			}
			used[label] = true
			out[m.tabs[member].ID] = label
		}
	}
	return out
}

func tabBaseName(meta TabMeta) string {
	if meta.FilePath != "" {
		if base := filepath.Base(meta.FilePath); base != "" && base != "." && base != string(filepath.Separator) {
			return base
		}
	}
	if strings.TrimSpace(meta.Title) != "" {
		return meta.Title
	}
	return DefaultNewTabTitle
}

// disambiguateTabLabels returns one label per member of a conflicting group.
func disambiguateTabLabels(tabs []TabMeta, members []int) []string {
	labels := make([]string, len(members))
	components := make([][]string, len(members))
	maxDepth := 1
	for k, member := range members {
		path := tabs[member].FilePath
		if path == "" {
			components[k] = nil
			continue
		}
		components[k] = pathComponents(filepath.Clean(path))
		if len(components[k]) > maxDepth {
			maxDepth = len(components[k])
		}
	}
	// Untitled tabs cannot be disambiguated by path: they keep the base title
	// and rely on the caller-side uniqueness suffix.
	unique := false
	for depth := 1; depth <= maxDepth; depth++ {
		seen := make(map[string]bool, len(members))
		candidate := make([]string, len(members))
		clash := false
		for k, member := range members {
			if tabs[member].FilePath == "" {
				candidate[k] = tabBaseName(tabs[member])
				continue
			}
			candidate[k] = suffixLabel(components[k], depth)
			if seen[candidate[k]] {
				clash = true
			}
			seen[candidate[k]] = true
		}
		labels = candidate
		if !clash {
			unique = true
			break
		}
	}
	if !unique {
		for k, member := range members {
			if tabs[member].FilePath == "" {
				labels[k] = tabBaseName(tabs[member])
				continue
			}
			labels[k] = filepath.Clean(tabs[member].FilePath)
		}
	}
	return labels
}

// pathComponents splits a cleaned path into non-empty components.
func pathComponents(path string) []string {
	parts := strings.Split(path, string(filepath.Separator))
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if part == "" || part == "." {
			continue
		}
		out = append(out, part)
	}
	return out
}

// suffixLabel joins the last depth components of parts.
func suffixLabel(parts []string, depth int) string {
	if len(parts) == 0 {
		return ""
	}
	start := len(parts) - depth
	if start < 0 {
		start = 0
	}
	return filepath.Join(parts[start:]...)
}
