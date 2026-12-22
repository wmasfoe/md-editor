import { describe, expect, it } from "vitest";

import {
  compileToTokens,
  renderStaticHtml,
  type BlockquoteToken,
  type CodeBlockToken,
  type LinkToken,
  type ListToken,
  type ParagraphToken,
} from "../src/index.ts";

function render(markdown: string): string {
  return renderStaticHtml(markdown, { includeMarkers: false }).html;
}

function firstInline<T>(markdown: string): T {
  const paragraph = compileToTokens(markdown).tokens[0] as ParagraphToken;
  return (paragraph.tokens ?? [])[0] as T;
}

describe("P0-2 容器内缩进代码块与行内反引号围栏", () => {
  it("引用容器内 ≥4 列缩进代码块不吞掉块外段落（>     foo\\ + bar）", () => {
    const tokens = compileToTokens(">     foo\\\nbar").tokens;
    expect(tokens.map((token) => token.type)).toEqual(["blockquote", "paragraph"]);
    const quote = tokens[0] as BlockquoteToken;
    expect(quote.tokens?.map((token) => token.type)).toEqual(["code_block"]);
    expect(quote.tokens?.[0]).toMatchObject({ type: "code_block", code: "foo\\" });
    expect(tokens[1]).toMatchObject({ type: "paragraph", text: "bar" });

    const html = render(">     foo\\\nbar");
    expect(html).toMatch(/<\/blockquote>\n<p>bar<\/p>\n$/);
  });

  it.each([
    ["无序列表", "-     foo\\\nbar"],
    ["有序列表", "1.     foo\\\nbar"],
  ])("%s标记后 >4 列空白形成缩进代码块，不吞掉后续段落", (_name, markdown) => {
    const tokens = compileToTokens(markdown).tokens;
    expect(tokens.map((token) => token.type)).toEqual(["list", "paragraph"]);
    const list = tokens[0] as ListToken;
    expect(list.items[0]?.tokens?.map((token) => token.type)).toEqual(["code_block"]);
    expect(list.items[0]?.tokens?.[0]).toMatchObject({ type: "code_block", code: "foo\\" });
    expect(tokens[1]).toMatchObject({ type: "paragraph", text: "bar" });
    expect(render(markdown)).toMatch(/<\/ul>\n<p>bar<\/p>\n$|<\/ol>\n<p>bar<\/p>\n$/);
  });

  it("嵌套引用 + 列表的缩进代码块：块外段落回到引用外（对照 micromark）", () => {
    const tokens = compileToTokens("> -     foo\\\nbar").tokens;
    expect(tokens.map((token) => token.type)).toEqual(["blockquote", "paragraph"]);
    const quote = tokens[0] as BlockquoteToken;
    expect(quote.tokens?.map((token) => token.type)).toEqual(["list"]);
    const list = quote.tokens?.[0] as ListToken;
    expect(list.items[0]?.tokens?.[0]).toMatchObject({ type: "code_block", code: "foo\\" });
    expect(tokens[1]).toMatchObject({ type: "paragraph", text: "bar" });
  });

  it.each([
    ["引用容器", ">     foo  \nbar", ["blockquote", "paragraph"]],
    ["列表容器", "-     foo  \nbar", ["list", "paragraph"]],
  ])("行尾两空格硬换行同样不把后续段落注入缩进代码块：%s", (_name, markdown, expectedTypes) => {
    const tokens = compileToTokens(markdown).tokens;
    expect(tokens.map((token) => token.type)).toEqual(expectedTypes);
    expect(tokens[1]).toMatchObject({ type: "paragraph", text: "bar" });
  });

  it("列表标记后的 Tab 按 4 列 Tab stop 计算缩进代码块（-\\t\\tfoo）", () => {
    const tokens = compileToTokens("-\t\tfoo\\\nbar").tokens;
    expect(tokens.map((token) => token.type)).toEqual(["list", "paragraph"]);
    const list = tokens[0] as ListToken;
    expect(list.items[0]?.tokens?.[0]).toMatchObject({ type: "code_block", code: "  foo\\" });
    expect(tokens[1]).toMatchObject({ type: "paragraph", text: "bar" });
  });

  it("行内三反引号代码跨度不锁定围栏状态，后续省略前缀续行仍可恢复（对照 micromark）", () => {
    const markdown = "```code```\n\n> - a\nb\n>   c";
    expect(render(markdown)).toBe(
      "<p><code>code</code></p>\n<blockquote>\n<ul>\n<li>a\nb\nc</li>\n</ul>\n</blockquote>\n",
    );
  });

  it("波浪线围栏的 info 串允许反引号，仍正常进入围栏状态", () => {
    const tokens = compileToTokens("~~~code```\n\n> - a\nb\n>   c").tokens;
    expect(tokens.map((token) => token.type)).toEqual(["code_block"]);
    const code = tokens[0] as CodeBlockToken;
    expect(code.lang).toBe("code```");
    expect(code.code).toContain("> - a");
    expect(code.code).toContain(">   c");
  });
});

describe("P0-3 链接/图片/引用定义的目的地与标题单遍解码", () => {
  it("行内链接目的地 \\&amp; 只解反斜杠转义，不再二次解码实体", () => {
    expect(render("[a](/x?\\&amp;)")).toBe('<p><a href="/x?&amp;amp;">a</a></p>\n');
  });

  it("行内链接 title 同样单遍解码", () => {
    expect(render('[a](/x "\\&amp;")')).toBe('<p><a href="/x" title="&amp;amp;">a</a></p>\n');
    expect(render("[a](/x '\\&amp;')")).toBe('<p><a href="/x" title="&amp;amp;">a</a></p>\n');
    expect(render("[a](/x (\\&amp;))")).toBe('<p><a href="/x" title="&amp;amp;">a</a></p>\n');
  });

  it("引用定义的目的地与标题保留原始源码单遍解码（含 [a] 引用）", () => {
    expect(render('[a]: /x?\\&amp; "\\&amp;"\n\n[a]')).toBe(
      '<p><a href="/x?&amp;amp;" title="&amp;amp;">a</a></p>\n',
    );
    expect(render('[a][r]\n\n[r]: /x?\\&amp; "\\&amp;"')).toBe(
      '<p><a href="/x?&amp;amp;" title="&amp;amp;">a</a></p>\n',
    );
  });

  it("引用定义尖括号目的地与标题同样单遍解码", () => {
    expect(render("[a]: <\\&amp;> (\\&amp;)\n\n[a]")).toBe(
      '<p><a href="&amp;amp;" title="&amp;amp;">a</a></p>\n',
    );
    expect(render('[a][r]\n\n[r]: <x?\\&amp;> "\\&amp;"')).toBe(
      '<p><a href="x?&amp;amp;" title="&amp;amp;">a</a></p>\n',
    );
  });

  it("图片目的地与标题共用同一单遍规则", () => {
    expect(render('![a](/x?\\&amp; "\\&amp;")')).toBe(
      '<p><img src="/x?&amp;amp;" alt="a" title="&amp;amp;" /></p>\n',
    );
    expect(render('![alt][r]\n\n[r]: /x?\\&amp; "\\&amp;"')).toBe(
      '<p><img src="/x?&amp;amp;" alt="alt" title="&amp;amp;" /></p>\n',
    );
  });

  it("反斜杠按左侧优先单遍消费：\\\\&amp; 与 \\&amp; 语义区分", () => {
    expect(render("[a](/x?\\\\&amp;)")).toBe('<p><a href="/x?%5C&amp;">a</a></p>\n');
    expect(render("[a](/x?\\\\\\&amp;)")).toBe('<p><a href="/x?%5C&amp;amp;">a</a></p>\n');
    expect(render("[a](/x?\\&#38;amp;)")).toBe('<p><a href="/x?&amp;#38;amp;">a</a></p>\n');
  });

  it("title 内反斜杠转义引号与实体同样单遍处理", () => {
    expect(render('[a](/x "t\\"&amp;")')).toBe('<p><a href="/x" title="t&quot;&amp;">a</a></p>\n');
  });

  it("保留普通实体的单次解码与既有安全防护", () => {
    expect(render("[a](/x?&amp;)")).toBe('<p><a href="/x?&amp;">a</a></p>\n');
    expect(render("[a](/f&ouml;&ouml;)")).toBe('<p><a href="/f%C3%B6%C3%B6">a</a></p>\n');
    expect(render("[a](/a&amp;amp;b)")).toBe('<p><a href="/a&amp;amp;b">a</a></p>\n');
    const dangerous = render("[x](&#106;avascript:alert(1))");
    expect(dangerous.toLowerCase()).not.toContain('href="javascript:');
    expect(dangerous).toContain("&amp;#106;");
  });

  it("AST 保留 marked href 契约并附加原始源码字段", () => {
    const link = firstInline<LinkToken>("[t](/f&ouml;)");
    expect(link.href).toBe("/f&ouml;");
    expect(link.decodeEntities).toBe(true);
    const escaped = firstInline<LinkToken>("[t](/x?\\&amp;)");
    expect(escaped.href).toBe("/x?&amp;");
    expect(escaped.rawHref).toBe("/x?\\&amp;");
  });
});

describe("P1-3 引用标签归一化：ASCII 空白折叠 + Unicode Full Case Folding", () => {
  it("CommonMark 示例 534：[ẞ] 定义匹配 [SS] 引用", () => {
    expect(render("[ẞ]: /url\n\n[SS]")).toBe('<p><a href="/url">SS</a></p>\n');
  });

  it.each([
    ["大写 ẞ 定义匹配 SS", "[ẞ]: /url\n\n[SS]", '<p><a href="/url">SS</a></p>\n'],
    ["SS 定义匹配 ẞ 引用", "[SS]: /url\n\n[ẞ]", '<p><a href="/url">ẞ</a></p>\n'],
    ["ß 定义匹配 ss 引用", "[ß]: /url\n\n[ss]", '<p><a href="/url">ss</a></p>\n'],
    ["ẞ 定义匹配 ß 引用", "[ẞ]: /url\n\n[ß]", '<p><a href="/url">ß</a></p>\n'],
    ["连字 ﬃ 折叠为 ffi", "[ﬃ]: /url\n\n[FFI]", '<p><a href="/url">FFI</a></p>\n'],
    ["希腊词尾 ς 折叠为 σ", "[ς]: /url\n\n[Σ]", '<p><a href="/url">Σ</a></p>\n'],
    ["İ 完整折叠为 i + 组合点", "[İ]: /url\n\n[i\u0307]", '<p><a href="/url">i\u0307</a></p>\n'],
  ])("%s", (_name, markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });

  it("İ 不等于 i；无点 ı 不等于 I（Full Case Folding 而非 lowercase 近似）", () => {
    expect(render("[İ]: /url\n\n[i]")).toBe("<p>[i]</p>\n");
    expect(render("[ı]: /url\n\n[I]")).toBe("<p>[I]</p>\n");
  });

  it("折叠 ASCII 空白（空格 / Tab / 多空格 / 首尾空白）", () => {
    expect(render("[a\t b]: /url\n\n[a b]")).toBe('<p><a href="/url">a b</a></p>\n');
    expect(render("[a  b]: /url\n\n[a b]")).toBe('<p><a href="/url">a b</a></p>\n');
    expect(render("[ a\t b ]: /url\n\n[a b]")).toBe('<p><a href="/url">a b</a></p>\n');
  });

  it("NBSP 等非 ASCII 空白不折叠：不误匹配也不破坏自身匹配", () => {
    expect(render("[a\u00a0b]: /url\n\n[a b]")).toBe("<p>[a b]</p>\n");
    expect(render("[a b]: /url\n\n[a\u00a0b]")).toBe("<p>[a\u00a0b]</p>\n");
    expect(render("[a\u00a0b]: /url\n\n[a\u00a0b]")).toBe('<p><a href="/url">a\u00a0b</a></p>\n');
  });

  it("首个定义优先在归一化键上生效，重复标签不覆盖", () => {
    expect(render("[ẞ]: /first\n[SS]: /second\n\n[ss]")).toBe('<p><a href="/first">ss</a></p>\n');
  });

  it("引用式图片与容器内定义共用同一归一化表", () => {
    expect(render("![alt][SS]\n\n[ẞ]: /url")).toBe('<p><img src="/url" alt="alt" /></p>\n');
    expect(render("> [ẞ]: /url\n\n[SS]")).toContain('<a href="/url">SS</a>');
  });
});
