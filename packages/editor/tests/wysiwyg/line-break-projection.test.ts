import { preloadOptionalModules } from "../../src/module-loader.ts";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { beforeAll, describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField, mdxModeFacet } from "../../src/markdown/range-index.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import {
  createLineBreakProjectionExtensions,
  hardBreakPlainText,
  lineBreakProjectionField,
} from "../../src/wysiwyg/projections/line-break-projection.ts";
import {
  HardBreakWidget,
  HiddenBreakMarkerWidget,
} from "../../src/wysiwyg/projections/line-break-widget.ts";

interface DecorationInfo {
  readonly from: number;
  readonly to: number;
  readonly role: string;
  readonly widget: unknown;
}

function createState(
  doc: string,
  options: { readonly mdxMode?: boolean; readonly source?: boolean } = {},
): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS }),
      editorModeField,
      createModeExtensions(options.source ? "source" : "wysiwyg"),
      markdownRangeIndexField,
      mdxModeFacet.of(options.mdxMode ?? false),
      createLineBreakProjectionExtensions(),
    ],
  });
}

function specs(set: DecorationSet, length: number): readonly DecorationInfo[] {
  const out: DecorationInfo[] = [];
  set.between(0, length, (from, to, value) => {
    out.push({
      from,
      to,
      role: String(value.spec.wysiwygRole ?? ""),
      widget: value.spec.widget,
    });
  });
  return out;
}

function inspect(
  doc: string,
  options: { readonly mdxMode?: boolean; readonly source?: boolean } = {},
) {
  const state = createState(doc, options);
  const projection = state.field(lineBreakProjectionField);
  return {
    state,
    decorations: specs(projection.decorations, state.doc.length),
    atomic: specs(projection.atomicRanges, state.doc.length),
  };
}

beforeAll(async () => {
  await preloadOptionalModules();
});

function expectHidden(decoration: DecorationInfo | undefined, after: "stay" | "next-row") {
  expect(decoration?.widget).toBeInstanceOf(HiddenBreakMarkerWidget);
  expect(decoration?.widget).toMatchObject({ after });
}

describe("hard break display projection", () => {
  it("hides backslash and multi-space markers while keeping the physical newline", () => {
    const slash = inspect("甲\\\n乙");
    expect(slash.decorations).toMatchObject([{ from: 1, to: 2, role: "hard-break-marker-hidden" }]);
    expectHidden(slash.decorations[0], "stay");
    expect(slash.atomic).toMatchObject([{ from: 1, to: 3 }]);

    const twoSpaces = inspect("甲  \n乙");
    expect(twoSpaces.decorations).toMatchObject([
      { from: 1, to: 3, role: "hard-break-marker-hidden" },
    ]);
    expectHidden(twoSpaces.decorations[0], "stay");
    expect(twoSpaces.atomic).toMatchObject([{ from: 1, to: 4 }]);

    const fourSpaces = inspect("甲    \n乙");
    expect(fourSpaces.decorations).toMatchObject([
      { from: 1, to: 5, role: "hard-break-marker-hidden" },
    ]);
    expectHidden(fourSpaces.decorations[0], "stay");
    expect(fourSpaces.atomic).toMatchObject([{ from: 1, to: 6 }]);
  });

  it("replaces inline <br> variants with a controlled widget", () => {
    for (const doc of ["甲<br>乙", "甲<BR />乙", "甲<br/>乙", '甲<br title="a>b">乙']) {
      const tagFrom = 1;
      const tagTo = doc.length - 1;
      const result = inspect(doc);
      expect(result.decorations).toHaveLength(1);
      const [deco] = result.decorations;
      expect(deco).toMatchObject({ from: tagFrom, to: tagTo, role: "hard-break-widget" });
      expect(deco?.widget).toBeInstanceOf(HardBreakWidget);
      expect(deco?.widget).toMatchObject({ trailing: false });
      expect(deco?.widget).toHaveProperty("lineBreaks", 1);
      expect(result.atomic).toMatchObject([{ from: tagFrom, to: tagTo }]);
    }
  });

  it("projects a legal line-break tag that itself spans physical lines", () => {
    // 标签自身跨行（属性或空白跨行），含引用/列表续行前缀与链接文字。
    // 每例都只允许一个受控挂件、一个原子范围、一个纯文本 LF；原文全部保留。
    for (const doc of [
      "甲<BR\n />乙",
      "甲<Br\n  title='test'/>乙",
      "甲<br title='a\nb'>乙",
      "甲<br title=\n 'test'>乙",
      "甲<br\n title='a>b'\n />乙",
      '> 甲<br\n>   title="test">乙',
      '- 甲<br\n  title="test">乙',
      "[甲<br\n  />乙](./n)",
    ]) {
      const result = inspect(doc);
      expect(result.decorations).toHaveLength(1);
      const [deco] = result.decorations;
      expect(deco?.role).toBe("hard-break-widget");
      expect(deco?.widget).toBeInstanceOf(HardBreakWidget);
      expect(deco?.widget).toHaveProperty("lineBreaks", 1);
      // 单个原子范围完整跨过标签本身（含跨行部分）。
      expect(result.atomic).toHaveLength(1);
      expect(result.atomic[0]).toMatchObject({ from: deco?.from, to: deco?.to });
      // 纯文本只给一个真实换行，标签与属性不进文本。
      const plain = hardBreakPlainText(result.state, 0, result.state.doc.length);
      expect(plain.split("\n").length - 1).toBe(1);
      expect(plain).not.toContain("<");
      // 装饰只改显示，不改文档。
      expect(result.state.doc.toString()).toBe(doc);
    }
  });

  it("leaves unfinished or block-breaking tag shapes untouched", () => {
    // tagLF 负例：第二行的 `>` 开始新引用，上一行是字面未完成标记，不得吞。
    for (const doc of ["甲<br\n>乙", "甲<br\n乙", "甲<br\n\n乙", "甲`<br`\n乙", "甲\\<br\n>乙"]) {
      const result = inspect(doc);
      expect(result.decorations).toEqual([]);
      expect(result.atomic).toEqual([]);
      expect(hardBreakPlainText(result.state, 0, result.state.doc.length)).toBe(doc);
    }
  });

  it("does not add an extra blank line when <br> meets a soft newline", () => {
    // 行尾 <br>：物理换行负责断行，只隐藏标签；标签后光标落到下一行。
    const trailing = inspect("甲<br>\n乙");
    expect(trailing.decorations).toMatchObject([{ from: 1, to: 5, role: "hard-break-tag-hidden" }]);
    expectHidden(trailing.decorations[0], "next-row");
    expect(trailing.atomic).toMatchObject([{ from: 1, to: 6 }]);

    // 行首 <br>：上一行换行负责断行，只隐藏标签；光标保持在当前行。
    const leading = inspect("甲\n<br>乙");
    expect(leading.decorations).toMatchObject([{ from: 2, to: 6, role: "hard-break-tag-hidden" }]);
    expectHidden(leading.decorations[0], "stay");
    expect(leading.atomic).toMatchObject([{ from: 1, to: 6 }]);

    // 独占一行：吞掉前一个物理换行，整体只留一次断行。
    const ownLine = inspect("甲\n<br>\n乙");
    expect(ownLine.decorations).toMatchObject([{ from: 1, to: 6, role: "hard-break-tag-hidden" }]);
    expectHidden(ownLine.decorations[0], "next-row");
    expect(ownLine.atomic).toMatchObject([{ from: 1, to: 7 }]);
  });

  it("renders line-end <br> before blank lines or new blocks as a trailing widget", () => {
    // 行尾 `<br>` 后紧跟空行或新块起始：不能把后续物理换行当成自己的断行，
    // 必须自己产出受控 `<br>` 挂件（视觉换行 + 纯文本一个 LF）。
    for (const doc of [
      "a<br>\n\nc",
      "a<br>\n# H",
      "a<br>\n- item",
      "a<br>\n> q",
      "a<br>\n```\nx\n```",
      "a<br>\n---",
      "a<br>\n| A | B |\n| --- | --- |",
    ]) {
      const result = inspect(doc);
      expect(result.decorations).toMatchObject([{ from: 1, to: 5, role: "hard-break-widget" }]);
      expect(result.decorations[0]?.widget).toBeInstanceOf(HardBreakWidget);
      expect(result.decorations[0]?.widget).toMatchObject({ trailing: true });
      const plain = hardBreakPlainText(result.state, 0, result.state.doc.length);
      expect(plain.startsWith("a\n\n")).toBe(true);
      expect(plain).not.toContain("<");
    }

    // 同段软换行续行仍复用物理换行、只隐藏标签。
    const continuation = inspect("a<br>\n丙");
    expect(continuation.decorations).toMatchObject([
      { from: 1, to: 5, role: "hard-break-tag-hidden" },
    ]);
    expectHidden(continuation.decorations[0], "next-row");
    expect(hardBreakPlainText(continuation.state, 0, continuation.state.doc.length)).toBe("a\n丙");
  });

  it("keeps the blank line before a standalone <br> after an empty line", () => {
    // 文末：上一行是空行，不吞分隔换行，用 `trailing: true` 挂件撑出独立断行。
    const eof = inspect("a\n\n<br>");
    expect(eof.decorations).toMatchObject([{ from: 3, to: 7, role: "hard-break-widget" }]);
    expect(eof.decorations[0]?.widget).toBeInstanceOf(HardBreakWidget);
    expect(eof.decorations[0]?.widget).toMatchObject({ trailing: true });
    expect(hardBreakPlainText(eof.state, 0, eof.state.doc.length)).toBe("a\n\n\n");

    // 后仍有下一行：仅隐藏标签复用后方换行，不吞前一个空行换行。
    const betweenLines = inspect("a\n\n<br>\n\nc");
    expect(betweenLines.decorations).toMatchObject([
      { from: 3, to: 7, role: "hard-break-tag-hidden" },
    ]);
    expectHidden(betweenLines.decorations[0], "stay");
    expect(hardBreakPlainText(betweenLines.state, 0, betweenLines.state.doc.length)).toBe(
      "a\n\n\n\nc",
    );
  });

  it("renders a trailing <br> at document end as a real new line", () => {
    const trailingEnd = inspect("甲<br>");
    expect(trailingEnd.decorations).toMatchObject([{ from: 1, to: 5, role: "hard-break-widget" }]);
    expect(trailingEnd.decorations[0]?.widget).toBeInstanceOf(HardBreakWidget);
    expect(trailingEnd.decorations[0]?.widget).toMatchObject({ trailing: true });
    expect(trailingEnd.atomic).toMatchObject([{ from: 1, to: 5 }]);
  });

  it("takes over standalone line-break HTML blocks without HTML source editing", () => {
    const solo = inspect("<br>\n");
    expect(solo.state.field(markdownRangeIndexField).byKind("html")).toEqual([]);
    expect(solo.decorations).toMatchObject([{ from: 0, to: 4, role: "hard-break-tag-hidden" }]);
    expectHidden(solo.decorations[0], "next-row");

    const soloOnly = inspect("<br>");
    expect(soloOnly.decorations[0]?.widget).toBeInstanceOf(HardBreakWidget);
    expect(soloOnly.decorations[0]?.widget).toMatchObject({ trailing: true });

    // 空行后独占一行的 `<br>`：不吞掉前面的分隔换行，只隐藏标签复用后方换行。
    const between = inspect("甲\n\n<br>\n\n乙");
    expect(between.state.field(markdownRangeIndexField).byKind("html")).toEqual([]);
    expect(between.decorations).toMatchObject([{ from: 3, to: 7, role: "hard-break-tag-hidden" }]);
    expectHidden(between.decorations[0], "stay");
    expect(between.atomic).toMatchObject([{ from: 3, to: 7 }]);
    expect(hardBreakPlainText(between.state, 0, between.state.doc.length)).toBe("甲\n\n\n\n乙");

    // 行首合法换行标签 + 后续普通文字：仍只隐藏标签，不退回 HTML/Esc 源码挂件。
    const withProse = inspect("甲\n\n<br>\n乙");
    expect(withProse.state.field(markdownRangeIndexField).byKind("html")).toEqual([]);
    expect(withProse.decorations).toMatchObject([
      { from: 3, to: 7, role: "hard-break-tag-hidden" },
    ]);
    expectHidden(withProse.decorations[0], "stay");

    // 含其它 HTML 标签的真实混合 HTML 块保持原有 HTML 投影语义。
    const mixed = inspect("甲\n\n<br>\n<div>x</div>\n乙");
    expect(mixed.state.field(markdownRangeIndexField).byKind("html")).toHaveLength(1);
    expect(mixed.decorations).toEqual([]);
  });

  it("merges a soft newline with an inline closing marker after a break tag", () => {
    // `**甲<br>**\n乙` 这类形状：物理换行已经断开一行，标签不能再叠一次断行（行高不能翻倍）。
    for (const doc of [
      "**甲<br>**\n乙",
      "*甲<br>*\n乙",
      "~~甲<br>~~\n乙",
      "[甲<br>](./x)\n乙",
      "[**甲<br>**](./x)\n乙",
    ]) {
      const result = inspect(doc);
      expect(result.decorations).toHaveLength(1);
      const [deco] = result.decorations;
      // 只隐藏标签，不再额外产出挂件断行；紧随的物理换行负责断行。
      expect(deco?.role).toBe("hard-break-tag-hidden");
      expect(deco?.widget).toBeInstanceOf(HiddenBreakMarkerWidget);
      expectHidden(deco, "stay");
      // 原子范围只覆盖标签本身，两侧格式标记仍可编辑。
      expect(result.atomic[0]).toMatchObject({ from: deco?.from, to: deco?.to });
      // 纯文本只给一个真实换行。
      const plain = hardBreakPlainText(result.state, 0, result.state.doc.length);
      expect(plain.split("\n").length - 1).toBe(1);
      expect(plain).not.toContain("<");
    }
  });

  it("does not swallow the neighbouring newline when real text sits inside the markers", () => {
    // 正文夹在标签与闭合标记之间：标签必须自己产出断行，不能与相邻物理换行绑定。
    for (const doc of [
      "[甲<br>乙](./xy)\n\n后文",
      "**甲<br>乙**\n\n后文",
      "*甲<br>乙*\n\n后文",
      "~~甲<br>乙~~\n\n后文",
      "先\n**甲<br>乙**\n\n后文",
    ]) {
      const result = inspect(doc);
      expect(result.decorations).toHaveLength(1);
      expect(result.decorations[0]?.role).toBe("hard-break-widget");
      // 纯文本只把标签换成一个 LF，段落空行与后文完整保留。
      const plain = hardBreakPlainText(result.state, 0, result.state.doc.length);
      expect(plain).toContain("甲\n乙");
      expect(plain.endsWith("\n\n后文")).toBe(true);
      expect(plain).not.toContain("<");
    }
  });

  it("keeps the extra line for literal or doubled breaks next to inline markers", () => {
    // 反例：没有匹配的开标记（`甲<br>**`）、两个空格形成第二个合法硬换行。
    const literal = inspect("甲<br>**\n乙");
    expect(literal.decorations).toMatchObject([{ role: "hard-break-widget" }]);

    const doubled = inspect("**甲<br>**  \n乙");
    expect(doubled.decorations).toMatchObject([
      { role: "hard-break-widget" },
      { role: "hard-break-marker-hidden" },
    ]);
    // 两次真实断行：纯文本保留两个换行。
    expect(
      hardBreakPlainText(doubled.state, 0, doubled.state.doc.length).split("\n").length - 1,
    ).toBe(2);

    // 行首标签（`甲\n**<br>乙**`）必须自己断行，并完整保留格式标记。
    const leading = inspect("甲\n**<br>乙**");
    expect(leading.decorations).toMatchObject([{ role: "hard-break-tag-hidden" }]);
    expect(hardBreakPlainText(leading.state, 0, leading.state.doc.length)).toBe("甲\n**乙**");
  });

  it("keeps both breaks when a real HardBreak or another <br> is adjacent", () => {
    const tagThenSpaces = inspect("甲<br>  \n乙");
    expect(tagThenSpaces.decorations).toMatchObject([
      { from: 1, to: 5, role: "hard-break-widget" },
      { from: 5, to: 7, role: "hard-break-marker-hidden" },
    ]);
    expect(tagThenSpaces.decorations[0]?.widget).toBeInstanceOf(HardBreakWidget);
    expectHidden(tagThenSpaces.decorations[1], "stay");
    expect(hardBreakPlainText(tagThenSpaces.state, 0, 9)).toBe("甲\n\n乙");

    const slashThenTag = inspect("甲\\\n<bR />乙");
    expect(slashThenTag.decorations).toMatchObject([
      { from: 1, to: 2, role: "hard-break-marker-hidden" },
      { from: 3, to: 9, role: "hard-break-widget" },
    ]);
    expect(slashThenTag.decorations[1]?.widget).toBeInstanceOf(HardBreakWidget);
    expect(hardBreakPlainText(slashThenTag.state, 0, 10)).toBe("甲\n\n乙");

    const tagLineAfterSlash = inspect("甲\\\n<br>\n乙");
    expect(tagLineAfterSlash.decorations).toMatchObject([
      { from: 1, to: 2, role: "hard-break-marker-hidden" },
      { from: 3, to: 7, role: "hard-break-tag-hidden" },
    ]);
    expectHidden(tagLineAfterSlash.decorations[1], "stay");
    expect(hardBreakPlainText(tagLineAfterSlash.state, 0, 9)).toBe("甲\n\n乙");

    const adjacentTags = inspect("甲<br>\n<br>\n乙");
    expect(adjacentTags.decorations).toMatchObject([
      { from: 1, to: 5, role: "hard-break-tag-hidden" },
      { from: 6, to: 10, role: "hard-break-tag-hidden" },
    ]);
    expectHidden(adjacentTags.decorations[1], "stay");
    expect(hardBreakPlainText(adjacentTags.state, 0, 12)).toBe("甲\n\n乙");

    const adjacentTagWithContent = inspect("甲<br>\n<br>乙");
    expect(adjacentTagWithContent.decorations).toMatchObject([
      { from: 1, to: 5, role: "hard-break-tag-hidden" },
      { from: 6, to: 10, role: "hard-break-widget" },
    ]);
    expect(adjacentTagWithContent.decorations[1]?.widget).toBeInstanceOf(HardBreakWidget);
    expect(hardBreakPlainText(adjacentTagWithContent.state, 0, 11)).toBe("甲\n\n乙");
  });

  it("handles consecutive inline <br> tags", () => {
    const consecutive = inspect("甲<br><br>乙");
    expect(consecutive.decorations).toHaveLength(2);
    expect(consecutive.decorations[0]).toMatchObject({
      from: 1,
      to: 5,
      role: "hard-break-widget",
    });
    expect(consecutive.decorations[1]).toMatchObject({
      from: 5,
      to: 9,
      role: "hard-break-widget",
    });
  });

  it("leaves code, escapes, literal backslashes, soft breaks and non-br tags alone", () => {
    for (const doc of [
      "甲<brx>乙",
      "甲</br>乙",
      "甲\\<br>乙",
      "`甲<br>乙`",
      "```\n甲<br>乙\n```",
      "甲\\",
      "甲\\\n",
      "甲\\\\\n乙",
      "甲\n乙",
      "甲\\ \n乙",
      "甲  \n\n乙",
      "| A | B |\n|---|---|\n| 甲<br>乙 | C |",
    ]) {
      const result = inspect(doc);
      expect(result.decorations).toEqual([]);
      expect(result.atomic).toEqual([]);
    }
  });

  it("extends atomic ranges and plain text over structural continuation prefixes", () => {
    const quote = inspect("> 甲\\\n> 乙");
    expect(quote.atomic).toMatchObject([{ from: 3, to: 7 }]);
    expect(hardBreakPlainText(quote.state, 2, 8)).toBe("甲\n乙");

    const list = inspect("- 甲  \n  乙");
    expect(list.atomic).toMatchObject([{ from: 3, to: 8 }]);
    expect(hardBreakPlainText(list.state, 2, 9)).toBe("甲\n乙");

    const inline = inspect("甲<br>乙");
    expect(hardBreakPlainText(inline.state, 0, 6)).toBe("甲\n乙");
  });

  it("hides and atomizes ASCII continuation whitespace after real HardBreaks", () => {
    const slash = inspect("甲\\\n     乙");
    expect(slash.decorations).toMatchObject([
      { from: 1, to: 2, role: "hard-break-marker-hidden" },
      { from: 3, to: 8, role: "hard-break-continuation-hidden" },
    ]);
    expectHidden(slash.decorations[1], "stay");
    expect(slash.atomic).toMatchObject([{ from: 1, to: 8 }]);
    expect(hardBreakPlainText(slash.state, 0, 9)).toBe("甲\n乙");

    const mixedSpaces = inspect("甲  \n \t 乙");
    expect(mixedSpaces.decorations).toMatchObject([
      { from: 1, to: 3, role: "hard-break-marker-hidden" },
      { from: 4, to: 7, role: "hard-break-continuation-hidden" },
    ]);
    expect(mixedSpaces.atomic).toMatchObject([{ from: 1, to: 7 }]);
    expect(hardBreakPlainText(mixedSpaces.state, 0, 8)).toBe("甲\n乙");

    const emphasis = inspect("*甲\\\n  乙*");
    expect(emphasis.decorations).toMatchObject([
      { from: 2, to: 3, role: "hard-break-marker-hidden" },
      { from: 4, to: 6, role: "hard-break-continuation-hidden" },
    ]);
    expect(emphasis.atomic).toMatchObject([{ from: 2, to: 6 }]);
    expect(hardBreakPlainText(emphasis.state, 1, 7)).toBe("甲\n乙");

    const quote = inspect("> 甲\\\n>    乙");
    expect(quote.decorations).toMatchObject([
      { from: 3, to: 4, role: "hard-break-marker-hidden" },
      { from: 7, to: 10, role: "hard-break-continuation-hidden" },
    ]);
    expect(quote.atomic).toMatchObject([{ from: 3, to: 10 }]);
    expect(hardBreakPlainText(quote.state, 0, 11)).toBe("> 甲\n乙");

    const list = inspect("- 甲\\\n     乙");
    expect(list.decorations).toMatchObject([
      { from: 3, to: 4, role: "hard-break-marker-hidden" },
      { from: 7, to: 10, role: "hard-break-continuation-hidden" },
    ]);
    expect(list.atomic).toMatchObject([{ from: 3, to: 10 }]);
    expect(hardBreakPlainText(list.state, 0, 11)).toBe("- 甲\n乙");
  });

  it("keeps non-ASCII spaces, entities, <br> and soft newlines untouched", () => {
    const fullWidth = inspect("甲\\\n\u3000乙");
    expect(fullWidth.decorations).toMatchObject([
      { from: 1, to: 2, role: "hard-break-marker-hidden" },
    ]);
    expect(fullWidth.atomic).toMatchObject([{ from: 1, to: 3 }]);
    expect(hardBreakPlainText(fullWidth.state, 0, 5)).toBe("甲\n\u3000乙");

    const fullWidthAfterSpace = inspect("甲\\\n \u3000乙");
    expect(fullWidthAfterSpace.decorations).toMatchObject([
      { from: 1, to: 2, role: "hard-break-marker-hidden" },
      { from: 3, to: 4, role: "hard-break-continuation-hidden" },
    ]);
    expect(fullWidthAfterSpace.atomic).toMatchObject([{ from: 1, to: 4 }]);
    expect(hardBreakPlainText(fullWidthAfterSpace.state, 0, 6)).toBe("甲\n\u3000乙");

    const entity = inspect("甲\\\n&#32;乙");
    expect(entity.decorations).toMatchObject([
      { from: 1, to: 2, role: "hard-break-marker-hidden" },
    ]);
    expect(entity.atomic).toMatchObject([{ from: 1, to: 3 }]);
    expect(hardBreakPlainText(entity.state, 0, 9)).toBe("甲\n&#32;乙");

    const br = inspect("甲<br>\n     乙");
    expect(br.decorations).toMatchObject([{ from: 1, to: 5, role: "hard-break-tag-hidden" }]);
    expect(br.atomic).toMatchObject([{ from: 1, to: 6 }]);
    expect(hardBreakPlainText(br.state, 0, 12)).toBe("甲\n     乙");

    const soft = inspect("甲\n     乙");
    expect(soft.decorations).toEqual([]);
    expect(soft.atomic).toEqual([]);
    expect(hardBreakPlainText(soft.state, 0, 8)).toBe("甲\n     乙");
  });

  it("keeps literal markers before a standalone tag outside an ended container", () => {
    const listLazy = inspect("- 甲\\\n<br>");
    expect(listLazy.decorations).toMatchObject([{ from: 4, to: 9, role: "hard-break-tag-hidden" }]);
    expect(listLazy.decorations).not.toMatchObject([
      expect.objectContaining({ role: "hard-break-marker-hidden" }),
    ]);
    expect(hardBreakPlainText(listLazy.state, 0, 9)).toBe("- 甲\\");

    const listSpacesLazy = inspect("- 甲  \n<br>");
    expect(listSpacesLazy.decorations).toMatchObject([
      { from: 5, to: 10, role: "hard-break-tag-hidden" },
    ]);
    expect(hardBreakPlainText(listSpacesLazy.state, 0, 10)).toBe("- 甲  ");

    const quoteLazy = inspect("> 甲\\\n<br>");
    expect(quoteLazy.decorations).toMatchObject([
      { from: 4, to: 9, role: "hard-break-tag-hidden" },
    ]);
    expect(hardBreakPlainText(quoteLazy.state, 0, 9)).toBe("> 甲\\");

    const deepPartial = inspect("> - 甲\\\n> <br>");
    expect(deepPartial.decorations).toMatchObject([
      { from: 6, to: 13, role: "hard-break-tag-hidden" },
    ]);
    expect(hardBreakPlainText(deepPartial.state, 0, 13)).toBe("> - 甲\\");

    const listQuoteLazy = inspect("- > 甲\\\n  <br>");
    expect(listQuoteLazy.decorations).toMatchObject([
      { from: 6, to: 13, role: "hard-break-tag-hidden" },
    ]);
    expect(hardBreakPlainText(listQuoteLazy.state, 0, 13)).toBe("- > 甲\\");

    const attrsLazy = inspect('- 甲\\\n<BR title="x" />  ');
    expect(attrsLazy.decorations).toMatchObject([
      { from: 4, to: 21, role: "hard-break-tag-hidden" },
    ]);
    expect(hardBreakPlainText(attrsLazy.state, 2, attrsLazy.state.doc.length)).toBe("甲\\  ");
  });

  it("keeps real hard breaks inside continued containers or with a non-single tag line", () => {
    for (const [doc, markers] of [
      ["- 甲\\\n  <br>", 2],
      ["> 甲\\\n> <br>", 2],
      ["> - 甲\\\n>   <br>", 2],
      ['- 甲\\\n  <BR title="x" />', 2],
      ["- 甲\\\n<br>乙", 2],
      ["- 甲\\\n<br><br>", 3],
      ["甲\\\n<br>", 2],
    ] as const) {
      const result = inspect(doc);
      expect(result.decorations).toMatchObject([
        { role: "hard-break-marker-hidden" },
        ...Array.from({ length: markers - 1 }, () => ({ role: "hard-break-widget" })),
      ]);
    }
    expect(hardBreakPlainText(inspect("- 甲\\\n  <br>").state, 0, 11)).toBe("- 甲\n\n");
    expect(hardBreakPlainText(inspect("- 甲\\\n<br>乙").state, 0, 10)).toBe("- 甲\n\n乙");
    expect(hardBreakPlainText(inspect("- 甲\\\n<br><br>").state, 0, 13)).toBe("- 甲\n\n\n");
  });

  it("preserves ASCII spaces before break tags and real hard breaks as literal content", () => {
    // 旧文档里的「奇数反斜杠 + 空格 + 合法换行标记」中的空格是正文字符：
    // 投影与纯文本复制都必须保留它，不能再当成隐藏的保护空格吞掉。
    const BS = "\\";
    const cases: readonly (readonly [string, string, number])[] = [
      [`甲${BS} <br>乙`, `甲${BS} \n乙`, 3],
      [`甲${BS}${BS}${BS} <br>乙`, `甲${BS}${BS}${BS} \n乙`, 5],
      [`甲${BS} <BR />乙`, `甲${BS} \n乙`, 3],
      [`甲${BS} ${BS}\n乙`, `甲${BS} \n乙`, 3],
      [`甲${BS}${BS}${BS} ${BS}\n乙`, `甲${BS}${BS}${BS} \n乙`, 5],
    ];
    for (const [doc, expectedPlain, markerFrom] of cases) {
      const result = inspect(doc);
      expect(result.decorations[0]?.from).toBe(markerFrom);
      expect(result.atomic[0]?.from).toBe(markerFrom);
      expect(hardBreakPlainText(result.state, 0, result.state.doc.length)).toBe(expectedPlain);
      expect(result.state.doc.toString()).toBe(doc);
    }
  });

  it("preserves ASCII spaces before a multiline break tag as literal content", () => {
    const ONE = String.fromCharCode(92);
    const THREE = ONE.repeat(3);
    const LF = String.fromCharCode(10);
    const cases: readonly (readonly [string, number, string])[] = [
      ["甲C:" + ONE + " <br" + LF + "/>乙", 5, "甲C:" + ONE + " " + LF + "乙"],
      ["甲C:" + THREE + " <br" + LF + "/>乙", 7, "甲C:" + THREE + " " + LF + "乙"],
      ["甲C:" + ONE + " <BR" + LF + ' title="前>后">乙', 5, "甲C:" + ONE + " " + LF + "乙"],
    ];
    for (const [doc, tagFrom, expectedPlain] of cases) {
      const result = inspect(doc);
      expect(result.decorations).toHaveLength(1);
      expect(result.decorations[0]?.from).toBe(tagFrom);
      expect(result.atomic[0]?.from).toBe(tagFrom);
      expect(hardBreakPlainText(result.state, 0, result.state.doc.length)).toBe(expectedPlain);
      expect(result.state.doc.toString()).toBe(doc);
    }
  });

  it("preserves spaces around line-end and closing-tail break tags in plain text", () => {
    const ONE = String.fromCharCode(92);
    const THREE = ONE.repeat(3);
    const LF = String.fromCharCode(10);
    const cases: readonly (readonly [string, string])[] = [
      // 行尾标签 + 物理换行（非文末）：空格与反斜杠都保留
      ["甲" + ONE + " <br>" + LF + "乙", "甲" + ONE + " " + LF + "乙"],
      ["甲" + ONE + " <BR />" + LF + "乙", "甲" + ONE + " " + LF + "乙"],
      ["甲" + THREE + " <br>" + LF + "乙", "甲" + THREE + " " + LF + "乙"],
      ["> 甲" + ONE + " <br>" + LF + "> 乙", "> 甲" + ONE + " " + LF + "乙"],
      ["- 甲" + ONE + " <br>" + LF + "  乙", "- 甲" + ONE + " " + LF + "乙"],
      // closingTail：标签后只剩闭合标记/地址
      ["**甲" + ONE + " <br>**", "**甲" + ONE + " **"],
      ["[甲" + ONE + " <br>](./x)", "[甲" + ONE + " ](./x)"],
      // 对照：行内形状与文末行尾
      ["甲" + ONE + " <br>乙", "甲" + ONE + " " + LF + "乙"],
      ["甲" + ONE + " <br>", "甲" + ONE + " " + LF],
    ];
    for (const [doc, expectedPlain] of cases) {
      const result = inspect(doc);
      expect(hardBreakPlainText(result.state, 0, result.state.doc.length)).toBe(expectedPlain);
      expect(result.state.doc.toString()).toBe(doc);
    }
    // 多空格与「偶数反斜杠 + 空格」同样原样保留（空格是正文，不是配对反斜杠）。
    for (const [doc, expectedPlain] of [
      ["甲" + ONE + "  <br>" + LF + "乙", "甲" + ONE + "  " + LF + "乙"],
      ["甲" + ONE + ONE + " <br>" + LF + "乙", "甲" + ONE + ONE + " " + LF + "乙"],
    ] as const) {
      expect(hardBreakPlainText(inspect(doc).state, 0, inspect(doc).state.doc.length)).toBe(
        expectedPlain,
      );
    }
  });

  it("keeps non-guard spaces, tabs and code untouched", () => {
    // 空格、Tab 与行内代码里的类似形状都原样保留（配对反斜杠另见下一组用例）。
    const BS = "\\";
    const cases: readonly (readonly [string, string])[] = [
      [`甲${BS}  <br>乙`, "  "], // 两个空格：不是保护空格
      [`甲${BS}\t<br>乙`, "\t"], // Tab：不是 ASCII 空格
      ["甲`" + BS + " <br>`乙", " "], // 反斜杠与标签都在行内代码里
    ];
    for (const [doc, mustKeep] of cases) {
      const result = inspect(doc);
      const plain = hardBreakPlainText(result.state, 0, result.state.doc.length);
      // 每种形状都必须保留它那一段非保护空白。
      expect(plain.length).toBeGreaterThan(0);
      expect(plain).toContain(mustKeep);
      // 原文逐字保留。
      expect(result.state.doc.toString()).toBe(doc);
    }
  });

  it("hides the paired backslash next to legal break markers (same rule as table cells)", () => {
    // 标记左侧偶数个（≥2）连续反斜杠时，末尾 1 个是为标记配对转义的，属于换行源码跨度：
    // WYSIWYG 与纯文本复制都必须把它一起隐藏，显示/复制 `C:\` + 换行而不是 `C:\\` + 换行。
    // 只隐藏紧贴标记的**最后 1 个**，其余反斜杠仍逐字可见（与表格 Lane B 同口径）。
    const BS = "\\";
    const LF = "\n";
    const cases: readonly (readonly [string, number, number, string])[] = [
      // [源码, 装饰起点, 装饰终点, 期望纯文本]
      [`C:${BS}${BS}<br>`, 3, 8, `C:${BS}${LF}`],
      [`C:${BS}${BS}<br>乙`, 3, 8, `C:${BS}${LF}乙`],
      [`C:${BS}${BS}${BS}${BS}<br>乙`, 5, 10, `C:${BS}${BS}${BS}${LF}乙`],
      [`C:${BS}${BS}${BS}${LF}b`, 3, 5, `C:${BS}${LF}b`],
      [`C:${BS}${BS}${BS}${BS}${BS}${LF}b`, 5, 7, `C:${BS}${BS}${BS}${LF}b`],
    ];
    for (const [doc, decoFrom, decoTo, expectedPlain] of cases) {
      const result = inspect(doc);
      expect(result.decorations).toMatchObject([{ from: decoFrom, to: decoTo }]);
      expect(hardBreakPlainText(result.state, 0, result.state.doc.length)).toBe(expectedPlain);
      // 原文逐字保留（只做装饰，不改文档）。
      expect(result.state.doc.toString()).toBe(doc);
    }
  });

  it("keeps odd backslash runs and code spans literal (no paired backslash to hide)", () => {
    const BS = "\\";
    const LF = "\n";
    // 奇数个反斜杠会把标记转义掉：`<br>` 不是标签、LF 不是硬换行，全部保持原文。
    // 单个反斜杠 + LF 仍是合法硬换行（无配对反斜杠可隐藏，只隐藏标记自身）。
    for (const doc of [`C:${BS}<br>乙`, `C:${BS}${BS}${BS}<br>乙`, "C:`" + BS + BS + "<br>`乙"]) {
      const result = inspect(doc);
      expect(result.decorations).toEqual([]);
      expect(hardBreakPlainText(result.state, 0, result.state.doc.length)).toBe(doc);
      expect(result.state.doc.toString()).toBe(doc);
    }
    const single = inspect(`C:${BS}${LF}b`);
    expect(single.decorations).toMatchObject([{ from: 2, to: 3 }]);
    expect(hardBreakPlainText(single.state, 0, single.state.doc.length)).toBe(`C:${LF}b`);
  });

  it("produces no decorations in source mode", () => {
    const result = inspect("甲<br>乙", { source: true });
    expect(result.decorations).toEqual([]);
    expect(result.atomic).toEqual([]);
  });

  it("prioritises legal br tags over MDX components in mdx mode", () => {
    const result = inspect("甲<BR />乙", { mdxMode: true });
    expect(result.state.field(markdownRangeIndexField).byKind("mdx-jsx")).toEqual([]);
    expect(result.decorations).toMatchObject([{ from: 1, to: 7, role: "hard-break-widget" }]);
  });
});
