// @vitest-environment jsdom
import { markdown } from "@codemirror/lang-markdown";
import {
  defaultKeymap,
  history,
  invertedEffects,
  isolateHistory,
  redo,
  undo,
  undoDepth,
} from "@codemirror/commands";
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { beforeAll, describe, expect, it } from "vitest";
import { WysiwygDiagnostics, provideWysiwygDiagnostics } from "../../src/diagnostics.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField, setEditorModeEffect } from "../../src/mode.ts";
import {
  endWysiwygCompositionGuardEffect,
  startWysiwygCompositionGuardEffect,
} from "../../src/wysiwyg/state/types.ts";
import { createWysiwygProjectionExtensions } from "../../src/wysiwyg/index.ts";
import { createMarkdownStructuredCommandExtensions } from "../../src/wysiwyg/editing/markdown-commands.ts";
import {
  insertProseHardBreak,
  pendingProseHardBreak,
  trackedProseHardBreaks,
} from "../../src/wysiwyg/editing/prose-hard-break.ts";
import { isProseSeparatorLine } from "../../src/wysiwyg/editing/prose-block.ts";
import {
  interiorSplitFormsHardBreak,
  pendingBoundaryBecomesHardBreak,
  topLevelProseParagraphAt,
  trackedMarkerStillFormsHardBreak,
} from "../../src/markdown/prose-hard-break-syntax.ts";
import {
  handleProseHardBreakTyping,
  proseHardBreakMarkerBefore,
  proseHardBreakMarkerRanges,
} from "../../src/wysiwyg/projections/hard-break-projection.ts";
import { preloadOptionalModules } from "../../src/module-loader.ts";

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

interface HarnessOptions {
  readonly mode?: "wysiwyg" | "source";
  readonly extra?: readonly unknown[];
  readonly caret?: number;
}

/** 与生产根扩展同构的最小装配：语言 + 模式 + 投影族 + 键位 + 历史。 */
function mount(doc: string, options: HarnessOptions = {}) {
  const diagnostics = new WysiwygDiagnostics();
  const caret = options.caret ?? doc.length;
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(caret),
    extensions: [
      history(),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      provideWysiwygDiagnostics(diagnostics),
      editorModeField,
      markdownRangeIndexField,
      EditorState.allowMultipleSelections.of(true),
      createWysiwygProjectionExtensions(["html", "tables", "thematic-breaks"]),
      createMarkdownStructuredCommandExtensions(),
      keymap.of(defaultKeymap),
      ...((options.extra ?? []) as never[]),
    ],
  });
  if (options.mode === "source") {
    state = state.update({ effects: setEditorModeEffect.of("source") }).state;
  }
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({ state, parent });
  return {
    view,
    get state() {
      return view.state;
    },
    get doc() {
      return view.state.doc.toString();
    },
    get selection() {
      const main = view.state.selection.main;
      return { from: main.from, to: main.to, head: main.head };
    },
    destroy() {
      view.destroy();
      parent.remove();
    },
  };
}

/** 真实键盘事件（`Shift+Enter` 由当前编辑器键位表决定是否消费）。 */
function pressShiftEnter(view: EditorView): boolean {
  view.focus();
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

function pressEnter(view: EditorView): boolean {
  view.focus();
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

function pressBackspace(view: EditorView): boolean {
  view.focus();
  const event = new KeyboardEvent("keydown", {
    key: "Backspace",
    bubbles: true,
    cancelable: true,
  });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

/**
 * 模拟一次「用户在续行首字键入」。
 *
 * 浏览器里这条路径是 CM6 的 DOM 观察器派发的 `input.type` 事务（`inputHandler` 不参与），
 * 因此这里直接派发同形事务 —— 我们验证的正是「事务层」的覆盖，而不是 DOM 事件层。
 */
function typeText(view: EditorView, text: string, userEvent = "input.type"): void {
  const main = view.state.selection.main;
  view.dispatch({
    changes: { from: main.from, to: main.to, insert: text },
    selection: EditorSelection.cursor(main.from + text.length),
    userEvent,
  });
}

/** 选区守卫在微任务里运行：必须让它落定后再断言落点没有被回吸。 */
async function settleSelectionGuard(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

/** 用一次不进历史的选区事务把前后两次键入拆成独立撤销步。 */
function separateHistory(harness: ReturnType<typeof mount>): void {
  harness.view.dispatch({
    annotations: [isolateHistory.of("full")],
    selection: EditorSelection.cursor(harness.selection.head),
    userEvent: "select",
  });
}

function pressDelete(view: EditorView): boolean {
  view.focus();
  const event = new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

/**
 * 文档里是否存在「字面反斜杠」（即反斜杠没有构成硬换行）。
 *
 * 判据用真实语法的等价物：每个 `\` 后面必须紧跟换行，且它是该行最后一个字符。
 */
function fragmentHtmlHasLiteralBackslash(source: string): boolean {
  const lines = source.split("\n");
  return lines.some((line, index) => {
    if (!line.endsWith("\\")) {
      return false;
    }
    // 最后一个字符是反斜杠，但它后面没有换行（文档最后一行）⇒ 字面字符。
    return index === lines.length - 1;
  });
}

/** 既有入口（`insertNewlineAndIndent`）在光标处插入一个裸换行的结果。 */
function insertNewlineAt(doc: string, caret: number): string {
  return `${doc.slice(0, caret)}\n${doc.slice(caret)}`;
}

/** 当前视图里可见的正文行文本（`.cm-line` 的 textContent，已应用替换装饰）。 */
function visibleLines(view: EditorView): readonly string[] {
  return [...view.contentDOM.querySelectorAll(".cm-line")].map(
    (element) => element.textContent ?? "",
  );
}

beforeAll(async () => {
  await preloadOptionalModules();
});

describe("CodeMirror contract proofs (this feature depends on them)", () => {
  /**
   * `EditorState.transactionFilter` 的返回值就是**整条事务的新 spec**，从零解析。
   * 返回 `null` 等价于空 spec ⇒ 事务被整条丢弃。
   *
   * 这条契约决定了本模块的所有早退分支都必须原样返回 `transaction`。
   */
  it("returning null from a transaction filter silently drops the transaction", () => {
    // 类型上必须返回 spec；运行时 `null` 会被当作空 spec —— 这正是要固化的契约。
    const dropEverything = EditorState.transactionFilter.of(
      () => null as unknown as TransactionSpec,
    );
    const harness = mount("AB", { extra: [dropEverything] });
    try {
      harness.view.dispatch({ changes: { from: 2, insert: "X" } });
      expect(harness.doc).toBe("AB");
    } finally {
      harness.destroy();
    }
  });

  /**
   * `[transaction, extra]` 数组形态：`extra.changes` 用**原文档坐标**，原事务的
   * changes 与选区会被自动映射。这就是「补一个反斜杠但不改变这次输入」的实现基础。
   */
  it("extra specs use original coordinates and remap the original change and selection", () => {
    const insertMarker = EditorState.transactionFilter.of((transaction) =>
      transaction.docChanged ? [transaction, { changes: { from: 2, insert: "\\" } }] : transaction,
    );
    const harness = mount("AB\n", { extra: [insertMarker] });
    try {
      harness.view.dispatch({
        changes: { from: 3, insert: "X" },
        selection: EditorSelection.cursor(4),
      });
      // 原文档坐标 2 插 `\`；用户键入的 X 被映射到 4；光标 4 → 5。
      expect(harness.doc).toBe("AB\\\nX");
      expect(harness.selection.head).toBe(5);
    } finally {
      harness.destroy();
    }
  });

  /**
   * 过滤器追加的 changes 与 effects 属于**同一个历史事件**：一次撤销同时撤回
   * 反斜杠与首字，重做一起恢复。
   *
   * 必须真的装一个返回 `[tr, {changes, effects}]` 的过滤器 —— 只「插一个反斜杠再 undo」
   * 测不到这条语义（拆成两个事件时它照样会绿）。
   */
  it("filter-added changes and effects share one history event and survive undo/redo", () => {
    const mark = StateEffect.define<number>({ map: (value, changes) => changes.mapPos(value, 1) });
    const unmarkAll = StateEffect.define<null>();
    const marks = StateField.define<readonly number[]>({
      create: () => [],
      update(value, transaction) {
        let next = transaction.docChanged
          ? value.map((position) => transaction.changes.mapPos(position, 1))
          : value;
        for (const effect of transaction.effects) {
          if (effect.is(mark) && !next.includes(effect.value)) next = [...next, effect.value];
          if (effect.is(unmarkAll)) next = [];
        }
        return next;
      },
    });
    // 反演必须**双向**：只写 mark → unmark 时，重做后的标记集合会永久变空。
    const inverse = invertedEffects.of((transaction) => {
      const inverseEffects: StateEffect<unknown>[] = [];
      const before = transaction.startState.field(marks, false) ?? [];
      for (const effect of transaction.effects) {
        if (effect.is(mark)) {
          inverseEffects.push(unmarkAll.of(null));
        } else if (effect.is(unmarkAll) && before.length > 0) {
          inverseEffects.push(mark.of(before[0] as number));
        }
      }
      return inverseEffects;
    });
    const addMarker = EditorState.transactionFilter.of((transaction) =>
      transaction.docChanged
        ? [
            transaction,
            {
              changes: { from: 2, insert: "\\" },
              effects: mark.of(2),
            },
          ]
        : transaction,
    );
    const harness = mount("AB\n", { extra: [marks, inverse, addMarker] });
    try {
      harness.view.dispatch({
        changes: { from: 3, insert: "X" },
        selection: EditorSelection.cursor(4),
        userEvent: "input.type",
      });
      expect(harness.doc).toBe("AB\\\nX");
      expect(harness.selection.head).toBe(5);
      expect(harness.state.field(marks)).toEqual([2]);
      undo(harness.view);
      expect(harness.doc).toBe("AB\n");
      expect(harness.state.field(marks)).toEqual([]);
      redo(harness.view);
      expect(harness.doc).toBe("AB\\\nX");
      // 重做必须把 effect 一起补回来，否则标记集合永久变空。
      expect(harness.state.field(marks)).toEqual([2]);
    } finally {
      harness.destroy();
    }
  });

  /**
   * 撤销 / 重做事务带 `filter: false`，**不会**经过 `transactionFilter`。
   * 因此撤销恢复反斜杠时，本模块的「判据失效回收」不会反过来把它再删掉。
   */
  it("undo/redo transactions bypass transaction filters", () => {
    const seen: string[] = [];
    const probe = EditorState.transactionFilter.of((transaction) => {
      seen.push(transaction.isUserEvent("undo") ? "undo" : "other");
      return transaction;
    });
    const harness = mount("AB", { extra: [probe] });
    try {
      harness.view.dispatch({ changes: { from: 2, insert: "X" }, userEvent: "input.type" });
      undo(harness.view);
      expect(harness.doc).toBe("AB");
      // 撤销事务没有进入过滤器：过滤器只见过那次键入。
      expect(seen).toEqual(["other"]);
    } finally {
      harness.destroy();
    }
  });
});

describe("Shift+Enter at the end of a top-level paragraph", () => {
  it("writes a bare line break and keeps the document free of backslashes", () => {
    const harness = mount("A");
    try {
      expect(pressShiftEnter(harness.view)).toBe(true);
      expect(harness.doc).toBe("A\n");
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("adds the backslash in the same transaction as the first continuation character", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      const before = undoDepth(harness.state);
      // 一次 dispatch = 一条事务；断言这条事务同时落下反斜杠与首字。
      const seen: string[] = [];
      harness.view.dispatch({
        annotations: [isolateHistory.of("full")],
        effects: EditorView.announce.of("probe"),
        userEvent: "select",
      });
      seen.length = 0;
      typeText(harness.view, "B");
      expect(harness.doc).toBe("A\\\nB");
      expect(harness.selection.head).toBe(4);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      const marks = trackedProseHardBreaks(harness.state);
      expect(marks).toHaveLength(1);
      expect(marks[0]?.position).toBe(1);
      // 一条事务一步历史（选区事务不进历史）。
      expect(undoDepth(harness.state)).toBe(before + 1);
      void seen;
    } finally {
      harness.destroy();
    }
  });

  it("keeps the backslash and the typed character in one undo step", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "B");
      expect(harness.doc).toBe("A\\\nB");
      undo(harness.view);
      // 反斜杠与首字同属一次输入事件（Shift+Enter 的换行也在同一组里）。
      expect(harness.doc).toBe("A");
      redo(harness.view);
      expect(harness.doc).toBe("A\\\nB");
    } finally {
      harness.destroy();
    }
  });

  it("leaves a plain paragraph break when Shift+Enter is pressed twice", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      // 新行是空行：交回默认入口，与当前主线的结果一致。
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("A\n\n");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      typeText(harness.view, "B");
      expect(harness.doc).toBe("A\n\nB");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("leaves a plain paragraph break when Enter is pressed on the new line", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      pressEnter(harness.view);
      expect(harness.doc).toBe("A\n\n");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      typeText(harness.view, "B");
      expect(harness.doc).toBe("A\n\nB");
    } finally {
      harness.destroy();
    }
  });

  it("itemizes the empty-new-line boundary for a nested-looking continuation", () => {
    const harness = mount("A\n\nC");
    try {
      harness.view.dispatch({ selection: EditorSelection.cursor(1) });
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("A\n\n\nC");
      typeText(harness.view, "B");
      expect(harness.doc).toBe("A\\\nB\n\nC");
    } finally {
      harness.destroy();
    }
  });

  it("survives consecutive backspaces and keeps one undo step per key", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "B");
      expect(harness.doc).toBe("A\\\nB");
      // 光标移到续行行首（视觉上紧跟在隐藏标记之后）。
      harness.view.dispatch({ selection: EditorSelection.cursor(3) });
      // 行首退格：原生删掉换行，反斜杠在同一次事务里被回收 → 两行合并，光标停在接缝。
      pressBackspace(harness.view);
      expect(harness.doc).toBe("AB");
      expect(harness.selection.head).toBe(1);
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
      // 接缝上再退格就是普通退格。
      pressBackspace(harness.view);
      expect(harness.doc).toBe("B");
    } finally {
      harness.destroy();
    }
  });

  it("cancels the pending break with a single Backspace on the empty new line", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("A\n");
      pressBackspace(harness.view);
      expect(harness.doc).toBe("A");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
    } finally {
      harness.destroy();
    }
  });
});

describe("Shift+Enter in the middle of a paragraph", () => {
  it("writes the backslash immediately and leaves the caret after the break", () => {
    const harness = mount("AB", { caret: 1 });
    try {
      expect(pressShiftEnter(harness.view)).toBe(true);
      expect(harness.doc).toBe("A\\\nB");
      expect(harness.selection.head).toBe(3);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      // 段中写入当场就是真硬换行，但它和段末延迟落实的标记同权：登记身份，
      // 后续判据失效（续行被删空 / 变成新块）时在同一条事务里回收。
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
    } finally {
      harness.destroy();
    }
  });

  it("keeps a real hard break in the middle of a multi-line paragraph", () => {
    const harness = mount("A\nBC", { caret: 3 });
    try {
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("A\nB\\\nC");
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
    } finally {
      harness.destroy();
    }
  });

  it("does not write a backslash when the split tail would become a new block", () => {
    // `A# Heading` 的 `#` 现在不在行首，但插入 `\` + 换行会把它推到行首 → ATX 标题，
    // 反斜杠退化成段落末行的字面字符。保守回退成裸换行。
    const heading = mount("A# Heading", { caret: 1 });
    const list = mount("A- item", { caret: 1 });
    const quote = mount("A> quote", { caret: 1 });
    const fence = mount("A```", { caret: 1 });
    try {
      for (const harness of [heading, list, quote, fence]) {
        pressShiftEnter(harness.view);
        expect(harness.doc).not.toContain("\\");
        expect(trackedProseHardBreaks(harness.state)).toEqual([]);
        expect(pendingProseHardBreak(harness.state)).toBeNull();
      }
      expect(heading.doc).toBe("A\n# Heading");
      expect(list.doc).toBe("A\n- item");
      expect(quote.doc).toBe("A\n> quote");
      expect(fence.doc).toBe("A\n```");
    } finally {
      for (const harness of [heading, list, quote, fence]) {
        harness.destroy();
      }
    }
  });

  it("keeps a pre-existing literal backslash literal when splitting in front of it", () => {
    // 原文只有一条字面反斜杠：`A\B` 在 1 处切分。新写的反斜杠是我们写的（追踪 1 个），
    // 用户那条继续留在下一行开头，既不被当成标记，也不被隐藏 / 回收。
    const harness = mount("A\\B", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("A\\\n\\B");
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
      expect(trackedProseHardBreaks(harness.state)[0]?.position).toBe(1);
      expect(visibleLines(harness.view)).toEqual(["A", "\\B"]);
    } finally {
      harness.destroy();
    }
  });

  it("refuses to split right after a backslash (two backslashes are not a hard break)", () => {
    // 在用户那条反斜杠**之后**切分会让新反斜杠与它拼成 `\\`（转义），硬换行并不成立；
    // 判据必须挡住，只回退成裸换行（用户那条留在行尾，成为他自己写的硬换行）。
    const harness = mount("A\\B", { caret: 2 });
    try {
      expect(interiorSplitFormsHardBreak(harness.state, 0, 2, 3)).toBe(false);
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("A\\\nB");
      // 那条反斜杠是用户的：不追踪、不可被回收。
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("keeps the existing soft break at the end of a non-final paragraph line", () => {
    // 光标停在段内某行行尾（已有单 LF）时，`\` + 换行会插在已有换行之前、先制造空行让
    // 反斜杠退化成字面字符。现在与段末同路：只插入一条裸换行并把新换行登记为待处理边界，
    // 原始 LF 与后文留在原位；首字确认后才在**新插入的**换行前补反斜杠。
    const harness = mount("A\nB", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("A\n\nB");
      expect(harness.selection.head).toBe(2);
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });
    } finally {
      harness.destroy();
    }
  });
});

describe("intent invalidation by parsed structure", () => {
  it("does not write a backslash when the new line becomes a heading", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "# B");
      expect(harness.doc).toBe("A\n# B");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
    } finally {
      harness.destroy();
    }
  });

  it("does not write a backslash when the new line becomes a list item", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "- B");
      expect(harness.doc).toBe("A\n- B");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("does not write a backslash when the new line becomes a blockquote", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "> B");
      expect(harness.doc).toBe("A\n> B");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("does not write a backslash when the new line becomes a fenced code block", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "```");
      expect(harness.doc).toBe("A\n```");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("does not write a backslash when the new line turns the paragraph into a setext heading", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "---");
      expect(harness.doc).toBe("A\n---");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("writes the backslash for an ambiguous first character that still continues the paragraph", () => {
    // 单个 `*` 是「空列表项」，不能打断段落：此时续行确实还是同一段。
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "*");
      expect(harness.doc).toBe("A\\\n*");
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
    } finally {
      harness.destroy();
    }
  });

  it("heals the marker when later input turns the continuation into a list", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "*");
      expect(harness.doc).toBe("A\\\n*");
      typeText(harness.view, " x");
      // 续行变成真正的列表项：反斜杠在同一次事务里被回收，不留悬空 <br />。
      expect(harness.doc).toBe("A\n* x");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("heals the marker when the continuation content is deleted", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "B");
      expect(harness.doc).toBe("A\\\nB");
      harness.view.dispatch({
        changes: { from: 3, to: 4 },
        selection: EditorSelection.cursor(3),
        userEvent: "delete.backward",
      });
      expect(harness.doc).toBe("A\n");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });
});

describe("input paths that must commit the marker", () => {
  it("commits on a committed IME composition transaction", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "漢字", "input.type.compose");
      expect(harness.doc).toBe("A\\\n漢字");
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
    } finally {
      harness.destroy();
    }
  });

  it("commits on plain-text paste", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "pasted", "input.paste");
      expect(harness.doc).toBe("A\\\npasted");
    } finally {
      harness.destroy();
    }
  });

  it("does not commit when the paste collapses the continuation into a blank line", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "\n\n", "input.paste");
      expect(harness.doc).toBe("A\n\n\n");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
    } finally {
      harness.destroy();
    }
  });

  it("keeps the marker through an unrelated edit in another paragraph", () => {
    const harness = mount("A\n\nC");
    try {
      harness.view.dispatch({ selection: EditorSelection.cursor(1) });
      pressShiftEnter(harness.view);
      typeText(harness.view, "B");
      expect(harness.doc).toBe("A\\\nB\n\nC");
      harness.view.dispatch({
        changes: { from: 7, insert: "!" },
        selection: EditorSelection.cursor(8),
        userEvent: "input.type",
      });
      expect(harness.doc).toBe("A\\\nB\n\nC!");
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
    } finally {
      harness.destroy();
    }
  });

  it("drops the intent when the next edit happens on another line", () => {
    const harness = mount("A\n\nC");
    try {
      harness.view.dispatch({ selection: EditorSelection.cursor(1) });
      pressShiftEnter(harness.view);
      harness.view.dispatch({
        changes: { from: 5, insert: "!" },
        selection: EditorSelection.cursor(6),
        userEvent: "input.type",
      });
      expect(harness.doc).toBe("A\n\n\nC!");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("drops the intent when an external edit replaces the whole document", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      harness.view.dispatch({
        changes: { from: 0, to: harness.doc.length, insert: "total\\\nreplacement" },
        selection: EditorSelection.cursor(0),
      });
      expect(harness.doc).toBe("total\\\nreplacement");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      // 外部文档里那条反斜杠不是我们写的：不追踪、不回收。
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("drops the intent when switching to source mode", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      expect(pendingProseHardBreak(harness.state)).not.toBeNull();
      harness.view.dispatch({ effects: setEditorModeEffect.of("source") });
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      harness.view.dispatch({ effects: setEditorModeEffect.of("wysiwyg") });
      typeText(harness.view, "B");
      expect(harness.doc).toBe("A\nB");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });
});

describe("entry points that must keep the current behaviour", () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly doc: string;
    readonly caret: number;
  }> = [
    { name: "blockquote", doc: "> q", caret: 3 },
    { name: "unordered list item", doc: "- i", caret: 3 },
    { name: "ATX heading", doc: "# H", caret: 3 },
    { name: "fenced code block", doc: "```\nx\n```", caret: 9 },
    { name: "table cell", doc: "| a | b |\n| --- | --- |\n| 1 | 2 |", caret: 4 },
    { name: "blank line between paragraphs", doc: "A\n\nC", caret: 2 },
    { name: "trailing empty line", doc: "A\n", caret: 2 },
    { name: "empty document", doc: "", caret: 0 },
  ];

  for (const testCase of cases) {
    it(`does not take over Shift+Enter in: ${testCase.name}`, () => {
      const harness = mount(testCase.doc, { caret: testCase.caret });
      try {
        // 命令层不接管。
        expect(insertProseHardBreak(harness.view)).toBe(false);
        // 键位层交回既有绑定，且不产生任何反斜杠 / 待处理边界 / 追踪标记。
        pressShiftEnter(harness.view);
        expect(harness.doc).not.toContain("\\");
        expect(pendingProseHardBreak(harness.state)).toBeNull();
        expect(trackedProseHardBreaks(harness.state)).toEqual([]);
      } finally {
        harness.destroy();
      }
    });
  }

  /**
   * 普通换行对照：这两处既有的 Shift-Enter 行为是「光标处插一个裸换行」，
   * 本改动必须与当前主线逐字节一致（引用 / 列表已移交 container-line-break 容器键位）。
   */
  const plainNewlineCases: ReadonlyArray<{
    readonly name: string;
    readonly doc: string;
    readonly caret: number;
  }> = [
    { name: "trailing empty line", doc: "A\n", caret: 2 },
    { name: "empty document", doc: "", caret: 0 },
  ];

  for (const testCase of plainNewlineCases) {
    it(`keeps the plain-newline fallback for: ${testCase.name}`, () => {
      const harness = mount(testCase.doc, { caret: testCase.caret });
      try {
        pressShiftEnter(harness.view);
        expect(harness.doc).toBe(insertNewlineAt(testCase.doc, testCase.caret));
      } finally {
        harness.destroy();
      }
    });
  }

  /**
   * 容器键位用例（从普通换行对照移出）：引用与列表的 Shift+Enter 由
   * `container-line-break` 接管，仍写同一容器内的反斜杠硬换行（不是顶层正文裸换行），
   * 光标落在续行前缀之后。
   */
  const containerKeyCases: ReadonlyArray<{
    readonly name: string;
    readonly doc: string;
    readonly caret: number;
    readonly afterShift: string;
    readonly afterType: string;
  }> = [
    {
      name: "blockquote line end",
      doc: "> q",
      caret: 3,
      afterShift: "> q\n> ",
      afterType: "> q\\\n> 乙",
    },
    {
      name: "list item line end",
      doc: "- i",
      caret: 3,
      afterShift: "- i\n  ",
      afterType: "- i\\\n  乙",
    },
  ];

  for (const testCase of containerKeyCases) {
    it(`continues Shift+Enter inside the container for: ${testCase.name}`, () => {
      const harness = mount(testCase.doc, { caret: testCase.caret });
      try {
        expect(insertProseHardBreak(harness.view)).toBe(false);
        expect(pressShiftEnter(harness.view)).toBe(true);
        expect(harness.doc).toBe(testCase.afterShift);
        expect(harness.selection.head).toBe(testCase.afterShift.length);
        typeText(harness.view, "乙");
        expect(harness.doc).toBe(testCase.afterType);
        expect(harness.selection.head).toBe(testCase.afterType.length);
        expect(pendingProseHardBreak(harness.state)).toBeNull();
        expect(trackedProseHardBreaks(harness.state)).toEqual([]);
      } finally {
        harness.destroy();
      }
    });
  }

  it("does not take over a non-empty selection", () => {
    const harness = mount("AB\nCD");
    try {
      harness.view.dispatch({ selection: EditorSelection.range(1, 4) });
      expect(insertProseHardBreak(harness.view)).toBe(false);
      expect(harness.doc).toBe("AB\nCD");
    } finally {
      harness.destroy();
    }
  });

  it("does not take over a multi-cursor selection", () => {
    const harness = mount("AB");
    try {
      harness.view.dispatch({
        selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(2)]),
      });
      expect(harness.view.state.selection.ranges.length).toBe(2);
      expect(insertProseHardBreak(harness.view)).toBe(false);
      expect(harness.doc).toBe("AB");
    } finally {
      harness.destroy();
    }
  });

  it("does nothing in source mode", () => {
    const harness = mount("A", { mode: "source" });
    try {
      expect(insertProseHardBreak(harness.view)).toBe(false);
      expect(harness.doc).toBe("A");
    } finally {
      harness.destroy();
    }
  });
});

describe("display: hiding the marker", () => {
  it("hides the backslash of a prose hard break only", () => {
    const harness = mount("A\\\nB");
    try {
      expect(proseHardBreakMarkerRanges(harness.state, 0, harness.state.doc.length)).toEqual([
        { from: 1, to: 2 },
      ]);
      expect(visibleLines(harness.view)).toEqual(["A", "B"]);
    } finally {
      harness.destroy();
    }
  });

  it("never hides a literal trailing backslash", () => {
    // `路径 D:\` 是段末的字面反斜杠，不是硬换行。
    const harness = mount("路径 D:\\");
    try {
      expect(proseHardBreakMarkerRanges(harness.state, 0, harness.state.doc.length)).toEqual([]);
      expect(visibleLines(harness.view).join("")).toContain("\\");
    } finally {
      harness.destroy();
    }
  });

  it("keeps the marker visible in source mode", () => {
    const harness = mount("A\\\nB", { mode: "source" });
    try {
      expect(proseHardBreakMarkerRanges(harness.state, 0, harness.state.doc.length)).toEqual([]);
      expect(visibleLines(harness.view).join("\n")).toContain("\\");
    } finally {
      harness.destroy();
    }
  });

  it("does not hide hard breaks inside headings, tables or code blocks", () => {
    const doc = [
      "Setext one",
      "and two\\",
      "more",
      "=======",
      "",
      "| cell\\",
      "| --- |",
      "| a |",
      "",
      "```",
      "code\\",
      "```",
      "",
    ].join("\n");
    const harness = mount(doc);
    try {
      expect(proseHardBreakMarkerRanges(harness.state, 0, harness.state.doc.length)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("hides a hand-written backslash hard break as well", () => {
    const harness = mount("甲\\\n乙\n\n丙\\\n丁");
    try {
      expect(proseHardBreakMarkerRanges(harness.state, 0, harness.state.doc.length)).toEqual([
        { from: 1, to: 2 },
        { from: 7, to: 8 },
      ]);
    } finally {
      harness.destroy();
    }
  });
});

describe("caret landing after the hidden marker", () => {
  it("redirects typing that lands right after the hidden backslash", () => {
    const harness = mount("A\\\nB");
    try {
      // 视觉行尾的第二个落点：位于 `\` 之后、换行之前。
      harness.view.dispatch({ selection: EditorSelection.cursor(2) });
      expect(proseHardBreakMarkerBefore(harness.state, 2)).toEqual({ from: 1, to: 2 });
      // 真实键入路径由 inputHandler 接管；这里直接走同一入口验证收敛结果。
      expect(handleProseHardBreakTyping(harness.view, 2, 2, "X")).toBe(true);
      expect(harness.doc).toBe("AX\\\nB");
      expect(harness.selection.head).toBe(2);
    } finally {
      harness.destroy();
    }
  });
});

describe("syntax predicates", () => {
  it("finds only top-level prose paragraphs", () => {
    const harness = mount("# H\n\npara\n\n> q\n\n- i");
    try {
      expect(topLevelProseParagraphAt(harness.state, 6)?.name).toBe("Paragraph");
      expect(topLevelProseParagraphAt(harness.state, 1)).toBeNull();
      expect(topLevelProseParagraphAt(harness.state, 10)).toBeNull();
      expect(topLevelProseParagraphAt(harness.state, 16)).toBeNull();
    } finally {
      harness.destroy();
    }
  });

  it("rejects a boundary whose continuation line is empty", () => {
    const harness = mount("A\n");
    try {
      expect(pendingBoundaryBecomesHardBreak(harness.state, harness.state.doc, 0, 1)).toBe(false);
    } finally {
      harness.destroy();
    }
  });

  it("accepts an indented lazy continuation (indented code cannot interrupt a paragraph)", () => {
    const pending = mount("A\n    code");
    const marked = mount("A\\\n    code");
    try {
      // 待处理边界：`A\n`（还没有反斜杠），边界是那条换行。
      expect(pendingBoundaryBecomesHardBreak(pending.state, pending.state.doc, 0, 1)).toBe(true);
      // 已登记标记：`A\` + 换行，反斜杠在 1、换行在 2。
      expect(trackedMarkerStillFormsHardBreak(marked.state, marked.state.doc, 0, 1)).toBe(true);
    } finally {
      pending.destroy();
      marked.destroy();
    }
  });
});

describe("review regressions", () => {
  /**
   * 一次事务把「换行 + 续行」一起删掉时，反斜杠会落到文档最后一行的末位。
   * 旧实现用 `lineAt(position).to === position + 1` 判断「后面跟着换行」，在这种文档里
   * 会去做 `lineAt(position + 2)` 而抛 `RangeError`，把整次 Backspace 变成静默失败。
   */
  it("deleting the line break together with the continuation never throws", () => {
    const harness = mount("A\nB");
    try {
      harness.view.dispatch({ selection: EditorSelection.cursor(3) });
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("A\nB\n");
      typeText(harness.view, "C");
      expect(harness.doc).toBe("A\nB\\\nC");

      // 选中「换行 + C」整段删掉：反斜杠成为文档最后一个字符。
      expect(() =>
        harness.view.dispatch({
          changes: { from: 4, to: 6 },
          selection: EditorSelection.cursor(4),
          userEvent: "delete.backward",
        }),
      ).not.toThrow();
      expect(harness.doc).toBe("A\nB");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("keeps a backslash-only trailing line safe to delete", () => {
    const harness = mount("A\\\nB");
    try {
      // 直接删掉续行与它前面的换行：合规实现不能抛，也不能留字面反斜杠。
      expect(() =>
        harness.view.dispatch({
          changes: { from: 2, to: harness.doc.length },
          selection: EditorSelection.cursor(2),
          userEvent: "delete.backward",
        }),
      ).not.toThrow();
      expect(harness.doc).toBe("A\\");
    } finally {
      harness.destroy();
    }
  });

  /**
   * 自愈删掉反斜杠时必须**显式注销**标记：否则撤销恢复的只是字符，标记集合永久为空，
   * 再落一次同样的键就没人回收，文件里会留下可见的字面反斜杠。
   */
  it("restores the tracked marker when a heal is undone", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "*");
      expect(harness.doc).toBe("A\\\n*");
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
      harness.view.dispatch({
        annotations: [isolateHistory.of("full")],
        changes: { from: harness.selection.head, insert: " x" },
        selection: EditorSelection.cursor(harness.selection.head + 2),
        userEvent: "input.type",
      });
      expect(harness.doc).toBe("A\n* x");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);

      undo(harness.view);
      expect(harness.doc).toBe("A\\\n*");
      // 标记必须跟着回来，否则后续自愈失效。
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);

      typeText(harness.view, " x");
      expect(harness.doc).toBe("A\n* x");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  /**
   * `End` / `Cmd+→` 会停在「视觉行尾 = 隐藏反斜杠之后、行末换行之前」。
   * 键位命令必须先把落点归一到反斜杠之前，否则会在已有反斜杠后面再插一个 `\` + 换行，
   * 导出成 `<p>A\</p>`（可见字面反斜杠）并丢掉原来那条硬换行。
   */
  it("normalizes the caret when Shift+Enter fires right after the hidden marker", () => {
    const harness = mount("A\\\nB");
    try {
      // `End` 的落点：`\` 之后、`\n` 之前。
      harness.view.dispatch({ selection: EditorSelection.cursor(2) });
      expect(pressShiftEnter(harness.view)).toBe(true);
      expect(harness.doc).not.toMatch(/(^|[^\\])\\(\\\\)*\\[^\n]/);
      // 两个反斜杠都必须是真硬换行（每行行尾各一个）。
      expect(proseHardBreakMarkerRanges(harness.state, 0, harness.state.doc.length)).toHaveLength(
        2,
      );
      expect(fragmentHtmlHasLiteralBackslash(harness.doc)).toBe(false);
    } finally {
      harness.destroy();
    }
  });

  it("keeps forward Delete after End free of literal backslashes", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "B");
      expect(harness.doc).toBe("A\\\nB");
      // `End` 的落点：`\` 之后、`\n` 之前。
      harness.view.dispatch({ selection: EditorSelection.cursor(2) });
      pressDelete(harness.view);
      // 前向删除把两行合并，受追踪的反斜杠在同一事务里被回收 —— 不留可见字面反斜杠。
      expect(harness.doc).toBe("AB");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  /**
   * 组字期间（`compositionGuardRanges` 非空）过滤器不得改文档 —— CM6 在 composing 期间
   * 照样派发带 changes 的 `input.type.compose` 事务，此时插字符会取消输入法。
   * 待处理边界要推迟到组字结束那一帧再补。
   */
  it("defers the pending commit until the composition guard clears", async () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("A\n");
      harness.view.dispatch({
        effects: startWysiwygCompositionGuardEffect.of([
          { from: 2, to: 2, kind: "deferred-code" } as never,
        ]),
      });
      // 组字期间上屏的事务：只留待处理边界，不改文档。
      harness.view.dispatch({
        changes: { from: 2, insert: "漢" },
        selection: EditorSelection.cursor(3),
        userEvent: "input.type.compose",
      });
      expect(harness.doc).toBe("A\n漢");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
      expect(pendingProseHardBreak(harness.state)).not.toBeNull();

      // 组字结束：插件在微任务里把反斜杠补上（update 期间不允许 dispatch）。
      harness.view.dispatch({ effects: endWysiwygCompositionGuardEffect.of(null) });
      await Promise.resolve();
      await Promise.resolve();
      expect(harness.doc).toBe("A\\\n漢");
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      // 组字上屏 + 反斜杠仍是一次撤销（`input.type.compose` 永远并进上一条事件）。
      undo(harness.view);
      expect(harness.doc).toBe("A");
    } finally {
      harness.destroy();
    }
  });
});

describe("interior split markers are tracked like deferred ones", () => {
  it("recycles the marker when Delete empties the continuation", () => {
    const harness = mount("AB", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("A\\\nB");
      expect(harness.selection.head).toBe(3);
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);

      // 新行行首按 Delete 删掉续字：反斜杠在同一条事务里被回收，不留可见字面反斜杠。
      // `isolateHistory` 只是把这一步与上一步键入分开（真实键盘里由 650ms 间隔完成），
      // 事务形态与 `deleteCharForward` 相同。
      harness.view.dispatch({
        changes: { from: 3, to: 4 },
        selection: EditorSelection.cursor(3),
        annotations: [isolateHistory.of("full")],
        userEvent: "delete.forward",
      });
      expect(harness.doc).toBe("A\n");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
      expect(harness.selection.head).toBe(2);
      expect(visibleLines(harness.view)).toEqual(["A", ""]);

      // 一次撤销恢复 break + 续字（标记也一起回来），重做再次得到无悬空标记的字节。
      undo(harness.view);
      expect(harness.doc).toBe("A\\\nB");
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
      redo(harness.view);
      expect(harness.doc).toBe("A\n");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("does not recycle a hand-written neighbour", () => {
    // 手写硬换行（不是本编辑器写的）保持现有行为：删掉续行后反斜杠是用户的内容。
    const harness = mount("A\\\nB");
    try {
      harness.view.dispatch({ selection: EditorSelection.cursor(3) });
      pressDelete(harness.view);
      // 删掉续行后只剩「用户那条反斜杠 + 换行」：它是内容，不被回收、不被隐藏。
      expect(harness.doc).toBe("A\\\n");
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });
});

describe("undo of the continuation restores the pending boundary", () => {
  /** 段末 Shift+Enter，然后单独一步键入续字（`isolateHistory` 让两步不合并）。 */
  function shiftEnterThenType(harness: ReturnType<typeof mount>, text: string): void {
    pressShiftEnter(harness.view);
    harness.view.dispatch({
      annotations: [isolateHistory.of("full")],
      selection: EditorSelection.cursor(harness.selection.head),
      userEvent: "select",
    });
    typeText(harness.view, text);
  }

  it("re-writes the break when typing after undoing the continuation", () => {
    const harness = mount("A");
    try {
      shiftEnterThenType(harness, "B");
      expect(harness.doc).toBe("A\\\nB");
      expect(pendingProseHardBreak(harness.state)).toBeNull();

      undo(harness.view);
      expect(harness.doc).toBe("A\n");
      // 裸换行边界被这次合法的历史逆转恢复回来。
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });

      typeText(harness.view, "C");
      expect(harness.doc).toBe("A\\\nC");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
    } finally {
      harness.destroy();
    }
  });

  it("restores the boundary when the undone step was the cancel itself", () => {
    // 新行首字让意图失效（`A\n#`）之后撤销那一步：文档回到 `A\n`，形态与当初的待处理边界
    // 完全一致，因此意图也一并恢复；继续键入仍然写出硬换行。
    const harness = mount("A");
    try {
      shiftEnterThenType(harness, "#");
      expect(harness.doc).toBe("A\n#");
      expect(pendingProseHardBreak(harness.state)).toBeNull();

      undo(harness.view);
      expect(harness.doc).toBe("A\n");
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });

      typeText(harness.view, "Q");
      expect(harness.doc).toBe("A\\\nQ");
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
    } finally {
      harness.destroy();
    }
  });

  it("does not resurrect a boundary when the undo also removes the newline", () => {
    // 两次输入合并成同一条历史事件：撤销回到 `A`，那条裸换行也不存在了。
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "B");
      undo(harness.view);
      expect(harness.doc).toBe("A");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      typeText(harness.view, "C");
      expect(harness.doc).toBe("AC");
    } finally {
      harness.destroy();
    }
  });

  it("clears the restored boundary again on redo", () => {
    const harness = mount("A");
    try {
      shiftEnterThenType(harness, "B");
      undo(harness.view);
      expect(pendingProseHardBreak(harness.state)).not.toBeNull();
      redo(harness.view);
      expect(harness.doc).toBe("A\\\nB");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
    } finally {
      harness.destroy();
    }
  });

  it("does not carry the boundary across an external document replacement", () => {
    const harness = mount("A");
    try {
      shiftEnterThenType(harness, "B");
      // 外部整篇替换（不进历史）：待处理边界随之作废。
      harness.view.dispatch({
        changes: { from: 0, to: harness.doc.length, insert: "X\nY" },
        selection: EditorSelection.cursor(3),
        annotations: [Transaction.addToHistory.of(false)],
      });
      expect(harness.doc).toBe("X\nY");
      expect(pendingProseHardBreak(harness.state)).toBeNull();

      undo(harness.view);
      expect(harness.doc).toBe("X\nY");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      typeText(harness.view, "Z");
      expect(harness.doc).toBe("X\nYZ");
    } finally {
      harness.destroy();
    }
  });

  it("drops the boundary when switching to source mode and does not record an inverse", () => {
    const harness = mount("A");
    try {
      pressShiftEnter(harness.view);
      expect(pendingProseHardBreak(harness.state)).not.toBeNull();
      const depthBefore = undoDepth(harness.state);
      harness.view.dispatch({ effects: setEditorModeEffect.of("source") });
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      // 模式切换不是可撤销编辑：不该多出一条「无文档变化」的撤销步。
      expect(undoDepth(harness.state)).toBe(depthBefore);
    } finally {
      harness.destroy();
    }
  });
});

describe("existing soft line break inside a paragraph (single LF)", () => {
  it("moves to the new line start and keeps the continuation target stoppable", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      expect(pressShiftEnter(harness.view)).toBe(true);
      expect(harness.doc).toBe("甲\n\n乙");
      await settleSelectionGuard();
      // 旧实现停在 1：新空行被当成结构分隔吸附回上一段末。
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });
      // 待输入目标行不得被折叠成不可停靠的段间分隔；普通分隔语义不全局关闭。
      expect(isProseSeparatorLine(harness.state, 2)).toBe(false);
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
    } finally {
      harness.destroy();
    }
  });

  it("commits the backslash before the inserted break and keeps the original LF and tail", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      typeText(harness.view, "新");
      expect(harness.doc).toBe("甲\\\n新\n乙");
      expect(harness.selection.head).toBe(4);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      const marks = trackedProseHardBreaks(harness.state);
      expect(marks).toHaveLength(1);
      expect(marks[0]?.position).toBe(1);
      expect(visibleLines(harness.view)).toEqual(["甲", "新", "乙"]);
    } finally {
      harness.destroy();
    }
  });

  it("commits Chinese IME composition content on the continuation line", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      typeText(harness.view, "中文", "input.type.compose");
      expect(harness.doc).toBe("甲\\\n中文\n乙");
      expect(harness.selection.head).toBe(5);
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
    } finally {
      harness.destroy();
    }
  });

  it("keeps a normal blank line as a structural separator after confirmation", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      typeText(harness.view, "新");
      expect(harness.doc).toBe("甲\\\n新\n乙");
      // 确认后的续行是正文，原有换行仍承担甲/乙之间的软换行；没有新增结构空行。
      expect(isProseSeparatorLine(harness.state, 2)).toBe(false);
      expect(harness.state.doc.lines).toBe(3);

      // 真正的空行分隔（另一段场景）：无待处理边界时仍折叠为段间分隔。
      const separator = mount("甲\n\n乙");
      try {
        expect(isProseSeparatorLine(separator.state, 2)).toBe(true);
      } finally {
        separator.destroy();
      }
    } finally {
      harness.destroy();
    }
  });

  it("cancels the inserted break with Backspace and leaves no stray backslash", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(2);
      pressBackspace(harness.view);
      await settleSelectionGuard();
      expect(harness.doc).toBe("甲\n乙");
      expect(harness.selection.head).toBe(1);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);
      typeText(harness.view, "新");
      expect(harness.doc).toBe("甲新\n乙");
    } finally {
      harness.destroy();
    }
  });

  it("undo removes the first continuation character and restores the pending target", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      separateHistory(harness);
      typeText(harness.view, "新");
      expect(harness.doc).toBe("甲\\\n新\n乙");
      expect(harness.selection.head).toBe(4);

      undo(harness.view);
      expect(harness.doc).toBe("甲\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });

      redo(harness.view);
      expect(harness.doc).toBe("甲\\\n新\n乙");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
    } finally {
      harness.destroy();
    }
  });

  it("undoing the Shift+Enter itself restores the original single-LF bytes", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      undo(harness.view);
      expect(harness.doc).toBe("甲\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(1);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
    } finally {
      harness.destroy();
    }
  });
});

describe("clearing a confirmed continuation restores its pending break", () => {
  it("tracks the created newline identity alongside the marker", () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      typeText(harness.view, "新");
      const marks = trackedProseHardBreaks(harness.state);
      expect(marks).toHaveLength(1);
      expect(marks[0]?.position).toBe(1);
      expect(marks[0]?.newline).toBe(2);
    } finally {
      harness.destroy();
    }
  });

  it("restores pending on single LF, supports re-confirm and cancel, and keeps original bytes", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      typeText(harness.view, "新");
      expect(harness.doc).toBe("甲\\\n新\n乙");
      expect(harness.selection.head).toBe(4);

      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head, "删空后必须回到新行首而不是被吸回上一行").toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);

      typeText(harness.view, "改");
      expect(harness.doc).toBe("甲\\\n改\n乙");
      expect(harness.selection.head).toBe(4);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      expect(trackedProseHardBreaks(harness.state)[0]?.newline).toBe(2);

      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });

      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲\n乙");
      expect(harness.selection.head).toBe(1);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(1);
    } finally {
      harness.destroy();
    }
  });

  it("preserves both original LFs in an initial double-LF paragraph", async () => {
    const harness = mount("甲\n\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      expect(harness.doc).toBe("甲\n\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(2);
      typeText(harness.view, "新");
      expect(harness.doc).toBe("甲\\\n新\n\n乙");
      expect(trackedProseHardBreaks(harness.state)[0]?.newline).toBe(2);

      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲\n\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });

      typeText(harness.view, "改");
      expect(harness.doc).toBe("甲\\\n改\n\n乙");
      expect(trackedProseHardBreaks(harness.state)[0]?.newline).toBe(2);
      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲\n\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(2);
      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲\n\n乙");
      expect(harness.selection.head).toBe(1);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
    } finally {
      harness.destroy();
    }
  });

  it("handles ASCII and deletes a multi-character continuation one key at a time", async () => {
    const harness = mount("AB\nCD", { caret: 2 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      expect(harness.doc).toBe("AB\n\nCD");
      typeText(harness.view, "xy");
      expect(harness.doc).toBe("AB\\\nxy\nCD");

      pressBackspace(harness.view);
      expect(harness.doc).toBe("AB\\\nx\nCD");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      expect(trackedProseHardBreaks(harness.state)[0]?.newline).toBe(3);

      pressBackspace(harness.view);
      expect(harness.doc).toBe("AB\n\nCD");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(3);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 2, paragraphFrom: 0 });

      typeText(harness.view, "Z");
      expect(harness.doc).toBe("AB\\\nZ\nCD");
      pressBackspace(harness.view);
      expect(harness.doc).toBe("AB\n\nCD");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(3);
      pressBackspace(harness.view);
      expect(harness.doc).toBe("AB\nCD");
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
    } finally {
      harness.destroy();
    }
  });

  it("restores pending at document end without following text", async () => {
    const harness = mount("甲", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      expect(harness.doc).toBe("甲\n");
      typeText(harness.view, "新");
      expect(harness.doc).toBe("甲\\\n新");
      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲\n");
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });

      typeText(harness.view, "改");
      expect(harness.doc).toBe("甲\\\n改");
      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲\n");
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });
      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲");
      expect(harness.selection.head).toBe(1);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
    } finally {
      harness.destroy();
    }
  });

  it("undo/redo across the restore keeps marker and pending state in sync", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      separateHistory(harness);
      typeText(harness.view, "新");
      expect(harness.doc).toBe("甲\\\n新\n乙");

      separateHistory(harness);
      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });

      undo(harness.view);
      expect(harness.doc).toBe("甲\\\n新\n乙");
      expect(harness.selection.head).toBe(4);
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      expect(trackedProseHardBreaks(harness.state)).toHaveLength(1);
      expect(trackedProseHardBreaks(harness.state)[0]?.newline).toBe(2);

      redo(harness.view);
      expect(harness.doc).toBe("甲\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });
      expect(trackedProseHardBreaks(harness.state)).toEqual([]);

      // 在恢复的待输入边界上重输首字后再撤销：回到恢复后的待处理形态。
      separateHistory(harness);
      typeText(harness.view, "改");
      expect(harness.doc).toBe("甲\\\n改\n乙");
      undo(harness.view);
      expect(harness.doc).toBe("甲\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });
      redo(harness.view);
      expect(harness.doc).toBe("甲\\\n改\n乙");
    } finally {
      harness.destroy();
    }
  });

  it("undoing the cancel of a restored pending boundary restores the pending target", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      typeText(harness.view, "新");
      pressBackspace(harness.view);
      await settleSelectionGuard();
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });
      separateHistory(harness);
      pressBackspace(harness.view);
      expect(harness.doc).toBe("甲\n乙");
      expect(pendingProseHardBreak(harness.state)).toBeNull();
      undo(harness.view);
      expect(harness.doc).toBe("甲\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(2);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 1, paragraphFrom: 0 });
    } finally {
      harness.destroy();
    }
  });

  it("keeps newline identity mapped across edits before the marker", async () => {
    const harness = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(harness.view);
      await settleSelectionGuard();
      typeText(harness.view, "新");
      harness.view.dispatch({
        changes: { from: 0, insert: "X" },
        userEvent: "input.type",
      });
      expect(harness.doc).toBe("X甲\\\n新\n乙");
      expect(trackedProseHardBreaks(harness.state)[0]?.position).toBe(2);
      expect(trackedProseHardBreaks(harness.state)[0]?.newline).toBe(3);
      pressBackspace(harness.view);
      expect(harness.doc).toBe("X甲\n\n乙");
      await settleSelectionGuard();
      expect(harness.selection.head).toBe(3);
      expect(pendingProseHardBreak(harness.state)).toEqual({ newline: 2, paragraphFrom: 0 });
    } finally {
      harness.destroy();
    }
  });

  it("rejects cross-line deletion of the created newline or trailing LF", async () => {
    const created = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(created.view);
      await settleSelectionGuard();
      typeText(created.view, "新");
      created.view.dispatch({
        changes: { from: 2, to: 4 },
        selection: EditorSelection.cursor(2),
        userEvent: "delete.backward",
      });
      expect(created.doc).toBe("甲\\\n乙");
      expect(pendingProseHardBreak(created.state)).toBeNull();
      expect(trackedProseHardBreaks(created.state)[0]?.newline).toBeNull();
      created.view.dispatch({
        changes: { from: 3, to: 4 },
        selection: EditorSelection.cursor(3),
        userEvent: "delete.backward",
      });
      expect(created.doc).toBe("甲\n");
      expect(pendingProseHardBreak(created.state)).toBeNull();
      expect(trackedProseHardBreaks(created.state)).toEqual([]);
    } finally {
      created.destroy();
    }

    const trailing = mount("甲\n\n乙", { caret: 1 });
    try {
      pressShiftEnter(trailing.view);
      await settleSelectionGuard();
      typeText(trailing.view, "新");
      expect(trailing.doc).toBe("甲\\\n新\n\n乙");
      trailing.view.dispatch({
        changes: { from: 3, to: 5 },
        selection: EditorSelection.cursor(3),
        userEvent: "delete.backward",
      });
      expect(trailing.doc).toBe("甲\n\n乙");
      expect(pendingProseHardBreak(trailing.state)).toBeNull();
      expect(trackedProseHardBreaks(trailing.state)).toEqual([]);
    } finally {
      trailing.destroy();
    }
  });

  it("does not restore pending after a block transition, literal backslash, or normal text deletion", async () => {
    const block = mount("甲\n乙", { caret: 1 });
    try {
      pressShiftEnter(block.view);
      await settleSelectionGuard();
      typeText(block.view, "*");
      expect(block.doc).toBe("甲\\\n*\n乙");
      typeText(block.view, " x");
      expect(block.doc).toBe("甲\n* x\n乙");
      expect(trackedProseHardBreaks(block.state)).toEqual([]);
      expect(pendingProseHardBreak(block.state)).toBeNull();
      block.view.dispatch({
        changes: { from: 2, to: 5 },
        selection: EditorSelection.cursor(2),
        userEvent: "delete.backward",
      });
      expect(block.doc).toBe("甲\n\n乙");
      expect(pendingProseHardBreak(block.state)).toBeNull();
      expect(trackedProseHardBreaks(block.state)).toEqual([]);
    } finally {
      block.destroy();
    }

    const literal = mount("甲\\\n乙");
    try {
      pressBackspace(literal.view);
      expect(literal.doc).toBe("甲\\\n");
      expect(pendingProseHardBreak(literal.state)).toBeNull();
      expect(trackedProseHardBreaks(literal.state)).toEqual([]);
    } finally {
      literal.destroy();
    }
  });
});

describe("history depth accounting", () => {
  it("keeps the paragraph-end path at one extra history entry per key", () => {
    const harness = mount("A");
    try {
      const base = undoDepth(harness.state);
      pressShiftEnter(harness.view);
      harness.view.dispatch({
        annotations: [isolateHistory.of("full")],
        selection: EditorSelection.cursor(2),
        userEvent: "select",
      });
      expect(undoDepth(harness.state)).toBe(base + 1);
      typeText(harness.view, "B");
      // 键入事件被 isolateHistory 前的选区事务隔开，独立成一步。
      expect(undoDepth(harness.state)).toBe(base + 2);
      undo(harness.view);
      expect(harness.doc).toBe("A\n");
      undo(harness.view);
      expect(harness.doc).toBe("A");
    } finally {
      harness.destroy();
    }
  });
});
