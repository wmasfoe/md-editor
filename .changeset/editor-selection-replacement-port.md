---
"@md-editor/editor": minor
---

Add an editor-owned selection replacement port for host-approved edits.

`CodeMirrorEditorPorts.applySelectionReplacement({ documentGeneration, contentRevision,
from, to, originalText, replacement })`:

- re-validates the document generation, content revision, the range and the **original
  text** at that range, so a stale host intent (document switched, text typed, selection
  moved) is rejected instead of being written at an outdated offset;
- declines while an IME composition is in progress so pre-edit text is never clobbered;
- applies the replacement in a single transaction with `isolateHistory`, so one undo reverts
  exactly the replacement and nothing else.

Hosts (MCP bridges, AI suggestion flows, plugins) now hand over intent and evidence instead
of computing the whole next document themselves. The version/range/original-text checks and
the history isolation stay inside `renderer/controller/selection-replacement.ts`; the new
`renderer/controller/isolated-edit-commit.ts` is the single place that dispatches
"confirmed by the user, undoable as one step" edits (CJK typography uses it too).
