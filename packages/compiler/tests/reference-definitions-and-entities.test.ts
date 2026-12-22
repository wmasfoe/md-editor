import { describe, expect, it } from "vitest";

import {
  compileToTokens,
  exportDocumentHtml,
  renderFragmentHtml,
  renderStaticHtml,
  type ImageToken,
  type LinkToken,
  type ListToken,
  type ParagraphToken,
  type TextToken,
} from "../src/index.ts";

function render(markdown: string): string {
  return renderStaticHtml(markdown, { includeMarkers: false }).html;
}

function firstToken<T>(markdown: string): T {
  return compileToTokens(markdown).tokens[0] as T;
}

function firstInline<T>(markdown: string): T {
  const paragraph = firstToken<ParagraphToken>(markdown);
  return (paragraph.tokens ?? [])[0] as T;
}

describe("链接引用定义（def）不进入正文", () => {
  it("已解析的定义不再作为段落输出，引用仍可解析", () => {
    expect(render('[foo]\n\n[foo]: /bar "t"\n')).toBe('<p><a href="/bar" title="t">foo</a></p>\n');
    expect(render("[foo]\n\n[foo]: /url\n")).toBe('<p><a href="/url">foo</a></p>\n');
  });

  it("未使用的独立定义块无可见输出（规范示例 207）", () => {
    expect(render("[foo]: /url\n")).toBe("");
    expect(render("[r]: /doc\n")).toBe("");
  });

  it("首定义优先规则保持（规范示例 204）", () => {
    expect(render("[foo]\n\n[foo]: first\n[foo]: second\n")).toBe(
      '<p><a href="first">foo</a></p>\n',
    );
    expect(render("[foo]: /url1\n\n[foo]: /url2\n\n[bar][foo]\n")).toBe(
      '<p><a href="/url1">bar</a></p>\n',
    );
  });

  it("引用块内的定义同样跳过，引用块本身仍保留（规范示例 218）", () => {
    expect(render("[foo]\n\n> [foo]: /url\n")).toBe(
      '<p><a href="/url">foo</a></p>\n<blockquote>\n</blockquote>\n',
    );
  });

  it("列表项内的定义跳过，其余列表内容与结构不变（规范示例 317）", () => {
    const html = render("- a\n- b\n\n  [ref]: /url\n- d\n");
    expect(html).not.toContain("[ref]");
    expect(html).toContain("<li><p>a</p>\n</li>");
    expect(html).toContain("<li><p>d</p>\n</li>");
    expect((html.match(/<li>/g) ?? []).length).toBe(3);
  });

  it("只含定义的列表项保留空 <li>，不把定义原文当正文", () => {
    const html = render("- [r]: /doc\n\n[查看][r]");
    expect(html).toBe('<ul>\n<li></li>\n</ul>\n<p><a href="/doc">查看</a></p>\n');
    expect(html).not.toContain("[r]:");

    expect(render("- [r]: /doc\n")).toBe("<ul>\n<li></li>\n</ul>\n");
    expect(render("- [r]: /doc\n- b\n")).toBe("<ul>\n<li></li>\n<li>b</li>\n</ul>\n");
  });

  it("AST 区分「已确认无可见内容」与「无子节点信息」", () => {
    const list = firstToken<ListToken>("- [r]: /doc\n- b\n");
    // 只含定义的项：tokens 是明确的空数组
    expect(list.items[0]?.tokens).toEqual([]);
    expect(list.items[1]?.tokens?.length).toBeGreaterThan(0);
  });

  it("标题行后紧跟定义：定义跳过，标题与引用保持（规范示例 214/215）", () => {
    expect(render("# [Foo]\n[foo]: /url\n> bar\n")).toContain('<a href="/url">Foo</a>');
    expect(render("# [Foo]\n[foo]: /url\n> bar\n")).not.toContain("[foo]:");
    expect(render("[foo]: /url\nbar\n===\n[foo]\n")).toContain('<a href="/url">foo</a>');
    expect(render("[foo]: /url\nbar\n===\n[foo]\n")).not.toContain("[foo]:");
  });

  it("未定义引用、非法定义与代码里的同形文本仍显示原文", () => {
    expect(render("[bar][foo\\!]\n\n[foo!]: /url\n")).toBe("<p>[bar][foo!]</p>\n");
    expect(render("[foo]:\n")).toBe("<p>[foo]:</p>\n");
    expect(render("```\n[foo]: /url\n```")).toContain("[");
    expect(render("    [foo]: /url")).toContain("[");
    const fenced = compileToTokens("```\n[foo]: /url\n```");
    expect(fenced.tokens.map((token) => token.type)).toEqual(["code_block"]);
  });

  it("图片与链接共用定义表（规范示例 582–588）", () => {
    expect(render("![foo][bar]\n\n[bar]: /url\n")).toBe('<p><img src="/url" alt="foo" /></p>\n');
    expect(render('![foo][]\n\n[foo]: /url "title"\n')).toBe(
      '<p><img src="/url" alt="foo" title="title" /></p>\n',
    );
    expect(render('![foo]\n\n[foo]: /url "title"\n')).toBe(
      '<p><img src="/url" alt="foo" title="title" /></p>\n',
    );
  });
});

describe("有序列表起始编号：0 是合法值", () => {
  it("start=0 必须实际输出（规范示例 267）", () => {
    expect(render("0. ok\n")).toBe('<ol start="0">\n<li>ok</li>\n</ol>\n');
    expect(render("0. a\n1. b\n")).toBe('<ol start="0">\n<li>a</li>\n<li>b</li>\n</ol>\n');
  });

  it("start=1 仍可省略，start=4 保留", () => {
    expect(render("1. ok\n")).toBe("<ol>\n<li>ok</li>\n</ol>\n");
    expect(render("4. ok\n")).toBe('<ol start="4">\n<li>ok</li>\n</ol>\n');
    expect(render("4. a\n5. b\n")).toBe('<ol start="4">\n<li>a</li>\n<li>b</li>\n</ol>\n');
  });

  it("无序列表不带 start，AST 里 start 为 undefined", () => {
    expect(render("- ok\n")).toBe("<ul>\n<li>ok</li>\n</ul>\n");
    expect(render("- ok\n")).not.toContain("start=");
    expect(firstToken<ListToken>("- ok\n").start).toBeUndefined();
    expect(firstToken<ListToken>("0. ok\n").start).toBe(0);
    expect(firstToken<ListToken>("1. ok\n").start).toBe(1);
  });
});

describe("字符实体在文本角色里按语义解码一次", () => {
  it("命名与数字引用（规范示例 25–27）", () => {
    expect(render("&amp; &copy;\n")).toBe("<p>&amp; ©</p>\n");
    expect(render("&#35; &#1234; &#992;\n")).toBe("<p># \u04d2 \u03e0</p>\n");
    expect(render("&#X22;\n")).toBe("<p>&quot;</p>\n");
  });

  it("结构符号不可用实体替代（规范示例 37/38/41）", () => {
    expect(render("&#42;foo&#42;\n*foo*\n")).toBe("<p>*foo*\n<em>foo</em></p>\n");
    expect(render("&#42; foo\n\n* foo\n")).toBe("<p>* foo</p>\n<ul>\n<li>foo</li>\n</ul>\n");
    expect(render("[a](url &quot;tit&quot;)\n")).toBe("<p>[a](url &quot;tit&quot;)</p>\n");
  });

  it("文本里的实体不会变成标签", () => {
    const html = render("&lt;script&gt;alert(1)&lt;/script&gt;\n");
    expect(html).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n");
    expect(html).not.toContain("<script>");
  });

  it("只解码一次：&amp;lt; 保持为文本 &lt;", () => {
    expect(render("&amp;lt;br&amp;gt;\n")).toBe("<p>&amp;lt;br&amp;gt;</p>\n");
  });

  it("代码块、代码跨度、反斜杠转义文本不解码", () => {
    expect(render("`f&ouml;&ouml;`")).toBe("<p><code>f&amp;ouml;&amp;ouml;</code></p>\n");
    // 缩进代码块同样按字面量输出（highlight.js 会包 span，断言只看文本内容）
    const indented = render("    f&ouml;f&ouml;");
    expect(indented).toContain("&amp;ouml;");
    expect(indented).not.toContain("ö");
    expect(render("\\&amp;")).toBe("<p>&amp;amp;</p>\n");
  });

  it("标题文本解码后参与 id 与 data-heading-text", () => {
    const html = render("## &#65;BC\n");
    expect(html).toContain(">ABC</h2>");
    expect(html).toContain('data-heading-text="ABC"');
  });

  it("表格单元格文本解码", () => {
    expect(render("| A |\n| --- |\n| &copy; |")).toContain("<td>©</td>");
  });
});

describe("链接目的地：实体解码 + URL 编码，且不降低现有防护", () => {
  it("目的地与 title 的实体（规范示例 32）", () => {
    expect(render('[foo](/f&ouml;&ouml; "f&ouml;&ouml;")')).toBe(
      '<p><a href="/f%C3%B6%C3%B6" title="föö">foo</a></p>\n',
    );
  });

  it("引用式定义的目的地同样编码（规范示例 33）", () => {
    expect(render('[foo]\n\n[foo]: /f&ouml;&ouml; "f&ouml;&ouml;"\n')).toBe(
      '<p><a href="/f%C3%B6%C3%B6" title="föö">foo</a></p>\n',
    );
  });

  it("已有 %20 不被二次编码（规范示例 503）", () => {
    expect(render("[link](foo%20b&auml;)")).toBe('<p><a href="foo%20b%C3%A4">link</a></p>\n');
    expect(render("[link](foo%20bar)")).toBe('<p><a href="foo%20bar">link</a></p>\n');
  });

  it("空格、引号、反斜杠、反引号、角括号按 URL 语义编码", () => {
    expect(render("[link](</my uri>)")).toBe('<p><a href="/my%20uri">link</a></p>\n');
    expect(render('[link]("title")')).toBe('<p><a href="%22title%22">link</a></p>\n');
    expect(render("[link](foo\\bar)")).toBe('<p><a href="foo%5Cbar">link</a></p>\n');
    expect(render("<https://example.com?find=\\*>")).toBe(
      '<p><a href="https://example.com?find=%5C*">https://example.com?find=\\*</a></p>\n',
    );
  });

  it("emoji / 增补平面字符不再抛 URIError（此前会中断整篇导出）", () => {
    expect(render("[emoji](/a😀b)")).toBe('<p><a href="/a%F0%9F%98%80b">emoji</a></p>\n');
    expect(render("![image](/页面/🖼️.png)")).toContain(
      'src="/%E9%A1%B5%E9%9D%A2/%F0%9F%96%BC%EF%B8%8F.png"',
    );
    expect(render("[doc](./file.md#📚)")).toBe('<p><a href="./file.md#%F0%9F%93%9A">doc</a></p>\n');
  });

  it("未配对代理项安全退化为 U+FFFD 而不抛错", () => {
    expect(render("[lone](/a\uD800b)")).toBe('<p><a href="/a%EF%BF%BDb">lone</a></p>\n');
  });

  it("data / blob 等不透明地址不被改写", () => {
    const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
    expect(render(`![x](${dataUrl})`)).toContain(`src="${dataUrl}"`);
  });

  it("实体解码不会新引入可执行协议", () => {
    // 源码里看不见的协议：保持编码后的字面量，绝不产出 javascript: 链接
    for (const markdown of [
      "[x](&#106;avascript:alert(1))",
      "[x](&#x6A;avascript:alert(1))",
      "[x](&#74;avascript:alert(1))",
      "![x](&#106;avascript:alert(1))",
    ]) {
      const html = render(markdown);
      expect(html.toLowerCase()).not.toContain('href="javascript:');
      expect(html.toLowerCase()).not.toContain('src="javascript:');
      // 保持为源码字面量（实体未被解码），且不产生可执行链接
      expect(html).toContain("avascript:alert(1)");
      expect(html).toContain("&amp;");
    }
  });

  it("解码后出现的换行等控制字符按 URL 编码输出", () => {
    expect(render("[x](/a&#10;b)")).toBe('<p><a href="/a%0Ab">x</a></p>\n');
  });
});

describe("自动链接的字面语义：标签文字与目的地都不解码 URL 内实体", () => {
  it.each([
    [
      "尖括号 http",
      "<https://example.com/?a=&amp;b>",
      '<a href="https://example.com/?a=&amp;amp;b">https://example.com/?a=&amp;amp;b</a>',
    ],
    [
      "裸 http",
      "https://example.com/?a=&amp;b",
      '<a href="https://example.com/?a=&amp;amp;b">https://example.com/?a=&amp;amp;b</a>',
    ],
    [
      "裸 https",
      "http://example.com/?a=&amp;b",
      '<a href="http://example.com/?a=&amp;amp;b">http://example.com/?a=&amp;amp;b</a>',
    ],
    [
      "裸 ftp",
      "ftp://example.com/?a=&amp;b",
      '<a href="ftp://example.com/?a=&amp;amp;b">ftp://example.com/?a=&amp;amp;b</a>',
    ],
    [
      "www 自动链接（补 http://）",
      "www.example.com/?a=&amp;b",
      '<a href="http://www.example.com/?a=&amp;amp;b">www.example.com/?a=&amp;amp;b</a>',
    ],
    [
      "裸 email（补 mailto:）",
      "foo@example.com",
      '<a href="mailto:foo@example.com">foo@example.com</a>',
    ],
    ["尖括号 email", "<foo@example.com>", '<a href="mailto:foo@example.com">foo@example.com</a>'],
  ])("%s：标签文字与 href 都保留字面实体", (_name, markdown, expectedLink) => {
    expect(render(markdown)).toBe(`<p>${expectedLink}</p>\n`);
  });

  it("mailto: 前缀由 marked 拆为文本 + email 自动链接", () => {
    expect(render("mailto:foo@example.org")).toBe(
      '<p>mailto:<a href="mailto:foo@example.org">foo@example.org</a></p>\n',
    );
  });

  it("普通 autolink 的 & 只做文本与属性转义（规范示例 595）", () => {
    expect(render("<https://foo.bar.baz/test?q=hello&id=22&boolean>")).toBe(
      '<p><a href="https://foo.bar.baz/test?q=hello&amp;id=22&amp;boolean">https://foo.bar.baz/test?q=hello&amp;id=22&amp;boolean</a></p>\n',
    );
  });

  it("显式内联链接与引用式链接仍单次解码标签与目的地", () => {
    expect(render("[t](https://x/?a=&amp;b)")).toBe('<p><a href="https://x/?a=&amp;b">t</a></p>\n');
    expect(render("[t][r]\n\n[r]: https://x/?a=&amp;b")).toBe(
      '<p><a href="https://x/?a=&amp;b">t</a></p>\n',
    );
    expect(render('[&amp; &copy;](/u?a=&amp;b "A &amp; B")')).toBe(
      '<p><a href="/u?a=&amp;b" title="A &amp; B">&amp; ©</a></p>\n',
    );
    // 只解码一次：目的地的 &amp;amp; 得到 &amp; 再按属性转义
    expect(render("[t](/a&amp;amp;b)")).toBe('<p><a href="/a&amp;amp;b">t</a></p>\n');
  });

  it("嵌套：强调内自动链接不解码，显式链接标签照常解码", () => {
    expect(render("**<https://x/?a=&amp;>**")).toBe(
      '<p><strong><a href="https://x/?a=&amp;amp;">https://x/?a=&amp;amp;</a></strong></p>\n',
    );
    expect(render("[**甲 &amp; 乙**](/u?x=&amp;)")).toBe(
      '<p><a href="/u?x=&amp;"><strong>甲 &amp; 乙</strong></a></p>\n',
    );
  });

  it("保留 URL 的 IPv6/中文/畸形百分号规则，自动链接不做实体解码", () => {
    expect(render("<https://[::1]:1420/中文?x=%zz&amp;>")).toBe(
      '<p><a href="https://[::1]:1420/%E4%B8%AD%E6%96%87?x=%25zz&amp;amp;">https://[::1]:1420/中文?x=%zz&amp;amp;</a></p>\n',
    );
    expect(render("[x](/中文%20a)")).toBe('<p><a href="/%E4%B8%AD%E6%96%87%20a">x</a></p>\n');
  });

  it("autolink token 标记为不解码（含 www/email/尖括号），显式链接标记为解码", () => {
    expect(firstInline<LinkToken>("<https://a?b&c>").decodeEntities).toBe(false);
    expect(firstInline<LinkToken>("https://a?b&c").decodeEntities).toBe(false);
    expect(firstInline<LinkToken>("www.a.com/?x=&amp;").decodeEntities).toBe(false);
    expect(firstInline<LinkToken>("foo@example.com").decodeEntities).toBe(false);
    expect(firstInline<LinkToken>("<foo@example.com>").decodeEntities).toBe(false);
    expect(firstInline<LinkToken>("[t](/u&amp;)").decodeEntities).toBe(true);
    expect(firstInline<ImageToken>("![t](/u&amp;)").decodeEntities).toBe(true);
  });
});

describe("图片替代文字：按 token 语义折叠为纯文本", () => {
  it("行内标记不进 alt（规范示例 573–591）", () => {
    expect(render('![foo *bar*]\n\n[foo *bar*]: train.jpg "train & tracks"\n')).toBe(
      '<p><img src="train.jpg" alt="foo bar" title="train &amp; tracks" /></p>\n',
    );
    expect(render('![*foo* bar]\n\n[*foo* bar]: /url "title"\n')).toBe(
      '<p><img src="/url" alt="foo bar" title="title" /></p>\n',
    );
  });

  it("嵌套图片与链接只取文字（规范示例 574/575）", () => {
    expect(render("![foo ![bar](/url)](/url2)")).toBe('<p><img src="/url2" alt="foo bar" /></p>\n');
    expect(render("![foo [bar](/url)](/url2)")).toBe('<p><img src="/url2" alt="foo bar" /></p>\n');
  });

  it("普通文本里的实体按语义解码", () => {
    expect(render("![a &amp; b](/x.png)")).toBe('<p><img src="/x.png" alt="a &amp; b" /></p>\n');
    expect(render("![&copy;](/x.png)")).toBe('<p><img src="/x.png" alt="©" /></p>\n');
  });

  it("行内代码与显式转义在 alt 里保持字面量", () => {
    // 代码跨度里的 `&amp;` 是字面量，转义后渲染为 &amp;
    expect(render("![alt `&amp;` code](/x.png)")).toBe(
      '<p><img src="/x.png" alt="alt &amp;amp; code" /></p>\n',
    );
    expect(render("![alt \\&amp; esc](/x.png)")).toBe(
      '<p><img src="/x.png" alt="alt &amp;amp; esc" /></p>\n',
    );
  });
});

describe("HTML 块前导 br 行：只规范化 br 前缀，其余逐字保留", () => {
  it("首行是带属性的 br、后续是正文时属性不外泄", () => {
    const html = render('<br title="x">\n字');
    expect(html).toBe("<br />\n字");
    expect(html).not.toContain("title=");
  });

  it("连续多行 br 前缀都受控，后续块内容逐字保留", () => {
    expect(render('<br title="x">\n<br onclick="y">\n字')).toBe("<br />\n<br />\n字");
    expect(render('<br title="x">\n<div>a</div>')).toBe("<br />\n<div>a</div>");
    expect(render('<br title="x">\n<!-- c -->')).toBe("<br />\n<!-- c -->");
    expect(render('<br title="x">\n&amp;字')).toBe("<br />\n&amp;字");
  });

  it("纯 br 块保持受控输出", () => {
    expect(render('<br title="x">\n')).toBe("<br />\n");
    expect(render("<br>\n<br>\n")).toBe("<br />\n<br />\n");
  });

  it("普通 HTML 块不受影响（首行不是 br 就整体透传）", () => {
    expect(render('<div title="x">\n<br>\n</div>')).toBe('<div title="x">\n<br>\n</div>');
    expect(render("<div>甲<br>乙</div>")).toBe("<div>甲<br>乙</div>");
  });

  it("行内 br 与代码块里的 br 语义不受影响", () => {
    expect(render('字<br title="x">\n更多')).toBe("<p>字<br />\n\n更多</p>\n");
    expect(render('```\n<br title="x">\n```')).not.toContain("<br />");
  });
});

describe("片段与两种文档导出一致（第二阶段）", () => {
  const docs = [
    '[foo]\n\n[foo]: /f&ouml;&ouml; "f&ouml;&ouml;"\n',
    "0. ok\n",
    "&copy; &#35; &amp;lt;\n",
    "[link](foo%20b&auml;)\n",
    '![foo *bar*](/train.jpg "t & t")\n',
    '<br title="x">\n字',
    "| A | B |\n| --- | --- |\n| &copy; | 0. |\n",
  ];

  it.each(docs)("片段 / linked / standalone 三处输出一致：%j", async (markdown) => {
    const fragment = renderFragmentHtml(markdown);
    expect(renderStaticHtml(markdown, { includeMarkers: false }).html).toBe(fragment);
    expect(renderStaticHtml(markdown).html).toBe(fragment);
    const { linkedHtml, standaloneHtml } = await exportDocumentHtml(markdown);
    expect(linkedHtml).toContain(fragment);
    expect(standaloneHtml).toContain(fragment);
  });
});

async function resolverInputs(markdown: string): Promise<string[]> {
  const seen: string[] = [];
  await exportDocumentHtml(markdown, {
    resolveImageDataUrl: async (src) => {
      seen.push(src);
      return null;
    },
  });
  return seen;
}

describe("图片导出的 resolver 输入（只反转一层 HTML 属性转义）", () => {
  it("源码里的 &amp; 交给 resolver 时还原为单个 &", async () => {
    expect(await resolverInputs("![图](./a&amp;b.png)")).toEqual(["./a&b.png"]);
    // 直接写 & 的路径同样是单个 &
    expect(await resolverInputs("![图](./a&b.png)")).toEqual(["./a&b.png"]);
  });

  it("不双重解码：&amp;amp; 只反转一层，仍保留 &amp;", async () => {
    expect(await resolverInputs("![图](./a&amp;amp;b.png)")).toEqual(["./a&amp;b.png"]);
  });

  it("既有百分号编码不被改写", async () => {
    expect(await resolverInputs("![图](./a%20b.png)")).toEqual(["./a%20b.png"]);
  });

  it("data / https / blob 地址不交给 resolver", async () => {
    expect(await resolverInputs("![图](data:image/png;base64,AAA)")).toEqual([]);
    expect(await resolverInputs("![图](https://x/a&amp;b.png)")).toEqual([]);
    expect(await resolverInputs("![图](blob:abc)")).toEqual([]);
  });

  it("相对路径结构保持（不改成绝对路径）", async () => {
    expect(await resolverInputs("![图](../img/a.png)")).toEqual(["../img/a.png"]);
    expect(await resolverInputs("![图](/abs/a.png)")).toEqual(["/abs/a.png"]);
  });
});

describe("AST 契约（第二阶段）", () => {
  it("文本 token 携带解码后的文本，raw 保留源码", () => {
    const text = firstInline<TextToken>("&copy; 甲");
    expect(text.type).toBe("text");
    expect(text.text).toBe("© 甲");
    expect(text.raw).toBe("&copy; 甲");
  });

  it("链接 token 暴露原始目的地与解码标记", () => {
    const link = firstInline<LinkToken>("[t](/f&ouml;)");
    expect(link.href).toBe("/f&ouml;");
    expect(link.decodeEntities).toBe(true);
  });
});
