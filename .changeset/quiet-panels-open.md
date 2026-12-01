---
"@md-editor/editor": patch
---

Fix the find and replace panels in the desktop host: reopening the find panel
threw `t.plugin is not a function` because the renderer adapter was passed to
CodeMirror as an `EditorView`, and the replace command never expanded the
replace row because that adapter has no `dom`.
