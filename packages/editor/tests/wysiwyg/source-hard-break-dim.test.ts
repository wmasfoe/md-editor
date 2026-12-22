/**
 * @file source-hard-break-dim.test.ts
 * @description 源码模式硬换行行尾反斜杠弱化投影的边界与状态更新契约。
 *
 * 覆盖三层：
 * 1. **正例**：单反斜杠 + 换行（LF / CRLF）、连续多行、引用 / 列表 / 强调容器内，
 *    只在反斜杠那一个字符上挂 `cm-md-source-hard-break-backslash`；
 * 2. **负例**：所见即所得模式、双空格硬换行、行内 `<br>`、偶数字面转义、ATX 标题末尾、
 *    文末无换行、代码块 / 行内代码、容器结束后的字面反斜杠 —— 一律零装饰；
 * 3. **状态更新**：仅选区变化返回同一状态引用、模式切换、IME 组合期间只 map、
 *    `refreshWysiwygProjectionEffect` 后全量重建，以及字段不提供 `atomicRanges`。
 *
 * 断言只读 StateField 与 `provide` 返回值，不依赖 DOM 与主题变量。
 */
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { EditorView, type DecorationSet } from "@codemirror/view";
import { beforeAll, describe, expect, it } from "vitest";
import { preloadOptionalModules } from "../../src/module-loader.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField, mdxModeFacet } from "../../src/markdown/range-index.ts";
import { createModeExtensions, editorModeField, setEditorModeEffect } from "../../src/mode.ts";
import {
  createSourceHardBreakDimExtensions,
  SOURCE_HARD_BREAK_BACKSLASH_CLASS,
  sourceHardBreakDimField,
} from "../../src/wysiwyg/projections/source-hard-break-dim.ts";
import { refreshWysiwygProjectionEffect } from "../../src/wysiwyg/state/types.ts";

interface DecorationInfo {
  readonly from: number;
  readonly to: number;
  readonly classes: string;
}

function createState(
  doc: string,
  options: { readonly source?: boolean; readonly mdxMode?: boolean } = {},
): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      editorModeField,
      createModeExtensions(options.source === false ? "wysiwyg" : "source"),
      markdownRangeIndexField,
      mdxModeFacet.of(options.mdxMode ?? false),
      createSourceHardBreakDimExtensions(),
    ],
  });
}

/** 把装饰集摊平成可比较的纯数据（类名从 `spec.class` 取）。 */
function specs(set: DecorationSet, length: number): readonly DecorationInfo[] {
  const out: DecorationInfo[] = [];
  set.between(0, length, (from, to, value) => {
    out.push({ from, to, classes: String(value.spec.class ?? "") });
  });
  return out;
}

function dimmed(
  doc: string,
  options: { readonly source?: boolean; readonly mdxMode?: boolean } = {},
) {
  const state = createState(doc, options);
  const projection = state.field(sourceHardBreakDimField);
  const decorations = specs(projection.decorations, state.doc.length);
  return {
    state,
    decorations,
    /** 被弱化的源码文本（便于直观看清是哪一段命中了）。 */
    texts: decorations.map((decoration) => state.sliceDoc(decoration.from, decoration.to)),
    /** 被弱化的字符起点。 */
    starts: decorations.map((decoration) => decoration.from),
  };
}

beforeAll(async () => {
  await preloadOptionalModules();
});

describe("源码模式硬换行反斜杠弱化：正例", () => {
  it("正文单行硬换行：只弱化行尾那一个反斜杠", () => {
    const result = dimmed("hello\\\nworld");
    expect(result.decorations).toEqual([
      { from: 5, to: 6, classes: SOURCE_HARD_BREAK_BACKSLASH_CLASS },
    ]);
    expect(result.texts).toEqual(["\\"]);
  });

  it("连续三行硬换行：每行行尾的反斜杠各自命中", () => {
    // "hello\\\nhello\\\nhello" —— 第 6 与第 13 个字符是反斜杠。
    const result = dimmed("hello\\\nhello\\\nhello");
    expect(result.starts).toEqual([5, 12]);
    expect(result.decorations.map((decoration) => decoration.to)).toEqual([6, 13]);
    expect(result.texts).toEqual(["\\", "\\"]);
  });

  it("CRLF 硬换行：只弱化反斜杠，不吞掉 \\r", () => {
    // CodeMirror 的文档模型统一使用 LF，输入里的 CRLF 会被规范化；
    // 这里仍然以 CRLF 原文建文档，锁死“不把换行字符算进标记范围”的边界计算。
    const result = dimmed("hello\\\r\nworld");
    expect(result.decorations).toEqual([
      { from: 5, to: 6, classes: SOURCE_HARD_BREAK_BACKSLASH_CLASS },
    ]);
  });

  it("引用块内硬换行：只弱化反斜杠，不动 `> ` 前缀", () => {
    const result = dimmed("> 甲\\\n> 乙");
    expect(result.texts).toEqual(["\\"]);
    expect(result.starts).toEqual([3]);
  });

  it("列表项内硬换行：只弱化反斜杠，不动续行缩进", () => {
    const result = dimmed("- 甲\\\n  乙");
    expect(result.texts).toEqual(["\\"]);
    expect(result.starts).toEqual([3]);
  });

  it("强调内硬换行：只弱化反斜杠，不动 `*` 标记", () => {
    const result = dimmed("*甲\\\n乙*");
    expect(result.texts).toEqual(["\\"]);
    expect(result.starts).toEqual([2]);
  });

  it("防转义保护空格场景：只弱化最后一个硬换行反斜杠", () => {
    // "甲\\ \\\n乙"：字面反斜杠 + 保护空格 + 硬换行反斜杠。
    // 只有最后的硬换行反斜杠是语法标记，前面的是正文。
    const result = dimmed("甲\\ \\\n乙");
    expect(result.texts).toEqual(["\\"]);
    expect(result.starts).toEqual([3]);
    // 第 1 个字符（字面反斜杠）与保护空格都不能被弱化。
    expect(result.starts).not.toContain(1);
  });
});

describe("源码模式硬换行反斜杠弱化：负例（零装饰）", () => {
  it("所见即所得模式不产生任何弱化", () => {
    expect(dimmed("hello\\\nworld", { source: false }).decorations).toEqual([]);
  });

  it("双空格硬换行不是反斜杠标记，零装饰", () => {
    expect(dimmed("甲  \n乙").decorations).toEqual([]);
  });

  it("行内 `<br>` 不是硬换行反斜杠，零装饰", () => {
    expect(dimmed("甲<br>乙").decorations).toEqual([]);
  });

  it("偶数字面转义（两个连续反斜杠）不是硬换行，零装饰", () => {
    expect(dimmed("甲\\\\\n乙").decorations).toEqual([]);
  });

  it("ATX 标题末尾的反斜杠不是硬换行，零装饰", () => {
    expect(dimmed("# 标题\\\n正文").decorations).toEqual([]);
  });

  it("文末无换行的单反斜杠不是硬换行，零装饰", () => {
    expect(dimmed("hello\\").decorations).toEqual([]);
  });

  it("围栏代码块内的行尾反斜杠不弱化", () => {
    expect(dimmed("```\ncode\\\n```").decorations).toEqual([]);
  });

  it("行内代码内的行尾反斜杠不弱化", () => {
    expect(dimmed("`a\\`\n乙").decorations).toEqual([]);
  });

  it("容器结束后的字面反斜杠不弱化", () => {
    // "- 甲\\\n<br>"：列表在换行处结束，紧随的 `<br>` 是独立块，
    // 该反斜杠是字面内容而非硬换行标记（复用 isEffectiveHardBreakRecord 口径）。
    const result = dimmed("- 甲\\\n<br>");
    // 非空断言：语法树确实给出了 HardBreak 记录（否则本用例测不到边界判定）。
    expect(
      result.state
        .field(markdownRangeIndexField)
        .records.filter((record) => record.nodeName === "HardBreak"),
    ).toHaveLength(1);
    expect(result.decorations).toEqual([]);
  });
});

describe("源码模式硬换行反斜杠弱化：状态更新", () => {
  it("仅选区/光标变化时返回同一状态引用（不重建）", () => {
    const state = createState("hello\\\nworld");
    const before = state.field(sourceHardBreakDimField);
    const next = state.update({ selection: EditorSelection.cursor(3) }).state;
    expect(next.field(sourceHardBreakDimField)).toBe(before);
  });

  it("wysiwyg ↔ source 模式切换正确切换装饰", () => {
    const wysiwyg = createState("hello\\\nworld", { source: false });
    expect(wysiwyg.field(sourceHardBreakDimField).decorations.size).toBe(0);

    const toSource = wysiwyg.update({
      effects: setEditorModeEffect.of("source"),
    }).state;
    expect(specs(toSource.field(sourceHardBreakDimField).decorations, toSource.doc.length)).toEqual(
      [{ from: 5, to: 6, classes: SOURCE_HARD_BREAK_BACKSLASH_CLASS }],
    );

    const backToWysiwyg = toSource.update({
      effects: setEditorModeEffect.of("wysiwyg"),
    }).state;
    expect(backToWysiwyg.field(sourceHardBreakDimField).decorations.size).toBe(0);
  });

  it("IME 组合输入期间只 map 装饰，refreshWysiwygProjectionEffect 后全量重建", () => {
    const state = createState("hello\\\nworld");
    const before = state.field(sourceHardBreakDimField);
    expect(specs(before.decorations, state.doc.length)).toEqual([
      { from: 5, to: 6, classes: SOURCE_HARD_BREAK_BACKSLASH_CLASS },
    ]);

    // 在文档开头插入组合输入字符：装饰必须跟着文档位移一起右移。
    const composed = state.update({
      changes: { from: 0, insert: "中" },
      selection: EditorSelection.cursor(1),
      userEvent: "input.type.compose",
      annotations: Transaction.addToHistory.of(false),
    }).state;
    const mapped = composed.field(sourceHardBreakDimField);
    expect(mapped).not.toBe(before);
    expect(specs(mapped.decorations, composed.doc.length)).toEqual([
      { from: 6, to: 7, classes: SOURCE_HARD_BREAK_BACKSLASH_CLASS },
    ]);

    // compositionend：渲染层派发 refresh effect 的空事务 → 全量重建一次。
    const refreshedState = composed.update({
      effects: refreshWysiwygProjectionEffect.of(null),
      annotations: Transaction.addToHistory.of(false),
    }).state;
    const refreshed = refreshedState.field(sourceHardBreakDimField);
    expect(refreshed).not.toBe(mapped);
    expect(specs(refreshed.decorations, refreshedState.doc.length)).toEqual([
      { from: 6, to: 7, classes: SOURCE_HARD_BREAK_BACKSLASH_CLASS },
    ]);
  });

  it("非组合输入的文档变更走全量重建", () => {
    const state = createState("hello\\\nworld");
    const typed = state.update({
      changes: { from: 0, insert: "x" },
      selection: EditorSelection.cursor(1),
      userEvent: "input.type",
    }).state;
    expect(specs(typed.field(sourceHardBreakDimField).decorations, typed.doc.length)).toEqual([
      { from: 6, to: 7, classes: SOURCE_HARD_BREAK_BACKSLASH_CLASS },
    ]);
  });
});

describe("源码模式硬换行反斜杠弱化：纯视觉契约", () => {
  it("字段不注入任何 atomicRanges", () => {
    const state = createState("hello\\\nworld");
    // 通过 CodeMirror 的 facet 直接看 provide 结果：decorations 有提供者，
    // atomicRanges 必须为空（本投影是纯视觉弱化，不得改变光标/选区语义）。
    const decorations = state.facet(EditorView.decorations);
    const atomicRanges = state.facet(EditorView.atomicRanges);
    expect(Array.isArray(decorations) ? decorations.length : 0).toBeGreaterThan(0);
    expect(atomicRanges).toEqual([]);
  });

  it("装饰是 mark 而非 replace：命中范围保留原字符", () => {
    const result = dimmed("hello\\\nworld");
    expect(result.texts).toEqual(["\\"]);
    // 反斜杠仍在文档里，且装饰只覆盖它本身（1 个字符）。
    expect(result.decorations[0]?.to).toBe((result.decorations[0]?.from ?? 0) + 1);
    expect(result.state.doc.toString()).toBe("hello\\\nworld");
  });
});
