package workspace

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestTabManagerOpenNewDefaults(t *testing.T) {
	m := NewTabManager()
	first := m.OpenNew("")
	if first.ID != "tab-1" {
		t.Fatalf("first id = %q, want tab-1", first.ID)
	}
	if first.Title != DefaultNewTabTitle {
		t.Fatalf("title = %q, want %q", first.Title, DefaultNewTabTitle)
	}
	if m.ActiveID() != first.ID {
		t.Fatalf("active = %q, want %q", m.ActiveID(), first.ID)
	}
	second := m.OpenNew("草稿.md")
	if second.ID != "tab-2" {
		t.Fatalf("second id = %q, want tab-2", second.ID)
	}
	if m.Len() != 2 {
		t.Fatalf("len = %d, want 2", m.Len())
	}
	active, ok := m.Active()
	if !ok || active.ID != second.ID {
		t.Fatalf("active = %+v ok=%v, want %q", active, ok, second.ID)
	}
}

func TestTabManagerOpenFileDedupe(t *testing.T) {
	m := NewTabManager()
	tab, alreadyOpen := m.OpenFile(filepath.Join("docs", "a.md"))
	if alreadyOpen {
		t.Fatalf("first open reported alreadyOpen")
	}
	if tab.Title != "a.md" {
		t.Fatalf("title = %q, want a.md", tab.Title)
	}
	other := m.OpenNew("草稿.md")
	reopened, alreadyOpen := m.OpenFile(filepath.Join("docs", ".", "a.md"))
	if !alreadyOpen {
		t.Fatalf("second open did not report alreadyOpen")
	}
	if reopened.ID != tab.ID {
		t.Fatalf("reopened id = %q, want %q", reopened.ID, tab.ID)
	}
	if m.Len() != 2 {
		t.Fatalf("len = %d, want 2", m.Len())
	}
	if m.ActiveID() != tab.ID {
		t.Fatalf("active = %q, want reopened %q", m.ActiveID(), tab.ID)
	}
	if _, ok := m.Get(other.ID); !ok {
		t.Fatalf("other tab disappeared")
	}
}

// TestRequestCloseUsesTabIDNotActive pins invariant #10: the dirty check must
// look at the requested TabID, never at the active tab.
func TestRequestCloseUsesTabIDNotActive(t *testing.T) {
	m := NewTabManager()
	clean := m.OpenNew("clean.md")
	dirty := m.OpenNew("dirty.md")
	if err := m.SetDirty(dirty.ID, true); err != nil {
		t.Fatalf("SetDirty: %v", err)
	}
	if err := m.SetActive(clean.ID); err != nil {
		t.Fatalf("SetActive: %v", err)
	}

	decision, err := m.RequestClose(dirty.ID)
	if err != nil {
		t.Fatalf("RequestClose(dirty): %v", err)
	}
	if !decision.NeedsConfirm || decision.Allowed {
		t.Fatalf("dirty background tab: needsConfirm=%v allowed=%v, want true/false", decision.NeedsConfirm, decision.Allowed)
	}
	if decision.Tab.ID != dirty.ID {
		t.Fatalf("decision.Tab.ID = %q, want %q", decision.Tab.ID, dirty.ID)
	}
	if m.ActiveID() != clean.ID {
		t.Fatalf("RequestClose changed the active tab to %q", m.ActiveID())
	}

	// Active tab dirty, background tab clean: the background tab closes without
	// any confirmation.
	if err := m.SetDirty(clean.ID, true); err != nil {
		t.Fatalf("SetDirty(active): %v", err)
	}
	if err := m.SetDirty(dirty.ID, false); err != nil {
		t.Fatalf("SetDirty(background): %v", err)
	}
	decision, err = m.RequestClose(dirty.ID)
	if err != nil {
		t.Fatalf("RequestClose(clean background): %v", err)
	}
	if !decision.Allowed || decision.NeedsConfirm {
		t.Fatalf("clean background tab: allowed=%v needsConfirm=%v, want true/false", decision.Allowed, decision.NeedsConfirm)
	}

	if _, err := m.RequestClose(TabID("tab-999")); !errors.Is(err, ErrTabNotFound) {
		t.Fatalf("unknown tab err = %v, want ErrTabNotFound", err)
	}
}

func TestCloseConfirmedKeepsActiveForBackgroundTab(t *testing.T) {
	m := NewTabManager()
	a := m.OpenNew("a.md")
	b := m.OpenNew("b.md")
	c := m.OpenNew("c.md")
	if err := m.SetActive(b.ID); err != nil {
		t.Fatalf("SetActive: %v", err)
	}

	nextActive, ok := m.CloseConfirmed(a.ID)
	if !ok || nextActive != b.ID {
		t.Fatalf("closing background a: next=%q ok=%v, want %q/true", nextActive, ok, b.ID)
	}
	if m.Len() != 2 {
		t.Fatalf("len = %d, want 2", m.Len())
	}
	if _, found := m.Get(a.ID); found {
		t.Fatalf("a was not removed")
	}

	if err := m.SetActive(c.ID); err != nil {
		t.Fatalf("SetActive(c): %v", err)
	}
	if nextActive, _ := m.CloseConfirmed(b.ID); nextActive != c.ID {
		t.Fatalf("closing background b changed active to %q, want %q", nextActive, c.ID)
	}
}

func TestCloseConfirmedNeighbourSelection(t *testing.T) {
	m := NewTabManager()
	a := m.OpenNew("a.md")
	b := m.OpenNew("b.md")
	c := m.OpenNew("c.md")

	// Close the active middle tab: the right neighbour wins.
	if err := m.SetActive(b.ID); err != nil {
		t.Fatalf("SetActive(b): %v", err)
	}
	nextActive, ok := m.CloseConfirmed(b.ID)
	if !ok || nextActive != c.ID {
		t.Fatalf("after closing middle: next=%q ok=%v, want %q/true", nextActive, ok, c.ID)
	}

	// Close the active last tab: the left neighbour wins.
	nextActive, ok = m.CloseConfirmed(c.ID)
	if !ok || nextActive != a.ID {
		t.Fatalf("after closing last: next=%q ok=%v, want %q/true", nextActive, ok, a.ID)
	}

	// Closing the final tab succeeds (the tab really was removed) while leaving
	// nothing active: nextActive is "" and ok reports the removal.
	nextActive, ok = m.CloseConfirmed(a.ID)
	if !ok || nextActive != "" {
		t.Fatalf("after closing all: next=%q ok=%v, want \"\"/true", nextActive, ok)
	}
	if m.Len() != 0 || m.ActiveID() != "" {
		t.Fatalf("manager not empty: len=%d active=%q", m.Len(), m.ActiveID())
	}
}

func TestTabManagerReorder(t *testing.T) {
	m := NewTabManager()
	a := m.OpenNew("a.md")
	b := m.OpenNew("b.md")
	c := m.OpenNew("c.md")

	if err := m.Reorder(c.ID, 0); err != nil {
		t.Fatalf("Reorder: %v", err)
	}
	if got := tabIDs(m.List()); fmt.Sprint(got) != fmt.Sprint([]TabID{c.ID, a.ID, b.ID}) {
		t.Fatalf("order = %v", got)
	}
	if err := m.Reorder(a.ID, 2); err != nil {
		t.Fatalf("Reorder: %v", err)
	}
	if got := tabIDs(m.List()); fmt.Sprint(got) != fmt.Sprint([]TabID{c.ID, b.ID, a.ID}) {
		t.Fatalf("order = %v", got)
	}
	if err := m.Reorder(a.ID, 5); !errors.Is(err, ErrInvalidIndex) {
		t.Fatalf("out of range err = %v, want ErrInvalidIndex", err)
	}
	if err := m.Reorder(a.ID, -1); !errors.Is(err, ErrInvalidIndex) {
		t.Fatalf("negative index err = %v, want ErrInvalidIndex", err)
	}
	if err := m.Reorder(TabID("nope"), 0); !errors.Is(err, ErrTabNotFound) {
		t.Fatalf("unknown tab err = %v, want ErrTabNotFound", err)
	}
}

func tabIDs(tabs []TabMeta) []TabID {
	ids := make([]TabID, len(tabs))
	for i := range tabs {
		ids[i] = tabs[i].ID
	}
	return ids
}

func TestDisplayTitlesDisambiguation(t *testing.T) {
	m := NewTabManager()
	first, _ := m.OpenFile(filepath.Join("a", "README.md"))
	second, _ := m.OpenFile(filepath.Join("b", "README.md"))
	notes, _ := m.OpenFile("notes.md")

	titles := m.DisplayTitles()
	if titles[first.ID] != "a/README.md" {
		t.Fatalf("first title = %q, want a/README.md", titles[first.ID])
	}
	if titles[second.ID] != "b/README.md" {
		t.Fatalf("second title = %q, want b/README.md", titles[second.ID])
	}
	if titles[notes.ID] != "notes.md" {
		t.Fatalf("unique title = %q, want notes.md", titles[notes.ID])
	}
	if len(titles) != 3 {
		t.Fatalf("len(titles) = %d, want 3", len(titles))
	}

	// Deeper collisions only grow the suffix as far as needed.
	deep := NewTabManager()
	x, _ := deep.OpenFile(filepath.Join("pkg", "x", "doc.md"))
	y, _ := deep.OpenFile(filepath.Join("y", "doc.md"))
	deepTitles := deep.DisplayTitles()
	if deepTitles[x.ID] != "x/doc.md" || deepTitles[y.ID] != "y/doc.md" {
		t.Fatalf("deep titles = %v", deepTitles)
	}
}

func TestSetSourceModeIncrementsModeGen(t *testing.T) {
	m := NewTabManager()
	tab := m.OpenNew("a.md")
	if tab.ModeGen != 0 {
		t.Fatalf("initial ModeGen = %d, want 0", tab.ModeGen)
	}
	gen1, err := m.SetSourceMode(tab.ID, true)
	if err != nil {
		t.Fatalf("SetSourceMode: %v", err)
	}
	gen2, err := m.SetSourceMode(tab.ID, true)
	if err != nil {
		t.Fatalf("SetSourceMode: %v", err)
	}
	gen3, err := m.SetSourceMode(tab.ID, false)
	if err != nil {
		t.Fatalf("SetSourceMode: %v", err)
	}
	if !(gen1 < gen2 && gen2 < gen3) {
		t.Fatalf("ModeGen not increasing: %d %d %d", gen1, gen2, gen3)
	}
	meta, _ := m.Get(tab.ID)
	if meta.SourceMode {
		t.Fatalf("SourceMode = true, want false")
	}
	if meta.ModeGen != gen3 {
		t.Fatalf("stored ModeGen = %d, want %d", meta.ModeGen, gen3)
	}
	if _, err := m.SetSourceMode(TabID("nope"), true); !errors.Is(err, ErrTabNotFound) {
		t.Fatalf("unknown tab err = %v, want ErrTabNotFound", err)
	}
}

func TestTabManagerSettersAndPath(t *testing.T) {
	m := NewTabManager()
	tab := m.OpenNew("")
	if err := m.SetPath(tab.ID, filepath.Join("docs", "b.md"), ""); err != nil {
		t.Fatalf("SetPath: %v", err)
	}
	meta, _ := m.Get(tab.ID)
	if meta.FilePath != filepath.Join("docs", "b.md") {
		t.Fatalf("FilePath = %q", meta.FilePath)
	}
	if meta.Title != "b.md" {
		t.Fatalf("derived Title = %q, want b.md", meta.Title)
	}
	if err := m.SetMissingOnDisk(tab.ID, true); err != nil {
		t.Fatalf("SetMissingOnDisk: %v", err)
	}
	meta, _ = m.Get(tab.ID)
	if !meta.MissingOnDisk {
		t.Fatalf("MissingOnDisk = false, want true")
	}
	if err := m.SetDirty(TabID("nope"), true); !errors.Is(err, ErrTabNotFound) {
		t.Fatalf("SetDirty unknown err = %v, want ErrTabNotFound", err)
	}
	if err := m.SetActive(TabID("nope")); !errors.Is(err, ErrTabNotFound) {
		t.Fatalf("SetActive unknown err = %v, want ErrTabNotFound", err)
	}
}

func buildScanFixture(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	mustWrite(t, filepath.Join(root, "A.md"), "# A")
	mustWrite(t, filepath.Join(root, "b.md"), "# b")
	mustWrite(t, filepath.Join(root, "notes.txt"), "text")
	mustWrite(t, filepath.Join(root, ".hidden.md"), "# hidden")
	mustWrite(t, filepath.Join(root, ".git", "config"), "[core]")
	mustWrite(t, filepath.Join(root, "node_modules", "pkg", "index.js"), "module")
	mustWrite(t, filepath.Join(root, "zdir", "deep", "inner.md"), "# inner")
	mustWrite(t, filepath.Join(root, "adir", "a1.md"), "# a1")
	if err := os.MkdirAll(filepath.Join(root, "emptydir"), 0o755); err != nil {
		t.Fatalf("mkdir emptydir: %v", err)
	}
	return root
}

func mustWrite(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestScanTreeSortingAndFiltering(t *testing.T) {
	root := buildScanFixture(t)
	tree, err := ScanTree(root, ScanOptions{})
	if err != nil {
		t.Fatalf("ScanTree: %v", err)
	}
	if tree.Depth != 0 || !tree.IsDir {
		t.Fatalf("root node = %+v", tree)
	}
	names := childNames(tree)
	want := []string{"adir", "emptydir", "zdir", "A.md", "b.md", "notes.txt"}
	if fmt.Sprint(names) != fmt.Sprint(want) {
		t.Fatalf("children = %v, want %v", names, want)
	}
	if !tree.Children[3].IsMarkdown {
		t.Fatalf("A.md not marked as markdown")
	}
	if tree.Children[5].IsMarkdown {
		t.Fatalf("notes.txt marked as markdown")
	}
	if depth := tree.Children[3].Depth; depth != 1 {
		t.Fatalf("child depth = %d, want 1", depth)
	}
	if rel := tree.Children[3].RelPath; rel != "A.md" {
		t.Fatalf("child relPath = %q", rel)
	}

	hiddenTree, err := ScanTree(root, ScanOptions{IncludeHidden: true})
	if err != nil {
		t.Fatalf("ScanTree(hidden): %v", err)
	}
	names = childNames(hiddenTree)
	// .git and node_modules stay ignored even when hidden entries are included.
	want = []string{"adir", "emptydir", "zdir", ".hidden.md", "A.md", "b.md", "notes.txt"}
	if fmt.Sprint(names) != fmt.Sprint(want) {
		t.Fatalf("hidden children = %v, want %v", names, want)
	}
	for _, name := range names {
		if name == ".git" || name == "node_modules" {
			t.Fatalf("%q must stay ignored even with IncludeHidden", name)
		}
	}

	shallow, err := ScanTree(root, ScanOptions{MaxDepth: 1})
	if err != nil {
		t.Fatalf("ScanTree(MaxDepth=1): %v", err)
	}
	for _, child := range shallow.Children {
		if len(child.Children) != 0 {
			t.Fatalf("MaxDepth=1 scanned %q children", child.Name)
		}
	}

	custom, err := ScanTree(root, ScanOptions{IgnoreNames: map[string]bool{"zdir": true, "NOTES.txt": true}})
	if err != nil {
		t.Fatalf("ScanTree(custom ignore): %v", err)
	}
	names = childNames(custom)
	want = []string{"adir", "emptydir", "A.md", "b.md"}
	if fmt.Sprint(names) != fmt.Sprint(want) {
		t.Fatalf("custom ignore children = %v, want %v", names, want)
	}
}

func childNames(node *TreeNode) []string {
	names := make([]string, 0, len(node.Children))
	for _, child := range node.Children {
		names = append(names, child.Name)
	}
	return names
}

func TestScanTreeMarkdownOnly(t *testing.T) {
	root := buildScanFixture(t)
	tree, err := ScanTree(root, ScanOptions{MarkdownOnly: true})
	if err != nil {
		t.Fatalf("ScanTree: %v", err)
	}
	names := childNames(tree)
	want := []string{"adir", "zdir", "A.md", "b.md"}
	if fmt.Sprint(names) != fmt.Sprint(want) {
		t.Fatalf("markdown-only children = %v, want %v", names, want)
	}
	for _, child := range tree.Children {
		if child.Name == "zdir" {
			if len(child.Children) != 1 || child.Children[0].Name != "deep" {
				t.Fatalf("zdir children = %v", childNames(child))
			}
			deep := child.Children[0]
			if len(deep.Children) != 1 || deep.Children[0].Path == "" {
				t.Fatalf("deep children = %v", childNames(deep))
			}
		}
	}

	kept, err := ScanTree(root, ScanOptions{MarkdownOnly: true, KeepEmptyDirs: true})
	if err != nil {
		t.Fatalf("ScanTree(KeepEmptyDirs): %v", err)
	}
	names = childNames(kept)
	want = []string{"adir", "emptydir", "zdir", "A.md", "b.md"}
	if fmt.Sprint(names) != fmt.Sprint(want) {
		t.Fatalf("keep-empty children = %v, want %v", names, want)
	}
}

func TestScanTreeSymlinks(t *testing.T) {
	outside := t.TempDir()
	mustWrite(t, filepath.Join(outside, "secret.md"), "# secret")

	root := t.TempDir()
	mustWrite(t, filepath.Join(root, "real.md"), "# real")
	if err := os.Symlink(filepath.Join(outside, "secret.md"), filepath.Join(root, "escape.md")); err != nil {
		t.Fatalf("symlink escape: %v", err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "escapedir")); err != nil {
		t.Fatalf("symlink escapedir: %v", err)
	}
	if err := os.Symlink(root, filepath.Join(root, "loop")); err != nil {
		t.Fatalf("symlink loop: %v", err)
	}
	if err := os.Symlink(filepath.Join(root, "real.md"), filepath.Join(root, "alias.md")); err != nil {
		t.Fatalf("symlink alias: %v", err)
	}

	tree, err := ScanTree(root, ScanOptions{})
	if err != nil {
		t.Fatalf("ScanTree must not fail on symlinks: %v", err)
	}
	names := childNames(tree)
	want := []string{"alias.md", "real.md"}
	if fmt.Sprint(names) != fmt.Sprint(want) {
		t.Fatalf("symlink children = %v, want %v", names, want)
	}
	if !tree.Children[0].IsMarkdown || tree.Children[0].IsDir {
		t.Fatalf("alias.md should be a markdown file: %+v", tree.Children[0])
	}
}

func buildGuidesFixture(t *testing.T) *TreeNode {
	t.Helper()
	root := t.TempDir()
	mustWrite(t, filepath.Join(root, "dir1", "sub", "c.md"), "# c")
	mustWrite(t, filepath.Join(root, "dir2", "d.md"), "# d")
	mustWrite(t, filepath.Join(root, "a.md"), "# a")
	tree, err := ScanTree(root, ScanOptions{})
	if err != nil {
		t.Fatalf("ScanTree: %v", err)
	}
	return tree
}

func TestFlattenVisibleGuides(t *testing.T) {
	tree := buildGuidesFixture(t)
	dir1 := tree.Children[0]
	if dir1.Name != "dir1" {
		t.Fatalf("first child = %q, want dir1", dir1.Name)
	}
	sub := dir1.Children[0]
	if sub.Name != "sub" {
		t.Fatalf("dir1 first child = %q, want sub", sub.Name)
	}

	expanded := map[string]bool{
		dir1.Path: true,
		sub.Path:  true,
	}
	rows := FlattenVisible(tree, expanded)
	if len(rows) != 6 {
		t.Fatalf("rows = %d, want 6: %v", len(rows), rowNames(rows))
	}
	wantNames := []string{filepath.Base(tree.Path), "dir1", "sub", "c.md", "dir2", "a.md"}
	if fmt.Sprint(rowNames(rows)) != fmt.Sprint(wantNames) {
		t.Fatalf("row names = %v, want %v", rowNames(rows), wantNames)
	}

	type guideCase struct {
		depth  int
		isLast bool
		guides []bool
	}
	want := []guideCase{
		{depth: 0, isLast: true, guides: []bool{}},
		{depth: 1, isLast: false, guides: []bool{false}},
		{depth: 2, isLast: true, guides: []bool{false, true}},
		{depth: 3, isLast: true, guides: []bool{false, true, false}},
		{depth: 1, isLast: false, guides: []bool{false}},
		{depth: 1, isLast: true, guides: []bool{false}},
	}
	for i, row := range rows {
		if row.Depth != want[i].depth {
			t.Fatalf("row %d depth = %d, want %d", i, row.Depth, want[i].depth)
		}
		if row.IsLast != want[i].isLast {
			t.Fatalf("row %d isLast = %v, want %v", i, row.IsLast, want[i].isLast)
		}
		if len(row.Guides) != row.Depth {
			t.Fatalf("row %d guides len = %d, want %d", i, len(row.Guides), row.Depth)
		}
		if fmt.Sprint(row.Guides) != fmt.Sprint(want[i].guides) {
			t.Fatalf("row %d guides = %v, want %v", i, row.Guides, want[i].guides)
		}
	}

	// Collapsed tree: only the root and its direct children are visible.
	collapsed := FlattenVisible(tree, nil)
	if len(collapsed) != 4 {
		t.Fatalf("collapsed rows = %v", rowNames(collapsed))
	}

	// A node's own Expanded flag is honoured too.
	dir2 := tree.Children[1]
	dir2.Expanded = true
	rows = FlattenVisible(tree, map[string]bool{})
	if len(rows) != 5 {
		t.Fatalf("Expanded flag rows = %v", rowNames(rows))
	}

	if FlattenVisible(nil, nil) != nil {
		t.Fatalf("FlattenVisible(nil) must be nil")
	}
}

func rowNames(rows []FlatTreeRow) []string {
	names := make([]string, 0, len(rows))
	for _, row := range rows {
		names = append(names, row.Node.Name)
	}
	return names
}

func TestTreeCRUDRoundTrip(t *testing.T) {
	root := t.TempDir()
	filePath, err := CreateFile(root, filepath.Join("notes", "a.md"), []byte("# hello"))
	if err != nil {
		t.Fatalf("CreateFile: %v", err)
	}
	if filePath != filepath.Join(root, "notes", "a.md") {
		t.Fatalf("CreateFile path = %q", filePath)
	}
	data, err := os.ReadFile(filePath)
	if err != nil || string(data) != "# hello" {
		t.Fatalf("created file content = %q err=%v", data, err)
	}

	dirPath, err := CreateDir(root, "assets/img")
	if err != nil {
		t.Fatalf("CreateDir: %v", err)
	}
	if dirPath != filepath.Join(root, "assets", "img") {
		t.Fatalf("CreateDir path = %q", dirPath)
	}

	renamed, err := RenamePath(root, filepath.Join("notes", "a.md"), filepath.Join("notes", "b.md"))
	if err != nil {
		t.Fatalf("RenamePath: %v", err)
	}
	if renamed != filepath.Join(root, "notes", "b.md") {
		t.Fatalf("RenamePath = %q", renamed)
	}
	if _, err := os.Stat(filepath.Join(root, "notes", "a.md")); !os.IsNotExist(err) {
		t.Fatalf("old path still exists")
	}

	moved, err := RenamePath(root, filepath.Join("notes", "b.md"), filepath.Join("assets", "img", "c.md"))
	if err != nil {
		t.Fatalf("RenamePath (cross dir): %v", err)
	}
	if moved != filepath.Join(root, "assets", "img", "c.md") {
		t.Fatalf("cross-dir rename = %q", moved)
	}

	if err := DeletePath(root, filepath.Join("assets", "img", "c.md")); err != nil {
		t.Fatalf("DeletePath file: %v", err)
	}
	if err := DeletePath(root, "assets"); err != nil {
		t.Fatalf("DeletePath dir: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "assets")); !os.IsNotExist(err) {
		t.Fatalf("assets still exists")
	}
}

func TestTreeCRUDErrors(t *testing.T) {
	root := t.TempDir()
	if _, err := CreateFile(root, "a.md", []byte("a")); err != nil {
		t.Fatalf("CreateFile: %v", err)
	}
	if _, err := CreateFile(root, "a.md", []byte("b")); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("duplicate CreateFile err = %v, want ErrAlreadyExists", err)
	}
	if _, err := os.Stat(filepath.Join(root, "a.md")); err != nil {
		t.Fatalf("duplicate CreateFile removed the original: %v", err)
	}
	if _, err := CreateDir(root, "a.md"); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("CreateDir on file err = %v, want ErrAlreadyExists", err)
	}
	if _, err := CreateFile(root, "z.md", []byte("z")); err != nil {
		t.Fatalf("CreateFile z: %v", err)
	}
	if _, err := RenamePath(root, "z.md", "a.md"); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("RenamePath onto existing err = %v, want ErrAlreadyExists", err)
	}
	if _, err := RenamePath(root, filepath.Join("missing.md"), "b.md"); err == nil {
		t.Fatalf("RenamePath of missing source must fail")
	}

	climb := filepath.Join("..", "escape.md")
	if _, err := CreateFile(root, climb, nil); !errors.Is(err, ErrOutsideRoot) {
		t.Fatalf("climbing CreateFile err = %v, want ErrOutsideRoot", err)
	}
	if _, err := CreateDir(root, filepath.Join("..", "escape-dir")); !errors.Is(err, ErrOutsideRoot) {
		t.Fatalf("climbing CreateDir err = %v, want ErrOutsideRoot", err)
	}
	if _, err := CreateFile(root, filepath.Join(string(filepath.Separator), "tmp", "inkpoint-escape.md"), nil); !errors.Is(err, ErrOutsideRoot) {
		t.Fatalf("absolute CreateFile err = %v, want ErrOutsideRoot", err)
	}
	if err := DeletePath(root, filepath.Join("..", "escape.md")); !errors.Is(err, ErrOutsideRoot) {
		t.Fatalf("climbing DeletePath err = %v, want ErrOutsideRoot", err)
	}

	if err := DeletePath(root, ""); !errors.Is(err, ErrRootOperation) {
		t.Fatalf("DeletePath(root) err = %v, want ErrRootOperation", err)
	}
	if err := DeletePath(root, "."); !errors.Is(err, ErrRootOperation) {
		t.Fatalf("DeletePath(.) err = %v, want ErrRootOperation", err)
	}
	if _, err := RenamePath(root, ".", "x"); !errors.Is(err, ErrRootOperation) {
		t.Fatalf("RenamePath(root) err = %v, want ErrRootOperation", err)
	}
	if err := DeletePath(root, "missing.md"); err == nil {
		t.Fatalf("DeletePath of missing path must fail")
	}
	if _, err := CreateFile("", "a.md", nil); err == nil {
		t.Fatalf("CreateFile with empty root must fail")
	}
}

func TestTreeCRUDSymlinkEscape(t *testing.T) {
	outside := t.TempDir()
	root := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
		t.Fatalf("symlink: %v", err)
	}
	if _, err := CreateFile(root, filepath.Join("link", "evil.md"), nil); !errors.Is(err, ErrSymlinkEscape) {
		t.Fatalf("CreateFile through escaping symlink err = %v, want ErrSymlinkEscape", err)
	}
	if _, err := CreateDir(root, filepath.Join("link", "evildir")); !errors.Is(err, ErrSymlinkEscape) {
		t.Fatalf("CreateDir through escaping symlink err = %v, want ErrSymlinkEscape", err)
	}
	if err := DeletePath(root, "link"); !errors.Is(err, ErrSymlinkEscape) {
		t.Fatalf("DeletePath on escaping symlink err = %v, want ErrSymlinkEscape", err)
	}
	if _, err := os.Stat(filepath.Join(outside, "evil.md")); !os.IsNotExist(err) {
		t.Fatalf("escaping CreateFile wrote outside the root")
	}
}

func TestRecentFiles(t *testing.T) {
	root := t.TempDir()
	first := filepath.Join(root, "a.md")
	second := filepath.Join(root, "b.md")
	third := filepath.Join(root, "c.md")
	fourth := filepath.Join(root, "d.md")
	for _, path := range []string{first, second, third, fourth} {
		mustWrite(t, path, "x")
	}

	r := NewRecentFiles(3)
	r.Add(first)
	r.Add(second)
	r.Add(third)
	if got := r.Items(); fmt.Sprint(got) != fmt.Sprint([]string{third, second, first}) {
		t.Fatalf("items = %v", got)
	}

	// Re-adding moves to the front instead of duplicating.
	r.Add(second)
	if got := r.Items(); fmt.Sprint(got) != fmt.Sprint([]string{second, third, first}) || len(got) != 3 {
		t.Fatalf("after re-add items = %v", got)
	}

	// Capacity truncation drops the oldest entry.
	r.Add(fourth)
	if got := r.Items(); fmt.Sprint(got) != fmt.Sprint([]string{fourth, second, third}) {
		t.Fatalf("after truncate items = %v", got)
	}

	// Duplicate spellings collapse onto the canonical path.
	dup := NewRecentFiles(10)
	dup.Add(filepath.Join(root, ".", "a.md"))
	dup.Add(first)
	if got := dup.Items(); len(got) != 1 {
		t.Fatalf("dedupe items = %v", got)
	}

	// PruneMissing drops entries that no longer exist on disk.
	pruned := NewRecentFiles(10)
	pruned.Add(first)
	pruned.Add(filepath.Join(root, "gone.md"))
	pruned.PruneMissing()
	if got := pruned.Items(); fmt.Sprint(got) != fmt.Sprint([]string{first}) {
		t.Fatalf("prune items = %v", got)
	}

	// Remove / Clear.
	pruned.Remove(first)
	if len(pruned.Items()) != 0 {
		t.Fatalf("remove failed: %v", pruned.Items())
	}
	r.Clear()
	if len(r.Items()) != 0 {
		t.Fatalf("clear failed: %v", r.Items())
	}

	if NewRecentFiles(0).max != DefaultRecentFilesMax {
		t.Fatalf("NewRecentFiles(0) max = %d", NewRecentFiles(0).max)
	}
}

func TestRecentFilesJSONRoundTrip(t *testing.T) {
	root := t.TempDir()
	first := filepath.Join(root, "a.md")
	second := filepath.Join(root, "b.md")
	mustWrite(t, first, "x")
	mustWrite(t, second, "y")

	source := NewRecentFiles(5)
	source.Add(first)
	source.Add(second)
	data, err := json.Marshal(source)
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}

	target := NewRecentFiles(5)
	if err := json.Unmarshal(data, target); err != nil {
		t.Fatalf("Unmarshal: %v", err)
	}
	if got := target.Items(); fmt.Sprint(got) != fmt.Sprint([]string{second, first}) {
		t.Fatalf("round trip items = %v", got)
	}
	if target.max != 5 {
		t.Fatalf("round trip max = %d, want 5", target.max)
	}

	// A bare array is accepted as well.
	arrayTarget := NewRecentFiles(7)
	if err := json.Unmarshal([]byte(`["`+first+`"]`), arrayTarget); err != nil {
		t.Fatalf("Unmarshal array: %v", err)
	}
	if got := arrayTarget.Items(); fmt.Sprint(got) != fmt.Sprint([]string{first}) {
		t.Fatalf("array items = %v", got)
	}
	if arrayTarget.max != 7 {
		t.Fatalf("array max = %d, want 7", arrayTarget.max)
	}

	if err := json.Unmarshal([]byte("42"), NewRecentFiles(3)); err == nil {
		t.Fatalf("Unmarshal of a number must fail")
	}
}

func TestClassifyDrop(t *testing.T) {
	cases := []struct {
		name      string
		paths     []string
		action    DropAction
		wantPaths []string
	}{
		{name: "single markdown", paths: []string{"notes/a.md"}, action: DropOpenMarkdown, wantPaths: []string{"notes/a.md"}},
		{name: "multi markdown", paths: []string{"a.md", "b.markdown", "c.mkd", "d.mdown"}, action: DropOpenMarkdown, wantPaths: []string{"a.md", "b.markdown", "c.mkd", "d.mdown"}},
		{name: "upper case markdown", paths: []string{"README.MD"}, action: DropOpenMarkdown, wantPaths: []string{"README.MD"}},
		{name: "single image", paths: []string{"img/photo.png"}, action: DropInsertImage, wantPaths: []string{"img/photo.png"}},
		{name: "multi image", paths: []string{"a.PNG", "b.jpeg", "c.svg", "d.webp", "e.avif"}, action: DropInsertImage, wantPaths: []string{"a.PNG", "b.jpeg", "c.svg", "d.webp", "e.avif"}},
		{name: "empty", paths: nil, action: DropReject},
		{name: "blank entries only", paths: []string{"", "  "}, action: DropReject},
		{name: "mixed markdown and image", paths: []string{"a.md", "b.png"}, action: DropReject},
		{name: "unknown extension", paths: []string{"a.txt"}, action: DropReject},
		{name: "one unknown among markdown", paths: []string{"a.md", "setup.zip"}, action: DropReject},
		{name: "no extension", paths: []string{"Makefile"}, action: DropReject},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ClassifyDrop(tc.paths)
			if got.Action != tc.action {
				t.Fatalf("action = %v (%s), want %v; decision=%+v", got.Action, got.Action, tc.action, got)
			}
			if tc.action == DropReject {
				if got.Reason == "" {
					t.Fatalf("reject decision has no reason")
				}
				if len(got.Paths) != 0 {
					t.Fatalf("reject decision carries accepted paths: %v", got.Paths)
				}
			}
			if tc.wantPaths != nil {
				if fmt.Sprint(got.Paths) != fmt.Sprint(tc.wantPaths) {
					t.Fatalf("paths = %v, want %v", got.Paths, tc.wantPaths)
				}
			}
		})
	}

	mixed := ClassifyDrop([]string{"a.md", "b.png"})
	if fmt.Sprint(mixed.Rejected) != fmt.Sprint([]string{"a.md", "b.png"}) {
		t.Fatalf("mixed rejected = %v", mixed.Rejected)
	}
	unsupported := ClassifyDrop([]string{"a.md", "b.zip"})
	if fmt.Sprint(unsupported.Rejected) != fmt.Sprint([]string{"a.md", "b.zip"}) {
		t.Fatalf("unsupported rejected = %v", unsupported.Rejected)
	}
}

func TestImageAndMarkdownDetection(t *testing.T) {
	markdown := []string{"a.md", "b.MARKDOWN", "c.Mdown", "d.mkd", "/x/y/FILE.MD"}
	for _, path := range markdown {
		if !IsMarkdownFile(path) {
			t.Fatalf("%q not detected as markdown", path)
		}
	}
	for _, path := range []string{"a.txt", "a.mdx", "md", "a.md.bak"} {
		if IsMarkdownFile(path) {
			t.Fatalf("%q wrongly detected as markdown", path)
		}
	}
	images := []string{"a.png", "b.JPG", "c.jpeg", "d.gif", "e.webp", "f.svg", "g.bmp", "h.AVIF"}
	for _, path := range images {
		if !IsImageFile(path) {
			t.Fatalf("%q not detected as image", path)
		}
	}
	for _, path := range []string{"a.tiff", "a.heic", "a.png.txt"} {
		if IsImageFile(path) {
			t.Fatalf("%q wrongly detected as image", path)
		}
	}
}

func TestOpenFileQueueConcurrentEnqueueAndDrain(t *testing.T) {
	q := NewOpenFileQueue()
	const workers = 8
	const perWorker = 25
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := 0; i < perWorker; i++ {
				q.Enqueue(fmt.Sprintf("/tmp/inkpoint-q/%d-%d.md", worker, i))
				// The same shared paths are enqueued by every goroutine.
				q.Enqueue(fmt.Sprintf("/tmp/inkpoint-q/shared-%d.md", i))
			}
		}(w)
	}
	wg.Wait()

	wantLen := workers*perWorker + perWorker
	if q.Len() != wantLen {
		t.Fatalf("len = %d, want %d", q.Len(), wantLen)
	}
	head, ok := q.Peek()
	if !ok || head == "" {
		t.Fatalf("Peek = %q ok=%v", head, ok)
	}
	drained := q.Drain()
	if len(drained) != wantLen {
		t.Fatalf("drained = %d, want %d", len(drained), wantLen)
	}
	seen := make(map[string]bool, len(drained))
	for _, path := range drained {
		if seen[path] {
			t.Fatalf("duplicate queued path %q", path)
		}
		seen[path] = true
	}
	if q.Len() != 0 {
		t.Fatalf("queue not empty after Drain: %d", q.Len())
	}
	if _, ok := q.Peek(); ok {
		t.Fatalf("Peek on empty queue returned ok")
	}
}

func TestOpenFileQueueFIFOAndDedupe(t *testing.T) {
	q := NewOpenFileQueue()
	if added := q.Enqueue("/tmp/inkpoint-q/a.md", "/tmp/inkpoint-q/./a.md", "", "  "); added != 1 {
		t.Fatalf("added = %d, want 1", added)
	}
	if added := q.Enqueue("/tmp/inkpoint-q/b.md", "/tmp/inkpoint-q/c.md"); added != 2 {
		t.Fatalf("added = %d, want 2", added)
	}
	if added := q.Enqueue("/tmp/inkpoint-q/b.md"); added != 0 {
		t.Fatalf("re-add added = %d, want 0", added)
	}
	got := q.Drain()
	want := []string{"/tmp/inkpoint-q/a.md", "/tmp/inkpoint-q/b.md", "/tmp/inkpoint-q/c.md"}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("drain = %v, want %v", got, want)
	}
	// After draining, the same path may be queued again.
	if added := q.Enqueue("/tmp/inkpoint-q/a.md"); added != 1 {
		t.Fatalf("re-enqueue after drain added = %d, want 1", added)
	}
}

func TestOverlayStack(t *testing.T) {
	var stack OverlayStack
	stack.Push(OverlayFind)
	stack.Push(OverlayReplace)
	if top, ok := stack.Top(); !ok || top != OverlayReplace {
		t.Fatalf("top = %q ok=%v", top, ok)
	}
	if stack.Len() != 2 || !stack.Contains(OverlayFind) {
		t.Fatalf("stack state = %v", stack.List())
	}

	// Re-pushing an open overlay moves it to the top without duplicating.
	stack.Push(OverlayFind)
	if stack.Len() != 2 {
		t.Fatalf("duplicate push changed len: %v", stack.List())
	}
	if top, _ := stack.Top(); top != OverlayFind {
		t.Fatalf("after re-push top = %q, want find", top)
	}
	if fmt.Sprint(stack.List()) != fmt.Sprint([]OverlayID{OverlayReplace, OverlayFind}) {
		t.Fatalf("list = %v", stack.List())
	}

	// inputConsumed == true: the focused input ate the Escape, nothing closes.
	closed, handled := stack.HandleEscape(true)
	if handled != true || closed != "" {
		t.Fatalf("consumed escape: closed=%q handled=%v, want \"\"/true", closed, handled)
	}
	if stack.Len() != 2 {
		t.Fatalf("consumed escape closed an overlay: %v", stack.List())
	}

	// Escape pops only the top overlay.
	closed, handled = stack.HandleEscape(false)
	if !handled || closed != OverlayFind {
		t.Fatalf("escape: closed=%q handled=%v, want find/true", closed, handled)
	}
	if stack.Len() != 1 || stack.Contains(OverlayFind) {
		t.Fatalf("after escape stack = %v", stack.List())
	}

	closed, handled = stack.HandleEscape(false)
	if !handled || closed != OverlayReplace || stack.Len() != 0 {
		t.Fatalf("second escape: closed=%q handled=%v len=%d", closed, handled, stack.Len())
	}

	// Empty stack: nothing handled.
	closed, handled = stack.HandleEscape(false)
	if handled || closed != "" {
		t.Fatalf("empty stack escape: closed=%q handled=%v, want \"\"/false", closed, handled)
	}

	stack.Push(OverlaySettings)
	stack.Push(OverlayDialog)
	if removed := stack.Remove(OverlaySettings); !removed {
		t.Fatalf("Remove returned false")
	}
	if removed := stack.Remove(OverlaySettings); removed {
		t.Fatalf("Remove returned true for absent overlay")
	}
	if fmt.Sprint(stack.List()) != fmt.Sprint([]OverlayID{OverlayDialog}) {
		t.Fatalf("list = %v", stack.List())
	}
	stack.Push("")
	if stack.Len() != 1 {
		t.Fatalf("empty overlay ID was pushed: %v", stack.List())
	}
	stack.Clear()
	if stack.Len() != 0 {
		t.Fatalf("Clear left %v", stack.List())
	}
}

func TestTabManagerCustomIDGenerator(t *testing.T) {
	var counter int
	m := NewTabManager(func() TabID {
		counter++
		return TabID(fmt.Sprintf("custom-%d", counter))
	})
	tab := m.OpenNew("a.md")
	if tab.ID != "custom-1" {
		t.Fatalf("id = %q, want custom-1", tab.ID)
	}

	// A generator that keeps returning the same ID must not corrupt the manager.
	stuck := NewTabManager(func() TabID { return "same" })
	first := stuck.OpenNew("a.md")
	second := stuck.OpenNew("b.md")
	if first.ID == second.ID {
		t.Fatalf("stuck generator produced duplicate IDs %q", first.ID)
	}
	if stuck.Len() != 2 {
		t.Fatalf("len = %d, want 2", stuck.Len())
	}
}

func TestDropActionString(t *testing.T) {
	if got := DropReject.String(); got != "reject" {
		t.Fatalf("DropReject.String() = %q", got)
	}
	if got := DropOpenMarkdown.String(); got != "open-markdown" {
		t.Fatalf("DropOpenMarkdown.String() = %q", got)
	}
	if got := DropInsertImage.String(); got != "insert-image" {
		t.Fatalf("DropInsertImage.String() = %q", got)
	}
}

func TestScanTreeErrors(t *testing.T) {
	if _, err := ScanTree("", ScanOptions{}); err == nil {
		t.Fatalf("empty root must fail")
	}
	if _, err := ScanTree(filepath.Join(t.TempDir(), "missing"), ScanOptions{}); err == nil {
		t.Fatalf("missing root must fail")
	}
	file := filepath.Join(t.TempDir(), "a.md")
	mustWrite(t, file, "# a")
	if _, err := ScanTree(file, ScanOptions{}); err == nil {
		t.Fatalf("file root must fail")
	}
}

func TestDisplayTitlesUntitledTabs(t *testing.T) {
	m := NewTabManager()
	first := m.OpenNew("")
	second := m.OpenNew("")
	titles := m.DisplayTitles()
	if titles[first.ID] == titles[second.ID] {
		t.Fatalf("untitled tabs share the display title %q", titles[first.ID])
	}
	for _, tab := range []TabMeta{first, second} {
		if !strings.Contains(titles[tab.ID], DefaultNewTabTitle) {
			t.Fatalf("display title %q lost the base name", titles[tab.ID])
		}
	}
}

// TestCloseConfirmedUnknownTab pins the ok semantics: ok reports whether the tab
// was removed, so an unknown TabID returns the unchanged active tab with false.
func TestCloseConfirmedUnknownTab(t *testing.T) {
	m := NewTabManager()
	first := m.OpenNew("a.md")
	second := m.OpenNew("b.md")
	if err := m.SetActive(first.ID); err != nil {
		t.Fatalf("SetActive: %v", err)
	}
	nextActive, ok := m.CloseConfirmed(TabID("nope"))
	if ok {
		t.Fatalf("unknown close reported ok=true")
	}
	if nextActive != first.ID {
		t.Fatalf("unknown close returned active %q, want unchanged %q", nextActive, first.ID)
	}
	if m.Len() != 2 || m.ActiveID() != first.ID {
		t.Fatalf("unknown close mutated state: len=%d active=%q", m.Len(), m.ActiveID())
	}

	// With no tabs open at all, an unknown close returns "" and false.
	empty := NewTabManager()
	nextActive, ok = empty.CloseConfirmed(TabID("nope"))
	if ok || nextActive != "" {
		t.Fatalf("unknown close on empty manager = %q/%v, want \"\"/false", nextActive, ok)
	}
	if _, stillThere := empty.Get(second.ID); stillThere {
		t.Fatalf("unknown close created a tab")
	}
}

func TestRecentFilesZeroValueIsUsable(t *testing.T) {
	var r RecentFiles
	r.Add("/tmp/inkpoint-q/x.md")
	if got := r.Items(); len(got) != 1 {
		t.Fatalf("zero value Add failed: %v", got)
	}
	if r.max != DefaultRecentFilesMax {
		t.Fatalf("zero value max = %d, want %d", r.max, DefaultRecentFilesMax)
	}
}
