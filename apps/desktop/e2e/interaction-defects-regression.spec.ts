/**
 * 桌面端「交互体检」7 条缺陷的回归锁（只读体检报告：/tmp/inkpoint-audit/report.md）。
 *
 * 覆盖 #1 / #2 / #3（`bg-transparent` 压掉无伪类条件背景）、#5（窄窗抽屉 Esc / inert /
 * 焦点回归）、#6（媒体浮层关闭按钮压在顶栏「更多操作」上）、#7（模式切换按钮的
 * `aria-pressed` 与动作名矛盾）。#4 的文案与状态自动清除在
 * `codemirror-m2-code-block-toolbar-i18n.spec.ts` 与
 * `packages/editor/tests/wysiwyg/code-block-labels.test.ts` 里锁。
 *
 * 断言原则：只断言 `getComputedStyle` 实测值（light + dark 各跑一遍），不断言 className——
 * 缺陷本体的表现就是「className 正确、计算值错误」。
 */
import { expect, test, type Locator, type Page } from "@playwright/test";

const NORMAL_ROW = '[data-file-tree-node="/fixtures/m1-frontmatter.md"]';
const ACTIVE_ROW = '[data-file-tree-node="/fixtures/s1-scroll.md"]';
const TRANSPARENT = "rgba(0, 0, 0, 0)";
// Match the selected row fill checked by the file-tree keyboard regression.
const ACTIVE_TREE_FILL = "color-mix(in srgb, var(--theme-primary) 10%, transparent)";
/** 颜色过渡 120ms：读取计算值前先等过渡落定，避免读到中间帧。 */
const TRANSITION_SETTLE_MS = 220;

async function openFixturesWorkspace(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible();
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFolder());
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFixture("/fixtures/s1-scroll.md"));
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await expect(page.locator(ACTIVE_ROW)).toBeVisible();
  // 挂载后文件树会从「首个文件」重排到真正的当前文件，两行都有 120ms 颜色过渡；
  // 等过渡落定再读计算值，否则会读到中间帧（0.043 ≠ 0.09 就是这种假读数）。
  await page.waitForTimeout(TRANSITION_SETTLE_MS * 2);
}

/**
 * 把主题 token 解析成浏览器实际算出的颜色字符串。
 *
 * 直接比较 `rgba(155, 44, 62, 0.09)` 这类字面量会把测试焊死在某一版配色上；
 * 探针元素让断言与 `--theme-*` 定义保持同一事实来源（light/dark 都能跑同一份断言）。
 */
async function resolveBackgroundColor(page: Page, color: string): Promise<string> {
  return page.evaluate((value) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = value;
    document.body.append(probe);
    const computedColor = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return computedColor;
  }, color);
}

/** 读元素视口矩形（只读 x/y/right/bottom，避免整块 DOMRect 序列化失真）。 */
async function readRect(
  locator: Locator,
): Promise<{ x: number; y: number; right: number; bottom: number }> {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom };
  });
}

async function backgroundColor(locator: Locator): Promise<string> {
  return locator.evaluate((element) => getComputedStyle(element).backgroundColor);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`#1/#2 条件背景在 ${theme} 下真实生效（computed style）`, () => {
    test.beforeEach(async ({ page }) => {
      // 主题走 localStorage 初始化脚本：等价于用户在设置里选好主题后启动应用。
      await page.addInitScript((mode) => {
        localStorage.setItem("md-editor-settings", JSON.stringify({ theme: { mode } }));
      }, theme);
    });

    test("#1 顶栏「更多操作」菜单：普通项透明、键盘选中项拿到 --theme-control-hover", async ({
      page,
    }) => {
      await openFixturesWorkspace(page);
      const hoverColor = await resolveBackgroundColor(page, "var(--theme-control-hover)");

      const moreButton = page
        .locator('[data-testid="title-bar-actions"]')
        .getByRole("button", { name: "更多操作" });
      await moreButton.focus();
      await page.keyboard.press("Enter");
      const menu = page.locator('[role="menu"]').last();
      await expect(menu).toBeVisible();

      // 键盘下移一项：Headless UI 把该项标为 active focus（`focus` 渲染属性为真）。
      await page.keyboard.press("ArrowDown");
      const focusedItem = menu.locator('[data-headlessui-state*="active"]').first();
      await expect(focusedItem).toHaveCount(1);
      await page.waitForTimeout(TRANSITION_SETTLE_MS);
      expect(
        await backgroundColor(focusedItem),
        "键盘选中项的 hover 底色被无条件 bg-transparent 压掉了（#1 回归）",
      ).toBe(hoverColor);

      // 非选中项必须仍然透明：修复不能把菜单变成整片灰底。
      const idleItem = menu.locator("button").last();
      await expect(idleItem).not.toHaveAttribute("data-headlessui-state", /active/u);
      expect(await backgroundColor(idleItem)).toBe(TRANSPARENT);
    });

    test("#1 顶栏「文档度量」菜单：当前指标项拿到 --theme-primary-soft", async ({ page }) => {
      await openFixturesWorkspace(page);
      const primarySoft = await resolveBackgroundColor(page, "var(--theme-primary-soft)");

      // 触发器显示的是「{{count}} 词」这种数值标签（不是「词数」），按词尾定位最稳。
      const metricButton = page
        .locator('[data-testid="title-bar-actions"]')
        .getByRole("button", { name: /词$/u });
      await metricButton.click();
      const menu = page.locator('[role="menu"]').last();
      await expect(menu).toBeVisible();
      await page.waitForTimeout(TRANSITION_SETTLE_MS);
      // 默认指标（词数）是当前项：即使没有 focus，也必须有柔底胶囊。
      const currentItem = menu.locator("button").filter({ hasText: "词数" }).first();
      const currentItemBackground = await backgroundColor(currentItem);
      await expect(menu).toBeVisible();
      expect(currentItemBackground, "当前指标项的柔底被 bg-transparent 压掉了（#1 回归）").toBe(
        primarySoft,
      );
    });

    test("#2 文件树：普通行透明 / 悬停行 --theme-control-hover / 当前行主色柔底", async ({
      page,
    }) => {
      await openFixturesWorkspace(page);
      const hoverColor = await resolveBackgroundColor(page, "var(--theme-control-hover)");
      const activeFill = await resolveBackgroundColor(page, ACTIVE_TREE_FILL);
      const normalRow = page.locator(NORMAL_ROW);
      const activeRow = page.locator(ACTIVE_ROW);

      await expect(normalRow, "普通行默认态必须透明").toHaveCSS("background-color", TRANSPARENT);
      await expect(activeRow, "当前行必须有柔底胶囊（#2 回归）").toHaveCSS(
        "background-color",
        activeFill,
      );
      await normalRow.hover();
      await expect(normalRow, "普通行悬停底色").toHaveCSS("background-color", hoverColor);
      // 悬停必须能被移走，否则后续断言读到的是悬停色。
      await page.mouse.move(640, 700);
      await expect(normalRow, "移开指针后普通行回到透明").toHaveCSS(
        "background-color",
        TRANSPARENT,
      );
    });

    test("#2 大纲面板：当前项（aria-current）拿到 --theme-primary-soft", async ({ page }) => {
      await openFixturesWorkspace(page);
      const primarySoft = await resolveBackgroundColor(page, "var(--theme-primary-soft)");

      // 大纲的「当前项」是光标所在标题：把光标放进第一行标题（夹具首行是 `## Section 1`）。
      await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(3, 3));
      await page
        .locator('[data-testid="sidebar-top-tools"]')
        .getByRole("button", { name: "大纲", exact: true })
        .click();
      const currentItem = page.locator('nav button[aria-current="location"]').first();
      await expect(currentItem).toBeVisible();
      await page.waitForTimeout(TRANSITION_SETTLE_MS);
      expect(await backgroundColor(currentItem), "大纲当前项柔底（#2 回归）").toBe(primarySoft);
    });

    test("#2 搜索结果：当前命中行拿到 --theme-primary-soft", async ({ page }) => {
      await openFixturesWorkspace(page);
      const primarySoft = await resolveBackgroundColor(page, "var(--theme-primary-soft)");

      await page
        .locator('[data-testid="sidebar-top-tools"]')
        .getByRole("button", { name: "搜索文件" })
        .click();
      const searchInput = page.getByRole("search").getByRole("searchbox");
      await searchInput.fill("s1-scroll");
      // 搜索结果是 `.file-tree-scrollbar` 容器里的无 `data-file-tree-node` 行，避免误选文件树行。
      const activeResult = page
        .locator('.file-tree-scrollbar button[title="/fixtures/s1-scroll.md"]')
        .first();
      await expect(activeResult).toBeVisible();
      await page.waitForTimeout(TRANSITION_SETTLE_MS);
      expect(await backgroundColor(activeResult), "搜索当前命中行柔底（#2 回归）").toBe(
        primarySoft,
      );
    });
  });
}

test.describe("#3 当前打开文件行键盘聚焦有可见指示（WCAG 2.4.7）", () => {
  test("Tab 进入树聚焦当前文件行：保留当前柔底并叠加 2px 内环", async ({ page }) => {
    await openFixturesWorkspace(page);
    const activeFill = await resolveBackgroundColor(page, ACTIVE_TREE_FILL);
    const primary = await resolveBackgroundColor(page, "var(--theme-primary)");
    const activeTreeItem = page.locator('[data-file-tree-item="/fixtures/s1-scroll.md"]');
    const activeRow = page.locator(ACTIVE_ROW);

    // 树是单一 Tab 停靠点：前一控件（新建文件＋）→ 当前文件行 → 离开树。
    await page.locator('[data-testid="sidebar-top-tools"] button').last().focus();
    await page.keyboard.press("Tab");
    await expect(page.locator('[data-testid="file-tree-new-file"]')).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(activeTreeItem, "首次入树应聚焦当前可见文件").toBeFocused();
    expect(await page.locator('[role="treeitem"][tabindex="0"]').count()).toBe(1);

    await expect
      .poll(
        () =>
          activeRow.evaluate((element) => {
            const style = getComputedStyle(element);
            return {
              backgroundColor: style.backgroundColor,
              style: style.outlineStyle,
              width: style.outlineWidth,
              color: style.outlineColor,
              offset: style.outlineOffset,
            };
          }),
        { message: "当前文件柔底必须与 2px 焦点环并存" },
      )
      .toEqual({
        backgroundColor: activeFill,
        style: "solid",
        width: "2px",
        color: primary,
        offset: "-2px",
      });

    // 再按 Tab 必须离开树（不会逐行走过所有文件）。
    await page.keyboard.press("Tab");
    const stillOnTree = await page.evaluate(() => {
      const active = document.activeElement;
      return active instanceof Element && active.closest('[role="tree"]') !== null;
    });
    expect(stillOnTree).toBe(false);
  });
});

test.describe("#5 窄窗（<960px）抽屉：Esc 关闭、主区 inert、焦点不落 body", () => {
  test.use({ viewport: { width: 880, height: 700 } });

  test("Esc 关闭抽屉、主区解除 inert、焦点交给编辑器而非 body", async ({ page }) => {
    await openFixturesWorkspace(page);
    const editorSection = page.locator('section[aria-label="Markdown 编辑器"]');
    const aside = page.locator("aside").first();

    // 窄窗里打开工作区即展开抽屉（`openFolder` 会把侧栏置为可见），这里断言的正是
    // 用户实际看到的「抽屉 + 遮罩」模态形态。
    await expect(aside).toHaveAttribute("aria-hidden", "false");
    await expect(editorSection, "抽屉打开期间主区必须 inert").toHaveAttribute("inert");

    // Tab 不能穿到被遮住的主区（顶栏 + 编辑器）。
    await page.locator('[data-file-tree-item="/fixtures/s1-scroll.md"]').focus();
    for (let index = 0; index < 10; index += 1) {
      await page.keyboard.press("Tab");
      const inMainRegion = await page.evaluate(() => {
        const active = document.activeElement;
        const section = document.querySelector('section[aria-label="Markdown 编辑器"]');
        return Boolean(active && section && section.contains(active));
      });
      expect(inMainRegion, "抽屉打开时 Tab 不得进入主区（#5 回归）").toBe(false);
    }

    await page.locator('[data-file-tree-item="/fixtures/s1-scroll.md"]').focus();
    await page.keyboard.press("Escape");
    await expect(aside, "Esc 必须关闭抽屉（#5 回归）").toHaveAttribute("aria-hidden", "true");
    await expect(editorSection, "关闭后主区必须解除 inert").not.toHaveAttribute("inert");
    // 焦点去向归 `sidebar-focus.ts` + `SidebarCollapseAnnouncer` 统一所有（#357 引入）：
    // 折叠后顶栏「收起侧栏」按钮直接不渲染，因此「回到侧栏入口」在折叠态没有落点，
    // 契约改为「交给编辑器，永不落 body」——这里按新契约断言，比原来只盯一颗按钮更严。
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.className ?? ""))
      .toContain("cm-content");
    expect(
      await page.evaluate(() => document.activeElement === document.body),
      "收起后焦点不得停在 body（#5 回归）",
    ).toBe(false);
  });
});

test.describe("#6 媒体浮层避让桌面壳 40px 主顶栏", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  const PIXEL_PNG =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

  test("✕ 与顶栏「更多操作」矩形不相交，Esc 仍可关闭", async ({ page }) => {
    await openFixturesWorkspace(page);
    await page.evaluate(
      (png) =>
        window.__MD_EDITOR_E2E__!.replaceDocument(
          `# Media\n\n![pixel](data:image/png;base64,${png})\n`,
          "/tmp/media-viewer-inset.md",
        ),
      PIXEL_PNG,
    );
    await page.locator(".cm-md-image-widget__viewer").first().click({ force: true });

    const overlay = page.locator(".cm-md-media-viewer");
    await expect(overlay).toBeVisible();
    const close = page.locator(".cm-md-media-viewer__close");
    const moreButton = page
      .locator('[data-testid="title-bar-actions"]')
      .getByRole("button", { name: "更多操作" });
    await expect(moreButton).toBeVisible();

    const closeRect = await readRect(close);
    const moreRect = await readRect(moreButton);
    const overlaps =
      closeRect.x < moreRect.right &&
      moreRect.x < closeRect.right &&
      closeRect.y < moreRect.bottom &&
      moreRect.y < closeRect.bottom;
    expect(
      overlaps,
      `✕（${JSON.stringify(closeRect)}）与顶栏「更多操作」（${JSON.stringify(
        moreRect,
      )}）重叠（#6 回归）`,
    ).toBe(false);

    // 内容上缘同样避让：浮层根的上内边距等于主编辑窗口顶栏高度（40px）。
    expect(
      await overlay.evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingTop)),
    ).toBe(40);

    await page.keyboard.press("Escape");
    await expect(page.locator(".cm-md-media-viewer")).toHaveCount(0);
  });
});

test.describe("#7 模式切换按钮：动作名 + 无 aria-pressed", () => {
  test("可访问名随动作翻转，且不与 pressed 状态并存", async ({ page }) => {
    await openFixturesWorkspace(page);
    const wysiwygButton = page.getByRole("button", { name: "切换到源码" });
    await expect(wysiwygButton).not.toHaveAttribute("aria-pressed");
    await wysiwygButton.click();

    const sourceButton = page.getByRole("button", { name: "切换到所见即所得" });
    await expect(sourceButton).toBeVisible();
    await expect(sourceButton).not.toHaveAttribute("aria-pressed");
    await sourceButton.click();
    await expect(page.getByRole("button", { name: "切换到源码" })).toBeVisible();
  });
});
