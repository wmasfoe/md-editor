package workspace

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// DefaultScanMaxDepth bounds directory recursion when ScanOptions.MaxDepth is
// not positive.
const DefaultScanMaxDepth = 16

// markdownExtensions are the extensions treated as Markdown documents.
// Matching is case-insensitive.
var markdownExtensions = map[string]bool{
	".md":       true,
	".markdown": true,
	".mdown":    true,
	".mkd":      true,
}

// DefaultIgnoredNames lists the entry names ignored by ScanTree even when
// IncludeHidden is set.
var DefaultIgnoredNames = []string{".git", "node_modules", ".DS_Store", "Thumbs.db"}

// IsMarkdownFile reports whether path has a Markdown extension
// (.md/.markdown/.mdown/.mkd, case-insensitive).
func IsMarkdownFile(path string) bool {
	return markdownExtensions[strings.ToLower(filepath.Ext(strings.TrimSpace(path)))]
}

// TreeNode is one entry of the workspace file tree.
type TreeNode struct {
	Path       string      `json:"path"`
	RelPath    string      `json:"relPath"`
	Name       string      `json:"name"`
	IsDir      bool        `json:"isDir"`
	Depth      int         `json:"depth"`
	Expanded   bool        `json:"expanded"`
	IsMarkdown bool        `json:"isMarkdown"`
	Children   []*TreeNode `json:"children,omitempty"`
}

// ScanOptions controls ScanTree.
type ScanOptions struct {
	// IncludeHidden includes entries whose name starts with ".".
	IncludeHidden bool
	// MarkdownOnly keeps Markdown files plus the directories that contain at
	// least one Markdown descendant.
	MarkdownOnly bool
	// MaxDepth bounds the scan depth (root is depth 0). <= 0 means
	// DefaultScanMaxDepth.
	MaxDepth int
	// IgnoreNames adds entry names to the default ignore list. Matching is
	// case-insensitive.
	IgnoreNames map[string]bool
	// KeepEmptyDirs keeps directories that are empty on disk when MarkdownOnly
	// pruning runs. Default false.
	KeepEmptyDirs bool
}

func normalizeScanOptions(opts ScanOptions) ScanOptions {
	if opts.MaxDepth <= 0 {
		opts.MaxDepth = DefaultScanMaxDepth
	}
	ignored := make(map[string]bool, len(DefaultIgnoredNames)+len(opts.IgnoreNames))
	for _, name := range DefaultIgnoredNames {
		ignored[strings.ToLower(name)] = true
	}
	for name, skip := range opts.IgnoreNames {
		if skip {
			ignored[strings.ToLower(name)] = true
		}
	}
	opts.IgnoreNames = ignored
	return opts
}

// ScanTree scans root and returns its tree. Directories come first, then files,
// both sorted case-insensitively; symlinks that resolve outside root or that
// would create a cycle are skipped instead of crashing the scan.
func ScanTree(root string, opts ScanOptions) (*TreeNode, error) {
	if strings.TrimSpace(root) == "" {
		return nil, fmt.Errorf("workspace: empty scan root")
	}
	clean := filepath.Clean(root)
	info, err := os.Stat(clean)
	if err != nil {
		return nil, fmt.Errorf("workspace: scan root %q: %w", clean, err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("workspace: scan root %q is not a directory", clean)
	}
	opts = normalizeScanOptions(opts)
	rootResolved := canonicalPath(clean)
	rootNode := &TreeNode{
		Path:    clean,
		RelPath: "",
		Name:    filepath.Base(clean),
		IsDir:   true,
		Depth:   0,
	}
	visited := map[string]bool{rootResolved: true}
	rootNode.Children = scanDir(clean, "", 0, opts, rootResolved, visited)
	if opts.MarkdownOnly {
		pruneNonMarkdown(rootNode, opts.KeepEmptyDirs)
	}
	return rootNode, nil
}

// scanDir lists dirPath (whose own depth is parentDepth) and returns its sorted
// children. Directories that cannot be read are skipped.
func scanDir(dirPath, relDir string, parentDepth int, opts ScanOptions, rootResolved string, visited map[string]bool) []*TreeNode {
	if parentDepth >= opts.MaxDepth {
		return nil
	}
	entries, err := os.ReadDir(dirPath)
	if err != nil {
		return nil
	}
	nodes := make([]*TreeNode, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if name == "" || name == "." || name == ".." {
			continue
		}
		if !opts.IncludeHidden && strings.HasPrefix(name, ".") {
			continue
		}
		if opts.IgnoreNames[strings.ToLower(name)] {
			continue
		}
		full := filepath.Join(dirPath, name)
		rel := name
		if relDir != "" {
			rel = filepath.Join(relDir, name)
		}
		depth := parentDepth + 1

		isDir := entry.IsDir()
		var resolved string
		if entry.Type()&os.ModeSymlink != 0 {
			target, err := filepath.EvalSymlinks(full)
			if err != nil {
				// Broken or unreadable link: skip without failing the scan.
				continue
			}
			if !isWithin(rootResolved, target) {
				// Escaping symlink: recorded by omission, never followed.
				continue
			}
			info, err := os.Stat(target)
			if err != nil {
				continue
			}
			resolved = target
			isDir = info.IsDir()
		} else if isDir {
			resolved = canonicalPath(full)
		}
		if isDir {
			if visited[resolved] {
				// Cycle (or an already visited directory): skip.
				continue
			}
			visited[resolved] = true
		}

		node := &TreeNode{
			Path:       full,
			RelPath:    rel,
			Name:       name,
			IsDir:      isDir,
			Depth:      depth,
			IsMarkdown: !isDir && IsMarkdownFile(name),
		}
		if isDir {
			node.Children = scanDir(full, rel, depth, opts, rootResolved, visited)
		}
		nodes = append(nodes, node)
	}
	sortTreeNodes(nodes)
	return nodes
}

// sortTreeNodes orders siblings: directories first, then files, each group
// ascending and case-insensitive with an exact-name tiebreak.
func sortTreeNodes(nodes []*TreeNode) {
	sort.SliceStable(nodes, func(i, j int) bool {
		a, b := nodes[i], nodes[j]
		if a.IsDir != b.IsDir {
			return a.IsDir
		}
		lowerA, lowerB := strings.ToLower(a.Name), strings.ToLower(b.Name)
		if lowerA != lowerB {
			return lowerA < lowerB
		}
		return a.Name < b.Name
	})
}

// pruneNonMarkdown drops non-Markdown files, plus directories without any
// Markdown descendant. Directories that were empty on disk survive only when
// keepEmptyDirs is set.
func pruneNonMarkdown(node *TreeNode, keepEmptyDirs bool) {
	kept := make([]*TreeNode, 0, len(node.Children))
	for _, child := range node.Children {
		if child.IsDir {
			before := len(child.Children)
			pruneNonMarkdown(child, keepEmptyDirs)
			if len(child.Children) > 0 || (keepEmptyDirs && before == 0) {
				kept = append(kept, child)
			}
			continue
		}
		if child.IsMarkdown {
			kept = append(kept, child)
		}
	}
	node.Children = kept
}

// FlatTreeRow is one visible row of the file tree, ready for rendering.
//
// Guides[d] reports whether the vertical indentation guide of level d must be
// drawn for this row (i.e. the ancestor at depth d still has following
// siblings). len(Guides) == Depth. Guides directly drives the #339 indent guide
// rendering.
type FlatTreeRow struct {
	Node   *TreeNode `json:"node"`
	Depth  int       `json:"depth"`
	IsLast bool      `json:"isLast"`
	Guides []bool    `json:"guides"`
}

// FlattenVisible flattens the tree into the rows that are currently visible.
// The root row is always produced and the root is always considered expanded;
// every other node is expanded when its key is present in expanded or when its
// own Expanded flag is set.
func FlattenVisible(root *TreeNode, expanded map[string]bool) []FlatTreeRow {
	if root == nil {
		return nil
	}
	rows := make([]FlatTreeRow, 0, 16)
	appendRow(&rows, root, 0, true, nil, expanded, true)
	return rows
}

func appendRow(rows *[]FlatTreeRow, node *TreeNode, depth int, isLast bool, guides []bool, expanded map[string]bool, alwaysExpand bool) {
	rowGuides := make([]bool, len(guides))
	copy(rowGuides, guides)
	*rows = append(*rows, FlatTreeRow{Node: node, Depth: depth, IsLast: isLast, Guides: rowGuides})

	if !alwaysExpand && !nodeExpanded(node, expanded) {
		return
	}
	if len(node.Children) == 0 {
		return
	}
	childGuides := make([]bool, len(guides)+1)
	copy(childGuides, guides)
	childGuides[len(guides)] = !isLast
	for i, child := range node.Children {
		appendRow(rows, child, depth+1, i == len(node.Children)-1, childGuides, expanded, false)
	}
}

func nodeExpanded(node *TreeNode, expanded map[string]bool) bool {
	if node.Expanded {
		return true
	}
	return expanded[nodeKey(node)]
}

func nodeKey(node *TreeNode) string {
	if node.Path != "" {
		return node.Path
	}
	return node.RelPath
}

// CreateFile creates relPath inside root with the given initial contents,
// creating parent directories as needed. An existing target yields
// ErrAlreadyExists.
func CreateFile(root, relPath string, initial []byte) (string, error) {
	rp, err := newRootPaths(root)
	if err != nil {
		return "", err
	}
	target, err := rp.target(relPath)
	if err != nil {
		return "", err
	}
	if _, err := os.Lstat(target); err == nil {
		return "", ErrAlreadyExists
	} else if !os.IsNotExist(err) {
		return "", fmt.Errorf("workspace: inspect %q: %w", relPath, err)
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return "", fmt.Errorf("workspace: create parent of %q: %w", relPath, err)
	}
	if err := os.WriteFile(target, initial, 0o644); err != nil {
		return "", fmt.Errorf("workspace: create %q: %w", relPath, err)
	}
	return target, nil
}

// CreateDir creates relPath as a directory inside root, creating parents as
// needed. An existing target yields ErrAlreadyExists.
func CreateDir(root, relPath string) (string, error) {
	rp, err := newRootPaths(root)
	if err != nil {
		return "", err
	}
	target, err := rp.target(relPath)
	if err != nil {
		return "", err
	}
	if _, err := os.Lstat(target); err == nil {
		return "", ErrAlreadyExists
	} else if !os.IsNotExist(err) {
		return "", fmt.Errorf("workspace: inspect %q: %w", relPath, err)
	}
	if err := os.MkdirAll(target, 0o755); err != nil {
		return "", fmt.Errorf("workspace: create dir %q: %w", relPath, err)
	}
	return target, nil
}

// RenamePath moves oldRel to newRel inside root, creating the new parent
// directories. An existing target yields ErrAlreadyExists; a target that is the
// workspace root itself yields ErrRootOperation.
func RenamePath(root, oldRel, newRel string) (string, error) {
	rp, err := newRootPaths(root)
	if err != nil {
		return "", err
	}
	source, err := rp.target(oldRel)
	if err != nil {
		return "", err
	}
	if rp.isRoot(source) {
		return "", ErrRootOperation
	}
	destination, err := rp.target(newRel)
	if err != nil {
		return "", err
	}
	if destination == source {
		return source, nil
	}
	if _, err := os.Lstat(source); err != nil {
		return "", fmt.Errorf("workspace: rename %q: %w", oldRel, err)
	}
	if _, err := os.Lstat(destination); err == nil {
		return "", ErrAlreadyExists
	} else if !os.IsNotExist(err) {
		return "", fmt.Errorf("workspace: inspect %q: %w", newRel, err)
	}
	if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
		return "", fmt.Errorf("workspace: create parent of %q: %w", newRel, err)
	}
	if err := os.Rename(source, destination); err != nil {
		return "", fmt.Errorf("workspace: rename %q -> %q: %w", oldRel, newRel, err)
	}
	return destination, nil
}

// DeletePath removes relPath (file, symlink or directory tree) inside root.
// Deleting the workspace root itself yields ErrRootOperation.
func DeletePath(root, relPath string) error {
	rp, err := newRootPaths(root)
	if err != nil {
		return err
	}
	target, err := rp.target(relPath)
	if err != nil {
		return err
	}
	if rp.isRoot(target) {
		return ErrRootOperation
	}
	if _, err := os.Lstat(target); err != nil {
		return fmt.Errorf("workspace: delete %q: %w", relPath, err)
	}
	if err := os.RemoveAll(target); err != nil {
		return fmt.Errorf("workspace: delete %q: %w", relPath, err)
	}
	return nil
}
