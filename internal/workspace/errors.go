// Package workspace implements the [零 UI] workspace model of Inkpoint:
// the multi-tab manager indexed strictly by TabID, file-tree scanning and CRUD,
// the recent-files list, the unified drag-and-drop classifier, the system
// open-file FIFO queue and the explicit overlay (Escape) stack.
//
// Boundary contract (see internal/boundary_test.go): this package may only
// import the Go standard library. It must never import github.com/egoist/mygo
// (or any subpackage) and must never import "C".
package workspace

import "errors"

// Typed errors shared by the workspace model.
//
// They are returned unwrapped wherever a caller is expected to branch on them,
// so both `err == ErrX` and `errors.Is(err, ErrX)` work.
var (
	// ErrTabNotFound reports an unknown TabID.
	ErrTabNotFound = errors.New("workspace: tab not found")
	// ErrInvalidIndex reports an out-of-range tab index.
	ErrInvalidIndex = errors.New("workspace: invalid index")
	// ErrOutsideRoot reports a path that escapes the workspace root lexically
	// (absolute path outside the root, or a ".." that climbs above it).
	ErrOutsideRoot = errors.New("workspace: path outside workspace root")
	// ErrAlreadyExists reports a create/rename target that is already taken.
	ErrAlreadyExists = errors.New("workspace: path already exists")
	// ErrSymlinkEscape reports a path whose existing ancestor resolves, through
	// one or more symlinks, to a location outside the workspace root.
	ErrSymlinkEscape = errors.New("workspace: symlink escapes workspace root")
	// ErrRootOperation reports a destructive operation (delete/rename) aimed at
	// the workspace root itself.
	ErrRootOperation = errors.New("workspace: operation is not allowed on the workspace root")
)
