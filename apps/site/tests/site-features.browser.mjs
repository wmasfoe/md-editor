import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, expect, webkit } from "@playwright/test";

const base = process.env.SITE_BROWSER_URL ?? "http://127.0.0.1:3000/";
const desktop = { width: 1440, height: 900 };

async function withPage(engine, options, run) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: desktop, locale: "en-US", ...options });
    await run(page);
  } finally {
    await browser.close();
  }
}

async function scrollMdxIntoCenter(page) {
  await page.locator("#mdx .sf-editor-demo").evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const targetY = window.scrollY + rect.top - (window.innerHeight - rect.height) / 2;
    window.scrollTo({ top: Math.max(0, targetY), behavior: "instant" });
  });
}

for (const engine of [chromium, webkit]) {
  test(`${engine.name()}: AI handles the first Tab, one suggestion per key, and releases focus navigation`, async () => {
    await withPage(engine, {}, async (page) => {
      const ai = page.locator("#ai");
      const editor = ai.locator(".cm-content");
      // macOS WebKit uses Option+Tab to include buttons in its native keyboard traversal.
      const controlTab = engine === webkit ? "Alt+Tab" : "Tab";
      const reverseControlTab = engine === webkit ? "Alt+Shift+Tab" : "Shift+Tab";
      await page.goto(new URL("#ai", base).href);
      await expect(editor).toBeVisible();
      await ai.getByRole("heading").click();
      await expect(page.locator("body")).toBeFocused();
      await expect(editor).toContainText("true thinking demand a quiet sanctuary");

      await page.keyboard.press("Tab");
      await expect(editor).toContainText("true thinking demands a quiet sanctuary");
      await expect(ai.locator(".cm-md-ai-diff-added")).toContainText(", thoughts");
      await expect(editor).toBeFocused();

      await page.keyboard.press("Escape");
      await expect(ai.locator(".cm-md-ai-diff-added")).toContainText("enduring prose.");
      await page.keyboard.press("Tab");
      await expect(ai.locator(".cm-md-ai-ghost-text")).toContainText("With each stroke,");
      await expect(editor).toContainText("Between thoughtful margins thoughts");
      await page.keyboard.press("Tab");
      await expect(ai.locator(".cm-md-ai-ghost-text")).toContainText("ideas find their quiet form");

      await page.keyboard.press(reverseControlTab);
      await expect(ai.getByRole("button", { name: "Inline continuation" })).toBeFocused();
      await page.keyboard.press(controlTab);
      await expect(editor).toBeFocused();
      await expect(ai.locator(".cm-md-ai-ghost-text")).toContainText("ideas find their quiet form");

      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await expect(ai.locator(".sf-ai-card__status-label")).toHaveText("Demo complete");
      await page.keyboard.press(controlTab);
      await expect(ai.getByRole("button", { name: "Replay demo" })).toBeFocused();

      await page.keyboard.press("Enter");
      await expect(ai.locator(".cm-md-ai-diff-added")).toContainText("demands");
      await page.mouse.move(desktop.width - 25, desktop.height / 2);
      await page.mouse.wheel(0, 1600);
      await expect
        .poll(() => ai.evaluate((element) => element.getBoundingClientRect().bottom))
        .toBeLessThan(desktop.height / 2);
      await page.keyboard.press("Tab");
      await expect(editor).not.toBeFocused();
      await expect(ai.locator(".cm-md-ai-diff-added")).toContainText("demands");
    });
  });

  test(`${engine.name()}: MDX uses merged doc window chrome, auto-wipes from source to rendered on complete entrances, and syncs manual edits`, async () => {
    await withPage(engine, {}, async (page) => {
      const section = page.locator("#mdx");
      const demo = section.locator(".sf-editor-demo");
      const previewContent = demo.locator('[data-wipe-layer="preview"] .cm-content');
      const sourceContent = demo.locator('[data-wipe-layer="source"] .cm-content');
      const callout = demo.locator(".cm-md-mdx-widget--callout");
      const renderedToggle = demo.getByRole("radio", { name: "Rendered" });
      const sourceToggle = demo.getByRole("radio", { name: "Source" });

      // Start at top of page so #mdx begins offscreen in source mode.
      await page.goto(new URL("/", base).href, { waitUntil: "load" });
      await expect(demo).toHaveAttribute("data-wipe-mode", "source");
      await expect(demo).toHaveAttribute("data-wipe-auto-played", "false");
      await expect(demo.locator(".sf-window__lights--doc i")).toHaveCount(3);
      await expect(demo.locator(".sf-window__filename")).toHaveText("architecture.mdx");
      await expect(demo.locator(".sf-window__header")).toHaveCSS("border-bottom-width", "0px");
      await expect(demo.getByRole("separator")).toHaveCount(0);

      // Cross the 60% viewport line in the downward direction.
      await scrollMdxIntoCenter(page);
      await expect(previewContent).toBeVisible();
      await expect(sourceContent).toBeVisible();
      await expect(callout).toBeVisible();
      const initialPreview = await previewContent.elementHandle();
      const initialSource = await sourceContent.elementHandle();
      assert.ok(initialPreview && initialSource);

      await expect(demo).toHaveAttribute("data-wipe-auto-played", "true");
      await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      await expect(renderedToggle).toHaveAttribute("aria-checked", "true");

      // Settled heading is pure without `#` or stray fold triangle.
      const heading = previewContent.locator(".cm-md-heading--level-1");
      await expect(heading).toHaveText("Architecture Notes");
      await expect(heading.locator(".cm-md-marker--heading-atx")).toHaveCount(0);
      await expect(heading.locator(".cm-md-fold-toggle")).toHaveCSS("opacity", "0");

      // Returning above the entire window rearms the next downward entrance.
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await expect(demo).toHaveAttribute("data-wipe-mode", "source");
      await scrollMdxIntoCenter(page);
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      await expect(demo).toHaveAttribute("data-wipe-mode", "preview");

      // Edit rendered view -> syncs to source view; manual toggles wipe cleanly without remounting.
      await previewContent
        .locator(".cm-line", { hasText: "Write interactive components" })
        .click({ position: { x: 24, y: 8 } });
      await expect(previewContent).toBeFocused();
      await page.keyboard.insertText("MDX_SYNC ");
      await expect(previewContent).toContainText("MDX_SYNC ");
      await expect(sourceContent).toContainText("MDX_SYNC ");

      await sourceToggle.click();
      await expect(demo).toHaveAttribute("data-wipe-mode", "source");
      await expect(demo).toHaveAttribute("data-wipe-origin", "manual");
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      await expect(sourceContent).toContainText('<Callout type="info"');
      await expect(demo.locator('[data-wipe-layer="preview"]')).toHaveAttribute(
        "aria-hidden",
        "true",
      );

      await renderedToggle.click();
      await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      await expect(callout).toBeVisible();
      assert.ok(await previewContent.evaluate((cur, init) => cur === init, initialPreview));
      assert.ok(await sourceContent.evaluate((cur, init) => cur === init, initialSource));
    });
  });
}

test("scrolling to AI leaves page focus in place until the first Tab accepts", async () => {
  await withPage(chromium, {}, async (page) => {
    const section = page.locator("#ai");
    const card = section.locator(".sf-ai-card");
    await page.goto(new URL("/", base).href);
    await page.mouse.move(desktop.width - 25, desktop.height / 2);
    const top = () => section.evaluate((element) => element.getBoundingClientRect().top);
    for (let step = 0; step < 10 && (await top()) > desktop.height / 2; step++) {
      const before = await top();
      await page.mouse.wheel(0, Math.min(1400, Math.round(before - 120)));
      await expect.poll(top).toBeLessThan(before - 10);
    }
    await expect.poll(top).toBeLessThan(desktop.height / 2);
    await expect(card.locator(".cm-content")).toBeVisible();
    await expect(page.locator("body")).toBeFocused();
    await expect(card.locator(".cm-md-ai-diff-added")).toHaveCount(0);
    await page.keyboard.press("Tab");
    await expect(card.locator(".cm-content")).toContainText(
      "true thinking demands a quiet sanctuary",
    );
    await expect(card.locator(".cm-md-ai-diff-added")).toContainText(", thoughts");
  });
});

test("AI does not accept a suggestion during browser IME composition", async () => {
  await withPage(chromium, {}, async (page) => {
    const ai = page.locator("#ai");
    const editor = ai.locator(".cm-content");
    await page.goto(new URL("#ai", base).href);
    await editor.locator(".cm-line").click();
    await expect(ai.locator(".cm-md-ai-diff-added")).toContainText("demands");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "han", selectionStart: 3, selectionEnd: 3 });
    await expect(editor).toContainText("han");
    await page.keyboard.press("Tab");
    await expect(editor).toContainText("true thinking demand a quiet sanctuary");
    await expect(editor).not.toContainText("true thinking demands a quiet sanctuary");
  });
});

for (const [name, options] of [
  ["reduced motion", { reducedMotion: "reduce" }],
  ["short viewport", { viewport: { width: 760, height: 520 }, colorScheme: "dark" }],
  ["phone viewport", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
]) {
  test(`MDX in ${name} uses a compact layout and editable manual modes`, async () => {
    await withPage(chromium, options, async (page) => {
      await page.goto(new URL("#mdx", base).href);
      const section = page.locator("#mdx");
      const demo = section.locator(".sf-editor-demo");
      const previewLayer = demo.locator('[data-wipe-layer="preview"]');
      const sourceLayer = demo.locator('[data-wipe-layer="source"]');
      await expect(demo.locator(".cm-editor")).toHaveCount(2);
      await expect(demo).toHaveAttribute(
        "data-wipe-mode",
        options.reducedMotion ? "preview" : "source",
      );
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      assert.ok(await section.evaluate((element) => element.scrollWidth <= element.clientWidth));
      if (options.hasTouch) {
        await section.getByRole("radio", { name: "Source" }).tap();
        await expect(demo).toHaveAttribute("data-wipe-mode", "source");
        await section.getByRole("radio", { name: "Rendered" }).tap();
        await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
      }
      await section.getByRole("radio", { name: "Rendered" }).focus();
      await page.keyboard.press("ArrowRight");
      await expect(section.getByRole("radio", { name: "Source" })).toBeFocused();
      await expect(demo).toHaveAttribute("data-wipe-mode", "source");
      await expect(sourceLayer.locator(".cm-content")).toContainText('<Callout type="info"');
      if (options.reducedMotion === "reduce") {
        await expect(demo).toHaveAttribute("data-wipe-auto-played", "false");
        await expect(previewLayer).toHaveCSS("transition-duration", "0s");
      }
    });
  });
}
