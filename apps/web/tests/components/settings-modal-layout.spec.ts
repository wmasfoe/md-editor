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

/**
 * 字段行「标签被压成一字一行」的回归（S-MODAL-5 / S-MODAL-6）。
 *
 * 共享面板 `EditorSettingsPanel` / `GeneralSettingsPanel` / `AppearanceSettingsPanel`
 * 与桌面端使用同一份 `settings-styles.ts` 令牌：宽度只给右侧控件列容器
 * （`settingsFieldControlClassName` = 固定 220px），控件自己继续消费
 * `settingsInputClassName` 的 `w-full`。历史写法在控件上追加 `w-[220px]` 时，
 * Tailwind 的 `w-full` 排在任意值宽度之后 → 固定宽度失效，左列被压到 min-content，
 * 中文标签逐字换行。这里锁定 web 弹窗里同一批行的最终布局。
 */
const WEB_SETTINGS_TABS = ["编辑器", "外观", "插件", "AI", "快捷键", "通用"] as const;

interface WebFieldRowMeasurement {
  readonly label: string;
  readonly labelWidth: number;
  readonly labelHeight: number;
  readonly lineHeight: number;
  readonly oneLineWidth: number;
  readonly controlWidth: number | null;
}

/** 读出 web 设置弹窗当前页里所有「左侧标签 + 右侧控件」字段行的布局矩形。 */
async function measureFieldRows(page: Page): Promise<WebFieldRowMeasurement[]> {
  return page.evaluate(() => {
    const panel = document.querySelector("[role='tabpanel'][data-headlessui-state~='selected']");
    if (!panel) throw new Error("settings panel is missing");
    const controls = [
      ...panel.querySelectorAll("input:not([type='checkbox']):not([type='radio']), select"),
    ].filter((element) => element.getBoundingClientRect().width > 0);

    // 字段行 = 带 `min-h-[46px]` 契约的 flex 行；步进器这类 `inline-flex` 子块不算。
    const rows = new Map<Element, Element>();
    for (const control of controls) {
      let row: Element | null = control.parentElement;
      while (row && row !== panel) {
        if (Number.parseFloat(getComputedStyle(row).minHeight) >= 46) break;
        row = row.parentElement;
      }
      if (row && row !== panel && !rows.has(row)) rows.set(row, control);
    }

    const measured: WebFieldRowMeasurement[] = [];
    for (const [row, control] of rows) {
      const column = [...row.children].find(
        (child) => !child.contains(control) && (child.textContent ?? "").trim().length > 0,
      );
      if (!column) continue;
      const leaf =
        [...column.querySelectorAll("*")].find(
          (element) => element.children.length === 0 && (element.textContent ?? "").trim() !== "",
        ) ?? column;
      const probe = leaf.cloneNode(true) as HTMLElement;
      probe.style.position = "absolute";
      probe.style.visibility = "hidden";
      probe.style.whiteSpace = "nowrap";
      probe.style.width = "max-content";
      probe.style.maxWidth = "none";
      row.appendChild(probe);
      const oneLineWidth = probe.getBoundingClientRect().width;
      probe.remove();
      const box = leaf.getBoundingClientRect();
      measured.push({
        label: (leaf.textContent ?? "").trim(),
        labelWidth: box.width,
        labelHeight: box.height,
        lineHeight: Number.parseFloat(getComputedStyle(leaf).lineHeight),
        oneLineWidth,
        controlWidth: control.getBoundingClientRect().width,
      });
    }
    return measured;
  });
}

/** 打开 web 设置弹窗里的某个分区。 */
async function openSettingsTab(page: Page, tab: string) {
  await page
    .getByRole("tab", { name: new RegExp(`^${tab}`, "u") })
    .first()
    .click();
  await expect(page.locator("[role='tabpanel'][data-headlessui-state~='selected']")).toBeVisible();
}

test.describe("web settings modal field rows", () => {
  test("S-MODAL-5: 正文字体/代码字体/界面语言 单行且控件列统一 220px", async ({ page }) => {
    // `图片资源目录` 只在 Desktop 渲染（`EditorSettingsPanel` 的 `assetsDirectory` 仅 Desktop 传入），
    // 该行的 220px 控件列由桌面 e2e `S-FIELD-1` 覆盖。
    const named: readonly (readonly [string, string])[] = [
      ["编辑器", "正文字体"],
      ["编辑器", "代码字体"],
      ["通用", "界面语言"],
    ];
    for (const viewport of [
      { width: 1280, height: 900 },
      { width: 760, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await openSettings(page);
      await expect(page.getByLabel("图片资源目录")).toHaveCount(0);

      for (const [tab, label] of named) {
        await openSettingsTab(page, tab);
        const rows = await measureFieldRows(page);
        const row = rows.find((entry) => entry.label === label);
        expect(row, `${viewport.width}px / ${tab} 页缺少字段行「${label}」`).toBeTruthy();
        expect(
          row!.labelHeight,
          `${viewport.width}px /「${label}」标签高 ${row!.labelHeight}px（应单行）`,
        ).toBeLessThanOrEqual(row!.lineHeight * 1.5);
        expect(
          row!.controlWidth!,
          `${viewport.width}px /「${label}」控件宽度`,
        ).toBeGreaterThanOrEqual(219);
        expect(row!.controlWidth!).toBeLessThanOrEqual(260);
      }
    }
  });

  test("S-MODAL-6: ≥560px 视口下 web 弹窗的字段行标签都不被压窄", async ({ page }) => {
    for (const viewport of [
      { width: 1280, height: 900 },
      { width: 760, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await openSettings(page);
      let measured = 0;
      for (const tab of WEB_SETTINGS_TABS) {
        await openSettingsTab(page, tab);
        const rows = await measureFieldRows(page);
        measured += rows.length;
        for (const row of rows) {
          // 单行：一字一行时为多行高度。
          expect(
            row.labelHeight,
            `${viewport.width}px /「${row.label}」标签高 ${row.labelHeight}px > 1.5 行`,
          ).toBeLessThanOrEqual(row.lineHeight * 1.5);
          // 不被压窄：实际宽度不得小于同一文案单行宽度。
          expect(
            row.labelWidth,
            `${viewport.width}px /「${row.label}」标签宽 ${row.labelWidth}px < 单行宽 ${row.oneLineWidth}px`,
          ).toBeGreaterThanOrEqual(row.oneLineWidth - 1);
          // 单行宽度本来就 ≥60px 的标签，被压窄时宽度必须仍然 ≥60px。
          // 4 字中文标签（如「正文字体」）单行只有 52px，因此 60px 不能对全部标签一刀切。
          if (row.oneLineWidth >= 60) {
            expect(
              row.labelWidth,
              `${viewport.width}px /「${row.label}」标签宽 ${row.labelWidth}px < 60px`,
            ).toBeGreaterThanOrEqual(60);
          }
        }
      }
      expect(measured, `${viewport.width}px 下的字段行总数`).toBeGreaterThanOrEqual(8);
    }
  });
});
