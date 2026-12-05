# @md-editor/core

The editor's domain model: document state, the command and keymap registries, and the editor runtime that ties them together. Its implementation does not import the DOM, CodeMirror or React, so the same code runs in the desktop app, the web playground and the uTools plugin.

It depends only on `@md-editor/shared` — including the shared MDX component vocabulary (`@md-editor/shared/mdx`), so core never has to depend on the plugin SDK. It does not import `@md-editor/ai`. AI results reach it as plain data or command arguments, and network and model handling stay in the AI package. See the [capability boundaries](https://github.com/wmasfoe/md-editor/blob/main/docs/agent/architecture/capability_boundary_design_principles.md).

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

The state machine also handles:

- editor changes, which carry an origin so a renderer ignores its own echo (`applyEditorChange`);
- replacing the whole document and changing its path (`replaceDocument`, `setDocumentPath`);
- switching between WYSIWYG and source (`commitMode`, `switchEditorModeSafely`);
- external edits from plugins or AI, which reserve the document first and fail if it changed meanwhile (`reserveExternalEdit`, `finalizeExternalEdit`);
- saves, tracked as checkpoints so a late result cannot mark a newer edit as saved (`beginSave`, `settleSave`).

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

`list`, `listByPlacement` and `listAvailable` feed the toolbar, the command palette and menus from the same data. A command without `placement` appears in none of them. `when` decides whether a command is available, and a `when` that throws counts as unavailable.

`createKeymapRegistry` binds keys to command ids and reports conflicts with `findConflict`. `validateKeymapKey` checks a key string such as `Mod-Shift-H`.

## Editor runtime

`createEditorRuntime` combines a document, the command, keymap and feature registries and the MDX component registry. The built-in commands (`createBuiltInEditorFeature`, `createMarkdownFormattingFeature`, `createEditorSearchFeature`, `createBlockCommandsFeature`) cover the Markdown editing domain only: formatting, block moves, find/replace, lint, the source/WYSIWYG and focus/typewriter view axes, tables, MDX insertion, export and link checking. Commands that belong to an application (new/open/save, document history, settings, about, sidebar, AI writing) are registered by that application, so an external host never inherits our feature inventory.

## Raw fragments

`collectRawFragments` and `serializeWithRawFragments` find the parts of a document that must be written back unchanged: front matter, HTML blocks, MDX components, MDX imports and expressions, and code fences.

## Development

```bash
pnpm test
pnpm typecheck
```
