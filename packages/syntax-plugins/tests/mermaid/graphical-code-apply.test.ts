// @vitest-environment jsdom
import type {
  GraphicalCodeBlockEditorProvider,
  MarkdownSyntaxPlugin,
} from "@md-editor/plugin-sdk/syntax";
import { EditorView } from "@codemirror/view";
import { createDocumentState, type EditorMode } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";
import { markdownRangeIndexField } from "@md-editor/editor/internals";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mermaidPlugin } from "../../src/mermaid/index.ts";

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute("open", "");
    };
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute("open");
    };
  }
});

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose();
  document.querySelectorAll("dialog").forEach((dialog) => dialog.remove());
});

function open(markdown: string, mode: EditorMode = "wysiwyg") {
  const doc = createDocumentState({ markdown, mode });
  const parent = document.body.appendChild(document.createElement("div"));
  let update: ((source: string) => void) | null = null;
  const provider: GraphicalCodeBlockEditorProvider = {
    id: "test.graphical",
    diagramTypes: [{ id: "flowchart", label: "Flowchart", initialSource: "flowchart TD" }],
    inspect: vi.fn(async () => ({ supported: true })),
    async mount(input) {
      update = input.onChange;
      return { destroy: vi.fn() };
    },
  };
  const plugin: MarkdownSyntaxPlugin = { ...mermaidPlugin, graphicalEditor: provider };
  const bridge = createCodeMirrorEditorBridge({
    parent,
    document: doc,
    plugins: [plugin],
    onSyncError() {},
    onQueuedExternalEditResult() {},
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  cleanups.push(() => {
    bridge.destroy();
    parent.remove();
  });
  return {
    doc,
    view,
    ports: bridge.ports,
    provider,
    update(source: string) {
      if (!update) throw new Error("Expected the graphical provider to be mounted");
      update(source);
    },
  };
}

function mermaidRecords(view: EditorView) {
  return view.state
    .field(markdownRangeIndexField)
    .records.filter((record) => (record.kind as string) === "mermaid-block");
}

async function openMermaidDialog(host: ReturnType<typeof open>) {
  const record = mermaidRecords(host.view)[0]!;
  expect(record.graphicalCodeBlock?.bodyRange).toBeDefined();
  expect(
    host.ports.openGraphicalCodeBlockEditor({
      providerId: host.provider.id,
      target: { kind: "record", recordId: record.id },
    }),
  ).toBe(true);
  await vi.waitFor(() => {
    const apply = document.querySelector<HTMLButtonElement>(
      "dialog .md-editor-graphical-code-editor__apply",
    );
    expect(apply).not.toBeNull();
    expect(apply!.disabled).toBe(false);
  });
}

function applyDialog() {
  document
    .querySelector<HTMLButtonElement>("dialog .md-editor-graphical-code-editor__apply")!
    .click();
}

function expectMermaidBody(host: ReturnType<typeof open>, expectedBody: string) {
  const records = mermaidRecords(host.view);
  expect(records).toHaveLength(1);
  expect(records[0]!.graphicalCodeBlock?.isClosed).toBe(true);
  expect(
    host.view.state.doc.sliceString(
      records[0]!.graphicalCodeBlock!.bodyRange.from,
      records[0]!.graphicalCodeBlock!.bodyRange.to,
    ),
  ).toBe(expectedBody);
}

describe.each(["source", "wysiwyg"] as const)(
  "Mermaid graphical apply in %s mode keeps the original Markdown",
  (mode) => {
    it.each([
      ["without a trailing newline", "flowchart TD\n  A[edited]", "flowchart TD\n  A[edited]\n"],
      ["with a trailing newline", "flowchart TD\n  A[edited]\n", "flowchart TD\n  A[edited]\n"],
      ["as an empty draft", "", ""],
    ] as const)(
      "applies a draft %s without merging the closing fence",
      async (_, draft, expectedBody) => {
        const markdown = "Before\n\n```mermaid\nflowchart TD\n  A[old]\n```\n\nAfter paragraph";
        const host = open(markdown, mode);
        await openMermaidDialog(host);
        host.update(draft);
        applyDialog();
        const expected = markdown.replace("flowchart TD\n  A[old]\n", expectedBody);
        expect(host.view.state.doc.toString()).toBe(expected);
        expect(host.doc.getSnapshot().markdown).toBe(expected);
        expectMermaidBody(host, expectedBody);
        expect(host.ports.undo()).toBe(true);
        expect(host.view.state.doc.toString()).toBe(markdown);
        expect(host.doc.getSnapshot().markdown).toBe(markdown);
        expect(host.ports.redo()).toBe(true);
        expect(host.view.state.doc.toString()).toBe(expected);
        expectMermaidBody(host, expectedBody);
      },
    );

    it("applies a draft without a trailing newline at document end", async () => {
      const markdown = "Before\n\n```mermaid\nflowchart TD\n  A[old]\n```";
      const host = open(markdown, mode);
      await openMermaidDialog(host);
      host.update("flowchart TD\n  A[edited]");
      applyDialog();
      const expected = "Before\n\n```mermaid\nflowchart TD\n  A[edited]\n```";
      expect(host.view.state.doc.toString()).toBe(expected);
      expect(host.doc.getSnapshot().markdown).toBe(expected);
      expectMermaidBody(host, "flowchart TD\n  A[edited]\n");
      expect(host.ports.undo()).toBe(true);
      expect(host.view.state.doc.toString()).toBe(markdown);
      expect(host.ports.redo()).toBe(true);
      expect(host.view.state.doc.toString()).toBe(expected);
    });
  },
);
