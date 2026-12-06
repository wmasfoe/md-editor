---
"@md-editor/editor": minor
---

Add `extractMarkdownReferences` so hosts can index document references without mounting an editor view. The extraction reuses the editor's Markdown syntax by default and accepts extra extensions, skips fenced/indented/inline code, and resolves reference-style links through their definitions. New `MarkdownReference` types describe source and target ranges.
