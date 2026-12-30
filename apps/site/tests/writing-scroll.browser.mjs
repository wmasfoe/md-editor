import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, expect as playwrightExpect, webkit } from "@playwright/test";

const base = process.env.SITE_BROWSER_URL ?? "http://127.0.0.1:3000/";
const features = new URL("#features", base).href;
const desktop = { width: 1280, height: 720 };
const cueSelector = '[data-draw-playback="writing"] [data-draw-cursor]';
const expect = playwrightExpect.configure({ timeout: 15_000 });

async function pinGeometry(track) {
  return track.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const pin = node.firstElementChild;
    const bounds = pin.getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(pin).top);
    return {
      top: bounds.top,
      inset,
      travel: rect.height - bounds.height,
      distance: rect.top - inset,
    };
  });
}

async function wheelTo(page, track, progress) {
  const { distance, travel } = await pinGeometry(track);
  await page.mouse.move(desktop.width - 18, desktop.height / 2);
  await page.mouse.wheel(0, Math.round(distance + travel * progress));
  await expect
    .poll(async () => (await pinGeometry(track)).distance)
    .toBeCloseTo(-travel * progress, -1);
}

for (const engine of [chromium, webkit]) {
  test(`${engine.name()}: writing pins for half a screen and reverses without mode chatter`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: desktop, locale: "en-US" });
      const track = page.locator(".sf-writing__track");
      const mode = track.locator(".cm-editor");
      const content = mode.locator(".cm-content");
      const cues = page.locator(cueSelector);
      await page.goto(features, { waitUntil: "domcontentloaded" });
      await expect(mode).toHaveAttribute("data-editor-mode", "source");
      await page.evaluate(() => document.fonts.ready);
      const original = await content.elementHandle();
      const title = content.locator(".cm-line", { hasText: "Morning on the Desk" });
      const control = track.getByRole("radio", { name: "Typeset" });

      await wheelTo(page, track, 0.31);
      const pin = await pinGeometry(track);
      assert.ok(Math.abs(pin.travel - desktop.height / 2) < 1);
      assert.ok(Math.abs(pin.top - pin.inset) < 1);
      await expect(title).toHaveText("# Morning on the Desk");
      await expect(cues).toHaveCount(0);

      await wheelTo(page, track, 0.43);
      await expect(cues).toHaveCount(2);
      await expect(cues.first()).toHaveCSS("opacity", "1");
      await expect(cues.last()).toHaveCSS("opacity", "1");
      await expect(control).toBeInViewport();
      await expect(control).toHaveAttribute("aria-checked", "false");

      await wheelTo(page, track, 0.53);
      await expect(control).toHaveAttribute("aria-checked", "true");
      await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
      await expect(title).toHaveClass(/cm-md-heading/);
      await wheelTo(page, track, 0.47);
      await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
      await wheelTo(page, track, 0.42);
      await expect(mode).toHaveAttribute("data-editor-mode", "source");

      await wheelTo(page, track, 0.83);
      await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
      await expect(cues).toHaveCount(0);
      assert.ok(Math.abs((await pinGeometry(track)).top - pin.top) < 1);
      await wheelTo(page, track, 1.15);
      assert.ok((await pinGeometry(track)).top < pin.top - 20);
      assert.ok(await content.evaluate((current, initial) => current === initial, original));
    } finally {
      await browser.close();
    }
  });
}

test("writing catches up when the renderer mounts after the handoff", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: desktop, locale: "en-US" });
    await page.addInitScript(() => {
      const NativeObserver = window.IntersectionObserver;
      window.IntersectionObserver = class extends NativeObserver {
        constructor(onEntries, options) {
          super((entries, observer) => {
            const writing = entries.find(({ target }) =>
              target.matches("#features .sf-editor-demo__body"),
            );
            if (writing?.isIntersecting && !window.releaseWritingDemo)
              window.releaseWritingDemo = () => onEntries([writing], observer);
            if (!writing) onEntries(entries, observer);
          }, options);
        }
      };
    });
    const track = page.locator(".sf-writing__track");
    const mode = track.locator(".cm-editor");
    await page.goto(features, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => typeof window.releaseWritingDemo)).toBe("function");
    await page.evaluate(() => document.fonts.ready);
    await wheelTo(page, track, 0.8);
    await expect(mode).toHaveCount(0);
    const atEnd = await page.evaluate(() => scrollY);
    await page.evaluate(() => window.releaseWritingDemo());
    await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
    await expect(track.getByRole("radio", { name: "Typeset" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    assert.ok(Math.abs((await page.evaluate(() => scrollY)) - atEnd) < 2);
  } finally {
    await browser.close();
  }
});

test("writing preserves IME, selection, history and inner scrolling across the handoff", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: desktop, locale: "en-US" });
    const track = page.locator(".sf-writing__track");
    const mode = track.locator(".cm-editor");
    const content = mode.locator(".cm-content");
    const paragraph = content.locator(".cm-line", { hasText: "Open the window a little" }).first();
    const scroller = mode.locator(".cm-scroller");
    await page.goto(features, { waitUntil: "domcontentloaded" });
    await expect(content).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await wheelTo(page, track, 0.32);
    await paragraph.click({ position: { x: 34, y: 7 } });
    const session = await page.context().newCDPSession(page);
    await session.send("Input.imeSetComposition", {
      text: "han",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await expect(content).toContainText("han");
    await wheelTo(page, track, 0.67);
    await expect(mode).toHaveAttribute("data-editor-mode", "source");
    await expect(content).toBeFocused();
    await expect(content).toContainText("han");
    await session.send("Input.insertText", { text: "汉" });
    await expect(content).toContainText("汉");

    await page.keyboard.press("Shift+ArrowLeft");
    const selection = () => page.evaluate(() => window.getSelection()?.toString());
    await expect.poll(selection).toBe("汉");
    await track.getByRole("radio", { name: "Typeset" }).click();
    await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
    await expect(content).toBeFocused();
    await expect.poll(selection).toBe("汉");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(content).not.toContainText("汉");
    await wheelTo(page, track, 0.28);
    await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
    await expect(page.locator(cueSelector)).toHaveCount(0);

    await page.keyboard.insertText(
      Array.from({ length: 40 }, (_, line) => `Line ${line}\n`).join(""),
    );
    await scroller.evaluate((node) => {
      node.scrollTop = 0;
    });
    await scroller.hover();
    const pageTop = await page.evaluate(() => scrollY);
    await page.mouse.wheel(0, 160);
    await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(10);
    assert.ok(Math.abs((await page.evaluate(() => scrollY)) - pageTop) < 2);

    await content.evaluate((node) => node.blur());
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await expect(track).not.toBeInViewport();
    await wheelTo(page, track, 0.28);
    await expect(mode).toHaveAttribute("data-editor-mode", "source");
    await expect(content).toContainText("Line 39");
  } finally {
    await browser.close();
  }
});

for (const [name, options] of [
  ["short", { viewport: { width: 760, height: 520 } }],
  ["phone", { viewport: { width: 390, height: 667 }, isMobile: true, hasTouch: true }],
  ["reduced motion", { viewport: desktop, reducedMotion: "reduce" }],
]) {
  test(`${name}: writing keeps a usable static handoff in normal flow`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ locale: "zh-CN", colorScheme: "dark", ...options });
      const track = page.locator(".sf-writing__track");
      const mode = track.locator(".cm-editor");
      await page.goto(features, { waitUntil: "domcontentloaded" });
      await expect(page.locator("#sf-features-title")).toHaveText("写下 Markdown，看见排版。");
      await expect(mode).toBeVisible();
      await expect(track.locator(".sf-writing__pin")).toHaveCSS("position", "static");
      await track.evaluate((node) => {
        window.scrollBy({
          top: node.getBoundingClientRect().top - innerHeight * 0.3,
          behavior: "instant",
        });
      });
      await expect(mode).toHaveAttribute("data-editor-mode", "wysiwyg");
      await expect(page.locator(cueSelector)).toHaveCount(0);
      const manual = track.getByRole("radio", { name: "Markdown 源码" });
      if (options.hasTouch) await manual.tap();
      else await manual.click();
      await expect(mode).toHaveAttribute("data-editor-mode", "source");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
    } finally {
      await browser.close();
    }
  });
}
