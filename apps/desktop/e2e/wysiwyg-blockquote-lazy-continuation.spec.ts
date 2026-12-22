import { expect, test, type Page } from "@playwright/test";
import { renderStaticHtml } from "@md-editor/compiler";

/**
 * 引用 lazy continuation 与分段规划真实浏览器回归（Chromium / WebKit）。
 *
 * 锁定：
 * - 合法省略 marker 的续行与显式续行行有同一引用左边线（computed style 校验）；
 * - 行末真实 Enter 生成「原前两行 + 单独 >/<深度> 分隔行 + >/<深度> 新段前缀」；
 * - 保存写入磁盘夹具（内存持久化）并重新打开后字节与 DOM 边线一致；
 * - 保存出的 Markdown 经 compiler 编译为 `<blockquote>` 内两个 `<p>`；
 * - 引用内嵌有序/任务列表继续按更内层列表结构执行。
 */

const ROOT = "/fixtures";
const QUOTE_PATH = `${ROOT}/quote-lazy.md`;
const OTHER_PATH = `${ROOT}/other.md`;

interface QuoteLineStyle {
  readonly text: string;
  readonly quote: boolean;
  readonly borderLeftWidth: string;
  readonly borderLeftStyle: string;
  readonly borderLeftColor: string;
  readonly paddingLeft: string;
}

async function openQuoteFixture(page: Page, initialMarkdown: string): Promise<void> {
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 30_000 });
  await page.evaluate(
    async ({ markdown, quotePath, otherPath }) => {
      const editor = window.__MD_EDITOR_E2E__!;
      editor.setWorkspaceFiles({
        [quotePath]: markdown,
        [otherPath]: "# Other\n",
      });
      await editor.openFolder();
      await editor.openFixture(quotePath);
    },
    { markdown: initialMarkdown, quotePath: QUOTE_PATH, otherPath: OTHER_PATH },
  );
  await expect(page.locator(".cm-editor")).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => getFilePath(page)).toBe(QUOTE_PATH);
  await expect.poll(() => getMarkdown(page)).toBe(initialMarkdown);
}

async function getMarkdown(page: Page): Promise<string> {
  const diagnostics = await page.evaluate(() => window.__MD_EDITOR_E2E__?.getDiagnostics());
  return diagnostics?.renderer?.markdown ?? diagnostics?.snapshot?.markdown ?? "";
}

async function getFilePath(page: Page): Promise<string | null> {
  return page.evaluate(() => window.__MD_EDITOR_E2E__?.getDiagnostics().snapshot.filePath ?? null);
}

async function getSelectionHead(page: Page): Promise<number> {
  return page.evaluate(
    () => window.__MD_EDITOR_E2E__?.getDiagnostics().renderer?.selectionHead ?? -1,
  );
}

async function getPersistedMarkdown(page: Page, path: string): Promise<string | null> {
  return page.evaluate(
    (target) => window.__MD_EDITOR_E2E__?.readPersistedMarkdown(target) ?? null,
    path,
  );
}

async function setCaretAtEnd(page: Page, markdown: string): Promise<void> {
  await page.evaluate((position) => {
    window.__MD_EDITOR_E2E__!.setSelection(position, position);
  }, markdown.length);
}

async function quoteLineStyles(page: Page): Promise<readonly QuoteLineStyle[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll(".cm-content > .cm-line")).map((element) => {
      const style = getComputedStyle(element);
      return {
        text: element.textContent ?? "",
        quote: element.classList.contains("cm-md-block-line--quote"),
        borderLeftWidth: style.borderLeftWidth,
        borderLeftStyle: style.borderLeftStyle,
        borderLeftColor: style.borderLeftColor,
        paddingLeft: style.paddingLeft,
      };
    }),
  );
}

function expectQuoteBorder(
  lines: readonly QuoteLineStyle[],
  expectedTexts: readonly string[],
): readonly QuoteLineStyle[] {
  const matched = expectedTexts.map((text) => {
    const line = lines.find((candidate) => candidate.text.trim().endsWith(text));
    expect(line, `缺少可见引用行 ${JSON.stringify(text)}`).toBeDefined();
    return line!;
  });
  for (const line of matched) {
    expect(line.quote).toBe(true);
    expect(line.borderLeftStyle).toBe("solid");
    expect(Number.parseFloat(line.borderLeftWidth)).toBeGreaterThan(0);
    expect(line.borderLeftColor).not.toBe("rgba(0, 0, 0, 0)");
  }
  const baseline = matched[0]!;
  for (const line of matched.slice(1)) {
    expect(line.borderLeftWidth).toBe(baseline.borderLeftWidth);
    expect(line.borderLeftColor).toBe(baseline.borderLeftColor);
    expect(line.paddingLeft).toBe(baseline.paddingLeft);
  }
  return matched;
}

function expectTwoQuoteParagraphs(markdown: string, expectedTexts: readonly string[]): void {
  const { html } = renderStaticHtml(markdown, { includeMarkers: false });
  const blockquotes = [...html.matchAll(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi)].map(
    (match) => match[1] ?? "",
  );
  expect(blockquotes).toHaveLength(1);
  const paragraphs = blockquotes[0]!.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) ?? [];
  expect(paragraphs).toHaveLength(2);
  for (const text of expectedTexts) {
    expect(paragraphs.join("")).toContain(text);
  }
}

function expectListQuoteOwnership(
  markdown: string,
  expectedTexts: readonly string[],
  expectedListItemCount: number,
): void {
  const { html } = renderStaticHtml(markdown, { includeMarkers: false });
  expect(html).toMatch(/<(?:ul|ol)\b/i);
  expect([...html.matchAll(/<li\b[^>]*>/gi)]).toHaveLength(expectedListItemCount);
  const blockquotes = [...html.matchAll(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi)];
  expect(blockquotes).toHaveLength(1);
  const blockquoteStart = html.indexOf("<blockquote");
  const blockquoteEnd = html.indexOf("</blockquote>", blockquoteStart) + "</blockquote>".length;
  const listItemStart = html.lastIndexOf("<li", blockquoteStart);
  const listItemEnd = html.indexOf("</li>", blockquoteStart);
  expect(listItemStart).toBeGreaterThanOrEqual(0);
  expect(listItemEnd).toBeGreaterThanOrEqual(blockquoteEnd);
  expect(html.slice(listItemStart, blockquoteStart)).toContain("<li");
  expect(html.slice(blockquoteEnd, listItemEnd).trim()).toBe("");
  const paragraphs = (blockquotes[0]![1] ?? "").match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) ?? [];
  expect(paragraphs).toHaveLength(2);
  for (const text of expectedTexts) {
    expect(paragraphs.join("")).toContain(text);
  }
}

const SEEDS: readonly {
  readonly label: string;
  readonly source: string;
  readonly afterEnter: string;
  readonly saved: string;
}[] = [
  {
    label: "显式续行种子",
    source: "> alpha\n> beta",
    afterEnter: "> alpha\n> beta\n>\n> ",
    saved: "> alpha\n> beta\n>\n> third",
  },
  {
    label: "合法省略前缀 lazy 续行种子",
    source: "> alpha\nbeta",
    afterEnter: "> alpha\nbeta\n>\n> ",
    saved: "> alpha\nbeta\n>\n> third",
  },
  {
    label: "嵌套 lazy 续行按当前层级前缀",
    source: "> > alpha\nbeta",
    afterEnter: "> > alpha\nbeta\n> >\n> > ",
    saved: "> > alpha\nbeta\n> >\n> > third",
  },
];

for (const seed of SEEDS) {
  test(`${seed.label}：真实 Enter + 输入 + 保存重开 + DOM 引用边线 + HTML 两段`, async ({
    page,
  }) => {
    await openQuoteFixture(page, seed.source);

    const initialLines = await quoteLineStyles(page);
    expectQuoteBorder(initialLines, ["alpha", "beta"]);

    await setCaretAtEnd(page, seed.source);
    await expect.poll(() => getSelectionHead(page)).toBe(seed.source.length);
    await page.keyboard.press("Enter");
    await expect.poll(() => getMarkdown(page)).toBe(seed.afterEnter);
    await expect.poll(() => getSelectionHead(page)).toBe(seed.afterEnter.length);
    await page.keyboard.type("third");
    await expect.poll(() => getMarkdown(page)).toBe(seed.saved);
    await expect.poll(() => getSelectionHead(page)).toBe(seed.saved.length);

    const editedLines = await quoteLineStyles(page);
    expectQuoteBorder(editedLines, ["alpha", "beta", "third"]);

    expectTwoQuoteParagraphs(seed.saved, ["alpha", "beta", "third"]);

    await page.evaluate(async () => {
      await window.__MD_EDITOR_E2E__!.save();
    });
    await expect.poll(() => getPersistedMarkdown(page, QUOTE_PATH)).toBe(seed.saved);

    // 真实重开：先切到另一篇已保存文档，再从持久化夹具打开刚保存的引用文档。
    await page.evaluate(async (otherPath) => {
      await window.__MD_EDITOR_E2E__!.openFixture(otherPath);
    }, OTHER_PATH);
    await expect.poll(() => getFilePath(page)).toBe(OTHER_PATH);
    await page.evaluate(async (quotePath) => {
      await window.__MD_EDITOR_E2E__!.openFixture(quotePath);
    }, QUOTE_PATH);
    await expect.poll(() => getFilePath(page)).toBe(QUOTE_PATH);
    await expect.poll(() => getMarkdown(page)).toBe(seed.saved);

    const reopenedLines = await quoteLineStyles(page);
    expectQuoteBorder(reopenedLines, ["alpha", "beta", "third"]);
  });
}

test("引用内嵌有序列表继续不被外层引用分段拦截", async ({ page }) => {
  await openQuoteFixture(page, "> 1. item");
  await setCaretAtEnd(page, "> 1. item");
  await page.keyboard.press("Enter");
  await expect.poll(() => getMarkdown(page)).toBe("> 1. item\n> 2. ");
  await expect.poll(() => getSelectionHead(page)).toBe("> 1. item\n> 2. ".length);
});

test("引用内嵌任务列表继续不被外层引用分段拦截", async ({ page }) => {
  await openQuoteFixture(page, "> - [ ] task");
  await setCaretAtEnd(page, "> - [ ] task");
  await page.keyboard.press("Enter");
  await expect.poll(() => getMarkdown(page)).toBe("> - [ ] task\n> - [ ] ");
  await expect.poll(() => getSelectionHead(page)).toBe("> - [ ] task\n> - [ ] ".length);
});

const LIST_SEEDS: readonly {
  readonly label: string;
  readonly source: string;
  readonly afterEnter: string;
  readonly typeText: string;
  readonly saved: string;
  readonly initialBorder: readonly string[];
  readonly finalBorder: readonly string[];
  readonly htmlTexts: readonly string[];
  readonly listItemCount: number;
}[] = [
  {
    label: "无序列表项内嵌引用显式种子",
    source: "- > alpha",
    afterEnter: "- > alpha\n  >\n  > ",
    typeText: "beta",
    saved: "- > alpha\n  >\n  > beta",
    initialBorder: ["alpha"],
    finalBorder: ["alpha", "beta"],
    htmlTexts: ["alpha", "beta"],
    listItemCount: 1,
  },
  {
    label: "有序列表项内嵌引用显式种子",
    source: "1. > alpha",
    afterEnter: "1. > alpha\n   >\n   > ",
    typeText: "beta",
    saved: "1. > alpha\n   >\n   > beta",
    initialBorder: ["alpha"],
    finalBorder: ["alpha", "beta"],
    htmlTexts: ["alpha", "beta"],
    listItemCount: 1,
  },
  {
    label: "两位数有序列表容器宽度",
    source: "10. > alpha",
    afterEnter: "10. > alpha\n    >\n    > ",
    typeText: "beta",
    saved: "10. > alpha\n    >\n    > beta",
    initialBorder: ["alpha"],
    finalBorder: ["alpha", "beta"],
    htmlTexts: ["alpha", "beta"],
    listItemCount: 1,
  },
  {
    label: "列表项内引用省略前缀 lazy 续行种子",
    source: "- > alpha\nbeta",
    afterEnter: "- > alpha\nbeta\n  >\n  > ",
    typeText: "third",
    saved: "- > alpha\nbeta\n  >\n  > third",
    initialBorder: ["alpha", "beta"],
    finalBorder: ["alpha", "beta", "third"],
    htmlTexts: ["alpha", "beta", "third"],
    listItemCount: 1,
  },
  {
    label: "列表项内引用显式续行种子",
    source: "- > alpha\n  > beta",
    afterEnter: "- > alpha\n  > beta\n  >\n  > ",
    typeText: "third",
    saved: "- > alpha\n  > beta\n  >\n  > third",
    initialBorder: ["alpha", "beta"],
    finalBorder: ["alpha", "beta", "third"],
    htmlTexts: ["alpha", "beta", "third"],
    listItemCount: 1,
  },
  {
    label: "嵌套列表项内嵌引用按容器链缩进",
    source: "- parent\n  - > alpha",
    afterEnter: "- parent\n  - > alpha\n    >\n    > ",
    typeText: "beta",
    saved: "- parent\n  - > alpha\n    >\n    > beta",
    initialBorder: ["alpha"],
    finalBorder: ["alpha", "beta"],
    htmlTexts: ["alpha", "beta"],
    listItemCount: 2,
  },
];

for (const seed of LIST_SEEDS) {
  test(`${seed.label}：真实 Enter + 输入 + 保存重开 + 列表/引用归属 HTML`, async ({ page }) => {
    await openQuoteFixture(page, seed.source);

    const initialLines = await quoteLineStyles(page);
    expectQuoteBorder(initialLines, seed.initialBorder);

    await setCaretAtEnd(page, seed.source);
    await page.keyboard.press("Enter");
    await expect.poll(() => getMarkdown(page)).toBe(seed.afterEnter);
    await expect.poll(() => getSelectionHead(page)).toBe(seed.afterEnter.length);
    await page.keyboard.type(seed.typeText);
    await expect.poll(() => getMarkdown(page)).toBe(seed.saved);
    await expect.poll(() => getSelectionHead(page)).toBe(seed.saved.length);

    const editedLines = await quoteLineStyles(page);
    expectQuoteBorder(editedLines, seed.finalBorder);
    expectListQuoteOwnership(seed.saved, seed.htmlTexts, seed.listItemCount);

    await page.evaluate(async () => {
      await window.__MD_EDITOR_E2E__!.save();
    });
    await expect.poll(() => getPersistedMarkdown(page, QUOTE_PATH)).toBe(seed.saved);

    await page.evaluate(async (otherPath) => {
      await window.__MD_EDITOR_E2E__!.openFixture(otherPath);
    }, OTHER_PATH);
    await expect.poll(() => getFilePath(page)).toBe(OTHER_PATH);
    await page.evaluate(async (quotePath) => {
      await window.__MD_EDITOR_E2E__!.openFixture(quotePath);
    }, QUOTE_PATH);
    await expect.poll(() => getFilePath(page)).toBe(QUOTE_PATH);
    await expect.poll(() => getMarkdown(page)).toBe(seed.saved);

    const reopenedLines = await quoteLineStyles(page);
    expectQuoteBorder(reopenedLines, seed.finalBorder);
  });
}

test("列表项内引用行中/选区真实 Enter 在完整容器前缀下拆段", async ({ page }) => {
  await openQuoteFixture(page, "- > alphaBetaDelta");
  const source = "- > alphaBetaDelta";
  const from = source.indexOf("Beta");
  await page.evaluate(
    ({ start, end }) => {
      window.__MD_EDITOR_E2E__!.setSelection(start, end);
    },
    { start: from, end: from + "Beta".length },
  );
  await page.keyboard.press("Enter");
  await expect.poll(() => getMarkdown(page)).toBe("- > alpha\n  >\n  > Delta");
  await expect.poll(() => getSelectionHead(page)).toBe("- > alpha\n  >\n  > ".length);
});
