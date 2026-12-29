// @vitest-environment jsdom
/**
 * @file file-tree-inline-input.test.ts
 * @description
 * A3 行内编辑框：Enter 只提交一次、失焦提交、Escape 取消不触发失焦保存，
 * IME 组字期间的 Enter/Escape 交给输入法，不提前提交/取消。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InlineInput } from "../../src/components/FileTreePanel/InlineInput";
import { isUnmodifiedEditingDefault } from "../../src/components/FileTreePanel/file-tree-keyboard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let onCommit: ReturnType<typeof vi.fn>;
let onCancel: ReturnType<typeof vi.fn>;

function render(defaultValue = "long-中文-file-name.md"): HTMLInputElement {
  act(() =>
    root.render(
      createElement(InlineInput, {
        defaultValue,
        paddingLeft: 46,
        onCommit,
        onCancel,
      }),
    ),
  );
  const input = container.querySelector<HTMLInputElement>('input[type="text"]');
  if (!input) throw new Error("missing inline input");
  return input;
}

function keyDown(input: HTMLInputElement, key: string, init?: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    input.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onCommit = vi.fn();
  onCancel = vi.fn();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("InlineInput", () => {
  it("focuses on mount and selects the stem while preserving the extension", () => {
    const input = render("long-中文-file-name.md");
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("long-中文-file-name.md");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("long-中文-file-name".length);
  });

  it("commits exactly once on Enter followed by blur", () => {
    const input = render();
    act(() => {
      input.value = "renamed.md";
    });
    keyDown(input, "Enter");
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("renamed.md", { kind: "keyboard", input });
    expect(onCancel).not.toHaveBeenCalled();

    act(() => {
      input.blur();
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("commits once on blur (click away)", () => {
    const input = render();
    act(() => {
      input.value = "blurred.md";
      input.blur();
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("blurred.md", { kind: "blur", input });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("cancels on Escape without triggering a blur commit, exactly once", () => {
    const input = render();
    act(() => {
      input.value = "should-not-save.md";
    });
    keyDown(input, "Escape");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();

    act(() => {
      input.blur();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("ignores Enter/Escape while IME composition is active, then commits after composition ends", () => {
    const input = render();
    act(() => {
      input.value = "中文输入.md";
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });
    keyDown(input, "Enter");
    keyDown(input, "Escape");
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    act(() => {
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    keyDown(input, "Enter");
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("中文输入.md", { kind: "keyboard", input });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("ignores an Enter that still carries the IME isComposing flag", () => {
    const input = render();
    keyDown(input, "Enter", { isComposing: true });
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("keeps candidate Enter and Escape defaults while stopping their propagation", () => {
    const input = render();
    const onDrawerKey = vi.fn();
    document.addEventListener("keydown", onDrawerKey);
    try {
      expect(keyDown(input, "Enter", { isComposing: true }).defaultPrevented).toBe(false);
      act(() => {
        input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      });
      expect(keyDown(input, "Escape").defaultPrevented).toBe(false);
      expect(onDrawerKey).not.toHaveBeenCalled();
      expect(onCommit).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", onDrawerKey);
    }
  });

  it("ignores a held key whose initial press happened before the input mounted", () => {
    const input = render();
    expect(keyDown(input, "Enter", { repeat: true }).defaultPrevented).toBe(true);
    expect(keyDown(input, "Escape", { repeat: true }).defaultPrevented).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    keyDown(input, "Enter");
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});

describe("editing defaults on focused tree controls", () => {
  it("leaves chords, IME processing and dead keys to their owners", () => {
    for (const key of ["x", "X", "文", "Backspace", "Delete"]) {
      expect(isUnmodifiedEditingDefault(new KeyboardEvent("keydown", { key }))).toBe(true);
    }
    for (const key of ["Dead", "Process", "Enter", "ArrowDown"]) {
      expect(isUnmodifiedEditingDefault(new KeyboardEvent("keydown", { key }))).toBe(false);
    }
    for (const init of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { modifierAltGraph: true },
      { isComposing: true },
    ]) {
      expect(isUnmodifiedEditingDefault(new KeyboardEvent("keydown", { key: "x", ...init }))).toBe(
        false,
      );
    }
    const legacyComposition = new KeyboardEvent("keydown", { key: "x" });
    Object.defineProperty(legacyComposition, "keyCode", { value: 229 });
    expect(isUnmodifiedEditingDefault(legacyComposition)).toBe(false);
  });
});
