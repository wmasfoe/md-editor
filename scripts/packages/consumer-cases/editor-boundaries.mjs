export default {
  positiveCases: [
    {
      id: "editor-boundaries-vanilla-host",
      phase: "non-react",
      requires: ["@md-editor/core", "@md-editor/editor"],
      source: `import { createDocumentState, createEditorRuntime } from "@md-editor/core";
import {
  createCodeMirrorEditorBridge,
  type CodeMirrorEditorExternalEditSettlement,
  type EditorSelectionSnapshot,
  type InsertBlockResult,
  type SuggestionAcceptedEvent,
} from "@md-editor/editor";

export function mount(parent: HTMLElement) {
  const document = createDocumentState({ markdown: "Draft" });
  const runtime = createEditorRuntime({ document });
  const acceptedIds = new Set<string>();
  const unsubscribe = document.subscribeSnapshot(() => {
    parent.dataset.words = String(document.getSnapshot().markdown.split(/\\s+/u).length);
  });
  const bridge = createCodeMirrorEditorBridge({
    parent,
    document,
    injectStyles: true,
    styleNonce: "host-nonce",
    suggestionLabels: { accept: "Use alternative" },
    onSyncError(error) { console.error(error.kind); },
    onSuggestionAccepted(event: SuggestionAcceptedEvent) { acceptedIds.add(event.id); },
    onQueuedExternalEditResult(result) { parent.dataset.settledOperation = result.operationId; },
  });
  const { ports } = bridge;
  const table = ["| Task | Owner |", "| --- | --- |", "|   |   |", "|   |   |"].join("\\n");
  const template = "> Review before publishing.";
  const prepareBlock = () => {
    const selection: EditorSelectionSnapshot = ports.getSelectionSnapshot();
    return (markdown: string): InsertBlockResult => ports.insertBlock(markdown, selection);
  };
  let confirmTable: (() => ReturnType<typeof ports.insertBlock>) | undefined;
  const registration = runtime.commands.register({
    id: "host.open-table",
    title: "Choose table size",
    run() {
      const insert = prepareBlock();
      confirmTable = () => insert(table);
    },
  });

  return {
    showTable: () => runtime.commands.dispatch("host.open-table", { document }),
    confirmTable: () => confirmTable?.(),
    insertTemplate: () => prepareBlock()(template),
    captureReplacement() {
      const selection = ports.getSelectionSnapshot();
      return (text: string) => ports.applySelectionReplacement({
        ...selection, originalText: selection.text, replacement: text,
      });
    },
    showAlternative(text: string) {
      const { from, to, head, text: originalText } = ports.getSelectionSnapshot();
      ports.showSuggestion({
        items: [{ id: "local-alternative", from, to, text, originalText, badge: "Glossary" }],
        cursorAnchor: head,
      });
      return ports.getSuggestion()?.items[0]?.id;
    },
    hasAccepted: (id: string) => acceptedIds.has(id),
    async importEdit(operationId: string, markdown: string, signal: AbortSignal) {
      const { documentGeneration, contentRevision } = document.getSnapshot();
      const submitted = ports.applyExternalEdit({
        operationId, markdown, signal, selection: "end",
        expectedGeneration: documentGeneration, expectedContentRevision: contentRevision,
      });
      const settled: CodeMirrorEditorExternalEditSettlement =
        submitted.status === "queued-composition" ? await submitted.settled : submitted;
      if (settled.status === "applied") ports.focus();
      return settled;
    },
    destroy() {
      unsubscribe();
      registration.dispose();
      bridge.destroy();
    },
  };
}
`,
      runtimeSource: `import assert from "node:assert/strict";
import { createDocumentState, createEditorRuntime } from "@md-editor/core";

const document = createDocumentState({ markdown: "Draft" });
const runtime = createEditorRuntime({ document });
const context = { document };
let pending;
let enabled = true;
const registration = runtime.commands.register({
  id: "host.open-table", title: "Choose table size",
  when: () => enabled,
  run({ document: target }) {
    pending = { snapshot: target.getSnapshot(), rows: 3, columns: 2 };
  },
});
assert.equal(await runtime.commands.dispatch("HOST.OPEN-TABLE", context), false);
assert.equal(await runtime.commands.dispatch("table.insert", context), false);
assert.equal(await runtime.commands.dispatch("host.open-table", context), true);
assert.equal(pending.snapshot.markdown, "Draft");
assert.equal(pending.rows, 3);
assert.equal(pending.columns, 2);
assert.equal(document.getSnapshot().markdown, "Draft");
enabled = false;
assert.equal(await runtime.commands.dispatch("host.open-table", context), false);
registration.dispose();
assert.equal(await runtime.commands.dispatch("host.open-table", context), false);
`,
    },
    {
      id: "editor-boundaries-react-host",
      phase: "react",
      requires: ["@md-editor/core", "@md-editor/editor", "@md-editor/editor/react"],
      source: `import { useRef, useState } from "react";
import { createDocumentState } from "@md-editor/core";
import type { CodeMirrorEditorPorts, SuggestionAcceptedEvent } from "@md-editor/editor";
import { CodeMirrorEditor, type CodeMirrorEditorProps } from "@md-editor/editor/react";

export function Editor({ onAccept }: { onAccept: (event: SuggestionAcceptedEvent) => void }) {
  const [document] = useState(() => createDocumentState({ markdown: "Draft" }));
  const ports = useRef<CodeMirrorEditorPorts | null>(null);
  const [lastOperation, setLastOperation] = useState("");
  const props = {
    document,
    injectStyles: true,
    styleNonce: "host-nonce",
    suggestionLabels: { accept: "Use" },
    onSuggestionAccepted: onAccept,
    onRendererPortsChange(next) { ports.current = next; },
    onQueuedExternalEditResult(result) {
      if (result.status === "applied") setLastOperation(result.operationId);
    },
  } satisfies CodeMirrorEditorProps;

  function suggest() {
    const editor = ports.current;
    if (!editor) return;
    const { from, to, text } = editor.getSelectionSnapshot();
    editor.showSuggestion({ items: [{ id: "spell", from, to, originalText: text, text: "Review" }] });
  }

  function insert(markdown: string) {
    const editor = ports.current;
    if (editor) return editor.insertBlock(markdown, editor.getSelectionSnapshot());
  }

  return <><button onClick={suggest}>Review</button><output>{lastOperation}</output>
    <button onClick={() => insert("<Note />")}>Insert note</button>
    <CodeMirrorEditor {...props} />
  </>;
}
`,
      runtimeSource: `import assert from "node:assert/strict";
import { createElement } from "react";
import { createDocumentState } from "@md-editor/core";
import { CodeMirrorEditor } from "@md-editor/editor/react";

const onSuggestionAccepted = () => {};
const element = createElement(CodeMirrorEditor, {
  document: createDocumentState({ markdown: "Draft" }),
  suggestionLabels: { accept: "Use" },
  onSuggestionAccepted,
});
assert.equal(element.type, CodeMirrorEditor);
assert.equal(element.props.onSuggestionAccepted, onSuggestionAccepted);
assert.equal(element.props.suggestionLabels.accept, "Use");
`,
    },
    {
      id: "editor-boundaries-removed-fields",
      phase: "non-react",
      requires: ["@md-editor/core", "@md-editor/editor"],
      source: `import type { EditorActionHandlers, EditorRuntime, EditorRuntimeInput } from "@md-editor/core";
import type {
  CodeMirrorEditorBridgeOptions, CodeMirrorEditorPorts, SuggestionAcceptedEvent,
  SuggestionInput, SuggestionItem, SuggestionLabels,
} from "@md-editor/editor";
// @ts-expect-error The old AI-specific enum is no longer exported.
import type { AiSuggestionKind } from "@md-editor/editor";
// @ts-expect-error The global editor notice event is no longer exported.
import { EDITOR_USER_NOTICE_EVENT } from "@md-editor/editor";
// @ts-expect-error The global editor notice dispatcher is no longer exported.
import { dispatchEditorUserNotice } from "@md-editor/editor";
// @ts-expect-error The global editor notice payload is no longer exported.
import type { EditorUserNoticeDetail } from "@md-editor/editor";

declare const actions: EditorActionHandlers;
declare const runtime: EditorRuntime;
declare const runtimeInput: EditorRuntimeInput;
declare const bridgeOptions: CodeMirrorEditorBridgeOptions;
declare const ports: CodeMirrorEditorPorts;
declare const item: SuggestionItem;
declare const labels: SuggestionLabels;
declare const event: SuggestionAcceptedEvent;
declare const suggestion: SuggestionInput;

void actions.executeFormatting;
void runtime.commands.dispatch;
void runtimeInput.document;
void bridgeOptions.onSuggestionAccepted;
void item.badge;
void labels.accept;
void event.id;
void suggestion.items;
// @ts-expect-error A table dialog is a host action.
void actions.openInsertTableDialog;
// @ts-expect-error An MDX menu is a host action.
void actions.openMdxComponentMenu;
// @ts-expect-error Core does not own an MDX registry.
void runtime.mdxComponents;
// @ts-expect-error An MDX registry cannot be injected into core.
void runtimeInput.mdxComponents;
// @ts-expect-error Use onSuggestionAccepted.
void bridgeOptions.onAiSuggestionAccepted;
// @ts-expect-error Use suggestionLabels.
void bridgeOptions.aiSuggestionLabels;
// @ts-expect-error Use setSuggestionLabels.
void ports.setAiSuggestionLabels;
// @ts-expect-error Categorization belongs to the host.
void item.kind;
// @ts-expect-error Categorization belongs to the host.
void event.kind;
// @ts-expect-error Supply a localized badge on each item.
void labels.kindFix;
// @ts-expect-error Supply a localized badge on each item.
void labels.kindStyle;
// @ts-expect-error The scroll phase remains internal.
void suggestion.hasScrolledIntoView;
// @ts-expect-error Read the selected entry from the queue.
void suggestion.from;
// @ts-expect-error The old flattened shape has no queue.
ports.showSuggestion({ from: 0, to: 0, text: "Draft" });
// @ts-expect-error Use a queue object, even for a single entry.
ports.showSuggestion([item]);
`,
    },
    {
      id: "editor-boundaries-removed-react-props",
      phase: "react",
      requires: ["@md-editor/editor/react"],
      source: `import type { CodeMirrorEditorProps } from "@md-editor/editor/react";

declare const props: CodeMirrorEditorProps;
void props.suggestionLabels;
void props.onSuggestionAccepted;
// @ts-expect-error The component no longer accepts provider-specific labels.
void props.aiSuggestionLabels;
// @ts-expect-error The component no longer accepts a provider-specific callback.
void props.onAiSuggestionAccepted;
`,
    },
  ],
  negativeCases: [
    {
      id: "editor-boundaries-no-global-notice-export",
      phase: "non-react",
      requires: ["@md-editor/editor"],
      source: `import { EDITOR_USER_NOTICE_EVENT } from "@md-editor/editor";
void EDITOR_USER_NOTICE_EVENT;
`,
      expectedDiagnosticCodes: [2305],
      expectedMessageIncludes: "EDITOR_USER_NOTICE_EVENT",
      runtimeImport: { entry: "@md-editor/editor", exportName: "EDITOR_USER_NOTICE_EVENT" },
    },
  ],
};
