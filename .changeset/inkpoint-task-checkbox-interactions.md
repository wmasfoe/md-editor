---
"@md-editor/editor": patch
---

Fix WYSIWYG task-list checkbox interactions in Inkpoint: keep checked hover contrast readable in light and dark themes, stabilize checkbox geometry/baseline/hit area with out-of-flow pseudo-elements and inner-only press feedback, focus the editor without scrolling after pointer toggles while preserving selection, keep task-toggle undo/redo viewport stable without changing normal undo scrolling, and omit duplicate unordered bullets on task items while preserving normal list markers and nested indentation.
