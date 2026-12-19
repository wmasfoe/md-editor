---
"@md-editor/editor": minor
---

Add optional read-only selection metadata ports (`getSelectionRangeCount` and `getSelectionClientRect`) so hosts can guard multi-cursor edits and position non-blocking overlays without reading DOM cursor layers. Existing port implementations remain compatible and callers must degrade safely when a port omits them.
