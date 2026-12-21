/**
 * @file paragraph-separator-vertical.test.ts
 * @description 正文段落分隔投影下的垂直方向键跨段移动（含 Shift 扩选）。
 *
 * 覆盖：结构判定纯函数、像素水平列对齐（不等宽中英文）、长段落软换行、
 * 刻意保留多空行、源码模式 / 无分隔行 / 组合输入门控、多光标与选区扩展语义、
 * 以及派发事务的选区 / goalColumn / 历史注解契约。
 */
import { history } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  Transaction,
  type SelectionRange,
  type TransactionSpec,
} from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import {
  containerExitParagraphField,
  proseSplitStateField,
} from "../../src/wysiwyg/editing/prose-split.ts";
import {
  containerContinuationMarkerField,
  containerExitRestoreField,
} from "../../src/wysiwyg/editing/container-exit.ts";
import {
  moveAcrossParagraphSeparators,
  paragraphSeparatorField,
  verticalSeparatorStep,
} from "../../src/wysiwyg/projections/paragraph-separator-projection.ts";

interface FakeGeometryOptions {
  /** 每条逻辑行按固定字符数软换行的宽度（模拟窄容器自动折行）。 */
  readonly softWrapLength?: number;
  /** 字符像素宽度函数；缺省等宽 10px（用于模拟中英文不等宽）。 */
  readonly charWidth?: (char: string) => number;
}

const ROW_HEIGHT = 20;
const TEXT_START_X = 40;
const DEFAULT_CHAR_WIDTH = 10;

/** 模拟中英文不等宽：CJK 字符 20px，ASCII 10px。 */
const cjkCharWidth = (char: string) => (char.charCodeAt(0) > 0x2e80 ? 20 : 10);

function createState(
  doc: string,
  selection: EditorSelection | SelectionRange = EditorSelection.cursor(0),
  mode: "wysiwyg" | "source" = "wysiwyg",
): EditorState {
  return EditorState.create({
    doc,
    selection,
    extensions: [
      history(),
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      indentUnit.of("  "),
      editorModeField,
      createModeExtensions(mode),
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures(["blocks"]),
      wysiwygProjectionField,
      proseSplitStateField,
      containerExitParagraphField,
      paragraphSeparatorField,
      containerExitRestoreField,
      containerContinuationMarkerField,
      wysiwygChangeProtection,
    ],
  });
}

/**
 * 轻量假视图：提供真实 `EditorState` 与确定性几何映射（行高 20px、等宽/不等宽字符、
 * 可选软换行），并忠实复刻 CM6 原生 `moveVertically` + `skipAtoms` 的关键行为
 * （落到分隔空行后被原子范围推走并丢弃 goalColumn）。
 */
function createFakeView(
  state: EditorState,
  options: FakeGeometryOptions = {},
): {
  readonly view: EditorView;
  readonly state: () => EditorState;
  readonly transactions: () => readonly Transaction[];
  readonly setState: (next: EditorState) => void;
  readonly setComposing: (value: boolean) => void;
} {
  let current = state;
  let composing = false;
  const transactions: Transaction[] = [];
  const wrapLength = options.softWrapLength;
  const widthOf = options.charWidth ?? (() => DEFAULT_CHAR_WIDTH);

  const measure = (line: { readonly text: string }, fromOffset: number, toOffset: number) => {
    let width = 0;
    for (let index = fromOffset; index < toOffset; index += 1) {
      width += widthOf(line.text[index] ?? "");
    }
    return width;
  };

  const visualRowCount = (line: { readonly text: string }) =>
    wrapLength ? Math.max(1, Math.ceil(line.text.length / wrapLength)) : 1;

  const rowOfOffset = (line: { readonly text: string }, offset: number) => {
    if (!wrapLength) {
      return 0;
    }
    const rows = visualRowCount(line);
    if (line.text.length === 0) {
      return 0;
    }
    return Math.min(Math.floor(offset / wrapLength), rows - 1);
  };

  const baseRowOfLine = (lineNumber: number) => {
    let base = 0;
    for (let number = 1; number < lineNumber; number += 1) {
      base += visualRowCount(current.doc.line(number));
    }
    return base;
  };

  const xAt = (line: { readonly text: string; readonly from: number }, offset: number) => {
    if (!wrapLength) {
      return TEXT_START_X + measure(line, 0, offset);
    }
    const row = rowOfOffset(line, offset);
    const rowStart = row * wrapLength;
    return TEXT_START_X + measure(line, rowStart, offset);
  };

  const coordsAtPos = (pos: number, _side?: number) => {
    const line = current.doc.lineAt(pos);
    const offset = pos - line.from;
    const top = (baseRowOfLine(line.number) + rowOfOffset(line, offset)) * ROW_HEIGHT;
    const x = xAt(line, offset);
    return { left: x, right: x, top, bottom: top + ROW_HEIGHT };
  };

  const posInRow = (
    line: { readonly from: number; readonly text: string },
    row: number,
    x: number,
  ) => {
    if (line.text.length === 0) {
      return line.from;
    }
    const rowStart = wrapLength ? row * wrapLength : 0;
    const rowEnd = wrapLength
      ? Math.min(line.text.length, rowStart + wrapLength)
      : line.text.length;
    let bestOffset = rowStart;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let offset = rowStart; offset <= rowEnd; offset += 1) {
      const distance = Math.abs(xAt(line, offset) - x);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestOffset = offset;
      }
    }
    return line.from + bestOffset;
  };

  const posAndSideAtCoords = (coords: { readonly x: number; readonly y: number }) => {
    const doc = current.doc;
    const totalRows = baseRowOfLine(doc.lines) + visualRowCount(doc.line(doc.lines));
    const rowIndex = Math.max(0, Math.min(totalRows - 1, Math.floor(coords.y / ROW_HEIGHT)));
    for (let number = 1; number <= doc.lines; number += 1) {
      const line = doc.line(number);
      const base = baseRowOfLine(number);
      const rows = visualRowCount(line);
      if (rowIndex >= base && rowIndex < base + rows) {
        return { pos: posInRow(line, rowIndex - base, coords.x), assoc: 1 as const };
      }
    }
    return { pos: doc.length, assoc: 1 as const };
  };

  const separatorStarts = () =>
    new Set(current.field(paragraphSeparatorField, false)?.separatorStarts ?? []);

  const moveVertically = (range: SelectionRange, forward: boolean): SelectionRange => {
    const doc = current.doc;
    if (forward && range.head === doc.length) {
      return EditorSelection.cursor(range.head);
    }
    if (!forward && range.head === 0) {
      return EditorSelection.cursor(range.head);
    }
    const startLine = doc.lineAt(range.head);
    const startOffset = range.head - startLine.from;
    const goal = range.goalColumn ?? xAt(startLine, startOffset) - TEXT_START_X;
    // contentRect.left 为 0，goalColumn 已是绝对像素 x。
    const goalX = goal;
    const rows = visualRowCount(startLine);
    const startRow = rowOfOffset(startLine, startOffset);
    if (forward && startRow < rows - 1) {
      return EditorSelection.cursor(posInRow(startLine, startRow + 1, goalX), 1, undefined, goal);
    }
    if (!forward && startRow > 0) {
      return EditorSelection.cursor(posInRow(startLine, startRow - 1, goalX), 1, undefined, goal);
    }
    const targetNumber = forward ? startLine.number + 1 : startLine.number - 1;
    if (targetNumber < 1 || targetNumber > doc.lines) {
      return EditorSelection.cursor(range.head);
    }
    const targetLine = doc.line(targetNumber);
    const targetRow = forward ? 0 : visualRowCount(targetLine) - 1;
    const candidate = posInRow(targetLine, targetRow, goalX);
    const separators = separatorStarts();
    for (const start of separators) {
      const separatorLine = doc.lineAt(start);
      const from = Math.max(0, separatorLine.from - 1);
      const to = Math.min(doc.length, separatorLine.to + 1);
      if (candidate > from && candidate < to) {
        // 复刻 skipAtoms：推到原子边界并丢弃 goalColumn。
        const pushed = forward ? to : from;
        return EditorSelection.cursor(pushed, forward ? -1 : 1);
      }
    }
    return EditorSelection.cursor(candidate, 1, undefined, goal);
  };

  const fakeView = {
    get state() {
      return current;
    },
    get composing() {
      return composing;
    },
    contentDOM: {
      getBoundingClientRect: () => ({
        left: 0,
        right: 500,
        top: 0,
        bottom: 1000,
        width: 500,
        height: 1000,
      }),
    },
    coordsAtPos,
    posAndSideAtCoords,
    lineBlockAt(pos: number) {
      const line = current.doc.lineAt(pos);
      return { from: line.from, to: line.to };
    },
    defaultCharacterWidth: DEFAULT_CHAR_WIDTH,
    moveVertically,
    dispatch(spec: Transaction | TransactionSpec) {
      const transaction =
        spec instanceof Object && "startState" in spec
          ? (spec as Transaction)
          : current.update(spec as TransactionSpec);
      current = transaction.state;
      transactions.push(transaction);
    },
    focus() {},
  } as unknown as EditorView;

  return {
    view: fakeView,
    state: () => current,
    transactions: () => transactions,
    setState: (next) => {
      current = next;
    },
    setComposing: (value) => {
      composing = value;
    },
  };
}

function selectionState(
  harness: ReturnType<typeof createFakeView>,
  selection: SelectionRange,
): void {
  // TransactionSpec.selection 传入裸 SelectionRange 会经 EditorSelection.single 丢弃
  // goalColumn；包成 EditorSelection 才能保留完整选区契约。
  harness.setState(
    harness.state().update({ selection: EditorSelection.create([selection]) }).state,
  );
}

function mainRange(harness: ReturnType<typeof createFakeView>): SelectionRange {
  return harness.state().selection.main;
}

function run(
  harness: ReturnType<typeof createFakeView>,
  forward: boolean,
  extend = false,
): boolean {
  return moveAcrossParagraphSeparators(harness.view, forward, extend);
}

describe("verticalSeparatorStep 结构判定", () => {
  const separators = (doc: string) => {
    const state = createState(doc);
    return new Set(state.field(paragraphSeparatorField).separatorStarts);
  };

  it("向下：起始行下一行是分隔行时目标为下一段首行", () => {
    const doc = createState("123\n\n456").doc;
    const step = verticalSeparatorStep(doc, separators("123\n\n456"), 1, true);
    expect(step?.separatorLine.number).toBe(2);
    expect(step?.targetLine.number).toBe(3);
  });

  it("向上：起始行上一行是分隔行时目标为分隔行上方一行", () => {
    const doc = createState("123\n\n456").doc;
    const step = verticalSeparatorStep(doc, separators("123\n\n456"), 3, false);
    expect(step?.separatorLine.number).toBe(2);
    expect(step?.targetLine.number).toBe(1);
  });

  it("多空行时只有紧邻下一段的最后一个空行是分隔行", () => {
    const doc = createState("123\n\n\n456").doc;
    const starts = separators("123\n\n\n456");
    expect([...starts]).toEqual([doc.line(3).from]);
    // 从上一段向下：下一行是普通空行，不跨越。
    expect(verticalSeparatorStep(doc, starts, 1, true)).toBeNull();
    // 从普通空行向下：下一行是分隔行，目标为下一段。
    expect(verticalSeparatorStep(doc, starts, 2, true)).toMatchObject({
      separatorLine: { number: 3 },
      targetLine: { number: 4 },
    });
    // 从下一段向上：先落回可停靠普通空行。
    expect(verticalSeparatorStep(doc, starts, 4, false)).toMatchObject({
      separatorLine: { number: 3 },
      targetLine: { number: 2 },
    });
  });

  it("不相邻或越界返回 null", () => {
    const doc = createState("123\n\n456").doc;
    const starts = separators("123\n\n456");
    expect(verticalSeparatorStep(doc, starts, 1, false)).toBeNull();
    expect(verticalSeparatorStep(doc, starts, 3, true)).toBeNull();
  });
});

describe("正文段落分隔垂直方向键跨段移动", () => {
  it("门控：源码模式 / 无分隔行 / 组合输入直接返回 false 且不派发事务", () => {
    const sourceHarness = createFakeView(
      createState("123\n\n456", EditorSelection.cursor(3), "source"),
    );
    expect(run(sourceHarness, true)).toBe(false);
    expect(sourceHarness.transactions()).toHaveLength(0);

    const plainHarness = createFakeView(createState("abc\ndef", EditorSelection.cursor(3)));
    expect(run(plainHarness, true)).toBe(false);
    expect(plainHarness.transactions()).toHaveLength(0);

    const composingHarness = createFakeView(createState("123\n\n456", EditorSelection.cursor(3)));
    composingHarness.setComposing(true);
    expect(run(composingHarness, true)).toBe(false);
    expect(composingHarness.transactions()).toHaveLength(0);
  });

  it("123| 按 ArrowDown 落到 456|（保留水平 goalColumn，而非被原子范围推到行首）", () => {
    const harness = createFakeView(createState("123\n\n456\n\n7", EditorSelection.cursor(3)));
    expect(run(harness, true)).toBe(true);
    const range = mainRange(harness);
    expect(range.head).toBe(8);
    expect(range.goalColumn).toBe(TEXT_START_X + 3 * DEFAULT_CHAR_WIDTH);
    const transaction = harness.transactions()[0];
    expect(transaction.isUserEvent("select")).toBe(true);
    expect(transaction.annotation(Transaction.addToHistory)).toBe(false);
  });

  it("连续上下移动保持 goalColumn：3 → 8 → 11 → 8 → 3", () => {
    const harness = createFakeView(createState("123\n\n456\n\n7", EditorSelection.cursor(3)));
    expect(run(harness, true)).toBe(true);
    expect(mainRange(harness).head).toBe(8);
    expect(run(harness, true)).toBe(true);
    expect(mainRange(harness).head).toBe(11);
    expect(run(harness, false)).toBe(true);
    expect(mainRange(harness).head).toBe(8);
    expect(run(harness, false)).toBe(true);
    expect(mainRange(harness).head).toBe(3);
  });

  it("|456 行首按 ArrowUp 落到 |123 行首（不是 123 行尾）", () => {
    const harness = createFakeView(createState("123\n\n456\n\n7", EditorSelection.cursor(5)));
    expect(run(harness, false)).toBe(true);
    expect(mainRange(harness).head).toBe(0);
  });

  it("1|23 中间按 ArrowDown 落到 4|56", () => {
    const harness = createFakeView(createState("123\n\n456\n\n7", EditorSelection.cursor(1)));
    expect(run(harness, true)).toBe(true);
    expect(mainRange(harness).head).toBe(6);
  });

  it("中英文不等宽按像素水平位置对齐，而不是按字符下标平移", () => {
    const harness = createFakeView(
      createState("中文测试\n\nabcdefghij", EditorSelection.cursor(4)),
      {
        charWidth: cjkCharWidth,
      },
    );
    // 行尾 x = 40 + 4 * 20 = 120；目标行等宽 10px → 最近边界为行内偏移 8（非按字符数 4）。
    expect(run(harness, true)).toBe(true);
    const range = mainRange(harness);
    expect(range.head).toBe(harness.state().doc.line(3).from + 8);
    expect(range.goalColumn).toBe(120);
    expect(run(harness, false)).toBe(true);
    expect(mainRange(harness).head).toBe(4);
  });

  it("长段落软换行：跨段落到下一段首条视觉行 / 上一段末条视觉行", () => {
    const lineA = "甲".repeat(25);
    const lineB = "乙".repeat(25);
    const doc = `${lineA}\n\n${lineB}`;
    const state = createState(doc, EditorSelection.cursor(22));
    const harness = createFakeView(state, { softWrapLength: 10 });
    // 第一段 3 条视觉行（偏移 20..25 在最后一条），落点应在第二段第一条视觉行。
    expect(run(harness, true)).toBe(true);
    const down = mainRange(harness);
    expect(down.head).toBe(state.doc.line(3).from + 2);
    // 从第二段第一条视觉行向上：回到第一段最后一条视觉行。
    expect(run(harness, false)).toBe(true);
    const up = mainRange(harness);
    expect(up.head).toBe(22);
  });

  it("同一逻辑行内软换行移动不接管（交回原生）", () => {
    const doc = `${"甲".repeat(25)}\n\n${"乙".repeat(25)}`;
    const state = createState(doc, EditorSelection.cursor(3));
    const harness = createFakeView(state, { softWrapLength: 10 });
    expect(run(harness, true)).toBe(false);
    expect(harness.transactions()).toHaveLength(0);
  });

  it("刻意保留多空行：先停在普通空行，再跨过压缩分隔行到下一段对应列", () => {
    const harness = createFakeView(createState("123\n\n\n456", EditorSelection.cursor(3)));
    // 从 123 向下：下一行是普通空行，不接管（原生会停靠）。
    expect(run(harness, true)).toBe(false);
    // 模拟原生已停在普通空行（偏移 4）。
    selectionState(harness, EditorSelection.cursor(4, 0, undefined, TEXT_START_X + 30));
    expect(run(harness, true)).toBe(true);
    expect(mainRange(harness).head).toBe(9);
    // 从 456 向上：先回到可停靠普通空行。
    expect(run(harness, false)).toBe(true);
    expect(mainRange(harness).head).toBe(4);
  });

  it("Shift 扩选：锚点保持不动，head 落到垂直对齐位置", () => {
    const harness = createFakeView(createState("123\n\n456\n\n7", EditorSelection.cursor(3)));
    expect(run(harness, true, true)).toBe(true);
    expect(mainRange(harness).anchor).toBe(3);
    expect(mainRange(harness).head).toBe(8);
    expect(run(harness, true, true)).toBe(true);
    expect(mainRange(harness).anchor).toBe(3);
    expect(mainRange(harness).head).toBe(11);
    expect(run(harness, false, true)).toBe(true);
    expect(mainRange(harness).anchor).toBe(3);
    expect(mainRange(harness).head).toBe(8);

    // 从下一段行尾向上扩选：head 落到上一段对齐列。
    selectionState(harness, EditorSelection.cursor(8));
    expect(run(harness, false, true)).toBe(true);
    expect(mainRange(harness).anchor).toBe(8);
    expect(mainRange(harness).head).toBe(3);
  });

  it("非扩展方向键落在非空选区上不接管（保留原生折叠语义）", () => {
    const harness = createFakeView(createState("123\n\n456", EditorSelection.range(3, 5)));
    expect(run(harness, true)).toBe(false);
    expect(harness.transactions()).toHaveLength(0);
  });

  it("多光标：全部跨越分隔行时逐 range 对齐，混合场景保留未跨段 range 的原生结果", () => {
    const both = createFakeView(
      createState(
        "123\n\n456\n\n7",
        EditorSelection.create([EditorSelection.cursor(3), EditorSelection.cursor(8)], 0),
      ),
    );
    expect(run(both, true)).toBe(true);
    expect(both.state().selection.ranges.map((range) => range.head)).toEqual([8, 11]);

    const mixed = createFakeView(
      createState(
        "123\n\n456\n\n7",
        EditorSelection.create([EditorSelection.cursor(3), EditorSelection.cursor(11)], 0),
      ),
    );
    expect(run(mixed, true)).toBe(true);
    expect(mixed.state().selection.ranges.map((range) => range.head)).toEqual([8, 11]);
  });

  it("ASCII 空格分隔行同样按像素列对齐", () => {
    const harness = createFakeView(createState("123\n  \n456", EditorSelection.cursor(3)));
    expect(run(harness, true)).toBe(true);
    expect(mainRange(harness).head).toBe(harness.state().doc.line(3).to);
  });

  it("字段 provide 挂载四个垂直方向键位（ArrowUp/ArrowDown 及 Shift 扩选）", () => {
    const state = createState("123\n\n456");
    const chords = state
      .facet(keymap)
      .flat()
      .map((binding) => binding.key);
    expect(chords).toContain("ArrowDown");
    expect(chords).toContain("ArrowUp");
    expect(chords).toContain("Shift-ArrowDown");
    expect(chords).toContain("Shift-ArrowUp");
  });
});

describe("多行引用内空分隔行 `>` 的垂直跨行", () => {
  const QUOTE_DOC = "> 第一段\n>\n> 第二段";

  it("结构判定：只把引用内夹在正文之间的纯空 `>` 行作为分隔行", () => {
    const state = createState(QUOTE_DOC);
    const separator = state.doc.line(2);
    expect([...new Set(state.field(paragraphSeparatorField).separatorStarts)]).toEqual([
      separator.from,
    ]);
    // 刚生成的新段空 `> ` 行上方空分隔行同样计入；引用下方真正空行不计入。
    const fresh = createState("> 第一段\n>\n> ");
    expect([...new Set(fresh.field(paragraphSeparatorField).separatorStarts)]).toEqual([
      fresh.doc.line(2).from,
    ]);
    const belowBoundary = createState("> 引用\n\n正文");
    expect(belowBoundary.field(paragraphSeparatorField).separatorStarts).toEqual([]);
  });

  it("ArrowDown 从第一段跨过分隔行 `>` 落到第二段对应列；ArrowUp 返回上一段", () => {
    const firstLineEnd = QUOTE_DOC.indexOf("第一段") + "第一段".length;
    const state = createState(QUOTE_DOC, EditorSelection.cursor(firstLineEnd));
    const harness = createFakeView(state);
    expect(run(harness, true)).toBe(true);
    const downHead = mainRange(harness).head;
    expect(harness.state().doc.lineAt(downHead).number).toBe(3);
    // 目标落在引用正文内容区内（不落在隐藏的 `> ` 前缀里）。
    expect(downHead).toBeGreaterThanOrEqual(state.doc.line(3).from + 2);
    expect(downHead).toBeLessThanOrEqual(state.doc.line(3).to);

    expect(run(harness, false)).toBe(true);
    const upHead = mainRange(harness).head;
    expect(harness.state().doc.lineAt(upHead).number).toBe(1);
    expect(upHead).toBe(firstLineEnd);
  });

  it("Shift 扩选跨过引用分隔行保留锚点与目标列", () => {
    const firstLineEnd = QUOTE_DOC.indexOf("第一段") + "第一段".length;
    const state = createState(QUOTE_DOC, EditorSelection.cursor(firstLineEnd));
    const harness = createFakeView(state);
    expect(run(harness, true, true)).toBe(true);
    const range = mainRange(harness);
    expect(range.anchor).toBe(firstLineEnd);
    expect(harness.state().doc.lineAt(range.head).number).toBe(3);
  });
});
