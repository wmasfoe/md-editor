import { EditorSelection, EditorState } from "@codemirror/state";
import { codeFolding, foldable } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { MarkdownRangeIndex, markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import {
  foldableToggleAt,
  rangeIsFolded,
  toggleFold,
  type FoldToggleKind,
  type FoldToggleRange,
} from "../../src/wysiwyg/blocks/fold-toggle.ts";
import { describe, expect, it, vi } from "vitest";

function createState(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [markdown({ addKeymap: false })],
    selection: EditorSelection.cursor(0),
  });
}

describe("CM6 foldService for markdown (fold-toggle 依赖)", () => {
  it("finds foldable heading ranges (ATX)", () => {
    const doc = "# Title\n\npara\n\n## Sub\n\nmore\n";
    const state = createState(doc);
    const titleRange = foldable(state, state.doc.line(1).from, state.doc.line(1).to);
    expect(titleRange).not.toBeNull();
    expect(titleRange!.to).toBeGreaterThan(state.doc.line(1).to);
    // 第二个标题也可折叠(到文档尾)
    const subRange = foldable(state, state.doc.line(5).from, state.doc.line(5).to);
    expect(subRange).not.toBeNull();
  });

  it("finds foldable setext headings", () => {
    const doc = "Title\n=====\n\npara\n";
    const state = createState(doc);
    const range = foldable(state, state.doc.line(1).from, state.doc.line(1).to);
    expect(range).not.toBeNull();
  });

  it("only list items with children are foldable", () => {
    const doc = "- a\n- b\n  - b1\n- c\n";
    const state = createState(doc);
    // 无子项的 - a 不可折叠
    expect(foldable(state, state.doc.line(1).from, state.doc.line(1).to)).toBeNull();
    // 有子项 b1 的 - b 可折叠(范围覆盖子项)
    const bRange = foldable(state, state.doc.line(2).from, state.doc.line(2).to);
    expect(bRange).not.toBeNull();
    expect(bRange!.to).toBeGreaterThan(state.doc.line(2).to);
  });

  it("foldable ranges survive projection-mode markdown config", async () => {
    // 用渲染器的完整 markdown 配置(带 codeLanguages)验证 foldService 仍生效
    const { createMarkdownLanguageSupport } = await import("../../src/markdown/code-languages.ts");
    const state = EditorState.create({
      doc: "# Title\n\npara\n\n## Sub\n",
      extensions: [createMarkdownLanguageSupport({ addKeymap: false })],
      selection: EditorSelection.cursor(0),
    });
    const titleRange = foldable(state, state.doc.line(1).from, state.doc.line(1).to);
    expect(titleRange).not.toBeNull();
  });
});

/**
 * foldableToggleAt 查询等价性与候选访问计数回归：
 * 以旧版 `index.records` 全扫描（逐条 `lineAt(record.fullRange.from).from === lineFrom`）
 * 实现作为基准，覆盖标题/列表/引用/代码块/表格/空行/尾随 LF/行内语法与 br，以及
 * 非行首 offset 与越界入参；并计数 `touching` 调用与候选访问，锁定热循环不再全扫描。
 */
function createToggleState(doc: string): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(0),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      markdownRangeIndexField,
      codeFolding(),
    ],
  });
}

const REFERENCE_HEADING_KINDS = new Set(["heading-atx", "heading-setext"]);
const REFERENCE_LIST_KINDS = new Set(["list-item-ordered", "list-item-unordered", "task"]);

function referenceFoldToggleKind(record: { readonly kind: string }): FoldToggleKind | null {
  if (REFERENCE_HEADING_KINDS.has(record.kind)) return "heading";
  if (REFERENCE_LIST_KINDS.has(record.kind)) return "list";
  return null;
}

function referenceFoldableToggleAt(state: EditorState, lineFrom: number): FoldToggleRange | null {
  const index = state.field(markdownRangeIndexField);
  let kind: FoldToggleKind | null = null;
  for (const record of index.records) {
    if (state.doc.lineAt(record.fullRange.from).from !== lineFrom) {
      continue;
    }
    const recordKind = referenceFoldToggleKind(record);
    if (recordKind) {
      kind = recordKind;
      break;
    }
  }
  if (!kind) {
    return null;
  }
  const line = state.doc.lineAt(lineFrom);
  const range = foldable(state, line.from, line.to);
  if (!range) {
    return null;
  }
  return { from: range.from, to: range.to, lineFrom, kind };
}

const FOLD_QUERY_FIXTURES: readonly [string, string][] = [
  ["atx-and-setext-headings", "# 标题一\n\n正文\n\nSetext 标题\n=========\n\n## 标题二\n"],
  [
    "nested-ordered-unordered-task-lists",
    "- 父\n  - 子\n    - 孙\n- 兄弟\n\n1. 一\n   1. 二\n      1. 三\n\n10. 十\n    1. 十一\n\n- [ ] 任务\n  - [x] 子任务\n",
  ],
  [
    "quotes-lists-code-table",
    "> # 引用标题\n>\n> - 引用列表\n>   续行\n\n```ts\n# not heading\n- not list\n\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n---\n\n<div>html</div>\n",
  ],
  ["empty-and-trailing-lf", "\n\n# 标题\n\n\n- 无子项\n\n段落\n"],
  [
    "inline-heavy-and-br",
    [
      "## 含行内语法的标题 **粗** [链](https://e.com)",
      "",
      "段落 **粗** *斜* ~~删~~ `码` [索引] 甲\\",
      "乙<br />丙<BR>丁 ~单波浪~",
      "",
      "- 列表项 **粗** 甲\\",
      "  乙<br />丙",
      "  - 子项 [链](https://e.com)",
    ].join("\n"),
  ],
];

describe("foldableToggleAt：旧全扫描对照与候选访问计数", () => {
  for (const [name, doc] of FOLD_QUERY_FIXTURES) {
    it(`与旧版全扫描实现等价：${name}`, () => {
      const state = createToggleState(doc);
      for (let offset = 0; offset <= doc.length; offset += 1) {
        expect(foldableToggleAt(state, offset)).toEqual(referenceFoldableToggleAt(state, offset));
      }
      for (const invalid of [-1, doc.length + 1, Number.NaN]) {
        expect(() => foldableToggleAt(state, invalid)).not.toThrow();
        expect(foldableToggleAt(state, invalid)).toBeNull();
        expect(referenceFoldableToggleAt(state, invalid)).toBeNull();
      }
    });
  }

  it("标题与有子项列表返回原 kind/范围；无子项列表、正文与空行返回 null", () => {
    const state = createToggleState("# 标题\n\n正文\n\n- 无子项\n\n- 父\n  - 子\n");
    const heading = foldableToggleAt(state, state.doc.line(1).from);
    expect(heading).toMatchObject({ kind: "heading", lineFrom: state.doc.line(1).from });
    expect(heading).toEqual(referenceFoldableToggleAt(state, state.doc.line(1).from));
    expect(foldableToggleAt(state, state.doc.line(3).from)).toBeNull();
    expect(foldableToggleAt(state, state.doc.line(5).from)).toBeNull();
    const list = foldableToggleAt(state, state.doc.line(7).from);
    expect(list).toMatchObject({ kind: "list", lineFrom: state.doc.line(7).from });
    expect(list).toEqual(referenceFoldableToggleAt(state, state.doc.line(7).from));
    expect(foldableToggleAt(state, state.doc.line(6).from)).toBeNull();
  });

  it("toggleFold 的 kind 校验与折叠/展开行为不变", () => {
    const state = createToggleState("# 标题\n\n正文\n\n- 父\n  - 子\n");
    let current = state;
    let focusCount = 0;
    const view = {
      get state() {
        return current;
      },
      dispatch(spec: Parameters<EditorState["update"]>[0]) {
        current = current.update(spec as never).state;
      },
      focus() {
        focusCount += 1;
      },
    } as unknown as EditorView;
    const heading = foldableToggleAt(state, state.doc.line(1).from)!;
    expect(toggleFold(view, heading.lineFrom, "list")).toBe(false);
    expect(focusCount).toBe(0);
    expect(toggleFold(view, heading.lineFrom, "heading")).toBe(true);
    expect(rangeIsFolded(current, heading)).toBe(true);
    expect(toggleFold(view, heading.lineFrom, "heading")).toBe(true);
    expect(rangeIsFolded(current, heading)).toBe(false);
    expect(focusCount).toBe(2);
  });

  it("热循环只访问 touching 候选，不按块数×记录数全扫描", () => {
    const state = createToggleState(FOLD_QUERY_FIXTURES.at(-1)![1]);
    const index = state.field(markdownRangeIndexField);
    const originalTouching = MarkdownRangeIndex.prototype.touching;
    let touchingCalls = 0;
    let candidateVisits = 0;
    const spy = vi.spyOn(MarkdownRangeIndex.prototype, "touching").mockImplementation(function (
      this: MarkdownRangeIndex,
      from: number,
      to: number,
    ) {
      touchingCalls += 1;
      const candidates = originalTouching.call(this, from, to);
      candidateVisits += candidates.length;
      return candidates;
    });
    let checked = 0;
    try {
      for (let lineNumber = 1; lineNumber <= state.doc.lines; lineNumber += 1) {
        foldableToggleAt(state, state.doc.line(lineNumber).from);
        checked += 1;
      }
    } finally {
      spy.mockRestore();
    }
    expect(checked).toBe(state.doc.lines);
    expect(touchingCalls).toBe(checked);
    const fullScanVisits = index.records.length * checked;
    expect(index.records.length).toBeGreaterThan(10);
    expect(candidateVisits).toBeLessThan(fullScanVisits / 4);
  });
});
