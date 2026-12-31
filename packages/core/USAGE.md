# Using `@md-editor/core`

Practical guide to the headless domain model: document state, commands, keymaps and the runtime
that ties them together. For the reference summary, see [API map](#api-map) at the end.

Nothing here touches the DOM, CodeMirror or React. The same code runs in a browser, in a Tauri
webview, in Node, or in a test.

- [0.x migration](#0x-migration)
- [Minimal use](#minimal-use)
- [Recipes](#recipes)
  - [Switch WYSIWYG ↔ source](#switch-wysiwyg--source)
  - [Save to disk](#save-to-disk)
  - [Register commands and shortcuts](#register-commands-and-shortcuts)
  - [Let users remap shortcuts](#let-users-remap-shortcuts)
  - [Apply an external edit (AI, formatter)](#apply-an-external-edit-ai-formatter)
  - [Protect edits with a host edit signal](#protect-edits-with-a-host-edit-signal)
  - [Inject content into a renderer](#inject-content-into-a-renderer)
- [API map](#api-map)

## 0.x migration

- Replace `document.subscribe(listener)` with `document.subscribeSnapshot(listener)`. Read
  `document.getSnapshot()` inside the callback. Use `subscribeTransitions` for events, and keep
  `commands.subscribe` for command registrations.
- Replace the optional save flag with a required [save destination](#save-to-disk). A host may
  report any string as `SaveWarning.code`. Handle unfamiliar codes by displaying the message.
- Move these actions out of `EditorActionHandlers` and [register host commands](#register-commands-and-shortcuts).
  Their IDs no longer belong to `BuiltInCommandId`.

| Previous handler | Host command ID |
| --- | --- |
| `openCjkTypography` | `edit.cjkTypography` |
| `checkLinks` | `file.checkLinks` |
| `exportHtml` | `file.exportHtml` |
| `exportPdf` | `file.exportPdf` |
| `copyAsHtml` | `edit.copyAsHtml` |

The fixture functions `parseMarkdownFixture`, `roundTripMarkdownFixture`,
`serializeMarkdownDocument` and `normalizeMarkdownForComparison` and their types
`MarkdownBlockType`, `MarkdownBlock`, `MarkdownDocument` and `MarkdownRoundTripResult`
are gone. In tests, compare the original Markdown with the real snapshot or save checkpoint.
Normalize line endings to LF and preserve trailing spaces, including two-space hard breaks.

## Minimal use

<!-- readme-check -->
```ts
import { createDocumentState } from "@md-editor/core";

const document = createDocumentState({ markdown: "# Hello" });

// Read the current snapshot (immutable value object).
console.log(document.getSnapshot().mode); // "wysiwyg"

// Subscribe: the callback fires for any visible change (text, mode, path).
const unsubscribe = document.subscribeSnapshot(() => {
  const snapshot = document.getSnapshot();
  console.log(snapshot.markdown, snapshot.stateRevision);
});

unsubscribe();
```

`createDocumentState` accepts:

| Field | Type | Notes |
| --- | --- | --- |
| `markdown` | `string` | Optional; defaults to `""`. Normalized to `\n` line endings. |
| `mode` | `"wysiwyg" \| "source"` | Defaults to `"wysiwyg"`. |
| `filePath` | `string \| null` | Only metadata; core never touches the filesystem. |
| `getEditSignal` | `(snapshot: DocumentSnapshot) => AbortSignal` | Optional host-owned edit lifetime. Return one stable signal per access cycle; abort it to lock and return a fresh signal after unlock. |

Keep the `DocumentState` instance stable for the lifetime of the editor. It is the single source
of truth; renderers read snapshots from it and push user input back into it.

## Recipes

### Switch WYSIWYG ↔ source

Mode switching is a two-phase protocol: the renderer applies the mode first, then core commits it
with a compare-and-swap, and the renderer rolls back if the commit fails. Do not call
`document.commitMode()` directly — use `switchEditorModeSafely()` so the view and the snapshot
cannot disagree.

<!-- readme-check -->
```ts
import { createDocumentState, switchEditorModeSafely, type ModeRendererPort } from "@md-editor/core";

declare const renderer: ModeRendererPort;
const document = createDocumentState({ markdown: "# Hello" });

const next = document.getSnapshot().mode === "wysiwyg" ? "source" : "wysiwyg";
const result = switchEditorModeSafely(document, next, { renderer });

if (!result.ok) {
  console.error(result.error, result.message); // renderer refused, or the CAS lost
}
```

If you use `@md-editor/editor`, you never write this: the bridge already binds it to `Mod-/` and
runs the same call. This recipe is for hosts that build their own renderer.

### Save to disk

Replace `true` with `{ kind: "prompt" }` for Save As. Where you omitted the flag or passed
`false`, use the current path when available and prompt otherwise. Read the path and its
version immediately before starting the save. The port below accepts a host picker and a
write operation that checks any supplied version atomically with the write.

<!-- readme-check -->
```ts
import {
  executeDocumentSave, type DocumentState, type DocumentSavePort,
  type SaveDestination, type SaveOutcome,
} from "@md-editor/core";

export function makeSavePort(
  pick: (suggestion?: string) => Promise<string | null>,
  write: (path: string, markdown: string, expectedVersion?: string) => Promise<SaveOutcome>,
): DocumentSavePort {
  return async ({ destination, markdownLf }) => {
    if (destination.kind === "current-path") {
      return write(destination.path, markdownLf, destination.expectedVersion);
    }
    const path = await pick(destination.suggestedPath);
    if (path === null) {
      return { status: "cancelled", commit: "not-committed", phase: "dialog", reason: "dialog-cancelled" };
    }
    return write(path, markdownLf);
  };
}

export function saveCurrent(document: DocumentState, save: DocumentSavePort, versionFor: (path: string) => string) {
  const path = document.getSnapshot().filePath;
  const destination: SaveDestination = path
    ? {
        kind: "current-path",
        path,
        // Read the version while core captures the destination and checks document identity.
        get expectedVersion() { return versionFor(path); },
      }
    : { kind: "prompt" };
  return executeDocumentSave(document, save, destination);
}

export function saveAs(document: DocumentState, save: DocumentSavePort) {
  return executeDocumentSave(document, save, { kind: "prompt", suggestedPath: "notes.md" });
}
```

`executeDocumentSave` reads each field of the selected branch once, including inherited getters
and non-enumerable properties, then freezes a plain copy. The `current-path` value must exactly
match the current document's non-empty path. Use `prompt` for untitled documents or Save As.
If the path mismatches or a getter replaces the document, the promise rejects before core
allocates a checkpoint or calls the port. Catch the rejection and recheck the active document.
Low-level `beginSave` also copies the destination, but callers manage path matching themselves.

Omit `expectedVersion` if your platform has no version token. If the target changed or disappeared,
return a `conflict` before writing. Report a successful write with its actual `filePath`, any new
`version` and `warnings`. Check both `outcome` and `settlement` before updating host state.
A thrown write error yields `indeterminate` and requires verification. Core tracks intervening edits
and out-of-order completions. Use `isDiscardProtectionRequired(document.getSnapshot())` before closing.

Return a plain, stable `SaveOutcome` from the port. Avoid getters and later mutations, including
changes to the warnings array. When using `executeDocumentSave`, let it handle settlement.
Never try to settle the same checkpoint early from a proxy trap, a getter or the save port.

When wrapping the built-in `DocumentState`, pass the original checkpoint returned by `beginSave`
through to `settleSave`. Only the checkpoint must retain its identity. A wrapper may return a
copy of the settlement or keep a separate copy for logging. When the built-in state machine reads
the outcome, the returned `outcome` reflects the values it used, even if the executor and state
machine come from separate copies of the same core version.

### Register commands and shortcuts

Commands describe *what* can be done; keymaps describe *which chord* triggers it. Both are plain
registries, so the command palette, the menu bar and the keydown listener can read the same data.

<!-- readme-check -->
```ts
import {
  createCommandRegistry,
  createKeymapRegistry,
  createEditorRuntime,
  createDocumentState,
  createFeatureRegistry,
  createBuiltInEditorFeature,
} from "@md-editor/core";

const features = createFeatureRegistry();
features.register(createBuiltInEditorFeature());

const runtime = createEditorRuntime({
  document: createDocumentState({ markdown: "" }),
  features,
});

for (const command of runtime.commands.list()) {
  console.log(command.id, command.title);
}
```

`runtime.keymaps.list()` returns every built-in shortcut with its `owner`:

- `owner: "editor"` — the editor installs the binding itself (`format.*`, `editor.find`, `editor.replace`, `editor.editGraphicalCodeBlock`, `view.toggleSource`);
- anything else (the default) — the host installs it.

Host keydown listeners should install only keymaps that are not editor-owned; otherwise the same
chord is handled twice. Use `dispatch` for registered menu commands. The editor-only keymap ID
`editor.editGraphicalCodeBlock` has no core command. Its default is `Mod-Shift-Enter`.
For explicit calls, use the [editor port](../editor/USAGE.md#build-a-toolbar).

Register each supported command once. Pass the active document on every dispatch so a tab
switch cannot leave an export reading the previous document. Dispose registrations on teardown.

<!-- readme-check -->
```ts
import { createDocumentState, createEditorRuntime, type DocumentState } from "@md-editor/core";

export function createExportCommand(
  initial: DocumentState,
  exportHtml: (markdown: string) => Promise<boolean>,
) {
  const runtime = createEditorRuntime({ document: initial });
  const registration = runtime.commands.register({
    id: "file.exportHtml",
    title: "Export as HTML",
    placement: ["command-palette"],
    run: ({ document }) => exportHtml(document.getSnapshot().markdown),
  });
  return {
    dispatch: (document: DocumentState) => runtime.commands.dispatch("file.exportHtml", { document }),
    dispose: () => registration.dispose(),
  };
}

const first = createDocumentState({ markdown: "First" });
const next = createDocumentState({ markdown: "Second" });
const command = createExportCommand(first, async markdown => {
  console.log(markdown); // "Second" — provide your own compiler and writer here.
  return true;
});
await command.dispatch(next);
command.dispose();
```

`dispatch` checks the same `when` and handler availability as `listAvailable`: unknown ids,
missing/invalid handlers, unavailable `when`, and handlers explicitly returning `false` resolve to
`false`; normal void or async void handlers resolve to `true`. A `true` result means the command
was accepted/handled, not that a document transaction was committed. `runtime.commands.subscribe`
(and `runtime.commands.version`) keep UI lists in sync when commands are registered/unregistered.

### Let users remap shortcuts

`resolveKeymaps()` is the only merge rule: `null` or a blank chord means *unbind*, unknown ids are
ignored, and ids absent from the overrides keep their defaults. The returned map is complete and
authoritative for the editor: an id omitted from the effective map is unbound at runtime. Feed the
result to your keydown dispatcher and to the editor's `ports.setKeymaps()`.

<!-- readme-check -->
```ts
import { createBuiltInKeymaps, resolveKeymaps } from "@md-editor/core";

const effective = resolveKeymaps(createBuiltInKeymaps(), {
  "editor.find": "Mod-Shift-f",
  "lint.run": null, // explicitly unbound
});

console.log(effective.get("editor.find")); // "Mod-Shift-f"
console.log(effective.has("lint.run")); // false
```

Commands that belong to the application (new/open/save, settings, about, sidebar, AI writing) are
registered by the host, with its own ids and chords. Register them next to the domain defaults when
you build a merged table; the merge is just a spread, and `resolveKeymaps()` still applies the user
overrides afterwards:

<!-- readme-check -->
```ts
import {
  createBuiltInKeymaps,
  createCommandRegistry,
  createKeymapRegistry,
  resolveKeymaps,
} from "@md-editor/core";

const commands = createCommandRegistry();
const keymaps = createKeymapRegistry();

// A host command: id, default chord and run function all belong to the host.
commands.register({
  id: "file.save",
  title: "Save",
  run: async () => {
    /* hand the snapshot to your platform writer */
  },
});
keymaps.register({ id: "file.save", key: "Mod-s", commandId: "file.save" });

const merged = [...createBuiltInKeymaps(), ...keymaps.list()];
const effective = resolveKeymaps(merged, { "file.save": "Mod-Shift-s" });
console.log(effective.get("file.save")); // "Mod-Shift-s"
```

Validate user input before storing it:

<!-- readme-check -->
```ts
import { validateKeymapKey } from "@md-editor/core";

console.log(validateKeymapKey("Mod-Shift-p")); // null (valid)
console.log(validateKeymapKey("Hyper-p")); // "Unknown modifier: Hyper"
```

Defaults live in one place. `MARKDOWN_FORMATTING_KEYMAPS` holds the formatting commands,
`createBuiltInKeymaps()` returns every **domain** default, and `TOGGLE_SOURCE_SHORTCUT` exists so you
never copy the one chord the editor installs itself.

Chords for host-owned commands (new/open/save, settings, sidebar, AI writing) are not in core: those
commands belong to the application, so the application owns their ids and default chords. A host
that wants to reuse another host's table should import it from that host's own layer instead of
asking core to carry it.

<!-- readme-check -->
```ts
import { MARKDOWN_FORMATTING_KEYMAPS, TOGGLE_SOURCE_SHORTCUT } from "@md-editor/core";

console.log(MARKDOWN_FORMATTING_KEYMAPS.length, TOGGLE_SOURCE_SHORTCUT);
```

### Apply an external edit (AI, formatter)

External edits take a reservation first, so a queued composition cannot be clobbered mid-IME. The
renderer applies the text and returns a receipt; core finalizes it.

<!-- readme-check -->
```ts
import { createDocumentState } from "@md-editor/core";

const document = createDocumentState({ markdown: "# Hello" });
const snapshot = document.getSnapshot();

const reservation = document.reserveExternalEdit({
  operationId: "ai:continue",
  expectedGeneration: snapshot.documentGeneration,
  expectedContentRevision: snapshot.contentRevision,
});

if (reservation.status === "reserved") {
  // 1) call renderer.applyReservedExternalEdit(...) with the new text
  // 2) finalize with the receipt it returned
  // 3) release if you end up writing nothing
  document.releaseExternalEdit(reservation.reservation, "cancelled");
}
```

If you use the editor bridge, `ports.applyExternalEdit(request)` wraps all three steps.
If it returns `queued-composition`, await its `settled` promise for the final outcome.
The final result carries the same `operationId` for success, refusal or cancellation.

### Protect edits with a host edit signal

`getEditSignal` is optional. Without it, `document.getEditSignal?.()` returns `undefined`, the editor
bridge omits `editAccessToken`, and edit operations keep their existing behavior. When supplied to
`createDocumentState`, the callback owns the current access cycle:

- Return the **same** `AbortSignal` object for every call in one access cycle. Abort it to make the
  draft read-only. To unlock, replace the `AbortController` and return its new signal. Do not
  allocate a new controller inside the callback: core and the editor bridge bind prepared edits and
  serializable `editAccessToken` values to signal identity.
- While the signal is aborted, `applyEditorChange` and `reserveExternalEdit` return
  `{ status: "busy", activeOperationId: "document-read-only" }`, taking precedence over stale
  revision checks. `replaceDocument`, `reconcileExternalContent` and save settlement remain available
  while locked.
- Aborting or replacing the controller is host state, not a `DocumentState` transition. Refresh the
  renderer explicitly after changing the signal: with the editor bridge, call
  `ports.refreshDocumentEditPolicy?.()`. The bridge updates the read-only policy in place (selection
  and undo history survive), dismisses active suggestions on lock, and cancels a queued external edit.
  See [Lock editing with a host edit signal](../editor/USAGE.md#lock-editing-with-a-host-edit-signal)
  for the IME, settle and failure-handling sequence.
- Prepared editor edits are invalidated across access changes. An old `editAccessToken` (or a
  missing token while `getEditSignal` is enabled) fails closed as
  `{ status: "stale", reason: "document" }` even when `documentGeneration` and `contentRevision` did
  not change. Capture a fresh editor selection snapshot after unlock.
- `DocumentState.getEditSignal?()` and `isMutationBusy?()` are optional on the interface; custom
  implementations may omit them. Call them with optional chaining, and treat an unavailable lock or
  refresh capability as a failed lock attempt instead of assuming protection was applied.

<!-- readme-check -->
```ts
import { createDocumentState } from "@md-editor/core";

let access = new AbortController();
const document = createDocumentState({
  markdown: "# Draft",
  getEditSignal: () => access.signal,
});

function setLocked(locked: boolean): void {
  if (locked) {
    access.abort(); // core immediately refuses local changes and reservations
  } else {
    access = new AbortController(); // a fresh signal starts the next access cycle
  }
}

const beforeLock = document.getEditSignal?.();
setLocked(true);
const locked = document.reserveExternalEdit({
  operationId: "formatter:1",
  expectedGeneration: document.getSnapshot().documentGeneration,
  expectedContentRevision: document.getSnapshot().contentRevision,
});
if (locked.status === "busy") {
  console.log(locked.activeOperationId); // "document-read-only"
}

setLocked(false);
const afterUnlock = document.getEditSignal?.();
console.log(Boolean(beforeLock && afterUnlock && beforeLock !== afterUnlock)); // true
```

### Inject content into a renderer

`synchronizeRendererEvent()` is what the bridge calls for every transition. You only need it when
you write your own renderer integration.

<!-- readme-check -->
```ts
import { createDocumentState, synchronizeRendererEvent, type RendererSyncPort } from "@md-editor/core";

declare const renderer: RendererSyncPort;
const document = createDocumentState({ markdown: "# Hello" });

const unsubscribe = document.subscribeTransitions((event) => {
  const delivery = synchronizeRendererEvent(document, renderer, event);
  if (delivery.status === "sync-error") console.error(delivery);
});

unsubscribe();
```

## API map

Everything below is exported from `@md-editor/core`.

### Document state

| Export | Purpose |
| --- | --- |
| `createDocumentState(input)` | Create the state machine (`markdown`, `mode?`, `filePath?`, `getEditSignal?`). |
| `DocumentState` (type) | `getSnapshot`, `getEditSignal?`, `subscribeSnapshot`, `subscribeTransitions`, `applyEditorChange`, `replaceDocument`, `reconcileExternalContent`, `setDocumentPath`, `commitMode`, `reserveExternalEdit`, `finalizeExternalEdit`, `releaseExternalEdit`, `beginSave`, `settleSave`, `isMutationBusy?`. |
| `DocumentSnapshot` (type) | Immutable view: `markdown`, `mode`, `filePath`, `documentGeneration`, `stateRevision`, `contentRevision`, dirty flags. |
| `switchEditorModeSafely(document, mode, options)` | Two-phase mode switch with automatic rollback. |
| `synchronizeRendererEvent(document, renderer, event)` | Reconcile a renderer with a core transition. |

### Save & history

| Export | Purpose |
| --- | --- |
| `executeDocumentSave(document, save, destination)` | Runs the checkpoint → write → settle flow. |
| `markSaved(content)` | Mark an `EditorContent` model as saved after an external write. |
| `computeDirtyState(content)` | Derive dirty state from `rawMarkdown` and `savedRawMarkdown`. |
| `isDiscardProtectionRequired(snapshot)` | Whether closing would lose unsaved edits or a save still needs verification. |
| `resolveReplaceIntent(currentFilePath, nextFilePath)` | Decide same-vs-different document when replacing content. |
| `restoreDraftToDocument`, `revertDocumentToSnapshot` | Draft restore and history revert. |

### Commands, keymaps, features

| Export | Purpose |
| --- | --- |
| `createCommandRegistry()` | `register`, `unregister`, `dispatch` (exact id; `false` = unregistered/unavailable/unhandled), `list`, `listByPlacement`, `listAvailable` (`when` + handler availability), `subscribe`, `version`. |
| `createKeymapRegistry()` | `register`, `unregister`, `list`, `findConflict`, `version`. |
| `createFeatureRegistry()` | Group commands + keymaps behind one `setup()` call. |
| `createEditorRuntime(input)` | Bundles document + commands + keymaps + features (no MDX registry; hosts own it). |
| `createBuiltInEditorFeature()`, `createMarkdownFormattingFeature()`, `createEditorSearchFeature()`, `createBlockCommandsFeature()` | Domain feature descriptors. Host-owned commands (new/open/save, settings, about, sidebar, AI writing, table/MDX/Mermaid insertion) are registered by the application, not here. |
| `createBuiltInKeymaps()` | Domain default keymap table only (no runtime required). Host-owned chords are not included — see the host-registration example above. |
| `MARKDOWN_FORMATTING_KEYMAPS` | Formatting defaults (`KeymapDescriptor & { title }`). |
| `resolveKeymaps(base, overrides)` | Merge defaults with user overrides (`null`/blank = unbind). |
| `validateKeymapKey(key)` | Validate a chord string before storing it. |
| `TOGGLE_SOURCE_SHORTCUT` | The one chord the editor installs itself, so hosts never copy the literal. |

### Markdown content

| Export | Purpose |
| --- | --- |
| `createEditorContent(input)`, `serializeEditorContent(content)` | Internal content model ↔ Markdown (`input.rawMarkdown` etc.). |
| `serializeWithRawFragments(...)` | Emit Markdown while preserving protected ranges. |
| `collectRawFragments(markdown)`, `getRawFragmentSaveSource(...)`, `updateRawMarkdown(...)` | Front matter / MDX / HTML protection. |
| `clampCursorOffset(cursorOffset, markdown)` | Safe cursor math for external edits. |
| `RawFragmentRangeError`, `externalEditReservationBrand` | Error type and reservation brand. |

## Related packages

- [`@md-editor/editor`](../editor/USAGE.md) — the CodeMirror view, React component and ports.
- [`@md-editor/plugin-sdk`](../plugin-sdk/USAGE.md) — plugin contract and syntax plugins.
- [`@md-editor/markdown-fidelity`](../markdown-fidelity/USAGE.md) — front matter, images, outline.
