// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDocumentState } from "@md-editor/core";
import { CodeMirrorEditor } from "../../src/react/index.ts";

const bridge = vi.hoisted(() => ({
  ports: {
    setCodeBlockLineNumbers: vi.fn(),
    setInlineStyleMarkers: vi.fn(),
    setMarkdownLint: vi.fn(),
    setMarkdownLintEngine: vi.fn(),
    configureMarkdownLint: vi.fn(),
    getMarkdownLintState: () => ({ enabled: false, hasEngine: false }),
    recomputeMarkdownLint: vi.fn(),
    setLanguage: vi.fn(),
    setSuggestionLabels: vi.fn(),
    setSyntaxPlugins: vi.fn(),
    requestMeasure: vi.fn(),
    setHostVisibility: vi.fn(),
  },
  destroy: vi.fn(),
}));
vi.mock("../../src/bridge.ts", () => ({
  // 真实桥同时导出这个包内私有通道（MDX 模式配置槽重配）；替身必须与契约一致。
  setPortsMdxMode: vi.fn(() => ({ status: "noop" })),
  createCodeMirrorEditorBridge: vi.fn(() => bridge),
}));

let root: Root | undefined;
let container: HTMLDivElement | undefined;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  container?.remove();
  vi.clearAllMocks();
});

describe("React editor language changes", () => {
  it("reapplies display settings when the document recreates the bridge", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const render = (documentState: ReturnType<typeof createDocumentState>, styleNonce = "first") =>
      act(() =>
        root!.render(
          createElement(CodeMirrorEditor, {
            document: documentState,
            styleNonce,
            hidden: true,
            codeBlockLineNumbers: true,
            showInlineStyleMarkers: true,
          }),
        ),
      );
    await render(createDocumentState());
    bridge.ports.setCodeBlockLineNumbers.mockClear();
    bridge.ports.setInlineStyleMarkers.mockClear();
    const replacement = createDocumentState();
    await render(replacement);
    expect(bridge.ports.setCodeBlockLineNumbers).toHaveBeenCalledWith(true);
    expect(bridge.ports.setInlineStyleMarkers).toHaveBeenCalledWith(true);
    expect(bridge.ports.setHostVisibility).toHaveBeenLastCalledWith(true);
    bridge.ports.setCodeBlockLineNumbers.mockClear();
    bridge.ports.setInlineStyleMarkers.mockClear();
    bridge.ports.setHostVisibility.mockClear();
    await render(replacement, "second");
    expect(bridge.ports.setCodeBlockLineNumbers).toHaveBeenCalledWith(true);
    expect(bridge.ports.setInlineStyleMarkers).toHaveBeenCalledWith(true);
    expect(bridge.ports.setHostVisibility).toHaveBeenCalledWith(true);
  });

  it.each([false, true])(
    "forwards instance language without remounting with lint enabled=%s",
    async (enabled) => {
      const documentState = createDocumentState();
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      const render = (language: string) =>
        act(() =>
          root!.render(
            createElement(CodeMirrorEditor, {
              document: documentState,
              language,
              enableMarkdownLint: enabled,
            }),
          ),
        );
      await render("en");
      bridge.ports.setLanguage.mockClear();
      await render("zh");
      expect(bridge.ports.setLanguage).toHaveBeenCalledTimes(1);
      expect(bridge.ports.setLanguage).toHaveBeenCalledWith("zh");
      expect(bridge.destroy).not.toHaveBeenCalled();
      await render("zh");
      expect(bridge.ports.setLanguage).toHaveBeenCalledTimes(1);
      expect(bridge.ports.setLanguage).toHaveBeenCalledWith("zh");
    },
  );
});
