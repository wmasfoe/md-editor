---
"@md-editor/plugin-sdk": minor
"@md-editor/editor": patch
---

Expose `syntaxPluginTranslatorFacet` from `@md-editor/plugin-sdk/syntax` so syntax plugins can use
the editor's effective translator while keeping the caller's original host ports. Update React host
ports in place when their reference changes, preserving the editor's selection, suggestions, and
undo history.

Refresh visible syntax plugin projections when their editor configuration changes, and keep Mermaid
actions and accessible labels in sync with the current host capabilities.
