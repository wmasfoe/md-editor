# Using `@md-editor/editor`

The Markdown view: one CodeMirror 6 instance that shows a document rendered (WYSIWYG) or as source.
This guide covers the three integration levels, the props and ports you will actually use, and the
complete export map. For the reference list, jump to [API map](#api-map).

- [0.x migration](#0x-migration)
- [Pick an integration level](#pick-an-integration-level)
- [Recipes](#recipes)
  - [Theme it](#theme-it)
  - [Handle images, links and clipboard](#handle-images-links-and-clipboard)
  - [Turn on Markdown lint](#turn-on-markdown-lint)
  - [Show inline suggestions](#show-inline-suggestions)
  - [Replace a captured selection or submit an external edit](#replace-a-captured-selection-or-submit-an-external-edit)
  - [Lock editing with a host edit signal](#lock-editing-with-a-host-edit-signal)
  - [Handle read-only edits](#handle-read-only-edits)
  - [Register a host command without React](#register-a-host-command-without-react)
  - [Add syntax plugins](#add-syntax-plugins)
  - [Edit static Callout properties in WYSIWYG](#edit-static-callout-properties-in-wysiwyg)
  - [Remap shortcuts](#remap-shortcuts)
  - [Build a toolbar](#build-a-toolbar)
- [What you get for free](#what-you-get-for-free)
- [API map](#api-map)

## 0.x migration

If you pass a hand-built keymap to `setKeymaps`, add `editor.editGraphicalCodeBlock` to keep
graphical editing on `Mod-Shift-Enter`. An omitted entry now disables it. See [Remap shortcuts](#remap-shortcuts).
The default media viewer uses a native modal even with `takeFocus: false`.

| Previous API | Use instead |
| --- | --- |
| `InsertBlockInput` and `insertBlock({ kind: "markdown", markdown }, target)` | `ports.insertBlock(markdown, target)`. For a table object, first [build Markdown in the host](#register-a-host-command-without-react). |
| `InjectEditorStylesOptions`, `StyleElementPort`, `StyleInjectionPort` | Set `injectStyles` and `styleNonce` on the bridge or component. Use the React `theme` prop or apply `compileEditorTheme(theme)` variables to the parent. |
| `CodeBlockLanguageLoadObserver` | Query `CODE_BLOCK_LANGUAGES` or `findCodeBlockLanguage`. Loader observation is internal. |
| `MarkdownLintDiagnostic` | Read counts from `MarkdownLintRunResult` and `MarkdownLintFixAllResult`. Infer diagnostics from `await ports.runDocumentLint()`. |
| `MediaViewerContent`, `MediaViewerHandle`, `MediaViewerZoomPan` | Import these types from `@md-editor/plugin-sdk/syntax`. |
| `MediaViewerOptions` | Use `MediaViewerOpenOptions` from the same SDK entry. Inject translation through `createDefaultSyntaxPluginHostPorts(translate)`. |
| `DocumentSnapshot`, `DocumentStateEvent`, `EditorMode`, `ModePortResult`, `ModeReceipt`, `ModeRequest`, `RendererExternalEditReceipt`, `RendererSyncResult` from `/internals` | Import directly from `@md-editor/core`. |
| `installCodeBlockLineNumberGeometryFixture` and `CodeMirrorEditorTestingProbe` from `/react/testing` | Import the fixture and `RendererTestingProbe` from `@md-editor/editor/testing`. Keep using `inspectCodeMirrorEditorForTesting(ports)` from `/react/testing`. |

When importing media viewer types directly, add `@md-editor/plugin-sdk` to your own
dependencies. Strict dependency layouts only expose the editor’s copy to the editor.
Use the SDK range declared in your installed `@md-editor/editor` package. For this version run
`npm install @md-editor/plugin-sdk@^0.10.0`.

<!-- readme-check -->
```ts
import { createDefaultSyntaxPluginHostPorts } from "@md-editor/editor";
import type { MediaViewerOpenOptions, MediaViewerHandle } from "@md-editor/plugin-sdk/syntax";

export function preview(
  request: MediaViewerOpenOptions,
  translate: (key: string, fallback: string) => string,
): MediaViewerHandle | undefined {
  return createDefaultSyntaxPluginHostPorts(translate).openMediaViewer?.(request);
}
```

For libraries that already use the unstable `/internals` entry and emit declarations, annotate
exported style ports explicitly. Otherwise TypeScript may report TS4023 while trying to name
the private return type.

<!-- readme-check -->
```ts
import { createDocumentStylePort } from "@md-editor/editor/internals";

export const styles: ReturnType<typeof createDocumentStylePort> = createDocumentStylePort(document);
```

See the [core migration notes](../core/USAGE.md#0x-migration) for host commands, save targets and subscriptions.

## Pick an integration level

### 1. React component (most hosts)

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

That is the whole integration. Built-in shortcuts work already — including `Mod-/` to switch
between WYSIWYG and source — because the editor owns those bindings and performs the two-phase
mode switch itself. You do **not** need a `window` keydown listener, and you do **not** need
`onRendererPortsChange` unless you want the imperative ports.

Keep the `DocumentState` stable across renders. The component subscribes to it; it does not accept
a controlled `markdown` string.

### 2. Bridge (any framework, or plain DOM)

<!-- readme-check -->
```ts
import { createDocumentState } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";

const docState = createDocumentState({ markdown: "# Hello" });
const parent = globalThis.document.createElement("div"); // any HTMLElement
globalThis.document.body.appendChild(parent);

const bridge = createCodeMirrorEditorBridge({
  parent,
  document: docState,
  onSyncError: (error) => console.error(error.kind),
  onQueuedExternalEditResult: (result) => console.log(result.status),
});

bridge.ports.focus();
bridge.destroy();
```

The bridge keeps the view and the `DocumentState` in sync, binds built-in shortcuts, and exposes
`ports` (see [ports](#ports-reference)).

### 3. Renderer only (escape hatch)

`createCodeMirrorRenderer()` lives in `/internals` and is **not** a stable API. Use it only when you
need the DOM layer without a `DocumentState`; you then own mode switching, sync and saving.

## Recipes

### Theme it

Two independent knobs:

<!-- readme-check -->
```tsx
import { useState } from "react";
import { createDocumentState } from "@md-editor/core";
import { CodeMirrorEditor } from "@md-editor/editor/react";
import type { EditorTheme } from "@md-editor/editor";

const theme: EditorTheme = {
  colors: { canvasBg: "#101216", textColor: "#e6e6e6", primaryColor: "#6ea8fe" },
  typography: { fontSize: 16, lineHeight: 1.7, proseFontFamily: "Georgia, serif" },
  geometry: { contentMaxWidth: 760 },
};

export function Themed() {
  const [document] = useState(() => createDocumentState({ markdown: "# Hello" }));
  return <CodeMirrorEditor document={document} theme={theme} />;
}
```

`theme` compiles to `--theme-*` custom properties. If you prefer plain CSS, set the variables on any
ancestor instead — every one has a fallback, so a partial theme is fine:

```css
:root {
  --theme-bg: #101216;
  --theme-text: #e6e6e6;
  --theme-primary: #6ea8fe;
  --theme-content-width: 760px;
}
```

| Export | Use |
| --- | --- |
| `THEME_VARIABLES` | Every supported `--theme-*` name with its purpose; render a settings UI from it. |
| `compileEditorTheme(theme)` | `EditorTheme` → `Record<string, string>` of variables. |
| `injectStyles={false}` | You take over all CSS (the renderer stops injecting its own `<style>`). |

### Handle images, links and clipboard

<!-- readme-check -->
```tsx
import { useState } from "react";
import { createDocumentState } from "@md-editor/core";
import { CodeMirrorEditor } from "@md-editor/editor/react";

export function WithPlatformGlue() {
  const [document] = useState(() => createDocumentState({ markdown: "![diagram](./a.png)" }));
  return (
    <CodeMirrorEditor
      document={document}
      resolveImageSrc={(source) => new URL(source, window.location.href).toString()}
      openLinkTarget={(url) => window.open(url, "_blank")}
      writeClipboardText={(text) => navigator.clipboard.writeText(text)}
    />
  );
}
```

Built-in images and the default plugin media viewer open a native modal dialog in the host
document. In `MediaViewerOpenOptions`, `takeFocus: true` focuses the dialog itself.
With `false`, the browser chooses initial focus inside the modal. Background editors stay
unavailable in both cases. The viewer marks `backgroundRoot` inert when supplied, otherwise
it follows `host` up to the direct child of `document.body`. It preserves existing inert state
and releases a shared lock when the last viewer closes.

Tab and Shift+Tab cycle through available controls, falling back to the dialog when none
can take focus. Escape dismisses the active viewer. A nested viewer returns focus to its
opener when possible, including a control in a host dialog. On final dismissal the viewer
calls `restoreFocus` if supplied, otherwise it tries the opener.

When removing a widget, call `closeMediaViewerFor(host)` on the default host ports.
Teardown skips focus restoration. If focus is lost, the surviving viewer can resume on
Tab, Shift+Tab or Escape once any covering native dialog has closed.

### Turn on Markdown lint

`markdownlint` is an optional peer dependency: the editor does not bundle it.

<!-- readme-check -->
```tsx
import { useState } from "react";
import { createDocumentState } from "@md-editor/core";
import { CodeMirrorEditor } from "@md-editor/editor/react";
import { lint } from "markdownlint/sync";

export function Linted() {
  const [document] = useState(() => createDocumentState({ markdown: "# Title" }));
  return <CodeMirrorEditor document={document} enableMarkdownLint markdownlint={{ lint }} />;
}
```

Set `enableMarkdownLint` without an engine and the editor throws on purpose — silent "no
diagnostics" would be worse. At runtime you can swap the engine through
`ports.setMarkdownLintEngine(engine)` (late-loading engines) or toggle with `ports.setMarkdownLint`.

### Show inline suggestions

A spell checker, a glossary or a writing assistant can supply a queue of inline suggestions.

<!-- readme-check -->
```ts
import { createDocumentState } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";

const docState = createDocumentState({ markdown: "# Hello\n" });
const parent = globalThis.document.createElement("div");
globalThis.document.body.append(parent);

const bridge = createCodeMirrorEditorBridge({
  parent,
  document: docState,
  onSyncError: () => {},
  onQueuedExternalEditResult: () => {},
  onSuggestionAccepted: ({ id }) => console.log("Accepted", id),
});

bridge.ports.showSuggestion({
  items: [{ id: "draft-1", from: 0, to: 7, text: "# Welcome", originalText: "# Hello", badge: "Glossary" }],
  activeIndex: 0,
  labels: {
    accept: "Accept",
    dismiss: "Dismiss",
    viewportAbove: "Suggestion above",
    viewportBelow: "Suggestion below",
    viewportLocate: "Locate",
  },
});

bridge.ports.acceptSuggestion(); // or let Tab accept it inside the editor
```

When an accepted transaction changes the document, the editor calls `onSuggestionAccepted` once.
The host can look up the opaque `id` to record its own feedback. A regular document subscription
can observe text changes while the user is composing with an IME.

Viewport cue copy is no longer hardcoded in the editor; the host supplies it through
`suggestionLabels` (`viewportAbove`, `viewportBelow`, `viewportLocate`, plus `accept`/`dismiss` for
inline badges). The library only falls back to English defaults when a host omits these labels.

For replacements, the original passage gets a neutral accessible name from
`translateEditorMessage("editor.suggestion.originalTextAria", "Original text suggested for replacement")`.
In React, change `language` when switching locales. The editor reads the latest
`syntaxPluginHostPorts.translateEditorMessage` or, if absent, the top-level
`translateEditorMessage` prop. Without either translator it uses the English label.
You can replace the translator in the same render as the language change.

For the non-React bridge, keep the translator connected to the current locale and call
`ports.setLanguage(language)` with the new language. If you supply custom
`syntaxPluginHostPorts`, put the translator on those ports. Changing the language refreshes
the label even in read-only mode and preserves the selection and suggestion queue.
No additional field is required in `suggestionLabels`.

### Replace a captured selection or submit an external edit

Capture the selection before asking for confirmation. The editor binds its snapshot to
the instance and document revision. It can apply that range even if the current caret
has moved, as long as the captured document and text still match.

```ts
const selection = ports.getSelectionSnapshot();
const result = ports.applySelectionReplacement({
  ...selection,
  originalText: selection.text,
  replacement: "New text",
});
if (result.status === "applied") ports.focus();
```

The editor normalizes replacement text to LF before calculating the caret and groups a
committed replacement into one undo step. An unchanged replacement returns `noop`.

When the host supplies `getEditSignal` on `DocumentState`, `ports.getSelectionSnapshot()`
includes an opaque, serializable `editAccessToken?: string` that survives `structuredClone`,
`postMessage`, and IPC boundaries. The token is stable while the host returns the same signal and
changes when unlock replaces it. Spread the captured snapshot (or explicitly forward
`editAccessToken`) into `applySelectionReplacement` and `insertBlock`: while `getEditSignal`
is enabled, a missing or mismatched `editAccessToken` (including across lock/unlock
transitions) fails closed with `{ status: "stale", reason: "document" }`. A token captured before
lock stays stale after unlock even if `documentGeneration` and `contentRevision` are unchanged;
capture a fresh snapshot after unlocking instead of retrying an old request. When the host omits
`getEditSignal`, the token is omitted and requests without one still work.

Give each `applyExternalEdit` submission a unique `operationId`. If it returns
`queued-composition`, await `result.settled` before treating the edit as applied. The
bridge also calls `onQueuedExternalEditResult` once with the same final result and ID.

### Lock editing with a host edit signal

`DocumentState.getEditSignal?.()` is an optional host-owned edit lifetime. When omitted,
`getEditSignal?.()` is `undefined`, selection snapshots contain no `editAccessToken`, and all
operations keep their non-lock behavior. To lock editing, supply `getEditSignal` to
`createDocumentState` and coordinate it with the editor ports:

- Return the same `AbortSignal` object for every call in one access cycle. Abort it to lock the
  draft; to unlock, replace its `AbortController` and return the fresh signal. Creating a new
  controller inside `getEditSignal` breaks token stability and invalidates prepared edits.
- Core rejects `applyEditorChange` and `reserveExternalEdit` with
  `{ status: "busy", activeOperationId: "document-read-only" }` as soon as the signal is aborted,
  before stale version checks. `replaceDocument`, `reconcileExternalContent` and save settlement
  remain available while locked.
- Before locking, call `ports.cancelPendingExternalEdit?.()` so an external edit queued behind IME
  is cancelled, then wait while `ports.isComposing()` is true; do not abort the browser's
  composition. Lock only when no mutation is in flight (`!document.isMutationBusy?.()`) and widget
  drafts handled by `ports.settlePendingEdits?.()` settle successfully (`=== true`).
  `settlePendingEdits` currently flushes active table-cell drafts only; it does not commit an open
  Callout property input. Locking hides property controls and invalidates uncommitted Callout drafts,
  so commit or close them first. If `settlePendingEdits` is missing or returns false, or the view
  changed meanwhile, leave the draft editable and report the failure.
- Changing the signal does not emit a `DocumentState` transition. After aborting or replacing it,
  call `ports.refreshDocumentEditPolicy?.()` explicitly. The bridge reconfigures CodeMirror's
  read-only policy in place, preserving selection and undo history; on lock it also cancels a
  queued external edit and dismisses active suggestions. `ports.isReadOnly?.()` reports the effective
  `EditorState.readOnly` state after the refresh, including restrictions other extensions apply
  through that facet; it does not report `EditorView.editable.of(false)` alone.
- `ports.refreshDocumentEditPolicy` is required to complete a transition. If it is unavailable, fail
  the lock action instead of assuming the view is protected. If it throws, restore the previous
  host signal state, call it again to recover the opposite view policy, and report failure; if the
  recovery refresh also fails, remount or recreate the editor. Hosts should also refuse locking
  while a native save or write is in flight.
- `applySelectionReplacement` and `insertBlock` return `{ status: "stale", reason: "document" }`
  for expired or missing `editAccessToken` values while `getEditSignal` is enabled.
  `applyCjkTypographyPlan` likewise rejects a plan captured before that signal changed.

<!-- readme-check -->
```ts
import { createDocumentState } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";

export function createLockableEditor(parent: HTMLElement) {
  // One controller per access cycle: abort it to lock, replace it to unlock.
  let access = new AbortController();
  let destroyed = false;
  const document = createDocumentState({
    markdown: "# Draft",
    getEditSignal: () => access.signal,
  });
  const bridge = createCodeMirrorEditorBridge({
    parent,
    document,
    onSyncError: () => {},
    onQueuedExternalEditResult: () => {},
  });
  const { ports } = bridge;

  async function setLocked(locked: boolean): Promise<boolean> {
    const refresh = ports.refreshDocumentEditPolicy?.bind(ports);
    if (destroyed || !refresh) return false;
    // Keep repeated unlock calls idempotent so they do not rotate the access token.
    if (!locked && !access.signal.aborted) return true;
    const snapshot = document.getSnapshot();
    const sameView = () =>
      !destroyed &&
      document.getSnapshot().documentGeneration === snapshot.documentGeneration &&
      document.getSnapshot().filePath === snapshot.filePath;

    if (locked) {
      // Cancel queued external writes, but leave the browser's IME composition running.
      ports.cancelPendingExternalEdit?.();
      while (ports.isComposing() && sameView()) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      // Require a successful settle before changing either the signal or the view.
      if (
        !sameView() ||
        document.isMutationBusy?.() ||
        ports.settlePendingEdits?.() !== true
      ) {
        return false;
      }
    } else if (!sameView()) {
      return false;
    }

    const previous = access;
    if (locked) access.abort();
    else access = new AbortController();

    try {
      // Changing the signal emits no DocumentState transition; refresh the view now.
      refresh();
    } catch {
      // Restore the previous lock state and try to recover the opposite policy.
      if (locked) access = new AbortController();
      else access = previous;
      try {
        refresh();
      } catch {
        // Remount or recreate the editor if its view policy cannot be refreshed.
      }
      return false;
    }
    return true;
  }

  return {
    document,
    ports,
    setLocked,
    destroy() {
      destroyed = true;
      bridge.destroy();
      parent.remove();
    },
  };
}

const parent = globalThis.document.createElement("div");
globalThis.document.body.append(parent);
const editor = createLockableEditor(parent);
const beforeLock = editor.ports.getSelectionSnapshot();

if (await editor.setLocked(true)) {
  console.log(editor.ports.isReadOnly?.()); // true while locked
  console.log(
    editor.ports.applySelectionReplacement({
      ...beforeLock,
      originalText: beforeLock.text,
      replacement: "Ignored",
    }),
  ); // { status: "stale", reason: "document" }
}

if (await editor.setLocked(false)) {
  console.log(editor.ports.isReadOnly?.()); // false when no other restriction applies
  const fresh = editor.ports.getSelectionSnapshot();
  console.log(fresh.editAccessToken !== beforeLock.editAccessToken); // true
  console.log(
    editor.ports.applySelectionReplacement({
      ...beforeLock,
      originalText: beforeLock.text,
      replacement: "Ignored",
    }),
  ); // still stale: capture a fresh target after unlock
  console.log(
    editor.ports.applySelectionReplacement({
      ...fresh,
      originalText: fresh.text,
      replacement: "Updated",
    }).status,
  ); // "applied"
}
editor.destroy();
```

### Handle read-only edits

The editor checks CodeMirror’s `EditorState.readOnly` when committing a confirmed edit in
both source and WYSIWYG modes. `EditorView.editable.of(false)` alone controls DOM input
and still permits programmatic commands.

The host signal and view state are separate checks. `document.getEditSignal?.()?.aborted` becomes
true as soon as the host aborts the signal, and core rejects writes immediately. The view only
becomes read-only after `ports.refreshDocumentEditPolicy?.()` applies the policy; read
`ports.isReadOnly?.()` for the effective view state after that refresh (it can also be true because
of another extension). Both `getEditSignal?` and `isReadOnly?` are optional on custom
implementations; guard them and fail safe before a guarded write. See
[Lock editing with a host edit signal](#lock-editing-with-a-host-edit-signal) for the full sequence.

- If the document becomes read-only before confirmation, an otherwise valid `insertBlock`,
  `applySelectionReplacement` or `applyCjkTypographyPlan` write returns `{ status: "rejected" }`
  when only CodeMirror’s `EditorState.readOnly` is toggled, or `{ status: "stale", reason: "document" }`
  when the host-owned `getEditSignal` aborts or rotates across lock/unlock transitions.
  Existing validation results such as `stale`, `invalid-block`, `composing` and `noop` still apply.
  The refused write leaves the selection and undo/redo history intact.
- `acceptSuggestion()` returns `false` and keeps the queue. The acceptance callback stays
  silent. A graphical editor keeps its draft if Apply cannot write.
- Formatting, paragraph insertion and indentation shortcuts cannot make those edits while
  locked. Link opening, bracket navigation and movement between existing table cells still
  work. Tab can leave the last cell without adding a row or committing pending cell text.

### Register a host command without React

Put this code in a browser TypeScript entry using a bundler. The action captures the target before
opening the host prompt, then confirms the edit using the same snapshot. A toolbar, menu or
shortcut can call the same registered command.

<!-- readme-check -->
```ts
import { createDocumentState, createEditorRuntime } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";

// Local to the host. Count the header as one row and allow 1–100 rows and columns.
function createTableMarkdown(headers: readonly string[], rows: number): string | null {
  if (headers.length < 1 || headers.length > 100 || !Number.isInteger(rows) || rows < 1 || rows > 100) {
    return null;
  }
  const empty = "   ";
  const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const header = headers.map(label => label === "" ? empty : label.trim()
    .replace(/[\r\n]+/gu, " ")
    // Escape a pipe only when preceded by an even number of backslashes.
    .replace(/(?<!\\)(\\*)\|/gu, (match, slashes: string) =>
      slashes.length % 2 === 0 ? `\\${match}` : match));
  const body = row(headers.map(() => empty));
  return [row(header), row(headers.map(() => "---")), ...Array<string>(rows - 1).fill(body)].join("\n");
}

export function mount(root: HTMLElement) {
  const dom = root.ownerDocument;
  const editor = dom.createElement("div");
  const button = dom.createElement("button");
  const result = dom.createElement("output");
  button.textContent = "Insert table";
  root.append(button, result, editor);

  const document = createDocumentState({ markdown: "# Notes\n" });
  const { commands } = createEditorRuntime({ document });
  const bridge = createCodeMirrorEditorBridge({
    parent: editor,
    document,
    onSyncError: ({ kind }) => console.error(kind),
    onQueuedExternalEditResult: () => {},
  });
  const { ports } = bridge;
  const registration = commands.register({
    id: "host.choose-table",
    title: "Insert table",
    run() {
      const target = ports.getSelectionSnapshot();
      const rows = dom.defaultView?.prompt("Rows including the header", "3");
      if (rows == null) return;
      const markdown = createTableMarkdown(["Name | ID", "Notes"], Number(rows));
      if (markdown === null) {
        result.value = "Enter a whole number from 1 to 100.";
        return false;
      }
      const edit = ports.insertBlock(markdown, target);
      result.value = edit.status;
      if (edit.status === "applied") ports.focus();
    },
  });
  button.onclick = () => { void commands.dispatch("host.choose-table", { document }); };
  return () => {
    registration.dispose();
    bridge.destroy();
    button.remove();
    result.remove();
    editor.remove();
  };
}

mount(document.body);
```

`dispatch` returns `true` when the command handles the request, including opening a prompt that
the user later cancels. Read the edit result to decide whether to show success. To insert a template,
pass the Markdown string directly using the same capture and confirm flow. For asynchronous dialogs,
check that the original request is still active before submitting its captured target.

### Add syntax plugins

Math, diagrams and custom callouts arrive as `MarkdownSyntaxPlugin` objects (see
[`@md-editor/plugin-sdk`](../plugin-sdk/USAGE.md)).

<!-- readme-check -->
```tsx
import { useState } from "react";
import { createDocumentState } from "@md-editor/core";
import { CodeMirrorEditor } from "@md-editor/editor/react";
import type { MarkdownSyntaxPlugin } from "@md-editor/plugin-sdk/syntax";

const plugins: readonly MarkdownSyntaxPlugin[] = [];

export function WithPlugins() {
  const [document] = useState(() => createDocumentState({ markdown: "$$x^2$$" }));
  return <CodeMirrorEditor document={document} plugins={plugins} />;
}
```

### Edit static Callout properties in WYSIWYG

`mdxMode` enables MDX projection and `mdxComponents` provides the component lookup. The built-in
`Callout` gets inline editors for **static literal** `title` (`string`) and `type` (`enum`) attributes
when the host lookup exposes matching `props` metadata. For example, a `MdxComponentsLookup`
implementation can describe them directly:

<!-- readme-check -->
```tsx
import { useState } from "react";
import { createDocumentState } from "@md-editor/core";
import type { MdxComponentsLookup } from "@md-editor/editor";
import { CodeMirrorEditor } from "@md-editor/editor/react";

const mdxComponents: MdxComponentsLookup = {
  getByComponentName: (name) =>
    name === "Callout"
      ? {
          component: {
            displayName: "Callout",
            props: [
              { name: "title", type: "string" },
              { name: "type", type: "enum", values: ["info", "warning", "success", "danger"] },
            ],
          },
        }
      : undefined,
};

export function EditableCallout() {
  const [document] = useState(() =>
    createDocumentState({
      markdown: '<Callout type="info" title="Heads up">Body stays in source.</Callout>',
    }),
  );
  return <CodeMirrorEditor document={document} mdxMode mdxComponents={mdxComponents} />;
}
```

- Providing `props` is what enables the structured property controls. A `title` descriptor of type
  `"string"` and a `type` descriptor of type `"enum"` with at least one declared value enable their
  respective rows. With the Callout selected, `Alt+Enter` focuses a property control and `Tab` moves
  between controls. Children, dynamic expression props and other props remain source-only, and an
  accepted edit writes back to the MDX source range as one undo step.
- An older lookup that returns only `{ component: { displayName } }` without `props` remains
  supported: the Callout still renders, but its literal attributes are plain read-only text, no
  property controls are created, and `Alt+Enter` has no action.
- While CodeMirror is read-only (once `ports.isReadOnly?.()` reports true, including after a host
  lock via `getEditSignal` plus `refreshDocumentEditPolicy`), the property controls are hidden.
  Any uncommitted property draft opened before the lock is discarded rather than written across
  lock/unlock; it is not flushed by `ports.settlePendingEdits`, which only settles table-cell drafts.
  Property edits use the core reservation path, so a competing edit reservation rejects the write
  without corrupting the document.

### Remap shortcuts

Set `footnoteNavigationShortcut: false` when creating a bridge, or pass
`footnoteNavigationShortcut={false}` to `CodeMirrorEditor`, to let the host handle
`Mod+Enter`. This option is read when the bridge is created, not applied on later prop updates:
`CodeMirrorEditor` reads the React prop while creating its bridge on mount, so changing only this
prop does not update an existing bridge; recreate it or remount to change the option. By default the
option is `true`, so `Mod+Enter` jumps to the definition or returns to the reference during footnote
navigation. With the option off, use
`Tab` to focus the footnote button. In a list or quote where `Tab` indents, use
`Esc` then `Tab` when the button shows that hint. Use `Enter` to activate the button.

Before the first `setKeymaps` call the editor uses its defaults. Each call replaces the complete
table, including after a document reload. To retain defaults, merge overrides with
`resolveKeymaps(createBuiltInKeymaps(), overrides)`. In the overrides, an absent key keeps
its default and `null` or a blank string unbinds it. In the resulting map, a missing entry
means unbound. An empty map disables all configurable editor bindings.

<!-- readme-check -->
```ts
import { createBuiltInKeymaps, resolveKeymaps } from "@md-editor/core";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";

// `ports` arrives from `onRendererPortsChange` (React) or `bridge.ports` (vanilla).
declare const ports: CodeMirrorEditorPorts;

const effective = new Map(resolveKeymaps(createBuiltInKeymaps(), {
  "format.bold": "Mod-Shift-b",
  "editor.editGraphicalCodeBlock": "Mod-Shift-y",
  "view.toggleSource": null, // unbind Mod-/
}));
effective.set("editor.find", "Mod-f");
effective.set("editor.replace", "Mod-h");

ports.setKeymaps(effective);
```

```ts
import { createBuiltInKeymaps, createKeymapRegistry, resolveKeymaps } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";
import { createDocumentState } from "@md-editor/core";

const docState = createDocumentState({ markdown: "" });
const bridge = createCodeMirrorEditorBridge({
  parent: globalThis.document.createElement("div"),
  document: docState,
  onSyncError: () => {},
  onQueuedExternalEditResult: () => {},
});

const registry = createKeymapRegistry();
const effective = new Map(resolveKeymaps(createBuiltInKeymaps(), {
  "format.bold": "Mod-Shift-b",
  "editor.editGraphicalCodeBlock": "Mod-Shift-y",
  "view.toggleSource": null, // unbind Mod-/
}));
effective.set("editor.find", "Mod-f");
effective.set("editor.replace", "Mod-h");

bridge.ports.setKeymaps(effective);
bridge.destroy();
registry.list();
```

The map includes `editor.find` and `editor.replace`; omit either to unbind it.
The map is authoritative: an id that is absent has no chord, and a command's fixed alias follows
its command (unbind `format.codeBlock` and `Mod-Shift-k` stops working too).

`editor.editGraphicalCodeBlock` is an editor-owned keymap ID. Its descriptor uses the same
`commandId` for identification. Core registers no dispatchable command for it, so leave it
out of window listeners and native menu accelerators. For a toolbar use
`ports.openGraphicalCodeBlockEditor(request)` directly.

By default `Mod-Shift-Enter` checks the first word of the current closed fence's info string,
ignoring case. Exactly one active plugin must declare a matching `graphicalEditorShortcut.language`
and its `graphicalEditor.id` must be unique across all providers. Without a match the shortcut
opens nothing. In ordinary prose `Mod-Shift-Enter` still inserts a paragraph above, even if
graphical editing is remapped or disabled.

### Build a toolbar

Use the ports; do not re-implement editor semantics.

<!-- readme-check -->
```ts
import { createDocumentState } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";

const docState = createDocumentState({ markdown: "Draft" });
const bridge = createCodeMirrorEditorBridge({
  parent: globalThis.document.createElement("div"),
  document: docState,
  onSyncError: () => {},
  onQueuedExternalEditResult: () => {},
});

const { ports } = bridge;
const toggleBold = () => ports.executeFormatting("format.bold");
const target = ports.getSelectionSnapshot();
const markdown = "| Name | Notes |\n| --- | --- |\n|     |     |";
const table = ports.insertBlock(markdown, target);
if (table.status === "applied") ports.focus();
ports.openFind();
ports.toggleFocusMode();
console.log(ports.getViewModeState()); // { focus, typewriter }
bridge.destroy();
```

For a dialog, capture the target before opening it and pass that same snapshot on confirmation.
Pass the template as Markdown, including any meaningful indentation. With a valid target,
blank strings and non-string inputs return `invalid-block`.
While composing, `insertBlock` returns `composing` without queuing or moving the selection.
Retry with the same snapshot if it is still current. Partial selections inside fenced code or
tables are rejected, and a successful insertion is one undo step.

Graphical code editors are registered by syntax plugins. The host selects a plugin provider and
the target. The returned boolean reports whether the session started; the provider's draft becomes
Markdown only after the user applies it and the editor confirms the transaction.

<!-- readme-check -->
```ts
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { GraphicalCodeBlockEditorRequest } from "@md-editor/plugin-sdk/syntax";

export function createDiagram(ports: CodeMirrorEditorPorts) {
  const request: GraphicalCodeBlockEditorRequest = {
    providerId: "example.diagram-editor",
    target: { kind: "create", diagramType: "flow", infoString: "example-diagram" },
  };
  return ports.openGraphicalCodeBlockEditor(request);
}
```

Use `target: { kind: "record", recordId }` to open a projected block or
`target: { kind: "selection", language }` to edit the fence at the caret. The provider owns
its diagram types and initial source. The editor validates the provider and document on Apply.

## What you get for free

- **Built-in shortcuts.** `format.*` (bold, italic, headings, lists, code blocks…) and `Mod-/` for
  switching WYSIWYG ↔ source. Hosts listen for nothing. If a host *also* binds a chord, its
  `preventDefault` makes CodeMirror skip the event, so nothing runs twice.
- **One view for both modes.** Switching modes reconfigures CodeMirror; selection, scroll position
  and undo history survive. The Markdown text is never rewritten.
- **Cursor-aware markers.** `##`, `**`, `>` and friends are hidden until the cursor reaches them.
- **Container CSS.** The component imports its own layout CSS; the renderer injects content styles
  with CSS-variable fallbacks, so no Tailwind or app theme is required.

## API map

Entry points:

| Entry | Contents |
| --- | --- |
| `@md-editor/editor` | Bridge, chrome/diagnostics helpers, theme compilation, code-block language list. |
| `@md-editor/editor/react` | `CodeMirrorEditor`, `CodeMirrorEditorProps`. |
| `@md-editor/editor/testing` | Renderer harness for tests (`createRendererTestHarness`, fixtures). |
| `@md-editor/editor/react/testing` | DOM inspection helpers for component tests. |
| `@md-editor/editor/internals` | Unstable escape hatch (renderer, widgets, formatting commands). Not a supported API. |

### Props (`CodeMirrorEditor`)

| Prop | Purpose |
| --- | --- |
| `document` | Required `DocumentState` from core. Keep it stable. |
| `theme`, `injectStyles`, `styleNonce` | Theming and style injection. |
| `style`, `className`, `ariaLabel`, `hidden` | Container. |
| `codeBlockLineNumbers`, `showInlineStyleMarkers`, `focusDimOpacity` | View toggles. |
| `footnoteNavigationShortcut` | Defaults to `true`. Set to `false` to let the host handle `Mod+Enter`. Read at creation/mount time; changing the prop later does not update an existing bridge. The footnote button remains keyboard accessible. |
| `language`, `translateEditorMessage` | Localization of lint messages, notices and replacement suggestion labels. |
| `enableMarkdownLint`, `markdownlint` | Markdown lint (optional peer). |
| `plugins`, `syntaxPluginHostPorts` | Syntax plugins and their host ports. |
| `mdxMode`, `mdxComponents` | MDX documents and the component allow-list. Include `props` metadata to enable inline editing of static Callout `title`/`type`; see [Edit static Callout properties](#edit-static-callout-properties-in-wysiwyg). |
| `resolveImageSrc`, `openLinkTarget`, `writeClipboardText` | Platform glue. |
| `suggestionLabels`, `onSuggestionAccepted` | Host-provided suggestion chrome copy (including viewport cue text) and accepted-item callback. |
| `onSyncError`, `onQueuedExternalEditResult` | Diagnostics: `renderer-sync`, `local-change-rejected`, `mode-switch`. |
| `onRendererPortsChange` | Access the imperative ports (receives `null` on unmount). |
| `onCursorLineChange` | Cursor line for status bars and outlines. |

### Ports reference

| Group | Methods |
| --- | --- |
| Mode | `mode.applyMode`, `mode.rollbackMode` |
| Text & selection | `getSelectionSnapshot`, `setSelection`, `scrollToLine`, `focus`, `undo`, `redo` |
| Formatting | `executeFormatting(id)` |
| Blocks | `moveBlockUp`, `moveBlockDown`, `duplicateBlock`, `deleteBlock`, `insertBlock(markdown, snapshot)` |
| Search | `openFind`, `openReplace` |
| View | `setCodeBlockLineNumbers`, `setInlineStyleMarkers`, `setHostVisibility`, `toggleFocusMode`, `toggleTypewriterMode`, `getViewModeState` |
| Keys | `setKeymaps(map)` |
| Lint | `setMarkdownLint`, `setMarkdownLintEngine`, `configureMarkdownLint`, `getMarkdownLintState`, `recomputeMarkdownLint` |
| Suggestions | `showSuggestion`, `setSuggestionLabels`, `acceptSuggestion`, `dismissSuggestion`, `getSuggestion` |
| External edits | `applyExternalEdit`, `prepareImageInsertion` |
| Graphical code editor | `openGraphicalCodeBlockEditor` |
| Meta | `clientId`, `setLanguage` |
| Document edit protection | `isComposing`, `settlePendingEdits?`, `cancelPendingExternalEdit?`, `refreshDocumentEditPolicy?`, `isReadOnly?` — see [Lock editing with a host edit signal](#lock-editing-with-a-host-edit-signal). |

### Other exports

| Export | Purpose |
| --- | --- |
| `createCodeMirrorEditorBridge(options)` | Vanilla integration (see above). |
| `compileEditorTheme(theme)`, `THEME_VARIABLES` | Theme compilation and the variable contract. |
| `createDefaultSyntaxPluginHostPorts(translate?)` | Serve media viewer / callout widgets without app-ui. |
| `CODE_BLOCK_LANGUAGES`, `findCodeBlockLanguage(id)` | Language list for selectors. |
| `calculateDocumentMetrics(snapshot)` | Word/line counts for status bars. |

## Related packages

- [`@md-editor/core`](../core/USAGE.md) — document state, commands, keymaps.
- [`@md-editor/plugin-sdk`](../plugin-sdk/USAGE.md) — plugin contract and syntax plugins.
