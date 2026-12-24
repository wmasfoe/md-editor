// @vitest-environment jsdom
/**
 * uTools 端视口外建议提示的本地化接线守护。
 *
 * 编辑器库只提供英文默认标签，宿主必须经 `suggestionLabels` 注入当前语言的
 * 视口提示（上方/下方/定位）与关闭按钮 title。这里同时锁住：
 * 1. i18n key 到标签对象的映射产出中文文案；
 * 2. 真实桥接渲染出的视口提示气泡是中文且关闭按钮带有 title。
 */
import { describe, expect, it } from "vitest";
import { createDocumentState } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";
import { t as translate } from "@md-editor/i18n";
import { createUtoolsSuggestionLabels } from "../src/utools/suggestion-labels";

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}
// jsdom 没有布局高度；给 scroller 一个非零视口高度，让越界建议判定进入真实的
// visibleRanges 分支并渲染视口提示气泡。
if (typeof HTMLElement !== "undefined") {
  const originalClientHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.classList?.contains("cm-scroller")) return 120;
      return originalClientHeight?.get?.call(this) ?? 0;
    },
  });
}

async function waitForViewportCue(
  parent: HTMLElement,
  requestMeasure: () => void,
): Promise<HTMLElement> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const cue = parent.querySelector<HTMLElement>(".cm-md-ai-viewport-cue");
    if (cue && cue.style.display === "inline-flex") return cue;
    requestMeasure();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Viewport suggestion cue did not render in time");
}

describe("uTools suggestion chrome localization", () => {
  it("maps suggestion labels from the shared i18n dictionary", () => {
    const labels = createUtoolsSuggestionLabels(translate);
    expect(labels).toEqual({
      accept: translate("editor.suggestion.accept"),
      dismiss: translate("editor.suggestion.dismiss"),
      viewportAbove: translate("editor.suggestion.viewportAbove"),
      viewportBelow: translate("editor.suggestion.viewportBelow"),
      viewportLocate: translate("editor.suggestion.viewportLocate"),
    });
    // 测试运行环境默认中文；这些断言锁住用户可见的中文提示文案。
    expect(labels.viewportAbove).toBe("上方建议");
    expect(labels.viewportBelow).toBe("下方建议");
    expect(labels.viewportLocate).toBe("定位");
  });

  it("renders the Chinese viewport cue and close-button title", async () => {
    const markdown = Array.from({ length: 60 }, (_, index) => `line ${index}`).join("\n");
    const parent = document.createElement("div");
    document.body.append(parent);
    const bridge = createCodeMirrorEditorBridge({
      parent,
      document: createDocumentState({ markdown }),
      onSyncError() {},
      onQueuedExternalEditResult() {},
      suggestionLabels: createUtoolsSuggestionLabels(translate),
    });
    try {
      const end = markdown.length;
      bridge.ports.showSuggestion({
        items: [{ id: "utools-continuation-1", from: end, to: end, text: "续写内容" }],
        activeIndex: 0,
      });

      const cue = await waitForViewportCue(parent, () => bridge.ports.requestMeasure());
      expect(cue.querySelector("span")?.textContent).toBe("↓ 下方建议");
      expect(cue.querySelector(".cm-md-ai-viewport-cue-btn")?.textContent).toBe("Tab 定位");
      const closeButton = cue.querySelector<HTMLElement>(".cm-md-ai-viewport-cue-close");
      expect(closeButton?.title).toBe("Esc");
    } finally {
      bridge.destroy();
      parent.remove();
    }
  });
});
