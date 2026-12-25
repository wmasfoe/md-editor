---
"@md-editor/core": minor
"@md-editor/editor": minor
"@md-editor/plugin-sdk": minor
"@md-editor/plugin-host": patch
---

Consolidate the public editor boundaries ahead of 1.0. This release deliberately removes the legacy 0.x surface without compatibility aliases.

- `@md-editor/editor`: replace the old flat and AI-specific suggestion types with the generic `SuggestionItem` / `SuggestionInput` queue (`items`, optional active index, labels, and caret anchor), `SuggestionLabels`, and the single `onSuggestionAccepted` payload. Hosts now map their own categories to item badges instead of using AI callbacks, labels, or global notice events. `openGraphicalCodeBlockEditor` now accepts a `GraphicalCodeBlockEditorRequest` and returns `boolean`. `SelectionReplacementRequest` requires `clientId`, and the host block-insertion workflow uses the public `InsertBlockInput` / `InsertBlockResult` ports.
- `@md-editor/core`: move host-owned insertion commands (table, MDX component menu, Mermaid templates) out of core so hosts register them as host commands; commands now return `false` when unhandled or unavailable (including missing handlers and restricted `when`), while `true` only reports that dispatch was accepted. `CommandDescriptor.when` is now evaluated by both `listAvailable()` and `dispatch()`, and must return the boolean `true` — non-boolean truthy values and thrown errors are treated as unavailable. `EditorRuntime` and `EditorRuntimeInput` no longer accept `mdxComponents`; the host passes the MDX component lookup to the editor directly.
- `@md-editor/plugin-sdk`: `PluginEditRequest` now requires `expectedClientId` in addition to the expected generation and content revision, and `PluginEditResult` no longer reports `queued-composition` (wait for the settled result through the editor contract instead).
- `@md-editor/plugin-host`: clarify the host plugin contracts in JSDoc only; no runtime behavior changes.
