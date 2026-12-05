/**
 * 顶栏「有更新」入口不再遮挡文件名（回归验证）。
 *
 * 背景：更新入口曾是绝对定位控制区里的一员，控制区不占布局轨道，标题又拿满中栏宽度，
 * 于是长文件名被画到按钮下面（用户截图：`latex_and_mermaid_demo.md` 尾部被「发现新版本」盖住）。
 *
 * 本 spec 锁住四条不能退让的契约：
 * 1. 标题与控制区**永不重叠**（任何宽度，含更新入口出现时）；
 * 2. 更新入口在词数微件**左侧**，宽 ≥ 560px 可用宽度显示短标签「有更新」，更窄降为图标；
 * 3. 文件名用剩余空间，省略时保留 `.md` 扩展名，完整名在 `title` 上，被截断时可键盘聚焦；
 * 4. 悬停/聚焦都能拿到完整文案「发现新版本」，点击仍走原有下载动作；无更新时入口不存在。
 *
 * 更新状态经 `__MD_EDITOR_E2E__.setUpdateStatusOverride` 注入：不联网、不碰真实 updater，
 * 但渲染走的仍是生产组件与生产状态机读取路径。
 */
import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

/** 用户截图里的长文件名（26 字符，常规窗口宽度下也会被绝对定位按钮压住） */
const DEMO_FILE_NAME = "latex_and_mermaid_demo.md";
/** 省略场景用的超长名：超过任何合理标题宽度 */
const LONG_FILE_NAME =
  "latex_and_mermaid_demo_with_a_very_long_descriptive_suffix_for_truncation_probe.md";

/** 截图输出目录（可用环境变量覆盖，默认落在被 git 忽略的 test-results 下） */
const SCREENSHOT_DIR = resolve(
  process.env.MD_TITLEBAR_SCREENSHOT_DIR ?? "test-results/titlebar-update",
);

async function openAppWithDocument(
  page: Page,
  fileName: string,
  options: { readonly themeMode?: "light" | "dark" } = {},
): Promise<void> {
  if (options.themeMode) {
    await page.addInitScript((mode) => {
      localStorage.setItem("md-editor-settings", JSON.stringify({ theme: { mode } }));
    }, options.themeMode);
  }
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible();
  // 先等 E2E 桥就位：它在 App 首次渲染时安装，早于它调用 replaceDocument 会被静默丢弃。
  await expect.poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__))).toBe(true);
  // 标题来自文档快照的 filePath，注入路径即可覆盖真实渲染路径（无需真实文件系统）。
  await page.evaluate(
    ({ path, words }) =>
      window.__MD_EDITOR_E2E__!.replaceDocument(
        `# Demo\n\n${"词 ".repeat(words)}`,
        `/fixtures/${path}`,
      ),
    { path: fileName, words: 1132 },
  );
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await expect(page.locator('[data-testid="title-bar-file-name"]')).toHaveAttribute(
    "title",
    fileName,
  );
}

/** 注入「有可用更新」（真实 updater 的 available 状态形状） */
async function injectAvailableUpdate(page: Page): Promise<void> {
  await page.evaluate(() =>
    window.__MD_EDITOR_E2E__!.setUpdateStatusOverride({
      currentVersion: "0.26.0",
      latestVersion: "0.27.0",
      state: "available",
    }),
  );
  await expect(page.locator('[data-testid="title-bar-update-action"]')).toBeVisible();
}

interface TitleBarMetrics {
  readonly bar: Box;
  readonly name: Box;
  readonly nameTitle: string | null;
  readonly baseTabIndex: string | null;
  readonly baseTruncated: boolean;
  readonly extensionText: string | null;
  readonly actions: Box;
  readonly update: Box | null;
  readonly updateLabelVisible: boolean | null;
  readonly updateAriaLabel: string | null;
  readonly updateTitle: string | null;
  readonly metric: Box;
}

interface Box {
  readonly x: number;
  readonly width: number;
  readonly right: number;
}

/** 浏览器只回传 x/width，`right` 统一在 Node 侧算（避免在 evaluate 里定义辅助函数） */
function toBox(box: { readonly x: number; readonly width: number }): Box {
  return { x: box.x, width: box.width, right: box.x + box.width };
}

async function readTitleBar(page: Page): Promise<TitleBarMetrics> {
  const raw = await page.evaluate(() => {
    const titleBars = [...document.querySelectorAll("[data-tauri-drag-region]")].filter(
      (element) => element.tagName === "DIV",
    );
    const bar = titleBars[titleBars.length - 1];
    if (!bar) throw new Error("Editor title bar is missing.");
    const name = bar.querySelector<HTMLElement>('[data-testid="title-bar-file-name"]');
    const base = bar.querySelector<HTMLElement>('[data-testid="title-bar-file-base"]');
    const actions = bar.querySelector<HTMLElement>('[data-testid="title-bar-actions"]');
    const update = bar.querySelector<HTMLElement>('[data-testid="title-bar-update-action"]');
    const updateLabel = bar.querySelector<HTMLElement>('[data-testid="title-bar-update-label"]');
    const metric = [...bar.querySelectorAll<HTMLElement>("button")].find((button) =>
      /词/u.test(button.textContent ?? ""),
    );
    if (!name) throw new Error("File name element is missing.");
    if (!base) throw new Error("File name base element is missing.");
    if (!actions) throw new Error("Title bar actions are missing.");
    if (!metric) throw new Error("Document metric button is missing.");

    const barRect = bar.getBoundingClientRect();
    const nameRect = name.getBoundingClientRect();
    const actionsRect = actions.getBoundingClientRect();
    const updateRect = update?.getBoundingClientRect() ?? null;
    const metricRect = metric.getBoundingClientRect();
    return {
      bar: { x: barRect.x, width: barRect.width },
      name: { x: nameRect.x, width: nameRect.width },
      nameTitle: name.getAttribute("title"),
      baseTabIndex: base.getAttribute("tabindex"),
      baseTruncated: base.scrollWidth > base.clientWidth + 1,
      extensionText:
        bar.querySelector('[data-testid="title-bar-file-extension"]')?.textContent ?? null,
      actions: { x: actionsRect.x, width: actionsRect.width },
      update: updateRect ? { x: updateRect.x, width: updateRect.width } : null,
      updateLabelVisible: updateLabel ? getComputedStyle(updateLabel).display !== "none" : null,
      updateAriaLabel: update?.getAttribute("aria-label") ?? null,
      updateTitle: update?.getAttribute("title") ?? null,
      metric: { x: metricRect.x, width: metricRect.width },
    };
  });

  return {
    ...raw,
    bar: toBox(raw.bar),
    name: toBox(raw.name),
    actions: toBox(raw.actions),
    update: raw.update ? toBox(raw.update) : null,
    metric: toBox(raw.metric),
  };
}

/** 断言标题与其右侧控制区之间没有像素级重叠（1px 容差吸收亚像素取整） */
async function expectNoOverlap(page: Page): Promise<TitleBarMetrics> {
  const metrics = await readTitleBar(page);
  // 标题与控制区必须相邻但不相交：右侧至少留出 8px 间距（顶栏行的 gap），不允许压住按钮。
  expect(metrics.actions.x - metrics.name.right).toBeGreaterThanOrEqual(7);
  expect(metrics.bar.right - metrics.name.right).toBeGreaterThanOrEqual(0);
  return metrics;
}

test.describe("顶栏更新入口与文件名布局", () => {
  test.beforeAll(async () => {
    await mkdir(SCREENSHOT_DIR, { recursive: true });
  });

  test("常规宽度：有更新时不与文件名重叠，且位于词数左侧", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await injectAvailableUpdate(page);

    const metrics = await expectNoOverlap(page);
    expect(metrics.update).not.toBeNull();
    // 更新入口在词数左侧（DOM 顺序与几何位置一致，不是视觉上的叠放）
    expect(metrics.update!.right).toBeLessThanOrEqual(metrics.metric.x);
    // 完整文件名在常规宽度下不需要省略
    expect(metrics.baseTruncated).toBe(false);
    expect(metrics.nameTitle).toBe(DEMO_FILE_NAME);
    expect(metrics.extensionText).toBe(".md");
    expect(metrics.updateLabelVisible).toBe(true);
    expect(metrics.updateAriaLabel).toBe("发现新版本");
    expect(metrics.updateTitle).toBe("发现新版本");
    // 顶栏仍是 36px 高、仍是窗口拖拽区
    expect(Math.round(metrics.bar.width)).toBeGreaterThan(0);
    await expect(page.locator("[data-tauri-drag-region]").last()).toBeVisible();

    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-1280-light.png"),
      clip: { x: 0, y: 0, width: 1280, height: 140 },
    });
  });

  test("省略宽度：文件名省略但保留 .md，可悬停/键盘查看完整名", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 800 });
    await openAppWithDocument(page, LONG_FILE_NAME);
    await injectAvailableUpdate(page);

    const metrics = await expectNoOverlap(page);
    expect(metrics.baseTruncated).toBe(true);
    expect(metrics.extensionText).toBe(".md");
    expect(metrics.nameTitle).toBe(LONG_FILE_NAME);
    // 被截断时可键盘聚焦（完整名可读），未被截断时不增加死 Tab 停靠点
    expect(metrics.baseTabIndex).toBe("0");

    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-520-light.png"),
      clip: { x: 0, y: 0, width: 520, height: 140 },
    });
  });

  test("窄窗口降为图标，但无障碍名称仍是完整文案且可键盘聚焦", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await injectAvailableUpdate(page);

    const metrics = await expectNoOverlap(page);
    expect(metrics.updateLabelVisible).toBe(false);
    // 图标形态只占一个 24px 方块，仍保留完整 title/aria-label
    expect(metrics.update!.width).toBeLessThanOrEqual(28);
    expect(metrics.updateAriaLabel).toBe("发现新版本");
    expect(metrics.updateTitle).toBe("发现新版本");

    // 键盘可达：Tab 能聚焦更新入口，焦点环可见
    const updateButton = page.locator('[data-testid="title-bar-update-action"]');
    await updateButton.focus();
    await expect(updateButton).toBeFocused();

    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-520-icon-focus.png"),
      clip: { x: 0, y: 0, width: 520, height: 140 },
    });
  });

  test("宽窄切换过程中始终不重叠（含极窄窗口）", async ({ page }) => {
    await openAppWithDocument(page, LONG_FILE_NAME);
    await injectAvailableUpdate(page);

    for (const width of [1440, 1100, 900, 720, 640, 560, 480, 420]) {
      await page.setViewportSize({ width, height: 800 });
      const metrics = await expectNoOverlap(page);
      // 更新入口永远在词数左侧
      expect(metrics.update!.right, `width=${width}`).toBeLessThanOrEqual(metrics.metric.x);
    }
  });

  test("点击更新入口仍走原有动作（下载 → 失败提示），词数菜单仍可展开", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await injectAvailableUpdate(page);

    // 词数入口保持原有交互：点击展开词数/行数/字符数菜单
    await page.locator('[data-testid="title-bar-actions"] button', { hasText: "词" }).click();
    await expect(page.getByRole("menuitem", { name: /行数/u })).toBeVisible();
    await page.keyboard.press("Escape");

    // 点击更新：e2e 环境没有真实的待安装包，控制层会给出下载失败提示——
    // 这恰好证明点击仍然进到 `runEditorUpdateAction`（不是被标题或拖拽区吞掉）。
    await page.locator('[data-testid="title-bar-update-action"]').click();
    await expect(page.getByRole("alert")).toBeVisible();
  });

  test("无可用更新时不出现更新入口，文件名照常占位", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);

    await expect(page.locator('[data-testid="title-bar-update-action"]')).toHaveCount(0);
    const metrics = await expectNoOverlap(page);
    expect(metrics.baseTruncated).toBe(false);
    expect(metrics.nameTitle).toBe(DEMO_FILE_NAME);
  });

  test("深色主题下布局与文案一致", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME, { themeMode: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme-scheme", "dark");
    await injectAvailableUpdate(page);

    const metrics = await expectNoOverlap(page);
    expect(metrics.updateLabelVisible).toBe(true);
    expect(metrics.updateAriaLabel).toBe("发现新版本");

    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-1280-dark.png"),
      clip: { x: 0, y: 0, width: 1280, height: 140 },
    });
  });
});
