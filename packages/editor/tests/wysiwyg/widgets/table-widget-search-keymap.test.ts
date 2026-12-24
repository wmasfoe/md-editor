// @vitest-environment jsdom
/**
 * 表格 widget 的键盘归属回归：
 *
 * 宿主（`command-bindings.ts`）对 `.cm-content` 内的 `editor.find` / `editor.replace`
 * 按键让渡给编辑器（`owner: "editor"`）；表格 widget 的 `ignoreEvent` 又把单元格/菜单
 * DOM 排除在 CM6 keymap 之外。这里锁住 widget 的 DOM 腿会把未消费的按键交回编辑器
 * keymap 的 `search-panel` 作用域，因此默认、改绑与解绑都跟随 `setKeymaps` 的当前表，
 * 覆盖单元格、菜单、IME 组合期，并且销毁后不再触发（不新增全局监听）。
 */
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { WysiwygDiagnostics } from "../../../src/diagnostics.ts";
import { createEditorKeymapExtension } from "../../../src/renderer/controller/default-keymap-policy.ts";
import { TableGridWidget } from "../../../src/wysiwyg/widgets/table/index.ts";

// 与 @codemirror/view 的 browser.mac 判定同源（jsdom 的 navigator.platform 可能为空）。
const IS_MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform);

function modifier(extra: { shiftKey?: boolean; altKey?: boolean } = {}) {
  return {
    metaKey: IS_MAC,
    ctrlKey: !IS_MAC,
    shiftKey: extra.shiftKey ?? false,
    altKey: extra.altKey ?? false,
  };
}

function keydown(
  key: string,
  options: {
    shiftKey?: boolean;
    altKey?: boolean;
    isComposing?: boolean;
  } = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    code: `Key${key.toUpperCase()}`,
    bubbles: true,
    cancelable: true,
    ...modifier(options),
  });
  if (options.isComposing) {
    Object.defineProperty(event, "isComposing", { value: true });
  }
  return event;
}

function mountWidget(initial: { findKey: string; replaceKey: string }) {
  const openFind = vi.fn(() => true);
  const openReplace = vi.fn(() => true);
  const keymapCompartment = new Compartment();
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: "before\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nafter\n",
      extensions: [
        keymapCompartment.of(
          createEditorKeymapExtension({
            findKey: initial.findKey,
            replaceKey: initial.replaceKey,
            openFind,
            openReplace,
          }),
        ),
      ],
    }),
  });
  const widget = new TableGridWidget({
    recordId: "table-1",
    selected: false,
    headerCells: ["A", "B"],
    bodyRows: [["1", "2"]],
    alignments: ["none", "none"],
    diagnostics: new WysiwygDiagnostics(),
  });
  const dom = widget.toDOM(view);
  document.body.append(dom);
  const cellEditor = dom.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor")!;
  const menu = dom.querySelector<HTMLElement>(".cm-md-table-widget__menu")!;
  const remove = () => {
    widget.destroy(dom);
    view.destroy();
    dom.remove();
    parent.remove();
  };
  const reconfigure = (next: { findKey: string; replaceKey: string }) => {
    view.dispatch({
      effects: keymapCompartment.reconfigure(
        createEditorKeymapExtension({
          findKey: next.findKey,
          replaceKey: next.replaceKey,
          openFind,
          openReplace,
        }),
      ),
    });
  };
  return { view, dom, cellEditor, menu, openFind, openReplace, reconfigure, remove };
}

describe("表格 widget 搜索键位经编辑器 keymap 派发", () => {
  it("默认：单元格与菜单里的 ⌘F/⌘H 各执行一次，普通输入不被拦截", () => {
    const harness = mountWidget({ findKey: "Mod-f", replaceKey: "Mod-h" });
    try {
      const findEvent = keydown("f");
      harness.cellEditor.dispatchEvent(findEvent);
      expect(harness.openFind).toHaveBeenCalledTimes(1);
      expect(harness.openReplace).not.toHaveBeenCalled();
      expect(findEvent.defaultPrevented).toBe(true);

      const menuEvent = keydown("h");
      harness.menu.dispatchEvent(menuEvent);
      expect(harness.openReplace).toHaveBeenCalledTimes(1);
      expect(harness.openFind).toHaveBeenCalledTimes(1);
      expect(menuEvent.defaultPrevented).toBe(true);

      const typing = new KeyboardEvent("keydown", {
        key: "x",
        code: "KeyX",
        bubbles: true,
        cancelable: true,
      });
      harness.cellEditor.dispatchEvent(typing);
      expect(harness.openFind).toHaveBeenCalledTimes(1);
      expect(harness.openReplace).toHaveBeenCalledTimes(1);
      expect(typing.defaultPrevented).toBe(false);
    } finally {
      harness.remove();
    }
  });

  it("改绑：旧 chord 不再触发，新 chord 在单元格内生效一次", () => {
    const harness = mountWidget({ findKey: "Mod-F2", replaceKey: "Mod-F6" });
    try {
      const oldEvent = keydown("f");
      harness.cellEditor.dispatchEvent(oldEvent);
      expect(harness.openFind).not.toHaveBeenCalled();
      expect(oldEvent.defaultPrevented).toBe(false);

      const newFind = keydown("F2");
      harness.cellEditor.dispatchEvent(newFind);
      expect(harness.openFind).toHaveBeenCalledTimes(1);
      expect(newFind.defaultPrevented).toBe(true);

      const newReplace = keydown("F6");
      harness.cellEditor.dispatchEvent(newReplace);
      expect(harness.openReplace).toHaveBeenCalledTimes(1);
      expect(newReplace.defaultPrevented).toBe(true);

      harness.reconfigure({ findKey: "Mod-f", replaceKey: "Mod-h" });
      const rebound = keydown("f");
      harness.cellEditor.dispatchEvent(rebound);
      expect(harness.openFind).toHaveBeenCalledTimes(2);
    } finally {
      harness.remove();
    }
  });

  it("解绑：find/replace 为空时不触发、不吞键", () => {
    const harness = mountWidget({ findKey: "", replaceKey: "" });
    try {
      for (const [element, key] of [
        [harness.cellEditor, "f"],
        [harness.menu, "h"],
      ] as const) {
        const event = keydown(key);
        element.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
      expect(harness.openFind).not.toHaveBeenCalled();
      expect(harness.openReplace).not.toHaveBeenCalled();
    } finally {
      harness.remove();
    }
  });

  it("IME 组合期不派发搜索命令，组合结束后恢复", () => {
    const harness = mountWidget({ findKey: "Mod-f", replaceKey: "Mod-h" });
    try {
      const composing = keydown("f", { isComposing: true });
      harness.cellEditor.dispatchEvent(composing);
      expect(harness.openFind).not.toHaveBeenCalled();
      expect(composing.defaultPrevented).toBe(false);

      harness.cellEditor.dispatchEvent(keydown("f"));
      expect(harness.openFind).toHaveBeenCalledTimes(1);
    } finally {
      harness.remove();
    }
  });

  it("销毁后不再响应按键（无残留监听）", () => {
    const harness = mountWidget({ findKey: "Mod-f", replaceKey: "Mod-h" });
    try {
      harness.remove();
      harness.cellEditor.dispatchEvent(keydown("f"));
      harness.menu.dispatchEvent(keydown("h"));
      expect(harness.openFind).not.toHaveBeenCalled();
      expect(harness.openReplace).not.toHaveBeenCalled();
    } finally {
      // remove already called; guard second destroy by view.destroy no-op? EditorView.destroy is idempotent.
      harness.view.destroy();
    }
  });
});
