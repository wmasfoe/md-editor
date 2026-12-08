package storage

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// --- helpers ---------------------------------------------------------------

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func requireErrIs(t *testing.T, err, target error) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error wrapping %v, got nil", target)
	}
	if !errors.Is(err, target) {
		t.Fatalf("errors.Is(%v, %v) = false", err, target)
	}
}

func tempLeftovers(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read dir %s: %v", dir, err)
	}
	var out []string
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasSuffix(name, ".tmp") {
			out = append(out, name)
		}
	}
	return out
}

func requireNoTempLeftovers(t *testing.T, dir string) {
	t.Helper()
	if left := tempLeftovers(t, dir); len(left) > 0 {
		t.Fatalf("expected no .tmp residue in %s, found %v", dir, left)
	}
}

func realDir(t *testing.T, dir string) string {
	t.Helper()
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatalf("eval symlinks of %s: %v", dir, err)
	}
	return real
}

func skipIfRoot(t *testing.T) {
	t.Helper()
	if os.Geteuid() == 0 {
		t.Skip("permission failure cannot be simulated as root")
	}
}

func mustWriteFile(t *testing.T, path string, data []byte, mode fs.FileMode) {
	t.Helper()
	if err := os.WriteFile(path, data, mode); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func mustReadFile(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return data
}

func filePerm(t *testing.T, path string) fs.FileMode {
	t.Helper()
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat %s: %v", path, err)
	}
	return fi.Mode().Perm()
}

// --- DiskVersion / ReadWithVersion / ProbeVersion --------------------------

func TestDiskVersionEqualContent(t *testing.T) {
	content := []byte("hello 中文\n")
	live := DiskVersion{Exists: true, Size: int64(len(content)), SHA256: sha256.Sum256(content)}

	if !live.EqualContent(live) {
		t.Fatal("identical versions must compare equal")
	}

	touchedOnly := live
	touchedOnly.ModTimeUnixNano = live.ModTimeUnixNano + int64(time.Minute)
	if !live.EqualContent(touchedOnly) {
		t.Fatal("an mtime-only change must not count as a content change")
	}

	resized := live
	resized.Size = live.Size + 1
	if live.EqualContent(resized) {
		t.Fatal("size change must count as a content change")
	}

	rehashed := live
	rehashed.SHA256 = sha256.Sum256([]byte("different"))
	if live.EqualContent(rehashed) {
		t.Fatal("hash change must count as a content change")
	}

	missing := DiskVersion{}
	if !missing.EqualContent(DiskVersion{}) {
		t.Fatal("two missing versions must compare equal")
	}
	if missing.EqualContent(live) || live.EqualContent(missing) {
		t.Fatal("missing must differ from existing")
	}
}

func TestDiskVersionSHA256Hex(t *testing.T) {
	data := []byte("abc")
	ver := DiskVersion{Exists: true, Size: 3, SHA256: sha256.Sum256(data)}
	if got, want := ver.SHA256Hex(), sha256Hex(data); got != want {
		t.Fatalf("SHA256Hex() = %q, want %q", got, want)
	}
}

func TestReadWithVersion(t *testing.T) {
	dir := t.TempDir()
	content := []byte("# 标题\r\n第二行\n")
	path := filepath.Join(dir, "doc.md")
	mustWriteFile(t, path, content, 0o644)

	data, ver, err := ReadWithVersion(path)
	if err != nil {
		t.Fatalf("ReadWithVersion: %v", err)
	}
	if !bytes.Equal(data, content) {
		t.Fatalf("content = %q, want %q", data, content)
	}
	if !ver.Exists {
		t.Fatal("version must report Exists=true")
	}
	if ver.Size != int64(len(content)) {
		t.Fatalf("Size = %d, want %d", ver.Size, len(content))
	}
	if ver.SHA256Hex() != sha256Hex(content) {
		t.Fatalf("SHA256Hex = %s, want %s", ver.SHA256Hex(), sha256Hex(content))
	}
	if ver.ModTimeUnixNano == 0 {
		t.Fatal("ModTimeUnixNano must be populated")
	}

	t.Run("missing", func(t *testing.T) {
		_, _, err := ReadWithVersion(filepath.Join(dir, "nope.md"))
		requireErrIs(t, err, ErrNotFound)
	})

	t.Run("directory", func(t *testing.T) {
		dirPath := filepath.Join(dir, "sub")
		if err := os.Mkdir(dirPath, 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		_, _, err := ReadWithVersion(dirPath)
		requireErrIs(t, err, ErrIsDir)
	})

	t.Run("missing parent directory", func(t *testing.T) {
		_, _, err := ReadWithVersion(filepath.Join(dir, "no-such-dir", "doc.md"))
		requireErrIs(t, err, ErrNotFound)
	})

	t.Run("permission", func(t *testing.T) {
		skipIfRoot(t)
		locked := filepath.Join(dir, "locked.md")
		mustWriteFile(t, locked, []byte("secret"), 0o000)
		if err := os.Chmod(locked, 0o000); err != nil {
			t.Fatalf("chmod: %v", err)
		}
		_, _, err := ReadWithVersion(locked)
		requireErrIs(t, err, ErrPermission)
	})

	t.Run("empty path", func(t *testing.T) {
		_, _, err := ReadWithVersion("   ")
		requireErrIs(t, err, ErrInvalidPath)
	})
}

func TestProbeVersion(t *testing.T) {
	dir := t.TempDir()

	t.Run("missing is not an error", func(t *testing.T) {
		ver, err := ProbeVersion(filepath.Join(dir, "absent.md"))
		if err != nil {
			t.Fatalf("ProbeVersion: %v", err)
		}
		if ver.Exists {
			t.Fatal("missing file must report Exists=false")
		}
	})

	t.Run("existing", func(t *testing.T) {
		path := filepath.Join(dir, "present.md")
		content := []byte("hello\n")
		mustWriteFile(t, path, content, 0o644)

		ver, err := ProbeVersion(path)
		if err != nil {
			t.Fatalf("ProbeVersion: %v", err)
		}
		if !ver.Exists || ver.Size != int64(len(content)) || ver.SHA256Hex() != sha256Hex(content) {
			t.Fatalf("unexpected version %+v", ver)
		}
	})

	t.Run("directory", func(t *testing.T) {
		_, err := ProbeVersion(dir)
		requireErrIs(t, err, ErrIsDir)
	})
}

// --- DetectExternalChange --------------------------------------------------

func TestDetectExternalChange(t *testing.T) {
	newBase := func(t *testing.T, dir string) (string, DiskVersion) {
		t.Helper()
		path := filepath.Join(dir, "doc.md")
		mustWriteFile(t, path, []byte("original\n"), 0o644)
		base, err := ProbeVersion(path)
		if err != nil {
			t.Fatalf("probe: %v", err)
		}
		return path, base
	}

	t.Run("unchanged", func(t *testing.T) {
		path, base := newBase(t, t.TempDir())
		kind, current, err := DetectExternalChange(path, base)
		if err != nil {
			t.Fatalf("DetectExternalChange: %v", err)
		}
		if kind != ChangeNone {
			t.Fatalf("kind = %v, want ChangeNone", kind)
		}
		if !current.EqualContent(base) {
			t.Fatal("current version must match base")
		}
	})

	t.Run("touch only changes mtime", func(t *testing.T) {
		path, base := newBase(t, t.TempDir())
		future := time.Now().Add(2 * time.Minute)
		if err := os.Chtimes(path, future, future); err != nil {
			t.Fatalf("chtimes: %v", err)
		}

		kind, current, err := DetectExternalChange(path, base)
		if err != nil {
			t.Fatalf("DetectExternalChange: %v", err)
		}
		if current.ModTimeUnixNano == base.ModTimeUnixNano {
			t.Fatal("test setup failed: mtime did not actually move")
		}
		if kind != ChangeNone {
			t.Fatalf("touch must report ChangeNone, got %v", kind)
		}
	})

	t.Run("modified with same size", func(t *testing.T) {
		path, base := newBase(t, t.TempDir())
		// Same byte length, different bytes: only the hash can notice.
		mustWriteFile(t, path, []byte("ORIGINAL\n"), 0o644)

		kind, current, err := DetectExternalChange(path, base)
		if err != nil {
			t.Fatalf("DetectExternalChange: %v", err)
		}
		if kind != ChangeModified {
			t.Fatalf("kind = %v, want ChangeModified", kind)
		}
		if current.Size != base.Size {
			t.Fatal("test setup failed: size should be identical")
		}
	})

	t.Run("deleted", func(t *testing.T) {
		path, base := newBase(t, t.TempDir())
		if err := os.Remove(path); err != nil {
			t.Fatalf("remove: %v", err)
		}
		kind, current, err := DetectExternalChange(path, base)
		if err != nil {
			t.Fatalf("DetectExternalChange: %v", err)
		}
		if kind != ChangeDeleted {
			t.Fatalf("kind = %v, want ChangeDeleted", kind)
		}
		if current.Exists {
			t.Fatal("current version must report missing")
		}
	})

	t.Run("recreated", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, "doc.md")
		base, err := ProbeVersion(path)
		if err != nil {
			t.Fatalf("probe: %v", err)
		}
		if base.Exists {
			t.Fatal("test setup failed: file should be missing")
		}

		kind, current, err := DetectExternalChange(path, base)
		if err != nil {
			t.Fatalf("DetectExternalChange: %v", err)
		}
		if kind != ChangeNone || current.Exists {
			t.Fatalf("missing on both sides must be ChangeNone, got %v", kind)
		}

		mustWriteFile(t, path, []byte("brand new\n"), 0o644)
		kind, current, err = DetectExternalChange(path, base)
		if err != nil {
			t.Fatalf("DetectExternalChange: %v", err)
		}
		if kind != ChangeRecreated {
			t.Fatalf("kind = %v, want ChangeRecreated", kind)
		}
		if !current.Exists {
			t.Fatal("current version must report existing")
		}
	})

	t.Run("permission bubbles up", func(t *testing.T) {
		skipIfRoot(t)
		dir := t.TempDir()
		path := filepath.Join(dir, "locked.md")
		mustWriteFile(t, path, []byte("x"), 0o644)
		base, err := ProbeVersion(path)
		if err != nil {
			t.Fatalf("probe: %v", err)
		}
		if err := os.Chmod(path, 0o000); err != nil {
			t.Fatalf("chmod: %v", err)
		}
		_, _, err = DetectExternalChange(path, base)
		requireErrIs(t, err, ErrPermission)
	})
}

func TestChangeKindString(t *testing.T) {
	cases := map[ChangeKind]string{
		ChangeNone:      "none",
		ChangeModified:  "modified",
		ChangeDeleted:   "deleted",
		ChangeRecreated: "recreated",
	}
	for kind, want := range cases {
		if got := kind.String(); got != want {
			t.Fatalf("%d.String() = %q, want %q", uint8(kind), got, want)
		}
	}
}

// --- WriteAtomic -----------------------------------------------------------

func TestWriteAtomicCreatesFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "note.md")
	content := []byte("# 标题\n\n正文 with CRLF\r\nend\n")

	ver, err := WriteAtomic(path, content, nil)
	if err != nil {
		t.Fatalf("WriteAtomic: %v", err)
	}
	if got := mustReadFile(t, path); !bytes.Equal(got, content) {
		t.Fatalf("content = %q, want %q", got, content)
	}
	if !ver.Exists || ver.Size != int64(len(content)) || ver.SHA256Hex() != sha256Hex(content) {
		t.Fatalf("unexpected returned version %+v", ver)
	}
	if perm := filePerm(t, path); perm != defaultFileMode {
		t.Fatalf("new file perm = %o, want %o", perm, defaultFileMode)
	}
	requireNoTempLeftovers(t, dir)
}

func TestWriteAtomicPreservesMode(t *testing.T) {
	for _, mode := range []fs.FileMode{0o600, 0o640, 0o644} {
		t.Run(mode.String(), func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "note.md")
			mustWriteFile(t, path, []byte("first"), mode)
			if err := os.Chmod(path, mode); err != nil {
				t.Fatalf("chmod: %v", err)
			}

			if _, err := WriteAtomicForce(path, []byte("second")); err != nil {
				t.Fatalf("WriteAtomicForce: %v", err)
			}
			if perm := filePerm(t, path); perm != mode {
				t.Fatalf("perm after rewrite = %o, want %o", perm, mode)
			}
			requireNoTempLeftovers(t, dir)
		})
	}
}

func TestWriteAtomicAcceptsMatchingExpectedVersion(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "doc.md")
	base, err := WriteAtomicForce(path, []byte("v1\n"))
	if err != nil {
		t.Fatalf("WriteAtomicForce: %v", err)
	}

	ver, err := WriteAtomic(path, []byte("v2\n"), &base)
	if err != nil {
		t.Fatalf("WriteAtomic with matching expectation: %v", err)
	}
	if got := string(mustReadFile(t, path)); got != "v2\n" {
		t.Fatalf("content = %q, want %q", got, "v2\n")
	}
	if ver.SHA256Hex() != sha256Hex([]byte("v2\n")) {
		t.Fatal("returned version does not match written content")
	}
	requireNoTempLeftovers(t, dir)
}

func TestWriteAtomicAcceptsMissingExpectedVersion(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "fresh.md")
	missing, err := ProbeVersion(path)
	if err != nil {
		t.Fatalf("probe: %v", err)
	}

	if _, err := WriteAtomic(path, []byte("new\n"), &missing); err != nil {
		t.Fatalf("WriteAtomic on missing target: %v", err)
	}
	if got := string(mustReadFile(t, path)); got != "new\n" {
		t.Fatalf("content = %q", got)
	}
}

func TestWriteAtomicConflictLeavesTargetUntouched(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "doc.md")

	base, err := WriteAtomicForce(path, []byte("what the editor loaded\n"))
	if err != nil {
		t.Fatalf("WriteAtomicForce: %v", err)
	}

	external := []byte("what another program wrote\n")
	mustWriteFile(t, path, external, 0o644)
	before := mustReadFile(t, path)
	beforeSha := sha256Hex(before)

	_, err = WriteAtomic(path, []byte("what the editor wants to write\n"), &base)
	requireErrIs(t, err, ErrExternalConflict)

	var conflict *ConflictError
	if !errors.As(err, &conflict) {
		t.Fatalf("error is not a *ConflictError: %v", err)
	}
	if conflict.Path != path {
		t.Fatalf("ConflictError.Path = %q, want %q", conflict.Path, path)
	}
	if !conflict.Expected.EqualContent(base) {
		t.Fatal("ConflictError.Expected does not match the captured base version")
	}
	if conflict.Actual.SHA256Hex() != beforeSha {
		t.Fatalf("ConflictError.Actual hash = %s, want %s", conflict.Actual.SHA256Hex(), beforeSha)
	}

	after := mustReadFile(t, path)
	if !bytes.Equal(after, before) {
		t.Fatalf("target bytes changed on conflict: %q", after)
	}
	if got := sha256Hex(after); got != beforeSha {
		t.Fatalf("target SHA-256 changed on conflict: %s != %s", got, beforeSha)
	}

	current, err := ProbeVersion(path)
	if err != nil {
		t.Fatalf("probe: %v", err)
	}
	if current.SHA256Hex() != beforeSha {
		t.Fatal("probe after conflict does not match the external content")
	}
	requireNoTempLeftovers(t, dir)
}

func TestWriteAtomicForceOverwritesExternalChange(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "doc.md")
	mustWriteFile(t, path, []byte("external\n"), 0o644)

	if _, err := WriteAtomicForce(path, []byte("forced\n")); err != nil {
		t.Fatalf("WriteAtomicForce: %v", err)
	}
	if got := string(mustReadFile(t, path)); got != "forced\n" {
		t.Fatalf("content = %q", got)
	}
	requireNoTempLeftovers(t, dir)
}

func TestWriteAtomicFailuresLeaveNoResidue(t *testing.T) {
	t.Run("target is a directory", func(t *testing.T) {
		dir := t.TempDir()
		target := filepath.Join(dir, "subdir")
		if err := os.Mkdir(target, 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		_, err := WriteAtomicForce(target, []byte("x"))
		requireErrIs(t, err, ErrIsDir)
		requireNoTempLeftovers(t, dir)
	})

	t.Run("missing parent directory", func(t *testing.T) {
		dir := t.TempDir()
		target := filepath.Join(dir, "missing-dir", "doc.md")
		_, err := WriteAtomicForce(target, []byte("x"))
		requireErrIs(t, err, ErrNotFound)
		if _, statErr := os.Stat(filepath.Join(dir, "missing-dir")); !errors.Is(statErr, fs.ErrNotExist) {
			t.Fatalf("missing parent directory must not be created implicitly: %v", statErr)
		}
		requireNoTempLeftovers(t, dir)
	})

	t.Run("read-only directory", func(t *testing.T) {
		skipIfRoot(t)
		dir := t.TempDir()
		lockedDir := filepath.Join(dir, "locked")
		if err := os.Mkdir(lockedDir, 0o700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		target := filepath.Join(lockedDir, "doc.md")
		if err := os.Chmod(lockedDir, 0o500); err != nil {
			t.Fatalf("chmod: %v", err)
		}
		t.Cleanup(func() { _ = os.Chmod(lockedDir, 0o700) })

		_, err := WriteAtomicForce(target, []byte("x"))
		requireErrIs(t, err, ErrPermission)
		requireNoTempLeftovers(t, lockedDir)
	})

	t.Run("empty path", func(t *testing.T) {
		_, err := WriteAtomicForce("  ", []byte("x"))
		requireErrIs(t, err, ErrInvalidPath)
	})
}

func TestWriteAtomicConflictDoesNotCreateMissingFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "doc.md")

	// The editor believes content exists, but the file was deleted externally.
	stale := DiskVersion{Exists: true, Size: 5, SHA256: sha256.Sum256([]byte("stale"))}
	_, err := WriteAtomic(path, []byte("new\n"), &stale)
	requireErrIs(t, err, ErrExternalConflict)

	if _, statErr := os.Stat(path); !errors.Is(statErr, fs.ErrNotExist) {
		t.Fatalf("conflict must not create the target file: %v", statErr)
	}
	requireNoTempLeftovers(t, dir)
}
