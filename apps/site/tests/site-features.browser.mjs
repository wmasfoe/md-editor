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
    const stage = section.querySelector(".sf-editor-demo__stage");
    return {
      inset,
      distance,
      top: pinned.top,
      scrollDelta: track.top - inset,
      progress: (pinned.top - track.top) / distance,
      height: section.getBoundingClientRect().height,
      split: Number(stage.dataset.wipeSplit),
      state: stage.dataset.wipeState,
    };
  });
}

async function wheelMdxTo(page, progress) {
  const { scrollDelta, distance } = await readMdxPin(page);
  await page.mouse.move(desktop.width - 25, desktop.height / 2);
  await page.mouse.wheel(0, Math.round(scrollDelta + distance * progress));
  await expect.poll(async () => (await readMdxPin(page)).progress).toBeCloseTo(progress, 2);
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

  test(`${engine.name()}: MDX wipes smoothly right-to-left, reverses, syncs both sides, and supports manual takeover`, async () => {
    await withPage(engine, {}, async (page) => {
      const section = page.locator("#mdx");
      const stage = section.locator(".sf-editor-demo__stage");
      const wipe = section.locator(".sf-wipe");
      const previewContent = section.locator('[data-wipe-layer="preview"] .cm-content');
      const sourceContent = section.locator('[data-wipe-layer="source"] .cm-content');
      const divider = section.locator(".sf-wipe__divider");
      const handle = section.getByRole("separator");
      const callout = section.locator(".cm-md-mdx-widget--callout");
      const renderedToggle = section.getByRole("radio", { name: "Rendered" });
      const sourceToggle = section.getByRole("radio", { name: "Source" });

      await page.goto(new URL("#mdx", base).href);
      await expect(previewContent).toBeVisible();
      await expect(sourceContent).toBeVisible();
      await expect(callout).toBeVisible();
      const initialPreview = await previewContent.elementHandle();
      const initialSource = await sourceContent.elementHandle();
      assert.ok(initialPreview && initialSource);

      // Start of runway: ~64% split, rendered-dominant on left, real source prose crossing right.
      await wheelMdxTo(page, 0.06);
      const start = await readMdxPin(page);
      assert.equal(start.height, desktop.height * 2);
      assert.ok(Math.abs(start.top - start.inset) < 1);
      await expect(stage).toHaveAttribute("data-wipe-split", "64");
      await expect(stage).toHaveAttribute("data-wipe-state", "split");
      await expect(renderedToggle).toHaveAttribute("aria-checked", "true");
      await expect(divider).toHaveCSS("opacity", "1");

      const mdxStartCrossing = await section.evaluate((node) => {
        const wipeRect = node.querySelector(".sf-wipe").getBoundingClientRect();
        const seam = wipeRect.left + wipeRect.width * 0.64;
        const sourceLines = [...node.querySelectorAll('[data-wipe-layer="source"] .cm-line')];
        return sourceLines.some((line) => {
          const range = document.createRange();
          range.selectNodeContents(line);
          return range.getBoundingClientRect().right > seam + 16;
        });
      });
      assert.equal(mdxStartCrossing, true);

      // Mid-scroll sweeps past 50/50 and highlights Source.
      await wheelMdxTo(page, 0.48);
      await expect.poll(async () => (await readMdxPin(page)).split).toBeLessThanOrEqual(46);
      const mid = await readMdxPin(page);
      assert.ok(mid.split >= 20 && mid.split <= 46, `unexpected mdx mid split=${mid.split}`);
      await expect(sourceToggle).toHaveAttribute("aria-checked", "true");

      // End of runway settles at 0% full source and fades divider out.
      await wheelMdxTo(page, 0.92);
      await expect(stage).toHaveAttribute("data-wipe-split", "0");
      await expect(stage).toHaveAttribute("data-wipe-state", "source");
      await expect(divider).toHaveCSS("opacity", "0");
      await expect(sourceContent).toContainText('<Callout type="info"');
      await expect(section.locator('[data-wipe-layer="preview"]')).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      assert.ok(Math.abs((await readMdxPin(page)).top - start.top) < 1);
      assert.ok(await previewContent.evaluate((cur, init) => cur === init, initialPreview));
      assert.ok(await sourceContent.evaluate((cur, init) => cur === init, initialSource));

      // Reverse scroll sweeps back to 64% split.
      await wheelMdxTo(page, 0.06);
      await expect(stage).toHaveAttribute("data-wipe-split", "64");
      await expect(stage).toHaveAttribute("data-wipe-state", "split");
      await expect(callout).toBeVisible();

      // Clicking inside left preview edits and syncs to source, and pauses scroll-drive.
      const box = await wipe.boundingBox();
      assert.ok(box);
      await page.mouse.click(box.x + box.width * 0.2, box.y + 72);
      await expect(previewContent).toBeFocused();
      await page.keyboard.insertText("MDX_SYNC ");
      await expect(previewContent).toContainText("MDX_SYNC ");
      await expect(sourceContent).toContainText("MDX_SYNC ");
      await wheelMdxTo(page, 0.8);
      await expect(stage).toHaveAttribute("data-wipe-split", "64");

      // Divider handle drag works in MDX too.
      const handleBox = await handle.boundingBox();
      assert.ok(handleBox);
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.35, handleBox.y + handleBox.height / 2, {
        steps: 5,
      });
      await page.mouse.up();
      const dragged = Number(await stage.getAttribute("data-wipe-split"));
      assert.ok(dragged >= 30 && dragged <= 40, `expected dragged ~35, got ${dragged}`);

      // Top bar segmented toggle slides cleanly between 0% and 100%.
      await sourceToggle.click();
      await expect(stage).toHaveAttribute("data-wipe-split", "0");
      await expect(stage).toHaveAttribute("data-wipe-state", "source");
      await renderedToggle.click();
      await expect(stage).toHaveAttribute("data-wipe-split", "100");
      await expect(stage).toHaveAttribute("data-wipe-state", "preview");
      await expect(callout).toBeVisible();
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
      const stage = section.locator(".sf-editor-demo__stage");
      const sourceLayer = section.locator('[data-wipe-layer="source"]');
      const divider = section.locator(".sf-wipe__divider");
      await expect(section.locator(".cm-editor")).toHaveCount(2);
      await expect(pin).toHaveCSS("position", "static");
      await expect(stage).toHaveAttribute("data-wipe-split", "100");
      await expect(stage).toHaveAttribute("data-wipe-state", "preview");
      await expect(divider).toHaveCSS("opacity", "0");
      assert.ok(await section.evaluate((element) => element.scrollWidth <= element.clientWidth));
      if (options.hasTouch) {
        await section.getByRole("radio", { name: "Source" }).tap();
        await expect(stage).toHaveAttribute("data-wipe-split", "0");
        await expect(stage).toHaveAttribute("data-wipe-state", "source");
        await section.getByRole("radio", { name: "Rendered" }).tap();
        await expect(stage).toHaveAttribute("data-wipe-split", "100");
        await expect(stage).toHaveAttribute("data-wipe-state", "preview");
      }
      await section.getByRole("radio", { name: "Rendered" }).focus();
      await page.keyboard.press("ArrowRight");
      await expect(section.getByRole("radio", { name: "Source" })).toBeFocused();
      await expect(stage).toHaveAttribute("data-wipe-split", "0");
      await expect(stage).toHaveAttribute("data-wipe-state", "source");
      await expect(sourceLayer.locator(".cm-content")).toContainText('<Callout type="info"');
      if (options.reducedMotion === "reduce") {
        await expect(sourceLayer).toHaveCSS("transition-duration", "0s");
        await expect(divider).toHaveCSS("transition-duration", "0s");
      }
    });
  });
}
