import { expect, test, type Page } from "@playwright/test";
import { openFullApp } from "./editor-e2e-helpers";

/**
 * 拖拽/改名后的**链接修复**真实验收（PRD §4.7/§4.8，test-spec E1–E15）。
 *
 * 与 `codemirror-reference-graph.spec.ts` 共用同一套 e2e 桥与内存夹具，区别是这里的夹具
 * 是**真实目录结构**（`notes/`、`docs/`、`archive/`），因为拖拽必须有文件夹行做放置目标。
 *
 * 夹具（每个用例按需增删）：
 * ```
 * notes/a.md     [B](b.md)  [C](sub/c.md)  [QRaw](b.md?raw=1#sec)  [PDF](../assets/manual.pdf)
 * notes/b.md
 * notes/plain.md
 * notes/sub/c.md
 * notes/sub/other.md  [C](c.md)          ← 文件夹整体移动后内部互引不变
 * docs/d.md      [B](../notes/b.md)  [C](../notes/sub/c.md)
 * archive/keep.md
 * assets/img.png assets/manual.pdf
 * ```
 *
 * 除 E1b（显式验证 apply 后图谱重建）外，所有用例都**没有打开过「关系」视图**：
 * 索引由链接修复自己按需 `start()`（E12 冷启动），也就是真实用户第一次拖文件时的路径。
 */

const ROOT = "/fixtures";

/**
 * 可选演示截图：设了 `INKPOINT_CAPTURE_DIR` 才写文件（CI 不设，等价于跳过）。
 * 演示包 `demo-*` 里的浏览器证据就是用它生成的。
 */
async function captureForDemo(page: Page, name: string): Promise<void> {
  const dir = process.env.INKPOINT_CAPTURE_DIR;
  if (!dir) return;
  await page.screenshot({ path: `${dir}/${name}.png` });
}

const A_LINK = "[B](b.md)";
const A_SUBFOLDER_LINK = "[C](sub/c.md)";
const A_QUERY_LINK = "[QRaw](b.md?raw=1#sec)";
const D_B_LINK = "[B](../notes/b.md)";
const D_C_LINK = "[C](../notes/sub/c.md)";

/** 基础工作区：所有用例共用的目录骨架。 */
function workspaceFixture(extra: Record<string, string> = {}): Record<string, string> {
  return {
    [`${ROOT}/notes/a.md`]: `# A\n\n${A_LINK}\n\n${A_SUBFOLDER_LINK}\n\n${A_QUERY_LINK}\n\n[PDF](../assets/manual.pdf)\n`,
    [`${ROOT}/notes/b.md`]: "# B\n",
    [`${ROOT}/notes/plain.md`]: "# Plain\n",
    [`${ROOT}/notes/sub/c.md`]: "# C\n",
    [`${ROOT}/docs/d.md`]: `# D\n\n${D_B_LINK}\n\n${D_C_LINK}\n`,
    [`${ROOT}/archive/keep.md`]: "# Keep\n",
    [`${ROOT}/assets/img.png`]: "",
    [`${ROOT}/assets/manual.pdf`]: "",
    ...extra,
  };
}

async function openWorkspace(
  page: Page,
  documents: Record<string, string>,
  openPath?: string,
): Promise<void> {
  await openFullApp(page);
  await page.evaluate(async (files) => {
    const editor = window.__MD_EDITOR_E2E__!;
    editor.setWorkspaceFiles(files);
    await editor.openFolder();
  }, documents);
  // 打开工作区会自动打开第一篇文档；用例需要确定的前台文档时显式打开它。
  if (openPath) {
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), openPath);
    await expect.poll(() => filePath(page)).toBe(openPath);
  }
  await expect(page.locator(`[data-file-tree-node="${ROOT}"]`)).toBeVisible();
}

function filePath(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath);
}

function snapshot(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot);
}

function persisted(page: Page, path: string) {
  return page.evaluate((target) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(target), path);
}

function treeRow(page: Page, path: string) {
  return page.locator(`[data-file-tree-node="${path}"]`);
}

/** 展开文件夹（默认只展开根与当前文档的祖先目录）。 */
async function expandFolder(page: Page, path: string): Promise<void> {
  const row = treeRow(page, path);
  await expect(row).toBeVisible();
  if ((await row.getAttribute("aria-expanded")) === "false") {
    await row.click();
  }
  await expect(row).toHaveAttribute("aria-expanded", "true");
}

/**
 * 指针拖拽：按下源行 → 越过 4px 阈值 → 移到目标行 → 松手。
 *
 * 走真实鼠标事件（Chromium 会派发 pointerdown/move/up），覆盖 `setPointerCapture` 与
 * `document.elementFromPoint` 命中的完整路径；HTML5 DnD 在 WKWebView 上不可靠，产品也没用它。
 */
async function dragTreeNode(page: Page, from: string, to: string): Promise<void> {
  const source = await treeRow(page, from).boundingBox();
  const target = await treeRow(page, to).boundingBox();
  if (!source || !target) throw new Error(`drag source or target is not visible: ${from} → ${to}`);
  const startX = source.x + source.width / 2;
  const startY = source.y + source.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  // 先小步越过阈值，再跳到目标：否则位移被当成点击。
  await page.mouse.move(startX, startY + 12, { steps: 3 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await page.mouse.up();
}

function repairToast(page: Page) {
  return page.locator("[data-toast]");
}

/** 等链接修复提示出现，并返回它的计数文案。 */
async function waitForRepairToast(page: Page, message: RegExp | string): Promise<string> {
  const toast = repairToast(page);
  await expect(toast).toBeVisible({ timeout: 20_000 });
  await expect(toast).toContainText(message);
  return (await toast.textContent()) ?? "";
}

/** 从提示打开清单（提示只停留 12s，但点击必须立即生效）。 */
async function openRepairDialog(page: Page) {
  const toast = repairToast(page);
  await toast.getByTestId("link-repair-banner-action").click();
  const dialog = page.locator("[data-link-update-dialog]");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function applyRepair(page: Page, dialog: ReturnType<typeof page.locator>) {
  await dialog.locator("[data-link-update-apply]").click();
  await expect(dialog).toHaveCount(0);
}

/** 点结果提示里的「撤销」：一次撤销恢复这一笔应用的全部文档。 */
async function undoRepair(page: Page): Promise<void> {
  const undo = repairToast(page).getByRole("button", { name: "撤销" });
  await expect(undo).toBeVisible({ timeout: 5_000 });
  await undo.click();
}

test("E1 文件拖到文件夹：文件立即移动，Toast 计数正确，应用后入链改写，一次撤销恢复", async ({
  page,
}) => {
  const files = workspaceFixture();
  // 前台文档选一篇不受影响的文档：这样被改写的文档全部走「未打开文件」的磁盘批量写。
  await openWorkspace(page, files, `${ROOT}/notes/plain.md`);
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);

  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);

  // 1) 文件先移动：提醒是事后行为，不能挡住文件操作。
  await expect(treeRow(page, `${ROOT}/docs/b.md`)).toBeVisible();
  await expect(treeRow(page, `${ROOT}/notes/b.md`)).toHaveCount(0);

  // 2) 提示计数是队列并集：a.md 两处（b.md + b.md?raw=1#sec）+ d.md 一处。
  await waitForRepairToast(page, "2 个文档的 3 处链接可修复");

  // 3) 清单按文档分组：d.md 在前（路径序），a.md 两行。
  const dialog = await openRepairDialog(page);
  await expect(dialog.locator("[data-link-update-row]")).toHaveCount(3);
  await expect(dialog.locator(`[data-link-update-group="${ROOT}/docs/d.md"]`)).toHaveCount(1);
  const aGroup = dialog.locator(`[data-link-update-group="${ROOT}/notes/a.md"]`);
  await expect(aGroup.locator("[data-link-update-row]")).toHaveCount(2);
  await expect(aGroup).toContainText("b.md → ../docs/b.md");
  // E7：query/fragment 原样保留。
  await expect(aGroup).toContainText("b.md?raw=1#sec → ../docs/b.md?raw=1#sec");
  // 未被移动的目标（附件、子目录内部文件）不进入清单。
  await expect(aGroup).not.toContainText("manual.pdf");
  await expect(aGroup).not.toContainText("sub/c.md");

  await applyRepair(page, dialog);

  // 4) 磁盘上的两篇文档都按清单写下的字节改写。
  expect(await persisted(page, `${ROOT}/notes/a.md`)).toContain("[B](../docs/b.md)");
  expect(await persisted(page, `${ROOT}/notes/a.md`)).toContain("[QRaw](../docs/b.md?raw=1#sec)");
  expect(await persisted(page, `${ROOT}/docs/d.md`)).toContain("[B](b.md)");
  // 未被引用的目标保持原样。
  expect(await persisted(page, `${ROOT}/notes/a.md`)).toContain("[PDF](../assets/manual.pdf)");

  // 5) 一次撤销恢复全部链接，但**不回退文件位置**。
  await undoRepair(page);
  await expect.poll(() => persisted(page, `${ROOT}/notes/a.md`)).toContain(A_LINK);
  expect(await persisted(page, `${ROOT}/notes/a.md`)).toContain(A_QUERY_LINK);
  expect(await persisted(page, `${ROOT}/docs/d.md`)).toContain(D_B_LINK);
  await expect(treeRow(page, `${ROOT}/docs/b.md`)).toBeVisible();
});

test("E1b 应用后索引刷新：关系图谱按新地址重建入链", async ({ page }) => {
  await openWorkspace(page, workspaceFixture(), `${ROOT}/notes/plain.md`);
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);

  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
  await waitForRepairToast(page, "2 个文档的 3 处链接可修复");
  await applyRepair(page, await openRepairDialog(page));

  // apply 会显式让索引重读被改文档（不依赖文件监听）：图谱应立刻按新地址重建入链。
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "关系", exact: true }).click();
  const graph = page.getByRole("region", { name: "文档关系图谱" });
  await expect(graph).toBeVisible();
  await graph.getByRole("button", { name: "工作区总览" }).click();
  await page.locator(`[data-graph-node="${ROOT}/notes/a.md"]`).click();

  // a.md 的 `b.md` 已改写成 `../docs/b.md`：局部图里出现的是移动后的节点。
  await expect(page.locator(`[data-graph-node="${ROOT}/docs/b.md"]`)).toHaveCount(1);
  await expect(page.locator(`[data-graph-node="${ROOT}/notes/b.md"]`)).toHaveCount(0);
});

test("E2 文件夹拖拽：内部互引不变，外部入链按新位置重写", async ({ page }) => {
  await openWorkspace(
    page,
    workspaceFixture({
      [`${ROOT}/notes/sub/other.md`]: `# Other\n\n[C](c.md)\n`,
    }),
    `${ROOT}/notes/plain.md`,
  );
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/archive`);

  await dragTreeNode(page, `${ROOT}/notes/sub`, `${ROOT}/archive`);
  await expect(treeRow(page, `${ROOT}/archive/sub/c.md`)).toBeVisible();

  await waitForRepairToast(page, "2 个文档的 2 处链接可修复");
  const dialog = await openRepairDialog(page);
  await expect(dialog.locator("[data-link-update-row]")).toHaveCount(2);
  await applyRepair(page, dialog);

  // 外部入链换到新位置。
  expect(await persisted(page, `${ROOT}/notes/a.md`)).toContain("[C](../archive/sub/c.md)");
  expect(await persisted(page, `${ROOT}/docs/d.md`)).toContain("[C](../archive/sub/c.md)");
  // 文件夹内部的相对引用没有变化：一个字节都不该动。
  expect(await persisted(page, `${ROOT}/archive/sub/other.md`)).toBe("# Other\n\n[C](c.md)\n");
});

test("E3 打开文档有未保存内容：只改 buffer，磁盘不变，撤销恢复 buffer", async ({ page }) => {
  await openWorkspace(page, workspaceFixture(), `${ROOT}/notes/a.md`);
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);

  // 真实键入：光标落在文首，插入一行未保存内容。
  await page.locator(".cm-content").click();
  await page.keyboard.type("Draft line\n");
  await expect.poll(async () => (await snapshot(page)).isDirty).toBe(true);
  const originalDisk = await persisted(page, `${ROOT}/notes/a.md`);

  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
  await waitForRepairToast(page, "2 个文档的 3 处链接可修复");
  const dialog = await openRepairDialog(page);
  await applyRepair(page, dialog);

  // buffer 变了、草稿还在；磁盘一个字节都没动（打开文档的改写不进磁盘）。
  const applied = await snapshot(page);
  expect(applied.markdown).toContain("Draft line");
  expect(applied.markdown).toContain("[B](../docs/b.md)");
  expect(applied.isDirty).toBe(true);
  expect(await persisted(page, `${ROOT}/notes/a.md`)).toBe(originalDisk);

  await undoRepair(page);
  await expect.poll(async () => (await snapshot(page)).markdown).toContain(A_LINK);
  const restored = await snapshot(page);
  expect(restored.markdown).toContain("Draft line");
  expect(restored.markdown).not.toContain("../docs/b.md");
  // 撤销同样只动 buffer：磁盘仍是用户保存过的旧内容。
  expect(await persisted(page, `${ROOT}/notes/a.md`)).toBe(originalDisk);
});

test("E4 忽略提示：不写任何文件，也不留下清单", async ({ page }) => {
  await openWorkspace(page, workspaceFixture(), `${ROOT}/notes/plain.md`);
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);
  const originalA = await persisted(page, `${ROOT}/notes/a.md`);

  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
  await waitForRepairToast(page, "处链接可修复");

  // 用户直接关掉入口：新入口有独立的轻量关闭钮（「×」），点它而不点动作。
  // 语义不变：关掉入口 = 放弃这次修复队列（与旧版点掉胶囊一致），零写入。
  await page.getByTestId("link-repair-banner-dismiss").click();
  await expect(repairToast(page)).toHaveCount(0);

  expect(await persisted(page, `${ROOT}/notes/a.md`)).toBe(originalA);
  await expect(page.locator("[data-link-update-dialog]")).toHaveCount(0);

  // 文件树仍然可用（折叠/展开没有被拖拽尾巴吃掉点击）。
  // 松手后 250ms 内的 click 属于拖拽尾巴，会被产品主动吃掉：先等这个窗口过去。
  await page.waitForTimeout(300);
  await treeRow(page, `${ROOT}/notes`).click();
  await expect(treeRow(page, `${ROOT}/notes`)).toHaveAttribute("aria-expanded", "false");
});

test("E6 非法拖拽：同名冲突与自身位置都被就地拒绝，文件不动", async ({ page }) => {
  await openWorkspace(
    page,
    workspaceFixture({ [`${ROOT}/docs/b.md`]: "# B in docs\n" }),
    `${ROOT}/notes/plain.md`,
  );
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);

  // 1) 目标目录已有同名文件：拖拽期间就给出内联拒绝，松手不产生移动。
  const conflictSource = await treeRow(page, `${ROOT}/notes/b.md`).boundingBox();
  const conflictTarget = await treeRow(page, `${ROOT}/docs`).boundingBox();
  await page.mouse.move(conflictSource!.x + 20, conflictSource!.y + conflictSource!.height / 2);
  await page.mouse.down();
  await page.mouse.move(conflictSource!.x + 20, conflictSource!.y + 24, { steps: 3 });
  await page.mouse.move(
    conflictTarget!.x + conflictTarget!.width / 2,
    conflictTarget!.y + conflictTarget!.height / 2,
    { steps: 6 },
  );
  await expect(page.locator('[data-drag-hint="name-conflict"]')).toBeVisible();
  await page.mouse.up();

  await expect(treeRow(page, `${ROOT}/notes/b.md`)).toBeVisible();
  expect(await persisted(page, `${ROOT}/docs/b.md`)).toBe("# B in docs\n");

  // 2) 文件夹拖到它自己身上：拒绝原因不同，行为同样是「什么都不做」。
  const folder = await treeRow(page, `${ROOT}/notes/sub`).boundingBox();
  await page.mouse.move(folder!.x + 20, folder!.y + folder!.height / 2);
  await page.mouse.down();
  await page.mouse.move(folder!.x + 20, folder!.y + 24, { steps: 3 });
  await page.mouse.move(folder!.x + 60, folder!.y + folder!.height / 2, { steps: 4 });
  await expect(page.locator('[data-drag-hint="self"]')).toBeVisible();
  await page.mouse.up();

  await expect(treeRow(page, `${ROOT}/notes/sub`)).toBeVisible();
  expect(await persisted(page, `${ROOT}/notes/sub/c.md`)).toBe("# C\n");
  // 没有任何提示被弹出来：非法拖拽不是「可修复链接」事件。
  await expect(repairToast(page)).toHaveCount(0);
});

test("E8 引用式定义：清单只列定义一行，应用后 use 文本不变", async ({ page }) => {
  await openWorkspace(
    page,
    {
      [`${ROOT}/notes/b.md`]: "# B\n",
      [`${ROOT}/notes/plain.md`]: "# Plain\n",
      [`${ROOT}/docs/e.md`]: `# E\n\n[One][ref]\n\n[Two][ref]\n\n[ref]: ../notes/b.md\n`,
    },
    `${ROOT}/notes/plain.md`,
  );
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);

  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
  await waitForRepairToast(page, "1 个文档的 1 处链接可修复");

  const dialog = await openRepairDialog(page);
  await expect(dialog.locator("[data-link-update-row]")).toHaveCount(1);
  await applyRepair(page, dialog);

  const written = await persisted(page, `${ROOT}/docs/e.md`);
  expect(written).toContain("[ref]: b.md");
  // 两处使用只是标签，落在定义上的地址变了，use 文本本身不变。
  expect(written).toContain("[One][ref]");
  expect(written).toContain("[Two][ref]");
});

test("E11 连续两次移动：计数并集，清单含两组，一次撤销全部恢复", async ({ page }) => {
  await openWorkspace(page, workspaceFixture(), `${ROOT}/notes/plain.md`);
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/notes/sub`);
  await expandFolder(page, `${ROOT}/docs`);

  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
  await waitForRepairToast(page, "2 个文档的 3 处链接可修复");

  // 第一次提示还没处理就再移动一个文件：队列保留两份计划，计数取并集。
  await expandFolder(page, `${ROOT}/notes/sub`);
  await dragTreeNode(page, `${ROOT}/notes/sub/c.md`, `${ROOT}/docs`);
  // a.md 三处（b.md / sub\/c.md / b.md?raw=1#sec）+ d.md 两处。
  await waitForRepairToast(page, "2 个文档的 5 处链接可修复");

  const dialog = await openRepairDialog(page);
  await expect(dialog.locator("[data-link-update-row]")).toHaveCount(5);
  await expect(dialog.locator(`[data-link-update-group="${ROOT}/notes/a.md"]`)).toBeVisible();
  await expect(dialog.locator(`[data-link-update-group="${ROOT}/docs/d.md"]`)).toBeVisible();
  await applyRepair(page, dialog);

  expect(await persisted(page, `${ROOT}/notes/a.md`)).toContain("[B](../docs/b.md)");
  expect(await persisted(page, `${ROOT}/notes/a.md`)).toContain("[C](../docs/c.md)");
  expect(await persisted(page, `${ROOT}/docs/d.md`)).toContain("[C](c.md)");

  await undoRepair(page);
  await expect.poll(() => persisted(page, `${ROOT}/notes/a.md`)).toContain(A_LINK);
  expect(await persisted(page, `${ROOT}/notes/a.md`)).toContain(A_SUBFOLDER_LINK);
  expect(await persisted(page, `${ROOT}/docs/d.md`)).toContain(D_C_LINK);
});

test("E12 冷启动：全程没打开过关系视图，拖拽后照样出现提示", async ({ page }) => {
  await openWorkspace(
    page,
    {
      [`${ROOT}/notes/a.md`]: `# A\n\n${A_LINK}\n`,
      [`${ROOT}/notes/b.md`]: "# B\n",
      [`${ROOT}/notes/plain.md`]: "# Plain\n",
      [`${ROOT}/docs/keep.md`]: "# Keep\n",
    },
    `${ROOT}/notes/plain.md`,
  );
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);

  // 索引按需启动：这里从不点「关系」，提示仍必须出现（PRD §4.3 冷启动）。
  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
  await waitForRepairToast(page, "1 个文档的 1 处链接可修复");
});

test("E14 逐条取消：取消勾选的行保持原样，其余行照常写入", async ({ page }) => {
  await openWorkspace(page, workspaceFixture(), `${ROOT}/notes/plain.md`);
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);

  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
  await waitForRepairToast(page, "2 个文档的 3 处链接可修复");
  const dialog = await openRepairDialog(page);

  // 只放下带 query/fragment 的那一行。
  const queryRow = dialog.locator("[data-link-update-row]", { hasText: "?raw=1#sec" });
  await expect(queryRow).toHaveCount(1);
  await queryRow.locator("input[type=checkbox]").click();
  await expect(queryRow.locator("input[type=checkbox]")).not.toBeChecked();
  await expect(dialog).toContainText("已选 2 / 3 处");

  await applyRepair(page, dialog);

  const written = await persisted(page, `${ROOT}/notes/a.md`);
  expect(written).toContain("[B](../docs/b.md)");
  // 取消勾选的那一行一个字节都没动。
  expect(written).toContain(A_QUERY_LINK);
  expect(await persisted(page, `${ROOT}/docs/d.md`)).toContain("[B](b.md)");
});

test("E15 打开文档路径跟随：移动当前文档后保存写到新路径", async ({ page }) => {
  await openWorkspace(page, workspaceFixture(), `${ROOT}/notes/b.md`);
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);

  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);

  // 文档实例的路径与保存基线一起跟随到新位置（C6）。
  await expect.poll(() => filePath(page)).toBe(`${ROOT}/docs/b.md`);

  await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
  await expect.poll(() => persisted(page, `${ROOT}/docs/b.md`)).toBe("# B\n");
  expect(await persisted(page, `${ROOT}/notes/b.md`)).toBeNull();
});

test("E10 350 篇文档：拖拽后提示 < 2s，应用 < 3s", async ({ page }) => {
  test.slow();
  // 大工作区：350 篇平铺在根下，拖拽源与目标文件夹都落在首屏，避免用滚动干扰计时。
  const documents: Record<string, string> = {
    [`${ROOT}/AAA-docs/expect.md`]: "# Expect\n",
  };
  for (let index = 0; index < 350; index += 1) {
    const name = `Note-${String(index).padStart(3, "0")}.md`;
    documents[`${ROOT}/${name}`] = `# ${name}\n`;
  }
  // 只有一篇文档引用被移动的文件：计数稳定，规划仍然要遍历整份索引。
  documents[`${ROOT}/Note-001.md`] = "# Note-001\n\n[Target](Note-000.md)\n";

  // 前台文档选一篇不参与修复的文档：被改写的 Note-001.md 走磁盘批量写，才能断言写入结果。
  await openWorkspace(page, documents, `${ROOT}/AAA-docs/expect.md`);

  const dragStartedAt = Date.now();
  await dragTreeNode(page, `${ROOT}/Note-000.md`, `${ROOT}/AAA-docs`);
  await waitForRepairToast(page, "1 个文档的 1 处链接可修复");
  const toastLatency = Date.now() - dragStartedAt;
  expect(toastLatency).toBeLessThan(2_000);

  const dialog = await openRepairDialog(page);
  const applyStartedAt = Date.now();
  await applyRepair(page, dialog);
  const applyLatency = Date.now() - applyStartedAt;
  expect(applyLatency).toBeLessThan(3_000);
  // 被移动的文件确实落到新位置，引用按新地址重写。
  expect(await persisted(page, `${ROOT}/Note-001.md`)).toContain("[Target](AAA-docs/Note-000.md)");
});

/**
 * 图片资产改名后，链接修复计划与写入必须覆盖图片引用。
 *
 * 覆盖边界：这条 spec 走的是 `vite --mode e2e` 的内存夹具（`e2e-platform.ts` 的
 * `renameMarkdownTreeItem` 不做任何扩展名校验），所以它只能证明「改名成功后
 * `![](assets/old.png)` 进入计划并被正确改写」，**不**证明原生扩展名规则——
 * 原生规则（补原扩展名 / 换类型拒绝 / 同名拒绝）由 `file_commands/tests.rs` 的单测守住。
 *
 * 这里走产品唯一的改名入口（右键 → 重命名 → 行内输入框），顺便验证输入框预填完整文件名。
 */
test("E16 图片资产改名：计划改写图片引用，应用后文档链接指向新名字", async ({ page }) => {
  await openWorkspace(
    page,
    {
      [`${ROOT}/notes/a.md`]: "# A\n\n![cover](../assets/img.png)\n",
      [`${ROOT}/notes/plain.md`]: "# Plain\n",
      [`${ROOT}/assets/img.png`]: "",
    },
    `${ROOT}/notes/plain.md`,
  );
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/assets`);

  // 1) 图片行可以改名，输入框预填完整文件名（含扩展名）。
  await treeRow(page, `${ROOT}/assets/img.png`).click({ button: "right" });
  await page.getByRole("button", { name: "重命名" }).click();
  const nameInput = page.locator('input[type="text"]');
  await expect(nameInput).toHaveValue("img.png");
  // 输入框只选中主干：直接键入新主干就保留了扩展名。
  await page.keyboard.type("cover");
  await page.keyboard.press("Enter");

  await expect(treeRow(page, `${ROOT}/assets/cover.png`)).toBeVisible();
  await expect(treeRow(page, `${ROOT}/assets/img.png`)).toHaveCount(0);

  // 2) 图片引用进入计划：1 篇文档 1 处链接，清单里是新旧名字。
  await waitForRepairToast(page, "1 个文档的 1 处链接可修复");
  const dialog = await openRepairDialog(page);
  await expect(dialog.locator("[data-link-update-row]")).toHaveCount(1);
  await expect(dialog).toContainText("../assets/img.png → ../assets/cover.png");

  await applyRepair(page, dialog);

  // 3) 磁盘上的图片引用按新名字改写，替代文本与相对写法保持原样。
  expect(await persisted(page, `${ROOT}/notes/a.md`)).toBe(
    "# A\n\n![cover](../assets/cover.png)\n",
  );
});

/**
 * 入口提示的视觉与交互契约（DESIGN.md §8.3）。
 *
 * 这个入口是唯一一个常驻在**编辑区底部**的提示：它必须让出正文末行、只能是单层低对比
 * 浮层（没有装饰圆点、没有内嵌描边胶囊），并且把「查看并修复」做成唯一的主题主色文字动作。
 * 位置与尺寸用真实布局量，不靠 class 名——class 可以被改，几何不会撒谎。
 */
async function triggerRepairEntry(page: Page): Promise<void> {
  await openWorkspace(page, workspaceFixture(), `${ROOT}/notes/plain.md`);
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);
  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
  await waitForRepairToast(page, "2 个文档的 3 处链接可修复");
}

test("E18 修复入口：单层底部浮层、无装饰点、动作+关闭，关闭只收起入口", async ({ page }) => {
  await triggerRepairEntry(page);

  const banner = page.getByTestId("link-repair-banner");
  await expect(banner).toHaveAttribute("data-toast-kind", "link-repair");
  // 等入场动效结束再量几何（160ms 的位移会把「距底 16px」读成 20px）。
  await page.waitForTimeout(260);
  await captureForDemo(page, "browser-light-banner");
  // 装饰圆点与内嵌描边胶囊都已下线。
  await expect(banner.locator("span.rounded-full")).toHaveCount(0);
  await expect(banner.locator("button.rounded-full")).toHaveCount(0);

  const geometry = await page.evaluate(() => {
    const element = document.querySelector<HTMLElement>('[data-testid="link-repair-banner"]')!;
    const section = element.closest("section")!;
    const rect = element.getBoundingClientRect();
    const host = section.getBoundingClientRect();
    return {
      height: rect.height,
      bottomGap: host.bottom - rect.bottom,
      centerOffset: Math.abs((rect.left + rect.right) / 2 - (host.left + host.right) / 2),
      insideHost: rect.left >= host.left - 1 && rect.right <= host.right + 1,
    };
  });
  // 约 40px 高、距编辑区底约 16px、编辑区水平居中、不横向溢出。
  expect(geometry.height).toBeGreaterThanOrEqual(38);
  expect(geometry.height).toBeLessThanOrEqual(42);
  expect(geometry.bottomGap).toBeGreaterThanOrEqual(14);
  expect(geometry.bottomGap).toBeLessThanOrEqual(18);
  expect(geometry.centerOffset).toBeLessThanOrEqual(2);
  expect(geometry.insideHost).toBe(true);

  // 布局契约：入口是编辑 section 的**最后一个真实子节点**（底部让位条），不是覆盖在正文上的浮层。
  // 编辑视口在它上方结束，两者之间只隔区域的上内边距 8px。
  const shell = await page.evaluate(() => {
    const region = document.querySelector<HTMLElement>(
      '[data-testid="link-repair-banner-region"]',
    )!;
    const section = region.closest("section")!;
    const scroller = document.querySelector<HTMLElement>(".cm-scroller")!;
    const regionRect = region.getBoundingClientRect();
    return {
      parentIsSection: region.parentElement === section,
      isLastChild: section.lastElementChild === region,
      regionHeight: regionRect.height,
      regionTop: regionRect.top,
      scrollerBottom: scroller.getBoundingClientRect().bottom,
    };
  });
  expect(shell.parentIsSection).toBe(true);
  expect(shell.isLastChild).toBe(true);
  expect(shell.regionHeight).toBe(64);
  expect(shell.scrollerBottom).toBeLessThanOrEqual(shell.regionTop);

  const action = banner.getByTestId("link-repair-banner-action");
  await expect(action).toHaveText("查看并修复");
  // 唯一的主题主色文字动作（无边框）。
  const actionColor = await action.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, borderWidth: style.borderTopWidth };
  });
  expect(actionColor.borderWidth).toBe("0px");

  const message = banner.getByTestId("link-repair-banner-message");
  // 长语言放不下时截断，但完整文案仍在 DOM 与悬停提示里（播报不丢内容）。
  await expect(message).toHaveAttribute("title", "2 个文档的 3 处链接可修复");
  expect(await message.evaluate((element) => getComputedStyle(element).textOverflow)).toBe(
    "ellipsis",
  );

  // 关闭：只收起入口，不打开清单。
  await banner.getByTestId("link-repair-banner-dismiss").click();
  await expect(banner).toHaveCount(0);
  await expect(page.locator("[data-link-update-dialog]")).toHaveCount(0);

  // 队列语义没被改写：再移动一次**另一个被引用的文件**，仍然会重新出现入口。
  // （不能拿刚移动过的 b.md 再动一次：它的引用仍然停在旧地址 `notes/b.md`，
  //  这次 mapping 与它们不相交，计划本来就是空的——那是正确行为，不是入口坏了。）
  await dragTreeNode(page, `${ROOT}/notes/sub/c.md`, `${ROOT}/archive`);
  await expect(page.getByTestId("link-repair-banner")).toBeVisible({ timeout: 20_000 });
});

test("E19 修复入口：悬停/焦点交叉暂停、移开后继续，Esc 收起且不打开清单", async ({ page }) => {
  test.slow();
  await triggerRepairEntry(page);

  const banner = page.getByTestId("link-repair-banner");
  const action = banner.getByTestId("link-repair-banner-action");

  // 方向 1：指针在场 + 键盘焦点在场 → 指针移出，焦点仍在（回归点：以前会错误恢复计时）。
  await banner.hover();
  await expect(banner).toHaveAttribute("data-paused", "true");
  await action.focus();
  await page.mouse.move(4, 200);
  await expect(banner).toHaveAttribute("data-paused", "true");

  // 暂停是真的：超过 12s 仍然在（宿主计时器被冻结，不只是标记位翻转）。
  await page.waitForTimeout(13_000);
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute("data-paused", "true");

  // 方向 2：指针回到条内 + 焦点移出（blur 到编辑器）→ 仍须暂停。
  await banner.hover();
  await expect(banner).toHaveAttribute("data-paused", "true");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(banner).toHaveAttribute("data-paused", "true");

  // 两个条件都解除后才恢复计时（尚未到点，入口还在）。
  await page.mouse.move(4, 200);
  await expect(banner).toHaveAttribute("data-paused", "false");
  await expect(banner).toBeVisible();

  // Esc 收起入口；它不抢清单（清单本来没开），也不留下任何浮层。
  await page.keyboard.press("Escape");
  await expect(banner).toHaveCount(0);
  await expect(page.locator("[data-link-update-dialog]")).toHaveCount(0);
});

/**
 * 长文档末尾：入口现在占用**真实布局**的底部条（`40px` 内容 + 上 `8px` + 下 `16px` = `64px`），
 * 正文视口自己缩上去，所以「光标停在文档末尾」这个曾经被覆盖的状态也必须可读可编辑。
 *
 * 这个用例前身是 `E23b`（`test.fail()` 记账的已知缺口）：改前实测 1280×720 末行底 `692.1`、
 * 光标底 `715.1`，而入口顶 `665.0`——光标整个在提示下面。现在同一状态下末行与光标都在
 * 编辑视口内、且都在入口上方；关掉入口后这块 64px 立刻还给正文。
 */
async function openLongDocumentWithRepairEntry(page: Page): Promise<void> {
  const longBody = Array.from({ length: 220 }, (_, index) => `第 ${index + 1} 行正文`).join("\n\n");
  const documents = {
    ...workspaceFixture(),
    [`${ROOT}/notes/long.md`]: `# 长文档\n\n${longBody}\n`,
  };
  // 长文档先在前台：打开文档会清掉当前提示（现有产品行为），所以必须在它打开之后再触发移动。
  await openWorkspace(page, documents, `${ROOT}/notes/long.md`);
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);
  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
  await waitForRepairToast(page, "2 个文档的 3 处链接可修复");
  await expect(page.getByTestId("link-repair-banner")).toBeVisible();
}

/** 把光标放到文末：CodeMirror 只做「最小滚动」，这正是以前会把光标藏到提示下面的状态。 */
async function placeCaretAtDocumentEnd(page: Page): Promise<void> {
  await page.evaluate(() => {
    const bridge = window.__MD_EDITOR_E2E__!;
    const markdown = bridge.getDiagnostics().renderer?.markdown ?? "";
    // 放在末行行内（末尾换行之前）：这就是「在最后一行继续写」的真实状态；
    // 放在 `length` 会新起一行，末行内容不再是被测对象。
    const offset = markdown.endsWith("\n") ? markdown.length - 1 : markdown.length;
    bridge.scrollToLine(Number.MAX_SAFE_INTEGER, { select: false, focus: true });
    bridge.setSelection(offset, offset);
  });
  await page.waitForTimeout(80);
}

/** 入口 / 编辑视口 / 末行 / 光标的几何事实（逻辑 px，含入口让位高度）。 */
async function measureEntryLayout(page: Page) {
  return page.evaluate(() => {
    const region = document.querySelector<HTMLElement>('[data-testid="link-repair-banner-region"]');
    const banner = document.querySelector<HTMLElement>('[data-testid="link-repair-banner"]');
    const scroller = document.querySelector<HTMLElement>(".cm-scroller");
    const lines = [...document.querySelectorAll<HTMLElement>(".cm-line")].filter(
      (element) => (element.textContent ?? "").trim() !== "",
    );
    const lastLine = lines.at(-1)!.getBoundingClientRect();
    const cursor = document.querySelector<HTMLElement>(".cm-cursor")?.getBoundingClientRect();
    return {
      regionHeight: region ? region.getBoundingClientRect().height : 0,
      bannerTop: banner ? banner.getBoundingClientRect().top : Number.POSITIVE_INFINITY,
      bannerBottom: banner ? banner.getBoundingClientRect().bottom : null,
      scrollerTop: scroller ? scroller.getBoundingClientRect().top : null,
      scrollerBottom: scroller ? scroller.getBoundingClientRect().bottom : null,
      scrollerHeight: scroller ? scroller.getBoundingClientRect().height : null,
      lastLineTop: lastLine.top,
      lastLineBottom: lastLine.bottom,
      cursorTop: cursor?.top ?? null,
      cursorBottom: cursor?.bottom ?? null,
    };
  });
}

/** 在文末：末行与光标都在可见编辑视口内，且都在入口上方。 */
function expectEntryClearsEditingArea(
  layout: Awaited<ReturnType<typeof measureEntryLayout>>,
): void {
  expect(layout.lastLineBottom).toBeLessThanOrEqual(layout.bannerTop);
  expect(layout.cursorBottom).not.toBeNull();
  expect(layout.cursorBottom!).toBeLessThanOrEqual(layout.bannerTop);
  expect(layout.cursorTop!).toBeGreaterThanOrEqual(layout.scrollerTop!);
  expect(layout.lastLineTop).toBeGreaterThanOrEqual(layout.scrollerTop!);
  expect(layout.lastLineBottom).toBeLessThanOrEqual(layout.scrollerBottom!);
}

test("E23 长文档末尾：入口让位后末行与光标始终可见可编辑，关闭后空间归还（1280 / 760）", async ({
  page,
}) => {
  await openLongDocumentWithRepairEntry(page);
  await placeCaretAtDocumentEnd(page);

  // 1) 让位区就是 64px（40 内容 + 8 上 + 16 下），正文视口在它上方结束。
  const wide = await measureEntryLayout(page);
  expect(wide.regionHeight).toBe(64);
  // 入口整体落在编辑视口**下方**（不是压在上面）：间隙正好是区域的上内边距 8px。
  expect(wide.bannerTop - wide.scrollerBottom!).toBeGreaterThanOrEqual(7);
  expect(wide.bannerTop - wide.scrollerBottom!).toBeLessThanOrEqual(9);
  expect(wide.lastLineBottom).toBeLessThanOrEqual(wide.scrollerBottom!);
  expectEntryClearsEditingArea(wide);

  // 2) 边界检查：真实存在的底部控件（侧栏底部「视图模式 + 设置」悬浮钮）不被让位区挤掉，
  //    也不与入口相交——让位只发生在编辑列内部。
  const controls = await page.evaluate(() => {
    const region = document.querySelector('[data-testid="link-repair-banner-region"]')!;
    const regionRect = region.getBoundingClientRect();
    const settings = document.querySelector<HTMLElement>('button[aria-label="设置"]');
    if (!settings) return null;
    const rect = settings.getBoundingClientRect();
    return {
      buttonBottom: rect.bottom,
      buttonRight: rect.right,
      regionLeft: regionRect.left,
      viewportHeight: window.innerHeight,
      intersects:
        rect.right > regionRect.left &&
        rect.bottom > regionRect.top &&
        rect.left < regionRect.right &&
        rect.top < regionRect.bottom,
    };
  });
  expect(controls).not.toBeNull();
  // 按钮仍在视口内（没有被挤到外面），且与入口区域不相交。
  expect(controls!.buttonBottom).toBeLessThanOrEqual(controls!.viewportHeight);
  expect(controls!.intersects).toBe(false);
  expect(controls!.regionLeft).toBeGreaterThanOrEqual(controls!.buttonRight);

  // 3) 仍能自然编辑：在文末输入，字符可见、光标不落到提示下面。
  await page.keyboard.type("Z");
  await expect
    .poll(() =>
      page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.markdown ?? ""),
    )
    .toContain("第 220 行正文Z");
  expectEntryClearsEditingArea(await measureEntryLayout(page));

  // 4) 窄窗 760×520：同一套事实（视口更矮、留白降到 24vh，但入口让位与断言不变）。
  await page.setViewportSize({ width: 760, height: 520 });
  await placeCaretAtDocumentEnd(page);
  await expect(page.getByTestId("link-repair-banner")).toBeVisible();
  const narrow = await measureEntryLayout(page);
  expect(narrow.regionHeight).toBe(64);
  expectEntryClearsEditingArea(narrow);

  // 5) 关闭入口：让位区消失（没有空占位），正文视口长回 ~64px。
  await page.getByTestId("link-repair-banner-dismiss").click();
  await expect(page.getByTestId("link-repair-banner-region")).toHaveCount(0);
  const restored = await measureEntryLayout(page);
  expect(restored.scrollerHeight! - narrow.scrollerHeight!).toBeGreaterThanOrEqual(60);
  // 关闭后仍在文末，末行依旧可见（空间变大，不会反过来被裁掉）。
  expect(restored.lastLineBottom).toBeLessThanOrEqual(restored.scrollerBottom!);
});

test("E20 窄窗 760×520：入口仍保留动作与关闭，文案不横向溢出", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 520 });
  await openWorkspace(page, workspaceFixture(), `${ROOT}/notes/plain.md`);
  // 窄窗下侧栏可能是收起态（用顶栏切换钮打开抽屉），也可能已作为抽屉展开；
  // 已展开时那个位置被抽屉顶栏盖住，点了会被拦截——先按文件树是否可见判断。
  if (!(await treeRow(page, ROOT).isVisible())) {
    await page.getByTestId("title-bar-sidebar-toggle").click();
  }
  await expect(treeRow(page, ROOT)).toBeVisible();
  await expandFolder(page, `${ROOT}/notes`);
  await expandFolder(page, `${ROOT}/docs`);
  await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
  await waitForRepairToast(page, "2 个文档的 3 处链接可修复");

  const banner = page.getByTestId("link-repair-banner");
  await page.waitForTimeout(260);
  const layout = await page.evaluate(() => {
    const element = document.querySelector<HTMLElement>('[data-testid="link-repair-banner"]')!;
    const section = element.closest("section")!;
    const rect = element.getBoundingClientRect();
    const host = section.getBoundingClientRect();
    return {
      insideHost: rect.left >= host.left - 1 && rect.right <= host.right + 1,
      scrollOverflow: element.scrollWidth - element.clientWidth,
      height: rect.height,
    };
  });
  expect(layout.insideHost).toBe(true);
  expect(layout.scrollOverflow).toBeLessThanOrEqual(0);
  expect(layout.height).toBeGreaterThanOrEqual(38);
  expect(layout.height).toBeLessThanOrEqual(42);

  // 空间不足只让文案让步：动作与关闭两个按钮都必须还在。
  await expect(banner.getByTestId("link-repair-banner-action")).toBeVisible();
  await expect(banner.getByTestId("link-repair-banner-dismiss")).toBeVisible();
  const message = banner.getByTestId("link-repair-banner-message");
  await expect(message).toHaveAttribute("title", "2 个文档的 3 处链接可修复");
  // 完整文案始终在 DOM 里：视觉换成短版时走 sr-only，截断时走 title + 文本节点。
  await expect(banner).toContainText("2 个文档的 3 处链接可修复");
});

/** WCAG 2.x 相对亮度与对比度（只用于本文件的主题可读性断言）。 */
function parseRgb(value: string): [number, number, number] {
  const match = value.match(/rgba?\(([^)]+)\)/u);
  if (!match) return [0, 0, 0];
  const [r, g, b] = match[1]!.split(",").map((part) => Number.parseFloat(part));
  return [r ?? 0, g ?? 0, b ?? 0];
}

/** sRGB 单通道线性化（WCAG 2.x 定义）。 */
function srgbChannelToLinear(value: number): number {
  const scaled = value / 255;
  return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** 入口的视觉事实（颜色全部取自主题令牌，断言里不硬编码任何色值）。 */
function readEntryStyles(page: Page) {
  return page.evaluate(() => {
    const banner = document.querySelector<HTMLElement>('[data-testid="link-repair-banner"]')!;
    const message = document.querySelector<HTMLElement>(
      '[data-testid="link-repair-banner-message"]',
    )!;
    const action = document.querySelector<HTMLElement>(
      '[data-testid="link-repair-banner-action"]',
    )!;
    const root = getComputedStyle(document.documentElement);
    return {
      themeBackgroundToken: root.getPropertyValue("--theme-bg-muted").trim(),
      themePrimaryToken: root.getPropertyValue("--theme-primary").trim(),
      bannerBackground: getComputedStyle(banner).backgroundColor,
      messageColor: getComputedStyle(message).color,
      actionColor: getComputedStyle(action).color,
      messageFontSize: getComputedStyle(message).fontSize,
      borderRadius: getComputedStyle(banner).borderTopLeftRadius,
      shadows: getComputedStyle(banner).boxShadow,
      layers: banner.querySelectorAll("div, section, article").length,
    };
  });
}

const AA_BODY_TEXT_CONTRAST = 4.5;

/**
 * 宣纸（浅色）：入口用主题令牌、单层、13px 文案与主色动作都达到 AA 对比度。
 */
test("E21 宣纸主题：入口是单层浮层，13px 文案与主色动作对比度达 AA", async ({ page }) => {
  await triggerRepairEntry(page);
  await page.waitForTimeout(260);

  const styles = await readEntryStyles(page);
  // 颜色来自令牌（不是硬编码），且确实是浅色那套。
  expect(styles.themeBackgroundToken.toLowerCase()).toBe("#f3efe8");
  expect(styles.bannerBackground).toBe("rgb(243, 239, 232)");
  expect(styles.messageFontSize).toBe("13px");
  expect(styles.borderRadius).not.toBe("0px");
  // 单层：浮层内部没有第二张卡片/区域（内容 + 两个按钮而已）。
  expect(styles.layers).toBe(0);
  expect(styles.shadows).not.toBe("none");

  expect(
    contrastRatio(parseRgb(styles.messageColor), parseRgb(styles.bannerBackground)),
  ).toBeGreaterThanOrEqual(AA_BODY_TEXT_CONTRAST);
  expect(
    contrastRatio(parseRgb(styles.actionColor), parseRgb(styles.bannerBackground)),
  ).toBeGreaterThanOrEqual(AA_BODY_TEXT_CONTRAST);
});

/**
 * 炭焙（深色）：同一条入口换成深色令牌后仍然单层、对比度仍然达 AA。
 *
 * 深色走应用真实的「主题 mode=dark」启动路径（`localStorage` 持久化），
 * 而不是 `emulateMedia`：后者只改媒体查询，应用注入的主题 CSS 不会跟着换，
 * 测出来的仍是浅色令牌（本用例第一版就是这样假绿的）。
 */
test("E22 炭焙主题：入口换用深色令牌，单层与 AA 对比度不变", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("md-editor-settings", JSON.stringify({ theme: { mode: "dark" } }));
  });
  await triggerRepairEntry(page);
  await page.waitForTimeout(260);

  const styles = await readEntryStyles(page);
  await captureForDemo(page, "browser-dark-banner");
  expect(styles.themeBackgroundToken.toLowerCase()).toBe("#201d1a");
  expect(styles.bannerBackground).toBe("rgb(32, 29, 26)");
  expect(styles.messageFontSize).toBe("13px");
  expect(styles.layers).toBe(0);
  expect(styles.shadows).not.toBe("none");

  expect(
    contrastRatio(parseRgb(styles.messageColor), parseRgb(styles.bannerBackground)),
  ).toBeGreaterThanOrEqual(AA_BODY_TEXT_CONTRAST);
  expect(
    contrastRatio(parseRgb(styles.actionColor), parseRgb(styles.bannerBackground)),
  ).toBeGreaterThanOrEqual(AA_BODY_TEXT_CONTRAST);
});
