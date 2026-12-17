---
"@md-editor/markdown-fidelity": minor
"@md-editor/editor": patch
---

Add a dedicated `@md-editor/markdown-fidelity/frontmatter` entry that shares one `@lezer/yaml` parser between editor diagnostics and export: only a closed, error-free top-level mapping with at least one non-empty key counts as frontmatter metadata. A leading `---\nFoo\n---` is now rendered and edited as Markdown instead of being swallowed (CommonMark example 96), explicit-key invalid or unterminated YAML keeps its raw source and editor diagnostics, and the raw fence-range helpers keep their existing contract. The incremental range index now follows semantic metadata transitions both ways.
