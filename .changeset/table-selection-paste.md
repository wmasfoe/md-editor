---
"@md-editor/editor": minor
---

Fix WYSIWYG table selection paste consistency: synchronize every changed cell in the visible grid from the single committed transaction, preserve focus and multi-cell range selection, reject size-mismatch/too-wide/merged-cell pastes with an accessible inline notice, fill selections from single values, safely extract static grids from HTML-only tables without executing scripts or loading resources, and keep single-cell editing plus TSV row appending without automatic column expansion.
