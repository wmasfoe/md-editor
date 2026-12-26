/**
 * @file settings-progressive-disclosure.spec.ts
 * @description Web 设置弹窗非 AI 页渐进披露的浏览器实测（真实 Tailwind 产物 + 真实按键）。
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
      // 保持 0 调用记录。
    }
  });
  return {
    dialogs,
    vibrateCalls: () =>
      page.evaluate(() => (window as unknown as { __vibrateCalls?: number }).__vibrateCalls ?? 0),
  };
}

async function openSettings(page: Page): Promise<void> {
  await page.goto("/playground/");
  await page.locator("header button[title*='设置']").first().click();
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

test.describe("web settings progressive disclosure", () => {
  test("editor merges lint into Display & Checks, appearance only shows matching themes, plugins drop placeholders, preferences round-trip", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await openSettings(page);

    // 编辑器：规范检查并入显示与检查；Web 不显示图片资源目录。
    const display = page.locator("section[aria-labelledby='editor-display-title']");
    await expect(display.getByRole("heading", { name: "显示与检查", exact: true })).toBeVisible();
    await expect(display.getByRole("checkbox", { name: /^Markdown 实时规范检查/u })).toBeVisible();
    await expect(page.getByRole("heading", { name: "规范检查", exact: true })).toHaveCount(0);
    await expect(page.getByLabel("图片资源目录")).toHaveCount(0);
    const lint = display.getByRole("checkbox", { name: /^Markdown 实时规范检查/u });
    await lint.uncheck();
    await expect(lint).not.toBeChecked();

    // 外观：跟随系统两行；浅色/深色只显示对应行；值保留。
    await openTab(page, "外观");
    await expect(page.locator("[data-appearance-theme-row='light']")).toBeVisible();
    await expect(page.locator("[data-appearance-theme-row='dark']")).toBeVisible();
    await page.getByRole("radio", { name: "浅色", exact: true }).click();
    await expect(page.locator("[data-appearance-theme-row='light']")).toBeVisible();
    await expect(page.locator("[data-appearance-theme-row='dark']")).toHaveCount(0);
    await page.locator("#appearance-light-theme-select").selectOption("kami-light");
    await shot(page, "web-appearance-light");

    await page.getByRole("radio", { name: "深色", exact: true }).click();
    await expect(page.locator("[data-appearance-theme-row='dark']")).toBeVisible();
    await expect(page.locator("[data-appearance-theme-row='light']")).toHaveCount(0);
    await page.locator("#appearance-dark-theme-select").selectOption("night-dark");
    await page.getByRole("radio", { name: "跟随系统", exact: true }).click();
    await expect(page.locator("#appearance-light-theme-select")).toHaveValue("kami-light");
    await expect(page.locator("#appearance-dark-theme-select")).toHaveValue("night-dark");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "web-appearance-system-dark");
    await page.emulateMedia({ colorScheme: "light" });

    // 插件：四卡直显、无官方标/技术标签/空占位、单语法示例、可访问开关。
    await openTab(page, "插件");
    await expect(page.locator("[data-plugin-card]")).toHaveCount(4);
    await expect(page.getByText("官方", { exact: true })).toHaveCount(0);
    await expect(page.getByText("敬请期待", { exact: true })).toHaveCount(0);
    await expect(page.getByText("更多插件正在持续研发中", { exact: true })).toHaveCount(0);
    for (const id of [
      "markdown.highlight",
      "markdown.math",
      "markdown.mermaid",
      "markdown.directive",
    ]) {
      await expect(page.locator(`[data-plugin-example='${id}']`)).toHaveCount(1);
    }
    await expect(page.locator("[data-plugin-card='markdown.directive']")).toContainText("提示卡片");
    await expect(page.locator("[data-plugin-example='markdown.directive']")).toHaveText(":::info");
    const switches = page.getByRole("switch");
    await expect(switches).toHaveCount(4);
    const mermaid = page.getByTestId("plugin-toggle-markdown.mermaid");
    await expect(mermaid).toHaveAttribute("aria-checked", "true");
    await mermaid.focus();
    await page.keyboard.press("Space");
    await expect(mermaid).toHaveAttribute("aria-checked", "false");
    await shot(page, "web-plugins");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(250);
    await shot(page, "web-plugins-dark");
    await page.emulateMedia({ colorScheme: "light" });

    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.locator(SHELL)).toHaveCount(0);
    await page.reload();
    await openSettings(page);
    await expect(
      page.locator("section[aria-labelledby='editor-display-title']").getByRole("checkbox", {
        name: /^Markdown 实时规范检查/u,
      }),
    ).not.toBeChecked();
    await openTab(page, "外观");
    await expect(page.locator("#appearance-light-theme-select")).toHaveValue("kami-light");
    await expect(page.locator("#appearance-dark-theme-select")).toHaveValue("night-dark");
    await openTab(page, "插件");
    await expect(page.getByTestId("plugin-toggle-markdown.mermaid")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });

  test("readonly shortcut panel uses shared disclosure styles, keyboard, live search, Esc priority and restores expansion", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await openSettings(page);
    await openTab(page, "快捷键");

    await expect(page.locator("[data-shortcut-row='editor.editGraphicalCodeBlock']")).toContainText(
      "图形化编辑代码块",
    );
    // Web 只有 8 条（≤12）：隐藏空组，文档与视图 + AI 与听写全部展开。
    await expect(page.locator("[data-shortcut-group]")).toHaveCount(2);
    await expect(page.locator("[data-shortcut-group='documents']")).toBeVisible();
    await expect(page.locator("[data-shortcut-group='ai']")).toBeVisible();
    await expect(page.locator("[data-shortcut-group='format']")).toHaveCount(0);
    await expect(page.locator("[data-shortcut-group='blocks']")).toHaveCount(0);
    const documentsToggle = page.locator("[data-shortcut-group-toggle='documents']");
    const documentsPanel = page.locator("#shortcut-group-panel-documents");
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "true");
    // 只读端没有重置入口
    await expect(page.locator("[data-testid='shortcut-modified-summary']")).toHaveCount(0);
    await expect(page.locator("[data-testid='shortcut-reset-all']")).toHaveCount(0);
    await expect(page.locator("button[title='恢复默认']")).toHaveCount(0);

    // 收起：160ms --motion-ease-panel / overflow hidden / inert / 高度 0。
    await documentsToggle.click();
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "false");
    await expect
      .poll(async () =>
        documentsPanel.evaluate((element) => Math.round(element.getBoundingClientRect().height)),
      )
      .toBeLessThanOrEqual(1);
    const closed = await documentsPanel.evaluate((element) => {
      const style = getComputedStyle(element);
      const inner = getComputedStyle(element.querySelector(".ink-disclosure__inner")!);
      return {
        duration: style.transitionDuration,
        easing: style.transitionTimingFunction,
        property: style.transitionProperty,
        overflow: style.overflow,
        innerOverflow: inner.overflow,
        innerOpacity: inner.opacity,
        inert: element.querySelector(".ink-disclosure__inner")!.hasAttribute("inert"),
      };
    });
    expect(closed.duration).toBe("0.16s");
    expect(closed.easing).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
    expect(closed.property).toContain("grid-template-rows");
    expect(closed.overflow).toBe("hidden");
    expect(closed.innerOverflow).toBe("hidden");
    expect(closed.innerOpacity).toBe("0");
    expect(closed.inert).toBe(true);

    // 真实键盘 Tab：搜索框之后第一个可聚焦项是首个组头；Enter/Space 可切换。
    const searchInput = page.locator("[data-testid='shortcut-search-input']");
    await searchInput.focus();
    await page.keyboard.press("Tab");
    await expect(documentsToggle).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "true");
    await expect
      .poll(() =>
        documentsPanel.evaluate(
          (element) => getComputedStyle(element.querySelector(".ink-disclosure__inner")!).opacity,
        ),
      )
      .toBe("1");
    const open = await documentsPanel.evaluate((element) => {
      const style = getComputedStyle(element);
      const inner = getComputedStyle(element.querySelector(".ink-disclosure__inner")!);
      return {
        duration: style.transitionDuration,
        easing: style.transitionTimingFunction,
        innerDelay: inner.transitionDelay,
        innerDuration: inner.transitionDuration,
        inert: element.querySelector(".ink-disclosure__inner")!.hasAttribute("inert"),
      };
    });
    expect(open.duration).toBe("0.2s");
    expect(open.easing).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
    expect(open.innerDelay).toBe("0.035s");
    expect(open.innerDuration).toBe("0.2s");
    expect(open.inert).toBe(false);
    await page.keyboard.press("Space");
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "false");

    // 搜索：按键名 / 符号匹配，只展开命中组；空结果提示；清空或 Esc 恢复搜索前展开状态。
    await searchInput.fill("Tab");
    await expect(page.locator("[data-shortcut-row='ai.accept']")).toBeVisible();
    await expect(page.locator("[data-shortcut-group='documents']")).toHaveCount(0);
    await expect(page.locator("[data-shortcut-group-toggle='ai']")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await searchInput.fill("大纲");
    await expect(page.locator("[data-shortcut-row='view.toggleSidebar']")).toBeVisible();
    await expect(page.locator("[data-shortcut-group='ai']")).toHaveCount(0);
    await searchInput.fill("zzzz-no-such");
    await expect(page.locator("[data-testid='shortcut-no-results']")).toContainText("没有匹配");

    // 第一次 Esc 只清词（Modal 仍打开；documents 恢复为搜索前收起状态），第二次 Esc 才关窗。
    await searchInput.focus();
    await page.keyboard.press("Escape");
    await expect(searchInput).toHaveValue("");
    await expect(page.locator(SHELL)).toBeVisible();
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("[data-shortcut-row='view.toggleMode']")).toBeVisible();
    await shot(page, "web-shortcuts");
    await page.keyboard.press("Escape");
    await expect(page.locator(SHELL)).toHaveCount(0);
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });

  test("reduced motion switches instantly and 320px narrow modal has no horizontal overflow on non-AI pages", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 500 });
    await openSettings(page);
    await openTab(page, "快捷键");
    const toggle = page.locator("[data-shortcut-group-toggle='documents']");
    const panel = page.locator("#shortcut-group-panel-documents");
    await toggle.click();
    await toggle.click();
    const motion = await panel.evaluate((element) => {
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

    for (const tab of ["编辑器", "外观", "插件", "快捷键"]) {
      await openTab(page, tab);
      const overflow = await page.evaluate((shellSelector) => {
        const shell = document.querySelector(shellSelector)!;
        const selectedPanel = shell.querySelector(
          "[role='tabpanel'][data-headlessui-state~='selected']",
        )!;
        const scrollBox = selectedPanel.parentElement!;
        return {
          document: document.documentElement.scrollWidth - window.innerWidth,
          panel: selectedPanel.scrollWidth - selectedPanel.clientWidth,
          scrollBox: scrollBox.scrollWidth - scrollBox.clientWidth,
        };
      }, SHELL);
      expect(overflow.document, `${tab} horizontal overflow`).toBeLessThanOrEqual(0);
      expect(overflow.panel, `${tab} panel horizontal overflow`).toBeLessThanOrEqual(0);
      expect(overflow.scrollBox, `${tab} scrollbox horizontal overflow`).toBeLessThanOrEqual(0);
    }
    await shot(page, "web-settings-narrow-320");
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });
});
