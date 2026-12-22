---
"@md-editor/editor": minor
---

Add an optional `highlightInserted` flag to `SelectionReplacementRequest` so hosts can request a transient view-only landing highlight for dictated text. The decoration uses the paper-ink `--theme-primary-soft` token, clears immediately on later document edits or view destruction, never enters the undo history, and shortens to a static 240ms cue under `prefers-reduced-motion: reduce`.
