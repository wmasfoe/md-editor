// @vitest-environment jsdom
/**
 * @file settings-escape.test.tsx
 * @description 设置页 Escape 优先级：挂起保存确认 > 其他模态框 > 关闭设置。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveSettingsEscapeAction } from "../../../src/app/controller/settings-escape";
import { useSettingsEscape } from "../../../src/app/controller/useSettingsEscape";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

function pressEscape(): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

function Probe({
  pending,
  resolvePending,
  closeSettings,
}: {
  pending: boolean;
  resolvePending: (choice: "cancel") => void;
  closeSettings: () => void;
}) {
  useSettingsEscape({
    hasPendingConfirmation: pending,
    resolvePendingConfirmation: resolvePending,
    closeSettings,
  });
  return null;
}

function mountEscape(options: {
  pending: boolean;
  resolvePending: (choice: "cancel") => void;
  closeSettings: () => void;
}) {
  act(() =>
    root.render(
      createElement(Probe, {
        pending: options.pending,
        resolvePending: options.resolvePending,
        closeSettings: options.closeSettings,
      }),
    ),
  );
}

describe("resolveSettingsEscapeAction", () => {
  it("prioritizes pending confirmation, then modal dialogs, then closing settings", () => {
    expect(
      resolveSettingsEscapeAction({ hasPendingConfirmation: true, hasOpenModalDialog: true }),
    ).toBe("cancel-confirmation");
    expect(
      resolveSettingsEscapeAction({ hasPendingConfirmation: false, hasOpenModalDialog: true }),
    ).toBe("ignore");
    expect(
      resolveSettingsEscapeAction({ hasPendingConfirmation: false, hasOpenModalDialog: false }),
    ).toBe("close-settings");
  });
});

describe("useSettingsEscape", () => {
  it("cancels the pending save confirmation on Escape without closing or hiding settings", () => {
    const resolvePending = vi.fn();
    const closeSettings = vi.fn();
    mountEscape({ pending: true, resolvePending, closeSettings });
    const event = pressEscape();
    expect(resolvePending).toHaveBeenCalledWith("cancel");
    expect(closeSettings).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it("calls closeSettings strictly once when a SettingsShell-like capture listener runs first", () => {
    const resolvePending = vi.fn();
    const closeSettings = vi.fn();
    // 模拟 SettingsShell 子组件先于父组件 effect 注册同一 window capture 监听。
    const shellHandler = vi.fn((event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeSettings();
    });
    window.addEventListener("keydown", shellHandler, { capture: true });
    mountEscape({ pending: false, resolvePending, closeSettings });
    try {
      const event = pressEscape();
      expect(closeSettings).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
    } finally {
      window.removeEventListener("keydown", shellHandler, { capture: true });
    }
  });

  it("stops same-window listeners registered after the settings hook with stopImmediatePropagation", () => {
    const resolvePending = vi.fn();
    const closeSettings = vi.fn();
    mountEscape({ pending: false, resolvePending, closeSettings });
    const shellHandler = vi.fn((event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeSettings();
    });
    window.addEventListener("keydown", shellHandler, { capture: true });
    try {
      pressEscape();
      expect(closeSettings).toHaveBeenCalledTimes(1);
      expect(shellHandler).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", shellHandler, { capture: true });
    }
  });

  it("leaves Escape to other open modal dialogs and closes settings otherwise", () => {
    const resolvePending = vi.fn();
    const closeSettings = vi.fn();
    mountEscape({ pending: false, resolvePending, closeSettings });

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    const ignored = pressEscape();
    expect(closeSettings).not.toHaveBeenCalled();
    expect(ignored.defaultPrevented).toBe(false);
    dialog.remove();

    const closed = pressEscape();
    expect(closeSettings).toHaveBeenCalledTimes(1);
    expect(closed.defaultPrevented).toBe(true);
  });
});
