# @md-editor/core

The editor's domain model: document state, the command and keymap registries, and the editor runtime that ties them together. Its implementation does not import the DOM, CodeMirror or React, so the same code runs in the desktop app, the web playground and the uTools plugin.

It depends only on `@md-editor/shared` for shared Markdown/config primitives, and never depends on the plugin SDK, DOM, CodeMirror, React or `@md-editor/ai`. AI results reach it as plain data or command arguments, and network, model handling and the MDX component registry stay in host/app packages. See the [capability boundaries](https://github.com/wmasfoe/md-editor/blob/main/docs/agent/architecture/capability_boundary_design_principles.md).

> **Using it:** see [`USAGE.md`](./USAGE.md) for a task-oriented guide — minimal setup, common recipes, and the full export map.

## Install

```bash
npm install @md-editor/core
```

The package ships ESM JavaScript and TypeScript declarations. Its only runtime
dependency is `@md-editor/shared`, so installing core pulls in no CodeMirror, Lezer
or editor peer packages.

## Document state

`createDocumentState` returns the single source of truth for one open document.

<!-- readme-check -->
```typescript
import { createDocumentState } from "@md-editor/core";

const doc = createDocumentState({
  markdown: "# Hello Inkpoint",
  filePath: "/notes/sample.md", // omit for an unsaved document
  mode: "wysiwyg", // or "source"
});

doc.subscribeSnapshot(() => {
  console.log("dirty:", doc.getSnapshot().isDirty);
});
```

A snapshot holds `markdown`, `savedMarkdown`, `filePath`, `mode`, `isDirty`, a document generation that increases whenever the document is replaced, and revision counters.

`createDocumentState` also accepts an optional host-owned `getEditSignal(snapshot)` callback. Return
the same `AbortSignal` for the whole access cycle: abort it to lock the draft, and return a fresh
non-aborted signal from a new `AbortController` to unlock. While it is aborted,
`applyEditorChange` and `reserveExternalEdit` return
`{ status: "busy", activeOperationId: "document-read-only" }`; saves, document replacement and
external reconciliation remain available. `DocumentState.getEditSignal?.()` is optional and returns
`undefined` when no signal is configured. Aborting does not emit a snapshot transition, so a
renderer must refresh its read-only policy explicitly.

<!-- readme-check -->
```ts
import { createDocumentState } from "@md-editor/core";

let access = new AbortController();
const doc = createDocumentState({
  markdown: "# Draft",
  // Keep this identity stable for one access cycle; replace the controller to unlock.
  getEditSignal: () => access.signal,
});

access.abort(); // lock: core rejects local changes and reservations with "busy"
const snapshot = doc.getSnapshot();
const reserve = doc.reserveExternalEdit({
  operationId: "formatter:1",
  expectedGeneration: snapshot.documentGeneration,
  expectedContentRevision: snapshot.contentRevision,
});
console.log(reserve.status); // "busy"

access = new AbortController(); // unlock: a new signal identity invalidates prepared edits
console.log(doc.getEditSignal?.() === access.signal); // true
```

Hosts that omit `getEditSignal` keep the existing behavior and `doc.getEditSignal?.()` is
`undefined`. See [Protect edits with a host edit signal](./USAGE.md#protect-edits-with-a-host-edit-signal)
for the full lock sequence and renderer refresh contract.

The state machine also handles:

- editor changes, which carry an origin so a renderer ignores its own echo (`applyEditorChange`);
- replacing the whole document and changing its path (`replaceDocument`, `setDocumentPath`);
- switching between WYSIWYG and source (`commitMode`, `switchEditorModeSafely`);
- external edits from plugins or AI, which reserve the document first and fail if it changed meanwhile (`reserveExternalEdit`, `finalizeExternalEdit`);
- saves, tracked as checkpoints so a late result cannot mark a newer edit as saved (`beginSave`, `settleSave`).

For [saving to disk](./USAGE.md#save-to-disk), pass a destination to
`executeDocumentSave(document, save, destination)`. A `current-path` must exactly match
the document's current path. Use `prompt` for Save As or an untitled document. A stale
path or a document switch during destination capture rejects the save before any write.

## Commands and keymaps

```typescript
import { createCommandRegistry } from "@md-editor/core";

const commands = createCommandRegistry();

commands.register({
  id: "format.bold",
  title: "Bold",
  placement: ["toolbar", "command-palette"], // also "editor-menu"
  keywords: ["strong"],
  when: (context) => context.document.getSnapshot().mode === "wysiwyg",
  run: (context) => {
    // ...
  },
});

await commands.dispatch("format.bold", { document: doc });
```

`list`, `listByPlacement` and `listAvailable` feed the toolbar, the command palette and menus from the same data. A command without `placement` appears in none of them. `listAvailable` and `dispatch` both apply `when` and handler availability: a missing/invalid handler, a `when` that returns false/throws, or a handler that explicitly returns `false` yields `false`; a normal void or async void handler yields `true` (handled). `true` means the command was accepted/handled, **not** that a document transaction was committed. `CommandRegistry.subscribe`/`version` notify host UI when commands are registered or unregistered.

`createKeymapRegistry` binds keys to command ids and reports conflicts with `findConflict`. `validateKeymapKey` checks a key string such as `Mod-Shift-H`.

## Editor runtime

`createEditorRuntime` combines a document, the command, keymap and feature registries. The built-in commands (`createBuiltInEditorFeature`, `createMarkdownFormattingFeature`, `createEditorSearchFeature`, `createBlockCommandsFeature`) cover generic Markdown editing only: formatting, block moves, find/replace, lint, and the source/WYSIWYG and focus/typewriter view axes. Commands that belong to an application or product-specific insertion UI (new/open/save, document history, settings, about, sidebar, AI writing, table/MDX/Mermaid insertion, CJK typography previews, link checking, HTML/PDF export and copying HTML) are registered by the host, so an external host never inherits our feature inventory. The MDX component registry is owned by the desktop/host and passed directly to the editor; core no longer carries it in `EditorRuntime`.

## Raw fragments

`collectRawFragments` and `serializeWithRawFragments` find the parts of a document that must be written back unchanged: front matter, HTML blocks, MDX components, MDX imports and expressions, and code fences.

## Development

```bash
pnpm test
pnpm typecheck
```
