import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, expect as playwrightExpect, webkit } from "@playwright/test";

const base = process.env.SITE_BROWSER_URL ?? "http://127.0.0.1:3000/";
const home = new URL("/", base).href;
const featuresUrl = new URL("#features", base).href;
const desktop = { width: 1280, height: 720 };
const expect = playwrightExpect.configure({ timeout: 15_000 });

async function scrollElementIntoCenter(page, selector) {
  await page.locator(selector).evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const targetY = window.scrollY + rect.top - (window.innerHeight - rect.height) / 2;
    window.scrollTo({ top: Math.max(0, targetY), behavior: "instant" });
  });
}

for (const engine of [chromium, webkit]) {
  test(`${engine.name()}: #features uses unified window chrome and auto-wipes once from source to pure typeset`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: desktop, locale: "en-US" });
      const section = page.locator("#features");
      const demo = section.locator(".sf-editor-demo");
      const sidebar = demo.locator(".sf-window__sidebar");
      const header = demo.locator(".sf-window__header");
      const filename = demo.locator(".sf-window__filename");
      const previewContent = demo.locator('[data-wipe-layer="preview"] .cm-content');
      const sourceContent = demo.locator('[data-wipe-layer="source"] .cm-content');
      const typesetRadio = demo.getByRole("radio", { name: "Typeset" });
      const sourceRadio = demo.getByRole("radio", { name: "Markdown source" });

      // Start at top of page so #features begins offscreen in source mode.
      await page.goto(home, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);

      // Unified chrome structure: full-height sidebar, no old .sf-demo__bar, no separator handle, no sticky.
      await expect(demo.locator(".sf-demo__bar")).toHaveCount(0);
      await expect(demo.getByRole("separator")).toHaveCount(0);
      await expect(sidebar).toBeVisible();
      await expect(sidebar.locator(".sf-window__lights i")).toHaveCount(3);
      await expect(sidebar.locator(".sf-window__sidebar-label")).toHaveText("Samples");
      await expect(sidebar.locator(".sf-live-editor__sidebar-head")).toHaveCount(0);
      await expect(filename).toHaveText("focus-writing.md");
      await expect(header).toHaveCSS("border-bottom-width", "0px");
      await expect(demo).toHaveCSS("position", "static");
      await expect(demo).toHaveAttribute("data-wipe-mode", "source");
      await expect(demo).toHaveAttribute("data-wipe-auto-played", "false");
      await expect(sourceRadio).toHaveAttribute("aria-checked", "true");

      // Scroll #features into >=55% visibility -> dwells 280ms then auto-wipes once over 560ms to preview.
      await scrollElementIntoCenter(page, "#features .sf-editor-demo");
      await expect(previewContent).toBeVisible();
      await expect(sourceContent).toBeVisible();
      await expect(demo).toHaveAttribute("data-wipe-auto-played", "true");
      await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      await expect(typesetRadio).toHaveAttribute("aria-checked", "true");
      await expect(demo.locator(".sf-wipe__edge")).toHaveCount(0);

      // Inactive source layer is inert + aria-hidden at rest.
      await expect(demo.locator('[data-wipe-layer="source"]')).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      assert.equal(
        await demo.locator('[data-wipe-layer="source"]').evaluate((el) => el.inert),
        true,
      );

      // Settled WYSIWYG heading must be 100% pure: no `#` marker and hidden unfocused fold toggle.
      const heading = previewContent.locator(".cm-md-heading--level-1");
      await expect(heading).toHaveText("Morning on the Desk");
      await expect(heading.locator(".cm-md-marker--heading-atx")).toHaveCount(0);
      await expect(heading.locator(".cm-md-fold-toggle")).toHaveCSS("opacity", "0");

      // Scrolling away and back must NOT auto-reverse back to source.
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.waitForTimeout(200);
      await scrollElementIntoCenter(page, "#features .sf-editor-demo");
      await page.waitForTimeout(500);
      await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
      await expect(demo).toHaveAttribute("data-wipe-auto-played", "true");
    } finally {
      await browser.close();
    }
  });

  test(`${engine.name()}: manual wipe, live editing sync, scroll sync, and sample switching preserve drafts`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: desktop, locale: "en-US" });
      const demo = page.locator("#features .sf-editor-demo");
      const filename = demo.locator(".sf-window__filename");
      const previewContent = demo.locator('[data-wipe-layer="preview"] .cm-content');
      const sourceContent = demo.locator('[data-wipe-layer="source"] .cm-content');
      const previewScroller = demo.locator('[data-wipe-layer="preview"] .cm-scroller');
      const sourceScroller = demo.locator('[data-wipe-layer="source"] .cm-scroller');
      const typesetRadio = demo.getByRole("radio", { name: "Typeset" });
      const sourceRadio = demo.getByRole("radio", { name: "Markdown source" });

      await page.goto(featuresUrl, { waitUntil: "load" });
      await expect(previewContent).toBeVisible();
      await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");

      // Manual switch back to source (380ms) and edit source -> syncs to preview.
      await sourceRadio.click();
      await expect(demo).toHaveAttribute("data-wipe-mode", "source");
      await expect(demo).toHaveAttribute("data-wipe-origin", "manual");
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      await sourceContent
        .locator(".cm-line", { hasText: "Open the window" })
        .click({ position: { x: 24, y: 8 } });
      await expect(sourceContent).toBeFocused();
      await page.keyboard.insertText("SRC_EDIT ");
      await expect(sourceContent).toContainText("SRC_EDIT ");
      await expect(previewContent).toContainText("SRC_EDIT ");

      // Switch back to typeset and edit preview -> syncs to source.
      await typesetRadio.click();
      await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      await previewContent
        .locator(".cm-line", { hasText: "SRC_EDIT" })
        .click({ position: { x: 24, y: 8 } });
      await expect(previewContent).toBeFocused();
      await page.keyboard.insertText("PROSE_EDIT ");
      await expect(previewContent).toContainText("PROSE_EDIT ");
      await expect(sourceContent).toContainText("PROSE_EDIT ");

      // Sample switching updates merged header filename, keeps pure heading, and preserves drafts.
      await demo.getByRole("button", { name: "paper-and-ink.md" }).click();
      await expect(filename).toHaveText("paper-and-ink.md");
      await expect(previewContent).toContainText("Harmony of Ink and Canvas");
      await expect(sourceContent).toContainText("interface WritingCanvas");
      await expect(
        previewContent.locator(".cm-md-heading--level-1 .cm-md-marker--heading-atx"),
      ).toHaveCount(0);

      await demo.getByRole("button", { name: "focus-writing.md" }).click();
      await expect(filename).toHaveText("focus-writing.md");
      await expect(previewContent).toContainText("PROSE_EDIT ");
      await expect(sourceContent).toContainText("SRC_EDIT ");

      // Vertical scroll sync across both layers without oscillation.
      await sourceRadio.click();
      await expect(demo).toHaveAttribute("data-wipe-mode", "source");
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      await sourceContent.click();
      await expect(sourceContent).toBeFocused();
      await page.keyboard.insertText(
        Array.from({ length: 40 }, (_, idx) => `Synced line ${idx + 1}\n`).join(""),
      );
      await expect
        .poll(() => sourceScroller.evaluate((el) => el.scrollHeight - el.clientHeight))
        .toBeGreaterThan(280);
      await sourceScroller.evaluate((el) => {
        el.scrollTop = 140;
      });
      await expect.poll(() => previewScroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
      await page.waitForTimeout(140);
      const syncedTop = await previewScroller.evaluate((el) => el.scrollTop);
      assert.ok(Math.abs(syncedTop - 140) <= 6, `syncedTop=${syncedTop}`);

      await typesetRadio.click();
      await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      await previewScroller.evaluate((el) => {
        el.scrollTop = 0;
      });
      await expect.poll(() => sourceScroller.evaluate((el) => el.scrollTop)).toBeLessThan(8);
    } finally {
      await browser.close();
    }
  });
}

test("interacting during the 280ms dwell interrupts auto-wipe immediately and stays in source", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: desktop, locale: "en-US" });
    const demo = page.locator("#features .sf-editor-demo");
    const sourceContent = demo.locator('[data-wipe-layer="source"] .cm-content');

    await page.goto(home, { waitUntil: "load" });
    // Pre-mount #features at ~25% visibility (below 55% auto-wipe threshold) so the editor is ready.
    await demo.evaluate((el) => {
      const top = window.scrollY + el.getBoundingClientRect().top - window.innerHeight + 120;
      window.scrollTo({ top: Math.max(0, top), behavior: "instant" });
    });
    await expect(sourceContent).toBeVisible();
    await expect(demo).toHaveAttribute("data-wipe-mode", "source");

    // Scroll into >=55% visibility and click the source editor immediately inside the 280ms dwell.
    await scrollElementIntoCenter(page, "#features .sf-editor-demo");
    const box = await sourceContent.boundingBox();
    assert.ok(box);
    await page.mouse.click(box.x + 24, box.y + 40);
    await expect(sourceContent).toBeFocused();
    await page.waitForTimeout(900);
    await expect(demo).toHaveAttribute("data-wipe-mode", "source");
    await expect(demo).toHaveAttribute("data-wipe-auto-played", "false");
  } finally {
    await browser.close();
  }
});

test("mobile 390px renders merged single-column tabs with zero overflow and smooth tap toggle", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      locale: "zh-CN",
      colorScheme: "dark",
      isMobile: true,
      hasTouch: true,
    });
    const demo = page.locator("#features .sf-editor-demo");
    await page.goto(featuresUrl, { waitUntil: "load" });
    await expect(page.locator("#sf-features-title")).toHaveText("写下 Markdown，看见排版。");
    await expect(demo.locator(".sf-window__sidebar")).toBeHidden();
    await expect(demo.locator(".sf-window__mobile-tabs")).toBeVisible();
    await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
    await expect(demo).toHaveAttribute("data-wipe-animating", "false");

    // Zero horizontal overflow at 390px.
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));

    await demo.getByRole("radio", { name: "Markdown 源码" }).tap();
    await expect(demo).toHaveAttribute("data-wipe-mode", "source");
    await demo.getByRole("radio", { name: "即时排版" }).tap();
    await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
    await demo.getByRole("button", { name: "纸墨相生.md" }).tap();
    await expect(demo.locator('[data-wipe-layer="preview"] .cm-content')).toContainText(
      "纸墨相生，心手相应",
    );
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
  } finally {
    await browser.close();
  }
});

test("reduced motion defaults directly to pure typeset with 0ms instant toggle and no auto-wipe", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: desktop,
      locale: "zh-CN",
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    const demo = page.locator("#features .sf-editor-demo");
    const previewLayer = demo.locator('[data-wipe-layer="preview"]');
    const previewContent = previewLayer.locator(".cm-content");
    await page.goto(featuresUrl, { waitUntil: "load" });
    await expect(previewContent).toBeVisible();
    await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
    await expect(demo).toHaveAttribute("data-wipe-auto-played", "false");
    await expect(demo).toHaveAttribute("data-wipe-animating", "false");
    await expect(previewLayer).toHaveCSS("transition-duration", "0s");
    await expect(
      previewContent.locator(".cm-md-heading--level-1 .cm-md-marker--heading-atx"),
    ).toHaveCount(0);

    await demo.getByRole("radio", { name: "Markdown 源码" }).click();
    await expect(demo).toHaveAttribute("data-wipe-mode", "source");
    await expect(demo).toHaveAttribute("data-wipe-animating", "false");
    await expect(demo.locator(".sf-wipe__edge")).toHaveCount(0);
  } finally {
    await browser.close();
  }
});
