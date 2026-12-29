/**
 * @file settings-ai-mcp.spec.ts
 * @description AI 设置页渐进式披露双卡 + 本地 MCP 独立分组（浏览器 e2e 环境）。
 *
 * 覆盖：
 * - 默认全关：AI 引擎两张卡 + 本地 MCP 连接沉底；能力区与引擎详情折叠；
 * - 0 → 1 点亮云端卡：协议只含 openai / anthropic / google，快捷键预设与字段分行，
 *   触发跨层液态光晕钩子（`data-ai-beam-state`）；
 * - 1 → 2 点亮本地卡：卡片内轻量呼应、运行时段、三档单选模型格与写作偏好入口；
 * - 关闭态「清理本地数据」确认框与清理完成 Toast（e2e 查询参数注入本地画像数据）；
 * - 本地 MCP 开关与 AI 完全解耦，并随保存持久化。
 */
import { expect, test, type Page } from "@playwright/test";

const SETTINGS_URL = "/?window=settings";
const AI_TAB = "AI";
const AI_SECTION_TITLE = "AI 设置";
const MCP_STOPPED_HINT = "本地 MCP 连接尚未启动";

async function openAiTab(page: Page, url = SETTINGS_URL) {
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: AI_TAB, exact: true }).click();
  await expect(page.getByRole("heading", { name: AI_SECTION_TITLE, exact: true })).toBeVisible();
}

/** 收集真实应用错误（忽略外部 CDN 字体在离线测试环境的资源 404）。 */
function collectBrowserErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const url = message.location().url ?? "";
    if (url.includes("cdn.jsdelivr.net")) return;
    errors.push(`console.error: ${message.text()}`);
  });
  return errors;
}

async function waitForEngineReveal(page: Page, engine: "cloud" | "local") {
  await expect
    .poll(async () =>
      page
        .locator(`[data-ai-engine-card="${engine}"] [data-state="open"]`)
        .evaluate((element) => Math.round(element.getBoundingClientRect().height)),
    )
    .toBeGreaterThan(120);
}

/**
 * 在点击触发前安装 style 变更观察器：慢速 CI 下 Playwright 的断言往返可能耗尽 1.24s 波纹，
 * 直接轮询当前 style.filter 会错过短窗口；观察器记录波纹期间是否曾挂载 ai-beam-refraction。
 */
async function installRefractionFilterObserver(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = document.querySelector<HTMLElement>("[data-ai-refraction-target]");
    if (!target) throw new Error("missing refraction target");
    const state = { seen: target.style.filter.includes("ai-beam-refraction") };
    const observer = new MutationObserver(() => {
      if (target.style.filter.includes("ai-beam-refraction")) state.seen = true;
    });
    observer.observe(target, { attributes: true, attributeFilter: ["style"] });
    const holder = window as Window & {
      __mdEditorBeamFilterSeen?: { seen: boolean };
      __mdEditorBeamFilterObserver?: MutationObserver;
    };
    holder.__mdEditorBeamFilterSeen = state;
    holder.__mdEditorBeamFilterObserver = observer;
  });
}

function hasSeenRefractionFilter(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const holder = window as Window & {
      __mdEditorBeamFilterSeen?: { seen: boolean };
    };
    return holder.__mdEditorBeamFilterSeen?.seen === true;
  });
}

/**
 * 标题栏与光晕层都从窗口 y=0 开始：验证标题栏落在折射目标内、激活后的光晕层与目标像素级同尺寸。
 * 用于独立设置窗与主窗内嵌设置降级两条渲染路径。
 */
async function expectSettingsTitleBarCoverage(page: Page, expectRunningBeam: boolean) {
  const layout = await page.evaluate(() => {
    const target = document.querySelector<HTMLElement>("[data-ai-refraction-target]");
    if (!target) throw new Error("missing refraction target");
    const dragRegions = [...document.querySelectorAll<HTMLElement>("[data-tauri-drag-region]")];
    const titleBar = dragRegions.find((element) => {
      const rect = element.getBoundingClientRect();
      return rect.height >= 40 && rect.top >= 0 && rect.top <= 1;
    });
    if (!titleBar) throw new Error("missing visible macOS overlay title bar");
    const running = document.querySelector<HTMLElement>('[data-ai-beam-state="running"]');
    const targetRect = target.getBoundingClientRect();
    const titleBarRect = titleBar.getBoundingClientRect();
    const runningRect = running?.getBoundingClientRect() ?? null;
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      target: {
        top: targetRect.top,
        left: targetRect.left,
        width: targetRect.width,
        height: targetRect.height,
        bottom: targetRect.bottom,
      },
      titleBar: {
        top: titleBarRect.top,
        height: titleBarRect.height,
        bottom: titleBarRect.bottom,
        insideTarget: target.contains(titleBar),
      },
      running: runningRect
        ? {
            top: runningRect.top,
            left: runningRect.left,
            width: runningRect.width,
            height: runningRect.height,
            bottom: runningRect.bottom,
            insideTarget: target.contains(running),
            sharesParent: running.parentElement === target.parentElement,
          }
        : null,
    };
  });

  expect(layout.target.top, "折射目标必须从窗口 y=0 开始").toBe(0);
  expect(layout.target.left, "折射目标必须铺满窗口宽度").toBe(0);
  expect(
    Math.abs(layout.target.width - layout.innerWidth),
    "折射目标宽度应等于视口",
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(layout.target.height - layout.innerHeight),
    "折射目标高度应覆盖整个视口（含标题栏）",
  ).toBeLessThanOrEqual(1);
  expect(layout.titleBar.insideTarget, "标题栏必须位于折射目标内部").toBe(true);
  expect(layout.titleBar.top, "标题栏必须从窗口 y=0 开始").toBe(0);
  expect(layout.titleBar.height).toBeGreaterThanOrEqual(40);
  expect(layout.target.height).toBeGreaterThanOrEqual(layout.titleBar.height + 100);
  if (expectRunningBeam) {
    expect(layout.running, "应存在 running 光晕覆盖层").not.toBeNull();
    const running = layout.running!;
    expect(running.top, "光晕层必须覆盖标题栏/从 y=0 开始").toBe(0);
    expect(running.left).toBe(0);
    expect(
      Math.abs(running.width - layout.target.width),
      "光晕层宽度应与目标一致",
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(running.height - layout.target.height),
      "光晕层高度应与目标一致（覆盖标题栏到窗口底边）",
    ).toBeLessThanOrEqual(1);
    expect(running.insideTarget, "光晕覆盖层不应位于折射目标内部").toBe(false);
    expect(running.sharesParent, "光晕层与折射目标应共享同尺寸 relative 祖先").toBe(true);
  }
}

test.describe("settings: progressive AI engines", () => {
  test("S-AI-1: defaults to both engines off with collapsed disclosure and expands cloud card with 0 → 1 beam hook", async ({
    page,
  }) => {
    const errors = collectBrowserErrors(page);
    await openAiTab(page);

    await expect(page.getByRole("heading", { name: "AI 引擎", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "本地 MCP 连接", exact: true })).toBeVisible();
    await expect(page.getByTestId("ai-cloud-toggle")).not.toBeChecked();
    await expect(page.getByTestId("ai-local-toggle")).not.toBeChecked();

    // 默认全部折叠：协议字段与能力分组不可见。
    await expect(page.getByRole("combobox", { name: "协议规范" })).toBeHidden();
    await expect(page.getByRole("heading", { name: "写作能力", exact: true })).toBeHidden();
    await expect(page.getByTestId("local-ai-first-install-hint")).toBeVisible();

    await installRefractionFilterObserver(page);
    await page.getByTestId("ai-cloud-toggle").check();
    await expect(page.getByTestId("ai-cloud-toggle")).toBeChecked();
    // 先验证短生命周期的 running/filter（full 2.82s、filter 1.24s），再做字段/布局断言，避免慢 CI 错过窗口。
    // 0 → 1 触发顶层全屏光晕组件（e2e 中无跨窗 Tauri，但本地光晕必须启动）。
    await expect(page.locator('[data-ai-beam-state="running"]').first()).toBeVisible({
      timeout: 4000,
    });
    await expectSettingsTitleBarCoverage(page, true);
    const refractionTarget = page.locator("[data-ai-refraction-target]").first();
    await expect.poll(() => hasSeenRefractionFilter(page), { timeout: 3000 }).toBe(true);
    // 光晕覆盖层与内容层外轮廓保持对齐，窗口外轮廓不被折射滤镜拉歪。
    const beamBox = await page.evaluate(() => {
      const target = document.querySelector("[data-ai-refraction-target]");
      const overlay = target?.parentElement?.querySelector(":scope > [data-ai-beam-state]");
      if (!target || !overlay) return null;
      const targetRect = target.getBoundingClientRect();
      const overlayRect = overlay.getBoundingClientRect();
      return {
        dx: Math.abs(targetRect.left - overlayRect.left),
        dy: Math.abs(targetRect.top - overlayRect.top),
        dw: Math.abs(targetRect.width - overlayRect.width),
        dh: Math.abs(targetRect.height - overlayRect.height),
      };
    });
    expect(beamBox).not.toBeNull();
    expect(beamBox!.dx).toBeLessThanOrEqual(1.5);
    expect(beamBox!.dy).toBeLessThanOrEqual(1.5);
    expect(beamBox!.dw).toBeLessThanOrEqual(1.5);
    expect(beamBox!.dh).toBeLessThanOrEqual(1.5);

    await waitForEngineReveal(page, "cloud");

    const cloudCard = page.locator('[data-ai-engine-card="cloud"]');
    const protocol = cloudCard.getByRole("combobox", { name: "协议规范" });
    await expect(protocol).toBeVisible();
    const optionValues = await protocol
      .locator("option")
      .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
    expect(optionValues).toEqual(["openai", "anthropic", "google"]);
    await expect(protocol.locator("option", { hasText: "本地模型" })).toHaveCount(0);

    const presetLabel = cloudCard.getByText("快速预设", { exact: true });
    await expect(presetLabel).toBeVisible();
    await expect(presetLabel).toHaveClass(/shrink-0/);
    await expect(presetLabel).toHaveClass(/whitespace-nowrap/);
    const presetMetrics = await presetLabel.evaluate((element) => ({
      whiteSpace: getComputedStyle(element).whiteSpace,
      height: Math.round(element.getBoundingClientRect().height),
    }));
    expect(presetMetrics.whiteSpace).toBe("nowrap");
    expect(presetMetrics.height).toBeLessThanOrEqual(24);

    const endpointInput = cloudCard.getByLabel("Endpoint");
    const modelInput = cloudCard.getByLabel("Model");
    const apiKeyInput = cloudCard.getByLabel("API Key");
    await expect(endpointInput).toBeVisible();
    await expect(modelInput).toBeVisible();
    await expect(apiKeyInput).toBeVisible();
    const endpointBox = await endpointInput.boundingBox();
    const modelBox = await modelInput.boundingBox();
    const apiKeyBox = await apiKeyInput.boundingBox();
    expect(modelBox!.y).toBeGreaterThan(endpointBox!.y + 20);
    expect(apiKeyBox!.y).toBeGreaterThan(modelBox!.y + 20);
    for (const box of [endpointBox!, modelBox!, apiKeyBox!]) {
      expect(box.width).toBeGreaterThanOrEqual(200);
      expect(box.width).toBeLessThanOrEqual(222);
      expect(box.height).toBeGreaterThanOrEqual(30);
    }

    // 能力分组随首个引擎平滑披露，说明文案为纯云端版本。
    await expect(page.getByRole("heading", { name: "写作能力", exact: true })).toBeVisible();
    await expect(
      page.getByText("允许输入停顿时自动向云端发起建议与文档上下文提炼。"),
    ).toBeVisible();
    await expect(page.getByTestId("ai-feature-auto-suggest")).not.toBeChecked();

    // 全屏光束结束后回到 idle（组件卸载）且目标容器 filter 彻底清空。
    await expect(page.locator('[data-ai-beam-state="running"]')).toHaveCount(0, {
      timeout: 5000,
    });
    await expect
      .poll(() => refractionTarget.evaluate((element) => (element as HTMLElement).style.filter))
      .toBe("");

    // 1 → 2 点亮本地卡：卡片内出现轻量呼应且进入混合模式文案。
    await page.getByTestId("ai-local-toggle").check();
    await waitForEngineReveal(page, "local");
    await expect(
      page.locator('[data-ai-engine-card="local"] [data-ai-beam-state]'),
    ).toHaveAttribute("data-ai-beam-state", "running", { timeout: 3000 });
    await expect(page.getByText("混合模式：续写与语法修复走云端")).toBeVisible();
    await expect(page.getByText("输入停顿时自动向云端发起纠错或续写建议")).toBeVisible();
    await expect(
      page.locator('[data-ai-engine-card="local"] [data-ai-beam-state]'),
    ).toHaveAttribute("data-ai-beam-state", "idle", { timeout: 4000 });

    // 本地卡三段内容与三档单选模型格。
    await expect(page.locator("#local-ai-runtime-card")).toBeVisible();
    await expect(page.locator("#local-ai-runtime-card")).toContainText("download.jiaqi.im");
    const modelGrid = page.getByRole("radiogroup", { name: "选择模型" });
    await expect(modelGrid.getByRole("radio")).toHaveCount(3);
    await expect(modelGrid.locator('input[type="checkbox"]')).toHaveCount(0);
    const bottomBars = await page.evaluate(() =>
      [...document.querySelectorAll("[data-model-card]")].map((card) => {
        const bar = card.lastElementChild;
        return {
          model: card.getAttribute("data-model-card"),
          whiteSpace: bar ? getComputedStyle(bar).whiteSpace : "",
          height: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
          scrollWidth: bar?.scrollWidth ?? 0,
          clientWidth: bar?.clientWidth ?? 0,
        };
      }),
    );
    expect(bottomBars).toHaveLength(3);
    for (const bar of bottomBars) {
      expect(bar.whiteSpace, `${bar.model} 状态栏应 nowrap`).toBe("nowrap");
      expect(bar.height, `${bar.model} 状态栏高度`).toBeLessThanOrEqual(40);
      expect(bar.scrollWidth, `${bar.model} 状态栏溢出`).toBeLessThanOrEqual(bar.clientWidth + 1);
    }
    await expect(page.getByRole("heading", { name: "写作偏好", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("ai-style-learning-toggle")).toBeVisible();

    // 全部关闭：能力分组收回，取消令牌触发光晕柔和淡出。
    await page.getByTestId("ai-cloud-toggle").uncheck();
    await expect(
      page.getByText("允许输入停顿时使用本地模型自动给出建议，全程离线。"),
    ).toBeVisible();
    await page.getByTestId("ai-local-toggle").uncheck();
    await expect(page.getByRole("heading", { name: "写作能力", exact: true })).toBeHidden();
    await expect(page.getByTestId("ai-local-toggle")).not.toBeChecked();
    expect(errors).toEqual([]);
  });

  test("S-AI-2: expanded local card keeps runtime card anchor and style entry inside the card", async ({
    page,
  }) => {
    await openAiTab(page);
    await page.getByTestId("ai-local-toggle").check();

    const localCard = page.locator('[data-ai-engine-card="local"]');
    await expect(localCard.locator("#local-ai-runtime-card")).toBeVisible();
    await expect(localCard.getByRole("button", { name: "下载运行时" })).toBeVisible();
    await expect(localCard.getByText("选择模型", { exact: false })).toBeVisible();
    await expect(localCard.getByTestId("ai-style-learning-toggle")).toBeVisible();
    await expect(localCard.getByTestId("ai-style-learning-reveal")).toHaveAttribute(
      "data-state",
      "closed",
    );

    await page.getByTestId("ai-style-learning-toggle").check();
    await expect(localCard.getByTestId("ai-style-learning-reveal")).toHaveAttribute(
      "data-state",
      "open",
    );
    await expect(localCard.getByTestId("style-summary")).toBeVisible();
    await expect(localCard.getByText("已学习 0 篇文档")).toBeVisible();
    await localCard.getByRole("button", { name: "管理偏好" }).click();
    await expect(localCard.getByRole("button", { name: "管理偏好" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  test("S-AI-4: fully expanded AI settings stay within viewport in paper light and charcoal dark", async ({
    page,
  }) => {
    const errors = collectBrowserErrors(page);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await openAiTab(page);
      await page.getByTestId("ai-cloud-toggle").check();
      await expect(page.locator('[data-ai-beam-state="running"]').first()).toBeVisible({
        timeout: 4000,
      });
      await expectSettingsTitleBarCoverage(page, true);
      await page.getByTestId("ai-local-toggle").check();
      await waitForEngineReveal(page, "local");
      await page.getByTestId("ai-style-learning-toggle").check();
      await page.getByRole("button", { name: "管理偏好" }).click();

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `${colorScheme} 横向溢出`).toBeLessThanOrEqual(0);
      const scheme = await page.evaluate(() => document.documentElement.dataset.themeScheme);
      expect(scheme).toBe(colorScheme);

      await expect(page.locator('[data-ai-beam-state="running"]')).toHaveCount(0, {
        timeout: 5000,
      });
      await expect
        .poll(() =>
          page
            .locator("[data-ai-refraction-target]")
            .first()
            .evaluate((element) => (element as HTMLElement).style.filter),
        )
        .toBe("");
    }
    expect(errors).toEqual([]);
  });

  test("S-AI-5: embedded settings surface keeps title bar inside refraction target and beam from y=0", async ({
    page,
  }) => {
    const errors = collectBrowserErrors(page);
    await page.goto("/");
    await expect(page.locator("#welcome-title")).toBeVisible();
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await expect(page.getByRole("tablist", { name: "设置" })).toBeVisible();
    await page.getByRole("tab", { name: AI_TAB, exact: true }).click();
    await expect(page.getByRole("heading", { name: AI_SECTION_TITLE, exact: true })).toBeVisible();
    await expectSettingsTitleBarCoverage(page, false);

    await page.getByTestId("ai-cloud-toggle").check();
    await expect(page.locator('[data-ai-beam-state="running"]').first()).toBeVisible({
      timeout: 4000,
    });
    await expectSettingsTitleBarCoverage(page, true);
    await expect(page.locator('[data-ai-beam-state="running"]')).toHaveCount(0, {
      timeout: 5000,
    });
    const target = page.locator("[data-ai-refraction-target]").first();
    await expect
      .poll(() => target.evaluate((element) => (element as HTMLElement).style.filter))
      .toBe("");
    expect(errors).toEqual([]);
  });

  test("S-AI-3: closed-state cleanup bar opens destructive confirm and shows done toast", async ({
    page,
  }) => {
    await openAiTab(page, `${SETTINGS_URL}&localData=1`);
    const cleanup = page.getByTestId("local-ai-data-cleanup");
    await expect(cleanup).toBeVisible();
    await expect(cleanup).toContainText("本地已保存运行时、模型或写作画像数据");

    await cleanup.getByRole("button", { name: "清理本地数据" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("清理本地 AI 数据？")).toBeVisible();
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog.getByText("清理本地 AI 数据？")).toBeHidden();
    await cleanup.getByRole("button", { name: "清理本地数据" }).click();
    await dialog.getByRole("button", { name: "确认清理" }).click();

    await expect(page.locator("[data-toast]").first()).toContainText("已清理本地 AI 数据");
    await expect(page.getByTestId("local-ai-data-cleanup-reveal")).toHaveAttribute(
      "data-state",
      "closed",
    );
  });
});

test.describe("settings: local MCP connection inside AI settings", () => {
  test("S-MCP-1: standalone local-connection entry is gone, MCP stays decoupled from AI switches", async ({
    page,
  }) => {
    await openAiTab(page);

    const tabList = page.getByRole("tablist", { name: "设置" });
    await expect(tabList.getByRole("tab")).toHaveCount(7);
    await expect(page.getByRole("tab", { name: "本地连接", exact: true })).toHaveCount(0);
    await expect(page.getByText("本地连接", { exact: true })).toHaveCount(0);

    const mcpToggle = page.getByTestId("mcp-bridge-toggle");
    await expect(mcpToggle).not.toBeChecked();
    await expect(page.getByTestId("mcp-bridge-connection-status")).toHaveCount(0);

    await mcpToggle.check();
    await expect(page.getByTestId("mcp-bridge-connection-status")).toContainText(MCP_STOPPED_HINT);
    await expect(mcpToggle).toBeChecked();

    // 打开云端 AI 不影响本地 MCP 开关。
    await page.getByTestId("ai-cloud-toggle").check();
    await expect(mcpToggle).toBeChecked();
    await page.getByTestId("ai-cloud-toggle").uncheck();
    await expect(mcpToggle).toBeChecked();
  });

  test("S-MCP-2: AI cloud switch and MCP switch are saved together and survive a reload", async ({
    page,
  }) => {
    await openAiTab(page);

    const cloudToggle = page.getByTestId("ai-cloud-toggle");
    const mcpToggle = page.getByTestId("mcp-bridge-toggle");
    await expect(cloudToggle).not.toBeChecked();
    await expect(mcpToggle).not.toBeChecked();

    await cloudToggle.check();
    await mcpToggle.check();

    const savedToast = page.locator("[data-toast]").filter({ hasText: /^设置已保存。$/u });
    await expect(savedToast).toHaveCount(0);
    const settingsKey = "md-editor-settings";
    // Hold the real browser lock so the save stays pending until the test releases it.
    await page.evaluate((key) => {
      void navigator.locks.request(
        key,
        () =>
          new Promise<void>((release) => {
            window.addEventListener("test-release-settings-lock", () => release(), { once: true });
          }),
      );
    }, settingsKey);
    const hasSettingsLock = (state: "held" | "pending") =>
      page.evaluate(
        async ({ key, status }) =>
          (await navigator.locks.query())[status]?.some(({ name }) => name === key) ?? false,
        { key: settingsKey, status: state },
      );
    const readPersistedSettings = () =>
      page.evaluate((key) => localStorage.getItem(key), settingsKey);
    await expect.poll(() => hasSettingsLock("held")).toBe(true);
    const before = await readPersistedSettings();
    try {
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect.poll(() => hasSettingsLock("pending")).toBe(true);
      await expect(savedToast).toHaveCount(0);
      expect(await readPersistedSettings()).toBe(before);
    } finally {
      await page.evaluate(() => window.dispatchEvent(new Event("test-release-settings-lock")));
    }
    await expect(savedToast.first()).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeVisible();
    await page.getByRole("tab", { name: AI_TAB, exact: true }).click();

    await expect(page.getByTestId("ai-cloud-toggle")).toBeChecked();
    await expect(page.getByTestId("ai-local-toggle")).not.toBeChecked();
    await expect(page.getByRole("combobox", { name: "协议规范" })).toBeVisible();
    await expect(page.getByTestId("mcp-bridge-toggle")).toBeChecked();
    await expect(page.getByTestId("mcp-bridge-connection-status")).toContainText(MCP_STOPPED_HINT);
  });
});
