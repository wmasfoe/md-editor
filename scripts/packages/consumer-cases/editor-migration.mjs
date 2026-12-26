const editor = { phase: "non-react", requires: ["@md-editor/editor"] };
const context = `import type { CodeMirrorEditorPorts } from "@md-editor/editor";
declare const ports: CodeMirrorEditorPorts;
`;

export const negativeCases = [
  // 独立传入旧对象，避免已移除的 InsertBlockInput 导入本身掩盖旧重载。
  ...[
    ["markdown", '{ kind: "markdown", markdown: "> Note" }'],
    ["table", '{ kind: "table", rows: 3, columns: 2, headers: ["Task", "Owner"] }'],
  ].map(([kind, input]) => ({
    ...editor,
    id: `insert-block-no-${kind}-object`,
    source:
      context +
      `const block = ${input} as const;
ports.insertBlock(block, ports.getSelectionSnapshot());
`,
    expectedDiagnosticCodes: [2345],
    expectedMessageIncludes: "parameter of type 'string'",
  })),
  {
    ...editor,
    id: "insert-block-requires-snapshot",
    source: context + 'ports.insertBlock("> Note");',
    expectedDiagnosticCodes: [2554],
    expectedMessageIncludes: "Expected 2 arguments, but got 1",
  },
];

export const positiveCases = [
  {
    ...editor,
    id: "editor-media-and-diagnostics",
    source: `import {
  createDefaultSyntaxPluginHostPorts, findCodeBlockLanguage, THEME_VARIABLES,
  type CodeMirrorEditorPorts, type MarkdownLintRunResult, type MarkdownLintFixAllResult,
} from "@md-editor/editor";
import type {
  MediaViewerContent, MediaViewerHandle, MediaViewerOpenOptions, MediaViewerZoomPan,
  SyntaxPluginHostPorts,
} from "@md-editor/plugin-sdk/syntax";

export function preview(host: HTMLElement, src: string, translate: (key: string, fallback: string) => string) {
  const ports: SyntaxPluginHostPorts = createDefaultSyntaxPluginHostPorts(translate);
  const content: MediaViewerContent = { kind: "image", src, alt: "Preview" };
  const zoomPan: MediaViewerZoomPan = { maxScale: 2 };
  const request: MediaViewerOpenOptions = {
    host, document: host.ownerDocument, content, zoomPan, fit: "contain", takeFocus: true,
  };
  const viewer: MediaViewerHandle | undefined = ports.openMediaViewer?.(request);
  return () => viewer?.close({ restoreFocus: true });
}

export async function inspect(ports: CodeMirrorEditorPorts) {
  const result: MarkdownLintRunResult = ports.runMarkdownLint();
  const fixed: MarkdownLintFixAllResult = ports.fixAllMarkdownLint();
  const issues = await ports.runDocumentLint();
  return {
    errors: result.errors, fixed: fixed.appliedCount, messages: issues.map(issue => issue.message),
    language: findCodeBlockLanguage("js")?.name, variables: THEME_VARIABLES.map(item => item.name),
  };
}
`,
    runtimeSource: `import assert from "node:assert/strict";
import { createDefaultSyntaxPluginHostPorts, findCodeBlockLanguage, THEME_VARIABLES } from "@md-editor/editor";
const ports = createDefaultSyntaxPluginHostPorts((key, fallback) => key + "/" + fallback);
assert.equal(ports.translateEditorMessage("key", "fallback"), "key/fallback");
assert.ok(findCodeBlockLanguage("js"));
assert.ok(THEME_VARIABLES.length > 0);
`,
  },
  {
    ...editor,
    id: "editor-testing-without-react",
    source: `import {
  installCodeBlockLineNumberGeometryFixture, type RendererTestingProbe, type RendererTestHarness,
} from "@md-editor/editor/testing";
export function inspect(harness: RendererTestHarness, parent: HTMLElement) {
  const probe: RendererTestingProbe = harness.probe();
  const view = installCodeBlockLineNumberGeometryFixture(parent);
  view.destroy();
  return probe.viewId;
}
`,
    runtimeSource: `import assert from "node:assert/strict";
import { installCodeBlockLineNumberGeometryFixture } from "@md-editor/editor/testing";
assert.equal(typeof installCodeBlockLineNumberGeometryFixture, "function");
`,
  },
];
