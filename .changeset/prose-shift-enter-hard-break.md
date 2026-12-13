---
"@md-editor/editor": minor
---

Make `Shift+Enter` in a top-level prose paragraph write a CommonMark hard line break (trailing `\` + newline) in WYSIWYG. At a paragraph end the break is written as a bare newline first and the backslash is only added, in the same transaction as the first typed/pasted/composed character on the continuation line, once it is still part of the same paragraph — so saving, exporting or switching to source mode never carries a stray literal backslash. The marker is hidden with a replacement decoration in prose only (literal backslashes, headings, tables and code blocks are untouched), a single Backspace at the start of the continuation line removes the break together with its marker, and markers are recycled inside the same transaction when the continuation later becomes a new block or is emptied.
