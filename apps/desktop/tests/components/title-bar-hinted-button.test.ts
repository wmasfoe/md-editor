// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TitleBarHintedButton } from "../../src/components/TitleBarHintedButton";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 可视提示的交互契约（几何/层级由 `e2e/titlebar-update-overlap.spec.ts` 锁）。
 *
 * 用户批准的验收项是「窄窗图标形态下，鼠标悬停**或键盘聚焦**都能发现完整文案」，
 * 所以这里锁的是：聚焦显示、失焦隐藏、悬停显示、移出隐藏，且不依赖 `title` 属性。
 */
let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function renderHintedButton(props: { readonly disabled?: boolean } = {}) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(
        TitleBarHintedButton,
        {
          accessibleName: "有更新，发现新版本",
          hint: "发现新版本",
          testId: "probe-action",
          hintTestId: "probe-hint",
          className: "h-6 w-6",
          onClick: vi.fn(),
          disabled: props.disabled,
        },
        createElement("span", { "aria-hidden": true }, "icon"),
      ),
    ),
  );
  const button = container.querySelector<HTMLButtonElement>('[data-testid="probe-action"]')!;
  const wrapper = container.querySelector<HTMLElement>('[data-testid="probe-action-wrapper"]')!;
  return {
    button,
    wrapper,
    hint: () => container!.querySelector<HTMLElement>('[data-testid="probe-hint"]'),
  };
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe("TitleBarHintedButton", () => {
  it("uses the provided accessible name and does not add a native title tooltip", async () => {
    const ui = await renderHintedButton();
    // WCAG 2.5.3：可见的短标签「有更新」必须出现在无障碍名称里，完整文案跟在后面。
    expect(ui.button.getAttribute("aria-label")).toBe("有更新，发现新版本");
    // 双提示防护：不再设置 title，否则原生提示会和 DOM 提示一起出现。
    expect(ui.button.getAttribute("title")).toBeNull();
  });

  it("shows the hint on keyboard focus and hides it on blur", async () => {
    const ui = await renderHintedButton();
    expect(ui.hint()).toBeNull();

    await act(async () => ui.button.focus());
    expect(ui.hint()?.textContent).toBe("发现新版本");
    // 文案已经通过 aria-label 播报过，气泡本身对读屏隐藏。
    expect(ui.hint()?.getAttribute("aria-hidden")).toBe("true");

    await act(async () => ui.button.blur());
    expect(ui.hint()).toBeNull();
  });

  it("shows the hint on hover and hides it after the pointer leaves", async () => {
    const ui = await renderHintedButton();
    // React 的 onMouseEnter/onMouseLeave 由冒泡的 mouseover/mouseout 合成（原生 mouseenter 不冒泡），
    // 因此这里按真实指针的路径派发：relatedTarget 指到元素外部。
    await act(async () => {
      ui.wrapper.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
      );
    });
    expect(ui.hint()?.textContent).toBe("发现新版本");

    await act(async () => {
      ui.wrapper.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
      );
    });
    expect(ui.hint()).toBeNull();
  });

  it("does not show the hint while the action is disabled (busy)", async () => {
    const ui = await renderHintedButton({ disabled: true });
    await act(async () => ui.button.focus());
    expect(ui.hint()).toBeNull();
  });
});
