import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const ROOT = "/fixtures/长名称-very-long-workspace-root-name-for-220px-sidebar";
const ACTIVE = `${ROOT}/00-current.md`;
const OTHER = `${ROOT}/01-另一文件-with-a-long-name.md`;
const EMPTY = `${ROOT}/02-empty`;
const ASSET = `${ROOT}/03-image.png`;
const NOTES = `${ROOT}/99-notes`;
const NESTED = `${NOTES}/nested`;
const MDX_NOTE = `${NESTED}/00-note.mdx`;
const MARKDOWN_NOTE = `${NESTED}/01-note.md`;
const LAST = `${NESTED}/19-note.md`;
const OUTPUT = resolve(
  process.env.MD_FILE_TREE_LAYOUT_SCREENSHOT_DIR ?? "test-results/file-tree-keyboard-layout",
);

test.use({
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
});

const item = (page: Page, path: string) => page.locator(`[data-file-tree-item="${path}"]`);
const row = (page: Page, path: string) => page.locator(`[data-file-tree-node="${path}"]`);
const plus = (page: Page) => page.getByTestId("file-tree-new-file");
const input = (page: Page) => page.locator("[data-file-tree-inline-input]");

async function openWorkspace(
  page: Page,
  theme: "light" | "dark",
  {
    builtinTheme = theme === "dark" ? "charcoal-dark" : "paper-light",
    lastNoteIndex = 19,
    includeAsset = false,
  }: {
    readonly builtinTheme?: string;
    readonly lastNoteIndex?: number;
    readonly includeAsset?: boolean;
  } = {},
) {
  await page.addInitScript(
    ({ mode, root, selectedTheme }) => {
      localStorage.setItem(
        "md-editor-settings",
        JSON.stringify({
          theme: { mode, [mode]: { source: "builtin", builtinTheme: selectedTheme } },
          ai: { styleLearning: { enabled: true } },
        }),
      );
      localStorage.setItem(`md-editor:file-tree:collapsed:${encodeURIComponent(root)}`, "[]");
    },
    { mode: theme, root: ROOT, selectedTheme: builtinTheme },
  );
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 15_000 });
  const files = Object.fromEntries(
    [
      ACTIVE,
      OTHER,
      MDX_NOTE,
      ...Array.from(
        { length: lastNoteIndex },
        (_, i) => `${NESTED}/${String(i + 1).padStart(2, "0")}-note.md`,
      ),
    ].map((path) => [path, "# Workspace note\n"]),
  );
  if (includeAsset) files[ASSET] = "fixture image";
  await page.evaluate(
    async ({ root, active, empty, documents }) => {
      const e2e = window.__MD_EDITOR_E2E__!;
      e2e.setWorkspaceRoot(root);
      e2e.setWorkspaceFiles(documents);
      e2e.setWorkspaceEmptyDirectories([empty]);
      await e2e.openFolder();
      await e2e.openFixture(active);
    },
    { root: ROOT, active: ACTIVE, empty: EMPTY, documents: files },
  );
  const sidebar = page.locator("[data-sidebar-surface]");
  await expect(sidebar).toHaveAttribute("aria-hidden", "false");
  await expect(sidebar).toHaveAttribute("data-panel-motion", "idle");
  await expect(sidebar).not.toHaveAttribute("inert");
  await expect(page.locator("html")).toHaveAttribute("data-theme-builtin", builtinTheme);
  await expect(item(page, ACTIVE)).toHaveAttribute("aria-selected", "true");
}

async function capture(page: Page, name: string) {
  await mkdir(OUTPUT, { recursive: true });
  await page.screenshot({ path: resolve(OUTPUT, `${name}.png`), animations: "disabled" });
}

// WebKit uses the Safari shortcut that includes buttons in sequential focus navigation.
function tabKeys(browserName: string) {
  return browserName === "webkit"
    ? { tab: "Alt+Tab", backTab: "Alt+Shift+Tab" }
    : { tab: "Tab", backTab: "Shift+Tab" };
}

async function enterTreeWithTab(page: Page, tab: string) {
  const search = page.getByTestId("sidebar-top-tools").getByRole("button").last();
  await search.focus();
  await page.keyboard.press(tab);
  await expect(plus(page)).toBeFocused();
  await page.keyboard.press(tab);
  await expect(item(page, ACTIVE)).toBeFocused();
}

async function expectNoSidebarOverflow(page: Page) {
  const fit = await page.locator("[data-sidebar-surface]").evaluate((sidebar) => {
    const tree = sidebar.querySelector("[data-file-tree-root]")!;
    return sidebar.scrollWidth === sidebar.clientWidth && tree.scrollWidth === tree.clientWidth;
  });
  expect(fit).toBe(true);
}

async function textContrast(
  text: Locator,
  surfaceToken: string,
  overlays: readonly string[],
  ink: "color" | "stroke" = "color",
) {
  return text.evaluate(
    async (element, { surface, layers, inkProperty }) => {
      const paintedLayers = layers.map((selector) => element.closest(selector)!);
      await Promise.all(
        paintedLayers.flatMap((layer) => layer.getAnimations().map((a) => a.finished)),
      );
      const context = document.createElement("canvas").getContext("2d")!;
      const paint = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      };
      const luminance = () => {
        const [red, green, blue] = Array.from(context.getImageData(0, 0, 1, 1).data, (value) => {
          const channel = value / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
      };
      paint(getComputedStyle(document.documentElement).getPropertyValue(surface).trim());
      for (const layer of paintedLayers) {
        paint(getComputedStyle(layer).backgroundColor);
      }
      const background = luminance();
      paint(getComputedStyle(element)[inkProperty]);
      const foreground = luminance();
      return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
    },
    { surface: surfaceToken, layers: overlays, inkProperty: ink },
  );
}

for (const [builtinTheme, mode] of [
  ["paper-light", "light"],
  ["kami-light", "light"],
  ["github-light", "light"],
  ["gothic-light", "light"],
  ["charcoal-dark", "dark"],
  ["kami-dark", "dark"],
  ["night-dark", "dark"],
] as const) {
  test(`原主题边栏底色与文件树文字和图标对比度 ${builtinTheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.emulateMedia({ colorScheme: mode === "dark" ? "light" : "dark" });
    await openWorkspace(page, mode, { builtinTheme, includeAsset: true });
    const sidebar = page.locator("[data-sidebar-surface]");
    const colors = await sidebar.evaluate((aside) => {
      const marker = document.createElement("span");
      marker.style.backgroundColor = "var(--theme-chrome)";
      aside.append(marker);
      const chrome = getComputedStyle(marker).backgroundColor;
      marker.remove();
      return {
        chrome,
        surface: getComputedStyle(aside).backgroundColor,
        toolbar: getComputedStyle(aside.querySelector('[data-testid="sidebar-top-bar"]')!)
          .backgroundColor,
      };
    });
    expect(colors.surface).toBe(colors.chrome);
    expect(colors.toolbar).toBe(colors.chrome);
    const current = row(page, ACTIVE);
    await expect(current).toHaveCSS("font-weight", "600");
    const assetIcon = row(page, ASSET).locator("svg");
    await expect(assetIcon).toHaveCSS("width", "15px");
    await expect(assetIcon).toHaveCSS("height", "15px");
    await expect(assetIcon).toHaveCSS("stroke-width", "1.5px");

    const layers = ["[data-file-tree-node]"];
    for (const path of [ACTIVE, OTHER, EMPTY, ASSET]) {
      const entry = row(page, path);
      const ratio = await textContrast(entry, "--theme-chrome", layers);
      expect(ratio, `${builtinTheme} text: ${path}`).toBeGreaterThanOrEqual(4.5);
      const glyph = entry.locator("svg");
      await expect(glyph).toHaveCount(1);
      const iconRatio = await textContrast(glyph, "--theme-chrome", layers, "stroke");
      expect(iconRatio, `${builtinTheme} icon: ${path}`).toBeGreaterThanOrEqual(3);
    }

    // Remove the enhancement to exercise the real CSS fallback on current engines.
    const removedEnhancement = await page.evaluate(() => {
      for (const sheet of document.styleSheets) {
        if (sheet.href && new URL(sheet.href).origin !== location.origin) continue;
        const index = Array.from(sheet.cssRules).findIndex(
          (rule) =>
            rule instanceof CSSSupportsRule && rule.cssText.includes("--file-tree-accent-weight"),
        );
        if (index === -1) continue;
        sheet.deleteRule(index);
        return true;
      }
      return false;
    });
    expect(removedEnhancement).toBe(true);
    const fallbackRatio = await textContrast(current, "--theme-chrome", layers);
    expect(fallbackRatio, `${builtinTheme} fallback text`).toBeGreaterThanOrEqual(4.5);
  });
}

async function dragSidebarTo(page: Page, width: number) {
  const resizer = page.getByRole("separator", { name: "调整侧栏宽度" });
  const handle = (await resizer.boundingBox())!;
  const y = handle.y + 120;
  await page.mouse.move(handle.x + handle.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(width, y, { steps: 10 });
  await page.mouse.up();
}

const readIconShape = async (glyph: Locator) =>
  glyph.evaluate((element) => {
    const path = element.querySelector("path")!;
    const { x, y, width, height } = path.getBBox();
    const { stroke, strokeWidth } = getComputedStyle(path);
    return {
      viewBox: element.getAttribute("viewBox"),
      x,
      y,
      width,
      height,
      stroke,
      strokeWidth,
    };
  });

for (const scale of [1, 2]) {
  test.describe(`MDX 文件图标 ${scale}×`, () => {
    test.use({ deviceScaleFactor: scale });

    for (const theme of ["light", "dark"] as const) {
      test(`220px ${theme} ${scale}×：MDX 与 Markdown 折角轮廓等重，代码符号独立可见`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 1280, height: 720 });
        await openWorkspace(page, theme);
        await dragSidebarTo(page, 220);
        await expect(page.locator("[data-sidebar-surface]")).toHaveAttribute(
          "data-sidebar-width",
          "220",
        );
        expect(await page.evaluate(() => window.devicePixelRatio)).toBe(scale);

        const mdx = row(page, MDX_NOTE).locator("svg");
        const markdown = row(page, MARKDOWN_NOTE).locator("svg");
        await expect(mdx).toHaveCount(2);
        await expect(markdown).toHaveCount(1);
        await expect(mdx.last()).toBeVisible();
        const silhouette = await readIconShape(mdx.first());
        expect(silhouette).toEqual(await readIconShape(markdown));
        const code = await readIconShape(mdx.last());
        expect(code).toMatchObject({
          viewBox: silhouette.viewBox,
          stroke: silhouette.stroke,
          strokeWidth: silhouette.strokeWidth,
        });
        expect(code.x).toBeGreaterThan(silhouette.x);
        expect(code.x + code.width).toBeLessThan(silhouette.x + silhouette.width);
        expect(code.y + code.height).toBeLessThan(silhouette.y + silhouette.height);
        await capture(page, `mdx-220-${theme}-${scale}x`);
      });
    }
  });
}

test("长工作区标题保持独立的折叠箭头和新建入口，文件树按参考对齐", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openWorkspace(page, "light");

  const sidebar = page.locator("[data-sidebar-surface]");
  const header = row(page, ROOT);
  const title = header.locator(":scope > span").first();
  const arrowSlot = header.locator(":scope > span").last();
  const newFile = plus(page);
  const current = row(page, ACTIVE);

  for (const width of [272, 220]) {
    if (width === 220) await dragSidebarTo(page, width);
    await expect(sidebar).toHaveAttribute("data-sidebar-width", String(width));
    const sidebarBox = (await sidebar.boundingBox())!;
    const roots = [
      (await title.boundingBox())!,
      (await arrowSlot.boundingBox())!,
      (await newFile.boundingBox())!,
    ];
    expect(roots[0].x - sidebarBox.x).toBe(18);
    expect(roots[0].y + roots[0].height / 2 - sidebarBox.y).toBeCloseTo(65, 0);
    expect(roots[0].x + roots[0].width).toBeLessThan(roots[1].x);
    expect(roots[1].x + roots[1].width).toBeLessThan(roots[2].x);
    expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(title).toHaveCSS("text-overflow", "ellipsis");
    await expect(title).toHaveCSS("font-size", "12px");
    await expect(title).toHaveCSS("font-weight", "600");
    const currentBox = (await current.boundingBox())!;
    expect(currentBox.x - sidebarBox.x).toBe(10);
    expect(sidebarBox.x + width - (currentBox.x + currentBox.width)).toBe(10);
    expect(currentBox.y - (await header.boundingBox())!.y).toBe(32);
    await expect(current).toHaveCSS("border-radius", "8px");
    await expect(current).toHaveCSS("font-weight", "600");
    await expectNoSidebarOverflow(page);
  }

  const arrowBox = (await arrowSlot.boundingBox())!;
  const plusBox = (await newFile.boundingBox())!;
  await item(page, ROOT).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(item(page, ROOT)).toBeFocused();
  await expect(item(page, ROOT)).toHaveAttribute("aria-expanded", "false");
  await expect(item(page, ACTIVE)).toHaveCount(0);
  await expect(arrowSlot.locator("svg")).toBeVisible();
  expect((await arrowSlot.boundingBox())!.x).toBeCloseTo(arrowBox.x, 0);
  expect(await newFile.boundingBox()).toEqual(plusBox);
  await page.keyboard.press("ArrowRight");
  await expect(item(page, ROOT)).toHaveAttribute("aria-expanded", "true");
  await expect(item(page, ACTIVE)).toHaveAttribute("aria-selected", "true");

  await newFile.click();
  await expect(input(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(newFile).toBeFocused();
  await expectNoSidebarOverflow(page);
});

for (const theme of ["light", "dark"] as const) {
  test(`220px ${theme} 文件树双向 Tab、焦点和当前文件、空目录、末行及命名`, async ({
    page,
    browserName,
  }) => {
    const { tab, backTab } = tabKeys(browserName);
    await page.setViewportSize({ width: 1280, height: 720 });
    const lastPath = `${NESTED}/99-note.md`;
    await openWorkspace(page, theme, { lastNoteIndex: 99 });
    await dragSidebarTo(page, 220);
    await expect(page.locator("aside")).toHaveAttribute("data-sidebar-width", "220");
    await expectNoSidebarOverflow(page);

    await enterTreeWithTab(page, tab);
    await page.keyboard.press("ArrowDown");
    await expect(item(page, OTHER)).toBeFocused();
    await expect(item(page, OTHER)).toHaveAttribute("aria-selected", "false");
    const currentAndFocus = await row(page, OTHER).evaluate((focused, active) => {
      const current = document.querySelector(`[data-file-tree-node="${active}"]`)!;
      return {
        focusedOutline: getComputedStyle(focused).outlineWidth,
        currentOutline: getComputedStyle(current).outlineStyle,
        focusedBackground: getComputedStyle(focused).backgroundColor,
        currentBackground: getComputedStyle(current).backgroundColor,
      };
    }, ACTIVE);
    expect(currentAndFocus.focusedOutline).toBe("2px");
    expect(currentAndFocus.currentOutline).toBe("none");
    expect(currentAndFocus.currentBackground).not.toBe(currentAndFocus.focusedBackground);
    for (const path of [ACTIVE, OTHER, EMPTY]) {
      const name = row(page, path).locator(":scope > span").last();
      const contrast = await textContrast(name, "--theme-chrome", ["[data-file-tree-node]"]);
      console.log(`TREE_CONTRAST ${theme} ${path} ${contrast.toFixed(2)}`);
      expect(contrast).toBeGreaterThanOrEqual(4.5);
    }
    await capture(page, `220-${theme}-current-and-focus`);

    await page.keyboard.press("ArrowDown");
    await expect(item(page, EMPTY)).toBeFocused();
    const slot = row(page, EMPTY).locator(":scope > span").first();
    await expect(slot.locator("svg")).toHaveCount(0);
    await expect(slot).toHaveCSS("width", "15px");
    await expect(item(page, EMPTY)).not.toHaveAttribute("aria-expanded");
    await capture(page, `220-${theme}-empty-focus`);
    await page.keyboard.press("End");
    await expect(item(page, lastPath)).toBeFocused();
    const last = (await row(page, lastPath).boundingBox())!;
    const tree = (await page.locator("[data-file-tree-root]").boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(tree.y + tree.height - 51);
    await capture(page, `220-${theme}-end`);

    const treeScroll = page.locator("[data-file-tree-root]");
    await expect(treeScroll).not.toHaveJSProperty("scrollTop", 0);
    await page.keyboard.press("Home");
    await expect(item(page, ROOT)).toBeFocused();
    await expect(treeScroll).toHaveJSProperty("scrollTop", 0);
    await capture(page, `220-${theme}-home-root`);
    await expect(treeScroll).toHaveJSProperty("scrollTop", 0);
    await expect(item(page, ROOT)).toBeFocused();
    await page.keyboard.press("End");
    await expect(item(page, lastPath)).toBeFocused();

    // 确认浏览器双向遍历经过同一棵树的唯一 Tab 停靠点。
    await page.keyboard.press(tab);
    await expect(
      page.getByRole("region", { name: "编辑视图控制" }).getByRole("button").first(),
    ).toBeFocused();
    await page.keyboard.press(backTab);
    await expect(item(page, lastPath)).toBeFocused();
    await page.keyboard.press(backTab);
    await expect(plus(page)).toBeFocused();
    await capture(page, `220-${theme}-plus`);
    await page.keyboard.press(backTab);
    await expect(page.getByTestId("sidebar-top-tools").getByRole("button").last()).toBeFocused();
    await page.keyboard.press(tab);
    await expect(plus(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(input(page)).toBeFocused();
    await expect(input(page)).toHaveValue("untitled.md");
    await expectNoSidebarOverflow(page);
    await capture(page, `220-${theme}-naming`);
    await page.keyboard.press("Escape");
    await expect(plus(page)).toBeFocused();
    await page.keyboard.press(tab);
    await expect(item(page, lastPath)).toBeFocused();
    await expect(item(page, ACTIVE)).toHaveAttribute("aria-selected", "true");
  });
}

test("空目录鼠标和键盘不折叠，首项与末项双向切换语义，且可拖入", async ({ page }) => {
  await openWorkspace(page, "light");
  const directory = item(page, EMPTY);
  const directoryRow = row(page, EMPTY);
  const slot = directoryRow.locator(":scope > span").first();
  await directoryRow.click();
  await expect(directory).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  await expect(directory).toBeFocused();
  await expect(directory).not.toHaveAttribute("aria-expanded");
  // 折叠状态是持久数据，确认空目录没有产生隐藏的展开/折叠切换。
  const collapsed = () =>
    page.evaluate((root) => {
      const saved = localStorage.getItem(
        `md-editor:file-tree:collapsed:${encodeURIComponent(root)}`,
      );
      return saved ? (JSON.parse(saved) as string[]) : [];
    }, ROOT);
  expect(await collapsed()).not.toContain(EMPTY);
  await directoryRow.click();
  expect(await collapsed()).not.toContain(EMPTY);

  await directoryRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "新建文件", exact: true }).click();
  await expect(input(page)).toBeFocused();
  await expect(directory).not.toHaveAttribute("aria-expanded");
  await expect(slot.locator("svg")).toHaveCount(0);
  await input(page).fill("first.md");
  await page.keyboard.press("Enter");
  const created = `${EMPTY}/first.md`;
  await expect(item(page, created)).toBeFocused();
  await expect(directory).toHaveAttribute("aria-expanded", "true");
  await expect(slot.locator("svg")).toBeVisible();
  // The rotating chevron changes its bounding box during the transition, not the layout slot.
  await expect(slot).toHaveCSS("width", "15px");
  await capture(page, "empty-first-child");

  await row(page, created).click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除", exact: true }).click();
  await expect(item(page, created)).toHaveCount(0);
  await expect(directory).not.toHaveAttribute("aria-expanded");
  await expect(slot.locator("svg")).toHaveCount(0);
  await expect(slot).toHaveCSS("width", "15px");
  // 保留删除后的下一行焦点回退，再用键盘回到空目录检查持焦和占位。
  await expect(item(page, NOTES)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(directory).toBeFocused();
  await capture(page, "empty-after-last-child");

  const source = (await row(page, OTHER).boundingBox())!;
  const target = (await directoryRow.boundingBox())!;
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await expect(directoryRow).toHaveAttribute("data-drop-target", "active");
  await page.mouse.up();
  await expect(item(page, OTHER)).toHaveCount(0);
  await expect(item(page, `${EMPTY}/${OTHER.split("/").at(-1)}`)).toBeVisible();
  await expect(directory).toHaveAttribute("aria-expanded", "true");
  await expect(slot.locator("svg")).toBeVisible();
});

async function inspectMenu(menu: Locator) {
  await expect(menu).toBeVisible();
  await menu.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
  return menu.evaluate(
    (element) =>
      new Promise<{
        readonly rect: { x: number; y: number; width: number; height: number };
        readonly intersection: { x: number; y: number; width: number; height: number };
        readonly sidebarRight: number;
        readonly radius: string;
        readonly hits: ReadonlyArray<{ name: string; hit: boolean }>;
      }>((resolveMetrics) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          resolveMetrics({
            rect: entry.boundingClientRect.toJSON(),
            intersection: entry.intersectionRect.toJSON(),
            sidebarRight: document.querySelector("aside")!.getBoundingClientRect().right,
            radius: getComputedStyle(element).borderRadius,
            hits: Array.from(element.querySelectorAll("button[role=menuitem]"), (button) => {
              const box = button.getBoundingClientRect();
              const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
              return { name: button.textContent!.trim(), hit: button.contains(hit) };
            }),
          });
        });
        observer.observe(element);
      }),
  );
}

for (const { width, height, theme } of [
  { width: 880, height: 700, theme: "light" },
  { width: 760, height: 520, theme: "light" },
  { width: 760, height: 520, theme: "dark" },
] as const) {
  test(`${width}×${height} ${theme} 抽屉稳态下根与文件菜单完整命中，Esc 逐层退回`, async ({
    page,
    browserName,
  }) => {
    const { tab, backTab } = tabKeys(browserName);
    await page.setViewportSize({ width, height });
    await openWorkspace(page, theme);
    await expectNoSidebarOverflow(page);
    const aside = page.locator("aside");
    const viewport = `${width}x${height}-${theme}`;
    const menu = page.getByRole("menu");
    const sidebar = (await aside.boundingBox())!;

    await enterTreeWithTab(page, tab);
    await page.keyboard.press("ArrowDown");
    await expect(item(page, OTHER)).toBeFocused();
    await page.keyboard.press(backTab);
    await expect(plus(page)).toBeFocused();
    await page.keyboard.press(tab);
    await expect(item(page, OTHER)).toBeFocused();
    await capture(page, `drawer-${viewport}-keyboard`);
    await page.keyboard.press("End");
    await expect(item(page, LAST)).toBeFocused();
    const endRow = (await row(page, LAST).boundingBox())!;

    async function expectUnclippedMenu(kind: "root" | "file", anchorY: number) {
      const metrics = await inspectMenu(menu);
      console.log(`MENU_LAYOUT ${viewport} ${kind} ${JSON.stringify(metrics)}`);
      expect(metrics.intersection).toEqual(metrics.rect);
      expect(metrics.rect.x).toBeGreaterThanOrEqual(8);
      expect(metrics.rect.y).toBeGreaterThanOrEqual(8);
      expect(metrics.rect.x + metrics.rect.width).toBeGreaterThan(metrics.sidebarRight);
      expect(metrics.rect.x + metrics.rect.width).toBeLessThanOrEqual(width - 8);
      expect(metrics.rect.y + metrics.rect.height).toBeLessThanOrEqual(anchorY + 1);
      expect(metrics.radius).toBe("12px");
      expect(metrics.hits).toHaveLength(kind === "root" ? 3 : 9);
      expect(metrics.hits.filter(({ hit }) => !hit)).toEqual([]);
      const menuItems = menu.getByRole("menuitem");
      const actions =
        kind === "root"
          ? [menuItems.first()]
          : [menuItems.first(), menu.getByRole("menuitem", { name: "删除", exact: true })];
      for (const action of actions) {
        for (const token of ["--theme-chrome", "--theme-surface"]) {
          const contrast = await textContrast(action, token, [".ink-glass-surface", "button"]);
          console.log(
            `MENU_CONTRAST ${viewport} ${await action.textContent()} ${token} ${contrast.toFixed(2)}`,
          );
          expect(contrast).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (const button of await menuItems.all()) {
        await button.click({ trial: true });
      }
      await capture(page, `drawer-${viewport}-${kind}-menu`);
    }

    const blankY = height - 42;
    await page.mouse.click(sidebar.width - 60, blankY, { button: "right" });
    await expectUnclippedMenu("root", blankY);
    // 点击菜单以外的抽屉空白处，仅关闭菜单。
    await page.mouse.click(100, height - 18);
    await expect(menu).toHaveCount(0);
    await expect(aside).toHaveAttribute("aria-hidden", "false");

    const anchorY = endRow.y + endRow.height / 2;
    await page.mouse.click(endRow.x + endRow.width - 10, anchorY, { button: "right" });
    await expectUnclippedMenu("file", anchorY);
    // 菜单覆盖编辑区侧的按钮仍属于原文件，不应落到抽屉遮罩。
    await menu.getByRole("menuitem", { name: "重命名" }).click();
    await expect(input(page)).toBeFocused();
    await expect(input(page)).toHaveValue("19-note.md");
    await page.keyboard.press("Escape");
    await expect(item(page, LAST)).toBeFocused();
    await expect(aside).toHaveAttribute("aria-hidden", "false");
    await row(page, LAST).click({ button: "right" });
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(item(page, LAST)).toBeFocused();
    await expect(aside).toHaveAttribute("aria-hidden", "false");
    await capture(page, `drawer-${viewport}-escape-row`);

    await page.keyboard.press("Escape");
    await expect(aside).toHaveAttribute("aria-hidden", "true");
    await expect(aside).toHaveAttribute("data-panel-motion", "idle");
    await expect(page.locator(".cm-content")).toBeFocused();
    await capture(page, `drawer-${viewport}-escape-editor`);

    if (theme === "dark") {
      // The portal's focused item also vacates when a shortcut closes the drawer.
      await page.keyboard.press("Meta+Shift+B");
      await expect(aside).toHaveAttribute("data-panel-motion", "idle");
      await expect(aside).not.toHaveAttribute("inert");
      await row(page, LAST).click({ button: "right" });
      await expect(menu.getByRole("menuitem").first()).toBeFocused();
      await page.keyboard.press("Meta+Shift+B");
      await expect(menu).toHaveCount(0);
      await expect(aside).toHaveAttribute("aria-hidden", "true");
      await expect(page.locator(".cm-content")).toBeFocused();
    }
  });
}
