---
"@md-editor/core": minor
"@md-editor/editor": minor
---

Add a deterministic CJK typography normalization command.

`@md-editor/editor`:

- `CodeMirrorEditorPorts.planCjkTypography()` returns a previewable plan for the current
  non-empty selection: Han ↔ Latin spacing insertions and common half-width → full-width
  punctuation, computed from **complete** syntax coverage plus the selected source ranges.
  Code fences / inline code, link & image destinations and titles, bare URLs (including hosts
  that are not ASCII, which the Markdown parser does not recognise as URLs), YAML
  frontmatter, HTML and MDX props are protected and never rewritten; version numbers,
  decimals, ellipses and file extensions stay intact.
- `CodeMirrorEditorPorts.applyCjkTypographyPlan(plan)` re-validates the document version,
  the selection and every edit's original text, then applies all approved edits in a single
  undoable transaction (stale previews are rejected without touching the document).
- Both planning and applying fail closed while an IME composition is in progress
  (`composing`): the selection and document are not stable facts yet, and dispatching over an
  active composition would break it.
- The new pure `typography/cjk-typography.ts` module exposes the rules, the protected-range
  collection and the plan/staleness inspection for hosts and tests.

`@md-editor/core`:

- New built-in command `edit.cjkTypography` ("Normalize CJK Typography", command palette,
  no default shortcut) with the `openCjkTypography` host action that opens the diff preview.
