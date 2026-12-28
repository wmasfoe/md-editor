/**
 * @file settings-window-layout.spec.ts
 * @description 桌面设置窗口的布局与字号控件验收（浏览器 Tauri mock 环境）。
 *
 * 覆盖三类真实回归点：
 * - 标题只出现一次：宿主标题栏（AppTitleBar）保留可见「设置」，骨架不再自绘第二条标题，
 *   内层标题只作为 1×1 的屏幕阅读器标题存在，不再占用 54px 标题带；
 * - 导航与分组：7 个分区单行可达（常规与窄窗口），低频的规范/资源收进具名小组；
 * - 字号控件：可直接输入 + 减/加步进、键盘操作、空值/非法/边界处理，保存后重开仍生效；
 * - 分组层级（DESIGN.md §5.4 Apple 分组表）：一级分组标题 13px / 600 且左缩进 4px 对齐卡片内容，
 *   分组容器 rounded-xl（12px）承载 `--theme-card-bg`，组内字段行以 1px `--theme-hairline-soft`
 *   发丝线紧贴分隔（行间距 0），组与组之间保持 16px 轨道 + 4px 模块内边距的清晰分离。
 *
 * 限制：浏览器模式没有 Tauri 传输层，`?window=settings` 与真实原生窗口的差异只在窗口外壳
 * （原生标题栏 / traffic lights）。布局、主题与设置持久化走的是同一份 React + localStorage 链路。
 */
import { expect, test, type Page } from "@playwright/test";

const SETTINGS_URL = "/?window=settings";

async function saveSettingsAndWaitForSuccess(page: Page): Promise<void> {
  const savedToast = page.locator("[data-toast]").filter({ hasText: /^设置已保存。$/u });
  await expect(savedToast).toHaveCount(0);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(savedToast.first()).toBeVisible();
}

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

/** 分组表实测值（S-LAYOUT-5）：全部为 computed style / 布局矩形，不含实现细节。 */
interface GroupMeasurement {
  readonly title: { readonly fontSize: number; readonly fontWeight: number; readonly left: number };
  readonly label: { readonly fontSize: number; readonly fontWeight: number };
  readonly groupGap: number | null;
  readonly card: {
    readonly radius: number;
    readonly background: string;
    readonly shadow: string;
    readonly left: number;
  };
  readonly rows: {
    readonly count: number;
    readonly minHeight: number;
    readonly innerGaps: readonly number[];
    readonly divider: {
      readonly height: number;
      readonly insetLeft: number;
      readonly insetRight: number;
      readonly color: string;
    } | null;
  };
}

/** 把 `rgba(r, g, b, a)` / `rgb(r, g, b)` 的 alpha 拆出来（`transparent` 视为 0）。 */
function alphaOf(color: string): number {
  if (color === "transparent" || color === "") return 0;
  const match = /rgba?\(([^)]+)\)/u.exec(color);
  if (!match) return Number.NaN;
  const parts = match[1].split(",").map((part) => Number.parseFloat(part.trim()));
  return parts.length >= 4 ? parts[3] : 1;
}

/** Grouped Inset Card 契约校验（DESIGN.md §5.4）。 */
function assertGroupedInsetCard(measured: GroupMeasurement): void {
  // 分组标题：13px / 600，左缩进 4px 与卡片内容对齐。
  expect(measured.title.fontSize).toBe(13);
  expect(measured.title.fontWeight).toBe(600);
  expect(measured.title.left - measured.card.left).toBe(4);
  // 字段标签保持可读但更轻：13px / 500，字重严格小于分组标题。
  expect(measured.label.fontSize).toBe(13);
  expect(measured.label.fontWeight).toBe(500);
  expect(measured.label.fontWeight).toBeLessThan(measured.title.fontWeight);
  // 分组卡片：rounded-xl（12px）+ `--theme-card-bg` + 0.5px 发丝外环（无硬边框）。
  expect(measured.card.radius).toBe(12);
  expect(alphaOf(measured.card.background)).toBeGreaterThan(0);
  expect(measured.card.shadow).toContain("0.5px");
  // 组内字段行：最小 46px 高，行与行严格相邻，只靠发丝线分隔。
  expect(measured.rows.count).toBeGreaterThan(0);
  expect(measured.rows.minHeight).toBeGreaterThanOrEqual(46);
  for (const gap of measured.rows.innerGaps) expect(gap).toBe(0);
  expect(measured.rows.divider).not.toBeNull();
  expect(measured.rows.divider!.height).toBe(1);
  expect(measured.rows.divider!.insetLeft).toBe(14);
  expect(measured.rows.divider!.insetRight).toBe(14);
  // 发丝线颜色必须是极淡半透明（opacity ≤ 8%），不能退化成实线灰。
  const dividerAlpha = alphaOf(measured.rows.divider!.color);
  expect(dividerAlpha).toBeGreaterThan(0);
  expect(dividerAlpha).toBeLessThanOrEqual(0.08);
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
      // 该行在开关下方多了 `markdownlint` 说明文案，label 包裹后无障碍名称含说明，
      // 因此按前缀匹配（名称本身仍是「Markdown 实时规范检查」）。
      page.getByRole("checkbox", { name: /^Markdown 实时规范检查/u }),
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
  test("S-LAYOUT-5: Apple 分组表契约（13px/600 标题、rounded-xl 卡片、发丝线行分隔、组间分离）", async ({
    page,
  }) => {
    await page.goto(SETTINGS_URL);
    await expect(page.getByRole("heading", { name: "排版", exact: true })).toBeVisible();

    const read = async (heading: string, labelText: string): Promise<GroupMeasurement> =>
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

          const groupOf = (titleEl: Element) =>
            groups.find((g) => g === titleEl || g.contains(titleEl)) ?? titleEl;
          const currentGroup = groupOf(title);
          // 组间分离：从本组最后一个内容块的底部量到下一组标题顶部。
          const boxes = groups.map((group) => {
            const blocks = [...group.children].filter((child) => child.tagName !== "H2");
            const lastBlock = blocks.at(-1) ?? null;
            return {
              titleTop: group.querySelector("h2")?.getBoundingClientRect().top ?? null,
              contentBottom: lastBlock?.getBoundingClientRect().bottom ?? null,
            };
          });
          const index = groups.indexOf(currentGroup);
          const current = boxes[index];
          const next = boxes[index + 1];
          const groupGap = (() => {
            if (!current || !next) return null;
            if (current.contentBottom === null || next.titleTop === null) return null;
            return next.titleTop - current.contentBottom;
          })();

          // Grouped Inset Card：从字段行向上回溯到「有实底背景 + 圆角」的容器，
          // 即该字段所在的卡片。比「取分组里第一个 div」稳定：分组可能先有说明文字，
          // 也可能把多张卡片包在一个无底色的擦板（grid）里。
          let card: Element | null = null;
          for (
            let node = fieldLabel.parentElement;
            node !== null && node !== currentGroup;
            node = node.parentElement
          ) {
            const style = getComputedStyle(node);
            const hasSurface =
              style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
              style.backgroundColor !== "transparent";
            if (hasSurface && Number.parseFloat(style.borderTopLeftRadius) > 0) {
              card = node;
              break;
            }
          }
          if (!card) throw new Error(`missing group card: ${target}`);
          const rows = [...card.children].filter(
            (child) => getComputedStyle(child).position !== "absolute",
          );
          const cardStyle = getComputedStyle(card);
          // 卡片相邻字段行的真实间隙：发丝线分隔时上下行严格相邻（0px）。
          const rowRects = rows.map((row) => row.getBoundingClientRect());
          const innerGaps = rowRects
            .map((rect, i) => (i === 0 ? 0 : Math.round(rect.top - rowRects[i - 1].bottom)))
            .slice(1);
          // 发丝线：第二行的 `::before` 伪元素（内缩 14px 的 1px 发丝线）。
          const secondRow = rows[1];
          const divider = secondRow ? getComputedStyle(secondRow, "::before") : null;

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
            card: {
              radius: Number.parseFloat(cardStyle.borderTopLeftRadius),
              background: cardStyle.backgroundColor,
              shadow: cardStyle.boxShadow,
              left: Math.round(card.getBoundingClientRect().left),
            },
            rows: {
              count: rows.length,
              minHeight: Math.min(...rowRects.map((rect) => Math.round(rect.height))),
              innerGaps,
              divider: divider
                ? {
                    height: Number.parseFloat(divider.height),
                    insetLeft: Number.parseFloat(divider.left),
                    insetRight: Number.parseFloat(divider.right),
                    color: divider.backgroundColor,
                  }
                : null,
            },
          };
        },
        { target: heading, label: labelText },
      );

    const editor = await read("排版", "正文字体");
    assertGroupedInsetCard(editor);
    // 组间分离：分组轨道 gap-4（16px）+ 两侧分组模块 4px 内边距 = 24px，远大于组内行距（0）。
    expect(editor.groupGap).toBe(24);

    // 内容更密的 AI 页遵循同一条规则：Apple 分组表契约一致，组间不粘连。
    await page.getByRole("tab", { name: "AI", exact: true }).click();
    await expect(page.getByRole("heading", { name: "本地 MCP 连接", exact: true })).toBeVisible();
    await page.getByTestId("ai-cloud-toggle").check();
    await expect(page.getByRole("combobox", { name: "协议规范" })).toBeVisible();
    // 等待 200ms 渐进披露过渡结束再量卡片内部行高（WebKit 帧时序更慢）。
    await expect
      .poll(async () =>
        page
          .locator('[data-ai-engine-card="cloud"] [data-state="open"]')
          .evaluate((element) => Math.round(element.getBoundingClientRect().height)),
      )
      .toBeGreaterThan(120);
    const ai = await read("AI 设置", "协议规范");
    assertGroupedInsetCard(ai);
    expect(ai.groupGap).not.toBeNull();
    expect(ai.groupGap!).toBeGreaterThanOrEqual(16);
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
    await saveSettingsAndWaitForSuccess(page);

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
    await saveSettingsAndWaitForSuccess(page);
    await page.reload();
    await expect(page.getByRole("spinbutton", { name: "字号" })).toHaveValue("22");

    // 空草稿 → 直接点保存：回退到最近一次有效值，不会写入空值。
    const reopened = page.getByRole("spinbutton", { name: "字号" });
    await reopened.fill("");
    await saveSettingsAndWaitForSuccess(page);
    await page.reload();
    await expect(page.getByRole("spinbutton", { name: "字号" })).toHaveValue("22");
  });
});

/**
 * 字段行「标签被压成一字一行」的回归（S-FIELD-*）。
 *
 * 根因：`settingsInputClassName` 自带 `w-full`，历史写法在控件上再追加
 * `w-[220px]` / `w-[240px]`。Tailwind 把 `w-full` 排在任意值宽度之后，同 specificity
 * 下固定宽度失效 → 控件吃掉整行，`justify-between` 的左列被压到 min-content，
 * 中文标签逐字换行（实测「正文字体」47px / 2 行，「图片资源目录」0px / 6 行）。
 * 现在宽度只给右侧控件列容器（`settingsFieldControlClassName`），控件继续 `w-full`。
 */

/** 固定宽度控件列的字段行：Tab 名 + 标签文案。 */
const FIXED_CONTROL_ROWS: readonly (readonly [string, string])[] = [
  ["编辑器", "正文字体"],
  ["编辑器", "代码字体"],
  ["编辑器", "图片资源目录"],
  ["外观", "亮色主题"],
  ["外观", "暗色主题"],
  ["AI", "协议规范"],
  ["AI", "Endpoint"],
  ["AI", "Model"],
  ["AI", "API Key"],
  ["通用", "界面语言"],
];

/** 控件列宽度契约（DESIGN.md 静默控件：固定 220px，窄视口堆叠铺满）。 */
const CONTROL_COLUMN_WIDTH = 220;

const ALL_SETTINGS_TABS = ["编辑器", "外观", "插件", "AI", "快捷键", "软件更新", "通用"] as const;

interface FieldRowMeasurement {
  /** 标签标题文案（带说明的字段行只取标题，不含说明）。 */
  readonly label: string;
  /** 标签标题元素的实际（换行后）宽度。 */
  readonly labelWidth: number;
  readonly labelHeight: number;
  readonly lineHeight: number;
  /** 同一文案单行不换行时的宽度，用 nowrap 克隆量出。 */
  readonly oneLineWidth: number;
  readonly controlTag: string | null;
  readonly controlWidth: number | null;
  /** 控件列容器（`settingsFieldControlClassName`）的 display，外观页要求是 `grid`。 */
  readonly controlColumnDisplay: string;
  readonly controlColumnRowGap: string;
}

/** 等待选中的设置页内容就绪：AI 页默认双卡全关，测量字段行前展开云端卡。 */
async function waitForSelectedTabContent(page: Page, tab: string): Promise<void> {
  await expect(page.locator("[role='tabpanel'][data-headlessui-state~='selected']")).toBeVisible();
  if (tab === "AI") {
    await expect(page.getByRole("heading", { name: "AI 设置", exact: true })).toBeVisible();
    const cloudToggle = page.getByTestId("ai-cloud-toggle");
    if (!(await cloudToggle.isChecked())) await cloudToggle.check();
    await expect(page.getByRole("combobox", { name: "协议规范" })).toBeVisible();
    await expect
      .poll(async () =>
        page
          .locator('[data-ai-engine-card="cloud"] [data-state="open"]')
          .evaluate((element) => Math.round(element.getBoundingClientRect().height)),
      )
      .toBeGreaterThan(120);
  }
}

/** 读出当前选中设置页里所有「左侧标签 + 右侧控件」字段行的布局矩形。 */
async function measureFieldRows(page: Page): Promise<FieldRowMeasurement[]> {
  return page.evaluate(() => {
    const panel = document.querySelector("[role='tabpanel'][data-headlessui-state~='selected']");
    if (!panel) throw new Error("settings panel is missing");
    const controls = [
      ...panel.querySelectorAll("input:not([type='checkbox']):not([type='radio']), select"),
    ].filter((element) => element.getBoundingClientRect().width > 0);

    // 字段行 = 带 `min-h-[46px]` 契约的 flex 行（`settingsFieldRowClassName` /
    // `settingsRowClassName`）。不用 `display: flex` 向上找：步进器等嵌套控件自身也是
    // `inline-flex`（作为 flex 子项会 blockify 成 `flex`），会把整行误认成字段行。
    const rows = new Map<Element, Element>();
    for (const control of controls) {
      let row: Element | null = control.parentElement;
      while (row && row !== panel) {
        const minHeight = Number.parseFloat(getComputedStyle(row).minHeight);
        if (minHeight >= 46) break;
        row = row.parentElement;
      }
      if (row && row !== panel && !rows.has(row)) rows.set(row, control);
    }

    const measured: FieldRowMeasurement[] = [];
    for (const [row, control] of rows) {
      const column = [...row.children].find(
        (child) => !child.contains(control) && (child.textContent ?? "").trim().length > 0,
      );
      if (!column) continue;
      // 标题 = 列内第一个「纯文本叶子」，带说明的行据此跳过说明文字。
      const leaf =
        [...column.querySelectorAll("*")].find(
          (element) => element.children.length === 0 && (element.textContent ?? "").trim() !== "",
        ) ?? column;
      const style = getComputedStyle(leaf);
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
      const columnStyle = getComputedStyle(control.parentElement ?? control);
      measured.push({
        label: (leaf.textContent ?? "").trim(),
        labelWidth: box.width,
        labelHeight: box.height,
        lineHeight: Number.parseFloat(style.lineHeight),
        oneLineWidth,
        controlTag: control.tagName,
        controlWidth: control.getBoundingClientRect().width,
        controlColumnDisplay: columnStyle.display,
        controlColumnRowGap: columnStyle.rowGap,
      });
    }
    return measured;
  });
}

/** 字段行标签单行且不被压窄的最小断言集合。 */
function assertLabelsNotSqueezed(rows: readonly FieldRowMeasurement[]): void {
  for (const row of rows) {
    // 1) 单行：标签高度不超过 1.5 行（一字一行时为 6~18 行）。
    expect(
      row.labelHeight,
      `「${row.label}」标签高 ${row.labelHeight}px > 1.5 行（line-height ${row.lineHeight}px）`,
    ).toBeLessThanOrEqual(row.lineHeight * 1.5);
    // 2) 不被压窄：实际宽度不得小于同一文案单行宽度。
    expect(
      row.labelWidth,
      `「${row.label}」标签宽 ${row.labelWidth}px < 单行宽 ${row.oneLineWidth}px`,
    ).toBeGreaterThanOrEqual(row.oneLineWidth - 1);
    // 3) 单行宽度本来就 ≥60px 的标签，被压窄时宽度必须仍然 ≥60px。
    //    4 字中文标签（如「正文字体」）单行只有 52px，因此 60px 不能对全部标签一刀切。
    if (row.oneLineWidth >= 60) {
      expect(
        row.labelWidth,
        `「${row.label}」标签宽 ${row.labelWidth}px < 60px`,
      ).toBeGreaterThanOrEqual(60);
    }
  }
}

test.describe("settings window: field row control column", () => {
  test("S-FIELD-1: 固定宽度控件列统一 220px，标签全部单行（1100/900/760）", async ({ page }) => {
    for (const viewport of [
      { width: 1100, height: 860 },
      { width: 900, height: 860 },
      { width: 760, height: 860 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(SETTINGS_URL);
      await expect(page.getByRole("tablist", { name: "设置" })).toBeVisible();

      for (const [tab, label] of FIXED_CONTROL_ROWS) {
        await page.getByRole("tab", { name: tab, exact: true }).click();
        await waitForSelectedTabContent(page, tab);
        const rows = await measureFieldRows(page);
        const row = rows.find((entry) => entry.label === label);
        expect(row, `${viewport.width}px / ${tab} 页缺少字段行「${label}」`).toBeTruthy();
        expect(
          row!.labelHeight,
          `${viewport.width}px /「${label}」标签高 ${row!.labelHeight}px（应单行）`,
        ).toBeLessThanOrEqual(row!.lineHeight * 1.5);
        expect(row!.controlWidth, `${viewport.width}px /「${label}」控件宽度`).not.toBeNull();
        expect(row!.controlWidth!).toBeLessThanOrEqual(260);
        expect(row!.controlWidth!).toBeGreaterThanOrEqual(CONTROL_COLUMN_WIDTH - 1);
        expect(row!.controlWidth!).toBeLessThanOrEqual(CONTROL_COLUMN_WIDTH + 1);
        // 控件列令牌只负责宽度：外观页主题行仍是自己声明的两行网格（不在令牌里带 display）。
        if (tab === "外观") {
          expect(row!.controlColumnDisplay, `${viewport.width}px /「${label}」控件列 display`).toBe(
            "grid",
          );
          expect(row!.controlColumnRowGap, `${viewport.width}px /「${label}」控件列行间距`).toBe(
            "8px",
          );
        }
      }
    }
  });

  test("S-FIELD-2: ≥560px 视口下 7 个设置页的字段行标签都不被压窄", async ({ page }) => {
    for (const viewport of [
      { width: 1100, height: 860 },
      { width: 760, height: 860 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(SETTINGS_URL);
      await expect(page.getByRole("tablist", { name: "设置" })).toBeVisible();
      // 插件 / 软件更新页没有输入框字段行，因此计数在整个遍历上验。
      let measured = 0;
      for (const tab of ALL_SETTINGS_TABS) {
        await page.getByRole("tab", { name: tab, exact: true }).click();
        await waitForSelectedTabContent(page, tab);
        const rows = await measureFieldRows(page);
        measured += rows.length;
        assertLabelsNotSqueezed(rows);
      }
      expect(measured, `${viewport.width}px 下的字段行总数`).toBeGreaterThanOrEqual(10);
    }
  });

  test("S-FIELD-3: 窄视口（<560px）控件列随行堆叠铺满，不产生横向溢出", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 860 });
    await page.goto(SETTINGS_URL);
    await expect(page.getByRole("tablist", { name: "设置" })).toBeVisible();

    for (const tab of ALL_SETTINGS_TABS) {
      await page.getByRole("tab", { name: tab, exact: true }).click();
      await waitForSelectedTabContent(page, tab);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `${tab} 页横向溢出`).toBeLessThanOrEqual(0);
    }

    await page.getByRole("tab", { name: "编辑器", exact: true }).click();
    const rows = await measureFieldRows(page);
    const fontRow = rows.find((entry) => entry.label === "正文字体");
    expect(fontRow).toBeTruthy();
    // 堆叠后控件铺满整行（行宽 - 左右 px-3.5 内边距 = 28px）。
    const rowWidth = await page.evaluate(() => {
      const label = [...document.querySelectorAll("span")].find(
        (element) => element.children.length === 0 && element.textContent?.trim() === "正文字体",
      );
      const row = label?.closest("label");
      return row ? row.getBoundingClientRect().width : 0;
    });
    expect(fontRow!.controlWidth!).toBeGreaterThan(0);
    expect(fontRow!.controlWidth!).toBeCloseTo(rowWidth - 28, 0);
  });
});
