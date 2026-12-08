package storage

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// --- DraftStore ------------------------------------------------------------

func TestDraftStorePathsAreIsolated(t *testing.T) {
	base := t.TempDir()
	drafts := NewDraftStore(base)
	session := NewSessionStore(base)

	if want := filepath.Join(base, "drafts"); drafts.Dir() != want {
		t.Fatalf("DraftStore.Dir() = %q, want %q", drafts.Dir(), want)
	}
	if want := filepath.Join(base, "session.json"); session.Path() != want {
		t.Fatalf("SessionStore.Path() = %q, want %q", session.Path(), want)
	}
	if drafts.Dir() == session.Path() {
		t.Fatal("draft store and session store must not share an owner path")
	}
	if strings.HasPrefix(session.Path(), drafts.Dir()+string(filepath.Separator)) {
		t.Fatal("session.json must not live inside the drafts directory")
	}

	// A draft literally named "session" must still not touch session.json.
	store := NewDraftStore(base)
	if err := store.Save(DraftMeta{ID: "session", TabID: "t1"}, []byte("draft")); err != nil {
		t.Fatalf("Save: %v", err)
	}
	if _, err := os.Stat(session.Path()); !os.IsNotExist(err) {
		t.Fatalf("draft save must not create %s (err=%v)", session.Path(), err)
	}

	entries, err := os.ReadDir(base)
	if err != nil {
		t.Fatalf("read base dir: %v", err)
	}
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	if len(names) != 1 || names[0] != "drafts" {
		t.Fatalf("draft store wrote outside its own directory: %v", names)
	}
}

func TestDraftStoreSaveLoadListDelete(t *testing.T) {
	base := t.TempDir()
	store := NewDraftStore(base)

	content := []byte("# 未保存草稿\n\n第一段\r\n")
	if err := store.Save(DraftMeta{
		ID:              "draft-1",
		TabID:           "tab-a",
		FilePath:        "/tmp/notes/a.md",
		BaseDiskSHA256:  "abc123",
		UpdatedAtUnixMs: 1000,
	}, content); err != nil {
		t.Fatalf("Save: %v", err)
	}

	meta, got, err := store.Load("draft-1")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if !bytes.Equal(got, content) {
		t.Fatalf("content = %q, want %q", got, content)
	}
	if meta.ID != "draft-1" || meta.TabID != "tab-a" || meta.FilePath != "/tmp/notes/a.md" {
		t.Fatalf("unexpected meta %+v", meta)
	}
	if meta.BaseDiskSHA256 != "abc123" || meta.UpdatedAtUnixMs != 1000 {
		t.Fatalf("unexpected meta %+v", meta)
	}
	if meta.Size != int64(len(content)) {
		t.Fatalf("meta.Size = %d, want %d", meta.Size, len(content))
	}

	// Defaulted timestamp when the caller does not set one.
	if err := store.Save(DraftMeta{ID: "draft-auto"}, []byte("auto")); err != nil {
		t.Fatalf("Save: %v", err)
	}
	auto, _, err := store.Load("draft-auto")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if auto.UpdatedAtUnixMs <= 0 {
		t.Fatalf("expected a defaulted UpdatedAtUnixMs, got %d", auto.UpdatedAtUnixMs)
	}

	// List is newest-first.
	if err := store.Save(DraftMeta{ID: "draft-3", UpdatedAtUnixMs: 3000}, []byte("3")); err != nil {
		t.Fatalf("Save: %v", err)
	}
	if err := store.Save(DraftMeta{ID: "draft-2", UpdatedAtUnixMs: 2000}, []byte("2")); err != nil {
		t.Fatalf("Save: %v", err)
	}
	metas, err := store.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(metas) != 4 {
		t.Fatalf("List returned %d drafts, want 4 (%+v)", len(metas), metas)
	}
	order := ids(metas)
	if order[0] != "draft-auto" {
		t.Fatalf("List must be newest-first, got %v (draft-auto uses wall-clock time)", order)
	}
	index := func(id string) int {
		for i, got := range order {
			if got == id {
				return i
			}
		}
		t.Fatalf("List result %v is missing %q", order, id)
		return -1
	}
	if !(index("draft-3") < index("draft-2") && index("draft-2") < index("draft-1")) {
		t.Fatalf("explicit timestamps must order descending, got %v", order)
	}

	// List ignores .tmp fragments and stale foreign files.
	tmpFragment := filepath.Join(store.Dir(), ".inkpoint-123456.tmp")
	mustWriteFile(t, tmpFragment, []byte("junk"), 0o600)
	mustWriteFile(t, filepath.Join(store.Dir(), "notes.txt"), []byte("junk"), 0o600)
	metas, err = store.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(metas) != 4 {
		t.Fatalf("List must ignore temp/foreign files, got %v", ids(metas))
	}
	if err := os.Remove(tmpFragment); err != nil {
		t.Fatalf("remove fragment: %v", err)
	}

	// Delete removes both files and is idempotent.
	if err := store.Delete("draft-1"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, _, err := store.Load("draft-1"); err == nil {
		t.Fatal("Load after Delete must fail")
	}
	if err := store.Delete("draft-1"); err != nil {
		t.Fatalf("Delete must be idempotent, got %v", err)
	}
	if err := store.Delete("never-existed"); err != nil {
		t.Fatalf("Delete of unknown id must not fail, got %v", err)
	}

	requireNoTempLeftovers(t, store.Dir())
}

func TestDraftStoreRejectsInvalidIDs(t *testing.T) {
	store := NewDraftStore(t.TempDir())

	bad := []string{"", "..", ".", "../x", "a/b", `a\b`, "a..b", "a b", "café", "tab\tid", "a:b"}
	for _, id := range bad {
		t.Run(id, func(t *testing.T) {
			err := validateDraftID(id)
			requireErrIs(t, err, ErrInvalidDraftID)

			if err := store.Save(DraftMeta{ID: id}, []byte("x")); err == nil {
				t.Fatalf("Save(%q) must fail", id)
			}
			if _, _, err := store.Load(id); err == nil {
				t.Fatalf("Load(%q) must fail", id)
			}
			if err := store.Delete(id); err == nil {
				t.Fatalf("Delete(%q) must fail", id)
			}
		})
	}

	for _, id := range []string{"a", "A1", "draft-1", "a.b_c"} {
		if err := validateDraftID(id); err != nil {
			t.Fatalf("validateDraftID(%q) = %v, want nil", id, err)
		}
	}

	// Nothing may have escaped the drafts directory.
	entries, err := os.ReadDir(store.Dir())
	if err == nil && len(entries) != 0 {
		t.Fatalf("invalid IDs must not create files, found %d", len(entries))
	}
}

func TestDraftStorePruneExcept(t *testing.T) {
	store := NewDraftStore(t.TempDir())
	for _, id := range []string{"keep-1", "keep-2", "drop-1", "drop-2"} {
		if err := store.Save(DraftMeta{ID: id, UpdatedAtUnixMs: 10}, []byte("content-"+id)); err != nil {
			t.Fatalf("Save(%q): %v", id, err)
		}
	}
	// A half-written draft (content only, no meta) must also be pruned.
	mustWriteFile(t, filepath.Join(store.Dir(), "orphan.draft"), []byte("orphan"), 0o600)
	mustWriteFile(t, filepath.Join(store.Dir(), ".inkpoint-999.tmp"), []byte("junk"), 0o600)

	removed, err := store.PruneExcept(map[string]bool{"keep-1": true, "keep-2": true})
	if err != nil {
		t.Fatalf("PruneExcept: %v", err)
	}
	if removed != 3 {
		t.Fatalf("removed = %d, want 3 (drop-1, drop-2, orphan)", removed)
	}

	metas, err := store.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if got := ids(metas); len(got) != 2 || got[0] != "keep-1" || got[1] != "keep-2" {
		// Equal timestamps fall back to ID order, so this is deterministic.
		t.Fatalf("surviving drafts = %v, want [keep-1 keep-2]", got)
	}
	if _, err := os.Stat(filepath.Join(store.Dir(), "orphan.draft")); !os.IsNotExist(err) {
		t.Fatalf("orphan content must be pruned: %v", err)
	}
	requireNoTempLeftovers(t, store.Dir())

	// Pruning a non-existent store is a no-op.
	empty := NewDraftStore(t.TempDir())
	removed, err = empty.PruneExcept(nil)
	if err != nil || removed != 0 {
		t.Fatalf("PruneExcept on missing dir = (%d, %v), want (0, nil)", removed, err)
	}

	// A draft deleted between List and Prune is not fatal.
	removed, err = store.PruneExcept(nil)
	if err != nil {
		t.Fatalf("PruneExcept: %v", err)
	}
	if removed != 2 {
		t.Fatalf("second prune removed = %d, want 2", removed)
	}
}

func TestDraftStoreLoadMissing(t *testing.T) {
	store := NewDraftStore(t.TempDir())
	_, _, err := store.Load("absent")
	requireErrIs(t, err, ErrNotFound)
}

func TestDraftStoreListOnMissingDir(t *testing.T) {
	store := NewDraftStore(filepath.Join(t.TempDir(), "no-config"))
	metas, err := store.List()
	if err != nil {
		t.Fatalf("List on missing dir: %v", err)
	}
	if len(metas) != 0 {
		t.Fatalf("expected no drafts, got %+v", metas)
	}
	if _, err := os.Stat(store.Dir()); !os.IsNotExist(err) {
		t.Fatalf("List must not create the drafts directory: %v", err)
	}
}

// --- SessionStore ----------------------------------------------------------

func TestSessionStoreRoundTrip(t *testing.T) {
	base := t.TempDir()
	store := NewSessionStore(base)

	if _, exists, err := store.Load(); err != nil || exists {
		t.Fatalf("Load before first save = (exists=%v, err=%v), want (false, nil)", exists, err)
	}

	snap := SessionSnapshot{
		WorkspaceRoot: "/tmp/notes",
		SidebarOpen:   true,
		SidebarMode:   "outline",
		Window: &WindowBounds{
			X: 40, Y: 60, Width: 1200, Height: 800, Maximized: false,
		},
		Tabs: []TabSnapshot{
			{TabID: "tab-1", FilePath: "/tmp/notes/a.md", Title: "a.md", Active: true, ScrollY: 12.5, CaretOffset: 7, SourceMode: false, DraftID: "draft-1"},
			{TabID: "tab-2", FilePath: "/tmp/notes/b.md", Title: "b.md", SourceMode: true},
		},
		SavedAtUnixMs: 1735689600000,
	}
	if err := store.Save(snap); err != nil {
		t.Fatalf("Save: %v", err)
	}

	loaded, exists, err := store.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if !exists {
		t.Fatal("Load must report exists=true after Save")
	}
	if loaded.Version != tabSnapshotVersion {
		t.Fatalf("Version = %d, want %d", loaded.Version, tabSnapshotVersion)
	}
	snap.Version = tabSnapshotVersion
	if !reflect.DeepEqual(loaded, snap) {
		t.Fatalf("round trip mismatch:\n got %+v\nwant %+v", loaded, snap)
	}

	// Save must not create drafts content anywhere.
	entries, err := os.ReadDir(base)
	if err != nil {
		t.Fatalf("read base dir: %v", err)
	}
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	if len(names) != 1 || names[0] != "session.json" {
		t.Fatalf("session store wrote unexpected files: %v", names)
	}

	// Clear is idempotent.
	if err := store.Clear(); err != nil {
		t.Fatalf("Clear: %v", err)
	}
	if _, exists, err := store.Load(); err != nil || exists {
		t.Fatalf("Load after Clear = (exists=%v, err=%v), want (false, nil)", exists, err)
	}
	if err := store.Clear(); err != nil {
		t.Fatalf("Clear must be idempotent, got %v", err)
	}
}

func TestSessionStoreSaveCreatesConfigDir(t *testing.T) {
	base := filepath.Join(t.TempDir(), "nested", "config")
	store := NewSessionStore(base)

	if err := store.Save(SessionSnapshot{WorkspaceRoot: "/tmp"}); err != nil {
		t.Fatalf("Save: %v", err)
	}
	if _, err := os.Stat(store.Path()); err != nil {
		t.Fatalf("snapshot file missing: %v", err)
	}
	requireNoTempLeftovers(t, base)
}

func TestSessionStoreCorruptSnapshot(t *testing.T) {
	base := t.TempDir()
	store := NewSessionStore(base)
	mustWriteFile(t, store.Path(), []byte("{not json"), 0o644)

	if _, exists, err := store.Load(); err == nil {
		t.Fatalf("Load of corrupt snapshot must fail (exists=%v)", exists)
	}
}

func ids(metas []DraftMeta) []string {
	out := make([]string, 0, len(metas))
	for _, meta := range metas {
		out = append(out, meta.ID)
	}
	return out
}
