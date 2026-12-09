// @vitest-environment jsdom
/**
 * @file AppearanceSettingsPanel.test.ts
 * @description 外观设置面板的分段模式选择器契约，以及「已下线液态玻璃开关」的回退守护。
 */
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import { AppearanceSettingsPanel } from "../../src/components/settings/AppearanceSettingsPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  await changeLanguage("zh");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AppearanceSettingsPanel controls", () => {
  it("renders a radiogroup segmented control for appearance mode and switches modes", () => {
    const onChangeMode = vi.fn();
    function Harness() {
      const [mode, setMode] = useState<"system" | "light" | "dark">("system");
      return createElement(AppearanceSettingsPanel, {
        mode,
        onChangeMode: (next) => {
          onChangeMode(next);
          setMode(next);
        },
      });
    }

    act(() => root.render(createElement(Harness)));

    const group = container.querySelector('[role="radiogroup"]');
    expect(group).not.toBeNull();
    const radios = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios).toHaveLength(3);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[1]?.getAttribute("aria-checked")).toBe("false");

    act(() => radios[2]!.click());
    expect(onChangeMode).toHaveBeenCalledWith("dark");
    expect(radios[2]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[0]?.getAttribute("aria-checked")).toBe("false");
  });

  it("no longer renders a liquid glass switch: transparency follows the system setting", () => {
    act(() =>
      root.render(
        createElement(AppearanceSettingsPanel, { mode: "system", onChangeMode: vi.fn() }),
      ),
    );

    // DESIGN.md §3.3：外观设置不再提供多余的玻璃开关，
    // 浮层材质直接自动遵循系统 `prefers-reduced-transparency`。
    expect(container.querySelector('button[role="switch"]')).toBeNull();
    expect(container.textContent).not.toContain("液态玻璃");
  });
});
