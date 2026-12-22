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

function AppearanceModeHarness() {
  const [mode, setMode] = useState<"system" | "light" | "dark">("light");
  const [paths, setPaths] = useState({ light: "/tmp/light.css", dark: "/tmp/dark.css" });
  return createElement(AppearanceSettingsPanel, {
    mode,
    onChangeMode: setMode,
    builtInThemes: {
      lightTheme: "paper-light",
      darkTheme: "charcoal-dark",
      onChangeLightTheme: vi.fn(),
      onChangeDarkTheme: vi.fn(),
    },
    customCss: {
      lightPath: paths.light,
      darkPath: paths.dark,
      isLightCustom: true,
      isDarkCustom: true,
      onChoose: (scheme) =>
        setPaths((current) => ({ ...current, [scheme]: `/tmp/${scheme}-2.css` })),
      onClear: (scheme) => setPaths((current) => ({ ...current, [scheme]: null })),
    },
  });
}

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

  it("shows only the matching light/dark theme row and both rows for system", () => {
    const builtInThemes = {
      lightTheme: "paper-light",
      darkTheme: "charcoal-dark",
      onChangeLightTheme: vi.fn(),
      onChangeDarkTheme: vi.fn(),
    };
    const renderMode = (mode: "system" | "light" | "dark") =>
      act(() =>
        root.render(
          createElement(AppearanceSettingsPanel, {
            mode,
            onChangeMode: vi.fn(),
            builtInThemes,
          }),
        ),
      );

    renderMode("light");
    expect(container.querySelector("[data-appearance-theme-row='light']")).not.toBeNull();
    expect(container.querySelector("[data-appearance-theme-row='dark']")).toBeNull();

    renderMode("dark");
    expect(container.querySelector("[data-appearance-theme-row='light']")).toBeNull();
    expect(container.querySelector("[data-appearance-theme-row='dark']")).not.toBeNull();

    renderMode("system");
    expect(container.querySelector("[data-appearance-theme-row='light']")).not.toBeNull();
    expect(container.querySelector("[data-appearance-theme-row='dark']")).not.toBeNull();
  });

  it("keeps custom CSS with its own row and preserves the value across mode switches", () => {
    act(() => root.render(createElement(AppearanceModeHarness)));
    const lightInput = container.querySelector<HTMLInputElement>(
      "[data-appearance-custom-css='light'] input",
    )!;
    expect(lightInput.value).toBe("/tmp/light.css");
    expect(container.querySelector("[data-appearance-custom-css='dark']")).toBeNull();

    act(() => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')][2]!.click());
    expect(container.querySelector("[data-appearance-custom-css='light']")).toBeNull();
    expect(
      container.querySelector<HTMLInputElement>("[data-appearance-custom-css='dark'] input")!.value,
    ).toBe("/tmp/dark.css");

    act(() => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')][1]!.click());
    expect(
      container.querySelector<HTMLInputElement>("[data-appearance-custom-css='light'] input")!
        .value,
    ).toBe("/tmp/light.css");
  });
});
