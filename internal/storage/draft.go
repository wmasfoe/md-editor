package storage

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Draft content and metadata file suffixes. Drafts live under
// <baseConfigDir>/drafts/ and are owned only by DraftStore (invariant #10:
// pending drafts and the hot-exit session must never share a file/owner).
const (
	draftContentSuffix = ".draft"
	draftMetaSuffix    = ".meta.json"
)

// DraftMeta describes one recoverable draft for an unsaved document.
type DraftMeta struct {
	// ID is the safe filename stem of the draft, also used as its identity.
	ID string `json:"id"`
	// TabID links the draft to the tab that produced it (never an index).
	TabID string `json:"tabId"`
	// FilePath is the absolute path of the document the draft belongs to.
	FilePath string `json:"filePath"`
	// BaseDiskSHA256 is the hex SHA-256 of the on-disk content the draft was
	// derived from, so recovery can detect that the file moved on.
	BaseDiskSHA256 string `json:"baseDiskSHA256"`
	// UpdatedAtUnixMs is the wall-clock time the draft was last saved.
	UpdatedAtUnixMs int64 `json:"updatedAtUnixMs"`
	// Size is the draft content length in bytes.
	Size int64 `json:"size"`
}

// DraftStore persists recoverable drafts for unsaved documents. It exclusively
// owns <baseConfigDir>/drafts/.
type DraftStore struct {
	dir string
}

// NewDraftStore returns a store rooted at filepath.Join(baseConfigDir, "drafts").
func NewDraftStore(baseConfigDir string) *DraftStore {
	return &DraftStore{dir: filepath.Join(baseConfigDir, "drafts")}
}

// Dir returns the absolute-or-relative drafts directory owned by this store.
func (s *DraftStore) Dir() string { return s.dir }

func (s *DraftStore) contentPath(id string) string {
	return filepath.Join(s.dir, id+draftContentSuffix)
}

func (s *DraftStore) metaPath(id string) string {
	return filepath.Join(s.dir, id+draftMetaSuffix)
}

// validateDraftID accepts only safe filename characters. Anything that could
// escape the drafts directory (separators, "..", empty) is rejected with
// ErrInvalidDraftID.
func validateDraftID(id string) error {
	if id == "" {
		return fmt.Errorf("draft id %q: %w (empty id)", id, ErrInvalidDraftID)
	}
	for _, r := range id {
		switch {
		case r >= 'a' && r <= 'z',
			r >= 'A' && r <= 'Z',
			r >= '0' && r <= '9',
			r == '.', r == '_', r == '-':
			// allowed
		default:
			return fmt.Errorf("draft id %q: %w (illegal character %q)", id, ErrInvalidDraftID, r)
		}
	}
	if id == "." || strings.Contains(id, "..") {
		return fmt.Errorf("draft id %q: %w (path traversal is not allowed)", id, ErrInvalidDraftID)
	}
	return nil
}

// Save writes the draft content first and its metadata second, so a crash can
// never leave a metadata file pointing at missing content.
func (s *DraftStore) Save(meta DraftMeta, content []byte) error {
	if err := validateDraftID(meta.ID); err != nil {
		return err
	}
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return wrapFSError("create drafts directory", s.dir, err)
	}

	if meta.UpdatedAtUnixMs == 0 {
		meta.UpdatedAtUnixMs = time.Now().UnixMilli()
	}
	// Keep the recorded size truthful even if the caller forgot to set it.
	meta.Size = int64(len(content))

	if _, err := WriteAtomicForce(s.contentPath(meta.ID), content); err != nil {
		return fmt.Errorf("save draft content: %w", err)
	}

	encoded, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return fmt.Errorf("encode draft meta %q: %w", meta.ID, err)
	}
	encoded = append(encoded, '\n')
	if _, err := WriteAtomicForce(s.metaPath(meta.ID), encoded); err != nil {
		return fmt.Errorf("save draft meta: %w", err)
	}
	return nil
}

// Load returns the draft metadata and content for id.
func (s *DraftStore) Load(id string) (DraftMeta, []byte, error) {
	if err := validateDraftID(id); err != nil {
		return DraftMeta{}, nil, err
	}

	metaBytes, err := os.ReadFile(s.metaPath(id))
	if err != nil {
		return DraftMeta{}, nil, wrapFSError("read draft meta", s.metaPath(id), err)
	}
	var meta DraftMeta
	if err := json.Unmarshal(metaBytes, &meta); err != nil {
		return DraftMeta{}, nil, fmt.Errorf("decode draft meta %q: %w", id, err)
	}
	if meta.ID == "" {
		meta.ID = id
	}

	content, err := os.ReadFile(s.contentPath(id))
	if err != nil {
		return DraftMeta{}, nil, wrapFSError("read draft content", s.contentPath(id), err)
	}
	return meta, content, nil
}

// List returns all readable drafts, newest first. Stale ".tmp" fragments and
// unreadable metadata files are skipped instead of failing the whole listing.
func (s *DraftStore) List() ([]DraftMeta, error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, wrapFSError("list drafts directory", s.dir, err)
	}

	metas := make([]DraftMeta, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, draftMetaSuffix) {
			continue
		}
		id := strings.TrimSuffix(name, draftMetaSuffix)
		if err := validateDraftID(id); err != nil {
			continue
		}

		raw, err := os.ReadFile(filepath.Join(s.dir, name))
		if err != nil {
			continue
		}
		var meta DraftMeta
		if err := json.Unmarshal(raw, &meta); err != nil {
			continue
		}
		if meta.ID == "" {
			meta.ID = id
		}
		metas = append(metas, meta)
	}

	sort.Slice(metas, func(i, j int) bool {
		if metas[i].UpdatedAtUnixMs != metas[j].UpdatedAtUnixMs {
			return metas[i].UpdatedAtUnixMs > metas[j].UpdatedAtUnixMs
		}
		return metas[i].ID < metas[j].ID
	})
	return metas, nil
}

// Delete removes a draft and its metadata. Deleting a draft that does not
// exist is not an error.
func (s *DraftStore) Delete(id string) error {
	if err := validateDraftID(id); err != nil {
		return err
	}
	if err := removeIfExists(s.contentPath(id)); err != nil {
		return err
	}
	return removeIfExists(s.metaPath(id))
}

// PruneExcept deletes every draft whose ID is not in keepIDs and reports how
// many drafts (content + metadata pairs, or stray half-written files) were
// removed. Temp-file fragments are cleaned up as well.
func (s *DraftStore) PruneExcept(keepIDs map[string]bool) (removed int, err error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return 0, nil
		}
		return 0, wrapFSError("list drafts directory", s.dir, err)
	}

	dropped := make(map[string]bool)
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()

		// Atomic-write fragments are always garbage once we are sweeping.
		if strings.HasPrefix(name, ".inkpoint-") && strings.HasSuffix(name, ".tmp") {
			if rmErr := removeIfExists(filepath.Join(s.dir, name)); rmErr != nil {
				return removed, rmErr
			}
			continue
		}

		id, ok := draftIDFromFileName(name)
		if !ok || keepIDs[id] {
			continue
		}
		if rmErr := removeIfExists(filepath.Join(s.dir, name)); rmErr != nil {
			return removed, rmErr
		}
		if !dropped[id] {
			dropped[id] = true
			removed++
		}
	}
	return removed, nil
}

// draftIDFromFileName extracts a draft ID from a content or metadata filename.
func draftIDFromFileName(name string) (string, bool) {
	switch {
	case strings.HasSuffix(name, draftMetaSuffix):
		return strings.TrimSuffix(name, draftMetaSuffix), true
	case strings.HasSuffix(name, draftContentSuffix):
		return strings.TrimSuffix(name, draftContentSuffix), true
	default:
		return "", false
	}
}

// removeIfExists deletes path, tolerating a missing file and surfacing other
// OS errors with their typed sentinel.
func removeIfExists(path string) error {
	if err := os.Remove(path); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return wrapFSError("remove", path, err)
	}
	return nil
}
