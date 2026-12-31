---
"@md-editor/editor": patch
---

Reuse fixed fold-toggle translations once per block toolbar decoration build instead of resolving
them for every foldable block, avoiding per-block translator calls on large documents.
