/**
 * @file settings-window-layout.spec.ts
 * @description 桌面设置窗口的布局与字号控件验收（浏览器 Tauri mock 环境）。
 *
 * 覆盖三类真实回归点：
 * - 标题只出现一次：宿主标题栏（AppTitleBar）保留可见「设置」，骨架不再自绘第二条标题，
 *   内层标题只作为 1×1 的屏幕阅读器标题存在，不再占用 54px 标题带；
 * - 导航与分组：7 个分区单行可达（常规与窄窗口），低频的规范/资源收进具名小组；
 * - 字号控件：可直接输入 + 减/加步进、键盘操作、空值/非法/边界处理，保存后重开仍生效；
 * - 分组层级：一级分组标题（16px / 600）明显重于字段标签，组间间距大于组内行距，
 *   让用户先扫出分组、再在组内找字段（此前标题 14px / 400 比 600 的字段标签还轻）。
 *
 * 限制：浏览器模式没有 Tauri 传输层，`?window=settings` 与真实原生窗口的差异只在窗口外壳
 * （原生标题栏 / traffic lights）。布局、主题与设置持久化走的是同一份 React + localStorage 链路。
 */
import { expect, test, type Page } from "@playwright/test";

const SETTINGS_URL = "/?window=settings";

const TAB_HEADINGS: readonly (readonly [string, string])[] = [
  ["编辑器", "排版"],
  ["外观", "主题模式"],
  ["插件", "插件管理"],
  ["AI", "AI 设置"],
  ["快捷键", "快捷键设置"],
  ["软件更新", "软件更新"],
  ["通用", "语言"],
];

/** 统计"直接承载文本且实际占位"的「设置」节点，用来证明没有重复可见标题。 */
async function countVisibleTitleText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const hits: string[] = [];
    for (const element of document.querySelectorAll("span, h1, h2, p")) {
      if (element.children.length > 0) continue;
      if (element.textContent?.trim() !== "设置") continue;
      const rect = element.getBoundingClientRect();
      if (rect.width > 2 && rect.height > 2) hits.push(`${element.tagName}#${element.id}`);
    }
    return hits;
  });
}

async function readThemeSurfaces(page: Page) {
  return page.evaluate(() => {
    const section = document.querySelector("section[aria-labelledby='settings-shell-title']");
    const tablist = document.querySelector("[role='tablist']");
    const firstHeading = document.querySelector("h2");
    const spinbutton = document.querySelector("[role='spinbutton']");
    if (!section || !tablist || !firstHeading || !spinbutton) {
      throw new Error("settings surfaces are missing");
    }
    const sectionStyle = getComputedStyle(section);
    return {
      surface: sectionStyle.backgroundColor,
      text: sectionStyle.color,
      navSurface: getComputedStyle(tablist.parentElement ?? tablist).backgroundColor,
      heading: getComputedStyle(firstHeading).color,
      controlBorder: getComputedStyle(spinbutton).borderTopColor,
      controlSurface: getComputedStyle(spinbutton).backgroundColor,
    };
  });
}

test.describe("settings window: single title and compact navigation", () => {
  test("S-LAYOUT-1: 只保留宿主标题，内层标题不再可见也不再占位", async ({ page }) => {
    await page.goto(SETTINGS_URL);

    // 宿主标题栏在，导航可用（导航的无障碍名称仍然是「设置」）。
    await expect(page.getByRole("tablist", { name: "设置" })).toBeVisible();
    await expect(await countVisibleTitleText(page)).toHaveLength(1);

    // 骨架不再渲染自绘标题带；屏幕阅读器标题退化为 1×1 的隐藏标题。
    await expect(
      page.locator("section[aria-labelledby='settings-shell-title'] > header"),
    ).toHaveCount(0);
    const screenReaderTitle = page.locator("#settings-shell-title");
    await expect(screenReaderTitle).toHaveCount(1);
    const titleBox = await screenReaderTitle.boundingBox();
    expect(titleBox?.width ?? 0).toBeLessThanOrEqual(1);
    expect(titleBox?.height ?? 0).toBeLessThanOrEqual(1);

    // 标题带消失后，导航紧贴宿主标题栏（此前是 36 + 54 = 90px 起点）。
    const navBox = await page.getByRole("tablist", { name: "设置" }).boundingBox();
    expect(navBox?.y ?? Infinity).toBeLessThan(80);
  });

  test("S-LAYOUT-2: 7 个分区单行可达，各自的分组标题按预期出现", async ({ page }) => {
    await page.goto(SETTINGS_URL);

    const tabs = page.getByRole("tablist", { name: "设置" }).getByRole("tab");
    await expect(tabs).toHaveCount(TAB_HEADINGS.length);

    for (const [label, heading] of TAB_HEADINGS) {
      const tab = page.getByRole("tab", { name: label, exact: true });
      // 单行导航：标签文本就是全部内容，不再有第二行泛化说明。
      await expect(tab).toHaveText(label);
      await tab.click();
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    }

    // 迁移后每一项都仍可到达（字号、字体、显示开关、规范检查、图片资源）。
    await page.getByRole("tab", { name: "编辑器", exact: true }).click();
    await expect(page.getByRole("spinbutton", { name: "字号" })).toBeVisible();
    await expect(page.getByLabel("正文字体")).toBeVisible();
    await expect(page.getByLabel("代码字体")).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "显示代码块行号", exact: true })).toBeVisible();
    await expect(
      page.getByRole("checkbox", { name: "显示行内格式标记（**、*、~~、`）", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("checkbox", { name: "Markdown 实时规范检查", exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("图片资源目录")).toBeVisible();
  });

  test("S-LAYOUT-3: 窄窗口下导航转横向，所有分区仍可点到", async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 520 });
    await page.goto(SETTINGS_URL);

    const tablist = page.getByRole("tablist", { name: "设置" });
    await expect(tablist).toBeVisible();
    const navBox = await tablist.boundingBox();
    // 横向导航只占一行高度（纵向导航会远超 60px）。
    expect(navBox?.height ?? Infinity).toBeLessThan(60);

    for (const [label, heading] of TAB_HEADINGS) {
      await page.getByRole("tab", { name: label, exact: true }).click();
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    }

    const horizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(horizontalOverflow).toBeLessThanOrEqual(0);
  });

  test("S-LAYOUT-4: 深色与浅色主题都作用到窗口表面、导航与控件", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(SETTINGS_URL);
    await expect(page.getByRole("tablist", { name: "设置" })).toBeVisible();
    const dark = await readThemeSurfaces(page);

    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(SETTINGS_URL);
    await expect(page.getByRole("tablist", { name: "设置" })).toBeVisible();
    const light = await readThemeSurfaces(page);

    expect(light.surface).not.toBe(dark.surface);
    expect(light.navSurface).not.toBe(dark.navSurface);
    expect(light.controlSurface).not.toBe(dark.controlSurface);
    expect(light.controlBorder).not.toBe(dark.controlBorder);
    // 正文色始终与表面色不同（两个主题下都要可读）。
    expect(dark.text).not.toBe(dark.surface);
    expect(light.text).not.toBe(light.surface);
  });
});

test.describe("settings window: group hierarchy", () => {
  test("S-LAYOUT-5: 分组标题重于字段标签，组间间距大于组内行距", async ({ page }) => {
    await page.goto(SETTINGS_URL);
    await expect(page.getByRole("heading", { name: "排版", exact: true })).toBeVisible();

    const read = async (heading: string, labelText: string) =>
      page.evaluate(
        ({ target, label }) => {
          const panel = document.querySelector(
            "[role='tabpanel'][data-headlessui-state~='selected']",
          );
          // 穿透只包一个子节点的挂载层，找到真正的分组堆叠层
          let stack = panel?.querySelector(":scope > div") ?? null;
          while (stack && stack.children.length === 1 && stack.children[0].tagName === "DIV") {
            stack = stack.children[0];
          }
          if (!stack) throw new Error("settings panel stack is missing");
          const groups = [...stack.children];
          const titles = [...stack.querySelectorAll("h2")];
          const title = titles.find((el) => el.textContent?.trim() === target);
          if (!title) throw new Error(`missing group title: ${target}`);
          // 按字段文案显式定位：不先按 13px 筛，否则字号回归（如 14px）会被悄悄跳过。
          const fieldLabel = [...stack.querySelectorAll("span")].find(
            (el) => el.children.length === 0 && (el.textContent ?? "").trim() === label,
          );
          if (!fieldLabel) throw new Error(`missing field label: ${label}`);

          // 分组 = 标题 + 标题块之外的同级内容；组间间距从内容底部量到下一个标题顶部。
          const groupOf = (titleEl) =>
            groups.find((g) => g === titleEl || g.contains(titleEl)) ?? titleEl;
          const boxes = groups.map((group) => {
            const ownTitle = group.querySelector("h2");
            const content = [...group.children].find(
              (child) => child !== ownTitle && !(ownTitle && child.contains(ownTitle)),
            );
            return {
              titleTop: ownTitle ? ownTitle.getBoundingClientRect().top : null,
              contentBottom: content ? content.getBoundingClientRect().bottom : null,
            };
          });
          const index = groups.indexOf(groupOf(title));
          const current = boxes[index];
          const next = boxes[index + 1];
          const groupGap =
            next !== undefined && next.titleTop !== null && current.contentBottom !== null
              ? next.titleTop - current.contentBottom
              : null;
          const innerGap =
            [...(groupOf(title).children[1]?.children ?? [])]
              .map((el) => el.getBoundingClientRect())
              .map((rect, i, all) => (i === 0 ? null : rect.top - all[i - 1].bottom))
              .filter((gap): gap is number => gap !== null && gap > 0)
              .at(0) ?? null;

          const titleStyle = getComputedStyle(title);
          const labelStyle = getComputedStyle(fieldLabel);
          return {
            title: {
              fontSize: Number.parseFloat(titleStyle.fontSize),
              fontWeight: Number(titleStyle.fontWeight),
              color: titleStyle.color,
              left: Math.round(title.getBoundingClientRect().left),
            },
            label: {
              fontSize: Number.parseFloat(labelStyle.fontSize),
              fontWeight: Number(labelStyle.fontWeight),
            },
            groupGap: groupGap === null ? null : Math.round(groupGap),
            innerGap: innerGap === null ? null : Math.round(innerGap),
            contentLeft: Math.round(
              (groupOf(title).children[1] ?? groupOf(title)).getBoundingClientRect().left,
            ),
          };
        },
        { target: heading, label: labelText },
      );

    const editor = await read("排版", "正文字体");
    // 分组标题：16 CSS px、600 字重，并与内容左边缘对齐。
    expect(editor.title.fontSize).toBe(16);
    expect(editor.title.fontWeight).toBe(600);
    expect(editor.title.left).toBe(editor.contentLeft);
    // 字段标签保持可读但更轻：按文案定位后独立断言 13px 与 500，
    // 不让字号回归（如变成 14px）被其它 13px 字段顶包。
    expect(editor.label.fontSize).toBe(13);
    expect(editor.label.fontWeight).toBe(500);
    expect(editor.label.fontWeight).toBeLessThan(editor.title.fontWeight);
    // 组间 24px，大于组内行距，分组才不会被读成一片平铺字段。
    expect(editor.groupGap).toBe(24);
    expect(editor.innerGap).not.toBeNull();
    expect(editor.groupGap!).toBeGreaterThan(editor.innerGap!);

    // 内容更密的 AI 页遵循同一条规则：主要分组同样可扫，组间距离一致。
    await page.getByRole("tab", { name: "AI", exact: true }).click();
    await expect(page.getByRole("heading", { name: "本地 MCP 连接", exact: true })).toBeVisible();
    const ai = await read("AI 设置", "协议规范");
    expect(ai.title.fontSize).toBe(16);
    expect(ai.title.fontWeight).toBe(600);
    expect(ai.label.fontSize).toBe(13);
    expect(ai.label.fontWeight).toBe(500);
    expect(ai.groupGap).toBe(24);
  });
});

test.describe("settings window: font size control", () => {
  test("S-FONT-1: 字号可输入/步进/键盘操作，空值与越界被夹取，保存后重开仍是保存值", async ({
    page,
  }) => {
    await page.goto(SETTINGS_URL);

    // 常用排版项在首个分区的最上方。
    await expect(page.getByRole("heading", { name: "排版", exact: true })).toBeVisible();
    await expect(page.getByText("字号", { exact: true })).toBeVisible();
    const spin = page.getByRole("spinbutton", { name: "字号" });
    await expect(spin).toHaveValue("17");

    // 步进按钮：每次 1px。
    await page.getByRole("button", { name: "增大字号" }).click();
    await expect(spin).toHaveValue("18");
    await page.getByRole("button", { name: "减小字号" }).click();
    await expect(spin).toHaveValue("17");

    // 键盘：方向键步进 + 直接键入 + Enter 提交。
    await spin.focus();
    await page.keyboard.press("ArrowUp");
    await expect(spin).toHaveValue("18");
    await page.keyboard.press("ArrowDown");
    await expect(spin).toHaveValue("17");
    await spin.fill("20");
    await expect(spin).toHaveValue("20");
    await page.keyboard.press("Enter");

    // 空值：失焦后回退到最近一次有效值，不把空值写进草稿。
    await spin.fill("");
    await page.getByRole("heading", { name: "排版", exact: true }).click();
    await expect(spin).toHaveValue("20");

    // 上界：越界值提交时夹到 22，加号随之禁用。
    await spin.fill("99");
    await page.keyboard.press("Enter");
    await expect(spin).toHaveValue("22");
    await expect(page.getByRole("button", { name: "增大字号" })).toBeDisabled();

    // 下界：越界值提交时夹到 13，减号随之禁用。
    await spin.fill("3");
    await page.keyboard.press("Enter");
    await expect(spin).toHaveValue("13");
    await expect(page.getByRole("button", { name: "减小字号" })).toBeDisabled();

    // 非法输入：回退到最近一次有效值。
    await spin.fill("abc");
    await page.keyboard.press("Enter");
    await expect(spin).toHaveValue("13");

    // 保存一个与非默认值不同的字号，重开设置窗口后仍是它。
    await spin.fill("19");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "保存", exact: true }).click();

    await page.reload();
    await expect(page.getByRole("tablist", { name: "设置" })).toBeVisible();
    await expect(page.getByRole("spinbutton", { name: "字号" })).toHaveValue("19");
  });
});

test.describe("settings window: font size draft vs save", () => {
  test("S-FONT-5: 越界/空草稿直接点保存也按最近有效值落盘（不依赖 blur）", async ({ page }) => {
    // 原生 WKWebView 点击按钮不一定让输入框失焦：保存前的 pointerdown 必须先提交草稿。
    await page.goto(SETTINGS_URL);
    const spin = page.getByRole("spinbutton", { name: "字号" });
    await expect(spin).toHaveValue("17");

    // 越界草稿（未按 Enter、未失焦）→ 直接点保存：夹取到 22 后落盘。
    await spin.fill("99");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.reload();
    await expect(page.getByRole("spinbutton", { name: "字号" })).toHaveValue("22");

    // 空草稿 → 直接点保存：回退到最近一次有效值，不会写入空值。
    const reopened = page.getByRole("spinbutton", { name: "字号" });
    await reopened.fill("");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.reload();
    await expect(page.getByRole("spinbutton", { name: "字号" })).toHaveValue("22");
  });
});
