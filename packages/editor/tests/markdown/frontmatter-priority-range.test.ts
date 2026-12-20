/**
 * @file frontmatter-priority-range.test.ts
 * @description Frontmatter 头部优先脏区扩展的回归：增量索引必须与同文本冷建一致。
 *
 * 背景：`expandFrontmatterPriorityRanges` 曾用
 * `oldFrontmatter?.fullRange.to ?? Math.min(4, oldSource.length)` 作为边界，
 * 于是「旧、新两侧都确认没有 Frontmatter」时仍会把脏区扩到头部固定窗口 `[0,4]`。
 * 那个 4 只是「将来可能长成 `---\n` 前缀」的哨兵，在两侧都无 Frontmatter 时没有任何
 * 记录需要重建，却会把脏区顶到与本次编辑无关的宽度：文档「开\n\n甲<br>乙」在偏移 1
 * 打一个字，脏区变成 `[0,4]`，正好碰上从 3 开始的下一块 `blockRange`，该记录在映射
 * 阶段被当成「已被脏区覆盖」跳过，重建阶段 `includeRanges` 又不覆盖它的新位置，最终
 * 既不映射也不重建，记录净丢失。
 *
 * 这里的判定方式：**同一文本的增量结果必须与冷建索引逐条一致**（种类、节点名、范围、
 * 指纹、渲染/编辑策略），既不允许丢记录，也不允许出现重复记录。同时覆盖 Frontmatter
 * 从无到有、有到无、闭合状态变化与边界变动的正例，保证那次修复没有削弱既有重建能力。
 */

import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { beforeAll, describe, expect, it } from "vitest";
import { preloadOptionalModules } from "../../src/module-loader.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField, mdxModeFacet } from "../../src/markdown/range-index.ts";

beforeAll(async () => {
  // MDX 组件记录需要按需加载的解析器：先预热，否则 `mdx-jsx` 记录永远是 0 条。
  await preloadOptionalModules();
});

function createState(doc: string, mdxMode = true, cursor = 0): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(Math.min(cursor, doc.length)),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      ...(mdxMode ? [mdxModeFacet.of(true)] : []),
      markdownRangeIndexField,
    ],
  });
}

/** 记录的稳定可比描述：丢掉对象身份，只留语义字段。 */
function describeRecords(records: readonly MarkdownRangeRecord[]): readonly string[] {
  return records.map((record) =>
    [
      record.kind,
      record.nodeName,
      `${record.fullRange.from}-${record.fullRange.to}`,
      record.contentRange ? `${record.contentRange.from}-${record.contentRange.to}` : "-",
      record.markerRanges.map((range) => `${range.from}-${range.to}`).join(","),
      record.renderPolicy,
      record.editPolicy,
      record.sourceFingerprint,
    ].join("|"),
  );
}

function recordsOf(state: EditorState): readonly string[] {
  return describeRecords(state.field(markdownRangeIndexField).records);
}

/** 在给定文档与光标处应用一次编辑，返回增量结果与同文本冷建结果的对照。 */
function compareIncrementalWithCold(
  doc: string,
  edit: { readonly from: number; readonly to?: number; readonly insert: string },
  options: { readonly mdxMode?: boolean } = {},
): { readonly incremental: readonly string[]; readonly cold: readonly string[] } {
  const mdxMode = options.mdxMode ?? true;
  const start = createState(doc, mdxMode, edit.from);
  const next = start.update({
    changes: edit,
    selection: EditorSelection.cursor(edit.from + edit.insert.length),
  }).state;
  const newDoc = next.doc.toString();
  return {
    incremental: recordsOf(next),
    cold: recordsOf(createState(newDoc, mdxMode, newDoc.length)),
  };
}

/**
 * 增量与冷建的一致性对照结果。
 *
 * 返回数据而不是在辅助函数里断言：`it.each` 的回调需要能被静态看出「有断言」，
 * 由调用方直接 `expect` 才不会触发 `vitest/expect-expect` 规则。
 */
interface IncrementalComparison {
  readonly matches: boolean;
  readonly duplicateFree: boolean;
  readonly incremental: readonly string[];
  readonly cold: readonly string[];
}

function compareIncrementalAndCold(
  doc: string,
  edit: { readonly from: number; readonly to?: number; readonly insert: string },
  options: { readonly mdxMode?: boolean } = {},
): IncrementalComparison {
  const { incremental, cold } = compareIncrementalWithCold(doc, edit, options);
  return {
    matches: JSON.stringify(incremental) === JSON.stringify(cold),
    duplicateFree: new Set(incremental).size === incremental.length,
    incremental,
    cold,
  };
}

/** 一个普通 Markdown 文档，含 HTMLTag / HardBreak / 表格 / 引用式链接 / MDX 组件。 */
const RICH_DOC = [
  "开",
  "",
  "甲<br>乙",
  "",
  "硬换行\\",
  "续行",
  "",
  "| 列 | 值 |",
  "| --- | --- |",
  "| a | b |",
  "",
  "[甲<br>乙][id]",
  "",
  "[id]: ./xy",
  "",
  "<Callout/>",
  "",
  "末",
].join("\n");

describe("Frontmatter 头部优先脏区：增量必须与冷建一致", () => {
  const firstParagraphEdits: readonly (readonly [
    string,
    { from: number; to?: number; insert: string },
  ])[] = [
    ["第一段开头插入一个字", { from: 0, insert: "字" }],
    ["第一段中间插入一个字", { from: 1, insert: "字" }],
    ["第一段末尾插入一个字", { from: 1, insert: "字" }],
    ["第一段后插入换行", { from: 1, insert: "\n" }],
    ["第一段整段删除", { from: 0, to: 1, insert: "" }],
  ];

  it.each(firstParagraphEdits)("%s", (_label, edit) => {
    const comparison = compareIncrementalAndCold(RICH_DOC, edit);
    // 失败时把两侧结果带出来，便于定位是丢记录还是重复。
    expect({ incremental: comparison.incremental, cold: comparison.cold }).toEqual({
      incremental: comparison.cold,
      cold: comparison.cold,
    });
    expect(comparison.duplicateFree).toBe(true);
  });

  it("第一段编辑不会丢失后方的 HTMLTag / HardBreak / 表格 / 引用式链接 / MDX 记录", () => {
    const start = createState(RICH_DOC, true, 1);
    const before = recordsOf(start);
    const next = start.update({
      changes: { from: 1, insert: "字" },
      selection: EditorSelection.cursor(2),
    }).state;
    const after = recordsOf(next);
    for (const needle of ["HTMLTag", "HardBreak", "Table", "reference-link", "mdx-jsx:Callout"]) {
      expect(before.some((line) => line.includes(needle))).toBe(true);
      expect(after.some((line) => line.includes(needle))).toBe(true);
    }
    // 记录数量不增不减（既没丢也没重复）。
    expect(after).toHaveLength(before.length);
  });

  it("普通 Markdown 模式（未开 MDX）同样保持一致", () => {
    const plainDoc = ["开", "", "甲<br>乙", "", "末"].join("\n");
    for (const edit of [
      { from: 1, insert: "字" },
      { from: 1, insert: "\n" },
    ]) {
      const comparison = compareIncrementalAndCold(plainDoc, edit, { mdxMode: false });
      expect(comparison.incremental).toEqual(comparison.cold);
      expect(comparison.duplicateFree).toBe(true);
    }
  });

  it("撤销与重做回到一致的记录集合", () => {
    const start = createState(RICH_DOC, true, 1);
    const before = recordsOf(start);
    const edited = start.update({
      changes: { from: 1, insert: "字" },
      selection: EditorSelection.cursor(2),
    }).state;
    // 撤销等价于反向变更；记录集合必须回到起点。
    const undone = edited.update({
      changes: { from: 1, to: 2, insert: "" },
      selection: EditorSelection.cursor(1),
    }).state;
    expect(recordsOf(undone)).toEqual(before);
    // 重做再回到编辑后状态，且与冷建一致。
    const redone = undone.update({
      changes: { from: 1, insert: "字" },
      selection: EditorSelection.cursor(2),
    }).state;
    const redoneDoc = redone.doc.toString();
    expect(recordsOf(redone)).toEqual(recordsOf(createState(redoneDoc, true, redoneDoc.length)));
  });

  it("短文档（只有第一段）不丢记录", () => {
    for (const doc of ["开", "开\n"]) {
      const comparison = compareIncrementalAndCold(doc, { from: 1, insert: "字" });
      expect(comparison.incremental).toEqual(comparison.cold);
      expect(comparison.duplicateFree).toBe(true);
    }
  });
});

describe("Frontmatter 正例：从无到有、有到无与状态变化仍正确重建", () => {
  const frontmatterCases: readonly (readonly [
    string,
    string,
    { from: number; to?: number; insert: string },
  ])[] = [
    ["无到有：开头补上围栏", "甲\n\n乙<br>丙", { from: 0, insert: "---\n" }],
    ["有到无：删掉开头围栏", "---\na: 1\n---\n\n甲<br>乙", { from: 0, to: 3, insert: "xx" }],
    ["有到无：删掉闭合围栏", "---\na: 1\n---\n\n甲<br>乙", { from: 10, to: 14, insert: "" }],
    ["未闭合变闭合", "---\na: 1\n\n甲<br>乙", { from: 9, insert: "---\n" }],
    ["闭合变未闭合", "---\na: 1\n---\n\n甲<br>乙", { from: 11, to: 14, insert: "" }],
    ["已有元数据中修改", "---\na: 1\n---\n\n甲<br>乙", { from: 5, insert: "x" }],
    ["Frontmatter 之后远处编辑", "---\na: 1\n---\n\n甲<br>乙", { from: 14, insert: "x" }],
  ];

  it.each(frontmatterCases)("%s", (_label, doc, edit) => {
    const comparison = compareIncrementalAndCold(doc, edit);
    expect(comparison.incremental).toEqual(comparison.cold);
    expect(comparison.duplicateFree).toBe(true);
  });

  it("存在 Frontmatter 时仍会生成 frontmatter 记录，且编辑后保持", () => {
    const doc = "---\na: 1\n---\n\n甲<br>乙";
    const start = createState(doc, true, 5);
    expect(recordsOf(start).some((line) => line.startsWith("frontmatter|"))).toBe(true);
    const next = start.update({
      changes: { from: 5, insert: "x" },
      selection: EditorSelection.cursor(6),
    }).state;
    expect(recordsOf(next).some((line) => line.startsWith("frontmatter|"))).toBe(true);
  });

  it("普通分隔线不会被误判成 Frontmatter，也不引入头部窗口扩张", () => {
    const doc = "开\n\n---\n\n甲<br>乙";
    const comparison = compareIncrementalAndCold(doc, { from: 1, insert: "字" });
    expect(comparison.incremental).toEqual(comparison.cold);
    const start = createState(doc, true, 1);
    expect(recordsOf(start).some((line) => line.startsWith("frontmatter|"))).toBe(false);
  });
});
