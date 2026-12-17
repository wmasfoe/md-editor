/**
 * GFM 0.29-gfm 行内规范样例的浏览器实测：删除线（§6.5 #491–493）与扩展自动链接（§6.9 #622–635）。
 *
 * 这里锁的是用户可见行为：
 * - 单 / 双波浪号删除线的可视范围、`~~~not~~~` 保持字面；
 * - 自动链接的 `<a href>` 目的地按 GFM 补齐 scheme（`www.` ⇒ `http://`、裸邮箱 ⇒ `mailto:`），
 *   `xmpp:` 受协议白名单限制不产生 `<a href>`；Cmd/Ctrl+点击的回调收到的是补齐后的绝对 URL。
 */
import { expect, test, type Page } from "@playwright/test";

const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

const GFM_DOCUMENT = [
  "~~Hi~~ Hello, ~there~ world!",
  "",
  "This will ~~~not~~~ strike.",
  "",
  "www.commonmark.org",
  "",
  "foo@bar.baz",
  "",
  "mailto:foo@bar.baz",
  "",
  "xmpp:foo@bar.baz/txt/bin",
  "",
].join("\n");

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

test.describe("GFM 行内规范（删除线 + 扩展自动链接）", () => {
  test("单 / 双波浪号删除线可视范围，三个及以上波浪号保持字面", async ({ page }) => {
    await openHarness(page);
    await replaceDocument(page, GFM_DOCUMENT);

    const strike = page.locator(".cm-md-strikethrough");
    await expect(strike).toHaveCount(2);
    await expect(strike.nth(0)).toHaveText("Hi");
    await expect(strike.nth(1)).toHaveText("there");

    // #493：三个及以上波浪号不转换，界面里仍是字面 `~~~not~~~`。
    await expect(page.locator(".cm-content")).toContainText("This will ~~~not~~~ strike.");
  });

  test("自动链接目的地按 GFM §6.9 补全，xmpp 受协议白名单限制", async ({ page }) => {
    await openHarness(page);
    await replaceDocument(page, GFM_DOCUMENT);

    // `www.` ⇒ `http://www.`（否则 `window.open` 会落到当前站点的相对路径）。
    const wwwLink = page.locator(".cm-md-link").filter({ hasText: /^www\.commonmark\.org$/u });
    await expect(wwwLink).toHaveAttribute("href", "http://www.commonmark.org");

    // 裸邮箱 ⇒ `mailto:`。
    const bareEmail = page.locator(".cm-md-link").filter({ hasText: /^foo@bar\.baz$/u });
    await expect(bareEmail).toHaveAttribute("href", "mailto:foo@bar.baz");

    // 裸 `mailto:` 自动链接保留整段文本与目的地（不回退成裸邮箱）。
    const mailtoLink = page.locator(".cm-md-link").filter({ hasText: /^mailto:foo@bar\.baz$/u });
    await expect(mailtoLink).toHaveCount(1);
    await expect(mailtoLink).toHaveAttribute("href", "mailto:foo@bar.baz");

    // `xmpp:` 只到 `/txt`（#635，第二个 `/` 不属于链接），且因协议白名单没有 `<a href>`。
    const xmppLink = page.locator(".cm-md-link").filter({ hasText: /^xmpp:foo@bar\.baz\/txt$/u });
    await expect(xmppLink).toHaveCount(1);
    await expect(xmppLink).not.toHaveAttribute("href", /.*/u);

    // Cmd/Ctrl+点击回调收到补齐后的绝对 URL（真实导航目的地）。
    await wwwLink.click({ modifiers: [MOD_KEY === "Meta" ? "Meta" : "Control"] });
    await expect.poll(() => openedLinks(page)).toEqual(["http://www.commonmark.org"]);

    await replaceDocument(page, GFM_DOCUMENT);
    const bareEmailAgain = page.locator(".cm-md-link").filter({ hasText: /^foo@bar\.baz$/u });
    await bareEmailAgain.click({ modifiers: [MOD_KEY === "Meta" ? "Meta" : "Control"] });
    await expect
      .poll(() => openedLinks(page))
      .toEqual(["http://www.commonmark.org", "mailto:foo@bar.baz"]);
  });

  test("自动链接尾点：链接标签与 href 都不含尾点（与导出一致）", async ({ page }) => {
    await openHarness(page);
    await replaceDocument(page, "mailto:a@b.c..\n\nxmpp:foo@bar.baz/txt.\n");

    // 链接标签文本不带尾点（记录层裁剪后 contentRange 与 fullRange 一致）。
    const mailtoLink = page.locator(".cm-md-link").filter({ hasText: /^mailto:a@b\.c$/u });
    await expect(mailtoLink).toHaveCount(1);
    await expect(mailtoLink).toHaveText("mailto:a@b.c");
    await expect(mailtoLink).toHaveAttribute("href", "mailto:a@b.c");

    const xmppLink = page.locator(".cm-md-link").filter({ hasText: /^xmpp:foo@bar\.baz\/txt$/u });
    await expect(xmppLink).toHaveCount(1);
    await expect(xmppLink).toHaveText("xmpp:foo@bar.baz/txt");

    // 尾点仍作为普通文本留在链接外。
    await expect(page.locator(".cm-content")).toContainText("mailto:a@b.c..");
  });
});
