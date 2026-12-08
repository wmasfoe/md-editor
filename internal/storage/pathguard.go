package storage

import (
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// maxSymlinkHops bounds manual symlink chasing so a link cycle can never hang
// the editor.
const maxSymlinkHops = 40

// uriSchemes lists URI schemes that must never be treated as a relative path.
// Any other "foo:" prefix is checked for an authority ("//") marker instead, so
// ordinary file names containing a colon keep working.
var uriSchemes = map[string]bool{
	"http":       true,
	"https":      true,
	"mailto":     true,
	"data":       true,
	"file":       true,
	"ftp":        true,
	"ftps":       true,
	"tel":        true,
	"ssh":        true,
	"sftp":       true,
	"javascript": true,
	"obsidian":   true,
	"vscode":     true,
	"zotero":     true,
	"blob":       true,
}

var uriSchemeRe = regexp.MustCompile(`^([A-Za-z][A-Za-z0-9+.\-]*):`)

// SafeResolveRelative resolves a Markdown link/image target against baseDir
// and guarantees the result stays inside it (invariant #8).
//
// Handling, in order:
//   - trims surrounding whitespace and strips a `<...>` Markdown wrapper;
//   - rejects empty targets and URI schemes (http://, https://, mailto:, data: …);
//   - percent-decodes each path segment (%20, %E4%B8%AD%E6%96%87);
//   - rejects absolute paths outside baseDir and `..` traversal with
//     ErrOutsideRoot;
//   - resolves symlinks in the longest existing prefix of both baseDir and the
//     target (so a not-yet-created leaf still resolves), and rejects any
//     result outside the real baseDir with ErrSymlinkEscape.
//
// The returned path is absolute and symlink-free. Note that on macOS resolving
// /var/... yields /private/var/..., which is intended: it is the real path.
func SafeResolveRelative(baseDir, rawTarget string) (string, error) {
	if strings.TrimSpace(baseDir) == "" {
		return "", fmt.Errorf("resolve link target: %w (empty base directory)", ErrInvalidPath)
	}

	cleaned, err := normalizeLinkTarget(rawTarget)
	if err != nil {
		return "", err
	}

	absBase, err := filepath.Abs(baseDir)
	if err != nil {
		return "", wrapFSError("abs", baseDir, err)
	}
	absBase = filepath.Clean(absBase)

	realBase, err := resolveRealPath(absBase)
	if err != nil {
		return "", err
	}

	var candidate string
	if filepath.IsAbs(cleaned) {
		// Absolute target: only allowed when it already lives inside the root.
		if !isWithinRoot(absBase, filepath.Clean(cleaned)) && !isWithinRoot(realBase, filepath.Clean(cleaned)) {
			return "", fmt.Errorf("resolve link target %q: %w (absolute path is outside %q)", rawTarget, ErrOutsideRoot, baseDir)
		}
		candidate = filepath.Clean(cleaned)
	} else {
		candidate = filepath.Join(realBase, cleaned)
	}

	realTarget, err := resolveRealPath(candidate)
	if err != nil {
		return "", err
	}
	if !isWithinRoot(realBase, realTarget) {
		return "", fmt.Errorf("resolve link target %q: %w (resolved to %q, outside %q)",
			rawTarget, ErrSymlinkEscape, realTarget, realBase)
	}
	return realTarget, nil
}

// normalizeLinkTarget trims a Markdown link target down to a plain filesystem
// path, rejecting schemes, empty targets and lexical traversal.
func normalizeLinkTarget(rawTarget string) (string, error) {
	target := strings.TrimSpace(rawTarget)
	if target == "" {
		return "", fmt.Errorf("resolve link target %q: %w (empty target)", rawTarget, ErrInvalidPath)
	}

	// Markdown `<...>` wrapper for targets containing spaces or parens.
	if len(target) >= 2 && strings.HasPrefix(target, "<") && strings.HasSuffix(target, ">") {
		target = strings.TrimSpace(target[1 : len(target)-1])
		if target == "" {
			return "", fmt.Errorf("resolve link target %q: %w (empty target)", rawTarget, ErrInvalidPath)
		}
	}

	if m := uriSchemeRe.FindStringSubmatch(target); m != nil {
		scheme := strings.ToLower(m[1])
		rest := target[len(m[0]):]
		if uriSchemes[scheme] || rest == "" || strings.HasPrefix(rest, "//") {
			return "", fmt.Errorf("resolve link target %q: %w (unsupported URI scheme %q)", rawTarget, ErrInvalidPath, m[1])
		}
	}

	decoded, err := percentDecodeSegments(target)
	if err != nil {
		return "", fmt.Errorf("resolve link target %q: %w", rawTarget, err)
	}
	target = decoded

	if target == "" || (!filepath.IsAbs(target) && strings.Trim(target, "/") == "") {
		return "", fmt.Errorf("resolve link target %q: %w (empty target)", rawTarget, ErrInvalidPath)
	}

	if filepath.IsAbs(target) {
		return filepath.Clean(target), nil
	}

	traversalProbe := filepath.Clean(target)
	if traversalProbe == ".." || strings.HasPrefix(traversalProbe, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("resolve link target %q: %w (traversal above root)", rawTarget, ErrOutsideRoot)
	}
	return traversalProbe, nil
}

// percentDecodeSegments URL-decodes every path segment independently so an
// encoded separator can never smuggle in traversal.
func percentDecodeSegments(target string) (string, error) {
	segments := strings.Split(target, "/")
	for i, seg := range segments {
		if seg == "" {
			continue
		}
		decoded, err := url.PathUnescape(seg)
		if err != nil {
			return "", fmt.Errorf("%w (bad percent escape in %q)", ErrInvalidPath, seg)
		}
		if strings.ContainsAny(decoded, "/\\") {
			return "", fmt.Errorf("%w (percent-encoded path separator in %q)", ErrInvalidPath, seg)
		}
		segments[i] = decoded
	}
	return strings.Join(segments, "/"), nil
}

// resolveRealPath resolves every symlink in absPath and tolerates a suffix
// that does not exist yet: the longest existing ancestor is resolved with
// filepath.EvalSymlinks and the remaining segments are appended verbatim.
func resolveRealPath(absPath string) (string, error) {
	current := filepath.Clean(absPath)
	var suffix []string

	for hop := 0; hop < maxSymlinkHops; hop++ {
		real, err := filepath.EvalSymlinks(current)
		if err == nil {
			parts := append([]string{filepath.Clean(real)}, suffix...)
			return filepath.Clean(filepath.Join(parts...)), nil
		}
		if !errors.Is(err, fs.ErrNotExist) {
			return "", wrapFSError("resolve symlinks", current, err)
		}

		// A component may be a dangling symlink: EvalSymlinks reports ENOENT,
		// but the link itself still points somewhere. Resolve it manually so a
		// link that dangles outside the root is still caught as an escape.
		if fi, lerr := os.Lstat(current); lerr == nil && fi.Mode()&os.ModeSymlink != 0 {
			target, rerr := os.Readlink(current)
			if rerr != nil {
				return "", wrapFSError("read link", current, rerr)
			}
			if !filepath.IsAbs(target) {
				target = filepath.Join(filepath.Dir(current), target)
			}
			current = filepath.Clean(target)
			continue
		}

		parent := filepath.Dir(current)
		if parent == current {
			return "", wrapFSError("resolve symlinks", absPath, err)
		}
		suffix = append([]string{filepath.Base(current)}, suffix...)
		current = parent
	}

	return "", fmt.Errorf("resolve symlinks %q: %w (too many levels of symbolic links)", absPath, ErrSymlinkEscape)
}

// isWithinRoot reports whether realTarget is root itself or lives below it.
// The trailing separator is added explicitly so "/tmp/a" never accepts
// "/tmp/ab" (sibling prefix bug).
func isWithinRoot(root, target string) bool {
	root = filepath.Clean(root)
	target = filepath.Clean(target)
	if root == target {
		return true
	}
	prefix := root
	if !strings.HasSuffix(prefix, string(filepath.Separator)) {
		prefix += string(filepath.Separator)
	}
	return strings.HasPrefix(target, prefix)
}

// FormatMarkdownRelativePath renders a relative path back into Markdown link
// syntax: always POSIX slashes, wrapped in `<...>` when it contains spaces,
// parentheses, angle brackets or tabs. CJK text and full-width punctuation are
// kept byte-for-byte and are never percent-escaped (invariants #7 and #8).
func FormatMarkdownRelativePath(relPath string) string {
	out := strings.ReplaceAll(relPath, "\\", "/")
	if out == "" {
		return out
	}
	if strings.ContainsAny(out, " ()<>\t\n\r") {
		return "<" + out + ">"
	}
	return out
}

// CheckImageDir reports whether targetDir already exists as a directory.
//
// This is strictly read-only: it never creates the directory (invariant #8
// requires an explicit user confirmation before a missing image folder is
// created, and cancelling the dialog must have zero side effects). A path that
// exists but is a regular file is an error.
func CheckImageDir(targetDir string) (exists bool, err error) {
	if strings.TrimSpace(targetDir) == "" {
		return false, fmt.Errorf("check image dir %q: %w (empty path)", targetDir, ErrInvalidPath)
	}

	fi, err := os.Stat(targetDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		return false, wrapFSError("stat", targetDir, err)
	}
	if !fi.IsDir() {
		return true, fmt.Errorf("check image dir %q: %w (exists but is not a directory)", targetDir, ErrInvalidPath)
	}
	return true, nil
}
