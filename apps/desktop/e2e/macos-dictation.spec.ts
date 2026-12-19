import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const UNDO_KEY = `${MOD}+z`;
const REDO_KEY = process.platform === "darwin" ? "Meta+Shift+z" : "Control+y";
const SHOT_DIR =
  process.env.MD_DICTATION_SCREENSHOT_DIR ??
  path.join(os.tmpdir(), "inkpoint-dictation-screenshots");
const TEST_CLOCK_BASE = new Date("2026-01-01T00:00:00.000Z");

interface RendererState {
  readonly markdown: string;
  readonly selectionAnchor: number;
  readonly selectionHead: number;
  readonly focused: boolean;
  readonly undoDepth: number;
  readonly redoDepth: number;
  readonly mode: "wysiwyg" | "source";
  readonly contentRevision: number;
}

async function readRenderer(page: Page): Promise<RendererState> {
  return page.evaluate(() => {
    const renderer = window.__MD_EDITOR_E2E__!.getDiagnostics().renderer;
    if (!renderer) throw new Error("Renderer is not mounted.");
    return {
      markdown: renderer.markdown,
      selectionAnchor: renderer.selectionAnchor,
      selectionHead: renderer.selectionHead,
      focused: renderer.focused,
      undoDepth: renderer.undoDepth,
      redoDepth: renderer.redoDepth,
      mode: renderer.mode,
      contentRevision: renderer.contentRevision,
    };
  });
}

async function readMarkdown(page: Page): Promise<string> {
  return (await readRenderer(page)).markdown;
}

async function getCalls(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.getCalls());
}

async function getRendererCounts(page: Page) {
  return page.evaluate(() => {
    const renderer = window.__MD_EDITOR_E2E__!.getDiagnostics().renderer;
    if (!renderer) throw new Error("Renderer is not mounted.");
    return {
      undoDepth: renderer.undoDepth,
      redoDepth: renderer.redoDepth,
      selectionHead: renderer.selectionHead,
      selectionAnchor: renderer.selectionAnchor,
      focused: renderer.focused,
      contentRevision: renderer.contentRevision,
      docGeneration: window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.documentGeneration,
    };
  });
}

async function setSelection(page: Page, start: number, end = start): Promise<void> {
  const range = { start, end };
  await page.evaluate(
    (value) => window.__MD_EDITOR_E2E__!.setSelection(value.start, value.end),
    range,
  );
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(document.activeElement?.classList.contains("cm-content"))),
    )
    .toBe(true);
}

async function caretPoint(page: Page): Promise<{ x: number; y: number }> {
  const point = await page.evaluate(() => {
    const selection = window.getSelection();
    const rect =
      selection && selection.rangeCount > 0
        ? selection.getRangeAt(0).getBoundingClientRect()
        : null;
    const cursor = document.querySelector<HTMLElement>(".cm-cursor");
    const cursorRect = cursor ? cursor.getBoundingClientRect() : null;
    const target = rect && rect.height > 0 ? rect : cursorRect;
    if (!target || target.height <= 0) return null;
    return {
      x: target.left + Math.max(2, target.width / 2),
      y: target.top + target.height / 2,
    };
  });
  if (!point) throw new Error("Caret rectangle is not measurable.");
  return point;
}

async function sourceLinePoint(
  page: Page,
  markdown: string,
  position: number,
): Promise<{ x: number; y: number }> {
  const lineIndex = markdown.slice(0, position).split("\n").length - 1;
  await expect
    .poll(() =>
      page.evaluate(
        ({ lineIndex: targetLine, position: targetPosition }) => {
          const renderer = window.__MD_EDITOR_E2E__!.getDiagnostics().renderer;
          const line = document.querySelectorAll<HTMLElement>(".cm-line")[targetLine];
          if (!renderer || !line) return false;
          const rect = line.getBoundingClientRect();
          return (
            renderer.selectionAnchor === targetPosition &&
            renderer.selectionHead === targetPosition &&
            renderer.focused &&
            rect.height > 0
          );
        },
        { lineIndex, position },
      ),
    )
    .toBe(true);
  const point = await page.evaluate((targetLine) => {
    const line = document.querySelectorAll<HTMLElement>(".cm-line")[targetLine];
    if (!line) return null;
    const rect = line.getBoundingClientRect();
    if (rect.height <= 0) return null;
    if ((line.textContent ?? "").length > 0) {
      const selection = window.getSelection();
      const rangeRect =
        selection && selection.rangeCount > 0
          ? selection.getRangeAt(0).getBoundingClientRect()
          : null;
      if (
        rangeRect &&
        rangeRect.height > 0 &&
        rangeRect.top >= rect.top - 1 &&
        rangeRect.bottom <= rect.bottom + 1
      ) {
        return {
          x: rangeRect.left + Math.max(2, rangeRect.width / 2),
          y: rangeRect.top + rangeRect.height / 2,
        };
      }
      return { x: rect.right - 4, y: rect.top + rect.height / 2 };
    }
    return { x: rect.left + 8, y: rect.top + rect.height / 2 };
  }, lineIndex);
  if (!point) throw new Error("Source line point is not measurable.");
  return point;
}

async function expectRendererSelectionAt(page: Page, position: number): Promise<void> {
  await expect
    .poll(async () => {
      const renderer = await readRenderer(page);
      return {
        anchor: renderer.selectionAnchor,
        head: renderer.selectionHead,
        focused: renderer.focused,
      };
    })
    .toEqual({ anchor: position, head: position, focused: true });
}

async function installPausedTestClock(page: Page): Promise<void> {
  await page.clock.install({ time: TEST_CLOCK_BASE });
  await page.clock.pauseAt(new Date(TEST_CLOCK_BASE.getTime() + 60_000));
}

async function openDictation(
  page: Page,
  options: {
    readonly markdown: string;
    readonly filename?: string;
    readonly mode?: "wysiwyg" | "source";
    readonly theme?: "light" | "dark";
    readonly viewport?: { readonly width: number; readonly height: number };
    readonly language?: string;
  },
): Promise<Locator> {
  if (options.viewport) await page.setViewportSize(options.viewport);
  await page.addInitScript(
    ({ theme, language }) => {
      localStorage.setItem(
        "md-editor-settings",
        JSON.stringify({ theme: { mode: theme }, language }),
      );
    },
    { theme: options.theme ?? "light", language: options.language ?? "zh" },
  );
  await page.goto("/", { waitUntil: "domcontentloaded" });
  // The first page of a cold e2e dev server may spend extra time optimizing
  // dependencies before the E2E bridge installs.
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__)), { timeout: 20_000 })
    .toBe(true);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
  await page.evaluate(
    ({ markdown, filePath, mode }) =>
      window.__MD_EDITOR_E2E__!.replaceDocument(markdown, filePath, mode),
    {
      markdown: options.markdown,
      filePath: `/fixtures/${options.filename ?? "dictation.md"}`,
      mode: options.mode ?? "wysiwyg",
    },
  );
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__!.getDiagnostics().renderer)))
    .toBe(true);
  const trigger = page.locator('[data-testid="dictation-trigger"]');
  await expect(trigger).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-testid="dictation-trigger"] svg')).toHaveCount(1);
  return trigger;
}

async function enableDictation(page: Page, trigger: Locator): Promise<void> {
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
  await trigger.click();
  await expect(page.locator('[data-testid="dictation-popover"]')).toBeVisible();
  await page.locator('[data-testid="dictation-enabled-toggle"]').click();
  await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText("已就绪");
  await expect
    .poll(async () => (await getCalls(page)).prepare.some((call) => call.requestAccess))
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-testid="dictation-popover"]')).toHaveCount(0);
}

async function startBodyHold(
  page: Page,
  position: number,
  options: { readonly expectedStartCount: number; readonly holdMs?: number },
): Promise<string> {
  await setSelection(page, position);
  const point = await caretPoint(page);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  if (options.holdMs !== undefined) await page.waitForTimeout(options.holdMs);
  await expect
    .poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 })
    .toBe(options.expectedStartCount);
  const sessionId = await page.evaluate(() =>
    window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
  );
  if (!sessionId) throw new Error("Session id was not created.");
  return sessionId;
}

async function emit(page: Page, session: string, payload: Record<string, unknown>): Promise<void> {
  const message = { session, payload };
  await page.evaluate(
    (value) =>
      window.__MD_EDITOR_E2E__!.dictation.emit(
        value.session,
        value.payload as Parameters<typeof window.__MD_EDITOR_E2E__.dictation.emit>[1],
      ),
    message,
  );
}

async function screenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await mkdir(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, `${testInfo.project.name}-${name}.png`) });
}

test.describe("macOS dictation entry and permission menu", () => {
  test("adds a matching mic left of metrics, opens a native-style popover and never auto-starts", async ({
    page,
  }) => {
    const trigger = await openDictation(page, {
      markdown: "# 标题\n\n正文段落。\n",
      filename: "entry.md",
    });
    const boxes = await page.evaluate(() => {
      const micButton = document.querySelector<HTMLElement>('[data-testid="dictation-trigger"]')!;
      const metric = [...document.querySelectorAll<HTMLElement>("button")].find((button) =>
        /词/.test(button.textContent ?? ""),
      )!;
      const svg = micButton.querySelector("svg")!;
      return {
        trigger: micButton.getBoundingClientRect().toJSON(),
        metric: metric.getBoundingClientRect().toJSON(),
        svg: svg.getBoundingClientRect().toJSON(),
      };
    });
    expect(boxes.trigger.width).toBe(28);
    expect(boxes.trigger.height).toBe(28);
    expect(boxes.svg.width).toBe(16);
    expect(boxes.svg.height).toBe(16);
    expect(boxes.trigger.right).toBeLessThanOrEqual(boxes.metric.left + 1);
    expect((await getCalls(page)).prepare).toHaveLength(0);

    await trigger.hover();
    const hint = page.locator('[data-testid="dictation-trigger-hint"]');
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText("语音输入 · 长按正文说话");
    await page.mouse.move(300, 300);
    await expect(hint).toHaveCount(0);
    await trigger.focus();
    await expect(hint).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(hint).toHaveCount(0);

    await trigger.click();
    const popover = page.locator('[data-testid="dictation-popover"]');
    await expect(popover).toBeVisible();
    await expect
      .poll(async () => (await getCalls(page)).prepare)
      .toEqual([{ locale: "zh-CN", requestAccess: false }]);
    await expect(popover).toContainText("仅在本机识别，不保存录音");
    await expect(popover).toContainText("按住触控板或鼠标左键约半秒，松开写入");
    await expect(page.locator('[data-testid="dictation-language"]')).toHaveValue("zh-CN");
    await expect(page.locator('[data-testid="dictation-enabled-toggle"]')).toHaveAttribute(
      "aria-checked",
      "false",
    );

    await page.locator('[data-testid="dictation-language"]').selectOption("en-US");
    await expect
      .poll(async () => (await getCalls(page)).prepare.at(-1))
      .toEqual({ locale: "en-US", requestAccess: false });
    expect(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem("inkpoint-dictation-preferences") ?? "{}"),
      ),
    ).toMatchObject({ locale: "en-US" });
    await page.locator('[data-testid="dictation-language"]').selectOption("zh-CN");
    await expect
      .poll(async () => (await getCalls(page)).prepare.at(-1))
      .toEqual({ locale: "zh-CN", requestAccess: false });

    await page.locator('[data-testid="dictation-enabled-toggle"]').click();
    await expect
      .poll(async () => (await getCalls(page)).prepare.at(-1))
      .toEqual({ locale: "zh-CN", requestAccess: true });
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "已就绪 · 长按麦克风听写，或聚焦按钮后按住空格",
    );
    expect((await getCalls(page)).start).toHaveLength(0);
    expect(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem("inkpoint-dictation-preferences") ?? "{}"),
      ),
    ).toMatchObject({ locale: "zh-CN", bodyLongPressEnabled: true, hintDismissed: false });
    await page.waitForTimeout(300);
    expect((await getCalls(page)).start).toHaveLength(0);

    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid")))
      .toBe("dictation-trigger");

    await trigger.click();
    await expect(popover).toBeVisible();
    await page.locator('[data-testid="dictation-enabled-toggle"]').click();
    expect(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem("inkpoint-dictation-preferences") ?? "{}"),
      ),
    ).toMatchObject({ bodyLongPressEnabled: false, hintDismissed: true });
    // Clicking into the document closes the popover without starting a hold.
    await page.mouse.click(300, 300);
    await expect(popover).toHaveCount(0);
    expect((await getCalls(page)).start).toHaveLength(0);
  });

  test("shows actionable denied copy and retries only on explicit click", async ({ page }) => {
    const trigger = await openDictation(page, {
      markdown: "正文\n",
      filename: "permission.md",
    });
    // Fresh page, no localStorage: the simulated native probe reports
    // `permissionRequired` before any explicit request.
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("permissionRequired"),
    );
    await trigger.click();
    const popover = page.locator('[data-testid="dictation-popover"]');
    await expect(popover).toBeVisible();
    // Before any request the popover explains what enabling will ask for and
    // offers no retry affordance.
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "开启时需允许使用麦克风和语音识别",
    );
    await expect(page.locator('[data-testid="dictation-permission-status"]')).not.toContainText(
      "重试",
    );
    await expect(page.locator('[data-testid="dictation-retry"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="dictation-allow"]')).toBeVisible();
    expect((await getCalls(page)).prepare.every((call) => !call.requestAccess)).toBe(true);
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("microphoneDenied"),
    );
    await page.locator('[data-testid="dictation-enabled-toggle"]').click();
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "麦克风权限已被拒绝",
    );
    // A denied first authorization leaves the switch off and does not persist.
    await expect(page.locator('[data-testid="dictation-enabled-toggle"]')).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem("inkpoint-dictation-preferences") ?? "{}"),
      ),
    ).toMatchObject({ bodyLongPressEnabled: false });
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "系统设置",
    );
    const retry = page.locator('[data-testid="dictation-retry"]');
    await expect(retry).toBeVisible();
    expect((await getCalls(page)).start).toHaveLength(0);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
    await retry.click();
    await expect
      .poll(async () => (await getCalls(page)).prepare.at(-1))
      .toEqual({ locale: "zh-CN", requestAccess: true });
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "已就绪 · 长按麦克风听写，或聚焦按钮后按住空格",
    );
    expect((await getCalls(page)).start).toHaveLength(0);
  });

  test("persists language and enabled state locally and rechecks without recording on reload", async ({
    page,
  }) => {
    const trigger = await openDictation(page, {
      markdown: "正文\n",
      filename: "persist.md",
    });
    await trigger.click();
    await page.locator('[data-testid="dictation-language"]').selectOption("en-US");
    await expect
      .poll(async () => (await getCalls(page)).prepare.at(-1))
      .toEqual({ locale: "en-US", requestAccess: false });
    await page.locator('[data-testid="dictation-enabled-toggle"]').click();
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "已就绪",
    );
    await page.keyboard.press("Escape");

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__))).toBe(true);
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.replaceDocument("正文\n", "/fixtures/persist.md"),
    );
    await expect(page.locator('[data-testid="dictation-trigger"]')).toBeVisible({
      timeout: 10_000,
    });
    await expect.poll(async () => (await getCalls(page)).prepare.length).toBeGreaterThan(0);
    const calls = await getCalls(page);
    expect(calls.prepare.every((call) => call.requestAccess === false)).toBe(true);
    expect(calls.prepare.every((call) => call.locale === "en-US")).toBe(true);
    expect(calls.start).toHaveLength(0);
    await page.locator('[data-testid="dictation-trigger"]').click();
    await expect(page.locator('[data-testid="dictation-language"]')).toHaveValue("en-US");
    await expect(page.locator('[data-testid="dictation-enabled-toggle"]')).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // Steady ready state needs no repeated copy once the transient notice fades.
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toHaveCount(0);
    await page.waitForTimeout(300);
    expect((await getCalls(page)).start).toHaveLength(0);
  });
});

test.describe("independent mic entry and permission flow", () => {
  test("Allow dictation enables mic/Space while the body switch stays off", async ({ page }) => {
    const initial = "南门在这里\n";
    const trigger = await openDictation(page, {
      markdown: initial,
      filename: "allow-entry.md",
    });
    await setSelection(page, 0, 2);
    const selectedPoint = await caretPoint(page);
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("permissionRequired"),
    );
    await trigger.click();
    const popover = page.locator('[data-testid="dictation-popover"]');
    await expect(popover).toBeVisible();
    await expect(popover).toContainText("仅在本机识别，不保存录音");
    await expect(popover).toContainText("按住触控板或鼠标左键约半秒，松开写入");
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "开启时需允许使用麦克风和语音识别",
    );
    await expect(page.locator('[data-testid="dictation-retry"]')).toHaveCount(0);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
    await page.locator('[data-testid="dictation-allow"]').click();
    await expect
      .poll(async () => (await getCalls(page)).prepare)
      .toEqual([
        { locale: "zh-CN", requestAccess: false },
        { locale: "zh-CN", requestAccess: true },
      ]);
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "已就绪 · 长按麦克风听写，或聚焦按钮后按住空格",
    );
    await expect(page.locator('[data-testid="dictation-enabled-toggle"]')).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("inkpoint-dictation-preferences") ?? "{}")
            .bodyLongPressEnabled ?? false,
      ),
    ).toBe(false);
    expect((await getCalls(page)).start).toHaveLength(0);
    // Transient ready notice disappears; steady ready shows no repeated copy.
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toHaveCount(0, {
      timeout: 4_000,
    });
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);

    // Mouse hold on the mic replaces the explicit selection with body switch off.
    await page.mouse.move(selectedPoint.x, selectedPoint.y);
    await setSelection(page, 0, 2);
    const box = (await trigger.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(1);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await expect(page.locator('[data-testid="dictation-preview"]')).toContainText("请开始说话");
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: "北门" });
    await expect.poll(() => readMarkdown(page)).toBe("北门在这里\n");
    await expect(page.locator('[data-testid="dictation-popover"]')).toHaveCount(0);
    const afterMic = await getRendererCounts(page);
    expect(afterMic.undoDepth).toBe(1);
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readMarkdown(page)).toBe(initial);

    // Space hold on the focused trigger works too, still with the body switch off.
    await setSelection(page, initial.length - 1);
    await trigger.focus();
    await page.keyboard.down("Space");
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(2);
    const spaceSession = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, spaceSession, { type: "listening" });
    await page.keyboard.up("Space");
    await emit(page, spaceSession, { type: "final", text: "end" });
    await expect.poll(() => readMarkdown(page)).toBe("南门在这里 end\n");
    await expect(page.locator('[data-testid="dictation-popover"]')).toHaveCount(0);
    expect(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("inkpoint-dictation-preferences") ?? "{}")
            .bodyLongPressEnabled ?? false,
      ),
    ).toBe(false);
    // With permission granted but the body switch off, the first body hint is
    // specifically about body hold-to-dictate.
    await setSelection(page, 2);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect
      .poll(() => page.locator('[data-testid="dictation-preview"]').getAttribute("data-phase"))
      .toBe("hint");
    await expect(page.locator('[data-testid="dictation-preview"]')).toContainText(
      "长按正文听写未开启 · 点击顶栏麦克风按钮开启",
    );
    await page.mouse.up();
    await page.keyboard.press("Escape");
  });

  test("denied permission and keyboard/mouse hold guide to the menu without recording", async ({
    page,
  }) => {
    const trigger = await openDictation(page, {
      markdown: "正文\n",
      filename: "denied-entry.md",
    });
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("microphoneDenied"),
    );
    await trigger.click();
    const popover = page.locator('[data-testid="dictation-popover"]');
    await expect(popover).toBeVisible();
    await page.locator('[data-testid="dictation-allow"]').click();
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "麦克风权限已被拒绝",
    );
    await expect(page.locator('[data-testid="dictation-retry"]')).toBeVisible();
    await expect(page.locator('[data-testid="dictation-enabled-toggle"]')).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("inkpoint-dictation-preferences") ?? "{}")
            .bodyLongPressEnabled ?? false,
      ),
    ).toBe(false);
    const afterDenied = await getCalls(page);
    expect(afterDenied.start).toHaveLength(0);
    await page.keyboard.press("Escape");

    // Space long hold with denied permission opens the menu instead of requesting.
    await trigger.focus();
    await page.keyboard.down("Space");
    await page.waitForTimeout(600);
    await page.keyboard.up("Space");
    await expect(popover).toBeVisible();
    expect((await getCalls(page)).start).toHaveLength(0);
    expect((await getCalls(page)).prepare.filter((call) => call.requestAccess)).toHaveLength(1);
    await page.keyboard.press("Escape");

    // Mouse long hold likewise guides to the menu with no extra permission ask.
    const box = (await trigger.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(600);
    await page.mouse.up();
    await expect(popover).toBeVisible();
    expect((await getCalls(page)).start).toHaveLength(0);
    expect((await getCalls(page)).prepare.filter((call) => call.requestAccess)).toHaveLength(1);
  });

  test("unknown permission on mic/Space probes passively and never auto-starts after release", async ({
    page,
  }) => {
    const initial = "南门在这里\n";
    const trigger = await openDictation(page, {
      markdown: initial,
      filename: "probe-entry.md",
    });
    // Fresh page: no popover ever opened, permission status still unknown.
    expect((await getCalls(page)).prepare).toHaveLength(0);
    await page.evaluate(() => {
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready");
      window.__MD_EDITOR_E2E__!.dictation.setPrepareDelay(500);
    });
    await setSelection(page, 2, 2);
    const box = (await trigger.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // Threshold (~450ms) probes with requestAccess:false only.
    await expect
      .poll(async () => (await getCalls(page)).prepare.length, { timeout: 3_000 })
      .toBe(1);
    expect((await getCalls(page)).prepare[0]).toEqual({
      locale: "zh-CN",
      requestAccess: false,
    });
    // Release well before the 500ms probe resolves.
    await page.mouse.up();
    await page.waitForTimeout(700);
    expect((await getCalls(page)).start).toHaveLength(0);
    await expect(page.locator('[data-testid="dictation-popover"]')).toBeVisible();
    await page.keyboard.press("Escape");

    // A second hold now sees ready permission and records normally.
    await setSelection(page, 0, 2);
    const box2 = (await trigger.boundingBox())!;
    await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(1);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: "北门" });
    await expect.poll(() => readMarkdown(page)).toBe("北门在这里\n");
  });

  test("separates body switch state from permission state after revocation", async ({ page }) => {
    const trigger = await openDictation(page, {
      markdown: "正文\n",
      filename: "revoke.md",
    });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("speechDenied"));
    await trigger.click();
    const popover = page.locator('[data-testid="dictation-popover"]');
    await expect(popover).toBeVisible();
    // Reopen performs a passive check and reports the revoked permission.
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "语音识别权限已被拒绝",
    );
    await expect(page.locator('[data-testid="dictation-enabled-toggle"]')).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem("inkpoint-dictation-preferences") ?? "{}"),
      ),
    ).toMatchObject({ bodyLongPressEnabled: true });
    await expect(page.locator('[data-testid="dictation-retry"]')).toBeVisible();
  });

  test("canceling a pending enable request restores the actionable Allow entry", async ({
    page,
  }) => {
    const trigger = await openDictation(page, {
      markdown: "正文\n",
      filename: "cancel-enable.md",
    });
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("permissionRequired"),
    );
    await trigger.click();
    const popover = page.locator('[data-testid="dictation-popover"]');
    await expect(popover).toBeVisible();
    await expect(page.locator('[data-testid="dictation-allow"]')).toBeVisible();
    await installPausedTestClock(page);
    await page.evaluate(() => {
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready");
      window.__MD_EDITOR_E2E__!.dictation.setPrepareDelay(500);
    });
    const toggle = page.locator('[data-testid="dictation-enabled-toggle"]');
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    // Clicking the pending switch cancels the in-flight enable request while
    // the delayed fake preparation is still frozen on the test clock.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(page.locator('[data-testid="dictation-allow"]')).toBeVisible();
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "开启时需允许使用麦克风和语音识别",
    );
    const requestAccessCalls = (await getCalls(page)).prepare.filter((call) => call.requestAccess);
    expect(requestAccessCalls).toHaveLength(1);
    await page.clock.runFor(499);
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await page.clock.runFor(1);
    await page.evaluate(() => Promise.resolve());
    // The late grant must not enable the switch, start recording or drop Allow.
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(page.locator('[data-testid="dictation-allow"]')).toBeVisible();
    expect((await getCalls(page)).start).toHaveLength(0);
    expect(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("inkpoint-dictation-preferences") ?? "{}")
            .bodyLongPressEnabled ?? false,
      ),
    ).toBe(false);
    await expect(page.locator('[data-testid="dictation-allow"]')).toBeVisible();
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareDelay(0));
    await page.clock.resume();
  });
});

test.describe("body hold-to-talk editor integration", () => {
  test("waits 450ms silently, previews partials without writing, commits once and supports undo/redo", async ({
    page,
  }) => {
    const initial = "# 标题\n\n今天天气很好\n\nSecond paragraph.\n";
    const trigger = await openDictation(page, { markdown: initial, filename: "wysiwyg.md" });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    const before = await getRendererCounts(page);
    const insertion = initial.indexOf("今天天气很好") + "今天天气很好".length;
    await setSelection(page, insertion);
    const point = await caretPoint(page);
    await installPausedTestClock(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    expect((await getCalls(page)).start).toHaveLength(0);
    await expect(page.locator('[data-testid="dictation-preview"]')).toHaveCount(0);
    // The press timer is driven only by the controlled test clock, so slow
    // host scheduling cannot turn the 450ms hold threshold into an early start.
    await page.clock.runFor(449);
    expect((await getCalls(page)).start).toHaveLength(0);
    await expect(page.locator('[data-testid="dictation-preview"]')).toHaveCount(0);
    await page.clock.runFor(1);
    await expect.poll(async () => (await getCalls(page)).start.length).toBe(1);
    await page.clock.resume();
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    const preview = page.locator('[data-testid="dictation-preview"]');
    await expect(preview).toHaveAttribute("data-phase", "preparing");
    await expect(preview).toContainText("正在准备…");
    await emit(page, sessionId, { type: "listening" });
    await expect(preview).toContainText("请开始说话");
    await emit(page, sessionId, { type: "level", level: 0.32 });
    await expect(page.locator('[data-testid="dictation-meter"]')).toBeVisible();
    const meterTransform = await page
      .locator('[data-testid="dictation-meter"] span')
      .last()
      .evaluate((element) => (element as HTMLElement).style.transform);
    expect(meterTransform).toContain("scaleY");
    await emit(page, sessionId, { type: "partial", text: "第一行\n第二行\n第三行" });
    await expect(preview).toContainText("正在听写…");
    await expect(preview).toContainText("松开写入 · Esc 取消");
    await expect(page.locator('[data-testid="dictation-partial"]')).toHaveText("第二行\n第三行");
    const liveTextDuringPartial = await page.locator('[data-testid="dictation-live"]').innerText();
    expect(liveTextDuringPartial).not.toContain("第三行");
    expect(await readMarkdown(page)).toBe(initial);
    expect(
      await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.getCalls().stop),
    ).toHaveLength(0);

    await page.mouse.up();
    await expect
      .poll(async () => (await getCalls(page)).stop)
      .toEqual([{ sessionId, cancel: false }]);
    await expect(preview).toHaveAttribute("data-phase", "finalizing");
    await expect(preview).toContainText("正在整理…");
    await emit(page, sessionId, { type: "final", text: "你好世界" });
    const formatted = "你好世界";
    const expected = initial.slice(0, insertion) + formatted + initial.slice(insertion);
    await expect.poll(() => readMarkdown(page)).toBe(expected);
    await expect
      .poll(() => page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.getCalls().stop.length))
      .toBe(1);
    const after = await getRendererCounts(page);
    expect(after.selectionHead).toBe(insertion + formatted.length);
    expect(after.focused).toBe(true);
    expect(after.undoDepth).toBe(before.undoDepth + 1);
    await expect(preview).toHaveCount(0, { timeout: 2_000 });
    expect(await page.locator("[data-toast]").count()).toBe(0);

    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readMarkdown(page)).toBe(initial);
    await page.keyboard.press(REDO_KEY);
    await expect.poll(() => readMarkdown(page)).toBe(expected);
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readMarkdown(page)).toBe(initial);
  });

  test("first normal body hold after closing the popover works without an extra click", async ({
    page,
  }) => {
    const initial = "南门在这里\n";
    const trigger = await openDictation(page, { markdown: initial, filename: "first-press.md" });
    await setSelection(page, 2, 2);
    const selectedPoint = await caretPoint(page);
    await trigger.click();
    await expect(page.locator('[data-testid="dictation-popover"]')).toBeVisible();
    await page.locator('[data-testid="dictation-enabled-toggle"]').click();
    await expect
      .poll(async () => (await getCalls(page)).prepare.some((call) => call.requestAccess))
      .toBe(true);
    // Escape closes the menu and returns focus to the mic button (not the editor).
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid="dictation-popover"]')).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid")))
      .toBe("dictation-trigger");
    await page.waitForTimeout(760);
    // No second click: the first body press must land the caret and start.
    await page.mouse.move(selectedPoint.x, selectedPoint.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 }).toBe(1);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    const placed = await getRendererCounts(page);
    expect(placed.selectionAnchor).toBe(placed.selectionHead);
    const expected =
      initial.slice(0, placed.selectionHead) + "北门" + initial.slice(placed.selectionHead);
    await emit(page, sessionId, { type: "listening" });
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: "北门" });
    await expect.poll(() => readMarkdown(page)).toBe(expected);
    const after = await getRendererCounts(page);
    expect(after.focused).toBe(true);
    expect(after.undoDepth).toBe(1);
  });

  test("works in source mode for heading, code and inline list contexts", async ({ page }) => {
    const initial = "# 标题\n\n- 项目一\n\n```js\nconst x = 1;\n\n```\n";
    const trigger = await openDictation(page, {
      markdown: initial,
      filename: "source.md",
      mode: "source",
    });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    expect((await readRenderer(page)).mode).toBe("source");

    // Heading context: no trailing punctuation added.
    const headingEnd = initial.indexOf("标题") + "标题".length;
    let sessionId = await startBodyHold(page, headingEnd, { expectedStartCount: 1 });
    await emit(page, sessionId, { type: "listening" });
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: "补充" });
    const afterHeading = "# 标题补充\n\n- 项目一\n\n```js\nconst x = 1;\n\n```\n";
    await expect.poll(() => readMarkdown(page)).toBe(afterHeading);
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readMarkdown(page)).toBe(initial);

    // Code block context: trims surrounding whitespace and adds no punctuation.
    const codeBlankLine = initial.indexOf("const x = 1;\n") + "const x = 1;\n".length;
    await setSelection(page, codeBlankLine);
    // WebKit reports a zero rect for a DOM selection on an empty source line;
    // click the actual blank `.cm-line` row instead of relying on that rect.
    const blankLinePoint = await page.evaluate(() => {
      const lines = [...document.querySelectorAll<HTMLElement>(".cm-line")];
      const index = lines.findIndex((line) => line.textContent === "const x = 1;");
      const blank = lines[index + 1];
      const rect = blank.getBoundingClientRect();
      return { x: rect.left + 12, y: rect.top + rect.height / 2 };
    });
    await page.mouse.move(blankLinePoint.x, blankLinePoint.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 }).toBe(2);
    sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: "  const y = 2;  " });
    const afterCode = initial.replace("const x = 1;\n\n", "const x = 1;\nconst y = 2;\n");
    await expect.poll(() => readMarkdown(page)).toBe(afterCode);
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readMarkdown(page)).toBe(initial);

    // Inline list item context: no sentence punctuation appended.
    const listEnd = initial.indexOf("项目一") + "项目一".length;
    sessionId = await startBodyHold(page, listEnd, { expectedStartCount: 3 });
    await emit(page, sessionId, { type: "listening" });
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: "补充" });
    const afterList = initial.replace("- 项目一\n", "- 项目一补充\n");
    await expect.poll(() => readMarkdown(page)).toBe(afterList);
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readMarkdown(page)).toBe(initial);
  });

  test("button mouse hold replaces explicit selection, keeps cursor and suppresses click", async ({
    page,
  }) => {
    const initial = "alpha beta gamma\n";
    const trigger = await openDictation(page, { markdown: initial, filename: "button.md" });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    await setSelection(page, 6, 10);
    const triggerBox = (await trigger.boundingBox())!;
    await page.mouse.move(
      triggerBox.x + triggerBox.width / 2,
      triggerBox.y + triggerBox.height / 2,
    );
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 }).toBe(1);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await emit(page, sessionId, { type: "level", level: 0.4 });
    await emit(page, sessionId, { type: "partial", text: "delta" });
    await expect(page.locator('[data-testid="dictation-preview"]')).toContainText("delta");
    // Recording state is visible on the mic button and suppresses the tooltip.
    await expect(trigger).toHaveAttribute("data-recording", "true");
    const recordingStyle = await trigger.evaluate((element) => {
      const style = getComputedStyle(element);
      return { color: style.color, background: style.backgroundColor };
    });
    const themePrimary = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--theme-primary").trim(),
    );
    expect(recordingStyle.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(themePrimary.length).toBeGreaterThan(0);
    await expect(page.locator('[data-testid="dictation-trigger-hint"]')).toHaveCount(0);
    await page.mouse.up();
    await expect
      .poll(async () => (await getCalls(page)).stop)
      .toEqual([{ sessionId, cancel: false }]);
    await emit(page, sessionId, { type: "final", text: "delta" });
    await expect.poll(() => readMarkdown(page)).toBe("alpha delta gamma\n");
    await expect(page.locator('[data-testid="dictation-popover"]')).toHaveCount(0);
    await expect(trigger).not.toHaveAttribute("data-recording", "true");
    const afterHold = await getRendererCounts(page);
    expect(afterHold.selectionHead).toBe(11);
    expect(afterHold.focused).toBe(true);
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readMarkdown(page)).toBe(initial);

    // A click after the hold is no longer swallowed and opens the popover.
    await trigger.click();
    await expect(page.locator('[data-testid="dictation-popover"]')).toBeVisible();
    await page.keyboard.press("Escape");

    // Space long-press uses the original caret and does not open the popover.
    await setSelection(page, initial.length - 1);
    await trigger.focus();
    await page.keyboard.down("Space");
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 }).toBe(2);
    const spaceSession = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, spaceSession, { type: "listening" });
    await page.keyboard.up("Space");
    await emit(page, spaceSession, { type: "final", text: "end" });
    await expect.poll(() => readMarkdown(page)).toBe("alpha beta gamma end\n");
    await expect(page.locator('[data-testid="dictation-popover"]')).toHaveCount(0);

    // Short Space opens the menu through the same accessible button path.
    await trigger.focus();
    await page.keyboard.press("Space");
    await expect(page.locator('[data-testid="dictation-popover"]')).toBeVisible();
  });

  test("shows the one-time body hint when long-press is disabled, then stays quiet", async ({
    page,
  }) => {
    const trigger = await openDictation(page, { markdown: "正文\n", filename: "hint.md" });
    await setSelection(page, 1);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect
      .poll(() => page.locator('[data-testid="dictation-preview"]').getAttribute("data-phase"))
      .toBe("hint");
    await expect(page.locator('[data-testid="dictation-preview"]')).toContainText(
      "长按正文听写未开启 · 点击顶栏麦克风按钮开启",
    );
    expect((await getCalls(page)).start).toHaveLength(0);
    await page.mouse.up();
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid="dictation-preview"]')).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem("inkpoint-dictation-preferences") ?? "{}"),
      ),
    ).toMatchObject({ hintDismissed: true });

    await setSelection(page, 1);
    const point2 = await caretPoint(page);
    await page.mouse.move(point2.x, point2.y);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await expect(page.locator('[data-testid="dictation-preview"]')).toHaveCount(0);
    expect((await getCalls(page)).start).toHaveLength(0);
    await page.mouse.up();
    expect(trigger).toBeTruthy();
  });

  test("converts punctuation inside list items but leaves real code raw", async ({ page }) => {
    const initial = "- \n\n```text\n\n```\n";
    const phrase = "说好了,明天一起出发?";
    const trigger = await openDictation(page, {
      markdown: initial,
      filename: "punctuation-context.md",
      mode: "source",
    });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());

    const listPosition = 2;
    await setSelection(page, listPosition);
    let point = await sourceLinePoint(page, initial, listPosition);
    await expectRendererSelectionAt(page, listPosition);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expectRendererSelectionAt(page, listPosition);
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(1);
    await expectRendererSelectionAt(page, listPosition);
    let sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await expectRendererSelectionAt(page, listPosition);
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: phrase });
    const afterList = "- 说好了，明天一起出发？\n\n```text\n\n```\n";
    await expect.poll(() => readMarkdown(page)).toBe(afterList);
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readMarkdown(page)).toBe(initial);

    const codePosition = initial.indexOf("```text\n") + "```text\n".length;
    await setSelection(page, codePosition);
    point = await sourceLinePoint(page, initial, codePosition);
    await expectRendererSelectionAt(page, codePosition);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expectRendererSelectionAt(page, codePosition);
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(2);
    await expectRendererSelectionAt(page, codePosition);
    sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await expectRendererSelectionAt(page, codePosition);
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: phrase });
    const afterCode = initial.replace("```text\n\n", `\`\`\`text\n${phrase}\n`);
    await expect.poll(() => readMarkdown(page)).toBe(afterCode);
  });
});

test.describe("dictation interruption and race safety", () => {
  test("Esc cancels preparing and finalizing states and discards late finals", async ({ page }) => {
    const initial = "hello world\n";
    const trigger = await openDictation(page, { markdown: initial, filename: "esc.md" });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());

    await setSelection(page, 5);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 }).toBe(1);
    const firstSession = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await page.waitForTimeout(320);
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid="dictation-preview"]')).toHaveAttribute(
      "data-phase",
      "canceled",
    );
    expect((await getCalls(page)).stop.at(-1)).toEqual({ sessionId: firstSession, cancel: true });
    await emit(page, firstSession, { type: "final", text: "不应写入" });
    expect(await readMarkdown(page)).toBe(initial);
    await page.mouse.up();
    await page.waitForTimeout(50);

    // Release, then Esc while finalizing.
    await setSelection(page, 5);
    const point2 = await caretPoint(page);
    await page.mouse.move(point2.x, point2.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 }).toBe(2);
    const secondSession = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, secondSession, { type: "listening" });
    // Hold past 300ms so the explicit cancel feedback is observable.
    await page.waitForTimeout(350);
    await page.mouse.up();
    await expect(page.locator('[data-testid="dictation-preview"]')).toHaveAttribute(
      "data-phase",
      "finalizing",
    );
    await page.keyboard.press("Escape");
    await expect
      .poll(async () => (await getCalls(page)).stop.at(-1))
      .toEqual({ sessionId: secondSession, cancel: true });
    await expect(page.locator('[data-testid="dictation-preview"]')).toHaveAttribute(
      "data-phase",
      "canceled",
    );
    await emit(page, secondSession, { type: "final", text: "迟到结果" });
    expect(await readMarkdown(page)).toBe(initial);
  });

  test("blur, document edit/undo, mode switch and asset preview cancel active sessions", async ({
    page,
  }) => {
    const initial = "hello world\n";
    const trigger = await openDictation(page, { markdown: initial, filename: "interrupt.md" });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    let startCount = 0;

    // Window blur.
    await setSelection(page, 5);
    let point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    startCount += 1;
    await expect
      .poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 })
      .toBe(startCount);
    let sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    expect((await getCalls(page)).stop.at(-1)).toEqual({ sessionId, cancel: true });
    await emit(page, sessionId, { type: "final", text: "blur late" });
    expect(await readMarkdown(page)).toBe(initial);
    await page.mouse.up();

    // Same-document edit then undo restores identical text but bumps revision.
    await setSelection(page, 5);
    point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    startCount += 1;
    await expect
      .poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 })
      .toBe(startCount);
    sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await page.evaluate(
      (edited) => window.__MD_EDITOR_E2E__!.applyExternalEdit(edited),
      `${initial}X`,
    );
    await expect
      .poll(async () => (await getCalls(page)).stop.at(-1))
      .toEqual({ sessionId, cancel: true });
    await page.evaluate(
      (original) => window.__MD_EDITOR_E2E__!.applyExternalEdit(original),
      initial,
    );
    expect(await readMarkdown(page)).toBe(initial);
    await emit(page, sessionId, { type: "final", text: "stale late" });
    expect(await readMarkdown(page)).toBe(initial);
    await page.mouse.up();

    // Mode switch cancels.
    await setSelection(page, 5);
    point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    startCount += 1;
    await expect
      .poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 })
      .toBe(startCount);
    sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
    expect((await getCalls(page)).stop.at(-1)).toEqual({ sessionId, cancel: true });
    await emit(page, sessionId, { type: "final", text: "mode late" });
    expect(await readMarkdown(page)).toBe(initial);
    await page.mouse.up();
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
    await expect.poll(() => readRenderer(page)).toMatchObject({ mode: "wysiwyg" });

    // Asset preview overlays the editor and cancels.
    await setSelection(page, 5);
    point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    startCount += 1;
    await expect
      .poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 })
      .toBe(startCount);
    sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setAssetPreviewVisible(true));
    await expect
      .poll(async () => (await getCalls(page)).stop.at(-1))
      .toEqual({ sessionId, cancel: true });
    await emit(page, sessionId, { type: "final", text: "preview late" });
    expect(await readMarkdown(page)).toBe(initial);
    await page.mouse.up();
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setAssetPreviewVisible(false));
  });

  test("bypasses short clicks, drag selection, existing selections, double-click holds, links, table controls and IME composition", async ({
    page,
  }) => {
    const initial =
      "Selectable text here.\n\n[link label](https://example.com)\n\n| col | note |\n| --- | --- |\n| cell | value |\n";
    const trigger = await openDictation(page, { markdown: initial, filename: "bypass.md" });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());

    // Short body click.
    await setSelection(page, 5);
    let point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.waitForTimeout(120);
    await page.mouse.up();
    await expect.poll(async () => (await getCalls(page)).start.length).toBe(0);

    // Drag selection (movement beyond 6px cancels candidate even while held).
    const lineBox = (await page.locator(".cm-line").first().boundingBox())!;
    await page.mouse.move(lineBox.x + 4, lineBox.y + lineBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(lineBox.x + 120, lineBox.y + lineBox.height / 2, { steps: 5 });
    await page.waitForTimeout(520);
    await page.mouse.up();
    expect((await getCalls(page)).start).toHaveLength(0);
    const dragged = await getRendererCounts(page);
    expect(dragged.selectionAnchor).not.toBe(dragged.selectionHead);

    // Existing non-empty selection before body press never triggers.
    await setSelection(page, 0, 8);
    point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.waitForTimeout(520);
    await page.mouse.up();
    expect((await getCalls(page)).start).toHaveLength(0);

    // Double-click: second press held past 450ms is still bypassed.
    await setSelection(page, 5);
    point = await caretPoint(page);
    await page.mouse.click(point.x, point.y);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.waitForTimeout(520);
    await page.mouse.up();
    expect((await getCalls(page)).start).toHaveLength(0);

    // Link target.
    const link = page.locator(".cm-md-link").first();
    await link.hover();
    const linkBox = (await link.boundingBox())!;
    await page.mouse.move(linkBox.x + linkBox.width / 2, linkBox.y + linkBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(520);
    await page.mouse.up();
    expect((await getCalls(page)).start).toHaveLength(0);

    // Table controls and cells.
    const table = page.locator(".cm-md-table-widget").first();
    await expect(table).toBeVisible();
    const handle = table.locator(".cm-md-table-widget__btn").first();
    const tableBox = (await table.boundingBox())!;
    await page.mouse.move(tableBox.x + tableBox.width / 2, tableBox.y + 8);
    await handle.hover();
    const handleBox = await handle.boundingBox();
    if (handleBox) {
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(520);
      await page.mouse.up();
    }
    const cell = table.locator(".cm-md-table-widget__cell-editor").first();
    const cellBox = (await cell.boundingBox())!;
    await page.mouse.move(cellBox.x + cellBox.width / 2, cellBox.y + cellBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(520);
    await page.mouse.up();
    expect((await getCalls(page)).start).toHaveLength(0);

    // IME composition active.
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setCompositionActive(true));
    await setSelection(page, 5);
    point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.waitForTimeout(520);
    await page.mouse.up();
    expect((await getCalls(page)).start).toHaveLength(0);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setCompositionActive(false));
  });

  test("preview avoids the caret when the caret sits in the bottom overlay zone", async ({
    page,
  }) => {
    const initial =
      Array.from({ length: 60 }, (_, index) => `Line ${index + 1} content`).join("\n") + "\n";
    const trigger = await openDictation(page, {
      markdown: initial,
      filename: "avoid.md",
      viewport: { width: 1100, height: 640 },
    });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    const lastLineStart = initial.lastIndexOf("Line 60");
    const position = lastLineStart + "Line 60 content".length;
    await setSelection(page, position);
    await page.evaluate(() => {
      // Stop ~180px above max scroll so the last line sits inside the bottom
      // 20px preview band (the content also has a 24vh bottom padding).
      const scroller = document.querySelector<HTMLElement>(".cm-scroller");
      if (scroller) {
        scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight - 180);
      }
    });
    await page.waitForTimeout(120);
    const caretBefore = await page.evaluate(() => {
      const selection = window.getSelection();
      const rect = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
      const host = document.querySelector<HTMLElement>("[data-dictation-overlay-root]")!;
      return {
        caret: rect?.toJSON() ?? null,
        host: host.getBoundingClientRect().toJSON(),
      };
    });
    if (!caretBefore.caret) throw new Error("Caret is not measurable near the bottom.");
    expect(caretBefore.caret.bottom).toBeGreaterThan(caretBefore.host.bottom - 120);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 }).toBe(1);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await emit(page, sessionId, { type: "partial", text: "贴近底部时应当避让" });
    const preview = page.locator('[data-testid="dictation-preview"]');
    await expect(preview).toHaveAttribute("data-placement", "above");
    const rects = await page.evaluate(() => {
      const previewElement = document.querySelector<HTMLElement>(
        '[data-testid="dictation-preview"]',
      )!;
      const selection = window.getSelection();
      const caret = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
      return {
        preview: previewElement.getBoundingClientRect().toJSON(),
        caret: caret?.toJSON() ?? null,
      };
    });
    expect(rects.caret).not.toBeNull();
    expect(rects.preview.bottom).toBeLessThanOrEqual(rects.caret!.top + 1);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await readMarkdown(page)).toBe(initial);
  });

  test("keeps the newest two lines of a long partial visible with primary text styling", async ({
    page,
  }, testInfo) => {
    const initial =
      Array.from({ length: 40 }, (_, index) => `第 ${index + 1} 行正文`).join("\n") + "\n";
    const trigger = await openDictation(page, {
      markdown: initial,
      filename: "long-preview.md",
      viewport: { width: 760, height: 520 },
      theme: "dark",
    });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    const lastLine = "第 40 行正文";
    const position = initial.lastIndexOf(lastLine) + lastLine.length;
    await setSelection(page, position);
    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".cm-scroller");
      if (scroller) {
        scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight - 150);
      }
    });
    await page.waitForTimeout(100);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 }).toBe(1);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await emit(page, sessionId, { type: "level", level: 0.5 });
    const longPartial =
      "这是一段很长的听写预览文本，用来确认浮条在窄窗口下始终展示最新内容并且不会截断开头的文字。".repeat(
        2,
      ) + "最后一定要记得拍合照。";
    await emit(page, sessionId, { type: "partial", text: longPartial });
    const preview = page.locator('[data-testid="dictation-preview"]');
    await expect(preview).toBeVisible();
    const metrics = await page.evaluate(() => {
      const container = document.querySelector<HTMLElement>('[data-testid="dictation-partial"]')!;
      const previewElement = document.querySelector<HTMLElement>(
        '[data-testid="dictation-preview"]',
      )!;
      const textNode = container.firstChild;
      if (!textNode || textNode.nodeType !== Node.TEXT_NODE)
        throw new Error("Missing partial text node");
      const text = textNode.textContent ?? "";
      const range = document.createRange();
      range.setStart(textNode, text.length - 6);
      range.setEnd(textNode, text.length);
      const lastRect = range.getBoundingClientRect();
      const style = getComputedStyle(container);
      return {
        scrollTop: container.scrollTop,
        maxScroll: container.scrollHeight - container.clientHeight,
        container: container.getBoundingClientRect().toJSON(),
        lastRect: lastRect.toJSON(),
        fontSize: parseFloat(style.fontSize),
        color: style.color,
        previewBackground: getComputedStyle(previewElement).backgroundColor,
        bodyColor: getComputedStyle(document.body).color,
      };
    });
    expect(metrics.maxScroll).toBeGreaterThan(0);
    expect(metrics.scrollTop).toBeGreaterThanOrEqual(metrics.maxScroll - 1);
    expect(metrics.lastRect.top).toBeGreaterThanOrEqual(metrics.container.top - 1);
    expect(metrics.lastRect.bottom).toBeLessThanOrEqual(metrics.container.bottom + 1);
    expect(metrics.lastRect.left).toBeGreaterThanOrEqual(metrics.container.left - 1);
    expect(metrics.lastRect.right).toBeLessThanOrEqual(metrics.container.right + 1);
    expect(metrics.fontSize).toBeGreaterThanOrEqual(13);
    expect(metrics.fontSize).toBeLessThanOrEqual(14.5);
    expect(metrics.previewBackground).not.toContain("rgba(0, 0, 0, 0)");
    await expect(preview).toContainText("正在听写…");
    await screenshot(page, testInfo, "dark-760x520-long-partial");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await readMarkdown(page)).toBe(initial);
  });

  test("hidden dialogs do not block editing, while becoming visible cancels immediately", async ({
    page,
  }) => {
    const initial = "hello world\n";
    const trigger = await openDictation(page, { markdown: initial, filename: "dialog.md" });
    await enableDictation(page, trigger);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    await page.evaluate(() => {
      const hidden = document.createElement("div");
      hidden.id = "hidden-session-dialog";
      hidden.setAttribute("role", "dialog");
      hidden.textContent = "Hidden dialog";
      hidden.style.display = "none";
      document.body.append(hidden);
    });

    await setSelection(page, 5);
    let point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(1);
    let sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    // Preview/partial/level churn must not be mistaken for a blocking dialog.
    await emit(page, sessionId, { type: "level", level: 0.4 });
    await emit(page, sessionId, { type: "partial", text: "预览" });
    await expect(page.locator('[data-testid="dictation-preview"]')).toBeVisible();
    expect((await getCalls(page)).stop).toHaveLength(0);
    // Making the existing hidden dialog visible cancels the active session.
    await page.evaluate(() => {
      const dialog = document.getElementById("hidden-session-dialog")!;
      dialog.style.display = "block";
    });
    await expect
      .poll(async () => (await getCalls(page)).stop.at(-1), { timeout: 3_000 })
      .toEqual({ sessionId, cancel: true });
    await emit(page, sessionId, { type: "final", text: "不应写入" });
    expect(await readMarkdown(page)).toBe(initial);
    await page.mouse.up();
    await page.evaluate(() => document.getElementById("hidden-session-dialog")?.remove());

    // Existing [hidden] dialog becoming visible also cancels.
    await page.evaluate(() => {
      const dialog = document.createElement("div");
      dialog.id = "attr-hidden-dialog";
      dialog.setAttribute("role", "dialog");
      dialog.hidden = true;
      dialog.textContent = "Hidden attribute";
      document.body.append(dialog);
    });
    await setSelection(page, 5);
    point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(2);
    sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await page.evaluate(() => {
      document.getElementById("attr-hidden-dialog")?.removeAttribute("hidden");
    });
    await expect
      .poll(async () => (await getCalls(page)).stop.at(-1), { timeout: 3_000 })
      .toEqual({ sessionId, cancel: true });
    await emit(page, sessionId, { type: "final", text: "不应写入" });
    expect(await readMarkdown(page)).toBe(initial);
    await page.mouse.up();
    await page.evaluate(() => document.getElementById("attr-hidden-dialog")?.remove());

    // A visible dialog already present blocks the next body press entirely.
    await page.evaluate(() => {
      const dialog = document.createElement("div");
      dialog.id = "visible-dialog";
      dialog.setAttribute("role", "dialog");
      dialog.style.cssText = "position:fixed;inset:20% auto auto 20%;width:200px;height:120px;";
      dialog.textContent = "Visible dialog";
      document.body.append(dialog);
    });
    await setSelection(page, 5);
    point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    expect((await getCalls(page)).start).toHaveLength(2);
    await page.evaluate(() => document.getElementById("visible-dialog")?.remove());
  });
});

test.describe("dictation layout and visual verification", () => {
  const combinations = [
    { theme: "light" as const, width: 1280, height: 720 },
    { theme: "dark" as const, width: 1280, height: 720 },
    { theme: "light" as const, width: 760, height: 520 },
    { theme: "dark" as const, width: 760, height: 520 },
  ];

  for (const combo of combinations) {
    test(`renders popover and preview in ${combo.theme} at ${combo.width}x${combo.height}`, async ({
      page,
    }, testInfo) => {
      const initial =
        "Long enough paragraph for dictation preview layout checks.\n\nSecond line here.\n";
      const trigger = await openDictation(page, {
        markdown: initial,
        filename: "macos_trackpad_dictation_long_filename.md",
        theme: combo.theme,
        viewport: { width: combo.width, height: combo.height },
      });
      await page.evaluate(() =>
        window.__MD_EDITOR_E2E__!.setUpdateStatusOverride({
          currentVersion: "0.30.0",
          latestVersion: "0.31.0",
          state: "available",
        }),
      );
      const themeBg = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--theme-bg").trim(),
      );
      expect(themeBg).toBe(combo.theme === "light" ? "#faf8f4" : "#191715");

      const layout = await page.evaluate(() => {
        const micButton = document.querySelector<HTMLElement>('[data-testid="dictation-trigger"]')!;
        const actions = document.querySelector<HTMLElement>('[data-testid="title-bar-actions"]')!;
        const fileName = document.querySelector<HTMLElement>(
          '[data-testid="title-bar-file-name"]',
        )!;
        const update = document.querySelector<HTMLElement>(
          '[data-testid="title-bar-update-action"]',
        );
        return {
          trigger: micButton.getBoundingClientRect().toJSON(),
          actions: actions.getBoundingClientRect().toJSON(),
          fileName: fileName.getBoundingClientRect().toJSON(),
          update: update ? update.getBoundingClientRect().toJSON() : null,
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          innerWidth: window.innerWidth,
        };
      });
      expect(layout.trigger.width).toBe(28);
      expect(layout.actions.right).toBeLessThanOrEqual(combo.width);
      expect(layout.fileName.right).toBeLessThanOrEqual(layout.actions.left + 1);
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
      expect(layout.innerWidth).toBe(combo.width);

      await trigger.click();
      const popover = page.locator('[data-testid="dictation-popover"]');
      await expect(popover).toBeVisible();
      const popoverBox = (await popover.boundingBox())!;
      expect(popoverBox.x).toBeGreaterThanOrEqual(0);
      expect(popoverBox.x + popoverBox.width).toBeLessThanOrEqual(combo.width + 1);
      expect(popoverBox.y + popoverBox.height).toBeLessThanOrEqual(combo.height + 1);
      await screenshot(page, testInfo, `${combo.theme}-${combo.width}x${combo.height}-popover`);

      await page.keyboard.press("Escape");
      await enableDictation(page, trigger);
      await setSelection(page, 10);
      const point = await caretPoint(page);
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await expect
        .poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 })
        .toBe(1);
      const sessionId = (await page.evaluate(() =>
        window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
      ))!;
      await emit(page, sessionId, { type: "listening" });
      await emit(page, sessionId, { type: "level", level: 0.45 });
      await emit(page, sessionId, { type: "partial", text: "第一行预览文字\n第二行预览文字" });
      const preview = page.locator('[data-testid="dictation-preview"]');
      await expect(preview).toContainText("正在听写…");
      const previewBox = (await preview.boundingBox())!;
      const hostBox = (await page.locator("[data-dictation-overlay-root]").boundingBox())!;
      expect(previewBox.x).toBeGreaterThanOrEqual(hostBox.x);
      expect(previewBox.x + previewBox.width).toBeLessThanOrEqual(hostBox.x + hostBox.width + 1);
      expect(previewBox.y + previewBox.height).toBeLessThanOrEqual(hostBox.y + hostBox.height + 1);
      expect(previewBox.width).toBeLessThanOrEqual(520 + 1);
      await screenshot(page, testInfo, `${combo.theme}-${combo.width}x${combo.height}-listening`);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      expect(await readMarkdown(page)).toBe(initial);
    });
  }
});
