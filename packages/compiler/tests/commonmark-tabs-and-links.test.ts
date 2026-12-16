import { describe, expect, it } from "vitest";
import {
  compileToTokens,
  exportDocumentHtml,
  renderStaticHtml,
  type BlockquoteToken,
  type CalloutToken,
  type CodeBlockToken,
  type HeadingToken,
  type HtmlBlockToken,
  type ImageToken,
  type ListToken,
  type ParagraphToken,
  type TableToken,
} from "../src/index.ts";

/**
 * 提取 `<pre><code>...</code></pre>` 的纯代码文本：剥离 highlight.js `<span>` 包装，
 * 但严格保留所有前导缩进、Tab、空格与内部换行，仅容忍 `</code>` 前一个尾随换行。
 */
function stripHljsPreserveWhitespace(html: string): string {
  return html.replace(/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/g, (_m, inner: string) => {
    const plain = inner.replace(/<\/?span\b[^>]*>/g, "").replace(/\n$/, "");
    return `<pre><code>${plain}</code></pre>`;
  });
}

/**
 * 仅规范化标签间排版差异，绝不吞掉 `<p>` 内、`<h1>` 内或 `<br />` 后的正文前导空白。
 */
function normalizeStructuralHtml(html: string): string {
  const preBlocks: string[] = [];
  let normalized = stripHljsPreserveWhitespace(html).replace(
    /<pre><code>([\s\S]*?)<\/code><\/pre>/g,
    (full) => {
      const placeholder = `__PRE_BLOCK_${preBlocks.length}__`;
      preBlocks.push(full);
      return placeholder;
    },
  );

  normalized = normalized
    .replace(/<a id="[^"]*" class="heading-anchor-alias" aria-hidden="true"><\/a>/g, "")
    .replace(/<(h[1-6])\b[^>]*>/g, "<$1>")
    .replace(/\sclass="[^"]*"/g, "")
    .replace(/<br\s*\/?>\n?/g, "<br>")
    .replace(/<hr\s*\/?>/g, "<hr>")
    .replace(/\s+(<\/?(?:ul|ol|li|blockquote|pre|p|h[1-6]|hr)\b)/g, "$1")
    .replace(/(<\/?(?:ul|ol|li|blockquote|h[1-6]|hr)[^>]*>)\s+/g, "$1")
    .replace(/>\s+(__PRE_BLOCK_\d+__)/g, ">$1")
    .replace(/(__PRE_BLOCK_\d+__)\s+</g, "$1<")
    .trim();

  for (let i = 0; i < preBlocks.length; i += 1) {
    normalized = normalized.replace(`__PRE_BLOCK_${i}__`, () => preBlocks[i]!);
  }
  return normalized;
}

function quotePrefixedBlock(extOpen: string, prefix: string, tail: string): string {
  return `${extOpen
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n")}${tail}`;
}

/**
 * 构造同线恢复列表结构：闭合定界符同行开启 `- item`，随后 `- item2` 与待测块逐行带同一引文前缀
 * （空行只留 `>`）。`>\t` 续行带 2 个引文虚拟空格，`> \t` 续行带真实 Tab。
 */
function inlineResumeListBlock(
  extOpen: string,
  prefix: string,
  bodyLines: readonly string[],
): string {
  const markerOnly = prefix.trimEnd();
  const openLines = extOpen.split("\n");
  const closeLine = openLines.pop()!;
  const prefixLine = (line: string) => (line === "" ? markerOnly : `${prefix}${line}`);
  return (
    [
      ...openLines.map(prefixLine),
      `${prefix}${closeLine}- item`,
      prefixLine("- item2"),
      ...bodyLines.map(prefixLine),
    ].join("\n") + "\n"
  );
}

/** 提取块级引文直接子块中的同 chunk 后续块（跳过前导的扩展块与列表），仅保留类型与公开 `raw`。 */
function blockquoteTrailingRawBlocks(markdown: string): Array<{ type: string; raw: string }> {
  const bq = compileToTokens(markdown).tokens[0] as BlockquoteToken;
  return (bq.tokens ?? []).slice(2).map((token) => ({ type: token.type, raw: token.raw }));
}

describe("CommonMark 0.31.2 §2.2 Tabs (#1–#11) 与引文/代码缩进边界", () => {
  const TAB_SPEC_CASES: ReadonlyArray<{
    readonly example: number;
    readonly markdown: string;
    readonly expectedHtml: string;
  }> = [
    {
      example: 1,
      markdown: "\tfoo\tbaz\t\tbim\n",
      expectedHtml: "<pre><code>foo\tbaz\t\tbim\n</code></pre>\n",
    },
    {
      example: 2,
      markdown: "  \tfoo\tbaz\t\tbim\n",
      expectedHtml: "<pre><code>foo\tbaz\t\tbim\n</code></pre>\n",
    },
    {
      example: 3,
      markdown: "    a\ta\n    ὐ\ta\n",
      expectedHtml: "<pre><code>a\ta\nὐ\ta\n</code></pre>\n",
    },
    {
      example: 4,
      markdown: "  - foo\n\n\tbar\n",
      expectedHtml: "<ul>\n<li>\n<p>foo</p>\n<p>bar</p>\n</li>\n</ul>\n",
    },
    {
      example: 5,
      markdown: "- foo\n\n\t\tbar\n",
      expectedHtml: "<ul>\n<li>\n<p>foo</p>\n<pre><code>  bar\n</code></pre>\n</li>\n</ul>\n",
    },
    {
      example: 6,
      markdown: ">\t\tfoo\n",
      expectedHtml: "<blockquote>\n<pre><code>  foo\n</code></pre>\n</blockquote>\n",
    },
    {
      example: 7,
      markdown: "-\t\tfoo\n",
      expectedHtml: "<ul>\n<li>\n<pre><code>  foo\n</code></pre>\n</li>\n</ul>\n",
    },
    {
      example: 8,
      markdown: "    foo\n\tbar\n",
      expectedHtml: "<pre><code>foo\nbar\n</code></pre>\n",
    },
    {
      example: 9,
      markdown: " - foo\n   - bar\n\t - baz\n",
      expectedHtml:
        "<ul>\n<li>foo\n<ul>\n<li>bar\n<ul>\n<li>baz</li>\n</ul>\n</li>\n</ul>\n</li>\n</ul>\n",
    },
    {
      example: 10,
      markdown: "#\tFoo\n",
      expectedHtml: "<h1>Foo</h1>\n",
    },
    {
      example: 11,
      markdown: "*\t*\t*\t\n",
      expectedHtml: "<hr />\n",
    },
  ];

  for (const { example, markdown, expectedHtml } of TAB_SPEC_CASES) {
    it(`示例 #${example} 语义 HTML 与代码缩进/Tab 字符匹配规范`, () => {
      const { html } = renderStaticHtml(markdown, { includeMarkers: false });
      expect(normalizeStructuralHtml(html)).toBe(normalizeStructuralHtml(expectedHtml));
    });
  }

  it("引文内 > 后可选 1 列与 Tab 制表位边界计算精确，虚拟空格绝不泄漏到段落正文", () => {
    // `> \tfoo` 与 `>\tfoo` 的段落内容都不得携带前导空格或 Tab
    expect(renderStaticHtml("> \tfoo\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo</p>\n</blockquote>\n",
    );
    expect(renderStaticHtml(">\tfoo\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo</p>\n</blockquote>\n",
    );
    const bqToken = compileToTokens(">\tfoo\n").tokens[0] as BlockquoteToken;
    expect(bqToken.raw).toBe(">\tfoo\n");
    expect(bqToken.text).toBe("foo");
    const innerPara = bqToken.tokens?.[0] as ParagraphToken;
    expect(innerPara.raw).toBe("foo");
    expect(innerPara.text).toBe("foo");
    expect(innerPara.tokens).toEqual([expect.objectContaining({ type: "text", text: "foo" })]);

    // `> ` / `>  ` 后接 Tab 遇到标题 / 列表 / 嵌套引文 / 分隔线 / 围栏代码时正确识别块结构
    expect(
      normalizeStructuralHtml(renderStaticHtml("> \t# Foo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><h1>Foo</h1></blockquote>");
    expect(
      normalizeStructuralHtml(renderStaticHtml(">  \t# Foo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><h1>Foo</h1></blockquote>");
    expect(
      normalizeStructuralHtml(renderStaticHtml("> \t- foo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><ul><li>foo</li></ul></blockquote>");
    expect(
      normalizeStructuralHtml(renderStaticHtml("> \t> bar\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><blockquote><p>bar</p></blockquote></blockquote>");
    expect(
      normalizeStructuralHtml(renderStaticHtml("> \t---\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><hr></blockquote>");
    expect(
      normalizeStructuralHtml(
        renderStaticHtml("> \t```\n> \ta\n> \t```\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><pre><code>a</code></pre></blockquote>");

    // `>\t  foo`：`>`(1) + `\t`(3-1=2) + `  `(2) = 4 列缩进 → 代码块 `foo`
    expect(
      normalizeStructuralHtml(renderStaticHtml(">\t  foo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><pre><code>foo</code></pre></blockquote>");

    // `>\t \tfoo`：`>`(1) + `\t`(2) + ` `(1) + `\t` 在第 5 列展开 3 列 → 共 6 列 → 保留 2 空格 `  foo`
    expect(
      normalizeStructuralHtml(renderStaticHtml(">\t \tfoo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><pre><code>  foo</code></pre></blockquote>");

    // `>\t  \tfoo`：前 4 列被 `  ` + `  ` 消耗，第 3 个 `\t` 完整保留为内容 Tab
    expect(
      normalizeStructuralHtml(renderStaticHtml(">\t  \tfoo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><pre><code>\tfoo</code></pre></blockquote>");
  });

  it("嵌套引文、围栏代码内容 Tab、懒续行与硬换行不受破坏", () => {
    expect(
      normalizeStructuralHtml(renderStaticHtml(">>\t\tfoo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><blockquote><pre><code> foo</code></pre></blockquote></blockquote>");

    expect(
      normalizeStructuralHtml(renderStaticHtml(">\t>\t\tfoo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><blockquote><pre><code>  foo</code></pre></blockquote></blockquote>");

    // 围栏代码块在 `>\t` 中，围栏内多余 Tab 必须原样保留
    expect(
      normalizeStructuralHtml(
        renderStaticHtml("> ```\n>\ta\n> ```\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><pre><code>  a</code></pre></blockquote>");

    // 0 缩进开围栏后紧跟 `> \ta`：正文的 `\t` 原样保留（不展开成空格）
    expect(
      normalizeStructuralHtml(
        renderStaticHtml("> ```\n> \ta\n> ```\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><pre><code>\ta</code></pre></blockquote>");

    expect(
      normalizeStructuralHtml(
        renderStaticHtml(">\t```\n>\t\t\ta\n>\t```\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><pre><code>\t\ta</code></pre></blockquote>");

    // 懒续行与硬换行（#362 / #364）：硬换行前后绝不泄漏前导空格
    expect(renderStaticHtml(">\tfoo\nbar\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo\nbar</p>\n</blockquote>\n",
    );
    expect(renderStaticHtml(">\tfoo\\\n>\tbar\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo<br />bar</p>\n</blockquote>\n",
    );
    expect(renderStaticHtml(">\tfoo  \n>\tbar\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo<br />bar</p>\n</blockquote>\n",
    );
  });

  it("缩进代码块内空行与段落续行缩进 Tab 保持规范行为", () => {
    expect(
      normalizeStructuralHtml(
        renderStaticHtml("    foo\n  \n    bar\n", { includeMarkers: false }).html,
      ),
    ).toBe("<pre><code>foo\n\nbar</code></pre>");
    expect(
      normalizeStructuralHtml(
        renderStaticHtml("    foo\n\t\t\n    bar\n", { includeMarkers: false }).html,
      ),
    ).toBe("<pre><code>foo\n\t\nbar</code></pre>");
    // 段落续行的缩进 Tab 不会把续行误拆成缩进代码块
    const para = renderStaticHtml("foo\n  \tbar\n", { includeMarkers: false }).html;
    expect(para).not.toContain("<pre>");
    expect(para).toContain("<p>foo\n");
  });

  it("引文内未闭合围栏保留最后真实正文，闭合围栏严格检验缩进 0–3 列/同符号/长度与后缀空白", () => {
    const preCases: ReadonlyArray<[string, string]> = [
      [">\t```\n>\ta\n", "<blockquote><pre><code>a</code></pre></blockquote>"],
      [">\t```\n>\ta\n>\tb\n", "<blockquote><pre><code>a\nb</code></pre></blockquote>"],
      [">\t```\n>\t```foo\n", "<blockquote><pre><code>```foo</code></pre></blockquote>"],
      [
        "> \t```\n> \ta\n> \t```foo\n",
        "<blockquote><pre><code>a\n```foo</code></pre></blockquote>",
      ],
      [">\t~~~~\n>\t~~~\n>\ta\n", "<blockquote><pre><code>~~~\na</code></pre></blockquote>"],
      [
        ">   \t```\n>   \ta\n>   \t```\n",
        "<blockquote><pre><code>  ```\n  a\n  ```</code></pre></blockquote>",
      ],
      [
        ">\t```\n>\ta\n> \t    ```\n",
        "<blockquote><pre><code>a\n    ```</code></pre></blockquote>",
      ],
      // 闭合围栏仅计连续同种围栏符长度，尾随空白不得计入围栏长度
      [">\t````\n>\t``` \n>\ta\n", "<blockquote><pre><code>``` \na</code></pre></blockquote>"],
      [">\t````\n>\t```\t\n>\ta\n", "<blockquote><pre><code>```\t\na</code></pre></blockquote>"],
      [">\t~~~~\n>\t~~  \n>\ta\n", "<blockquote><pre><code>~~  \na</code></pre></blockquote>"],
      // 长度不少于开栏且后缀仅空白的闭合行应正常闭合
      [">\t````\n>\t  a\n>\t````   \n", "<blockquote><pre><code>  a</code></pre></blockquote>"],
      [">\t~~~~\n>\t  a\n>\t~~~~ \t\n", "<blockquote><pre><code>  a</code></pre></blockquote>"],
    ];
    for (const [markdown, expected] of preCases) {
      expect(
        normalizeStructuralHtml(renderStaticHtml(markdown, { includeMarkers: false }).html),
      ).toBe(expected);
    }
  });

  it("引文跨 Tab 虚拟列统一交给块 lexer：含空格再 Tab 的 Setext、引用定义、嵌套与混合列表列数精确", () => {
    expect(
      normalizeStructuralHtml(
        renderStaticHtml("> \tFoo\n> \t===\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><h1>Foo</h1></blockquote>");

    expect(
      normalizeStructuralHtml(
        renderStaticHtml("> \tFoo\n> \t---\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><h2>Foo</h2></blockquote>");

    const defMd = "> \t[ref]: /u\n>\n> \t[ref]\n";
    const defHtml = renderStaticHtml(defMd, { includeMarkers: false }).html;
    expect(defHtml).toContain("<blockquote>");
    expect(defHtml).toContain('<a href="/u">ref</a>');
    const defBq = compileToTokens(defMd).tokens[0] as BlockquoteToken;
    const defRefPara = defBq.tokens?.at(-1) as ParagraphToken;
    expect(defRefPara.raw).toBe("\t[ref]");
    expect(defRefPara.text).toBe("\t[ref]");

    expect(
      normalizeStructuralHtml(
        renderStaticHtml("> \t- foo\n> \t\t- bar\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><ul><li>foo<ul><li>bar</li></ul></li></ul></blockquote>");

    expect(
      normalizeStructuralHtml(
        renderStaticHtml(">\t- a\n> \t- b\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><ul><li>a</li><li>b</li></ul></blockquote>");

    expect(
      normalizeStructuralHtml(renderStaticHtml("> \t-\t\tfoo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><ul><li><pre><code>  foo</code></pre></li></ul></blockquote>");

    expect(
      normalizeStructuralHtml(
        renderStaticHtml(">\t-\ta\n>\t\t-\tb\n>\t\t\t-\tc\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li></ul></blockquote>");

    // `>  \tfoo` 在引文内仅占 2 列（< 4），按段落而非缩进代码块解析；`>   \tfoo` 占 6 列，保留 2 空格
    expect(renderStaticHtml(">  \tfoo\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo</p>\n</blockquote>\n",
    );
    expect(
      normalizeStructuralHtml(renderStaticHtml(">   \tfoo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><pre><code>  foo</code></pre></blockquote>");
  });

  it("仅移除自然语言文本的虚拟/续行前导缩进，完整保留跨行 code span 中的原始有效空格与 Tab", () => {
    expect(renderStaticHtml(">\tfoo `code\n>\t  bar` baz\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo <code>code     bar</code> baz</p>\n</blockquote>\n",
    );

    expect(renderStaticHtml(">\tfoo `code\n>\t\tbar` baz\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo <code>code   \tbar</code> baz</p>\n</blockquote>\n",
    );

    expect(renderStaticHtml("> foo `a\n> \tb`\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo <code>a \tb</code></p>\n</blockquote>\n",
    );

    expect(renderStaticHtml(">\t- item `code\n>\t    bar`\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<ul>\n<li>item <code>code   bar</code></li>\n</ul>\n</blockquote>\n",
    );

    expect(renderStaticHtml(">\tfoo\n>\t  bar\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo\nbar</p>\n</blockquote>\n",
    );

    expect(renderStaticHtml(">\tfoo  \n>\t  bar\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo<br />bar</p>\n</blockquote>\n",
    );

    expect(renderStaticHtml(">\t*em  \n>\t  more*\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p><em>em<br />more</em></p>\n</blockquote>\n",
    );

    expect(renderStaticHtml(">\tfoo\n>\t  `bar` baz\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo\n<code>bar</code> baz</p>\n</blockquote>\n",
    );
  });

  it("公开 AST 字段保留真实前导空格与 Tab、两列嵌套、紧凑列表及 CalloutToken.bodyText 契约", () => {
    // 1. `>\tfoo\n>\t  bar`：仅去除 `>\t` 合成 padding，保留真实两个空格
    const realSpacesMd = ">\tfoo\n>\t  bar\n";
    const realSpacesBq = compileToTokens(realSpacesMd).tokens[0] as BlockquoteToken;
    const realSpacesPara = realSpacesBq.tokens?.[0] as ParagraphToken;
    expect(realSpacesBq.raw).toBe(realSpacesMd);
    expect(realSpacesBq.text).toBe("foo\n  bar");
    expect(realSpacesPara.text).toBe("foo\n  bar");
    expect(realSpacesPara.raw).toBe("foo\n  bar");

    // 2. `>\tfoo\n>\t\t\tbar`：保留引文标记分隔后实际两个 Tab
    const realTabsMd = ">\tfoo\n>\t\t\tbar\n";
    const realTabsBq = compileToTokens(realTabsMd).tokens[0] as BlockquoteToken;
    const realTabsPara = realTabsBq.tokens?.[0] as ParagraphToken;
    expect(realTabsBq.raw).toBe(realTabsMd);
    expect(realTabsBq.text).toBe("foo\n\t\tbar");
    expect(realTabsPara.text).toBe("foo\n\t\tbar");
    expect(realTabsPara.raw).toBe("foo\n\t\tbar");

    // 3. 真实两列嵌套与紧凑并列列表（loose: false）及代码空格/Tab 保留
    const nestedTightBq = compileToTokens(">\t- a\n>\t  - b\n").tokens[0] as BlockquoteToken;
    const nestedList = nestedTightBq.tokens?.[0] as ListToken;
    expect(nestedList.items[0]?.loose).toBe(false);
    expect(
      normalizeStructuralHtml(
        renderStaticHtml(">\t- a\n>\t  - b\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><ul><li>a<ul><li>b</li></ul></li></ul></blockquote>");

    const siblingTightBq = compileToTokens(">\t- a\n>\t- b\n").tokens[0] as BlockquoteToken;
    const siblingList = siblingTightBq.tokens?.[0] as ListToken;
    expect(siblingList.items).toHaveLength(2);
    expect(siblingList.items.every((item) => item.loose === false)).toBe(true);

    expect(
      normalizeStructuralHtml(
        renderStaticHtml(">\t```\n>\t  code\n>\t\tindented\n>\t```\n", {
          includeMarkers: false,
        }).html,
      ),
    ).toBe("<blockquote><pre><code>  code\n\tindented</code></pre></blockquote>");

    // 4. Tab 提示块：并列两项输出两个直系 <li> 且 CalloutToken.bodyText === "- item\n- item2"
    const calloutMd = ">\t[!NOTE]\n>\t- item\n>\t- item2\n";
    const compiled = compileToTokens(calloutMd);
    const callout = compiled.tokens[0] as CalloutToken;
    expect(callout.type).toBe("callout");
    expect(callout.bodyText).toBe("- item\n- item2");
    const list = callout.tokens?.[0] as ListToken;
    expect(list.items).toHaveLength(2);
    const rendered = renderStaticHtml(calloutMd, { includeMarkers: false }).html;
    expect(rendered).toContain("<ul>\n<li>item</li>\n<li>item2</li>\n</ul>");

    // `> \t` 保留作者显式写出的 `\t`：
    // 1) 合并依赖顺序（#368 cf75b256 先于 #370，且 #368 的 fenceIndent/referenceIdentifier 扩展须先于 createCommonMarkTabAndLinkExtension 注册）：
    //    - 正式单测锁定共同契约：callout 识别、`raw`、`bodyText === "- item\n\t- item2"`，以及无提示头的 `> \t- item\n> \t- item2\n` 在 Tab 适配器下已解析为两个同级 <li>；
    //    - standalone 仅含 #370 时因 `tokenizer.ts` 仍对 `bodyText` 无列偏移重解析而暂时呈嵌套结构（不把 #368 实现复制到 #370，也不在正式单测锁死缺陷层级，以免合入 #368 时冲突）；
    //    - 合入 #368 cf75b256（基于已解析 `bq.tokens` 子树构建 Callout）后，带提示头 HTML 即直接输出两个同级 <li>。
    const spaceTabListBq = compileToTokens("> \t- item\n> \t- item2\n")
      .tokens[0] as BlockquoteToken;
    const spaceTabSiblingList = spaceTabListBq.tokens?.[0] as ListToken | undefined;
    expect(spaceTabSiblingList?.items).toHaveLength(2);
    expect(spaceTabSiblingList?.items[0]?.text).toBe("item");
    expect(spaceTabSiblingList?.items[1]?.text).toBe("item2");
    expect(renderStaticHtml("> \t- item\n> \t- item2\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<ul>\n<li>item</li>\n<li>item2</li>\n</ul>\n</blockquote>\n",
    );

    const spaceTabCalloutMd = "> \t[!NOTE]\n> \t- item\n> \t- item2\n";
    const spaceTabCallout = compileToTokens(spaceTabCalloutMd).tokens[0] as CalloutToken;
    expect(spaceTabCallout.type).toBe("callout");
    expect(spaceTabCallout.raw).toBe(spaceTabCalloutMd);
    expect(spaceTabCallout.bodyText).toBe("- item\n\t- item2");
    const spaceTabCalloutHtml = renderStaticHtml(spaceTabCalloutMd, { includeMarkers: false }).html;
    expect(spaceTabCalloutHtml).toContain("cm-callout--note");
    expect(spaceTabCalloutHtml).toContain("item");
    expect(spaceTabCalloutHtml).toContain("item2");

    // 2) 跨行 code span 按 micromark 规范保留内部 Tab 与两个空格 `"code \t  bar"`
    const spaceTabCodeMd = "> \t[!NOTE]\n> \tfoo `code\n> \t  bar`\n";
    const spaceTabCodeHtml = renderStaticHtml(spaceTabCodeMd, { includeMarkers: false }).html;
    expect(spaceTabCodeHtml).toContain("cm-callout--note");
    expect(spaceTabCodeHtml).toContain("code \t  bar</code>");

    // 5. Tab 提示块内真实两列嵌套：保持 nesting 且 bodyText 含真实两空格
    const nestedCalloutMd = ">\t[!NOTE]\n>\t- item\n>\t  - subitem\n";
    const nestedCallout = compileToTokens(nestedCalloutMd).tokens[0] as CalloutToken;
    expect(nestedCallout.type).toBe("callout");
    expect(nestedCallout.bodyText).toBe("- item\n  - subitem");
    expect(
      normalizeStructuralHtml(renderStaticHtml(nestedCalloutMd, { includeMarkers: false }).html),
    ).toContain("<ul><li>item<ul><li>subitem</li></ul></li></ul>");

    // 6. lazy continuation：后续懒续行与恢复引文行均不得被回写截断
    for (const [lazyMd, expectedText] of [
      [">\tfoo\nlazy\n", "foo\nlazy"],
      [">\tfoo\nlazy\n>\tbar\n", "foo\nlazy\nbar"],
    ] as const) {
      const lazyBq = compileToTokens(lazyMd).tokens[0] as BlockquoteToken;
      const lazyPara = lazyBq.tokens?.[0] as ParagraphToken;
      expect(lazyBq.raw).toBe(lazyMd);
      expect(lazyBq.text).toBe(expectedText);
      expect(lazyPara.raw).toBe(expectedText);
      expect(lazyPara.text).toBe(expectedText);
    }
  });

  it("含列表懒续行、嵌套层级回落及单层非列表边界保持精确 AST 与 HTML", () => {
    // 1. 列表无 `>` 懒续行：完整保留 `continued` 且不混入合成空格
    const listLazyMd = ">\t- item\ncontinued\n";
    const listLazyBq = compileToTokens(listLazyMd).tokens[0] as BlockquoteToken;
    const listLazyList = listLazyBq.tokens?.[0] as ListToken;
    expect(listLazyBq.raw).toBe(listLazyMd);
    expect(listLazyBq.text).toBe("- item\ncontinued");
    expect(listLazyList.raw).toBe("- item\ncontinued");
    expect(listLazyList.items[0]?.text).toBe("item\ncontinued");
    expect(renderStaticHtml(listLazyMd, { includeMarkers: false }).html).toBe(
      "<blockquote>\n<ul>\n<li>item\ncontinued</li>\n</ul>\n</blockquote>\n",
    );

    // 2. 提示块内列表懒续行：CalloutToken.bodyText 与 HTML 均完整保留 `continued`
    const calloutLazyMd = ">\t[!NOTE]\n>\t- item\ncontinued\n";
    const calloutLazy = compileToTokens(calloutLazyMd).tokens[0] as CalloutToken;
    expect(calloutLazy.type).toBe("callout");
    expect(calloutLazy.raw).toBe(calloutLazyMd);
    expect(calloutLazy.bodyText).toBe("- item\ncontinued");
    const calloutLazyHtml = renderStaticHtml(calloutLazyMd, { includeMarkers: false }).html;
    expect(calloutLazyHtml).toContain("cm-callout--note");
    expect(calloutLazyHtml).toContain("<ul>\n<li>item\ncontinued</li>\n</ul>");

    // 3. 两条同标记同层列表项跨无标记续行归入同一 <ul>（对齐 micromark）；
    //    不同分隔符与真实空行导致的 tight/loose 仍由 Marked 原规则决定
    const listLazyPairMd = ">\t- item\ncontinued\n>\t- item2\n";
    const listLazyPairBq = compileToTokens(listLazyPairMd).tokens[0] as BlockquoteToken;
    expect(listLazyPairBq.raw).toBe(listLazyPairMd);
    expect(listLazyPairBq.text).toBe("- item\ncontinued\n- item2");
    const mergedList = listLazyPairBq.tokens?.[0] as ListToken | undefined;
    expect(listLazyPairBq.tokens).toHaveLength(1);
    expect(mergedList?.items[0]?.text).toBe("item\ncontinued");
    expect(mergedList?.items[1]?.text).toBe("item2");
    expect(renderStaticHtml(listLazyPairMd, { includeMarkers: false }).html).toBe(
      "<blockquote>\n<ul>\n<li>item\ncontinued</li>\n<li>item2</li>\n</ul>\n</blockquote>\n",
    );
    expect(renderStaticHtml(">\t- a\nlazy\n>\t- b\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<ul>\n<li>a\nlazy</li>\n<li>b</li>\n</ul>\n</blockquote>\n",
    );
    expect(renderStaticHtml(">\t- a\n>\n>\t- b\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<ul>\n<li><p>a</p>\n</li>\n<li><p>b</p>\n</li>\n</ul>\n</blockquote>\n",
    );
    expect(renderStaticHtml(">\t- a\ncontinued\n>\t* b\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<ul>\n<li>a\ncontinued</li>\n</ul>\n<ul>\n<li>b</li>\n</ul>\n</blockquote>\n",
    );

    // 4. 嵌套引文深度回落：内层无合成空格，外层无重复正文
    const dropDepthMd = ">>\tfoo\n>\tbar\n";
    const dropOuter = compileToTokens(dropDepthMd).tokens[0] as BlockquoteToken;
    const dropInner = dropOuter.tokens?.[0] as BlockquoteToken;
    const dropPara = dropInner.tokens?.[0] as ParagraphToken;
    expect(dropOuter.raw).toBe(dropDepthMd);
    expect(dropOuter.text).toBe(">\tfoo\nbar");
    expect(dropInner.raw).toBe(">\tfoo\nbar");
    expect(dropInner.text).toBe("foo\nbar");
    expect(dropPara.raw).toBe("foo\nbar");
    expect(dropPara.text).toBe("foo\nbar");
    expect(renderStaticHtml(dropDepthMd, { includeMarkers: false }).html).toBe(
      "<blockquote>\n<blockquote>\n<p>foo\nbar</p>\n</blockquote>\n</blockquote>\n",
    );

    const nestedLazyMd = ">\t> foo\nlazy\n";
    const nestedLazyOuter = compileToTokens(nestedLazyMd).tokens[0] as BlockquoteToken;
    const nestedLazyInner = nestedLazyOuter.tokens?.[0] as BlockquoteToken;
    const nestedLazyPara = nestedLazyInner.tokens?.[0] as ParagraphToken;
    expect(nestedLazyOuter.raw).toBe(nestedLazyMd);
    expect(nestedLazyOuter.text).toBe("> foo\nlazy");
    expect(nestedLazyInner.text).toBe("foo\nlazy");
    expect(nestedLazyPara.raw).toBe("foo\nlazy");
    expect(nestedLazyPara.text).toBe("foo\nlazy");
    expect(renderStaticHtml(nestedLazyMd, { includeMarkers: false }).html).toBe(
      "<blockquote>\n<blockquote>\n<p>foo\nlazy</p>\n</blockquote>\n</blockquote>\n",
    );

    // 5. 混合 Tab 引文与局部续行：
    //    列表懒续行与后续跨行 codespan（5 空格）共存、嵌套引文回落与后续 2 空格代码共存、嵌套列表子 ul、4–5 列列表符号代码不误判
    const mixedListCodespanMd = ">\t- item\ncontinued\n>\n>\tfoo `code\n>\t  bar`\n";
    const mixedListCodespanBq = compileToTokens(mixedListCodespanMd).tokens[0] as BlockquoteToken;
    expect(mixedListCodespanBq.raw).toBe(mixedListCodespanMd);
    expect(mixedListCodespanBq.text).toBe("- item\ncontinued\n\nfoo `code\n  bar`");
    expect(renderStaticHtml(mixedListCodespanMd, { includeMarkers: false }).html).toBe(
      "<blockquote>\n<ul>\n<li>item\ncontinued</li>\n</ul>\n<p>foo <code>code     bar</code></p>\n</blockquote>\n",
    );

    const mixedDropCodeMd = ">>\tfoo\n>\tbar\n>\n>\t\tcode\n";
    const mixedDropCodeOuter = compileToTokens(mixedDropCodeMd).tokens[0] as BlockquoteToken;
    const mixedDropCodeInner = mixedDropCodeOuter.tokens?.[0] as BlockquoteToken;
    expect(mixedDropCodeOuter.raw).toBe(mixedDropCodeMd);
    expect(mixedDropCodeInner.text).toBe("foo\nbar");
    expect(
      stripHljsPreserveWhitespace(
        renderStaticHtml(mixedDropCodeMd, { includeMarkers: false }).html,
      ),
    ).toBe(
      "<blockquote>\n<blockquote>\n<p>foo\nbar</p>\n</blockquote>\n<pre><code>  code</code></pre>\n</blockquote>\n",
    );

    const nestedListAfterLazyMd = ">\t- item\ncontinued\n>\t\t- nested\n";
    const nestedListAfterLazyBq = compileToTokens(nestedListAfterLazyMd)
      .tokens[0] as BlockquoteToken;
    expect(nestedListAfterLazyBq.raw).toBe(nestedListAfterLazyMd);
    expect(
      normalizeStructuralHtml(
        renderStaticHtml(nestedListAfterLazyMd, { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><ul><li>item\ncontinued<ul><li>nested</li></ul></li></ul></blockquote>");

    // 4–5 列缩进的 `-`/`*`/`1.` 属于缩进代码块，无 `>` 续行落在引文外，绝不误判成列表
    for (const [indentedMd, expectedCodeText, expectedOutside] of [
      [">\t  - item\ncontinued\n", "- item", "continued"],
      [">\t   - item\ncontinued\n", " - item", "continued"],
      [">\t  * item\ncontinued\n", "* item", "continued"],
      [">\t  1. item\ncontinued\n", "1. item", "continued"],
      [">\t\tfoo\noutside\n", "  foo", "outside"],
      [">\t\t- item\noutside\n", "  - item", "outside"],
    ] as const) {
      const tokens = compileToTokens(indentedMd).tokens;
      const bq = tokens[0] as BlockquoteToken;
      const outsidePara = tokens[1] as ParagraphToken;
      expect(bq.tokens?.[0]?.type).toBe("code_block");
      expect(outsidePara.type).toBe("paragraph");
      expect(outsidePara.text).toBe(expectedOutside);
      const html = stripHljsPreserveWhitespace(
        renderStaticHtml(indentedMd, { includeMarkers: false }).html,
      );
      expect(html).not.toContain("<ul>");
      expect(html).not.toContain("<ol>");
      expect(html).toContain(`<pre><code>${expectedCodeText}</code></pre>`);
      expect(html).toContain(`</blockquote>\n<p>${expectedOutside}</p>`);
    }

    // 6. 相同文本在不同层级重复、标题后无标记行、列表/嵌套引文/Tab 代码正反序与未闭合围栏混合
    expect(renderStaticHtml(">\tfoo\n>\n>\t> foo\nlazy\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo</p>\n<blockquote>\n<p>foo\nlazy</p>\n</blockquote>\n</blockquote>\n",
    );
    expect(renderStaticHtml(">\tfoo\n>\t> foo\n>\tfoo\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo</p>\n<blockquote>\n<p>foo\nfoo</p>\n</blockquote>\n</blockquote>\n",
    );
    expect(renderStaticHtml(">\t- foo\nfoo\n>\n>\tfoo\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<ul>\n<li>foo\nfoo</li>\n</ul>\n<p>foo</p>\n</blockquote>\n",
    );

    const forwardMixed = ">\t- item\ncontinued\n>\n>\t> nested\n>\n>\t\tcode\n";
    const reverseMixed = ">\t\tcode\n>\n>\t> nested\n>\n>\t- item\ncontinued\n";
    expect(
      normalizeStructuralHtml(renderStaticHtml(forwardMixed, { includeMarkers: false }).html),
    ).toBe(
      "<blockquote><ul><li>item\ncontinued</li></ul><blockquote><p>nested</p></blockquote><pre><code>  code</code></pre></blockquote>",
    );
    expect(
      normalizeStructuralHtml(renderStaticHtml(reverseMixed, { includeMarkers: false }).html),
    ).toBe(
      "<blockquote><pre><code>  code</code></pre><blockquote><p>nested</p></blockquote><ul><li>item\ncontinued</li></ul></blockquote>",
    );
    expect(
      stripHljsPreserveWhitespace(
        renderStaticHtml(">\t```\n>\tunclosed\n>\n>\t- item\ncontinued\n", {
          includeMarkers: false,
        }).html,
      ),
    ).toContain("<pre><code>unclosed\n\n- item</code></pre>\n</blockquote>\n<p>continued</p>");

    const headingLazyBq = compileToTokens(">\t# head\noutside\n").tokens[0] as BlockquoteToken;
    expect(headingLazyBq.tokens?.[0]?.type).toBe("heading");
    expect(renderStaticHtml(">\t# head\noutside\n", { includeMarkers: false }).html).toContain(
      ">head</h1>",
    );

    const softBreakTabPara = (
      compileToTokens(">\tfoo\n>\t\tbar\nlazy\n").tokens[0] as BlockquoteToken
    ).tokens?.[0] as ParagraphToken;
    expect(softBreakTabPara.tokens?.map((t) => ("text" in t ? t.text : t.raw)).join("")).toBe(
      "foo\nbar\nlazy",
    );
    expect(renderStaticHtml(">\tfoo\n>\t\tbar\nlazy\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>foo\nbar\nlazy</p>\n</blockquote>\n",
    );
  });

  it("引文缩进代码块仅消费真实代码行，绝不将后续块级首行吞入 code_block.code", () => {
    // 1. 单行代码后立即接段落、标题、列表：code_block.code 不包含后续块字符且后续块只出现一次
    for (const [md, expectedBlockHtml] of [
      [">\t\tcode\n>\tlazy\n", "<p>lazy</p>"],
      [">\t\tcode\n>\tpara\n", "<p>para</p>"],
      [">\t\tcode\n>\t# head\n", '<h1 id="head" data-heading-text="head">head</h1>'],
      [">\t\tcode\n>\t- item\n", "<ul>\n<li>item</li>\n</ul>"],
    ] as const) {
      const bq = compileToTokens(md).tokens[0] as BlockquoteToken;
      expect(bq.tokens?.[0]).toMatchObject({ type: "code_block", code: "  code\n" });
      expect(bq.tokens).toHaveLength(2);
      const html = stripHljsPreserveWhitespace(
        renderStaticHtml(md, { includeMarkers: false }).html,
      );
      expect(html).toBe(
        `<blockquote>\n<pre><code>  code</code></pre>\n${expectedBlockHtml}\n</blockquote>\n`,
      );
    }

    // 2. 两行代码后接段落
    const twoLineMd = ">\t\tcode\n>\t\tsecond\n>\tpara\n";
    const twoLineBq = compileToTokens(twoLineMd).tokens[0] as BlockquoteToken;
    expect(twoLineBq.tokens?.[0]).toMatchObject({ type: "code_block", code: "  code\n  second\n" });
    expect(twoLineBq.tokens).toHaveLength(2);
    expect(
      stripHljsPreserveWhitespace(renderStaticHtml(twoLineMd, { includeMarkers: false }).html),
    ).toBe("<blockquote>\n<pre><code>  code\n  second</code></pre>\n<p>para</p>\n</blockquote>\n");

    // 3. 嵌套引文内缩进代码后接段落
    const nestedCodeParaMd = ">>\t\tcode\n>>\tlazy\n";
    const nestedOuter = compileToTokens(nestedCodeParaMd).tokens[0] as BlockquoteToken;
    const nestedInner = nestedOuter.tokens?.[0] as BlockquoteToken;
    expect(nestedInner.tokens?.[0]).toMatchObject({ type: "code_block", code: " code\n" });
    expect(nestedInner.tokens).toHaveLength(2);
    expect(
      stripHljsPreserveWhitespace(
        renderStaticHtml(nestedCodeParaMd, { includeMarkers: false }).html,
      ),
    ).toBe(
      "<blockquote>\n<blockquote>\n<pre><code> code</code></pre>\n<p>lazy</p>\n</blockquote>\n</blockquote>\n",
    );

    // 4. 含内部空行后接段落 + 最后缩进空行边界
    const internalBlankMd = ">\t\tcode\n>\n>\t\tsecond\n>\tpara\n";
    const internalBlankBq = compileToTokens(internalBlankMd).tokens[0] as BlockquoteToken;
    expect(internalBlankBq.tokens?.[0]).toMatchObject({
      type: "code_block",
      code: "  code\n\n  second\n",
    });
    expect(
      stripHljsPreserveWhitespace(
        renderStaticHtml(internalBlankMd, { includeMarkers: false }).html,
      ),
    ).toBe(
      "<blockquote>\n<pre><code>  code\n\n  second</code></pre>\n<p>para</p>\n</blockquote>\n",
    );

    // 最后缩进空行：`>\t  \n` 4 列剥离后仅留单换行（后接段落时缩进空行裁剪为 "  code"）；`>\t\t\n` 有 6 列（超出 2 空格）按 micromark 保留
    const trailingFourColBlankBq = compileToTokens(">\t\tcode\n>\t  \n")
      .tokens[0] as BlockquoteToken;
    expect(trailingFourColBlankBq.tokens?.[0]).toMatchObject({
      type: "code_block",
      code: "  code\n",
    });
    expect(
      stripHljsPreserveWhitespace(
        renderStaticHtml(">\t\tcode\n>\t  \n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote>\n<pre><code>  code</code></pre>\n</blockquote>\n");

    const trailingFourColBeforeParaBq = compileToTokens(">\t\tcode\n>\t  \n>\tpara\n")
      .tokens[0] as BlockquoteToken;
    expect(trailingFourColBeforeParaBq.tokens?.[0]).toMatchObject({
      type: "code_block",
      code: "  code",
    });
    expect(
      stripHljsPreserveWhitespace(
        renderStaticHtml(">\t\tcode\n>\t  \n>\tpara\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote>\n<pre><code>  code</code></pre>\n<p>para</p>\n</blockquote>\n");

    const trailingSixColBlankBq = compileToTokens(">\t\tcode\n>\t\t\n")
      .tokens[0] as BlockquoteToken;
    expect(trailingSixColBlankBq.tokens?.[0]).toMatchObject({
      type: "code_block",
      code: "  code\n  ",
    });
    expect(
      stripHljsPreserveWhitespace(
        renderStaticHtml(">\t\tcode\n>\t\t\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote>\n<pre><code>  code\n  </code></pre>\n</blockquote>\n");

    // 5. 最后块有/无行尾换行（顶层保留 `\n` 差异，引文内由 quote `rtrim` 剥离末尾换行后均为 `"  code"`）
    const withoutEofNl = compileToTokens(">\t\tcode").tokens[0] as BlockquoteToken;
    const withEofNl = compileToTokens(">\t\tcode\n").tokens[0] as BlockquoteToken;
    expect(withoutEofNl.tokens?.[0]).toMatchObject({ type: "code_block", code: "  code" });
    expect(withEofNl.tokens?.[0]).toMatchObject({ type: "code_block", code: "  code" });
    expect(compileToTokens("  \tcode").tokens[0]).toMatchObject({
      type: "code_block",
      code: "code",
    });
    expect(compileToTokens("  \tcode\n").tokens[0]).toMatchObject({
      type: "code_block",
      code: "code\n",
    });
  });
});

describe("CommonMark 0.31.2 §6.3/§6.4 深层嵌套括号链接 (#512 / #520 / #528)", () => {
  it("示例 #512：双层平衡方括号内联链接正确配对", () => {
    const { html } = renderStaticHtml("[link [foo [bar]]](/uri)", { includeMarkers: false });
    expect(html).toBe('<p><a href="/uri">link [foo [bar]]</a></p>\n');
  });

  it("示例 #520：最外层图片正确识别并生成结构化 inline tokens（供 alt 纯文本规则提取 [foo](uri2)）", () => {
    const md = "![[[foo](uri1)](uri2)](uri3)";
    const { html } = renderStaticHtml(md, { includeMarkers: false });
    expect(html).toContain('<img src="uri3"');

    const { tokens } = compileToTokens(md);
    const para = tokens[0] as ParagraphToken;
    const img = para.tokens?.[0] as ImageToken & { tokens?: unknown[] };
    expect(img.type).toBe("image");
    expect(img.href).toBe("uri3");
    expect(img.raw).toBe("![[[foo](uri1)](uri2)](uri3)");
  });

  it("示例 #528：双层平衡方括号完整引用链接正确解析", () => {
    const md = "[link [foo [bar]]][ref]\n\n[ref]: /uri";
    const { html } = renderStaticHtml(md, { includeMarkers: false });
    expect(html).toContain('<a href="/uri">link [foo [bar]]</a>');
  });

  it("缓存按 lexer 与当前 inline pass 栈帧严格隔离，不污染后续段落或同段后续链接", () => {
    // 复现：前段含较长嵌套标签触发递归 inlineTokens 后，后段较短深层链接不得命中旧缓存
    const twoParagraphs = "[ [b [c]] very long trailing text here ](/u)\n\n[x[y[z]]](/v)";
    expect(renderStaticHtml(twoParagraphs, { includeMarkers: false }).html).toBe(
      '<p><a href="/u"> [b [c]] very long trailing text here </a></p>\n<p><a href="/v">x[y[z]]</a></p>\n',
    );

    // 同段内先经历强调递归中的长嵌套标签，后接另一深层链接
    const sameParagraphWithEm = "*[ [b [c]] very long trailing text here ](/u)* [x[y[z]]](/v)";
    expect(renderStaticHtml(sameParagraphWithEm, { includeMarkers: false }).html).toBe(
      '<p><em><a href="/u"> [b [c]] very long trailing text here </a></em> <a href="/v">x[y[z]]</a></p>\n',
    );
  });

  it("兼容转义括号、含括号的 code span、尖括号目的地与 title", () => {
    expect(renderStaticHtml("[link \\[foo [bar]]](/uri)", { includeMarkers: false }).html).toBe(
      "<p>[link [foo [bar]]](/uri)</p>\n",
    );

    expect(renderStaticHtml("[link \\[foo [b [c]]](/uri)", { includeMarkers: false }).html).toBe(
      '<p><a href="/uri">link [foo [b [c]]</a></p>\n',
    );

    expect(
      renderStaticHtml("[link \\[a\\](/u) [b [c]]](/u2)", { includeMarkers: false }).html,
    ).toBe('<p><a href="/u2">link [a](/u) [b [c]]</a></p>\n');

    expect(renderStaticHtml("[foo `]` [bar [baz]]](/uri)", { includeMarkers: false }).html).toBe(
      '<p><a href="/uri">foo <code>]</code> [bar [baz]]</a></p>\n',
    );

    expect(renderStaticHtml("[link [foo `]` [bar]]](/uri)", { includeMarkers: false }).html).toBe(
      '<p><a href="/uri">link [foo <code>]</code> [bar]]</a></p>\n',
    );

    expect(
      renderStaticHtml('[link [foo [bar]]](<https://example.com/a b> "My Title")', {
        includeMarkers: false,
      }).html,
    ).toBe('<p><a href="https://example.com/a b" title="My Title">link [foo [bar]]</a></p>\n');
  });

  it("无效/空引用、原本合法单层链接、多个连续链接与图片内链接拒绝外层规则", () => {
    expect(renderStaticHtml("[link [foo [bar]]][missing]", { includeMarkers: false }).html).toBe(
      "<p>[link [foo [bar]]][missing]</p>\n",
    );

    expect(renderStaticHtml("[link [foo [bar]]][]", { includeMarkers: false }).html).toBe(
      "<p>[link [foo [bar]]][]</p>\n",
    );

    expect(renderStaticHtml("[link [bar]](/uri)", { includeMarkers: false }).html).toBe(
      '<p><a href="/uri">link [bar]</a></p>\n',
    );
    expect(renderStaticHtml("[[a](u1)](u2)", { includeMarkers: false }).html).toBe(
      '<p>[<a href="u1">a</a>](u2)</p>\n',
    );

    expect(renderStaticHtml("[outer [inner [x]](/u1)](/u2)", { includeMarkers: false }).html).toBe(
      '<p>[outer <a href="/u1">inner [x]</a>](/u2)</p>\n',
    );

    // 关键回归：无论内层图片走 fast path（单层 `![alt [a](b)](u1)`）还是慢路径（多层 `![[[foo](uri1)](uri2)](uri3)`），
    // 只要图片描述内含方括号链接，外层普通链接必须被拒绝
    expect(renderStaticHtml("[![alt [a](b)](u1)](u2)", { includeMarkers: false }).html).toMatch(
      /^<p>\[<img src="u1"[^>]*>\]\(u2\)<\/p>\n$/,
    );
    expect(
      renderStaticHtml("[![alt [a](b)][r1]](u2)\n\n[r1]: u1", { includeMarkers: false }).html,
    ).toContain('[<img src="u1"');
    expect(
      renderStaticHtml("[![[[foo](uri1)](uri2)](uri3)](uri4)", { includeMarkers: false }).html,
    ).toMatch(/^<p>\[<img src="uri3"[^>]*>\]\(uri4\)<\/p>\n$/);

    // 对照：图片内仅为尖括号 autolink 时，外层链接依然合法（对齐 CommonMark §6.3）
    expect(
      renderStaticHtml("[![alt <https://a.com>](u1)](u2)", { includeMarkers: false }).html,
    ).toMatch(/^<p><a href="u2"><img src="u1"[^>]*><\/a><\/p>\n$/);

    const multi = "[a [b [c]]](/u1) and [d](/u2) and [e [f [g]]][r]\n\n[r]: /u3";
    const multiHtml = renderStaticHtml(multi, { includeMarkers: false }).html;
    expect(multiHtml).toContain('<a href="/u1">a [b [c]]</a>');
    expect(multiHtml).toContain('<a href="/u2">d</a>');
    expect(multiHtml).toContain('<a href="/u3">e [f [g]]</a>');
  });

  it("极长括号串与未闭合标签具备严格线性防护（不发生二次回溯卡顿）", () => {
    const cases = [
      "[".repeat(8000),
      "[a ".repeat(4000) + "]".repeat(4000),
      "[a ".repeat(4000) + "](u)" + "]".repeat(3999),
      '<a b="'.repeat(4000) + "[x]",
      "`".repeat(500) + " [a ".repeat(2000),
    ];

    const start = performance.now();
    for (const input of cases) {
      const result = renderStaticHtml(input, { includeMarkers: false });
      expect(result.html.length).toBeGreaterThan(0);
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(1000);
  });

  it("保留 GFM 与项目扩展（CJK、提示块、数学、表格换行）且生产导出正确", async () => {
    const doc = [
      "> [!NOTE] Tab 提示",
      ">\t提示正文 [link [foo [bar]]](/uri)",
      "",
      "这是**加粗**。行内公式 $E=mc^2$。",
      "",
      "| 列1 | 列2 |",
      "| --- | --- |",
      "| a<br />b | [x [y [z]]](/tbl) |",
      "",
      "  \tconst x = 1;",
    ].join("\n");

    const exported = await exportDocumentHtml(doc);
    expect(exported.standaloneHtml).toContain("<strong>加粗</strong>");
    expect(exported.standaloneHtml).toContain("katex");
    expect(exported.standaloneHtml).toContain('<a href="/uri">link [foo [bar]]</a>');
    expect(exported.standaloneHtml).toContain("<br />");
    expect(exported.standaloneHtml).toContain('<a href="/tbl">x [y [z]]</a>');
    expect(stripHljsPreserveWhitespace(exported.standaloneHtml)).toContain(
      "<pre><code>const x = 1;</code></pre>",
    );
  });
});

describe("Tab 引文内 math_block / directive_container 边界与源码映射", () => {
  it("Tab 与 space+Tab 引文中的闭合 $$ 数学块正常识别且无多余 br", () => {
    for (const [md, expectedRaw, expectedBqText] of [
      [">\t$$\n>\tx\n>\t$$\n", "$$\nx\n$$", "$$\nx\n$$"],
      ["> \t$$\n> \tx\n> \t$$\n", "\t$$\n\tx\n\t$$", "\t$$\n\tx\n\t$$"],
      [">\t$$\n> \tx\n>\t$$\n", "$$\n\tx\n$$", "$$\n\tx\n$$"],
    ] as const) {
      const { html } = renderStaticHtml(md, { includeMarkers: false });
      expect(html).toContain('class="cm-md-math-block math-display"');
      expect(html).toContain('class="katex-display"');
      expect(html).not.toContain("<br");

      const bq = compileToTokens(md).tokens[0] as BlockquoteToken;
      expect(bq.text).toBe(expectedBqText);
      expect(bq.tokens).toHaveLength(1);
      expect(bq.tokens?.[0]).toMatchObject({
        type: "math_block",
        raw: expectedRaw,
        math: "x",
      });
    }
  });

  it("Tab 与 space+Tab 引文中的 directive_container（含普通正文与列表主体）保留真实 bodyText 与单层列表", () => {
    const simpleMd = ">\t:::tip t\n>\tbody\n>\t:::\n";
    const simpleHtml = renderStaticHtml(simpleMd, { includeMarkers: false }).html;
    expect(simpleHtml).toContain('class="cm-callout cm-callout--tip"');
    expect(simpleHtml).toContain("<p>body</p>");
    expect(simpleHtml).not.toContain("<br");

    const simpleBq = compileToTokens(simpleMd).tokens[0] as BlockquoteToken;
    expect(simpleBq.tokens?.[0]).toMatchObject({
      type: "callout",
      raw: ":::tip t\nbody\n:::",
      calloutType: "tip",
      title: "t",
      bodyText: "body",
    });

    const listCases = [
      {
        md: "> \t:::tip t\n> \t- item\n> \t- item2\n> \t:::\n",
        raw: "\t:::tip t\n\t- item\n\t- item2\n\t:::",
        bodyText: "\t- item\n\t- item2",
        listRaw: "\t- item\n\t- item2",
      },
      {
        md: ">\t:::tip t\n>\t- item\n>\t- item2\n>\t:::\n",
        raw: ":::tip t\n- item\n- item2\n:::",
        bodyText: "- item\n- item2",
        listRaw: "- item\n- item2",
      },
    ];

    for (const item of listCases) {
      const html = renderStaticHtml(item.md, { includeMarkers: false }).html;
      expect(html).toContain('class="cm-callout cm-callout--tip"');
      expect(html).toContain(
        '<div class="cm-callout__body"><ul>\n<li>item</li>\n<li>item2</li>\n</ul>',
      );
      expect(html).not.toContain("<br");

      const bq = compileToTokens(item.md).tokens[0] as BlockquoteToken;
      const callout = bq.tokens?.[0] as {
        type: string;
        raw: string;
        calloutType: string;
        title: string;
        bodyText: string;
        tokens?: Array<{ type: string; raw: string; items?: unknown[] }>;
      };
      expect(callout.type).toBe("callout");
      expect(callout.raw).toBe(item.raw);
      expect(callout.calloutType).toBe("tip");
      expect(callout.title).toBe("t");
      expect(callout.bodyText).toBe(item.bodyText);
      expect(callout.tokens?.[0]?.type).toBe("list");
      expect(callout.tokens?.[0]?.raw).toBe(item.listRaw);
      expect(callout.tokens?.[0]?.items).toHaveLength(2);
    }
  });

  it("未闭合 $$ / ::: 与前置段落不从行中截断且不注入多余 br，前置段落亦无合成缩进", () => {
    expect(renderStaticHtml(">\t$$\nlazy\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>$$\nlazy</p>\n</blockquote>\n",
    );
    expect(renderStaticHtml("> \t$$\nlazy\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>$$\nlazy</p>\n</blockquote>\n",
    );
    expect(renderStaticHtml(">\t:::tip t\nlazy\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>:::tip t\nlazy</p>\n</blockquote>\n",
    );
    expect(renderStaticHtml(">\tpara\n>\t$$\nlazy\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>para\n$$\nlazy</p>\n</blockquote>\n",
    );

    for (const [md, secondType] of [
      [">\tpara\n>\t$$\n>\tx\n>\t$$\n", "math_block"],
      [">\tpara\n>\t:::tip t\n>\tbody\n>\t:::\n", "callout"],
    ] as const) {
      const html = renderStaticHtml(md, { includeMarkers: false }).html;
      expect(html).toContain("<p>para</p>");
      expect(html).not.toContain("<br");
      const bq = compileToTokens(md).tokens[0] as BlockquoteToken;
      expect(bq.tokens?.[0]).toMatchObject({
        type: "paragraph",
        raw: "para\n",
        text: "para",
      });
      expect(bq.tokens?.[1]?.type).toBe(secondType);
    }
  });

  it("尊重 4+ 列缩进代码、围栏代码块跳过规则与 list_item / 嵌套引文作用域隔离", () => {
    // 4+ 列缩进的 $$ / ::: 保持缩进代码块语义，闭合符达到 4+ 列时不闭合外层块
    expect(
      stripHljsPreserveWhitespace(
        renderStaticHtml(">\t  $$\n>\tx\n>\t  $$\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote>\n<pre><code>$$</code></pre>\n<p>x\n$$</p>\n</blockquote>\n");
    expect(renderStaticHtml(">\t$$\n>\tx\n>\t  $$\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>$$\nx\n$$</p>\n</blockquote>\n",
    );
    expect(
      stripHljsPreserveWhitespace(
        renderStaticHtml(">\t  :::tip t\n>\tbody\n>\t  :::\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote>\n<pre><code>:::tip t</code></pre>\n<p>body\n:::</p>\n</blockquote>\n");

    // 围栏代码块内的 $$ / ::: 不触发截断；围栏之后的完整闭合 $$ 仍正常识别
    const fenceThenMath = ">\tpara\n>\t```\n>\t$$\n>\t```\n>\t$$\n>\tx\n>\t$$\n";
    const fenceThenMathHtml = stripHljsPreserveWhitespace(
      renderStaticHtml(fenceThenMath, { includeMarkers: false }).html,
    );
    expect(fenceThenMathHtml).toContain("<p>para</p>\n<pre><code>$$</code></pre>");
    expect(fenceThenMathHtml).toContain('class="cm-md-math-block math-display"');
    const fenceBq = compileToTokens(fenceThenMath).tokens[0] as BlockquoteToken;
    expect(fenceBq.tokens?.map((t) => t.type)).toEqual(["paragraph", "code_block", "math_block"]);

    // 嵌套引文与 list_item 内的数学块/指令保持各自层级
    const nestedMathHtml = renderStaticHtml(">>\t$$\n>>\tx\n>>\t$$\n", {
      includeMarkers: false,
    }).html;
    expect(nestedMathHtml).toContain('<blockquote>\n<blockquote>\n<div class="cm-md-math-block');
    const nestedDirHtml = renderStaticHtml(">\t>\t:::tip t\n>\t>\tbody\n>\t>\t:::\n", {
      includeMarkers: false,
    }).html;
    expect(nestedDirHtml).toContain(
      '<blockquote>\n<blockquote>\n<div class="cm-callout cm-callout--tip"',
    );

    const listItemMathBq = compileToTokens(">\t- item\n>\n>\t  $$\n>\t  x\n>\t  $$\n")
      .tokens[0] as BlockquoteToken;
    expect(listItemMathBq.tokens?.[0]?.type).toBe("list");

    // 重复文本跨多层嵌套引文、列表项、容器指令与不同列偏移代码块时，作用域缓存不得串帧
    const repeatedNestedDoc = [
      ">\tdup",
      ">",
      ">\t\tcode",
      ">",
      ">\t>\tdup",
      ">\t>",
      ">\t>\t\tcode",
      ">\t>",
      ">\t>\t- dup",
      ">\t>",
      ">\t>\t:::tip dup",
      ">\t>\tdup",
      ">\t>\t:::",
    ].join("\n");
    const repeatedBq = compileToTokens(repeatedNestedDoc).tokens[0] as BlockquoteToken;
    expect(repeatedBq.tokens?.[0]).toMatchObject({ type: "paragraph", text: "dup" });
    expect(repeatedBq.tokens?.[1]).toMatchObject({ type: "code_block", code: "  code" });
    const innerBq = repeatedBq.tokens?.[2] as BlockquoteToken;
    expect(innerBq.type).toBe("blockquote");
    expect(innerBq.tokens?.[0]).toMatchObject({ type: "paragraph", text: "dup" });
    expect(innerBq.tokens?.[1]).toMatchObject({ type: "code_block", code: "  code" });
    expect(innerBq.tokens?.[2]?.type).toBe("list");
    expect(innerBq.tokens?.[3]).toMatchObject({
      type: "callout",
      title: "dup",
      bodyText: "dup",
    });

    // 顶层扩展与行内公式保持原样
    expect(renderStaticHtml("$$\nx\n$$\n", { includeMarkers: false }).html).toContain(
      "katex-display",
    );
    expect(renderStaticHtml(":::tip t\nbody\n:::\n", { includeMarkers: false }).html).toContain(
      'class="cm-callout cm-callout--tip"',
    );
    expect(renderStaticHtml(">\tinline $E=mc^2$ text\n", { includeMarkers: false }).html).toContain(
      "katex",
    );
  });

  it("$$extra / :::extra 与尾随空白在顶层/普通引文/Tab/space+Tab 下闭合语义一致且无 KaTeX 错误", () => {
    // 1. 顶层 / 普通 `> ` / `>\t` / `> \t` 并排：`$$extra`（有/无后续 `$$`）与 `$$   ` 尾随空白
    const mathExtraWithFollow = [
      {
        md: "$$\nx\n$$extra\n$$\n",
        inQuote: false,
        raw: "$$\nx\n$$",
        tailRaw: "extra\n$$\n",
        tailText: "extra\n$$",
      },
      {
        md: "> $$\n> x\n> $$extra\n> $$\n",
        inQuote: true,
        raw: "$$\nx\n$$",
        tailRaw: "extra\n$$",
        tailText: "extra\n$$",
      },
      {
        md: ">\t$$\n>\tx\n>\t$$extra\n>\t$$\n",
        inQuote: true,
        raw: "$$\nx\n$$",
        tailRaw: "extra\n$$",
        tailText: "extra\n$$",
      },
      {
        md: "> \t$$\n> \tx\n> \t$$extra\n> \t$$\n",
        inQuote: true,
        raw: "\t$$\n\tx\n\t$$",
        tailRaw: "extra\n\t$$",
        tailText: "extra\n\t$$",
      },
    ] as const;

    for (const item of mathExtraWithFollow) {
      const html = renderStaticHtml(item.md, { includeMarkers: false }).html;
      expect(html).toContain('class="cm-md-math-block math-display"');
      expect(html).toContain('class="katex-display"');
      expect(html).not.toContain("katex-error");
      expect(html).not.toContain("#cc0000");
      expect(html).not.toContain("<br");
      expect(html).toContain("<p>extra\n$$</p>");

      const rootTokens = compileToTokens(item.md).tokens;
      const children = item.inQuote
        ? ((rootTokens[0] as BlockquoteToken).tokens ?? [])
        : rootTokens;
      expect(children).toHaveLength(2);
      expect(children[0]).toMatchObject({ type: "math_block", raw: item.raw, math: "x" });
      expect(children[1]).toMatchObject({
        type: "paragraph",
        raw: item.tailRaw,
        text: item.tailText,
      });
    }

    // 2. 无后续闭合的 `$$extra` 与 `:::extra` 同样在首个定界符末端闭合，不回落整段为纯文本
    for (const [md, inQuote, expectedRaw] of [
      ["$$\nx\n$$extra\n", false, "$$\nx\n$$"],
      ["> $$\n> x\n> $$extra\n", true, "$$\nx\n$$"],
      [">\t$$\n>\tx\n>\t$$extra\n", true, "$$\nx\n$$"],
      ["> \t$$\n> \tx\n> \t$$extra\n", true, "\t$$\n\tx\n\t$$"],
    ] as const) {
      const html = renderStaticHtml(md, { includeMarkers: false }).html;
      expect(html).toContain('class="katex-display"');
      expect(html).not.toContain("katex-error");
      expect(html).not.toContain("<br");
      expect(html).toContain("<p>extra</p>");
      expect(html.match(/extra/g)).toHaveLength(1);

      const rootTokens = compileToTokens(md).tokens;
      const children = inQuote ? ((rootTokens[0] as BlockquoteToken).tokens ?? []) : rootTokens;
      expect(children).toHaveLength(2);
      expect(children[0]).toMatchObject({ type: "math_block", raw: expectedRaw, math: "x" });
      expect(children[1]).toMatchObject({ type: "paragraph", text: "extra" });
    }

    const directiveCases = [
      {
        md: ":::tip t\nbody\n:::extra\n:::\n",
        inQuote: false,
        raw: ":::tip t\nbody\n:::",
        bodyText: "body",
        tailText: "extra\n:::",
      },
      {
        md: "> :::tip t\n> body\n> :::extra\n> :::\n",
        inQuote: true,
        raw: ":::tip t\nbody\n:::",
        bodyText: "body",
        tailText: "extra\n:::",
      },
      {
        md: ">\t:::tip t\n>\tbody\n>\t:::extra\n>\t:::\n",
        inQuote: true,
        raw: ":::tip t\nbody\n:::",
        bodyText: "body",
        tailText: "extra\n:::",
      },
      {
        md: "> \t:::tip t\n> \tbody\n> \t:::extra\n> \t:::\n",
        inQuote: true,
        raw: "\t:::tip t\n\tbody\n\t:::",
        bodyText: "\tbody",
        tailText: "extra\n\t:::",
      },
      {
        md: ":::tip t\nbody\n:::extra\n",
        inQuote: false,
        raw: ":::tip t\nbody\n:::",
        bodyText: "body",
        tailText: "extra",
      },
      {
        md: "> :::tip t\n> body\n> :::extra\n",
        inQuote: true,
        raw: ":::tip t\nbody\n:::",
        bodyText: "body",
        tailText: "extra",
      },
      {
        md: ">\t:::tip t\n>\tbody\n>\t:::extra\n",
        inQuote: true,
        raw: ":::tip t\nbody\n:::",
        bodyText: "body",
        tailText: "extra",
      },
      {
        md: "> \t:::tip t\n> \tbody\n> \t:::extra\n",
        inQuote: true,
        raw: "\t:::tip t\n\tbody\n\t:::",
        bodyText: "\tbody",
        tailText: "extra",
      },
    ] as const;

    for (const item of directiveCases) {
      const html = renderStaticHtml(item.md, { includeMarkers: false }).html;
      expect(html).toContain('class="cm-callout cm-callout--tip"');
      expect(html).toContain("<p>body</p>");
      expect(html).not.toContain("<br");
      expect(html).toContain(`<p>${item.tailText.replace("\n\t", "\n")}</p>`);
      expect(html.match(/extra/g)).toHaveLength(1);

      const rootTokens = compileToTokens(item.md).tokens;
      const children = item.inQuote
        ? ((rootTokens[0] as BlockquoteToken).tokens ?? [])
        : rootTokens;
      expect(children).toHaveLength(2);
      expect(children[0]).toMatchObject({
        type: "callout",
        raw: item.raw,
        calloutType: "tip",
        title: "t",
        bodyText: item.bodyText,
      });
      expect(children[1]).toMatchObject({ type: "paragraph", text: item.tailText });
    }

    // 3. 尾随空白不进入 matched raw，且后续段落正常继续
    for (const [md, inQuote, expectedRaw] of [
      ["$$\nx\n$$   \ny\n", false, "$$\nx\n$$"],
      ["> $$\n> x\n> $$   \n> y\n", true, "$$\nx\n$$"],
      [">\t$$\n>\tx\n>\t$$   \n>\ty\n", true, "$$\nx\n$$"],
      ["> \t$$\n> \tx\n> \t$$   \n> \ty\n", true, "\t$$\n\tx\n\t$$"],
    ] as const) {
      const rootTokens = compileToTokens(md).tokens;
      const children = inQuote ? ((rootTokens[0] as BlockquoteToken).tokens ?? []) : rootTokens;
      expect(children).toHaveLength(2);
      expect(children[0]).toMatchObject({ type: "math_block", raw: expectedRaw, math: "x" });
      expect(children[1]).toMatchObject({ type: "paragraph" });
      expect(renderStaticHtml(md, { includeMarkers: false }).html).toContain("<p>y</p>");
    }

    for (const [md, inQuote, expectedRaw] of [
      [":::tip t\nbody\n:::   \ny\n", false, ":::tip t\nbody\n:::"],
      ["> :::tip t\n> body\n> :::   \n> y\n", true, ":::tip t\nbody\n:::"],
      [">\t:::tip t\n>\tbody\n>\t:::   \n>\ty\n", true, ":::tip t\nbody\n:::"],
      ["> \t:::tip t\n> \tbody\n> \t:::   \n> \ty\n", true, "\t:::tip t\n\tbody\n\t:::"],
    ] as const) {
      const rootTokens = compileToTokens(md).tokens;
      const children = inQuote ? ((rootTokens[0] as BlockquoteToken).tokens ?? []) : rootTokens;
      expect(children).toHaveLength(2);
      expect(children[0]).toMatchObject({ type: "callout", raw: expectedRaw });
      expect(children[1]).toMatchObject({ type: "paragraph" });
      expect(renderStaticHtml(md, { includeMarkers: false }).html).toContain("<p>y</p>");
    }
  });

  it("闭合行尾部可正常进入合法块级规则、代码缩进与嵌套作用域", () => {
    // 1. 尾部进入块级标题、列表、同线第二个扩展及后续完整 math_block
    const headingAfterMath = compileToTokens(">\t$$\n>\tx\n>\t$$ # head\n")
      .tokens[0] as BlockquoteToken;
    expect(headingAfterMath.tokens?.map((t) => t.type)).toEqual(["math_block", "heading"]);
    expect(
      renderStaticHtml(">\t$$\n>\tx\n>\t$$ # head\n", { includeMarkers: false }).html,
    ).toContain(">head</h1>");

    const listAfterMath = compileToTokens(">\t$$\n>\tx\n>\t$$ - item\n>\t- item2\n")
      .tokens[0] as BlockquoteToken;
    expect(listAfterMath.tokens?.map((t) => t.type)).toEqual(["math_block", "list"]);
    expect(listAfterMath.tokens?.[1]).toMatchObject({
      type: "list",
      raw: " - item\n- item2",
    });

    const directiveAfterMath = compileToTokens(">\t$$\n>\tx\n>\t$$:::tip t\n>\tbody\n>\t:::\n")
      .tokens[0] as BlockquoteToken;
    expect(directiveAfterMath.tokens?.map((t) => t.type)).toEqual(["math_block", "callout"]);

    const mathAfterExtra = compileToTokens(">\t$$\n>\tx\n>\t$$extra\n>\t$$\n>\ty\n>\t$$\n")
      .tokens[0] as BlockquoteToken;
    expect(mathAfterExtra.tokens?.map((t) => t.type)).toEqual([
      "math_block",
      "paragraph",
      "math_block",
    ]);
    expect(mathAfterExtra.tokens?.[2]).toMatchObject({ type: "math_block", math: "y" });

    // 2. 尾部按真实列数进入缩进代码块（`$$` 位于列 6：4 空格 / `\t  ` 为代码，单独 `\t` 仅 2 列仍为段落）及跨行 codespan
    const code4Spaces = compileToTokens(">\t$$\n>\tx\n>\t$$    code\n")
      .tokens[0] as BlockquoteToken;
    expect(code4Spaces.tokens?.[1]).toMatchObject({ type: "code_block", code: "code" });

    const codeTabAtCol6 = compileToTokens(">\t$$\n>\tx\n>\t$$\t  code\n")
      .tokens[0] as BlockquoteToken;
    expect(codeTabAtCol6.tokens?.[1]).toMatchObject({ type: "code_block", code: "code" });

    const paraShortTabAtCol6 = compileToTokens(">\t$$\n>\tx\n>\t$$\tcode\n")
      .tokens[0] as BlockquoteToken;
    expect(paraShortTabAtCol6.tokens?.[1]).toMatchObject({
      type: "paragraph",
      text: "\tcode",
    });

    const codespanTailHtml = renderStaticHtml(">\t$$\n>\tx\n>\t$$`code\n>\t  bar`\n", {
      includeMarkers: false,
    }).html;
    const plainCodespanTailHtml = renderStaticHtml("> $$\n> x\n> $$`code\n>   bar`\n", {
      includeMarkers: false,
    }).html;
    expect(codespanTailHtml).toContain("<code>code   bar</code>");
    expect(codespanTailHtml).toBe(plainCodespanTailHtml);

    // 3. 嵌套作用域：双层引文、directive 容器内部及 list_item 内均保持严格对齐，且 4+ 列闭合行仍拒收
    const nestedQuoteMath = compileToTokens(">>\t$$\n>>\tx\n>>\t$$extra\n>>\t$$\n")
      .tokens[0] as BlockquoteToken;
    const innerBq = nestedQuoteMath.tokens?.[0] as BlockquoteToken;
    expect(innerBq.tokens?.map((t) => t.type)).toEqual(["math_block", "paragraph"]);
    expect(innerBq.tokens?.[1]).toMatchObject({
      type: "paragraph",
      raw: "extra\n$$",
      text: "extra\n$$",
    });

    const nestedDirectiveMath = compileToTokens(
      ">\t:::tip t\n>\t$$\n>\tx\n>\t$$extra\n>\t$$\n>\t:::\n",
    ).tokens[0] as BlockquoteToken;
    const callout = nestedDirectiveMath.tokens?.[0] as CalloutToken;
    expect(callout.tokens?.map((t) => t.type)).toEqual(["math_block", "paragraph"]);
    expect(callout.tokens?.[1]).toMatchObject({
      type: "paragraph",
      raw: "extra\n$$",
      text: "extra\n$$",
    });

    const listItemMath = compileToTokens(">\t- item\n>\n>\t  $$\n>\t  x\n>\t  $$extra\n>\t  $$\n")
      .tokens[0] as BlockquoteToken;
    const listItem = (listItemMath.tokens?.[0] as ListToken | undefined)?.items[0]!;
    expect(listItem.tokens?.map((t) => t.type)).toEqual(["paragraph", "math_block", "paragraph"]);
    expect(listItem.tokens?.[2]).toMatchObject({
      type: "paragraph",
      raw: "extra\n$$",
      text: "extra\n$$",
    });

    expect(renderStaticHtml(">\t$$\n>\tx\n>\t  $$extra\n", { includeMarkers: false }).html).toBe(
      "<blockquote>\n<p>$$\nx\n$$extra</p>\n</blockquote>\n",
    );
  });

  it("闭合行内余部触发 list 时在 $$ / ::: × > / >\\t / > \\t × -/*/+ / 有序 × 0/1/2 空格下与普通引文结构/DOM 一致且 raw 映回作者文本", () => {
    const extensions = [
      { name: "math", open: "$$\nx\n$$", firstType: "math_block" },
      { name: "directive", open: ":::tip t\nbody\n:::", firstType: "callout" },
    ] as const;

    const listShapes = [
      {
        tail: (p: string) => `- item\n${p}- item2`,
        ordered: false,
        expectedItem0Raw: "- item\n",
        expectedRestPrefix: "",
      },
      {
        tail: (p: string) => `* item\n${p}* item2`,
        ordered: false,
        expectedItem0Raw: "* item\n",
        expectedRestPrefix: "",
      },
      {
        tail: (p: string) => `+ item\n${p}+ item2`,
        ordered: false,
        expectedItem0Raw: "+ item\n",
        expectedRestPrefix: "",
      },
      {
        tail: (p: string) => `1. item\n${p}2. item2`,
        ordered: true,
        expectedItem0Raw: "1. item\n",
        expectedRestPrefix: "",
      },
      {
        tail: (p: string) => `1) item\n${p}2) item2`,
        ordered: true,
        expectedItem0Raw: "1) item\n",
        expectedRestPrefix: "",
      },
      {
        tail: (p: string) => ` - item\n${p}- item2`,
        ordered: false,
        expectedItem0Raw: " - item\n",
        expectedRestPrefix: "",
      },
      {
        tail: (p: string) => `  - item\n${p}- item2`,
        ordered: false,
        expectedItem0Raw: "  - item\n",
        expectedRestPrefix: "",
      },
      {
        tail: (p: string) => `- item\n${p}\n${p}- item2`,
        ordered: false,
        expectedItem0Raw: null,
        expectedRestPrefix: "",
      },
    ] as const;

    for (const ext of extensions) {
      for (const shape of listShapes) {
        const plainPrefix = "> ";
        const plainMd = `${ext.open
          .split("\n")
          .map((l) => `${plainPrefix}${l}`)
          .join("\n")}${shape.tail(plainPrefix)}\n`;
        const plainHtml = normalizeStructuralHtml(
          renderStaticHtml(plainMd, { includeMarkers: false }).html,
        );
        const plainBq = compileToTokens(plainMd).tokens[0] as BlockquoteToken;
        const plainList = plainBq.tokens?.[1] as ListToken;
        expect(plainBq.tokens?.map((t) => t.type)).toEqual([ext.firstType, "list"]);
        expect(plainList.ordered).toBe(shape.ordered);
        expect(plainList.items).toHaveLength(2);

        for (const prefix of [">\t", "> \t"] as const) {
          const md = `${ext.open
            .split("\n")
            .map((l) => `${prefix}${l}`)
            .join("\n")}${shape.tail(prefix)}\n`;
          const html = normalizeStructuralHtml(
            renderStaticHtml(md, { includeMarkers: false }).html,
          );
          expect(html).toBe(plainHtml);

          const bq = compileToTokens(md).tokens[0] as BlockquoteToken;
          expect(bq.tokens?.map((t) => t.type)).toEqual([ext.firstType, "list"]);
          const list = bq.tokens?.[1] as ListToken;
          expect(list.ordered).toBe(shape.ordered);
          expect(list.items).toHaveLength(2);
          const expectedTabPrefix = prefix === "> \t" ? "\t" : "";
          const expectedItem0Raw = shape.expectedItem0Raw ?? `- item\n${expectedTabPrefix}\n`;
          expect(list.items[0]?.raw).toBe(expectedItem0Raw);
          expect(list.items[1]?.raw).toBe(
            `${expectedTabPrefix}${shape.tail("").split("\n").at(-1)!}`,
          );
          expect(list.raw).toBe(`${list.items[0]!.raw}${list.items[1]!.raw}`);
        }
      }
    }
  });

  it("闭合行内余部 list 支持混合前缀、基线 3、lazy/显式续行、真实缩进子项、代码与未消费后续块", () => {
    // 1. 混合前缀续行按实际列对齐，各 item.raw 保留各自作者文本
    const mixedMd =
      [
        ">\t$$",
        ">\tx",
        ">\t$$- item",
        "> \t- item2",
        ">   - item3",
        ">  - item4",
        "> - item5",
      ].join("\n") + "\n";
    const mixedPlainMd =
      ["> $$", "> x", "> $$- item", "> - item2", "> - item3", "> - item4", "> - item5"].join("\n") +
      "\n";
    expect(renderStaticHtml(mixedMd, { includeMarkers: false }).html).toBe(
      renderStaticHtml(mixedPlainMd, { includeMarkers: false }).html,
    );
    const mixedList = (compileToTokens(mixedMd).tokens[0] as BlockquoteToken)
      .tokens?.[1] as ListToken;
    expect(mixedList.items.map((i) => i.raw)).toEqual([
      "- item\n",
      "\t- item2\n",
      "  - item3\n",
      " - item4\n",
      "- item5",
    ]);

    // 2. `>TAB` 后闭合前有 1 个实空格时基线为 3（+1 列同级，+2 列才进真实子项）
    const baseline3Sibling = compileToTokens(">\t $$\n>\t x\n>\t $$- item\n>\t  - sub\n")
      .tokens[0] as BlockquoteToken;
    const baseline3SiblingList = baseline3Sibling.tokens?.[1] as ListToken;
    expect(baseline3SiblingList.items).toHaveLength(2);
    expect(baseline3SiblingList.items.map((i) => i.raw)).toEqual(["- item\n", "  - sub"]);

    const baseline3Nested = compileToTokens(">\t $$\n>\t x\n>\t $$- item\n>\t   - sub\n")
      .tokens[0] as BlockquoteToken;
    const baseline3NestedList = baseline3Nested.tokens?.[1] as ListToken;
    expect(baseline3NestedList.items).toHaveLength(1);
    expect(baseline3NestedList.items[0]?.raw).toBe("- item\n   - sub");
    expect(baseline3NestedList.items[0]?.tokens?.map((t) => t.type)).toEqual(["text", "list"]);

    // 3. 真实缩进子项与列表内围栏/缩进代码块（保留真实 Tab）及后续标题/段落/公式
    for (const prefix of [">\t", "> \t"] as const) {
      const subMd = `${prefix}$$\n${prefix}x\n${prefix}$$- item\n${prefix}  - sub\n`;
      const subPlainMd = "> $$\n> x\n> $$- item\n>   - sub\n";
      expect(normalizeStructuralHtml(renderStaticHtml(subMd, { includeMarkers: false }).html)).toBe(
        normalizeStructuralHtml(renderStaticHtml(subPlainMd, { includeMarkers: false }).html),
      );
      const subList = (compileToTokens(subMd).tokens[0] as BlockquoteToken)
        .tokens?.[1] as ListToken;
      expect(subList.items).toHaveLength(1);
      expect(subList.items[0]?.tokens?.map((t) => t.type)).toEqual(["text", "list"]);
      expect(subList.items[0]?.raw).toBe(
        prefix === "> \t" ? "- item\n\t  - sub" : "- item\n  - sub",
      );

      const fencedInListMd = `${prefix}$$\n${prefix}x\n${prefix}$$- item\n${prefix}  \`\`\`ts\n${prefix}  a\tb\n${prefix}  \`\`\`\n`;
      const fencedPlainMd = "> $$\n> x\n> $$- item\n>   ```ts\n>   a\tb\n>   ```\n";
      expect(renderStaticHtml(fencedInListMd, { includeMarkers: false }).html).toBe(
        renderStaticHtml(fencedPlainMd, { includeMarkers: false }).html,
      );
      const fencedList = (compileToTokens(fencedInListMd).tokens[0] as BlockquoteToken)
        .tokens?.[1] as ListToken;
      expect(fencedList.items[0]?.raw).toBe(
        prefix === "> \t"
          ? "- item\n\t  ```ts\n\t  a\tb\n\t  ```"
          : "- item\n  ```ts\n  a\tb\n  ```",
      );
    }

    const indentedCodeListMd = ">\t$$\n>\tx\n>\t$$- item\n>\n>\t      a\tb\n";
    const indentedCodePlainMd = "> $$\n> x\n> $$- item\n>\n>       a\tb\n";
    expect(renderStaticHtml(indentedCodeListMd, { includeMarkers: false }).html).toBe(
      renderStaticHtml(indentedCodePlainMd, { includeMarkers: false }).html,
    );
    const indentedCodeList = (compileToTokens(indentedCodeListMd).tokens[0] as BlockquoteToken)
      .tokens?.[1] as ListToken;
    expect(indentedCodeList.items[0]?.raw).toBe("- item\n\n      a\tb");

    // 4. lazy 续行与引文继续（初次 list 与 tokenizeTabBlockquote 继续保持一致，与同前缀无扩展 Tab 列表一致）
    const lazyThenQuoteMd = ">\t$$\n>\tx\n>\t$$- item\n  lazy\n>\t- item2\n";
    const lazyThenQuoteNoExtMd = ">\t- item\n  lazy\n>\t- item2\n";
    const lazyThenQuoteHtml = renderStaticHtml(lazyThenQuoteMd, { includeMarkers: false }).html;
    const lazyThenQuoteNoExtHtml = renderStaticHtml(lazyThenQuoteNoExtMd, {
      includeMarkers: false,
    }).html;
    expect(lazyThenQuoteHtml).toContain("<ul>\n<li>item\nlazy</li>\n<li>item2</li>\n</ul>");
    expect(lazyThenQuoteNoExtHtml).toContain("<ul>\n<li>item\nlazy</li>\n<li>item2</li>\n</ul>");
    const lazyThenQuoteList = (compileToTokens(lazyThenQuoteMd).tokens[0] as BlockquoteToken)
      .tokens?.[1] as ListToken;
    expect(lazyThenQuoteList.items.map((i) => i.raw)).toEqual(["- item\n  lazy\n", "- item2"]);

    const lazyTailOnlyMd = ">\t$$\n>\tx\n>\t$$- item\n  lazy\n";
    const lazyTailOnlyPlainMd = "> $$\n> x\n> $$- item\n  lazy\n";
    expect(renderStaticHtml(lazyTailOnlyMd, { includeMarkers: false }).html).toBe(
      renderStaticHtml(lazyTailOnlyPlainMd, { includeMarkers: false }).html,
    );

    const lazyListBreak = compileToTokens(">\t$$\n>\tx\n>\t$$- item\n- item2\n");
    expect(lazyListBreak.tokens).toHaveLength(2);
    expect((lazyListBreak.tokens[0] as BlockquoteToken).tokens?.map((t) => t.type)).toEqual([
      "math_block",
      "list",
    ]);
    expect(lazyListBreak.tokens[1]).toMatchObject({ type: "list", raw: "- item2\n" });

    // 5. 未消费的后续标题、段落与第二个扩展从原 src 准确切片
    const trailingHeadingBq = compileToTokens(">\t$$\n>\tx\n>\t$$- item\n>\t- item2\n>\t# head\n")
      .tokens[0] as BlockquoteToken;
    expect(trailingHeadingBq.tokens?.map((t) => t.type)).toEqual(["math_block", "list", "heading"]);
    expect(trailingHeadingBq.tokens?.[2]).toMatchObject({ type: "heading", text: "head" });

    const trailingMathBq = compileToTokens(
      ">\t$$\n>\tx\n>\t$$- item\n>\t- item2\n>\n>\t$$\n>\ty\n>\t$$\n",
    ).tokens[0] as BlockquoteToken;
    expect(trailingMathBq.tokens?.map((t) => t.type)).toEqual(["math_block", "list", "math_block"]);
    expect(trailingMathBq.tokens?.[2]).toMatchObject({ type: "math_block", math: "y" });
  });

  it("闭合行同线开启多行缩进代码、0/3列围栏、嵌套引文与跨行 codespan 在 $$ / ::: × >\\t / > \\t 下与普通引文一致且后续块保持原列", () => {
    const extensions = [
      { name: "math", open: "$$\nx\n$$", firstType: "math_block" },
      { name: "directive", open: ":::tip t\nbody\n:::", firstType: "callout" },
    ] as const;

    for (const ext of extensions) {
      // 1. 多行缩进代码块：4 列续行（code\nmore）、6 列续行（code\n  more）、真实 Tab 与不足 4 列后续段落
      for (const prefix of [">\t", "> \t"] as const) {
        const indented4Plain = quotePrefixedBlock(ext.open, "> ", "    code\n>     more\n");
        const indented4Tab = quotePrefixedBlock(ext.open, prefix, `    code\n${prefix}    more\n`);
        expect(renderStaticHtml(indented4Tab, { includeMarkers: false }).html).toBe(
          renderStaticHtml(indented4Plain, { includeMarkers: false }).html,
        );
        const indented4Bq = compileToTokens(indented4Tab).tokens[0] as BlockquoteToken;
        expect(indented4Bq.tokens?.[1]).toMatchObject({
          type: "code_block",
          code: "code\nmore",
        });

        const indented6Plain = quotePrefixedBlock(ext.open, "> ", "    code\n>       more\n");
        const indented6Tab = quotePrefixedBlock(
          ext.open,
          prefix,
          `    code\n${prefix}      more\n`,
        );
        expect(renderStaticHtml(indented6Tab, { includeMarkers: false }).html).toBe(
          renderStaticHtml(indented6Plain, { includeMarkers: false }).html,
        );
        const indented6Bq = compileToTokens(indented6Tab).tokens[0] as BlockquoteToken;
        expect(indented6Bq.tokens?.[1]).toMatchObject({
          type: "code_block",
          code: "code\n  more",
        });

        // 真实 Tab：续行 `\tmore` 恰好 4 列剥完；`    \tmore` 保留正文中真实 `\t`；`  \tmore` 在 col 4 展开为 4 列
        const realTabExact = quotePrefixedBlock(ext.open, prefix, `    code\n${prefix}\tmore\n`);
        expect(
          (compileToTokens(realTabExact).tokens[0] as BlockquoteToken).tokens?.[1],
        ).toMatchObject({
          type: "code_block",
          code: "code\nmore",
        });

        const realTabPreserved = quotePrefixedBlock(
          ext.open,
          prefix,
          `    code\n${prefix}    \tmore\n`,
        );
        expect(
          (compileToTokens(realTabPreserved).tokens[0] as BlockquoteToken).tokens?.[1],
        ).toMatchObject({
          type: "code_block",
          code: "code\n\tmore",
        });

        const mixedSpaceTab = quotePrefixedBlock(ext.open, prefix, `    code\n${prefix}  \tmore\n`);
        expect(
          (compileToTokens(mixedSpaceTab).tokens[0] as BlockquoteToken).tokens?.[1],
        ).toMatchObject({
          type: "code_block",
          code: "code\nmore",
        });

        // 真实额外缩进 + 后续不足 4 列的段落（`> para` / `>\t para` 均输出 `<p>para</p>`）
        const trailingParaPlain = quotePrefixedBlock(
          ext.open,
          "> ",
          "    code\n>       more\n> para\n",
        );
        const trailingParaMd = quotePrefixedBlock(
          ext.open,
          prefix,
          `    code\n${prefix}      more\n${prefix} para\n`,
        );
        expect(renderStaticHtml(trailingParaMd, { includeMarkers: false }).html).toBe(
          renderStaticHtml(trailingParaPlain, { includeMarkers: false }).html,
        );
        const trailingParaBq = compileToTokens(trailingParaMd).tokens[0] as BlockquoteToken;
        expect(trailingParaBq.tokens?.map((t) => t.type)).toEqual([
          ext.firstType,
          "code_block",
          "paragraph",
        ]);
        expect(trailingParaBq.tokens?.[1]).toMatchObject({
          type: "code_block",
          code: "code\n  more\n",
        });
        expect(trailingParaBq.tokens?.[2]).toMatchObject({
          type: "paragraph",
          text: prefix === "> \t" ? "\t para" : " para",
        });
        expect(renderStaticHtml(trailingParaMd, { includeMarkers: false }).html).toContain(
          "<p>para</p>",
        );
      }

      // 闭合定界符前再带 1 实空格（基线 3）：续行 1+4 实空格得 code\nmore，
      // 后续 `>\t \tpara` 相对基线 3 在 col 5->8 仅 3 列而断开首个代码块，并作为后续独立块按原列（col 2->8 共 6 列）进入第二个代码块 `"  para"`；
      // 真正不足 4 列的 `>\t para`（3 列）则正常成为段落。
      const extraIndentCodeMd = quotePrefixedBlock(
        ext.open,
        ">\t ",
        "    code\n>\t     more\n>\t \tpara\n",
      );
      const extraIndentCodeBq = compileToTokens(extraIndentCodeMd).tokens[0] as BlockquoteToken;
      expect(extraIndentCodeBq.tokens?.map((t) => t.type)).toEqual([
        ext.firstType,
        "code_block",
        "code_block",
      ]);
      expect(extraIndentCodeBq.tokens?.[1]).toMatchObject({
        type: "code_block",
        code: "code\nmore\n",
      });
      expect(extraIndentCodeBq.tokens?.[2]).toMatchObject({
        type: "code_block",
        code: "  para",
      });

      const extraIndentThenParaMd = quotePrefixedBlock(
        ext.open,
        ">\t ",
        "    code\n>\t     more\n>\t para\n",
      );
      const extraIndentThenParaBq = compileToTokens(extraIndentThenParaMd)
        .tokens[0] as BlockquoteToken;
      expect(extraIndentThenParaBq.tokens?.map((t) => t.type)).toEqual([
        ext.firstType,
        "code_block",
        "paragraph",
      ]);
      expect(extraIndentThenParaBq.tokens?.[1]).toMatchObject({
        type: "code_block",
        code: "code\nmore\n",
      });
      expect(renderStaticHtml(extraIndentThenParaMd, { includeMarkers: false }).html).toContain(
        "<p>para</p>",
      );

      // 2. 0 列与 3 列同线围栏代码块（含真实 Tab、闭合、后续段落与后续嵌套引文）
      for (const prefix of [">\t", "> \t"] as const) {
        const fence0Plain = quotePrefixedBlock(ext.open, "> ", "```\n>   code\n> ```\n> after\n");
        const fence0Tab = quotePrefixedBlock(
          ext.open,
          prefix,
          `\`\`\`\n${prefix}  code\n${prefix}\`\`\`\n${prefix}after\n`,
        );
        expect(renderStaticHtml(fence0Tab, { includeMarkers: false }).html).toBe(
          renderStaticHtml(fence0Plain, { includeMarkers: false }).html,
        );
        const fence0Bq = compileToTokens(fence0Tab).tokens[0] as BlockquoteToken;
        expect(fence0Bq.tokens?.map((t) => t.type)).toEqual([
          ext.firstType,
          "code_block",
          "paragraph",
        ]);
        expect(fence0Bq.tokens?.[1]).toMatchObject({ type: "code_block", code: "  code" });
        expect(renderStaticHtml(fence0Tab, { includeMarkers: false }).html).toContain(
          "<p>after</p>",
        );

        const fence3Plain = quotePrefixedBlock(
          ext.open,
          "> ",
          "   ```\n>    code\n>    ```\n> > nested\n",
        );
        const fence3Tab = quotePrefixedBlock(
          ext.open,
          prefix,
          `   \`\`\`\n${prefix}   code\n${prefix}   \`\`\`\n${prefix}> nested\n`,
        );
        expect(renderStaticHtml(fence3Tab, { includeMarkers: false }).html).toBe(
          renderStaticHtml(fence3Plain, { includeMarkers: false }).html,
        );
        const fence3Bq = compileToTokens(fence3Tab).tokens[0] as BlockquoteToken;
        expect(fence3Bq.tokens?.map((t) => t.type)).toEqual([
          ext.firstType,
          "code_block",
          "blockquote",
        ]);
        expect(fence3Bq.tokens?.[1]).toMatchObject({ type: "code_block", code: "code" });
        expect((fence3Bq.tokens?.[2] as BlockquoteToken | undefined)?.tokens?.[0]).toMatchObject({
          type: "paragraph",
          text: "nested",
        });

        // 3 列围栏内真实 Tab（`\tcode` 在 col 4 展开后剥 3 列余 1 空格；4 列空格+``` 不应提前闭合）
        const fence3TabBodyMd = quotePrefixedBlock(
          ext.open,
          prefix,
          `   \`\`\`\n${prefix}\tcode\n${prefix}    \`\`\`\n${prefix}   \`\`\`\n`,
        );
        const fence3TabBodyBq = compileToTokens(fence3TabBodyMd).tokens[0] as BlockquoteToken;
        expect(fence3TabBodyBq.tokens?.map((t) => t.type)).toEqual([ext.firstType, "code_block"]);
        expect(fence3TabBodyBq.tokens?.[1]).toMatchObject({
          type: "code_block",
          code: " code\n ```",
        });
      }

      // 3. 嵌套 blockquote：同线 `   > nested` 接 `   > more` 保持为单个嵌套块（而非第二行退化成字面 `> more`），
      // 嵌套块内部空行 `   >` 也保持两段同属该嵌套块
      for (const prefix of [">\t", "> \t"] as const) {
        const nestedPlain = quotePrefixedBlock(
          ext.open,
          "> ",
          "   > nested\n>    > more\n>    >\n>    > para2\n",
        );
        const nestedTab = quotePrefixedBlock(
          ext.open,
          prefix,
          `   > nested\n${prefix}   > more\n${prefix}   >\n${prefix}   > para2\n`,
        );
        expect(renderStaticHtml(nestedTab, { includeMarkers: false }).html).toBe(
          renderStaticHtml(nestedPlain, { includeMarkers: false }).html,
        );
        const nestedOuter = compileToTokens(nestedTab).tokens[0] as BlockquoteToken;
        expect(nestedOuter.tokens?.map((t) => t.type)).toEqual([ext.firstType, "blockquote"]);
        const nestedInner = nestedOuter.tokens?.[1] as BlockquoteToken;
        expect(nestedInner.tokens?.map((t) => t.type)).toEqual(["paragraph", "paragraph"]);
        expect(nestedInner.tokens?.[0]).toMatchObject({ type: "paragraph", text: "nested\nmore" });
        expect(nestedInner.tokens?.[1]).toMatchObject({ type: "paragraph", text: "para2" });
      }

      // 嵌套 blockquote 结束后，后续独立块仍按原 `>\t` 列解析（`>\t  code_after` 为 4 列缩进代码）
      const nestedThenCodeMd = quotePrefixedBlock(
        ext.open,
        ">\t",
        "   > nested\n>\t   > more\n>\n>\t  code_after\n",
      );
      const nestedThenCodeBq = compileToTokens(nestedThenCodeMd).tokens[0] as BlockquoteToken;
      expect(nestedThenCodeBq.tokens?.map((t) => t.type)).toEqual([
        ext.firstType,
        "blockquote",
        "code_block",
      ]);
      expect(nestedThenCodeBq.tokens?.[2]).toMatchObject({
        type: "code_block",
        code: "code_after",
      });

      // 4. 同线段落跨行 codespan：``a `one`` + 5 实空格 + ``two` `` 保持 6 空格（非 8 空格）
      for (const prefix of [">\t", "> \t"] as const) {
        const codespanPlain = quotePrefixedBlock(ext.open, "> ", "a `one\n>      two`\n");
        const codespanTab = quotePrefixedBlock(ext.open, prefix, `a \`one\n${prefix}     two\`\n`);
        const plainHtml = renderStaticHtml(codespanPlain, { includeMarkers: false }).html;
        const tabHtml = renderStaticHtml(codespanTab, { includeMarkers: false }).html;
        expect(tabHtml).toContain("<code>one      two</code>");
        expect(tabHtml).toBe(plainHtml);
      }

      // codespan 内真实 Tab（保留作者 Tab）与懒续行混合
      const codespanRealTabMd = quotePrefixedBlock(ext.open, ">\t", "a `one\n>\t\ttwo`\n");
      expect(renderStaticHtml(codespanRealTabMd, { includeMarkers: false }).html).toContain(
        "<code>one \ttwo</code>",
      );
      const codespanLazyMd = quotePrefixedBlock(ext.open, ">\t", "a `one\n>\t     two\n  three`\n");
      expect(renderStaticHtml(codespanLazyMd, { includeMarkers: false }).html).toContain(
        "<code>one      two   three</code>",
      );

      // 5. 同线 Setext 标题、GFM 表格与双层 `>>\t` 嵌套作用域
      const lheadingTabMd = quotePrefixedBlock(ext.open, ">\t", "title\n>\t   ===\n");
      expect(renderStaticHtml(lheadingTabMd, { includeMarkers: false }).html).toContain(
        ">title</h1>",
      );
      const tablePlainMd = quotePrefixedBlock(
        ext.open,
        "> ",
        "   | a | b |\n>    | - | - |\n>    | 1 | 2 |\n",
      );
      const tableTabMd = quotePrefixedBlock(
        ext.open,
        ">\t",
        "   | a | b |\n>\t   | - | - |\n>\t   | 1 | 2 |\n",
      );
      expect(renderStaticHtml(tableTabMd, { includeMarkers: false }).html).toBe(
        renderStaticHtml(tablePlainMd, { includeMarkers: false }).html,
      );
    }

    const doubleQuoteFenceMd = ">>\t$$\n>>\tx\n>>\t$$   ```\n>>\t   code\n>>\t   ```\n";
    const doubleQuoteOuter = compileToTokens(doubleQuoteFenceMd).tokens[0] as BlockquoteToken;
    const doubleQuoteInner = doubleQuoteOuter.tokens?.[0] as BlockquoteToken;
    expect(doubleQuoteInner.tokens?.map((t) => t.type)).toEqual(["math_block", "code_block"]);
    expect(doubleQuoteInner.tokens?.[1]).toMatchObject({ type: "code_block", code: "code" });

    // 顶层与普通引文不回归
    expect(renderStaticHtml("$$\nx\n$$    code\n    more\n", { includeMarkers: false }).html).toBe(
      renderStaticHtml("$$\nx\n$$\n\n    code\n    more\n", { includeMarkers: false }).html,
    );
    expect(
      stripHljsPreserveWhitespace(
        renderStaticHtml("> $$\n> x\n> $$    code\n>     more\n", { includeMarkers: false }).html,
      ),
    ).toContain("<pre><code>code\nmore</code></pre>");
  });

  it("$$ / ::: 同线 1–3 空格 Setext 标题只修剪 inline 边界并保持文本/导出/outline 一致", () => {
    for (const ext of [
      { open: "$$\nx\n$$", firstType: "math_block" },
      { open: ":::tip\nx\n:::", firstType: "callout" },
    ] as const) {
      for (const prefix of [">\t", "> \t"] as const) {
        for (const spaces of [" ", "  ", "   "] as const) {
          const plainMd = quotePrefixedBlock(ext.open, "> ", `${spaces}Title\n> ${spaces}=====\n`);
          const tabMd = quotePrefixedBlock(
            ext.open,
            prefix,
            `${spaces}Title\n${prefix}${spaces}=====\n`,
          );

          const tabBq = compileToTokens(tabMd).tokens[0] as BlockquoteToken;
          expect(tabBq.tokens?.map((t) => t.type)).toEqual([ext.firstType, "heading"]);
          const heading = tabBq.tokens?.[1] as HeadingToken;
          expect(heading.text).toBe("Title");
          expect(heading.id).toBe("title");
          expect(heading.tokens).toEqual([{ type: "text", raw: "Title", text: "Title" }]);
          expect(heading.raw).toBe(
            `${spaces}Title\n${prefix === "> \t" ? "\t" : ""}${spaces}=====`,
          );

          const plainHtml = renderStaticHtml(plainMd, { includeMarkers: false }).html;
          const tabHtml = renderStaticHtml(tabMd, { includeMarkers: false }).html;
          expect(tabHtml).toBe(plainHtml);
          expect(tabHtml).toContain('<h1 id="title" data-heading-text="Title">Title</h1>');
        }
      }

      // 保持内部真实换行与跨行行内代码内容，同时修剪 Setext 外边界空白；普通段落不被 trim
      const multilineCodeMd = quotePrefixedBlock(
        ext.open,
        ">\t",
        "  a `code\n>\t  b`  \n>\t  =====\n",
      );
      const multilineCodeHeading = (compileToTokens(multilineCodeMd).tokens[0] as BlockquoteToken)
        .tokens?.[1] as HeadingToken;
      expect(multilineCodeHeading.text).toBe("a `code\n  b`");
      expect(multilineCodeHeading.tokens).toEqual([
        { type: "text", raw: "a ", text: "a " },
        { type: "inline_code", raw: "`code\n  b`", code: "code   b" },
      ]);
      expect(renderStaticHtml(multilineCodeMd, { includeMarkers: false }).html).toContain(
        '<h1 id="a-code-b" data-heading-text="a `code\n  b`">a <code>code   b</code></h1>',
      );

      const multilineBreakMd = quotePrefixedBlock(ext.open, ">\t", "  a\\\n>\t  b  \n>\t  =====\n");
      const multilineBreakHeading = (compileToTokens(multilineBreakMd).tokens[0] as BlockquoteToken)
        .tokens?.[1] as HeadingToken;
      expect(multilineBreakHeading.tokens).toEqual([
        { type: "text", raw: "a", text: "a" },
        { type: "br", raw: "\\\n" },
        { type: "text", raw: "  b", text: "b" },
      ]);
      expect(renderStaticHtml(multilineBreakMd, { includeMarkers: false }).html).toContain(
        '<h1 id="a-b" data-heading-text="a\\\n  b">a<br />b</h1>',
      );

      // 普通段落不误 trim 前导空格
      const plainParaMd = quotePrefixedBlock(ext.open, ">\t", "  para\n");
      const plainPara = (compileToTokens(plainParaMd).tokens[0] as BlockquoteToken)
        .tokens?.[1] as ParagraphToken;
      expect(plainPara.text).toBe("  para");
    }
  });

  it("同线恢复缩进/围栏代码、GFM table 与 HTML 块的公开 raw 映回作者 rawRest 且保留后续块与 text", () => {
    for (const ext of [
      { open: "$$\nx\n$$", firstType: "math_block" },
      { open: ":::tip\nx\n:::", firstType: "callout" },
    ] as const) {
      for (const prefix of [">\t", "> \t"] as const) {
        const contPrefix = prefix === "> \t" ? "\t" : "";

        // 1. 缩进代码块：续行无合成空格、保留真实 Tab，且末尾空白裁剪与后续标题只出现一次
        const indentedMd = quotePrefixedBlock(
          ext.open,
          prefix,
          `    code\n${prefix}      more\n${prefix}# after\n`,
        );
        const indentedBq = compileToTokens(indentedMd).tokens[0] as BlockquoteToken;
        expect(indentedBq.tokens?.map((t) => t.type)).toEqual([
          ext.firstType,
          "code_block",
          "heading",
        ]);
        expect(indentedBq.tokens?.[1] as CodeBlockToken).toMatchObject({
          type: "code_block",
          raw: `    code\n${contPrefix}      more\n`,
          code: "code\n  more\n",
        });
        expect(indentedBq.tokens?.[2] as HeadingToken).toMatchObject({
          type: "heading",
          text: "after",
        });

        const indentedRtrimMd = quotePrefixedBlock(
          ext.open,
          prefix,
          `    code\n${prefix}\n${prefix}# after\n`,
        );
        const indentedRtrimBq = compileToTokens(indentedRtrimMd).tokens[0] as BlockquoteToken;
        expect(indentedRtrimBq.tokens?.map((t) => t.type)).toEqual([
          ext.firstType,
          "code_block",
          "heading",
        ]);
        expect(indentedRtrimBq.tokens?.[1]).toMatchObject({
          type: "code_block",
          raw: "    code",
        });

        // 2. 围栏代码块（闭合 + 未闭合）：续行/闭合行还原作者 rawRest，后续标题只出现一次
        //    相邻后续块时块尾换行由 marked `space` 合并追加，raw 保留该行尾以与普通引文基线逐字一致
        const fencedClosedMd = quotePrefixedBlock(
          ext.open,
          prefix,
          `   \`\`\`\n${prefix}   code\n${prefix}   \`\`\`\n${prefix}# after\n`,
        );
        const fencedClosedBq = compileToTokens(fencedClosedMd).tokens[0] as BlockquoteToken;
        expect(fencedClosedBq.tokens?.map((t) => t.type)).toEqual([
          ext.firstType,
          "code_block",
          "heading",
        ]);
        expect(fencedClosedBq.tokens?.[1] as CodeBlockToken).toMatchObject({
          type: "code_block",
          raw: `   \`\`\`\n${contPrefix}   code\n${contPrefix}   \`\`\`\n`,
          code: "code",
        });

        const fencedUnclosedMd = quotePrefixedBlock(
          ext.open,
          prefix,
          `   \`\`\`\n${prefix}   code\n`,
        );
        const fencedUnclosedBq = compileToTokens(fencedUnclosedMd).tokens[0] as BlockquoteToken;
        expect(fencedUnclosedBq.tokens?.[1]).toMatchObject({
          type: "code_block",
          raw: `   \`\`\`\n${contPrefix}   code`,
        });

        // 3. GFM table：公开 raw 映回 rawRest，后续标题只出现一次，导出 HTML 一致
        const tableMd = quotePrefixedBlock(
          ext.open,
          prefix,
          `| a | b |\n${prefix}| - | - |\n${prefix}| 1 | 2 |\n${prefix}# after\n`,
        );
        const tablePlainMd = quotePrefixedBlock(
          ext.open,
          "> ",
          "| a | b |\n> | - | - |\n> | 1 | 2 |\n> # after\n",
        );
        const tableBq = compileToTokens(tableMd).tokens[0] as BlockquoteToken;
        expect(tableBq.tokens?.map((t) => t.type)).toEqual([ext.firstType, "table", "heading"]);
        expect(tableBq.tokens?.[1] as TableToken).toMatchObject({
          type: "table",
          raw: `| a | b |\n${contPrefix}| - | - |\n${contPrefix}| 1 | 2 |\n`,
        });
        expect(renderStaticHtml(tableMd, { includeMarkers: false }).html).toBe(
          renderStaticHtml(tablePlainMd, { includeMarkers: false }).html,
        );

        // 4. HTML 块：公开 raw 保留作者真实 Tab，t.text 与 HTML 导出保持逐字不变
        const htmlMd = quotePrefixedBlock(
          ext.open,
          prefix,
          `<div>\n${prefix}\ta\n${prefix}</div>\n${prefix}\n${prefix}# after\n`,
        );
        const htmlBq = compileToTokens(htmlMd).tokens[0] as BlockquoteToken;
        expect(htmlBq.tokens?.map((t) => t.type)).toEqual([ext.firstType, "html_block", "heading"]);
        expect(htmlBq.tokens?.[1] as HtmlBlockToken).toMatchObject({
          type: "html_block",
          raw: `<div>\n${contPrefix}\ta\n${contPrefix}</div>`,
          text: "<div>\n    a\n</div>",
        });
        const renderedHtml = renderStaticHtml(htmlMd, { includeMarkers: false }).html;
        expect(renderedHtml).toContain("<div>\n    a\n</div>");
        expect(renderedHtml.match(/<h1 id="after"/g)).toHaveLength(1);
      }
    }
  });

  it("同线恢复列表之后的同 chunk 后续块公开 raw 映回作者源码，与普通引文基线逐字一致", () => {
    interface RawBlock {
      readonly type: string;
      readonly raw: string;
    }
    interface RawCase {
      readonly name: string;
      readonly body: readonly string[];
      /** `>\t` 前缀（与普通 `> ` 引文基线逐字一致）应产出的后续块类型与公开 raw。 */
      readonly expected: readonly RawBlock[];
      /** `> \t` 前缀：作者 `rawRest` 保留续行真实 Tab，每行行首多一个 `\t`。 */
      readonly expectedWithTab: readonly RawBlock[];
      /**
       * 仅当 Tab 前缀不改变可见文本时（heading/fence/table/paragraph 等）校验 HTML 与 `> ` 基线相等。
       * HTML 块与缩进代码块的 `text` 本就按 expanded 列展开（既有行为，不在本修复范围），
       * 因此只校验它们的 `.raw`，不在此断言 HTML 相等。
       */
      readonly htmlMatchesPlain?: boolean;
    }
    const cases: readonly RawCase[] = [
      {
        name: "ATX 标题",
        body: ["# head"],
        expected: [{ type: "heading", raw: "# head" }],
        expectedWithTab: [{ type: "heading", raw: "\t# head" }],
        htmlMatchesPlain: true,
      },
      {
        name: "围栏代码块",
        body: ["", "```", "code", "```"],
        expected: [{ type: "code_block", raw: "```\ncode\n```" }],
        expectedWithTab: [{ type: "code_block", raw: "\t```\n\tcode\n\t```" }],
        htmlMatchesPlain: true,
      },
      {
        name: "带语言与真实 Tab 的围栏代码块",
        body: ["", "```ts", "a\tb", "```"],
        expected: [{ type: "code_block", raw: "```ts\na\tb\n```" }],
        expectedWithTab: [{ type: "code_block", raw: "\t```ts\n\ta\tb\n\t```" }],
        htmlMatchesPlain: true,
      },
      {
        name: "缩进代码块",
        body: ["# head", "", "    code"],
        expected: [
          { type: "heading", raw: "# head" },
          { type: "code_block", raw: "    code" },
        ],
        expectedWithTab: [
          { type: "heading", raw: "\t# head" },
          { type: "code_block", raw: "\t    code" },
        ],
      },
      {
        name: "GFM 表格",
        body: ["", "| a | b |", "| - | - |", "| 1 | 2 |"],
        expected: [{ type: "table", raw: "| a | b |\n| - | - |\n| 1 | 2 |" }],
        expectedWithTab: [{ type: "table", raw: "\t| a | b |\n\t| - | - |\n\t| 1 | 2 |" }],
        htmlMatchesPlain: true,
      },
      {
        name: "分隔线",
        body: ["---"],
        expected: [{ type: "thematic_break", raw: "---" }],
        expectedWithTab: [{ type: "thematic_break", raw: "\t---" }],
        htmlMatchesPlain: true,
      },
      {
        name: "标题后接段落与表格",
        body: ["# head", "", "para", "", "| a |", "| - |", "| 1 |"],
        expected: [
          { type: "heading", raw: "# head" },
          { type: "paragraph", raw: "para" },
          { type: "table", raw: "| a |\n| - |\n| 1 |" },
        ],
        expectedWithTab: [
          { type: "heading", raw: "\t# head" },
          { type: "paragraph", raw: "\tpara" },
          { type: "table", raw: "\t| a |\n\t| - |\n\t| 1 |" },
        ],
        htmlMatchesPlain: true,
      },
      {
        // 链接定义 token 在 AST 中按 paragraph 输出，公开 raw 同样需映回作者源码
        name: "链接定义",
        body: ["", "[ref]: /url"],
        expected: [{ type: "paragraph", raw: "[ref]: /url" }],
        expectedWithTab: [{ type: "paragraph", raw: "\t[ref]: /url" }],
        htmlMatchesPlain: true,
      },
      {
        // 相邻后续块（无空行）：块尾单个换行由 marked 的 `space` 合并追加到前一块 raw，
        // 恢复后的 raw 必须保留该换行，才能与普通 `> ` 引文基线逐字一致
        name: "相邻：ATX 标题 + 围栏代码块",
        body: ["# head", "```", "code", "```"],
        expected: [
          { type: "heading", raw: "# head\n" },
          { type: "code_block", raw: "```\ncode\n```" },
        ],
        expectedWithTab: [
          { type: "heading", raw: "\t# head\n" },
          { type: "code_block", raw: "\t```\n\tcode\n\t```" },
        ],
        htmlMatchesPlain: true,
      },
      {
        name: "相邻：围栏代码块 + ATX 标题",
        body: ["```", "code", "```", "# head"],
        expected: [
          { type: "code_block", raw: "```\ncode\n```\n" },
          { type: "heading", raw: "# head" },
        ],
        expectedWithTab: [
          { type: "code_block", raw: "\t```\n\tcode\n\t```\n" },
          { type: "heading", raw: "\t# head" },
        ],
        htmlMatchesPlain: true,
      },
      {
        name: "相邻：ATX 标题 + 段落",
        body: ["# head", "para"],
        expected: [
          { type: "heading", raw: "# head\n" },
          { type: "paragraph", raw: "para" },
        ],
        expectedWithTab: [
          { type: "heading", raw: "\t# head\n" },
          { type: "paragraph", raw: "\tpara" },
        ],
        htmlMatchesPlain: true,
      },
      {
        name: "相邻：ATX 标题 + 分隔线",
        body: ["# head", "---"],
        expected: [
          { type: "heading", raw: "# head\n" },
          { type: "thematic_break", raw: "---" },
        ],
        expectedWithTab: [
          { type: "heading", raw: "\t# head\n" },
          { type: "thematic_break", raw: "\t---" },
        ],
        htmlMatchesPlain: true,
      },
      {
        name: "相邻：嵌套引文 + ATX 标题",
        body: ["", "> nested", "# after"],
        expected: [
          { type: "blockquote", raw: "> nested\n" },
          { type: "heading", raw: "# after" },
        ],
        expectedWithTab: [
          { type: "blockquote", raw: "\t> nested\n" },
          { type: "heading", raw: "\t# after" },
        ],
        htmlMatchesPlain: true,
      },
      {
        name: "HTML 块",
        body: ["", "<div>", "x", "</div>"],
        expected: [{ type: "html_block", raw: "<div>\nx\n</div>" }],
        expectedWithTab: [{ type: "html_block", raw: "\t<div>\n\tx\n\t</div>" }],
      },
    ];

    for (const ext of [
      { open: "$$\nx\n$$", firstType: "math_block" },
      { open: ":::tip\nx\n:::", firstType: "callout" },
    ] as const) {
      for (const item of cases) {
        const tabMd = inlineResumeListBlock(ext.open, ">\t", item.body);
        const tabBq = compileToTokens(tabMd).tokens[0] as BlockquoteToken;
        expect(tabBq.tokens?.[0]?.type).toBe(ext.firstType);
        expect(tabBq.tokens?.[1]?.type).toBe("list");
        expect(blockquoteTrailingRawBlocks(tabMd)).toEqual(item.expected);

        // 普通 `> ` 引文基线：相同作者文本下的公开 raw 必须逐字一致
        const plainMd = inlineResumeListBlock(ext.open, "> ", item.body);
        expect(blockquoteTrailingRawBlocks(plainMd)).toEqual(item.expected);

        // `> \t` 前缀：保留作者真实 Tab，不含引文虚拟空格
        const spTabMd = inlineResumeListBlock(ext.open, "> \t", item.body);
        expect(blockquoteTrailingRawBlocks(spTabMd)).toEqual(item.expectedWithTab);
      }

      // 可见输出不变：Tab 前缀只补齐引文虚拟空格，HTML 与 `> ` 基线逐字一致
      for (const item of cases.filter((entry) => entry.htmlMatchesPlain)) {
        const htmlOf = (body: readonly string[]) =>
          renderStaticHtml(inlineResumeListBlock(ext.open, ">\t", body), {
            includeMarkers: false,
          }).html;
        const plainHtmlOf = (body: readonly string[]) =>
          renderStaticHtml(inlineResumeListBlock(ext.open, "> ", body), {
            includeMarkers: false,
          }).html;
        expect(htmlOf(item.body)).toBe(plainHtmlOf(item.body));
      }
    }
  });

  it("空行之后（isAfterInlineResume）HTML 块按作者行视图解析，text 与渲染 HTML 对齐基线", () => {
    for (const ext of [
      { open: "$$\nx\n$$", firstType: "math_block" },
      { open: ":::tip\nx\n:::", firstType: "callout" },
    ] as const) {
      const htmlBodies = [
        ["", "<pre>", "code", "</pre>"],
        ["", "<div>", "x", "</div>"],
      ] as const;
      const htmlBlockOf = (md: string): HtmlBlockToken => {
        const bq = compileToTokens(md).tokens[0] as BlockquoteToken;
        expect(bq.tokens?.[0]?.type).toBe(ext.firstType);
        expect(bq.tokens?.[1]?.type).toBe("list");
        const htmlBlock = bq.tokens?.[2];
        expect(htmlBlock?.type).toBe("html_block");
        return htmlBlock as HtmlBlockToken;
      };

      for (const body of htmlBodies) {
        // `> ` 普通引文基线：同结构 markdown 现算
        const plainMd = inlineResumeListBlock(ext.open, "> ", body);
        const plainBlock = htmlBlockOf(plainMd);
        const plainHtml = renderStaticHtml(plainMd, { includeMarkers: false }).html;

        // `>\t`：raw、text、渲染 HTML 均与 `> ` 基线逐字一致，不携带引文虚拟空格
        const tabMd = inlineResumeListBlock(ext.open, ">\t", body);
        const tabBlock = htmlBlockOf(tabMd);
        expect(tabBlock.raw).toBe(plainBlock.raw);
        expect(tabBlock.text).toBe(plainBlock.text);
        expect(renderStaticHtml(tabMd, { includeMarkers: false }).html).toBe(plainHtml);

        // `> \t`：raw 保留作者真实 Tab；text/HTML 与 `>` 后 3 空格普通引文基线一致（2 列内容缩进）
        const spTabMd = inlineResumeListBlock(ext.open, "> \t", body);
        const spTabBlock = htmlBlockOf(spTabMd);
        const contentLines = body.filter((line) => line !== "");
        expect(spTabBlock.raw).toBe(contentLines.map((line) => `\t${line}`).join("\n"));

        // 等价普通引文基线：同一结构仅把该 HTML 块正文改为 `>` 后 3 空格（2 列内容缩进）
        const spTabLines = spTabMd.split("\n");
        const indentedBlockMd = [
          ...spTabLines.slice(0, spTabLines.length - 1 - body.length),
          ...body.map((line) => (line === "" ? ">" : `>   ${line}`)),
          "",
        ].join("\n");
        const indentedBlock = htmlBlockOf(indentedBlockMd);
        expect(spTabBlock.text).toBe(indentedBlock.text);
        expect(renderStaticHtml(spTabMd, { includeMarkers: false }).html).toBe(
          renderStaticHtml(indentedBlockMd, { includeMarkers: false }).html,
        );
      }
    }
  });

  it("千行以上 Tab 引文普通段落、有效与未闭合扩展保持线性时间，不出现二次扫描退化", () => {
    const plainParas =
      Array.from({ length: 1024 }, (_, i) => `>\tparagraph ${i}`).join("\n>\n") + "\n";
    const mixed =
      Array.from(
        { length: 512 },
        (_, i) => `>\tparagraph ${i}\n>\n>\t:::tip t${i}\n>\tbody ${i}`,
      ).join("\n>\n") + "\n";
    const unclosedMath =
      Array.from({ length: 1024 }, (_, i) => `>\t$$\n>\tpara ${i}`).join("\n>\n") + "\n";
    const validMath =
      Array.from({ length: 1024 }, (_, i) => `>\t$$\n>\tx_${i}\n>\t$$`).join("\n>\n") + "\n";
    const inlineListMath =
      Array.from(
        { length: 1024 },
        (_, i) => `>\t$$\n>\tx_${i}\n>\t$$- item_${i}\n>\t- item2_${i}`,
      ).join("\n>\n") + "\n";

    const start = performance.now();
    for (const input of [plainParas, mixed, unclosedMath, validMath, inlineListMath]) {
      const { tokens } = compileToTokens(input);
      expect(tokens).toHaveLength(1);
      expect(tokens[0]?.type).toBe("blockquote");
    }
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
