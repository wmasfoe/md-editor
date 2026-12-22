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
  remove: vi.fn(),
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
  removePlugin: state.remove,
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

function toggle(): HTMLButtonElement {
  return q<HTMLButtonElement>("[data-testid='external-plugin-install-toggle']")!;
}

function disclosure(): HTMLElement {
  return q("[data-testid='external-plugin-install-disclosure']")!;
}

async function submitRepo(repo: string) {
  const input = q<HTMLInputElement>("#plugin-repository")!;
  setInput(input, repo);
  act(() => {
    input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
}

beforeEach(() => {
  state.plugins = [];
  state.unreadable = [];
  state.catalog = null;
  state.catalogError = null;
  state.save.mockReset();
  state.remove.mockReset();
  state.remove.mockResolvedValue(undefined);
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
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(disclosure().dataset.state).toBe("closed");
    expect(disclosure().querySelector(".ink-disclosure__inner")!.hasAttribute("inert")).toBe(true);
    expect(disclosure().textContent).toContain("pluginPreview.trust");
    expect(disclosure().querySelector("#plugin-repository")).not.toBeNull();
  });

  it("hides empty installed list and shows only the install entry when nothing installed", async () => {
    act(() => root.render(<ExternalPluginSettings />));
    await settle();
    expect(q("[data-testid='external-plugins-installed']")).toBeNull();
    expect(toggle()).not.toBeNull();
    expect(disclosure().dataset.state).toBe("closed");
  });

  it("auto-expands on catalog result but keeps the toggle usable (no dead lock)", async () => {
    act(() => root.render(<ExternalPluginSettings />));
    await settle();
    click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");

    await submitRepo("o/r");
    expect(disclosure().textContent).toContain("pluginPreview.catalogTitle");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");

    // 结果出现后按钮仍可折叠，再点又展开，不再被状态锁死。
    click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(disclosure().dataset.state).toBe("closed");
    click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(disclosure().dataset.state).toBe("open");
  });

  it("shows install errors inside the install section and keeps them separate from management errors", async () => {
    state.catalogError = new Error("catalog boom");
    act(() => root.render(<ExternalPluginSettings />));
    await settle();
    click(toggle());
    await submitRepo("bad/repo");

    expect(disclosure().querySelector("[role='alert']")?.textContent).toContain("catalog boom");
    expect(q("[data-testid='external-plugin-install-error']")).not.toBeNull();
    expect(q("[data-testid='external-plugin-management-error']")).toBeNull();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    // 安装错误同样不锁死折叠按钮。
    click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("renders management errors inline without expanding the install section", async () => {
    state.unreadable = [{ id: "bad.plugin", revision: 2, error: "corrupted" }];
    state.remove.mockRejectedValueOnce(new Error("remove failed"));
    act(() => root.render(<ExternalPluginSettings />));
    await settle();

    const removeButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.includes("pluginPreview.remove"),
    )!;
    click(removeButton);
    await settle();

    const managementError = q("[data-testid='external-plugin-management-error']")!;
    expect(managementError.textContent).toContain("remove failed");
    expect(
      managementError.closest("[data-testid='external-plugin-install-disclosure']"),
    ).toBeNull();
    expect(q("[data-testid='external-plugin-install-error']")).toBeNull();
    // 管理失败不展开安装区，也不锁死按钮。
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(disclosure().dataset.state).toBe("closed");
    click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });
});
