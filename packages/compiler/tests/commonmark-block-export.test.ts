import { describe, expect, it } from "vitest";
import {
  compileToTokens,
  renderStaticHtml,
  type CalloutToken,
  type CodeBlockToken,
  type ImageToken,
  type ListToken,
  type ParagraphToken,
} from "../src/index.ts";

/**
 * CommonMark 0.31.2 块结构与导出回归。
 *
 * 覆盖本 lane 负责的四类导出差异（不动编辑器投影）：
 * 1. 链接引用定义（§4.7）不得被渲染成正文，且定义在全文共享（含 callout 内外）；
 * 2. 有序列表起始编号 `0.`（§5.3 / CM #267）保留 `start="0"`；
 * 3. 图片描述 `alt`（§6.4）取结构化 inline token 的纯文本，空描述显式 `alt=""`；
 * 4. 围栏代码块缩进补偿与 info string 语言（§4.5 / CM #133）。
 */

/** 关闭编辑器标记高亮，便于断言纯语义 HTML。 */
function html(markdown: string): string {
  return renderStaticHtml(markdown, { includeMarkers: false }).html;
}

function tokens(markdown: string) {
  return compileToTokens(markdown).tokens;
}

describe("链接引用定义（CommonMark §4.7）", () => {
  it("定义不渲染成正文，前置 / 后置 / 重复定义都能解析出首个定义", () => {
    expect(html('[foo]: /url "title"\n\n[foo]\n')).toBe(
      '<p><a href="/url" title="title">foo</a></p>\n',
    );
    expect(html("[foo]\n\n[foo]: /url\n")).toBe('<p><a href="/url">foo</a></p>\n');
    expect(html("[foo]\n\n[foo]: /first\n[foo]: /second\n")).toBe(
      '<p><a href="/first">foo</a></p>\n',
    );
    // 只有一个定义时文档没有任何可见块（CM #207）。
    expect(html("[foo]: /url\n")).toBe("");
  });

  it("全文首个定义胜出，不受定义位置（文档首部 / 引用块 / 列表内）影响", () => {
    expect(html("[foo]: /first\n\n[foo]\n\n[foo]: /second\n")).toBe(
      '<p><a href="/first">foo</a></p>\n',
    );
    // CM #218：引用块里只有定义时引用块为空。
    expect(html("[foo]\n\n> [foo]: /url\n")).toBe(
      '<p><a href="/url">foo</a></p>\n<blockquote>\n</blockquote>\n',
    );
    expect(html("- item\n\n  [foo]: /list\n\n[foo]\n")).toBe(
      '<ul>\n<li><p>item</p>\n</li>\n</ul>\n<p><a href="/list">foo</a></p>\n',
    );
  });

  it("简单 / 折叠 / 缩写 / 引用图片引用全部解析", () => {
    const output = html(
      '[foo]: /url "T"\n\n[foo] [foo][] [text][foo] [Foo] [FOO] ![foo] ![img][foo]\n',
    );
    expect(output).toContain('<a href="/url" title="T">foo</a>');
    expect(output).toContain('<a href="/url" title="T">text</a>');
    expect(output).toContain('<a href="/url" title="T">Foo</a>');
    expect(output).toContain('<img src="/url" alt="foo" title="T" />');
    expect(output).toContain('<img src="/url" alt="img" title="T" />');
  });

  it("围栏代码块与缩进代码块里的类似定义不注册", () => {
    for (const markdown of ["```\n[x]: /nope\n```\n\n[x]\n", "    [x]: /nope\n\n[x]\n"]) {
      const output = html(markdown);
      expect(output).toContain("<pre><code");
      expect(output).not.toContain('href="/nope"');
      expect(output).toMatch(/<p>\[x\]<\/p>\n$/);
    }
  });

  it("callout（引用块警示）沿用已解析引用块子树，链接表跨 callout 边界共享", () => {
    // 外部定义 → callout 正文内引用可解析（旧实现单独重新 lex 会丢失引用表）。
    const before = html("> [!NOTE]\n> see [foo]\n\n[foo]: /outside\n");
    expect(before).toContain('class="cm-callout cm-callout--note"');
    expect(before).toContain('<p>see <a href="/outside">foo</a></p>');

    // callout 内定义 → 外部后续引用同样可解析。
    const inside = html("> [!NOTE]\n>\n> [foo]: /inside\n> see [foo]\n\nafter [foo]\n");
    expect(inside).toContain('<p>see <a href="/inside">foo</a></p>');
    expect(inside).toContain('<p>after <a href="/inside">foo</a></p>');

    // 首个定义（callout 内、文档更靠前）胜出，后面的外部定义不覆盖它。
    const order = html(
      "> [!NOTE]\n>\n> [foo]: /first\n>\n> [foo]\n\n[foo]: /later\n\nafter [foo]\n",
    );
    expect(order).toContain('<p><a href="/first">foo</a></p>');
    expect(order).toContain('<p>after <a href="/first">foo</a></p>');
    expect(order).not.toContain('href="/later"');
  });

  it("保留 callout 标题 / 正文结构（默认标题、自定义标题、多块正文、::: 指令）", () => {
    const defaultTitle = html("> [!WARNING]\n> careful\n");
    expect(defaultTitle).toContain('class="cm-callout cm-callout--warning"');
    expect(defaultTitle).toContain('<strong class="cm-callout__title">Warning</strong>');
    expect(defaultTitle).toContain("<p>careful</p>");

    const custom = html("> [!TIP] Custom Title\n>\n> para\n>\n> - a\n> - b\n");
    expect(custom).toContain('<strong class="cm-callout__title">Custom Title</strong>');
    expect(custom).toContain("<p>para</p>");
    expect(custom).toContain("<ul>\n<li>a</li>\n<li>b</li>\n</ul>");

    // 标记行与正文同一段（无空行）时仍是同一段续行，链接可解析。
    const sameParagraph = html("> [!NOTE]\n> body [foo]\n\n[foo]: /u\n");
    expect(sameParagraph).toContain('<p>body <a href="/u">foo</a></p>');

    const directive = html(":::tip Hi\n[foo]: /dir\n[foo]\n:::\n\nafter [foo]\n");
    expect(directive).toContain('<strong class="cm-callout__title">Hi</strong>');
    expect(directive).toContain('<p><a href="/dir">foo</a></p>');
    expect(directive).toContain('<p>after <a href="/dir">foo</a></p>');
  });

  it("AST 中不产出定义块 token", () => {
    const ast = tokens('[foo]: /url "title"\n\n[foo]\n');
    expect(ast.map((t) => t.type)).toEqual(["paragraph"]);
    const paragraph = ast[0] as ParagraphToken;
    expect(paragraph.tokens?.[0]).toMatchObject({ type: "link", href: "/url", title: "title" });
  });
});

describe("引用标签 Unicode 规范化（micromark-util-normalize-identifier）", () => {
  it("CM #540：`[ẞ]` 匹配 `[SS]: /url`，CM #206：希腊大小写折叠标签可解析", () => {
    expect(html("[ẞ]\n\n[SS]: /url\n")).toBe('<p><a href="/url">ẞ</a></p>\n');
    expect(html("[ΑΓΩ]: /url\n\n[αγω]\n")).toContain('<a href="/url">αγω</a>');
    // 图片引用同样走规范化查询。
    expect(html("![ẞ]\n\n[SS]: /img.png\n")).toBe('<p><img src="/img.png" alt="ẞ" /></p>\n');
  });

  it("折叠等价标签共享「全文首个定义胜出」，与写法与顺序无关", () => {
    expect(html("[ẞ]: /first\n[SS]: /second\n\n[ss]\n")).toBe('<p><a href="/first">ss</a></p>\n');
    expect(html("[SS]: /first\n[ẞ]: /second\n\n[ẞ]\n")).toBe('<p><a href="/first">ẞ</a></p>\n');
    expect(html("[ß]: /first\n[SS]: /second\n\n[ss]\n")).toBe('<p><a href="/first">ss</a></p>\n');
    // 折叠匹配不破坏「首个定义胜出」的既有语义（普通大小写）。
    expect(html("[Foo]: /first\n[foo]: /second\n\n[FOO]\n")).toBe(
      '<p><a href="/first">FOO</a></p>\n',
    );
  });

  it("标签内空白折叠与多行标签按规范化标识匹配", () => {
    expect(html("[Foo\n  bar]: /url\n\n[Baz][Foo bar]\n")).toBe('<p><a href="/url">Baz</a></p>\n');
    expect(html("[a \t b]: /u\n\n[x][a b]\n")).toBe('<p><a href="/u">x</a></p>\n');
    expect(html("[Foo]: /u\n\n[foo] [FOO] [fOo][]\n")).toBe(
      '<p><a href="/u">foo</a> <a href="/u">FOO</a> <a href="/u">fOo</a></p>\n',
    );
  });
});

describe("Frontmatter 语义（仅有效 YAML 元数据剥离）", () => {
  it("CM #96 文首分隔线 + Setext 标题完整保留，不被吞成 frontmatter", () => {
    const markdown = "---\nFoo\n---\nBar\n---\nBaz\n";
    const result = compileToTokens(markdown);
    expect(result.frontmatterRaw).toBeUndefined();
    expect(result.title).toBe("Untitled");
    expect(html(markdown)).toBe(
      '<hr />\n<h2 id="foo" data-heading-text="Foo">Foo</h2>\n<h2 id="bar" data-heading-text="Bar">Bar</h2>\n<p>Baz</p>\n',
    );
    // 后续 Markdown 不被屏蔽：普通文首 `---` 后接标题照常渲染。
    expect(html("---\n# Heading\n")).toBe(
      '<hr />\n<h1 id="heading" data-heading-text="Heading">Heading</h1>\n',
    );
  });

  it("闭合且有效、带非空键的顶层映射仍作为元数据剥离（含 CRLF 与 EOF 关闭围栏）", () => {
    const lf = compileToTokens("---\ntitle: My Document\nauthor: Inkpoint\n---\n# Main\nBody");
    expect(lf.frontmatterRaw).toBe("title: My Document\nauthor: Inkpoint");
    expect(lf.title).toBe("Main");
    expect(html("---\ntitle: My Document\nauthor: Inkpoint\n---\n# Main\nBody")).toBe(
      '<h1 id="main" data-heading-text="Main">Main</h1>\n<p>Body</p>\n',
    );

    const crlf = compileToTokens(
      "---\r\ntitle: My Document\r\nauthor: Inkpoint\r\n---\r\n# Main\r\nBody",
    );
    expect(crlf.frontmatterRaw).toBe("title: My Document\r\nauthor: Inkpoint");
    expect(crlf.title).toBe("Main");
    expect(html("---\r\ntitle: My Document\r\nauthor: Inkpoint\r\n---\r\n# Main\r\nBody")).toBe(
      '<h1 id="main" data-heading-text="Main">Main</h1>\n<p>Body</p>\n',
    );

    // 关闭围栏在 EOF（无尾随换行）同样有效。
    expect(compileToTokens("---\ntitle: End\n---").frontmatterRaw).toBe("title: End");
    expect(compileToTokens('---\n{"a": 1}\n---\n# H\n').frontmatterRaw).toBe('{"a": 1}');
  });

  it("普通标量 / 序列 / 空键 / 无效或未闭合 YAML 按原文留下，不剥离也不吞正文", () => {
    for (const markdown of [
      "---\nFoo\n---\n# H\n",
      "---\n- a\n- b\n---\n# H\n",
      "---\n: value\n---\n# H\n",
      "---\ntitle: [invalid\n---\n\n# Body\n",
      "---\ntitle: Missing fence\n",
      "---\n",
      "    ---\ntitle: indented\n---\n",
    ]) {
      const result = compileToTokens(markdown);
      expect([markdown, result.frontmatterRaw]).toEqual([markdown, undefined]);
      expect([markdown, html(markdown).length > 0]).toEqual([markdown, true]);
    }
    expect(html("---\ntitle: [invalid\n---\n\n# Body\n")).toContain("title: [invalid");
    expect(html("---\ntitle: Missing fence\n")).toContain("title: Missing fence");
  });
});

describe("有序列表起始编号（CommonMark §5.3）", () => {
  it("`0.` / `0)` 输出 start=0，1 不输出 start，其它数字照常输出", () => {
    expect(html("0. ok\n")).toBe('<ol start="0">\n<li>ok</li>\n</ol>\n');
    expect(html("0) ok\n")).toBe('<ol start="0">\n<li>ok</li>\n</ol>\n');
    expect(html("1. ok\n")).toBe("<ol>\n<li>ok</li>\n</ol>\n");
    expect(html("3. ok\n")).toBe('<ol start="3">\n<li>ok</li>\n</ol>\n');
  });

  it("嵌套有序列表与无序列表内的 0 起点各自保留", () => {
    const nested = html("0. a\n   0. b\n");
    expect(nested.match(/<ol start="0">/g)).toHaveLength(2);
    expect(html("- a\n  0. b\n")).toContain('<ol start="0">\n<li>b</li>\n</ol>');

    const ast = tokens("0. a\n")[0] as ListToken;
    expect(ast.start).toBe(0);
    expect((tokens("- a\n")[0] as ListToken).start).toBeUndefined();
  });
});

describe("图片 alt（CommonMark §6.4）", () => {
  it("去强调 / 删除线 / 行内代码 / 链接标记，保留文字", () => {
    expect(html("![*foo* bar](/u)\n")).toBe('<p><img src="/u" alt="foo bar" /></p>\n');
    expect(html("![**foo *bar***](/u)\n")).toBe('<p><img src="/u" alt="foo bar" /></p>\n');
    expect(html("![~~a~~ `b` [c](/x)](/u)\n")).toBe('<p><img src="/u" alt="a b c" /></p>\n');
    expect(html('![foo *bar*][]\n\n[foo *bar*]: /t.jpg "T"\n')).toBe(
      '<p><img src="/t.jpg" alt="foo bar" title="T" /></p>\n',
    );
  });

  it("嵌套图片取最内层文字，空描述输出显式 alt 属性", () => {
    expect(html("![foo ![bar](/u)](/u2)\n")).toBe('<p><img src="/u2" alt="foo bar" /></p>\n');
    expect(html("![](/u)\n")).toBe('<p><img src="/u" alt="" /></p>\n');
  });

  it("alt 属性做 HTML 转义，AST 中 alt 为纯文本", () => {
    expect(html('![a "q" & <b>](/u "t")\n')).toBe(
      '<p><img src="/u" alt="a &quot;q&quot; &amp; &lt;b&gt;" title="t" /></p>\n',
    );
    const paragraph = tokens('![a "q" & <b>](/u)\n')[0] as ParagraphToken;
    const image = paragraph.tokens?.[0] as ImageToken;
    expect(image.type).toBe("image");
    expect(image.alt).toBe('a "q" & <b>');
  });
});

describe("围栏代码块缩进与 info string（CommonMark §4.5）", () => {
  it("按开围栏缩进剥离每行至多 N 个空格（CM #133，含缩进不足与波浪线围栏）", () => {
    const backtick = html("   ```\n   aaa\n    aaa\n  aaa\n   ```\n");
    expect(backtick).toMatch(/^<pre><code[^>]*>([\s\S]*)<\/code><\/pre>\n$/);
    const backtickCode = compileToTokens("   ```\n   aaa\n    aaa\n  aaa\n   ```\n")
      .tokens[0] as CodeBlockToken;
    expect(backtickCode.code).toBe("aaa\n aaa\naaa");

    const tilde = compileToTokens("  ~~~\n  a\n   b\n ~~~\n").tokens[0] as CodeBlockToken;
    expect(tilde.code).toBe("a\n b");
  });

  it("info string 只取第一个词作为语言，其余是元数据", () => {
    expect(compileToTokens("~~~    ruby startline=3 $%@#$\ncode\n~~~\n").tokens[0]).toMatchObject({
      type: "code_block",
      lang: "ruby",
      code: "code",
    });
    expect(html("~~~ aa ``` ~~~\nfoo\n~~~\n")).toContain('class="hljs language-aa"');
    // 未标注语言时 lang 为空，不凭空造出语言类。
    expect(compileToTokens("```\nplain\n```\n").tokens[0]).toMatchObject({
      type: "code_block",
      lang: undefined,
      code: "plain",
    });
  });
});

describe("callout AST 兼容旧契约", () => {
  it("callout tokens / bodyText / title 字段保持可用", () => {
    const result = compileToTokens("> [!IMPORTANT] Read\n> body line\n");
    const callout = result.tokens[0] as CalloutToken;
    expect(callout.type).toBe("callout");
    expect(callout.calloutType).toBe("important");
    expect(callout.title).toBe("Read");
    expect(callout.bodyText).toBe("body line");
    expect(callout.tokens?.[0]).toMatchObject({ type: "paragraph", text: "body line" });
  });

  it("多块 callout 的公开 bodyText 保持旧口径（整块去 `>` 后标记行之后的内容）", () => {
    const multi = compileToTokens("> [!NOTE] Custom\n>\n> para\n>\n> - a\n> - b\n")
      .tokens[0] as CalloutToken;
    expect(multi.title).toBe("Custom");
    expect(multi.bodyText).toBe("para\n\n- a\n- b");
    expect(multi.tokens?.map((token) => token.type)).toEqual(["paragraph", "list"]);

    const afterBlank = compileToTokens("> [!NOTE]\n>\n> para\n").tokens[0] as CalloutToken;
    expect(afterBlank.bodyText).toBe("para");
    expect(afterBlank.tokens?.[0]).toMatchObject({ type: "paragraph", text: "para" });
  });
});
