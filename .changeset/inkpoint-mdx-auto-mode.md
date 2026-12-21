---
"@md-editor/editor": minor
---

- Editor: add the public `MdxModePolicy` type (`boolean | "auto"`) and extend `mdxMode` / `setPortsMdxMode` so hosts can opt into editor-owned auto MDX mode from incremental component candidates. Keep full MDX parsing scoped to transactions that affect components, and add diagnostics counters for candidate/parse work. Marked `minor` per the repository Changesets policy for a new public API/type extension.
