// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  plugins: [] as unknown[],
  unreadable: [] as unknown[],
  catalog: null as unknown,
  catalogError: null as Error | null,
  save: vi.fn(),
}));

vi.mock("@md-editor/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(async () => {}),
  listen: vi.fn(async () => () => {}),
}));
vi.mock("../../src/app/plugins/storage", () => ({
  loadPluginState: async () => ({ plugins: state.plugins, unreadable: state.unreadable }),
  listenForPluginChanges: async () => () => {},
  savePlugin: state.save,
  removePlugin: vi.fn(),
  requestPluginStatus: vi.fn(),
}));
vi.mock("@md-editor/plugin-host/github", () => ({
  getPluginCatalog: vi.fn(async () => {
    if (state.catalogError) throw state.catalogError;
    return state.catalog ?? { owner: "o", repo: "r", tag: "v1", plugins: [] };
  }),
  downloadPlugin: vi.fn(),
  createPluginPreviewUrl: vi.fn(),
}));
vi.mock("../../src/components/settings/ExternalPluginCard", () => ({
  ExternalPluginCard: () => null,
}));
vi.mock("../../src/components/settings/PluginInstallConfirmDialog", () => ({
  PluginInstallConfirmDialog: () => null,
}));

import { ExternalPluginSettings } from "../../src/components/settings/ExternalPluginSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

function q<T extends Element = HTMLElement>(selector: string): T | null {
  return container.querySelector<T>(selector);
}

const PLUGIN = {
  id: "author.tool",
  enabled: true,
  keymapOverrides: {},
  current: {
    package: { manifest: { name: "Tool", version: "1" } },
    source: { owner: "author", repo: "tool" },
  },
};

function click(target: Element) {
  act(() => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function setInput(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  state.plugins = [];
  state.unreadable = [];
  state.catalog = null;
  state.catalogError = null;
  state.save.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ExternalPluginSettings progressive disclosure", () => {
  it("shows installed management directly and keeps install section collapsed by default", async () => {
    state.plugins = [PLUGIN];
    act(() => root.render(<ExternalPluginSettings />));
    await settle();

    expect(q("[data-testid='external-plugins-installed']")).not.toBeNull();
    expect(q("[data-testid='external-plugins-installed']")?.textContent).toContain(
      "pluginPreview.installedTitle",
    );
    const toggle = q<HTMLButtonElement>("[data-testid='external-plugin-install-toggle']")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const disclosure = q("[data-testid='external-plugin-install-disclosure']")!;
    expect(disclosure.dataset.state).toBe("closed");
    expect(disclosure.querySelector(".ink-disclosure__inner")!.hasAttribute("inert")).toBe(true);
    // 信任说明、仓库输入都在折叠区里
    expect(disclosure.textContent).toContain("pluginPreview.trust");
    expect(disclosure.querySelector("#plugin-repository")).not.toBeNull();
  });

  it("hides empty installed list and shows only the install entry when nothing installed", async () => {
    act(() => root.render(<ExternalPluginSettings />));
    await settle();
    expect(q("[data-testid='external-plugins-installed']")).toBeNull();
    expect(q("[data-testid='external-plugin-install-toggle']")).not.toBeNull();
    expect(q("[data-testid='external-plugin-install-disclosure']")!.dataset.state).toBe("closed");
  });

  it("expands on toggle and stays expanded when catalog results or errors exist", async () => {
    act(() => root.render(<ExternalPluginSettings />));
    await settle();
    const toggle = () => q<HTMLButtonElement>("[data-testid='external-plugin-install-toggle']")!;
    const disclosure = () => q("[data-testid='external-plugin-install-disclosure']")!;

    click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(disclosure().dataset.state).toBe("open");

    // 目录结果保持展开。
    const input = q<HTMLInputElement>("#plugin-repository")!;
    setInput(input, "o/r");
    const form = input.closest("form")!;
    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(disclosure().textContent).toContain("pluginPreview.catalogTitle");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");

    // 错误结果也保持展开。
    act(() => root.unmount());
    root = createRoot(container);
    state.catalogError = new Error("boom");
    act(() => root.render(<ExternalPluginSettings />));
    await settle();
    click(toggle());
    const input2 = q<HTMLInputElement>("#plugin-repository")!;
    setInput(input2, "bad/repo");
    act(() => {
      input2
        .closest("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(disclosure().querySelector("[role='alert']")?.textContent).toContain("boom");
    click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(disclosure().dataset.state).toBe("open");
  });
});
