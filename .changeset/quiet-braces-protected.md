---
"@md-editor/editor": patch
---

Protect MDX expressions in the CJK typography pass.

`typography/cjk-typography.ts` now also protects MDX expressions (`{…}`) in MDX documents:
flow and inline expressions are neither a range-index record nor a syntax-tree node, so
Han ↔ Latin spacing could be inserted inside JavaScript (`{fmt("中文abc")}` became
`{fmt("中文 abc")}`). `collectMdxExpressionRanges` scans balanced braces with nesting and
string-literal awareness, an unclosed `{` stays prose, and plain Markdown documents are
unaffected because the scan is gated on the MDX mode facet.
