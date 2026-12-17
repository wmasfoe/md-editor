---
"@md-editor/editor": patch
---

Preserve existing escaped pipes and untouched cell bytes when editing GFM tables, and resolve optional outer pipes and escaped trailing pipes per row: replace only the edited cell from its source range, escape newly entered pipes once using backslash parity, keep boundary whitespace, outer pipes, and extra fields, insert a safe space when odd trailing backslashes meet a delimiter, add missing outer pipes when clearing first or last cells, and keep repeated commits and structural row serialization idempotent.
