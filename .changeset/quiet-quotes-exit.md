---
"@md-editor/editor": patch
---

Exit a blockquote at a safe boundary: pressing Enter on an empty quote line (marker-only, including nested `> > ` lines) now removes only one quote layer and writes an explicit separator across quote layers in a single transaction, placing the caret at the start of the new content. Previously the caret landed directly under the quoted line, so the next typed characters were parsed as a lazy continuation of the blockquote (`> 123` + `456`). Existing following body text, blank paragraphs, line breaks, undo granularity, and source-mode keystrokes are unchanged; ordinary non-empty quote lines keep the existing continuation rule.
