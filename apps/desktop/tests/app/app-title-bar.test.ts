// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AppTitleBar } from "../../src/app/AppWindowChrome";
import {
  MAIN_EDITOR_TITLE_BAR_HEIGHT_PX,
  STANDARD_TITLE_BAR_HEIGHT_PX,
} from "../../src/app/window-chrome-metrics";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 顶栏布局契约的结构性回归（几何重叠由 `e2e/titlebar-update-overlap.spec.ts` 锁）。
 *
 * jsdom 不排版，所以这里只锁「控制区是同一行的布局轨道」这一条结构事实：
 * 它必须是标题的**兄弟节点**，且不能回到 `absolute` 覆盖标题的老实现——
 * 那正是长文件名被更新入口压住的根因。
 */
let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function render(element: ReturnType<typeof createElement>): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
  return container;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe("AppTitleBar 布局契约", () => {
  it("把控制区放进同一行布局轨道，而不是绝对定位覆盖标题", async () => {
    const dom = await render(
      createElement(AppTitleBar, {
        title: "latex_and_mermaid_demo.md",
        isVisible: true,
        titleAlign: "center",
        hasWindowControlsInset: true,
        actions: createElement("button", { type: "button" }, "有更新"),
      }),
    );

    const bar = dom.querySelector<HTMLElement>("[data-tauri-drag-region]")!;
    const actions = dom.querySelector<HTMLElement>('[data-testid="title-bar-actions"]')!;
    const title = dom.querySelector<HTMLElement>('[data-testid="title-bar-file-name"]')!;

    expect(actions).toBeTruthy();
    // 同一行 / 同一父级：标题在前，控制区在后，sibling 关系而不是覆盖层。
    expect(actions.parentElement).toBe(bar);
    expect(title.closest('[data-testid="title-bar-actions"]')).toBeNull();
    expect(title.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 不允许回到「绝对定位压住标题」的实现。
    expect(actions.className).not.toMatch(/\babsolute\b/u);
    expect(bar.className).toMatch(/\bflex\b/u);
  });

  it("主名可省略、保留扩展名，完整名只走 DOM 提示（不叠加原生 title）", async () => {
    const dom = await render(
      createElement(AppTitleBar, {
        title: "latex_and_mermaid_demo.md",
        isDirty: true,
        isVisible: true,
        titleAlign: "center",
      }),
    );

    const name = dom.querySelector<HTMLElement>('[data-testid="title-bar-file-name"]')!;
    const base = dom.querySelector<HTMLElement>('[data-testid="title-bar-file-base"]')!;
    const extension = dom.querySelector<HTMLElement>('[data-testid="title-bar-file-extension"]')!;

    expect(base.textContent).toBe("latex_and_mermaid_demo");
    expect(extension.textContent).toBe(".md");
    // 原生 title 在 WKWebView 里键盘聚焦时不出现，会让 Tab 停靠点变成「无提示」，
    // 因此完整名改由 DOM 提示承担（悬停 + 聚焦），这里不再有 title，也不会有双提示。
    expect(name.getAttribute("title")).toBeNull();
    // jsdom 不排版，永远不会判定为「已省略」，所以此刻不应挂出提示气泡。
    expect(dom.querySelector('[data-testid="title-bar-file-hint"]')).toBeNull();
    // 未保存标记在省略元素之外，长名被截断时仍然可见。
    expect(base.textContent).not.toContain("*");
    expect(dom.querySelector('[data-testid="title-bar-dirty-mark"]')?.textContent).toBe("*");
    // 未被省略时不增加一个没有动作的 Tab 停靠点。
    expect(base.getAttribute("tabindex")).toBeNull();
  });

  it("没有控制区时保持原来的标题结构与对称内边距（设置/关于窗口）", async () => {
    const dom = await render(
      createElement(AppTitleBar, {
        title: "设置",
        isVisible: true,
        titleAlign: "center",
        hasWindowControlsInset: true,
      }),
    );

    expect(dom.querySelector('[data-testid="title-bar-actions"]')).toBeNull();
    const bar = dom.querySelector<HTMLElement>("[data-tauri-drag-region]")!;
    // 无控制区时右侧保留与原实现一致的 76px 对称内边距，标题仍视觉居中。
    expect(bar.className).toMatch(/pr-\[76px\]/u);
  });

  it("独立窗口默认采用单行 44px（h-11）无 border-b 外观，并支持左侧控制区与未保存墨点/星号", async () => {
    const dom = await render(
      createElement(AppTitleBar, {
        title: "notes.md",
        isVisible: true,
        isDirty: true,
        titleAlign: "center",
        hasWindowControlsInset: true,
        leftActions: createElement("button", { type: "button", "aria-label": "切换侧栏" }),
        actions: createElement("button", { type: "button" }, "更多操作"),
      }),
    );

    const bar = dom.querySelector<HTMLElement>("[data-tauri-drag-region]")!;
    const leftActions = dom.querySelector<HTMLElement>('[data-testid="title-bar-left-actions"]')!;
    const title = dom.querySelector<HTMLElement>('[data-testid="title-bar-file-name"]')!;
    const actions = dom.querySelector<HTMLElement>('[data-testid="title-bar-actions"]')!;

    expect(bar.className).toContain("h-11");
    expect(bar.className).not.toContain("border-b");
    expect(leftActions.parentElement).toBe(bar);
    expect(
      leftActions.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(title.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.querySelector('[data-testid="title-bar-dirty-dot"]')).not.toBeNull();
    expect(bar.querySelector('[data-testid="title-bar-dirty-mark"]')?.textContent).toBe("*");
  });

  it("主编辑窗口采用 40px（h-10），且不改变独立窗口 44px 常量", async () => {
    const dom = await render(
      createElement(AppTitleBar, {
        title: "measure-h1.md",
        isVisible: true,
        titleAlign: "center",
        variant: "main-editor",
        actions: createElement("button", { type: "button" }, "更多操作"),
      }),
    );

    const bar = dom.querySelector<HTMLElement>("[data-tauri-drag-region]")!;
    expect(bar.className).toContain("h-10");
    expect(bar.className).not.toContain("h-11");
    expect(MAIN_EDITOR_TITLE_BAR_HEIGHT_PX).toBe(40);
    expect(STANDARD_TITLE_BAR_HEIGHT_PX).toBe(44);
    // 干净状态（isDirty 默认 false）时红点与星号都不渲染，两者统一由 isDirty 派生。
    expect(dom.querySelector('[data-testid="title-bar-dirty-dot"]')).toBeNull();
    expect(dom.querySelector('[data-testid="title-bar-dirty-mark"]')).toBeNull();
  });

  it("isDirty=false 时红点与星号同时不渲染，不能出现独立 prop 互相矛盾", async () => {
    const dom = await render(
      createElement(AppTitleBar, {
        title: "clean.md",
        isVisible: true,
        isDirty: false,
        titleAlign: "center",
      }),
    );

    expect(dom.querySelector('[data-testid="title-bar-dirty-dot"]')).toBeNull();
    expect(dom.querySelector('[data-testid="title-bar-dirty-mark"]')).toBeNull();
  });
});
