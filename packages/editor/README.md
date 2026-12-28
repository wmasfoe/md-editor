# @md-editor/editor

The editor view, built on [CodeMirror 6](https://codemirror.net/). It shows a Markdown document either rendered (WYSIWYG) or as source, using one `EditorView` for both.

> **Using it:** see [`USAGE.md`](./USAGE.md) for a task-oriented guide — minimal setup, common recipes, and the full export map.

## One editor, two modes

Many Markdown editors keep two editors, for example ProseMirror for rendering and CodeMirror for source, and convert between them. Conversion changes the text, moves the cursor and breaks the undo history.

Here the document is always the plain Markdown string. WYSIWYG mode adds decorations on top of it:

- **Same instance in both modes.** Switching modes reconfigures CodeMirror compartments. The view is not remounted, and the selection, scroll position and undo history stay.
- **Markers hide away from the cursor.** `##`, `**`, `>` and similar markers are hidden with `Decoration.replace` and shown again when the cursor reaches them.
- **The text is never rewritten.** What you see is a projection of the source, and what is saved is the source.

When CodeMirror marks a document read-only, the editor rechecks that state on confirmation.
[Read-only edits](./USAGE.md#handle-read-only-edits) explains which operations return
`rejected`, how suggestions and graphical drafts are retained, and which navigation keys remain available.

## What WYSIWYG mode renders

- **Headings** with a fold toggle, **blockquotes and callouts**, **lists** and **task lists**. Clicking a task checkbox toggles `[ ]` and `[x]` in the text.
- **Tables**: edit cells in place, add or remove rows and columns.
- **Code blocks** with highlighting, a language selector, a copy button and optional line numbers.
- **Inline marks**: bold, italic, strikethrough, inline code and links. Their markers show when the cursor touches them.
- **Images, front matter, HTML blocks and MDX components**, shown as widgets. The source stays the source.
- **Block tools**: move, duplicate and delete a block, and drag handles.
- **Input helpers**: smart pairs, `Tab` to step out of brackets and links, smart paste, focus mode and typewriter mode.

Syntax beyond CommonMark (math, Mermaid, directives, highlight) comes from plugins. The repository contains `@md-editor/syntax-plugins`, which is currently excluded from the npm release workflow; external hosts must supply compatible plugins separately.

## Markdown lint

Markdown lint is **not** bundled. `enableMarkdownLint` only works if the host injects an
engine at creation time; otherwise the editor throws immediately instead of silently
producing no diagnostics:

<!-- readme-check -->
```tsx
import { createDocumentState } from "@md-editor/core";
import { CodeMirrorEditor } from "@md-editor/editor/react";
import { lint } from "markdownlint/sync";

const state = createDocumentState({ markdown: "# Hello Inkpoint" });

<CodeMirrorEditor document={state} enableMarkdownLint markdownlint={{ lint }} />;
```

`markdownlint` is an optional peer dependency, so hosts that never enable lint do not
install it (1.2 MB plus its transitive packages).

## Inline suggestions

The package presents a queue of suggestions supplied by the host, including ghost text and multi-line previews. Use `Tab` to accept and `Esc` to dismiss. The editor invalidates suggestions when the cursor moves and calls the host after a suggestion changes the document in an accepted transaction. Correlate that callback with the suggestion's `id` to record feedback in the host.

## Using it

```bash
npm install @md-editor/core @md-editor/editor
# For the optional /react entrypoint:
npm install react react-dom
```

The package ships ESM JavaScript, TypeScript declarations and its own styles.
Use a browser bundler that handles CSS imports. The editor requires a DOM and
modern JavaScript APIs, including `Array.prototype.toSorted`; server rendering
should mount the editor on the client. Older WebViews require host-provided
polyfills and separate compatibility testing.

The editor installs its own runtime dependencies. If your code imports media viewer types
or other contracts from `@md-editor/plugin-sdk/syntax`, explicitly install
`@md-editor/plugin-sdk` as a direct dependency, even for type-only imports. Match the SDK
range in the installed editor’s `dependencies` (for this version, `npm install @md-editor/plugin-sdk@^0.10.0`).
Strict package layouts can hide transitive dependencies from your code.

If you publish declarations for a style port from the unstable `/internals` entry, annotate
the export with `ReturnType<typeof createDocumentStylePort>`. See the
[0.x migration examples](./USAGE.md#0x-migration). Math and Mermaid remain optional integrations.

Most hosts use the React component `CodeMirrorEditor` from `@md-editor/editor/react`, which wraps the bridge below. To mount it yourself, create a bridge with a `DocumentState` from `@md-editor/core`:

<!-- readme-check -->
```typescript
import { createDocumentState } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";

const state = createDocumentState({ markdown: "# Hello Inkpoint" });

const bridge = createCodeMirrorEditorBridge({
  parent: document.getElementById("editor")!, // any HTMLElement
  document: state,
  onSyncError: (error) => console.error(error),
  onQueuedExternalEditResult: () => {},
});

// The bridge keeps the view and the document state in sync.
// bridge.ports exposes mode switching, formatting commands, find, lint and suggestions.
bridge.ports.focus();

bridge.destroy();
```

`createCodeMirrorEditorBridge` also accepts `plugins`, `resolveImageSrc`, `openLinkTarget`, `mdxMode`, `mdxComponents`, `enableMarkdownLint` and `writeClipboardText`.

`footnoteNavigationShortcut` defaults to `true` for both the bridge and `CodeMirrorEditor`.
Set it to `false` when the host handles `Mod+Enter` for an action such as form submission.
Footnote navigation stays available with `Tab`, or `Esc` then `Tab` where `Tab` edits the document.
Press `Enter` on the focused button to jump to the definition or return to the reference.

## React integration: `@md-editor/editor/react`

Standalone React integration for `@md-editor/editor`. It exports `CodeMirrorEditor` and `CodeMirrorEditorProps`, mounts the browser editor, subscribes to document snapshots and disposes the bridge on unmount. React is an optional peer of the editor package. The integration has no dependency on application UI, application localization or a platform runtime.

### Usage

<!-- readme-check -->
```tsx
import { useState } from "react";
import { createDocumentState } from "@md-editor/core";
import { CodeMirrorEditor } from "@md-editor/editor/react";

export function Editor() {
  const [document] = useState(() => createDocumentState({ markdown: "# Hello" }));
  return <CodeMirrorEditor document={document} style={{ height: "100vh" }} />;
}
```

Keep the `DocumentState` stable across renders. Observe changes through `document.subscribeSnapshot`; the component does not accept a controlled Markdown `value`. It forwards configuration and host callbacks to the browser editor. Optional syntax plugins, MDX metadata, image resolution, link handling, clipboard access and suggestion labels are injected through props.

`onRendererPortsChange` reports editor ports on mount and `null` on cleanup. Import port and suggestion types directly from `@md-editor/editor`. Changes to styling, visibility and editor configuration update the current view; React StrictMode cleanup disposes each created bridge.

Use the `language` prop to refresh lint diagnostics and `translateEditorMessage` for the [accessible name of replaced text](./USAGE.md#show-inline-suggestions). The host supplies the current locale and suggestion labels. Applications using this repository's outline and settings can use `AppEditor` from `@md-editor/app-ui`.

See the integration guide for [remapping graphical editing](./USAGE.md#remap-shortcuts) and [native modal media viewers](./USAGE.md#handle-images-links-and-clipboard).

### Styles and tests

Container CSS is imported by the component. The browser editor owns and injects its content styles, with CSS variable fallbacks; application Tailwind styles and `EditorUiProvider` are not required. Mount the component on the client in a DOM environment.

`@md-editor/editor/react/testing` exposes React editor test helpers. Production React code should use `@md-editor/editor/react`.

```bash
pnpm --filter @md-editor/editor test
pnpm --filter @md-editor/editor typecheck
```

Only React consumers need to install React (`>=18.3.0 <20`). The main
`@md-editor/editor` entrypoint has no React runtime or type dependency. The adapter
does not import React DOM; your application supplies its own React renderer.
The optional peer applies to the whole package, so an installed React version may
still be checked by the package manager. Using `/react` without React fails during
module resolution or bundling.

## Styles and theming

This package owns its own styles. It renders the editor DOM, so it also ships the
rules for that DOM — the same approach CodeMirror itself takes (`EditorView.baseTheme`
plus `style-mod`) and Tiptap takes (`createStyleTag` plus a `style.ts` constant).

Styles are injected automatically when a renderer is created. No CSS import is
needed, and no host class is required:

```typescript
createCodeMirrorEditorBridge({ parent, document: state, /* ... */ });
// a single <style id="md-editor-renderer-style"> is appended to document.head
```

<!-- readme-check -->
```ts
import { createDocumentState } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";

// Opt out of injected styles and supply your own (e.g. under a strict CSP).
const bridge = createCodeMirrorEditorBridge({
  parent: document.body,
  document: createDocumentState({ markdown: "" }),
  injectStyles: false,
  styleNonce: "nonce-from-your-csp",
  onSyncError: (error) => console.error(error),
  onQueuedExternalEditResult: () => {},
});
bridge.destroy();
```

Injection is idempotent — mounting several editors or hot-reloading never stacks
duplicate rules. Pass `injectStyles: false` to opt out and bring your own CSS, or
`styleNonce` when your CSP requires a nonce — both are accepted by
`createCodeMirrorEditorBridge` (and the React component) as of 0.5, not only by the
low-level renderer. They are creation-time options: changing them remounts the editor.

### Theming through the `theme` prop

`CodeMirrorEditor` accepts a `theme` object that compiles to `--theme-*` variables on the
host element, so it wins over a `:root` declaration from the page:

```tsx
<CodeMirrorEditor
  document={state}
  theme={{
    base: "dark",                                        // maps to `color-scheme`
    colors: { canvasBg: "#1c1b1a", primaryColor: "#2f81f7" },
    typography: { fontSize: 17, proseFontFamily: "Charter", lineHeight: 1.8 },
    geometry: { contentMaxWidth: 760 },
  }}
/>
```

`compileEditorTheme(theme)` is exported if you need the raw variable dictionary (for
example to feed your own CSS pipeline). The nine typography props that older versions
exposed (`fontSize`, `proseFontFamily`, `lineHeight`, …) were removed in 0.5; use
`theme.typography` / `theme.geometry` instead.

### Theme variables

Every color, font and spacing value is read as `var(--theme-xxx, <fallback>)`.
All 71 variables carry a fallback, so an editor with no theme at all still looks
right. Provide any subset on an ancestor element (usually `:root`) to theme it:

```css
:root {
  --theme-bg: #ffffff;
  --theme-text: #24292f;
  --theme-primary: #0969da;
}
```

`THEME_VARIABLES` exports the full contract (name, group, purpose) and
the `injectStyles` and `styleNonce` bridge options control style injection. `@md-editor/app-ui`'s
`compileThemeCss()` generates the same variables from a theme configuration.

Scope comes from this package's own classes (`.cm-md-editor`, set via
`EditorView.editorAttributes`), not from a host-provided wrapper.

## Layout

```
src/
├── bridge.ts       # createCodeMirrorEditorBridge: ties a DocumentState to a renderer
├── renderer/       # the renderer and its controller
├── react/          # optional React component and /react/testing helpers
├── mode.ts         # the mode compartment and mode switching
├── markdown/       # Markdown parsing and the range index
├── wysiwyg/        # decorations, widgets, editing commands and input handling
├── lint/           # markdownlint integration and diagnostics
├── media-viewer/   # click-to-zoom for images and Mermaid diagrams
├── plugins/        # the syntax plugin registry
└── testing.ts      # test helpers, exported as @md-editor/editor/testing
```

## Development

```bash
pnpm test
pnpm typecheck
pnpm lint
```
