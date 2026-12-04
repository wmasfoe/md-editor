---
"@md-editor/core": minor
---

Add the external-disk-change decision contract to `@md-editor/core`:

- `decideExternalDiskChange` decides what a host should do when the file on disk changed
  underneath an open document, using the last observed disk text, the current disk text and
  the live draft: nothing to do, refresh a clean buffer, merge independent/equivalent edits,
  or hand a real conflict back to the host for review.
- `mergeMarkdownVersions` performs the line-level three-way merge used by that decision and
  is reusable on its own.
- `SaveOutcome` can now report `{ status: "conflict" }` (the native layer refused to overwrite
  a target whose content no longer matches the expected baseline) and carries the committed
  disk `version` token so hosts can advance their expected baseline atomically with a save.
- `SaveDestination` accepts an optional `expectedVersion` for current-path saves.
