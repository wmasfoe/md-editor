/**
 * 顶栏未保存红点与主编辑窗口 40px 壳层回归。
 *
 * 契约：
 * 1. 主编辑窗口顶栏与侧栏顶行同步 40px，overlay inset 为 40px；
 * 2. 文件名前红点仅在 snapshot.isDirty 时显示（已落盘无改动文件不显示）；
 * 3. 编辑出现；撤销回已保存内容消失；保存成功且无更新改动消失；
 *    保存失败 / 不确定 / 保存期间又有新编辑时保持显示；切换文件按新文档状态刷新；
 * 4. 红点在文件名之前，带点/不带点时标题组都保持在标题轨道内居中。
 */
import { expect, test, type Page } from "@playwright/test";
import {
  MAIN_EDITOR_TITLE_BAR_HEIGHT_PX,
  STANDARD_TITLE_BAR_HEIGHT_PX,
} from "../src/app/window-chrome-metrics";

const UNDO_KEY = process.platform === "darwin" ? "Meta+z" : ["Control", "z"].join("+");
const DOC_END_KEY = process.platform === "darwin" ? "Meta+End" : "Control+End";
const DOT = '[data-testid="title-bar-dirty-dot"]';
const DIRTY_MARK = '[data-testid="title-bar-dirty-mark"]';
const MAIN_TITLE_BAR = "section[aria-label] > div[data-tauri-drag-region]";
const SETTINGS_TITLE_BAR = "[data-ai-refraction-target] > div[data-tauri-drag-region]";
const ABOUT_TITLE_BAR = "main > div[data-tauri-drag-region]";

async function openSavedDocument(page: Page, markdown: string, path: string): Promise<void> {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#welcome-title")).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__))).toBe(true);
  await page.evaluate(
    ({ markdown: content, path: targetPath }) => {
      window.__MD_EDITOR_E2E__!.replaceDocument(content, targetPath);
    },
    { markdown, path },
  );
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await expect.poll(() => snapshotIsDirty(page)).toBe(false);
}

async function snapshotIsDirty(page: Page): Promise<boolean> {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.isDirty);
}

async function snapshot(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot);
}

async function typeDirtyEdit(page: Page, text: string): Promise<void> {
  const content = page.locator(".cm-content");
  await content.click();
  // macOS 的 CodeMirror 文档尾绑定是 Mod-End（Meta+End），其它平台才用 Control+End。
  await content.press(DOC_END_KEY);
  await content.type(text);
  await expect.poll(() => snapshotIsDirty(page)).toBe(true);
  await expect.poll(async () => (await snapshot(page)).markdown.endsWith(text)).toBe(true);
}

async function readTitleBar(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        height: rect.height,
        top: rect.top,
        className: element.className,
      };
    });
}

async function readTitleLayout(page: Page) {
  return page.evaluate(() => {
    const title = document.querySelector<HTMLElement>("[data-sidebar-flip-title]")!;
    const base = document.querySelector<HTMLElement>('[data-testid="title-bar-file-base"]')!;
    const ext = document.querySelector<HTMLElement>('[data-testid="title-bar-file-extension"]')!;
    const dirty = document.querySelector<HTMLElement>('[data-testid="title-bar-dirty-dot"]');
    const star = document.querySelector<HTMLElement>('[data-testid="title-bar-dirty-mark"]');
    const titleRect = title.getBoundingClientRect();
    const textRects = [base, ext, star]
      .filter((el): el is HTMLElement => Boolean(el))
      .map((el) => el.getBoundingClientRect());
    const left = Math.min(
      ...textRects.map((r) => r.left),
      ...(dirty ? [dirty.getBoundingClientRect().left] : []),
    );
    const right = Math.max(
      ...textRects.map((r) => r.right),
      ...(dirty ? [dirty.getBoundingClientRect().right] : []),
    );
    const dotRect = dirty?.getBoundingClientRect() ?? null;
    const baseRect = base.getBoundingClientRect();
    return {
      hasDot: Boolean(dirty),
      dotRect: dotRect
        ? {
            left: Math.round(dotRect.left * 100) / 100,
            right: Math.round(dotRect.right * 100) / 100,
            width: Math.round(dotRect.width * 100) / 100,
            height: Math.round(dotRect.height * 100) / 100,
          }
        : null,
      baseRect: {
        left: Math.round(baseRect.left * 100) / 100,
        right: Math.round(baseRect.right * 100) / 100,
      },
      dotFileNameGap: dotRect ? Math.round((baseRect.left - dotRect.right) * 100) / 100 : null,
      groupCenter: Math.round(((left + right) / 2) * 100) / 100,
      trackCenter: Math.round(((titleRect.left + titleRect.right) / 2) * 100) / 100,
      centerOffset:
        Math.round(((left + right) / 2 - (titleRect.left + titleRect.right) / 2) * 100) / 100,
    };
  });
}

test.describe("主编辑顶栏 40px 与未保存红点", () => {
  test("40px 主顶栏/侧栏顶行同步，overlay inset 40，干净文件无红点且标题居中", async ({ page }) => {
    await openSavedDocument(page, "# 已保存\n\n正文\n", "/fixtures/saved-clean.md");
    const geometry = await page.evaluate(() => {
      const bar = document.querySelector("section[aria-label] > div[data-tauri-drag-region]")!;
      const side = document.querySelector('[data-testid="sidebar-top-bar"]')!;
      return {
        barHeight: bar.getBoundingClientRect().height,
        sideTopHeight: side.getBoundingClientRect().height,
        overlayInset: document.documentElement.style.getPropertyValue("--editor-overlay-top-inset"),
      };
    });
    expect(geometry).toEqual({
      barHeight: MAIN_EDITOR_TITLE_BAR_HEIGHT_PX,
      sideTopHeight: MAIN_EDITOR_TITLE_BAR_HEIGHT_PX,
      overlayInset: `${MAIN_EDITOR_TITLE_BAR_HEIGHT_PX}px`,
    });

    await expect(page.locator(DOT)).toHaveCount(0);
    await expect(page.locator(DIRTY_MARK)).toHaveCount(0);
    const layout = await readTitleLayout(page);
    expect(layout.hasDot).toBe(false);
    expect(Math.abs(layout.centerOffset)).toBeLessThanOrEqual(0.75);
  });

  test("编辑出现红点，撤销回已保存内容后消失，标题组保持居中", async ({ page }) => {
    await openSavedDocument(page, "# 已保存\n\n正文\n", "/fixtures/saved-undo.md");
    await typeDirtyEdit(page, "新改动");
    await expect(page.locator(DOT)).toBeVisible();
    await expect(page.locator(DIRTY_MARK)).toHaveText("*");
    const dirtyLayout = await readTitleLayout(page);
    expect(dirtyLayout.hasDot).toBe(true);
    expect(dirtyLayout.dotRect).toMatchObject({ width: 6, height: 6 });
    expect(dirtyLayout.dotFileNameGap).toBe(6);
    expect(Math.abs(dirtyLayout.centerOffset)).toBeLessThanOrEqual(0.75);

    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(() => snapshotIsDirty(page)).toBe(false);
    await expect(page.locator(DOT)).toHaveCount(0);
    await expect(page.locator(DIRTY_MARK)).toHaveCount(0);
    const cleanLayout = await readTitleLayout(page);
    expect(Math.abs(cleanLayout.centerOffset)).toBeLessThanOrEqual(0.75);
  });

  test("保存成功且无更新改动后红点消失；失败/不确定/保存中再编辑时保持显示", async ({ page }) => {
    await openSavedDocument(page, "# 基础\n\n正文\n", "/fixtures/save-states.md");
    await typeDirtyEdit(page, "A");
    await expect(page.locator(DOT)).toBeVisible();

    // 保存失败：保持脏态与红点。
    await page.evaluate(async () => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.enqueueSaveBehavior({ status: "failure" });
      await bridge.save();
    });
    expect((await snapshot(page)).isDirty).toBe(true);
    await expect(page.locator(DOT)).toBeVisible();

    // 不确定结果：仍保留未保存状态与红点。
    await page.evaluate(async () => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.enqueueSaveBehavior({ status: "indeterminate" });
      await bridge.save();
    });
    expect((await snapshot(page)).isDirty).toBe(true);
    await expect(page.locator(DOT)).toBeVisible();

    // 保存成功且没有更新改动：恢复干净态，红点与 * 消失。
    await page.evaluate(async () => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.replaceDocument("# 干净基线\n\n正文\n", "/fixtures/save-success.md");
      bridge.applyExternalEdit("# 干净基线\n\n更新后的正文\n");
      bridge.enqueueSaveBehavior({ status: "success", actualPath: "/fixtures/save-success.md" });
      await bridge.save();
    });
    expect(await snapshot(page)).toMatchObject({
      markdown: "# 干净基线\n\n更新后的正文\n",
      savedMarkdown: "# 干净基线\n\n更新后的正文\n",
      isDirty: false,
      persistenceStatus: { kind: "verified" },
    });
    await expect(page.locator(DOT)).toHaveCount(0);
    await expect(page.locator(DIRTY_MARK)).toHaveCount(0);

    // 保存进行中又有更新编辑：保存结束仍为脏态，红点继续显示。
    await page.evaluate(async () => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.replaceDocument("base\n", "/fixtures/save-inflight.md");
      bridge.applyExternalEdit("first edit\n");
      bridge.enqueueSaveBehavior({
        status: "success",
        actualPath: "/fixtures/save-inflight.md",
        delayMs: 120,
      });
      const saving = bridge.save();
      await new Promise((resolve) => window.setTimeout(resolve, 30));
      bridge.applyExternalEdit("newer edit\n");
      await saving;
    });
    expect(await snapshot(page)).toMatchObject({
      markdown: "newer edit\n",
      savedMarkdown: "first edit\n",
      filePath: "/fixtures/save-inflight.md",
      isDirty: true,
    });
    await expect(page.locator(DOT)).toBeVisible();
    await expect(page.locator(DIRTY_MARK)).toHaveText("*");
  });

  test("长文与短文滚动时顶栏保持 40px 常驻，不自动隐藏", async ({ page }) => {
    const longMarkdown = `# 长文常驻验证\n\n${Array.from(
      { length: 120 },
      (_, index) =>
        `第 ${index + 1} 段用于确认长文滚动时顶栏常驻不变。这里放入足够多的中文内容来形成多个视口并产生真实滚动范围，确保滚动事件不会改变主顶栏和侧栏顶行的高度、位置或可见性。`,
    ).join("\n\n")}\n`;
    await openSavedDocument(page, longMarkdown, "/fixtures/long-persistent.md");
    const content = page.locator(".cm-content");
    await content.click();
    await content.press(DOC_END_KEY);
    const scroller = page.locator(".cm-scroller");
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    const scrollResult = await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>(".cm-scroller")!;
      return {
        after: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        selectionHead: window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.selectionHead,
      };
    });
    expect(scrollResult.after).toBeGreaterThan(0);
    expect(scrollResult.selectionHead).toBe(longMarkdown.length);
    expect(scrollResult.scrollHeight).toBeGreaterThan(scrollResult.clientHeight * 2);

    const readPersistentChrome = () =>
      page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>(
          "section[aria-label] > div[data-tauri-drag-region]",
        )!;
        const side = document.querySelector<HTMLElement>('[data-testid="sidebar-top-bar"]')!;
        const barRect = bar.getBoundingClientRect();
        const sideRect = side.getBoundingClientRect();
        return {
          barTop: barRect.top,
          barHeight: barRect.height,
          sideTop: sideRect.top,
          sideHeight: sideRect.height,
          visible:
            getComputedStyle(bar).visibility !== "hidden" && getComputedStyle(bar).opacity === "1",
        };
      });

    await page.waitForTimeout(250);
    expect(await readPersistentChrome()).toEqual({
      barTop: 0,
      barHeight: 40,
      sideTop: 0,
      sideHeight: 40,
      visible: true,
    });

    await page.evaluate(() => {
      window.__MD_EDITOR_E2E__!.replaceDocument(
        "# 短文\n\n一行正文。\n",
        "/fixtures/short-persistent.md",
      );
    });
    await expect.poll(() => snapshotIsDirty(page)).toBe(false);
    expect(await readPersistentChrome()).toEqual({
      barTop: 0,
      barHeight: 40,
      sideTop: 0,
      sideHeight: 40,
      visible: true,
    });
    await expect(page.locator(DOT)).toHaveCount(0);
  });

  test("干净资源预览不显示红点或星号，顶栏保持 40px", async ({ page }) => {
    await openSavedDocument(page, "# 干净资源\n\n正文\n", "/fixtures/clean-asset.md");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setAssetPreviewVisible(true));
    await expect(page.locator('[data-testid="asset-preview"]')).toBeVisible();
    expect((await snapshot(page)).isDirty).toBe(false);
    await expect(page.locator(DOT)).toHaveCount(0);
    await expect(page.locator(DIRTY_MARK)).toHaveCount(0);
    const bar = await readTitleBar(page, MAIN_TITLE_BAR);
    expect(bar.height).toBe(MAIN_EDITOR_TITLE_BAR_HEIGHT_PX);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setAssetPreviewVisible(false));
  });

  test("打开文档关系图谱时隐藏红点与星号，返回正文恢复未保存状态", async ({ page }) => {
    await openSavedDocument(page, "# 图谱隐藏\n\n正文\n", "/fixtures/graph-hidden.md");
    await typeDirtyEdit(page, "未保存改动");
    await expect(page.locator(DOT)).toBeVisible();
    await expect(page.locator(DIRTY_MARK)).toHaveText("*");

    await page.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "关系", exact: true }).click();
    const graph = page.getByRole("region", { name: "文档关系图谱" });
    await expect(graph).toBeVisible();
    expect((await snapshot(page)).isDirty).toBe(true);
    await expect(page.locator(DOT)).toHaveCount(0);
    await expect(page.locator(DIRTY_MARK)).toHaveCount(0);

    await page.getByRole("button", { name: "返回正文", exact: true }).click();
    await expect(graph).toHaveCount(0);
    await expect(page.locator(DOT)).toBeVisible();
    await expect(page.locator(DIRTY_MARK)).toHaveText("*");
  });

  test("独立设置与关于窗口保持 44px，主窗口内嵌设置降级为 40px", async ({ page }) => {
    await page.goto("/?window=settings");
    await expect(page.getByRole("tablist", { name: "设置" })).toBeVisible();
    await expect(page.locator(SETTINGS_TITLE_BAR)).toBeVisible();
    const settingsBar = await readTitleBar(page, SETTINGS_TITLE_BAR);
    expect(settingsBar.height).toBe(STANDARD_TITLE_BAR_HEIGHT_PX);
    expect(settingsBar.className).toContain("h-11");
    expect(settingsBar.className).not.toContain("h-10");

    await page.goto("/?window=about");
    await expect(page.locator(ABOUT_TITLE_BAR)).toBeVisible();
    const aboutBar = await readTitleBar(page, ABOUT_TITLE_BAR);
    expect(aboutBar.height).toBe(STANDARD_TITLE_BAR_HEIGHT_PX);
    expect(aboutBar.className).toContain("h-11");
    expect(aboutBar.className).not.toContain("h-10");

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#welcome-title")).toBeVisible();
    await expect.poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__))).toBe(true);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await expect(page.getByRole("tablist", { name: "设置" })).toBeVisible();
    await expect(page.locator(SETTINGS_TITLE_BAR)).toBeVisible();
    const inlineBar = await readTitleBar(page, SETTINGS_TITLE_BAR);
    expect(inlineBar.height).toBe(MAIN_EDITOR_TITLE_BAR_HEIGHT_PX);
    expect(inlineBar.className).toContain("h-10");
    expect(inlineBar.className).not.toContain("h-11");
  });

  test("切换文件后红点严格跟随新文档未保存状态", async ({ page }) => {
    await openSavedDocument(page, "# 文件 A\n", "/fixtures/file-a.md");
    await expect(page.locator(DOT)).toHaveCount(0);
    await typeDirtyEdit(page, "A 的改动");
    await expect(page.locator(DOT)).toBeVisible();

    await page.evaluate(() => {
      window.__MD_EDITOR_E2E__!.replaceDocument("# 文件 B\n", "/fixtures/file-b.md");
    });
    await expect.poll(() => snapshotIsDirty(page)).toBe(false);
    await expect(page.locator(DOT)).toHaveCount(0);

    await typeDirtyEdit(page, "B 的改动");
    await expect(page.locator(DOT)).toBeVisible();

    await page.evaluate(() => {
      window.__MD_EDITOR_E2E__!.replaceDocument("# 文件 C\n", "/fixtures/file-c.md");
    });
    await expect.poll(() => snapshotIsDirty(page)).toBe(false);
    await expect(page.locator(DOT)).toHaveCount(0);
  });
});
