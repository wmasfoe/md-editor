---
"@md-editor/editor": patch
---

- Editor: choose quote paragraph-splitting Enter by the innermost actual editing container so quotes embedded in list items (`- > alpha`, `1. > alpha`, indented ordered markers, nested lists, and explicit/lazy continuations) insert a blank quote marker and new quote paragraph under the full list/quote container prefix while preserving list continuation when the innermost container is a list.
