/**
 * GFM 0.29-gfm 行内规范样例回归：删除线（§6.5）与扩展自动链接（§6.9）。
 *
 * 样例编号来自 https://github.github.com/gfm/ 的 #491–493 与 #622–635。
 * 这里断言的是**生产 HTML**（`renderStaticHtml`，`includeMarkers: false` 得到语义 HTML）
 * 以及 `compileToTokens` 的 token 级 href / raw，确保「编辑器语法树所见 = 静态渲染所得」。
 */
import { describe, expect, it } from "vitest";
import { compileToTokens, renderStaticHtml } from "../src/index.ts";
import { matchProtocolAutolink } from "../src/parser/gfm-autolink.ts";

/** 渲染语义 HTML（不带 `.cm-md-marker` 装饰 span）。 */
function html(markdown: string): string {
  return renderStaticHtml(markdown, { includeMarkers: false }).html;
}

/** 收集 token 树里所有链接 token 的 `{ raw, href }`（用于精确覆盖范围与目的地）。 */
function linkTokens(
  markdown: string,
  tokens: readonly {
    type: string;
    raw?: string;
    href?: string;
    tokens?: unknown;
  }[] = compileToTokens(markdown).tokens,
): { raw: string; href: string }[] {
  const links: { raw: string; href: string }[] = [];
  for (const token of tokens) {
    if (token.type === "link") {
      links.push({ raw: token.raw ?? "", href: token.href ?? "" });
    }
    if (Array.isArray(token.tokens)) {
      links.push(...linkTokens(markdown, token.tokens as typeof tokens));
    }
  }
  return links;
}

describe("GFM §6.5 删除线（样例 #491–493）", () => {
  it("#491 单波浪号与双波浪号都成 <del>", () => {
    expect(html("~~Hi~~ Hello, ~there~ world!")).toBe(
      "<p><del>Hi</del> Hello, <del>there</del> world!</p>\n",
    );
  });

  it("#491 单波浪号的 marker 回显为源码里的 `~` 而非写死的 `~~`", () => {
    const marked = renderStaticHtml("~~Hi~~ Hello, ~there~ world!").html;
    expect(marked).toContain('<span class="cm-md-marker cm-md-marker--strikethrough">~</span>');
    expect(marked).not.toContain(
      '<span class="cm-md-marker cm-md-marker--strikethrough">~~</span><del class="cm-md-inline cm-md-strikethrough">there</del>',
    );
  });

  it("#492 段落边界终止删除线解析", () => {
    expect(html("This ~~has a\n\nnew paragraph~~.")).toBe(
      "<p>This ~~has a</p>\n<p>new paragraph~~.</p>\n",
    );
  });

  it("#493 三个及以上波浪号不产生删除线", () => {
    expect(html("This will ~~~not~~~ strike.")).toBe("<p>This will ~~~not~~~ strike.</p>\n");
    expect(html("a ~~~b~~~ c")).toBe("<p>a ~~~b~~~ c</p>\n");
  });

  it("单 / 双波浪号必须长度配对（matching pair of one or two tildes）", () => {
    expect(html("~~a~~b~~")).toBe("<p><del>a</del>b~~</p>\n");
    expect(html("~a~")).toBe("<p><del>a</del></p>\n");
    expect(html("~a b~")).toBe("<p><del>a b</del></p>\n");
  });

  it("转义后的波浪号不产生删除线", () => {
    expect(html("\\~a\\~")).toBe("<p>~a~</p>\n");
  });

  it("保留已发布的 CJK 单 / 双波浪号邻接行为", () => {
    expect(html("中~「删除」~文")).toBe("<p>中<del>「删除」</del>文</p>\n");
    expect(html("中~~「删除」~~文")).toBe("<p>中<del>「删除」</del>文</p>\n");
    expect(html("~~中断说明。~~后续")).toBe("<p><del>中断说明。</del>后续</p>\n");
  });

  it("保留 ~~~ 围栏代码块语义", () => {
    const result = html("~~~\ncode\n~~~");
    expect(result).toContain("<pre><code");
    expect(result).toContain("code");
    expect(result).not.toContain("<del");
  });
});

describe("GFM §6.9 扩展自动链接（样例 #622–635）", () => {
  it("#622 www 自动补 http 协议", () => {
    expect(html("www.commonmark.org")).toBe(
      '<p><a href="http://www.commonmark.org">www.commonmark.org</a></p>\n',
    );
  });

  it("#623 www 后可跟路径", () => {
    expect(html("Visit www.commonmark.org/help for more information.")).toBe(
      '<p>Visit <a href="http://www.commonmark.org/help">www.commonmark.org/help</a> for more information.</p>\n',
    );
  });

  it("#624 尾部标点不计入自动链接", () => {
    expect(html("Visit www.commonmark.org.\n\nVisit www.commonmark.org/a.b.")).toBe(
      '<p>Visit <a href="http://www.commonmark.org">www.commonmark.org</a>.</p>\n' +
        '<p>Visit <a href="http://www.commonmark.org/a.b">www.commonmark.org/a.b</a>.</p>\n',
    );
  });

  it("#625 结尾括号按配对数量裁剪", () => {
    expect(
      html(
        "www.google.com/search?q=Markup+(business)\n\n" +
          "www.google.com/search?q=Markup+(business)))\n\n" +
          "(www.google.com/search?q=Markup+(business))\n\n" +
          "(www.google.com/search?q=Markup+(business)",
      ),
    ).toBe(
      '<p><a href="http://www.google.com/search?q=Markup+(business)">www.google.com/search?q=Markup+(business)</a></p>\n' +
        '<p><a href="http://www.google.com/search?q=Markup+(business)">www.google.com/search?q=Markup+(business)</a>))</p>\n' +
        '<p>(<a href="http://www.google.com/search?q=Markup+(business)">www.google.com/search?q=Markup+(business)</a>)</p>\n' +
        '<p>(<a href="http://www.google.com/search?q=Markup+(business)">www.google.com/search?q=Markup+(business)</a></p>\n',
    );
  });

  it("#626 只有内部括号时不裁剪", () => {
    expect(html("www.google.com/search?q=(business))+ok")).toBe(
      '<p><a href="http://www.google.com/search?q=(business))+ok">www.google.com/search?q=(business))+ok</a></p>\n',
    );
  });

  it("#627 疑似实体引用的 `;` 被排除", () => {
    expect(
      html("www.google.com/search?q=commonmark&hl=en\n\nwww.google.com/search?q=commonmark&hl;"),
    ).toBe(
      '<p><a href="http://www.google.com/search?q=commonmark&amp;hl=en">www.google.com/search?q=commonmark&amp;hl=en</a></p>\n' +
        '<p><a href="http://www.google.com/search?q=commonmark">www.google.com/search?q=commonmark</a>&amp;hl;</p>\n',
    );
  });

  it("#628 `<` 立即结束自动链接", () => {
    expect(html("www.commonmark.org/he<lp")).toBe(
      '<p><a href="http://www.commonmark.org/he">www.commonmark.org/he</a>&lt;lp</p>\n',
    );
  });

  it("#629 http/https 扩展 url 自动链接", () => {
    expect(
      html(
        "http://commonmark.org\n\n(Visit https://encrypted.google.com/search?q=Markup+(business))",
      ),
    ).toBe(
      '<p><a href="http://commonmark.org">http://commonmark.org</a></p>\n' +
        '<p>(Visit <a href="https://encrypted.google.com/search?q=Markup+(business)">https://encrypted.google.com/search?q=Markup+(business)</a>)</p>\n',
    );
  });

  it("#630 裸邮箱自动补 mailto:", () => {
    expect(html("foo@bar.baz")).toBe('<p><a href="mailto:foo@bar.baz">foo@bar.baz</a></p>\n');
  });

  it("#631 `+` 只能在 `@` 之前", () => {
    expect(html("hello@mail+xyz.example isn't valid, but hello+xyz@mail.example is.")).toBe(
      '<p>hello@mail+xyz.example isn&#39;t valid, but <a href="mailto:hello+xyz@mail.example">hello+xyz@mail.example</a> is.</p>\n',
    );
  });

  it("#632 末尾 `.` 不计入、末尾 `-` / `_` 整体不成立", () => {
    expect(html("a.b-c_d@a.b\n\na.b-c_d@a.b.\n\na.b-c_d@a.b-\n\na.b-c_d@a.b_")).toBe(
      '<p><a href="mailto:a.b-c_d@a.b">a.b-c_d@a.b</a></p>\n' +
        '<p><a href="mailto:a.b-c_d@a.b">a.b-c_d@a.b</a>.</p>\n' +
        "<p>a.b-c_d@a.b-</p>\n" +
        "<p>a.b-c_d@a.b_</p>\n",
    );
  });

  it("#633 裸 mailto:/xmpp: 覆盖完整范围与目的地，不再回退成裸邮箱", () => {
    const source =
      "mailto:foo@bar.baz\n\n" +
      "mailto:a.b-c_d@a.b\n\n" +
      "mailto:a.b-c_d@a.b.\n\n" +
      "mailto:a.b-c_d@a.b/\n\n" +
      "mailto:a.b-c_d@a.b-\n\n" +
      "mailto:a.b-c_d@a.b_\n\n" +
      "xmpp:foo@bar.baz\n\n" +
      "xmpp:foo@bar.baz.";
    expect(html(source)).toBe(
      '<p><a href="mailto:foo@bar.baz">mailto:foo@bar.baz</a></p>\n' +
        '<p><a href="mailto:a.b-c_d@a.b">mailto:a.b-c_d@a.b</a></p>\n' +
        '<p><a href="mailto:a.b-c_d@a.b">mailto:a.b-c_d@a.b</a>.</p>\n' +
        '<p><a href="mailto:a.b-c_d@a.b">mailto:a.b-c_d@a.b</a>/</p>\n' +
        "<p>mailto:a.b-c_d@a.b-</p>\n" +
        "<p>mailto:a.b-c_d@a.b_</p>\n" +
        '<p><a href="xmpp:foo@bar.baz">xmpp:foo@bar.baz</a></p>\n' +
        '<p><a href="xmpp:foo@bar.baz">xmpp:foo@bar.baz</a>.</p>\n',
    );
    // 目的地是协议整段，而不是从 `@` 截断出来的裸邮箱。
    expect(linkTokens("mailto:foo@bar.baz")).toEqual([
      { raw: "mailto:foo@bar.baz", href: "mailto:foo@bar.baz" },
    ]);
    expect(html("mailto:foo@bar.baz")).not.toContain("mailto:<a");
  });

  it("#634 xmpp 资源段包含 `@` 与 `.`", () => {
    expect(
      html("xmpp:foo@bar.baz/txt\n\nxmpp:foo@bar.baz/txt@bin\n\nxmpp:foo@bar.baz/txt@bin.com"),
    ).toBe(
      '<p><a href="xmpp:foo@bar.baz/txt">xmpp:foo@bar.baz/txt</a></p>\n' +
        '<p><a href="xmpp:foo@bar.baz/txt@bin">xmpp:foo@bar.baz/txt@bin</a></p>\n' +
        '<p><a href="xmpp:foo@bar.baz/txt@bin.com">xmpp:foo@bar.baz/txt@bin.com</a></p>\n',
    );
  });

  it("#635 资源段之后的第二个 `/` 不属于链接", () => {
    expect(html("xmpp:foo@bar.baz/txt/bin")).toBe(
      '<p><a href="xmpp:foo@bar.baz/txt">xmpp:foo@bar.baz/txt</a>/bin</p>\n',
    );
  });

  it("保留既有 www / http(s) / 纯邮箱自动链接与同段混排", () => {
    expect(linkTokens("http://a.com mailto:foo@bar.baz www.b.com me@c.com")).toEqual([
      { raw: "http://a.com", href: "http://a.com" },
      { raw: "mailto:foo@bar.baz", href: "mailto:foo@bar.baz" },
      { raw: "www.b.com", href: "http://www.b.com" },
      { raw: "me@c.com", href: "mailto:me@c.com" },
    ]);
  });
});

describe("GFM §6.9 自动链接的边界、转义与不二次 linkify", () => {
  it("显式链接 / 图片 / 行内代码 / 转义冒号不被二次 linkify", () => {
    expect(html("[mailto:foo@bar.baz](https://x.com)")).toBe(
      '<p><a href="https://x.com">mailto:foo@bar.baz</a></p>\n',
    );
    expect(html("`mailto:foo@bar.baz`")).toBe("<p><code>mailto:foo@bar.baz</code></p>\n");
    expect(html("![xmpp:foo@bar.baz/txt](https://x.com)")).toBe(
      '<p><img src="https://x.com" alt="xmpp:foo@bar.baz/txt" /></p>\n',
    );
    // `\:` 转义掉协议冒号后只剩裸邮箱自动链接，协议前缀留在文本里。
    expect(html("mailto\\:foo@bar.baz")).toBe(
      '<p>mailto:<a href="mailto:foo@bar.baz">foo@bar.baz</a></p>\n',
    );
  });

  it("反斜杠转义不产生协议自动链接（`\\mailto:` 里 `\\m` 本就不是转义，按协议链接）", () => {
    // `m` 不是 ASCII 标点，`\` 只是字面文本；`mailto:` 仍满足协议前置边界。
    expect(html("\\mailto:foo@bar.baz")).toBe(
      '<p>\\<a href="mailto:foo@bar.baz">mailto:foo@bar.baz</a></p>\n',
    );
  });

  it("协议前紧跟 ASCII 单词字符时退化成裸邮箱（与编辑区 lezer 同口径）", () => {
    expect(linkTokens("xmailto:foo@bar.baz")).toEqual([
      { raw: "foo@bar.baz", href: "mailto:foo@bar.baz" },
    ]);
  });

  it("无效的协议候选（末尾 `-` / `_`）整段保持字面，不被 marked 内置 `url` 截断成错误收件人", () => {
    // #632/#633：`-` / `_` 结尾的地址不成立；若扩展直接退出，marked 的邮箱正则会从 `@`
    // 回溯出截断地址（`user@host.co`）甚至给 `xmpp:` 配上 `mailto:` 目的地。
    expect(html("mailto:user@host.com-")).toBe("<p>mailto:user@host.com-</p>\n");
    expect(html("xmpp:user@host.name_")).toBe("<p>xmpp:user@host.name_</p>\n");
    expect(html("mailto:a@b.c._")).toBe("<p>mailto:a@b.c._</p>\n");
    // 同段里的后续合法链接不受影响。
    expect(html("mailto:a@b.c- and www.x.com")).toBe(
      '<p>mailto:a@b.c- and <a href="http://www.x.com">www.x.com</a></p>\n',
    );
  });

  it("CJK 语境：中文标点 / 汉字紧邻仍识别协议自动链接", () => {
    expect(html("中文mailto:foo@bar.baz")).toBe(
      '<p>中文<a href="mailto:foo@bar.baz">mailto:foo@bar.baz</a></p>\n',
    );
    expect(html("（mailto:foo@bar.baz）")).toBe(
      '<p>（<a href="mailto:foo@bar.baz">mailto:foo@bar.baz</a>）</p>\n',
    );
    expect(html("，xmpp:foo@bar.baz/txt")).toBe(
      '<p>，<a href="xmpp:foo@bar.baz/txt">xmpp:foo@bar.baz/txt</a></p>\n',
    );
    expect(html("~~xmpp:foo@bar.baz/txt~~")).toBe(
      '<p><del><a href="xmpp:foo@bar.baz/txt">xmpp:foo@bar.baz/txt</a></del></p>\n',
    );
  });

  it("协议自动链接的末尾边界：点号 / 问号 / 空资源段", () => {
    expect(html("Mail me at mailto:foo@bar.baz.")).toBe(
      '<p>Mail me at <a href="mailto:foo@bar.baz">mailto:foo@bar.baz</a>.</p>\n',
    );
    // 与 lezer 已知分歧：末尾连续多个 `.` 本引擎按 cmark 口径全部裁掉，编辑区只裁一个。
    expect(html("mailto:a@b.c..")).toBe('<p><a href="mailto:a@b.c">mailto:a@b.c</a>..</p>\n');
    // 资源段末尾的点同样按 GFM `autolink_delim` 不计入（编辑器记录层同一规则）。
    expect(html("xmpp:foo@bar.baz/txt.")).toBe(
      '<p><a href="xmpp:foo@bar.baz/txt">xmpp:foo@bar.baz/txt</a>.</p>\n',
    );
    expect(html("xmpp:foo@bar.baz/txt..")).toBe(
      '<p><a href="xmpp:foo@bar.baz/txt">xmpp:foo@bar.baz/txt</a>..</p>\n',
    );
    expect(html("xmpp:foo@bar.baz/")).toBe(
      '<p><a href="xmpp:foo@bar.baz">xmpp:foo@bar.baz</a>/</p>\n',
    );
  });

  it("转义后的波浪号紧邻合法 run 时不得吞掉删除线（`\\~~~a~~` / `\\~~a~`）", () => {
    expect(html("\\~~~a~~")).toBe("<p>~<del>a</del></p>\n");
    expect(html("\\~~a~")).toBe("<p>~<del>a</del></p>\n");
  });

  it("matchProtocolAutolink 只接受带合法域名的协议范围", () => {
    expect(matchProtocolAutolink("mailto:foo@bar.baz")?.raw).toBe("mailto:foo@bar.baz");
    expect(matchProtocolAutolink("mailto:user@host")).toBeNull();
    expect(matchProtocolAutolink("mailto:a@b.c-")).toBeNull();
    expect(matchProtocolAutolink("http://a.com")).toBeNull();
    expect(matchProtocolAutolink("xmpp:foo@bar.baz/txt/bin")?.raw).toBe("xmpp:foo@bar.baz/txt");
  });
});

describe("GFM §6.9 xmpp 资源段裁剪的边界（spec §4 锁定）", () => {
  it("资源段只剩尾点时，`/` 留在链接内（与 cmark autolink_delim 一致）", () => {
    // cmark-gfm 的 xmpp 扫描把 `/` 算进邮箱文本，autolink_delim 只裁尾部 `.`
    // ⇒ 链接停在 `/`。编辑器记录层同一结果（`contentRange.to === fullRange.to`）。
    expect(matchProtocolAutolink("xmpp:foo@bar.baz/.")?.raw).toBe("xmpp:foo@bar.baz/");
    expect(html("xmpp:foo@bar.baz/.")).toBe(
      '<p><a href="xmpp:foo@bar.baz/">xmpp:foo@bar.baz/</a>.</p>\n',
    );
    expect(html("xmpp:foo@bar.baz/..")).toBe(
      '<p><a href="xmpp:foo@bar.baz/">xmpp:foo@bar.baz/</a>..</p>\n',
    );
  });

  it("没有资源字符时 `xmpp:…/` 的 `/` 留在链接外（两引擎一致）", () => {
    expect(matchProtocolAutolink("xmpp:foo@bar.baz/")?.raw).toBe("xmpp:foo@bar.baz");
    expect(html("xmpp:foo@bar.baz/")).toBe(
      '<p><a href="xmpp:foo@bar.baz">xmpp:foo@bar.baz</a>/</p>\n',
    );
  });
});
