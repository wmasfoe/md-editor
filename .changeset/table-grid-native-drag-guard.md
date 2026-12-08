---
"@md-editor/editor": patch
---

Keep table-grid dragging cross-platform: block the browser's native text drag-and-drop inside the grid so dragging only ever produces a cell range selection, and clear the leftover text selection once a drag leaves the anchor cell. Previously, dragging from a text selection inside a table cell moved the cell's text into another cell on Chromium (Linux/Windows), so the grid's range selection never engaged and the document silently changed.
