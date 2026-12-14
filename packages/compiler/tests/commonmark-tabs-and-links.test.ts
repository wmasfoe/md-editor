import { describe, expect, it } from "vitest";
import {
  compileToTokens,
  exportDocumentHtml,
  renderStaticHtml,
  type ImageToken,
  type ParagraphToken,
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
    .replace(/<br\s*\/?>/g, "<br>")
    .replace(/<hr\s*\/?>/g, "<hr>")
    .replace(/<br>\s*/g, "<br>")
    .replace(/\s+(<\/?(?:ul|ol|li|blockquote|pre|p|h[1-6]|hr)\b)/g, "$1")
    .replace(/(<\/?(?:ul|ol|li|blockquote|p|h[1-6]|hr)[^>]*>)\s+/g, "$1")
    .replace(/>\s+</g, "><")
    .replace(/>\s+(__PRE_BLOCK_\d+__)/g, ">$1")
    .replace(/(__PRE_BLOCK_\d+__)\s+</g, "$1<")
    .trim();

  for (let i = 0; i < preBlocks.length; i += 1) {
    normalized = normalized.replace(`__PRE_BLOCK_${i}__`, () => preBlocks[i]!);
  }
  return normalized;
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

  it("引文内 > 后可选 1 列与 Tab 制表位边界计算精确", () => {
    // `> ` 占用 2 列，后续 `\t` 只展开到第 4 列（仅 2 列，不足 4 列），必须保持段落而非代码块
    expect(
      normalizeStructuralHtml(renderStaticHtml("> \tfoo\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><p>foo</p></blockquote>");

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

    expect(
      normalizeStructuralHtml(
        renderStaticHtml(">\t```\n>\t\t\ta\n>\t```\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><pre><code>\t\ta</code></pre></blockquote>");

    // 懒续行与硬换行（#362 / #364）
    expect(
      normalizeStructuralHtml(renderStaticHtml(">\tfoo\nbar\n", { includeMarkers: false }).html),
    ).toBe("<blockquote><p>foo\nbar</p></blockquote>");
    expect(
      normalizeStructuralHtml(
        renderStaticHtml(">\tfoo\\\n>\tbar\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><p>foo<br>bar</p></blockquote>");
    expect(
      normalizeStructuralHtml(
        renderStaticHtml(">\tfoo  \n>\tbar\n", { includeMarkers: false }).html,
      ),
    ).toBe("<blockquote><p>foo<br>bar</p></blockquote>");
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
    // 确认 Marked token 内保留的嵌套结构：只有内层 `[foo](uri1)` 成为 link，外层 `[...](uri2)` 退为纯文本
    expect(img.raw).toBe("![[[foo](uri1)](uri2)](uri3)");
  });

  it("示例 #528：双层平衡方括号完整引用链接正确解析", () => {
    const md = "[link [foo [bar]]][ref]\n\n[ref]: /uri";
    const { html } = renderStaticHtml(md, { includeMarkers: false });
    expect(html).toContain('<a href="/uri">link [foo [bar]]</a>');
  });

  it("兼容转义括号、含括号的 code span、尖括号目的地与 title", () => {
    // `\[` 已转义，若后续多出一个未配对 `]`，整体按规范不构成链接
    expect(renderStaticHtml("[link \\[foo [bar]]](/uri)", { includeMarkers: false }).html).toBe(
      "<p>[link [foo [bar]]](/uri)</p>\n",
    );

    // `\[` 已转义且其余括号平衡（2 层嵌套），外层正常成链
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

  it("无效/空引用、原本合法单层链接、多个连续链接与嵌套链接拒绝规则", () => {
    // 缺失定义：最外层不匹配，降级为纯文本（或内层合法链接）
    expect(renderStaticHtml("[link [foo [bar]]][missing]", { includeMarkers: false }).html).toBe(
      "<p>[link [foo [bar]]][missing]</p>\n",
    );

    // 折叠空引用不允许标签内含未转义 `[`
    expect(renderStaticHtml("[link [foo [bar]]][]", { includeMarkers: false }).html).toBe(
      "<p>[link [foo [bar]]][]</p>\n",
    );

    // 原生单层 fast path 保持不变
    expect(renderStaticHtml("[link [bar]](/uri)", { includeMarkers: false }).html).toBe(
      '<p><a href="/uri">link [bar]</a></p>\n',
    );
    expect(renderStaticHtml("[[a](u1)](u2)", { includeMarkers: false }).html).toBe(
      '<p>[<a href="u1">a</a>](u2)</p>\n',
    );

    // 普通链接内包含真实链接时拒绝外层，保留内层
    expect(renderStaticHtml("[outer [inner [x]](/u1)](/u2)", { includeMarkers: false }).html).toBe(
      '<p>[outer <a href="/u1">inner [x]</a>](/u2)</p>\n',
    );

    // 图片含内层链接时再被普通链接包裹：外层普通链接拒绝
    expect(
      renderStaticHtml("[![[[foo](uri1)](uri2)](uri3)](uri4)", { includeMarkers: false }).html,
    ).toMatch(/^<p>\[<img src="uri3"[^>]*>\]\(uri4\)<\/p>\n$/);

    // 多个连续深层与普通链接混排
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
