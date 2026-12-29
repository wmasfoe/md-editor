// @vitest-environment jsdom
import { undoDepth } from "@codemirror/commands";
import { Compartment, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createDocumentState } from "@md-editor/core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createCodeMirrorEditorBridge } from "../../src/bridge.ts";
import { setEditorModeEffect } from "../../src/mode.ts";
import {
  capturePropertyEdit,
  commitPropertyEdit,
} from "../../src/wysiwyg/editing/property-editing.ts";

const MARKDOWN = "---\ntitle: 'draft'  # keep\ncount: 2\ntags: [nested]\n---\n\nBody\n";
const ORIGIN = { kind: "command", commandId: "test" } as const;
const cleanup: Array<() => void> = [];
beforeAll(() => {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  }
});
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function setup(markdown = MARKDOWN) {
  const model = createDocumentState({ mode: "wysiwyg", markdown });
  const parent = document.body.appendChild(document.createElement("div"));
  const bridge = createCodeMirrorEditorBridge({
    document: model,
    parent,
    onSyncError: vi.fn(),
    onQueuedExternalEditResult: vi.fn(),
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  const lock = new Compartment();
  view.dispatch({ effects: StateEffect.appendConfig.of(lock.of([])) });
  cleanup.push(() => {
    bridge.destroy();
    parent.remove();
  });
  const { ports } = bridge;
  const disclosure = () =>
    parent.querySelector<HTMLDetailsElement>(".cm-md-frontmatter-properties");
  const property = (name: string) =>
    disclosure()?.querySelector<HTMLButtonElement>(`[data-property-key='${name}'] button`);
  async function showProperties() {
    const details = disclosure()!;
    if (!details.open) {
      const toggled = new Promise<void>((resolve) => {
        details.addEventListener("toggle", () => resolve(), { once: true });
      });
      details.open = true;
      await toggled;
    }
    // The toggle handler starts a lazy import. Wait for it even on a cold test runner.
    await vi.dynamicImportSettled();
  }
  async function open(name = "title") {
    await showProperties();
    expect(property(name)).toBeTruthy();
    property(name)!.click();
    return disclosure()!.querySelector<HTMLInputElement>(`input[aria-label='${name}']`)!;
  }
  const setLocked = (locked: boolean) => {
    view.dispatch({ effects: lock.reconfigure(EditorState.readOnly.of(locked)) });
  };
  return { model, view, ports, disclosure, property, showProperties, open, setLocked };
}

function key(target: HTMLElement, name: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: name,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  target.dispatchEvent(event);
  return event;
}

describe("WYSIWYG frontmatter property editing", () => {
  it.each(["Enter", "Save"])(
    "routes document history from the property button after %s",
    async (method) => {
      const { model, view, disclosure, property, open } = setup();
      view.dispatch({ changes: { from: MARKDOWN.length, insert: "Earlier edit\n" } });
      const base = MARKDOWN + "Earlier edit\n";
      const end = MARKDOWN.indexOf("Body") + 4;
      view.dispatch({ selection: { anchor: end, head: end - 4 } });
      const before = view.state.selection;
      const input = await open();
      input.value = "longer title";
      if (method === "Enter") key(input, "Enter");
      else disclosure()!.querySelector<HTMLButtonElement>(".cm-md-property__edit button")!.click();
      const edited = base.replace("'draft'", "'longer title'");
      await vi.waitFor(() => expect(property("title")?.textContent).toBe("longer title"));
      expect(document.activeElement).toBe(property("title"));
      const after = view.state.selection;
      expect(model.getSnapshot().markdown).toBe(edited);

      // CodeMirror's platform in jsdom uses Control for Mod and Control+Y for redo.
      expect(key(property("title")!, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(model.getSnapshot().markdown).toBe(base);
      expect(view.state.selection.eq(before)).toBe(true);
      expect(undoDepth(view.state)).toBe(1);
      await vi.waitFor(() => expect(property("title")?.textContent).toBe("draft"));
      expect(document.activeElement).toBe(property("title"));
      expect(key(property("title")!, "y", { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(model.getSnapshot().markdown).toBe(edited);
      expect(view.state.selection.eq(after)).toBe(true);
      expect(undoDepth(view.state)).toBe(2);
    },
  );

  it("keeps draft undo native and refuses history during composition, lock or document replacement", async () => {
    const { model, view, disclosure, property, open, setLocked } = setup();
    const input = await open();
    input.value = "edited";
    key(input, "Enter");
    const edited = MARKDOWN.replace("'draft'", "'edited'");
    const unchanged = () => {
      expect(model.getSnapshot().markdown).toBe(edited);
      expect(undoDepth(view.state)).toBe(1);
    };

    await vi.waitFor(() => expect(property("title")?.textContent).toBe("edited"));
    const draft = await open();
    draft.value = "local draft";
    expect(key(draft, "z", { ctrlKey: true }).defaultPrevented).toBe(false);
    unchanged();
    key(draft, "Escape");
    const button = property("title")!;
    expect(key(button, "z", { ctrlKey: true, isComposing: true }).defaultPrevented).toBe(false);
    unchanged();

    setLocked(true);
    const summary = disclosure()!.querySelector<HTMLElement>("summary")!;
    await vi.waitFor(() => expect(document.activeElement).toBe(summary));
    expect(key(summary, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    unchanged();
    setLocked(false);
    model.replaceDocument({ markdown: MARKDOWN, replaceIntent: "different" }, ORIGIN);
    const liveDisclosure = disclosure()!;
    const liveSummary = liveDisclosure.querySelector<HTMLElement>("summary")!;
    liveSummary.focus();
    expect(key(liveSummary, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(model.getSnapshot().markdown).toBe(MARKDOWN);
    expect(undoDepth(view.state)).toBe(0);
  });

  it("walks the open panel with Tab and Shift+Tab, then exits at both ends", async () => {
    const { view, disclosure, property, showProperties } = setup();
    await showProperties();
    const summary = disclosure()!.querySelector<HTMLElement>("summary")!;
    const title = property("title")!;
    const count = property("count")!;
    summary.focus();
    key(summary, "Tab");
    expect(document.activeElement).toBe(title);
    key(title, "Tab");
    expect(document.activeElement).toBe(count);
    key(count, "Tab");
    const source = disclosure()!.querySelector<HTMLButtonElement>(
      ".cm-md-frontmatter-properties__source",
    )!;
    expect(document.activeElement).toBe(source);
    key(source, "Tab");
    expect(document.activeElement).toBe(view.contentDOM);
    source.focus();
    key(source, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(count);
    key(count, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(title);
    key(title, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(summary);
    key(summary, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("closes details with Escape from summary and source controls", async () => {
    const { view, disclosure, showProperties } = setup();
    await showProperties();
    const summary = disclosure()!.querySelector<HTMLElement>("summary")!;
    summary.focus();
    expect(key(summary, "Escape").defaultPrevented).toBe(true);
    expect(disclosure()?.open).toBe(false);
    expect(document.activeElement).toBe(summary);

    await showProperties();
    const source = disclosure()!.querySelector<HTMLButtonElement>(
      ".cm-md-frontmatter-properties__source",
    )!;
    source.focus();
    expect(key(source, "Escape").defaultPrevented).toBe(true);
    expect(disclosure()?.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    expect(view.dom.contains(summary)).toBe(true);
  });

  it("only handles Alt+Enter at an empty selection within frontmatter", () => {
    const { view, disclosure } = setup();
    const body = MARKDOWN.indexOf("Body") + 2;
    view.dispatch({ selection: { anchor: body } });
    expect(key(view.contentDOM, "Enter", { altKey: true }).defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(disclosure()!.querySelector("summary"));

    const frontmatter = MARKDOWN.indexOf("draft") + 2;
    view.dispatch({ selection: { anchor: frontmatter, head: frontmatter + 1 } });
    expect(key(view.contentDOM, "Enter", { altKey: true }).defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(disclosure()!.querySelector("summary"));
  });

  it("cancels an edit when Tab moves focus outside its row", async () => {
    const { model, disclosure, open, property } = setup();
    const input = await open();
    input.value = "uncommitted";
    key(input, "Tab");
    const save = disclosure()!.querySelector<HTMLButtonElement>(".cm-md-property__edit button")!;
    expect(document.activeElement).toBe(save);
    key(save, "Tab");
    const cancel = disclosure()!.querySelectorAll<HTMLButtonElement>(
      ".cm-md-property__edit button",
    )[1]!;
    expect(document.activeElement).toBe(cancel);
    key(cancel, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(save);
    key(save, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("uncommitted");
    key(input, "Tab");
    key(save, "Tab");
    key(cancel, "Tab");
    expect(document.activeElement).toBe(property("count"));
    expect(
      property("title")
        ?.closest(".cm-md-property")
        ?.querySelector<HTMLInputElement>("input")
        ?.closest(".cm-md-property__edit")
        ?.hasAttribute("hidden"),
    ).toBe(true);
    expect(model.getSnapshot().markdown).toBe(MARKDOWN);
  });

  it("commits through Save and cancels through Cancel", async () => {
    const { model, disclosure, open, property } = setup();
    let input = await open();
    input.value = "saved";
    disclosure()!.querySelector<HTMLButtonElement>(".cm-md-property__edit button")!.click();
    expect(model.getSnapshot().markdown).toBe(MARKDOWN.replace("'draft'", "'saved'"));
    await vi.waitFor(() => expect(property("title")?.textContent).toBe("saved"));

    input = await open();
    input.value = "discarded";
    disclosure()!.querySelectorAll<HTMLButtonElement>(".cm-md-property__edit button")[1]!.click();
    expect(model.getSnapshot().markdown).toBe(MARKDOWN.replace("'draft'", "'saved'"));
    expect(document.activeElement).toBe(property("title"));
  });

  it("renders static property rows when the editor becomes read-only", async () => {
    const { disclosure, showProperties, setLocked } = setup();
    await showProperties();
    setLocked(true);
    await vi.waitFor(() =>
      expect(
        disclosure()?.querySelector(".cm-md-frontmatter-properties__source")?.textContent,
      ).toBe("View YAML source"),
    );
    expect(disclosure()?.querySelector("input")).toBeNull();
    expect(disclosure()?.querySelector(".cm-md-property button")).toBeNull();
    expect(disclosure()?.querySelector(".cm-md-property")?.textContent).toContain("draft");
  });

  it("invalidates an active property draft when editor mode changes", async () => {
    const { model, view, disclosure, open } = setup();
    const input = await open();
    input.value = "stale draft";
    view.dispatch({ effects: setEditorModeEffect.of("source") });
    key(input, "Enter");
    expect(model.getSnapshot().markdown).toBe(MARKDOWN);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    await vi.waitFor(() => expect(disclosure()).toBeNull());
  });

  it("discloses only simple properties, commits exactly once, and keeps native undo and redo", async () => {
    const { model, view, ports, disclosure, property, open } = setup();
    const transitions = vi.fn();
    model.subscribeTransitions(transitions);
    expect(disclosure()?.open).toBe(false);
    expect(disclosure()?.querySelector("input")).toBeNull();

    const input = await open();
    expect(disclosure()?.querySelector("[data-property-key='tags']")).toBeNull();
    expect(document.activeElement).toBe(input);
    input.value = "L'encre # 紙";
    expect(key(input, "Enter").defaultPrevented).toBe(true);
    const edited = MARKDOWN.replace("'draft'", "'L''encre # 紙'");
    expect(model.getSnapshot().markdown).toBe(edited);
    expect(transitions).toHaveBeenCalledTimes(1);
    expect(undoDepth(view.state)).toBe(1);
    await vi.waitFor(() => expect(property("title")?.textContent).toBe("L'encre # 紙"));
    expect(document.activeElement).toBe(property("title"));
    expect(ports.undo()).toBe(true);
    expect(model.getSnapshot().markdown).toBe(MARKDOWN);
    expect(ports.undo()).toBe(false);
    expect(ports.redo()).toBe(true);
    expect(model.getSnapshot().markdown).toBe(edited);
  });

  it("ignores IME confirmation, reports invalid input and Escape cancels the draft", async () => {
    const { model, disclosure, property, open } = setup();
    const input = await open("count");
    input.value = "3";
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(key(input, "Enter").defaultPrevented).toBe(false);
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(key(input, "Enter", { isComposing: true }).defaultPrevented).toBe(false);
    expect(model.getSnapshot().markdown).toBe(MARKDOWN);

    input.value = "3 # inject";
    key(input, "Enter");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById(input.getAttribute("aria-describedby")!);
    expect(error?.textContent).toContain("same YAML type");
    expect(key(input, "Escape").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(property("count"));
    expect(disclosure()?.open).toBe(true);
    expect(model.getSnapshot().markdown).toBe(MARKDOWN);
    expect((await open("count")).value).toBe("2");
  });

  it("rejects a draft across body revisions even when the original property is unchanged", async () => {
    const { view, model, open } = setup();
    const input = await open();
    input.value = "stale";
    view.dispatch({ changes: { from: view.state.doc.length, insert: "After\n" } });
    key(input, "Enter");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(model.getSnapshot().markdown).toBe(MARKDOWN + "After\n");
    key(input, "Escape");
    const reopened = await open();
    reopened.value = "fresh";
    key(reopened, "Enter");
    expect(model.getSnapshot().markdown).toBe(MARKDOWN.replace("'draft'", "'fresh'") + "After\n");
  });

  it.each(["different", "same"] as const)(
    "fences discarded drafts when replacing the %s document with identical text",
    async (replaceIntent) => {
      const { model, view, disclosure, open } = setup();
      const input = await open();
      input.value = "discarded";
      const from = MARKDOWN.indexOf("'draft'");
      const target = capturePropertyEdit(view, { from, to: from + "'draft'".length })!;
      model.replaceDocument({ markdown: MARKDOWN, replaceIntent }, ORIGIN);
      key(input, "Enter");
      expect(commitPropertyEdit(view, target, () => ({ insert: "'discarded'" }))).toBe("stale");
      expect(disclosure()?.open).toBe(false);
      expect(model.getSnapshot().markdown).toBe(MARKDOWN);
      const reopened = await open();
      expect(reopened).not.toBe(input);
      expect(reopened.value).toBe("draft");
    },
  );

  it("refuses a locked commit and invalidates the target after unlock", async () => {
    const { model, view, disclosure, open, setLocked } = setup();
    const input = await open();
    input.value = "discarded";
    const from = MARKDOWN.indexOf("'draft'");
    const target = capturePropertyEdit(view, { from, to: from + "'draft'".length })!;
    setLocked(true);
    expect(commitPropertyEdit(view, target, () => ({ insert: "'discarded'" }))).toBe("unavailable");
    await vi.waitFor(() => expect(disclosure()?.querySelector("input")).toBeNull());
    key(input, "Enter");
    expect(model.getSnapshot().markdown).toBe(MARKDOWN);
    setLocked(false);
    expect(commitPropertyEdit(view, target, () => ({ insert: "'discarded'" }))).toBe("stale");
    const reopened = await open();
    reopened.value = "fresh";
    key(reopened, "Enter");
    expect(model.getSnapshot().markdown).toBe(MARKDOWN.replace("'draft'", "'fresh'"));
    expect(undoDepth(view.state)).toBe(1);
  });

  it("routes ambiguous properties to the original YAML source", async () => {
    const markdown = MARKDOWN.replace("count: 2", "title: duplicate");
    const { model, view, disclosure, showProperties } = setup(markdown);
    await showProperties();
    expect(disclosure()?.querySelector("button")).toBeTruthy();
    expect(disclosure()?.querySelector("input")).toBeNull();
    disclosure()?.querySelector("button")?.click();
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.selection.main.head).toBe(markdown.indexOf("title"));
    expect(model.getSnapshot().markdown).toBe(markdown);
  });
});
