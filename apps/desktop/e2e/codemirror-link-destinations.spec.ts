import { expect, test, type Page } from "@playwright/test";
import { openFullApp } from "./editor-e2e-helpers";

const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

const HARNESS_DOCUMENT = [
  "www.example.com/a",
  "",
  "foo@example.com",
  "",
  "<z@example.com>",
  "",
  "https://example.com/protocol?x=1&amp;y=2",
  "",
  "<https://example.com/angle?x=1&amp;y=2>",
  "",
  "mailto:foo@example.com",
  "",
  "xmpp:foo@example.com/res",
  "",
  "[显式](https://example.com/explicit?x=1&amp;y=2)",
  "",
  "[一次](https://example.com/once?x=1&amp;amp;y=2)",
  "",
  "[未知](https://example.com/unknown?x=1&bogus;&y=2)",
  "",
  "[转义](doc\\(1\\).md)",
  "",
  "[本地](./docs/a.md?x=1&amp;y=2#part)",
  "",
  "[锚点](#section)",
  "",
  "[空锚点](#)",
  "",
  "[编码](/a%20b%2Fc?q=%26amp%3B)",
  "",
  "[危险](&#106;avascript:alert(1))",
  "",
  "[控制](/a&#10;b)",
  "",
  "[引用][ref]",
  "",
  "[ref]: https://example.com/ref?x=1&amp;y=2",
].join("\n");

interface ExpectedLink {
  readonly text: string;
  readonly href: string | null;
}

const HARNESS_LINKS: readonly ExpectedLink[] = [
  { text: "www.example.com/a", href: "http://www.example.com/a" },
  { text: "foo@example.com", href: "mailto:foo@example.com" },
  { text: "z@example.com", href: "mailto:z@example.com" },
  {
    text: "https://example.com/protocol?x=1&amp;y=2",
    href: "https://example.com/protocol?x=1&amp;y=2",
  },
  {
    text: "https://example.com/angle?x=1&amp;y=2",
    href: "https://example.com/angle?x=1&amp;y=2",
  },
  { text: "mailto:foo@example.com", href: "mailto:foo@example.com" },
  { text: "xmpp:foo@example.com/res", href: null },
  { text: "显式", href: "https://example.com/explicit?x=1&y=2" },
  { text: "一次", href: "https://example.com/once?x=1&amp;y=2" },
  { text: "未知", href: "https://example.com/unknown?x=1&bogus;&y=2" },
  { text: "转义", href: "doc(1).md" },
  { text: "本地", href: "./docs/a.md?x=1&y=2#part" },
  { text: "锚点", href: "#section" },
  { text: "空锚点", href: "#" },
  { text: "编码", href: "/a%20b%2Fc?q=%26amp%3B" },
  { text: "危险", href: null },
  { text: "控制", href: null },
  { text: "引用", href: "https://example.com/ref?x=1&y=2" },
];

const APP_DOCUMENT = [
  "www.example.com/a",
  "",
  "<z@example.com>",
  "",
  "foo@example.com",
  "",
  "[显式](https://example.com/explicit?x=1&amp;y=2)",
  "",
  "[本地](./other.md)",
  "",
  "[锚点](#section)",
  "",
  "## section",
  "",
].join("\n");

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function linkByText(page: Page, text: string) {
  return page
    .locator(".cm-md-link")
    .filter({ hasText: new RegExp(`^${escapeRegExp(text)}$`, "u") });
}

async function openHarness(page: Page): Promise<void> {
  await page.goto("/?surface=codemirror-editor&mdx=1");
  await expect
    .poll(() => page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.isReady() ?? false))
    .toBe(true);
  await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.mountEditor());
  await expect(page.locator(".cm-editor")).toHaveCount(1);
}

async function replaceDocument(page: Page, markdown: string): Promise<void> {
  await page.evaluate((source) => {
    window.__CODEMIRROR_EDITOR_E2E__?.replaceDocument(source, "wysiwyg");
  }, markdown);
}

async function openedLinks(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.getOpenedLinks() ?? []);
}

async function diagnosticsMarkdown(page: Page): Promise<string> {
  return page.evaluate(
    () => window.__CODEMIRROR_EDITOR_E2E__?.getDiagnostics().renderer?.markdown ?? "",
  );
}

async function appMarkdown(page: Page): Promise<string> {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.markdown ?? "");
}

async function appOpenedTargets(page: Page): Promise<readonly string[]> {
  return page.evaluate(
    () => (window as unknown as { __openedTargets?: readonly string[] }).__openedTargets ?? [],
  );
}

test.describe("编辑视图链接目的地按语法解析", () => {
  test("DOM href、Cmd/Ctrl 点击与 Mod-Enter 使用同一目标，危险目标 fail-closed，源码不变", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, HARNESS_DOCUMENT);
    await expect(page.locator(".cm-md-link")).toHaveCount(HARNESS_LINKS.length);

    const domLinks = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".cm-content .cm-md-link")).map((element) => ({
        text: element.textContent ?? "",
        tag: element.tagName.toLowerCase(),
        href: element.getAttribute("href"),
      })),
    );
    expect(domLinks.map(({ text, href }) => ({ text, href }))).toEqual(
      HARNESS_LINKS.map(({ text, href }) => ({ text, href })),
    );
    for (let index = 0; index < domLinks.length; index += 1) {
      const expected = HARNESS_LINKS[index];
      if (expected.href === null) {
        expect(domLinks[index].tag, `${expected.text} 不应渲染为真 <a>`).not.toBe("a");
      } else {
        expect(domLinks[index].tag, `${expected.text} 应渲染为真 <a>`).toBe("a");
      }
    }

    const openedExpected: string[] = [];
    for (const entry of HARNESS_LINKS) {
      const link = linkByText(page, entry.text);
      await expect(link, `${entry.text} 应只有一个可定位的链接元素`).toHaveCount(1);
      if (entry.href === null) {
        await link.click({ modifiers: [MOD_KEY] });
        expect(await openedLinks(page), `${entry.text} 危险目标不得触发打开`).toEqual(
          openedExpected,
        );
        continue;
      }
      await expect(link, `${entry.text} 的 DOM href`).toHaveAttribute("href", entry.href);
      await link.click({ modifiers: [MOD_KEY] });
      openedExpected.push(entry.href);
      await expect
        .poll(() => openedLinks(page), { message: `Cmd/Ctrl+点击 ${entry.text}` })
        .toEqual(openedExpected);
    }

    for (const entry of HARNESS_LINKS) {
      if (entry.href === null) {
        continue;
      }
      const position = HARNESS_DOCUMENT.indexOf(entry.text);
      expect(position, `${entry.text} 在源码中存在`).toBeGreaterThanOrEqual(0);
      await page.evaluate((at) => {
        window.__CODEMIRROR_EDITOR_E2E__?.setSelection(at, at);
      }, position);
      await page.keyboard.press(`${MOD_KEY}+Enter`);
      openedExpected.push(entry.href);
      await expect
        .poll(() => openedLinks(page), { message: `Mod-Enter ${entry.text}` })
        .toEqual(openedExpected);
      expect(await diagnosticsMarkdown(page), `Mod-Enter ${entry.text} 不得改源码`).toBe(
        HARNESS_DOCUMENT,
      );
    }

    // 普通点击仍是 reveal 源码，不触发打开。
    await replaceDocument(page, HARNESS_DOCUMENT);
    const beforeNormalClick = (await openedLinks(page)).length;
    await linkByText(page, "显式").click();
    expect(await openedLinks(page), "普通点击不得触发打开").toHaveLength(beforeNormalClick);
    await expect
      .poll(async () => {
        return page.evaluate(
          () =>
            window.__CODEMIRROR_EDITOR_E2E__?.getDiagnostics().renderer?.wysiwygProjection
              ?.activeSyntaxIds.length ?? 0,
        );
      })
      .toBeGreaterThan(0);
    expect(await diagnosticsMarkdown(page), "交互全过程保留 Markdown 源码").toBe(HARNESS_DOCUMENT);
  });

  test("完整桌面外壳拦截 window.open：www/邮箱/实体目标正确，锚点本地跳转，保存回读源码不变", async ({
    page,
  }) => {
    await openFullApp(page);
    await page.evaluate(async (markdown) => {
      const editor = window.__MD_EDITOR_E2E__!;
      editor.setWorkspaceFiles({
        "/fixtures/links.md": markdown,
        "/fixtures/other.md": "# Other\n",
      });
      await editor.openFolder();
      await editor.openFixture("/fixtures/links.md");
    }, APP_DOCUMENT);
    await expect
      .poll(() => page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath))
      .toBe("/fixtures/links.md");
    await expect(page.locator(".cm-md-link")).toHaveCount(6);

    await expect(linkByText(page, "显式")).toHaveAttribute(
      "href",
      "https://example.com/explicit?x=1&y=2",
    );
    await expect(linkByText(page, "本地")).toHaveAttribute("href", "./other.md");
    await expect(linkByText(page, "锚点")).toHaveAttribute("href", "#section");

    const urlBefore = page.url();
    await page.evaluate(() => {
      const holder = window as unknown as { __openedTargets: string[] };
      holder.__openedTargets = [];
      window.open = ((url?: string | URL) => {
        holder.__openedTargets.push(String(url));
        return null;
      }) as typeof window.open;
    });

    const externalLinks = [
      { text: "www.example.com/a", target: "http://www.example.com/a" },
      { text: "z@example.com", target: "mailto:z@example.com" },
      { text: "foo@example.com", target: "mailto:foo@example.com" },
      { text: "显式", target: "https://example.com/explicit?x=1&y=2" },
    ] as const;
    const openedExpected: string[] = [];
    for (const { text, target } of externalLinks) {
      await linkByText(page, text).click({ modifiers: [MOD_KEY] });
      openedExpected.push(target);
      await expect
        .poll(() => appOpenedTargets(page), { message: `打开器收到 ${text} 的目标` })
        .toEqual(openedExpected);
    }
    expect(page.url(), "打开外链不得导航当前页面").toBe(urlBefore);
    expect(await appMarkdown(page), "打开前后源码不变").toBe(APP_DOCUMENT);

    // 本地锚点仍走既有 app-ui 标题解析与滚动链路（不经过外部打开器）。
    await linkByText(page, "锚点").click({ modifiers: [MOD_KEY] });
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.selectionHead ?? -1,
        ),
      )
      .toBe(APP_DOCUMENT.indexOf("## section"));
    expect(await appOpenedTargets(page)).toEqual(openedExpected);
    await expect(page.locator("[role='alert']")).toHaveCount(0);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
    const saved = await page.evaluate(
      () => window.__MD_EDITOR_E2E__!.getDiagnostics().platform.saveLog.at(-1) ?? null,
    );
    expect(saved?.filePath).toBe("/fixtures/links.md");
    expect(saved?.markdownLf).toBe(APP_DOCUMENT);
    expect(
      await page.evaluate(() =>
        window.__MD_EDITOR_E2E__!.readPersistedMarkdown("/fixtures/links.md"),
      ),
    ).toBe(APP_DOCUMENT);
    expect(
      await page.evaluate(
        () => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.markdown ?? "",
      ),
    ).toBe(APP_DOCUMENT);
  });
});
