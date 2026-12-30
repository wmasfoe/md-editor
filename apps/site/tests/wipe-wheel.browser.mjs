import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, expect, firefox, webkit } from "@playwright/test";
import { removeFirefoxHome } from "./helpers/remove-firefox-home.mjs";

const home = new URL("/", process.env.SITE_BROWSER_URL ?? "http://127.0.0.1:3000/").href;
const evidenceDir = process.env.SITE_WIPE_EVIDENCE_DIR;
const sections = ["features", "mdx"];
const selector = (section) => `#${section} .sf-editor-demo`;

function traceWipe() {
  const samples = { scroll: [], frames: [], wheel: [], animation: [], marks: [] };

  // This function runs inside addInitScript with the rest of the browser instrumentation.
  // oxlint-disable-next-line unicorn/consistent-function-scoping
  const sample = () => ({
    t: performance.now(),
    y: scrollY,
    height: innerHeight,
    windows: Object.fromEntries(
      ["features", "mdx"].flatMap((section) => {
        const window = document.querySelector(`#${section} .sf-editor-demo`);
        if (!window) return [];
        const { top, bottom } = window.getBoundingClientRect();
        const preview = window.querySelector('[data-wipe-layer="preview"]');
        return [
          [
            section,
            {
              top,
              bottom,
              center: (top + bottom) / (2 * innerHeight),
              mode: window.dataset.wipeMode,
              ready: window.dataset.wipeReady === "true",
              editors: window.querySelectorAll(".cm-content").length,
              animating: window.dataset.wipeAnimating === "true",
              clip: preview ? getComputedStyle(preview).clipPath : null,
            },
          ],
        ];
      }),
    ),
  });

  window.addEventListener("scroll", () => samples.scroll.push(sample()), { passive: true });
  window.addEventListener(
    "wheel",
    (event) => {
      samples.wheel.push({
        t: performance.now(),
        y: scrollY,
        dy: event.deltaY,
        trusted: event.isTrusted,
      });
    },
    { passive: true },
  );
  for (const type of ["animationstart", "animationend"]) {
    document.addEventListener(
      type,
      (event) => {
        if (
          event.animationName === "sf-wipe-reveal" &&
          event.target.matches(".sf-wipe__layer--preview")
        ) {
          samples.animation.push({
            ...sample(),
            type,
            elapsed: event.elapsedTime,
            section: event.target.closest("section").id,
          });
        }
      },
      true,
    );
  }
  const measureFrame = () => {
    samples.frames.push(sample());
    requestAnimationFrame(measureFrame);
  };
  requestAnimationFrame(measureFrame);
  window.wipeTrace = samples;
  window.markWipeTrace = (name) => samples.marks.push({ name, ...sample() });
}

async function withWheelPage(engine, label, options, run, setup) {
  const isolatedHome =
    engine === firefox && process.platform === "darwin"
      ? await mkdtemp(join(tmpdir(), "inkpoint-wipe-firefox-"))
      : null;
  let browser;
  try {
    browser = await engine.launch(
      isolatedHome
        ? {
            env: { ...process.env, CFFIXED_USER_HOME: isolatedHome },
            downloadsPath: isolatedHome,
          }
        : {},
    );
    const viewport = options.viewport ?? { width: 1280, height: 720 };
    const videoDir = evidenceDir ? join(evidenceDir, label) : undefined;
    if (videoDir) await mkdir(videoDir, { recursive: true });
    const context = await browser.newContext({
      viewport,
      locale: "en-US",
      ...options,
      ...(videoDir && { recordVideo: { dir: videoDir, size: viewport } }),
    });
    const page = await context.newPage();
    await page.addInitScript(traceWipe);
    await setup?.(page);
    try {
      await page.goto(home, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      await page.mouse.move(viewport.width - 12, viewport.height / 2);
      await run(page, videoDir);
    } finally {
      const trace = await page.evaluate(() => window.wipeTrace).catch(() => null);
      if (videoDir && trace) await writeFile(join(videoDir, "scroll.json"), JSON.stringify(trace));
      await context.close();
      if (videoDir && page.video()) await page.video().saveAs(join(videoDir, "scroll.webm"));
      if (videoDir && page.video()) await page.video().delete();
    }
  } finally {
    await browser?.close();
    await removeFirefoxHome(isolatedHome);
  }
}

async function position(page, section) {
  return page.locator(selector(section)).evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return { top, bottom, y: scrollY, h: innerHeight, center: (top + bottom) / 2 };
  });
}

async function wheelTo(page, section, centerRatio, maxStep = 480) {
  for (let step = 0; step < 30; step++) {
    const rect = await position(page, section);
    const delta = Math.round(rect.center - rect.h * centerRatio);
    if (Math.abs(delta) <= 2) return;
    await page.mouse.wheel(0, Math.sign(delta) * Math.min(Math.abs(delta), maxStep));
    await expect.poll(() => page.evaluate(() => scrollY)).not.toBe(rect.y);
    // Let each native scroll commit before measuring the next wheel step.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  }
  assert.fail(`Wheel could not reach ${section} center ratio ${centerRatio}`);
}

async function mark(page, label) {
  await page.evaluate((name) => window.markWipeTrace(name), label);
}

async function assertSweep(page, section, starts) {
  const demo = page.locator(selector(section));
  await expect(demo).toHaveAttribute("data-wipe-animating", "true");
  await expect(demo).toHaveAttribute("data-wipe-active-layer", "source");
  await expect(demo).toHaveAttribute("data-wipe-animating", "false");
  await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
  const trace = await page.evaluate(() => window.wipeTrace);
  const events = trace.animation.filter((event) => event.section === section);
  const started = events.filter((event) => event.type === "animationstart");
  assert.equal(started.length, starts, JSON.stringify(events));
  const last = started.at(-1);
  const lastEnd = events.at(-1);
  assert.equal(lastEnd.type, "animationend");
  assert.ok(Math.abs(lastEnd.elapsed - 0.56) < 0.001);
  assert.ok(last.windows[section].ready);
  assert.ok(last.windows[section].bottom > 0 && last.windows[section].top < last.height);
  return { trace, started: last };
}

async function exerciseEntrances(page, output) {
  for (const section of sections) {
    const demo = page.locator(selector(section));
    assert.equal(await demo.getAttribute("data-wipe-mode"), "source");
    await expect(demo.locator(".cm-content")).toHaveCount(0);

    await wheelTo(page, section, 0.64, 160);
    await expect(demo).toHaveAttribute("data-wipe-ready", "true");
    await expect(demo).toHaveAttribute("data-wipe-active-layer", "source");
    await expect(demo.locator('[data-wipe-layer="source"] .cm-line').first()).toContainText("# ");
    await expect(demo.locator('[data-wipe-layer="preview"]')).toHaveCSS(
      "clip-path",
      "inset(0px 100% 0px 0px)",
    );
    const before = await position(page, section);
    await mark(page, `${section}-before-first`);
    if (output) await page.screenshot({ path: join(output, `${section}-source.png`) });

    // The pointer is over the unfocused editor when the wheel crosses the line.
    const viewport = page.viewportSize();
    await page.mouse.move(viewport.width * 0.68, viewport.height * 0.72);
    await wheelTo(page, section, 0.58);
    const { trace, started } = await assertSweep(page, section, 1);
    const crossed = trace.scroll.find(
      (sample) =>
        sample.y > before.y &&
        sample.windows[section]?.center <= 0.6 &&
        sample.windows[section]?.ready,
    );
    assert.ok(crossed);
    assert.ok(started.t - crossed.t < 100, JSON.stringify({ crossed, started }));
    assert.ok(trace.wheel.every((event) => event.trusted));
    assert.ok(Math.abs(started.windows[section].top + started.y - (before.top + before.y)) < 2);
    await expect(
      demo.locator(
        '[data-wipe-layer="preview"] .cm-md-heading--level-1 .cm-md-marker--heading-atx',
      ),
    ).toHaveCount(0);
    await mark(page, `${section}-after-first`);
    if (output) await page.screenshot({ path: join(output, `${section}-typeset.png`) });

    await page.mouse.move(viewport.width - 12, viewport.height / 2);
    await wheelTo(page, section, 0.72);
    await expect(demo).toHaveAttribute("data-wipe-mode", "preview");
    await mark(page, `${section}-partial-reverse`);
    await wheelTo(page, section, 0.57);
    await expect(demo).toHaveAttribute("data-wipe-animating", "false");

    const rect = await position(page, section);
    await wheelTo(page, section, 1 + ((rect.bottom - rect.top) / 2 + 60) / rect.h);
    assert.ok((await position(page, section)).top > rect.h);
    await expect(demo).toHaveAttribute("data-wipe-mode", "source");
    await expect(demo).toHaveAttribute("data-wipe-auto-played", "false");
    await mark(page, `${section}-fully-below`);
    await wheelTo(page, section, 0.65, 140);
    await expect(demo).toHaveAttribute("data-wipe-mode", "source");
    await mark(page, `${section}-before-reentry`);
    await wheelTo(page, section, 0.56);
    await assertSweep(page, section, 2);
    await mark(page, `${section}-after-reentry`);
  }
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    page.viewportSize().width,
  );
}

for (const engine of [chromium, firefox, webkit]) {
  test(`${engine.name()}: trusted wheel crosses both windows at 60% and rearms only below the viewport`, async () => {
    await withWheelPage(engine, engine.name(), {}, exerciseEntrances);
  });
}

test("short and phone viewports reach the same trigger line for both windows", async () => {
  await withWheelPage(
    chromium,
    "short-dark",
    {
      viewport: { width: 760, height: 240 },
      colorScheme: "dark",
    },
    exerciseEntrances,
  );
  await withWheelPage(
    chromium,
    "phone-dark",
    {
      viewport: { width: 390, height: 844 },
      colorScheme: "dark",
      isMobile: true,
      hasTouch: true,
    },
    exerciseEntrances,
  );
});

test("a fast wheel pass keeps each running sweep independent of continued page scrolling", async () => {
  await withWheelPage(chromium, "fast-pass", {}, async (page) => {
    for (const section of sections) {
      const demo = page.locator(selector(section));
      await wheelTo(page, section, 0.9, 1050);
      await expect(demo).toHaveAttribute("data-wipe-ready", "true");
      await mark(page, `${section}-before-fast-pass`);
      await page.mouse.wheel(0, 350);
      await expect(demo).toHaveAttribute("data-wipe-animating", "true");
      await expect
        .poll(() =>
          page.evaluate(
            (id) =>
              window.wipeTrace.animation.some(
                (event) => event.section === id && event.type === "animationstart",
              ),
            section,
          ),
        )
        .toBe(true);
      const first = await position(page, section);
      await page.mouse.wheel(0, 100);
      await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(first.y);
      await expect(demo).toHaveAttribute("data-wipe-animating", "true");
      await mark(page, `${section}-moving-through-sweep`);
      const { trace, started } = await assertSweep(page, section, 1);
      const end = trace.animation.find(
        (event) => event.section === section && event.type === "animationend",
      );
      assert.ok(end.y > started.y);
    }
  });
});

test("fast cold wheel passes and delayed editors only reveal while the visit is still visible", async () => {
  for (const section of sections) {
    for (const leaveViewport of [false, true]) {
      const release = Promise.withResolvers();
      let held = false;
      await withWheelPage(
        chromium,
        `cold-${section}-${leaveViewport ? "skip" : "stop"}`,
        {},
        async (page) => {
          const demo = page.locator(selector(section));
          try {
            await wheelTo(page, section, 0.72, 1100);
            await expect.poll(() => held).toBe(true);
            await expect(demo.locator(".sf-wipe__source-reserve")).toContainText("# ");
            await mark(page, `${section}-pending`);
            await wheelTo(page, section, leaveViewport ? -0.65 : 0.42, 1100);
            await expect(demo).toHaveAttribute("data-wipe-ready", "false");
            await expect(demo).toHaveAttribute("data-wipe-mode", "source");
            await mark(page, `${section}-release`);
          } finally {
            release.resolve();
          }
          await expect(demo).toHaveAttribute("data-wipe-ready", "true");
          if (leaveViewport) {
            await wheelTo(page, section, 0.47);
            await expect(demo).toHaveAttribute("data-wipe-mode", "source");
            await expect(demo).toHaveAttribute("data-wipe-auto-played", "false");
          } else {
            await assertSweep(page, section, 1);
          }
        },
        (page) =>
          page.route("**/_next/static/chunks/*.js", async (route) => {
            const response = await route.fetch();
            // Hold only the lazy dual-editor chunk, leaving the source reserve and controller live.
            if ((await response.text()).includes("wipe.mdx-refresh")) {
              held = true;
              await release.promise;
            }
            await route.fulfill({ response });
          }),
      );
    }
  }
});

test("source editing can take over a running sweep and keeps its draft and selection across reentry", async () => {
  await withWheelPage(chromium, "editing-takeover", {}, async (page) => {
    for (const section of sections) {
      const demo = page.locator(selector(section));
      const source = demo.locator('[data-wipe-layer="source"] .cm-content');
      const preview = demo.locator('[data-wipe-layer="preview"] .cm-content');
      await wheelTo(page, section, 0.67);
      await expect(demo).toHaveAttribute("data-wipe-ready", "true");
      await wheelTo(page, section, 0.56);
      await expect(demo).toHaveAttribute("data-wipe-animating", "true");
      await source
        .locator(".cm-line")
        .first()
        .click({ position: { x: 24, y: 8 } });
      await expect(source).toBeFocused();
      await expect(demo).toHaveAttribute("data-wipe-mode", "source");
      await expect(demo).toHaveAttribute("data-wipe-animating", "false");
      await page.keyboard.press("End");
      await page.keyboard.insertText(" Takeover");
      await expect(preview).toContainText("Takeover");
      await page.keyboard.press("Home");
      await page.keyboard.press("End");
      await page.keyboard.press("Shift+ArrowLeft");
      await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe("r");
      await mark(page, `${section}-takeover`);

      const rect = await position(page, section);
      await wheelTo(page, section, 1 + ((rect.bottom - rect.top) / 2 + 60) / rect.h);
      await wheelTo(page, section, 0.54);
      await expect(demo).toHaveAttribute("data-wipe-mode", "source");
      await expect(source).toContainText("Takeover");
      // Replacing the selected character also checks that editing resumes at the same position.
      await expect(source).toBeFocused();
      await page.keyboard.insertText("!");
      await expect(source).toContainText("Takeove!");
      await expect(preview).toContainText("Takeove!");
      await page.locator(`#${section} h2`).click();
      await page.mouse.move(page.viewportSize().width - 12, page.viewportSize().height / 2);
    }
  });
});
