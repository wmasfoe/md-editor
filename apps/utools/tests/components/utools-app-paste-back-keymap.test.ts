// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AppUi from "@md-editor/app-ui";
import { UtoolsApp } from "../../src/components/UtoolsApp";
import type { PluginEntry } from "../../src/utools/types";

// 保留真实窗口监听、共享键位匹配器与文档状态，仅用事件目标代替 CodeMirror。
vi.mock("@md-editor/app-ui", async (importOriginal) => ({
  ...(await importOriginal<typeof AppUi>()),
  AppEditor: () => createElement("div", { "data-testid": "editor", tabIndex: 0 }),
}));
vi.mock("@md-editor/app-ui/markdownlint", () => ({ useMarkdownLintEngine: () => null }));

const pasteText = vi.fn();
const hideWindow = vi.fn();
let onEnter: (entry: PluginEntry) => void;
let root: Root;
let container: HTMLDivElement;

function mountApp(platform: string) {
  // 同时隔离 UA 和 platform，避免 jsdom 的宿主系统影响共享平台识别。
  vi.stubGlobal("navigator", { platform, userAgent: platform });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("utools", { hideMainWindowPasteText: pasteText, hideMainWindow: hideWindow });
  vi.stubGlobal("inkpointNodeBridge", {
    closeDocument: vi.fn(),
    subscribeLifecycle(enter: typeof onEnter) {
      onEnter = enter;
      return vi.fn();
    },
  });

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(createElement(UtoolsApp)));
  loadSelection("# 标题\n\n全文");
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  pasteText.mockClear();
  hideWindow.mockClear();
});

function loadSelection(text: string) {
  act(() => onEnter({ code: "selection-edit", text }));
}

function dispatchKeydown(options: KeyboardEventInit) {
  const editor = container.querySelector<HTMLElement>('[data-testid="editor"]')!;
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    code: "Enter",
    bubbles: true,
    cancelable: true,
    ...options,
  });
  const phases: string[] = [];
  const capture = () => phases.push("window capture");
  const target = () => phases.push("editor");
  const bubble = () => phases.push("bubble");
  // 后注册同级捕获监听，区分 stopPropagation 和 stopImmediatePropagation。
  window.addEventListener("keydown", capture, true);
  editor.addEventListener("keydown", target);
  container.addEventListener("keydown", bubble);
  try {
    editor.dispatchEvent(event);
    return { defaultPrevented: event.defaultPrevented, phases };
  } finally {
    window.removeEventListener("keydown", capture, true);
    editor.removeEventListener("keydown", target);
    container.removeEventListener("keydown", bubble);
  }
}

describe.each([
  ["MacIntel", { metaKey: true }, { ctrlKey: true }],
  ["Win32", { ctrlKey: true }, { metaKey: true }],
  ["Linux x86_64", { ctrlKey: true }, { metaKey: true }],
] as const)("贴回原应用 · %s", (platform, mod, otherMod) => {
  beforeEach(() => mountApp(platform));

  it("Mod-Enter 只贴回一次全文，并阻止默认行为和后续传播", () => {
    const result = dispatchKeydown(mod);
    expect(pasteText).toHaveBeenCalledTimes(1);
    expect(pasteText).toHaveBeenCalledWith("# 标题\n\n全文");
    expect(result).toEqual({ defaultPrevented: true, phases: [] });
  });

  it.each([
    ["异平台主修饰键 + Enter", otherMod],
    ["Ctrl-Meta-Enter", { ctrlKey: true, metaKey: true }],
    ["Mod-Shift-Enter 图形编辑", { ...mod, shiftKey: true }],
    ["Mod-Alt-Enter", { ...mod, altKey: true }],
    ["Mod-Alt-Shift-Enter", { ...mod, altKey: true, shiftKey: true }],
    ["IME isComposing", { ...mod, isComposing: true }],
    ["IME keyCode 229", { ...mod, keyCode: 229 }],
    ["Mod-Shift-X 删除线", { ...mod, key: "X", code: "KeyX", shiftKey: true }],
    ["普通 Enter", {}],
  ] as const)("%s 不贴回、不隐藏窗口，事件传给编辑器", (_name, options) => {
    const result = dispatchKeydown(options);
    expect(pasteText).not.toHaveBeenCalled();
    expect(hideWindow).not.toHaveBeenCalled();
    expect(result).toEqual({
      defaultPrevented: false,
      phases: ["window capture", "editor", "bubble"],
    });
  });

  it("文档更新后只贴回最新全文，卸载后移除窗口监听", () => {
    loadSelection("第二版");
    dispatchKeydown(mod);
    expect(pasteText).toHaveBeenCalledTimes(1);
    expect(pasteText).toHaveBeenCalledWith("第二版");

    act(() => root.render(null));
    // 编辑器已脱离 DOM，直接向仍然存在的 window 派发才能检测监听泄漏。
    const event = new KeyboardEvent("keydown", { key: "Enter", ...mod, cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(pasteText).toHaveBeenCalledTimes(1);
  });
});
