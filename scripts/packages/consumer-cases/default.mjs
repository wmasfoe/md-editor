/**
 * @file default.mjs
 * @description 公共包消费验证的内置正/负用例。集成后新增公共 API 时，可在
 * `scripts/packages/consumer-cases/` 新增同结构的 `.mjs` 文件补充用例，无需改 verify.mjs。
 *
 * 用例字段：
 * - positiveCases: { id, phase: "non-react"|"react", requires?: string[], source, runtimeSource? }
 *   `source` 会被 TypeScript 严格类型检查；`runtimeSource` 是可选 ESM JS，会在隔离消费者里执行。
 * - negativeCases: { id, phase, requires?, source, expectedDiagnosticCodes, expectedMessageIncludes?,
 *   runtimeImport?: { entry, exportName } }
 *   `source` 必须类型检查失败并命中预期诊断；`runtimeImport` 必须运行时导入失败。
 */

export default {
  positiveCases: [
    {
      id: "core-document-state",
      phase: "non-react",
      requires: ["@md-editor/core"],
      source: `import { createDocumentState } from "@md-editor/core";
import type { DocumentState } from "@md-editor/core";

const state: DocumentState = createDocumentState({ markdown: "# Hello" });
const markdown: string = state.getSnapshot().markdown;
void markdown;
`,
      runtimeSource: `import { createDocumentState } from "@md-editor/core";
const state = createDocumentState({ markdown: "# Hello" });
if (state.getSnapshot().markdown !== "# Hello") throw new Error("core consumer runtime failed");
`,
    },
    {
      id: "editor-root-metrics",
      phase: "non-react",
      requires: ["@md-editor/editor"],
      source: `import { calculateDocumentMetrics } from "@md-editor/editor";
import type { DocumentMetrics, CodeMirrorEditorBridgeOptions } from "@md-editor/editor";

const metrics: DocumentMetrics = calculateDocumentMetrics("Hello world");
void metrics;
const options: CodeMirrorEditorBridgeOptions | undefined = undefined;
void options;
`,
      runtimeSource: `import { calculateDocumentMetrics } from "@md-editor/editor";
const metrics = calculateDocumentMetrics("Hello world");
if (metrics.words !== 2 || metrics.lines !== 1) throw new Error("editor root consumer runtime failed");
`,
    },
    {
      id: "plugin-sdk-definition",
      phase: "non-react",
      requires: ["@md-editor/plugin-sdk"],
      source: `import { definePlugin } from "@md-editor/plugin-sdk";
import type { PluginDefinition } from "@md-editor/plugin-sdk";

const plugin: PluginDefinition = definePlugin({
  activate() {
    return undefined;
  },
});
void plugin;
`,
    },
    {
      id: "plugin-host-syntax-prefix",
      phase: "non-react",
      requires: ["@md-editor/plugin-host"],
      source: `import { syntaxNodePrefix } from "@md-editor/plugin-host";
const prefix: string = syntaxNodePrefix("author.weekly");
void prefix;
`,
    },
    {
      id: "editor-react-component-and-types",
      phase: "react",
      requires: ["@md-editor/editor/react", "@md-editor/core"],
      source: `import { CodeMirrorEditor } from "@md-editor/editor/react";
import type { CodeMirrorEditorProps } from "@md-editor/editor/react";
import { createDocumentState } from "@md-editor/core";

const documentState = createDocumentState({ markdown: "# Hello" });
const props: CodeMirrorEditorProps = { document: documentState, style: { height: "100%" } };
const element = <CodeMirrorEditor {...props} />;
void element;
const direct = CodeMirrorEditor(props);
void direct;
`,
      runtimeSource: `import { createElement } from "react";
import { CodeMirrorEditor } from "@md-editor/editor/react";
import { createDocumentState } from "@md-editor/core";

if (typeof CodeMirrorEditor !== "function") throw new Error("CodeMirrorEditor is not a function");
const documentState = createDocumentState({ markdown: "# Hello" });
const element = createElement(CodeMirrorEditor, { document: documentState });
if (element?.type !== CodeMirrorEditor) throw new Error("createElement did not retain the component");
`,
    },
    {
      id: "editor-react-testing-types",
      phase: "react",
      requires: ["@md-editor/editor"],
      source: `import { inspectCodeMirrorEditorForTesting } from "@md-editor/editor/react/testing";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { RendererTestingProbe } from "@md-editor/editor/testing";
declare const ports: CodeMirrorEditorPorts;
const probe: RendererTestingProbe = inspectCodeMirrorEditorForTesting(ports);
void probe.viewId;
`,
      runtimeSource: `import assert from "node:assert/strict";
import { inspectCodeMirrorEditorForTesting } from "@md-editor/editor/react/testing";
assert.equal(typeof inspectCodeMirrorEditorForTesting, "function");
`,
    },
  ],
  negativeCases: [
    {
      id: "editor-root-type-as-value",
      phase: "non-react",
      requires: ["@md-editor/editor"],
      source: `import { DocumentMetrics } from "@md-editor/editor";
void DocumentMetrics;
`,
      expectedDiagnosticCodes: [2693],
      expectedMessageIncludes: "DocumentMetrics",
      runtimeImport: { entry: "@md-editor/editor", exportName: "DocumentMetrics" },
    },
    {
      id: "editor-react-props-type-as-value",
      phase: "react",
      requires: ["@md-editor/editor/react"],
      source: `import { CodeMirrorEditorProps } from "@md-editor/editor/react";
void CodeMirrorEditorProps;
`,
      expectedDiagnosticCodes: [2693],
      expectedMessageIncludes: "CodeMirrorEditorProps",
      runtimeImport: { entry: "@md-editor/editor/react", exportName: "CodeMirrorEditorProps" },
    },
  ],
};
