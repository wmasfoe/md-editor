import { expect, test, type Page, type TestInfo } from "@playwright/test";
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

/** 顶栏的语音输入动态状态图标（只在真的用麦克风时存在）。 */
const activityIndicator = (page: Page) =>
  page.locator('[data-testid="title-bar-dictation-activity"]');

/** 听写配置写在应用设置里（`md-editor-settings`），不是听写私有偏好。 */
async function readDictationSettings(page: Page) {
  return page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem("md-editor-settings") ?? "{}");
    return raw.dictation ?? null;
  });
}

/**
 * 通过「设置 → 编辑器」开启听写，走完整的用户路径：
 * 打开设置 → 选编辑器标签 → 点开关 → 授权成功 → 保存。
 *
 * 前置条件：`prepare` 的模拟状态必须是 `ready`。
 */
async function enableDictationViaSettings(page: Page): Promise<void> {
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
  const section = page.locator('[data-testid="dictation-settings-section"]');
  await expect(section).toBeVisible({ timeout: 10_000 });
  const toggle = page.locator('[data-testid="dictation-enabled-toggle"]');
  await expect(toggle).not.toBeChecked();
  // 受控开关：授权成功才会翻成勾选，因此用 click + 显式断言而不是 check()。
  await toggle.click();
  await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText("已就绪");
  await expect(toggle).toBeChecked();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  // 保存后内嵌设置页关闭，回到编辑器。
  await expect(page.locator('[data-testid="dictation-settings-section"]')).toHaveCount(0, {
    timeout: 10_000,
  });
  await expect.poll(async () => (await readDictationSettings(page))?.enabled).toBe(true);
  // 清掉设置页那几次探测，只看运行宿主挂载后的行为：它必须只做被动检查、绝不录音。
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
  await expect
    .poll(async () => (await getCalls(page)).prepare.length, { timeout: 10_000 })
    .toBeGreaterThan(0);
  expect((await getCalls(page)).prepare.every((call) => call.requestAccess === false)).toBe(true);
  expect((await getCalls(page)).start).toHaveLength(0);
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
): Promise<void> {
  if (options.viewport) await page.setViewportSize(options.viewport);
  await page.addInitScript(
    ({ theme, language }) => {
      // 合并而不是覆盖：`addInitScript` 在 reload 时也会重跑，覆盖会把上一轮
      // 保存下来的设置（如已开启的听写）一起抹掉。
      let existing: Record<string, unknown> = {};
      try {
        existing = JSON.parse(localStorage.getItem("md-editor-settings") ?? "{}");
      } catch {
        existing = {};
      }
      localStorage.setItem(
        "md-editor-settings",
        JSON.stringify({ ...existing, theme: { mode: theme }, language }),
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
  // 顶栏没有常驻麦克风按钮：默认关闭时不占任何槽位。
  await expect(page.locator('[data-testid="dictation-trigger"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="dictation-control"]')).toHaveCount(0);
  await expect(activityIndicator(page)).toHaveCount(0);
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

test.describe("dictation settings card and default-off behaviour", () => {
  test("keeps the title bar free of any mic affordance while dictation is off", async ({
    page,
  }) => {
    await openDictation(page, { markdown: "# 标题\n\n正文段落。\n", filename: "default-off.md" });

    // 固定区仍然只有词数 / 大纲 / 更多操作，没有麦克风槽位。
    const actions = page.locator('[data-testid="title-bar-actions"]');
    await expect(actions).toBeVisible();
    await expect(actions.locator('[data-testid="dictation-trigger"]')).toHaveCount(0);
    await expect(actions.locator('[data-testid="title-bar-dictation-activity"]')).toHaveCount(0);

    // 正文长按不被拦截：既不弹提示，也不探测权限、不启动会话。
    const position = 1;
    await setSelection(page, position);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await expect(page.locator('[data-testid="dictation-preview"]')).toHaveCount(0);
    expect((await getCalls(page)).prepare).toHaveLength(0);
    expect((await getCalls(page)).start).toHaveLength(0);
    // 正文仍可正常编辑（长按没有吞掉输入）。
    await page.keyboard.type("X");
    await expect.poll(() => readMarkdown(page)).toContain("X");
  });

  test("exposes the voice-input card in Settings → Editor with its permission intro", async ({
    page,
  }) => {
    await openDictation(page, { markdown: "正文\n", filename: "settings-card.md" });
    // 未授权状态下被动探测报告「需要授权」。
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("permissionRequired"),
    );
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));

    const section = page.locator('[data-testid="dictation-settings-section"]');
    await expect(section).toBeVisible({ timeout: 10_000 });
    await expect(section).toHaveAttribute("id", "editor-dictation-section");
    await expect(section.getByRole("heading", { name: "语音输入", exact: true })).toBeVisible();
    await expect(section).toContainText("仅在本机识别，不保存录音");
    await expect(section).toContainText("按住触控板或鼠标左键约半秒，松开写入");

    // 关闭态渐进披露：语言 / 触感 / 状态都收起且 inert，只保留主开关行。
    const toggle = page.locator('[data-testid="dictation-enabled-toggle"]');
    await expect(toggle).not.toBeChecked();
    const disclosure = page.locator('[data-testid="dictation-settings-disclosure"]');
    await expect(disclosure).toHaveAttribute("data-state", "closed");
    expect(
      await disclosure.evaluate((el) => el.getBoundingClientRect().height),
    ).toBeLessThanOrEqual(1);
    await expect(disclosure.locator(".ink-disclosure__inner")).toHaveAttribute("inert", "");
    expect((await getCalls(page)).prepare.every((call) => !call.requestAccess)).toBe(true);

    // 授权被拒：展开披露、开关保持关闭、不写配置，并给出原因 + 重试。
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("microphoneDenied"),
    );
    await toggle.click();
    await expect(disclosure).toHaveAttribute("data-state", "open");
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "麦克风未授权 · 在设置中允许后重试",
    );
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toHaveAttribute(
      "data-tone",
      "problem",
    );
    await expect(toggle).not.toBeChecked();
    await expect(page.locator('[data-testid="dictation-retry"]')).toBeVisible();
    expect(await readDictationSettings(page)).toBeNull();
    expect((await getCalls(page)).start).toHaveLength(0);

    // 重试成功：只更新权限就绪，开关仍由用户决定。
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
    await page.locator('[data-testid="dictation-retry"]').click();
    await expect
      .poll(async () => (await getCalls(page)).prepare.at(-1))
      .toEqual({ locale: "zh-CN", requestAccess: true });
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "已就绪 · 在正文长按触控板或鼠标左键即可听写",
    );
    await expect(toggle).not.toBeChecked();
    expect(await readDictationSettings(page)).toBeNull();
  });

  test("shows on-device model download waiting/progress and enables after ready", async ({
    page,
  }) => {
    await openDictation(page, { markdown: "正文\n", filename: "resource-download.md" });
    await page.evaluate(() => {
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("resourcesRequired");
      window.__MD_EDITOR_E2E__!.dictation.setDownloadDelay(600);
    });
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    const section = page.locator('[data-testid="dictation-settings-section"]');
    await expect(section).toBeVisible({ timeout: 10_000 });
    const status = page.locator('[data-testid="dictation-permission-status"]');
    const disclosure = page.locator('[data-testid="dictation-settings-disclosure"]');
    // 关闭态只保留主开关行；被动探测不触发下载，也不提前展开状态。
    await expect(disclosure).toHaveAttribute("data-state", "closed");
    expect((await getCalls(page)).downloadResources).toHaveLength(0);

    await page.locator('[data-testid="dictation-enabled-toggle"]').click();
    await expect(disclosure).toHaveAttribute("data-state", "open");
    await expect
      .poll(async () => (await getCalls(page)).downloadResources.map((call) => call.locale))
      .toEqual(["zh-CN"]);
    const downloadCalls = (await getCalls(page)).downloadResources;
    expect(downloadCalls[0]?.requestId).toEqual(expect.any(Number));
    await expect(status).toContainText("正在等待系统下载本机听写模型");
    await expect(status).toHaveAttribute("aria-busy", "true");
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.emitDownloadProgress(0.4, "zh-CN"),
    );
    await expect(status).toContainText("40%");
    await expect(page.locator('[data-testid="dictation-resource-progress"]')).toHaveAttribute(
      "aria-valuenow",
      "40",
    );
    // Simulate the system installing the model before the download promise resolves.
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
    await expect(status).toContainText("已就绪", { timeout: 5_000 });
    await expect(page.locator('[data-testid="dictation-enabled-toggle"]')).toBeChecked();
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect
      .poll(async () => readDictationSettings(page))
      .toEqual({ enabled: true, locale: null, hapticFeedback: true });
  });

  test("enabling through the settings card persists and survives a reload", async ({ page }) => {
    await openDictation(page, { markdown: "正文\n", filename: "persist.md" });
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    const section = page.locator('[data-testid="dictation-settings-section"]');
    await expect(section).toBeVisible({ timeout: 10_000 });
    const disclosure = page.locator('[data-testid="dictation-settings-disclosure"]');
    await expect(disclosure).toHaveAttribute("data-state", "closed");

    // 先开启（展开披露）再选择语言；关闭态下语言行属于收起内容。
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
    await page.locator('[data-testid="dictation-enabled-toggle"]').click();
    await expect(disclosure).toHaveAttribute("data-state", "open");
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "已就绪",
    );

    await page.locator('[data-testid="dictation-language"]').selectOption("en-US");
    await expect
      .poll(async () => (await getCalls(page)).prepare.at(-1))
      .toEqual({ locale: "en-US", requestAccess: false });
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.locator('[data-testid="dictation-settings-section"]')).toHaveCount(0, {
      timeout: 10_000,
    });

    await expect
      .poll(async () => readDictationSettings(page))
      .toEqual({ enabled: true, locale: "en-US", hapticFeedback: true });

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__))).toBe(true);
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.replaceDocument("正文\n", "/fixtures/persist.md"),
    );
    await expect(page.locator(".cm-editor")).toHaveCount(1);
    // 已开启：运行宿主挂载并被动重查一次权限，且语言沿用显式选择。
    await expect
      .poll(async () => (await getCalls(page)).prepare.length, { timeout: 10_000 })
      .toBeGreaterThan(0);
    const calls = await getCalls(page);
    expect(calls.prepare.every((call) => call.requestAccess === false)).toBe(true);
    expect(calls.prepare.every((call) => call.locale === "en-US")).toBe(true);
    expect(calls.start).toHaveLength(0);
    // 空闲态顶栏仍然没有麦克风图标。
    await expect(activityIndicator(page)).toHaveCount(0);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await expect(section).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-testid="dictation-enabled-toggle"]')).toBeChecked();
    await expect(page.locator('[data-testid="dictation-language"]')).toHaveValue("en-US");
  });

  test("canceling a pending authorization keeps the switch off", async ({ page }) => {
    await openDictation(page, { markdown: "正文\n", filename: "cancel-enable.md" });
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await expect(page.locator('[data-testid="dictation-settings-section"]')).toBeVisible({
      timeout: 10_000,
    });
    await installPausedTestClock(page);
    await page.evaluate(() => {
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready");
      window.__MD_EDITOR_E2E__!.dictation.setPrepareDelay(500);
    });
    const toggle = page.locator('[data-testid="dictation-enabled-toggle"]');
    await toggle.click();
    // 授权在途：视觉上开启，但草稿仍是关闭的。
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    const requestAccessCalls = (await getCalls(page)).prepare.filter((call) => call.requestAccess);
    expect(requestAccessCalls).toHaveLength(1);
    await page.clock.runFor(600);
    await page.evaluate(() => Promise.resolve());
    // 迟到的授权不得把开关重新打开，也不得写配置。
    await expect(toggle).not.toBeChecked();
    expect(await readDictationSettings(page)).toBeNull();
    expect((await getCalls(page)).start).toHaveLength(0);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareDelay(0));
    await page.clock.resume();
  });
});

test.describe("title-bar dictation activity indicator", () => {
  test("appears only while recording and disappears immediately afterwards", async ({ page }) => {
    const initial = "南门在这里\n";
    await openDictation(page, { markdown: initial, filename: "activity.md" });
    await enableDictationViaSettings(page);
    // 已开启但空闲：顶栏依然没有麦克风图标。
    await expect(activityIndicator(page)).toHaveCount(0);

    await setSelection(page, 2);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(1);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    // 录音期间出现，且是纯状态图标（不是按钮、不开弹窗）。
    const indicator = activityIndicator(page);
    await expect(indicator).toBeVisible();
    await expect(indicator).toHaveAttribute("data-recording", "true");
    await expect(indicator).toHaveAttribute("role", "status");
    await expect(indicator).toHaveAttribute("aria-label", "语音输入进行中");
    await expect(indicator).toHaveAttribute("title", "语音输入进行中");
    await expect(indicator.locator("button")).toHaveCount(0);
    await expect(indicator.locator("svg")).toHaveCount(1);
    await expect(page.locator('[data-testid="dictation-trigger"]')).toHaveCount(0);

    await emit(page, sessionId, { type: "listening" });
    await expect(indicator).toBeVisible();
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: "北门" });
    await expect.poll(() => readMarkdown(page)).toBe("南门北门在这里\n");
    // 松手完成 ⇒ 立刻消失。
    await expect(activityIndicator(page)).toHaveCount(0);
  });

  test("disappears immediately on Esc cancel", async ({ page }) => {
    await openDictation(page, { markdown: "hello world\n", filename: "activity-esc.md" });
    await enableDictationViaSettings(page);
    await setSelection(page, 5);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(1);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await expect(activityIndicator(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(activityIndicator(page)).toHaveCount(0);
    expect((await getCalls(page)).stop.at(-1)).toEqual({ sessionId, cancel: true });
    await page.mouse.up();
    expect(await readMarkdown(page)).toBe("hello world\n");
  });

  for (const [code, target, needle] of [
    ["unavailable", "dictation", "本机听写未开启"],
    ["microphoneDenied", "microphone", "麦克风"],
    ["speechDenied", "speechRecognition", "语音识别"],
  ] as const) {
    test(`routes ${code} to macOS System Settings (${target})`, async ({ page }) => {
      await openDictation(page, { markdown: "正文\n", filename: `system-${code}.md` });
      await enableDictationViaSettings(page);
      // 运行期权限失效 / 系统听写被关闭：原生侧 start 与 prepare 给出同一精确错误码。
      await page.evaluate((status) => {
        window.__MD_EDITOR_E2E__!.dictation.setStartReject(status);
        window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus(status);
      }, code);
      await setSelection(page, 1);
      const point = await caretPoint(page);
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      const preview = page.locator('[data-testid="dictation-preview"]');
      await expect(preview).toHaveAttribute("data-phase", "error", { timeout: 4_000 });
      await expect(preview).toContainText(needle);
      await page.mouse.up();

      // 系统级问题：浮条动作按钮直达 macOS 系统设置，并携带精确白名单 target。
      const openSystemSettings = page.locator('[data-testid="dictation-open-settings"]');
      await expect(openSystemSettings).toBeVisible();
      await expect(openSystemSettings).toHaveText("打开系统设置");
      await expect(openSystemSettings).toHaveAttribute("data-action-kind", "system-settings");
      await expect(openSystemSettings).toHaveAttribute("data-system-settings-target", target);
      // 含可聚焦按钮的浮条不得对整个容器 aria-hidden（否则读屏器拿不到按钮）。
      await expect(preview).not.toHaveAttribute("aria-hidden", "true");
      await expect(openSystemSettings).toBeEnabled();
      await openSystemSettings.click();

      // 浮条立刻消失；只调用系统设置桥，不打开 Inkpoint 设置卡片。
      await expect(preview).toHaveCount(0);
      await expect(page.locator('[data-testid="dictation-settings-section"]')).toHaveCount(0);
      expect((await getCalls(page)).openSystemSettings.at(-1)).toBe(target);
    });
  }

  for (const [code, needle] of [
    ["permissionRequired", "需要麦克风权限"],
    ["unsupported", "不支持本机听写"],
  ] as const) {
    test(`routes app-level ${code} to Inkpoint editor settings`, async ({ page }) => {
      await openDictation(page, { markdown: "正文\n", filename: `app-${code}.md` });
      await enableDictationViaSettings(page);
      await page.evaluate((status) => {
        window.__MD_EDITOR_E2E__!.dictation.setStartReject(status);
        window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus(status);
      }, code);
      await setSelection(page, 1);
      const point = await caretPoint(page);
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      const preview = page.locator('[data-testid="dictation-preview"]');
      await expect(preview).toHaveAttribute("data-phase", "error", { timeout: 4_000 });
      await expect(preview).toContainText(needle);
      await page.mouse.up();

      // 应用内授权/语言问题：仍打开 Inkpoint「设置 → 编辑器 → 语音输入」卡片。
      const openSettings = page.locator('[data-testid="dictation-open-settings"]');
      await expect(openSettings).toBeVisible();
      await expect(openSettings).toHaveText("打开设置");
      await expect(openSettings).toHaveAttribute("data-action-kind", "app-settings");
      await expect(openSettings).not.toHaveAttribute("data-system-settings-target");
      await expect(preview).not.toHaveAttribute("aria-hidden", "true");
      await openSettings.click();

      await expect(preview).toHaveCount(0);
      const section = page.locator('[data-testid="dictation-settings-section"]');
      await expect(section).toBeVisible({ timeout: 10_000 });
      await expect(section).toBeInViewport();
      await expect(page.getByRole("tab", { name: "编辑器", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      // 已开启但权限/语言失效：开关仍是开启态，并给出原因 + 重试。
      await expect(page.locator('[data-testid="dictation-enabled-toggle"]')).toBeChecked();
      await expect(page.locator('[data-testid="dictation-retry"]')).toBeVisible();
      await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
        needle,
      );
      expect((await getCalls(page)).openSystemSettings).toHaveLength(0);
    });
  }
});

test.describe("body hold-to-talk editor integration", () => {
  test("waits 450ms silently, previews partials without writing, commits once and supports undo/redo", async ({
    page,
  }) => {
    const initial = "# 标题\n\n今天天气很好\n\nSecond paragraph.\n";
    await openDictation(page, { markdown: initial, filename: "wysiwyg.md" });
    await enableDictationViaSettings(page);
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

  test("preserves physical hard-break bytes and persists exact Markdown source", async ({
    page,
  }) => {
    const fixturePath = "/fixtures/dictation-hardbreak.md";
    const initial = "开头\n";
    const dictated = "第一行 `甲， 乙`。  \n第二行\\\n第三行。";
    const expected = `开头${dictated}\n`;
    await openDictation(page, { markdown: initial, filename: "dictation-hardbreak.md" });
    await page.evaluate(
      ({ persistedPath, markdown }) => {
        window.__MD_EDITOR_E2E__!.setWorkspaceFiles({ [persistedPath]: markdown });
      },
      { persistedPath: fixturePath, markdown: initial },
    );
    await enableDictationViaSettings(page);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    const sessionId = await startBodyHold(page, 2, { expectedStartCount: 1 });
    await emit(page, sessionId, { type: "listening" });
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: dictated });
    await expect.poll(() => readMarkdown(page)).toBe(expected);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
    await expect
      .poll(() =>
        page.evaluate(
          (persistedPath) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(persistedPath),
          fixturePath,
        ),
      )
      .toBe(expected);
  });

  test("the very first body press after enabling starts without an extra click", async ({
    page,
  }) => {
    const initial = "南门在这里\n";
    await openDictation(page, { markdown: initial, filename: "first-press.md" });
    await enableDictationViaSettings(page);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());

    // 设置保存后焦点回到编辑器：第一次正文按压必须同时落光标并开始听写。
    await page.locator(".cm-content").click();
    await page.waitForTimeout(120);
    const point = await page.evaluate(() => {
      const line = document.querySelector<HTMLElement>(".cm-line")!;
      const rect = line.getBoundingClientRect();
      return { x: rect.left + 12, y: rect.top + rect.height / 2 };
    });
    await page.mouse.move(point.x, point.y);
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
    await openDictation(page, {
      markdown: initial,
      filename: "source.md",
      mode: "source",
    });
    await enableDictationViaSettings(page);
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

  test("body hold replaces an existing selection only after the threshold", async ({ page }) => {
    const initial = "alpha beta gamma\n";
    await openDictation(page, { markdown: initial, filename: "selection.md" });
    await enableDictationViaSettings(page);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());

    // 已有选区时正文按压不启动（否则长按会吞掉用户的选区意图）。
    await setSelection(page, 6, 10);
    const selectedPoint = await caretPoint(page);
    await page.mouse.move(selectedPoint.x, selectedPoint.y);
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    expect((await getCalls(page)).start).toHaveLength(0);

    // 折叠光标后正常长按：录音期间顶栏出现状态图标，写入后立即消失。
    const end = initial.length - 1;
    await setSelection(page, end);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 3_000 }).toBe(1);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await emit(page, sessionId, { type: "level", level: 0.4 });
    await emit(page, sessionId, { type: "partial", text: "delta" });
    await expect(page.locator('[data-testid="dictation-preview"]')).toContainText("delta");
    await expect(activityIndicator(page)).toBeVisible();
    await page.mouse.up();
    await expect
      .poll(async () => (await getCalls(page)).stop)
      .toEqual([{ sessionId, cancel: false }]);
    await emit(page, sessionId, { type: "final", text: "delta" });
    await expect.poll(() => readMarkdown(page)).toBe("alpha beta gamma delta\n");
    await expect(activityIndicator(page)).toHaveCount(0);
    const afterHold = await getRendererCounts(page);
    // 光标落在插入文本末尾（编辑器可能把行尾换行一并纳入，因此允许 +1）。
    expect(afterHold.selectionHead).toBeGreaterThanOrEqual(end + "delta".length);
    expect(afterHold.selectionHead).toBeLessThanOrEqual(end + "delta".length + 1);
    expect(afterHold.focused).toBe(true);
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readMarkdown(page)).toBe(initial);
  });

  test("Space and the removed title-bar button never trigger dictation", async ({ page }) => {
    await openDictation(page, { markdown: "正文\n", filename: "no-shortcuts.md" });
    await enableDictationViaSettings(page);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    await setSelection(page, 1);

    // 顶栏已经没有常驻按钮，Space 也不该触发听写（它只是普通输入）。
    await expect(page.locator('[data-testid="dictation-trigger"]')).toHaveCount(0);
    await page.keyboard.down("Space");
    await page.waitForTimeout(700);
    await page.keyboard.up("Space");
    expect((await getCalls(page)).start).toHaveLength(0);
    // 空格真的被当成文本输入了。
    await expect.poll(() => readMarkdown(page)).toBe("正 文\n");
  });

  test("does not intercept body presses while dictation is off", async ({ page }) => {
    await openDictation(page, { markdown: "正文\n", filename: "off-no-hint.md" });
    await setSelection(page, 1);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.waitForTimeout(700);
    // 未开启：没有提示浮条、没有权限探测、没有会话。
    await expect(page.locator('[data-testid="dictation-preview"]')).toHaveCount(0);
    expect((await getCalls(page)).prepare).toHaveLength(0);
    expect((await getCalls(page)).start).toHaveLength(0);
    await page.mouse.up();
    // 设置里也没有被写入任何听写偏好。
    expect(await readDictationSettings(page)).toBeNull();
  });

  test("converts punctuation inside list items but leaves real code raw", async ({ page }) => {
    const initial = "- \n\n```text\n\n```\n";
    const phrase = "说好了,明天一起出发?";
    await openDictation(page, {
      markdown: initial,
      filename: "punctuation-context.md",
      mode: "source",
    });
    await enableDictationViaSettings(page);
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
    await openDictation(page, { markdown: initial, filename: "esc.md" });
    await enableDictationViaSettings(page);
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
    await openDictation(page, { markdown: initial, filename: "interrupt.md" });
    await enableDictationViaSettings(page);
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
    await openDictation(page, { markdown: initial, filename: "bypass.md" });
    await enableDictationViaSettings(page);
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
    await openDictation(page, {
      markdown: initial,
      filename: "avoid.md",
      viewport: { width: 1100, height: 640 },
    });
    await enableDictationViaSettings(page);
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
    await openDictation(page, {
      markdown: initial,
      filename: "long-preview.md",
      viewport: { width: 760, height: 520 },
      theme: "dark",
    });
    await enableDictationViaSettings(page);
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
    await openDictation(page, { markdown: initial, filename: "dialog.md" });
    await enableDictationViaSettings(page);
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

test.describe("trackpad haptic feedback", () => {
  test("defaults on, buzzes dictationStart at the hold threshold and dictationInterrupt on cancel without buzzing on completion", async ({
    page,
  }) => {
    await openDictation(page, { markdown: "hello world\n", filename: "haptic-default.md" });
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    const section = page.locator('[data-testid="dictation-settings-section"]');
    await expect(section).toBeVisible({ timeout: 10_000 });
    const disclosure = page.locator('[data-testid="dictation-settings-disclosure"]');
    const hapticToggle = page.locator('[data-testid="dictation-haptic-toggle"]');
    await expect(disclosure).toHaveAttribute("data-state", "closed");

    await page.locator('[data-testid="dictation-enabled-toggle"]').click();
    await expect(disclosure).toHaveAttribute("data-state", "open");
    await expect(hapticToggle).toBeChecked();
    await expect(section).toContainText("触控板振动反馈");
    await expect(section).toContainText("开始听写或被打断时轻震触控板，跟随系统触控板触感设置。");
    await expect(page.locator('[data-testid="dictation-permission-status"]')).toContainText(
      "已就绪",
    );
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(section).toHaveCount(0, { timeout: 10_000 });
    await expect
      .poll(async () => readDictationSettings(page))
      .toMatchObject({
        enabled: true,
        hapticFeedback: true,
      });
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    await expect
      .poll(async () => (await getCalls(page)).prepare.length, { timeout: 10_000 })
      .toBeGreaterThan(0);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());

    // Normal dictation: one dictationStart already fired right at the 450ms hold
    // threshold (before start/listening arrives), nothing extra on listening,
    // level/partial or normal completion (the finger has already left).
    await setSelection(page, 5);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(1);
    await expect.poll(async () => (await getCalls(page)).haptic).toEqual(["dictationStart"]);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await emit(page, sessionId, { type: "listening" });
    await emit(page, sessionId, { type: "level", level: 0.4 });
    await emit(page, sessionId, { type: "partial", text: "朋友" });
    await expect.poll(async () => (await getCalls(page)).haptic).toEqual(["dictationStart"]);
    await page.mouse.up();
    await emit(page, sessionId, { type: "final", text: "你好" });
    await expect.poll(() => readMarkdown(page)).toContain("你好");
    expect((await getCalls(page)).haptic).toEqual(["dictationStart"]);

    // Explicit cancel of an active session buzzes dictationInterrupt once.
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    await setSelection(page, 5);
    const cancelPoint = await caretPoint(page);
    await page.mouse.move(cancelPoint.x, cancelPoint.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(1);
    const cancelSession = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, cancelSession, { type: "listening" });
    await emit(page, cancelSession, { type: "partial", text: "取消" });
    await expect.poll(async () => (await getCalls(page)).haptic).toEqual(["dictationStart"]);
    await page.keyboard.press("Escape");
    await expect
      .poll(async () => (await getCalls(page)).haptic)
      .toEqual(["dictationStart", "dictationInterrupt"]);
    await page.mouse.up();
  });

  test("previews dictationStart once when toggling the haptic switch off then on in settings", async ({
    page,
  }) => {
    await openDictation(page, { markdown: "hello world\n", filename: "haptic-preview.md" });
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    const section = page.locator('[data-testid="dictation-settings-section"]');
    await expect(section).toBeVisible({ timeout: 10_000 });
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
    await page.locator('[data-testid="dictation-enabled-toggle"]').click();
    await expect(page.locator('[data-testid="dictation-settings-disclosure"]')).toHaveAttribute(
      "data-state",
      "open",
    );
    const hapticToggle = page.locator('[data-testid="dictation-haptic-toggle"]');
    await expect(hapticToggle).toBeChecked();

    // 开 → 关：不播放预览。
    await hapticToggle.click();
    await expect(hapticToggle).not.toBeChecked();
    expect((await getCalls(page)).haptic).toEqual([]);

    // 关 → 开：即时播放一次 dictationStart 手感预览。
    await hapticToggle.click();
    await expect(hapticToggle).toBeChecked();
    await expect.poll(async () => (await getCalls(page)).haptic).toEqual(["dictationStart"]);
  });

  test("buzzes dictationStart then dictationInterrupt on a permission error", async ({ page }) => {
    await openDictation(page, { markdown: "hello world\n", filename: "haptic-error.md" });
    await enableDictationViaSettings(page);
    await page.evaluate(() => {
      window.__MD_EDITOR_E2E__!.dictation.setStartReject("microphoneDenied");
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("microphoneDenied");
    });
    await setSelection(page, 5);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    const preview = page.locator('[data-testid="dictation-preview"]');
    await expect(preview).toHaveAttribute("data-phase", "error", { timeout: 4_000 });
    await expect
      .poll(async () => (await getCalls(page)).haptic)
      .toEqual(["dictationStart", "dictationInterrupt"]);
    await page.mouse.up();
    expect(await readMarkdown(page)).toBe("hello world\n");
  });

  test("disabling the haptic toggle keeps the whole session silent", async ({ page }) => {
    await openDictation(page, { markdown: "hello world\n", filename: "haptic-off.md" });
    await enableDictationViaSettings(page);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    const section = page.locator('[data-testid="dictation-settings-section"]');
    await expect(section).toBeVisible({ timeout: 10_000 });
    const hapticToggle = page.locator('[data-testid="dictation-haptic-toggle"]');
    await expect(hapticToggle).toBeChecked();
    await hapticToggle.click();
    await expect(hapticToggle).not.toBeChecked();
    expect((await getCalls(page)).haptic).toEqual([]);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(section).toHaveCount(0, { timeout: 10_000 });
    await expect
      .poll(async () => readDictationSettings(page))
      .toMatchObject({
        enabled: true,
        hapticFeedback: false,
      });

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());
    await setSelection(page, 5);
    const point = await caretPoint(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect.poll(async () => (await getCalls(page)).start.length, { timeout: 4_000 }).toBe(1);
    const sessionId = (await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.getLastSessionId(),
    ))!;
    await emit(page, sessionId, { type: "listening" });
    await emit(page, sessionId, { type: "partial", text: "静音" });
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid="dictation-preview"]')).toHaveAttribute(
      "data-phase",
      "canceled",
    );
    expect((await getCalls(page)).haptic).toEqual([]);
    await page.mouse.up();
  });
});

test.describe("dictation landing highlight", () => {
  for (const mode of ["wysiwyg", "source"] as const) {
    test(`shows, fades and preserves single-step undo in ${mode} mode`, async ({ page }) => {
      const initial = "今天天气很好\n";
      await openDictation(page, {
        markdown: initial,
        filename: `highlight-${mode}.md`,
        mode,
      });
      await enableDictationViaSettings(page);
      await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.reset());

      const sessionId = await startBodyHold(page, 2, { expectedStartCount: 1 });
      await emit(page, sessionId, { type: "listening" });
      await page.mouse.up();
      await emit(page, sessionId, { type: "final", text: "夜色" });
      const expected = "今天夜色天气很好\n";
      await expect.poll(() => readMarkdown(page)).toBe(expected);

      const highlight = page.locator('[data-insertion-highlight="true"]');
      await expect(highlight).toHaveCount(1);
      await expect(highlight).toHaveClass(/cm-md-insertion-highlight/);
      await expect(highlight).toContainText("夜色");
      // 480ms 淡出后自动移除 DOM 标记。
      await expect(highlight).toHaveCount(0, { timeout: 2_000 });

      // 一次撤销完整回退听写写入，不残留装饰。
      await page.keyboard.press(UNDO_KEY);
      await expect.poll(() => readMarkdown(page)).toBe(initial);
      expect(await page.locator('[data-insertion-highlight="true"]').count()).toBe(0);
    });
  }
});

test.describe("dictation layout and visual verification", () => {
  const combinations = [
    { theme: "light" as const, width: 1280, height: 720 },
    { theme: "dark" as const, width: 1280, height: 720 },
    { theme: "light" as const, width: 760, height: 520 },
    { theme: "dark" as const, width: 760, height: 520 },
  ];

  for (const combo of combinations) {
    test(`keeps the title bar and preview inside ${combo.theme} ${combo.width}x${combo.height}`, async ({
      page,
    }, testInfo) => {
      const initial =
        "Long enough paragraph for dictation preview layout checks.\n\nSecond line here.\n";
      await openDictation(page, {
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

      // 空闲态：顶栏没有麦克风按钮，也没有动态状态图标，零溢出。
      const idle = await page.evaluate(() => {
        const actions = document.querySelector<HTMLElement>('[data-testid="title-bar-actions"]')!;
        const fileName = document.querySelector<HTMLElement>(
          '[data-testid="title-bar-file-name"]',
        )!;
        return {
          mic: document.querySelector('[data-testid="dictation-trigger"]') !== null,
          activity: document.querySelector('[data-testid="title-bar-dictation-activity"]') !== null,
          actions: actions.getBoundingClientRect().toJSON(),
          fileName: fileName.getBoundingClientRect().toJSON(),
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          innerWidth: window.innerWidth,
        };
      });
      expect(idle.mic).toBe(false);
      expect(idle.activity).toBe(false);
      expect(idle.actions.right).toBeLessThanOrEqual(combo.width);
      expect(idle.fileName.right).toBeLessThanOrEqual(idle.actions.left + 1);
      expect(idle.scrollWidth).toBeLessThanOrEqual(idle.clientWidth);
      expect(idle.innerWidth).toBe(combo.width);

      // 设置卡片在窄窗下也不横向溢出。
      await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
      const section = page.locator('[data-testid="dictation-settings-section"]');
      await expect(section).toBeVisible({ timeout: 10_000 });
      // 窄窗下语音输入卡片在编辑器标签页底部，需要滚动才进入视口：先滚到它再断言。
      await section.scrollIntoViewIfNeeded();
      await expect(section).toBeInViewport();
      const sectionOverflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(sectionOverflow.scrollWidth).toBeLessThanOrEqual(sectionOverflow.clientWidth);
      await screenshot(page, testInfo, `${combo.theme}-${combo.width}x${combo.height}-settings`);
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await expect(section).toHaveCount(0, { timeout: 10_000 });

      await enableDictationViaSettings(page);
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
      // 录音中：动态状态图标出现，但仍是 28px 见方、不挤压文件名。
      const indicator = activityIndicator(page);
      await expect(indicator).toBeVisible();
      const recording = await page.evaluate(() => {
        const element = document.querySelector<HTMLElement>(
          '[data-testid="title-bar-dictation-activity"]',
        )!;
        const actions = document.querySelector<HTMLElement>('[data-testid="title-bar-actions"]')!;
        const fileName = document.querySelector<HTMLElement>(
          '[data-testid="title-bar-file-name"]',
        )!;
        return {
          // `offset*` 忽略 transform：呼吸动画会让 getBoundingClientRect 随缩放变化，
          // 但布局轨道必须稳定在 size-7 = 28px，不能因为动画挤压文件名。
          layoutWidth: element.offsetWidth,
          layoutHeight: element.offsetHeight,
          actions: actions.getBoundingClientRect().toJSON(),
          fileName: fileName.getBoundingClientRect().toJSON(),
          color: getComputedStyle(element).color,
        };
      });
      expect(recording.layoutWidth).toBe(28);
      expect(recording.layoutHeight).toBe(28);
      expect(recording.actions.right).toBeLessThanOrEqual(combo.width);
      expect(recording.fileName.right).toBeLessThanOrEqual(recording.actions.left + 1);
      // 朱砂色与呼吸动画（减弱动效时静态）。
      const primary = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--theme-primary").trim(),
      );
      expect(primary.length).toBeGreaterThan(0);
      await screenshot(page, testInfo, `${combo.theme}-${combo.width}x${combo.height}-listening`);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await expect(indicator).toHaveCount(0);
      expect(await readMarkdown(page)).toBe(initial);
    });
  }
});
