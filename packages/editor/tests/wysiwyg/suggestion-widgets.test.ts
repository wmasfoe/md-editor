// @vitest-environment jsdom
/**
 * @file suggestion-widgets.test.ts
 * @description
 * 锁住方案 A 行内提示的 DOM 结构与主题样式契约：
 * 1. GhostText 把透明度下沉到 `__content`，徽标与内容为平级兄弟（不再被外层 opacity 二次淡化）；
 * 2. DiffAddition 激活态用透明 `.cm-md-ai-diff-group` 包裹，徽标移出绿底 `.cm-md-ai-diff-added`；
 * 3. pending 态只渲染文本、不渲染徽标；
 * 4. 队列剩余步数输出裸分数 `1/2`（无括号、无前导空格）；
 * 5. `suggestionTheme` 正确产出 `@keyframes` / `@media` 规则且不含 `transition: all`。
 */
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import {
  suggestionDecorations,
  suggestionExtension,
  setSuggestionEffect,
} from "../../src/wysiwyg/view/suggestion.ts";
import { DiffAdditionWidget, GhostTextWidget } from "../../src/wysiwyg/view/suggestion-widgets.ts";

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

const views: EditorView[] = [];

function createView(doc: string, cursor: number): EditorView {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(cursor),
      extensions: [suggestionExtension],
    }),
  });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views.splice(0)) {
    const parent = view.dom.parentElement;
    view.destroy();
    parent?.remove();
  }
});

function widgetFromView(view: EditorView, from: number, to: number) {
  const decorations = view.state.field(suggestionDecorations);
  let widget: unknown;
  decorations.between(from, to, (_from, _to, decoration) => {
    if (decoration.spec.widget) widget = decoration.spec.widget;
  });
  return widget;
}

describe("GhostTextWidget DOM 结构", () => {
  it("外层不承担透明度，__content 与 badge 为平级兄弟", () => {
    const widget = new GhostTextWidget("改变世界。");
    const dom = widget.toDOM({ dom: document } as unknown as EditorView);

    expect(dom.className).toBe("cm-md-ai-ghost-text");
    expect(dom.getAttribute("aria-hidden")).toBe("true");
    expect(Array.from(dom.children).map((child) => child.className)).toEqual([
      "cm-md-ai-ghost-text__content",
      "cm-md-ai-badge",
    ]);
    const content = dom.querySelector(".cm-md-ai-ghost-text__content")!;
    expect(content.textContent).toBe("改变世界。");
    expect(content.querySelector(".cm-md-ai-badge")).toBeNull();
  });
});

describe("DiffAdditionWidget DOM 结构", () => {
  it("激活态：透明分组包裹替换文本与行内提示，提示不在绿底块内", () => {
    const widget = new DiffAdditionWidget("我们", {
      isActive: true,
      stepLabel: "(1/2)",
      badge: "修正",
    });
    const dom = widget.toDOM({ dom: document } as unknown as EditorView);

    expect(dom.className).toBe("cm-md-ai-diff-group");
    expect(dom.getAttribute("aria-hidden")).toBe("true");
    expect(Array.from(dom.children).map((child) => child.className)).toEqual([
      "cm-md-ai-diff-added",
      "cm-md-ai-badge",
    ]);
    const added = dom.querySelector(".cm-md-ai-diff-added")!;
    expect(added.textContent).toBe("我们");
    expect(added.querySelector(".cm-md-ai-badge")).toBeNull();
    const badge = dom.querySelector<HTMLElement>(".cm-md-ai-badge")!;
    expect(badge.dataset.badge).toBe("修正");
    expect(badge.querySelector(".cm-md-ai-badge__kind")?.textContent).toBe("修正");
    expect(badge.querySelector(".cm-md-ai-badge__step")?.textContent).toBe("1/2");
  });

  it("pending 态：仅渲染带 pending 类的绿底文本，不渲染徽标", () => {
    const widget = new DiffAdditionWidget("我们", { isActive: false, badge: "修正" });
    const dom = widget.toDOM({ dom: document } as unknown as EditorView);

    expect(dom.className).toBe("cm-md-ai-diff-added cm-md-ai-diff-pending");
    expect(dom.textContent).toBe("我们");
    expect(dom.querySelector(".cm-md-ai-badge")).toBeNull();
  });
});

describe("suggestionDecorations 步骤标签", () => {
  it("多条队列输出裸分数 1/2，单条队列不带步骤", () => {
    const multi = createView("今天天气很不好", 0);
    multi.dispatch({
      effects: setSuggestionEffect.of({
        items: [
          { id: "fix-1", from: 4, to: 7, text: "晴空万里", originalText: "很不好", badge: "修正" },
          { id: "fix-2", from: 0, to: 2, text: "昨日", originalText: "今天", badge: "修正" },
        ],
      }),
    });
    const multiWidget = widgetFromView(multi, 4, 9);
    expect(multiWidget).toBeInstanceOf(DiffAdditionWidget);
    expect((multiWidget as DiffAdditionWidget).options.stepLabel).toBe("1/2");

    const single = createView("今天天气很不好", 0);
    single.dispatch({
      effects: setSuggestionEffect.of({
        items: [
          { id: "fix-1", from: 4, to: 7, text: "晴空万里", originalText: "很不好", badge: "修正" },
        ],
      }),
    });
    const singleWidget = widgetFromView(single, 4, 9);
    expect(singleWidget).toBeInstanceOf(DiffAdditionWidget);
    expect((singleWidget as DiffAdditionWidget).options.stepLabel).toBe("");
  });
});

describe("suggestionTheme 输出契约", () => {
  it("Outputs @keyframes / @media rules and avoids transition: all", () => {
    createView("hello", 5);
    const css = Array.from(document.querySelectorAll("style"))
      .map((style) => style.textContent ?? "")
      .join("\n");

    expect(css).toContain("@keyframes cm-md-ai-fade-in");
    expect(css).toMatch(/@keyframes cm-md-ai-fade-in\s*\{\s*from\s*\{\s*opacity:\s*0;/u);
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(css).toContain(".cm-md-ai-ghost-text__content");
    expect(css).toContain(".cm-md-ai-badge__key");
    expect(css).not.toMatch(/transition:\s*all/u);
    expect(css).not.toMatch(/--theme-card\b/u);
  });

  it("gives the inline badge symmetrical 8px horizontal breathing room", () => {
    createView("hello", 5);
    const css = Array.from(document.querySelectorAll("style"))
      .map((style) => style.textContent ?? "")
      .join("\n");
    const badgeRule = css.match(/\.cm-md-ai-badge\s*\{([^}]*)\}/u)?.[1] ?? "";

    expect(badgeRule).toContain("margin-left: 8px;");
    expect(badgeRule).toContain("margin-right: 8px;");
  });
});
