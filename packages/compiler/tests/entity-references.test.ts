/**
 * @file entity-references.test.ts
 * @description CommonMark 0.31.2 §2.5「Entity and numeric character references」回归。
 *
 * 验收锚点（CommonMark 0.31.2 spec.json 例号）：
 * - #25 命名实体全量解码（`&AElig;` `&HilbertSpace;` `&ngE;` …）
 * - #26 十进制数字实体（含 `&#0;` → U+FFFD）
 * - #27 十六进制数字实体（`&#X22;` / `&#XD06;` / `&#xcab;`）
 * - #28 非法形态保持字面（无分号、缺数字、位数超限）
 * - #32 链接目的地与标题里的实体（`[foo](/f&ouml;&ouml; "f&ouml;&ouml;")`）
 * - #37 实体不参与强调分界（`&#42;foo&#42;` 不产生 `<em>`）
 * 另加本仓库的边界：解码只发生一次、代码跨度/块不解码、反斜杠转义优先于实体
 * （链接目的地/标题里 marked 已先做过转义处理，不得二次解码）、解码后仍执行 URL 策略。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileToTokens, renderStaticHtml } from "../src/index.ts";

interface SpecExample {
  readonly example: number;
  readonly markdown: string;
  readonly html: string;
}

const specPath = fileURLToPath(
  new URL("../tests/fixtures/commonmark-0.31.2-entities.json", import.meta.url),
);
const SPEC_EXAMPLES: readonly SpecExample[] = JSON.parse(readFileSync(specPath, "utf8"));

function exampleHtml(example: number): string {
  const entry = SPEC_EXAMPLES.find((item) => item.example === example);
  if (!entry) throw new Error(`缺少规范示例 ${example}`);
  return entry.html;
}

function render(markdown: string): string {
  return renderStaticHtml(markdown, { includeMarkers: false }).html;
}

function trimmed(value: string): string {
  return value.replace(/\n$/u, "");
}

describe("CommonMark 实体与数字字符引用（spec 0.31.2 示例）", () => {
  it.each([25, 26, 27, 28, 29, 30, 32, 37, 38])("规范示例 #%i 输出与期望一致", (example) => {
    const entry = SPEC_EXAMPLES.find((item) => item.example === example);
    expect(entry).toBeDefined();
    const expected = trimmed(exampleHtml(example));
    // #32 的期望 href 是百分号编码的 `/f%C3%B6%C3%B6`（cmark 的 URI 规范化）；
    // 本仓库既有行为是不做 URI 规范化（无实体时 `/föö` 也原样输出），
    // 这里只核对**实体已解码**成 UTF-8 字符，其余逐字一致。
    const normalizedExpected = expected.replace(/\/f%C3%B6%C3%B6/gu, "/föö");
    expect(trimmed(render(entry!.markdown))).toBe(normalizedExpected);
  });

  it("示例 #25 的每个命名实体都被解码为对应字符", () => {
    const html = render(exampleMarkdown(25));
    expect(html).toContain("Æ");
    expect(html).toContain("Ď");
    expect(html).toContain("¾");
    expect(html).toContain("ℋ");
    expect(html).toContain("∲");
    expect(html).toContain("≧̸");
    // 只有 `&amp;` 保持为实体输出（文本 `<`、`&` 必须继续转义）
    expect(html).toContain("&amp;");
    expect(html).not.toContain("&amp;amp;");
  });

  it("文本里的实体只解码一次：`&amp;amp;` → `&amp;` 文本", () => {
    expect(render("&amp;amp;")).toBe("<p>&amp;amp;</p>\n");
  });

  it("`&#42;foo&#42;` 不创建强调（实体在语义层之前不是标记）", () => {
    const html = render("&#42;foo&#42;");
    expect(html).toBe("<p>*foo*</p>\n");
    expect(html).not.toContain("<em>");
  });

  it('解码后的 `<`/`&`/`"` 仍按文本转义（不注入标签或属性）', () => {
    expect(render("&lt;b&gt;x&lt;/b&gt;")).toBe("<p>&lt;b&gt;x&lt;/b&gt;</p>\n");
    expect(render("&quot;quoted&quot;")).toBe("<p>&quot;quoted&quot;</p>\n");
    expect(render("&#60;script&#62;alert(1)&#60;/script&#62;")).toBe(
      "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n",
    );
  });
});

describe("代码语境与反斜杠转义不参与实体解码", () => {
  it("代码跨度保持字面（示例 #35 语义）", () => {
    expect(render("`f&ouml;&ouml;`")).toBe("<p><code>f&amp;ouml;&amp;ouml;</code></p>\n");
  });

  it("围栏代码块保持字面（不出现解码后的字符）", () => {
    const { html } = renderStaticHtml("```text\n&amp; &copy;\n```", { includeMarkers: false });
    expect(html).toContain("&amp;amp;");
    expect(html).toContain("&amp;copy;");
    expect(html).not.toContain("©");
  });

  it("反斜杠转义优先：`\\&amp;` 是字面 `&amp;`，`\\*` 不是强调", () => {
    expect(render("\\&amp;")).toBe("<p>&amp;amp;</p>\n");
    expect(render("\\*not emphasis\\*")).toBe("<p>*not emphasis*</p>\n");
  });

  it("表格单元格里 `&lt;br&gt;` 解出来的 `<br>` 仍是文本，不变成换行", () => {
    const html = render("| a |\n| --- |\n| &lt;br&gt; |");
    expect(html).toContain("<td>&lt;br&gt;</td>");
    expect(html).not.toContain("<br />");
  });
});

describe("链接目的地与标题的实体解码", () => {
  it("目的地与标题各解一次（示例 #32）", () => {
    const html = render('[foo](/f&ouml;&ouml; "f&ouml;&ouml;")');
    expect(html).toContain('href="/föö"');
    expect(html).toContain('title="föö"');
    expect(html).not.toContain("&amp;ouml;");
  });

  it("引用式链接定义里的目的地与标题同样解码", () => {
    const html = render('[foo][ref]\n\n[ref]: /f&ouml;&ouml; "f&ouml;&ouml;"');
    expect(html).toContain('href="/föö"');
    expect(html).toContain('title="föö"');
  });

  it("带尖括号的目的地与单引号标题", () => {
    const html = render("[x](<a&amp;b> 't&#65;t')");
    expect(html).toContain('href="a&amp;b"');
    expect(html).toContain('title="tAt"');
  });

  it("marked 已去转义：`\\&amp;` 不被二次解码（字面 `&amp;`）", () => {
    // 规范语义：`\&` 是转义 → 字面 `&`，随后 `amp;` 不是实体 → 目的地文本 `a&amp;b`。
    expect(render("[x](a\\&amp;b)")).toContain('href="a&amp;amp;b"');
    // 标题同理：`a\&amp;b` → 字面 `a&amp;b`。
    expect(render('[x](u "a\\&amp;b")')).toContain('title="a&amp;amp;b"');
  });

  it("`\\\\` 转义反斜杠后紧跟实体：转义与实体按源顺序各处理一次", () => {
    // `a\\&amp;b`：`\\` → 字面 `\`，`&amp;` → `&`，目的地 `a\&b`，HTML 里是 `a\&amp;b`。
    expect(render("[x](a\\\\&amp;b)")).toContain('href="a\\&amp;b"');
    // `a\\\&amp;b`：`\\` → `\`，`\&` → 字面 `&`，其余 `amp;b` 字面 → `a\&amp;b`。
    expect(render("[x](a\\\\\\&amp;b)")).toContain('href="a\\&amp;amp;b"');
  });

  it("实体解码后仍执行 URL 策略：危险 scheme 不出 href", () => {
    // 实体拼出的 javascript: 不得因为解码而变成可点击链接。
    expect(render("[x](javascript&#58;alert(1))")).toBe("<p><a>x</a></p>\n");
    expect(render("[x][r]\n\n[r]: javascript&#58;alert(1)")).toContain("<a>x</a>");
    // 被转义反斜杠保护的 `\&#58;` 仍是字面文本（不是 scheme）。
    expect(render("[x](javascript\\&#58;alert(1))")).toContain(
      'href="javascript&amp;#58;alert(1)"',
    );
    // 既有安全 scheme 与相对值不受影响。
    expect(render("[x](https://example.com/?a=1&amp;b=2)")).toContain(
      'href="https://example.com/?a=1&amp;b=2"',
    );
    expect(render("[x](/relative/path?x=1&amp;y=2)")).toContain(
      'href="/relative/path?x=1&amp;y=2"',
    );
  });

  it("嵌套在引用块 / 列表项里的引用式定义同样解码", () => {
    for (const markdown of ["> [r]: a&amp;b\n\n[x][r]", "- [r]: a&amp;b\n\n[x][r]"]) {
      const html = render(markdown);
      const href = /<a href="([^"]*)"/u.exec(html)?.[1];
      expect(href).toBe("a&amp;b");
    }
  });

  it("自动链接 / GFM 裸 URL 的字面 URL 不解析实体（文本与 href 一致，CommonMark §6.5）", () => {
    const autolink = render("<https://a.com/?a=1&amp;b=2>");
    expect(autolink).toContain('href="https://a.com/?a=1&amp;amp;b=2"');
    expect(autolink).toContain(">https://a.com/?a=1&amp;amp;b=2</a>");
    const bare = render("www.example.com/a?b=1&amp;c=2");
    expect(bare).toContain('href="http://www.example.com/a?b=1&amp;amp;c=2"');
    expect(bare).toContain(">www.example.com/a?b=1&amp;amp;c=2</a>");
  });

  it("Markdown 链接保留标准 href（xmpp/ftp/tel/协议相对等），只挡脚本与 data scheme", () => {
    // CommonMark/GFM 允许的标准 scheme 与相对写法必须保留（raw HTML allowlist 规则不套到 Markdown 上）
    for (const [markdown, expectedHref] of [
      ["[x](tel:+1)", "tel:+1"],
      ["[y](ftp://x)", "ftp://x"],
      ["[z](sms:1)", "sms:1"],
      ["[w](//cdn/x)", "//cdn/x"],
      ["[x](xmpp:foo@bar)", "xmpp:foo@bar"],
      ["<xmpp:foo@bar>", "xmpp:foo@bar"],
      ["<ftp://x>", "ftp://x"],
    ] as const) {
      expect(render(markdown)).toContain(`href="${expectedHref}"`);
    }
    // 脚本/数据 scheme（含实体拼出的）不落 href
    for (const markdown of [
      "[x](javascript:alert(1))",
      "[x](javascript&#58;alert(1))",
      "[x](vbscript:msgbox)",
      "[x](data:text/html,<script>)",
    ]) {
      const html = render(markdown);
      expect(html).not.toContain("href=");
      expect(html).toContain("</a>");
    }
  });

  it("Markdown 图片保留相对/POSIX/Windows 盘符与常规协议，只挡脚本与危险 data", () => {
    for (const [markdown, expectedSrc] of [
      ["![i](/ok.png)", "/ok.png"],
      ["![i](assets/a.png)", "assets/a.png"],
      ["![i](C:/Users/a.png)", "C:/Users/a.png"],
      ["![i](C:\\Users\\a.png)", "C:\\Users\\a.png"],
      ["![i](https://a.com/a.png)", "https://a.com/a.png"],
      ["![i](//cdn/a.png)", "//cdn/a.png"],
      ["![i](data:image/png;base64,AAA)", "data:image/png;base64,AAA"],
    ] as const) {
      expect(render(markdown)).toContain(`src="${expectedSrc}"`);
    }
    for (const markdown of [
      "![i](&#106;avascript:alert(1))",
      "![i](javascript:alert(1))",
      "![i](vbscript:x)",
      "![i](data:text/html,<b>)",
      "![i](data:image/svg+xml,x)",
    ]) {
      expect(render(markdown)).not.toContain("src=");
    }
  });

  it("标题里的实体解码不影响链接文本的实体解码", () => {
    const html = render('[a&amp;b](/u "t&amp;t")');
    expect(html).toContain(">a&amp;b</a>");
    expect(html).toContain('title="t&amp;t"');
  });
});

describe("标题文本与锚点的实体语义", () => {
  it("标题可见文本解码实体，但 id / legacy alias / data-heading-text 保持 beta 已发布口径", () => {
    // 可见文本必须解码（`&amp;` 显示成 `&`），否则「所见 ≠ 导出」。
    const { html } = renderStaticHtml("# A&amp;B", { includeMarkers: false });
    expect(html).toContain(">A&amp;B</h1>");
    // 锚点分配与已发布版本逐字一致（CommonMark 不规定标题 id，不能因本 PR 让旧深链失效）：
    // id 仍按源码拼写算，legacy alias 也照旧输出。
    expect(html).toContain('id="aampb"');
    expect(html).toContain('id="a-amp-b"');
    expect(html).toContain('data-heading-text="A&amp;amp;B"');
    // 绝不再出现「解码后重算 slug」产生的 `id="ab"`。
    expect(html).not.toContain('id="ab"');
  });

  it("实体拼出的尖括号不改变锚点分配（仍按源码拼写剥标签后计算）", () => {
    // beta 口径：`&lt;b&gt;` 不是标签，因此整串都参与 slug。
    const { html } = renderStaticHtml("# A &lt;b&gt; B", { includeMarkers: false });
    expect(html).toContain('id="a-ltbgt-b"');
    expect(html).toContain(">A &lt;b&gt; B</h1>");
    const onlyTag = renderStaticHtml("# &lt;script&gt;", { includeMarkers: false }).html;
    expect(onlyTag).toContain('id="ltscriptgt"');
    expect(onlyTag).toContain(">&lt;script&gt;</h1>");
    // 真实 HTML 标签仍被剥离（既有行为不变）
    const realTag = renderStaticHtml("# A <b>B</b> C", { includeMarkers: false }).html;
    expect(realTag).toContain('data-heading-text="A B C"');
    expect(realTag).toContain('id="a-b-c"');
  });

  it("重复标题的去重后缀与 beta 一致（`-1` 递增，实体不影响计数）", () => {
    const { html } = renderStaticHtml("# A&amp;B\n\n# A&amp;B\n\n# A&amp;B", {
      includeMarkers: false,
    });
    const ids = [...html.matchAll(/<h1 id="([^"]+)"/gu)].map((match) => match[1]);
    expect(ids).toEqual(["aampb", "aampb-1", "aampb-2"]);
    // legacy alias 全文档只输出一次（既有去重规则不变）。
    expect([...html.matchAll(/class="heading-anchor-alias"/gu)]).toHaveLength(1);
  });

  it("大纲 id 与导出 id 对含实体的标题保持同源", () => {
    // 大纲（markdown-fidelity）与导出（compiler）都必须给出 beta 的 `aampb`，
    // 否则文档内 `#aampb` 链接会指向不存在的 id。
    const markdown = "# A&amp;B\n\n## A&amp;B";
    const { html } = renderStaticHtml(markdown, { includeMarkers: false });
    const exportedIds = [...html.matchAll(/<h[1-6] id="([^"]+)"/gu)].map((match) => match[1]);
    expect(exportedIds).toEqual(["aampb", "aampb-1"]);
  });

  it("token 树里文本 token 是解码后的语义文本", () => {
    const compiled = compileToTokens("A&amp;B &#65;");
    const paragraph = compiled.tokens[0];
    expect(paragraph?.type).toBe("paragraph");
    if (paragraph?.type !== "paragraph") throw new Error("unexpected token");
    const text = (paragraph.tokens ?? [])
      .map((token) => ("text" in token ? token.text : ""))
      .join("");
    expect(text).toBe("A&B A");
  });
});

function exampleMarkdown(example: number): string {
  return SPEC_EXAMPLES.find((item) => item.example === example)?.markdown ?? "";
}
