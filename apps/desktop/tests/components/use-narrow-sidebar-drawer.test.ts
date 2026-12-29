// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSidebarMotionStore } from "../../src/app/stores/sidebar-motion-store";
import { useSidebarStore } from "../../src/app/stores/sidebar-store";
import { useNarrowSidebarDrawer } from "../../src/components/AppSidebar/use-narrow-sidebar-drawer";

function Fixture({ onClose }: { onClose: () => void }) {
  useNarrowSidebarDrawer(false, onClose);
  return null;
}

function pressEscape(target: Element, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
    ...options,
  });
  target.dispatchEvent(event);
  return event;
}

describe("desktop drawer Escape ownership", () => {
  let root: Root;
  let narrow: boolean;
  let button: HTMLButtonElement;
  let close: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    narrow = true;
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        get matches() {
          return narrow;
        },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    useSidebarStore.setState({ isSidebarVisible: false });
    const host = document.createElement("div");
    document.body.append(host);
    document.body.insertAdjacentHTML(
      "beforeend",
      "<section data-sidebar-editor-region><button>previous focus</button></section>",
    );
    button = document.querySelector("button")!;
    close = vi.fn(() => useSidebarStore.setState({ isSidebarVisible: false }));
    root = createRoot(host);
    await act(async () => root.render(createElement(Fixture, { onClose: close })));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    useSidebarMotionStore.setState({ active: false, request: null });
    useSidebarStore.setState({ isSidebarVisible: false });
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("stops a stale editor event during drawer slide-in before the target receives it", () => {
    // The store can change before the hook renders again. Chromium may route
    // the next native key to a control which just became inert.
    button.focus();
    button.parentElement!.setAttribute("inert", "");
    const editorListener = vi.fn();
    button.addEventListener("keydown", editorListener);
    useSidebarStore.setState({ isSidebarVisible: true });
    useSidebarMotionStore.getState().requestMotion({
      direction: "expand",
      reducedMotion: false,
      snapshot: { isDrawer: true, panelShown: false, panelWidth: 272, content: null, title: null },
    });

    expect(pressEscape(button).defaultPrevented).toBe(true);
    expect(editorListener).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("lets inner controls consume Escape before the normal bubble handler", () => {
    useSidebarStore.setState({ isSidebarVisible: true });
    button.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    expect(pressEscape(button).defaultPrevented).toBe(true);
    expect(close).not.toHaveBeenCalled();
    pressEscape(button);
    expect(close).toHaveBeenCalledOnce();
  });

  it("leaves Escape to composition, repeat, modal dialogs, and wide layouts", () => {
    useSidebarStore.setState({ isSidebarVisible: true });
    for (const options of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      expect(pressEscape(document.body, options).defaultPrevented).toBe(false);
    }
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    pressEscape(document.body);
    dialog.remove();
    narrow = false;
    pressEscape(document.body);
    expect(close).not.toHaveBeenCalled();
  });
});
