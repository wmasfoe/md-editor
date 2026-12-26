/**
 * @file settings-progressive-disclosure.spec.ts
 * @description uTools 设置弹窗非 AI 页渐进披露的浏览器实测（真实 Tailwind 产物 + 真实按键）。
 */
import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const EVIDENCE_DIR = process.env.MD_SETTINGS_EVIDENCE_DIR;
const SHELL = "section[aria-labelledby='settings-shell-title']";

test.use({ launchOptions: { args: ["--mute-audio"] } });

async function installGuard(
  page: Page,
): Promise<{ dialogs: string[]; vibrateCalls: () => Promise<number> }> {
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(`${dialog.type()}:${dialog.message()}`);
    await dialog.dismiss();
  });
  await page.addInitScript(() => {
    (window as unknown as { __vibrateCalls: number }).__vibrateCalls = 0;
    try {
      Object.defineProperty(navigator, "vibrate", {
        configurable: true,
        value: () => {
          (window as unknown as { __vibrateCalls: number }).__vibrateCalls += 1;
          return true;
        },
      });
    } catch {
      // 记录器初始化失败时保持 0 调用。
    }
  });
  return {
    dialogs,
    vibrateCalls: () =>
      page.evaluate(() => (window as unknown as { __vibrateCalls?: number }).__vibrateCalls ?? 0),
  };
}

async function openSettings(page: Page): Promise<void> {
  await page.goto("/");
  const settingsButton = page.getByRole("button", { name: "设置", exact: true });
  await expect(settingsButton).toBeVisible({ timeout: 20_000 });
  await settingsButton.click();
  await expect(page.locator(SHELL)).toBeVisible();
}

async function openTab(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tab", { name: new RegExp(`^${name}`, "u") })
    .first()
    .click();
  await expect(
    page.locator(`${SHELL} [role='tabpanel'][data-headlessui-state~='selected']`),
  ).toBeVisible();
}

async function shot(page: Page, name: string): Promise<void> {
  if (!EVIDENCE_DIR) return;
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `${name}.png`) });
}

test.describe("uTools settings progressive disclosure", () => {
  test("editor merges lint into Display & Checks, appearance mode round-trips, global shortcut help and no plugin placeholders remain", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await openSettings(page);

    const display = page.locator("section[aria-labelledby='editor-display-title']");
    await expect(display.getByRole("heading", { name: "显示与检查", exact: true })).toBeVisible();
    const lint = display.getByRole("checkbox", { name: /^Markdown 实时规范检查/u });
    await expect(lint).toBeVisible();
    await expect(page.getByRole("heading", { name: "规范检查", exact: true })).toHaveCount(0);
    await expect(page.getByLabel("图片资源目录")).toHaveCount(0);
    await lint.uncheck();
    await expect(lint).not.toBeChecked();

    // 外观：uTools 无内置主题选择，只保留应用方式；偏好往返持久化。
    await openTab(page, "外观设置");
    await expect(page.locator("[data-appearance-theme-row]")).toHaveCount(0);
    await page.getByRole("radio", { name: "深色", exact: true }).click();
    await expect(page.getByRole("radio", { name: "深色", exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await shot(page, "utools-appearance-dark");

    // 无插件空占位；uTools 全局快捷键说明页保留。
    await expect(page.getByText("更多插件正在持续研发中", { exact: true })).toHaveCount(0);
    await expect(page.getByText("敬请期待", { exact: true })).toHaveCount(0);
    await openTab(page, "uTools 快捷键");
    await expect(
      page.getByRole("heading", { name: "uTools 全局快捷键", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.locator(SHELL)).toHaveCount(0);
    const saved = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("inkpoint_utools_settings") ?? "{}"),
    );
    expect(saved.theme).toBe("dark");
    expect(saved.enableMarkdownLint).toBe(false);

    await page.reload();
    await openSettings(page);
    await expect(
      page.locator("section[aria-labelledby='editor-display-title']").getByRole("checkbox", {
        name: /^Markdown 实时规范检查/u,
      }),
    ).not.toBeChecked();
    await openTab(page, "外观设置");
    await expect(page.getByRole("radio", { name: "深色", exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });

  test("readonly shortcut panel shows four groups with only first expanded, supports search/Esc/Tab and shared disclosure styles", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await openSettings(page);
    await openTab(page, "快捷键速查");

    await expect(page.locator("[data-shortcut-row='editor.editGraphicalCodeBlock']")).toContainText(
      "图形化编辑代码块",
    );
    await expect(page.locator("[data-shortcut-group]")).toHaveCount(4);
    const documentsToggle = page.locator("[data-shortcut-group-toggle='documents']");
    const formatToggle = page.locator("[data-shortcut-group-toggle='format']");
    const formatPanel = page.locator("#shortcut-group-panel-format");
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "true");
    await expect(formatToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("[data-shortcut-group='blocks']")).toBeVisible();
    await expect(page.locator("[data-shortcut-group='ai']")).toBeVisible();
    // 只读端无重置入口
    await expect(page.locator("[data-testid='shortcut-modified-summary']")).toHaveCount(0);
    await expect(page.locator("button[title='恢复默认']")).toHaveCount(0);

    // 收起样式：160ms / --motion-ease-panel / overflow hidden / inert / 高度 0。
    await expect
      .poll(async () =>
        formatPanel.evaluate((element) => Math.round(element.getBoundingClientRect().height)),
      )
      .toBeLessThanOrEqual(1);
    const closed = await formatPanel.evaluate((element) => {
      const style = getComputedStyle(element);
      const inner = getComputedStyle(element.querySelector(".ink-disclosure__inner")!);
      return {
        duration: style.transitionDuration,
        easing: style.transitionTimingFunction,
        property: style.transitionProperty,
        overflow: style.overflow,
        innerOverflow: inner.overflow,
        opacity: inner.opacity,
        inert: element.querySelector(".ink-disclosure__inner")!.hasAttribute("inert"),
      };
    });
    expect(closed.duration).toBe("0.16s");
    expect(closed.easing).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
    expect(closed.property).toContain("grid-template-rows");
    expect(closed.overflow).toBe("hidden");
    expect(closed.innerOverflow).toBe("hidden");
    expect(closed.opacity).toBe("0");
    expect(closed.inert).toBe(true);

    // 真实键盘 Tab：搜索框后第一个可聚焦项是首个组头；Enter/Space 可切换。
    const searchInput = page.locator("[data-testid='shortcut-search-input']");
    await searchInput.focus();
    await page.keyboard.press("Tab");
    await expect(documentsToggle).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Space");
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "true");

    await formatToggle.click();
    await expect(formatToggle).toHaveAttribute("aria-expanded", "true");
    await expect(formatPanel).toHaveAttribute("data-state", "open");
    const open = await formatPanel.evaluate((element) => {
      const style = getComputedStyle(element);
      const inner = getComputedStyle(element.querySelector(".ink-disclosure__inner")!);
      return {
        duration: style.transitionDuration,
        innerDelay: inner.transitionDelay,
        inert: element.querySelector(".ink-disclosure__inner")!.hasAttribute("inert"),
      };
    });
    expect(open.duration).toBe("0.2s");
    expect(open.innerDelay).toBe("0.035s");
    expect(open.inert).toBe(false);

    // 搜索：符号/按键名匹配；只显示命中组；空结果提示；清空恢复展开态。
    await formatToggle.click();
    await expect(formatToggle).toHaveAttribute("aria-expanded", "false");
    await searchInput.fill("⌘⇧B");
    await expect(page.locator("[data-shortcut-row='view.toggleSidebar']")).toBeVisible();
    await expect(page.locator("[data-shortcut-group='ai']")).toHaveCount(0);
    await expect(page.locator("[data-shortcut-group='format']")).toHaveCount(0);
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "true");
    await searchInput.fill("shift+b");
    await expect(page.locator("[data-shortcut-row='view.toggleSidebar']")).toBeVisible();
    await searchInput.fill("zzzz-no-such");
    await expect(page.locator("[data-testid='shortcut-no-results']")).toContainText("没有匹配");
    await shot(page, "utools-shortcuts-search-empty");

    await searchInput.focus();
    await page.keyboard.press("Escape");
    await expect(searchInput).toHaveValue("");
    await expect(page.locator(SHELL)).toBeVisible();
    await expect(formatToggle).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Escape");
    await expect(page.locator(SHELL)).toHaveCount(0);
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });

  test("reduced motion switches instantly and narrow window has no horizontal overflow", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 640, height: 600 });
    await openSettings(page);
    await openTab(page, "快捷键速查");
    const formatToggle = page.locator("[data-shortcut-group-toggle='format']");
    const formatPanel = page.locator("#shortcut-group-panel-format");
    await formatToggle.click();
    const motion = await formatPanel.evaluate((element) => {
      const style = getComputedStyle(element);
      const inner = getComputedStyle(element.querySelector(".ink-disclosure__inner")!);
      return {
        duration: style.transitionDuration,
        innerDuration: inner.transitionDuration,
        innerDelay: inner.transitionDelay,
        rows: style.gridTemplateRows,
      };
    });
    expect(motion.duration).toBe("0s");
    expect(motion.innerDuration).toBe("0s");
    expect(motion.innerDelay).toBe("0s");
    expect(Number.parseFloat(motion.rows)).toBeGreaterThan(0);

    for (const tab of ["编辑器配置", "外观设置", "快捷键速查"]) {
      await openTab(page, tab);
      const overflow = await page.evaluate((shellSelector) => {
        const shell = document.querySelector(shellSelector)!;
        const panel = shell.querySelector("[role='tabpanel'][data-headlessui-state~='selected']")!;
        const scrollBox = panel.parentElement!;
        return {
          document: document.documentElement.scrollWidth - window.innerWidth,
          panel: panel.scrollWidth - panel.clientWidth,
          scrollBox: scrollBox.scrollWidth - scrollBox.clientWidth,
        };
      }, SHELL);
      expect(overflow.document, `${tab} horizontal overflow`).toBeLessThanOrEqual(0);
      expect(overflow.panel, `${tab} panel horizontal overflow`).toBeLessThanOrEqual(0);
      expect(overflow.scrollBox, `${tab} scrollbox horizontal overflow`).toBeLessThanOrEqual(0);
    }
    await openTab(page, "快捷键速查");
    await shot(page, "utools-shortcuts-narrow");
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });
});

test("paste back leaves the graphical shortcut to the editor", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "设置", exact: true })).toBeVisible();
  // Capture the host operation without accessing a real uTools window or clipboard.
  await page.evaluate(() => {
    Object.defineProperty(window, "utools", {
      configurable: true,
      value: { hideMainWindowPasteText: () => (document.body.dataset.pasted = "true") },
    });
  });
  const mod = await page.evaluate(() => (/Mac/.test(navigator.platform) ? "Meta" : "Control"));
  await page.keyboard.press(mod + "+Shift+Enter");
  expect(await page.locator("body").getAttribute("data-pasted")).toBeNull();
  await page.keyboard.press(mod + "+Enter");
  await expect(page.locator("body")).toHaveAttribute("data-pasted", "true");
});
