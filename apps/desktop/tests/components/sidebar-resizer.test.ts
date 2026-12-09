// @vitest-environment jsdom
/**
 * @file sidebar-resizer.test.ts
 * @description 侧栏拖拽调宽的三段式行为与折叠阈值（140px）预提示回归测试。
 *
 * 覆盖：
 * 1. 纯函数：`isSidebarCollapsePreview` 与 `clampSidebarWidth` 的边界值；
 * 2. 安全吸附区 `[140px, 220px)`：拖至 219px / 180px / 140px 松手不折叠，预览线吸附 220px，提交 220px；
 * 3. 折叠区 `< 140px`：拖至 139px 通知 `onCollapsePreviewChange(true)`、预览线停靠左缘 2px 且无文字提示，松手触发 `onCollapse()` 并复位 `onCollapsePreviewChange(false)`；
 * 4. 回拉取消折叠：拖到 100px 再拉回 160px 松手，取消预提示并提交 220px、不触发 `onCollapse()`；
 * 5. `pointercancel` 中断拖拽时重置预提示状态。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_COLLAPSE_THRESHOLD,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SidebarResizer,
  clampSidebarWidth,
  isSidebarCollapsePreview,
} from "../../src/components/AppSidebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

async function renderResizer(options?: {
  readonly width?: number;
  readonly onCommitWidth?: (width: number) => void;
  readonly onCollapse?: () => void;
  readonly onCollapsePreviewChange?: (pendingCollapse: boolean) => void;
}) {
  const onCommitWidth = options?.onCommitWidth ?? vi.fn();
  const onCollapse = options?.onCollapse ?? vi.fn();
  const onCollapsePreviewChange = options?.onCollapsePreviewChange ?? vi.fn();

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () =>
    root!.render(
      createElement(SidebarResizer, {
        width: options?.width ?? SIDEBAR_DEFAULT_WIDTH,
        onCommitWidth,
        onCollapse,
        onCollapsePreviewChange,
      }),
    ),
  );

  const handle = container.querySelector<HTMLElement>('[role="separator"]');
  if (!handle) throw new Error("missing resize separator");

  return { dom: container, handle, onCommitWidth, onCollapse, onCollapsePreviewChange };
}

function makePointerEvent(type: string, clientX: number): Event {
  const EventCtor = window.PointerEvent ?? window.MouseEvent;
  const event = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX,
  });
  if (!("pointerId" in event)) {
    Object.defineProperty(event, "pointerId", { value: 1 });
  }
  return event;
}

describe("SidebarResizer 纯函数与阈值常量", () => {
  it("区分最小停留宽 220px 与折叠阈值 140px", () => {
    expect(SIDEBAR_DEFAULT_WIDTH).toBe(272);
    expect(SIDEBAR_MIN_WIDTH).toBe(220);
    expect(SIDEBAR_MAX_WIDTH).toBe(420);
    expect(SIDEBAR_COLLAPSE_THRESHOLD).toBe(140);

    expect(isSidebarCollapsePreview(139)).toBe(true);
    expect(isSidebarCollapsePreview(0)).toBe(true);
    expect(isSidebarCollapsePreview(-10)).toBe(true);
    expect(isSidebarCollapsePreview(140)).toBe(false);
    expect(isSidebarCollapsePreview(219)).toBe(false);
    expect(isSidebarCollapsePreview(220)).toBe(false);

    expect(clampSidebarWidth(140)).toBe(220);
    expect(clampSidebarWidth(300)).toBe(300);
    expect(clampSidebarWidth(500)).toBe(420);
  });
});

describe("SidebarResizer 三段式拖拽交互", () => {
  it.each([219, 180, 140])(
    "拖到安全吸附区 %ipx 松手时不折叠，预览吸附在 220px 且提交 220px",
    async (targetX) => {
      const { dom, handle, onCommitWidth, onCollapse, onCollapsePreviewChange } =
        await renderResizer({ width: 272 });

      await act(async () => {
        handle.dispatchEvent(makePointerEvent("pointerdown", 272));
      });
      await act(async () => {
        window.dispatchEvent(makePointerEvent("pointermove", targetX));
      });

      const preview = dom.querySelector<HTMLElement>('[data-testid="sidebar-resize-preview"]');
      expect(preview).not.toBeNull();
      expect(preview!.getAttribute("data-collapse-preview")).toBeNull();
      // 吸附到 220px：220 - 272 = -52px
      expect(preview!.style.transform).toBe("translateX(-52px)");
      expect(dom.querySelector('[data-testid="sidebar-collapse-preview-indicator"]')).toBeNull();
      expect(onCollapsePreviewChange).not.toHaveBeenCalledWith(true);

      await act(async () => {
        window.dispatchEvent(makePointerEvent("pointerup", targetX));
      });

      expect(onCommitWidth).toHaveBeenCalledTimes(1);
      expect(onCommitWidth).toHaveBeenCalledWith(220);
      expect(onCollapse).not.toHaveBeenCalled();
      expect(dom.querySelector('[data-testid="sidebar-resize-preview"]')).toBeNull();
    },
  );

  it("拖到 139px 触发折叠预提示与左缘无文字指示，松手折叠并复位预提示", async () => {
    const { dom, handle, onCommitWidth, onCollapse, onCollapsePreviewChange } = await renderResizer(
      { width: 272 },
    );

    await act(async () => {
      handle.dispatchEvent(makePointerEvent("pointerdown", 272));
    });
    await act(async () => {
      window.dispatchEvent(makePointerEvent("pointermove", 139));
    });

    expect(onCollapsePreviewChange).toHaveBeenCalledTimes(1);
    expect(onCollapsePreviewChange).toHaveBeenCalledWith(true);

    const preview = dom.querySelector<HTMLElement>('[data-testid="sidebar-resize-preview"]');
    expect(preview).not.toBeNull();
    expect(preview!.getAttribute("data-collapse-preview")).toBe("true");
    // 贴靠视口左缘 2px：-272 + 2 = -270px
    expect(preview!.style.transform).toBe("translateX(-270px)");

    const indicator = dom.querySelector<HTMLElement>(
      '[data-testid="sidebar-collapse-preview-indicator"]',
    );
    expect(indicator).not.toBeNull();
    expect(indicator!.className).toContain("pointer-events-none");
    expect(indicator!.textContent).toBe("");
    expect(indicator!.querySelector("svg")).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(makePointerEvent("pointerup", 139));
    });

    expect(onCollapse).toHaveBeenCalledTimes(1);
    expect(onCommitWidth).not.toHaveBeenCalled();
    expect(onCollapsePreviewChange).toHaveBeenLastCalledWith(false);
    expect(dom.querySelector('[data-testid="sidebar-resize-preview"]')).toBeNull();
  });

  it("拖到 100px 后未松手拉回 160px：取消折叠预提示并提交 220px", async () => {
    const { dom, handle, onCommitWidth, onCollapse, onCollapsePreviewChange } = await renderResizer(
      { width: 272 },
    );

    await act(async () => {
      handle.dispatchEvent(makePointerEvent("pointerdown", 272));
    });
    await act(async () => {
      window.dispatchEvent(makePointerEvent("pointermove", 100));
    });

    expect(onCollapsePreviewChange).toHaveBeenLastCalledWith(true);
    expect(
      dom
        .querySelector('[data-testid="sidebar-resize-preview"]')
        ?.getAttribute("data-collapse-preview"),
    ).toBe("true");

    await act(async () => {
      window.dispatchEvent(makePointerEvent("pointermove", 160));
    });

    expect(onCollapsePreviewChange).toHaveBeenLastCalledWith(false);
    const preview = dom.querySelector<HTMLElement>('[data-testid="sidebar-resize-preview"]')!;
    expect(preview.getAttribute("data-collapse-preview")).toBeNull();
    expect(preview.style.transform).toBe("translateX(-52px)");
    expect(dom.querySelector('[data-testid="sidebar-collapse-preview-indicator"]')).toBeNull();

    await act(async () => {
      window.dispatchEvent(makePointerEvent("pointerup", 160));
    });

    expect(onCommitWidth).toHaveBeenCalledTimes(1);
    expect(onCommitWidth).toHaveBeenCalledWith(220);
    expect(onCollapse).not.toHaveBeenCalled();
  });

  it("pointercancel 时清理预览线并复位折叠预提示", async () => {
    const { dom, handle, onCommitWidth, onCollapse, onCollapsePreviewChange } = await renderResizer(
      { width: 272 },
    );

    await act(async () => {
      handle.dispatchEvent(makePointerEvent("pointerdown", 272));
    });
    await act(async () => {
      window.dispatchEvent(makePointerEvent("pointermove", 120));
    });
    expect(onCollapsePreviewChange).toHaveBeenLastCalledWith(true);

    await act(async () => {
      window.dispatchEvent(makePointerEvent("pointercancel", 120));
    });

    expect(onCollapsePreviewChange).toHaveBeenLastCalledWith(false);
    expect(onCollapse).not.toHaveBeenCalled();
    expect(onCommitWidth).not.toHaveBeenCalled();
    expect(dom.querySelector('[data-testid="sidebar-resize-preview"]')).toBeNull();
  });
});
