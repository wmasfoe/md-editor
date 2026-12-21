// @vitest-environment jsdom
/**
 * 输入法组合收尾的硬换行回写回归。
 *
 * 复现的是用户真实截图同形的形状：同一段里连续按 Shift+Enter 再逐次上屏（IME 提交），
 * 期望源码保存为反斜杠 + 物理换行，而不是永久留下 `<br>`。
 *
 * 关键约束（都与产品契约对齐，改动时必须一起看）：
 * - 组合**进行中**不碰源码：待定 `<br>` 保持原样，避免打断输入法；
 * - 组合**结束后**才回写，且与收尾刷新同事务；
 * - 一次 Undo 回到该次上屏前的待定 `<br>`，一次 Redo 精确恢复反斜杠源码与正文；
 * - 连续空视觉行（`甲<br><br>`）保留安全的 `<br>`，不塌成一条反斜杠换行；
 * - 表格单元格、源码模式、旧文档里既有的 `<br>` 一律不动。
 */
import { history, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { lineBreakProjectionField } from "../../src/wysiwyg/projections/line-break-projection.ts";
import { hardBreakProtectionExtension } from "../../src/wysiwyg/editing/hard-break-protection.ts";
import { proseSplitStateField } from "../../src/wysiwyg/editing/prose-split.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  hardBreakSessionField,
  insertHardBreak,
} from "../../src/wysiwyg/editing/hard-break-commands.ts";
import {
  endWysiwygCompositionGuardEffect,
  refreshWysiwygProjectionEffect,
  startWysiwygCompositionGuardEffect,
} from "../../src/wysiwyg/state/types.ts";
import {
  compositionTagSlashExtension,
  getCompositionTagConversionSpec,
} from "../../src/wysiwyg/editing/hard-break-composition-tag.ts";

/** 与 renderer 的 `finishComposition` 同序：guard → 组合输入 → 收尾（回写 + 两项 effects）。 */
function createState(doc: string, at: number, mode: "wysiwyg" | "source" = "wysiwyg"): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(at),
    extensions: [
      history(),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      indentUnit.of("  "),
      editorModeField,
      createModeExtensions(mode),
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures([]),
      wysiwygProjectionField,
      lineBreakProjectionField,
      hardBreakSessionField,
      proseSplitStateField,
      hardBreakProtectionExtension,
      wysiwygChangeProtection,
      compositionTagSlashExtension,
    ],
  });
}

interface Harness {
  readonly state: () => EditorState;
  /** 派发一次事务（返回落地后的 state）。 */
  dispatch(spec: TransactionSpec): EditorState;
  /** 模拟 `compositionstart`：建立组合护栏。 */
  startComposition(): EditorState;
  /**
   * 模拟 IME 上屏。
   *
   * 真实浏览器里 CM6 第一条组合事务是 `input.type.compose.start`、后续才是
   * `input.type.compose`：前者不会与前一条事件合并，后者强制合并。历史行为完全依赖
   * 这个差别（一次撤销只退掉本次上屏，而不是连上一次 Shift+Enter 一起退），
   * 所以测试必须逐字复刻，不能只发一条 compose。
   */
  compose(
    text: string,
    options?: { readonly first?: boolean; readonly history?: boolean },
  ): EditorState;
  /** 模拟 `finishComposition`：回写（若成立）与两项收尾 effects 同事务。 */
  finishComposition(): EditorState;
  /** 模拟真实 Shift+Enter。 */
  shiftEnter(): EditorState;
  undo(): EditorState;
  redo(): EditorState;
}

function createHarness(initial: EditorState): Harness {
  let current = initial;
  const view = {
    get state() {
      return current;
    },
    composing: false,
    dispatch(spec: TransactionSpec) {
      current = current.update(spec).state;
    },
    focus() {},
  };
  const apply = (spec: TransactionSpec): EditorState => {
    current = current.update(spec).state;
    return current;
  };
  return {
    state: () => current,
    dispatch: apply,
    startComposition() {
      return apply({
        effects: startWysiwygCompositionGuardEffect.of(
          current.selection.ranges.map((range) => ({ from: range.from, to: range.to })),
        ),
      });
    },
    compose(text, options = {}) {
      const head = current.selection.main.head;
      return apply({
        changes: { from: head, insert: text },
        selection: EditorSelection.cursor(head + text.length),
        userEvent: options.first ? "input.type.compose.start" : "input.type.compose",
        ...(options.history === false ? { annotations: [Transaction.addToHistory.of(false)] } : {}),
      });
    },
    finishComposition() {
      const conversion = getCompositionTagConversionSpec(current);
      const guardEffects = [
        endWysiwygCompositionGuardEffect.of(null),
        refreshWysiwygProjectionEffect.of(null),
      ];
      return apply(
        conversion
          ? { ...conversion, effects: [...conversion.effects, ...guardEffects] }
          : { effects: guardEffects },
      );
    },
    shiftEnter() {
      insertHardBreak(view as never);
      return current;
    },
    undo() {
      undo({ state: current, dispatch: (transaction) => (current = transaction.state) });
      return current;
    },
    redo() {
      redo({ state: current, dispatch: (transaction) => (current = transaction.state) });
      return current;
    },
  };
}

/** 用户截图同形：`hello` + 两次「Shift+Enter 后 IME 上屏 hello」。 */
function commitShape(harness: Harness, word: string): void {
  for (let index = 0; index < 2; index += 1) {
    harness.shiftEnter();
    harness.startComposition();
    harness.compose(word, { first: true });
    harness.finishComposition();
  }
}

describe("hard break tag conversion at composition end", () => {
  it("converts each committed IME line into a backslash hard break", () => {
    // 前后各有段落，中间是同一段三行：正是用户截图里的形状。
    const doc = "world\n\nhell\n\nworkd\n\n";
    const harness = createHarness(createState(doc, doc.length));
    // 第一行 hello 是普通逐字键入（与截图一致），后面两行才是输入法上屏。
    harness.dispatch({
      changes: { from: doc.length, insert: "hello" },
      selection: EditorSelection.cursor(doc.length + 5),
      userEvent: "input.type",
    });
    commitShape(harness, "hello");

    // 上屏前的待定 `<br>` 全部换成反斜杠 + 物理换行，源码里不残留标签。
    expect(harness.state().doc.toString()).toBe(
      "world\n\nhell\n\nworkd\n\nhello\\\nhello\\\nhello",
    );
    // 会话条目与源码一致：后续键入/删除按同一种写法校验。
    expect(harness.state().field(hardBreakSessionField)).toMatchObject([
      { kind: "slash", expected: "\\\n" },
      { kind: "slash", expected: "\\\n" },
    ]);
  });

  it("keeps the pending tag while composing and only converts after composition end", () => {
    const harness = createHarness(createState("甲", 1));
    harness.shiftEnter();
    expect(harness.state().doc.toString()).toBe("甲<br>");

    harness.startComposition();
    harness.compose("hello", { first: true });
    // 组合进行中：源码保持待定标签，绝不打断输入法。
    expect(harness.state().doc.toString()).toBe("甲<br>hello");

    harness.finishComposition();
    expect(harness.state().doc.toString()).toBe("甲\\\nhello");
  });

  it("restores the pending tag with one undo and the slash source with one redo", () => {
    const harness = createHarness(createState("甲", 1));
    harness.shiftEnter();
    harness.startComposition();
    harness.compose("hello", { first: true });
    harness.finishComposition();
    expect(harness.state().doc.toString()).toBe("甲\\\nhello");

    // 上屏正文与回写属于同一历史步：一次撤销整体回到「该次上屏前的待定 <br>」，
    // 不是只退掉反斜杠、也不是退回空段。
    expect(harness.undo().doc.toString()).toBe("甲<br>");
    // 一次重做把正文与反斜杠源码一起精确恢复。
    expect(harness.redo().doc.toString()).toBe("甲\\\nhello");
  });

  it("keeps consecutive empty visual lines as safe tags instead of collapsing them", () => {
    // 连续两次 Shift+Enter 后上屏：两条相邻换行之间没有正文，反斜杠会塌成一条，
    // 必须保留安全的 `<br>`（初始任务指定的保守边界）。
    const harness = createHarness(createState("甲", 1));
    harness.shiftEnter();
    harness.shiftEnter();
    expect(harness.state().doc.toString()).toBe("甲<br><br>");

    harness.startComposition();
    harness.compose("新", { first: true });
    harness.finishComposition();
    expect(harness.state().doc.toString()).toBe("甲<br><br>新");
  });

  it("inherits paired escape backslash when converting a pending tag after backslash", () => {
    const BS = "\\";
    const harness = createHarness(createState(`C:${BS}`, 3));
    harness.shiftEnter();
    expect(harness.state().doc.toString()).toBe(`C:${BS.repeat(2)}<br>`);
    expect(harness.state().field(hardBreakSessionField)).toMatchObject([
      { kind: "tag", from: 4, to: 8, guard: 1 },
    ]);
    harness.startComposition();
    harness.compose("a", { first: true });
    harness.finishComposition();
    expect(harness.state().doc.toString()).toBe(`C:${BS.repeat(3)}\na`);
    expect(harness.state().field(hardBreakSessionField)).toMatchObject([
      { kind: "slash", expected: `${BS}\n`, guard: 1 },
    ]);
  });

  it("leaves documents, source mode and non-candidate compositions untouched", () => {
    // 打开既有文档：`<br>` 不在会话里，组合上屏不得改写它。
    const reopened = createHarness(createState("甲<br>", 5));
    reopened.startComposition();
    reopened.compose("乙", { first: true });
    reopened.finishComposition();
    expect(reopened.state().doc.toString()).toBe("甲<br>乙");

    // 源码模式：会话条目本就清空，收尾也不做任何回写。
    const source = createHarness(createState("甲<br>", 5, "source"));
    source.startComposition();
    source.compose("乙", { first: true });
    source.finishComposition();
    expect(source.state().doc.toString()).toBe("甲<br>乙");

    // 组合不在标签后面（普通正文中间）：没有候选，行为完全不变。
    const ordinary = createHarness(createState("甲乙", 1));
    ordinary.startComposition();
    ordinary.compose("丙", { first: true });
    ordinary.finishComposition();
    expect(ordinary.state().doc.toString()).toBe("甲丙乙");
  });

  it("does not convert when the composition was cancelled without committing text", () => {
    const harness = createHarness(createState("甲", 1));
    harness.shiftEnter();
    harness.startComposition();
    // 空提交（用户按 Esc 取消组合）：没有任何正文上屏。
    harness.finishComposition();
    expect(harness.state().doc.toString()).toBe("甲<br>");
  });

  it("refuses to convert when the composition changed something outside its own text", () => {
    // 组合期间文档在别处被改动（外部编辑/协作）：候选失效，保持待定标签。
    const harness = createHarness(createState("甲", 1));
    harness.shiftEnter();
    harness.startComposition();
    harness.compose("乙", { first: true });
    harness.dispatch({ changes: { from: 0, insert: "前" }, userEvent: "input.type.compose" });
    harness.finishComposition();
    expect(harness.state().doc.toString()).toBe("前甲<br>乙");
  });

  it("refuses to convert a composition transaction that was excluded from history", () => {
    // 不进历史的组合变更：收尾回写会进历史，接在它后面会让撤销跳过这次输入，
    // 因此必须在候选阶段就拒绝，保持待定 `<br>`。
    const harness = createHarness(createState("甲", 1));
    harness.shiftEnter();
    harness.startComposition();
    harness.compose("乙", { first: true, history: false });
    harness.finishComposition();
    expect(harness.state().doc.toString()).toBe("甲<br>乙");
  });
});
