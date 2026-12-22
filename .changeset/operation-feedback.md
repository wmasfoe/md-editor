---
"@md-editor/editor": patch
---

Only emit `onAiSuggestionAccepted` after a transaction changes the document, and emit it at most once per editor update. Previewed, rejected, no-op, and undo/redo suggestions are no longer reported as accepted AI completions.
