// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsDisclosure } from "../../src/components/settings/SettingsDisclosure";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("SettingsDisclosure", () => {
  it("uses grid row disclosure with inert + aria-hidden when collapsed", () => {
    act(() =>
      root.render(
        createElement(
          SettingsDisclosure,
          { open: false, testId: "demo", className: "demo-divider" },
          createElement("button", { type: "button" }, "inside"),
        ),
      ),
    );
    const outer = container.querySelector<HTMLElement>('[data-testid="demo"]')!;
    const inner = outer.querySelector<HTMLElement>(".ink-disclosure__inner")!;
    expect(outer.className).toContain("ink-disclosure");
    expect(outer.className).toContain("demo-divider");
    expect(outer.dataset.state).toBe("closed");
    expect(inner.hasAttribute("inert")).toBe(true);
    expect(inner.getAttribute("aria-hidden")).toBe("true");
  });

  it("removes inert immediately when expanded and keeps content mounted", () => {
    const render = (open: boolean) =>
      act(() =>
        root.render(
          createElement(
            SettingsDisclosure,
            { open, testId: "demo", id: "panel" },
            createElement("span", null, "content"),
          ),
        ),
      );
    render(false);
    const inner = container.querySelector<HTMLElement>(".ink-disclosure__inner")!;
    expect(inner.hasAttribute("inert")).toBe(true);

    render(true);
    const outer = container.querySelector<HTMLElement>("#panel")!;
    expect(outer.dataset.state).toBe("open");
    expect(container.querySelector(".ink-disclosure__inner")!.hasAttribute("inert")).toBe(false);
    expect(container.querySelector(".ink-disclosure__inner")!.hasAttribute("aria-hidden")).toBe(
      false,
    );
    expect(container.textContent).toContain("content");
  });
});
