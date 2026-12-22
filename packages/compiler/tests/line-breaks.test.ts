import { describe, expect, it } from "vitest";

import {
  compileToTokens,
  exportDocumentHtml,
  renderFragmentHtml,
  renderStaticHtml,
  type BrToken,
  type InlineToken,
  type ParagraphToken,
  type TextToken,
} from "../src/index.ts";

function render(markdown: string): string {
  return renderStaticHtml(markdown, { includeMarkers: false }).html;
}

function firstParagraphTokens(markdown: string): InlineToken[] {
  const paragraph = compileToTokens(markdown).tokens.find(
    (token): token is ParagraphToken => token.type === "paragraph",
  );
  return paragraph?.tokens ?? [];
}

/** 递归收集 token 树里的所有 br（覆盖列表、表格、引用、强调、链接等容器） */
function collectBrTokens(tokens: readonly unknown[]): BrToken[] {
  const out: BrToken[] = [];
  const walk = (nodes: readonly unknown[]): void => {
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      const token = node as {
        type?: string;
        tokens?: unknown[];
        items?: { tokens?: unknown[] }[];
        header?: { tokens?: unknown[] }[];
        rows?: { tokens?: unknown[] }[][];
      };
      if (token.type === "br") out.push(token as BrToken);
      if (Array.isArray(token.tokens)) walk(token.tokens);
      if (Array.isArray(token.items)) {
        for (const item of token.items) if (item.tokens) walk(item.tokens);
      }
      if (Array.isArray(token.header)) {
        for (const cell of token.header) if (cell.tokens) walk(cell.tokens);
      }
      if (Array.isArray(token.rows)) {
        for (const row of token.rows) {
          for (const cell of row) if (cell.tokens) walk(cell.tokens);
        }
      }
    }
  };
  walk(tokens);
  return out;
}

describe("marked 词法 br：CommonMark / GFM 硬换行", () => {
  it.each([
    ["行尾反斜杠", "甲\\\n乙", "\\\n"],
    ["行尾两个空格", "甲  \n乙", "  \n"],
    ["行尾多个空格", "甲    \n乙", "    \n"],
    ["CRLF 反斜杠", "甲\\\r\n乙", "\\\n"],
    ["CRLF 两空格", "甲  \r\n乙", "  \n"],
    ["CR(旧 Mac) 反斜杠", "甲\\\r乙", "\\\n"],
  ])("%s → 保留为语义 br，不退化为 text", (_name, markdown, expectedRaw) => {
    const tokens = firstParagraphTokens(markdown);
    expect(tokens.map((token) => token.type)).toEqual(["text", "br", "text"]);
    const br = tokens.find((token): token is BrToken => token.type === "br");
    expect(br?.raw).toBe(expectedRaw);
    // 硬换行标记不得落进普通文本：两侧文本只保留正文
    const textTokens = tokens.filter((token): token is TextToken => token.type === "text");
    expect(textTokens.map((token) => token.text)).toEqual(["甲", "乙"]);
    expect(render(markdown)).toBe("<p>甲<br />\n乙</p>\n");
  });

  it("多行硬换行逐处保留，混用两种写法时各成一个 br", () => {
    const mixed = "甲  \n乙\\\n丙";
    expect(collectBrTokens(compileToTokens(mixed).tokens).map((t) => t.raw)).toEqual([
      "  \n",
      "\\\n",
    ]);
    expect(render(mixed)).toBe("<p>甲<br />\n乙<br />\n丙</p>\n");
  });
});

describe("GFM 行内原始 HTML br：合法标签只发射受控换行", () => {
  it.each([
    ["<br>"],
    ["<BR>"],
    ["<Br>"],
    ["<br/>"],
    ["<br />"],
    ["<br  />"],
    ["<br\t/>"],
    ["<br >"],
    ['<br class="x">'],
    ['<br title="a>b">'],
    ['<br onclick="alert(1)" style="color:red">'],
    ['<br\nclass="x">'],
  ])("识别 %j 为受控换行并保留 raw", (tag) => {
    const markdown = `甲${tag}乙`;
    const tokens = firstParagraphTokens(markdown);
    expect(tokens.map((token) => token.type)).toEqual(["text", "br", "text"]);
    expect((tokens[1] as BrToken).raw).toBe(tag);
    expect(render(markdown)).toBe("<p>甲<br />\n乙</p>\n");
    // 属性不透传、原始大小写不自证
    const html = render(markdown);
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("style");
    expect(html).not.toContain("class");
    expect(html).not.toContain("<BR");
  });

  it("独立成行的合法 br（HTML 块）同样规范为受控换行", () => {
    expect(render("<br>\n")).toBe("<br />\n");
    expect(render("<BR />\n")).toBe("<br />\n");
    expect(render('<br class="x" onclick="y">\n')).toBe("<br />\n");
    expect(render("<br>\n<br>\n")).toBe("<br />\n<br />\n");
    expect(collectBrTokens(compileToTokens("<br>\n").tokens)).toEqual([]);
  });

  it("段落内独立行的 br 命中，且不吞掉后续内容", () => {
    expect(render("甲\n<br>\n乙")).toBe("<p>甲\n<br />\n\n乙</p>\n");
    expect(render('甲\n<br class="x">\n乙')).toBe("<p>甲\n<br />\n\n乙</p>\n");
  });

  it("其它 HTML 块维持原有块级透传策略，不误判为换行", () => {
    expect(render("<div>\n<br>\n</div>\n")).toBe("<div>\n<br>\n</div>\n");
    expect(render("<div>甲<br>乙</div>")).toBe("<div>甲<br>乙</div>");
  });
});

describe("不误判：代码、转义、实体、其它 HTML、属性伪 br", () => {
  it("行内代码与代码块里的 br 保持字面量", () => {
    const inline = render("`甲<br>乙`");
    expect(inline).toBe("<p><code>甲&lt;br&gt;乙</code></p>\n");
    expect(collectBrTokens(compileToTokens("`甲<br>乙`").tokens)).toEqual([]);

    const fence = compileToTokens("```\n甲<br>乙\n甲\\\n乙\n```");
    expect(fence.tokens[0]?.type).toBe("code_block");
    expect(collectBrTokens(fence.tokens)).toEqual([]);
    expect(render("```\n甲<br>乙\n```")).toContain("甲");
  });

  it("反斜杠转义 < 后的伪 br 与转义 > 都保持文本", () => {
    expect(render("甲\\<br>乙")).toBe("<p>甲&lt;br&gt;乙</p>\n");
    expect(render("甲\\<br\\>乙")).toBe("<p>甲&lt;br&gt;乙</p>\n");
    expect(collectBrTokens(compileToTokens("甲\\<br>乙").tokens)).toEqual([]);
    expect(collectBrTokens(compileToTokens("甲\\<br\\>乙").tokens)).toEqual([]);
  });

  it("实体写法的 br 只解码一次为字面文本，不会变成换行元素", () => {
    // `&lt;br&gt;` 解码一次得到字面 `<br>`，再按文本转义输出，不得变成 <br /> 元素
    expect(render("甲&lt;br&gt;乙")).toBe("<p>甲&lt;br&gt;乙</p>\n");
    expect(render("甲&#60;br&#62;乙")).toBe("<p>甲&lt;br&gt;乙</p>\n");
    // 只解码一次：`&amp;lt;` 得到 `&lt;` 文本，不会继续解码成 `<`
    expect(render("甲&amp;lt;br&amp;gt;乙")).toBe("<p>甲&amp;lt;br&amp;gt;乙</p>\n");
    for (const markdown of ["甲&lt;br&gt;乙", "甲&#60;br&#62;乙", "甲&amp;lt;br&amp;gt;乙"]) {
      expect(collectBrTokens(compileToTokens(markdown).tokens)).toEqual([]);
      expect(render(markdown)).not.toContain("<br />");
    }
  });

  it.each([
    ["甲<b>乙</b>", "&lt;b&gt;"],
    ["甲<hr>乙", "&lt;hr&gt;"],
    ["甲<brx>乙", "&lt;brx&gt;"],
    ["甲</br>乙", "&lt;/br&gt;"],
    ["甲<!-- <br> -->乙", "&lt;!--"],
    ['甲<span title="<br>">x</span>乙', "&lt;span"],
    ['甲<a title="甲<br>乙">x</a>乙', "&lt;a"],
  ])("其它标签 / 闭合标签 / 属性内伪 br 不误判：%j", (markdown, escapedMarker) => {
    const tokens = firstParagraphTokens(markdown);
    expect(tokens.some((token) => token.type === "br")).toBe(false);
    const html = render(markdown);
    expect(html).toContain(escapedMarker);
    expect(html).not.toContain("<br />");
  });

  it("非法 br 写法（斜杠后带属性、未闭合、标签外内容）不识别", () => {
    for (const markdown of ['甲<br/ class="x">乙', "甲<br 乙", "甲<br"]) {
      expect(collectBrTokens(compileToTokens(markdown).tokens)).toEqual([]);
      expect(render(markdown)).not.toContain("<br />");
    }
  });

  it("链接 title 里的伪 br 只作为转义属性输出", () => {
    const markdown = '[甲](/x "<br>")';
    expect(collectBrTokens(compileToTokens(markdown).tokens)).toEqual([]);
    expect(render(markdown)).toBe('<p><a href="/x" title="&lt;br&gt;">甲</a></p>\n');
  });

  it("CommonMark 规范 #642/#643：属性里跨行的硬换行不产生 br", () => {
    expect(render('<a href="foo  \nbar">\n')).toBe(
      "<p>&lt;a href=&quot;foo  \nbar&quot;&gt;</p>\n",
    );
    expect(render('<a href="foo\\\nbar">\n')).toBe(
      "<p>&lt;a href=&quot;foo\\\nbar&quot;&gt;</p>\n",
    );
    expect(collectBrTokens(compileToTokens('<a href="foo  \nbar">\n').tokens)).toEqual([]);
  });
});

describe("反斜杠奇偶与块末反斜杠", () => {
  it.each([
    ["1 个：硬换行", "甲\\\n乙", 1, "<p>甲<br />\n乙</p>\n"],
    ["2 个：字面反斜杠 + 软换行", "甲\\\\\n乙", 0, "<p>甲\\\n乙</p>\n"],
    ["3 个：字面反斜杠 + 硬换行", "甲\\\\\\\n乙", 1, "<p>甲\\<br />\n乙</p>\n"],
    ["4 个：两个字面反斜杠 + 软换行", "甲\\\\\\\\\n乙", 0, "<p>甲\\\\\n乙</p>\n"],
    ["5 个：两个字面反斜杠 + 硬换行", "甲\\\\\\\\\\\n乙", 1, "<p>甲\\\\<br />\n乙</p>\n"],
    ["反斜杠 + 空格：字面", "甲\\ \n乙", 0, "<p>甲\\ \n乙</p>\n"],
    ["反斜杠 + 两个空格：字面反斜杠 + 硬换行", "甲\\  \n乙", 1, "<p>甲\\<br />\n乙</p>\n"],
  ])("%s", (_name, markdown, expectedBrCount, expectedHtml) => {
    expect(collectBrTokens(compileToTokens(markdown).tokens)).toHaveLength(expectedBrCount);
    expect(render(markdown)).toBe(expectedHtml);
  });

  it("块末反斜杠保持字面：段落、标题、Setext、列表", () => {
    expect(render("甲\\")).toBe("<p>甲\\</p>\n");
    expect(render("甲\\\n")).toBe("<p>甲\\</p>\n");
    expect(render("甲\\\n\n乙")).toBe("<p>甲\\</p>\n<p>乙</p>\n");
    expect(render("甲\\\n# 乙")).toBe('<p>甲\\</p>\n<h1 id="乙" data-heading-text="乙">乙</h1>\n');
    expect(render("# 甲\\\n乙")).toBe(
      '<h1 id="甲" data-heading-text="甲\\">甲\\</h1>\n<p>乙</p>\n',
    );
    expect(render("甲\\\n---\n乙")).toBe(
      '<h2 id="甲" data-heading-text="甲\\">甲\\</h2>\n<p>乙</p>\n',
    );
    expect(render("- 甲\\")).toBe("<ul>\n<li>甲\\</li>\n</ul>\n");
    for (const markdown of ["甲\\", "# 甲\\\n乙", "甲\\\n---\n乙", "- 甲\\"]) {
      expect(collectBrTokens(compileToTokens(markdown).tokens)).toEqual([]);
    }
  });
});

describe("软换行保持原文语义", () => {
  it("单个换行与行尾单空格不产生 br", () => {
    expect(firstParagraphTokens("甲\n乙").map((token) => token.type)).toEqual(["text"]);
    expect(render("甲\n乙")).toBe("<p>甲\n乙</p>\n");
    expect(render("甲 \n乙")).toBe("<p>甲 \n乙</p>\n");
    expect(render("甲\t\n乙")).toBe("<p>甲\t\n乙</p>\n");
    expect(collectBrTokens(compileToTokens("甲 \n乙").tokens)).toEqual([]);
  });

  it("空行分段不产生 br", () => {
    expect(render("甲\n\n乙")).toBe("<p>甲</p>\n<p>乙</p>\n");
    expect(collectBrTokens(compileToTokens("甲\n\n乙").tokens)).toEqual([]);
  });
});

describe("强调、链接、引用、列表与表格上下文", () => {
  it("强调 / 删除线内部保留硬换行", () => {
    expect(render("*甲\\\n乙*")).toBe("<p><em>甲<br />\n乙</em></p>\n");
    expect(render("**甲  \n乙**")).toBe("<p><strong>甲<br />\n乙</strong></p>\n");
    expect(render("**甲<br>乙**")).toBe("<p><strong>甲<br />\n乙</strong></p>\n");
    expect(render("~~甲\\\n乙~~")).toBe("<p><del>甲<br />\n乙</del></p>\n");
    for (const markdown of ["*甲\\\n乙*", "**甲  \n乙**", "**甲<br>乙**", "~~甲\\\n乙~~"]) {
      expect(collectBrTokens(compileToTokens(markdown).tokens)).toHaveLength(1);
    }
  });

  it("链接文字内部保留硬换行", () => {
    expect(render("[甲\\\n乙](/x)")).toBe('<p><a href="/x">甲<br />\n乙</a></p>\n');
    expect(render("[甲<br>乙](/x)")).toBe('<p><a href="/x">甲<br />\n乙</a></p>\n');
    expect(collectBrTokens(compileToTokens("[甲<br>乙](/x)").tokens)).toHaveLength(1);
  });

  it("引用与惰性续行", () => {
    expect(render("> 甲\\\n> 乙")).toBe("<blockquote>\n<p>甲<br />\n乙</p>\n</blockquote>\n");
    expect(render("> 甲  \n乙")).toBe("<blockquote>\n<p>甲<br />\n乙</p>\n</blockquote>\n");
    expect(render("> 甲<br>乙")).toBe("<blockquote>\n<p>甲<br />\n乙</p>\n</blockquote>\n");
    expect(collectBrTokens(compileToTokens("> 甲<br>乙").tokens)).toHaveLength(1);
  });

  it("紧凑 / 宽松 / 有序 / 任务列表都保留硬换行", () => {
    expect(render("- 甲\\\n  乙")).toBe("<ul>\n<li>甲<br />\n乙</li>\n</ul>\n");
    expect(render("- 甲<br>乙")).toBe("<ul>\n<li>甲<br />\n乙</li>\n</ul>\n");
    expect(render("1. 甲\\\n   乙")).toBe("<ol>\n<li>甲<br />\n乙</li>\n</ol>\n");
    expect(render("- 甲\\\n  乙\n\n- 丙")).toBe(
      "<ul>\n<li><p>甲<br />\n乙</p>\n</li>\n<li><p>丙</p>\n</li>\n</ul>\n",
    );
    expect(render("- [x] 甲  \n  乙")).toContain("甲<br />\n乙</li>");
    expect(render("- [ ] 甲<br>乙")).toContain("甲<br />\n乙</li>");
    for (const markdown of ["- 甲\\\n  乙", "- [ ] 甲<br>乙", "- 甲\\\n  乙\n\n- 丙"]) {
      expect(collectBrTokens(compileToTokens(markdown).tokens)).toHaveLength(1);
    }
  });

  it("表格单元格内保留硬换行；转义竖线与代码不受影响", () => {
    const cellBr = "| A | B |\n| --- | --- |\n| 甲<br>乙 | 2 |";
    expect(render(cellBr)).toContain("<td>甲<br />\n乙</td>");
    expect(collectBrTokens(compileToTokens(cellBr).tokens)).toHaveLength(1);

    const headerBr = "| A<br>B |\n| --- |\n| C |";
    expect(render(headerBr)).toContain("<th>A<br />\nB</th>");

    const pipeAndBr = "| A | B |\n| --- | --- |\n| a\\|b<br>c | 2 |";
    expect(render(pipeAndBr)).toContain("<td>a|b<br />\nc</td>");

    const pipeOnly = "| A | B |\n| --- | --- |\n| a\\|b | 2 |";
    expect(render(pipeOnly)).toContain("<td>a|b</td>");
    expect(collectBrTokens(compileToTokens(pipeOnly).tokens)).toEqual([]);

    const pipeCode = "| A | B |\n| --- | --- |\n| `a\\|b` | 2 |";
    expect(render(pipeCode)).toContain("<td><code>a|b</code></td>");

    const cellEscaped = "| A | B |\n| --- | --- |\n| 甲\\<br>乙 | 2 |";
    expect(render(cellEscaped)).toContain("<td>甲&lt;br&gt;乙</td>");
    expect(collectBrTokens(compileToTokens(cellEscaped).tokens)).toEqual([]);

    const cellCode = "| A | B |\n| --- | --- |\n| `甲<br>乙` | 2 |";
    expect(render(cellCode)).toContain("<td><code>甲&lt;br&gt;乙</code></td>");
    expect(collectBrTokens(compileToTokens(cellCode).tokens)).toEqual([]);

    const cellAttr = '| A |\n| --- |\n| 甲<br class="x" onclick="y">乙 |';
    const cellAttrHtml = render(cellAttr);
    expect(cellAttrHtml).toContain("<td>甲<br />\n乙</td>");
    expect(cellAttrHtml).not.toContain("onclick");
    expect(cellAttrHtml).not.toContain("class");
  });

  it("行内混写：强调、原始 br、反斜杠混用", () => {
    expect(render("甲<br>**乙**<br>丙")).toBe("<p>甲<br />\n<strong>乙</strong><br />\n丙</p>\n");
    expect(render("甲  \n<br>\n乙\\\n丙")).toBe("<p>甲<br />\n<br />\n\n乙<br />\n丙</p>\n");
    expect(collectBrTokens(compileToTokens("甲  \n<br>\n乙\\\n丙").tokens)).toHaveLength(3);
  });
});

describe("HTML 片段与两种文档导出一致", () => {
  const docs = [
    "甲\\\n乙",
    "甲  \n乙",
    "甲<br>乙",
    '甲<br class="x" onclick="y">乙',
    "> 甲\\\n> 乙",
    "- 甲  \n  乙",
    "| A | B |\n| --- | --- |\n| 甲<br>乙 | 2 |",
    "甲\n<br>\n乙",
    "<br>\n",
  ];

  it.each(docs)("片段 / linked / standalone 三处输出一致：%j", async (markdown) => {
    const fragment = renderFragmentHtml(markdown);
    expect(fragment).toContain("<br />\n");
    expect(renderStaticHtml(markdown, { includeMarkers: false }).html).toBe(fragment);
    // 默认 includeMarkers=true 时换行标记也不应露出
    expect(renderStaticHtml(markdown).html).toBe(fragment);

    const { linkedHtml, standaloneHtml } = await exportDocumentHtml(markdown);
    expect(linkedHtml).toContain(fragment);
    expect(standaloneHtml).toContain(fragment);
  });
});

describe("受控换行与注入风险", () => {
  it("原始 br 上的任意属性都不透传、不执行", () => {
    const payloads = [
      '<br onclick="alert(1)">',
      '<br style="position:fixed" onmouseover="x()">',
      '<br class="x" id="y" title="z" data-a="b">',
      "<BR ONLOAD=alert(1)>",
      '<br src="javascript:alert(1)">',
    ];
    for (const tag of payloads) {
      const html = render(`甲${tag}乙`);
      expect(html).toBe("<p>甲<br />\n乙</p>\n");
      for (const forbidden of [
        "alert",
        "onclick",
        "onload",
        "onmouseover",
        "style",
        "class",
        "id=",
        "title=",
        "javascript",
      ]) {
        expect(html.toLowerCase()).not.toContain(forbidden);
      }
    }
  });

  it("br 旁边出现的其它标签仍按原有策略转义为文本", () => {
    const script = render("甲<br><script>alert(1)</script>乙");
    expect(script).toContain("<br />\n");
    expect(script).not.toContain("<script>");
    expect(script).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    const img = render("甲<br/><img src=x onerror=alert(1)>乙");
    expect(img).toContain("<br />\n");
    expect(img).not.toContain("<img");
    expect(img).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("AST 契约与自定义渲染器", () => {
  it("br token 保留原始写法，类型可并入 InlineToken", () => {
    for (const [markdown, expectedRaw] of [
      ["甲<BR>乙", "<BR>"],
      ["甲<br/>乙", "<br/>"],
      ["甲<br />乙", "<br />"],
      ['甲<br class="x">乙', '<br class="x">'],
      ["甲\\\n乙", "\\\n"],
      ["甲  \n乙", "  \n"],
    ] as const) {
      const br = firstParagraphTokens(markdown).find(
        (token): token is BrToken => token.type === "br",
      );
      expect(br).toEqual({ type: "br", raw: expectedRaw });
    }
  });

  it("customRenderer.br 可拦截默认的受控换行输出", () => {
    const html = renderStaticHtml("甲<br>乙", {
      includeMarkers: false,
      customRenderer: {
        br: (token, next) => (token.raw === "<br>" ? `<br data-custom />` : next()),
      },
    }).html;
    expect(html).toBe("<p>甲<br data-custom />乙</p>\n");
  });

  it("customRenderer.htmlBlock 的 next() 默认返回受控换行", () => {
    const html = renderStaticHtml("<br>\n", {
      includeMarkers: false,
      customRenderer: {
        htmlBlock: (_token, next) => next(),
      },
    }).html;
    expect(html).toBe("<br />\n");
  });
});

describe("硬换行后下一行行首空白（CommonMark 6.7 示例 636/637）", () => {
  it.each([
    ["两空格硬换行（示例 636）", "foo  \n     bar\n"],
    ["反斜杠硬换行（示例 637）", "foo\\\n     bar\n"],
    ["空格与 Tab 混合缩进", "foo  \n \t  bar\n"],
  ])("%s：行首 ASCII 空白被忽略", (_name, markdown) => {
    expect(render(markdown)).toBe("<p>foo<br />\nbar</p>\n");
  });

  it("Tab 后只忽略 ASCII 空白，全角空格保留", () => {
    expect(render("foo  \n\t\u3000bar\n")).toBe("<p>foo<br />\n\u3000bar</p>\n");
    expect(render("foo\\\n \t\u3000bar\n")).toBe("<p>foo<br />\n\u3000bar</p>\n");
    expect(render("foo  \n\u3000\u3000bar\n")).toBe("<p>foo<br />\n\u3000\u3000bar</p>\n");
  });

  it("先剪源码空白再解码：&#32; / &nbsp; 属于正文保留", () => {
    expect(render("foo  \n&#32;&#32;bar\n")).toBe("<p>foo<br />\n  bar</p>\n");
    expect(render("foo  \n&nbsp;bar\n")).toBe("<p>foo<br />\n\u00a0bar</p>\n");
    // 源码缩进被忽略，但实体空格保留
    expect(render("foo  \n  &#32;bar\n")).toBe("<p>foo<br />\n bar</p>\n");
  });

  it("软换行与原有 HTML <br> 后的字面空格不处理", () => {
    expect(render("foo\n     bar\n")).toBe("<p>foo\n     bar</p>\n");
    expect(render("foo<br />     bar\n")).toBe("<p>foo<br />\n     bar</p>\n");
    expect(render("foo<br />\n     bar\n")).toBe("<p>foo<br />\n\n     bar</p>\n");
  });

  it("行内代码与代码块保持字面空白", () => {
    expect(render("`foo  \n     bar`\n")).toBe("<p><code>foo        bar</code></p>\n");
    expect(render("```\nfoo  \n     bar\n```\n")).toContain("foo  \n     bar");
  });

  it("只作用于硬换行后的那一行，不改结构边界", () => {
    // 每个硬换行各自忽略下一行行首空白
    expect(render("foo  \n     bar  \n     baz\n")).toBe("<p>foo<br />\nbar<br />\nbaz</p>\n");
    // 硬换行之后的软换行行首空白保留
    expect(render("foo  \n     bar\n     baz\n")).toBe("<p>foo<br />\nbar\n     baz</p>\n");
    // 连续硬换行后同样生效
    expect(render("foo  \n\\\n   bar\n")).toBe("<p>foo<br />\n<br />\nbar</p>\n");
    // 空白-only 文本节点被剪空，不留下多余空格
    expect(render("foo  \n   *bar*\n")).toBe("<p>foo<br />\n<em>bar</em></p>\n");
    // 引用、列表、强调、链接内部同样成立
    expect(render("> foo  \n>      bar\n")).toBe(
      "<blockquote>\n<p>foo<br />\nbar</p>\n</blockquote>\n",
    );
    expect(render("- foo  \n       bar\n")).toBe("<ul>\n<li>foo<br />\nbar</li>\n</ul>\n");
    expect(render("**foo  \n   bar**\n")).toBe("<p><strong>foo<br />\nbar</strong></p>\n");
    expect(render("[foo  \n   bar](/x)\n")).toBe('<p><a href="/x">foo<br />\nbar</a></p>\n');
  });

  it("保留源码区间：text 剪空白，raw 原样保留", () => {
    const paragraph = compileToTokens("foo  \n     bar\n").tokens[0];
    expect(paragraph).toMatchObject({ type: "paragraph", raw: "foo  \n     bar\n" });
    expect(firstParagraphTokens("foo  \n     bar\n")).toEqual([
      { type: "text", raw: "foo", text: "foo" },
      { type: "br", raw: "  \n" },
      { type: "text", raw: "     bar", text: "bar" },
    ]);
  });
});

describe("列表项内硬换行后独立 br 标签行（marked 拆成 text/paragraph + html 块）", () => {
  it.each([
    ["反斜杠硬换行", "- 甲\\\n  <br>"],
    ["两空格硬换行", "- 甲  \n  <br>"],
    ["大写自闭合标签", "- 甲\\\n  <BR />"],
    ["有序列表", "10. 甲\\\n    <br>"],
    ["任务列表", "- [x] 甲\\\n  <br>"],
  ])("%s：行尾硬换行与标签各自成为 br", (_name, markdown) => {
    expect(render(markdown)).toContain("甲<br />\n<br />\n");
    expect(collectBrTokens(compileToTokens(markdown).tokens)).toHaveLength(2);
  });

  it("引用内列表与嵌套列表同样修复", () => {
    expect(render("> - 甲\\\n>   <br>")).toBe(
      "<blockquote>\n<ul>\n<li>甲<br />\n<br />\n</li>\n</ul>\n</blockquote>\n",
    );
    expect(render("- 父\n  - 甲\\\n    <br>")).toBe(
      "<ul>\n<li>父<ul>\n<li>甲<br />\n<br />\n</li>\n</ul>\n</li>\n</ul>\n",
    );
  });

  it("宽松列表项同样修复", () => {
    expect(render("- 甲\\\n  <br>\n\n- 乙")).toBe(
      "<ul>\n<li><p>甲<br />\n<br />\n</p>\n</li>\n<li><p>乙</p>\n</li>\n</ul>\n",
    );
  });

  it("无硬换行、软换行、字面反斜杠与块外独立标签保持原义", () => {
    // 惰性独立标签在块外：原字面反斜杠保留，标签是块外 HTML
    expect(render("- 甲\\\n<br>")).toBe("<ul>\n<li>甲\\</li>\n</ul>\n<br />\n");
    expect(render("- 甲  \n<br>")).toBe("<ul>\n<li>甲</li>\n</ul>\n<br />\n");
    // 引用内惰性吞入的独立标签不套用修复
    expect(render("> - 甲\\\n  <br>")).toBe(
      "<blockquote>\n<ul>\n<li>甲\\<br />\n</li>\n</ul>\n</blockquote>\n",
    );
    // 非 br 的 HTML 标签、单空格软换行不产生额外 br
    expect(render("- 甲\\\n  <span>")).toBe("<ul>\n<li>甲\\<span></li>\n</ul>\n");
    expect(render("- 甲 \n  <br>")).toBe("<ul>\n<li>甲 <br />\n</li>\n</ul>\n");
  });
});

describe("容器内合法续行：仅补齐缺省的显式容器前缀", () => {
  it.each([
    [
      "列表 + 惰性 <br> 行（反斜杠）",
      "- 甲\\\n<br>乙",
      "<ul>\n<li>甲<br />\n<br />\n乙</li>\n</ul>\n",
    ],
    [
      "列表 + 惰性 <br> 行（两空格）",
      "- 甲  \n<br>乙",
      "<ul>\n<li>甲<br />\n<br />\n乙</li>\n</ul>\n",
    ],
    [
      "带引号内 > 与大小写的标签",
      '- 甲\\\n<br title="x > y">乙',
      "<ul>\n<li>甲<br />\n<br />\n乙</li>\n</ul>\n",
    ],
    [
      "双引用内列表",
      "> > - 甲\\\n<br>乙",
      "<blockquote>\n<blockquote>\n<ul>\n<li>甲<br />\n<br />\n乙</li>\n</ul>\n</blockquote>\n</blockquote>\n",
    ],
    [
      "列表内引用",
      "- > 甲\\\n<br>乙",
      "<ul>\n<li><blockquote>\n<p>甲<br />\n<br />\n乙</p>\n</blockquote>\n</li>\n</ul>\n",
    ],
  ])("%s", (_name, markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });

  it("引用 + 列表的合法续行保留在同一项（含多行与部分前缀）", () => {
    expect(render("> - 甲  \n乙")).toBe(
      "<blockquote>\n<ul>\n<li>甲<br />\n乙</li>\n</ul>\n</blockquote>\n",
    );
    expect(render("> - 甲\\\n乙\\\n>   丙")).toBe(
      "<blockquote>\n<ul>\n<li>甲<br />\n乙<br />\n丙</li>\n</ul>\n</blockquote>\n",
    );
    expect(render("> > - 甲\\\n乙\\\n> >   丙")).toBe(
      "<blockquote>\n<blockquote>\n<ul>\n<li>甲<br />\n乙<br />\n丙</li>\n</ul>\n</blockquote>\n</blockquote>\n",
    );
    expect(render("> - 甲  \n> <br>乙")).toBe(
      "<blockquote>\n<ul>\n<li>甲<br />\n<br />\n乙</li>\n</ul>\n</blockquote>\n",
    );
    expect(render("> 10. 甲\\\n乙\\\n>     丙")).toBe(
      '<blockquote>\n<ol start="10">\n<li>甲<br />\n乙<br />\n丙</li>\n</ol>\n</blockquote>\n',
    );
    expect(render("> - [x] 甲  \n乙  \n>   丙")).toContain("甲<br />\n乙<br />\n丙</li>");
  });

  it("仅首行是硬换行的连续行同样留在原列表项内", () => {
    for (const markdown of ["> - 头甲\\\n乙\n>   丙", "> - 头甲  \n乙\n>   丙"]) {
      expect(render(markdown)).toBe(
        "<blockquote>\n<ul>\n<li>头甲<br />\n乙\n丙</li>\n</ul>\n</blockquote>\n",
      );
    }
  });

  it("保留真实 raw / text：容器与项文本还原为原始片段", () => {
    const list = compileToTokens("- 甲  \n<br>乙").tokens[0] as {
      type: string;
      raw: string;
      items: { raw: string; text: string }[];
    };
    expect(list).toMatchObject({ type: "list", raw: "- 甲  \n<br>乙" });
    expect(list.items[0]).toMatchObject({ raw: "- 甲  \n<br>乙", text: "甲  \n<br>乙" });

    expect(compileToTokens("> - 甲  \n乙").tokens[0]).toMatchObject({
      type: "blockquote",
      raw: "> - 甲  \n乙",
      text: "- 甲  \n乙",
    });

    const nested = compileToTokens("- 父\n  - 甲  \n<br>乙").tokens[0] as {
      raw: string;
      items: { text: string }[];
    };
    expect(nested.raw).toBe("- 父\n  - 甲  \n<br>乙");
    expect(nested.items[0]?.text).toBe("父\n- 甲  \n<br>乙");
  });

  it("围栏/HTML 块内不补前缀；标题与空行等非法续行保持原义", () => {
    expect(render("> - 甲  \n>   ```\n>   代码\\\n>   乙\n>   ```")).toContain(
      "</span>\n乙</code></pre>",
    );
    expect(render("> - 甲  \n>   <div>\n>   代码\\\n>   乙\n>   </div>")).toContain(
      "<div>\n代码\\\n乙\n</div>",
    );
    expect(render("> - 甲\\\n# 标题")).toBe(
      '<blockquote>\n<ul>\n<li>甲\\</li>\n</ul>\n</blockquote>\n<h1 id="标题" data-heading-text="标题">标题</h1>\n',
    );
    expect(render("> - 甲\\\n\n乙")).toBe(
      "<blockquote>\n<ul>\n<li>甲\\</li>\n</ul>\n</blockquote>\n<p>乙</p>\n",
    );
  });
});

describe("容器终止边界：空引用行 / 围栏行后的缺前缀正文保留正确层级", () => {
  it.each([
    [
      "> > 甲\n> > \n乙",
      "<blockquote>\n<blockquote>\n<p>甲</p>\n</blockquote>\n</blockquote>\n<p>乙</p>\n",
    ],
    [
      ">> 甲\n>>\n乙",
      "<blockquote>\n<blockquote>\n<p>甲</p>\n</blockquote>\n</blockquote>\n<p>乙</p>\n",
    ],
    ["> - 甲\n>   \n乙", "<blockquote>\n<ul>\n<li>甲</li>\n</ul>\n</blockquote>\n<p>乙</p>\n"],
    [
      "> > - 甲\n> >   \n乙",
      "<blockquote>\n<blockquote>\n<ul>\n<li>甲</li>\n</ul>\n</blockquote>\n</blockquote>\n<p>乙</p>\n",
    ],
    [
      "> > 甲\n\n> > \n乙",
      "<blockquote>\n<blockquote>\n<p>甲</p>\n</blockquote>\n</blockquote>\n<blockquote>\n<blockquote>\n</blockquote>\n</blockquote>\n<p>乙</p>\n",
    ],
    [
      "> - 甲\n\n>   \n乙",
      "<blockquote>\n<ul>\n<li>甲</li>\n</ul>\n</blockquote>\n<blockquote>\n</blockquote>\n<p>乙</p>\n",
    ],
    [
      "> > 甲\n> > \n> > \n乙",
      "<blockquote>\n<blockquote>\n<p>甲</p>\n</blockquote>\n</blockquote>\n<p>乙</p>\n",
    ],
  ])("空引用行后缺前缀的正文回到外层：%j", (markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });

  it("仍有父引用前缀的续行保留父层级", () => {
    expect(render("> > 甲\n> > \n> 乙")).toBe(
      "<blockquote>\n<blockquote>\n<p>甲</p>\n</blockquote>\n<p>乙</p>\n</blockquote>\n",
    );
    expect(render("> > - 甲\n> >   \n> 乙")).toBe(
      "<blockquote>\n<blockquote>\n<ul>\n<li>甲</li>\n</ul>\n</blockquote>\n<p>乙</p>\n</blockquote>\n",
    );
    expect(render("> - 甲\n>   \n> 乙")).toBe(
      "<blockquote>\n<ul>\n<li>甲</li>\n</ul>\n<p>乙</p>\n</blockquote>\n",
    );
  });

  it("围栏行后的缺前缀正文结束相应引用 / 列表层级", () => {
    expect(render("> > 甲\n> > ~~~\n> > ~~~\n乙")).toContain(
      "</blockquote>\n</blockquote>\n<p>乙</p>\n",
    );
    expect(render("> > 甲\n> > ~~~\n乙")).toContain("</blockquote>\n</blockquote>\n<p>乙</p>\n");
    expect(render("> - 甲\n>   ~~~\n>   ~~~\n乙")).toContain("</blockquote>\n<p>乙</p>\n");
    // 内层引用在围栏后结束，父引用层仍保留乙
    expect(render("> > - 甲\n> >   ~~~\n> >   ~~~\n> 乙")).toContain(
      "</blockquote>\n<p>乙</p>\n</blockquote>\n",
    );
  });

  it("不截断合法 lazy 续行、紧列表、合法围栏与代码/HTML 上下文", () => {
    expect(render("> 甲\n乙")).toBe("<blockquote>\n<p>甲\n乙</p>\n</blockquote>\n");
    expect(render("> - 甲\n乙")).toBe(
      "<blockquote>\n<ul>\n<li>甲\n乙</li>\n</ul>\n</blockquote>\n",
    );
    expect(render("> ~~~\n> 代码\n> ~~~\n")).toContain("代码");
    // 顶格缩进围栏里的引用样式代码不插入空行
    expect(render("  ```\naaa\n  aaa\naaa\n  ```\n")).not.toContain("\n\n");
    expect(render("<!--\n> > 甲\n> >\n乙\n-->")).toBe("<!--\n> > 甲\n> >\n乙\n-->");
    expect(render("> ```\n> > > 甲\n> > >\n> 乙\n> ```")).not.toContain("\n\n");
  });

  it("嵌套边界修复保留原始 raw", () => {
    const md = "> > - 甲\n> >   ~~~\n> >   ~~~\n> 乙";
    expect(compileToTokens(md).tokens[0]).toMatchObject({
      type: "blockquote",
      raw: md,
    });
    const split = compileToTokens("> > 甲\n> > \n乙").tokens;
    expect(split).toMatchObject([
      { type: "blockquote", raw: "> > 甲\n> > " },
      { type: "paragraph", raw: "乙" },
    ]);
  });
});

describe("引用内列表项：省略前缀续行后恢复显式容器前缀", () => {
  it.each([
    [
      "单行省略后恢复",
      "> - 头甲\n乙\n>   丙",
      "<blockquote>\n<ul>\n<li>头甲\n乙\n丙</li>\n</ul>\n</blockquote>\n",
    ],
    [
      "连续多行省略后恢复",
      "> - 甲\n乙\n戊\n>   丙",
      "<blockquote>\n<ul>\n<li>甲\n乙\n戊\n丙</li>\n</ul>\n</blockquote>\n",
    ],
    [
      "嵌套引用 + 列表",
      "> > - 甲\n戊\n> >   丙",
      "<blockquote>\n<blockquote>\n<ul>\n<li>甲\n戊\n丙</li>\n</ul>\n</blockquote>\n</blockquote>\n",
    ],
    [
      "有序列表",
      "> 7. 甲\n乙\n戊\n>    丙",
      '<blockquote>\n<ol start="7">\n<li>甲\n乙\n戊\n丙</li>\n</ol>\n</blockquote>\n',
    ],
  ])("%s：省略行补回前缀，丙仍留在同一项", (_name, markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });

  it("续行含强调 / 行内代码 / 链接 / 任务列表", () => {
    expect(render("> - [ ] 甲\n**乙**\n>   丙")).toBe(
      '<blockquote>\n<ul class="contains-task-list">\n<li class="task-list-item"><input type="checkbox" disabled=""> 甲\n<strong>乙</strong>\n丙</li>\n</ul>\n</blockquote>\n',
    );
    expect(render("> - 甲\n`乙`\n>   丙")).toBe(
      "<blockquote>\n<ul>\n<li>甲\n<code>乙</code>\n丙</li>\n</ul>\n</blockquote>\n",
    );
    expect(render("> - 甲\n[乙](./x)\n>   丙")).toBe(
      '<blockquote>\n<ul>\n<li>甲\n<a href="./x">乙</a>\n丙</li>\n</ul>\n</blockquote>\n',
    );
    expect(render("> - 甲<br>\n乙\n>   丙")).toBe(
      "<blockquote>\n<ul>\n<li>甲<br />\n\n乙\n丙</li>\n</ul>\n</blockquote>\n",
    );
  });

  it("无列表 / 无显式恢复 / 空行 / Setext 中断保持原义", () => {
    // 纯引用不补列表上下文
    expect(render("> 甲\n乙\n>   丙")).toBe("<blockquote>\n<p>甲\n乙\n  丙</p>\n</blockquote>\n");
    // 没有后续显式恢复前缀
    expect(render("> - 甲\n乙")).toBe(
      "<blockquote>\n<ul>\n<li>甲\n乙</li>\n</ul>\n</blockquote>\n",
    );
    // 空行分段
    expect(render("> - 甲\n乙\n\n>   丙")).toBe(
      "<blockquote>\n<ul>\n<li>甲\n乙</li>\n</ul>\n</blockquote>\n<blockquote>\n<p>  丙</p>\n</blockquote>\n",
    );
    // Setext 结构歧义不强行合并
    expect(render("> - 甲\n乙\n===\n>   丙")).toContain("<h1");
  });

  it("保留原始 raw/text 与数学块内容", () => {
    const quote = compileToTokens("> - 头甲\n乙\n戊\n>   丙").tokens[0];
    expect(quote).toMatchObject({
      type: "blockquote",
      raw: "> - 头甲\n乙\n戊\n>   丙",
      text: "- 头甲\n乙\n戊\n  丙",
    });
    const math = compileToTokens("$$\n> - 甲\n乙\n>   丙\n$$").tokens[0];
    expect(math).toMatchObject({
      type: "math_block",
      math: "> - 甲\n乙\n>   丙",
    });
  });
});

/** 递归移除源码定位字段：raw 与容器拼接 text，保留语义结构与行内 token。 */
function semanticTokens(tokens: readonly unknown[]): unknown[] {
  return tokens.map((node) => {
    if (!node || typeof node !== "object") return node;
    const token = node as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(token)) {
      if (key === "raw") continue;
      if (
        key === "text" &&
        (token.type === "blockquote" || token.type === "list_item" || token.type === "callout")
      ) {
        continue;
      }
      if ((key === "tokens" || key === "items") && Array.isArray(value)) {
        copy[key] = semanticTokens(value);
        continue;
      }
      copy[key] = value;
    }
    return copy;
  });
}

describe("restoreRaw 按源行定位：重复/同值容器行不串改（PR #383）", () => {
  /**
   * 对照有预处理（原文惰性续行）与无预处理（显式补齐前缀的等价源）：
   * HTML 与语义 AST 必须一致；两者各自的 raw/text 仍由各自原文断言。
   */
  function expectPreprocessParity(implicit: string, explicit: string): void {
    expect(render(implicit)).toBe(render(explicit));
    expect(semanticTokens(compileToTokens(implicit).tokens)).toEqual(
      semanticTokens(compileToTokens(explicit).tokens),
    );
  }

  it("复现评审：第二个独立引用保留 >，不因同值续行被改成 b", () => {
    const markdown = "> x\\\nb\n\n> b";
    const tokens = compileToTokens(markdown).tokens;
    expect(tokens).toMatchObject([
      { type: "blockquote", raw: "> x\\\nb", text: "x\\\nb" },
      { type: "blockquote", raw: "> b", text: "b" },
    ]);
    expect(tokens[1]).toMatchObject({
      tokens: [{ type: "paragraph", raw: "b", text: "b" }],
    });
    expect(render(markdown)).toBe(
      "<blockquote>\n<p>x<br />\nb</p>\n</blockquote>\n<blockquote>\n<p>b</p>\n</blockquote>\n",
    );
    expectPreprocessParity(markdown, "> x\\\n> b\n\n> b");
  });

  it("跨块相同字面行：两个被补前缀的相同引用各自按源行还原", () => {
    const markdown = "> x\\\nb\n\n> x\\\nb";
    expect(compileToTokens(markdown).tokens).toMatchObject([
      { type: "blockquote", raw: "> x\\\nb", text: "x\\\nb" },
      { type: "blockquote", raw: "> x\\\nb", text: "x\\\nb" },
    ]);
    expectPreprocessParity(markdown, "> x\\\n> b\n\n> x\\\n> b");
  });

  it("同字面引用位于被补前缀块之前与之后时都保留 >", () => {
    const markdown = "> b\n\n> x\\\nb\n\n> b";
    expect(compileToTokens(markdown).tokens).toMatchObject([
      { type: "blockquote", raw: "> b", text: "b" },
      { type: "blockquote", raw: "> x\\\nb", text: "x\\\nb" },
      { type: "blockquote", raw: "> b", text: "b" },
    ]);
    expectPreprocessParity(markdown, "> b\n\n> x\\\n> b\n\n> b");
  });

  it("部分前缀补全后的同值行：独立引用保留自身缩进文本", () => {
    const markdown = "> - 甲  \n> 乙\n\n>   乙";
    const tokens = compileToTokens(markdown).tokens;
    expect(tokens).toMatchObject([
      {
        type: "blockquote",
        raw: "> - 甲  \n> 乙",
        text: "- 甲  \n乙",
        tokens: [
          {
            type: "list",
            raw: "- 甲  \n乙",
            items: [{ type: "list_item", raw: "- 甲  \n乙", text: "甲  \n乙" }],
          },
        ],
      },
      { type: "blockquote", raw: ">   乙", text: "  乙" },
    ]);
    expectPreprocessParity(markdown, "> - 甲  \n>   乙\n\n>   乙");
  });

  it("列表：另一独立列表的同字面行保留原缩进，不被前一块的补前缀记录改写", () => {
    const markdown = "- a  \n<br>b\n\n* c\n  <br>b";
    const tokens = compileToTokens(markdown).tokens;
    expect(tokens).toMatchObject([
      {
        type: "list",
        raw: "- a  \n<br>b",
        items: [{ type: "list_item", raw: "- a  \n<br>b", text: "a  \n<br>b" }],
      },
      {
        type: "list",
        raw: "* c\n  <br>b",
        items: [{ type: "list_item", raw: "* c\n  <br>b", text: "c\n<br>b" }],
      },
    ]);
    expectPreprocessParity(markdown, "- a  \n  <br>b\n\n* c\n  <br>b");
  });

  it("同列表内的同字面行：后续列表项 raw/text 同样按自身源行还原", () => {
    const markdown = "- a  \n<br>b\n\n- c\n  <br>b";
    expect(compileToTokens(markdown).tokens[0]).toMatchObject({
      type: "list",
      raw: "- a  \n<br>b\n\n- c\n  <br>b",
      items: [
        { type: "list_item", raw: "- a  \n<br>b\n\n", text: "a  \n<br>b\n" },
        { type: "list_item", raw: "- c\n  <br>b", text: "c\n<br>b" },
      ],
    });
    expectPreprocessParity(markdown, "- a  \n  <br>b\n\n- c\n  <br>b");
  });

  it("嵌套引用 + 列表：嵌套容器 raw/text 与独立同值嵌套块都还原正确", () => {
    const markdown = "> > - 甲  \n乙\n\n> >   乙";
    const tokens = compileToTokens(markdown).tokens;
    expect(tokens).toMatchObject([
      {
        type: "blockquote",
        raw: "> > - 甲  \n乙",
        text: "> - 甲  \n乙",
        tokens: [
          {
            type: "blockquote",
            raw: "> - 甲  \n乙",
            text: "- 甲  \n乙",
            tokens: [
              {
                type: "list",
                raw: "- 甲  \n乙",
                items: [{ type: "list_item", raw: "- 甲  \n乙", text: "甲  \n乙" }],
              },
            ],
          },
        ],
      },
      {
        type: "blockquote",
        raw: "> >   乙",
        text: ">   乙",
        tokens: [{ type: "blockquote", raw: ">   乙", text: "  乙" }],
      },
    ]);
    expectPreprocessParity(markdown, "> > - 甲  \n> >   乙\n\n> >   乙");
  });

  it("嵌套列表：外层与内层项的 raw/text 不串改，同字面嵌套行保持原值", () => {
    const markdown = "- 父\n  - 甲  \n<br>乙\n\n- 父\n  - 丙\n    <br>乙";
    expect(compileToTokens(markdown).tokens[0]).toMatchObject({
      type: "list",
      raw: "- 父\n  - 甲  \n<br>乙\n\n- 父\n  - 丙\n    <br>乙",
      items: [
        {
          type: "list_item",
          raw: "- 父\n  - 甲  \n<br>乙\n\n",
          text: "父\n- 甲  \n<br>乙\n",
          tokens: [
            { type: "paragraph", raw: "父\n", text: "父" },
            {
              type: "list",
              raw: "- 甲  \n<br>乙\n",
              items: [{ type: "list_item", raw: "- 甲  \n<br>乙", text: "甲  \n<br>乙" }],
            },
          ],
        },
        {
          type: "list_item",
          raw: "- 父\n  - 丙\n    <br>乙",
          text: "父\n- 丙\n  <br>乙",
          tokens: [
            { type: "paragraph", raw: "父\n", text: "父" },
            {
              type: "list",
              raw: "- 丙\n  <br>乙",
              items: [{ type: "list_item", raw: "- 丙\n  <br>乙", text: "丙\n<br>乙" }],
            },
          ],
        },
      ],
    });
    expectPreprocessParity(markdown, "- 父\n  - 甲  \n    <br>乙\n\n- 父\n  - 丙\n    <br>乙");
  });

  it.each([
    ["LF", "\n"],
    ["CRLF", "\r\n"],
    ["CR", "\r"],
  ])("%s 物理换行：重复引用行按行号还原并保留原语义", (_name, newline) => {
    const markdown = `> x\\${newline}b${newline}${newline}> b`;
    const tokens = compileToTokens(markdown).tokens;
    expect(tokens).toMatchObject([
      { type: "blockquote", raw: "> x\\\nb", text: "x\\\nb" },
      { type: "blockquote", raw: "> b", text: "b" },
    ]);
    const explicit = `> x\\${newline}> b${newline}${newline}> b`;
    expect(render(markdown)).toBe(render(explicit));
    expect(semanticTokens(tokens)).toEqual(semanticTokens(compileToTokens(explicit).tokens));
  });

  it("混合物理换行 + 边界插空行后的行号偏移仍精确还原各块 raw/text", () => {
    const markdown = "> x\\\r\nb\n\n> > 甲\r\n> > \n\n乙\n\n> b";
    const tokens = compileToTokens(markdown).tokens;
    expect(tokens).toMatchObject([
      { type: "blockquote", raw: "> x\\\nb", text: "x\\\nb" },
      { type: "blockquote", raw: "> > 甲\n> > ", text: "> 甲\n> " },
      { type: "paragraph", raw: "乙", text: "乙" },
      { type: "blockquote", raw: "> b", text: "b" },
    ]);
  });
});
