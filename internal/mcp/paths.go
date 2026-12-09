package mcp

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/wmasfoe/md-editor/internal/storage"
)

// maxReadFileBytes caps a single input_path read so one tool call cannot
// exhaust memory. It is far above any real Markdown document.
const maxReadFileBytes = 32 << 20

// resolvePath validates a caller-supplied filesystem path and returns it as an
// absolute, cleaned path.
//
// Every path is rejected when it contains a NUL byte. When Config.AllowedRoots
// is non-empty the path must resolve (symlinks included) inside one of those
// roots; an empty root list means "normal user paths", which is what the
// headless CLI mode wants.
func (s *Server) resolvePath(raw string) (string, error) {
	if strings.ContainsRune(raw, 0) {
		return "", errors.New("path rejected: NUL byte in path")
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("path rejected: empty path")
	}

	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("path %q: %w", raw, err)
	}
	abs = filepath.Clean(abs)

	if len(s.cfg.AllowedRoots) == 0 {
		return abs, nil
	}

	var roots []string
	for _, root := range s.cfg.AllowedRoots {
		if root = strings.TrimSpace(root); root == "" {
			continue
		}
		roots = append(roots, root)
		// SafeResolveRelative resolves symlinks in the longest existing prefix,
		// so a not-yet-created output file still resolves, and rejects any
		// result (or link) that lands outside the root.
		if resolved, resolveErr := storage.SafeResolveRelative(root, abs); resolveErr == nil {
			return resolved, nil
		}
	}
	if len(roots) == 0 {
		// Fail closed: a configured but empty allowlist must not become "allow all".
		return "", errors.New("path rejected: allowed roots are configured but empty")
	}
	return "", fmt.Errorf("path %q is outside the allowed roots (%s)", raw, strings.Join(roots, ", "))
}

// readFile reads a document from disk through the path guard.
func (s *Server) readFile(path string) (data []byte, abs string, err error) {
	abs, err = s.resolvePath(path)
	if err != nil {
		return nil, "", err
	}
	fi, err := os.Stat(abs)
	if err != nil {
		return nil, "", fmt.Errorf("read %s: %w", abs, err)
	}
	if fi.IsDir() {
		return nil, "", fmt.Errorf("read %s: path is a directory", abs)
	}
	if fi.Size() > maxReadFileBytes {
		return nil, "", fmt.Errorf("read %s: file is %d bytes, above the %d byte limit", abs, fi.Size(), maxReadFileBytes)
	}
	data, err = os.ReadFile(abs)
	if err != nil {
		return nil, "", fmt.Errorf("read %s: %w", abs, err)
	}
	return data, abs, nil
}

// writeFile writes data through storage.WriteAtomicForce: a temp file in the
// same directory, fsync, then rename, so readers never observe a torn file.
func (s *Server) writeFile(path string, data []byte) (string, error) {
	abs, err := s.resolvePath(path)
	if err != nil {
		return "", err
	}
	if _, err := storage.WriteAtomicForce(abs, data); err != nil {
		return "", fmt.Errorf("write %s: %w", abs, err)
	}
	return abs, nil
}
