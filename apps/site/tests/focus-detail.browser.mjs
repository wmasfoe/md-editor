import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, devices, expect, webkit } from "@playwright/test";

const home = new URL("/", process.env.SITE_BROWSER_URL ?? "http://127.0.0.1:3000/").href;
const details = '.sf-detail[data-id="focus"]';
const prose =
  ".cm-line:is(.cm-md-focus-active, .cm-md-focus-dim):not(.cm-md-heading, .cm-md-block-line)";

async function placeCard(page, progress) {
  await page.locator(`${details} .sf-detail__visual`).evaluate((visual, fraction) => {
    const { top, height } = visual.getBoundingClientRect();
    window.scrollBy({
      top: top - innerHeight + fraction * (innerHeight + height),
      behavior: "instant",
    });
  }, progress);
}

async function prepareCard(page) {
  await page.goto(home, { waitUntil: "load" });
  await page.locator(`${details} .sf-detail__visual`).scrollIntoViewIfNeeded();
  const card = page.locator("[data-focus-editor]");
  await expect(card.locator(prose)).toHaveCount(3, { timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  await placeCard(page, 0.3);
  return card;
}

function luminance(color) {
  return color.match(/\d+/gu).reduce((sum, component, index) => {
    const srgb = Number(component) / 255;
    const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126, 0.7152, 0.0722][index];
  }, 0);
}

function contrast(first, second) {
  const lights = [luminance(first), luminance(second)];
  return (Math.max(...lights) + 0.05) / (Math.min(...lights) + 0.05);
}

for (const [surface, engine, viewport] of [
  ["desktop", chromium, { viewport: { width: 1280, height: 720 } }],
  ["narrow desktop", chromium, { viewport: { width: 760, height: 520 } }],
  ["touch phone", webkit, devices["iPhone 13 Mini"]],
]) {
  for (const [locale, language, opening] of [
    ["en-US", "en", "Only the paragraph you are editing"],
    ["zh-CN", "zh-CN", "只留下正在编辑的段落"],
  ]) {
    for (const colorScheme of ["light", "dark"]) {
      test(`${surface}, ${language}, ${colorScheme}: focus shifts without moving the caret or editor scroll`, async () => {
        const browser = await engine.launch();
        try {
          const page = await browser.newPage({ ...viewport, locale, colorScheme });
          const card = await prepareCard(page);
          const paragraphs = card.locator(prose);
          const scroller = card.locator(".cm-scroller");
          const headline = card.locator(".cm-md-heading");
          const quote = card.locator(".cm-md-block-line--quote");
          await expect(page.locator("html")).toHaveAttribute("lang", language);
          await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
          await expect(paragraphs.first()).toContainText(opening);
          const fullInk = await card
            .locator(".cm-content")
            .evaluate((node) => getComputedStyle(node).color);
          const surfaceColor = await card.evaluate(
            (node) => getComputedStyle(node).backgroundColor,
          );
          const quoteColor = await quote.evaluate((node) => getComputedStyle(node).color);
          const readSelection = () =>
            page.evaluate(() => {
              const selection = getSelection();
              return [selection?.anchorOffset, selection?.focusOffset, selection?.toString()];
            });
          const initialSelection = await readSelection();
          const originalScrollTop = await scroller.evaluate((node) => node.scrollTop);

          for (const [progress, active] of [
            [0.3, 0],
            [0.5, 1],
            [0.72, 2],
            [0.5, 1],
            [0.3, 0],
          ]) {
            await placeCard(page, progress);
            await expect(card).toHaveAttribute("data-focus-paragraph", String(active + 1));
            await expect(paragraphs.nth(active)).toHaveCSS("color", fullInk);
            await expect(paragraphs.nth(active)).toHaveCSS("transition-duration", "0s");
            await expect(paragraphs.nth(active)).toBeInViewport();
            for (const index of [0, 1, 2]) {
              await expect(paragraphs.nth(index)).toHaveCSS("opacity", "1");
              if (index !== active) {
                await expect(paragraphs.nth(index)).toHaveCSS("transition-duration", "0.22s");
                await expect(paragraphs.nth(index)).toHaveCSS("color", quoteColor);
              }
            }
            await expect(headline).toHaveCSS("color", fullInk);
            await expect(quote).toHaveCSS("color", quoteColor);
            await expect(quote).toHaveCSS("opacity", "1");
            assert.ok(contrast(quoteColor, surfaceColor) >= 4.5);
            assert.equal(await scroller.evaluate((node) => node.scrollTop), originalScrollTop);
            await expect(page.locator("body")).toBeFocused();
            assert.deepEqual(await readSelection(), initialSelection);
          }

          assert.ok(
            await card.evaluate((node, firstWords) => {
              const bounds = node.querySelector(".cm-scroller").getBoundingClientRect();
              const first = [...node.querySelectorAll(".cm-line")].find((line) =>
                line.textContent.includes(firstWords),
              );
              const rect = first.getBoundingClientRect();
              return (
                rect.top >= bounds.top &&
                rect.bottom <= bounds.bottom &&
                document.documentElement.scrollWidth === innerWidth
              );
            }, opening),
          );

          await page.emulateMedia({ reducedMotion: "reduce" });
          await placeCard(page, 0.72);
          for (const paragraph of await paragraphs.all()) {
            await expect(paragraph).toHaveCSS("color", fullInk);
            await expect(paragraph).toHaveCSS("transition-duration", "0s");
          }
        } finally {
          await browser.close();
        }
      });
    }
  }
}

test("editing colors the real caret paragraph and returns to the scroll preview on blur", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: "en-US" });
    const card = await prepareCard(page);
    const paragraphs = card.locator(prose);
    const editor = card.locator(".cm-content");
    const fullInk = await editor.evaluate((node) => getComputedStyle(node).color);
    const second = paragraphs.nth(1);
    await expect(card).toHaveAttribute("data-focus-paragraph", "1");
    await second.click({ position: { x: 4, y: 8 } });
    await expect(editor).toBeFocused();
    await expect(second).toHaveClass(/cm-md-focus-active/u);
    await expect(second).toHaveCSS("color", fullInk);
    await page.keyboard.insertText("Keep writing. ");
    await expect(second).toContainText("Keep writing.");

    await placeCard(page, 0.72);
    await expect(card).toHaveAttribute("data-focus-paragraph", "3");
    await expect(second).toHaveCSS("color", fullInk);
    await expect(paragraphs.last()).not.toHaveCSS("color", fullInk);
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(paragraphs.last()).toHaveClass(/cm-md-focus-active/u);
    await expect(paragraphs.last()).toHaveCSS("color", fullInk);

    await editor.evaluate((node) => node.blur());
    await placeCard(page, 0.3);
    await expect(paragraphs.first()).toHaveCSS("color", fullInk);
    await expect(second).toContainText("Keep writing.");
  } finally {
    await browser.close();
  }
});
