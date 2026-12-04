---
"@md-editor/core": minor
---

Reconcile external document content without ending the document generation.

`DocumentState.reconcileExternalContent({ markdown, savedMarkdown, expectedGeneration,
expectedContentRevision })` lands a disk decision for the **same** document: the text and the
"last committed baseline" (`savedMarkdown`) advance in one snapshot, `contentRevision` moves
only when the text actually changed, and `documentGeneration` stays put. Hosts no longer have
to call `replaceDocument({ replaceIntent: "same" })` for a refresh or a safe three-way merge,
which used to re-create the renderer state and throw the undo stack away.

The new `external-reconcile` transition tells renderers that the model already holds the new
text but the view has not applied it yet, so they can turn it into a localized editor
transaction instead of a whole-document replacement. `diffMarkdownChanges(base, next)` derives
those localized changes (character offsets, line-level granularity, same granularity as
`mergeMarkdownVersions`) and is exported for renderers that need to map a model change onto
an existing document.
