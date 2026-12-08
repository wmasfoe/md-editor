// Package storage is the [零 UI] persistence core for Inkpoint.
//
// It provides versioned disk reads, atomic writes guarded by an expected
// disk version, external-change detection, strictly separated draft and
// hot-exit stores, and symlink-safe relative path resolution
// (see docs/architecture/mygo-m1-architecture-design.md §5 invariants #8,
// #10 and #11).
//
// The package depends on the Go standard library only: it must never import
// github.com/egoist/mygo (any subpackage) nor cgo (see AGENTS.md §3).
package storage

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// Sentinel errors. Every exported function in this package wraps these so
// callers can use errors.Is to branch without string matching.
var (
	// ErrNotFound reports a missing file (or missing parent directory).
	ErrNotFound = errors.New("storage: not found")
	// ErrPermission reports a filesystem permission failure.
	ErrPermission = errors.New("storage: permission denied")
	// ErrIsDir reports that a file was expected but a directory was found.
	ErrIsDir = errors.New("storage: path is a directory")
	// ErrExternalConflict reports that the on-disk content no longer matches
	// the expected disk version captured before the user started editing.
	ErrExternalConflict = errors.New("storage: external change conflict")
	// ErrSymlinkEscape reports a path that resolves outside its root through
	// a symbolic link.
	ErrSymlinkEscape = errors.New("storage: path escapes root via symlink")
	// ErrOutsideRoot reports a path that lexically points outside its root.
	ErrOutsideRoot = errors.New("storage: path is outside root")
	// ErrInvalidDraftID reports a draft identifier that is not a safe filename.
	ErrInvalidDraftID = errors.New("storage: invalid draft id")
	// ErrInvalidPath reports an empty, malformed or otherwise unusable path.
	ErrInvalidPath = errors.New("storage: invalid path")
)

// wrapFSError converts a raw OS error into one of the typed sentinels while
// keeping a human readable message (invariant #11: clear error reporting).
func wrapFSError(op, path string, err error) error {
	if err == nil {
		return nil
	}

	detail := err.Error()
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) && pathErr.Err != nil {
		detail = pathErr.Err.Error()
	}

	var errno syscall.Errno
	if errors.As(err, &errno) {
		switch errno {
		case syscall.ENOENT:
			return fmt.Errorf("%s %q: %w (no such file or directory)", op, path, ErrNotFound)
		case syscall.EACCES, syscall.EPERM:
			return fmt.Errorf("%s %q: %w (%s)", op, path, ErrPermission, detail)
		case syscall.EISDIR:
			return fmt.Errorf("%s %q: %w (%s)", op, path, ErrIsDir, detail)
		case syscall.ENOTDIR:
			return fmt.Errorf("%s %q: %w (%s)", op, path, ErrInvalidPath, detail)
		case syscall.ELOOP:
			return fmt.Errorf("%s %q: %w (%s)", op, path, ErrSymlinkEscape, detail)
		}
	}

	return fmt.Errorf("%s %q: %w", op, path, err)
}

// DiskVersion is an opaque fingerprint of one file on disk. It is captured
// before writing and compared against the file right before the write lands
// so an editor never silently clobbers an external modification.
type DiskVersion struct {
	Exists          bool
	Size            int64
	ModTimeUnixNano int64
	SHA256          [32]byte
}

// EqualContent reports whether two versions hold the same bytes. Timestamps
// are deliberately ignored so `touch file.md` does not look like an edit.
func (v DiskVersion) EqualContent(other DiskVersion) bool {
	if !v.Exists || !other.Exists {
		return !v.Exists && !other.Exists
	}
	return v.Size == other.Size && v.SHA256 == other.SHA256
}

// SHA256Hex returns the lowercase hex digest of the file content.
func (v DiskVersion) SHA256Hex() string {
	return hex.EncodeToString(v.SHA256[:])
}

// String renders a compact human readable version description.
func (v DiskVersion) String() string {
	if !v.Exists {
		return "missing"
	}
	return fmt.Sprintf("size=%d sha256=%s mtime=%d", v.Size, v.SHA256Hex(), v.ModTimeUnixNano)
}

func newDiskVersion(data []byte, fi fs.FileInfo) DiskVersion {
	ver := DiskVersion{
		Exists: true,
		Size:   int64(len(data)),
		SHA256: sha256.Sum256(data),
	}
	if fi != nil {
		ver.ModTimeUnixNano = fi.ModTime().UnixNano()
	}
	return ver
}

// ConflictError carries the expected and actual disk versions that made an
// atomic write refuse to touch the target file. It unwraps to
// ErrExternalConflict.
type ConflictError struct {
	Path     string
	Expected DiskVersion
	Actual   DiskVersion
}

// Error implements the error interface.
func (e *ConflictError) Error() string {
	return fmt.Sprintf("storage: external change conflict on %q: expected [%s], actual [%s]; target file left untouched",
		e.Path, e.Expected, e.Actual)
}

// Unwrap lets errors.Is(err, ErrExternalConflict) succeed.
func (e *ConflictError) Unwrap() error { return ErrExternalConflict }

// readFileChecked stats and reads a regular file, mapping OS errors onto the
// typed sentinels. Directories are rejected up front (portable behaviour:
// os.ReadFile on a directory is platform dependent).
func readFileChecked(path string) ([]byte, fs.FileInfo, error) {
	fi, err := os.Stat(path)
	if err != nil {
		return nil, nil, wrapFSError("stat", path, err)
	}
	if fi.IsDir() {
		return nil, nil, fmt.Errorf("read %q: %w (path is a directory)", path, ErrIsDir)
	}

	data, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, wrapFSError("read", path, err)
	}
	return data, fi, nil
}

// ReadWithVersion reads the whole file and returns its content together with
// the matching DiskVersion fingerprint.
func ReadWithVersion(path string) (data []byte, ver DiskVersion, err error) {
	if strings.TrimSpace(path) == "" {
		return nil, DiskVersion{}, fmt.Errorf("read %q: %w (empty path)", path, ErrInvalidPath)
	}

	data, fi, err := readFileChecked(path)
	if err != nil {
		return nil, DiskVersion{}, err
	}
	return data, newDiskVersion(data, fi), nil
}

// ProbeVersion fingerprints the file without exposing its content. A missing
// file is reported as DiskVersion{Exists: false} with a nil error, because
// "not there yet" is a meaningful state for versions, not a failure.
func ProbeVersion(path string) (DiskVersion, error) {
	if strings.TrimSpace(path) == "" {
		return DiskVersion{}, fmt.Errorf("probe %q: %w (empty path)", path, ErrInvalidPath)
	}

	data, fi, err := readFileChecked(path)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return DiskVersion{Exists: false}, nil
		}
		return DiskVersion{}, err
	}
	return newDiskVersion(data, fi), nil
}

// ChangeKind classifies how the file on disk moved away from a base version.
type ChangeKind uint8

const (
	// ChangeNone means nothing meaningful changed (content identical, even if
	// the mtime moved because of a plain `touch`).
	ChangeNone ChangeKind = iota
	// ChangeModified means the content bytes changed on disk.
	ChangeModified
	// ChangeDeleted means the file disappeared.
	ChangeDeleted
	// ChangeRecreated means the file appeared where the base version was missing.
	ChangeRecreated
)

// String renders the change kind for logs and error messages.
func (k ChangeKind) String() string {
	switch k {
	case ChangeNone:
		return "none"
	case ChangeModified:
		return "modified"
	case ChangeDeleted:
		return "deleted"
	case ChangeRecreated:
		return "recreated"
	default:
		return fmt.Sprintf("ChangeKind(%d)", uint8(k))
	}
}

// DetectExternalChange compares the current disk state against base and
// returns the classification plus the freshly probed version.
//
// A pure mtime change (same size and same SHA-256) reports ChangeNone so a
// `touch` or a metadata-only rewrite never produces a scary banner.
func DetectExternalChange(path string, base DiskVersion) (ChangeKind, DiskVersion, error) {
	current, err := ProbeVersion(path)
	if err != nil {
		return ChangeNone, DiskVersion{}, err
	}

	switch {
	case !base.Exists && !current.Exists:
		return ChangeNone, current, nil
	case base.Exists && !current.Exists:
		return ChangeDeleted, current, nil
	case !base.Exists && current.Exists:
		return ChangeRecreated, current, nil
	}

	if current.EqualContent(base) {
		// Same bytes: only the timestamp moved (touch / metadata rewrite).
		return ChangeNone, current, nil
	}
	return ChangeModified, current, nil
}

// cleanJoin is a small helper used by the stores to build child paths.
func cleanJoin(elem ...string) string {
	return filepath.Clean(filepath.Join(elem...))
}
