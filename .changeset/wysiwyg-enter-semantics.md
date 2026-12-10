---
"@md-editor/editor": patch
---

Unify WYSIWYG Enter / Shift+Enter block semantics. Enter now creates real CommonMark paragraphs (a blank separator line) and continues list/blockquote containers at the correct content column, while Shift+Enter inserts a soft line break without hard-break markers. Quote exit no longer produces lazy-continuation text, new list items keep their parent item's sub-blocks, ordered lists renumber only strictly consecutive siblings, Setext headings never leave a stray underline, and GFM table cells use inline `<br>` for Shift+Enter. Source mode and IME composition are left untouched.
