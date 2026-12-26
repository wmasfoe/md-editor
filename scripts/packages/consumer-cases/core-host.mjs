const hostCommands = [
  ["edit.cjkTypography", "openCjkTypography"],
  ["file.checkLinks", "checkLinks"],
  ["file.exportHtml", "exportHtml"],
  ["file.exportPdf", "exportPdf"],
  ["edit.copyAsHtml", "copyAsHtml"],
];
const ids = JSON.stringify(hostCommands.map(([id]) => id));
const core = { phase: "non-react", requires: ["@md-editor/core"] };

export const positiveCases = [
  {
    ...core,
    id: "host-registers-migrated-commands",
    source: `import {
  createBuiltInEditorFeature, createEditorRuntime, createFeatureRegistry,
  type BuiltInCommandId, type DocumentState, type EditorActionHandlers,
} from "@md-editor/core";

export function register(document: DocumentState, record: (id: string, text: string) => boolean) {
  const features = createFeatureRegistry();
  features.register(createBuiltInEditorFeature());
  const { commands } = createEditorRuntime({ document, features });
  const stop = commands.subscribe(() => console.log(commands.version));
  const registrations = ${ids}.map(id => commands.register({
    id, title: id, placement: ["command-palette"],
    run: context => record(id, context.document.getSnapshot().markdown),
  }));
  const lint: BuiltInCommandId = "lint.run";
  const actions: EditorActionHandlers = { runMarkdownLint: () => true };
  void commands.dispatch(lint, { document, actions });
  return () => { stop(); registrations.forEach(item => item.dispose()); };
}
`,
    // 空的 FeatureRegistry 不会安装内置命令，先验证保留的命令确实已出现。
    runtimeSource: `import assert from "node:assert/strict";
import {
  createBuiltInEditorFeature, createDocumentState, createEditorRuntime, createFeatureRegistry,
} from "@md-editor/core";

const features = createFeatureRegistry();
features.register(createBuiltInEditorFeature());
const document = createDocumentState({ markdown: "first" });
const next = createDocumentState({ markdown: "second" });
const { commands } = createEditorRuntime({ document, features });
const ids = ${ids};
const defaults = commands.list().map(command => command.id);
assert.ok(defaults.includes("lint.run"));
assert.deepEqual(defaults.filter(id => ids.includes(id)), []);
const versions = [];
const stop = commands.subscribe(() => versions.push(commands.version));
for (const id of ids) {
  assert.equal(await commands.dispatch(id, { document }), false, id);
  const texts = [];
  const command = commands.register({
    id, title: id, placement: ["command-palette"],
    run({ document: current }) {
      texts.push(current.getSnapshot().markdown);
      return current === next;
    },
  });
  assert.equal(commands.listByPlacement("command-palette").filter(item => item.id === id).length, 1);
  assert.equal(await commands.dispatch(id, { document }), false, id);
  assert.equal(await commands.dispatch(id, { document: next }), true, id);
  assert.deepEqual(texts, ["first", "second"]);
  command.dispose();
  assert.equal(await commands.dispatch(id, { document: next }), false, id);
}
stop();
assert.equal(versions.length, ids.length * 2);
`,
  },
  {
    ...core,
    id: "core-document-subscriptions-and-renderer-contracts",
    source: `import type {
  DocumentSnapshot, DocumentState, DocumentStateEvent, EditorMode, ModePortResult,
  ModeReceipt, ModeRequest, ModeRendererPort, RendererExternalEditReceipt, RendererSyncPort,
  RendererSyncResult,
} from "@md-editor/core";

export function observe(document: DocumentState, renderer: RendererSyncPort) {
  const stopSnapshot = document.subscribeSnapshot(() => {
    const snapshot: DocumentSnapshot = document.getSnapshot();
    const mode: EditorMode = snapshot.mode;
    console.log(mode);
  });
  const stopTransitions = document.subscribeTransitions((event: DocumentStateEvent) => {
    const result: RendererSyncResult = renderer.sync(event);
    console.log(result.status);
  });
  return () => { stopSnapshot(); stopTransitions(); };
}

export function apply(renderer: ModeRendererPort, request: ModeRequest) {
  const result: ModePortResult = renderer.applyMode(request);
  if (result.status === "applied") {
    const receipt: ModeReceipt = result.receipt;
    return () => renderer.rollbackMode(receipt);
  }
}

export function readEdit(receipt: RendererExternalEditReceipt): string {
  return receipt.markdown;
}
`,
    runtimeSource: `import assert from "node:assert/strict";
import { createDocumentState } from "@md-editor/core";

const document = createDocumentState({ markdown: "" });
assert.equal("subscribe" in document, false);
const snapshots = [];
const transitions = [];
const stopSnapshot = document.subscribeSnapshot(() => snapshots.push(document.getSnapshot().markdown));
const stopTransitions = document.subscribeTransitions(event => transitions.push(event.transition.kind));
const edit = sequence => document.applyEditorChange(String(sequence), {
  kind: "renderer", clientId: "consumer", sequence,
});
edit(1);
stopSnapshot();
edit(2);
stopTransitions();
edit(3);
assert.equal(document.getSnapshot().markdown, "3");
assert.deepEqual(snapshots, ["1"]);
assert.deepEqual(transitions, ["content", "content"]);
`,
  },
];

export const negativeCases = [
  {
    ...core,
    id: "document-no-subscribe",
    source: `import type { DocumentState } from "@md-editor/core";
declare const document: DocumentState;
document.subscribe(() => {});
`,
    expectedDiagnosticCodes: [2339, 2551],
    expectedMessageIncludes: "'subscribe'",
  },
  ...hostCommands.flatMap(([id, handler]) => [
    {
      ...core,
      id: `not-built-in-${id}`,
      source: `import type { BuiltInCommandId } from "@md-editor/core";
const command: BuiltInCommandId = "${id}";
`,
      expectedDiagnosticCodes: [2322, 2820],
      expectedMessageIncludes: id,
    },
    {
      ...core,
      id: `not-core-handler-${handler}`,
      source: `import type { EditorActionHandlers } from "@md-editor/core";
declare const actions: EditorActionHandlers;
void actions.${handler};
`,
      expectedDiagnosticCodes: [2339, 2551],
      expectedMessageIncludes: `'${handler}'`,
    },
  ]),
];
