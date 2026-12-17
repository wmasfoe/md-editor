---
"@md-editor/editor": patch
---

Restore WYSIWYG selection navigation across hidden prose separators and hard line breaks.

A collapsed automatic paragraph separator (including the pending separator created by Enter) is now treated as a single navigation boundary: Shift+Left/Right and Shift+ArrowUp/Down resolve landing points from the actual movement direction and the original anchor/head, preserve the anchor, and collapse completely when the head returns to the anchor. Shrinking selections can no longer land on the folded blank line and overwrite a newline, so typing after Shift traversals keeps paragraph separation intact; explicit user-authored blank lines remain stoppable. Hidden hard-break markers are traversed together with their line feed as one visual boundary, moving left/right directly to the previous line end or next line start without touching document bytes, while literal backslashes are still ordinary visible characters. Source mode, pointer selection, soft wrapping, multi-paragraph navigation and undo behaviour are unchanged.
