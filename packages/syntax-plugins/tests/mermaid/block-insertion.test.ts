// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { createDocumentState, type EditorMode } from "@md-editor/core";
import { createCodeMirrorEditorBridge } from "@md-editor/editor";
import { markdownRangeIndexField } from "@md-editor/editor/internals";
import { afterEach, describe, expect, it } from "vitest";
import { mermaidPlugin } from "../../src/mermaid/index.ts";

const table = { kind: "table", rows: 2, columns: 2 } as const;
const markdownFragment = { kind: "markdown", markdown: "## Inserted" } as const;
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose();
});

function open(markdown: string, mode: EditorMode) {
  const doc = createDocumentState({ markdown, mode });
  const parent = document.body.appendChild(document.createElement("div"));
  const bridge = createCodeMirrorEditorBridge({
    parent,
    document: doc,
    plugins: [mermaidPlugin],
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

function mermaidRecords(view: EditorView) {
  return view.state
    .field(markdownRangeIndexField)
    .records.filter((record) => (record.kind as string) === "mermaid-block");
}

function expectRejectedWithoutSideEffects(
  context: ReturnType<typeof open>,
  candidate: typeof table | typeof markdownFragment,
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

const fenceCases = [
  "```mermaid\nflowchart TD\n A-->B\n```\n\nAfter",
  "~~~mermaid\nflowchart TD\n A-->B\n~~~\n\nAfter",
  "```mermaid title=example\nflowchart TD\n A-->B\n```\n\nAfter",
  "> ```mermaid\n> flowchart TD\n> A-->B\n> ```\n\nAfter",
  "- item\n  ```mermaid\n  flowchart TD\n  A-->B\n  ```\n\nAfter",
] as const;

describe.each(["source", "wysiwyg"] as const)("real mermaid fence insertion in %s", (mode) => {
  it.each(fenceCases)("rejects table and markdown fragments inside %j", (markdown) => {
    const context = open(markdown, mode);
    const records = mermaidRecords(context.view);
    expect(records).toHaveLength(1);
    const record = records[0]!;
    const expectedGraphical =
      markdown.startsWith(">") || markdown.startsWith("- item") ? undefined : true;
    const graphicalClosed =
      record.graphicalCodeBlock === undefined ? undefined : record.graphicalCodeBlock.isClosed;
    expect(graphicalClosed).toBe(expectedGraphical);
    const positions = [
      record.fullRange.from + 1,
      markdown.indexOf("A-->B") + 2,
      record.fullRange.to - 1,
    ];
    for (const candidate of [table, markdownFragment] as const) {
      for (const at of positions) {
        expectRejectedWithoutSideEffects(context, candidate, at);
      }
    }
  });

  it.each([
    "```mermaid\nflowchart TD\n A-->B",
    "```mermaid\nflowchart TD\n A-->B\n",
    "> ```mermaid\n> flowchart TD\n> A-->B",
    "- item\n  ```mermaid\n  flowchart TD\n  A-->B",
  ] as const)("rejects insertions through an unclosed mermaid fence at EOF %j", (markdown) => {
    const context = open(markdown, mode);
    const record = mermaidRecords(context.view)[0]!;
    expect(record.fullRange.to).toBe(markdown.length);
    for (const candidate of [table, markdownFragment] as const) {
      for (const at of [markdown.indexOf("A-->B") + 2, markdown.length]) {
        expectRejectedWithoutSideEffects(context, candidate, at);
      }
    }
  });

  it("allows insertion in a following paragraph and reparses the fence", () => {
    const markdown = "```mermaid\nflowchart TD\n A-->B\n```\n\nAfter paragraph";
    const context = open(markdown, mode);
    const at = markdown.indexOf("After paragraph");
    context.ports.setSelection(at, at);
    expect(
      context.ports.insertBlock(markdownFragment, context.ports.getSelectionSnapshot()).status,
    ).toBe("applied");
    const expected = markdown.replace("After paragraph", "## Inserted\n\nAfter paragraph");
    expect(context.doc.getSnapshot().markdown).toBe(expected);
    const records = mermaidRecords(context.view);
    expect(records).toHaveLength(1);
    expect(records[0]!.graphicalCodeBlock?.isClosed).toBe(true);
    expect(context.ports.undo()).toBe(true);
    expect(context.doc.getSnapshot().markdown).toBe(markdown);
    expect(context.ports.redo()).toBe(true);
    expect(context.doc.getSnapshot().markdown).toBe(expected);
  });

  it("allows insertion before a fence and after a closed fence ending at EOF", () => {
    const beforeDoc = "```mermaid\nflowchart TD\n A-->B\n```\n\nAfter";
    const before = open(beforeDoc, mode);
    const beforeRecord = mermaidRecords(before.view)[0]!;
    before.ports.setSelection(beforeRecord.fullRange.from, beforeRecord.fullRange.from);
    expect(
      before.ports.insertBlock(markdownFragment, before.ports.getSelectionSnapshot()).status,
    ).toBe("applied");
    expect(before.doc.getSnapshot().markdown).toBe("## Inserted\n\n" + beforeDoc);
    expect(before.ports.undo()).toBe(true);
    expect(before.doc.getSnapshot().markdown).toBe(beforeDoc);

    const eofDoc = "```mermaid\nflowchart TD\n A-->B\n```";
    const eof = open(eofDoc, mode);
    eof.ports.setSelection(eofDoc.length, eofDoc.length);
    expect(eof.ports.insertBlock(markdownFragment, eof.ports.getSelectionSnapshot()).status).toBe(
      "applied",
    );
    expect(eof.doc.getSnapshot().markdown).toBe(eofDoc + "\n\n## Inserted");
    expect(eof.ports.undo()).toBe(true);
    expect(eof.doc.getSnapshot().markdown).toBe(eofDoc);
  });

  it("allows replacing the whole mermaid fence with markdown or a table", () => {
    const replacements = [
      [markdownFragment, "## Inserted"],
      [{ kind: "table", rows: 1, columns: 2, headers: ["A", "B"] }, "| A | B |\n| --- | --- |"],
    ] as const satisfies ReadonlyArray<
      readonly [
        (
          | typeof markdownFragment
          | {
              readonly kind: "table";
              readonly rows: number;
              readonly columns: number;
              readonly headers: readonly string[];
            }
        ),
        string,
      ]
    >;
    for (const [raw, suffix] of [
      ["```mermaid\nflowchart TD\n A-->B\n```", "\n\nAfter"],
      ["```mermaid\nflowchart TD\n A-->B", ""],
    ] as const) {
      for (const [candidate, expectedBlock] of replacements) {
        const markdown = `Before\n\n${raw}${suffix}`;
        const context = open(markdown, mode);
        const record = mermaidRecords(context.view)[0]!;
        context.ports.setSelection(record.fullRange.from, record.fullRange.to);
        expect(
          context.ports.insertBlock(candidate, context.ports.getSelectionSnapshot()).status,
        ).toBe("applied");
        const replaced = `Before\n\n${expectedBlock}${suffix}`;
        expect(context.doc.getSnapshot().markdown).toBe(replaced);
        expect(mermaidRecords(context.view)).toHaveLength(0);
        expect(context.ports.undo()).toBe(true);
        expect(context.doc.getSnapshot().markdown).toBe(markdown);
        expect(mermaidRecords(context.view)).toHaveLength(1);
        expect(context.ports.redo()).toBe(true);
        expect(context.doc.getSnapshot().markdown).toBe(replaced);
      }
    }
  });
});
