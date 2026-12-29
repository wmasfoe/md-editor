// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { protectButtonEditing } from "../../src/lib/protect-button-editing";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function send(target: Element, key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("button editing ownership", () => {
  it("prevents only editing defaults for the focused button and keeps propagation", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        createElement(
          "div",
          { onKeyDown: protectButtonEditing },
          createElement("button", { type: "button" }, "Action"),
          createElement("input", { "aria-label": "Search" }),
        ),
      ),
    );
    const button = container.querySelector("button")!;
    const input = container.querySelector("input")!;
    let bubbled = 0;
    document.addEventListener("keydown", count);
    function count() {
      bubbled++;
    }
    button.focus();
    for (const key of ["x", "😀", "Backspace", "Delete"]) {
      expect(send(button, key)).toBe(true);
      expect(send(button, key, { shiftKey: true, repeat: true })).toBe(true);
    }
    for (const key of [" ", "Enter", "Tab", "ArrowDown", "Escape"])
      expect(send(button, key)).toBe(false);
    for (const options of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      expect(send(button, "x", options)).toBe(false);
    }
    const altGraph = new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true });
    Object.defineProperty(altGraph, "getModifierState", {
      value: (key: string) => key === "AltGraph",
    });
    button.dispatchEvent(altGraph);
    expect(altGraph.defaultPrevented).toBe(false);
    input.focus();
    expect(send(input, "x")).toBe(false);
    expect(send(button, "Delete")).toBe(false);
    expect(bubbled).toBe(21);
    document.removeEventListener("keydown", count);
    act(() => root.unmount());
    container.remove();
  });
});
