---
"@md-editor/core": minor
"@md-editor/editor": minor
---

Add an optional host-owned document edit signal. The editor can make the current draft read-only without replacing its selection or history, settle pending widget edits before applying protection, and invalidate prepared edits (including selection snapshots and replacement requests carrying a serializable `editAccessToken`) across changes in edit access.
