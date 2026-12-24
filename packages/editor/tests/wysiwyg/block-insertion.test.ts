// @vitest-environment jsdom
import { redo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { createDocumentState, type EditorMode } from "@md-editor/core";
import { afterEach, describe, expect, it } from "vitest";
import { createCodeMirrorEditorBridge } from "../../src/bridge.ts";
import type { InsertBlockInput } from "../../src/index.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";

const table = {
  kind: "table",
  columns: 2,
  rows: 2,
  headers: ["标题 | A", "備考"],
} satisfies InsertBlockInput;
const block = { kind: "markdown", markdown: "## Inserted\r\n\r\nBody" } satisfies InsertBlockInput;
const inserted = "## Inserted\n\nBody";
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose();
});

function open(markdown = "", mode: EditorMode = "wysiwyg") {
  const doc = createDocumentState({ markdown, mode });
  const parent = document.body.appendChild(document.createElement("div"));
  const bridge = createCodeMirrorEditorBridge({
    parent,
    document: doc,
    onSyncError() {},
    onQueuedExternalEditResult() {},
  });
  const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>(".cm-editor")!)!;
  cleanups.push(() => {
    bridge.destroy();
    parent.remove();
  });
  return { doc, view, ports: bridge.ports };
}

describe.each(["source", "wysiwyg"] as const)("insertBlock in %s", (mode) => {
  it.each([
    ["", 0, 0, inserted],
    ["tail", 0, 0, inserted + "\n\ntail"],
    ["head", 4, 4, "head\n\n" + inserted],
    ["left right", 4, 5, "left\n\n" + inserted + "\n\nright"],
    ["head\n\ntail", 6, 6, "head\n\n" + inserted + "\n\ntail"],
    ["first\r\nsecond", 6, 12, "first\n\n" + inserted],
  ] as const)("inserts at the captured range in %j", (raw, from, to, expected) => {
    const { ports, doc, view } = open(raw, mode);
    ports.setSelection(from, to);
    const target = ports.getSelectionSnapshot();
    ports.setSelection(0, 0);
    expect(ports.insertBlock(block, target).status).toBe("applied");
    expect(doc.getSnapshot().markdown).toBe(expected);
    expect(view.state.selection.main.head).toBe(expected.indexOf(inserted) + inserted.length);
    expect(ports.undo()).toBe(true);
    expect(doc.getSnapshot().markdown).toBe(raw.replaceAll("\r\n", "\n"));
    expect(redo(view)).toBe(true);
    expect(doc.getSnapshot().markdown).toBe(expected);
  });

  it("keeps a table inside a list item and a quote, including the original suffix", () => {
    for (const [raw, expectedPrefix, suffix] of [
      ["- left right", "- left\n\n  |", "\n\n   right"],
      ["> left right", "> left\n>\n> |", "\n>\n>  right"],
    ] as const) {
      const { ports, doc, view } = open(raw, mode);
      ports.setSelection(6, 6);
      expect(ports.insertBlock(table, ports.getSelectionSnapshot()).status).toBe("applied");
      expect(doc.getSnapshot().markdown.startsWith(expectedPrefix)).toBe(true);
      expect(doc.getSnapshot().markdown.endsWith(suffix)).toBe(true);
      expect(view.state.field(markdownRangeIndexField).byKind("table")).toHaveLength(1);
    }
  });

  it.each([
    ["```md\ninside\n```", 8],
    ["```md\ninside", 12],
    ["| Header |\n| --- |\n| body |", 23],
  ] as const)("rejects a location inside existing syntax %j", (raw, at) => {
    const { ports, doc } = open(raw, mode);
    ports.setSelection(at, at);
    expect(ports.insertBlock(table, ports.getSelectionSnapshot())).toEqual({
      status: "unsupported-position",
    });
    expect(doc.getSnapshot().markdown).toBe(raw);
    expect(ports.undo()).toBe(false);
  });
});

it("serializes GFM with localized headers and validates dimensions before writing", () => {
  const { ports, doc, view } = open();
  const target = ports.getSelectionSnapshot();
  for (const rows of [0, -1, 1.5, Infinity, NaN, 101]) {
    expect(ports.insertBlock({ ...table, rows }, target)).toEqual({ status: "invalid-block" });
  }
  for (const malformed of [
    { kind: "unknown" },
    { kind: "markdown" },
    { ...table, headers: "title" },
    null,
  ]) {
    expect(ports.insertBlock(malformed as InsertBlockInput, target)).toEqual({
      status: "invalid-block",
    });
  }
  expect(ports.insertBlock(table, target).status).toBe("applied");
  expect(doc.getSnapshot().markdown).toBe("| 标题 \\| A | 備考 |\n| --- | --- |\n|  |  |");
  expect(view.state.field(markdownRangeIndexField).byKind("table")).toHaveLength(1);
});

it("refuses foreign, stale, composing, and busy targets without committing", () => {
  const a = open("same");
  const b = open("same");
  const target = a.ports.getSelectionSnapshot();
  expect(b.ports.insertBlock(table, target).status).toBe("stale");
  const composing = (type: string) =>
    a.view.contentDOM.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
  composing("compositionstart");
  expect(a.ports.insertBlock(table, target).status).toBe("composing");
  composing("compositionend");
  const reserved = b.doc.reserveExternalEdit({
    expectedGeneration: 1,
    expectedContentRevision: 0,
    operationId: "hold",
  });
  if (reserved.status !== "reserved") throw new Error("Expected a reservation");
  expect(b.ports.insertBlock(table, b.ports.getSelectionSnapshot()).status).toBe("rejected");
  expect(b.doc.getSnapshot().markdown).toBe("same");
  b.doc.releaseExternalEdit(reserved.reservation, "cancelled");
  const stale = b.ports.getSelectionSnapshot();
  b.doc.replaceDocument({ markdown: "same" }, { kind: "command", commandId: "test" });
  expect(b.ports.insertBlock(table, stale).status).toBe("stale");
  expect(b.ports.undo()).toBe(false);
});
