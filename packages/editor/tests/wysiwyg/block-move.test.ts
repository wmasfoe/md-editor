import { EditorSelection, EditorState } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import { describe, expect, it, vi } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { MarkdownRangeIndex, markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import {
  addBlockBelow,
  moveBlock,
  readBlockRanges,
  type BlockRange,
} from "../../src/wysiwyg/blocks/block-move.ts";

function createView(doc: string): { view: EditorView; getState: () => EditorState } {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      history(),
      markdownRangeIndexField,
    ],
  });
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
      state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
    },
    focus() {
      /* 测试环境无真实焦点 */
    },
  } as unknown as EditorView;
  return { view, getState: () => state };
}

/** 取指定内容的块起点(按文本包含匹配) */
function blockFrom(state: EditorState, contains: string): number {
  const line = state.doc
    .toString()
    .split("\n")
    .findIndex((text) => text.includes(contains));
  expect(line).toBeGreaterThanOrEqual(0);
  return state.doc.line(line + 1).from;
}

describe("块移动:块范围解析", () => {
  it("混合文档生成块范围(标题/段落/列表项/代码块)", () => {
    const doc = [
      "# 标题",
      "",
      "段落一",
      "",
      "- 列表甲",
      "- 列表乙",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
    ].join("\n");
    const { getState } = createView(doc);
    const ranges = readBlockRanges(getState());
    const names = ranges.map((range) => range.name);
    expect(names).toContain("heading-atx");
    expect(names).toContain("paragraph");
    expect(names).toContain("list-item");
    expect(names).toContain("deferred-code");
    // 排序且无嵌套重叠
    for (let index = 1; index < ranges.length; index += 1) {
      expect(ranges[index].from).toBeGreaterThanOrEqual(ranges[index - 1].to);
    }
  });

  it("列表项深度由缩进推导", () => {
    const doc = ["- 一级", "  - 二级", "    - 三级", ""].join("\n");
    const { getState } = createView(doc);
    const ranges = readBlockRanges(getState()).filter((range) =>
      range.name.startsWith("list-item"),
    );
    expect(ranges.map((range) => range.depth)).toEqual([0, 1, 2]);
  });
});

describe("块移动:段落移动", () => {
  it("后移:源块移到目标块之后,空行归一为 2", () => {
    const doc = ["段落一", "", "段落二", "", "段落三", ""].join("\n");
    const { view, getState } = createView(doc);
    const source = blockFrom(getState(), "段落一");
    const target = blockFrom(getState(), "段落三");
    expect(moveBlock(view, source, target, "after")).toBe(true);
    const moved = getState().doc.toString();
    expect(moved).toContain("段落二\n\n段落三\n\n段落一\n");
  });

  it("前移:源块移到目标块之前", () => {
    const doc = ["段落一", "", "段落二", "", "段落三", ""].join("\n");
    const { view, getState } = createView(doc);
    const source = blockFrom(getState(), "段落三");
    const target = blockFrom(getState(), "段落一");
    expect(moveBlock(view, source, target, "before")).toBe(true);
    const moved = getState().doc.toString();
    expect(moved).toContain("段落三\n\n段落一\n\n段落二\n");
  });

  it("移动是单事务:undo 一次恢复原状", () => {
    const doc = ["段落一", "", "段落二", "", "段落三", ""].join("\n");
    const { view, getState } = createView(doc);
    const source = blockFrom(getState(), "段落一");
    const target = blockFrom(getState(), "段落三");
    moveBlock(view, source, target, "after");
    expect(getState().doc.toString()).toContain("段落三\n\n段落一\n");
    // 单事务 undo:一次撤销恢复原文档
    expect(undo(view)).toBe(true);
    expect(getState().doc.toString()).toBe(doc);
  });

  it("无效源/目标返回 false 且文档不变", () => {
    const doc = ["段落一", "", "段落二", ""].join("\n");
    const { view, getState } = createView(doc);
    const source = blockFrom(getState(), "段落一");
    expect(moveBlock(view, source, source, "after")).toBe(false);
    expect(moveBlock(view, 3, source, "after")).toBe(false);
    expect(getState().doc.toString()).toBe(doc);
  });
});

describe("块移动:列表语义", () => {
  it("同级列表项移动保持缩进", () => {
    const doc = ["- 甲", "- 乙", "- 丙", ""].join("\n");
    const { view, getState } = createView(doc);
    const source = blockFrom(getState(), "甲");
    const target = blockFrom(getState(), "丙");
    expect(moveBlock(view, source, target, "after", 0)).toBe(true);
    const moved = getState().doc.toString();
    expect(moved.split("\n")).toEqual(["- 乙", "- 丙", "- 甲", ""]);
  });

  it("拖入列表自动加 marker(段落变列表项)", () => {
    const doc = ["段落文本", "", "- 目标项", ""].join("\n");
    const { view, getState } = createView(doc);
    const source = blockFrom(getState(), "段落文本");
    const target = blockFrom(getState(), "目标项");
    expect(moveBlock(view, source, target, "after", 0)).toBe(true);
    const moved = getState().doc.toString();
    // 段落变为带 marker 的列表项,与前项同缩进
    expect(moved.split("\n")).toContain("- 段落文本");
  });

  it("嵌套层级钳制:请求过深层级时缩进不破坏解析", () => {
    const doc = ["- 甲", "- 乙", ""].join("\n");
    const { view, getState } = createView(doc);
    const source = blockFrom(getState(), "甲");
    const target = blockFrom(getState(), "乙");
    // 请求 depth 99 → 钳制到合法深度(乙的子项,缩进 2 空格)
    expect(moveBlock(view, source, target, "after", 99)).toBe(true);
    const moved = getState().doc.toString();
    expect(moved.split("\n")).toEqual(["- 乙", "  - 甲", ""]);
  });
});

describe("块移动:添加块", () => {
  it("在块下方插入空行", () => {
    const doc = ["段落一", "", "段落二", ""].join("\n");
    const { view, getState } = createView(doc);
    const source = blockFrom(getState(), "段落一");
    expect(addBlockBelow(view, source)).toBe(true);
    const moved = getState().doc.toString();
    expect(moved).toContain("段落一\n\n");
  });
});

/**
 * 块范围查询等价性与候选访问计数回归：
 * 以旧版 `index.records.find/some` 全扫描实现作为对照基准，锁定 `readBlockRanges`
 * 的分组、边界与 raw-fallback/inline 行为；再以 `touching` 候选计数证明热循环不再
 * 逐行扫描全部记录（不写耗时阈值）。
 */
const REFERENCE_BLOCK_KINDS = new Set([
  "heading-atx",
  "heading-setext",
  "quote",
  "list-item-unordered",
  "list-item-ordered",
  "task",
  "thematic-break",
  "frontmatter",
  "table",
  "html",
  "mdx-jsx",
  "deferred-code",
  "raw-fallback",
]);
const REFERENCE_LIST_LINE_PATTERN = /^(\s*(?:>\s*)*)([-+*]|\d+[.)])(\s+)/u;

function referenceColumnWidth(value: string): number {
  let column = 0;
  for (const character of value) {
    column += character === "\t" ? 4 - (column % 4) : 1;
  }
  return column;
}

function referenceBlockRanges(state: EditorState): readonly BlockRange[] {
  const doc = state.doc;
  const index = state.field(markdownRangeIndexField, false);
  const blocks: BlockRange[] = [];
  const ancestorContentColumns: number[] = [];
  let lineNumber = 1;
  while (lineNumber <= doc.lines) {
    const line = doc.line(lineNumber);
    if (line.length === 0) {
      lineNumber += 1;
      continue;
    }
    const marker = REFERENCE_LIST_LINE_PATTERN.exec(line.text);
    if (marker) {
      const indentColumns = referenceColumnWidth(marker[1]);
      const contentColumns = indentColumns + referenceColumnWidth(marker[2] + marker[3]);
      while (
        ancestorContentColumns.length > 0 &&
        indentColumns < (ancestorContentColumns.at(-1) ?? 0)
      ) {
        ancestorContentColumns.pop();
      }
      const depth = ancestorContentColumns.length;
      ancestorContentColumns.push(contentColumns);
      blocks.push({ from: line.from, to: line.to, name: "list-item", depth });
      lineNumber += 1;
      continue;
    }
    ancestorContentColumns.length = 0;
    const covering = index?.records.find(
      (record) =>
        REFERENCE_BLOCK_KINDS.has(record.kind) &&
        record.fullRange.from <= line.from &&
        record.fullRange.to >= line.to,
    );
    if (covering) {
      const fromLine = doc.lineAt(covering.fullRange.from);
      const toLine = doc.lineAt(covering.fullRange.to);
      blocks.push({ from: fromLine.from, to: toLine.to, name: covering.kind });
      lineNumber = toLine.number + 1;
      continue;
    }
    let endLine = lineNumber;
    while (endLine < doc.lines) {
      const nextLine = doc.line(endLine + 1);
      if (nextLine.length === 0) {
        break;
      }
      const nextCovered =
        index?.records.some(
          (record) =>
            REFERENCE_BLOCK_KINDS.has(record.kind) &&
            record.fullRange.from <= nextLine.from &&
            record.fullRange.to >= nextLine.to,
        ) ?? false;
      const nextMarker = /^(\s*)([-+*]|\d+[.)])(\s+)/.test(nextLine.text);
      if (nextCovered || nextMarker) {
        break;
      }
      endLine += 1;
    }
    blocks.push({ from: line.from, to: doc.line(endLine).to, name: "paragraph" });
    lineNumber = endLine + 1;
  }
  return blocks;
}

function createQueryState(doc: string): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(0),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      history(),
      markdownRangeIndexField,
    ],
  });
}

const BLOCK_QUERY_FIXTURES: readonly [string, string][] = [
  ["empty", ""],
  ["only-newlines", "\n\n\n"],
  ["trailing-lf", "- 甲\n\n段落\n"],
  ["adjacent-blocks", "标题\n======\n正文紧邻\n> 引用\n- 列表\n1. 有序"],
  [
    "nested-ordered-quote",
    "10. 父\n    1. 子\n       - 孙\n> > - 引用内列表\n> >   1. 引用内有序列",
  ],
  [
    "code-table-html",
    "```ts\n# not heading\n- not list\n\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n<div>html</div>\n\n---\n",
  ],
  ["boundary-empty-lines", "> \n> 甲\n>\n\n- 甲\n  \n- 乙\n\n段落\n\n## 标题\n"],
  [
    "inline-heavy-and-br",
    Array.from({ length: 18 }, (_, index) =>
      [
        `第${index}段 **粗${index}** *斜* ~~删~~ \`code${index}\` [链](https://e.com/${index}) [索引] 甲\\`,
        `乙<br />丙<BR>丁 ~波浪${index}~`,
      ].join("\n"),
    ).join("\n\n"),
  ],
];

describe("块范围查询：旧全扫描对照与候选访问计数", () => {
  for (const [name, doc] of BLOCK_QUERY_FIXTURES) {
    it(`与旧版全扫描实现等价：${name}`, () => {
      const state = createQueryState(doc);
      expect(readBlockRanges(state)).toEqual(referenceBlockRanges(state));
    });
  }

  it("普通段落内的硬换行 / br / 行内语法不会被当成覆盖整行的块", () => {
    const doc = [
      "前段 **粗** `码` 甲\\",
      "乙<br />丙<BR>丁 [链](https://e.com) ~单波浪~",
      "",
      "后段 [索引] 戊  ",
      "己",
    ].join("\n");
    const state = createQueryState(doc);
    const blocks = readBlockRanges(state);
    expect(blocks.map((block) => block.name)).toEqual(["paragraph", "paragraph"]);
    expect(blocks).toEqual(referenceBlockRanges(state));
  });

  it("热循环只访问 touching 候选，不按行数×记录数全扫描", () => {
    const paragraphs = Array.from(
      { length: 40 },
      (_, index) =>
        `第${index}段 **粗${index}** [链](https://e.com/${index}) 甲\\\n乙<br />丙 ~波浪${index}~`,
    );
    const doc = `${paragraphs.join("\n\n")}\n`;
    const state = createQueryState(doc);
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
    let blocks: readonly BlockRange[];
    try {
      blocks = readBlockRanges(state);
    } finally {
      spy.mockRestore();
    }
    expect(blocks.length).toBeGreaterThan(0);
    const nonEmptyLines = state.doc
      .toString()
      .split("\n")
      .filter((line) => line.length > 0).length;
    expect(touchingCalls).toBe(nonEmptyLines);
    const fullScanVisits = index.records.length * nonEmptyLines;
    expect(index.records.length).toBeGreaterThan(100);
    expect(candidateVisits).toBeLessThan(fullScanVisits / 8);
  });
});
