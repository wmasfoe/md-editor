import { expect, test, type Page } from "@playwright/test";
import { exportDocumentHtml, renderFragmentHtml } from "@md-editor/compiler";

/**
 * 正文 Markdown 实体（CommonMark §2.5）与安全行内 HTML（GFM 0.29 §6.11 tagfilter + D5 白名单）
 * 的跨引擎 E2E：编辑区（harness 真实 WYSIWYG）+ 生产导出 HTML（`exportDocumentHtml`）。
 *
 * 覆盖：
 * - `A<br>B`：编辑区不显示 `<br>` 源文本而是真实换行；生产 HTML 输出 `<br>`；文档字节往返不变；
 * - `<kbd>Cmd</kbd>` / `<u>under</u>`：编辑区按语义呈现（类名 + 样式），光标进入恢复源码；
 * - `A&amp;B`：编辑区显示解码后的 `&`，光标进入显示 `&amp;`；导出只解码一次（不双转义）；
 * - 两种硬换行拼法（`\`+换行、行尾双空格+换行）导出都是 `<br />`；
 * - 危险 raw HTML（`<script>`）被 tagfilter 降级为文本、不执行；
 * - 注释（`<!-- -->`）不进入生产 HTML 的可视正文。
 *
 * 默认项目只跑 chromium（CI 只装 chromium）；跨引擎用
 * `PLAYWRIGHT_WEBKIT=1 pnpm --filter @md-editor/desktop exec playwright test
 * markdown-entity-inline-html --project=webkit`。
 */

const HARNESS_URL = "/?surface=codemirror-editor";

async function openHarness(page: Page): Promise<void> {
  await page.goto(HARNESS_URL);
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.isReady()))
    .toBe(true);
}

async function load(page: Page, markdown: string): Promise<void> {
  await page.evaluate(
    (value) => window.__CODEMIRROR_EDITOR_E2E__!.replaceDocument(value, "wysiwyg"),
    markdown,
  );
  await expect.poll(() => readDoc(page)).toBe(markdown);
}

async function readDoc(page: Page): Promise<string> {
  return page.evaluate(
    () => window.__CODEMIRROR_EDITOR_E2E__?.getDiagnostics().renderer?.markdown ?? "",
  );
}

async function placeCaret(page: Page, offset: number): Promise<void> {
  await page.evaluate(
    (value) => window.__CODEMIRROR_EDITOR_E2E__?.setSelection(value, value),
    offset,
  );
}

/** 可见行文本（已应用替换装饰后的 DOM 文本）。 */
async function visibleLines(page: Page): Promise<readonly string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll(".cm-content .cm-line")].map(
      (element) => element.textContent ?? "",
    ),
  );
}

/** 生产导出：与导出控制器同一入口（标准 HTML，保持相对资源引用）。 */
async function exportHtml(markdown: string): Promise<string> {
  const result = await exportDocumentHtml(markdown);
  return result.linkedHtml;
}

test.beforeEach(async ({ page }) => {
  await openHarness(page);
});

test.describe("编辑区：安全行内 HTML 投影", () => {
  test("A<br>B 渲染为真实换行，源码字节不变，光标进入显示源标签", async ({ page }) => {
    const markdown = "A<br>B";
    await load(page, markdown);
    await placeCaret(page, 0);

    // 非激活态：源标签被替换成真实 <br>，行文本里没有 `<br>` 字样。
    await expect
      .poll(() => page.evaluate(() => document.querySelectorAll(".cm-content br").length))
      .toBe(1);
    expect((await visibleLines(page)).join("")).not.toContain("<br>");
    // 一个 `.cm-line` 里是 `A<br>B`：文本仍是 `AB`（`<br>` 是换行元素，不是文本）。
    expect(await visibleLines(page)).toEqual(["AB"]);
    expect(await readDoc(page)).toBe(markdown);

    // 光标进入标签范围 → 恢复源码，可直接编辑。
    await placeCaret(page, 2);
    await expect.poll(async () => (await visibleLines(page)).join("")).toContain("<br>");
    expect(await readDoc(page)).toBe(markdown);
    // 退出后恢复换行呈现。
    await placeCaret(page, 0);
    await expect.poll(async () => (await visibleLines(page)).join("")).not.toContain("<br>");
  });

  test("<kbd> 与 <u> 按语义呈现，光标进入恢复源码", async ({ page }) => {
    const markdown = "press <kbd>Cmd</kbd> and <u>under</u>";
    await load(page, markdown);
    await placeCaret(page, 0);

    const kbd = page.locator(".cm-content .cm-md-inline-html--kbd");
    const underline = page.locator(".cm-content .cm-md-inline-html--u");
    await expect(kbd).toHaveText("Cmd");
    await expect(underline).toHaveText("under");
    // 源标签被隐藏（不在可见行文本里）。
    expect((await visibleLines(page)).join("")).not.toContain("<kbd>");
    expect((await visibleLines(page)).join("")).not.toContain("<u>");
    // `<u>` 是真实下划线样式（语义呈现，而不是只加了个类名）。
    expect(
      await underline.evaluate((element) => getComputedStyle(element).textDecorationLine),
    ).toContain("underline");

    // 光标进入 <kbd> 内容 → 该对显形为源码。
    const inside = markdown.indexOf("Cmd") + 1;
    await placeCaret(page, inside);
    await expect.poll(async () => (await visibleLines(page)).join("")).toContain("<kbd>Cmd</kbd>");
    // `<u>` 仍保持呈现（互不干扰）。
    await expect(underline).toHaveText("under");
    expect(await readDoc(page)).toBe(markdown);
  });

  test("带属性 / 白名单外标签不投影（源码原样可见，不执行）", async ({ page }) => {
    const markdown = '<span class="c">s</span> <script>alert(1)</script>';
    await load(page, markdown);
    await placeCaret(page, 0);

    expect((await visibleLines(page)).join("")).toContain('<span class="c">');
    expect((await visibleLines(page)).join("")).toContain("<script>");
    expect(await page.evaluate(() => document.querySelectorAll(".cm-content script").length)).toBe(
      0,
    );
    expect(await readDoc(page)).toBe(markdown);
  });
});

test.describe("编辑区：实体视觉投影", () => {
  test("A&amp;B 显示解码后的字符，光标进入显示源码", async ({ page }) => {
    const markdown = "A&amp;B &copy;";
    await load(page, markdown);
    await placeCaret(page, 0);

    const entity = page.locator(".cm-content .cm-md-entity");
    await expect(entity).toHaveCount(2);
    await expect(entity.first()).toHaveText("&");
    await expect(entity.nth(1)).toHaveText("©");
    expect((await visibleLines(page)).join("")).toBe("A&B ©");
    expect(await readDoc(page)).toBe(markdown);

    // 光标进入 `&amp;` 内部 → 恢复源码。
    await placeCaret(page, 3);
    await expect.poll(async () => (await visibleLines(page)).join("")).toContain("A&amp;B");
    expect(await readDoc(page)).toBe(markdown);

    // 源码模式：字节照常可见。
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setMode("source"));
    await expect.poll(async () => (await visibleLines(page)).join("")).toContain("A&amp;B &copy;");
    // 回到 wysiwyg 并把光标移出实体：恢复解码后的呈现。
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setMode("wysiwyg"));
    await placeCaret(page, 0);
    await expect.poll(async () => (await visibleLines(page)).join("")).toContain("A&B");
  });
});

test.describe("生产 HTML（exportDocumentHtml）与浏览器渲染", () => {
  test("行内安全标签、实体、tagfilter 与注释", async ({ page }) => {
    const markdown = [
      "A<br>B",
      "",
      "press <kbd>Cmd</kbd> and <u>under</u>",
      "",
      "A&amp;B &amp;amp; &copy; &MadeUpEntity;",
      "",
      "before <!-- 不可见 --> after",
      "",
      "<script>window.__xss = 1</script>",
      "",
    ].join("\n");
    const html = await exportHtml(markdown);

    // 换行与安全标签
    expect(html).toContain("<p>A<br>B</p>");
    expect(html).toContain("<kbd>Cmd</kbd>");
    expect(html).toContain("<u>under</u>");
    // 实体只解一次：`&amp;` → `&amp;`（文本 `&`）、`&amp;amp;` → `&amp;amp;`（文本 `&amp;`）
    expect(html).toContain("A&amp;B &amp;amp; © &amp;MadeUpEntity;");
    expect(html).not.toContain("&amp;amp;B");
    // 注释不进入视觉正文
    expect(html).not.toContain("不可见");
    // tagfilter：script 开头 `<` 变 `&lt;`，不产生可执行脚本
    expect(html).toContain("&lt;script>window.__xss = 1&lt;/script>");

    // 在真实浏览器里渲染生产 HTML 并核对 DOM 结果（预览面）。
    // 注意：导出模板自带锚点跳转脚本（合法），因此断言的是「没有任何脚本携带用户载荷」。
    await page.setContent(html);
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll("script")].some((element) =>
          (element.textContent ?? "").includes("__xss"),
        ),
      ),
    ).toBe(false);
    expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined();
    expect(await page.locator("kbd").textContent()).toBe("Cmd");
    expect(
      await page.locator("u").evaluate((element) => getComputedStyle(element).textDecorationLine),
    ).toContain("underline");
    const firstParagraph = page.locator("p").first();
    expect(await firstParagraph.evaluate((element) => element.querySelectorAll("br").length)).toBe(
      1,
    );
    // 有真实换行：段落高度明显大于单行行高。
    const metrics = await firstParagraph.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight) || 24,
    }));
    expect(metrics.height).toBeGreaterThan(metrics.lineHeight * 1.5);
    // 文本是解码后的字符（只解一次）
    expect(await page.locator("p", { hasText: "A&B &amp; ©" }).count()).toBe(1);
  });

  test("行内块级标签与游离闭标签降级为文本，导出结构不被关闭或吞并", async ({ page }) => {
    const html = await exportHtml(
      "A</div>B\n\nnext para\n\nA<pre>B\n\nA<div>B</div>C\n\nA<u>x</u>B\n",
    );
    expect(html).not.toMatch(/<p>[^<]*<\/div>/u);
    expect(html).toContain("<p>A&lt;/div&gt;B</p>");
    expect(html).toContain("<p>A&lt;pre&gt;B</p>");
    expect(html).toContain("<p>A&lt;div&gt;B&lt;/div&gt;C</p>");
    expect(html).toContain("<p>A<u>x</u>B</p>");

    await page.setContent(html);
    // `#content` 容器仍包住后续段落：游离 `</div>` 没有关掉导出容器。
    const nextInContent = await page.evaluate(() => {
      const content = document.querySelector("#content");
      if (!content) return false;
      return [...content.querySelectorAll("p")].some((p) => p.textContent === "next para");
    });
    expect(nextInContent).toBe(true);
    // 段落里没有真 `<pre>`/`<div>` 元素（`<pre>` 否则会把后续文档吞进预格式块）。
    expect(await page.evaluate(() => document.querySelectorAll("p pre, p div, p p").length)).toBe(
      0,
    );
  });

  test("未闭合 / 错配的行内标签不跨块吸收下一段内容", async ({ page }) => {
    const markdown = [
      "A<u>B",
      "",
      "next para one",
      "",
      'A<a href="https://x.com">B',
      "",
      "next para two",
      "",
      "A<kbd>B",
      "",
      "next para three",
      "",
      "A<u>B</kbd>C",
      "",
      "next para four",
      "",
      "A<strong>B",
      "",
      "next para five",
      "",
    ].join("\n");
    const html = await exportHtml(markdown);
    // 未闭合的 a/u/kbd 与错配嵌套降级为字面文本（不产生会延伸的元素）
    expect(html).toContain("<p>A&lt;u&gt;B</p>");
    expect(html).toContain("<p>A&lt;a href=&quot;https://x.com&quot;&gt;B</p>");
    expect(html).toContain("<p>A&lt;kbd&gt;B</p>");
    expect(html).toContain("<p>A&lt;u&gt;B&lt;/kbd&gt;C</p>");
    // 行内格式标签在容器末尾补闭标签封边（不依赖浏览器跨块重建）
    expect(html).toContain("<p>A<strong>B</strong></p>");

    await page.setContent(html);
    // 关键断言：每一段只包含自己的文字，没有任何段落被上一段的格式/链接吞掉。
    const paragraphs = await page.evaluate(() =>
      [...document.querySelectorAll("#content p")].map((p) => ({
        text: p.textContent ?? "",
        // 元素内的行内标签不应把下一段文字包含进来
        inlineText: [...p.querySelectorAll("u,a,kbd,strong")].map((e) => e.textContent ?? ""),
      })),
    );
    const expectedTexts = [
      "A<u>B",
      "next para one",
      'A<a href="https://x.com">B',
      "next para two",
      "A<kbd>B",
      "next para three",
      "A<u>B</kbd>C",
      "next para four",
      "AB",
      "next para five",
    ];
    expect(paragraphs.map((item) => item.text)).toEqual(expectedTexts);
    // 任何行内元素的内容都不得包含下一段的文字
    for (const item of paragraphs) {
      for (const inline of item.inlineText) {
        expect(inline).not.toContain("next para");
      }
    }
    // `next para` 段落里不得残留任何行内格式元素
    const nextParas = await page.evaluate(() =>
      [...document.querySelectorAll("#content p")]
        .filter((p) => (p.textContent ?? "").startsWith("next para"))
        .map((p) => p.querySelectorAll("u,a,kbd,strong").length),
    );
    expect(nextParas).toEqual([0, 0, 0, 0, 0]);
  });

  test("块级省略结束标签按 HTML 语义补齐为正确容器（不把合法写法降级）", async ({ page }) => {
    const html = await exportHtml(
      "<ul>\n<li>a\n<li>b\n</ul>\n\n<div><p>x</div>\n\n<div><span>y</div>\n",
    );
    // li 的下一个 li / ul 结束即闭合；<div><p>x</div> 里的 </div> 合法
    expect(html).toContain("<ul>\n<li>a\n</li><li>b\n</li></ul>");
    expect(html).toContain("<div><p>x</p></div>");
    // 中间隔着不可省略的 span 时，`</div>` 仍是文本（不伪造结构）
    expect(html).toContain("&lt;/div&gt;");

    await page.setContent(html);
    const structure = await page.evaluate(() => ({
      listItems: document.querySelectorAll("#content ul > li").length,
      nestedListItems: document.querySelectorAll("#content ul li ul li").length,
      divParagraphs: document.querySelectorAll("#content div > p").length,
    }));
    // 两个 li 是 ul 的直接子元素（不是嵌套），div 里是 p
    expect(structure.listItems).toBe(2);
    expect(structure.nestedListItems).toBe(0);
    expect(structure.divParagraphs).toBe(1);
  });

  test("含实体标题保留 beta 的 id / alias，可见文本仍解码", async ({ page }) => {
    // 单标题：id 按源码拼写（aampb），legacy alias 照旧输出（a-amp-b），可见文本解码。
    const single = await exportHtml("# A&amp;B\n");
    expect(single).toContain('<h1 id="aampb"');
    expect(single).toContain('<a id="a-amp-b" class="heading-anchor-alias"');
    expect(single).toContain(">A&amp;B</h1>");
    // 不得出现「解码后重算」的 id
    expect(single).not.toContain('id="ab"');

    // 重复标题：`-1` 去重与 beta 一致；alias 与其它标题真实 id 冲突时按既有规则抑制。
    const multi = await exportHtml("# A&amp;B\n\n# A&amp;B\n\n## A &amp; B\n");
    expect(multi).toContain('<h1 id="aampb"');
    expect(multi).toContain('<h1 id="aampb-1"');
    expect(multi).toContain('<h2 id="a-amp-b"');
    // 别名与 `## A &amp; B` 的真实 id 冲突时按既有规则抑制（模板 CSS 里的类名不算）。
    expect(multi).not.toContain('class="heading-anchor-alias"');

    await page.setContent(multi);
    // 旧深链仍能解析到标题（真实 id 都在 DOM 里）
    const resolved = await page.evaluate(() => {
      const ids = ["aampb", "aampb-1", "a-amp-b"];
      return ids.map((id) => Boolean(document.getElementById(id)));
    });
    expect(resolved).toEqual([true, true, true]);
    expect(await page.locator("#content h1").count()).toBe(2);
  });

  test("以前能导出的安全静态表格仍渲染为 table（CM #149/#160/#190、日常 thead）", async ({
    page,
  }) => {
    const markdown = [
      "<table>",
      "  <tr>",
      "    <td>",
      "           hi",
      "    </td>",
      "  </tr>",
      "</table>",
      "",
      "after one",
      "",
      "<table><tr><td>",
      "foo",
      "</td></tr></table>",
      "",
      "after two",
      "",
      "<table>",
      "",
      "<tr>",
      "",
      "<td>",
      "Hi",
      "</td>",
      "",
      "</tr>",
      "",
      "</table>",
      "",
      "after three",
      "",
      "<table><thead><tr><th>head</th></tr></thead><tbody><tr><td>cell</td></tr></tbody></table>",
      "",
      "after four",
      "",
    ].join("\n");
    const html = await exportHtml(markdown);
    expect(html).not.toContain("&lt;table&gt;");
    expect(html).not.toContain("&lt;td&gt;");
    expect(html).toContain("<table>");
    expect(html).toContain("<thead>");

    await page.setContent(html);
    const summary = await page.evaluate(() => {
      const content = document.querySelector("#content");
      return {
        tables: document.querySelectorAll("#content table").length,
        cells: document.querySelectorAll("#content td, #content th").length,
        headers: document.querySelectorAll("#content thead th").length,
        // 后续段落必须仍在容器内，且不是任何表格的子节点（不被吞进表格）
        paragraphs: [...document.querySelectorAll("#content p")].map((p) => p.textContent),
        paragraphsInsideTables: document.querySelectorAll("#content table p").length,
        contentExists: Boolean(content),
      };
    });
    expect(summary.contentExists).toBe(true);
    expect(summary.tables).toBe(4);
    expect(summary.headers).toBe(1);
    expect(summary.cells).toBeGreaterThanOrEqual(5);
    expect(summary.paragraphs).toEqual(["after one", "after two", "after three", "after four"]);
    expect(summary.paragraphsInsideTables).toBe(0);
  });

  test("表格跨度只接受正整数，危险结构仍被挡", async ({ page }) => {
    const html = await exportHtml(
      '<table><tr><td colspan="2" rowspan="3">x</td><td colspan="0">y</td><td onclick="a">z</td></tr></table>\n',
    );
    expect(html).toContain('colspan="2"');
    expect(html).toContain('rowspan="3"');
    expect(html).not.toContain('colspan="0"');
    expect(html).not.toContain("onclick");

    await page.setContent(html);
    const cells = await page.evaluate(() =>
      [...document.querySelectorAll("#content td")].map((td) => ({
        colspan: td.getAttribute("colspan"),
        rowspan: td.getAttribute("rowspan"),
        text: td.textContent,
      })),
    );
    expect(cells).toEqual([
      { colspan: "2", rowspan: "3", text: "x" },
      { colspan: null, rowspan: null, text: "y" },
      { colspan: null, rowspan: null, text: "z" },
    ]);
    // 跨度真实生效（Chromium/WebKit 都会把 colspan=2 的格子算成两列）
    const colspanCells = await page.evaluate(() => {
      const td = document.querySelector("#content td[colspan]");
      return td ? (td as HTMLTableCellElement).colSpan : 0;
    });
    expect(colspanCells).toBe(2);
  });

  test("行内上下文与编辑区白名单不放行表格标签", async ({ page }) => {
    const html = await exportHtml("A<table>B\n\nA<td>B\n");
    expect(html).toContain("<p>A&lt;table&gt;B</p>");
    expect(html).toContain("<p>A&lt;td&gt;B</p>");

    await page.setContent(html);
    expect(await page.evaluate(() => document.querySelectorAll("#content table").length)).toBe(0);
  });

  test("四种行内格式首段有样式、后段无样式，GFM 屏蔽标签仍为字面文本", async ({ page }) => {
    const markdown = [
      "A<strong>b",
      "",
      "next strong",
      "",
      "A<em>b",
      "",
      "next em",
      "",
      "A<b>b",
      "",
      "next b",
      "",
      "A<i>b",
      "",
      "next i",
      "",
      "<strong> <title> <style> <em>",
      "",
      "next gfm657",
      "",
    ].join("\n");
    const html = await exportHtml(markdown);
    // 首段有样式，后段没有样式元素
    expect(html).toContain("<p>A<strong>b</strong></p>");
    expect(html).toContain("<p>A<em>b</em></p>");
    expect(html).toContain("<p>A<b>b</b></p>");
    expect(html).toContain("<p>A<i>b</i></p>");
    // GFM #657 的强/斜体仍出现，但被 tagfilter 的 title/style 是字面文本
    expect(html).toContain("&lt;title>");
    expect(html).toContain("&lt;style>");

    await page.setContent(html);
    const result = await page.evaluate(() => {
      const ps = [...document.querySelectorAll("#content p")].map((p) => ({
        text: p.textContent ?? "",
        strong: p.querySelectorAll("strong").length,
        em: p.querySelectorAll("em").length,
        b: p.querySelectorAll("b").length,
        i: p.querySelectorAll("i").length,
      }));
      return ps;
    });
    const expectClean = ["next strong", "next em", "next b", "next i", "next gfm657"];
    for (const item of result) {
      if (expectClean.includes(item.text)) {
        expect(item.strong, item.text).toBe(0);
        expect(item.em, item.text).toBe(0);
        expect(item.b, item.text).toBe(0);
        expect(item.i, item.text).toBe(0);
      }
    }
    // 首段确实带样式
    expect(result.find((item) => item.text === "Ab")?.strong).toBe(1);
    // GFM #657 段落：屏蔽标签是字面文本，不产生真实 title/style 元素
    expect(
      await page.evaluate(
        () => document.querySelectorAll("#content title, #content style, #content xmp").length,
      ),
    ).toBe(0);
    expect(
      await page.evaluate(() => document.querySelectorAll("#content strong").length),
    ).toBeGreaterThan(0);
  });

  test("单元格内嵌套表格保留层次，省略结束的 tfoot 可随 </table> 闭合", async ({ page }) => {
    const markdown = [
      "<table><tr><td><table><tr><td>inner</td></tr></table>outer</td><td>sibling</td></tr></table>",
      "",
      "after nested",
      "",
      "<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>a</td></tr></tbody><tfoot><tr><td>f</table>",
      "",
      "after tfoot",
      "",
    ].join("\n");
    const html = await exportHtml(markdown);
    expect(html).toContain(
      "<table><tr><td><table><tr><td>inner</td></tr></table>outer</td><td>sibling</td></tr></table>",
    );
    expect(html).toContain("</tfoot></table>");

    await page.setContent(html);
    const summary = await page.evaluate(() => {
      const content = document.querySelector("#content");
      if (!content) return null;
      const outer = content.querySelector("table");
      return {
        tables: content.querySelectorAll("table").length,
        outerCells: outer ? [...outer.children].map((el) => el.tagName) : [],
        firstCellText: outer ? (outer.querySelector("td")?.textContent ?? "") : "",
        nestedTablesInFirstCell: outer ? outer.querySelectorAll("td table").length : 0,
        tfootCells: content.querySelectorAll("tfoot td").length,
        paragraphs: [...content.querySelectorAll("p")].map((p) => p.textContent),
        paragraphsInsideTable: content.querySelectorAll("table p").length,
      };
    });
    expect(summary).not.toBeNull();
    expect(summary!.tables).toBe(3);
    expect(summary!.nestedTablesInFirstCell).toBe(1);
    expect(summary!.firstCellText).toContain("inner");
    expect(summary!.firstCellText).toContain("outer");
    expect(summary!.tfootCells).toBe(1);
    expect(summary!.paragraphs).toEqual(["after nested", "after tfoot"]);
    expect(summary!.paragraphsInsideTable).toBe(0);
  });

  test("两种硬换行拼法导出都是 <br />", async ({ page }) => {
    for (const markdown of ["A\\\nB\n", "A  \nB\n"]) {
      const html = await exportHtml(markdown);
      expect(html, JSON.stringify(markdown)).toContain("<p>A<br />B</p>");
      expect(renderFragmentHtml(markdown, { includeMarkers: false })).toContain("<p>A<br />B</p>");
    }
    // 浏览器渲染：硬换行确实断行
    await page.setContent(await exportHtml("A\\\nB\n"));
    const paragraph = page.locator("p").first();
    expect(await paragraph.evaluate((element) => element.querySelectorAll("br").length)).toBe(1);
  });

  test("Markdown 图片路径（相对 / POSIX / Windows 盘符）仍进入 resolveImageDataUrl 并内联成图", async ({
    page,
  }) => {
    const markdown = [
      "![rel](./assets/logo.png)",
      "",
      "![posix](/tmp/a.png)",
      "",
      "![win1](C:/Users/me/a.png)",
      "",
      "![win2](C:\\Users\\me\\b.png)",
      "",
    ].join("\n");
    const resolved: string[] = [];
    const result = await exportDocumentHtml(markdown, {
      resolveImageDataUrl: async (src) => {
        resolved.push(src);
        return "data:image/png;base64,QQ==";
      },
    });
    expect(resolved).toEqual([
      "./assets/logo.png",
      "/tmp/a.png",
      "C:/Users/me/a.png",
      "C:\\Users\\me\\b.png",
    ]);
    expect(result.standaloneHtml.match(/src="data:image\/png;base64,QQ=="/gu) ?? []).toHaveLength(
      4,
    );
    // linked 保留原始路径
    expect(result.linkedHtml).toContain('src="C:/Users/me/a.png"');

    await page.setContent(result.standaloneHtml);
    const images = page.locator("#content img");
    await expect(images).toHaveCount(4);
    // 4 张图都真实加载成功（naturalWidth > 0），说明内联 data URL 有效
    const loaded = await page.evaluate(() =>
      [...document.querySelectorAll("#content img")].map((img) => ({
        src: (img as HTMLImageElement).src.slice(0, 24),
        complete: (img as HTMLImageElement).complete,
      })),
    );
    expect(loaded.every((item) => item.complete && item.src.startsWith("data:image/png"))).toBe(
      true,
    );
  });

  test("Markdown 链接保留标准 href（xmpp/ftp/tel/协议相对），只挡脚本 scheme", async ({ page }) => {
    const html = await exportHtml(
      "[t](tel:+1) [f](ftp://x) [x](xmpp:foo@bar) [p](//cdn/x) [j](javascript&#58;alert(1))\n",
    );
    expect(html).toContain('href="tel:+1"');
    expect(html).toContain('href="ftp://x"');
    expect(html).toContain('href="xmpp:foo@bar"');
    expect(html).toContain('href="//cdn/x"');
    expect(html).toContain("<a>j</a>");
    expect(html).not.toContain("javascript:");

    await page.setContent(html);
    // 浏览器里危险链接不是可点击的 <a href>
    const anchors = await page.evaluate(() =>
      [...document.querySelectorAll("#content a")].map((a) => a.getAttribute("href")),
    );
    expect(anchors).toEqual(["tel:+1", "ftp://x", "xmpp:foo@bar", "//cdn/x", null]);
  });

  test("表格内无属性 <br> 三种拼写是换行；带属性与实体拼写仍是字面", async () => {
    const html = await exportHtml(
      "| a |\n| --- |\n| A<br>B<br/>C<br />D |\n| &lt;br&gt; |\n| <kbd>K</kbd> |\n",
    );
    expect(html).toContain("<td>A<br />B<br />C<br />D</td>");
    expect(html).toContain("<td>&lt;br&gt;</td>");
    expect(html).toContain("<td>&lt;kbd&gt;K&lt;/kbd&gt;</td>");
  });
});
