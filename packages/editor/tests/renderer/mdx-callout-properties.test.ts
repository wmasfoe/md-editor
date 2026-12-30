// @vitest-environment jsdom
import { undoDepth } from "@codemirror/commands";
import { Compartment, EditorState, StateEffect } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { createDocumentState } from "@md-editor/core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createCodeMirrorEditorBridge } from "../../src/bridge.ts";
import type { MdxComponentsLookup } from "../../src/index.ts";
import { preloadOptionalModules } from "../../src/module-loader.ts";
import {
  refreshWysiwygProjectionEffect,
  setWysiwygVisibleRangesEffect,
} from "../../src/wysiwyg/state/types.ts";

const SOURCE = `Before

<Callout data-x='fixed' title = 'First &amp; foremost' type="info">
Body **stays** put.
</Callout>

After`;
const cleanup: Array<() => void> = [];

beforeAll(async () => {
  await preloadOptionalModules();
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
});

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

const declaredComponents: MdxComponentsLookup = {
  getByComponentName: (name) =>
    name === "Callout"
      ? {
          component: {
            displayName: name,
            props: [
              { name: "title", type: "string" },
              { name: "type", type: "enum", values: ["info", "warning", "success", "danger"] },
            ],
          },
        }
      : undefined,
};

function setup(markdown = SOURCE, mdxComponents = declaredComponents) {
  const state = createDocumentState({ markdown, mode: "wysiwyg" });
  const parent = document.body.appendChild(document.createElement("div"));
  const onSyncError = vi.fn();
  const bridge = createCodeMirrorEditorBridge({
    parent,
    document: state,
    mdxMode: true,
    mdxComponents,
    onSyncError,
    onQueuedExternalEditResult() {},
  });
  cleanup.push(() => {
    bridge.destroy();
    parent.remove();
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  function open(name: "title" | "type") {
    const row = parent.querySelector<HTMLElement>(`[data-property-key="${name}"]`)!;
    const trigger = row.querySelector<HTMLButtonElement>(".cm-md-property__value")!;
    trigger.click();
    const input = row.querySelector<HTMLInputElement>("input")!;
    expect(input).toBe(document.activeElement);
    return { row, trigger, input };
  }
  return { parent, state, ports: bridge.ports, view, onSyncError, open };
}

function key(input: HTMLElement, pressed: string, options?: KeyboardEventInit): void {
  input.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: pressed,
      bubbles: true,
      cancelable: true,
      ...options,
    }),
  );
}

describe("Callout property controls", () => {
  it("renders literal properties as ordinary text for a host descriptor without props", () => {
    const legacyLookup: MdxComponentsLookup = {
      getByComponentName: (name) =>
        name === "Callout" ? { component: { displayName: "Legacy note" } } : undefined,
    };
    const { parent, state, view } = setup(SOURCE, legacyLookup);
    const widget = parent.querySelector(".cm-md-mdx-widget")!;
    expect(widget.querySelector("strong")?.textContent).toBe("Legacy note");
    expect([...widget.querySelectorAll("dt, dd")].map((node) => node.textContent)).toEqual([
      "data-x",
      "fixed",
      "title",
      "First & foremost",
      "type",
      "info",
    ]);
    expect(widget.querySelector("button, input, select")).toBeNull();
    view.dispatch({ selection: { anchor: SOURCE.indexOf("<Callout") } });
    expect(
      runScopeHandlers(
        view,
        new KeyboardEvent("keydown", { key: "Enter", altKey: true }),
        "editor",
      ),
    ).toBe(false);
    expect(state.getSnapshot().markdown).toBe(SOURCE);
  });

  it("supports explicit keyboard entry without adding document Tab stops", () => {
    const { parent, view, state } = setup();
    const from = SOURCE.indexOf("<Callout");
    const to = SOURCE.indexOf("</Callout>") + "</Callout>".length;
    view.dispatch({ selection: { anchor: from, head: to } });
    const shortcut = new KeyboardEvent("keydown", { key: "Enter", altKey: true });
    expect(runScopeHandlers(view, shortcut, "editor")).toBe(true);
    const title = parent.querySelector<HTMLButtonElement>(
      '[data-property-key="title"] .cm-md-property__value',
    )!;
    const type = parent.querySelector<HTMLButtonElement>(
      '[data-property-key="type"] .cm-md-property__value',
    )!;
    expect(title.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(title);
    key(title, "Tab");
    expect(document.activeElement).toBe(type);
    key(type, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(title);
    key(title, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(view.contentDOM);
    expect(runScopeHandlers(view, shortcut, "editor")).toBe(true);
    key(title, "Tab");
    key(type, "Tab");
    expect(document.activeElement).toBe(view.contentDOM);
    expect(runScopeHandlers(view, shortcut, "editor")).toBe(true);
    key(title, "Escape");
    expect(document.activeElement).toBe(view.contentDOM);
    expect(state.getSnapshot().markdown).toBe(SOURCE);
  });

  it("keeps the focused draft through projection and visible-range refreshes", () => {
    const { view, open, state } = setup();
    const { input, row } = open("title");
    input.value = "In progress";
    input.setSelectionRange(2, 6);
    const refreshes = [
      refreshWysiwygProjectionEffect.of(null),
      setWysiwygVisibleRangesEffect.of([{ from: 0, to: view.state.doc.length }]),
    ];
    for (const effect of refreshes) {
      view.dispatch({ effects: effect });
      expect(row.querySelector("input")).toBe(input);
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe("In progress");
      expect([input.selectionStart, input.selectionEnd]).toEqual([2, 6]);
    }
    key(input, "Enter");
    expect(state.getSnapshot().markdown).toBe(
      SOURCE.replace("First &amp; foremost", "In progress"),
    );
  });

  it.each(["Save", "Cancel"])("preserves the draft until the %s pointer click", (label) => {
    const { open, parent, state } = setup();
    const { row, input } = open("title");
    input.value = "Pointer draft";
    const button = [...row.querySelectorAll("button")].find(
      ({ textContent }) => textContent === label,
    )!;
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    if (button.dispatchEvent(mousedown)) input.blur();
    // WebKit does not normally focus click-activated buttons, so its blur can precede click.
    expect(document.activeElement).toBe(input);
    button.click();
    expect(document.activeElement).toBe(
      parent.querySelector('[data-property-key="title"] .cm-md-property__value'),
    );
    expect(state.getSnapshot().markdown).toBe(
      label === "Save" ? SOURCE.replace("First &amp; foremost", "Pointer draft") : SOURCE,
    );
  });

  it("discards the pointer draft on focus outside the property panel", () => {
    const { open, state, view } = setup();
    const { input, row } = open("title");
    input.value = "Outside click draft";
    view.focus();
    expect(row.querySelector<HTMLElement>(".cm-md-property__edit")?.hidden).toBe(true);
    expect(open("title").input.value).toBe("First & foremost");
    expect(state.getSnapshot().markdown).toBe(SOURCE);
  });

  it("keeps the JavaScript string intact while saving a quoted title on the actual Callout", () => {
    const expression = `{fn("<Callout title='old' />")}`;
    const source = `${expression}\n\n<Callout title='real' />`;
    const { open, parent, state } = setup(source);
    expect(parent.querySelectorAll(".cm-md-mdx-widget")).toHaveLength(1);
    const { input } = open("title");
    expect(input.value).toBe("real");
    input.value = 'a "quoted" title';
    key(input, "Enter");
    expect(state.getSnapshot().markdown).toBe(
      `${expression}\n\n<Callout title='a "quoted" title' />`,
    );
  });

  it.each(["A", "B"])(
    "routes undo from %s to its surviving Callout or back to the editor",
    (focused) => {
      const source = '<Callout title="A" />';
      const { parent, state, view } = setup(source);
      view.dispatch({ changes: { from: 0, insert: '<Callout title="B" />\n\n' } });
      const find = (title: string) =>
        [
          ...parent.querySelectorAll<HTMLButtonElement>(
            '[data-property-key="title"] .cm-md-property__value',
          ),
        ].find((element) => element.textContent === title)!;
      const trigger = find(focused);
      trigger.focus();
      const mac = /Mac/u.test(navigator.platform);
      key(trigger, "z", mac ? { metaKey: true } : { ctrlKey: true });
      expect(state.getSnapshot().markdown).toBe(source);
      expect(document.activeElement).toBe(focused === "A" ? find("A") : view.contentDOM);
    },
  );

  it("edits the exact title value with one undo step and reopens after undo", () => {
    const { parent, state, view, open, onSyncError } = setup();
    const { input } = open("title");
    expect(input.value).toBe("First & foremost");
    input.value = `Writer's "draft" & notes >`;
    key(input, "Enter");
    expect(state.getSnapshot().markdown).toBe(
      SOURCE.replace("First &amp; foremost", `Writer&apos;s "draft" &amp; notes &gt;`),
    );
    expect(onSyncError).not.toHaveBeenCalled();
    expect(undoDepth(view.state)).toBe(1);
    const saved = parent.querySelector<HTMLButtonElement>(
      '[data-property-key="title"] .cm-md-property__value',
    )!;
    expect(document.activeElement).toBe(saved);
    const mac = /Mac/u.test(navigator.platform);
    key(saved, "z", mac ? { metaKey: true } : { ctrlKey: true });
    expect(state.getSnapshot().markdown).toBe(SOURCE);
    const restored = parent.querySelector<HTMLButtonElement>(
      '[data-property-key="title"] .cm-md-property__value',
    )!;
    expect(document.activeElement).toBe(restored);
    if (mac) key(restored, "z", { metaKey: true, shiftKey: true });
    else key(restored, "y", { ctrlKey: true });
    expect(state.getSnapshot().markdown).toContain("Writer&apos;s");
    key(document.activeElement as HTMLElement, "z", mac ? { metaKey: true } : { ctrlKey: true });
    expect(open("title").input.value).toBe("First & foremost");
  });

  it("ignores composition Enter, cancels with Escape, rejects invalid type and accepts a valid type", () => {
    const { open, state, view } = setup();
    const { input, trigger } = open("title");
    input.value = "日本語";
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    key(input, "Enter", { isComposing: true });
    key(input, "Enter");
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(state.getSnapshot().markdown).toBe(SOURCE);
    key(input, "Escape");
    expect(document.activeElement).toBe(trigger);
    expect(open("title").input.value).toBe("First & foremost");
    key(input, "Escape");

    const type = open("type");
    type.input.value = "bogus";
    key(type.input, "Enter");
    expect(type.input.getAttribute("aria-invalid")).toBe("true");
    expect(type.row.querySelector('[role="status"]')?.textContent).toContain("warning");
    expect(state.getSnapshot().markdown).toBe(SOURCE);
    expect(undoDepth(view.state)).toBe(0);
    type.input.value = "warning";
    key(type.input, "Enter");
    expect(state.getSnapshot().markdown).toBe(SOURCE.replace('type="info"', 'type="warning"'));
    expect(undoDepth(view.state)).toBe(1);
  });

  it("rejects a draft when a different document has identical text", () => {
    const { open, state, view } = setup();
    const { input } = open("title");
    input.value = "Old draft";
    const generation = state.getSnapshot().documentGeneration;
    state.replaceDocument({ markdown: SOURCE }, { kind: "command", commandId: "test.switch" });
    expect(state.getSnapshot().documentGeneration).toBeGreaterThan(generation);
    key(input, "Enter");
    expect(state.getSnapshot().markdown).toBe(SOURCE);
    expect(undoDepth(view.state)).toBe(0);
    expect(open("title").input.value).toBe("First & foremost");
  });

  it("requires a fresh draft after another edit changes the document version", () => {
    const { open, state, view } = setup();
    const { input } = open("title");
    input.value = "Stale draft";
    view.dispatch({ changes: { from: SOURCE.length, insert: "!" } });
    key(input, "Enter");
    expect(state.getSnapshot().markdown).toBe(SOURCE + "!");
    key(input, "Escape");
    const reopened = open("title").input;
    reopened.value = "Fresh draft";
    key(reopened, "Enter");
    expect(state.getSnapshot().markdown).toBe(
      SOURCE.replace("First &amp; foremost", "Fresh draft") + "!",
    );
  });

  it("rejects a draft across lock and unlock and hides the edit controls while read-only", () => {
    const { parent, open, state, view } = setup();
    const lock = new Compartment();
    view.dispatch({
      effects: StateEffect.appendConfig.of(lock.of(EditorState.readOnly.of(false))),
    });
    const { input } = open("title");
    input.value = "Cannot write";
    view.dispatch({ effects: lock.reconfigure(EditorState.readOnly.of(true)) });
    expect(parent.querySelector("[data-property-key]")).toBeNull();
    key(input, "Enter");
    view.dispatch({ effects: lock.reconfigure(EditorState.readOnly.of(false)) });
    key(input, "Enter");
    expect(state.getSnapshot().markdown).toBe(SOURCE);
    expect(undoDepth(view.state)).toBe(0);
    expect(open("title").input.value).toBe("First & foremost");
  });

  it("uses the core reservation so a competing edit lock cannot write the property", () => {
    const { open, state, view, onSyncError } = setup();
    const { input } = open("title");
    input.value = "Blocked";
    const snapshot = state.getSnapshot();
    const result = state.reserveExternalEdit({
      operationId: "other-edit",
      expectedGeneration: snapshot.documentGeneration,
      expectedContentRevision: snapshot.contentRevision,
    });
    if (result.status !== "reserved") throw new Error("Expected the competing reservation");
    try {
      key(input, "Enter");
      expect(state.getSnapshot().markdown).toBe(SOURCE);
      expect(undoDepth(view.state)).toBe(0);
      expect(onSyncError).not.toHaveBeenCalled();
    } finally {
      state.releaseExternalEdit(result.reservation, "cancelled");
    }
  });
});
