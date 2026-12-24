// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { createDocumentState } from "@md-editor/core";
import type { MarkdownSyntaxPlugin } from "@md-editor/plugin-sdk/syntax";
import type { CodeMirrorEditorPorts } from "../../src/index.ts";
import { CodeMirrorEditor } from "../../src/react/index.ts";

const plugin = (id: string): MarkdownSyntaxPlugin => ({ id, name: id, buildDecorations: () => [] });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("React declarative plugin lifecycle", () => {
  it("resets undefined props without removing imperative registrations and remounts cleanly", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const documentState = createDocumentState({ markdown: "hello" });
    const declared = plugin("declared");
    const dynamic = plugin("dynamic");
    let ports: CodeMirrorEditorPorts | null = null;
    const render = (plugins?: readonly MarkdownSyntaxPlugin[]) =>
      act(() =>
        root.render(
          createElement(CodeMirrorEditor, {
            document: documentState,
            plugins,
            onRendererPortsChange(value) {
              ports = value;
            },
          }),
        ),
      );
    try {
      await render([declared]);
      const current = ports as unknown as CodeMirrorEditorPorts;
      const dynamicHandle = current.addSyntaxPlugin(dynamic);
      expect(() => current.addSyntaxPlugin(declared)).toThrow(/already registered/u);
      await render(undefined);
      expect(() => current.addSyntaxPlugin(dynamic)).toThrow(/already registered/u);
      const declaredHandle = current.addSyntaxPlugin(declared);
      declaredHandle.dispose();
      dynamicHandle.dispose();
      await act(() => root.render(null));
      expect(ports).toBeNull();
      await render([declared]);
      const reinstalled = ports as unknown as CodeMirrorEditorPorts;
      expect(reinstalled).not.toBe(current);
      expect(() => reinstalled.addSyntaxPlugin(declared)).toThrow(/already registered/u);
      expect(() => reinstalled.addSyntaxPlugin(dynamic)).not.toThrow();
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  });
});
