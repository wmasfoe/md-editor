// @vitest-environment jsdom
/**
 * @file 设置界面 Esc 仲裁契约：搜索清词优先于关闭设置，且保护录键 / IME / 确认框。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decideSettingsEscape,
  registerSettingsEscapeInterceptor,
  resetSettingsEscapeInterceptorsForTests,
} from "../../src/components/settings/settings-escape";

function keyEvent(init: Partial<KeyboardEventInit> & { key: string }): KeyboardEvent {
  return new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
}

afterEach(() => {
  resetSettingsEscapeInterceptorsForTests();
  document.body.innerHTML = "";
});

describe("settings escape arbitration", () => {
  it("hands Escape to registered interceptors before closing", () => {
    const interceptor = vi.fn(() => true);
    registerSettingsEscapeInterceptor(interceptor);
    const event = keyEvent({ key: "Escape" });
    expect(decideSettingsEscape(event)).toBe("handled");
    expect(interceptor).toHaveBeenCalledWith(event);
  });

  it("closes when no interceptor handles Escape", () => {
    registerSettingsEscapeInterceptor(() => false);
    expect(decideSettingsEscape(keyEvent({ key: "Escape" }))).toBe("close");
  });

  it("ignores IME composition, modified keys, shortcut recording inputs and open dialogs", () => {
    const interceptor = vi.fn(() => true);
    registerSettingsEscapeInterceptor(interceptor);

    expect(decideSettingsEscape(keyEvent({ key: "Escape", isComposing: true }))).toBe("ignore");
    expect(decideSettingsEscape(keyEvent({ key: "Escape", metaKey: true }))).toBe("ignore");

    const input = document.createElement("input");
    input.setAttribute("data-settings-shortcut-input", "true");
    document.body.append(input);
    const inputEvent = keyEvent({ key: "Escape" });
    Object.defineProperty(inputEvent, "target", { value: input });
    expect(decideSettingsEscape(inputEvent)).toBe("ignore");
    input.remove();

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    expect(decideSettingsEscape(keyEvent({ key: "Escape" }))).toBe("ignore");
    expect(interceptor).not.toHaveBeenCalled();
  });
});
