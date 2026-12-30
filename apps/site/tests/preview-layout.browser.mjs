import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, expect, firefox, webkit } from "@playwright/test";

const baseUrl = process.env.SITE_BROWSER_URL ?? "http://127.0.0.1:3000/";
const home = new URL("/", baseUrl).href;

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};
const LOCALES = ["en-US", "zh-CN"];

async function withEngine(engineType, run) {
  const firefoxHome =
    engineType === firefox && process.platform === "darwin"
      ? await mkdtemp(join(tmpdir(), "site-preview-layout-"))
      : null;
  const browser = await engineType.launch({
    ...(firefoxHome && {
      env: { ...process.env, CFFIXED_USER_HOME: firefoxHome },
      downloadsPath: firefoxHome,
    }),
  });
  try {
    await run(browser);
  } finally {
    await browser.close().catch(() => {});
    if (firefoxHome) {
      // macOS may restrict removal of subdirectories created under the isolated home.
      await rm(firefoxHome, { recursive: true, force: true }).catch((error) => {
        if (error.code !== "EACCES" && error.code !== "EPERM") throw error;
      });
    }
  }
}

function scrollToSelector(page, selector, offset = 80) {
  return page.evaluate(
    ([target, inset]) => {
      const element = document.querySelector(target);
      if (!element) throw new Error(`Missing scroll target: ${target}`);
      window.scrollTo(0, Math.max(0, element.getBoundingClientRect().top + scrollY - inset));
    },
    [selector, offset],
  );
}

function readLayout() {
  const selectors = {
    details: "#details",
    searchVisual: '.sf-detail[data-id="search"] .sf-detail__visual',
    focusVisual: '.sf-detail[data-id="focus"] .sf-detail__visual',
    themes: "#themes",
    sheet: "#themes .sf-theme-sheet",
    mdx: "#mdx",
    mdxTitle: "#sf-mdx-title",
  };
  const measured = {};
  for (const [key, selector] of Object.entries(selectors)) {
    const element = document.querySelector(selector);
    if (!element) {
      measured[key] = null;
      continue;
    }
    const rect = element.getBoundingClientRect();
    measured[key] = {
      height: Math.round(rect.height * 10) / 10,
      docTop: Math.round((rect.top + scrollY) * 10) / 10,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    };
  }
  const sheet = document.querySelector("#themes .sf-theme-sheet");
  const focusBody = document.querySelector('.sf-detail[data-id="focus"] .sf-focus-editor__body');
  const focusContent = document.querySelector(
    '.sf-detail[data-id="focus"] .cm-content, .sf-detail[data-id="focus"] .sf-doc-reserve',
  );
  const focusBodyRect = focusBody?.getBoundingClientRect();
  const focusContentRect = focusContent?.getBoundingClientRect();
  return {
    ...measured,
    docHeight: Math.round(document.documentElement.scrollHeight * 10) / 10,
    detailsPlaceholder:
      Boolean(document.querySelector(".sf-search[data-search-placeholder]")) &&
      Boolean(document.querySelector("[data-focus-placeholder]")),
    detailsReal:
      Boolean(document.querySelector(".sf-search:not([data-search-placeholder])")) &&
      Boolean(document.querySelector("[data-focus-editor]")),
    themePlaceholder: Boolean(sheet?.querySelector(".sf-doc-reserve")),
    themeReal: Boolean(sheet?.querySelector(".cm-editor")),
    focusClipped:
      focusBodyRect && focusContentRect
        ? focusContentRect.bottom > focusBodyRect.bottom + 1 ||
          focusContentRect.top < focusBodyRect.top - 1
        : true,
    focusOverflow: focusBody ? focusBody.scrollHeight > focusBody.clientHeight + 1 : true,
    themeOverflow: sheet ? sheet.scrollWidth > sheet.clientWidth + 1 : true,
  };
}

function assertClose(before, after, keys, label) {
  for (const key of keys) {
    const beforeValue = typeof before[key] === "object" ? before[key].height : before[key];
    const afterValue = typeof after[key] === "object" ? after[key].height : after[key];
    assert.ok(
      Math.abs(afterValue - beforeValue) <= 1,
      `${label}: ${key} moved ${beforeValue} -> ${afterValue}`,
    );
  }
}

for (const engineType of [chromium, firefox, webkit]) {
  test(`${engineType.name()}: details, search, and theme placeholders reserve the mounted layout`, async () => {
    await withEngine(engineType, async (browser) => {
      for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
        for (const locale of LOCALES) {
          const context = await browser.newContext({ viewport, locale, colorScheme: "light" });
          const page = await context.newPage();
          page.setDefaultTimeout(15000);
          let released = false;
          const gate = Promise.withResolvers();
          const held = [];

          try {
            await page.goto(home, { waitUntil: "load" });
            // Hero drawing is desktop-only; wait for React hydration via its DOM fiber instead.
            await page.waitForFunction(
              () =>
                Object.getOwnPropertyNames(document.querySelector("#hero") ?? {}).some((key) =>
                  key.startsWith("__reactFiber$"),
                ),
              null,
              { timeout: 15000 },
            );
            await page.evaluate(() => document.fonts.ready);
            await expect(page.locator(".sf-search[data-search-placeholder]")).toHaveCount(1);
            await expect(page.locator("[data-focus-placeholder]")).toHaveCount(1);
            // Hidden placeholders must not duplicate interactive/accessible controls.
            await expect(page.getByRole("searchbox")).toHaveCount(0);
            await expect(page.getByRole("button", { name: /^Line / })).toHaveCount(0);

            const detailsBefore = await page.evaluate(readLayout);
            assert.equal(detailsBefore.detailsPlaceholder, true);
            assert.equal(detailsBefore.detailsReal, false);

            // Attach the chunk hold only after hydration; SSR already rendered the placeholders.
            await page.route("**/_next/static/chunks/*.js", async (route) => {
              try {
                const response = await route.fetch();
                const text = await response.text();
                if (!released) {
                  held.push(route.request().url());
                  await gate.promise;
                }
                await route.fulfill({ response, body: text });
              } catch {
                // Context teardown can dispose a pending route after the assertions finish.
              }
            });
            await scrollToSelector(page, "#themes");
            await expect
              .poll(() => held.length, { message: "theme editor chunk should be requested" })
              .toBeGreaterThan(0);
            await page.waitForTimeout(300);
            const themeBefore = await page.evaluate(readLayout);
            assert.equal(themeBefore.themePlaceholder, true);
            assert.equal(themeBefore.themeReal, false);

            released = true;
            gate.resolve();
            await expect(page.locator("#themes .cm-editor")).toHaveCount(1, { timeout: 15000 });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(500);
            const themeAfter = await page.evaluate(readLayout);
            assert.equal(themeAfter.themePlaceholder, false);
            assert.equal(themeAfter.themeReal, true);
            assertClose(
              {
                section: themeBefore.themes,
                sheet: themeBefore.sheet,
                mdx: themeBefore.mdx,
                title: themeBefore.mdxTitle,
                docHeight: themeBefore.docHeight,
              },
              {
                section: themeAfter.themes,
                sheet: themeAfter.sheet,
                mdx: themeAfter.mdx,
                title: themeAfter.mdxTitle,
                docHeight: themeAfter.docHeight,
              },
              ["section", "sheet", "mdx", "title", "docHeight"],
              `${engineType.name()} ${viewportName} ${locale} theme`,
            );
            assert.equal(themeAfter.themeOverflow, false);

            await scrollToSelector(page, '.sf-detail[data-id="search"]');
            await expect(page.locator(".sf-search:not([data-search-placeholder])")).toHaveCount(1);
            await scrollToSelector(page, '.sf-detail[data-id="focus"]');
            await expect(page.locator('[data-focus-editor="true"]')).toHaveCount(1, {
              timeout: 15000,
            });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(500);
            const detailsAfter = await page.evaluate(readLayout);
            assert.equal(detailsAfter.detailsPlaceholder, false);
            assert.equal(detailsAfter.detailsReal, true);
            await expect(page.getByRole("searchbox")).toHaveCount(1);
            assertClose(
              {
                section: detailsBefore.details,
                search: detailsBefore.searchVisual,
                focus: detailsBefore.focusVisual,
                themes: detailsBefore.themes,
                mdxTitle: detailsBefore.mdxTitle,
                docHeight: detailsBefore.docHeight,
              },
              {
                section: detailsAfter.details,
                search: detailsAfter.searchVisual,
                focus: detailsAfter.focusVisual,
                themes: detailsAfter.themes,
                mdxTitle: detailsAfter.mdxTitle,
                docHeight: detailsAfter.docHeight,
              },
              ["section", "search", "focus", "themes", "mdxTitle", "docHeight"],
              `${engineType.name()} ${viewportName} ${locale} details`,
            );
            assert.equal(detailsAfter.focusClipped, false);
            assert.equal(detailsAfter.focusOverflow, false);
          } finally {
            released = true;
            gate.resolve();
            await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
            await context.close().catch(() => {});
          }
        }
      }
    });
  });
}

test("chromium keeps search, focus, and theme interactions working after placeholder mount", async () => {
  await withEngine(chromium, async (browser) => {
    const context = await browser.newContext({
      viewport: VIEWPORTS.desktop,
      locale: "en-US",
      colorScheme: "light",
    });
    const page = await context.newPage();
    try {
      await page.goto(new URL("#details", home).href, { waitUntil: "load" });
      const search = page.locator('.sf-detail[data-id="search"] .sf-search');
      const searchInput = search.getByRole("searchbox");
      await expect(searchInput).toHaveCount(1);
      const initialResult = search.locator(".sf-search__result[data-active='true']");
      await expect(initialResult).toHaveCount(1);
      const preview = search.locator(".sf-search__preview");
      const initialPreview = await preview.evaluate((node) => ({
        scrollTop: node.scrollTop,
        activeLine: node
          .querySelector("[data-line][data-active='true']")
          ?.getAttribute("data-line"),
      }));
      assert.ok(initialPreview.scrollTop > 0, JSON.stringify(initialPreview));

      await searchInput.fill("paper");
      await expect(search.locator(".sf-search__meta")).toHaveText(/results?/u);
      assert.ok((await search.locator(".sf-search__result").count()) > 0);
      const otherResult = search.locator(".sf-search__result").nth(1);
      await otherResult.click();
      await expect(search.locator(".sf-search__result").nth(1)).toHaveAttribute(
        "data-active",
        "true",
      );
      const activeLine = await preview
        .locator("[data-line][data-active='true']")
        .getAttribute("data-line");
      assert.ok(activeLine);
      await searchInput.fill("no-such-term-xyz");
      await expect(search.locator(".sf-search__empty")).toHaveText("No matches.");

      await page.goto(new URL("#themes", home).href, { waitUntil: "load" });
      const sheet = page.locator("#themes .sf-theme-sheet");
      const prose = sheet.locator(".cm-content");
      await expect(prose).toContainText("Morning on the Desk");
      await prose.click();
      await page.keyboard.insertText("Edited paper. ");
      await expect(prose).toContainText("Edited paper.");
      await page.locator("#themes").getByRole("radio", { name: "Charcoal" }).click();
      await expect(sheet).toHaveAttribute("data-preview-theme", "charcoal-dark");
      await expect(prose).toContainText("Edited paper.");

      await page.goto(new URL("#details", home).href, { waitUntil: "load" });
      const focus = page.locator('.sf-detail[data-id="focus"]');
      await scrollToSelector(page, '.sf-detail[data-id="focus"]');
      const focusEditor = focus.locator("[data-focus-editor] .cm-content");
      await expect(focusEditor).toHaveClass(/cm-md-focus-mode/);
      const paragraph = focusEditor.locator(".cm-line", {
        hasText: "Only the paragraph you are editing",
      });
      await paragraph.click({ position: { x: 5, y: 7 } });
      await page.keyboard.insertText("Focus edit. ");
      await expect(focusEditor).toContainText("Focus edit.");
    } finally {
      await context.close();
    }
  });
});
