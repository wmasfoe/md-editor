/**
 * @file raw-html-safety.test.ts
 * @description 生产 HTML 的 raw HTML 安全策略回归（行内 + 块级同一入口）。
 *
 * 策略来源：
 * - GFM 0.29 §6.11「Disallowed Raw HTML」例 657（cmark-gfm `extensions/tagfilter.c`）：
 *   9 个 raw-text 危险标签把开头 `<` 换成 `&lt;`；
 * - 编辑区 D5 白名单（`@md-editor/shared/html-safety`，与 `sanitize-html` 清洗同源）：
 *   只放行登记过的标签与属性、协议按白名单判定、拒绝属性恒拒；
 * - 程序必须在**无 DOM** 的 Node / WebKit-JSCore（Quick Look）里同步执行。
 */
import { describe, expect, it } from "vitest";
import { renderStaticHtml } from "../src/index.ts";

function render(markdown: string): string {
  return renderStaticHtml(markdown, { includeMarkers: false }).html;
}

describe("GFM 例 657：Disallowed Raw HTML / tagfilter", () => {
  it("9 个 raw-text 标签按 GFM 期望改写，其余标签保持 HTML", () => {
    const markdown =
      "<strong> <title> <style> <em>\n\n<blockquote>\n  <xmp> is disallowed.  <XMP> is also disallowed.\n</blockquote>\n";
    const html = render(markdown);
    // tagfilter 语义：黑名单标签只把开头 `<` 换成 `&lt;`，`>` 仍是字面。
    expect(html).toContain("&lt;title>");
    expect(html).toContain("&lt;style>");
    expect(html).toContain("&lt;xmp>");
    expect(html).toContain("&lt;XMP>");
    // 其余（strong / em / blockquote）仍是真实 HTML。
    expect(html).toContain("<blockquote>");
    expect(html).toContain("<strong>");
    expect(html).toContain("<em>");
    // **序列化差异**（有意，不是特判样例）：GFM 的期望输出把 strong/em 的结束标签省略为
    // `<p><strong> &lt;title> &lt;style> <em></p>`；本仓库在容器末尾按栈逆序**补闭标签**封边
    // （`</em></strong>`），否则 HTML 的 active formatting elements 会跨块重建，把样式带到
    // 下一段 / 列表项 / 引用里。语义与可视结果相同，只是序列化更严格。
    expect(html).toBe(
      "<p><strong> &lt;title> &lt;style> <em></em></strong></p>\n<blockquote>\n  &lt;xmp> is disallowed.  &lt;XMP> is also disallowed.\n</blockquote>\n",
    );
    expect(html).not.toMatch(/<p><strong> &lt;title> &lt;style> <em>\s*<\/p>/u);
    // 块引用里的内容独立成块：每个 `</p>` / `</blockquote>` 都配平。
    expect(html.split("</p>").length).toBeGreaterThan(1);
  });

  it("黑名单逐项、大小写不敏感（含闭合标签与自闭合）", () => {
    const blocked = [
      "title",
      "textarea",
      "style",
      "xmp",
      "iframe",
      "noembed",
      "noframes",
      "script",
      "plaintext",
    ];
    for (const tag of blocked) {
      expect(render(`<${tag}>x`)).toContain(`&lt;${tag}>`);
      expect(render(`<${tag.toUpperCase()}>x`)).toContain(`&lt;${tag.toUpperCase()}>`);
      expect(render(`</${tag}>`)).toContain(`&lt;/${tag}>`);
      expect(render(`<${tag}/>`)).toContain(`&lt;${tag}/>`);
    }
  });

  it("块级 script / iframe 不再直通（执行面关闭）", () => {
    expect(render("<script>\nalert(1)\n</script>")).toBe("&lt;script>\nalert(1)\n&lt;/script>");
    expect(render('<iframe src="https://evil.com"></iframe>')).toBe(
      '&lt;iframe src="https://evil.com">&lt;/iframe>',
    );
  });
});

describe("正文安全内联标签（白名单内）", () => {
  it("A<br>B 的三种拼写都渲染为换行元素", () => {
    expect(render("A<br>B")).toBe("<p>A<br>B</p>\n");
    expect(render("A<br/>B")).toBe("<p>A<br />B</p>\n");
    expect(render("A<br />B")).toBe("<p>A<br />B</p>\n");
  });

  it("kbd / u / sup / sub / del / s / span / small / mark / code 均按 HTML 输出", () => {
    expect(render("press <kbd>Cmd</kbd>")).toBe("<p>press <kbd>Cmd</kbd></p>\n");
    expect(render("this is <u>under</u>")).toBe("<p>this is <u>under</u></p>\n");
    expect(render("x<sup>2</sup> y<sub>1</sub>")).toBe("<p>x<sup>2</sup> y<sub>1</sub></p>\n");
    expect(render("a<del>b</del>c<s>d</s>")).toBe("<p>a<del>b</del>c<s>d</s></p>\n");
    expect(render('<span title="x">s</span>')).toBe('<p><span title="x">s</span></p>\n');
    expect(render("<mark>m</mark>")).toBe("<p><mark>m</mark></p>\n");
    expect(render("<code>c</code>")).toBe("<p><code>c</code></p>\n");
  });

  it("尊重 Markdown 内联子结构：标签包住的行内语法照常渲染", () => {
    expect(render("<kbd>**Bold**</kbd>")).toBe("<p><kbd><strong>Bold</strong></kbd></p>\n");
    expect(render("<u>*it*</u>")).toBe("<p><u><em>it</em></u></p>\n");
    expect(render("<u>`code`</u>")).toBe("<p><u><code>code</code></u></p>\n");
    expect(render("<kbd>a &amp; b</kbd>")).toBe("<p><kbd>a &amp; b</kbd></p>\n");
  });

  it("行内上下文不放行块级结构标签：游离闭标签与块级开标签都降级成文本（不破坏导出结构）", () => {
    expect(render("A</div>B\n\nnext para")).toBe("<p>A&lt;/div&gt;B</p>\n<p>next para</p>\n");
    expect(render("A<pre>B")).toBe("<p>A&lt;pre&gt;B</p>\n");
    expect(render("A<div>B</div>C")).toBe("<p>A&lt;div&gt;B&lt;/div&gt;C</p>\n");
    expect(render("A<p>B</p>C")).toBe("<p>A&lt;p&gt;B&lt;/p&gt;C</p>\n");
    // 行内白名单标签正常配对；游离闭标签与未闭合开标签都降级为文本（不跨块泄漏）。
    expect(render("A<u>x</u>B")).toBe("<p>A<u>x</u>B</p>\n");
    expect(render("A</u>B")).toBe("<p>A&lt;/u&gt;B</p>\n");
    expect(render("A<u>B")).toBe("<p>A&lt;u&gt;B</p>\n");
  });

  it("块级白名单内合法的省略结束标签按 HTML 语义补齐容器", () => {
    // HTML 标准 §13.1.2.4：li 的下一个 li 开始即闭合前一个；ul 结束时闭合末尾 li。
    expect(render("<ul>\n<li>a\n<li>b\n</ul>")).toBe("<ul>\n<li>a\n</li><li>b\n</li></ul>");
    // p 遇到块级开始标签即闭合，因此 <div><p>x</div> 里的 </div> 是合法闭标签（不能转义）。
    expect(render("<div><p>x</div>")).toBe("<div><p>x</p></div>");
    // 显式写全的写法逐字不变（不额外插入结束标签）。
    expect(render("<ul>\n<li>a</li>\n<li>b</li>\n</ul>")).toBe(
      "<ul>\n<li>a</li>\n<li>b</li>\n</ul>",
    );
    // `<p>a<p>b` 是两段而不是嵌套。
    expect(render("<p>a<p>b")).toBe("<p>a</p><p>b</p>");
    // `ol` 同规则；`hr` 是空元素，不参与配对。
    expect(render("<ol>\n<li>a\n<li>b\n</ol>")).toBe("<ol>\n<li>a\n</li><li>b\n</li></ol>");
    expect(render("<div>\n<hr>\n</div>")).toBe("<div>\n<hr>\n</div>");
  });

  it("省略结束标签的补齐只作用于可省略元素，不把游离闭标签变成有效", () => {
    // 中间隔着不可省略的 span：`</div>` 仍按文本转义，不伪造结构。
    expect(render("<div><span>x</div>")).toBe("<div><span>x&lt;/div&gt;");
    // 完全游离的闭标签仍是文本。
    expect(render("A</div>B")).toBe("<p>A&lt;/div&gt;B</p>\n");
    // 跨层闭合不可省略元素（`</div>` 穿未闭合的 `span`）也不放行。
    expect(render("<div><span>x</div>")).toBe("<div><span>x&lt;/div&gt;");
    // 写全的嵌套结构逐字保留。
    expect(render("<div><span>x</span></div>")).toBe("<div><span>x</span></div>");
  });

  it("块级上下文里游离闭标签不输出（只放行本块已开过的标签）", () => {
    const html = render("<div>\n</span>\n</div>");
    expect(html).not.toContain("</span>");
    expect(html).toContain("&lt;/span&gt;");
    expect(html).toContain("</div>");
  });

  it("行内未闭合的 a/u/kbd 不跨块延伸（降级为字面文本，不吞掉下一段）", () => {
    // 未闭合的行内标签若原样输出，浏览器会把后续整篇文档吞进该元素。
    expect(render("A<u>B\n\nnext para")).toBe("<p>A&lt;u&gt;B</p>\n<p>next para</p>\n");
    expect(render("A<kbd>B\n\nnext para")).toBe("<p>A&lt;kbd&gt;B</p>\n<p>next para</p>\n");
    expect(render('A<a href="https://x.com">B\n\nnext para')).toBe(
      "<p>A&lt;a href=&quot;https://x.com&quot;&gt;B</p>\n<p>next para</p>\n",
    );
    // 错配嵌套：开标签与错配闭标签都降级，格式不外溢。
    expect(render("A<u>B</kbd>C\n\nnext para")).toBe(
      "<p>A&lt;u&gt;B&lt;/kbd&gt;C</p>\n<p>next para</p>\n",
    );
    // 正确闭合的行内标签仍按语义输出（对照组）。
    expect(render("A<u>B</u>C\n\nnext para")).toBe("<p>A<u>B</u>C</p>\n<p>next para</p>\n");
  });

  it("未闭合的行内格式标签在容器末尾按栈逆序补闭标签封边（不跨块）", () => {
    // 语义：strong/em/b/i 保留为 HTML 元素（不能用「可省略结束标签」当理由放任未闭合 ——
    // HTML 的 active formatting elements 会跨块重建，把样式带进下一段/列表项/引用）。
    expect(render("<strong> <title> <style> <em>")).toBe(
      "<p><strong> &lt;title> &lt;style> <em></em></strong></p>\n",
    );
    // 嵌套未闭合：内层先闭（栈逆序）。
    expect(render("<b><i>x")).toBe("<p><b><i>x</i></b></p>\n");
    expect(render("A<strong><em>B\n\nnext para")).toBe(
      "<p>A<strong><em>B</em></strong></p>\n<p>next para</p>\n",
    );
    // 已闭合的不受影响。
    expect(render("A<strong>B</strong>")).toBe("<p>A<strong>B</strong></p>\n");
    // 段尾封边不吸收下一段：下一段的 <p> 里不含任何 strong/em。
    const html = render("A<strong>B\n\nnext para");
    expect(html.match(/<strong>/gu)).toHaveLength(1);
    expect(html.match(/<\/strong>/gu)).toHaveLength(1);
  });

  it("非格式行内标签未闭合仍降级为字面文本（保守策略不变）", () => {
    for (const [markdown, expected] of [
      ["A<u>B", "<p>A&lt;u&gt;B</p>\n"],
      ["A<kbd>B", "<p>A&lt;kbd&gt;B</p>\n"],
      ['A<a href="https://x.com">B', "<p>A&lt;a href=&quot;https://x.com&quot;&gt;B</p>\n"],
      ["A<span>B", "<p>A&lt;span&gt;B</p>\n"],
      ["A<del>B", "<p>A&lt;del&gt;B</p>\n"],
    ] as const) {
      expect(render(markdown)).toBe(expected);
    }
  });

  it("嵌套 / 错配的格式标签组合：只封边可验证的部分，其余降级", () => {
    // 内层 u 未闭合：u 降级、strong 封边。
    expect(render("<strong><u>a</strong>")).toBe(
      "<p><strong>&lt;u&gt;a&lt;/strong&gt;</strong></p>\n",
    );
    // 外层 u 降级，内层 strong 封边。
    expect(render("<u><strong>a</u>")).toBe("<p>&lt;u&gt;<strong>a&lt;/u&gt;</strong></p>\n");
    // 错配的 </strong> 降级为文本，em/strong 仍按栈逆序封边。
    expect(render("<strong><em>a</strong>b")).toBe(
      "<p><strong><em>a&lt;/strong&gt;b</em></strong></p>\n",
    );
  });

  it("白名单标签也受协议约束（内联 a[href]）", () => {
    expect(render('<a href="https://ok.example/x">ok</a>')).toBe(
      '<p><a href="https://ok.example/x">ok</a></p>\n',
    );
    expect(render('<a href="mailto:a@b.c">mail</a>')).toContain('href="mailto:a@b.c"');
    expect(render('<a href="/relative">rel</a>')).toContain('href="/relative"');
  });
});

describe("危险标签与危险属性（不放宽既有策略）", () => {
  it("白名单外标签整标签按文本转义（不丢内容、不执行）", () => {
    expect(render("<object data=x>y</object>")).toBe(
      "<p>&lt;object data=x&gt;y&lt;/object&gt;</p>\n",
    );
    expect(render("<svg><circle r=1 /></svg>")).toContain("&lt;svg&gt;");
    expect(render("<form><input></form>")).toContain("&lt;form&gt;");
    expect(render("<button>x</button>")).toContain("&lt;button&gt;");
  });

  it("拒绝属性（class/id/style/srcdoc/data-*/on*）恒被剥离，标签保留", () => {
    expect(render('<span class="c" id="i" style="color:red" data-x="1" onclick="x">s</span>')).toBe(
      "<p><span>s</span></p>\n",
    );
    expect(render('<div title="T" class="mine">x</div>')).toBe('<div title="T">x</div>');
  });

  it("允许属性之外一律 fail-closed（未登记属性如 `width`/`height` 被剥离）", () => {
    expect(render('<img src="x.png" alt="a" title="t" width="10" height="10">')).toBe(
      '<img src="x.png" alt="a" title="t">',
    );
  });

  it("链接协议：javascript:/data:/file:/vbscript: 及协议相对一律移除 href", () => {
    for (const href of [
      "javascript:alert(1)",
      "data:text/html,<script>",
      "file:///etc/passwd",
      "vbscript:x",
      "//evil.example/x",
      "/\\evil.example/x",
    ]) {
      const html = render(`<a href="${href}">click</a>`);
      expect(html).toContain("<a>click</a>");
      expect(html).not.toContain("href=");
    }
  });

  it("实体/制表符/注释混淆的 javascript: 先解再判，仍然拒绝", () => {
    for (const value of [
      "&#106;avascript:alert(1)",
      "&#106avascript:alert(1)",
      "&#x6a;avascript&#x3a;alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      " javascript:alert(1)",
      "ja<!-- -->vascript:alert(1)",
    ]) {
      const html = render(`<a href="${value}">click</a>`);
      expect(html).not.toContain("href=");
    }
  });

  it("图片协议：data:image 非 svg 保留，svg 载荷整标签剔除，协议相对移除 src", () => {
    expect(render('<img src="data:image/png;base64,AAA" alt="a">')).toBe(
      '<img src="data:image/png;base64,AAA" alt="a">',
    );
    const svg = render('<img src="data:image/svg+xml;base64,AAA">');
    expect(svg).not.toContain("<img");
    expect(svg).toContain("&lt;img");
    const protocolRelative = render('<img src="//evil.example/a.png">');
    expect(protocolRelative).toBe("<img>");
    expect(render('<img src="asset://localhost/a.png">')).toContain(
      'src="asset://localhost/a.png"',
    );
  });

  it("属性值按浏览器口径解码后重新转义（不产生属性注入）", () => {
    expect(render('<span title="A &amp; &quot;B&quot;">s</span>')).toBe(
      '<p><span title="A &amp; &quot;B&quot;">s</span></p>\n',
    );
    // 引号走私进属性外的尝试被转义
    const smuggled = render(`<span title="x&quot; onclick=&quot;alert(1)">s</span>`);
    expect(smuggled).toBe('<p><span title="x&quot; onclick=&quot;alert(1)">s</span></p>\n');
    expect(smuggled).not.toContain('" onclick=');
  });

  it("禁用标签内的 `<` 不会在文本里复活成标签", () => {
    const html = render('<object data="<script>alert(1)</script>">x</object>');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("块级 raw HTML 与注释", () => {
  it("块级白名单标签保留并清洗属性", () => {
    expect(render('<div title="T" class="c" onclick="x">\nhi\n</div>')).toBe(
      '<div title="T">\nhi\n</div>',
    );
  });

  it("块内 script 被 tagfilter 降级为文本", () => {
    const html = render('<div title="T">\n<script>alert(1)</script>\n</div>');
    expect(html).toBe('<div title="T">\n&lt;script>alert(1)&lt;/script>\n</div>');
  });

  it("块内文本的实体与 `<` 保持安全：`&amp;` 原样、无法识别的 `<` 转义", () => {
    expect(render("<div>\nA &amp; B < 3\n</div>")).toBe("<div>\nA &amp; B &lt; 3\n</div>");
  });

  it("块级未闭合 `<!--` 不吞掉余下内容（按文本转义，后续标签照常处理）", () => {
    const html = render("<div>\ntext <!-- unterminated\nmore text\n</div>");
    expect(html).toBe("<div>\ntext &lt;!-- unterminated\nmore text\n</div>");
    expect(html).toContain("more text");
    expect(html).toContain("</div>");
  });

  it("注释不进入生产 HTML 的视觉正文（行内与块级）", () => {
    expect(render("before <!-- note --> after")).toBe("<p>before  after</p>\n");
    expect(render("<!-- 作者笔记 -->\n\ntext")).toBe("<p>text</p>\n");
    expect(render("<div>\n<!-- inner -->\nhi\n</div>")).toBe("<div>\n\nhi\n</div>");
    // 未闭合的 `<!--` 不是合法注释令牌（CommonMark 要求 `-->` 收口）→ 按字面文本转义可见。
    expect(render("a <!-- tail")).toBe("<p>a &lt;!-- tail</p>\n");
  });

  it("声明 / 处理指令按文本转义（可见但无害）", () => {
    expect(render("<!DOCTYPE html>\n\ntext")).toContain("&lt;!DOCTYPE html&gt;");
  });
});

describe("静态导出复用安全的表格结构（仅块级导出路径）", () => {
  it("CommonMark #149 / #160 / #190 的普通静态表格仍然渲染为 table", () => {
    // #149
    expect(
      render("<table>\n  <tr>\n    <td>\n           hi\n    </td>\n  </tr>\n</table>\n\nokay.\n"),
    ).toBe("<table>\n  <tr>\n    <td>\n           hi\n    </td>\n  </tr>\n</table><p>okay.</p>\n");
    // #160
    expect(render("<table><tr><td>\nfoo\n</td></tr></table>\n")).toBe(
      "<table><tr><td>\nfoo\n</td></tr></table>\n",
    );
    // #190：`<table>` / `<tr>` / `<td>` 是各自独立的 html_block（空行分隔），
    // 跨 token 的开标签栈必须延续，否则 `</tr>`/`</table>` 会被当成游离闭标签转义。
    expect(render("<table>\n\n<tr>\n\n<td>\nHi\n</td>\n\n</tr>\n\n</table>\n")).toBe(
      "<table><tr><td>\nHi\n</td></tr></table>\n",
    );
  });

  it("日常 thead/tbody 结构与省略结束标签", () => {
    expect(
      render(
        "<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>\n",
      ),
    ).toBe("<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>\n");
    // td/tr 的结束标签可省略：按 HTML 规则补齐为正确结构
    expect(render("<table><tr><td>a<td>b<tr><td>c<td>d</table>\n")).toBe(
      "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>\n",
    );
  });

  it("单元格内嵌套表格留在原单元格里（开始标签不关闭当前 td/th/tr）", () => {
    const html = render(
      "<table><tr><td><table><tr><td>inner</td></tr></table>outer</td><td>sibling</td></tr></table>\n",
    );
    // 外层 td 仍是外层表格的单元格，嵌套表在它内部；`outer` 与 `sibling` 留在原位。
    expect(html).toBe(
      "<table><tr><td><table><tr><td>inner</td></tr></table>outer</td><td>sibling</td></tr></table>\n",
    );
    // 省略结束标签的嵌套表同样保留层次（`</table>` 只闭合**内层**那张表）。
    expect(
      render("<table><tr><td><table><tr><td>inner<tr><td>inner2</table>outer<td>sibling</table>\n"),
    ).toBe(
      "<table><tr><td><table><tr><td>inner</td></tr><tr><td>inner2</td></tr></table>outer</td><td>sibling</td></tr></table>\n",
    );
  });

  it("可省略结束标签的 tfoot 随 </table> 闭合（不把 </table> 转义）", () => {
    expect(
      render(
        "<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>a</td></tr></tbody><tfoot><tr><td>f</table>\n",
      ),
    ).toBe(
      "<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>a</td></tr></tbody><tfoot><tr><td>f</td></tr></tfoot></table>\n",
    );
    // 省略 </tfoot> 也要在 </table> 前补齐，且不能把后面的段落吞进表格。
    const html = render("<table><tr><td>a</td></tr><tfoot><tr><td>f</table>\n\nafter\n");
    expect(html).toContain("</tr></tfoot></table>");
    expect(html).toContain("</table><p>after</p>");
    // 显式写全的 tfoot 逐字不变。
    expect(render("<table><tfoot><tr><td>f</td></tr></tfoot><tr><td>a</td></tr></table>\n")).toBe(
      "<table><tfoot><tr><td>f</td></tr></tfoot><tr><td>a</td></tr></table>\n",
    );
  });

  it("表格后续段落不被吞进表格", () => {
    const html = render("<table><tr><td>x</td></tr></table>\n\nafter\n");
    expect(html).toContain("</table><p>after</p>");
  });

  it("colspan/rowspan 只允许可验证的正整数，其余属性照旧被剥离", () => {
    expect(render('<table><tr><td colspan="2" rowspan="3">x</td></tr></table>\n')).toBe(
      '<table><tr><td colspan="2" rowspan="3">x</td></tr></table>\n',
    );
    for (const bad of [
      'colspan="0"',
      'colspan="-1"',
      'colspan="1.5"',
      'colspan="abc"',
      'colspan="12345"',
    ]) {
      const html = render(`<table><tr><td ${bad}>x</td></tr></table>\n`);
      expect(html).toBe("<table><tr><td>x</td></tr></table>\n");
    }
    // 表格以外的标签不接受跨度属性
    expect(render('<div colspan="2">x</div>')).toBe("<div>x</div>");
  });

  it("表格结构不绕过既有安全检查（表单/事件属性/脚本仍被挡）", () => {
    expect(render("<table><tr><td><input></td></tr></table>\n")).toBe(
      "<table><tr><td>&lt;input&gt;</td></tr></table>\n",
    );
    expect(render('<table><tr><td onclick="x">w</td></tr></table>\n')).toBe(
      "<table><tr><td>w</td></tr></table>\n",
    );
    expect(render('<table class="c"><tr><td>x</td></tr></table>\n')).toBe(
      "<table><tr><td>x</td></tr></table>\n",
    );
    // script 仍被 tagfilter 降级为文本
    const scripted = render("<table><tr><td><script>alert(1)</script></td></tr></table>\n");
    expect(scripted).not.toContain("<script>");
    expect(scripted).toContain("&lt;script>");
    // iframe 属 GFM tagfilter 黑名单：只把开头 `<` 换成 `&lt;`（与 GFM #657 逐字一致）
    expect(render("<table><tr><td><iframe></td></tr></table>\n")).toContain("&lt;iframe>");
    // object/embed 不在白名单：整标签按文本转义
    for (const tag of ["object", "embed"]) {
      expect(render(`<table><tr><td><${tag}></td></tr></table>\n`)).toContain(`&lt;${tag}&gt;`);
    }
  });

  it("行内上下文仍不放行表格标签（只影响块级导出）", () => {
    expect(render("A<table>B")).toBe("<p>A&lt;table&gt;B</p>\n");
    expect(render("A<td>B")).toBe("<p>A&lt;td&gt;B</p>\n");
  });

  it("游离的表格闭标签仍按文本转义（不伪造结构）", () => {
    expect(render("A</table>B")).toBe("<p>A&lt;/table&gt;B</p>\n");
    expect(render("<td>x</td>")).toBe("<td>x</td>");
    // `td` 的结束标签可省略：`</tr>` 出现时先补齐 `</td>`（HTML 的隐式闭合），不伪造结构。
    expect(render("<tr><td>x</tr>")).toBe("<tr><td>x</td></tr>");
  });
});

describe("表格单元格既有约定保持不变（表格 worker 消费同一规则）", () => {
  it("无属性 br 三种拼写仍是换行", () => {
    const html = render("| a |\n| --- |\n| A<br>B<br/>C<br />D |");
    expect(html).toContain("<td>A<br />B<br />C<br />D</td>");
  });

  it("带属性 br / 其它标签在单元格里仍是转义文本", () => {
    const withAttr = render('| a |\n| --- |\n| A<br class="x">B |');
    expect(withAttr).toContain("<td>A&lt;br class=&quot;x&quot;&gt;B</td>");
    expect(withAttr).not.toContain("<br />");
    const kbd = render("| a |\n| --- |\n| <kbd>K</kbd> |");
    expect(kbd).toContain("<td>&lt;kbd&gt;K&lt;/kbd&gt;</td>");
  });

  it("代码跨度 / 反斜杠转义 / 实体在单元格里不变成换行", () => {
    expect(render("| a |\n| --- |\n| `x<br>y` |")).toContain(
      ["<td><code>x", "&lt;br&gt;y</code></td>"].join(""),
    );
    expect(render("| a |\n| --- |\n| a\\<br>b |")).toContain("<td>a&lt;br&gt;b</td>");
    const entity = render("| a |\n| --- |\n| &lt;br&gt; |");
    expect(entity).toContain("<td>&lt;br&gt;</td>");
    expect(entity).not.toContain("<br />");
  });
});

describe("无 DOM 跨环境", () => {
  it("Node 环境（无 document/window）直接渲染", () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
    expect(render("A<br>B <kbd>K</kbd> <script>x</script>")).toBe(
      "<p>A<br>B <kbd>K</kbd> &lt;script>x&lt;/script></p>\n",
    );
  });
});
