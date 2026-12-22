// @vitest-environment jsdom
/**
 * @file SettingsShell.test.ts
 * @description 设置骨架的标题归属契约。
 *
 * 桌面 page 形态的可见「设置」只能出现一次（宿主标题栏负责），骨架只保留供辅助技术读取的
 * `sr-only` 标题；Web / uTools 的 modal 形态与显式 `showTitleHeader` 仍由骨架自绘标题区。
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsShell } from "../../src/components/settings/SettingsShell";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

function render(element: ReactElement) {
  act(() => root.render(element));
}

function shell(props: Partial<Parameters<typeof SettingsShell>[0]> = {}): ReactElement {
  return createElement(SettingsShell, {
    title: "设置",
    tabs: [{ id: "editor", label: "编辑器", panel: createElement("p", null, "内容") }],
    selectedTabIndex: 0,
    onSelectTab: vi.fn(),
    onClose: vi.fn(),
    ...props,
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("settings shell title ownership", () => {
  it("page 形态不自绘标题带，只保留 sr-only 标题与可访问名称", () => {
    render(shell());

    // 有且只有一条标题；是否可见由 page/modal 分支决定（几何断言在 e2e）。
    expect(container.querySelectorAll("h1")).toHaveLength(1);

    const section = container.querySelector("section");
    expect(section?.getAttribute("aria-labelledby")).toBe("settings-shell-title");

    // 没有自绘标题区：section 的直接子节点里不应出现 header。
    expect(container.querySelector("section > header")).toBeNull();
    // 导航仍然可用，且无障碍名称是「设置」。
    expect(container.querySelector("[role='tablist']")?.getAttribute("aria-label")).toBe("设置");
  });

  it("显式 showTitleHeader 时自绘可见标题（宿主没有可见标题的场景）", () => {
    render(shell({ showTitleHeader: true, subtitle: "副标题" }));

    const header = container.querySelector("section > header");
    expect(header).not.toBeNull();
    const heading = header?.querySelector("h1#settings-shell-title");
    expect(heading?.textContent).toBe("设置");
    expect(container.textContent).toContain("副标题");
    expect(container.querySelector("[role='tablist']")?.getAttribute("aria-label")).toBe("设置");
  });

  it("modal 形态默认自绘标题并保留 headerExtra 操作区", () => {
    render(
      shell({
        variant: "modal",
        headerExtra: createElement("button", { type: "button", "aria-label": "关闭" }, "×"),
      }),
    );

    const header = container.querySelector("section > header");
    expect(header).not.toBeNull();
    expect(header?.querySelector("h1#settings-shell-title")?.textContent).toBe("设置");
    expect(header?.querySelector("button[aria-label='关闭']")).not.toBeNull();
  });

  it("模态对话框打开时 Esc 只交给对话框，不触发设置关闭", () => {
    const onClose = vi.fn();
    render(shell({ onClose }));
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    dialog.remove();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("支持传入导航图标且保持单行文本与可访问名称不变", () => {
    render(
      shell({
        tabs: [
          {
            id: "appearance",
            label: "外观",
            icon: createElement("svg", { "data-testid": "tab-icon", viewBox: "0 0 24 24" }),
            panel: createElement("p", null, "外观内容"),
          },
        ],
      }),
    );

    const tab = container.querySelector("[role='tab']");
    expect(tab?.querySelector("[data-testid='tab-icon']")).not.toBeNull();
    expect(tab?.textContent).toBe("外观");
  });
});
