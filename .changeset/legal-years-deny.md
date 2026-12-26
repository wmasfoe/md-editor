---
"@md-editor/core": minor
"@md-editor/editor": minor
---

Breaking changes for 0.x hosts

- Pass Markdown and the captured selection to `insertBlock`. Build table templates in the host.
- Pass a required `SaveDestination` to `executeDocumentSave` and handle host-defined string warning codes. Current-path saves reject stale paths before writing. Destination capture preserves version tokens supplied by getters or non-enumerable properties. Replace document `subscribe` with `subscribeSnapshot` or `subscribeTransitions`.
- Core checks document identity again after reading save results from the host. A getter that opens another document can no longer overwrite its path or saved content. Unreadable results require verification.
- Save execution now reports the outcome captured by the built-in document state, even across separate copies of the same core version. Return a plain, stable result from the port and let `executeDocumentSave` settle the original checkpoint. Copying the settlement for logging does not affect the result.
- Core releases settled save checkpoints once they can no longer affect save ordering, so long editing sessions do not retain every saved document snapshot.
- Register `edit.cjkTypography`, `file.checkLinks`, `file.exportHtml`, `file.exportPdf` and `edit.copyAsHtml` as host commands. Core no longer installs these commands or declares their action handlers.
- Replace core fixture helpers with checks against real Markdown. Use editor configuration and lint results instead of internal implementation types. Install a matching direct dependency on `@md-editor/plugin-sdk` and import media types from `@md-editor/plugin-sdk/syntax`, document and renderer protocols from `@md-editor/core`, and shared testing helpers from `@md-editor/editor/testing`.
- Read-only documents reject confirmed block, selection and CJK typography writes. Formatting and indentation shortcuts respect the lock, suggestion acceptance preserves the queue, and table navigation no longer inserts rows or commits pending text while locked.
