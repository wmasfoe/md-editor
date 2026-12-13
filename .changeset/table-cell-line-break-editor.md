---
"@md-editor/editor": patch
---

Insert an in-cell `<br>` on Shift+Enter in WYSIWYG table cells, render existing inline `<br>` / `<br/>` / `<br />` / `<BR>` spellings as real line breaks, and keep every other cell byte intact: the original spelling is preserved on commit, code spans / escapes / link destinations / literal entities stay literal, and the user's own characters (including zero-width spaces) around the caret anchor are never stripped.
