---
"@md-editor/editor": patch
---

Keep `Shift+Enter` hard breaks in top-level prose usable and visible. When the caret ends a line before an existing single LF, `Shift+Enter` now inserts one bare newline and tracks it as a pending hard break, so the caret stays on the new line and the first typed, pasted or composed character commits the backslash before the inserted newline while preserving the original LF and all following text; Backspace cancels the pending intent without leaving a stray backslash. All prose `Shift+Enter` transactions also request caret visibility through CodeMirror's normal `scrollIntoView`, so a new line at the bottom of a long document is revealed by the same transaction without waiting for the next input, timers, hardcoded pixel offsets, or global scrolling changes.
