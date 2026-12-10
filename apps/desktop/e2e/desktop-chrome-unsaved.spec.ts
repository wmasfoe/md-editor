import { expect, test, type Locator, type Page } from "@playwright/test";
import { openFullApp } from "./editor-e2e-helpers";

/**
 * 未保存标记：顶栏前置墨点与文件树行右侧圆点（DESIGN.md §5.1 / §5.3）。
 *
 * 三方语义必须同源：
 * 1. 顶栏墨点**只**代表「正文与保存基线不一致」：干净时槽位仍在但为空，文件绝不横移；
 * 2. 文件树圆点沿同一份 `isDirty` + 同一活动 Markdown 路径，只在对应的文件行出现；
 * 3. 图片预览 / 图谱 / 设置窗口不把 Markdown 的脏状态标到别的对象上。
 *
 * 这里用真实 App（`vite --mode e2e`）+ 真实键盘输入，不注入 isDirty 假状态：
 * 「保存后消失」「撤销回保存内容后消失」这两条只有在真实文档快照下才有意义。
 */

const ROOT = "/fixtures";
const A_PATH = `${ROOT}/notes/a.md`;
const B_PATH = `${ROOT}/notes/plain.md`;
const IMAGE_PATH = `${ROOT}/assets/img.png`;
const LONG_PATH = `${ROOT}/notes/a-very-long-document-name-for-ellipsis-check.md`;

/**
 * 可选演示截图：设了 `INKPOINT_CAPTURE_DIR` 才写文件（CI 不设，等价于跳过）。
 * 演示包 `demo-*` 里的浏览器证据就是用它生成的。
 */
async function captureForDemo(page: Page, name: string): Promise<void> {
  const dir = process.env.INKPOINT_CAPTURE_DIR;
  if (!dir) return;
  await page.screenshot({ path: `${dir}/${name}.png` });
}

async function openWorkspace(
  page: Page,
  documents: Record<string, string>,
  openPath: string,
): Promise<void> {
  await openFullApp(page);
  await page.evaluate(async (files) => {
    const editor = window.__MD_EDITOR_E2E__!;
    editor.setWorkspaceFiles(files);
    await editor.openFolder();
  }, documents);
  await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), openPath);
  await expect.poll(() => activeFilePath(page)).toBe(openPath);
  await expect(treeRow(page, ROOT)).toBeVisible();
}

function treeRow(page: Page, path: string): Locator {
  return page.locator(`[data-file-tree-node="${path}"]`);
}

async function expandFolder(page: Page, path: string): Promise<void> {
  const row = treeRow(page, path);
  await expect(row).toBeVisible();
  if ((await row.getAttribute("aria-expanded")) === "false") {
    await row.click();
  }
  await expect(row).toHaveAttribute("aria-expanded", "true");
}

function activeFilePath(page: Page): Promise<string | null> {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath);
}

function isDirty(page: Page): Promise<boolean> {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.isDirty);
}

/** 在文档开头键入一个字符（真实键盘输入，走编辑器的正常输入路径）。 */
async function typeAtStart(page: Page, text: string): Promise<void> {
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(0, 0));
  await page.keyboard.type(text);
  await expect.poll(() => isDirty(page)).toBe(true);
}

function titleDirtyDot(page: Page): Locator {
  return page.getByTestId("title-bar-dirty-dot");
}

function treeDirtyDot(page: Page, path: string): Locator {
  return treeRow(page, path).getByTestId("file-tree-unsaved-dot");
}

test("U1 打开干净文档：顶栏与文件树都没有未保存标记，但槽位仍在", async ({ page }) => {
  await openWorkspace(page, { [A_PATH]: "# A\n", [B_PATH]: "# Plain\n", [IMAGE_PATH]: "" }, A_PATH);
  await expandFolder(page, `${ROOT}/notes`);

  expect(await isDirty(page)).toBe(false);
  await expect(titleDirtyDot(page)).toHaveCount(0);
  // 尾部「*」槽位恒占位，干净时只是隐藏（宽度不变 → 文件名不横移）。
  await expect(page.getByTestId("title-bar-dirty-mark")).toBeHidden();
  await expect(treeDirtyDot(page, A_PATH)).toHaveCount(0);
  // 槽位恒定存在：干净/脏切换不会让文件名横移。
  await expect(page.getByTestId("title-bar-dirty-slot")).toHaveCount(1);
  await expect(treeRow(page, A_PATH).getByTestId("file-tree-unsaved-slot")).toHaveCount(1);
  // 干净的选中行不能冒充未保存。
  await expect(treeRow(page, A_PATH)).toHaveAttribute("title", A_PATH);
});

test("U2 键入：顶栏墨点与文件行圆点同时出现，文件名位置不动，可访问名可读", async ({ page }) => {
  await openWorkspace(page, { [A_PATH]: "# A\n", [B_PATH]: "# Plain\n" }, A_PATH);
  await expandFolder(page, `${ROOT}/notes`);

  const base = page.getByTestId("title-bar-file-base");
  const before = await base.boundingBox();
  expect(before).not.toBeNull();

  await typeAtStart(page, "X");

  await expect(titleDirtyDot(page)).toBeVisible();
  await expect(page.getByTestId("title-bar-dirty-mark")).toHaveText("*");
  await expect(treeDirtyDot(page, A_PATH)).toBeVisible();
  // 可访问语义：墨点与文件行都能被读屏/悬停读到「未保存」。
  await expect(titleDirtyDot(page)).toHaveAttribute("aria-label", "未保存");
  await expect(treeDirtyDot(page, A_PATH)).toHaveAttribute("aria-label", "未保存");
  await expect(treeRow(page, A_PATH)).toHaveAttribute("title", `${A_PATH} · 未保存`);

  // 前置点占的是**预留槽位**：变脏不会把文件名推开。
  const after = await base.boundingBox();
  expect(after?.x).toBeCloseTo(before!.x, 0);

  // 其它文件行不受影响（未保存只属于当前活动 Markdown）。
  await expect(treeDirtyDot(page, B_PATH)).toHaveCount(0);
  await captureForDemo(page, "browser-light-unsaved");
});

test("U3 保存后点消失；再编辑后撤销回保存内容，点也消失（真实状态决定）", async ({ page }) => {
  await openWorkspace(page, { [A_PATH]: "# A\n", [B_PATH]: "# Plain\n" }, A_PATH);
  await expandFolder(page, `${ROOT}/notes`);

  await typeAtStart(page, "X");
  await expect(titleDirtyDot(page)).toBeVisible();

  await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
  await expect.poll(() => isDirty(page)).toBe(false);
  await expect(titleDirtyDot(page)).toHaveCount(0);
  await expect(treeDirtyDot(page, A_PATH)).toHaveCount(0);

  // 再编辑 → 点回来；撤销回保存基线 → 点消失。
  // 等过一次 CodeMirror 的输入分组窗口（~500ms）：否则两次键入会被合并成一个 history event，
  // 一次撤销会把保存前那次编辑也一起撤掉，那测的就不是「撤销回保存内容」了。
  await page.waitForTimeout(600);
  await typeAtStart(page, "Y");
  await expect(titleDirtyDot(page)).toBeVisible();
  await expect(treeDirtyDot(page, A_PATH)).toBeVisible();
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(0, 1));
  await page.keyboard.press("ControlOrMeta+z");
  const markdownAfterUndo = await page.evaluate(
    () => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.markdown ?? "",
  );
  expect(markdownAfterUndo).toBe("X# A\n");
  await expect.poll(() => isDirty(page)).toBe(false);
  await expect(titleDirtyDot(page)).toHaveCount(0);
  await expect(treeDirtyDot(page, A_PATH)).toHaveCount(0);
});

test("U4 切换文件：脏状态只跟着当前活动 Markdown，不残留到别的行", async ({ page }) => {
  await openWorkspace(page, { [A_PATH]: "# A\n", [B_PATH]: "# Plain\n" }, A_PATH);
  await expandFolder(page, `${ROOT}/notes`);

  await typeAtStart(page, "X");
  await expect(treeDirtyDot(page, A_PATH)).toBeVisible();

  await treeRow(page, B_PATH).click();
  // 切换脏文档会先要确认：选择「不保存」继续切换（真实防丢保护，不被本次改动绕过）。
  await page.getByRole("button", { name: "不保存" }).click();
  await expect.poll(() => activeFilePath(page)).toBe(B_PATH);
  await expect.poll(() => isDirty(page)).toBe(false);
  await expect(titleDirtyDot(page)).toHaveCount(0);
  await expect(treeDirtyDot(page, A_PATH)).toHaveCount(0);
  await expect(treeDirtyDot(page, B_PATH)).toHaveCount(0);
});

test("U5 图片预览：资产行不承载未保存槽位，顶栏也不误报编辑态", async ({ page }) => {
  await openWorkspace(page, { [A_PATH]: "# A\n", [IMAGE_PATH]: "" }, A_PATH);
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/assets`);

  // 先让 Markdown 变脏，再打开图片预览。
  await typeAtStart(page, "X");
  await expect(treeDirtyDot(page, A_PATH)).toBeVisible();

  await treeRow(page, IMAGE_PATH).click();
  await expect(page.getByTestId("asset-preview")).toBeVisible();
  // 资产行没有未保存槽位/圆点；顶栏在对另一种对象时也不挂编辑态。
  await expect(treeRow(page, IMAGE_PATH).getByTestId("file-tree-unsaved-slot")).toHaveCount(0);
  await expect(treeDirtyDot(page, IMAGE_PATH)).toHaveCount(0);
  await expect(titleDirtyDot(page)).toHaveCount(0);
});

test("U6 长文件名 + 窄窗窄侧栏：名字省略但未保存圆点仍然可见", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 520 });
  await openWorkspace(page, { [LONG_PATH]: "# Long\n", [B_PATH]: "# Plain\n" }, LONG_PATH);
  // 窄窗下侧栏可能是收起态（用顶栏切换钮打开抽屉），也可能已作为抽屉展开；
  // 已展开时那个位置被抽屉顶栏盖住，点了会被拦截——先按文件树是否可见判断。
  if (!(await treeRow(page, ROOT).isVisible())) {
    await page.getByTestId("title-bar-sidebar-toggle").click();
  }
  await expect(treeRow(page, ROOT)).toBeVisible();
  await expandFolder(page, `${ROOT}/notes`);

  await typeAtStart(page, "X");

  const name = treeRow(page, LONG_PATH).locator("span.truncate").first();
  const truncated = await name.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(truncated).toBe(true);
  await expect(treeDirtyDot(page, LONG_PATH)).toBeVisible();

  // 顶栏同样保留扩展名与未保存标记。
  await expect(page.getByTestId("title-bar-file-extension")).toHaveText(".md");
  await expect(page.getByTestId("title-bar-dirty-mark")).toHaveText("*");
  await expect(titleDirtyDot(page)).toBeVisible();
  // 零横向溢出（侧栏与顶部都不出现滚动条）。
  const overflow = await page.evaluate(() => ({
    body: document.body.scrollWidth - document.body.clientWidth,
    tree: (() => {
      const panel = document.querySelector<HTMLElement>(".file-tree-scrollbar");
      return panel ? panel.scrollWidth - panel.clientWidth : 0;
    })(),
  }));
  expect(overflow.body).toBeLessThanOrEqual(0);
  expect(overflow.tree).toBeLessThanOrEqual(0);
});
