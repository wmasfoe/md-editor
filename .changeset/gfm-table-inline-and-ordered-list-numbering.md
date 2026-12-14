---
"@md-editor/editor": patch
---

Render inline Markdown inside GFM table cells (bold, italic, strikethrough, inline code, normal links, and attribute-less `<br>`) as safe formatted DOM in the non-editing state, switching back to exact source editing on focus or pointer activation and never writing displayed text back to source. Table columns now follow the header row (missing cells are padded, excess cells are hidden) while opening, saving, and editing another cell preserve excess source cells verbatim. Non-editing ordered list markers now display the parent list's actual start number plus the item index (covering `0.` starts, repeated `1.` markers, non-contiguous input numbers, nested lists, different delimiters, and separate lists), while active items and the document source keep their exact bytes.
