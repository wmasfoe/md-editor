// @vitest-environment jsdom
/**
 * L-2：库默认英文，宿主语言经 `translateEditorMessage` 决定。
 *
 * 此前 `ariaLabel` 默认值是写死的中文 `"Markdown 编辑器"`，非中文宿主无法消除；
 * AI 建议标签同样以中文为默认值。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDocumentState } from "@md-editor/core";
import { CodeMirrorEditor } from "../../src/react/index.ts";
import { DEFAULT_SUGGESTION_LABELS } from "../../src/wysiwyg/view/suggestion-model.ts";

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

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  container?.remove();
  vi.clearAllMocks();
});

async function hostAriaLabel(ariaLabel?: string): Promise<string | null> {
  const documentState = createDocumentState({ markdown: "" });
  await act(() =>
    root!.render(
      createElement(CodeMirrorEditor, {
        document: documentState,
        ...(ariaLabel === undefined ? {} : { ariaLabel }),
      }),
    ),
  );
  return container!.querySelector(".code-mirror-editor-host")!.getAttribute("aria-label");
}

describe("L-2 库默认中文不得泄漏到非中文宿主", () => {
  it("未指定 ariaLabel 时默认英文", async () => {
    expect(await hostAriaLabel()).toBe("Markdown editor");
  });

  it("宿主传什么就用什么", async () => {
    expect(await hostAriaLabel("エディタ")).toBe("エディタ");
  });

  it("建议默认标签是英文且视口提示可本地化", () => {
    expect(DEFAULT_SUGGESTION_LABELS).toMatchObject({
      accept: "Accept",
      dismiss: "Dismiss",
      tabKey: "Tab",
      escKey: "Esc",
      viewportAbove: "Suggestion above",
      viewportBelow: "Suggestion below",
      viewportLocate: "Locate",
    });
  });

  it("清空 React suggestionLabels 会向渲染器传 undefined 恢复默认标签", async () => {
    const documentState = createDocumentState({ markdown: "" });
    const labels = { accept: "採用", viewportAbove: "上に提案" };
    await act(() =>
      root!.render(
        createElement(CodeMirrorEditor, {
          document: documentState,
          suggestionLabels: labels,
        }),
      ),
    );
    expect(bridge.ports.setSuggestionLabels).toHaveBeenLastCalledWith(labels);

    await act(() =>
      root!.render(
        createElement(CodeMirrorEditor, {
          document: documentState,
        }),
      ),
    );
    expect(bridge.ports.setSuggestionLabels).toHaveBeenLastCalledWith(undefined);
  });
});
