---
"@md-editor/core": minor
---

Move the application's own command inventory out of `@md-editor/core`.

`core` is a published library consumed by external hosts, so it must not carry one product's feature
list. Twelve commands that depend on an operating system or an application shell are now registered
by the application layer (`@md-editor/app-ui`'s `commands/host-commands` for our own apps), each with
its own ids, default chords and palette copy: `file.new`, `file.open`, `file.openRecent`,
`file.openFolder`, `file.save`, `file.saveAs`, `file.history`, `settings.open`, `app.about`,
`view.toggleSidebarPrimary`, `ai.continueWriting`, `ai.fixGrammar`. Nine of them keep a default
binding; `file.openRecent`, `file.history` and `app.about` stay unbound, exactly as before.

Removed public exports:

- `createAiWritingFeature()` — writing commands are a product capability, not a document-model one.
- `OPEN_FOLDER_SHORTCUT` — the chord belongs with the command the application owns.

Narrowed public types:

- `BuiltInCommandId` now lists domain commands only (51 → 39 literals).
- `EditorActionHandlers` drops the twelve host action slots (33 → 21 fields); a host that owns a
  command descriptor calls its own function directly, no indirection through `core` is needed.

`createBuiltInKeymaps()` keeps its name and shape but now returns domain defaults only, so hosts must
merge their own table. Every moved command keeps its id and its default chord, so an external host
that registers the same ids keeps working with existing user overrides and needs no migration — that
id stability is the compatibility contract of this change.

BREAKING CHANGE: `createAiWritingFeature` and `OPEN_FOLDER_SHORTCUT` are gone, `BuiltInCommandId`
and `EditorActionHandlers` lost their application-specific members, and `createBuiltInKeymaps()`
no longer returns host-owned chords. Released as `minor` under the pre-1.0 convention already used by
#290 (public surface consolidation before 1.0), not as `major` like the general release guide would
assign to a breaking change.
