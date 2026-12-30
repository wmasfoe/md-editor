import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, expect, firefox, webkit } from "@playwright/test";

const baseUrl = process.env.SITE_BROWSER_URL ?? "http://127.0.0.1:3000/";
const home = new URL("/", baseUrl).href;
const viewport = { width: 1440, height: 900 };
const focusDemo = "[data-focus-editor]";

function readPageScroll() {
  const footer = document.querySelector("footer").getBoundingClientRect();
  const download = document.querySelector("#download").getBoundingClientRect();
  return {
    top: scrollY,
    remaining: document.documentElement.scrollHeight - innerHeight - scrollY,
    footerVisible: footer.top < innerHeight && footer.bottom > 0,
    downloadVisible: download.top < innerHeight && download.bottom > 0,
  };
}

for (const browserType of [chromium, firefox, webkit]) {
  test(`${browserType.name()} keeps page scroll and editor interaction after a late focus demo mount`, async () => {
    // Use a fresh macOS Firefox home, as Playwright's profile alone does not isolate Quartz state.
    const firefoxHome =
      browserType === firefox && process.platform === "darwin"
        ? await mkdtemp(join(tmpdir(), "site-scroll-"))
        : null;
    let browser;
    try {
      browser = await browserType.launch({
        ...(firefoxHome && {
          env: { ...process.env, CFFIXED_USER_HOME: firefoxHome },
          downloadsPath: firefoxHome,
        }),
      });
      const page = await browser.newPage({ viewport, locale: "en-US" });
      const release = Promise.withResolvers();
      let focusChunkHeld = false;
      await page.route("**/_next/static/chunks/*.js", async (route) => {
        const response = await route.fetch();
        // Identify this lazy module by its rendered marker so the test can use any production build.
        if ((await response.text()).includes('"data-focus-editor"')) {
          focusChunkHeld = true;
          await release.promise;
        }
        await route.fulfill({ response });
      });

      try {
        await page.goto(home, { waitUntil: "domcontentloaded" });
        await expect(page.locator("#hero")).toHaveAttribute("data-draw-state", "running");
        await page.mouse.move(1401, 370);
        for (let step = 0; step < 12; step++) {
          await page.mouse.wheel(0, 850);
          await page.waitForTimeout(75);
        }
        await expect.poll(() => focusChunkHeld).toBe(true);
        await expect(page.locator(focusDemo)).toHaveCount(0);
        await expect
          .poll(async () => (await page.evaluate(readPageScroll)).remaining)
          .toBeLessThan(5);
      } finally {
        release.resolve();
      }

      const editor = page.locator(`${focusDemo} .cm-content`);
      await expect(editor).toHaveClass(/cm-md-focus-mode/);
      // The scroll request runs at the next editor measure, after the DOM is committed.
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const atBottom = await page.evaluate(readPageScroll);
      assert.ok(
        atBottom.remaining < 5 && atBottom.footerVisible && atBottom.downloadVisible,
        JSON.stringify(atBottom),
      );
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), "BODY");
      await expect(editor.locator(".cm-md-focus-active").first()).toContainText("Focus Writing");
      await expect(editor.locator(".cm-md-focus-dim").first()).toBeAttached();

      await page.goto(new URL("#details", home).href);
      await expect(page.locator("#details h2")).toBeInViewport();
      const paragraph = editor.locator(".cm-line", {
        hasText: "Only the paragraph you are editing",
      });
      await paragraph.click({ position: { x: 5, y: 7 } });
      await expect(editor).toBeFocused();
      await expect(paragraph).toHaveClass(/cm-md-focus-active/);
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+ArrowRight");
      assert.equal(await page.evaluate(() => getSelection()?.toString()), "O");
      await page.keyboard.insertText("Still editable. ");
      await expect(editor).toContainText("Still editable.");

      await page.goto(new URL("#features", home).href);
      const writingDemo = page.locator('#features [data-draw-scene="writing"]');
      const writingMode = writingDemo.locator(".cm-editor");
      const placeWritingDemo = (progress) =>
        writingDemo.evaluate((node, fraction) => {
          const box = node.getBoundingClientRect();
          const target = innerHeight - fraction * (innerHeight + box.height);
          window.scrollBy({ top: box.top - target, behavior: "instant" });
        }, progress);
      await placeWritingDemo(0.72);
      await expect(writingMode).toHaveAttribute("data-editor-mode", "source");
      await placeWritingDemo(0.32);
      await expect(writingMode).toHaveAttribute("data-editor-mode", "wysiwyg");
      const modes = page.locator("#features [role=radio]");
      await modes.first().focus();
      await page.keyboard.press("ArrowRight");
      await expect(modes.last()).toBeFocused();
      await expect(modes.last()).toHaveAttribute("aria-checked", "true");
      await expect(writingMode).toHaveAttribute("data-editor-mode", "source");
      const writing = page.locator("#features .cm-content");
      const scroller = page.locator("#features .cm-scroller");
      await writing.click();
      await page.keyboard.insertText(
        Array.from({ length: 40 }, (_, line) => `Line ${line + 1}\n`).join(""),
      );
      await expect
        .poll(() => scroller.evaluate((node) => node.scrollHeight - node.clientHeight))
        .toBeGreaterThan(400);
      await scroller.evaluate((node) => {
        node.scrollTop = 0;
      });
      await scroller.hover();
      const pageTop = (await page.evaluate(readPageScroll)).top;
      await page.mouse.wheel(0, 160);
      await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
      assert.ok(Math.abs((await page.evaluate(readPageScroll)).top - pageTop) < 2);
    } finally {
      await browser?.close();
      // macOS may restrict removal of subdirectories created under the isolated home.
      if (firefoxHome)
        await rm(firefoxHome, { recursive: true, force: true }).catch((error) => {
          if (error.code !== "EACCES" && error.code !== "EPERM") throw error;
        });
    }
  });
}
