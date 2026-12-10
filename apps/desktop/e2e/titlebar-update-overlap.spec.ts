/**
 * 顶栏「有更新」入口：不遮挡文件名 + 窄窗图标有可验证的悬停/聚焦提示（回归验证）。
 *
 * 背景：更新入口曾是绝对定位控制区里的一员，控制区不占布局轨道，标题又拿满中栏宽度，
 * 于是长文件名被画到按钮下面（用户截图：`latex_and_mermaid_demo.md` 尾部被「发现新版本」盖住）。
 * 窄窗降为图标后，完整文案也不能只靠 HTML `title`——`title` 由浏览器/系统窗口层绘制，
 * 键盘聚焦时不出现（macOS 打包运行时是 WKWebView），所以改为可断言的 DOM 提示。
 *
 * 本 spec 锁住六条不能退让的契约：
 * 1. 标题与控制区**永不重叠**（任何宽度，含更新入口出现时），且更新入口在词数微件**左侧**；
 * 2. 宽窗口（顶栏内容宽 ≥ 560px）显示短标签「有更新」，更窄降为图标；
 * 3. 文件名用剩余空间，省略时保留 `.md`，完整名在 `title` 上，被截断时可键盘聚焦；
 * 4. 悬停**或**键盘聚焦都显示可视提示「发现新版本」，失焦/移出即隐藏；提示不占顶栏宽度、
 *    不遮文件名、不与被覆盖元素外的区域重叠，且不再同时存在原生 `title`（避免双提示）；
 * 5. 更新入口的点击与回车都进到原有 `runEditorUpdateAction`；词数微件仍能展开并切换指标。
 * 6. 「更多操作」菜单只有关系、导出、历史与侧栏，不再包含任何 AI 入口。
 * 7. macOS 原生交通灯对齐：紧邻灯心的两组工具（主顶栏 `leftActions` 与侧栏顶行整组）
 *    按钮中心在 `y = 16` CSS px（灯心 Retina 实测 15.75pt），而外层行高仍是 `44px`、
 *    28px 点击框不被裁切、`76px` 安全区与搜索条起点不变（契约见 DESIGN.md §4.1/§5.1/§5.2）。
 *    注意：浏览器坐标只证明**前端**与 16px 对齐，不是原生灯的真实测量。
 *
 * 更新状态经 `__MD_EDITOR_E2E__.setUpdateStatusOverride` 注入：不联网、不下载真实更新，
 * 但渲染与状态机读取走的都是生产路径。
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
  // `domcontentloaded` 足够：应用是纯客户端渲染，后续由下面的 bridge/编辑器轮询兜底，
  // 不去等首屏之外所有资源（字体/CDN 样式表）加载完，避免慢网络下无谓超时。
  await page.goto("/", { waitUntil: "domcontentloaded" });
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
  // 文件名在 DOM 里始终是完整的（省略只发生在 CSS 层），完整名不再挂原生 title。
  await expect(page.locator('[data-testid="title-bar-file-name"]')).toHaveText(fileName);
  await expect(page.locator('[data-testid="title-bar-file-name"]')).not.toHaveAttribute("title");
}

/** 注入一个真实的更新状态形状（默认「有可用更新」） */
async function injectUpdateState(
  page: Page,
  state: "available" | "downloaded" | "installed" = "available",
): Promise<void> {
  await page.evaluate(
    (nextState) =>
      window.__MD_EDITOR_E2E__!.setUpdateStatusOverride({
        currentVersion: "0.26.0",
        latestVersion: "0.27.0",
        state: nextState,
      }),
    state,
  );
  await expect(page.locator('[data-testid="title-bar-update-action"]')).toBeVisible();
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly right: number;
  readonly bottom: number;
}

interface TitleBarMetrics {
  readonly bar: Box;
  readonly name: Box;
  readonly nameHasNativeTitle: boolean;
  readonly baseTabIndex: string | null;
  readonly baseTruncated: boolean;
  readonly extensionText: string | null;
  readonly actions: Box;
  readonly update: Box | null;
  readonly updateLabelVisible: boolean | null;
  readonly updateAriaLabel: string | null;
  readonly updateUsesNativeTitle: boolean;
  readonly metric: Box;
  readonly metricLabel: string;
}

interface HintMetrics {
  readonly text: string;
  readonly box: Box;
  readonly ariaHidden: string | null;
  /** 提示是否真的画在编辑区之上（不被后面的兄弟节点盖住） */
  readonly paintedAbove: boolean;
  /** 提示与文件名是否相交 */
  readonly overlapsFileName: boolean;
}

/** 浏览器只回传原始矩形，派生字段统一在 Node 侧算（避免在 evaluate 里定义辅助函数） */
function toBox(raw: {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}): Box {
  return {
    x: raw.x,
    y: raw.y,
    width: raw.width,
    height: raw.height,
    right: raw.x + raw.width,
    bottom: raw.y + raw.height,
  };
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
      /词|行|字符/u.test(button.textContent ?? ""),
    );
    if (!name) throw new Error("File name element is missing.");
    if (!base) throw new Error("File name base element is missing.");
    if (!actions) throw new Error("Title bar actions are missing.");
    if (!metric) throw new Error("Document metric button is missing.");

    return {
      bar: bar.getBoundingClientRect().toJSON(),
      name: name.getBoundingClientRect().toJSON(),
      nameHasNativeTitle: name.hasAttribute("title"),
      baseTabIndex: base.getAttribute("tabindex"),
      baseTruncated: base.scrollWidth > base.clientWidth + 1,
      extensionText:
        bar.querySelector('[data-testid="title-bar-file-extension"]')?.textContent ?? null,
      actions: actions.getBoundingClientRect().toJSON(),
      update: update ? update.getBoundingClientRect().toJSON() : null,
      updateLabelVisible: updateLabel ? getComputedStyle(updateLabel).display !== "none" : null,
      updateAriaLabel: update?.getAttribute("aria-label") ?? null,
      updateUsesNativeTitle: update?.hasAttribute("title") ?? false,
      metric: metric.getBoundingClientRect().toJSON(),
      metricLabel: (metric.textContent ?? "").trim(),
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

async function readHint(page: Page): Promise<HintMetrics | null> {
  const raw = await page.evaluate(() => {
    const hint = document.querySelector<HTMLElement>('[data-testid="title-bar-update-hint"]');
    if (!hint) return null;
    const rect = hint.getBoundingClientRect();
    // 标题栏文件名容器现在是与顶栏等高的 flex 盒子（h-full），它的矩形会把整条顶栏
    // 都覆盖进去，拿它判定重叠会永远命中。真正要保护的是**可见文件名**：
    // 主名（省略后的可见文本）+ 扩展名。
    const nameBoxes = [
      '[data-testid="title-bar-file-base"]',
      '[data-testid="title-bar-file-extension"]',
    ]
      .map((selector) => document.querySelector(selector)?.getBoundingClientRect())
      .filter((box): box is DOMRect => box !== undefined && box.width > 0 && box.height > 0);
    // 提示是 pointer-events-none（不能吃掉指针），elementFromPoint 会跳过它；
    // 临时打开指针事件，用它证明「提示确实画在编辑区之上」，而不是被后面的兄弟节点盖住。
    const previous = hint.style.pointerEvents;
    hint.style.pointerEvents = "auto";
    const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    hint.style.pointerEvents = previous;
    const intersects = nameBoxes.some(
      (name) =>
        !(
          rect.bottom <= name.top ||
          rect.top >= name.bottom ||
          rect.right <= name.left ||
          rect.left >= name.right
        ),
    );
    return {
      text: hint.textContent ?? "",
      box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      ariaHidden: hint.getAttribute("aria-hidden"),
      paintedAbove: hint === top || hint.contains(top),
      overlapsFileName: intersects,
    };
  });
  return raw === null ? null : { ...raw, box: toBox(raw.box) };
}

/** 断言标题与其右侧控制区之间没有像素级重叠（1px 容差吸收亚像素取整） */
async function expectNoOverlap(page: Page): Promise<TitleBarMetrics> {
  const metrics = await readTitleBar(page);
  // 标题与控制区必须相邻但不相交：右侧至少留出 8px 间距（顶栏行的 gap），不允许压住按钮。
  expect(metrics.actions.x - metrics.name.right).toBeGreaterThanOrEqual(7);
  expect(metrics.bar.right - metrics.name.right).toBeGreaterThanOrEqual(0);
  return metrics;
}

/** 断言提示可见、文案正确、不占布局、不遮文件名、画在上面、且不与原生 title 双提示 */
async function expectVisibleHint(page: Page, expectedText: string): Promise<HintMetrics> {
  const hint = await readHint(page);
  expect(hint, "expected a visible DOM hint").not.toBeNull();
  expect(hint!.text).toBe(expectedText);
  expect(hint!.ariaHidden).toBe("true");
  expect(hint!.paintedAbove).toBe(true);
  expect(hint!.overlapsFileName).toBe(false);
  // 提示挂在顶栏下方（顶栏内不再挤出任何空间）
  expect(hint!.box.y).toBeGreaterThanOrEqual(30);
  // 双提示防护：原生 title 必须不存在，否则悬停会出现两个提示
  expect((await readTitleBar(page)).updateUsesNativeTitle).toBe(false);
  return hint!;
}

test.describe("顶栏更新入口与文件名布局", () => {
  test.beforeAll(async () => {
    await mkdir(SCREENSHOT_DIR, { recursive: true });
  });

  test("常规宽度：有更新时不与文件名重叠，且位于词数左侧", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await injectUpdateState(page);

    const metrics = await expectNoOverlap(page);
    expect(metrics.update).not.toBeNull();
    // 更新入口在词数左侧（DOM 顺序与几何位置一致，不是视觉上的叠放）
    expect(metrics.update!.right).toBeLessThanOrEqual(metrics.metric.x);
    // 完整文件名在常规宽度下不需要省略
    expect(metrics.baseTruncated).toBe(false);
    expect(metrics.nameHasNativeTitle).toBe(false);
    expect(metrics.extensionText).toBe(".md");
    expect(metrics.updateLabelVisible).toBe(true);
    // 无障碍名称必须包含可见短标签「有更新」（WCAG 2.5.3 Label in Name）
    expect(metrics.updateAriaLabel).toBe("有更新，发现新版本");
    await expect(page.locator("[data-tauri-drag-region]").last()).toBeVisible();

    // 宽形态下悬停同样给出完整文案（短标签「有更新」只承担常驻显示）
    await page.locator('[data-testid="title-bar-update-action"]').hover();
    await expectVisibleHint(page, "发现新版本");

    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-1280-light.png"),
      clip: { x: 0, y: 0, width: 1280, height: 140 },
    });
  });

  test("省略宽度：文件名省略但保留 .md，可悬停/键盘查看完整名", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 800 });
    await openAppWithDocument(page, LONG_FILE_NAME);
    await injectUpdateState(page);

    const metrics = await expectNoOverlap(page);
    expect(metrics.baseTruncated).toBe(true);
    expect(metrics.extensionText).toBe(".md");
    expect(metrics.nameHasNativeTitle).toBe(false);
    // 被截断时可键盘聚焦（完整名可读），未被截断时不增加死 Tab 停靠点
    expect(metrics.baseTabIndex).toBe("0");

    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-520-light.png"),
      clip: { x: 0, y: 0, width: 520, height: 140 },
    });
  });

  test("窄窗图标：键盘聚焦显示「发现新版本」，失焦隐藏且不影响布局", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await injectUpdateState(page);

    const before = await expectNoOverlap(page);
    expect(before.updateLabelVisible).toBe(false);
    // 图标形态只占一个 24px 方块
    expect(before.update!.width).toBeLessThanOrEqual(28);
    expect(before.updateAriaLabel).toBe("有更新，发现新版本");
    // 未聚焦/未悬停时没有提示，也没有原生 title
    expect(await readHint(page)).toBeNull();
    expect(before.updateUsesNativeTitle).toBe(false);

    const updateButton = page.locator('[data-testid="title-bar-update-action"]');
    await updateButton.focus();
    await expect(updateButton).toBeFocused();
    const hint = await expectVisibleHint(page, "发现新版本");
    expect(hint.box.height).toBeGreaterThan(0);

    // 提示不占顶栏宽度：聚焦前后标题区/控制区矩形完全一致
    const after = await readTitleBar(page);
    expect(after.name).toEqual(before.name);
    expect(after.actions).toEqual(before.actions);
    expect(after.update).toEqual(before.update);

    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-520-icon-focus.png"),
      clip: { x: 0, y: 0, width: 520, height: 140 },
    });

    // 失焦隐藏
    await page.locator(".cm-content").click({ position: { x: 4, y: 4 } });
    await expect.poll(() => readHint(page)).toBeNull();

    // 悬停同样显示，指针移出后隐藏
    await updateButton.hover();
    await expectVisibleHint(page, "发现新版本");
    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-520-icon-hover.png"),
      clip: { x: 0, y: 0, width: 520, height: 140 },
    });
    await page.mouse.move(4, 320);
    await expect.poll(() => readHint(page)).toBeNull();
  });

  test("宽窄切换过程中始终不重叠（含极窄窗口）", async ({ page }) => {
    await openAppWithDocument(page, LONG_FILE_NAME);
    await injectUpdateState(page);

    for (const width of [1440, 1100, 900, 720, 640, 560, 480, 420]) {
      await page.setViewportSize({ width, height: 800 });
      const metrics = await expectNoOverlap(page);
      // 更新入口永远在词数左侧
      expect(metrics.update!.right, `width=${width}`).toBeLessThanOrEqual(metrics.metric.x);
    }
  });

  test("点击更新入口：available 走下载意图，installed 打开重启确认", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await injectUpdateState(page, "available");

    // available：点击即下载意图。e2e 里没有真实待安装包，控制层给出失败提示并回落到
    // 「可更新」——这恰好证明点击进到了 `runEditorUpdateAction`（没被标题/拖拽区吞掉）。
    await page.locator('[data-testid="title-bar-update-action"]').click();
    await expect(page.getByRole("alert")).toContainText("下载更新失败");
    await expect(page.locator('[data-testid="title-bar-update-action"]')).toBeVisible();

    // installed：状态机进入「已安装待重启」，点击打开原有确认对话框（不下载任何东西）。
    await injectUpdateState(page, "installed");
    await expect(page.locator('[data-testid="title-bar-update-action"]')).toHaveAttribute(
      "aria-label",
      "重启以更新",
    );
    await page.locator('[data-testid="title-bar-update-action"]').click();
    // Headless UI 的 Dialog 根节点本身没有盒子（内容都是 fixed），要断言面板里的内容。
    await expect(page.getByRole("heading", { name: "重启 App" })).toBeVisible();
    await expect(page.getByText("更新已安装。重启 App 后，新版本会生效。")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "重启 App" })).toHaveCount(0);
  });

  test("键盘：聚焦更新入口后回车触发同一动作（打开重启确认）", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await injectUpdateState(page, "installed");

    const updateButton = page.locator('[data-testid="title-bar-update-action"]');
    await updateButton.focus();
    await expect(updateButton).toBeFocused();
    await expectVisibleHint(page, "重启以更新");

    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "重启 App" })).toBeVisible();
    await expect(page.getByRole("button", { name: "重启 App" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "重启 App" })).toHaveCount(0);
  });

  test("词数微件：展开菜单并切换指标会真的改变顶栏标签", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await injectUpdateState(page);

    const metricButton = page.locator('[data-testid="title-bar-actions"] button', {
      hasText: "词",
    });
    const wordsLabel = (await metricButton.textContent())?.trim() ?? "";
    expect(wordsLabel).toMatch(/^\d+ 词$/u);

    await metricButton.click();
    await expect(page.getByRole("menuitem", { name: /行数/u })).toBeVisible();
    await page.getByRole("menuitem", { name: /行数/u }).click();

    const linesButton = page.locator('[data-testid="title-bar-actions"] button', {
      hasText: "行",
    });
    await expect(linesButton).toContainText("行");
    expect((await linesButton.textContent())?.trim()).toMatch(/^\d+ 行$/u);
    // 切到行数后更新入口仍在词数左侧，布局未被菜单交互打乱
    const metrics = await expectNoOverlap(page);
    expect(metrics.update!.right).toBeLessThanOrEqual(metrics.metric.x);
  });

  test("文件名被省略：聚焦/悬停弹出完整名气泡，失焦即隐藏", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 800 });
    await openAppWithDocument(page, LONG_FILE_NAME);
    await injectUpdateState(page);

    const base = page.locator('[data-testid="title-bar-file-base"]');
    const hint = page.locator('[data-testid="title-bar-file-hint"]');
    await expect(base).toHaveAttribute("tabindex", "0");
    // 未交互时没有气泡（也不会冒出原生 title）
    await expect(hint).toHaveCount(0);

    await base.focus();
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText(LONG_FILE_NAME);

    // 气泡不遮文件名、也不挂在顶栏行里（在顶栏下方）
    const placement = await page.evaluate(() => {
      const name = document
        .querySelector('[data-testid="title-bar-file-name"]')!
        .getBoundingClientRect();
      const bubble = document
        .querySelector('[data-testid="title-bar-file-hint"]')!
        .getBoundingClientRect();
      return {
        bubbleTop: bubble.top,
        intersects: !(
          bubble.bottom <= name.top ||
          bubble.top >= name.bottom ||
          bubble.right <= name.left ||
          bubble.left >= name.right
        ),
      };
    });
    expect(placement.intersects).toBe(false);
    expect(placement.bubbleTop).toBeGreaterThanOrEqual(36);

    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-520-file-name-hint.png"),
      clip: { x: 0, y: 0, width: 520, height: 160 },
    });

    await page.locator(".cm-content").click({ position: { x: 4, y: 4 } });
    await expect(hint).toHaveCount(0);

    // 悬停文件名同样显示完整名
    await page.locator('[data-testid="title-bar-file-name"]').hover();
    await expect(hint).toBeVisible();
    await page.mouse.move(4, 320);
    await expect(hint).toHaveCount(0);
  });

  test("窄窗下载中仍显示状态文案（不能被压成图标）", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await injectUpdateState(page, "downloading");

    const updateButton = page.locator('[data-testid="title-bar-update-action"]');
    const updateLabel = page.locator('[data-testid="title-bar-update-label"]');
    // 下载中是短命的状态反馈：窄窗也必须能读到，不能只剩一个图标。
    await expect(updateLabel).toBeVisible();
    await expect(updateLabel).toHaveText("下载更新中...");
    await expect(updateButton).toHaveAttribute("aria-label", "下载更新中...");
    await expect(updateButton).toBeDisabled();
    const box = await updateButton.boundingBox();
    expect(box!.width).toBeGreaterThan(28);

    // 禁用态不弹提示（状态已经写在按钮上，不需要再补一条）
    await updateButton.hover({ force: true });
    await expect(page.locator('[data-testid="title-bar-update-hint"]')).toHaveCount(0);

    // 宽文案仍然不压文件名
    const metrics = await expectNoOverlap(page);
    expect(metrics.actions.x - metrics.name.right).toBeGreaterThanOrEqual(7);

    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-520-downloading.png"),
      clip: { x: 0, y: 0, width: 520, height: 140 },
    });
  });

  test("清除注入后更新入口消失（注入 null 真的重置状态）", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await injectUpdateState(page);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setUpdateStatusOverride(null));
    await expect(page.locator('[data-testid="title-bar-update-action"]')).toHaveCount(0);

    // 状态缝可反复使用：再注入回来仍然生效（不是一次性开关）
    await injectUpdateState(page);
    await expect(page.locator('[data-testid="title-bar-update-action"]')).toBeVisible();
  });

  test("无可用更新时不出现更新入口，文件名照常占位", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME);

    await expect(page.locator('[data-testid="title-bar-update-action"]')).toHaveCount(0);
    const metrics = await expectNoOverlap(page);
    expect(metrics.baseTruncated).toBe(false);
    expect(metrics.nameHasNativeTitle).toBe(false);
  });

  test("深色主题下布局、文案与聚焦提示一致", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAppWithDocument(page, DEMO_FILE_NAME, { themeMode: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme-scheme", "dark");
    await injectUpdateState(page);

    const metrics = await expectNoOverlap(page);
    expect(metrics.updateLabelVisible).toBe(true);
    // 无障碍名称必须包含可见短标签「有更新」（WCAG 2.5.3 Label in Name）
    expect(metrics.updateAriaLabel).toBe("有更新，发现新版本");

    await page.locator('[data-testid="title-bar-update-action"]').focus();
    await expectVisibleHint(page, "发现新版本");

    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, "titlebar-update-1280-dark.png"),
      clip: { x: 0, y: 0, width: 1280, height: 140 },
    });
  });
});

test.describe("顶栏动态活动图标", () => {
  test("AI 未启用时后台活动不显示指示灯", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("md-editor-settings", JSON.stringify({ ai: { enabled: false } }));
    });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setAiActivity(true));
    await expect(page.getByTestId("title-bar-ai-activity")).toHaveCount(0);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setAiActivity(false));
  });

  test("启用 AI 后仅在后台工作时显示，并且先触发的更新在它右侧", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("md-editor-settings", JSON.stringify({ ai: { enabled: true } }));
    });
    await openAppWithDocument(page, DEMO_FILE_NAME);
    await expect(page.getByTestId("title-bar-ai-activity")).toHaveCount(0);

    await injectUpdateState(page);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setAiActivity(true));
    const indicator = page.getByTestId("title-bar-ai-activity");
    await expect(indicator).toBeVisible();
    await expect(indicator).toHaveClass(/ai-titlebar-breathe/);
    await expect(indicator).toHaveClass(/motion-reduce:animate-none/);

    const geometry = await page.evaluate(() => {
      const ai = document.querySelector('[data-testid="title-bar-ai-activity"]')!;
      const update = document.querySelector('[data-testid="title-bar-update-action"]')!;
      const metric = [...document.querySelectorAll("button")].find((button) =>
        /\d+\s*(词|words)/.test(button.textContent ?? ""),
      )!;
      return {
        ai: ai.getBoundingClientRect().toJSON(),
        update: update.getBoundingClientRect().toJSON(),
        metric: metric.getBoundingClientRect().toJSON(),
      };
    });
    // 先触发的 update 在右；后触发的 AI 插在它左边，仍在固定图标（词数）左侧。
    expect(geometry.ai.right).toBeLessThanOrEqual(geometry.update.left + 1);
    expect(geometry.update.right).toBeLessThanOrEqual(geometry.metric.left + 1);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setAiActivity(false));
    await expect(indicator).toHaveCount(0);
  });
});

test("窄窗同时出现更新与 AI 活动时仍不压住文件名", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("md-editor-settings", JSON.stringify({ ai: { enabled: true } }));
  });
  await page.setViewportSize({ width: 520, height: 800 });
  await openAppWithDocument(page, LONG_FILE_NAME);
  await injectUpdateState(page);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setAiActivity(true));

  const indicator = page.getByTestId("title-bar-ai-activity");
  await expect(indicator).toBeVisible();
  const metrics = await expectNoOverlap(page);
  expect(metrics.update).not.toBeNull();
  expect(metrics.baseTruncated).toBe(true);

  const boxes = await page.evaluate(() => {
    const ai = document.querySelector('[data-testid="title-bar-ai-activity"]')!;
    const metric = [...document.querySelectorAll("button")].find((button) =>
      /\d+\s*(词|words)/.test(button.textContent ?? ""),
    )!;
    return {
      ai: ai.getBoundingClientRect().toJSON(),
      metric: metric.getBoundingClientRect().toJSON(),
    };
  });
  expect(boxes.ai.right).toBeLessThanOrEqual(boxes.metric.left + 1);
});

test("更多操作菜单不包含 AI 入口", async ({ page }) => {
  await openAppWithDocument(page, DEMO_FILE_NAME);
  await page.getByRole("button", { name: "更多操作", exact: true }).click();

  // 先等菜单真正挂载并锁定条目数，避免面板未渲染时 [] 让「没有 AI」空转。
  await expect(page.getByRole("menuitem", { name: "关系", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem")).toHaveCount(6);
  // 按旧文案断言缺席：将来换成不带 "AI" 字样的名字加回来也会被挡住。
  await expect(page.getByRole("menuitem", { name: /语法|续写|设置/u })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "导出为 HTML", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "版本历史", exact: true })).toBeVisible();
});

/**
 * 侧栏控件与 macOS 原生交通灯对齐（DESIGN.md §4.1 / §5.1 / §5.2）。
 *
 * 根因：原生交通灯贴**窗口顶边**绘制（Retina 原始截图四组灯心 `y = 15.75pt`），而 `h-11` 顶栏是
 * `items-center`，内容居中线在 `y = 22px` —— 侧栏开关与侧栏三钮都比灯低约 6px。修法不是搬单个图标，
 * 而是让紧邻灯心的**两组容器**从顶边起只占 32px 并在组内居中（`h-8 self-start`），
 * 28px 按钮中心自然落在 16px；外层 44px 行高不动。
 *
 * 这里只证明**前端**与 16px 对齐：浏览器里的坐标不是原生灯的真实测量（原生量测见交付说明里的
 * 基线证据，本轮未重新启动原生窗口）。同时锁住 44px 行高、28px 命中框、76px 安全区与搜索条起点，
 * 防止「为了对齐而缩行/裁按钮」的次生回归。
 */

/** 对齐目标：原生灯心 Retina 实测 15.75pt，前端用整 16px */
const TRAFFIC_LIGHT_CENTER_Y = 16;
/** 外层行高（不得被本次对齐改动） */
const CHROME_ROW_HEIGHT = 44;
/** macOS 原生交通灯安全区 */
const TRAFFIC_LIGHT_SAFE_AREA = 76;
/** 采样容差 1px（亚像素布局/取整） */
const CENTER_TOLERANCE = 1;

interface ChromeMeasurement {
  readonly titleBar: Box;
  readonly titleBarPaddingLeft: number;
  readonly leftActions: Box | null;
  readonly toggle: Box;
  readonly sidebarOpen: boolean;
  readonly sidebarTopBar: Box | null;
  readonly sidebarTopBarPaddingLeft: number | null;
  readonly tools: Box | null;
  readonly toolButtons: readonly { readonly label: string; readonly box: Box }[];
  readonly searchRow: Box | null;
  readonly searchInput: Box | null;
  /** 每个被测按钮中心点的命中物；`self` 证明 28px 命中框完整且没被裁掉/遮住 */
  readonly hitTargets: readonly string[];
}

async function isSidebarOpen(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const aside = document.querySelector("aside");
    return aside !== null && aside.getBoundingClientRect().width > 100;
  });
}

async function readChromeMeasurement(page: Page): Promise<ChromeMeasurement> {
  const raw = await page.evaluate(() => {
    const toggle = document.querySelector<HTMLElement>('[data-testid="title-bar-sidebar-toggle"]');
    if (!toggle) throw new Error("Sidebar toggle is missing.");
    // 侧栏开关挂在 `leftActions` 容器里，容器直接挂顶栏：用 closest 拿到真实行，避免靠 DOM 顺序猜。
    const titleBar = toggle.closest<HTMLElement>("[data-tauri-drag-region]");
    if (!titleBar) throw new Error("Editor title bar is missing.");
    const leftActions = titleBar.querySelector<HTMLElement>(
      '[data-testid="title-bar-left-actions"]',
    );
    const topBar = document.querySelector<HTMLElement>('[data-testid="sidebar-top-bar"]');
    const tools = document.querySelector<HTMLElement>('[data-testid="sidebar-top-tools"]');
    const toolButtons = tools
      ? [...tools.querySelectorAll<HTMLButtonElement>("button")].map((button) => ({
          label: button.getAttribute("aria-label") ?? "",
          box: button.getBoundingClientRect().toJSON(),
        }))
      : [];
    const searchRow = document.querySelector<HTMLElement>('[role="search"]');
    const searchInput = searchRow?.querySelector<HTMLInputElement>("input") ?? null;
    const hitTargets = [toggle, ...(tools ? [...tools.querySelectorAll("button")] : [])].map(
      (element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return hit === element || element.contains(hit) ? "self" : (hit?.tagName ?? "none");
      },
    );

    return {
      titleBar: titleBar.getBoundingClientRect().toJSON(),
      titleBarPaddingLeft: Number.parseFloat(getComputedStyle(titleBar).paddingLeft),
      leftActions: leftActions ? leftActions.getBoundingClientRect().toJSON() : null,
      toggle: toggle.getBoundingClientRect().toJSON(),
      sidebarOpen: (() => {
        const aside = document.querySelector("aside");
        return aside !== null && aside.getBoundingClientRect().width > 100;
      })(),
      sidebarTopBar: topBar ? topBar.getBoundingClientRect().toJSON() : null,
      sidebarTopBarPaddingLeft: topBar
        ? Number.parseFloat(getComputedStyle(topBar).paddingLeft)
        : null,
      tools: tools ? tools.getBoundingClientRect().toJSON() : null,
      toolButtons,
      searchRow: searchRow ? searchRow.getBoundingClientRect().toJSON() : null,
      searchInput: searchInput ? searchInput.getBoundingClientRect().toJSON() : null,
      hitTargets,
    };
  });

  return {
    ...raw,
    titleBar: toBox(raw.titleBar),
    leftActions: raw.leftActions ? toBox(raw.leftActions) : null,
    toggle: toBox(raw.toggle),
    sidebarTopBar: raw.sidebarTopBar ? toBox(raw.sidebarTopBar) : null,
    tools: raw.tools ? toBox(raw.tools) : null,
    toolButtons: raw.toolButtons.map((button) => ({ label: button.label, box: toBox(button.box) })),
    searchRow: raw.searchRow ? toBox(raw.searchRow) : null,
    searchInput: raw.searchInput ? toBox(raw.searchInput) : null,
  };
}

/** 断言一组 28px 图标钮的中心落在交通灯水平线（16px），并给出可读的失败上下文 */
function expectCenterAligned(label: string, box: Box, where: string): void {
  const center = box.y + box.height / 2;
  expect(
    Math.abs(center - TRAFFIC_LIGHT_CENTER_Y),
    `${where} / ${label} 中心 y=${center}（期望 ${TRAFFIC_LIGHT_CENTER_Y}）`,
  ).toBeLessThanOrEqual(CENTER_TOLERANCE);
  // 28×28 命中框原样保留：不能被容器压扁或裁掉（点击区不得缩水）
  expect(box.width, `${where} / ${label} 宽度`).toBeCloseTo(28, 0);
  expect(box.height, `${where} / ${label} 高度`).toBeCloseTo(28, 0);
  // 命中框完整落在 44px 行内：没有向上/向下溢出被 overflow 裁切
  expect(box.y, `${where} / ${label} 上缘`).toBeGreaterThanOrEqual(-CENTER_TOLERANCE);
  expect(box.bottom, `${where} / ${label} 下缘`).toBeLessThanOrEqual(
    CHROME_ROW_HEIGHT + CENTER_TOLERANCE,
  );
}

async function expectTrafficLightAligned(page: Page, where: string): Promise<ChromeMeasurement> {
  const metrics = await readChromeMeasurement(page);

  // 1) 外层行高不变：44px
  expect(metrics.titleBar.height, `${where} / 主顶栏高度`).toBeCloseTo(CHROME_ROW_HEIGHT, 0);

  // 2) 主顶栏侧栏开关（展开/收起同一颗按钮）
  expectCenterAligned("侧栏开关", metrics.toggle, where);
  expect(metrics.leftActions, `${where} / leftActions 容器缺失`).not.toBeNull();
  // 容器自身是「从顶边开始的 32px」：高度 32、上缘与 44px 行顶边齐平
  expect(metrics.leftActions!.height, `${where} / leftActions 高度`).toBeCloseTo(32, 0);
  expect(
    Math.abs(metrics.leftActions!.y - metrics.titleBar.y),
    `${where} / leftActions 顶边`,
  ).toBeLessThanOrEqual(CENTER_TOLERANCE);
  // 窄窗展开时侧栏是可覆盖顶栏的抽屉，开关在它下面（几何仍要 16px，命中不在这里验）
  const toggleCoveredByDrawer = metrics.sidebarOpen && (page.viewportSize()?.width ?? 0) < 960;
  if (!toggleCoveredByDrawer) {
    expect(metrics.hitTargets[0], `${where} / 侧栏开关命中`).toBe("self");
  }

  if (metrics.sidebarOpen) {
    // 3) 侧栏顶行整组（文件 / 大纲 / 分隔 / 搜索）同一对齐
    expect(metrics.sidebarTopBar, `${where} / 侧栏顶行缺失`).not.toBeNull();
    expect(metrics.sidebarTopBar!.height, `${where} / 侧栏顶行高度`).toBeCloseTo(
      CHROME_ROW_HEIGHT,
      0,
    );
    expect(metrics.sidebarTopBarPaddingLeft, `${where} / 侧栏交通灯安全区`).toBeCloseTo(
      TRAFFIC_LIGHT_SAFE_AREA,
      0,
    );
    expect(metrics.tools!.height, `${where} / 侧栏工具组高度`).toBeCloseTo(32, 0);
    expect(
      Math.abs(metrics.tools!.y - metrics.sidebarTopBar!.y),
      `${where} / 侧栏工具组顶边`,
    ).toBeLessThanOrEqual(CENTER_TOLERANCE);
    // 第三个钮的可访问名会随搜索条开关在「搜索文件 / 关闭文件搜索」间切换，故只锁前两颗
    expect(metrics.toolButtons.slice(0, 2).map((button) => button.label)).toEqual(["文件", "大纲"]);
    expect(metrics.toolButtons[2]?.label ?? "").toMatch(/搜索/u);
    expect(metrics.toolButtons).toHaveLength(3);
    for (const button of metrics.toolButtons) {
      expectCenterAligned(button.label, button.box, where);
    }
    // 命中框未被裁切/覆盖（顶栏 drag region 不能吃掉按钮的点击）
    for (const hit of metrics.hitTargets.slice(1)) {
      expect(hit, `${where} / 侧栏工具钮命中`).toBe("self");
    }
  } else {
    // 收起态：主顶栏预留 76px 灯区，开关是第一个子元素
    expect(metrics.titleBarPaddingLeft, `${where} / 主顶栏交通灯安全区`).toBeCloseTo(
      TRAFFIC_LIGHT_SAFE_AREA,
      0,
    );
  }

  // 4) 搜索条起点仍在 44px 顶行正下方，内部栅格没有被这次对齐挪动
  if (metrics.searchRow && metrics.searchInput && metrics.sidebarTopBar) {
    expect(
      Math.abs(metrics.searchRow.y - metrics.sidebarTopBar.bottom),
      `${where} / 搜索条起点 y=${metrics.searchRow.y}（顶行底 ${metrics.sidebarTopBar.bottom}）`,
    ).toBeLessThanOrEqual(CENTER_TOLERANCE);
    // 12px 行内边距 + 16px 放大镜列 + 8px 间隙
    expect(
      Math.abs(metrics.searchInput.x - metrics.searchRow.x - 36),
      `${where} / 搜索输入起点`,
    ).toBeLessThanOrEqual(CENTER_TOLERANCE);
  }

  return metrics;
}

/** 切换侧栏可见性（窄窗下侧栏是可覆盖顶栏的抽屉，需点抽屉外遮罩关闭） */
async function setSidebarOpen(page: Page, open: boolean): Promise<void> {
  if ((await isSidebarOpen(page)) === open) {
    return;
  }
  if (open) {
    await page.getByTestId("title-bar-sidebar-toggle").click();
  } else {
    const viewport = page.viewportSize()!;
    if (viewport.width < 960) {
      // 抽屉盖住了主顶栏开关：点抽屉右侧的遮罩关闭（避开抽屉本体）
      await page
        .locator('button[aria-label="关闭侧栏"]')
        .click({ position: { x: viewport.width - 40, y: viewport.height - 80 } });
    } else {
      await page.getByTestId("title-bar-sidebar-toggle").click();
    }
  }
  await expect.poll(() => isSidebarOpen(page)).toBe(open);
  // 侧栏宽度过渡 260ms：等它落定再量，否则量到的是动画中间帧
  await page.waitForTimeout(320);
}

test.describe("侧栏控件与原生交通灯对齐", () => {
  // 同时覆盖宣纸（浅色）与炭焙（深色）：对齐是纯几何，但 DESIGN.md §7 自检清单要求两套主题都核。
  for (const variant of [
    { width: 1280, height: 720, themeMode: "light" as const },
    { width: 1280, height: 720, themeMode: "dark" as const },
    { width: 760, height: 520, themeMode: "light" as const },
  ]) {
    test(`${variant.width}×${variant.height} ${variant.themeMode}：展开/收起、文件/大纲/搜索中心在 16px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: variant.width, height: variant.height });
      await openAppWithDocument(page, DEMO_FILE_NAME, { themeMode: variant.themeMode });
      await expect(page.locator("html")).toHaveAttribute("data-theme-scheme", variant.themeMode);
      const where = `${variant.width}x${variant.height} ${variant.themeMode}`;

      // 侧栏可见态（1280 默认展开；760 默认收起 → 先打开）
      await setSidebarOpen(page, true);
      await expectTrafficLightAligned(page, `${where} 展开`);

      // 真点一下文件 / 大纲：切换仍在 44px 一颗颗可点的命中框里
      const tools = page.getByTestId("sidebar-top-tools");
      await tools.getByRole("button", { name: "大纲", exact: true }).click();
      await expect(page.locator("aside")).toHaveAttribute("aria-label", "大纲目录");
      await tools.getByRole("button", { name: "文件", exact: true }).click();
      await expect(page.locator("aside")).toHaveAttribute("aria-label", "文件树");

      // 真点一下搜索：输入行从 44px 顶行下方展开并聚焦（对齐后没有被挤走或压住）
      await tools.getByRole("button", { name: "搜索文件", exact: true }).click();
      const searchInput = page.getByRole("search").locator("input");
      await expect(searchInput).toBeFocused();
      await searchInput.fill("demo");
      await expect(searchInput).toHaveValue("demo");
      await expectTrafficLightAligned(page, `${where} 展开+搜索`);

      // 收起态：同一颗开关的中心不变，安全区仍在
      await page.getByRole("search").locator("input").press("Escape");
      await setSidebarOpen(page, false);
      await expectTrafficLightAligned(page, `${where} 收起`);

      // 收起后再点一次展开（真实点击路径，而不是只做几何）
      await page.getByTestId("title-bar-sidebar-toggle").click();
      await expect.poll(() => isSidebarOpen(page)).toBe(true);
      await page.waitForTimeout(320);
      await expectTrafficLightAligned(page, `${where} 再次展开`);
    });
  }
});
