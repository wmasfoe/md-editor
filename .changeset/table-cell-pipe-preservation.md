---
"@md-editor/editor": patch
---

Preserve existing escaped pipes and untouched cell bytes when editing GFM tables: replace only the edited cell from its source range, escape newly entered pipes once using backslash parity, keep boundary whitespace, outer pipes, and extra fields, and keep repeated commits and structural row serialization idempotent.
