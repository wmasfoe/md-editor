// @vitest-environment jsdom
import { history, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { createLineBreakProjectionExtensions } from "../../src/wysiwyg/projections/line-break-projection.ts";
import { hardBreakProtectionExtension } from "../../src/wysiwyg/editing/hard-break-protection.ts";
import { proseSplitStateField } from "../../src/wysiwyg/editing/prose-split.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  hardBreakSessionField,
  handleHardBreakInput,
  insertHardBreak,
} from "../../src/wysiwyg/editing/hard-break-commands.ts";
import { recentTypedMarkerField } from "../../src/wysiwyg/editing/hard-break-typed-marker.ts";

function createState(doc: string, at: number): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(at),
    extensions: [
      history(),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      indentUnit.of("  "),
      editorModeField,
      createModeExtensions("wysiwyg"),
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures([]),
      wysiwygProjectionField,
      createLineBreakProjectionExtensions(),
      hardBreakSessionField,
      recentTypedMarkerField,
      proseSplitStateField,
      hardBreakProtectionExtension,
      wysiwygChangeProtection,
    ],
  });
}

function createHarness(state: EditorState) {
  let current = state;
  const view = {
    get state() {
      return current;
    },
    composing: false,
    dispatch(spec: Parameters<EditorState["update"]>[0] | { state: EditorState }) {
      current =
        "state" in spec && spec.state
          ? (spec as { state: EditorState }).state
          : current.update(spec as Parameters<EditorState["update"]>[0]).state;
    },
    focus() {},
  } as unknown as EditorView;
  return { view, state: () => current };
}

function typeChar(harness: ReturnType<typeof createHarness>, text: string): void {
  const head = harness.state().selection.main.head;
  if (handleHardBreakInput(harness.view, head, head, text)) {
    return;
  }
  harness.view.dispatch(
    harness.state().update({
      changes: { from: head, insert: text },
      selection: EditorSelection.cursor(head + text.length),
      userEvent: "input.type",
    }),
  );
}

function runUndo(state: EditorState): EditorState {
  let next = state;
  undo({
    state,
    dispatch(transaction) {
      next = transaction.state;
    },
  });
  return next;
}

describe("soft line break upgrade on Shift+Enter", () => {
  it("upgrades the existing soft LF in place without adding a new line", () => {
    // 光标紧邻同一段内的真实软 LF：第一次 Shift+Enter 就地把它升级为硬换行。
    const cases: readonly (readonly [string, string, string])[] = [
      ["甲\n乙", "甲\\\n乙", "甲\\\n丙乙"],
      ["> 甲\n> 乙", "> 甲\\\n> 乙", "> 甲\\\n> 丙乙"],
      ["- 甲\n  乙", "- 甲\\\n  乙", "- 甲\\\n  丙乙"],
      ["> - 甲\n>   乙", "> - 甲\\\n>   乙", "> - 甲\\\n>   丙乙"],
      ["> - 甲\n乙", "> - 甲\\\n乙", "> - 甲\\\n丙乙"],
    ];
    for (const [doc, expectedEnter, expectedTyped] of cases) {
      const harness = createHarness(createState(doc, doc.indexOf("甲") + 1));
      expect(insertHardBreak(harness.view)).toBe(true);
      expect(harness.state().doc.toString()).toBe(expectedEnter);
      // 光标必须精确落在下行正文之前（`乙` 的索引），不是反斜杠之后、也不是前缀之前。
      expect(harness.state().selection.main.head).toBe(expectedEnter.indexOf("乙"));

      typeChar(harness, "丙");
      expect(harness.state().doc.toString()).toBe(expectedTyped);
      // 键入后光标仍在乙之前，丙乙连续。
      expect(harness.state().selection.main.head).toBe(expectedTyped.indexOf("乙"));
      // 一次撤销回到升级前的原文。
      expect(runUndo(harness.state()).doc.toString()).toBe(expectedEnter);
    }
  });

  it("adds a second break on the second Shift+Enter and keeps text on the same line", () => {
    const harness = createHarness(createState("甲\n乙", 1));
    expect(insertHardBreak(harness.view)).toBe(true);
    expect(insertHardBreak(harness.view)).toBe(true);
    const afterTwo = harness.state().doc.toString();
    // 两次硬换行：文档里恰好两条物理 LF（原始一条 + 新增一条），不多补前缀。
    expect(afterTwo.split("\n").length - 1).toBe(2);
    typeChar(harness, "丙");
    expect(harness.state().doc.toString()).toContain("丙乙");
  });

  it("pairs an odd backslash run with an escape backslash when upgrading the LF", () => {
    const BS = "\\";
    const doc = `C:${BS}\n乙`;
    const harness = createHarness(createState(doc, 3));
    expect(insertHardBreak(harness.view)).toBe(true);
    const expected = `C:${BS.repeat(3)}\n乙`;
    expect(harness.state().doc.toString()).toBe(expected);
    expect(harness.state().selection.main.head).toBe(expected.indexOf("乙"));
    expect(harness.state().field(hardBreakSessionField)).toMatchObject([
      { kind: "slash", from: 4, to: 6, guard: 1 },
    ]);
    typeChar(harness, "丙");
    expect(harness.state().doc.toString()).toBe(`C:${BS.repeat(3)}\n丙乙`);
  });

  it("does not upgrade paragraph separators, block boundaries or existing hard breaks", () => {
    // 空段分隔（`甲\n\n乙`）、文末 LF、已有真实硬换行都不走这条就地升级。
    for (const [doc, at] of [
      ["甲\n\n乙", 1],
      ["甲\n", 1],
      ["甲\\\n乙", 1],
      ["```\ncode\n```\n后文", 3],
    ] as const) {
      const harness = createHarness(createState(doc, at));
      insertHardBreak(harness.view);
      const after = harness.state().doc.toString();
      // 这些形状不得把原本的软分隔「就地升级」成一条硬换行（LF 数量不得减少）。
      expect(after.split("\n").length - 1).toBeGreaterThanOrEqual(doc.split("\n").length - 1);
    }
  });
});
