// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AppTitleBar } from "../../src/app/AppWindowChrome";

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
        titleIcon: "markdown",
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

  it("采用单行 44px 无 border-b 外观，并支持左侧控制区与 6px 墨点标识", async () => {
    const dom = await render(
      createElement(AppTitleBar, {
        title: "notes.md",
        isVisible: true,
        titleAlign: "center",
        titleIcon: "ink-dot",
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
    expect(bar.querySelector("span.rounded-full.bg-\\[var\\(--theme-primary\\)\\]")).not.toBeNull();
  });

  /**
   * macOS 交通灯对齐契约（几何数值由 `e2e/titlebar-update-overlap.spec.ts` 锁）：
   * 原生交通灯贴窗口顶边、灯心 ≈ 16px，而 `h-11` 整行居中在 22px。所以左侧工具组避开整行居中，
   * 改为「从顶边起占 32px + 组内居中」，28px 按钮中心就落在 16px。
   *
   * 这里只锁结构事实：外层行高仍是 44px、组只有 32px 且靠顶（`self-start`）、
   * 不能回到用 `transform` 搬单个按钮（那会同时搬动命中区与焦点环）。
   */
  it("macOS 交通灯：左侧工具组顶边起 32px 高并组内居中，外层仍是 44px", async () => {
    const dom = await render(
      createElement(AppTitleBar, {
        title: "notes.md",
        isVisible: true,
        titleAlign: "center",
        hasWindowControlsInset: true,
        hasNativeTrafficLights: true,
        leftActions: createElement("button", { type: "button", "aria-label": "收起侧栏" }),
      }),
    );

    const bar = dom.querySelector<HTMLElement>("[data-tauri-drag-region]")!;
    const leftActions = dom.querySelector<HTMLElement>('[data-testid="title-bar-left-actions"]')!;

    // 外层 44px 行高不变（其它元素继续整行居中）
    expect(bar.className).toContain("h-11");
    // 组：顶边起算 32px + 保持组内垂直居中
    expect(leftActions.className).toContain("h-8");
    expect(leftActions.className).toContain("self-start");
    expect(leftActions.className).toContain("items-center");
    // 不许用 transform 搬单个图标（会同时搬掉命中区/焦点环，且偏移量成为第二个事实来源）
    expect(leftActions.className).not.toMatch(/\btranslate-y/u);
    expect(dom.querySelector<HTMLElement>('[aria-label="收起侧栏"]')?.className ?? "").not.toMatch(
      /\btranslate-y/u,
    );
  });

  it("非 macOS：左侧工具组仍整行居中，不做任何补偿", async () => {
    const dom = await render(
      createElement(AppTitleBar, {
        title: "notes.md",
        isVisible: true,
        titleAlign: "center",
        leftActions: createElement("button", { type: "button", "aria-label": "收起侧栏" }),
      }),
    );

    const leftActions = dom.querySelector<HTMLElement>('[data-testid="title-bar-left-actions"]')!;
    expect(leftActions.className).toContain("flex");
    expect(leftActions.className).toContain("items-center");
    expect(leftActions.className).not.toContain("h-8");
    expect(leftActions.className).not.toContain("self-start");
  });
});
