---
"@md-editor/core": minor
"@md-editor/editor": minor
---

Breaking changes for 0.x hosts

- Pass Markdown and the captured selection to `insertBlock`. Build table templates in the host.
- Pass a required `SaveDestination` to `executeDocumentSave` and handle host-defined string warning codes. Replace document `subscribe` with `subscribeSnapshot` or `subscribeTransitions`.
- Register `edit.cjkTypography`, `file.checkLinks`, `file.exportHtml`, `file.exportPdf` and `edit.copyAsHtml` as host commands. Core no longer installs these commands or declares their action handlers.
- Replace core fixture helpers with checks against real Markdown. Use editor configuration and lint results instead of internal implementation types. Import media types from `@md-editor/plugin-sdk/syntax`, document and renderer protocols from `@md-editor/core`, and shared testing helpers from `@md-editor/editor/testing`.
