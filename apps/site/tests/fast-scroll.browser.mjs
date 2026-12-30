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

function readPreviewLayout() {
  const selectors = {
    details: "#details",
    focusVisual: '.sf-detail[data-id="focus"] .sf-detail__visual',
    themes: "#themes",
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
    };
  }
  return {
    ...measured,
    docHeight: Math.round(document.documentElement.scrollHeight * 10) / 10,
    focusPlaceholder: Boolean(document.querySelector("[data-focus-placeholder]")),
  };
}

test("chromium draws multiple targets along a continuous pass through the page", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: "en-US" });
    await page.goto(home, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#hero")).toHaveAttribute("data-draw-state", "running");
    await expect(page.locator("#hero button")).toHaveCount(0);
    await page.evaluate(() => {
      const samples = { scroll: [], drawing: {}, peakCursors: 0, preventedWheels: 0 };
      window.drawScrollSamples = samples;
      window.addEventListener("scroll", () => samples.scroll.push(scrollY), { passive: true });
      window.addEventListener(
        "wheel",
        (event) => {
          if (event.defaultPrevented) samples.preventedWheels++;
        },
        { passive: true },
      );
      const layer = document.querySelector("[data-site-draw-layer]");
      new MutationObserver(() => {
        for (const stage of layer.querySelectorAll("[data-draw-playback]")) {
          const visible = [...stage.querySelectorAll("[data-draw-cursor]")].filter(
            (cursor) => Number(cursor.style.opacity) > 0.2,
          ).length;
          if (visible) samples.drawing[stage.dataset.drawPlayback] = true;
          if (stage.dataset.drawPlayback !== "hero") {
            samples.peakCursors = Math.max(samples.peakCursors, visible);
          }
        }
      }).observe(layer, { subtree: true, childList: true, attributeFilter: ["style"] });
    });

    await page.mouse.move(1252, 360);
    for (let step = 0; step < 85; step++) {
      await page.mouse.wheel(0, 94);
      await page.waitForTimeout(54);
      if ((await page.evaluate(readPageScroll)).remaining < 5) break;
    }

    // Sample before any pause near the footer can trigger additional drawings.
    const evidence = await page.evaluate(() => window.drawScrollSamples);
    for (const scene of ["details", "theme", "mdx", "ai"]) {
      assert.ok(
        evidence.drawing[scene],
        `no visible cursor in ${scene}: ${JSON.stringify(evidence.drawing)}`,
      );
    }
    assert.ok(evidence.peakCursors >= 2);
    assert.equal(evidence.preventedWheels, 0);
    assert.ok(evidence.scroll.length > 40);
    assert.ok(evidence.scroll.every((y, index) => index === 0 || y >= evidence.scroll[index - 1]));
    assert.ok((await page.evaluate(readPageScroll)).remaining < 5);
    await expect(page.locator("[data-draw-playback], [data-drawing]")).toHaveCount(0);
  } finally {
    await browser.close();
  }
});

test("chromium stays at the footer when unfinished demos load after a cold wheel pass", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: "en-US" });
    await page.goto(home, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#hero")).toHaveAttribute("data-draw-state", "running");
    await page.evaluate(() => {
      window.coldWheelOffsets = [];
      window.addEventListener("scroll", () => window.coldWheelOffsets.push(scrollY), {
        passive: true,
      });
    });
    await page.mouse.move(1252, 360);
    for (let step = 0; step < 12; step++) {
      await page.mouse.wheel(0, 992);
      await page.waitForTimeout(46);
      if ((await page.evaluate(readPageScroll)).remaining < 5) break;
    }
    await expect(page.locator("#themes .cm-content, #ai .cm-content")).toHaveCount(2);
    await expect(page.locator(focusDemo)).toHaveCount(1);
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(async () => (await page.evaluate(readPageScroll)).remaining).toBeLessThan(5);
    const scroll = await page.evaluate(() => window.coldWheelOffsets);
    assert.ok(
      scroll.every((y, index) => index === 0 || y >= scroll[index - 1] - 1),
      JSON.stringify(scroll),
    );
    const bottom = await page.evaluate(readPageScroll);
    assert.ok(bottom.footerVisible && bottom.downloadVisible, JSON.stringify(bottom));
  } finally {
    await browser.close();
  }
});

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
      let layoutBeforeMount;
      await page.route("**/_next/static/chunks/*.js", async (route) => {
        const response = await route.fetch();
        // Match the lazy focus module by its export + focus call; the reserved shell
        // (with data-focus-editor) is now part of the eagerly loaded layout chunk.
        const text = await response.text();
        if (text.includes("FocusDetailEditor") && text.includes("toggleFocusMode")) {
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
        layoutBeforeMount = await page.evaluate(readPreviewLayout);
        assert.equal(layoutBeforeMount.focusPlaceholder, true);
      } finally {
        release.resolve();
      }

      const editor = page.locator(`${focusDemo} .cm-content`);
      await expect(editor).toHaveClass(/cm-md-focus-mode/);
      // The scroll request runs at the next editor measure, after the DOM is committed.
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const layoutAfterMount = await page.evaluate(readPreviewLayout);
      assert.equal(layoutAfterMount.focusPlaceholder, false);
      for (const key of ["focusVisual", "themes", "mdxTitle"]) {
        assert.ok(
          Math.abs(layoutAfterMount[key].docTop - layoutBeforeMount[key].docTop) <= 1,
          `${key} moved after the focus editor mounted: ${JSON.stringify({ before: layoutBeforeMount[key], after: layoutAfterMount[key] })}`,
        );
      }
      assert.ok(
        Math.abs(layoutAfterMount.details.height - layoutBeforeMount.details.height) <= 1,
        JSON.stringify({ before: layoutBeforeMount.details, after: layoutAfterMount.details }),
      );
      assert.ok(
        Math.abs(layoutAfterMount.docHeight - layoutBeforeMount.docHeight) <= 1,
        `${layoutBeforeMount.docHeight} -> ${layoutAfterMount.docHeight}`,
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
      const writingTrack = page.locator("#features .sf-writing__track");
      const writingStage = writingTrack.locator(".sf-editor-demo__stage");
      const placeWritingDemo = (progress) =>
        writingTrack.evaluate((node, fraction) => {
          const track = node.getBoundingClientRect();
          const pin = node.firstElementChild;
          const distance = track.height - pin.getBoundingClientRect().height;
          const inset = parseFloat(getComputedStyle(pin).top);
          window.scrollBy({ top: track.top - inset + distance * fraction, behavior: "instant" });
        }, progress);
      await placeWritingDemo(0.04);
      await expect(writingStage).toHaveAttribute("data-wipe-split", "26");
      await expect(writingStage).toHaveAttribute("data-wipe-state", "split");
      await placeWritingDemo(0.92);
      await expect(writingStage).toHaveAttribute("data-wipe-split", "100");
      await expect(writingStage).toHaveAttribute("data-wipe-state", "preview");
      const modes = page.locator("#features [role=radio]");
      await modes.first().focus();
      await page.keyboard.press("ArrowRight");
      await expect(modes.last()).toBeFocused();
      await expect(modes.last()).toHaveAttribute("aria-checked", "true");
      await expect(writingStage).toHaveAttribute("data-wipe-split", "0");
      await expect(writingStage).toHaveAttribute("data-wipe-state", "source");
      const writing = page.locator('#features [data-wipe-layer="source"] .cm-content');
      const scroller = page.locator('#features [data-wipe-layer="source"] .cm-scroller');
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
