// @vitest-environment jsdom
import { undoDepth } from "@codemirror/commands";
import { Compartment, EditorState, Prec, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createDocumentState } from "@md-editor/core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createCodeMirrorEditorBridge } from "../../src/bridge.ts";
import { preloadOptionalModules } from "../../src/module-loader.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { runTabArbiter } from "../../src/wysiwyg/input/tab-arbiter-command.ts";
import { suggestionField } from "../../src/wysiwyg/view/suggestion.ts";

beforeAll(() => {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [new DOMRect(40, 120, 80, 18)] as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(40, 120, 80, 18);
  }
});

const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const close of cleanup.splice(0)) close();
  vi.restoreAllMocks();
});

function installGeometryStubs(parent: HTMLElement, neighbors?: "short" | "full") {
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1280);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(720);
  const editorRect = new DOMRect(0, 0, neighbors ? 320 : 900, 700);
  const defaultRect = new DOMRect(40, neighbors === "full" ? 309 : 120, 48, 20);
  const blockRect = new DOMRect(40, 320, 600, 24);
  const secondaryRect = new DOMRect(40, 320, 160, 24);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("cm-md-footnote-layer") ? 140 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (neighbors === "full" && this.classList.contains("cm-scroller")) {
      // The anchor is near the top edge, with no room to flip over the full line below it.
      return new DOMRect(0, 305, 320, 395);
    }
    if (
      this === parent ||
      this.classList.contains("cm-editor") ||
      this.classList.contains("cm-scroller")
    ) {
      return editorRect;
    }
    const block = this.closest(".cm-md-default-atom--block");
    if (neighbors && block) {
      const label = block.firstElementChild?.textContent;
      const top = label === "before" ? 296 : label === "after" ? 344 : 320;
      // Full-width flex rows have the same box even when their text is short.
      if (this === block) return new DOMRect(40, top, 272, 24);
      return new DOMRect(40, top, label === "note" || neighbors === "full" ? 272 : 60, 24);
    }
    if (this.classList.contains("cm-md-default-atom--block")) return blockRect;
    if (this.classList.contains("cm-md-default-atom__secondary")) return secondaryRect;
    if (this.classList.contains("cm-md-default-atom")) return defaultRect;
    if (this.classList.contains("cm-line")) return new DOMRect(40, 120, 600, 24);
    return new DOMRect(0, 0, 120, 24);
  });
}

function setup(
  markdown: string,
  options: {
    readonly footnoteNavigationShortcut?: boolean;
    readonly readOnly?: boolean;
    readonly mode?: "wysiwyg" | "source";
    readonly neighbors?: "short" | "full";
    readonly parent?: HTMLElement;
    readonly mdxMode?: boolean;
  } = {},
) {
  const docState = createDocumentState({ mode: options.mode ?? "wysiwyg", markdown });
  const parent = options.parent ?? document.body.appendChild(document.createElement("div"));
  installGeometryStubs(parent, options.neighbors);
  const openLinkTarget = vi.fn();
  const bridge = createCodeMirrorEditorBridge({
    document: docState,
    parent,
    openLinkTarget,
    footnoteNavigationShortcut: options.footnoteNavigationShortcut,
    mdxMode: options.mdxMode,
    translateEditorMessage: (key, fallback) => `${key}:${fallback}`,
    onSyncError: vi.fn(),
    onQueuedExternalEditResult: vi.fn(),
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  const readOnlyLock = new Compartment();
  view.dispatch({
    effects: StateEffect.appendConfig.of(
      readOnlyLock.of(
        options.readOnly
          ? [
              Prec.highest(EditorState.readOnly.of(true)),
              Prec.highest(EditorView.editable.of(false)),
            ]
          : EditorState.readOnly.of(false),
      ),
    ),
  });

  cleanup.push(() => {
    bridge.destroy();
    parent.remove();
  });

  view.focus();
  return { docState, parent, bridge, view, openLinkTarget, readOnlyLock };
}

function pressKey(
  target: Element,
  key: string,
  init: { readonly ctrlKey?: boolean; readonly shiftKey?: boolean; readonly repeat?: boolean } = {},
): KeyboardEvent {
  const keyCodes: Record<string, number> = { Escape: 27, Tab: 9, Enter: 13 };
  const event = new KeyboardEvent("keydown", {
    key,
    keyCode: keyCodes[key] ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    shiftKey: init.shiftKey ?? false,
    repeat: init.repeat ?? false,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function waitForLayer(view: EditorView, state: "dialog" | "group" | "hidden") {
  return expect
    .poll(() => {
      const layer = view.dom.querySelector<HTMLElement>(".cm-md-footnote-layer")!;
      return layer.hidden || layer.style.visibility !== "visible"
        ? "hidden"
        : layer.getAttribute("role");
    })
    .toBe(state);
}

describe("footnote preview view & shortcut arbitration", () => {
  it("handles adjacent links on Mod-Enter without breaking prose paragraph insertion", async () => {
    const markdown = "Prose before [^Ref][link](#end)\n\n[^Ref]: **Literal** note\n\n# End";
    const { bridge, view, openLinkTarget } = setup(markdown);
    const { ports } = bridge;

    // 1. Exact selection on [^Ref] (forward, ending right at [link]) jumps to definition.
    const refFrom = markdown.indexOf("[^Ref]");
    const refTo = refFrom + "[^Ref]".length;
    ports.setSelection(refFrom, refTo);
    await waitForLayer(view, "dialog");
    const layer = view.dom.querySelector<HTMLElement>(".cm-md-footnote-layer")!;
    expect(layer.hidden).toBe(false);
    expect(layer.getAttribute("role")).toBe("dialog");
    expect(layer.querySelector(".cm-md-footnote-layer__body")!.textContent).toBe(
      "**Literal** note",
    );

    const jumpEvent = pressKey(view.contentDOM, "Enter", { ctrlKey: true });
    expect(jumpEvent.defaultPrevented).toBe(true);
    expect(openLinkTarget).not.toHaveBeenCalled();
    const defFrom = markdown.indexOf("[^Ref]:");
    expect(ports.getSelectionSnapshot()).toMatchObject({
      from: defFrom,
      to: defFrom + "[^Ref]: **Literal** note".length,
    });
    expect(
      view.dom
        .querySelector('.cm-md-default-atom--block[data-syntax-kind="footnote"]')
        ?.getAttribute("aria-selected"),
    ).toBe("true");
    expect(view.state.doc.toString()).toBe(markdown);

    // 2. Pressing Mod-Enter again at the definition returns to the exact reference.
    const returnEvent = pressKey(view.contentDOM, "Enter", { ctrlKey: true });
    expect(returnEvent.defaultPrevented).toBe(true);
    expect(ports.getSelectionSnapshot()).toMatchObject({ from: refFrom, to: refTo });
    expect(
      view.dom
        .querySelector(
          '.cm-md-default-atom[data-syntax-kind="footnote"]:not(.cm-md-default-atom--block)',
        )
        ?.getAttribute("aria-selected"),
    ).toBe("true");

    // 3. Caret inside [link](#end) opens the link instead of jumping to the footnote.
    const linkStart = markdown.indexOf("[link]");
    ports.setSelection(linkStart + 2, linkStart + 2);
    await waitForLayer(view, "hidden");
    expect(layer.hidden).toBe(true);
    pressKey(view.contentDOM, "Enter", { ctrlKey: true });
    expect(openLinkTarget).toHaveBeenCalledWith("#end");
    expect(view.state.doc.toString()).toBe(markdown);

    // 4. Caret in normal prose on the same line as [^Ref] still inserts a paragraph below.
    ports.setSelection(3, 3);
    pressKey(view.contentDOM, "Enter", { ctrlKey: true });
    expect(view.state.doc.toString()).toBe(
      "Prose before [^Ref][link](#end)\n\n\n\n[^Ref]: **Literal** note\n\n# End",
    );
  });

  it("yields Mod-Enter and Tab to an active AI suggestion", async () => {
    const markdown = "Revise [^note]\n\n[^note]: definition";
    const { bridge, view } = setup(markdown);
    const { ports } = bridge;
    const from = markdown.indexOf("[^note]");
    ports.setSelection(from, from + "[^note]".length);
    await waitForLayer(view, "dialog");

    ports.showSuggestion({
      activeIndex: 0,
      items: [{ id: "s1", from: 0, to: 6, text: "Revised", originalText: "Revise" }],
    });
    const button = view.dom.querySelector<HTMLButtonElement>(".cm-md-footnote-layer__button")!;
    expect(button.tabIndex).toBe(-1);

    // Tab accepts the suggestion rather than focusing the footnote button.
    expect(runTabArbiter(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("Revised [^note]\n\n[^note]: definition");
  });

  it("yields Mod-Enter to active AI suggestion even when footnote is selected", async () => {
    const markdown = "Revise [^note]\n\n[^note]: definition";
    const { bridge, view } = setup(markdown);
    const { ports } = bridge;
    const from = markdown.indexOf("[^note]");
    ports.setSelection(from, from + "[^note]".length);
    ports.showSuggestion({
      activeIndex: 0,
      items: [{ id: "s1", from: 0, to: 6, text: "Revised", originalText: "Revise" }],
    });
    pressKey(view.contentDOM, "Enter", { ctrlKey: true });
    // Footnote preview did not hijack Mod-Enter to jump to definition.
    expect(ports.getSelectionSnapshot().from).not.toBe(markdown.indexOf("[^note]:"));
  });

  it("restores focus and closes return bar on Escape, and handles Shift+Tab", async () => {
    const markdown = "First [^note]\n\n[^note]: definition";
    const { bridge, view } = setup(markdown);
    const { ports } = bridge;
    const from = markdown.indexOf("[^note]");
    ports.setSelection(from, from + "[^note]".length);
    await waitForLayer(view, "dialog");

    const layer = view.dom.querySelector<HTMLElement>(".cm-md-footnote-layer")!;
    const button = layer.querySelector<HTMLButtonElement>(".cm-md-footnote-layer__button")!;
    expect(button.tabIndex).toBe(0);
    expect(runTabArbiter(view)).toBe(true);
    expect(document.activeElement).toBe(button);

    // Shift+Tab from button returns focus to editor without moving selection.
    pressKey(button, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(view.contentDOM);

    // Jump to definition, Tab to button, then Escape dismisses return bar & restores focus.
    button.click();
    await waitForLayer(view, "group");
    expect(layer.getAttribute("role")).toBe("group");
    expect(runTabArbiter(view)).toBe(true);
    expect(document.activeElement).toBe(button);

    const esc = pressKey(button, "Escape");
    expect(esc.defaultPrevented).toBe(true);
    expect(layer.hidden).toBe(true);
    await Promise.resolve();
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it.each(["", "> ", "- "])(
    "supports read-only footnote navigation without edits (%j)",
    async (prefix) => {
      const markdown = `Note [^a]\n\n![img](pic.png)\n\n${prefix}[^a]: Read-only body`;
      const { bridge, view } = setup(markdown, { readOnly: true });
      const { ports } = bridge;
      const from = markdown.indexOf("[^a]");
      ports.setSelection(from, from + "[^a]".length);
      await waitForLayer(view, "dialog");

      const layer = view.dom.querySelector<HTMLElement>(".cm-md-footnote-layer")!;
      const button = layer.querySelector<HTMLButtonElement>(".cm-md-footnote-layer__button")!;
      expect(layer.hidden).toBe(false);
      expect(button.tabIndex).toBe(0);
      expect(button.querySelector("kbd")?.textContent).toContain("Tab");
      expect(button.querySelector("kbd")?.textContent).not.toContain("Esc → Tab");

      // In read-only mode, Tab deterministically focuses the footnote button instead of the image below.
      expect(runTabArbiter(view)).toBe(true);
      expect(document.activeElement).toBe(button);

      button.click();
      await waitForLayer(view, "group");
      const defFrom = markdown.indexOf("[^a]:");
      expect(ports.getSelectionSnapshot().from).toBe(defFrom);
      expect(layer.getAttribute("role")).toBe("group");
      expect(button.tabIndex).toBe(0);

      pressKey(view.contentDOM, "Enter", { ctrlKey: true });
      expect(ports.getSelectionSnapshot()).toMatchObject({ from, to: from + "[^a]".length });

      // Non-editable DOM selections inside contentDOM are cleared when focusing the action button
      // so CodeMirror's blur/measure pass cannot collapse state.selection back onto the atom boundary.
      button.click();
      await waitForLayer(view, "group");
      expect(view.state.facet(EditorView.editable)).toBe(false);
      const range = document.createRange();
      range.selectNodeContents(view.contentDOM);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      expect(view.contentDOM.contains(window.getSelection()!.anchorNode)).toBe(true);
      button.blur();
      const removeSpy = vi.spyOn(window.getSelection()!, "removeAllRanges");
      expect(runTabArbiter(view)).toBe(true);
      expect(removeSpy).toHaveBeenCalled();
      expect(document.activeElement).toBe(button);
      expect(view.contentDOM.contains(window.getSelection()?.anchorNode ?? null)).toBe(false);
      expect(ports.getSelectionSnapshot().from).toBe(defFrom);
      const definitionSelection = view.state.selection.main;
      pressKey(button, "Escape");
      await waitForLayer(view, "hidden");
      expect(document.activeElement).toBe(view.contentDOM);
      expect(view.state.selection.main.eq(definitionSelection)).toBe(true);

      expect(view.state.doc.toString()).toBe(markdown);
      expect(undoDepth(view.state)).toBe(0);
    },
  );

  it("disables Mod-Enter shortcut when footnoteNavigationShortcut is false (uTools mode)", async () => {
    const markdown = "Note [^a]\n\n[^a]: Body";
    const { bridge, view } = setup(markdown, { footnoteNavigationShortcut: false });
    const { ports } = bridge;
    const from = markdown.indexOf("[^a]");
    ports.setSelection(from, from + "[^a]".length);
    await waitForLayer(view, "dialog");

    const button = view.dom.querySelector<HTMLButtonElement>(".cm-md-footnote-layer__button")!;
    expect(button.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(button.tabIndex).toBe(0);

    // Mod-Enter does NOT trigger footnote navigation when disabled; normal paragraph insertion runs instead.
    pressKey(view.contentDOM, "Enter", { ctrlKey: true });
    expect(view.state.doc.toString()).toBe("Note [^a]\n\n\n\n[^a]: Body");
    ports.undo();
    expect(view.state.doc.toString()).toBe(markdown);

    // Re-select reference after moving selection; button Tab + click still navigates and returns cleanly.
    ports.setSelection(0, 0);
    ports.setSelection(from, from + "[^a]".length);
    await waitForLayer(view, "dialog");
    expect(runTabArbiter(view)).toBe(true);
    expect(document.activeElement).toBe(button);
    button.click();
    await waitForLayer(view, "group");
    expect(ports.getSelectionSnapshot().from).toBe(markdown.indexOf("[^a]:"));
  });

  it.each(["short", "full"] as const)(
    "keeps the narrow return action available with %s adjacent definitions",
    async (neighbors) => {
      const markdown = "Note [^note]\n\n[^before]: Before\n[^note]: Target\n[^after]: After";
      const { bridge, view } = setup(markdown, { neighbors, footnoteNavigationShortcut: false });
      const from = markdown.indexOf("[^note]");
      const to = from + "[^note]".length;
      bridge.ports.setSelection(from, to);
      await waitForLayer(view, "dialog");
      const layer = view.dom.querySelector<HTMLElement>(".cm-md-footnote-layer")!;
      const button = layer.querySelector("button")!;
      button.click();
      await waitForLayer(view, "group");
      expect(layer.dataset.side).toBe("below");
      expect(layer.style.top).toBe("351px");
      // Short ink leaves space on its right. Full ink needs the clamped fallback.
      expect(layer.style.left).toBe(neighbors === "short" ? "108px" : "40px");
      expect(runTabArbiter(view)).toBe(true);
      expect(document.activeElement).toBe(button);
      button.click();
      expect(bridge.ports.getSelectionSnapshot()).toMatchObject({ from, to });
    },
  );

  it("allows Tab on an exact backward footnote selection after emphasis", async () => {
    const markdown = "*italic*[^note]\n\n[^note]: Body";
    const { bridge, view } = setup(markdown);
    const from = markdown.indexOf("[^note]");
    const to = from + "[^note]".length;
    bridge.ports.setSelection(to, from);
    await waitForLayer(view, "dialog");
    expect(runTabArbiter(view)).toBe(true);
    expect(document.activeElement).toBe(view.dom.querySelector(".cm-md-footnote-layer button"));
    expect(view.state.selection.main).toMatchObject({ anchor: to, head: from });
    expect(view.state.doc.toString()).toBe(markdown);
  });

  it.each([
    ["missing", "", "Footnote definition not found."],
    [
      "conflict",
      "\n\n[^note]: One\n[^note]: Two",
      "More than one definition matches this footnote.",
    ],
  ])("announces and replays a %s resolution on separate frames", async (kind, suffix, message) => {
    const markdown = `First [^note]${suffix}`;
    const { bridge, view } = setup(markdown);
    const status = view.dom.querySelector('[role="status"]')!;
    const from = markdown.indexOf("[^note]");
    bridge.ports.setSelection(from, from + "[^note]".length);
    const translated = `editor.footnote.${kind}:${message}`;
    await expect.poll(() => status.textContent).toBe(translated);

    expect(pressKey(view.contentDOM, "Enter", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(status.textContent).toBe("");
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(status.textContent).toBe(translated);
    expect(view.state.doc.toString()).toBe(markdown);
  });

  it("announces a stale return point and resolves the original definition after undo", async () => {
    const markdown = "First [^note]\n\n[^note]: Body";
    const { bridge, view } = setup(markdown);
    const status = view.dom.querySelector('[role="status"]')!;
    const from = markdown.indexOf("[^note]");
    const select = () => bridge.ports.setSelection(from, from + "[^note]".length);
    select();
    pressKey(view.contentDOM, "Enter", { ctrlKey: true });
    await waitForLayer(view, "group");
    view.dispatch({ changes: { from: 0, insert: "Changed " } });
    await waitForLayer(view, "hidden");
    await expect
      .poll(() => status.textContent)
      .toBe("editor.footnote.stale:The footnote changed. Select its reference again.");
    bridge.ports.undo();
    select();
    await waitForLayer(view, "dialog");
    expect(view.dom.querySelector(".cm-md-footnote-layer__body")?.textContent).toBe("Body");
  });

  it.each(["keyup", "blur", "selection change"])(
    "does not swallow repeated shortcuts after %s",
    (reset) => {
      const markdown = "First [^note]\n\n[^note]: Body";
      const { bridge, view } = setup(markdown);
      const from = markdown.indexOf("[^note]");
      bridge.ports.setSelection(from, from + "[^note]".length);
      pressKey(view.contentDOM, "Enter", { ctrlKey: true });
      const sawRepeat = vi.fn();
      view.contentDOM.addEventListener("keydown", sawRepeat);
      const repeat = () => pressKey(view.contentDOM, "Enter", { ctrlKey: true, repeat: true });
      expect(repeat().defaultPrevented).toBe(true);
      expect(sawRepeat).not.toHaveBeenCalled();

      if (reset === "keyup") {
        view.contentDOM.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
      } else if (reset === "blur") {
        window.dispatchEvent(new FocusEvent("blur"));
      } else {
        bridge.ports.setSelection(2, 2);
      }
      repeat();
      expect(sawRepeat).toHaveBeenCalledOnce();
    },
  );

  it("keeps long unbroken definition labels within the row and allows wrapping", () => {
    const label = "LongUnbrokenLabel".repeat(100);
    const { view } = setup(`[^${label}]: Body`);
    const primary = view.dom.querySelector<HTMLElement>(
      ".cm-md-default-atom--footnote.cm-md-default-atom--block .cm-md-default-atom__primary",
    )!;
    expect(primary.textContent).toBe(label);
    const style = getComputedStyle(primary);
    expect(style.flexShrink).toBe("0");
    expect(style.maxWidth).toBe("100%");
    expect(style.overflowWrap).toBe("anywhere");
    expect(getComputedStyle(primary.parentElement!).flexWrap).toBe("wrap");
    expect(parseFloat(getComputedStyle(primary.nextElementSibling!).flexBasis)).toBeGreaterThan(0);
  });

  it("clears DOM overlays and listeners on destroy", () => {
    const { bridge, view } = setup("Note [^a]\n\n[^a]: Body");
    expect(view.dom.querySelector(".cm-md-footnote-layer")).not.toBeNull();
    expect(view.dom.querySelector(".cm-md-footnote-status")).not.toBeNull();
    bridge.destroy();
    expect(view.dom.querySelector(".cm-md-footnote-layer")).toBeNull();
    expect(view.dom.querySelector(".cm-md-footnote-status")).toBeNull();
  });
});

function footnoteButton(view: EditorView) {
  return view.dom.querySelector<HTMLButtonElement>(".cm-md-footnote-layer__button")!;
}

function selectReference(
  markdown: string,
  marker: string,
  ports: ReturnType<typeof setup>["bridge"]["ports"],
) {
  const from = markdown.indexOf(marker);
  ports.setSelection(from, from + marker.length);
}

function hoverReference(view: EditorView, label: string) {
  const target = [...view.dom.querySelectorAll('[data-syntax-kind="footnote"]')].find(
    (node) => node.textContent === label,
  )!;
  target.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
}

describe("footnote interaction boundaries", () => {
  it("leaves the first Escape to the focused table cell and restores its original text", async () => {
    const markdown = "Note [^a]\n\n[^a]: Body\n\n| Header |\n| ------ |\n| Original |";
    const { view } = setup(markdown);
    const cell = view.dom.querySelector<HTMLElement>("tbody .cm-md-table-widget__cell-editor")!;
    cell.focus();
    await Promise.resolve();
    cell.textContent = "Unsaved";
    hoverReference(view, "a");
    await waitForLayer(view, "dialog");
    pressKey(cell, "Escape");
    expect(cell.textContent).toBe("Original");
    expect(view.state.doc.toString()).toBe(markdown);
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("leaves the first editor Escape to the AI suggestion and synchronizes Mod-Enter metadata", async () => {
    const markdown = "Note [^a]\n\n[^a]: Body";
    const { view, bridge } = setup(markdown);
    selectReference(markdown, "[^a]", bridge.ports);
    await waitForLayer(view, "dialog");
    const button = footnoteButton(view);
    bridge.ports.showSuggestion({
      activeIndex: 0,
      items: [{ id: "s1", from: 0, to: 4, text: "Change", originalText: "Note" }],
    });
    expect(button.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(button.querySelector("kbd")?.textContent).not.toContain("Enter");
    pressKey(view.contentDOM, "Escape");
    expect(view.state.field(suggestionField, false)).toBeNull();
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Control+Enter");
  });

  it("closes the focused preview with Escape while leaving an AI suggestion pending", async () => {
    const markdown = "Note [^a]\n\n[^a]: Body";
    const { view, bridge } = setup(markdown);
    selectReference(markdown, "[^a]", bridge.ports);
    await waitForLayer(view, "dialog");
    expect(runTabArbiter(view)).toBe(true);
    bridge.ports.showSuggestion({
      activeIndex: 0,
      items: [{ id: "s1", from: 0, to: 4, text: "Change", originalText: "Note" }],
    });
    const button = footnoteButton(view);
    expect(button.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(pressKey(button, "Enter", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(view.state.selection.main.from).toBe(markdown.indexOf("[^a]"));
    pressKey(button, "Escape");
    await waitForLayer(view, "hidden");
    expect(view.state.field(suggestionField, false)).not.toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it.each([true, false])(
    "keeps the focused preview bound to A when B is hovered (B resolves: %s)",
    async (resolveB) => {
      const markdown =
        "First [^a] second [^b]\n\n[^a]: Body A" + (resolveB ? "\n\n[^b]: Body B" : "");
      const { view, bridge } = setup(markdown);
      selectReference(markdown, "[^a]", bridge.ports);
      await waitForLayer(view, "dialog");
      const button = footnoteButton(view);
      expect(runTabArbiter(view)).toBe(true);
      const description = () => document.getElementById(button.getAttribute("aria-describedby")!);
      hoverReference(view, "b");
      expect(document.activeElement).toBe(button);
      expect(button.hidden).toBe(false);
      expect(description()?.textContent).toBe("Body A");
      button.click(); // DOM activation. Real Enter and Space are covered by the browser spec.
      expect(bridge.ports.getSelectionSnapshot().from).toBe(markdown.indexOf("[^a]:"));
    },
  );

  it("keeps the focused return target and restores hover after leaving its button", async () => {
    const markdown = "First [^a] second [^b]\n\n[^a]: Body A\n\n[^b]: Body B";
    const { view, bridge } = setup(markdown);
    selectReference(markdown, "[^a]", bridge.ports);
    pressKey(view.contentDOM, "Enter", { ctrlKey: true });
    await waitForLayer(view, "group");
    const button = footnoteButton(view);
    expect(runTabArbiter(view)).toBe(true);
    hoverReference(view, "b");
    expect(button.textContent).toContain("Back to reference");
    pressKey(button, "Tab", { shiftKey: true });
    await waitForLayer(view, "dialog");
    expect(view.dom.querySelector(".cm-md-footnote-layer__body")?.textContent).toBe("Body B");
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("restores the editor when the focused preview becomes unavailable", async () => {
    const markdown = "First [^a] second [^b]\n\n[^a]: Body A\n\n[^b]: Body B";
    const { view, bridge } = setup(markdown);
    selectReference(markdown, "[^a]", bridge.ports);
    await waitForLayer(view, "dialog");
    expect(runTabArbiter(view)).toBe(true);
    hoverReference(view, "b");
    view.dispatch({ changes: { from: 0, to: 5, insert: "Edited" } });
    await waitForLayer(view, "hidden");
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.doc.toString()).toContain("Edited");
  });

  it.each(["- Item", "> Quote"])(
    "exposes CodeMirror's Escape then Tab route in a uTools container (%s)",
    async (prefix) => {
      const markdown = prefix + " [^a]\n\n[^a]: Body";
      const { view, bridge } = setup(markdown, { footnoteNavigationShortcut: false });
      selectReference(markdown, "[^a]", bridge.ports);
      await waitForLayer(view, "dialog");
      const button = footnoteButton(view);
      expect(button.textContent).toContain("Esc → Tab");
      expect(runTabArbiter(view)).toBe(true);
      expect(view.state.doc.toString()).not.toBe(markdown);
      bridge.ports.undo();
      bridge.ports.setSelection(0, 0);
      selectReference(markdown, "[^a]", bridge.ports);
      await waitForLayer(view, "dialog");
      const prepare = vi.spyOn(view, "setTabFocusMode");
      pressKey(view.contentDOM, "Escape");
      expect(prepare).toHaveBeenCalledWith(2000);
      expect(pressKey(view.contentDOM, "Tab").defaultPrevented).toBe(false);
      expect(button.tabIndex).toBe(0);
      expect(view.state.doc.toString()).toBe(markdown);
      expect(bridge.ports.getSelectionSnapshot().from).toBe(markdown.indexOf("[^a]"));
      button.focus(); // jsdom leaves the browser's default Tab focus transition to the E2E test.
      expect(prepare).toHaveBeenLastCalledWith(false);
    },
  );

  it.each(["> ", "- "])(
    "preserves ordinary indentation at a nested definition (%j)",
    async (prefix) => {
      const markdown = `First [^a]\n\n${prefix}[^a]: Body`;
      const { view, bridge } = setup(markdown, { footnoteNavigationShortcut: false });
      selectReference(markdown, "[^a]", bridge.ports);
      await waitForLayer(view, "dialog");
      const button = footnoteButton(view);
      button.click();
      await waitForLayer(view, "group");
      expect(button.textContent).toContain("Esc → Tab");
      expect(runTabArbiter(view)).toBe(true);
      expect(document.activeElement).toBe(view.contentDOM);
      expect(view.state.doc.toString()).toBe(`First [^a]\n\n  ${prefix}[^a]: Body`);
    },
  );

  it("clears an armed return on selection change or a second Escape", async () => {
    const markdown = "First [^a]\n\n> [^a]: Body";
    const { view, bridge } = setup(markdown, { footnoteNavigationShortcut: false });
    const button = footnoteButton(view);
    const tabMode = vi.spyOn(view, "setTabFocusMode");
    for (const cancel of [
      () => bridge.ports.setSelection(0, 0),
      () => pressKey(view.contentDOM, "Escape"),
    ]) {
      selectReference(markdown, "[^a]", bridge.ports);
      await waitForLayer(view, "dialog");
      button.click();
      await waitForLayer(view, "group");
      tabMode.mockClear();
      bridge.ports.showSuggestion({
        items: [{ id: "return-owner", from: 0, to: 5, text: "Changed", originalText: "First" }],
      });
      expect(button.querySelector("kbd")?.textContent).not.toContain("Esc → Tab");
      pressKey(view.contentDOM, "Escape");
      expect(view.state.field(suggestionField)).toBeNull();
      expect(tabMode).not.toHaveBeenCalled();
      expect(pressKey(view.contentDOM, "Escape").defaultPrevented).toBe(true);
      expect(tabMode).toHaveBeenLastCalledWith(2000);
      cancel();
      expect(tabMode).toHaveBeenLastCalledWith(false);
      await waitForLayer(view, "hidden");
    }
    expect(view.state.doc.toString()).toBe(markdown);
  });

  it("describes an empty footnote while keeping its jump button available", async () => {
    const markdown = "First [^a]\n\n[^a]:";
    const { view, bridge } = setup(markdown);
    selectReference(markdown, "[^a]", bridge.ports);
    await waitForLayer(view, "dialog");
    const button = footnoteButton(view);
    const description = document.getElementById(button.getAttribute("aria-describedby")!);
    expect(description?.textContent).toBe("editor.footnote.empty:This footnote is empty.");
    expect(button.hidden).toBe(false);
  });

  it("never offers MDX children as a reference or definition in the editor UI", async () => {
    await preloadOptionalModules();
    const markdown =
      "Outside [^a]\n\n<Callout>\n\nInside [^a]\n\n[^a]: Hidden\n\n</Callout>\n\n[^a]: Visible";
    const { view, bridge } = setup(markdown, { mdxMode: true });
    expect(view.state.field(markdownRangeIndexField).byKind("mdx-jsx")).toHaveLength(1);
    selectReference(markdown, "[^a]", bridge.ports);
    await waitForLayer(view, "dialog");
    expect(view.dom.querySelector(".cm-md-footnote-layer__body")?.textContent).toBe("Visible");
    const from = markdown.indexOf("[^a]", markdown.indexOf("Inside"));
    bridge.ports.setSelection(from, from + 4);
    await waitForLayer(view, "hidden");
    expect(footnoteButton(view).tabIndex).not.toBe(0);
  });

  it("remeasures the return button after a font load at the same available width", async () => {
    const fonts = new EventTarget();
    const descriptor = Object.getOwnPropertyDescriptor(document, "fonts");
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    cleanup.push(() => {
      if (descriptor) Object.defineProperty(document, "fonts", descriptor);
      else Reflect.deleteProperty(document, "fonts");
    });
    const markdown = "First [^a]\n\n[^a]: Body";
    const { view, bridge } = setup(markdown);
    selectReference(markdown, "[^a]", bridge.ports);
    pressKey(view.contentDOM, "Enter", { ctrlKey: true });
    await waitForLayer(view, "group");
    const layer = footnoteButton(view).parentElement!;
    const previous = layer.style.maxWidth;
    Object.defineProperty(layer, "scrollWidth", { value: 185 });
    fonts.dispatchEvent(new Event("loadingdone"));
    await expect.poll(() => layer.style.maxWidth).not.toBe(previous);
    expect(layer.style.maxWidth).toBe("186px");
  });

  it("uses clipping and non-composed scroll from an outer ShadowRoot ancestor", async () => {
    // jsdom reports Safari and lacks the execCommand used by CodeMirror's shadow selection probe.
    const execCommand = Object.getOwnPropertyDescriptor(document, "execCommand");
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
    cleanup.push(() => {
      if (execCommand) Object.defineProperty(document, "execCommand", execCommand);
      else Reflect.deleteProperty(document, "execCommand");
    });
    const host = document.body.appendChild(document.createElement("div"));
    cleanup.push(() => host.remove());
    const root = host.attachShadow({ mode: "open" });
    const clip = root.appendChild(document.createElement("div"));
    clip.style.overflowY = "auto";
    Object.defineProperty(clip, "clientHeight", { get: () => height });
    let height = 500;
    clip.getBoundingClientRect = () => new DOMRect(0, 0, 900, height);
    const markdown = "First [^a]\n\n[^a]: Body";
    const { view, bridge } = setup(markdown, {
      parent: clip.appendChild(document.createElement("div")),
    });
    expect(view.root).toBe(root);
    selectReference(markdown, "[^a]", bridge.ports);
    await waitForLayer(view, "dialog");
    height = 90;
    clip.dispatchEvent(new Event("scroll", { composed: false }));
    await waitForLayer(view, "hidden");
  });

  it("keeps distinct description targets and destroys only the owning editor", async () => {
    const markdown = "First [^a]\n\n[^a]: Body";
    const first = setup(markdown);
    const second = setup(markdown);
    for (const { view, bridge } of [first, second]) {
      view.focus();
      selectReference(markdown, "[^a]", bridge.ports);
      await waitForLayer(view, "dialog");
    }
    const button = footnoteButton(second.view);
    const firstId = first.view.dom.querySelector(".cm-md-footnote-layer__body")?.id;
    expect(button.getAttribute("aria-describedby")).not.toBe(firstId);
    first.bridge.destroy();
    expect(document.getElementById(firstId!)).toBeNull();
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Body",
    );
    expect(runTabArbiter(second.view)).toBe(true);
    expect(document.activeElement).toBe(button);
  });
});
