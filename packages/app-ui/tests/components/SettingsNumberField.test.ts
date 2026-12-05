// @vitest-environment jsdom
/**
 * @file SettingsNumberField.test.ts
 * @description 设置页数值步进控件的行为契约。
 *
 * 覆盖字号验收里最容易回归的四类行为：
 * - 键入的临时草稿（空值 / 非法 / 越界）不得写回设置，保存只会看到合法数值；
 * - 失焦 / Enter / 点击字段外部时夹取范围、回落步进栅格（WKWebView 按钮不一定触发 blur）；
 * - 减/加按钮每次一步、到边界禁用；
 * - 键盘 ArrowUp / ArrowDown 与按钮同一语义；Esc 交给设置表面的关闭语义。
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clampStepperValue,
  parseNumericDraft,
  SettingsNumberField,
} from "../../src/components/settings/SettingsNumberField";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

function render(element: ReactElement) {
  act(() => root.render(element));
}

function queryInput(): HTMLInputElement {
  const input = container.querySelector("input");
  if (!input) throw new Error("number field input is missing");
  return input;
}

function queryButton(label: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!button) throw new Error(`stepper button ${label} is missing`);
  return button;
}

/** React 的受控输入需要走原生 value setter，才会触发 onChange 的受控更新。 */
function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("HTMLInputElement value setter is unavailable");
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function blur(input: HTMLInputElement) {
  act(() => {
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

function pressKey(input: HTMLInputElement, key: string) {
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

interface Harness {
  readonly onChange: ReturnType<typeof vi.fn>;
  rerender: (value: number) => void;
}

function renderField(value: number, overrides: { min?: number; max?: number } = {}): Harness {
  const onChange = vi.fn();
  const renderWith = (next: number) =>
    createElement(SettingsNumberField, {
      value: next,
      min: overrides.min ?? 13,
      max: overrides.max ?? 22,
      step: 1,
      unit: "px",
      label: "字号",
      decreaseLabel: "减小字号",
      increaseLabel: "增大字号",
      onChange,
    });
  render(renderWith(value));
  return {
    onChange,
    rerender: (next: number) => render(renderWith(next)),
  };
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("settings number field helpers", () => {
  it("treats empty and non-numeric drafts as no value", () => {
    expect(parseNumericDraft("")).toBeNull();
    expect(parseNumericDraft("   ")).toBeNull();
    expect(parseNumericDraft("abc")).toBeNull();
    expect(parseNumericDraft("12px")).toBeNull();
    expect(parseNumericDraft(" 18 ")).toBe(18);
    expect(parseNumericDraft("-1")).toBe(-1);
  });

  it("aligns values to the step grid and clamps into range", () => {
    expect(clampStepperValue(8, 13, 22)).toBe(13);
    expect(clampStepperValue(30, 13, 22)).toBe(22);
    expect(clampStepperValue(17.6, 13, 22)).toBe(18);
    expect(clampStepperValue(17.4, 13, 22)).toBe(17);
    expect(clampStepperValue(Number.NaN, 13, 22)).toBe(13);
    expect(clampStepperValue(14, 13, 22, 2)).toBe(15);
  });
});

describe("settings number field interaction", () => {
  it("exposes the value as an accessible spinbutton with px value text", () => {
    renderField(17);
    const input = queryInput();
    expect(input.getAttribute("role")).toBe("spinbutton");
    expect(input.getAttribute("aria-label")).toBe("字号");
    expect(input.getAttribute("aria-valuenow")).toBe("17");
    expect(input.getAttribute("aria-valuemin")).toBe("13");
    expect(input.getAttribute("aria-valuemax")).toBe("22");
    expect(input.getAttribute("aria-valuetext")).toBe("17 px");
    expect(container.textContent).toContain("px");
  });

  it("applies in-range typed values immediately but holds out-of-range drafts", () => {
    const { onChange } = renderField(17);
    const input = queryInput();

    typeInto(input, "20");
    expect(onChange).toHaveBeenLastCalledWith(20);

    onChange.mockClear();
    typeInto(input, "30");
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("30");

    // 提交时夹取到上界；临时草稿不会把 30 交给设置。
    blur(input);
    expect(onChange).toHaveBeenLastCalledWith(22);
    expect(input.value).toBe("22");
  });

  it("reverts empty and invalid drafts to the last committed value", () => {
    const { onChange } = renderField(17);
    const input = queryInput();

    typeInto(input, "");
    expect(onChange).not.toHaveBeenCalled();
    blur(input);
    expect(input.value).toBe("17");
    expect(onChange).not.toHaveBeenCalled();

    typeInto(input, "abc");
    expect(onChange).not.toHaveBeenCalled();
    pressKey(input, "Enter");
    expect(input.value).toBe("17");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("clamps below the lower bound on commit", () => {
    const { onChange } = renderField(17);
    const input = queryInput();
    typeInto(input, "9");
    expect(onChange).not.toHaveBeenCalled();
    pressKey(input, "Enter");
    expect(onChange).toHaveBeenLastCalledWith(13);
    expect(input.value).toBe("13");
  });

  it("steps by exactly one and disables buttons at the bounds", () => {
    const { onChange, rerender } = renderField(17);
    const input = queryInput();

    act(() => queryButton("增大字号").click());
    expect(onChange).toHaveBeenLastCalledWith(18);
    rerender(18);

    act(() => queryButton("减小字号").click());
    expect(onChange).toHaveBeenLastCalledWith(17);
    rerender(17);

    rerender(22);
    expect(queryButton("增大字号").disabled).toBe(true);
    act(() => queryButton("增大字号").click());
    expect(onChange).not.toHaveBeenCalledWith(23);

    rerender(13);
    expect(queryButton("减小字号").disabled).toBe(true);
    act(() => queryButton("减小字号").click());
    expect(onChange).not.toHaveBeenCalledWith(12);
    expect(input).toBeTruthy();
  });

  it("supports ArrowUp / ArrowDown and keeps drafts out of the committed value", () => {
    const { onChange, rerender } = renderField(17);
    const input = queryInput();

    pressKey(input, "ArrowUp");
    expect(onChange).toHaveBeenLastCalledWith(18);
    rerender(18);
    pressKey(input, "ArrowDown");
    expect(onChange).toHaveBeenLastCalledWith(17);
    rerender(17);

    // 草稿为空时按方向键仍然从"最近一次有效值"步进。
    onChange.mockClear();
    typeInto(input, "");
    expect(onChange).not.toHaveBeenCalled();
    pressKey(input, "ArrowUp");
    expect(onChange).toHaveBeenLastCalledWith(18);
  });

  it("commits the draft on an outside pointerdown (WKWebView buttons may not blur)", () => {
    const { onChange } = renderField(17);
    const input = queryInput();

    // 真实交互里用户先聚焦再键入；外部提交监听只在编辑态挂载。
    act(() => input.focus());
    typeInto(input, "30");
    expect(onChange).not.toHaveBeenCalled();

    // 桌面端保存按钮在字段外部：pointerdown 先于 click，提交必须此时发生。
    act(() => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    // 提交只要求把夹取后的合法值交给设置草稿；回填后的显示由 e2e 的受控父组件覆盖。
    expect(onChange).toHaveBeenLastCalledWith(22);
  });

  it("leaves Escape to the settings surface instead of handling it locally", () => {
    const { onChange } = renderField(17);
    const input = queryInput();
    typeInto(input, "20");
    onChange.mockClear();

    // Esc 由设置窗口/弹窗的窗口级监听关闭界面；字段本身不拦 Esc、也不回滚草稿。
    pressKey(input, "Escape");
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("20");
  });
});
