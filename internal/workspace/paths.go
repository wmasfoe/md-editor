package workspace

import (
	"fmt"
	"path/filepath"
	"strings"
)

// canonicalPath returns a stable identity key for a filesystem path:
// absolute + filepath.Clean + best-effort symlink resolution. Paths that do not
// exist yet keep their absolute lexical form, so dedupe stays deterministic.
func canonicalPath(path string) string {
	cleaned := filepath.Clean(path)
	if abs, err := filepath.Abs(cleaned); err == nil {
		cleaned = abs
	}
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		cleaned = resolved
	}
	return cleaned
}

// isWithin reports whether target is root or lives below it, lexically.
func isWithin(root, target string) bool {
	if root == target {
		return true
	}
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	if filepath.IsAbs(rel) {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// ensureNoSymlinkEscape walks up to the deepest existing ancestor of target and
// verifies that its symlink-resolved location is still inside rootResolved.
func ensureNoSymlinkEscape(rootResolved, target string) error {
	if rootResolved == "" {
		return nil
	}
	current := target
	for {
		resolved, err := filepath.EvalSymlinks(current)
		if err == nil {
			if !isWithin(rootResolved, resolved) {
				return ErrSymlinkEscape
			}
			return nil
		}
		parent := filepath.Dir(current)
		if parent == current {
			return nil
		}
		current = parent
	}
}

// rootPaths keeps the lexical workspace root (stable user-facing paths) and its
// symlink-resolved twin (escape checks) together.
type rootPaths struct {
	lexical  string
	resolved string
}

func newRootPaths(root string) (rootPaths, error) {
	if strings.TrimSpace(root) == "" {
		return rootPaths{}, fmt.Errorf("workspace: empty root path")
	}
	abs, err := filepath.Abs(filepath.Clean(root))
	if err != nil {
		return rootPaths{}, fmt.Errorf("workspace: resolve root %q: %w", root, err)
	}
	resolved := abs
	if r, err := filepath.EvalSymlinks(abs); err == nil {
		resolved = r
	}
	return rootPaths{lexical: abs, resolved: resolved}, nil
}

// isRoot reports whether path denotes the workspace root itself.
func (rp rootPaths) isRoot(path string) bool {
	return path == rp.lexical
}

// target resolves relPath against the workspace root and enforces both the
// lexical ("..") and the symlink escape rules. Absolute relPaths are accepted
// only when they already live inside the root.
func (rp rootPaths) target(relPath string) (string, error) {
	path := relPath
	if !filepath.IsAbs(path) {
		path = filepath.Join(rp.lexical, path)
	}
	path = filepath.Clean(path)
	if !isWithin(rp.lexical, path) {
		return "", ErrOutsideRoot
	}
	if err := ensureNoSymlinkEscape(rp.resolved, path); err != nil {
		return "", err
	}
	return path, nil
}
