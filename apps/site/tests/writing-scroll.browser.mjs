import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, expect as playwrightExpect, webkit } from "@playwright/test";

const base = process.env.SITE_BROWSER_URL ?? "http://127.0.0.1:3000/";
const features = new URL("#features", base).href;
const desktop = { width: 1280, height: 720 };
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
  test(`${engine.name()}: writing wipes smoothly left-to-right and reverses with zero deadband jump`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: desktop, locale: "en-US" });
      const track = page.locator(".sf-writing__track");
      const stage = track.locator(".sf-editor-demo__stage");
      const previewContent = track.locator('[data-wipe-layer="preview"] .cm-content');
      const sourceContent = track.locator('[data-wipe-layer="source"] .cm-content');
      const divider = track.locator(".sf-wipe__divider");
      const handle = track.getByRole("separator");
      const typesetRadio = track.getByRole("radio", { name: "Typeset" });
      const sourceRadio = track.getByRole("radio", { name: "Markdown source" });

      await page.goto(features, { waitUntil: "domcontentloaded" });
      await expect(previewContent).toBeVisible();
      await expect(sourceContent).toBeVisible();
      await expect(track.locator(".sf-live-editor__sidebar")).toHaveCount(1);
      await page.evaluate(() => document.fonts.ready);

      const initialPreviewNode = await previewContent.elementHandle();
      const initialSourceNode = await sourceContent.elementHandle();

      // Initial pinned frame: ~26% split showing both rendered heading and source text.
      await wheelTo(page, track, 0.04);
      const pin = await pinGeometry(track);
      assert.ok(Math.abs(pin.travel - desktop.height * 0.9) < 2, `travel=${pin.travel}`);
      assert.ok(Math.abs(pin.top - pin.inset) < 1);
      await expect(stage).toHaveAttribute("data-wipe-split", "26");
      await expect(stage).toHaveAttribute("data-wipe-state", "split");
      await expect(sourceRadio).toHaveAttribute("aria-checked", "true");
      await expect(typesetRadio).toHaveAttribute("aria-checked", "false");
      await expect(divider).toHaveCSS("opacity", "1");
      await expect(handle).toHaveAttribute("tabindex", "0");
      await expect(page.locator('[data-draw-playback="writing"]')).toHaveCount(0);

      // Verify both sides expose real characters across the seam at start.
      const startVisible = await track.evaluate((node) => {
        const wipe = node.querySelector(".sf-wipe").getBoundingClientRect();
        const seam = wipe.left + wipe.width * 0.26;
        const heading = node.querySelector('[data-wipe-layer="preview"] .cm-md-heading');
        const headingRange = document.createRange();
        headingRange.selectNodeContents(heading);
        const hRect = headingRange.getBoundingClientRect();
        const sourceLine = [...node.querySelectorAll('[data-wipe-layer="source"] .cm-line')].find(
          (line) => line.textContent?.includes("Open the window"),
        );
        const sRange = document.createRange();
        sRange.selectNodeContents(sourceLine);
        const sRect = sRange.getBoundingClientRect();
        return {
          previewLeftVisible: hRect.left < seam - 8 && hRect.width > 20,
          sourceRightVisible: sRect.right > seam + 20,
        };
      });
      assert.deepEqual(startVisible, { previewLeftVisible: true, sourceRightVisible: true });

      // Mid-scroll crosses 50/50 cleanly and flips segmented active state.
      await wheelTo(page, track, 0.48);
      await expect
        .poll(async () => Number(await stage.getAttribute("data-wipe-split")))
        .toBeGreaterThanOrEqual(52);
      const midSplit = Number(await stage.getAttribute("data-wipe-split"));
      assert.ok(midSplit >= 52 && midSplit <= 75, `unexpected midSplit=${midSplit}`);
      await expect(stage).toHaveAttribute("data-wipe-state", "split");
      await expect(typesetRadio).toHaveAttribute("aria-checked", "true");

      // Terminal frame settles at 100% preview, fading out divider and inerting source layer.
      await wheelTo(page, track, 0.92);
      await expect(stage).toHaveAttribute("data-wipe-split", "100");
      await expect(stage).toHaveAttribute("data-wipe-state", "preview");
      await expect(divider).toHaveCSS("opacity", "0");
      await expect(handle).toHaveAttribute("tabindex", "-1");
      await expect(track.locator('[data-wipe-layer="source"]')).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      assert.equal(
        await track.locator('[data-wipe-layer="source"]').evaluate((el) => el.inert),
        true,
      );
      assert.ok(Math.abs((await pinGeometry(track)).top - pin.top) < 1);

      // Reverse scroll smoothly wipes back without jumping.
      await wheelTo(page, track, 0.35);
      await expect
        .poll(async () => Number(await stage.getAttribute("data-wipe-split")))
        .toBeLessThanOrEqual(62);
      const revMid = Number(await stage.getAttribute("data-wipe-split"));
      assert.ok(revMid >= 40 && revMid <= 62, `unexpected reverse mid=${revMid}`);
      await wheelTo(page, track, 0.04);
      await expect(stage).toHaveAttribute("data-wipe-split", "26");
      await expect(sourceRadio).toHaveAttribute("aria-checked", "true");

      // Scroll past the section unpins cleanly without remounting either editor.
      await wheelTo(page, track, 1.15);
      assert.ok((await pinGeometry(track)).top < pin.top - 20);
      assert.ok(await previewContent.evaluate((cur, init) => cur === init, initialPreviewNode));
      assert.ok(await sourceContent.evaluate((cur, init) => cur === init, initialSourceNode));
    } finally {
      await browser.close();
    }
  });

  test(`${engine.name()}: clip-path split supports both-side editing, content sync, scroll sync, drag, keyboard, and sample drafts`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: desktop, locale: "en-US" });
      const track = page.locator(".sf-writing__track");
      const stage = track.locator(".sf-editor-demo__stage");
      const wipe = track.locator(".sf-wipe");
      const previewContent = track.locator('[data-wipe-layer="preview"] .cm-content');
      const sourceContent = track.locator('[data-wipe-layer="source"] .cm-content');
      const previewScroller = track.locator('[data-wipe-layer="preview"] .cm-scroller');
      const sourceScroller = track.locator('[data-wipe-layer="source"] .cm-scroller');
      const handle = track.getByRole("separator");

      await page.goto(features, { waitUntil: "domcontentloaded" });
      await expect(previewContent).toBeVisible();
      await expect(sourceContent).toBeVisible();
      await page.evaluate(() => document.fonts.ready);

      // Position at roughly 50/50 split.
      await wheelTo(page, track, 0.36);
      await expect(stage).toHaveAttribute("data-wipe-state", "split");
      const box = await wipe.boundingBox();
      assert.ok(box);

      // Click left side of split seam -> edits preview layer and syncs to source layer.
      await page.mouse.click(box.x + box.width * 0.18, box.y + 115);
      await expect(previewContent).toBeFocused();
      await page.keyboard.insertText("LEFT_SYNC ");
      await expect(previewContent).toContainText("LEFT_SYNC ");
      await expect(sourceContent).toContainText("LEFT_SYNC ");

      // Click right side of split seam -> edits source layer and syncs to preview layer.
      await page.mouse.click(box.x + box.width * 0.78, box.y + 115);
      await expect(sourceContent).toBeFocused();
      await page.keyboard.insertText("RIGHT_SYNC ");
      await expect(sourceContent).toContainText("RIGHT_SYNC ");
      await expect(previewContent).toContainText("RIGHT_SYNC ");

      // Pointer drag on divider handle moves split smoothly and stays under manual control.
      const handleBox = await handle.boundingBox();
      assert.ok(handleBox);
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.68, handleBox.y + handleBox.height / 2, {
        steps: 6,
      });
      await page.mouse.up();
      const dragged = Number(await stage.getAttribute("data-wipe-split"));
      assert.ok(dragged >= 63 && dragged <= 73, `expected dragged split ~68, got ${dragged}`);
      await expect(handle).toHaveAttribute("aria-valuenow", String(dragged));

      // Keyboard adjustment on separator handle (±5%, Shift ±15%).
      await handle.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(stage).toHaveAttribute("data-wipe-split", String(dragged - 5));
      await page.keyboard.press("Shift+ArrowLeft");
      await expect(stage).toHaveAttribute("data-wipe-split", String(dragged - 20));
      await page.keyboard.press("ArrowRight");
      await expect(stage).toHaveAttribute("data-wipe-split", String(dragged - 15));

      // Bidirectional scroll sync without feedback oscillation.
      // Click on the visible right side of the seam to focus the source editor cleanly.
      await page.mouse.click(box.x + box.width * 0.82, box.y + 120);
      await expect(sourceContent).toBeFocused();
      await page.keyboard.insertText(
        Array.from({ length: 36 }, (_, idx) => `Synced line ${idx + 1}\n`).join(""),
      );
      await expect
        .poll(() => sourceScroller.evaluate((el) => el.scrollHeight - el.clientHeight))
        .toBeGreaterThan(300);

      await sourceScroller.evaluate((el) => {
        el.scrollTop = 140;
      });
      await expect.poll(() => previewScroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
      await page.waitForTimeout(150);
      const syncedTop = await previewScroller.evaluate((el) => el.scrollTop);
      assert.ok(Math.abs(syncedTop - 140) <= 5, `syncedTop=${syncedTop}`);

      await previewScroller.evaluate((el) => {
        el.scrollTop = 20;
      });
      await expect.poll(() => sourceScroller.evaluate((el) => el.scrollTop)).toBeLessThan(35);

      // Sample switching updates both layers and preserves edits as drafts.
      const craftBtn = track.getByRole("button", { name: "paper-and-ink.md" });
      const focusBtn = track.getByRole("button", { name: "focus-writing.md" });
      await craftBtn.click();
      await expect(previewContent).toContainText("Harmony of Ink and Canvas");
      await expect(sourceContent).toContainText("interface WritingCanvas");
      await focusBtn.click();
      await expect(previewContent).toContainText("LEFT_SYNC");
      await expect(sourceContent).toContainText("RIGHT_SYNC");

      // Top bar segmented button switches cleanly and pauses scroll-drive until offscreen.
      await track.getByRole("radio", { name: "Typeset" }).click();
      await expect(stage).toHaveAttribute("data-wipe-split", "100");
      await expect(stage).toHaveAttribute("data-wipe-state", "preview");
      await wheelTo(page, track, 0.04);
      await expect(stage).toHaveAttribute("data-wipe-split", "100");

      // Scrolling completely out of view resumes scroll-drive on return.
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
      await expect(track).not.toBeInViewport();
      await wheelTo(page, track, 0.04);
      await expect(stage).toHaveAttribute("data-wipe-split", "26");
      await expect(stage).toHaveAttribute("data-wipe-state", "split");
    } finally {
      await browser.close();
    }
  });
}

test("writing catches up when the renderer mounts after scrolling to the end of the runway", async () => {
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
    const stage = track.locator(".sf-editor-demo__stage");
    await page.goto(features, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => typeof window.releaseWritingDemo)).toBe("function");
    await page.evaluate(() => document.fonts.ready);
    await wheelTo(page, track, 0.9);
    await expect(track.locator(".cm-editor")).toHaveCount(0);
    const atEnd = await page.evaluate(() => scrollY);
    await page.evaluate(() => window.releaseWritingDemo());
    await expect(track.locator(".cm-editor")).toHaveCount(2);
    await expect(stage).toHaveAttribute("data-wipe-split", "100");
    await expect(stage).toHaveAttribute("data-wipe-state", "preview");
    await expect(track.getByRole("radio", { name: "Typeset" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    assert.ok(Math.abs((await page.evaluate(() => scrollY)) - atEnd) < 2);
  } finally {
    await browser.close();
  }
});

test("writing preserves IME composition and pauses scroll-drive while editing", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: desktop, locale: "en-US" });
    const track = page.locator(".sf-writing__track");
    const stage = track.locator(".sf-editor-demo__stage");
    const sourceContent = track.locator('[data-wipe-layer="source"] .cm-content');
    const previewContent = track.locator('[data-wipe-layer="preview"] .cm-content');
    const wipe = track.locator(".sf-wipe");
    await page.goto(features, { waitUntil: "domcontentloaded" });
    await expect(sourceContent).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    await wheelTo(page, track, 0.04);
    await expect(stage).toHaveAttribute("data-wipe-split", "26");
    const box = await wipe.boundingBox();
    assert.ok(box);
    await page.mouse.click(box.x + box.width * 0.65, box.y + 115);
    await expect(sourceContent).toBeFocused();

    const session = await page.context().newCDPSession(page);
    await session.send("Input.imeSetComposition", {
      text: "han",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await expect(sourceContent).toContainText("han");
    await wheelTo(page, track, 0.72);
    // Scroll-drive stays paused while editing so split does not move away from 26.
    await expect(stage).toHaveAttribute("data-wipe-split", "26");
    await expect(sourceContent).toBeFocused();
    await session.send("Input.insertText", { text: "汉" });
    await expect(sourceContent).toContainText("汉");
    await expect(previewContent).toContainText("汉");

    // Keyboard Home on separator moves cleanly to 0% source and transfers focus to active radio.
    const handle = track.getByRole("separator");
    await handle.focus();
    await page.keyboard.press("Home");
    await expect(stage).toHaveAttribute("data-wipe-split", "0");
    await expect(stage).toHaveAttribute("data-wipe-state", "source");
    await expect(track.getByRole("radio", { name: "Markdown source" })).toBeFocused();
  } finally {
    await browser.close();
  }
});

for (const [name, options] of [
  ["short", { viewport: { width: 760, height: 520 } }],
  ["phone", { viewport: { width: 390, height: 667 }, isMobile: true, hasTouch: true }],
  ["reduced motion", { viewport: desktop, reducedMotion: "reduce" }],
]) {
  test(`${name}: writing defaults to full typeset without divider and toggles cleanly`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ locale: "zh-CN", colorScheme: "dark", ...options });
      const track = page.locator(".sf-writing__track");
      const stage = track.locator(".sf-editor-demo__stage");
      const divider = track.locator(".sf-wipe__divider");
      const sourceLayer = track.locator('[data-wipe-layer="source"]');
      await page.goto(features, { waitUntil: "domcontentloaded" });
      await expect(page.locator("#sf-features-title")).toHaveText("写下 Markdown，看见排版。");
      await expect(track.locator(".cm-editor")).toHaveCount(2);
      await expect(track.locator(".sf-writing__pin")).toHaveCSS("position", "static");
      await expect(stage).toHaveAttribute("data-wipe-split", "100");
      await expect(stage).toHaveAttribute("data-wipe-state", "preview");
      await expect(divider).toHaveCSS("opacity", "0");

      const manual = track.getByRole("radio", { name: "Markdown 源码" });
      if (options.hasTouch) await manual.tap();
      else await manual.click();
      await expect(stage).toHaveAttribute("data-wipe-split", "0");
      await expect(stage).toHaveAttribute("data-wipe-state", "source");
      if (options.reducedMotion === "reduce") {
        await expect(sourceLayer).toHaveCSS("transition-duration", "0s");
        await expect(divider).toHaveCSS("transition-duration", "0s");
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
    } finally {
      await browser.close();
    }
  });
}
