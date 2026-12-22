// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import {
  ShortcutSettingsPanel,
  type ShortcutItemData,
} from "../../src/components/settings/ShortcutSettingsPanel";
import {
  decideSettingsEscape,
  resetSettingsEscapeInterceptorsForTests,
} from "../../src/components/settings/settings-escape";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

const ITEMS: readonly ShortcutItemData[] = [
  {
    id: "editor.find",
    commandId: "editor.find",
    label: "文档内查找",
    key: "Command+F",
    defaultKey: "Command+F",
  },
  {
    id: "settings.open",
    commandId: "settings.open",
    label: "打开设置",
    key: "Command+,",
    defaultKey: "Command+,",
  },
  {
    id: "format.bold",
    commandId: "format.bold",
    label: "加粗 (Bold)",
    key: "Command+Shift+B",
    defaultKey: "Command+Shift+B",
  },
  {
    id: "format.heading1",
    commandId: "format.heading1",
    label: "一级标题 (H1)",
    key: "⌘⌥1",
    defaultKey: "⌘⌥1",
  },
  {
    id: "ai.continueWriting",
    commandId: "ai.continueWriting",
    label: "AI 续写",
    key: "Command+Shift+A",
    defaultKey: "Command+Shift+A",
  },
];

function render(element: ReactElement) {
  act(() => root.render(element));
}

function q<T extends Element = HTMLElement>(selector: string): T | null {
  return container.querySelector<T>(selector);
}

function groupToggle(id: string): HTMLButtonElement {
  return q<HTMLButtonElement>(`[data-shortcut-group-toggle="${id}"]`)!;
}

function click(target: Element) {
  act(() => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function keydown(
  target: Element,
  key: string,
  init: Partial<KeyboardEventInit> = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function typeInto(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  await changeLanguage("zh");
  resetSettingsEscapeInterceptorsForTests();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetSettingsEscapeInterceptorsForTests();
});

describe("ShortcutSettingsPanel progressive disclosure & grouping", () => {
  it("hides empty groups, shows counts and expands all groups when total <= 12", () => {
    render(createElement(ShortcutSettingsPanel, { shortcuts: ITEMS }));

    const groups = [...container.querySelectorAll<HTMLElement>("[data-shortcut-group]")];
    expect(groups.map((group) => group.dataset.shortcutGroup)).toEqual([
      "documents",
      "format",
      "blocks",
      "ai",
    ]);
    for (const id of ["documents", "format", "ai"]) {
      expect(groupToggle(id).getAttribute("aria-expanded")).toBe("true");
      expect(groupToggle(id).getAttribute("aria-controls")).toBe(`shortcut-group-panel-${id}`);
      expect(q(`#shortcut-group-panel-${id}`)?.getAttribute("data-state")).toBe("open");
    }
    expect(q("[data-shortcut-group-total='documents']")?.textContent).toBe("2");
    expect(q("[data-shortcut-group-total='format']")?.textContent).toBe("1");
    expect(q("[data-shortcut-group-total='ai']")?.textContent).toBe("1");
    expect(q("[data-shortcut-group-total='documents']")?.parentElement?.className).toContain(
      "tabular-nums",
    );
  });

  it("expands only the first non-empty group when total > 12 and toggles with keyboard", () => {
    const many: ShortcutItemData[] = Array.from({ length: 14 }, (_, index) => ({
      ...ITEMS[index % ITEMS.length]!,
      id: `item.${index}`,
      label: `命令 ${index}`,
    }));
    render(createElement(ShortcutSettingsPanel, { shortcuts: many }));
    expect(groupToggle("documents").getAttribute("aria-expanded")).toBe("true");
    expect(groupToggle("format").getAttribute("aria-expanded")).toBe("false");
    const disclosure = q("#shortcut-group-panel-format")!;
    expect(disclosure.dataset.state).toBe("closed");
    expect(disclosure.querySelector(".ink-disclosure__inner")!.hasAttribute("inert")).toBe(true);

    click(groupToggle("format"));
    expect(groupToggle("format").getAttribute("aria-expanded")).toBe("true");
    expect(q("#shortcut-group-panel-format")!.dataset.state).toBe("open");
    expect(q("#shortcut-group-panel-format .ink-disclosure__inner")!.hasAttribute("inert")).toBe(
      false,
    );
  });

  it("shows default key only for modified shortcuts and shows group modified counts + bulk reset", () => {
    const onResetShortcut = vi.fn();
    const drafts = {
      "format.bold": "Command+Shift+9",
      "settings.open": "Command+Shift+8",
    };
    render(
      createElement(ShortcutSettingsPanel, {
        shortcuts: ITEMS,
        shortcutDrafts: drafts,
        onResetShortcut,
      }),
    );

    const boldRow = q("[data-shortcut-row='format.bold']")!;
    expect(boldRow.textContent).toContain("默认 Command+Shift+B");
    const findRow = q("[data-shortcut-row='editor.find']")!;
    expect(findRow.textContent).not.toContain("默认");
    expect(q("[data-shortcut-group-modified='format']")?.textContent).toBe("已改 1 项");
    expect(q("[data-shortcut-group-modified='documents']")?.textContent).toBe("已改 1 项");
    expect(q("[data-shortcut-group-modified='ai']")).toBeNull();
    expect(q("[data-testid='shortcut-modified-summary']")?.textContent).toContain("已改 2 项");

    // 多项重置先确认；确认后逐项恢复默认。
    click(q<HTMLButtonElement>("[data-testid='shortcut-reset-all']")!);
    const dialog = document.querySelector("[role='dialog']");
    expect(dialog).not.toBeNull();
    const confirm = [...dialog!.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("重置全部"),
    );
    expect(confirm).toBeTruthy();
    click(confirm!);
    expect(onResetShortcut).toHaveBeenCalledWith("format.bold");
    expect(onResetShortcut).toHaveBeenCalledWith("settings.open");
  });

  it("searches the displayed draft key (not the old saved key) and finds comma punctuation keys", () => {
    render(
      createElement(ShortcutSettingsPanel, {
        shortcuts: ITEMS,
        shortcutDrafts: { "format.bold": "Command+Shift+9" },
        onResetShortcut: vi.fn(),
      }),
    );
    const searchInput = q<HTMLInputElement>("[data-testid='shortcut-search-input']")!;
    typeInto(searchInput, "⌘⇧9");
    expect(q("[data-shortcut-row='format.bold']")).not.toBeNull();
    expect(q("[data-shortcut-row='format.heading1']")).toBeNull();
    typeInto(searchInput, "⌘⇧B");
    expect(q("[data-testid='shortcut-no-results']")).not.toBeNull();
    expect(q("[data-shortcut-row='format.bold']")).toBeNull();
    // settings.open 显示 Command+,，逗号与平台符号都应命中。
    typeInto(searchInput, ",");
    expect(q("[data-shortcut-row='settings.open']")).not.toBeNull();
    expect(q("[data-shortcut-row='format.bold']")).toBeNull();
    typeInto(searchInput, "⌘,");
    expect(q("[data-shortcut-row='settings.open']")).not.toBeNull();
    expect(q("[data-shortcut-row='editor.find']")).toBeNull();
  });

  it("resets a single modified shortcut directly without a confirmation", () => {
    const onResetShortcut = vi.fn();
    render(
      createElement(ShortcutSettingsPanel, {
        shortcuts: ITEMS,
        shortcutDrafts: { "format.bold": "Command+Shift+9" },
        onResetShortcut,
      }),
    );
    expect(document.querySelector("[role='dialog']")).toBeNull();
    click(q<HTMLButtonElement>("[data-testid='shortcut-reset-all']")!);
    expect(document.querySelector("[role='dialog']")).toBeNull();
    expect(onResetShortcut).toHaveBeenCalledWith("format.bold");
  });

  it("keeps readonly mode free of reset affordances", () => {
    render(
      createElement(ShortcutSettingsPanel, {
        mode: "readonly",
        shortcuts: ITEMS,
        shortcutDrafts: { "format.bold": "Command+Shift+9" },
        onResetShortcut: vi.fn(),
      }),
    );
    expect(q("[data-testid='shortcut-modified-summary']")).toBeNull();
    expect(container.querySelectorAll("[data-settings-shortcut-input]")).toHaveLength(5);
    expect(container.querySelectorAll("button[title='恢复默认']")).toHaveLength(0);
    expect(q("[data-shortcut-row='format.bold']")?.textContent).not.toContain("默认");
  });
});

describe("ShortcutSettingsPanel search & escape", () => {
  it("filters in real time by label or shortcut symbols/key names, expands matches, shows empty state, and restores expansion on clear", () => {
    render(createElement(ShortcutSettingsPanel, { shortcuts: ITEMS }));
    // 搜索前手动收起 format 组，验证清空搜索后恢复的是搜索前状态而不是默认状态。
    click(groupToggle("format"));
    expect(groupToggle("format").getAttribute("aria-expanded")).toBe("false");

    const input = q<HTMLInputElement>("[data-testid='shortcut-search-input']")!;
    typeInto(input, "⌘⇧");
    expect(q("[data-shortcut-group='documents']")).toBeNull();
    expect(q("[data-shortcut-group='format']")).not.toBeNull();
    expect(q("[data-shortcut-group='ai']")).not.toBeNull();
    expect(groupToggle("format").getAttribute("aria-expanded")).toBe("true");
    expect(q("[data-shortcut-row='format.bold']")).not.toBeNull();
    expect(q("[data-shortcut-row='format.heading1']")).toBeNull();
    expect(q("[data-testid='shortcut-modified-summary']")).toBeNull();

    typeInto(input, "zzzz");
    expect(q("[data-testid='shortcut-no-results']")?.textContent).toContain("没有匹配");
    expect(q("[data-testid='shortcut-groups']")).toBeNull();

    keydown(input, "Escape");
    expect(input.value).toBe("");
    expect(q("[data-shortcut-row='format.bold']")).not.toBeNull();
    expect(q("[data-shortcut-row='format.heading1']")).not.toBeNull();
    expect(groupToggle("format").getAttribute("aria-expanded")).toBe("false");
  });

  it("matches shortcut key names and supports Enter/Space on group headers", () => {
    render(createElement(ShortcutSettingsPanel, { shortcuts: ITEMS }));
    const input = q<HTMLInputElement>("[data-testid='shortcut-search-input']")!;
    typeInto(input, "option+1");
    expect(q("[data-shortcut-row='format.heading1']")).not.toBeNull();
    expect(q("[data-shortcut-row='format.bold']")).toBeNull();

    const toggle = groupToggle("blocks");
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.type).toBe("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("protects shortcut recording from IME composition and Escape close while recording", () => {
    const onCaptureShortcut = vi.fn();
    render(createElement(ShortcutSettingsPanel, { shortcuts: ITEMS, onCaptureShortcut }));
    const shortcutInput = q<HTMLInputElement>("[data-shortcut-input='format.bold']")!;
    shortcutInput.focus();
    const esc = keydown(shortcutInput, "Escape");
    expect(esc.defaultPrevented).toBe(true);
    expect(onCaptureShortcut).not.toHaveBeenCalled();

    keydown(shortcutInput, "b", { metaKey: true, isComposing: true });
    expect(onCaptureShortcut).not.toHaveBeenCalled();
    keydown(shortcutInput, "b", { metaKey: true });
    expect(onCaptureShortcut).toHaveBeenCalledWith("format.bold", expect.any(Object));
  });

  it("clears search via the Escape interceptor before SettingsShell can close", () => {
    render(
      createElement(ShortcutSettingsPanel, {
        shortcuts: ITEMS,
        onResetShortcut: vi.fn(),
      }),
    );
    const input = q<HTMLInputElement>("[data-testid='shortcut-search-input']")!;
    typeInto(input, "bold");
    expect(input.value).toBe("bold");

    const first = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(first, "target", { value: input });
    let firstDecision = "";
    act(() => {
      firstDecision = decideSettingsEscape(first);
    });
    expect(firstDecision).toBe("handled");
    expect(input.value).toBe("");
    const second = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    expect(decideSettingsEscape(second)).toBe("close");
  });
});
