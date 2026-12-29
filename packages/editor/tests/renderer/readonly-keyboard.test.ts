// @vitest-environment jsdom
import { redoDepth, undoDepth } from "@codemirror/commands";
import { Compartment, EditorState, StateEffect } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { createDocumentState, type EditorMode } from "@md-editor/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCodeMirrorEditorBridge } from "../../src/bridge.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { codeBlockShiftTab } from "../../src/wysiwyg/editing/code-block-commands.ts";
import {
  exitTableWithParagraph,
  insertTableBodyRow,
} from "../../src/wysiwyg/editing/table-editing.ts";
import { toggleBold } from "../../src/wysiwyg/editing/markdown-formatting.ts";
import { insertParagraphBelow } from "../../src/wysiwyg/editing/paragraph-insert-commands.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

function setup(mode: EditorMode, markdown: string) {
  const state = createDocumentState({ mode, markdown });
  const parent = document.body.appendChild(document.createElement("div"));
  const openLinkTarget = vi.fn();
  const receipt = vi.fn();
  const bridge = createCodeMirrorEditorBridge({
    document: state,
    parent,
    openLinkTarget,
    onSyncError: receipt,
    onQueuedExternalEditResult: receipt,
    onSuggestionAccepted: receipt,
  });
  cleanup.push(() => {
    bridge.destroy();
    parent.remove();
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  const { ports } = bridge;
  const lock = new Compartment();
  const fallback = vi.fn(() => true);
  view.dispatch({
    effects: StateEffect.appendConfig.of([
      lock.of([]),
      keymap.of([
        { key: "Mod-b", run: fallback },
        { key: "Mod-Enter", run: fallback },
      ]),
    ]),
  });
  // Keep a redo entry to catch attempts that clear history even when text is restored.
  view.dispatch({ changes: { from: 0, insert: "!" } });
  expect(ports.undo()).toBe(true);
  const changed = vi.fn();
  state.subscribeTransitions(changed);
  const reserve = vi.spyOn(state, "reserveExternalEdit");
  function freeze() {
    view.dispatch({ effects: lock.reconfigure(EditorState.readOnly.of(true)) });
    const snapshot = state.getSnapshot();
    const target = ports.getSelectionSnapshot();
    const queue = ports.getSuggestion();
    return () => {
      expect(view.state.doc.toString()).toBe(markdown);
      expect(state.getSnapshot()).toBe(snapshot);
      expect(ports.getSelectionSnapshot()).toEqual(target);
      expect(ports.getSuggestion()).toEqual(queue);
      expect(undoDepth(view.state)).toBe(0);
      expect(redoDepth(view.state)).toBe(1);
      expect(reserve).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      expect(receipt).not.toHaveBeenCalled();
      expect(fallback).not.toHaveBeenCalled();
    };
  }
  function unlock() {
    view.dispatch({ effects: lock.reconfigure(EditorView.editable.of(false)) });
  }
  function undoOnce() {
    expect(undoDepth(view.state)).toBe(1);
    expect(ports.undo()).toBe(true);
    expect(state.getSnapshot().markdown).toBe(markdown);
    expect(ports.undo()).toBe(false);
  }
  return { view, ports, freeze, unlock, undoOnce, openLinkTarget };
}

function press(target: Element, key: string, shiftKey = false) {
  // jsdom resolves CodeMirror's Mod as Ctrl. Exercise the whole keymap chain.
  const event = new KeyboardEvent("keydown", {
    key,
    shiftKey,
    ctrlKey: key !== "Tab",
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe.each(["source", "wysiwyg"] as const)("read-only keyboard in %s", (mode) => {
  it.each([
    ["paragraph", "sample", 3],
    ["list", "- item", 4],
    ["fence", "```js\nabc\n```", 7],
  ] as const)("lets Tab leave a %s without indenting", (kind, markdown, pos) => {
    const { view, ports, freeze, unlock, undoOnce } = setup(mode, markdown);
    ports.setSelection(pos, pos);
    const unchanged = freeze();
    const handled = press(view.contentDOM, "Tab");
    unchanged();
    expect(handled).toBe(false);
    unlock();
    expect(press(view.contentDOM, "Tab")).toBe(true);
    // Source-mode fences already consume Tab without editing the block.
    if (mode === "source" && kind === "fence") return unchanged();
    expect(view.state.doc.toString()).not.toBe(markdown);
    undoOnce();
  });

  it.each(["sample", "  sample"])("allows reverse focus traversal from %j", (markdown) => {
    const { view, ports, freeze } = setup(mode, markdown);
    ports.setSelection(3, 3);
    const unchanged = freeze();
    const handled = press(view.contentDOM, "Tab", true);
    unchanged();
    expect(handled).toBe(false);
  });

  it("rejects bold before dispatch and prevents lower bindings from editing", () => {
    const { view, ports, freeze, unlock, undoOnce } = setup(mode, "sample");
    ports.setSelection(0, 6);
    const unchanged = freeze();
    expect(press(view.contentDOM, "b")).toBe(true);
    unchanged();
    expect(toggleBold(view)).toBe(false);
    unchanged();
    unlock();
    expect(press(view.contentDOM, "b")).toBe(true);
    expect(view.state.doc.toString()).toBe("**sample**");
    undoOnce();
  });

  it("still opens links with Mod-Enter", () => {
    const { view, ports, freeze, openLinkTarget } = setup(mode, "[link](https://example.org)");
    ports.setSelection(2, 2);
    const unchanged = freeze();
    expect(press(view.contentDOM, "Enter")).toBe(true);
    expect(openLinkTarget).toHaveBeenCalledWith("https://example.org");
    unchanged();
  });
});

it("rejects a paragraph insert without falling through to another Mod-Enter binding", () => {
  const { view, ports, freeze, unlock, undoOnce } = setup("wysiwyg", "sample");
  ports.setSelection(2, 2);
  const unchanged = freeze();
  expect(press(view.contentDOM, "Enter")).toBe(true);
  unchanged();
  expect(insertParagraphBelow(view)).toBe(false);
  unchanged();
  unlock();
  expect(press(view.contentDOM, "Enter")).toBe(true);
  expect(view.state.doc.toString()).toBe("sample\n\n");
  undoOnce();
});

it("preserves read-only bracket navigation", () => {
  const { view, ports, freeze } = setup("wysiwyg", "foo()");
  ports.setSelection(4, 4);
  freeze();
  expect(press(view.contentDOM, "Tab")).toBe(true);
  expect(ports.getSelectionSnapshot().head).toBe(5);
  expect(undoDepth(view.state)).toBe(0);
});

it("navigates existing cells and lets Tab leave the last one without adding a row", () => {
  const markdown = "text\n\n| A | B |\n| --- | --- |\n| C | D |";
  const { view, ports, freeze, unlock, undoOnce } = setup("wysiwyg", markdown);
  ports.setSelection(6, 6);
  const [first, last] = view.dom.querySelectorAll<HTMLElement>(
    "tbody .cm-md-table-widget__cell-editor",
  );
  first!.focus();
  const unchanged = freeze();
  expect(press(first!, "Tab")).toBe(true);
  expect(document.activeElement).toBe(last);
  expect(press(last!, "Tab", true)).toBe(true);
  expect(document.activeElement).toBe(first);
  last!.focus();
  const handled = press(last!, "Tab");
  unchanged();
  expect(handled).toBe(false);
  unlock();
  expect(press(last!, "Tab")).toBe(true);
  expect(view.state.doc.lines).toBeGreaterThan(markdown.split("\n").length);
  undoOnce();
});

it("does not commit pending cell text on a read-only Tab or the resulting blur", () => {
  const { view, ports, freeze } = setup("wysiwyg", "text\n\n| A | B |\n| --- | --- |\n| C | D |");
  ports.setSelection(6, 6);
  const [first, last] = view.dom.querySelectorAll<HTMLElement>(
    "tbody .cm-md-table-widget__cell-editor",
  );
  first!.focus();
  first!.textContent = "pending";
  const unchanged = freeze();
  press(first!, "Tab");
  expect(document.activeElement).toBe(last);
  unchanged();
});

it("refuses direct row insertion after a table becomes read-only", () => {
  const { view, freeze } = setup("wysiwyg", "text\n\n| A |\n| --- |\n| B |");
  const id = view.state.field(markdownRangeIndexField).byKind("table")[0]!.id;
  const unchanged = freeze();
  expect(insertTableBodyRow(view, id, 0)).toBe(false);
  unchanged();
});

it.each([false, true])(
  "rejects multiline fence outdent with suggestion=%s until unlocked",
  (suggestion) => {
    const markdown = "```js\n  first\n  second\n```";
    const { view, ports, freeze, unlock, undoOnce } = setup("wysiwyg", markdown);
    ports.setSelection(markdown.indexOf("first"), markdown.indexOf("second") + 6);
    if (suggestion)
      ports.showSuggestion({ items: [{ id: "first", from: 8, to: 13, text: "updated" }] });
    expect(Boolean(ports.getSuggestion())).toBe(suggestion);
    const unchanged = freeze();
    const handled = press(view.contentDOM, "Tab", true);
    unchanged();
    expect(handled).toBe(false);
    expect(codeBlockShiftTab(view)).toBe(false);
    unchanged();
    unlock();
    expect(press(view.contentDOM, "Tab", true)).toBe(true);
    expect(view.state.doc.toString()).toBe("```js\nfirst\nsecond\n```");
    undoOnce();
  },
);

it.each([false, true])(
  "rejects last-cell Mod-Enter with suggestion=%s until unlocked",
  (suggestion) => {
    const markdown = "text\n\n| A |\n| --- |\n| B |";
    const { view, ports, freeze, unlock, undoOnce } = setup("wysiwyg", markdown);
    const id = view.state.field(markdownRangeIndexField).byKind("table")[0]!.id;
    ports.setSelection(6, 6);
    if (suggestion)
      ports.showSuggestion({ items: [{ id: "first", from: 0, to: 4, text: "updated" }] });
    const cell = view.dom.querySelector<HTMLElement>("tbody .cm-md-table-widget__cell-editor")!;
    cell.focus();
    expect(Boolean(ports.getSuggestion())).toBe(suggestion);
    const unchanged = freeze();
    expect(press(cell, "Enter")).toBe(true);
    unchanged();
    expect(document.activeElement).toBe(cell);
    expect(exitTableWithParagraph(view, id)).toBe(false);
    unchanged();
    unlock();
    expect(press(cell, "Enter")).toBe(true);
    expect(view.state.doc.toString()).toBe(markdown + "\n\n");
    undoOnce();
  },
);

it("keeps downwards cell navigation while locked without flushing pending text", () => {
  const { view, ports, freeze } = setup("wysiwyg", "text\n\n| A |\n| --- |\n| B |\n| C |");
  ports.setSelection(6, 6);
  const [first, last] = view.dom.querySelectorAll<HTMLElement>(
    "tbody .cm-md-table-widget__cell-editor",
  );
  first!.focus();
  first!.textContent = "pending";
  const unchanged = freeze();
  expect(press(first!, "Enter")).toBe(true);
  expect(document.activeElement).toBe(last);
  unchanged();
});

it("allows read-only footnote Mod-Enter navigation and consumes missing/conflict Mod-Enter without falling through", () => {
  const markdown = "First [^note] and [^missing]\n\n[^note]: Body";
  const { view, ports, freeze } = setup("wysiwyg", markdown);
  const refFrom = markdown.indexOf("[^note]");
  const defFrom = markdown.indexOf("[^note]:");
  ports.setSelection(refFrom, refFrom + "[^note]".length);
  const unchanged = freeze();

  expect(press(view.contentDOM, "Enter")).toBe(true);
  expect(ports.getSelectionSnapshot().from).toBe(defFrom);
  expect(press(view.contentDOM, "Enter")).toBe(true);
  expect(ports.getSelectionSnapshot().from).toBe(refFrom);

  const missingFrom = markdown.indexOf("[^missing]");
  ports.setSelection(missingFrom, missingFrom + "[^missing]".length);
  expect(press(view.contentDOM, "Enter")).toBe(true);
  expect(ports.getSelectionSnapshot().from).toBe(missingFrom);
  // Restore original selection snapshot before verifying freeze invariants.
  ports.setSelection(refFrom, refFrom + "[^note]".length);
  unchanged();
});
