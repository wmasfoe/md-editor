// @vitest-environment jsdom
import { redo, redoDepth, undoDepth } from "@codemirror/commands";
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createDocumentState, type EditorMode } from "@md-editor/core";
import { afterEach, describe, expect, it } from "vitest";
import { createCodeMirrorEditorBridge } from "../../src/bridge.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";

const table = "| 标题 \\| A | 備考 |\n| --- | --- |\n|     |     |";
const block = "## Inserted\r\n\r\nBody";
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

function expectRejectedWithoutSideEffects(
  context: ReturnType<typeof open>,
  candidate: string,
  from: number,
  to = from,
) {
  const beforeMarkdown = context.doc.getSnapshot().markdown;
  const beforeRevision = context.doc.getSnapshot().contentRevision;
  context.ports.setSelection(from, to);
  const target = context.ports.getSelectionSnapshot();
  // Move the live selection away from the captured target: a rejected plan
  // must leave both the document and the current cursor/history untouched.
  context.ports.setSelection(0, 0);
  expect(context.ports.insertBlock(candidate, target)).toEqual({
    status: "unsupported-position",
  });
  expect(context.doc.getSnapshot().markdown).toBe(beforeMarkdown);
  expect(context.doc.getSnapshot().contentRevision).toBe(beforeRevision);
  expect(context.view.state.selection.main.anchor).toBe(0);
  expect(context.view.state.selection.main.head).toBe(0);
  expect(context.ports.undo()).toBe(false);
  expect(context.ports.redo()).toBe(false);
}

describe.each(["source", "wysiwyg"] as const)("insertBlock in %s", (mode) => {
  it("rejects a captured range if the document becomes read-only before confirmation", () => {
    const { ports, doc, view } = open("sample", mode);
    // Keep a redo entry: a rejected edit must not clear existing history.
    view.dispatch({ changes: { from: 6, insert: "!" } });
    expect(ports.undo()).toBe(true);
    ports.setSelection(2, 4);
    const target = ports.getSelectionSnapshot();
    expect(target.text).toBe("mp");
    ports.setSelection(5, 1);
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) });
    const before = doc.getSnapshot();
    const selection = ports.getSelectionSnapshot();
    expect(redoDepth(view.state)).toBe(1);
    expect(ports.insertBlock(block, target)).toEqual({ status: "rejected" });
    expect(doc.getSnapshot()).toEqual(before);
    expect(view.state.doc.toString()).toBe("sample");
    expect(ports.getSelectionSnapshot()).toEqual(selection);
    expect(undoDepth(view.state)).toBe(0);
    expect(redoDepth(view.state)).toBe(1);
  });

  it("permits programmatic insertion when only DOM editing is disabled", () => {
    const { ports, doc, view } = open("sample", mode);
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.editable.of(false)) });
    expect(view.state.facet(EditorView.editable)).toBe(false);
    expect(view.state.readOnly).toBe(false);
    ports.setSelection(2, 4);
    expect(ports.insertBlock(block, ports.getSelectionSnapshot()).status).toBe("applied");
    expect(doc.getSnapshot().markdown).toBe("sa\n\n" + inserted + "\n\nle");
    expect(ports.undo()).toBe(true);
    expect(doc.getSnapshot().markdown).toBe("sample");
  });

  it.each([
    ["deferred-code", "```md\ninside\n```"],
    ["table", "| Header |\n| --- |\n| inside |"],
  ] as const)("refuses partial replacement inside %s", (kind, raw) => {
    const context = open(raw, mode);
    expect(context.view.state.field(markdownRangeIndexField).byKind(kind)).toHaveLength(1);
    const from = raw.indexOf("inside");
    expectRejectedWithoutSideEffects(context, block, from, from + 3);
  });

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

  it.each(["- item", "> quote", "1. item"] as const)(
    "inserts at the container line head in %j",
    (raw) => {
      const { ports, doc, view } = open(raw, mode);
      ports.setSelection(0, 0);
      const target = ports.getSelectionSnapshot();
      ports.setSelection(raw.length, raw.length);
      expect(ports.insertBlock("BLOCK", target).status).toBe("applied");
      expect(doc.getSnapshot().markdown).toBe("BLOCK\n\n" + raw);
      expect(view.state.selection.main.head).toBe(5);
      expect(ports.undo()).toBe(true);
      expect(doc.getSnapshot().markdown).toBe(raw);
      expect(redo(view)).toBe(true);
      expect(doc.getSnapshot().markdown).toBe("BLOCK\n\n" + raw);
    },
  );

  it("rejects insertion strictly inside an ordered-list marker", () => {
    const context = open("1. item", mode);
    expectRejectedWithoutSideEffects(context, "BLOCK", 1);
    expect(context.doc.getSnapshot().markdown).toBe("1. item");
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

  it("rejects table and markdown fragments inside plain fenced code without side effects", () => {
    const raw = "```md\ninside\n```\n\nAfter";
    const closingMark = raw.indexOf("```", 6);
    const interior = [
      1,
      raw.indexOf("inside"),
      raw.indexOf("inside") + 2,
      raw.indexOf("\n", 6),
      closingMark + 2,
    ];
    const context = open(raw, mode);
    for (const candidate of [block, table] as const) {
      for (const at of interior) {
        expectRejectedWithoutSideEffects(context, candidate, at);
      }
    }
    expect(context.doc.getSnapshot().markdown).toBe(raw);
    expect(context.ports.undo()).toBe(false);
    expect(context.ports.redo()).toBe(false);
  });

  it.each(["```md\ninside", "```md\ninside\n"] as const)(
    "rejects insertions through an unclosed fence at EOF %j",
    (raw) => {
      const context = open(raw, mode);
      for (const candidate of [block, table] as const) {
        for (const at of [raw.indexOf("inside") + 2, raw.length]) {
          expectRejectedWithoutSideEffects(context, candidate, at);
        }
      }
      expect(context.doc.getSnapshot().markdown).toBe(raw);
      expect(context.ports.undo()).toBe(false);
      expect(context.ports.redo()).toBe(false);
    },
  );

  it("allows closed fence boundaries including a fence ending at EOF", () => {
    const raw = "```md\ninside\n```\n\nAfter";
    const start = open(raw, mode);
    start.ports.setSelection(0, 0);
    expect(start.ports.insertBlock(block, start.ports.getSelectionSnapshot()).status).toBe(
      "applied",
    );
    expect(start.doc.getSnapshot().markdown).toBe(inserted + "\n\n" + raw);
    expect(start.ports.undo()).toBe(true);
    expect(start.doc.getSnapshot().markdown).toBe(raw);

    const atEof = "```md\ninside\n```";
    const end = open(atEof, mode);
    end.ports.setSelection(atEof.length, atEof.length);
    expect(end.ports.insertBlock(block, end.ports.getSelectionSnapshot()).status).toBe("applied");
    expect(end.doc.getSnapshot().markdown).toBe(atEof + "\n\n" + inserted);
    expect(end.ports.undo()).toBe(true);
    expect(end.doc.getSnapshot().markdown).toBe(atEof);
  });

  it("allows replacing a whole fenced block with markdown or a table", () => {
    const replacements = [
      [block, inserted],
      [table, table],
    ] as const;
    for (const [raw, suffix] of [
      ["```md\ninside\n```", "\n\nafter"],
      ["```md\ninside", ""],
    ] as const) {
      for (const [candidate, expectedBlock] of replacements) {
        const markdown = `before\n\n${raw}${suffix}`;
        const context = open(markdown, mode);
        const from = markdown.indexOf("```md");
        const to = from + raw.length;
        context.ports.setSelection(from, to);
        expect(
          context.ports.insertBlock(candidate, context.ports.getSelectionSnapshot()).status,
        ).toBe("applied");
        const replaced = `before\n\n${expectedBlock}${suffix}`;
        expect(context.doc.getSnapshot().markdown).toBe(replaced);
        expect(context.ports.undo()).toBe(true);
        expect(context.doc.getSnapshot().markdown).toBe(markdown);
        expect(context.ports.redo()).toBe(true);
        expect(context.doc.getSnapshot().markdown).toBe(replaced);
      }
    }
  });
});

it("rejects non-string JavaScript payloads and blank fragments without a transaction", () => {
  const { ports, doc, view } = open("keep");
  ports.setSelection(1, 3);
  const target = ports.getSelectionSnapshot();
  for (const malformed of [
    { kind: "markdown", markdown: "old" },
    { kind: "table", rows: 2, columns: 3 },
    null,
    undefined,
    42,
    false,
    ["text"],
    "",
    " \t\r\n  ",
  ]) {
    expect(ports.insertBlock(malformed as string, target)).toEqual({ status: "invalid-block" });
  }
  expect(doc.getSnapshot().markdown).toBe("keep");
  expect(view.state.selection.main.from).toBe(1);
  expect(view.state.selection.main.to).toBe(3);
  expect(ports.undo()).toBe(false);
});

it.each(["source", "wysiwyg"] as const)("preserves indentation and hard breaks in %s", (mode) => {
  const { ports, doc, view } = open("", mode);
  const body = "    first  \n\tsecond  ";
  expect(
    ports.insertBlock("\r\n    first  \r\tsecond  \n\n", ports.getSelectionSnapshot()),
  ).toEqual({
    status: "applied",
    from: 0,
    to: 0,
    insertedLength: body.length,
  });
  expect(doc.getSnapshot().markdown).toBe(body);
  expect(view.state.selection.main.head).toBe(body.length);
  expect(ports.undo()).toBe(true);
  expect(doc.getSnapshot().markdown).toBe("");
  expect(ports.undo()).toBe(false);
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
