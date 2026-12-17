import { describe, expect, it } from "vitest";
import {
  compileToTokens,
  exportDocumentHtml,
  renderFragmentHtml,
  renderStaticHtml,
  type LineBreakToken,
  type TableToken,
} from "../src/index.ts";

/**
 * # 表格单元格内换行导出保真（GFM 表格 + 内联 `<br>`）
 *
 * GFM 表格的一行只能承载**一条物理行**，单元格内的换行唯一合法表示是内联 `<br>`。
 * 本轮之前，编译器把单元格里所有内联 HTML 都降级成文本（`convertInlineTokens` 的
 * `default` 分支），导出 HTML 里 `<br>` 变成字面 `&lt;br&gt;`，浏览器里也就没有换行。
 *
 * 本套件固定新语义与它的**边界**：
 * - 只有「表格单元格 + 无属性 br 的合法拼写」是换行；
 * - 带属性 br、任意其它标签、代码 span、转义、链接目的地、字面实体都**不是**换行；
 * - 表格结构（th/td 数量、行数）不因换行 token 改变；
 * - 源文档（token）与导出 HTML（默认渲染器 / standalone / linked / 片段）分别断言。
 */

const CELL_BREAK = "<br>";
const CELL_BREAK_SELF_CLOSING = "<br />";
const CELL_BREAK_TIGHT = "<br/>";

/** 一张 2×2 表格；`cell` 放进表体第 1 行第 1 列。 */
function tableWithCell(cell: string, headerCell = "A"): string {
  return ["| " + headerCell + " | B |", "| --- | --- |", `| ${cell} | z |`].join("\n");
}

/** 递归收集 token 树里的换行 token。 */
function findLineBreaks(nodes: readonly unknown[]): LineBreakToken[] {
  const found: LineBreakToken[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const record = node as Record<string, unknown>;
    if (record.type === "br") {
      found.push(record as unknown as LineBreakToken);
    }
    for (const value of Object.values(record)) {
      if (Array.isArray(value)) {
        found.push(...findLineBreaks(value));
      } else if (value && typeof value === "object") {
        // 嵌套容器（如表格的 `rows: TableCellToken[][]`）里，数组元素本身也是数组：
        // 只递归 Array 值会漏掉内层 `[[cell]]`，这里对单个对象同样向下走。
        found.push(...findLineBreaks([value]));
      }
    }
  }
  return found;
}

function firstTable(markdown: string): TableToken {
  const [first] = compileToTokens(markdown).tokens;
  if (!first || first.type !== "table") {
    throw new Error("文档首块必须是表格");
  }
  return first as TableToken;
}

/** 导出文档里的 `<div id="content">` 正文区。 */
function contentRegion(documentHtml: string): string {
  const match = /<div id="content">([\s\S]*?)\n\s*<\/div>\n\s*<script>/.exec(documentHtml);
  if (!match) {
    throw new Error('导出文档里找不到 <div id="content"> 正文区');
  }
  return match[1] ?? "";
}

/** 单元格内的 `<br />` 数量与 `<td>` / `<th>` 数量（结构保真用）。 */
function structure(html: string): { breaks: number; td: number; th: number } {
  return {
    breaks: (html.match(/<br \/>/g) ?? []).length,
    td: (html.match(/<td\b/g) ?? []).length,
    th: (html.match(/<th\b/g) ?? []).length,
  };
}

describe("表格单元格换行：源文档 token", () => {
  it("表头与表体单元格的无属性 <br> 都产出 br token，raw 保留原拼写", () => {
    for (const spelling of [CELL_BREAK, CELL_BREAK_SELF_CLOSING, CELL_BREAK_TIGHT, "<BR>"]) {
      const table = firstTable(tableWithCell(`上${spelling}下`, `甲${spelling}乙`));
      const headerBreak = findLineBreaks(table.header[0]?.tokens ?? []);
      const bodyBreak = findLineBreaks(table.rows[0]?.[0]?.tokens ?? []);
      expect(headerBreak).toHaveLength(1);
      expect(bodyBreak).toHaveLength(1);
      expect(headerBreak[0]?.raw).toBe(spelling);
      expect(bodyBreak[0]?.raw).toBe(spelling);
      // 单元格源码文本（非 token 路径）不受影响：源码永远只有一条物理行。
      expect(table.rows[0]?.[0]?.text).toBe(`上${spelling}下`);
    }
  });

  it("br token 在单元格内联序列里的位置与源码一致（前后都是文本）", () => {
    const table = firstTable(tableWithCell("上<br>下"));
    const types = (table.rows[0]?.[0]?.tokens ?? []).map((token) => token.type);
    expect(types).toEqual(["text", "br", "text"]);
  });

  it("强调 / 链接文本里的 <br> 也继承单元格上下文", () => {
    const table = firstTable(tableWithCell("**强<br>调**", "[链<br>接](https://example.com)"));
    // 表头单元格里链接文本内部的换行
    expect(findLineBreaks(table.header[0]?.tokens ?? [])).toHaveLength(1);
    expect(findLinks(table.header[0]?.tokens ?? [])).toEqual(["https://example.com"]);
    // 表体单元格里强调内部的换行
    expect(findLineBreaks(table.rows[0]?.[0]?.tokens ?? [])).toHaveLength(1);
  });

  it("带属性的 br 与其它内联 HTML 仍然是文本，不产出 br token", () => {
    for (const source of [
      'x<br class="line">y',
      "x<br data-x>y",
      "x<span>y</span>",
      "x<b>y</b>",
      "x<!-- 注释 -->y",
    ]) {
      const table = firstTable(tableWithCell(source));
      expect(findLineBreaks(table.rows[0]?.[0]?.tokens ?? [])).toHaveLength(0);
    }
  });

  it("代码 span / 转义 / 链接目的地 / 字面实体都不是换行", () => {
    const cases: ReadonlyArray<{ readonly source: string; readonly expectBreak: boolean }> = [
      { source: "`a<br>b`", expectBreak: false },
      { source: "``a<br />b``", expectBreak: false },
      { source: "a\\<br>b", expectBreak: false },
      { source: "a\\<br/>b", expectBreak: false },
      { source: "[a](<br>)", expectBreak: false },
      { source: "&lt;br&gt;", expectBreak: false },
      { source: "&lt;br /&gt;", expectBreak: false },
    ];
    for (const { source, expectBreak } of cases) {
      const table = firstTable(tableWithCell(source));
      const breaks = findLineBreaks(table.rows[0]?.[0]?.tokens ?? []);
      // 断言失败时用例名不足以定位 source，故把 source 拼进失败信息。
      const matched = breaks.length === (expectBreak ? 1 : 0);
      expect(matched ? "ok" : `unexpected break count for ${source}`).toBe("ok");
    }
  });

  it("表格外的内联 <br> 不在本议题范围内（段落仍是转义文本）", () => {
    const { tokens } = compileToTokens("上<br>下");
    expect(findLineBreaks(tokens)).toHaveLength(0);
  });
});

function findLinks(nodes: readonly unknown[]): string[] {
  const found: string[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const record = node as Record<string, unknown>;
    if (record.type === "link" && typeof record.href === "string") {
      found.push(record.href);
    }
    for (const value of Object.values(record)) {
      if (Array.isArray(value)) {
        found.push(...findLinks(value));
      }
    }
  }
  return found;
}

describe("表格单元格换行：默认渲染器输出", () => {
  it("三种拼写都导出 <br />，且 td/th 数量与行数不变", () => {
    for (const spelling of [CELL_BREAK, CELL_BREAK_SELF_CLOSING, CELL_BREAK_TIGHT]) {
      const markdown = tableWithCell(`上${spelling}下`);
      for (const includeMarkers of [true, false]) {
        const html = renderStaticHtml(markdown, { includeMarkers }).html;
        expect(html).toContain("<td>上<br />下</td>");
        expect(structure(html)).toEqual({ breaks: 1, td: 2, th: 2 });
        // 标记不得以字面字符进入输出（基线缺陷正是这里）。
        expect(html).not.toContain("&lt;br");
        expect(html).not.toContain("&lt;BR");
      }
    }
  });

  it("表头单元格同样换行，且 <th> 数量不变", () => {
    const html = renderStaticHtml(tableWithCell("v", "甲<br>乙"), {
      includeMarkers: false,
    }).html;
    expect(html).toContain("<th>甲<br />乙</th>");
    expect(structure(html)).toEqual({ breaks: 1, td: 2, th: 2 });
  });

  it("一个单元格里的多个换行逐个发射，不合并、不影响其它列", () => {
    const html = renderStaticHtml(tableWithCell("1<br>2<br />3"), {
      includeMarkers: false,
    }).html;
    expect(html).toContain("<td>1<br />2<br />3</td>");
    expect(structure(html).breaks).toBe(2);
  });

  it("单元格首尾的换行也是真实换行", () => {
    const head = renderStaticHtml(tableWithCell("<br>下"), { includeMarkers: false }).html;
    expect(head).toContain("<td><br />下</td>");
    const tail = renderStaticHtml(tableWithCell("上<br>"), { includeMarkers: false }).html;
    expect(tail).toContain("<td>上<br /></td>");
  });

  it("对照：带属性 br / 其它标签仍按基线转义，且不产生 <br />", () => {
    for (const source of ['x<br class="line">y', "x<span>y</span>"]) {
      const html = renderStaticHtml(tableWithCell(source), { includeMarkers: false }).html;
      expect(html).not.toContain("<br />");
      expect(html).toContain("&lt;");
    }
  });

  it("对照：代码 span / 转义 / 实体在单元格里保持字面，不变成换行", () => {
    const code = renderStaticHtml(tableWithCell("`a<br>b`"), { includeMarkers: false }).html;
    expect(code).toContain("<td><code>a&lt;br&gt;b</code></td>");
    expect(code).not.toContain("<br />");

    const escaped = renderStaticHtml(tableWithCell("a\\<br>b"), {
      includeMarkers: false,
    }).html;
    expect(escaped).toContain("<td>a&lt;br&gt;b</td>");
    expect(escaped).not.toContain("<br />");

    // 实体在语义层只解一次：`&lt;br&gt;` 是**文本** `<br>`，不是内联 HTML token，
    // 因此输出仍是转义后的字面 `&lt;br&gt;`（不会变成换行，也不再出现旧的二次转义）。
    const entity = renderStaticHtml(tableWithCell("&lt;br&gt;"), {
      includeMarkers: false,
    }).html;
    expect(entity).toContain("<td>&lt;br&gt;</td>");
    expect(entity).not.toContain("<br />");
  });

  it("强调 / 链接文本里的换行保持在容器内", () => {
    const html = renderStaticHtml(tableWithCell("**强<br>调**"), {
      includeMarkers: false,
    }).html;
    expect(html).toContain("<td><strong>强<br />调</strong></td>");
    const link = renderStaticHtml(tableWithCell("[链<br>接](https://example.com)"), {
      includeMarkers: false,
    }).html;
    expect(link).toContain('<a href="https://example.com">链<br />接</a>');
  });

  it("单元格内转义管道与换行共存：列边界不被换行破坏", () => {
    const html = renderStaticHtml(tableWithCell("a\\|b<br>c"), { includeMarkers: false }).html;
    expect(html).toContain("<td>a|b<br />c</td>");
    expect(structure(html)).toEqual({ breaks: 1, td: 2, th: 2 });
  });
});

describe("表格单元格换行：真实导出管线 exportDocumentHtml", () => {
  it("standalone 与 linked 正文区都输出 <br />，且 td/th 数量不变", async () => {
    const markdown = [
      "# 表格换行",
      "",
      "| 表头 A | 表头 B |",
      "| --- | --- |",
      "| 上<br>下 | 2 |",
      "| 3<br />4 | 5 |",
      "",
      "表格之后。",
    ].join("\n");
    const result = await exportDocumentHtml(markdown);
    expect(result.title).toBe("表格换行");
    for (const documentHtml of [result.standaloneHtml, result.linkedHtml]) {
      const content = contentRegion(documentHtml);
      expect(content).toContain("<td>上<br />下</td>");
      expect(content).toContain("<td>3<br />4</td>");
      expect(structure(content)).toEqual({ breaks: 2, td: 4, th: 2 });
      expect(content).not.toContain("&lt;br");
    }
  });

  it("PDF 入口（exportDocumentHtml + printPageCss）的正文同样带 <br />", async () => {
    // PDF 由同一份 standalone HTML 经 WebView 打印得到，没有第二条渲染路径；
    // 这里钉住「打印样式介入后换行仍在」，原生 PDF 的视觉排版不在自动化范围内。
    const markdown = "| A | B |\n| --- | --- |\n| 上<br>下 | 2 |";
    const result = await exportDocumentHtml(markdown, {
      printPageCss: "@page { size: A4; margin: 15mm; }",
    });
    expect(contentRegion(result.standaloneHtml)).toContain("<td>上<br />下</td>");
    expect(structure(contentRegion(result.standaloneHtml))).toEqual({
      breaks: 1,
      td: 2,
      th: 2,
    });
  });

  it("renderFragmentHtml（复制为富文本）同样输出 <br />", () => {
    expect(renderFragmentHtml(tableWithCell("上<br>下"), { includeMarkers: false })).toContain(
      "<td>上<br />下</td>",
    );
  });
});
