// @vitest-environment jsdom
/**
 * @file link-repair-banner.test.tsx
 * @description
 * 移动 / 改名后的「链接可修复」入口（编辑区底部浮层）的交互契约。
 *
 * 锁住五件事：
 * 1. 入口类型是显式声明的（`kind`），排版是**单层**低对比浮层：没有装饰圆点、没有内嵌胶囊；
 * 2. 动作仍然打开原修复清单，关闭只收起入口（不执行动作、不改写任何计划）；
 * 3. `Esc` 收起入口，但不吞别人已处理过的 `Esc`，有模态/菜单开着时让位；
 * 4. 悬停 / 焦点进入即暂停：暂停期间超时不会把入口与队列弄丢，离开后在剩余时间上继续；
 * 5. 窄宽下改用短版文案，完整文案仍然在 DOM 里（读屏播报与悬停提示）。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";
import { LinkRepairBanner } from "../../src/app/LinkRepairBanner";
import { useToastStore } from "../../src/app/stores/toast-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FULL_MESSAGE = t("linksRepair.toast", { documents: 1, edits: 1 });
const SHORT_MESSAGE = t("linksRepair.toastShort", { edits: 1 });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  useToastStore.getState().showToast(null);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useToastStore.getState().showToast(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function showLinkRepairToast(action?: { label: string; run: () => void }, durationMs?: number) {
  act(() =>
    useToastStore.getState().showToast(FULL_MESSAGE, action, durationMs, {
      kind: "link-repair",
      shortMessage: SHORT_MESSAGE,
    }),
  );
}

async function renderBanner(): Promise<void> {
  await act(async () => root.render(<LinkRepairBanner toast={useToastStore.getState().toast} />));
}

/** 重渲染（模拟 store 订阅方）：浮层始终读最新快照。 */
async function renderWithStore(): Promise<void> {
  const toast = useToastStore.getState().toast;
  await act(async () => root.render(<LinkRepairBanner toast={toast} />));
}

/** 当前提示是否处于暂停态（宿主计时器据此停表）。 */
function isPausedToast(): boolean {
  return useToastStore.getState().toast?.paused === true;
}

function banner(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="link-repair-banner"]');
}

function message(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="link-repair-banner-message"]');
}

describe("链接修复入口：结构与文案", () => {
  it("渲染单层低对比浮层：无装饰圆点、无内嵌胶囊，左侧文案 + 右侧文字动作 + 关闭", async () => {
    const run = vi.fn();
    showLinkRepairToast({ label: t("linksRepair.action"), run });
    await renderBanner();

    const panel = banner()!;
    expect(panel).toBeTruthy();
    expect(panel.getAttribute("data-toast-kind")).toBe("link-repair");
    // 单层：面板里不再有「装饰圆点」这种小圆饼，也没有描边的内胶囊按钮。
    expect(panel.querySelectorAll("span.rounded-full")).toHaveLength(0);
    expect(panel.querySelectorAll("button.rounded-full")).toHaveLength(0);

    expect(message()?.textContent).toBe(FULL_MESSAGE);
    const action = container.querySelector<HTMLButtonElement>(
      '[data-testid="link-repair-banner-action"]',
    )!;
    expect(action.textContent).toBe(t("linksRepair.action"));
    const dismiss = container.querySelector<HTMLButtonElement>(
      '[data-testid="link-repair-banner-dismiss"]',
    )!;
    expect(dismiss.getAttribute("aria-label")).toBe(t("common.close"));
    // 礼貌播报，不抢焦点。
    expect(panel.getAttribute("role")).toBe("status");
    expect(panel.getAttribute("aria-live")).toBe("polite");
    expect(document.activeElement).toBe(document.body);
  });

  it("点击动作：清空入口并打开原来的修复清单", async () => {
    const run = vi.fn();
    showLinkRepairToast({ label: t("linksRepair.action"), run });
    await renderBanner();

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="link-repair-banner-action"]')!
        .click(),
    );

    expect(run).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toast).toBeNull();
  });

  it("关闭只收起入口：不执行动作，修复状态由宿主自己的生命周期收口", async () => {
    const run = vi.fn();
    showLinkRepairToast({ label: t("linksRepair.action"), run });
    await renderBanner();

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="link-repair-banner-dismiss"]')!
        .click(),
    );

    expect(run).not.toHaveBeenCalled();
    expect(useToastStore.getState().toast).toBeNull();
  });
});

describe("链接修复入口：Esc", () => {
  it("单独的 Esc 收起入口", async () => {
    showLinkRepairToast({ label: t("linksRepair.action"), run: vi.fn() });
    await renderBanner();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    expect(useToastStore.getState().toast).toBeNull();
  });

  it("编辑器/其它浮层已处理过的 Esc 不再重复处理", async () => {
    showLinkRepairToast({ label: t("linksRepair.action"), run: vi.fn() });
    await renderBanner();

    const handled = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    handled.preventDefault();
    act(() => {
      window.dispatchEvent(handled);
    });

    expect(useToastStore.getState().toast).not.toBeNull();
  });

  it("模态对话框开着时让出 Esc：不允许抢走它的关闭动作", async () => {
    showLinkRepairToast({ label: t("linksRepair.action"), run: vi.fn() });
    await renderBanner();

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    try {
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(useToastStore.getState().toast).not.toBeNull();
    } finally {
      dialog.remove();
    }
  });

  it("输入法组词中的 Esc 不算收起", async () => {
    showLinkRepairToast({ label: t("linksRepair.action"), run: vi.fn() });
    await renderBanner();

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }),
      );
    });

    expect(useToastStore.getState().toast).not.toBeNull();
  });
});

describe("链接修复入口：悬停/焦点暂停", () => {
  /** 指针进入 / 离开（React 的 onMouseEnter/Leave 由 mouseover/mouseout 合成）。 */
  async function pointer(eventName: "mouseover" | "mouseout"): Promise<void> {
    await act(async () => {
      banner()!.dispatchEvent(new MouseEvent(eventName, { bubbles: true }));
    });
  }

  /** 焦点进入条内 / 离开条内（`relatedTarget` 为空表示焦点离开了整条提示）。 */
  async function focus(
    eventName: "focusin" | "focusout",
    relatedTarget?: EventTarget,
  ): Promise<void> {
    await act(async () => {
      banner()!.dispatchEvent(
        new FocusEvent(eventName, { bubbles: true, relatedTarget: relatedTarget as EventTarget }),
      );
    });
  }

  it("指针移出但焦点仍在条内：必须继续暂停（现状会错误恢复计时）", async () => {
    showLinkRepairToast({ label: t("linksRepair.action"), run: vi.fn() }, 12_000);
    await renderBanner();

    await pointer("mouseover");
    await focus("focusin"); // 键盘焦点落到动作上
    expect(isPausedToast()).toBe(true);

    // 指针移出条外，但焦点还停在条内的按钮上。
    await pointer("mouseout");
    expect(isPausedToast()).toBe(true);
    expect(banner()?.getAttribute("data-paused")).toBe("true");
  });

  it("焦点移出但指针仍在条内：必须继续暂停（现状会错误恢复计时）", async () => {
    showLinkRepairToast({ label: t("linksRepair.action"), run: vi.fn() }, 12_000);
    await renderBanner();

    await focus("focusin");
    await pointer("mouseover");
    expect(isPausedToast()).toBe(true);

    // 焦点离开条外（例如 Shift+Tab 回到编辑器），但指针还停在提示上。
    await focus("focusout");
    expect(isPausedToast()).toBe(true);
    expect(banner()?.getAttribute("data-paused")).toBe("true");
  });

  it("条内 Tab 移动不算焦点离开：相关目标仍在条内时保持暂停", async () => {
    showLinkRepairToast({ label: t("linksRepair.action"), run: vi.fn() }, 12_000);
    await renderBanner();

    const dismissButton = container.querySelector<HTMLElement>(
      '[data-testid="link-repair-banner-dismiss"]',
    )!;
    await focus("focusin");
    // 焦点从消息区移到关闭钮：`relatedTarget` 仍在条内。
    await focus("focusout", dismissButton);
    expect(isPausedToast()).toBe(true);
  });

  it("两个条件都解除后才恢复：剩余时间由宿主计时器继续，提示本身不自己倒计时", async () => {
    vi.useFakeTimers();
    showLinkRepairToast({ label: t("linksRepair.action"), run: vi.fn() }, 12_000);
    await renderBanner();

    await pointer("mouseover");
    await focus("focusin");
    await pointer("mouseout"); // 只剩焦点
    expect(isPausedToast()).toBe(true);
    await focus("focusout"); // 全部解除
    expect(isPausedToast()).toBe(false);

    // 组件不再自己持有倒计时：时间流逝只影响宿主计时器，提示不会被单方面清掉。
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(useToastStore.getState().toast).not.toBeNull();
  });

  it("暂停回写按 toast.id 校验：旧提示的迟到清理不会改到替换后的新提示", async () => {
    act(() =>
      useToastStore
        .getState()
        .showToast(FULL_MESSAGE, { label: t("linksRepair.action"), run: vi.fn() }, 12_000, {
          kind: "link-repair",
          shortMessage: SHORT_MESSAGE,
        }),
    );
    const staleId = useToastStore.getState().toast!.id;

    // 新提示接管（旧提示的清理回调此刻可能才姗姗来迟）。
    act(() =>
      useToastStore
        .getState()
        .showToast(FULL_MESSAGE, { label: t("linksRepair.action"), run: vi.fn() }, 12_000, {
          kind: "link-repair",
          shortMessage: SHORT_MESSAGE,
        }),
    );
    const currentId = useToastStore.getState().toast!.id;
    expect(currentId).not.toBe(staleId);

    act(() => useToastStore.getState().setToastPaused(currentId, true));
    expect(useToastStore.getState().toast?.paused).toBe(true);

    // 迟到回写：带着旧 id 的「恢复」必须被忽略。
    act(() => useToastStore.getState().setToastPaused(staleId, false));
    expect(useToastStore.getState().toast?.paused).toBe(true);
    expect(useToastStore.getState().toast?.id).toBe(currentId);
  });
});

describe("链接修复入口：窄宽文案", () => {
  it("放不下长版时改用短版，但完整文案仍在 DOM（播报/悬停）", async () => {
    // jsdom 不排版：显式给出「长版 400px / 可用 200px」的宽度事实。
    const scrollWidth = vi
      .spyOn(HTMLElement.prototype, "scrollWidth", "get")
      .mockImplementation(function mockScrollWidth(this: HTMLElement) {
        return this.dataset.testid === "link-repair-banner-measure" ? 400 : 0;
      });
    const clientWidth = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(function mockClientWidth(this: HTMLElement) {
        return this.dataset.testid === "link-repair-banner-slot" ? 200 : 0;
      });

    try {
      showLinkRepairToast({ label: t("linksRepair.action"), run: vi.fn() });
      await renderWithStore();

      expect(message()?.textContent).toBe(SHORT_MESSAGE);
      // 视觉换短版，但完整文案保留：悬停提示 + 读屏播报。
      expect(message()?.getAttribute("title")).toBe(FULL_MESSAGE);
      expect(banner()?.textContent).toContain(FULL_MESSAGE);
      expect(message()?.getAttribute("aria-hidden")).toBe("true");
      // 动作与关闭在窄宽下保留。
      expect(container.querySelector('[data-testid="link-repair-banner-action"]')).toBeTruthy();
      expect(container.querySelector('[data-testid="link-repair-banner-dismiss"]')).toBeTruthy();
    } finally {
      scrollWidth.mockRestore();
      clientWidth.mockRestore();
    }
  });
});

describe("通用通知不再重复渲染链接修复入口", () => {
  it("非 link-repair 类型不挂底部浮层", async () => {
    act(() => useToastStore.getState().showToast("已保存", undefined, 3400));
    await renderWithStore();
    expect(banner()).toBeNull();
  });
});
