// @vitest-environment jsdom
/**
 * @file settings-window-titlebar.test.tsx
 * @description 独立设置窗与主窗内嵌设置降级：标题栏必须作为 SettingsPage.titleBar 传入，不再隔在页面外部。
 */
import { act, createElement, Fragment, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  loaded: true,
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));

vi.mock("../../src/components/SettingsDialog", () => ({
  SettingsPage: ({ titleBar }: { readonly titleBar?: ReactNode }) =>
    createElement(
      "div",
      {
        "data-settings-page": "",
        "data-has-titlebar": String(Boolean(titleBar)),
      },
      titleBar,
    ),
}));

vi.mock("../../src/app/settings-context", () => ({
  AppSettingsProvider: ({ children }: { readonly children?: ReactNode }) =>
    createElement(Fragment, null, children),
  useAppSettings: () => ({ hasLoadedSettings: state.loaded }),
}));

vi.mock("../../src/app/AppWindowChrome", () => ({
  AppTitleBar: ({ isVisible, title }: { readonly isVisible: boolean; readonly title: string }) =>
    isVisible
      ? createElement(
          "div",
          { "data-tauri-drag-region": "", "data-testid": "settings-window-titlebar" },
          title,
        )
      : null,
  EditorToast: () => createElement("div", { "data-toast": "" }),
  isMacPlatform: () => true,
}));

vi.mock("../../src/app/controller/useToast", () => ({
  useToast: () => ({ toast: null, showToast: vi.fn() }),
}));

vi.mock("@md-editor/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => (key === "settings.title" ? "设置" : key),
  }),
}));

import { SettingsWindowApp } from "../../src/app/SettingsWindowApp";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  state.loaded = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render() {
  act(() => root.render(createElement(SettingsWindowApp)));
}

describe("SettingsWindowApp title bar ownership", () => {
  it("passes the macOS AppTitleBar into SettingsPage.titleBar without an outer separator wrapper", () => {
    state.loaded = true;
    render();

    const page = container.querySelector<HTMLElement>("[data-settings-page]");
    expect(page).not.toBeNull();
    expect(page?.getAttribute("data-has-titlebar")).toBe("true");
    expect(container.querySelectorAll("[data-tauri-drag-region]")).toHaveLength(1);
    expect(page?.querySelector("[data-tauri-drag-region]")).not.toBeNull();
    expect(container.querySelector("main > [data-tauri-drag-region]")).toBeNull();
    // 外层 EditorToast 仍在 main 下渲染（fixed z-80，不参与流布局）。
    expect(container.querySelector("main > [data-toast]")).not.toBeNull();
  });

  it("keeps rendering AppTitleBar while settings are still loading to avoid title bar flash", () => {
    state.loaded = false;
    render();

    expect(container.querySelector("[data-settings-page]")).toBeNull();
    const titleBar = container.querySelector("main > [data-tauri-drag-region]");
    expect(titleBar).not.toBeNull();
    expect(titleBar?.getAttribute("data-testid")).toBe("settings-window-titlebar");
  });
});

describe("embedded settings title bar wiring in App.tsx", () => {
  it("passes AppTitleBar as titleBar to the embedded SettingsPage", () => {
    const source = readFileSync(resolve(process.cwd(), "src/app/App.tsx"), "utf8");
    const branchStart = source.indexOf("if (isSettingsOpen)");
    const branchEnd = source.indexOf("\n  return (", branchStart);
    const branch = source.slice(branchStart, branchEnd);
    const settingsPageIndex = branch.indexOf("<SettingsPage");
    const titleBarIndex = branch.indexOf("titleBar={");
    const appTitleBarIndex = branch.indexOf("<AppTitleBar");
    expect(settingsPageIndex).toBeGreaterThan(-1);
    expect(titleBarIndex).toBeGreaterThan(settingsPageIndex);
    expect(appTitleBarIndex).toBeGreaterThan(titleBarIndex);
    expect(branch).not.toContain('className="flex min-h-0 min-w-0 flex-1 overflow-hidden"');
  });
});
