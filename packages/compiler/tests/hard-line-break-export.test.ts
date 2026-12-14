import { describe, expect, it } from "vitest";
import {
  compileToTokens,
  exportDocumentHtml,
  renderFragmentHtml,
  renderStaticHtml,
  type LineBreakToken,
  type ParagraphToken,
} from "../src/index.ts";

/**
 * # 硬换行导出（CommonMark 0.31.2 §6.7）
 *
 * 段内的两种硬换行写法**都是标记**，不属于可见文本：
 * - `BS_BREAK`：行尾 `\` + 换行（本编辑器 Shift+Enter 写出的形式）；
 * - `SP_BREAK`：行尾两个以上空格 + 换行。
 *
 * 模板字符串里 `\` + 真换行会被 JS 当成续行吃掉，测试源码若直接写模板会得到
 * 「看起来有反斜杠、实际没有」的假用例，因此这两种写法统一用常量拼接源码。
 */
const BS_BREAK = "\\\n";
const SP_BREAK = "  \n";

/** 取第一个 `<p>` 的内部 HTML（`includeMarkers` 默认关闭，便于比对纯语义输出）。 */
function paragraphInner(markdown: string, includeMarkers = false): string {
  const { html } = renderStaticHtml(markdown, { includeMarkers });
  return /<p[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "";
}

/**
 * 硬换行的**结构指纹**：把一段 HTML 归一成「被 `<br />` 切开的文本段序列」。
 *
 * 只断言「换行出现在哪里、两侧文本是什么」，刻意忽略 CommonMark 允许的渲染自由度：
 * - `<br />` 后面的排版换行（本仓库发射器不写，参考实现会写，浏览器渲染等价）；
 * - 续行前导空白（marked 段落 tokenizer 会保留，属既有行为，与硬换行语义无关）；
 * - 元素属性（标题 `id` / `data-heading-text` 等与本主题无关的字节）；
 * - `includeMarkers` 注入的 `cm-md-marker` 高亮 span。
 *
 * 归一后若硬换行丢失（基线缺陷即如此），段数会变成 1，断言立刻失败。
 */
function breakShape(html: string): string[] {
  return html
    .replace(/<span class="cm-md-marker[^"]*">[^<]*<\/span>/g, "")
    .split("<br />")
    .map((segment) =>
      segment
        .replace(/<(\/?[a-z0-9]+)\b[^>]*>/gi, "<$1>")
        .replace(/\s+/g, " ")
        .trim(),
    );
}

/** 递归收集 token 树里的硬换行 token（引用 / 列表 / 强调等容器结构无关）。 */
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

/** 文档首段的行内 token 序列（缺省为空数组，便于断言顺序）。 */
function firstParagraphInlineTokens(markdown: string): readonly unknown[] {
  const [first] = compileToTokens(markdown).tokens;
  return (first as ParagraphToken | undefined)?.tokens ?? [];
}

/** 导出文档里 `<div id="content">` 的正文区（不包含 `<style>` / 内联脚本）。 */
function contentRegion(documentHtml: string): string {
  const match = /<div id="content">([\s\S]*?)\n\s*<\/div>\n\s*<script>/.exec(documentHtml);
  if (!match) {
    throw new Error('导出文档里找不到 <div id="content"> 正文区');
  }
  return match[1] ?? "";
}

/**
 * CommonMark 0.31.2 §6.7「Hard line breaks」示例 **633–639** 的原文与官方期望输出。
 *
 * 期望值逐字取自规范（`https://spec.commonmark.org/0.31.2/spec.txt`），用于证明
 * 「段内真实换行结构」与规范一致；排版空白与属性字节由 `breakShape` 归一，
 * 见该函数注释。
 */
const HARD_LINE_BREAK_SPEC_EXAMPLES: ReadonlyArray<{
  readonly example: string;
  readonly case: string;
  readonly markdown: string;
  readonly html: string;
}> = [
  {
    example: "633",
    case: "行尾两个空格",
    markdown: "foo" + SP_BREAK + "baz",
    html: "<p>foo<br />\nbaz</p>",
  },
  {
    example: "634",
    case: "行尾反斜杠",
    markdown: "foo" + BS_BREAK + "baz",
    html: "<p>foo<br />\nbaz</p>",
  },
  {
    example: "635",
    case: "多于两个空格",
    markdown: "foo       \nbaz",
    html: "<p>foo<br />\nbaz</p>",
  },
  {
    example: "636",
    case: "空格写法 + 续行前导空白",
    markdown: "foo" + SP_BREAK + "     bar",
    html: "<p>foo<br />\nbar</p>",
  },
  {
    example: "637",
    case: "反斜杠写法 + 续行前导空白",
    markdown: "foo" + BS_BREAK + "     bar",
    html: "<p>foo<br />\nbar</p>",
  },
  {
    example: "638",
    case: "强调内（空格写法）",
    markdown: "*foo" + SP_BREAK + "bar*",
    html: "<p><em>foo<br />\nbar</em></p>",
  },
  {
    example: "639",
    case: "强调内（反斜杠写法）",
    markdown: "*foo" + BS_BREAK + "bar*",
    html: "<p><em>foo<br />\nbar</em></p>",
  },
];

describe("CommonMark 0.31.2 §6.7 示例 633–639：段内真实换行结构", () => {
  for (const { example, case: title, markdown, html } of HARD_LINE_BREAK_SPEC_EXAMPLES) {
    it(`示例 ${example}：${title}`, () => {
      const rendered = renderStaticHtml(markdown, { includeMarkers: false }).html;
      // 结构指纹：段数 = 硬换行数 + 1，每段文本与规范逐段对应。
      expect(breakShape(rendered)).toEqual(breakShape(html));
      expect(rendered).toContain("<br />");
      // 反斜杠 / 行尾空格是标记，绝不能以字面字符漏进导出 HTML。
      expect(rendered).not.toContain("&lt;br");
    });
  }

  it("两种写法导出完全相同的 HTML（标记不进入可见输出）", () => {
    const backslash = renderStaticHtml("甲" + BS_BREAK + "乙").html;
    const spaces = renderStaticHtml("甲" + SP_BREAK + "乙").html;
    expect(backslash).toBe(spaces);
    expect(backslash).toContain("<p>甲<br />乙</p>");
  });

  it("连续两种写法：逐个发射 <br />，不合并、不退化", () => {
    const markdown = "甲" + BS_BREAK + "乙" + SP_BREAK + "丙";
    expect(paragraphInner(markdown)).toBe("甲<br />乙<br />丙");
  });

  it("发射的是自闭合 <br />，而不是 <br> 或转义后的文本", () => {
    const html = renderStaticHtml("甲" + BS_BREAK + "乙", { includeMarkers: false }).html;
    expect(html).toContain("<br />");
    expect(html).not.toContain("<br>");
    expect(html).not.toContain("&lt;br /&gt;");
    // 字面反斜杠不得出现在正文里（`甲\` 只可能来自标记泄漏）。
    expect(html).not.toContain("甲\\");
  });
});

describe("硬换行 token 运输：保留身份，不降级为文本", () => {
  it("反斜杠写法得到 br token，raw 保留源写法", () => {
    const tokens = firstParagraphInlineTokens("甲" + BS_BREAK + "乙");
    expect(tokens).toEqual([
      { type: "text", raw: "甲", text: "甲" },
      { type: "br", raw: "\\\n" },
      { type: "text", raw: "乙", text: "乙" },
    ]);
  });

  it("空格写法得到同一个 br token，只差 raw", () => {
    const tokens = firstParagraphInlineTokens("甲" + SP_BREAK + "乙");
    expect(tokens[1]).toEqual({ type: "br", raw: "  \n" });
  });

  it("两个以上空格同样是硬换行", () => {
    const tokens = firstParagraphInlineTokens("甲       \n乙");
    expect(tokens[1]).toEqual({ type: "br", raw: "       \n" });
  });

  it("includeMarkers 默认开启时不把 <br /> 包进语法标记 span", () => {
    const html = renderStaticHtml("**甲" + BS_BREAK + "乙**").html;
    // 行内语法标记仍然照常披露……
    expect(html).toContain('<span class="cm-md-marker cm-md-marker--bold">**</span>');
    expect(html).toContain("<strong");
    // ……但硬换行没有可见标记，不能被包起来。
    expect(html).toContain("<br />");
    expect(html).not.toMatch(/<span class="cm-md-marker[^"]*">\s*<br \/>/);
  });

  it("token 树里没有残留的 `\\` + 换行文本节点", () => {
    const markdown = "甲" + BS_BREAK + "乙" + SP_BREAK + "丙";
    const breaks = findLineBreaks(compileToTokens(markdown).tokens);
    expect(breaks).toHaveLength(2);
    for (const br of breaks) {
      expect(br.type).toBe("br");
      expect(typeof br.raw).toBe("string");
      expect(br.raw).toMatch(/^(?:\\\n| {2,}\n)$/u);
    }
  });
});

describe("容器内硬换行：正文 / 引用 / 列表 / 强调 / 链接 / 提示块", () => {
  it("正文段落", () => {
    expect(paragraphInner("甲" + BS_BREAK + "乙")).toBe("甲<br />乙");
  });

  it("引用块内段落", () => {
    const html = renderStaticHtml("> 甲" + BS_BREAK + "> 乙", { includeMarkers: false }).html;
    expect(html).toBe("<blockquote>\n<p>甲<br />乙</p>\n</blockquote>\n");
  });

  it("紧凑列表项（行内内容，不额外包 <p>）", () => {
    expect(renderStaticHtml("- 甲" + BS_BREAK + "  乙", { includeMarkers: false }).html).toBe(
      "<ul>\n<li>甲<br />乙</li>\n</ul>\n",
    );
    expect(renderStaticHtml("- 甲" + SP_BREAK + "  乙", { includeMarkers: false }).html).toBe(
      "<ul>\n<li>甲<br />乙</li>\n</ul>\n",
    );
  });

  it("宽松列表项（块级段落内）", () => {
    const markdown = "- 甲" + BS_BREAK + "  乙\n\n- 丙";
    expect(renderStaticHtml(markdown, { includeMarkers: false }).html).toContain(
      "<li><p>甲<br />乙</p>",
    );
  });

  it("有序列表与嵌套列表各自保留硬换行", () => {
    const ordered = "1. 甲" + BS_BREAK + "   乙";
    expect(renderStaticHtml(ordered, { includeMarkers: false }).html).toContain(
      "<li>甲<br />乙</li>",
    );

    const nested = "- 甲" + BS_BREAK + "  乙\n  - 丙" + BS_BREAK + "    丁";
    expect(findLineBreaks(compileToTokens(nested).tokens)).toHaveLength(2);
    expect(renderStaticHtml(nested, { includeMarkers: false }).html).toContain(
      "<li>丙<br />丁</li>",
    );
  });

  it("任务列表项", () => {
    const html = renderStaticHtml("- [x] 甲" + BS_BREAK + "  乙", { includeMarkers: false }).html;
    expect(html).toContain('class="task-list-item"');
    expect(html).toContain("甲<br />乙</li>");
  });

  it("强调：粗体 / 斜体 / 嵌套内联", () => {
    expect(paragraphInner("**甲" + BS_BREAK + "乙**")).toBe("<strong>甲<br />乙</strong>");
    expect(paragraphInner("*甲" + SP_BREAK + "乙*")).toBe("<em>甲<br />乙</em>");
    expect(paragraphInner("*甲 **乙" + BS_BREAK + "丙***")).toBe(
      "<em>甲 <strong>乙<br />丙</strong></em>",
    );
  });

  it("链接文本内", () => {
    expect(paragraphInner("[甲" + BS_BREAK + "乙](https://example.com)")).toBe(
      '<a href="https://example.com">甲<br />乙</a>',
    );
  });

  it("容器指令（callout）正文内", () => {
    const markdown = ":::tip 标题\n甲" + BS_BREAK + "乙\n:::";
    const { html } = renderStaticHtml(markdown, { includeMarkers: false });
    expect(html).toContain('<div class="cm-callout__body"><p>甲<br />乙</p>');
  });

  it("删除线 / 高亮的内容内（emitter 中各自独立的 case）", () => {
    expect(paragraphInner("~~甲" + BS_BREAK + "乙~~")).toBe("<del>甲<br />乙</del>");
    expect(paragraphInner("==甲" + BS_BREAK + "乙==")).toBe("<mark>甲<br />乙</mark>");
  });

  it("Setext 多行标题：可见文本发射 <br />（唯一会进标题的硬换行）", () => {
    // 注意：`data-heading-text` 是源文本快照，仍会带着源写法（既有行为，与可见文本无关，
    // 导出模板的锚点兜底会清掉标点）；因此这里断言可见文本，不对该属性做约束。
    for (const markdown of ["甲" + BS_BREAK + "乙\n===", "甲" + SP_BREAK + "乙\n==="]) {
      const html = renderStaticHtml(markdown, { includeMarkers: false }).html;
      expect(html).toContain(">甲<br />乙</h1>");
      expect(findLineBreaks(compileToTokens(markdown).tokens)).toHaveLength(1);
    }
  });
});

describe("行尾风格：CRLF 文档同样发射 <br />", () => {
  // 反斜杠 + CRLF / 两个空格 + CRLF（Windows 来源文档最常见的写法）。
  const CRLF_BREAK = "\\\r\n";
  const CRLF_SPACE_BREAK = "  \r\n";

  it("反斜杠 / 两个以上空格 + CRLF", () => {
    for (const markdown of ["甲" + CRLF_BREAK + "乙", "甲" + CRLF_SPACE_BREAK + "乙"]) {
      // marked 把行尾归一成 LF，raw 里不会残留 `\r`。
      const tokens = firstParagraphInlineTokens(markdown);
      expect(tokens[1]).toMatchObject({ type: "br" });
      expect((tokens[1] as LineBreakToken).raw).toMatch(/^(?:\\\n| {2,}\n)$/u);
      expect(renderStaticHtml(markdown, { includeMarkers: false }).html).toBe(
        "<p>甲<br />乙</p>\n",
      );
    }
  });

  it("CRLF 下的软换行仍是字面换行（对照）", () => {
    const { html } = renderStaticHtml("甲\r\n乙", { includeMarkers: false });
    expect(html).not.toContain("<br />");
    expect(findLineBreaks(compileToTokens("甲\r\n乙").tokens)).toHaveLength(0);
    expect(html).toContain("<p>甲");
  });
});

describe("对照：硬换行之外的既有行为保持不变", () => {
  it("普通软换行仍是字面换行文本，不发射 <br />", () => {
    const { html } = renderStaticHtml("甲\n乙", { includeMarkers: false });
    expect(html).toBe("<p>甲\n乙</p>\n");
    expect(findLineBreaks(compileToTokens("甲\n乙").tokens)).toHaveLength(0);
  });

  it("软换行与硬换行混排时只转换真正的硬换行", () => {
    const markdown = "甲\n乙" + BS_BREAK + "丙\n丁";
    expect(paragraphInner(markdown)).toBe("甲\n乙<br />丙\n丁");
  });

  it("段末手打反斜杠（规范示例 644）：保持字面反斜杠，不产生换行", () => {
    const trailingBackslash = "\\";
    // 两种输入：文末无换行 / 文末只有这一个换行。
    for (const markdown of ["foo" + trailingBackslash, "foo" + trailingBackslash + "\n"]) {
      const { html } = renderStaticHtml(markdown, { includeMarkers: false });
      expect(html).toBe("<p>foo\\</p>\n");
      expect(findLineBreaks(compileToTokens(markdown).tokens)).toHaveLength(0);
    }
  });

  it("段末行尾空格（规范示例 645）：不产生换行", () => {
    const markdown = "foo  \n\nbar";
    const { html } = renderStaticHtml(markdown, { includeMarkers: false });
    expect(html).not.toContain("<br />");
    expect(findLineBreaks(compileToTokens(markdown).tokens)).toHaveLength(0);
    expect(html).toContain("<p>bar</p>");
  });

  it("转义反斜杠 `\\\\` 仍是字面反斜杠，不是硬换行", () => {
    const { html } = renderStaticHtml("foo\\\\", { includeMarkers: false });
    expect(html).toBe("<p>foo\\</p>\n");
  });

  it("行内代码 span 内的反斜杠与行尾空格保持原样（规范示例 640 / 641）", () => {
    expect(paragraphInner("`code" + SP_BREAK + "span`")).toBe("<code>code   span</code>");
    expect(paragraphInner("`code" + BS_BREAK + "span`")).toBe("<code>code\\ span</code>");
    expect(findLineBreaks(compileToTokens("`code" + BS_BREAK + "span`").tokens)).toHaveLength(0);
  });

  it("ATX 标题末尾的反斜杠与空格不产生换行（规范示例 646 / 647）", () => {
    expect(renderStaticHtml("### foo\\", { includeMarkers: false }).html).toContain(">foo\\</h3>");
    expect(renderStaticHtml("### foo" + SP_BREAK, { includeMarkers: false }).html).toContain(
      ">foo</h3>",
    );
    expect(findLineBreaks(compileToTokens("### foo\\").tokens)).toHaveLength(0);
  });

  it("围栏代码块内是字面文本，不发射 <br />", () => {
    const markdown = "```text\na" + BS_BREAK + "b\n```";
    const { html } = renderStaticHtml(markdown, { includeMarkers: false });
    // 代码块内容保持字面：反斜杠原样保留，换行仍是物理换行。
    expect(html).toBe('<pre><code class="hljs language-text">a\\\nb</code></pre>\n');
    expect(html).not.toContain("<br />");
  });

  it("表格单元格里的无属性 `<br />` 是换行（表格内联 HTML 策略已随表格换行议题放宽）", () => {
    const markdown = "| a | b |\n| --- | --- |\n| x<br />y | z |";
    const compiled = compileToTokens(markdown);
    // 单元格里**无属性**的内联 `<br>` 就是换行本身：产生 `br` token，导出为 `<br />`。
    expect(findLineBreaks(compiled.tokens)).toHaveLength(1);
    expect(renderStaticHtml(markdown, { includeMarkers: false }).html).toContain("<br />");
    // 但放宽只针对「表格单元格 + 无属性 br」这一个精确条件，其它原始 HTML 仍按基线转义。
    for (const source of [
      '| a | b |\n| --- | --- |\n| x<br class="k">y | z |',
      "| a | b |\n| --- | --- |\n| x<span>y</span> | z |",
    ]) {
      expect(findLineBreaks(compileToTokens(source).tokens)).toHaveLength(0);
      expect(renderStaticHtml(source, { includeMarkers: false }).html).not.toContain("<br />");
    }
    // 表格外的 `<br>` 走正文安全内联 HTML 投影（本 lane）：`br` 在白名单内，
    // 段落里输出真实 `<br />`，与表格单元格得到同一个换行元素。
    expect(paragraphInner("x<br />y")).toBe("x<br />y");
  });

  it("图片描述（image.alt）不经 token 运输：保留源写法，不发射 <br />", () => {
    // 既有行为：alt 取自 marked 的 `image.text`，因此反斜杠 / 行尾空格仍在属性里，
    // 与基线逐字节相同；它不属于 `LineBreakToken` 的契约范围。
    for (const markdown of ["![甲" + BS_BREAK + "乙](u.png)", "![甲" + SP_BREAK + "乙](u.png)"]) {
      const html = renderStaticHtml(markdown, { includeMarkers: false }).html;
      const alt = /alt="([^"]*)"/.exec(html)?.[1] ?? "";
      expect(alt).toMatch(/^甲(?:\\| {2})\n乙$/u);
      expect(html).not.toContain("<br />");
      expect(findLineBreaks(compileToTokens(markdown).tokens)).toHaveLength(0);
    }
  });
});

describe("真实导出管线：exportDocumentHtml / renderFragmentHtml", () => {
  it("两种写法在 linked 与 standalone 正文区都输出 <br />", async () => {
    for (const markdown of ["甲" + BS_BREAK + "乙", "甲" + SP_BREAK + "乙"]) {
      const result = await exportDocumentHtml(markdown);
      expect(result.standaloneHtml.startsWith("<!doctype html>")).toBe(true);
      expect(contentRegion(result.standaloneHtml)).toContain("<p>甲<br />乙</p>");
      expect(contentRegion(result.linkedHtml)).toContain("<p>甲<br />乙</p>");
      // 标记不得以字面字符进入导出文档。
      expect(contentRegion(result.standaloneHtml)).not.toContain("甲\\");
      expect(contentRegion(result.linkedHtml)).not.toContain("甲\\");
    }
  });

  it("多容器文档在两种导出里保持同样的换行结构", async () => {
    const markdown = [
      "# 标题",
      "",
      "正文" + BS_BREAK + "续行",
      "",
      "> 引用" + BS_BREAK + "> 续行",
      "",
      "- 列表" + SP_BREAK + "  续行",
      "",
      "**强调" + BS_BREAK + "续行**",
      "",
      "软换行段落\n仍然是一行文本",
    ].join("\n");

    const result = await exportDocumentHtml(markdown);

    for (const documentHtml of [result.standaloneHtml, result.linkedHtml]) {
      const content = contentRegion(documentHtml);
      expect(content).toContain("<p>正文<br />续行</p>");
      expect(content).toContain("<p>引用<br />续行</p>");
      expect(content).toContain("<li>列表<br />续行</li>");
      expect(content).toContain("<strong>强调<br />续行</strong>");
      // 对照：软换行段落保持字面换行，没有被升级成 <br />。
      expect(content).toContain("<p>软换行段落\n仍然是一行文本</p>");
    }
    expect(result.title).toBe("标题");
  });

  it("renderFragmentHtml（复制为富文本）同样输出 <br />", () => {
    expect(renderFragmentHtml("甲" + BS_BREAK + "乙")).toBe("<p>甲<br />乙</p>\n");
  });
});
