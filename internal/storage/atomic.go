package storage

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// tempFilePattern is the temp-file template used for every atomic write. The
// leading dot keeps leftovers out of directory listings and the ".tmp"
// suffix lets the draft store recognise and ignore stale fragments.
const tempFilePattern = ".inkpoint-*.tmp"

// defaultFileMode is used when the target file does not exist yet.
const defaultFileMode fs.FileMode = 0o644

// WriteAtomic writes data to path atomically.
//
// When expected is non-nil the on-disk version is probed first and the write
// is refused with a *ConflictError (errors.Is(err, ErrExternalConflict)) if
// the content differs from what the caller last saw. In that case the target
// file is not touched at all: its bytes and SHA-256 stay identical.
//
// The write goes to a temporary file in the *same directory* (so rename stays
// on one filesystem), is fsync'd, closed and only then renamed over the
// target. Any failure removes the temporary file, leaving zero ".tmp"
// residue behind. An existing file keeps its permission bits.
func WriteAtomic(path string, data []byte, expected *DiskVersion) (DiskVersion, error) {
	if strings.TrimSpace(path) == "" {
		return DiskVersion{}, fmt.Errorf("write atomic %q: %w (empty path)", path, ErrInvalidPath)
	}

	if expected != nil {
		actual, err := ProbeVersion(path)
		if err != nil {
			return DiskVersion{}, err
		}
		if !actual.EqualContent(*expected) {
			return DiskVersion{}, &ConflictError{
				Path:     path,
				Expected: *expected,
				Actual:   actual,
			}
		}
	}

	mode := defaultFileMode
	switch fi, err := os.Stat(path); {
	case err == nil:
		if fi.IsDir() {
			return DiskVersion{}, fmt.Errorf("write atomic %q: %w (path is a directory)", path, ErrIsDir)
		}
		mode = fi.Mode().Perm()
	case errors.Is(err, fs.ErrNotExist):
		// Brand new file: fall through with the default mode.
	default:
		return DiskVersion{}, wrapFSError("stat", path, err)
	}

	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, tempFilePattern)
	if err != nil {
		return DiskVersion{}, wrapFSError("create temp file in", dir, err)
	}

	tmpName := f.Name()
	closed := false
	committed := false
	defer func() {
		if !closed {
			_ = f.Close()
		}
		if !committed {
			// Never leave temp-file garbage behind on any error path.
			_ = os.Remove(tmpName)
		}
	}()

	if _, err := f.Write(data); err != nil {
		return DiskVersion{}, wrapFSError("write temp file", tmpName, err)
	}
	if err := f.Chmod(mode); err != nil {
		return DiskVersion{}, wrapFSError("chmod temp file", tmpName, err)
	}
	if err := f.Sync(); err != nil {
		return DiskVersion{}, wrapFSError("sync temp file", tmpName, err)
	}
	if err := f.Close(); err != nil {
		closed = true
		return DiskVersion{}, wrapFSError("close temp file", tmpName, err)
	}
	closed = true

	if err := os.Rename(tmpName, path); err != nil {
		return DiskVersion{}, wrapFSError("rename temp file over", path, err)
	}
	committed = true

	ver, err := ProbeVersion(path)
	if err != nil {
		return DiskVersion{}, err
	}
	return ver, nil
}

// WriteAtomicForce writes data without expected-version validation. It is the
// explicit "overwrite the external change" path a user picks in the conflict
// banner, and is exactly equivalent to WriteAtomic(path, data, nil).
func WriteAtomicForce(path string, data []byte) (DiskVersion, error) {
	return WriteAtomic(path, data, nil)
}
