---
"@md-editor/editor": patch
---

Restore the pending `Shift+Enter` boundary when a deletion confined to the continuation line empties a confirmed hard break and leaves the caret at the start of that empty line: the backslash marker is recycled in the same transaction while the caret stays on the empty target line instead of being snapped back to the previous paragraph line. Each tracked hard break now retains the identity of the newline created with it, so only the module's own still-existing newline can restore the pending state; cross-line deletions, block transitions, hand-written literal backslashes and user-authored line breaks never restore it. Re-typing on the restored line commits the hard break again while preserving the original LF bytes and following text, Backspace then cancels only the inserted newline, and undo/redo keeps the marker and pending state in sync.
