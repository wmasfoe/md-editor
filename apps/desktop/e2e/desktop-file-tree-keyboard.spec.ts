/**
 * 桌面文件树键盘操作（A3）——隔离 Playwright 实按验收。
 *
 * 覆盖：
 * - 单选 ARIA tree / roving tabindex / 当前文件柔底与 2px 内环并存（宣纸 / 炭焙）；
 * - 首次入树聚焦可见当前文件，再入回上次聚焦行；＋位于树前行集合之前但视觉仍在根行右端；
 * - 方向键只走可见行、Home/End、展开/折叠/父项回退、折叠后跳过隐藏子树、滚动避开底部 52px；
 * - 改名与新建：Esc 取消不触发失焦保存、Enter 只提交一次、失焦提交、IME 候选不提交；
 * - 刷新 / 删除 / 重命名后的焦点恢复与滚入视口；空格/点击/辅助技术激活只执行一次；
 * - 220px 长根名、空目录、窄抽屉分层 Esc、macOS 真机键位；
 * - Windows/Linux 键位用隔离 userAgent 模拟（真实平台鼠标/键盘事件仍由 Chromium 派发）。
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { WORKSPACE_SEARCH_MAX_BYTES } from "../src/app/search/workspace-search-types";

const ROOT_NAME = "根目录超长名称-very-long-workspace-root-name-for-220px-sidebar";
const ROOT = `/fixtures/${ROOT_NAME}`;
const ALPHA = `${ROOT}/00-alpha.md`;
const LONG_FILE = `${ROOT}/01-中文长文件名-这是一个非常非常长的文件名-very-long-english-file-name.md`;
const EMPTY_DIR = `${ROOT}/02-空目录-empty`;
const ASSETS_DIR = `${ROOT}/03-assets`;
const COVER = `${ASSETS_DIR}/cover.png`;
const NOTES = `${ROOT}/99-notes`;
const README = `${NOTES}/00-readme.md`;
const NESTED = `${NOTES}/01-nested`;
const ACTIVE = `${NESTED}/00-deep.md`;
const SECOND = `${NESTED}/01-二级子项-第二个文件-very-long-name.md`;
const LAST = `${NESTED}/20-deep-file-20-long-name.md`;
const RENAMED_LONG = `${ROOT}/renamed-中文-very-long-name.md`;

const SCREENSHOT_DIR = process.env.MD_FILE_TREE_SCREENSHOT_DIR
  ? resolve(process.env.MD_FILE_TREE_SCREENSHOT_DIR)
  : resolve("test-results/file-tree-keyboard");

const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const WINDOWS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const LINUX_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// Playwright 的 Desktop Chrome 设备默认下发 Windows UA（即使宿主是 macOS）。
// 本 spec 用真实 macOS UA 作为基准，Windows/Linux 行为在下方嵌套 describe 中单独模拟并如实标注。
test.use({ userAgent: MAC_UA });

function workspaceFiles(): Record<string, string> {
  const files: Record<string, string> = {
    [ALPHA]: "# Alpha\n\nalpha-body-中文\n",
    [LONG_FILE]: "# Long\n",
    [COVER]: "",
    [README]: "# Notes readme\n",
    [ACTIVE]: "# Deep\n\ndeep-body-中文\n",
    [SECOND]: "# Second\n",
  };
  for (let index = 2; index <= 20; index += 1) {
    const suffix = String(index).padStart(2, "0");
    files[`${NESTED}/${suffix}-deep-file-${suffix}-long-name.md`] = `# Deep ${suffix}\n`;
  }
  return files;
}

async function openTreeWorkspace(
  page: Page,
  options: {
    readonly theme?: "light" | "dark";
    readonly root?: string;
    readonly files?: Record<string, string>;
    readonly emptyDirs?: readonly string[];
    readonly active?: string;
  } = {},
): Promise<void> {
  const root = options.root ?? ROOT;
  const files = options.files ?? workspaceFiles();
  const emptyDirs = options.emptyDirs ?? [EMPTY_DIR];
  const active = options.active ?? ACTIVE;
  if (options.theme) {
    await page.addInitScript((mode) => {
      localStorage.setItem("md-editor-settings", JSON.stringify({ theme: { mode } }));
    }, options.theme);
  }
  await page.addInitScript(
    ({ rootPath, collapsed }) => {
      localStorage.setItem(
        `md-editor:file-tree:collapsed:${encodeURIComponent(rootPath)}`,
        JSON.stringify(collapsed),
      );
    },
    { rootPath: root, collapsed: [ASSETS_DIR] },
  );
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 15_000 });
  await page.evaluate(
    ({ rootPath, documents, dirs }) => {
      const editor = window.__MD_EDITOR_E2E__!;
      editor.setWorkspaceRoot(rootPath);
      editor.setWorkspaceFiles(documents);
      editor.setWorkspaceEmptyDirectories(dirs);
    },
    { rootPath: root, documents: files, dirs: emptyDirs },
  );
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFolder());
  await expect(page.locator("aside")).toHaveAttribute("data-panel-motion", "idle");
  await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), active);
  await expect
    .poll(() => page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath))
    .toBe(active);
  await expect(treeItem(page, root)).toBeVisible();
}

// Option+Tab enables sequential focus of buttons under the WebKit project's macOS defaults.
function tabKeys(browserName: string) {
  return browserName === "webkit"
    ? { tab: "Alt+Tab", backTab: "Alt+Shift+Tab" }
    : { tab: "Tab", backTab: "Shift+Tab" };
}

function treeItem(page: Page, path: string): Locator {
  return page.locator(`[data-file-tree-item="${path}"]`);
}

function treeRow(page: Page, path: string): Locator {
  return page.locator(`[data-file-tree-node="${path}"]`);
}

function inlineInput(page: Page): Locator {
  return page.locator("[data-file-tree-inline-input]");
}

function newFileButton(page: Page): Locator {
  return page.locator('[data-testid="file-tree-new-file"]');
}

async function activeDocumentPath(page: Page): Promise<string | null> {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath);
}

async function editorMarkdown(page: Page): Promise<string> {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.markdown ?? "");
}

async function resolveBackgroundColor(page: Page, color: string): Promise<string> {
  return page.evaluate((value) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = value;
    document.body.append(probe);
    const computed = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return computed;
  }, color);
}

async function rowComputedStyle(page: Page, path: string) {
  return treeRow(page, path).evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      backgroundColor: style.backgroundColor,
      color: style.color,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
      outlineOffset: style.outlineOffset,
    };
  });
}

async function resizeSidebarTo(page: Page, width: number): Promise<void> {
  const handle = page.getByRole("separator", { name: "调整侧栏宽度" });
  const box = await handle.boundingBox();
  if (!box) throw new Error("missing sidebar resize handle");
  const startX = box.x + box.width / 2;
  const y = box.y + 120;
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(width + 20, y, { steps: 8 });
  await page.mouse.move(width, y, { steps: 2 });
  await page.mouse.up();
  await expect(page.locator("aside")).toHaveAttribute("data-sidebar-width", String(width));
}

async function expectRowFullyVisibleAboveFade(page: Page, path: string): Promise<void> {
  const metrics = await page.evaluate((targetPath) => {
    const scroll = document.querySelector<HTMLElement>("[data-file-tree-root]")!;
    const row = document.querySelector<HTMLElement>(`[data-file-tree-node="${targetPath}"]`)!;
    const dock = document.querySelector<HTMLElement>('[aria-label="编辑视图控制"]');
    const scrollRect = scroll.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const dockRect = dock?.getBoundingClientRect() ?? null;
    return {
      scrollTop: scrollRect.top,
      scrollBottom: scrollRect.bottom,
      rowTop: rowRect.top,
      rowBottom: rowRect.bottom,
      dockTop: dockRect?.top ?? null,
    };
  }, path);
  // 完整可见，且避开底部 52px 渐隐层与悬浮工具按钮。
  expect(metrics.rowTop).toBeGreaterThanOrEqual(metrics.scrollTop - 0.5);
  expect(metrics.rowBottom).toBeLessThanOrEqual(metrics.scrollBottom - 52 + 1);
  if (metrics.dockTop !== null) {
    expect(metrics.rowBottom).toBeLessThanOrEqual(metrics.dockTop - 0.5);
  }
}

for (const theme of ["light", "dark"] as const) {
  test(`ARIA tree 结构、单一 Tab 停靠点与当前文件柔底 + 2px 内环并存（${theme}）`, async ({
    page,
    browserName,
  }) => {
    const { tab, backTab } = tabKeys(browserName);
    await openTreeWorkspace(page, { theme });

    const tree = page.getByRole("tree");
    await expect(tree).toBeVisible();
    await expect(tree).toHaveAttribute("aria-label", "文件树");
    await expect(tree).not.toHaveAttribute("aria-multiselectable");
    // 名称只读本行名称（不能把子节点文字拼进父 treeitem 的可访问名）。
    await expect(page.getByRole("treeitem", { name: "99-notes", exact: true })).toHaveCount(1);
    await expect(page.getByRole("treeitem", { name: "01-nested", exact: true })).toHaveCount(1);
    const hint = page.locator("[data-file-tree-keyboard-hint]");
    await expect(hint).toContainText("方向键");
    await expect(hint).toContainText("Return");
    await expect(hint).toContainText("⌘↓");

    // 单选 ARIA tree：每层只读本行名称、带层级；展开态只给可展开目录。
    const rootItem = treeItem(page, ROOT);
    const notesItem = treeItem(page, NOTES);
    const nestedItem = treeItem(page, NESTED);
    const activeItem = treeItem(page, ACTIVE);
    const emptyItem = treeItem(page, EMPTY_DIR);
    const assetsItem = treeItem(page, ASSETS_DIR);
    const readmeItem = treeItem(page, README);

    await expect(rootItem).toHaveAttribute("role", "treeitem");
    await expect(rootItem).toHaveAttribute("aria-level", "1");
    await expect(rootItem).toHaveAttribute("aria-label", ROOT_NAME);
    await expect(notesItem).toHaveAttribute("role", "treeitem");
    await expect(notesItem).toHaveAttribute("aria-level", "2");
    await expect(notesItem).toHaveAttribute("aria-label", "99-notes");
    await expect(nestedItem).toHaveAttribute("aria-level", "3");
    await expect(nestedItem).toHaveAttribute("aria-label", "01-nested");
    await expect(readmeItem).toHaveAttribute("aria-level", "3");
    await expect(readmeItem).toHaveAttribute("aria-label", "00-readme.md");
    await expect(activeItem).toHaveAttribute("aria-level", "4");
    await expect(activeItem).toHaveAttribute("aria-label", "00-deep.md");

    await expect(rootItem).toHaveAttribute("aria-expanded", "true");
    await expect(notesItem).toHaveAttribute("aria-expanded", "true");
    await expect(nestedItem).toHaveAttribute("aria-expanded", "true");
    await expect(assetsItem).toHaveAttribute("aria-expanded", "false");
    await expect(activeItem).not.toHaveAttribute("aria-expanded");
    await expect(emptyItem).not.toHaveAttribute("aria-expanded");
    await expect(activeItem).toHaveAttribute("aria-selected", "true");
    await expect(rootItem).toHaveAttribute("aria-selected", "false");
    await expect(page.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);

    // 树内正常浏览没有内嵌按钮；data-file-tree-node 在实际行命中区。
    await expect(page.locator('[role="tree"] button')).toHaveCount(0);
    await expect(treeRow(page, ACTIVE).locator("xpath=..")).toHaveAttribute(
      "data-file-tree-item",
      ACTIVE,
    );

    // 单一 Tab 停靠点：首次入树优先可见当前文件（identity 独立于激活文件的 DOM 顺序）。
    await expect(page.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);
    await expect(activeItem).toHaveAttribute("tabindex", "0");

    const selectedFill = await resolveBackgroundColor(
      page,
      "color-mix(in srgb, var(--theme-primary) 10%, transparent)",
    );
    const selectedInk = await resolveBackgroundColor(
      page,
      `color-mix(in srgb, var(--theme-primary) ${theme === "light" ? 84 : 58}%, var(--theme-title))`,
    );
    const primary = await resolveBackgroundColor(page, "var(--theme-primary)");
    await page.locator('[data-testid="sidebar-top-tools"] button').last().focus();
    await page.keyboard.press(tab);
    await expect(newFileButton(page)).toBeFocused();
    const plusFocusStyle = await newFileButton(page).evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineColor: style.outlineColor,
        outlineOffset: style.outlineOffset,
      };
    });
    expect(plusFocusStyle.outlineStyle).toBe("solid");
    expect(plusFocusStyle.outlineWidth).toBe("2px");
    expect(plusFocusStyle.outlineColor).toBe(primary);
    expect(plusFocusStyle.outlineOffset).toBe("1px");
    await page.keyboard.press(tab);
    await expect(activeItem).toBeFocused();
    await expect(page.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);

    // 当前文件柔底 + 2px 内环同时存在；颜色来自主题 token（浅/深一致）。
    await expect
      .poll(() => rowComputedStyle(page, ACTIVE))
      .toEqual({
        backgroundColor: selectedFill,
        color: selectedInk,
        outlineStyle: "solid",
        outlineWidth: "2px",
        outlineColor: primary,
        outlineOffset: "-2px",
      });

    // ＋ 是独立 28px 按钮、图标约 13px，位于根行右端但不遮挡根名；焦点环可见。
    const plusBox = await newFileButton(page).boundingBox();
    const plusIconBox = await newFileButton(page).locator("svg").boundingBox();
    expect(plusBox?.width).toBeCloseTo(28, 0);
    expect(plusBox?.height).toBeCloseTo(28, 0);
    expect(plusIconBox?.width).toBeGreaterThan(11);
    expect(plusIconBox?.width).toBeLessThan(15);
    await expect(newFileButton(page)).toHaveAttribute("aria-label", `在${ROOT_NAME}中新建文件`);
    const rootRowBox = await treeRow(page, ROOT).boundingBox();
    expect(rootRowBox && plusBox && rootRowBox.x + rootRowBox.width).toBeLessThanOrEqual(
      plusBox.x - 3,
    );

    await mkdir(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, `tree-active-focus-${theme}.png`),
    });

    // 双向离开：Tab 离开树，Shift+Tab 回到上次聚焦行，再 Shift+Tab 到＋。
    await page.keyboard.press(tab);
    const afterTabInTree = await page.evaluate(() => {
      const active = document.activeElement;
      return active instanceof Element && active.closest('[role="tree"]') !== null;
    });
    expect(afterTabInTree).toBe(false);
    await page.keyboard.press(backTab);
    await expect(activeItem).toBeFocused();
    await page.keyboard.press(backTab);
    await expect(newFileButton(page)).toBeFocused();
  });
}

test("方向键只移动可见行、Home/End、折叠父项回退、空目录与滚动避让", async ({
  page,
  browserName,
}) => {
  const { tab, backTab } = tabKeys(browserName);
  await openTreeWorkspace(page);

  // 从＋ Tab 入树（当前可见文件）。
  await newFileButton(page).focus();
  await page.keyboard.press(tab);
  await expect(treeItem(page, ACTIVE)).toBeFocused();

  // 焦点独立于打开文件：下移到下一可见行，不改变当前文档。
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, SECOND)).toBeFocused();
  expect(await activeDocumentPath(page)).toBe(ACTIVE);

  // Tab 离开再回来仍回上次键盘聚焦行（不是当前文件）。
  await page.keyboard.press(tab);
  await page.keyboard.press(backTab);
  await expect(treeItem(page, SECOND)).toBeFocused();

  await page.keyboard.press("Home");
  await expect(treeItem(page, ROOT)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(treeItem(page, ROOT)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(treeItem(page, ROOT)).toBeFocused();

  // 可见顺序：root → 00-alpha → 01-长名 → 02-空目录 → 03-assets → 99-notes。
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, ALPHA)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, LONG_FILE)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, EMPTY_DIR)).toBeFocused();
  await expect(treeItem(page, EMPTY_DIR)).not.toHaveAttribute("aria-expanded");

  // 空目录不可展开：→ 不动；← 回最近可见父行。
  await page.keyboard.press("ArrowRight");
  await expect(treeItem(page, EMPTY_DIR)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(treeItem(page, ROOT)).toBeFocused();

  // 展开 / 进入首子项 / 回父项 / 折叠 / 跳过隐藏子树。
  await page.keyboard.press("End");
  await expect(treeItem(page, LAST)).toBeFocused();

  // 末行完整可见：避开底部 52px 渐隐与工具按钮。
  await expectRowFullyVisibleAboveFade(page, LAST);

  await page.keyboard.press("End");
  await expect(treeItem(page, LAST)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, LAST)).toBeFocused();

  // 折叠深层目录：从子文件 ← 回父行，再 ← 折叠，保持焦点在父行并保持可见。
  await page.keyboard.press("ArrowLeft");
  await expect(treeItem(page, NESTED)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(treeItem(page, NESTED)).toBeFocused();
  await expect(treeItem(page, NESTED)).toHaveAttribute("aria-expanded", "false");
  await expect(treeItem(page, ACTIVE)).toHaveCount(0);
  await expect(treeItem(page, SECOND)).toHaveCount(0);
  await expectRowFullyVisibleAboveFade(page, NESTED);

  // 已折叠目录 → 展开并继续到首子项。
  await page.keyboard.press("ArrowRight");
  await expect(treeItem(page, NESTED)).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowRight");
  await expect(treeItem(page, ACTIVE)).toBeFocused();

  // 折叠 03-assets 后向下跳过隐藏的 cover.png：展开 → 进首子项 → 回父项 → 折叠。
  await treeItem(page, ASSETS_DIR).focus();
  await page.keyboard.press("ArrowRight");
  await expect(treeItem(page, COVER)).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(treeItem(page, COVER)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(treeItem(page, ASSETS_DIR)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(treeItem(page, ASSETS_DIR)).toHaveAttribute("aria-expanded", "false");
  await expect(treeItem(page, COVER)).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, NOTES)).toBeFocused();

  // 鼠标换行后，Tab 离开再回来沿用鼠标点的行。
  await treeItem(page, ASSETS_DIR).focus();
  await treeRow(page, ASSETS_DIR).click();
  await expect(treeItem(page, ASSETS_DIR)).toBeFocused();
  await expect(treeItem(page, ASSETS_DIR)).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press(tab);
  await page.keyboard.press(backTab);
  await expect(treeItem(page, ASSETS_DIR)).toBeFocused();

  // 全程未把按键送进正文，当前文档仍为初始文件。
  expect(await activeDocumentPath(page)).toBe(ACTIVE);
  expect(await editorMarkdown(page)).toContain("deep-body-中文");

  // 宽窗下树行 Esc 逐层退出回正文（编辑器），不会停在 body。
  await treeItem(page, ALPHA).focus();
  await page.keyboard.press("Escape");
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.className ?? ""))
    .toContain("cm-content");
});

test("macOS 真机键位：Return 改名 / 不可改名行默认激活；Cmd+↓ 打开；空格与点击/AT 只触发一次", async ({
  page,
}) => {
  test.skip(process.platform !== "darwin", "真实 macOS 平台键位需在 macOS 上运行");
  await openTreeWorkspace(page);

  // A DOM click and an actual Markdown open measure different parts of the activation.
  const openedPaths = () =>
    page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().platform.openedMarkdownPaths);
  const before = await openedPaths();
  await page.evaluate(
    (paths) => {
      for (const path of paths) {
        const target = document.querySelector(`[data-file-tree-item="${path}"]`)!;
        target.setAttribute("data-observed-clicks", "0");
        target.addEventListener("click", () => {
          const count = Number(target.getAttribute("data-observed-clicks"));
          target.setAttribute("data-observed-clicks", String(count + 1));
        });
      }
    },
    [ALPHA, LONG_FILE],
  );

  await treeItem(page, ALPHA).focus();
  await page.keyboard.press(" ");
  await expect.poll(() => activeDocumentPath(page)).toBe(ALPHA);
  await expect(treeItem(page, ALPHA)).toHaveAttribute("data-observed-clicks", "0");
  expect(await openedPaths()).toEqual([...before, ALPHA]);

  await treeItem(page, LONG_FILE).focus();
  await treeRow(page, LONG_FILE).click();
  await expect.poll(() => activeDocumentPath(page)).toBe(LONG_FILE);
  await expect(treeItem(page, LONG_FILE)).toHaveAttribute("data-observed-clicks", "1");
  expect(await openedPaths()).toEqual([...before, ALPHA, LONG_FILE]);

  // Simulated AT activation dispatches a click directly on the treeitem.
  await treeItem(page, ALPHA).evaluate((target) => (target as HTMLElement).click());
  await expect.poll(() => activeDocumentPath(page)).toBe(ALPHA);
  await expect(treeItem(page, ALPHA)).toHaveAttribute("data-observed-clicks", "1");
  expect(await openedPaths()).toEqual([...before, ALPHA, LONG_FILE, ALPHA]);

  // macOS Return 在可改名行开始改名（只打开输入框，不打开文件）。
  await treeItem(page, LONG_FILE).focus();
  const docBeforeRename = await activeDocumentPath(page);
  await page.keyboard.press("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await expect(inlineInput(page)).toHaveValue(
    "01-中文长文件名-这是一个非常非常长的文件名-very-long-english-file-name.md",
  );
  expect(await activeDocumentPath(page)).toBe(docBeforeRename);

  // Esc 取消：不触发失焦保存、不改名、焦点回原行。
  await page.keyboard.press("Escape");
  await expect(inlineInput(page)).toHaveCount(0);
  await expect(treeItem(page, LONG_FILE)).toBeFocused();
  await expect(treeRow(page, LONG_FILE)).toBeVisible();
  await expect(treeItem(page, RENAMED_LONG)).toHaveCount(0);

  // Return 确认改名：新行出现、焦点恢复到新行、旧行消失、只提交一次。
  await page.keyboard.press("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.type("renamed-中文-very-long-name");
  await page.keyboard.press("Enter");
  await expect(treeItem(page, RENAMED_LONG)).toHaveCount(1);
  await expect(treeItem(page, LONG_FILE)).toHaveCount(0);
  await expect(inlineInput(page)).toHaveCount(0);
  await expect(treeItem(page, RENAMED_LONG)).toBeFocused();
  expect(await activeDocumentPath(page)).toBe(docBeforeRename);

  // 不可改名行（根）Return 做默认激活：折叠/展开根目录，不出现改名输入框。
  await treeItem(page, ROOT).focus();
  await page.keyboard.press("Enter");
  await expect(inlineInput(page)).toHaveCount(0);
  await expect(treeItem(page, ROOT)).toHaveAttribute("aria-expanded", "false");
  await expect(treeItem(page, RENAMED_LONG)).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(treeItem(page, ROOT)).toHaveAttribute("aria-expanded", "true");

  // Cmd+↓ 打开；带额外修饰键不打开（精确匹配）。
  await treeItem(page, README).focus();
  await page.keyboard.press("Meta+ArrowDown");
  await expect.poll(() => activeDocumentPath(page)).toBe(README);
  await treeItem(page, ALPHA).focus();
  await page.keyboard.press("Meta+Shift+ArrowDown");
  await page.keyboard.press("Meta+Alt+ArrowDown");
  await page.keyboard.press("Meta+ArrowDown");
  await expect.poll(() => activeDocumentPath(page)).toBe(ALPHA);

  expect(await openedPaths()).toEqual([...before, ALPHA, LONG_FILE, ALPHA, README, ALPHA]);

  // 带修饰 Return / F2 不进入改名。
  await treeItem(page, ALPHA).focus();
  await page.keyboard.press("Shift+Enter");
  await expect(inlineInput(page)).toHaveCount(0);
  await page.keyboard.press("Meta+Enter");
  await expect(inlineInput(page)).toHaveCount(0);
  await page.keyboard.press("F2");
  await expect(inlineInput(page)).toHaveCount(0);

  // 失焦提交：输入新名后点击编辑器，只提交一次改名，且不把焦点抢回树。
  await treeItem(page, RENAMED_LONG).focus();
  await page.keyboard.press("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.type("blur-commit-name");
  await page.locator(".cm-content").click();
  const blurredRename = `${ROOT}/blur-commit-name.md`;
  await expect(treeItem(page, blurredRename)).toHaveCount(1);
  await expect(treeItem(page, RENAMED_LONG)).toHaveCount(0);
  await expect(inlineInput(page)).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.classList.contains("cm-content") ?? false),
    )
    .toBe(true);
  expect(await activeDocumentPath(page)).toBe(ALPHA);

  // 非树行字符键入不会落入正文。
  const markdownBefore = await editorMarkdown(page);
  await treeItem(page, ALPHA).focus();
  await page.keyboard.press("x");
  expect(await editorMarkdown(page)).toBe(markdownBefore);
});

test("树行与新建按钮不接管正文选区或写入历史", async ({ page, browserName }) => {
  await openTreeWorkspace(page, { active: ALPHA });
  await treeItem(page, LONG_FILE).focus();
  await page.keyboard.press("Enter");
  await inlineInput(page).fill("selection-probe.md");
  const editor = page.locator(".cm-content");
  await editor.click();
  await expect(treeItem(page, `${ROOT}/selection-probe.md`)).toBeVisible();

  const readDocument = () =>
    page.evaluate(() => {
      const { snapshot, renderer } = window.__MD_EDITOR_E2E__!.getDiagnostics();
      return {
        markdown: renderer?.markdown,
        path: snapshot.filePath,
        revision: snapshot.contentRevision,
        dirty: snapshot.isDirty,
        undo: renderer?.undoDepth,
      };
    });
  const before = await readDocument();
  // Retain a real, non-empty DOM selection, as opposed to setting a synthetic Range.
  await page.keyboard.press("Shift+ArrowLeft");
  await treeItem(page, ALPHA).focus();
  expect(
    await editor.evaluate((el) => {
      const selection = el.ownerDocument.getSelection();
      return !!selection && !selection.isCollapsed && el.contains(selection.anchorNode);
    }),
  ).toBe(true);
  await page.keyboard.press("Meta+c");
  await page.keyboard.press("x");
  await expect(treeItem(page, ALPHA)).toBeFocused();
  expect(await readDocument()).toEqual(before);

  await editor.click();
  await page.keyboard.press("ArrowLeft");
  await newFileButton(page).focus();
  for (const key of ["x", "Backspace", "Delete"]) await page.keyboard.press(key);
  await expect(newFileButton(page)).toBeFocused();
  expect(await readDocument()).toEqual(before);

  await page.keyboard.press(tabKeys(browserName).tab);
  const tabStop = page.locator('[data-file-tree-item][tabindex="0"]');
  await expect(tabStop).toBeFocused();
  await page.keyboard.press("Home");
  for (const key of ["x", "Backspace", "Delete"]) await page.keyboard.press(key);
  await expect(treeItem(page, ROOT)).toBeFocused();
  expect(await readDocument()).toEqual(before);

  await editor.click();
  await page.keyboard.press("q");
  const edited = await readDocument();
  expect(edited.markdown).toContain("q");
  expect(edited.revision).toBe(before.revision + 1);
  expect(edited.dirty).toBe(true);
  expect(edited.undo).toBe((before.undo ?? 0) + 1);
  expect(await page.evaluate(() => window.__MD_EDITOR_E2E__!.undo())).toBe(true);
  expect(await editorMarkdown(page)).toBe(before.markdown);
});

test("＋ 焦点往返、IME 候选不创建、Esc 只取消并回＋（220px 长根名 / 深层末行 / 折叠根）", async ({
  page,
  browserName,
}) => {
  const { tab, backTab } = tabKeys(browserName);
  await openTreeWorkspace(page);
  await resizeSidebarTo(page, 220);
  const aside = page.locator("aside");
  await expect(aside).toHaveAttribute("data-sidebar-width", "220");

  // 220px 下无横向滚动（树容器与侧栏）。
  const overflow = await page.evaluate(() => {
    const tree = document.querySelector<HTMLElement>("[data-file-tree-root]")!;
    const asideEl = document.querySelector<HTMLElement>("aside")!;
    const rootRow = document.querySelector<HTMLElement>(
      '[data-file-tree-node="/fixtures/根目录超长名称-very-long-workspace-root-name-for-220px-sidebar"]',
    )!;
    return {
      treeScrollWidth: tree.scrollWidth,
      treeClientWidth: tree.clientWidth,
      asideScrollWidth: asideEl.scrollWidth,
      asideClientWidth: asideEl.clientWidth,
      rootRowWidth: rootRow.getBoundingClientRect().width,
      rootRowHeight: rootRow.getBoundingClientRect().height,
    };
  });
  expect(overflow.treeScrollWidth).toBeLessThanOrEqual(overflow.treeClientWidth);
  expect(overflow.asideScrollWidth).toBeLessThanOrEqual(overflow.asideClientWidth);
  expect(overflow.rootRowWidth).toBeGreaterThan(80);
  expect(overflow.rootRowHeight).toBeCloseTo(32, 0);

  // ＋ 视觉仍在根行右端，并随根行一起滚动（不是固定在视口顶部）。
  const plusOffsets = await page.evaluate(() => {
    const scroll = document.querySelector<HTMLElement>("[data-file-tree-root]")!;
    const plus = document.querySelector<HTMLElement>('[data-testid="file-tree-new-file"]')!;
    const rootRow = document.querySelector<HTMLElement>("[data-file-tree-node]")!;
    const measure = () => {
      const plusRect = plus.getBoundingClientRect();
      const rowRect = rootRow.getBoundingClientRect();
      return { plusTop: plusRect.top, rowTop: rowRect.top };
    };
    const before = measure();
    scroll.scrollTop = 160;
    const after = measure();
    scroll.scrollTop = 0;
    return { before, after };
  });
  expect(plusOffsets.after.rowTop).toBeLessThan(plusOffsets.before.rowTop - 40);
  expect(plusOffsets.after.plusTop).toBeLessThan(plusOffsets.before.plusTop - 40);
  expect(plusOffsets.before.plusTop - plusOffsets.before.rowTop).toBeCloseTo(2, 0);
  expect(plusOffsets.after.plusTop - plusOffsets.after.rowTop).toBeCloseTo(2, 0);

  // 焦点到深层末行，再 Shift+Tab 到＋，Tab 回末行（不打开）。
  await resizeSidebarTo(page, 220);
  await newFileButton(page).focus();
  await page.keyboard.press(tab);
  await expect(treeItem(page, ACTIVE)).toBeFocused();
  await page.keyboard.press("End");
  await expect(treeItem(page, LAST)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, LAST);

  await page.keyboard.press(backTab);
  await expect(newFileButton(page)).toBeFocused();
  await page.keyboard.press(tab);
  await expect(treeItem(page, LAST)).toBeFocused();
  const docBefore = await activeDocumentPath(page);
  expect(docBefore).toBe(ACTIVE);
  await page.keyboard.press(backTab);
  await expect(newFileButton(page)).toBeFocused();
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.mouse.move(640, 400);
  await page.screenshot({
    path: resolve(SCREENSHOT_DIR, "tree-plus-focus-220px.png"),
  });

  // 记录 plus 的 click 次数：Enter / 空格各只触发一次。
  await page.evaluate(() => {
    const button = document.querySelector<HTMLElement>('[data-testid="file-tree-new-file"]')!;
    (window as unknown as { __plusClicks?: number }).__plusClicks = 0;
    button.addEventListener("click", () => {
      (window as unknown as { __plusClicks: number }).__plusClicks += 1;
    });
  });
  const plusClicks = () =>
    page.evaluate(() => (window as unknown as { __plusClicks?: number }).__plusClicks ?? 0);

  await page.keyboard.press("Enter");
  expect(await plusClicks()).toBe(1);
  await expect(inlineInput(page)).toBeFocused();
  await expect(inlineInput(page)).toHaveValue("untitled.md");
  await page.screenshot({
    path: resolve(SCREENSHOT_DIR, "tree-create-input-end-220px.png"),
  });
  // 焦点到末尾命名框且完整可见；文档未变、尚未创建文件。
  await expectRowFullyVisibleAboveFade(page, LAST);
  const inputMetrics = await page.evaluate(() => {
    const scroll = document.querySelector<HTMLElement>("[data-file-tree-root]")!;
    const input = document.querySelector<HTMLElement>("[data-file-tree-inline-input]")!;
    const scrollRect = scroll.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    const tree = document.querySelector<HTMLElement>('[role="tree"]')!;
    const allRows = [...tree.querySelectorAll<HTMLElement>("[data-file-tree-node]")];
    return {
      inputTop: inputRect.top,
      inputBottom: inputRect.bottom,
      scrollTop: scrollRect.top,
      scrollBottom: scrollRect.bottom,
      lastRowBottom: allRows.at(-1)?.getBoundingClientRect().bottom ?? 0,
    };
  });
  expect(inputMetrics.inputTop).toBeGreaterThanOrEqual(inputMetrics.scrollTop - 0.5);
  expect(inputMetrics.inputBottom).toBeLessThanOrEqual(inputMetrics.scrollBottom - 52 + 1);
  expect(inputMetrics.inputTop).toBeGreaterThanOrEqual(inputMetrics.lastRowBottom - 1);

  // 模拟 IME 组字确认候选：Enter(isComposing) 不创建、不离开输入框。
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("[data-file-tree-inline-input]")!;
    input.value = "新文件-ime";
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 229,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(inlineInput(page)).toBeFocused();
  await expect(treeItem(page, `${ROOT}/新文件-ime.md`)).toHaveCount(0);
  await expect.poll(() => activeDocumentPath(page)).toBe(docBefore);
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("[data-file-tree-inline-input]")!;
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });

  // Esc 只取消：不触发失焦创建、不关闭任何层，焦点回＋；再 Tab 回原末行。
  await page.keyboard.press("Escape");
  await expect(inlineInput(page)).toHaveCount(0);
  await expect(newFileButton(page)).toBeFocused();
  expect(await plusClicks()).toBe(1);
  await expect(treeItem(page, `${ROOT}/新文件-ime.md`)).toHaveCount(0);
  await expect(treeItem(page, `${ROOT}/untitled.md`)).toHaveCount(0);
  expect(await activeDocumentPath(page)).toBe(docBefore);
  await page.keyboard.press(tab);
  await expect(treeItem(page, LAST)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, LAST);

  // 空格同样只触发一次进入命名框。
  await page.keyboard.press(backTab);
  await expect(newFileButton(page)).toBeFocused();
  await page.keyboard.press(" ");
  expect(await plusClicks()).toBe(2);
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(newFileButton(page)).toBeFocused();
  expect(await plusClicks()).toBe(2);

  // 根已折叠时＋自动展开并聚焦命名框。
  await page.keyboard.press(tab);
  await expect(treeItem(page, LAST)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(treeItem(page, ROOT)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(treeItem(page, ROOT)).toHaveAttribute("aria-expanded", "false");
  await expect(treeItem(page, LAST)).toHaveCount(0);
  await page.keyboard.press(backTab);
  await expect(newFileButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(treeItem(page, ROOT)).toHaveAttribute("aria-expanded", "true");
  await expect(inlineInput(page)).toBeFocused();
  await expect(page.locator('[role="tree"] [data-file-tree-inline-input]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(newFileButton(page)).toBeFocused();

  // 新建确认只提交一次：新文件行出现且焦点落到新行。
  await page.keyboard.press("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.type("new-note");
  await page.keyboard.press("Enter");
  const createdPath = `${ROOT}/new-note.md`;
  await expect(treeItem(page, createdPath)).toHaveCount(1);
  await expect(treeItem(page, `${ROOT}/untitled.md`)).toHaveCount(0);
  await expect(inlineInput(page)).toHaveCount(0);
  await expect(treeItem(page, createdPath)).toBeFocused();
  expect(await activeDocumentPath(page)).toBe(docBefore);
});

async function readTreeMutationCounts(page: Page) {
  return page.evaluate(
    () => window.__MD_EDITOR_E2E__!.getDiagnostics().platform.treeMutationCounts,
  );
}

async function readFileSideEffects(page: Page) {
  return page.evaluate(() => {
    const { nativeSaveCount, openedMarkdownPaths, treeMutationCounts } =
      window.__MD_EDITOR_E2E__!.getDiagnostics().platform;
    return { nativeSaveCount, openedMarkdownPaths, treeMutationCounts };
  });
}

test("行内输入的组字与按住确认键不会穿过抽屉层级", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 880, height: 700 });
  await openTreeWorkspace(page);
  const aside = page.locator("aside");
  const zero = { create: 0, rename: 0, delete: 0 };

  await newFileButton(page).focus();
  await page.keyboard.down("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(inlineInput(page)).toBeFocused();
  expect(await readTreeMutationCounts(page)).toEqual(zero);

  // Neither the trusted Chromium composition flag nor WebKit's app-managed composition
  // state is permission for the containing drawer to act on the candidate Escape.
  if (browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "中文", selectionStart: 0, selectionEnd: 2 });
    await page.keyboard.press("Escape");
    await expect(inlineInput(page)).toBeFocused();
    await expect(aside).toHaveAttribute("aria-hidden", "false");
    await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    await cdp.detach();
  }
  await inlineInput(page).dispatchEvent("compositionstart");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(inlineInput(page)).toBeFocused();
  await expect(aside).toHaveAttribute("aria-hidden", "false");
  expect(await readTreeMutationCounts(page)).toEqual(zero);
  await inlineInput(page).dispatchEvent("compositionend");

  await page.keyboard.down("Escape");
  await expect(newFileButton(page)).toBeFocused();
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await expect(aside).toHaveAttribute("aria-hidden", "false");
  expect(await readTreeMutationCounts(page)).toEqual(zero);

  await page.keyboard.down(" ");
  await page.keyboard.down(" ");
  await page.keyboard.up(" ");
  await expect(inlineInput(page)).toBeFocused();
  await inlineInput(page).fill("once.md");
  await page.keyboard.down("Enter");
  await expect(treeItem(page, `${ROOT}/once.md`)).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(inlineInput(page)).toHaveCount(0);
  expect(await readTreeMutationCounts(page)).toEqual({ ...zero, create: 1 });

  await treeItem(page, LONG_FILE).focus();
  await page.keyboard.down("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await inlineInput(page).fill("never-renamed.md");
  await page.keyboard.press("Escape");
  await expect(treeItem(page, LONG_FILE)).toBeFocused();
  expect(await readTreeMutationCounts(page)).toEqual({ ...zero, create: 1 });
  await page.keyboard.press("Escape");
  await expect(aside).toHaveAttribute("aria-hidden", "true");
});

test("窄抽屉分层 Esc：输入框与菜单先退出且不误关抽屉，再 Esc 由行关抽屉并把焦点交还编辑器", async ({
  page,
  browserName,
}) => {
  const { tab } = tabKeys(browserName);
  await page.setViewportSize({ width: 880, height: 700 });
  await openTreeWorkspace(page);
  const aside = page.locator("aside");
  const editorSection = page.locator('section[aria-label="Markdown 编辑器"]');
  await expect(aside).toHaveAttribute("aria-hidden", "false");
  await expect(editorSection).toHaveAttribute("inert");

  // ＋ → 命名框 → Esc：只取消并回＋，抽屉保持打开。
  await newFileButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(inlineInput(page)).toHaveCount(0);
  await expect(newFileButton(page)).toBeFocused();
  await expect(aside).toHaveAttribute("aria-hidden", "false");
  await expect(editorSection).toHaveAttribute("inert");
  // 抽屉保持打开时，Tab 回到当前可见文件行，不打开文档也不丢树记忆。
  await page.keyboard.press(tab);
  await expect(treeItem(page, ACTIVE)).toBeFocused();
  expect(await activeDocumentPath(page)).toBe(ACTIVE);
  await expect(aside).toHaveAttribute("aria-hidden", "false");

  // 行内改名 Esc：不触发失焦保存、不改名、焦点回行，抽屉不关闭。
  await treeItem(page, LONG_FILE).focus();
  await page.keyboard.press("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(inlineInput(page)).toHaveCount(0);
  await expect(treeItem(page, LONG_FILE)).toBeFocused();
  await expect(aside).toHaveAttribute("aria-hidden", "false");

  // 右键菜单 Esc：只关菜单并回原行，抽屉不关闭。
  await treeRow(page, ALPHA).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "重命名" })).toBeVisible();
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: resolve(SCREENSHOT_DIR, "tree-narrow-drawer-menu.png"),
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "重命名" })).toHaveCount(0);
  await expect(aside).toHaveAttribute("aria-hidden", "false");
  await expect(treeItem(page, ALPHA)).toBeFocused();

  // 再 Esc：树行让抽屉按既有契约关闭，焦点交还编辑器（不是 body）。
  await expect(treeItem(page, ALPHA)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(aside).toHaveAttribute("aria-hidden", "true");
  await expect(editorSection).not.toHaveAttribute("inert");
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.className ?? ""))
    .toContain("cm-content");
});

test("刷新 / 删除 / 重命名后焦点可恢复并滚入视口", async ({ page, browserName }) => {
  const { tab } = tabKeys(browserName);
  await openTreeWorkspace(page);
  await newFileButton(page).focus();
  await page.keyboard.press(tab);
  await page.keyboard.press("End");
  await expect(treeItem(page, LAST)).toBeFocused();

  // 刷新保留节点：焦点仍在该行并保持可滚动可见（即使先人为滚到顶部）。
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("[data-file-tree-root]")!.scrollTop = 0;
  });
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.refreshFolder());
  await expect(treeItem(page, LAST)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, LAST);

  // 刷新移除聚焦节点：回退最近可见父行并聚焦可见。
  await treeItem(page, ALPHA).focus();
  await treeRow(page, ALPHA).scrollIntoViewIfNeeded();
  const filesWithoutAlpha = workspaceFiles();
  delete filesWithoutAlpha[ALPHA];
  await page.evaluate((documents) => {
    window.__MD_EDITOR_E2E__!.setWorkspaceFiles(documents);
  }, filesWithoutAlpha);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.refreshFolder());
  await expect(treeItem(page, ALPHA)).toHaveCount(0);
  await expect(treeItem(page, ROOT)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, ROOT);

  // 重新加回文件以验证删除焦点回退：聚焦 00-alpha，右键确认删除 → 焦点到父/相邻行。
  await page.evaluate((documents) => {
    window.__MD_EDITOR_E2E__!.setWorkspaceFiles(documents);
  }, workspaceFiles());
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.refreshFolder());
  await expect(treeItem(page, ALPHA)).toBeVisible();
  await treeItem(page, ALPHA).focus();
  await treeRow(page, ALPHA).click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toBeVisible();
  await dialog.getByRole("button", { name: "删除" }).click();
  await expect(treeItem(page, ALPHA)).toHaveCount(0);
  await expect(treeItem(page, LONG_FILE)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, LONG_FILE);

  // 重命名后焦点到新行（Enter 确认），新行完整可见。
  await treeItem(page, NOTES).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("End");
  await expect(treeItem(page, LAST)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.type("renamed-deep-last-file-with-a-very-long-name");
  await page.keyboard.press("Enter");
  const renamedLast = `${NESTED}/renamed-deep-last-file-with-a-very-long-name.md`;
  await expect(treeItem(page, renamedLast)).toHaveCount(1);
  await expect(treeItem(page, LAST)).toHaveCount(0);
  await expect(inlineInput(page)).toHaveCount(0);
  await expect(treeItem(page, renamedLast)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, renamedLast);
});

test("展开长目录时只按直属行计算焦点和可见区", async ({ page, browserName }) => {
  const files = workspaceFiles();
  const directory = `${ROOT}/large-directory`;
  const children = Array.from(
    { length: 67 },
    (_, index) => `${directory}/${String(index).padStart(2, "0")}.md`,
  );
  for (const path of children) files[path] = "# Fixture\n";
  const last = children.at(-1)!;
  await openTreeWorkspace(page, { files, active: last });
  const { tab, backTab } = tabKeys(browserName);
  await newFileButton(page).focus();
  await page.keyboard.press(tab);
  await expect(treeItem(page, last)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, last);

  await page.keyboard.press("Home");
  await page.keyboard.press("Home");
  await expect(treeItem(page, ROOT)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, ROOT);

  await treeItem(page, last).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(treeItem(page, directory)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, directory);
  await page.keyboard.press(backTab);
  await expect(newFileButton(page)).toBeFocused();
  await page.keyboard.press(tab);
  await expect(treeItem(page, directory)).toBeFocused();
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.refreshFolder());
  await expect(treeItem(page, directory)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, directory);

  const tools = page.getByTestId("sidebar-top-tools");
  await tools.getByRole("button", { name: "大纲", exact: true }).click();
  await tools.getByRole("button", { name: "文件", exact: true }).click();
  await newFileButton(page).focus();
  await page.keyboard.press(tab);
  // The focus hook reveals the direct row on the frame after native Tab scrolls the treeitem.
  await page.evaluate(
    () =>
      new Promise<number>((frameReady) => {
        window.requestAnimationFrame(frameReady);
      }),
  );
  await expect(treeItem(page, directory)).toBeFocused();
  await expectRowFullyVisibleAboveFade(page, directory);
});

test("改名补回相同扩展名不写入，大小写改名仍真正执行", async ({ page }) => {
  const lower = `${ROOT}/foo.md`;
  await openTreeWorkspace(page, {
    active: ALPHA,
    files: { ...workspaceFiles(), [lower]: "# Foo" },
  });
  await treeItem(page, lower).focus();
  await page.keyboard.press("Enter");
  await inlineInput(page).fill("foo");
  await page.keyboard.press("Enter");
  await expect(treeItem(page, lower)).toBeFocused();
  await expect(inlineInput(page)).toHaveCount(0);
  expect(await readTreeMutationCounts(page)).toEqual({ create: 0, rename: 0, delete: 0 });

  await page.keyboard.press("Enter");
  await inlineInput(page).fill("Foo");
  await page.keyboard.press("Enter");
  await expect(treeItem(page, `${ROOT}/Foo.md`)).toBeFocused();
  await expect(treeItem(page, lower)).toHaveCount(0);
  expect(await readTreeMutationCounts(page)).toEqual({ create: 0, rename: 1, delete: 0 });
});

test("新建和改名按实际路径交接，冲突可在同一输入框纠正", async ({ page }) => {
  await openTreeWorkspace(page);
  await newFileButton(page).focus();
  await page.keyboard.press("Enter");
  await inlineInput(page).fill("extensionless");
  await page.keyboard.press("Enter");
  const actual = `${ROOT}/extensionless.md`;
  await expect(treeItem(page, actual)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(inlineInput(page)).toHaveAccessibleName("重命名");
  await inlineInput(page).fill("00-alpha.md");
  await page.keyboard.press("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await expect(inlineInput(page)).toHaveValue("00-alpha.md");
  await expect(inlineInput(page)).not.toHaveAttribute("readonly");
  await expect(treeItem(page, ALPHA)).not.toBeFocused();
  await expect(
    page
      .locator('[data-toast-tone="error"]')
      .getByText("同一文件夹已有 00-alpha.md，请换个名称", { exact: true }),
  ).toHaveCount(1);

  await inlineInput(page).fill("wrong-extension.txt");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/重命名失败.*Markdown files must use/u)).toHaveCount(1);
  await expect(inlineInput(page)).toHaveValue("wrong-extension.txt");
  await expect(inlineInput(page)).not.toHaveAttribute("readonly");

  await inlineInput(page).fill("corrected");
  await page.keyboard.press("Enter");
  await expect(treeItem(page, `${ROOT}/corrected.md`)).toBeFocused();
  await expect(treeItem(page, ALPHA)).toBeVisible();
  await expect(treeItem(page, actual)).toHaveCount(0);
  expect(await readTreeMutationCounts(page)).toEqual({ create: 1, rename: 3, delete: 0 });
});

test("晚到的改名回执不抢正文、其他行或离开后重回的输入框", async ({ page }) => {
  await openTreeWorkspace(page, { active: ALPHA });
  let path = LONG_FILE;
  const editor = page.locator(".cm-content");
  for (const [index, target] of ["editor", "row", "return-to-input"].entries()) {
    await treeItem(page, path).focus();
    await page.keyboard.press("Enter");
    const name = `late-${index}.md`;
    await inlineInput(page).fill(name);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.holdTreeRenameReceipt());
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await readTreeMutationCounts(page)).rename).toBe(index + 1);
    if (target === "editor") {
      await editor.click();
      await expect(editor).toBeFocused();
    } else {
      await treeItem(page, ALPHA).focus();
      if (target === "return-to-input") {
        await expect(inlineInput(page)).toHaveAttribute("readonly", "");
        await inlineInput(page).click();
        await expect(inlineInput(page)).toBeFocused();
      }
    }
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.releaseTreeRenameReceipt());
    path = `${ROOT}/${name}`;
    await expect(treeItem(page, path)).toBeVisible();
    await expect(inlineInput(page)).toHaveCount(0);
    await expect(treeItem(page, path)).not.toBeFocused();
    if (target === "editor") await expect(editor).toBeFocused();
    if (target === "row") await expect(treeItem(page, ALPHA)).toBeFocused();
    if (target === "return-to-input") {
      await expect(treeItem(page, ALPHA)).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(treeItem(page, EMPTY_DIR)).toBeFocused();
    }
  }
});

test("文件名结果原位改名，取消后回到结果且不会打开文档", async ({ page }) => {
  await openTreeWorkspace(page, { active: ALPHA });
  const before = await readFileSideEffects(page);
  await page.getByTestId("sidebar-top-tools").getByRole("button", { name: "搜索文件" }).click();
  const query = page.getByRole("searchbox");
  await query.fill("00-deep");
  const result = page.locator(`button[data-search-path="${ACTIVE}"]`);
  await result.click({ button: "right" });
  const rename = page.getByRole("menuitem", { name: "重命名", exact: true });
  await expect(rename).toBeEnabled();
  await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(result).toBeFocused();
  await expect(query).toHaveValue("00-deep");

  await result.click({ button: "right" });
  await rename.click();
  const renameInput = page.getByRole("textbox", { name: "重命名 00-deep.md", exact: true });
  await expect(renameInput).toBeFocused();
  await expect(renameInput).toHaveValue("00-deep.md");
  await expect(query).toBeVisible();
  await expect(query).toHaveValue("00-deep");
  await expect(page.getByRole("tree")).toHaveCount(0);
  await renameInput.fill("discarded-search-name.md");
  await page.keyboard.press("Escape");
  await expect(renameInput).toHaveCount(0);
  await expect(result).toBeFocused();
  await expect(query).toHaveValue("00-deep");
  expect(await activeDocumentPath(page)).toBe(ALPHA);
  expect(await readFileSideEffects(page)).toEqual(before);
});

for (const operation of ["create", "rename"] as const) {
  test(`打开空白搜索即退出树内编辑（${operation}）`, async ({ page }) => {
    await openTreeWorkspace(page, { active: ALPHA });
    const tools = page.getByTestId("sidebar-top-tools");
    const search = tools.getByRole("button", { name: "搜索文件" });
    const query = page.getByRole("searchbox");
    const input = inlineInput(page);
    const start = async () => {
      await (operation === "create" ? newFileButton(page) : treeItem(page, ACTIVE)).focus();
      await page.keyboard.press("Enter");
      await expect(input).toBeFocused();
    };

    await start();
    await input.fill("unsaved.md");
    const didCancelDefault = await input.evaluate(
      (element) =>
        !element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    expect(didCancelDefault).toBe(true);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(input).toBeFocused();
    await search.click();
    await expect(query).toBeFocused();
    await query.fill(" ");
    await expect(input).toHaveCount(0);
    expect(await readTreeMutationCounts(page)).toEqual({ create: 0, rename: 0, delete: 0 });

    const emptyResults = page.locator("[data-sidebar-panel-content] .file-tree-scrollbar");
    expect(
      await emptyResults.evaluate(
        (element) =>
          !element.dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
          ),
      ),
    ).toBe(true);
    await expect(page.getByRole("menu")).toHaveCount(0);

    await query.press("Escape");
    await expect(search).toBeFocused();
    await start();
    await input.fill("submitted.md");
    await page.evaluate((action) => {
      if (action === "create") window.__MD_EDITOR_E2E__!.holdTreeCreateReceipt();
      else window.__MD_EDITOR_E2E__!.holdTreeRenameReceipt();
    }, operation);
    await input.press("Enter");
    await expect(input).toHaveAttribute("readonly", "");
    await search.click();
    await expect(query).toBeFocused();
    await query.fill(" ");
    await page.evaluate((action) => {
      if (action === "create") window.__MD_EDITOR_E2E__!.releaseTreeCreateReceipt();
      else window.__MD_EDITOR_E2E__!.releaseTreeRenameReceipt();
    }, operation);
    await expect(query).toBeFocused();
    await query.press("Escape");
    await expect(search).toBeFocused();
    const submitted = `${operation === "create" ? ROOT : NESTED}/submitted.md`;
    await expect(treeItem(page, submitted)).toBeVisible();
    await expect(input).toHaveCount(0);
    await treeItem(page, submitted).focus();
    await page.keyboard.press("Home");
    await expect(treeItem(page, ROOT)).toBeFocused();
    expect(await readTreeMutationCounts(page)).toEqual({
      create: Number(operation === "create"),
      rename: Number(operation === "rename"),
      delete: 0,
    });
  });

  test(`点击大纲取消树内草稿并保留已提交操作（${operation}）`, async ({ page }) => {
    await openTreeWorkspace(page, { active: ALPHA });
    const tools = page.getByTestId("sidebar-top-tools");
    const outline = tools.getByRole("button", { name: "大纲", exact: true });
    const files = tools.getByRole("button", { name: "文件", exact: true });
    const input = inlineInput(page);
    const start = async (name: string) => {
      await (operation === "create" ? newFileButton(page) : treeItem(page, ACTIVE)).focus();
      await page.keyboard.press("Enter");
      await expect(input).toBeFocused();
      await input.fill(name);
    };
    const parent = operation === "create" ? ROOT : NESTED;

    await start("discarded.md");
    await outline.click();
    await expect(outline).toBeFocused();
    await expect(input).toHaveCount(0);
    // A focused sidebar button must consume editing keys before WebKit can edit the old selection.
    const prevented = await outline.evaluate((button) =>
      ["Backspace", "Delete", "x"].every(
        (key) =>
          !button.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
          ),
      ),
    );
    expect(prevented).toBe(true);
    await files.click();
    await expect(treeItem(page, ACTIVE)).toBeVisible();
    await expect(treeItem(page, `${parent}/discarded.md`)).toHaveCount(0);
    expect(await readTreeMutationCounts(page)).toEqual({ create: 0, rename: 0, delete: 0 });

    await start("kept.md");
    await page.evaluate((action) => {
      if (action === "create") window.__MD_EDITOR_E2E__!.holdTreeCreateReceipt();
      else window.__MD_EDITOR_E2E__!.holdTreeRenameReceipt();
    }, operation);
    await input.press("Enter");
    await expect(input).toHaveAttribute("readonly", "");
    await outline.click();
    await expect(outline).toBeFocused();
    await expect(input).toHaveCount(0);
    await page.evaluate((action) => {
      if (action === "create") window.__MD_EDITOR_E2E__!.releaseTreeCreateReceipt();
      else window.__MD_EDITOR_E2E__!.releaseTreeRenameReceipt();
    }, operation);
    await expect(outline).toBeFocused();
    await files.click();
    await expect(treeItem(page, `${parent}/kept.md`)).toBeVisible();
    await expect(input).toHaveCount(0);
    expect(await readTreeMutationCounts(page)).toEqual({
      create: Number(operation === "create"),
      rename: Number(operation === "rename"),
      delete: 0,
    });
  });
}

test("空白查询结束文件名原位改名，晚回执不接管搜索焦点", async ({ page }) => {
  await openTreeWorkspace(page, { active: ALPHA });
  await page.getByTestId("sidebar-top-tools").getByRole("button", { name: "搜索文件" }).click();
  const query = page.getByRole("searchbox");
  await query.fill("00-deep");
  const result = page.locator(`button[data-search-path="${ACTIVE}"]`);
  const searchRename = page.getByRole("textbox", { name: "重命名 00-deep.md" });
  await result.click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
  await expect(searchRename).toBeFocused();
  await searchRename.fill("00-deep-renamed.md");
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.holdTreeRenameReceipt());
  await searchRename.press("Enter");
  await expect(searchRename).toHaveAttribute("aria-busy", "true");
  await query.fill(" ");
  await expect(searchRename).toHaveCount(0);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.releaseTreeRenameReceipt());
  await expect(query).toBeFocused();
  await query.fill("00-deep");
  await expect(
    page.locator(`button[data-search-path="${NESTED}/00-deep-renamed.md"]`),
  ).toBeVisible();
  await expect(result).toHaveCount(0);
  await expect(searchRename).toHaveCount(0);
  expect(await activeDocumentPath(page)).toBe(ALPHA);
  expect(await readTreeMutationCounts(page)).toEqual({ create: 0, rename: 1, delete: 0 });
});

test("菜单按触发顺序双向 Tab，普通字符不误写，点击正文保留新焦点", async ({
  page,
  browserName,
}) => {
  await openTreeWorkspace(page, { active: ALPHA });
  const editor = page.locator(".cm-content");
  const menu = page.getByRole("menu");
  const first = menu.getByRole("menuitem", { name: "新建文件", exact: true });
  const last = menu.getByRole("menuitem", { name: "删除", exact: true });
  const before = await editorMarkdown(page);
  const { tab, backTab } = tabKeys(browserName);

  await editor.click();
  await treeRow(page, ALPHA).click({ button: "right" });
  await expect(first).toBeFocused();
  await page.keyboard.press("x");
  await expect(first).toBeFocused();
  expect(await editorMarkdown(page)).toBe(before);
  await page.keyboard.press("End");
  await expect(last).toBeFocused();
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();
  await page.keyboard.press(backTab);
  await expect(menu).toHaveCount(0);
  await expect(newFileButton(page)).toBeFocused();

  await treeItem(page, ALPHA).focus();
  await page.keyboard.press(tab);
  const next = page.locator(":focus");
  const nextLabel = await next.getAttribute("aria-label");
  expect(nextLabel).toBeTruthy();
  await treeRow(page, ALPHA).click({ button: "right" });
  await page.keyboard.press(tab);
  await expect(menu).toHaveCount(0);
  await expect(next).toHaveAttribute("aria-label", nextLabel!);

  await treeRow(page, ALPHA).click({ button: "right" });
  await editor.click();
  await expect(menu).toHaveCount(0);
  await expect(editor).toBeFocused();
});

test("拖放子行不误触祖先行、不打开文件或折叠根", async ({ page }) => {
  await openTreeWorkspace(page);
  await expect(treeItem(page, ROOT)).toHaveAttribute("aria-expanded", "true");
  // 先展开 03-assets 便于看到拖入后的子项。
  await treeItem(page, ASSETS_DIR).focus();
  await page.keyboard.press("ArrowRight");
  await expect(treeItem(page, COVER)).toBeVisible();

  const source = await treeRow(page, ALPHA).boundingBox();
  const target = await treeRow(page, ASSETS_DIR).boundingBox();
  if (!source || !target) throw new Error("drag source or target is not visible");
  const startX = source.x + source.width / 2;
  const startY = source.y + source.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY + 12, { steps: 3 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await page.mouse.up();

  const movedPath = `${ASSETS_DIR}/00-alpha.md`;
  await expect(treeItem(page, movedPath)).toHaveCount(1);
  await expect(treeItem(page, ALPHA)).toHaveCount(0);
  await expect(treeRow(page, movedPath)).toBeVisible();
  // 拖放落在子行上，不得误触父级（根折叠/打开文件）。
  await expect(treeItem(page, ROOT)).toHaveAttribute("aria-expanded", "true");
  await expect(treeItem(page, ASSETS_DIR)).toHaveAttribute("aria-expanded", "true");
  expect(await activeDocumentPath(page)).toBe(ACTIVE);
});

test("右键新建取消只取消并回到父行；取消删除回原行", async ({ page }) => {
  await openTreeWorkspace(page);
  await treeRow(page, NOTES).click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "新建文件", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "新建 MDX 文件" })).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.down("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(inlineInput(page)).toBeFocused();
  await expect(inlineInput(page)).toHaveValue("untitled.md");
  await page.keyboard.press("Escape");
  await expect(inlineInput(page)).toHaveCount(0);
  await expect(treeItem(page, NOTES)).toBeFocused();
  await expect(treeItem(page, `${NOTES}/untitled.md`)).toHaveCount(0);
  await expect(treeItem(page, `${ROOT}/untitled.md`)).toHaveCount(0);

  await treeRow(page, ALPHA).click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(treeRow(page, ALPHA)).toBeVisible();
  await expect(treeItem(page, ALPHA)).toBeFocused();
});

async function verifyDefaultPlatformConvention(
  page: Page,
  navigatorPlatform: "Win32" | "Linux x86_64",
): Promise<void> {
  await page.addInitScript((platform) => {
    Object.defineProperty(navigator, "platform", { get: () => platform, configurable: true });
  }, navigatorPlatform);
  await openTreeWorkspace(page);
  const hint = page.locator("[data-file-tree-keyboard-hint]");
  await expect(hint).toContainText("Enter");
  await expect(hint).toContainText("F2");

  const docBefore = await activeDocumentPath(page);

  // Enter 默认激活（打开文件），且不创建原生 click 重复激活。
  await page.evaluate((path) => {
    const target = document.querySelector(`[data-file-tree-item="${path}"]`)!;
    (window as unknown as { __treeClicks?: number }).__treeClicks = 0;
    target.addEventListener("click", () => {
      (window as unknown as { __treeClicks: number }).__treeClicks += 1;
    });
  }, LONG_FILE);
  await treeItem(page, LONG_FILE).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => activeDocumentPath(page)).toBe(LONG_FILE);
  expect(
    await page.evaluate(() => (window as unknown as { __treeClicks?: number }).__treeClicks ?? 0),
  ).toBe(0);

  // F2 改名；Shift+F2 不改名；Esc 取消不改名并回行。
  await treeItem(page, ALPHA).focus();
  await page.keyboard.press("Shift+F2");
  await expect(inlineInput(page)).toHaveCount(0);
  await page.keyboard.press("F2");
  await expect(inlineInput(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(inlineInput(page)).toHaveCount(0);
  await expect(treeItem(page, ALPHA)).toBeFocused();
  await expect(treeItem(page, RENAMED_LONG)).toHaveCount(0);

  // 不可改名行 Enter 默认激活（切换目录）；Space 也打开/切换一次。
  await treeItem(page, ROOT).focus();
  await page.keyboard.press("Enter");
  await expect(treeItem(page, ROOT)).toHaveAttribute("aria-expanded", "false");
  await expect(treeItem(page, ALPHA)).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(treeItem(page, ROOT)).toHaveAttribute("aria-expanded", "true");
  await treeItem(page, ALPHA).focus();
  await page.keyboard.press(" ");
  await expect.poll(() => activeDocumentPath(page)).toBe(ALPHA);

  // 目录的 Space / 点击 / 辅助技术 click 都只切换一次展开态。
  await treeItem(page, ASSETS_DIR).focus();
  await page.keyboard.press(" ");
  await expect(treeItem(page, ASSETS_DIR)).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press(" ");
  await expect(treeItem(page, ASSETS_DIR)).toHaveAttribute("aria-expanded", "false");
  await treeRow(page, ASSETS_DIR).click();
  await expect(treeItem(page, ASSETS_DIR)).toHaveAttribute("aria-expanded", "true");
  await page.evaluate((path) => {
    document.querySelector<HTMLElement>(`[data-file-tree-item="${path}"]`)!.click();
  }, ASSETS_DIR);
  await expect(treeItem(page, ASSETS_DIR)).toHaveAttribute("aria-expanded", "false");

  // 带 Cmd/Meta 的方向键不打开（Windows/Linux 打开仅 Enter）。
  await treeItem(page, README).focus();
  await page.keyboard.press("Meta+ArrowDown");
  await expect.poll(() => activeDocumentPath(page)).toBe(ALPHA);
  await expect(treeItem(page, README)).toBeFocused();

  // 带修饰 Enter 不激活。
  await page.keyboard.press("Shift+Enter");
  await expect.poll(() => activeDocumentPath(page)).toBe(ALPHA);

  // 非树行字符键入不会进入正文。
  const markdownBefore = await editorMarkdown(page);
  await treeItem(page, ALPHA).focus();
  await page.keyboard.press("x");
  expect(await editorMarkdown(page)).toBe(markdownBefore);
  expect(docBefore).toBe(ACTIVE);
}

test.describe("模拟 Windows 键位", () => {
  test.use({ userAgent: WINDOWS_UA });
  test("Enter 打开 / F2 改名 / 修饰键精确匹配", async ({ page }) => {
    await verifyDefaultPlatformConvention(page, "Win32");
  });

  test("搜索命中的大文件可以定位到树中用 F2 改名，取消后回到原行", async ({ page }) => {
    await openTreeWorkspace(page, {
      active: ALPHA,
      files: { ...workspaceFiles(), [ACTIVE]: "x".repeat(WORKSPACE_SEARCH_MAX_BYTES + 1) },
    });
    const before = await readFileSideEffects(page);
    await treeItem(page, NESTED).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(treeItem(page, NESTED)).toHaveAttribute("aria-expanded", "false");
    await treeItem(page, NOTES).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(treeItem(page, NOTES)).toHaveAttribute("aria-expanded", "false");

    const searchButton = page.getByTestId("sidebar-top-tools").getByRole("button", {
      name: "搜索文件",
    });
    await searchButton.click();
    const query = page.getByRole("searchbox");
    await query.fill("00-deep");
    const result = page.locator(`button[data-search-path="${ACTIVE}"]`);
    await result.click();
    const notice = page.getByRole("alert");
    await expect(notice).toContainText("文件超过搜索读取上限，请在文件树中打开");
    await notice.getByRole("button", { name: "在文件树中定位", exact: true }).click();

    const target = treeItem(page, ACTIVE);
    await expect(query).toHaveCount(0);
    await expect(treeItem(page, NOTES)).toHaveAttribute("aria-expanded", "true");
    await expect(treeItem(page, NESTED)).toHaveAttribute("aria-expanded", "true");
    await expect(target).toBeFocused();
    await expect(target).toHaveAttribute("tabindex", "0");
    await page.keyboard.press("F2");
    await expect(inlineInput(page)).toBeFocused();
    await expect(inlineInput(page)).toHaveValue("00-deep.md");
    await inlineInput(page).fill("discarded-tree-name.md");
    await page.keyboard.press("Escape");
    await expect(inlineInput(page)).toHaveCount(0);
    await expect(target).toBeFocused();
    await expectRowFullyVisibleAboveFade(page, ACTIVE);
    expect(await activeDocumentPath(page)).toBe(ALPHA);
    expect(await readFileSideEffects(page)).toEqual(before);

    await test.step("从文件树确认删除，返回搜索后已删除文件不再出现", async () => {
      await treeRow(page, ACTIVE).click({ button: "right" });
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: "删除", exact: true }).click();
      await expect(target).toHaveCount(0);
      await searchButton.click();
      await expect(query).toHaveValue("00-deep");
      await expect(page.getByText(/没有结果$/u)).toBeVisible();
      await expect(result).toHaveCount(0);
      expect(await activeDocumentPath(page)).toBe(ALPHA);
      expect(await readFileSideEffects(page)).toEqual({
        ...before,
        treeMutationCounts: { create: 0, rename: 0, delete: 1 },
      });
    });
  });
});

test.describe("模拟 Linux 键位", () => {
  test.use({ userAgent: LINUX_UA });
  test("Enter 打开 / F2 改名 / 修饰键精确匹配", async ({ page }) => {
    await verifyDefaultPlatformConvention(page, "Linux x86_64");
  });
});

for (const control of ["row", "plus", "menu"] as const) {
  test(`Shift 删除键不修改侧栏焦点背后的正文（${control}）`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 700 });
    await openTreeWorkspace(page, {
      active: ALPHA,
      files: { ...workspaceFiles(), [ALPHA]: "# Active\n\nabcdef ghi.\n" },
    });
    const editor = page.locator(".cm-content");
    const text = editor.getByText("abcdef ghi.", { exact: true });
    const documentState = () =>
      page.evaluate(() => {
        const { snapshot, renderer, platform } = window.__MD_EDITOR_E2E__!.getDiagnostics();
        return {
          markdown: renderer?.markdown,
          revision: snapshot.contentRevision,
          dirty: snapshot.isDirty,
          undo: renderer?.undoDepth,
          counts: platform.treeMutationCounts,
        };
      });
    await page.evaluate(() => {
      const content = document.querySelector(".cm-content")!;
      for (const type of ["beforeinput", "cut", "copy"]) {
        content.addEventListener(type, (event) => {
          content.setAttribute(`data-observed-${type}`, "");
          // The regression must not change the host clipboard even when run on a broken build.
          if (type !== "beforeinput") event.preventDefault();
        });
      }
    });
    const before = await documentState();
    for (const selected of [true, false]) {
      await text.click();
      await page.keyboard.press("ArrowLeft");
      if (selected) await page.keyboard.press("Shift+ArrowLeft");
      let focused: Locator;
      if (control === "menu") {
        await treeRow(page, ALPHA).click({ button: "right" });
        focused = page.getByRole("menuitem", { name: "新建文件", exact: true });
      } else {
        focused = control === "plus" ? newFileButton(page) : treeItem(page, ALPHA);
        await focused.focus();
      }
      await expect(focused).toBeFocused();
      const selection = () =>
        editor.evaluate((element) => {
          const range = element.ownerDocument.getSelection()!;
          return { text: range.toString(), inEditor: element.contains(range.anchorNode) };
        });
      const initialSelection = await selection();
      if (selected) {
        expect(initialSelection).toEqual({ text: "i", inEditor: true });
      } else {
        expect(initialSelection.text).toBe("");
      }
      await page.keyboard.down("Shift");
      try {
        for (const key of ["Backspace", "Delete"]) {
          await page.keyboard.down(key);
          await page.keyboard.down(key);
          await page.keyboard.up(key);
          await expect(focused).toBeFocused();
          expect(await documentState()).toEqual(before);
          expect(await selection()).toEqual(initialSelection);
        }
      } finally {
        await page.keyboard.up("Shift");
      }
      await expect(editor).not.toHaveAttribute("data-observed-beforeinput");
      await expect(editor).not.toHaveAttribute("data-observed-cut");
      if (control === "menu") await page.keyboard.press("Escape");
    }

    await text.click();
    await page.keyboard.press("End");
    await page.keyboard.press("z");
    await expect.poll(async () => (await documentState()).revision).toBe(before.revision + 1);
    expect((await documentState()).markdown).toContain("ghi.z");
  });
}

test("刷新移除菜单来源时只交接给仍有效的树或文件名视图", async ({ page }) => {
  await openTreeWorkspace(page, { active: ALPHA });
  const menu = page.getByRole("menu");
  const treeFiles = {
    ...workspaceFiles(),
    [`${ROOT}/a-find-first.md`]: "# First",
    [`${ROOT}/b-find-next.md`]: "# Next",
    [`${ROOT}/c-find-last.md`]: "# Last",
    [`${ROOT}/late-open-elsewhere.md`]: "# Elsewhere",
  };
  const refreshWithout = async (path: string) => {
    delete treeFiles[path];
    await page.evaluate(async (files) => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.setWorkspaceFiles(files);
      await bridge.refreshFolder();
    }, treeFiles);
  };
  await treeRow(page, ACTIVE).click({ button: "right" });
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "删除" })).toBeFocused();
  const obsoleteAction = (await menu.getByRole("menuitem", { name: "重命名" }).elementHandle())!;
  await refreshWithout(ACTIVE);
  await expect(menu).toHaveCount(0);
  await obsoleteAction.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(treeItem(page, NESTED)).toBeFocused();
  await expect(treeRow(page, NESTED)).toHaveCSS("outline-width", "2px");
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, SECOND)).toBeFocused();

  await page.getByTestId("sidebar-top-tools").getByRole("button", { name: "搜索文件" }).click();
  const input = page.getByRole("searchbox");
  const result = (name: string) => page.locator(`button[data-search-path="${ROOT}/${name}.md"]`);
  await input.fill("find-");
  await result("a-find-first").click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "复制相对路径" })).toBeFocused();
  await refreshWithout(`${ROOT}/a-find-first.md`);
  await expect(result("b-find-next")).toBeFocused();

  await result("b-find-next").click({ button: "right" });
  await input.fill("elsewhere");
  await expect(menu).toHaveCount(0);
  await refreshWithout(`${ROOT}/b-find-next.md`);
  await expect(input).toBeFocused();

  await input.fill("find-");
  await result("c-find-last").click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "复制相对路径" })).toBeFocused();
  await refreshWithout(`${ROOT}/c-find-last.md`);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("find-");

  await input.fill("elsewhere");
  await expect(result("late-open-elsewhere")).toHaveCount(1);
  await result("late-open-elsewhere").click({ button: "right" });
  const editor = page.locator(".cm-content");
  await editor.click();
  await refreshWithout(`${ROOT}/late-open-elsewhere.md`);
  await expect(editor).toBeFocused();
  expect(await readTreeMutationCounts(page)).toEqual({ create: 0, rename: 0, delete: 0 });
});

for (const theme of ["light", "dark"] as const) {
  test(`受限高度的菜单仅在内部滚动，完整显示每次键盘聚焦项（${theme}）`, async ({
    page,
    browserName,
  }) => {
    await page.setViewportSize({ width: 760, height: 520 });
    await openTreeWorkspace(page, { active: ALPHA, theme });
    // Keep the supported window size while testing a menu shorter than its content.
    await page.addStyleTag({
      content:
        'aside { --app-sidebar-width: 220px !important; } [role="menu"] { width: 188px; max-height: 112px !important; animation: none; }',
    });
    const tree = page.locator("[data-file-tree-root]");
    const menu = page.getByRole("menu");
    const backgroundScroll = () => tree.evaluate((el) => el.scrollTop);
    await treeRow(page, ALPHA).click({ button: "right", position: { x: 12, y: 16 } });
    const scrollBefore = await backgroundScroll();
    const expectVisibleFocus = async (name: string) => {
      const item = menu.getByRole("menuitem", { name, exact: true });
      await expect(item).toBeFocused();
      const geometry = await item.evaluate((element) => {
        const scroller = element.closest('[role="menu"]')!;
        const viewport = scroller.getBoundingClientRect();
        const row = element.getBoundingClientRect();
        const top = viewport.top + scroller.clientTop;
        const y = (row.top + row.bottom) / 2;
        return {
          clippedTop: top - row.top,
          clippedBottom: row.bottom - (top + scroller.clientHeight),
          // Probe inside each edge and clear of WebKit's transient overlay scrollbar.
          hits: [row.left + 12, row.right - 16].map((x) => {
            const hit = document.elementFromPoint(x, y);
            return { inside: element.contains(hit), x, y, target: hit?.textContent?.slice(0, 50) };
          }),
        };
      });
      expect(geometry.clippedTop, JSON.stringify(geometry)).toBeLessThanOrEqual(0.5);
      expect(geometry.clippedBottom, JSON.stringify(geometry)).toBeLessThanOrEqual(0.5);
      expect(
        geometry.hits.map(({ inside }) => inside),
        JSON.stringify(geometry),
      ).toEqual([true, true]);
      expect(await backgroundScroll()).toBe(scrollBefore);
    };
    await expectVisibleFocus("新建文件");
    for (const [key, label] of [
      ["End", "删除"],
      ["ArrowDown", "新建文件"],
      ["ArrowUp", "删除"],
      ["ArrowUp", "重命名"],
      ["Home", "新建文件"],
      ["ArrowDown", "新建 MDX 文件"],
      ["ArrowDown", "新建文件夹"],
      ["ArrowDown", "复制相对路径"],
    ] as const) {
      await page.keyboard.press(key);
      await expectVisibleFocus(label);
    }
    expect(await menu.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await mkdir(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({
      path: resolve(SCREENSHOT_DIR, `menu-scroll-${browserName}-${theme}.png`),
    });

    // Reopen directly while the preceding menu was scrolled.
    await treeRow(page, LONG_FILE).dispatchEvent("contextmenu", {
      bubbles: true,
      clientX: 18,
      clientY: 120,
    });
    await expectVisibleFocus("新建文件");
  });
}

test("从菜单长按 Enter 不激活确认框按钮，松开后仅删除一次", async ({ page }) => {
  await openTreeWorkspace(page, { active: ALPHA });
  const successor = `${ROOT}/04-after-assets.md`;
  await page.evaluate(
    async (files) => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.setWorkspaceFiles(files);
      await bridge.refreshFolder();
    },
    { ...workspaceFiles(), [successor]: "# Successor" },
  );
  await treeItem(page, ASSETS_DIR).focus();
  await page.keyboard.press("ArrowRight");
  await expect(treeItem(page, COVER)).toBeVisible();
  const menu = page.getByRole("menu");
  await treeRow(page, ASSETS_DIR).click({ button: "right" });
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "删除" })).toBeFocused();
  await page.keyboard.down("Enter");

  const dialog = page.getByRole("dialog");
  const cancel = dialog.getByRole("button", { name: "取消" });
  const confirm = dialog.getByRole("button", { name: "删除", exact: true });
  await expect(cancel).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(dialog.getByRole("heading")).toBeVisible();
  await expect(cancel).toBeFocused();
  expect(await readTreeMutationCounts(page)).toEqual({ create: 0, rename: 0, delete: 0 });

  await confirm.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(treeItem(page, ASSETS_DIR)).toHaveCount(0);
  await expect(treeItem(page, COVER)).toHaveCount(0);
  await expect(treeItem(page, successor)).toBeFocused();
  await expect(treeRow(page, successor)).toHaveCSS("outline-width", "2px");
  expect(await readTreeMutationCounts(page)).toEqual({ create: 0, rename: 0, delete: 1 });
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, NOTES)).toBeFocused();
});

async function readCreateFocusDocument(page: Page) {
  return page.evaluate(() => {
    const { snapshot, renderer } = window.__MD_EDITOR_E2E__!.getDiagnostics();
    return {
      path: snapshot.filePath,
      markdown: renderer?.markdown,
      revision: snapshot.contentRevision,
      dirty: snapshot.isDirty,
      undo: renderer?.undoDepth,
      selection: renderer?.selectionRanges,
    };
  });
}

const pendingCreateCases = [
  { source: "根＋", name: "held-root", path: `${ROOT}/held-root.md`, submit: "keyboard" },
  {
    source: "新建 MDX 文件",
    name: "held.mdx",
    path: `${NOTES}/held.mdx`,
    submit: "blur",
  },
  {
    source: "新建文件夹",
    name: "held-folder",
    path: `${NOTES}/held-folder`,
    submit: "keyboard",
  },
] as const;

for (const { source, name, path, submit } of pendingCreateCases) {
  test(`新建回执交接重回的实际等待框（${source} / ${submit}）`, async ({ page }) => {
    await openTreeWorkspace(page, { active: ALPHA });
    await page.locator(".cm-content").getByText("alpha-body-中文").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+ArrowLeft");
    const before = await readCreateFocusDocument(page);
    expect(before.selection?.[0]?.anchor).not.toBe(before.selection?.[0]?.head);

    if (source === "根＋") {
      await newFileButton(page).focus();
      await page.keyboard.press("Enter");
    } else {
      await treeRow(page, NOTES).click({ button: "right" });
      await page.getByRole("menuitem", { name: source, exact: true }).click();
    }
    const input = inlineInput(page);
    const tabStop = treeItem(page, LONG_FILE);
    await expect(input).toBeFocused();
    await input.fill(name);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.holdTreeCreateReceipt());
    if (submit === "keyboard") await page.keyboard.press("Enter");
    await tabStop.focus();
    await expect(tabStop).toBeFocused();
    await expect(input).toHaveAttribute("readonly", "");
    await input.click();
    await expect(input).toBeFocused();
    // Switch to keyboard modality without moving focus out of the waiting input.
    await page.keyboard.press("ArrowLeft");
    expect(await readTreeMutationCounts(page)).toEqual({ create: 1, rename: 0, delete: 0 });

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.releaseTreeCreateReceipt());
    await expect(treeItem(page, path)).toBeVisible();
    await expect(input).toHaveCount(0);
    await expect(tabStop).toBeFocused();
    await expect(treeRow(page, LONG_FILE)).toHaveCSS("outline-width", "2px");
    await expect(treeRow(page, LONG_FILE)).toHaveCSS("outline-offset", "-2px");
    await page.keyboard.press("ArrowDown");
    await expect(treeItem(page, EMPTY_DIR)).toBeFocused();
    expect(await readCreateFocusDocument(page)).toEqual(before);
    expect(await readTreeMutationCounts(page)).toEqual({ create: 1, rename: 0, delete: 0 });
  });
}

test("新建回执不抢再次离开等待框后的正文或新视图焦点", async ({ page }) => {
  await openTreeWorkspace(page, { active: ALPHA });
  const editor = page.locator(".cm-content");
  const tools = page.getByTestId("sidebar-top-tools");
  const outline = tools.getByRole("button", { name: "大纲", exact: true });
  const files = tools.getByRole("button", { name: "文件", exact: true });
  const input = inlineInput(page);
  for (const [index, target] of [editor, outline].entries()) {
    const name = `stay-external-${index}.md`;
    await newFileButton(page).focus();
    await page.keyboard.press("Enter");
    await input.fill(name);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.holdTreeCreateReceipt());
    await page.keyboard.press("Enter");
    await expect(input).toHaveAttribute("readonly", "");
    await treeItem(page, LONG_FILE).focus();
    await input.click();
    await expect(input).toBeFocused();
    await target.focus();
    if (target === outline) await page.keyboard.press("Enter");
    await expect(target).toBeFocused();
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.releaseTreeCreateReceipt());
    await expect(input).toHaveCount(0);
    if (target === outline) {
      // Wait for the receipt while the original tree panel is unmounted.
      await expect(page.getByText("正在创建", { exact: true })).toHaveCount(0);
    } else {
      await expect(treeItem(page, `${ROOT}/${name}`)).toBeVisible();
    }
    await expect(target).toBeFocused();
    if (target === outline) {
      await files.click();
      await expect(treeItem(page, `${ROOT}/${name}`)).toBeVisible();
    }
  }
  expect(await activeDocumentPath(page)).toBe(ALPHA);
  expect(await readTreeMutationCounts(page)).toEqual({ create: 2, rename: 0, delete: 0 });
});

test("新建延迟拒绝保留重回的输入，独立重试按实际路径定位", async ({ page }) => {
  await openTreeWorkspace(page, { active: ALPHA });
  await newFileButton(page).focus();
  await page.keyboard.press("Enter");
  const input = inlineInput(page);
  await input.fill("00-alpha");
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.holdTreeCreateReceipt());
  await page.keyboard.press("Enter");
  await expect(input).toHaveAttribute("readonly", "");
  await treeItem(page, LONG_FILE).focus();
  await input.click();
  await expect(input).toBeFocused();
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.releaseTreeCreateReceipt());
  await expect(input).not.toHaveAttribute("readonly");
  await expect(input).toHaveValue("00-alpha");
  await expect(input).toBeFocused();
  await expect(
    page.locator('[data-toast-tone="error"]').getByText(/创建失败.*already exists/u),
  ).toHaveCount(1);
  expect(await readTreeMutationCounts(page)).toEqual({ create: 1, rename: 0, delete: 0 });

  await input.fill("fixed-creation");
  await page.keyboard.press("Enter");
  await expect(treeItem(page, `${ROOT}/fixed-creation.md`)).toBeFocused();
  await expect(input).toHaveCount(0);
  expect(await activeDocumentPath(page)).toBe(ALPHA);
  expect(await readTreeMutationCounts(page)).toEqual({ create: 2, rename: 0, delete: 0 });
});
