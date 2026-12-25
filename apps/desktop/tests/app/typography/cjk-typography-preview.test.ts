import { describe, expect, it } from "vitest";
import type { CjkTypographyPlan } from "@md-editor/editor";
import {
  buildCjkTypographyPreview,
  CJK_TYPOGRAPHY_PREVIEW_CONTEXT_LINES,
  CJK_TYPOGRAPHY_PREVIEW_ROWS_PER_PAGE,
  cjkTypographyPreviewPageCount,
  readCjkTypographyPreviewPage,
  type CjkTypographyPreview,
} from "../../../src/app/typography/cjk-typography-preview";

/**
 * 选区在整篇文档里的起点。
 *
 * 刻意不是 0：预览必须按 `target` 做坐标换算，若实现里混用了文档坐标，这里的用例会全错。
 */
const TARGET_FROM = 100;

type CjkTypographyEdit = CjkTypographyPlan["edits"][number];

interface PlannedEdit {
  /** 原文内的偏移（0-based，相对选区）。 */
  readonly at: number;
  readonly insert: string;
  /** 被替换的原文；插入型编辑省略。 */
  readonly source?: string;
  readonly kind?: CjkTypographyEdit["kind"];
}

/** 按「原文 + 编辑」构造计划，与编辑器产出的形状一致（绝对坐标 + 权威 updated）。 */
function createPlan(original: string, edits: readonly PlannedEdit[]): CjkTypographyPlan {
  const sorted = edits.toSorted((left, right) => left.at - right.at);
  let updated = "";
  let cursor = 0;
  const absolute: CjkTypographyEdit[] = [];
  for (const edit of sorted) {
    const source = edit.source ?? "";
    updated += original.slice(cursor, edit.at) + edit.insert;
    cursor = edit.at + source.length;
    absolute.push({
      from: TARGET_FROM + edit.at,
      to: TARGET_FROM + edit.at + source.length,
      source,
      insert: edit.insert,
      kind: edit.kind ?? "han-latin-space",
    });
  }
  updated += original.slice(cursor);

  return {
    documentGeneration: 3,
    contentRevision: 7,
    documentLength: TARGET_FROM * 2 + original.length,
    documentFingerprint: "deadbeef",
    target: { from: TARGET_FROM, to: TARGET_FROM + original.length },
    original,
    updated,
    edits: absolute,
    spacingCount: absolute.filter((edit) => edit.kind === "han-latin-space").length,
    punctuationCount: absolute.filter((edit) => edit.kind === "punctuation-width").length,
  };
}

function allRows(preview: CjkTypographyPreview) {
  const rows = [];
  for (let page = 0; page < cjkTypographyPreviewPageCount(preview); page += 1) {
    rows.push(...readCjkTypographyPreviewPage(preview, page).rows);
  }
  return rows;
}

function changedLineNumbers(preview: CjkTypographyPreview): number[] {
  return [
    ...new Set(preview.rows.filter((row) => row.kind !== "unchanged").map((row) => row.lineNumber)),
  ].toSorted((left, right) => left - right);
}

describe("CJK typography preview", () => {
  it("derives the before/after rows from the plan edits", () => {
    const preview = buildCjkTypographyPreview(
      createPlan("中文English混排", [{ at: 2, insert: " " }]),
    );

    expect(preview).not.toBeNull();
    expect(preview!.changedLineCount).toBe(1);
    expect(preview!.rows).toEqual([
      { kind: "removed", text: "中文English混排", lineNumber: 1 },
      { kind: "added", text: "中文 English混排", lineNumber: 1 },
    ]);
  });

  it("shows changes that only happen after line 200 instead of the first 200 lines", () => {
    const lines = Array.from({ length: 300 }, (_, index) => `line-${index + 1}`);
    lines[249] = "第250行中文English";
    const original = lines.join("\n");
    const plan = createPlan(original, [{ at: original.indexOf("E"), insert: " " }]);

    const preview = buildCjkTypographyPreview(plan)!;
    expect(preview.changedLineCount).toBe(1);
    expect(changedLineNumbers(preview)).toEqual([250]);
    expect(preview.rows.filter((row) => row.kind !== "unchanged")).toEqual([
      { kind: "removed", text: "第250行中文English", lineNumber: 250 },
      { kind: "added", text: "第250行中文 English", lineNumber: 250 },
    ]);
    // 只保留改动行前后各 N 行上下文，而不是把整段 300 行都摊开。
    expect(preview.rows).toHaveLength(2 + CJK_TYPOGRAPHY_PREVIEW_CONTEXT_LINES * 2);
  });

  it("keeps every change reviewable by paginating instead of truncating", () => {
    const lines = Array.from({ length: 300 }, (_, index) => `第${index + 1}行abc`);
    const original = lines.join("\n");
    let offset = 0;
    const edits = lines.map((line) => {
      const edit = { at: offset + line.indexOf("a"), insert: " " };
      offset += line.length + 1;
      return edit;
    });
    const preview = buildCjkTypographyPreview(createPlan(original, edits))!;

    // 300 行都改：每行 2 行（−/+），总行数超过单页上限 ⇒ 必须分页，而不是被截断。
    expect(preview.changedLineCount).toBe(300);
    const pageCount = cjkTypographyPreviewPageCount(preview);
    expect(pageCount).toBeGreaterThan(1);

    const seen: number[] = [];
    for (let page = 0; page < pageCount; page += 1) {
      const pageRows = readCjkTypographyPreviewPage(preview, page);
      expect(pageRows.rows.length).toBeLessThanOrEqual(CJK_TYPOGRAPHY_PREVIEW_ROWS_PER_PAGE);
      expect(pageRows.pageIndex).toBe(page);
      expect(pageRows.pageCount).toBe(pageCount);
      seen.push(
        ...pageRows.rows.filter((row) => row.kind !== "unchanged").map((row) => row.lineNumber),
      );
    }
    expect([...new Set(seen)].toSorted((left, right) => left - right)).toEqual(
      Array.from({ length: 300 }, (_, index) => index + 1),
    );
    // 最后一页仍有行：改动没有被裁掉。
    expect(readCjkTypographyPreviewPage(preview, pageCount - 1).rows.length).toBeGreaterThan(0);
  });

  it("counts changed lines exactly, once per line, however many edits hit it", () => {
    const original = "中文English混排\n第二行abc结尾";
    const secondLineAt = original.indexOf("\n") + 1;
    const preview = buildCjkTypographyPreview(
      createPlan(original, [
        { at: 2, insert: " " },
        { at: 9, insert: " " },
        { at: secondLineAt + "第二行".length, insert: " " },
      ]),
    )!;

    expect(preview.changedLineCount).toBe(2);
    expect(changedLineNumbers(preview)).toEqual([1, 2]);
    // 新增行文本来自权威 `updated`，不是按规则重算。
    expect(preview.rows.filter((row) => row.kind === "added")).toEqual([
      { kind: "added", text: "中文 English 混排", lineNumber: 1 },
      { kind: "added", text: "第二行 abc结尾", lineNumber: 2 },
    ]);
  });

  it("preserves Markdown markup verbatim in both sides of the diff", () => {
    const original = '**中文**English 与 <span title="中文">正文</span>';
    const preview = buildCjkTypographyPreview(
      createPlan(original, [{ at: original.indexOf("E"), insert: " " }]),
    )!;

    expect(preview.rows[0]).toEqual({ kind: "removed", text: original, lineNumber: 1 });
    expect(preview.rows[1]).toEqual({
      kind: "added",
      text: '**中文** English 与 <span title="中文">正文</span>',
      lineNumber: 1,
    });
  });

  it("keeps later lines aligned when several edits land on different lines", () => {
    const original = "第一行中文abc\n第二行中文def\n第三行中文ghi";
    const preview = buildCjkTypographyPreview(
      createPlan(original, [
        { at: 3, insert: " " },
        { at: original.indexOf("中", 6), insert: " " },
        { at: original.indexOf("中", original.indexOf("第三行")), insert: " " },
      ]),
    )!;

    expect(preview.rows.filter((row) => row.kind === "added").map((row) => row.text)).toEqual([
      "第一行 中文abc",
      "第二行 中文def",
      "第三行 中文ghi",
    ]);
  });

  it("renders punctuation replacements as a −/+ pair with the replaced source", () => {
    const plan = createPlan("中文,abc", [
      { at: 2, insert: "，", source: ",", kind: "punctuation-width" },
    ]);
    const preview = buildCjkTypographyPreview(plan)!;

    expect(preview.rows).toEqual([
      { kind: "removed", text: "中文,abc", lineNumber: 1 },
      { kind: "added", text: "中文，abc", lineNumber: 1 },
    ]);
  });

  it("refuses to preview a plan whose edits disagree with the selected original", () => {
    const punctuation = createPlan("中文,abc", [
      { at: 2, insert: "，", source: ",", kind: "punctuation-width" },
    ]);
    // 编辑声称替换 `,`，但选区原文那里不是 `,`：计划与原文已经对不上。
    expect(buildCjkTypographyPreview({ ...punctuation, original: "中文.abc" })).toBeNull();

    const insert = createPlan("中文abc", [{ at: 2, insert: " " }]);
    // 编辑越界。
    expect(
      buildCjkTypographyPreview({
        ...insert,
        edits: [
          {
            from: TARGET_FROM + 50,
            to: TARGET_FROM + 51,
            source: "x",
            insert: " ",
            kind: "han-latin-space",
          },
        ],
      }),
    ).toBeNull();
    // 没有任何编辑就没有可确认的内容。
    expect(buildCjkTypographyPreview({ ...insert, edits: [] })).toBeNull();
    // 跨行编辑无法用行级 diff 如实表达 —— 宁可不出预览，也不给半张图。
    expect(
      buildCjkTypographyPreview({
        ...insert,
        original: "中文\nabc",
        updated: "中文abc",
        edits: [
          {
            from: TARGET_FROM + 2,
            to: TARGET_FROM + 3,
            source: "\n",
            insert: "",
            kind: "punctuation-width",
          },
        ],
      }),
    ).toBeNull();
  });

  it("clamps an out-of-range page index instead of throwing", () => {
    const preview = buildCjkTypographyPreview(createPlan("中文abc", [{ at: 2, insert: " " }]))!;

    expect(readCjkTypographyPreviewPage(preview, 9).pageIndex).toBe(
      cjkTypographyPreviewPageCount(preview) - 1,
    );
    expect(readCjkTypographyPreviewPage(preview, -3).pageIndex).toBe(0);
    expect(allRows(preview)).toEqual(preview.rows);
  });

  it("keeps the plan immutable for repeated previews", () => {
    const plan = createPlan("中文abc", [{ at: 2, insert: " " }]);
    const snapshot = JSON.stringify(plan);
    buildCjkTypographyPreview(plan);
    buildCjkTypographyPreview(plan);
    expect(JSON.stringify(plan)).toBe(snapshot);
  });
});
