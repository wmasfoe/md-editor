import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  bindRuntimeKeyboardShortcuts,
  createRuntimeKeyboardShortcuts,
  type DesktopCommandDispatcher,
} from "../src/app/events/command-bindings";
import { bindWindowComposition } from "../src/app/events/window-composition";
import { runtime } from "../src/app/runtime/editor-runtime";
import { createDefaultSettings } from "../src/app/settings/persistence/storage";

function createKeyEvent(overrides: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    altKey: false,
    ctrlKey: false,
    metaKey: true,
    shiftKey: false,
    key: "s",
    code: "KeyS",
    isComposing: false,
    ...overrides,
  } as KeyboardEvent;
}

describe("createRuntimeKeyboardShortcuts", () => {
  it("never dispatches the graphical shortcut from window capture, including after rebinding", () => {
    const settings = createDefaultSettings();
    const id = "editor.editGraphicalCodeBlock";
    settings.shortcuts = [
      ...settings.shortcuts.filter((item) => item.id !== id),
      {
        id,
        commandId: id,
        label: id,
        defaultKey: "Mod-Shift-Enter",
        key: "Mod-Shift-Y",
      },
    ];
    const shortcuts = createRuntimeKeyboardShortcuts(vi.fn(), settings);
    expect(shortcuts.filter((item) => item.commandId === id)).toHaveLength(0);
    for (const search of ["editor.find", "editor.replace"]) {
      expect(shortcuts.filter((item) => item.commandId === search)).toHaveLength(1);
    }
  });

  it("默认能够匹配 format.strikethrough 快捷键 (Mod-Shift-S)", async () => {
    const dispatched: string[] = [];
    const defaultSettings = createDefaultSettings();
    const shortcuts = createRuntimeKeyboardShortcuts(async (id) => {
      dispatched.push(id);
    }, defaultSettings);

    const event = createKeyEvent({ shiftKey: true, key: "S", code: "KeyS" });
    const match = shortcuts.find((s) => s.matches(event));
    expect(match).toBeDefined();

    match!.run(event);
    expect(dispatched).toContain("format.strikethrough");
  });

  it("当用户在设置中自定义更改删除线快捷键后，能够按自定义键生效", async () => {
    const dispatched: string[] = [];
    const defaultSettings = createDefaultSettings();
    const customSettings = {
      ...defaultSettings,
      shortcuts: defaultSettings.shortcuts.map((s) =>
        s.id === "format.strikethrough" ? { ...s, key: "Mod-Shift-X" } : s,
      ),
    };

    const shortcuts = createRuntimeKeyboardShortcuts(async (id) => {
      dispatched.push(id);
    }, customSettings);

    // 旧快捷键 Mod-Shift-S 不再匹配删除线
    const oldEvent = createKeyEvent({ shiftKey: true, key: "S", code: "KeyS" });
    const oldMatch = shortcuts.find((s) => s.matches(oldEvent));
    if (oldMatch) {
      oldMatch.run(oldEvent);
    }
    expect(dispatched).not.toContain("format.strikethrough");

    // 新快捷键 Mod-Shift-X 正确匹配删除线并触发
    const newEvent = createKeyEvent({ shiftKey: true, key: "X", code: "KeyX" });
    const newMatch = shortcuts.find((s) => s.matches(newEvent));
    expect(newMatch).toBeDefined();

    newMatch!.run(newEvent);
    expect(dispatched).toContain("format.strikethrough");
  });

  it("打开文件夹绑定 Mod-Alt-O，Mod-Shift-O 仍是有序列表", () => {
    const dispatched: string[] = [];
    const shortcuts = createRuntimeKeyboardShortcuts(async (id) => {
      dispatched.push(id);
    }, createDefaultSettings());

    const openFolder = shortcuts.find((shortcut) =>
      shortcut.matches(createKeyEvent({ altKey: true, shiftKey: false, key: "o", code: "KeyO" })),
    );
    expect(openFolder).toBeDefined();
    openFolder!.run(createKeyEvent({ altKey: true, key: "o", code: "KeyO" }));
    expect(dispatched).toContain("file.openFolder");

    dispatched.length = 0;
    const orderedList = shortcuts.find((shortcut) =>
      shortcut.matches(createKeyEvent({ altKey: false, shiftKey: true, key: "O", code: "KeyO" })),
    );
    expect(orderedList).toBeDefined();
    orderedList!.run(createKeyEvent({ shiftKey: true, key: "O", code: "KeyO" }));
    expect(dispatched).toEqual(["format.orderedList"]);
  });

  it("allows rebinding workspace search and leaves text inputs and IME composition alone", () => {
    const originalWindow = globalThis.window;
    const { window } = new JSDOM(`
      <input id="rename">
      <textarea></textarea>
      <select><option>Choice</option></select>
      <div contenteditable id="dialog-editable"></div>
      <input type="search" data-workspace-search-input id="workspace-search">
      <div data-desktop-editor-root>
        <div class="cm-editor">
          <div class="cm-content" contenteditable>
            <div class="cm-line" id="body">Body</div>
            <input id="widget-input">
            <div contenteditable="plaintext-only" id="widget-editable"></div>
            <div class="cm-md-table-widget">
              <div contenteditable="plaintext-only" class="cm-md-table-widget__cell-editor" id="table-cell"></div>
            </div>
          </div>
          <div class="cm-search-liquid-panel">
            <input class="cm-search-input" id="editor-find">
            <input class="cm-search-input cm-replace-input" id="editor-replace">
            <input id="unrelated-panel-input">
          </div>
        </div>
      </div>
    `);
    (globalThis as unknown as { window: unknown }).window = window;
    const settings = createDefaultSettings();
    const dispatch = vi.fn();
    const composition = bindWindowComposition();
    const isEditorComposing = vi.fn(() => false);
    const bind = (run = dispatch) =>
      bindRuntimeKeyboardShortcuts(run, settings, {
        isInputComposing: composition.isComposing,
        isEditorComposing,
      });
    let unbind = bind();
    const target = (selector: string) => window.document.querySelector<HTMLElement>(selector)!;
    // jsdom does not derive isContentEditable from the attribute.
    for (const editable of window.document.querySelectorAll("[contenteditable]")) {
      Object.defineProperty(editable, "isContentEditable", { value: true });
    }
    const pressSearch = (element: Element, options?: KeyboardEventInit) => {
      const event = new window.KeyboardEvent("keydown", {
        key: "F",
        code: "KeyF",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
        ...options,
      });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const compose = (element: Element, type: "compositionstart" | "compositionend") =>
      element.dispatchEvent(new window.CompositionEvent(type, { bubbles: true }));
    try {
      isEditorComposing.mockReturnValue(true);
      for (const selector of ["#body", "#table-cell"]) {
        expect(pressSearch(target(selector))).toBe(false);
      }
      isEditorComposing.mockReturnValue(false);
      for (const selector of [
        "#rename",
        "textarea",
        "select",
        "option",
        "#dialog-editable",
        "#widget-input",
        "#widget-editable",
        "#unrelated-panel-input",
      ]) {
        expect(pressSearch(target(selector))).toBe(false);
      }
      expect(dispatch).not.toHaveBeenCalled();
      for (const selector of [
        "#body",
        "#table-cell",
        "#editor-find",
        "#editor-replace",
        "#workspace-search",
      ]) {
        const input = target(selector);
        dispatch.mockClear();
        expect(pressSearch(input, { isComposing: true })).toBe(false);
        expect(pressSearch(input, { keyCode: 229 })).toBe(false);
        compose(input, "compositionstart");
        expect(pressSearch(input)).toBe(false);
        expect(dispatch).not.toHaveBeenCalled();
        compose(input, "compositionend");
        expect(pressSearch(input)).toBe(true);
        expect(dispatch.mock.calls).toEqual([["workspace.search"]]);
      }

      dispatch.mockClear();
      const search = target("#workspace-search");
      search.focus();
      compose(search, "compositionstart");
      unbind();
      const dispatchAfterSnapshot = vi.fn();
      unbind = bind(dispatchAfterSnapshot);
      expect(window.document.activeElement).toBe(search);
      expect(pressSearch(search)).toBe(false);
      expect(dispatchAfterSnapshot).not.toHaveBeenCalled();
      compose(search, "compositionend");
      expect(pressSearch(search)).toBe(true);
      expect(dispatchAfterSnapshot.mock.calls).toEqual([["workspace.search"]]);
      expect(dispatch).not.toHaveBeenCalled();

      compose(search, "compositionstart");
      search.blur();
      expect(composition.isComposing(search)).toBe(false);
      search.focus();
      compose(search, "compositionstart");
      const remove = vi.spyOn(window, "removeEventListener");
      composition.dispose();
      expect(remove.mock.calls.map(([type]) => type)).toEqual([
        "compositionstart",
        "compositionend",
        "blur",
      ]);
      compose(search, "compositionstart");
      expect(composition.isComposing(search)).toBe(false);
      remove.mockRestore();

      settings.shortcuts = [
        ...settings.shortcuts,
        {
          id: "workspace.search",
          commandId: "workspace.search",
          label: "Search",
          defaultKey: "Mod-Shift-F",
          key: "Mod-Shift-J",
        },
      ];
      const custom = createRuntimeKeyboardShortcuts(dispatch, settings);
      expect(
        custom
          .find((shortcut) => shortcut.commandId === "workspace.search")
          ?.matches(createKeyEvent({ key: "J", code: "KeyJ", shiftKey: true })),
      ).toBe(true);
    } finally {
      unbind();
      composition.dispose();
      window.close();
      globalThis.window = originalWindow;
    }
  });

  it("bindRuntimeKeyboardShortcuts 不会在普通 input/textarea 输入框内拦截 format.* 快捷键", () => {
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;

    const mockListeners: Array<(event: KeyboardEvent) => void> = [];
    (globalThis as unknown as { window: unknown }).window = {
      addEventListener: (type: string, listener: (event: KeyboardEvent) => void) => {
        if (type === "keydown") mockListeners.push(listener);
      },
      removeEventListener: () => {},
    };
    (globalThis as unknown as { document: unknown }).document = {
      activeElement: null,
    };

    const dispatched: string[] = [];
    const defaultSettings = createDefaultSettings();
    const unbind = bindRuntimeKeyboardShortcuts(async (id: string) => {
      dispatched.push(id);
    }, defaultSettings);

    expect(mockListeners.length).toBe(1);
    const listener = mockListeners[0];

    // 1. 在普通 input 输入框中按 Mod-B
    let inputPrevented = false;
    const inputTarget = {
      tagName: "INPUT",
      closest: () => null,
      isContentEditable: false,
    };
    const inputEvent = createKeyEvent({
      metaKey: true,
      key: "b",
      code: "KeyB",
      target: inputTarget as unknown as EventTarget,
      preventDefault: () => {
        inputPrevented = true;
      },
    });

    listener(inputEvent);
    expect(inputPrevented).toBe(false);
    expect(dispatched).toHaveLength(0);

    // 2. 在 .cm-editor 内容区域中按 Mod-B
    let editorPrevented = false;
    const editorTarget = {
      tagName: "DIV",
      closest: (sel: string) => (sel === ".cm-editor" ? editorTarget : null),
      isContentEditable: true,
    };
    const editorEvent = createKeyEvent({
      metaKey: true,
      key: "b",
      code: "KeyB",
      target: editorTarget as unknown as EventTarget,
      preventDefault: () => {
        editorPrevented = true;
      },
    });

    listener(editorEvent);
    expect(editorPrevented).toBe(true);
    expect(dispatched).toContain("format.bold");

    // 3. 编辑器内部的搜索框（位于 .cm-editor，但不是正文）不能被格式化快捷键拦截
    let searchPrevented = false;
    const searchTarget = {
      tagName: "INPUT",
      className: "cm-search-input",
      isContentEditable: false,
      closest: (sel: string) => (sel === ".cm-editor" ? searchTarget : null),
    };
    const searchEvent = createKeyEvent({
      metaKey: true,
      key: "b",
      code: "KeyB",
      target: searchTarget as unknown as EventTarget,
      preventDefault: () => {
        searchPrevented = true;
      },
    });
    listener(searchEvent);
    expect(searchPrevented).toBe(false);

    // 4. textarea 与编辑器外的 contenteditable 同样不拦截
    let textareaPrevented = false;
    const textareaEvent = createKeyEvent({
      metaKey: true,
      key: "i",
      code: "KeyI",
      target: {
        tagName: "TEXTAREA",
        isContentEditable: false,
        closest: () => null,
      } as unknown as EventTarget,
      preventDefault: () => {
        textareaPrevented = true;
      },
    });
    listener(textareaEvent);
    expect(textareaPrevented).toBe(false);

    let foreignEditablePrevented = false;
    const foreignEditableEvent = createKeyEvent({
      metaKey: true,
      key: "e",
      code: "KeyE",
      target: {
        tagName: "DIV",
        isContentEditable: true,
        closest: () => null,
      } as unknown as EventTarget,
      preventDefault: () => {
        foreignEditablePrevented = true;
      },
    });
    listener(foreignEditableEvent);
    expect(foreignEditablePrevented).toBe(false);
    expect(dispatched).toEqual(["format.bold"]);

    unbind();
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  });

  it("leaves editor-owned keys to the editor and ignores composition", () => {
    const originalWindow = globalThis.window;
    let listener!: (event: KeyboardEvent) => void;
    (globalThis as unknown as { window: unknown }).window = {
      addEventListener: (type: string, handler: (event: KeyboardEvent) => void) => {
        if (type === "keydown") listener = handler;
      },
      removeEventListener: () => {},
    };
    const dispatched: string[] = [];
    const unbind = bindRuntimeKeyboardShortcuts(async (id) => {
      dispatched.push(id);
    }, createDefaultSettings());
    const target = { closest: (selector: string) => (selector === ".cm-content" ? {} : null) };
    const preventDefault = vi.fn();
    listener(
      createKeyEvent({
        key: "b",
        code: "KeyB",
        target: target as unknown as EventTarget,
        preventDefault,
      }),
    );
    listener(
      createKeyEvent({
        key: "/",
        code: "Slash",
        target: target as unknown as EventTarget,
        preventDefault,
      }),
    );
    listener(createKeyEvent({ key: "s", code: "KeyS", isComposing: true, preventDefault }));
    expect(dispatched).toEqual([]);
    expect(preventDefault).not.toHaveBeenCalled();
    unbind();
    globalThis.window = originalWindow;
  });

  it("dispatches rebound block shortcuts only from the focused desktop document", () => {
    const { window } = new JSDOM(`
      <div data-desktop-editor-root>
        <div class="cm-content" contenteditable="true" tabindex="0" id="body">
          <div contenteditable="plaintext-only" tabindex="-1" id="cell"></div>
          <input id="field">
        </div>
      </div>
      <button id="sidebar">Sidebar</button>
      <div class="cm-content" contenteditable="true" tabindex="0" id="other-editor"></div>
    `);
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", window.document);
    const settings = createDefaultSettings();
    const commandIds = ["block.moveUp", "block.moveDown", "block.duplicate", "block.delete"];
    const keys = ["7", "8", "9", "0"];
    settings.shortcuts = settings.shortcuts.map((shortcut) => {
      const index = commandIds.indexOf(shortcut.id);
      return index < 0 ? shortcut : { ...shortcut, key: `Mod-Shift-Alt-${keys[index]}` };
    });
    const dispatch = vi.fn<DesktopCommandDispatcher>().mockResolvedValue(undefined);
    const unbind = bindRuntimeKeyboardShortcuts(dispatch, settings);
    const press = (target: HTMLElement, key: string, extra?: KeyboardEventInit) =>
      target.dispatchEvent(
        new window.KeyboardEvent("keydown", {
          key,
          code: `Digit${key}`,
          metaKey: true,
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
          ...extra,
        }),
      );
    const element = (id: string) => window.document.getElementById(id)!;
    try {
      for (const id of ["sidebar", "field", "other-editor"]) {
        element(id).focus();
        for (const key of keys) expect(press(element(id), key)).toBe(true);
      }
      for (const key of keys) expect(press(element("body"), key)).toBe(true);
      expect(dispatch).not.toHaveBeenCalled();

      element("body").focus();
      expect(press(element("body"), "0", { isComposing: true })).toBe(true);
      expect(
        press(element("body"), "0", { ctrlKey: true, metaKey: false, modifierAltGraph: true }),
      ).toBe(true);
      for (const key of keys) expect(press(element("body"), key)).toBe(false);
      expect(dispatch.mock.calls.flat()).toEqual(commandIds);

      element("cell").focus();
      expect(press(element("cell"), "9")).toBe(false);
      expect(dispatch).toHaveBeenLastCalledWith("block.duplicate");
    } finally {
      unbind();
      vi.unstubAllGlobals();
      window.close();
    }
  });

  it("leaves editor-owned find/replace to the editor, allows the search panel, and skips settings capture", () => {
    const originalWindow = globalThis.window;
    const listeners: Array<(event: KeyboardEvent) => void> = [];
    (globalThis as unknown as { window: unknown }).window = {
      addEventListener: (type: string, listener: (event: KeyboardEvent) => void) => {
        if (type === "keydown") listeners.push(listener);
      },
      removeEventListener: () => {},
    };
    const dispatched: string[] = [];
    const unbind = bindRuntimeKeyboardShortcuts(async (id: string) => {
      dispatched.push(id);
    }, createDefaultSettings());
    expect(listeners).toHaveLength(1);
    const listener = listeners[0]!;

    const dispatchKey = (overrides: Partial<KeyboardEvent>) => {
      const preventDefault = vi.fn();
      listener(createKeyEvent({ ...overrides, preventDefault }));
      return preventDefault;
    };

    // 正文（含表格单元格/菜单等 .cm-content 后代）由编辑器 keymap 负责，宿主不抢。
    const bodyTarget = {
      tagName: "DIV",
      isContentEditable: true,
      closest: (selector: string) => (selector === ".cm-content" ? bodyTarget : null),
    };
    for (const key of ["f", "h"]) {
      const prevented = dispatchKey({
        key,
        code: `Key${key.toUpperCase()}`,
        target: bodyTarget as unknown as EventTarget,
      });
      expect(prevented).not.toHaveBeenCalled();
    }
    expect(dispatched).toEqual([]);

    // 搜索面板输入框是宿主要接管的例外：find/replace 各派发一次并阻止默认行为。
    const searchPanelTarget = {
      tagName: "INPUT",
      isContentEditable: false,
      closest: (selector: string) =>
        selector === ".cm-search-liquid-panel" ? searchPanelTarget : null,
    };
    const findPrevented = dispatchKey({
      key: "f",
      code: "KeyF",
      target: searchPanelTarget as unknown as EventTarget,
    });
    const replacePrevented = dispatchKey({
      key: "h",
      code: "KeyH",
      target: searchPanelTarget as unknown as EventTarget,
    });
    expect(dispatched).toEqual(["editor.find", "editor.replace"]);
    expect(findPrevented).toHaveBeenCalledTimes(1);
    expect(replacePrevented).toHaveBeenCalledTimes(1);

    // 面板外的普通输入框不接 find/replace。
    const plainInputTarget = {
      tagName: "INPUT",
      isContentEditable: false,
      closest: () => null,
    };
    const plainPrevented = dispatchKey({
      key: "f",
      code: "KeyF",
      target: plainInputTarget as unknown as EventTarget,
    });
    expect(plainPrevented).not.toHaveBeenCalled();

    // 设置页快捷键录制框：宿主必须放行，否则既阻止录制又触发编辑器查找。
    const settingsCaptureTarget = {
      tagName: "INPUT",
      isContentEditable: false,
      closest: (selector: string) =>
        selector === '[data-settings-shortcut-input="true"]' ? settingsCaptureTarget : null,
    };
    for (const key of ["f", "h"]) {
      const prevented = dispatchKey({
        key,
        code: `Key${key.toUpperCase()}`,
        target: settingsCaptureTarget as unknown as EventTarget,
      });
      expect(prevented).not.toHaveBeenCalled();
    }

    // IME 组合期不匹配任何运行时快捷键。
    const composingPrevented = dispatchKey({
      key: "f",
      code: "KeyF",
      isComposing: true,
      target: searchPanelTarget as unknown as EventTarget,
    });
    expect(composingPrevented).not.toHaveBeenCalled();

    expect(dispatched).toEqual(["editor.find", "editor.replace"]);
    unbind();
    globalThis.window = originalWindow;
  });

  it("bindRuntimeKeyboardShortcuts 只在快捷键注册变化后重建匹配表，并能识别运行中新增的插件快捷键", () => {
    const originalWindow = globalThis.window;
    const listeners: Array<(event: KeyboardEvent) => void> = [];
    (globalThis as unknown as { window: unknown }).window = {
      addEventListener: (type: string, listener: (event: KeyboardEvent) => void) => {
        if (type === "keydown") listeners.push(listener);
      },
      removeEventListener: () => {},
    };
    const listSpy = vi.spyOn(runtime.keymaps, "list");
    const dispatched: string[] = [];
    const unbind = bindRuntimeKeyboardShortcuts(async (id: string) => {
      dispatched.push(id);
    }, createDefaultSettings());
    const press = (key: string) =>
      listeners[0]!(
        createKeyEvent({
          metaKey: true,
          altKey: true,
          key,
          code: `Key${key.toUpperCase()}`,
          target: { tagName: "DIV", closest: () => null } as unknown as EventTarget,
          preventDefault: () => {},
        }),
      );
    try {
      press("q");
      press("q");
      press("q");
      // 三次按键共用同一张快照，注册表版本变化后才重读。
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(dispatched).toEqual([]);

      const registration = runtime.keymaps.register({
        id: "author.test.key",
        key: "Mod-Alt-q",
        commandId: "author.test.command",
      });
      press("q");
      expect(dispatched).toEqual(["author.test.command"]);
      expect(listSpy).toHaveBeenCalledTimes(2);

      registration.dispose();
      press("q");
      expect(dispatched).toEqual(["author.test.command"]);
    } finally {
      unbind();
      listSpy.mockRestore();
      (globalThis as unknown as { window: unknown }).window = originalWindow;
    }
  });
});
