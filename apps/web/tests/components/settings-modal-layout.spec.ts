/**
 * @file settings-modal-layout.spec.ts
 * @description Web 设置弹窗的尺寸级联回归（真实 Tailwind 产物 + 实际 computed layout）。
 *
 * 背景：`SettingsShell` 曾把 `h-full w-full` 常驻在 section 上，再把
 * `h-[min(640px,calc(100vh-32px))] w-[min(880px,calc(100vw-32px))]` 追加在后面。
 * Tailwind 把 `h-full` / `w-full` 排在任意值规则之后，同 specificity 下覆盖掉弹窗尺寸，
 * 1280×900 的 Web 弹窗因此变成 1248×868（铺满窗口）。
 *
 * 这里只测 modal 形态的外框与底栏：880×640 上限、四周留出遮罩间距、窄/矮视口按可用空间
 * 收缩、取消与保存常驻可视区。分组层级与主题另有覆盖（桌面 e2e `S-LAYOUT-5`）。
 */
import { expect, test, type Page } from "@playwright/test";

const SHELL = "section[aria-labelledby='settings-shell-title']";

async function openSettings(page: Page) {
  await page.goto("/playground/");
  await page.locator("header button[title*='设置']").first().click();
  await expect(page.locator(SHELL)).toBeVisible();
}

async function readBox(page: Page) {
  return page.evaluate((selector) => {
    const section = document.querySelector(selector);
    if (!section) throw new Error("settings shell missing");
    const rect = section.getBoundingClientRect();
    const overlay = section.parentElement;
    const footerButtons = [...section.querySelectorAll("footer button")].map((button) => {
      const box = button.getBoundingClientRect();
      return {
        text: button.textContent?.trim() ?? "",
        visible: box.width > 0 && box.top >= 0 && box.bottom <= window.innerHeight,
      };
    });
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      overlayPadding: overlay ? getComputedStyle(overlay).padding : null,
      footerButtons,
      pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  }, SHELL);
}

/**
 * 插件页的内容面板度量：面板自身的 scrollWidth / clientWidth、越界按钮，
 * 以及卡片保留的内边距与扩展区左缩进（防止用 overflow 藏掉不可达内容）。
 */
async function readPluginPanel(page: Page) {
  await page.getByRole("tab", { name: /^插件/ }).click();
  await expect(page.getByRole("heading", { name: "插件管理", exact: true })).toBeVisible();
  return page.evaluate((selector) => {
    const section = document.querySelector(selector);
    if (!section) throw new Error("settings shell missing");
    const panel = section.querySelector("[role='tabpanel'][data-headlessui-state~='selected']");
    const scrollBox = panel.parentElement;
    const boxRect = scrollBox.getBoundingClientRect();
    const cards = [...panel.querySelectorAll("div[class*='rounded-lg']")].filter((el) => {
      const className = String(el.className);
      return (
        /\bpx-4\b/.test(className) && /\bpy-3\b/.test(className) && /\bborder\b/.test(className)
      );
    });
    const firstCard = cards[0] ?? null;
    const iconBlock = firstCard?.querySelector("div[class*='size-8']") ?? null;
    const cardRect = firstCard?.getBoundingClientRect() ?? null;
    const iconRect = iconBlock?.getBoundingClientRect() ?? null;
    const buttons = [...panel.querySelectorAll("button")].map((button) => {
      const rect = button.getBoundingClientRect();
      return {
        label: button.textContent?.trim().slice(0, 20) ?? "",
        inside:
          rect.width > 0 && rect.left >= boxRect.left - 0.5 && rect.right <= boxRect.right + 0.5,
      };
    });
    return {
      clientWidth: Math.round(scrollBox.clientWidth),
      scrollWidth: Math.round(scrollBox.scrollWidth),
      documentOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      cardCount: cards.length,
      cardPaddingLeft: firstCard ? getComputedStyle(firstCard).paddingLeft : null,
      cardRadius: firstCard ? getComputedStyle(firstCard).borderTopLeftRadius : null,
      iconWidth: iconRect ? Math.round(iconRect.width) : null,
      iconInset: cardRect && iconRect ? Math.round(iconRect.left - cardRect.left) : null,
      buttons,
    };
  }, SHELL);
}

test.describe("web settings modal sizing", () => {
  test("S-MODAL-1: 1280×900 下弹窗是 880×640 上限并居中，不再铺满窗口", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openSettings(page);
    const box = await readBox(page);

    expect(box.width).toBe(880);
    expect(box.height).toBe(640);
    // 遮罩 p-4：左右各 200、上下各 130。
    expect(box.left).toBe(200);
    expect(box.top).toBe(130);
    expect(box.overlayPadding).toBe("16px");
    expect(box.pageOverflowX).toBe(0);
    expect(box.footerButtons.map((button) => button.visible)).toEqual([true, true]);
  });

  test("S-MODAL-2: 窄视口按可用宽度收缩，四周仍留 16px", async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 600 });
    await openSettings(page);
    const box = await readBox(page);

    expect(box.width).toBe(640 - 32);
    expect(box.height).toBe(600 - 32);
    expect(box.left).toBe(16);
    expect(box.top).toBe(16);
    expect(box.pageOverflowX).toBe(0);
    // 内容变高后取消/保存仍在视口内，滚动只发生在内容面板。
    expect(box.footerButtons.map((button) => button.visible)).toEqual([true, true]);

    // 内容面板自身也不能出现横向滚动：此前 320×500 的插件页多出 73px。
    const plugins = await readPluginPanel(page);
    expect(plugins.cardCount).toBeGreaterThan(0);
    expect(plugins.scrollWidth).toBe(plugins.clientWidth);
    expect(plugins.documentOverflowX).toBe(0);
    // 装饰外边距保留：卡片 px-4 / rounded-lg / 32px 图标块没有被压掉。
    expect(plugins.cardPaddingLeft).toBe("16px");
    expect(plugins.cardRadius).toBe("8px");
    expect(plugins.iconWidth).toBe(32);
    expect(plugins.iconInset).toBeGreaterThanOrEqual(16);
    expect(plugins.buttons.every((button) => button.inside)).toBe(true);
  });

  test("S-MODAL-3: 矮视口按可用高度收缩，底栏不落到视口外", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 480 });
    await openSettings(page);
    const box = await readBox(page);

    expect(box.width).toBe(880);
    expect(box.height).toBe(480 - 32);
    expect(box.top).toBe(16);
    expect(box.footerButtons.map((button) => button.visible)).toEqual([true, true]);
  });

  test("S-MODAL-4: 320×500 最窄视口下插件页内容面板无横向滚动", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 500 });
    await openSettings(page);
    const box = await readBox(page);

    expect(box.width).toBe(320 - 32);
    expect(box.height).toBe(500 - 32);
    expect(box.footerButtons.map((button) => button.visible)).toEqual([true, true]);

    // 回归点：网格项默认 min-width:auto 曾把 auto 轨道撑到 342.98px，
    // 内容面板 scrollWidth 359 / clientWidth 286（+73px）。
    const plugins = await readPluginPanel(page);
    expect(plugins.cardCount).toBeGreaterThan(0);
    expect(plugins.scrollWidth).toBe(plugins.clientWidth);
    expect(plugins.documentOverflowX).toBe(0);
    expect(plugins.cardPaddingLeft).toBe("16px");
    expect(plugins.iconWidth).toBe(32);
    expect(plugins.buttons.every((button) => button.inside)).toBe(true);
  });
});
