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

async function readMdxPin(page) {
  return page.locator("#mdx").evaluate((section) => {
    const track = section.querySelector(".sf-mdx__track").getBoundingClientRect();
    const pin = section.querySelector(".sf-mdx__pin");
    const inset = parseFloat(getComputedStyle(pin).top);
    const pinned = pin.getBoundingClientRect();
    const distance = track.height - pinned.height;
    return {
      inset,
      distance,
      top: pinned.top,
      scrollDelta: track.top - inset,
      progress: (pinned.top - track.top) / distance,
      height: section.getBoundingClientRect().height,
      opacity: Number(getComputedStyle(section.querySelector(".site-live-editor-cm")).opacity),
    };
  });
}

async function wheelMdxTo(page, progress) {
  const { scrollDelta, distance } = await readMdxPin(page);
  await page.mouse.move(desktop.width - 25, desktop.height / 2);
  await page.mouse.wheel(0, Math.round(scrollDelta + distance * progress));
  await expect.poll(async () => (await readMdxPin(page)).progress).toBeCloseTo(progress, 1);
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

  test(`${engine.name()}: the same MDX canvas pins and switches in both scroll directions`, async () => {
    await withPage(engine, {}, async (page) => {
      const section = page.locator("#mdx");
      const content = section.locator(".cm-content");
      const mode = section.locator(".cm-editor");
      await page.goto(new URL("#mdx", base).href);
      await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
      const original = await content.elementHandle();
      assert.ok(original);
      const callout = section.locator(".cm-md-mdx-widget--callout");
      await expect(callout).toBeVisible();
      await wheelMdxTo(page, 0.1);
      const start = await readMdxPin(page);
      assert.equal(start.height, desktop.height * 2);
      assert.ok(Math.abs(start.top - start.inset) < 1);
      await wheelMdxTo(page, 0.48);
      await expect.poll(async () => (await readMdxPin(page)).opacity).toBeLessThan(1);
      await wheelMdxTo(page, 0.75);
      await expect(mode).toHaveAttribute("data-editor-mode", "source");
      await expect(content).toContainText('<Callout type="info"');
      assert.ok(Math.abs((await readMdxPin(page)).top - start.top) < 1);
      assert.ok(await content.evaluate((current, initial) => current === initial, original));
      await expect(content).toHaveCount(1);

      await wheelMdxTo(page, 0.15);
      await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
      await expect(callout).toBeVisible();
      await content.locator(".cm-line").filter({ hasText: "Write components in the same" }).click();
      await wheelMdxTo(page, 0.72);
      await expect(content).toBeFocused();
      await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
      await expect.poll(async () => (await readMdxPin(page)).opacity).toBe(1);

      const sourceToggle = section.getByRole("radio", { name: "Source" });
      await sourceToggle.click();
      await expect(mode).toHaveAttribute("data-editor-mode", "source");
      await expect(content).toBeFocused();
      const heading = content.locator(".cm-line").filter({ hasText: "Architecture Notes" });
      const paragraph = content
        .locator(".cm-line")
        .filter({ hasText: "Write components in the same" });
      const renderedToggle = section.getByRole("radio", { name: "Rendered" });
      await paragraph.click({ position: { x: 42, y: 8 } });
      await page.keyboard.press("Shift+ArrowRight");
      await page.keyboard.press("Shift+ArrowRight");
      const selectedText = () => page.evaluate(() => window.getSelection()?.toString());
      const selected = await selectedText();
      assert.equal(selected?.length, 2);
      await renderedToggle.click();
      await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
      await expect.poll(selectedText).toBe(selected);
      await sourceToggle.click();
      await expect(mode).toHaveAttribute("data-editor-mode", "source");

      await heading.click({ position: { x: 22, y: 8 } });
      await paragraph.click({ position: { x: 22, y: 8 }, modifiers: ["ControlOrMeta"] });
      await expect(section.locator(".cm-cursor-secondary")).toHaveCount(1);
      await renderedToggle.click();
      await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
      await expect(content).toBeFocused();
      await expect(section.locator(".cm-cursor-secondary")).toHaveCount(1);
      await page.keyboard.insertText("Draft ");
      await expect(content.locator(".cm-line").filter({ hasText: "Draft " })).toHaveCount(2);
      await page.keyboard.press("ControlOrMeta+z");
      await expect(content).not.toContainText("Draft ");
      await expect(callout).toBeVisible();
      assert.ok(await content.evaluate((current, initial) => current === initial, original));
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
      const pin = section.locator(".sf-mdx__pin");
      const editor = section.locator(".cm-editor");
      await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
      await expect(pin).toHaveCSS("position", "static");
      await expect(section.locator(".site-live-editor-cm")).toHaveCSS("opacity", "1");
      assert.ok(await section.evaluate((element) => element.scrollWidth <= element.clientWidth));
      if (options.hasTouch) {
        await section.getByRole("radio", { name: "Source" }).tap();
        await expect(editor).toHaveAttribute("data-editor-mode", "source");
        await section.getByRole("radio", { name: "Rendered" }).tap();
        await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
      }
      await section.getByRole("radio", { name: "Rendered" }).focus();
      await page.keyboard.press("ArrowRight");
      await expect(section.getByRole("radio", { name: "Source" })).toBeFocused();
      await expect(editor).toHaveAttribute("data-editor-mode", "source");
      await expect(section.locator(".cm-content")).toContainText('<Callout type="info"');
    });
  });
}
