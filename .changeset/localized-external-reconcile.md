---
"@md-editor/editor": patch
---

Apply same-document external reconciliations as localized, non-history editor changes.

When the host reconciles the open document with the file on disk (`external-reconcile`
transition), the renderer now dispatches only the diff between the current document and the
reconciled one, with `addToHistory: false`. CodeMirror keeps mapping the user's own history
through that transaction, so undo still reverts exactly what the user typed — and the disk
edit stays in the document. Previously the same-document path went through the document
boundary, which re-created the `EditorState` and silently discarded the undo stack.

Composition (IME) input and any pending local/external/mode transaction are not disturbed:
those cases ask for a full reconcile instead of dispatching into the view. A reconciliation
whose content revision does not match its text is rejected as `reconcile-required` rather than
applied.
