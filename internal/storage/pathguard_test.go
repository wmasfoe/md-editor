package storage

import (
	"os"
	"path/filepath"
	"testing"
)

// setupLinkRoot builds a workspace root with a few existing files so both the
// "already exists" and "not created yet" branches can be exercised.
func setupLinkRoot(t *testing.T) (root, realRoot string) {
	t.Helper()

	root = t.TempDir()
	realRoot = realDir(t, root)

	dirs := []string{
		filepath.Join(realRoot, "notes"),
		filepath.Join(realRoot, "dir with space"),
		filepath.Join(realRoot, "中文"),
	}
	for _, dir := range dirs {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", dir, err)
		}
	}

	files := map[string]string{
		filepath.Join(realRoot, "notes", "a.md"):             "# a\n",
		filepath.Join(realRoot, "dir with space", "a b.png"): "png",
		filepath.Join(realRoot, "中文", "文件「甲」.md"):            "# 甲\n",
		filepath.Join(realRoot, "文件「甲」.md"):                  "# 甲\n",
		filepath.Join(realRoot, "notes", "CJK「全角」.md"):       "# 全角\n",
	}
	for path, content := range files {
		mustWriteFile(t, path, []byte(content), 0o644)
	}
	return root, realRoot
}

func TestSafeResolveRelativeAcceptsTargets(t *testing.T) {
	root, realRoot := setupLinkRoot(t)

	cases := []struct {
		name   string
		target string
		want   string
	}{
		{
			name:   "plain relative",
			target: "notes/a.md",
			want:   filepath.Join(realRoot, "notes", "a.md"),
		},
		{
			name:   "leading whitespace is trimmed",
			target: "  notes/a.md \n",
			want:   filepath.Join(realRoot, "notes", "a.md"),
		},
		{
			name:   "interior dot segment",
			target: "notes/./a.md",
			want:   filepath.Join(realRoot, "notes", "a.md"),
		},
		{
			name:   "markdown angle wrapper with spaces",
			target: "<dir with space/a b.png>",
			want:   filepath.Join(realRoot, "dir with space", "a b.png"),
		},
		{
			name:   "percent escaped spaces",
			target: "dir%20with%20space/a%20b.png",
			want:   filepath.Join(realRoot, "dir with space", "a b.png"),
		},
		{
			name:   "percent escaped CJK",
			target: "%E4%B8%AD%E6%96%87/%E6%96%87%E4%BB%B6.md",
			want:   filepath.Join(realRoot, "中文", "文件.md"),
		},
		{
			name:   "full-width punctuation kept verbatim",
			target: "文件「甲」.md",
			want:   filepath.Join(realRoot, "文件「甲」.md"),
		},
		{
			name:   "leaf not created yet",
			target: "assets/new-image.png",
			want:   filepath.Join(realRoot, "assets", "new-image.png"),
		},
		{
			name:   "absolute inside root",
			target: filepath.Join(realRoot, "notes", "a.md"),
			want:   filepath.Join(realRoot, "notes", "a.md"),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := SafeResolveRelative(root, tc.target)
			if err != nil {
				t.Fatalf("SafeResolveRelative(%q): %v", tc.target, err)
			}
			if got != tc.want {
				t.Fatalf("SafeResolveRelative(%q) = %q, want %q", tc.target, got, tc.want)
			}
		})
	}
}

func TestSafeResolveRelativeRejectsBadTargets(t *testing.T) {
	root, _ := setupLinkRoot(t)
	outsideAbs := filepath.Join(t.TempDir(), "elsewhere", "escape.md")

	cases := []struct {
		name    string
		target  string
		wantErr error
	}{
		{name: "empty", target: "", wantErr: ErrInvalidPath},
		{name: "blank", target: "   ", wantErr: ErrInvalidPath},
		{name: "empty angle wrapper", target: "<>", wantErr: ErrInvalidPath},
		{name: "http scheme", target: "http://example.com/a.md", wantErr: ErrInvalidPath},
		{name: "https scheme", target: "https://example.com/a.md", wantErr: ErrInvalidPath},
		{name: "mailto scheme", target: "mailto:someone@example.com", wantErr: ErrInvalidPath},
		{name: "data scheme", target: "data:text/plain,hi", wantErr: ErrInvalidPath},
		{name: "bad percent escape", target: "notes/%zz.md", wantErr: ErrInvalidPath},
		{name: "encoded separator", target: "notes%2Fa.md", wantErr: ErrInvalidPath},
		{name: "parent traversal", target: "../escape.md", wantErr: ErrOutsideRoot},
		{name: "nested traversal", target: "notes/../../escape.md", wantErr: ErrOutsideRoot},
		{name: "angle wrapped traversal", target: "<../escape.md>", wantErr: ErrOutsideRoot},
		{name: "absolute outside root", target: outsideAbs, wantErr: ErrOutsideRoot},
		{name: "system absolute path", target: "/etc/hosts", wantErr: ErrOutsideRoot},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := SafeResolveRelative(root, tc.target)
			if err == nil {
				t.Fatalf("SafeResolveRelative(%q) = %q, want error", tc.target, got)
			}
			requireErrIs(t, err, tc.wantErr)
		})
	}
}

func TestSafeResolveRelativeRejectsSymlinkEscape(t *testing.T) {
	outside := t.TempDir()
	realOutside := realDir(t, outside)

	outsideFile := filepath.Join(realOutside, "secret.md")
	mustWriteFile(t, outsideFile, []byte("secret\n"), 0o644)
	outsideDir := filepath.Join(realOutside, "drop")
	if err := os.MkdirAll(outsideDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	root, realRoot := setupLinkRoot(t)

	// 1. Existing file reached through a symlink pointing outside.
	if err := os.Symlink(outsideFile, filepath.Join(realRoot, "link.md")); err != nil {
		t.Fatalf("symlink file: %v", err)
	}
	// 2. Directory symlink pointing outside, child file not created yet.
	if err := os.Symlink(outsideDir, filepath.Join(realRoot, "linkdir")); err != nil {
		t.Fatalf("symlink dir: %v", err)
	}
	// 3. Dangling symlink pointing outside.
	if err := os.Symlink(filepath.Join(realOutside, "missing.md"), filepath.Join(realRoot, "dangling.md")); err != nil {
		t.Fatalf("symlink dangling: %v", err)
	}
	// 4. Symlink to a sibling directory sharing the root's name prefix.
	sibling := realRoot + "-sibling"
	if err := os.MkdirAll(sibling, 0o755); err != nil {
		t.Fatalf("mkdir sibling: %v", err)
	}
	if err := os.Symlink(sibling, filepath.Join(realRoot, "siblinglink")); err != nil {
		t.Fatalf("symlink sibling: %v", err)
	}
	// 5. Symlink that stays inside the root must still be allowed.
	if err := os.Symlink(filepath.Join(realRoot, "notes", "a.md"), filepath.Join(realRoot, "alias.md")); err != nil {
		t.Fatalf("symlink alias: %v", err)
	}

	escapes := []struct {
		name   string
		target string
	}{
		{name: "existing file symlink to outside", target: "link.md"},
		{name: "outside dir symlink, child not created", target: "linkdir/new-file.md"},
		{name: "outside dir symlink itself", target: "linkdir"},
		{name: "dangling symlink to outside", target: "dangling.md"},
		{name: "sibling prefix via symlink", target: "siblinglink/new-file.md"},
		{name: "outside dir symlink with deep missing child", target: filepath.Join(realRoot, "linkdir", "deep", "child.md")},
	}
	for _, tc := range escapes {
		t.Run(tc.name, func(t *testing.T) {
			got, err := SafeResolveRelative(root, tc.target)
			if err == nil {
				t.Fatalf("SafeResolveRelative(%q) = %q, want symlink escape error", tc.target, got)
			}
			requireErrIs(t, err, ErrSymlinkEscape)
		})
	}

	t.Run("sibling prefix is not silently allowed either", func(t *testing.T) {
		_, err := SafeResolveRelative(root, filepath.Join(sibling, "new-file.md"))
		requireErrIs(t, err, ErrOutsideRoot)
	})

	t.Run("internal symlink resolves to the real file", func(t *testing.T) {
		got, err := SafeResolveRelative(root, "alias.md")
		if err != nil {
			t.Fatalf("SafeResolveRelative: %v", err)
		}
		if want := filepath.Join(realRoot, "notes", "a.md"); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})
}

func TestSafeResolveRelativeEmptyBaseDir(t *testing.T) {
	_, err := SafeResolveRelative("   ", "a.md")
	requireErrIs(t, err, ErrInvalidPath)
}

func TestSafeResolveRelativeDiscoverableThroughSymlinkedBase(t *testing.T) {
	// The base itself being reached through a symlink must still resolve to the
	// real directory, so the containment check compares real paths only.
	realBase := t.TempDir()
	real := realDir(t, realBase)
	mustWriteFile(t, filepath.Join(real, "doc.md"), []byte("# doc\n"), 0o644)

	linkParent := t.TempDir()
	link := filepath.Join(linkParent, "workspace")
	if err := os.Symlink(real, link); err != nil {
		t.Fatalf("symlink: %v", err)
	}

	got, err := SafeResolveRelative(link, "doc.md")
	if err != nil {
		t.Fatalf("SafeResolveRelative: %v", err)
	}
	if want := filepath.Join(real, "doc.md"); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

// --- FormatMarkdownRelativePath --------------------------------------------

func TestFormatMarkdownRelativePath(t *testing.T) {
	cases := map[string]string{
		"notes/a.md":           "notes/a.md",
		`notes\a.md`:           "notes/a.md",
		"dir with space/a.png": "<dir with space/a.png>",
		"notes/(draft)/a.png":  "<notes/(draft)/a.png>",
		"notes/<weird>/a.png":  "<notes/<weird>/a.png>",
		"notes/a\tb.png":       "<notes/a\tb.png>",
		"中文/文件「甲」.md":          "中文/文件「甲」.md",
		"中文/文件（甲）.md":          "中文/文件（甲）.md",
		"图片/中文 空格.png":         "<图片/中文 空格.png>",
		"":                     "",
	}
	for input, want := range cases {
		if got := FormatMarkdownRelativePath(input); got != want {
			t.Fatalf("FormatMarkdownRelativePath(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestFormatMarkdownRelativePathRoundTripsThroughResolver(t *testing.T) {
	root, realRoot := setupLinkRoot(t)

	rel := filepath.Join("dir with space", "a b.png")
	formatted := FormatMarkdownRelativePath(rel)
	if formatted != "<dir with space/a b.png>" {
		t.Fatalf("formatted = %q", formatted)
	}

	got, err := SafeResolveRelative(root, formatted)
	if err != nil {
		t.Fatalf("SafeResolveRelative: %v", err)
	}
	if want := filepath.Join(realRoot, "dir with space", "a b.png"); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}

	// CJK with full-width punctuation must survive both directions byte for byte.
	cjk := "中文/文件「甲」.md"
	formattedCJK := FormatMarkdownRelativePath(cjk)
	if formattedCJK != cjk {
		t.Fatalf("CJK path must not be wrapped or escaped, got %q", formattedCJK)
	}
	gotCJK, err := SafeResolveRelative(root, formattedCJK)
	if err != nil {
		t.Fatalf("SafeResolveRelative: %v", err)
	}
	if want := filepath.Join(realRoot, "中文", "文件「甲」.md"); gotCJK != want {
		t.Fatalf("got %q, want %q", gotCJK, want)
	}
}

// --- CheckImageDir ---------------------------------------------------------

func TestCheckImageDir(t *testing.T) {
	dir := t.TempDir()
	images := filepath.Join(dir, "images")

	Exists, err := CheckImageDir(images)
	if err != nil {
		t.Fatalf("CheckImageDir on missing dir: %v", err)
	}
	if Exists {
		t.Fatal("missing image dir must report exists=false")
	}
	// Read-only contract: check must never create the directory.
	if _, statErr := os.Stat(images); !os.IsNotExist(statErr) {
		t.Fatalf("CheckImageDir must not create the directory (err=%v)", statErr)
	}

	if err := os.MkdirAll(images, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	Exists, err = CheckImageDir(images)
	if err != nil || !Exists {
		t.Fatalf("CheckImageDir on existing dir = (%v, %v), want (true, nil)", Exists, err)
	}

	// A regular file where a directory is expected is an error, not "exists".
	file := filepath.Join(dir, "images.png")
	mustWriteFile(t, file, []byte("png"), 0o644)
	Exists, err = CheckImageDir(file)
	if err == nil {
		t.Fatal("CheckImageDir on a regular file must fail")
	}
	if !Exists {
		t.Fatal("a present-but-not-a-directory path must report exists=true")
	}
	requireErrIs(t, err, ErrInvalidPath)

	if _, err := CheckImageDir("   "); err == nil {
		t.Fatal("CheckImageDir with an empty path must fail")
	}

	// Missing parent chains are still a plain "does not exist", read-only.
	nested := filepath.Join(dir, "not", "yet", "there")
	if exists, err := CheckImageDir(nested); err != nil || exists {
		t.Fatalf("CheckImageDir(%q) = (%v, %v), want (false, nil)", nested, exists, err)
	}
}
