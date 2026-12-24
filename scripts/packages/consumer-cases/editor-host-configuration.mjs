export default {
  positiveCases: [
    {
      id: "editor-public-host-configuration",
      phase: "non-react",
      requires: ["@md-editor/editor", "@md-editor/plugin-sdk/syntax"],
      source: `import type {
  CodeMirrorEditorExternalEditResult, CodeMirrorEditorPorts, ImageInsertionInput,
  ImageInsertionOptions, InlineStyleMarkerPortResult, MarkdownLintTarget,
  MarkdownLintTargetState, PreparedImageInsertion, SelectionClientRect,
} from "@md-editor/editor";
import { createDefaultSyntaxPluginHostPorts } from "@md-editor/editor";
import type {
  GraphicalCodeBlockEditorRequest, MarkdownSyntaxPlugin, MediaViewerZoomPan, SyntaxPluginHostPorts,
} from "@md-editor/plugin-sdk/syntax";

export async function attachStoredImage(
  ports: CodeMirrorEditorPorts, save: () => Promise<ImageInsertionInput>,
): Promise<CodeMirrorEditorExternalEditResult> {
  const options: ImageInsertionOptions = { layout: "block" };
  const insert: PreparedImageInsertion = ports.prepareImageInsertion(options);
  return insert(await save());
}

export function configure(
  ports: CodeMirrorEditorPorts,
  plugins: readonly MarkdownSyntaxPlugin[],
): [InlineStyleMarkerPortResult, MarkdownLintTargetState, SelectionClientRect | null] {
  const lint: MarkdownLintTarget = { enabled: false, engine: undefined };
  const marker = ports.setInlineStyleMarkers(true);
  ports.setCodeBlockLineNumbers(true);
  ports.configureMarkdownLint(lint);
  ports.setLanguage("ja");
  ports.setHostVisibility(false);
  ports.setSyntaxPlugins(plugins);
  ports.setSuggestionLabels({ accept: "採用", viewportLocate: "移動" });
  return [marker, ports.getMarkdownLintState(), ports.getSelectionClientRect?.() ?? null];
}

export function openCustomDiagram(ports: CodeMirrorEditorPorts, recordId: string) {
  const create: GraphicalCodeBlockEditorRequest = {
    providerId: "docs.graphical-provider",
    target: { kind: "create", diagramType: "diagram", infoString: "custom" },
  };
  const selection: GraphicalCodeBlockEditorRequest = {
    providerId: create.providerId, target: { kind: "selection", language: "custom" },
  };
  const record: GraphicalCodeBlockEditorRequest = {
    providerId: create.providerId, target: { kind: "record", recordId },
  };
  const viewer: MediaViewerZoomPan = { panMargin: 0.35 };
  const pluginPorts: SyntaxPluginHostPorts = {
    ...createDefaultSyntaxPluginHostPorts(),
    openGraphicalCodeBlockEditor: (request) => ports.openGraphicalCodeBlockEditor(request),
  };
  return { create, selection, record, viewer, pluginPorts };
}
`,
      runtimeSource: `import assert from "node:assert/strict";
import { createDefaultSyntaxPluginHostPorts } from "@md-editor/editor";
const ports = createDefaultSyntaxPluginHostPorts();
assert.equal(typeof ports.openMediaViewer, "function");
assert.equal(typeof ports.closeMediaViewerFor, "function");
`,
    },
    {
      id: "editor-private-coordination-types",
      phase: "non-react",
      requires: ["@md-editor/editor", "@md-editor/editor/testing"],
      source: `import type * as Editor from "@md-editor/editor";
import type * as Testing from "@md-editor/editor/testing";
import type { GraphicalCodeBlockEditorRequest } from "@md-editor/plugin-sdk/syntax";

// @ts-expect-error The renderer type is not a stable root export.
type UnstableRenderer = Editor.CodeMirrorRenderer;
// @ts-expect-error The renderer options are not a stable root export.
type UnstableRendererOptions = Editor.CodeMirrorRendererOptions;
// @ts-expect-error Hosts read the suggestion queue, not its private viewport state.
type UnstableViewportPosition = Editor.SuggestionViewportPosition;
// @ts-expect-error Hosts receive the bridge settlement contract.
type UnstableEditResult = Editor.ExternalEditResult;
// @ts-expect-error There is only one public selection snapshot type.
type DuplicateSnapshot = Editor.SelectionSnapshot;
declare const testing: typeof Testing;
declare const renderer: Testing.RendererTestHarness["renderer"];
declare const ports: Editor.CodeMirrorEditorPorts;
declare const request: GraphicalCodeBlockEditorRequest;
void testing.createRendererTestHarness;
void request.target;
void ports.getSelectionSnapshot().clientId;
// @ts-expect-error MDX policy coordination belongs to the wrapper.
void testing.configureRendererMdxMode;
// @ts-expect-error The test renderer does not expose the internal MDX policy switch.
void renderer.setMdxMode;
// @ts-expect-error Production ports do not expose the internal MDX policy switch.
void ports.setMdxMode;
// @ts-expect-error Plugin replacement cannot return the renderer.
const privateFacade: typeof renderer = renderer.setSyntaxPlugins([]);
// @ts-expect-error A live provider object cannot be supplied in place of an ID.
void request.provider;
// @ts-expect-error All graphical targets must explicitly discriminate their kind.
ports.openGraphicalCodeBlockEditor({ providerId: "a", target: { recordId: "record" } });
`,
    },
    {
      id: "editor-private-react-probe-types",
      phase: "react",
      requires: ["@md-editor/editor/react/testing", "@md-editor/editor"],
      source: `import { inspectCodeMirrorEditorForTesting } from "@md-editor/editor/react/testing";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";

declare const ports: CodeMirrorEditorPorts;
const probe = inspectCodeMirrorEditorForTesting(ports);
void probe.viewId;
// @ts-expect-error The React probe does not return a renderer instance.
void probe.renderer;
// @ts-expect-error MDX coordination is private.
void probe.setMdxMode;
`,
    },
  ],
  negativeCases: [
    {
      id: "editor-root-no-renderer-constructor",
      phase: "non-react",
      requires: ["@md-editor/editor"],
      source: `import { createCodeMirrorRenderer } from "@md-editor/editor";
void createCodeMirrorRenderer;
`,
      expectedDiagnosticCodes: [2305],
      expectedMessageIncludes: "createCodeMirrorRenderer",
      runtimeImport: { entry: "@md-editor/editor", exportName: "createCodeMirrorRenderer" },
    },
    {
      id: "editor-testing-no-mdx-coordination",
      phase: "non-react",
      requires: ["@md-editor/editor/testing"],
      source: `import { setPortsMdxMode } from "@md-editor/editor/testing";
void setPortsMdxMode;
`,
      expectedDiagnosticCodes: [2305],
      expectedMessageIncludes: "setPortsMdxMode",
      runtimeImport: { entry: "@md-editor/editor/testing", exportName: "setPortsMdxMode" },
    },
  ],
};
