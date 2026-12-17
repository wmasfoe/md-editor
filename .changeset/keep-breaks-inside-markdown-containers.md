---
"@md-editor/editor": patch
---

Keep `Shift+Enter` hard breaks inside blockquotes, unordered and ordered list items, and task items: continuation lines preserve every quote marker, indent list continuations to the content column (including multi-digit markers, nested or mixed prefixes, and task checkboxes without duplicating them), keep the tail for mid-paragraph splits, and add the trailing `\` only when the parser still sees a `HardBreak` inside the same container. Nested blockquote `Enter` now continues a non-empty line at its full marker depth and indentation, then exits one empty marker layer at a time with explicit separators; source-mode keystrokes and ordinary list `Enter` remain unchanged.
