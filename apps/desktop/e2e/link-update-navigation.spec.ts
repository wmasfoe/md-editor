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

/** 无障碍展开态在 treeitem 外层（行命中区只放视觉与 data-file-tree-node）。 */
function treeItem(page: Page, path: string) {
  return page.locator(`[data-file-tree-item="${path}"]`);
}

/** 展开文件夹（默认只展开根与当前文档的祖先目录）。 */
async function expandFolder(page: Page, path: string): Promise<void> {
  const item = treeItem(page, path);
  const row = treeRow(page, path);
  await expect(row).toBeVisible();
  if ((await item.getAttribute("aria-expanded")) === "false") {
    await row.click();
  }
  await expect(item).toHaveAttribute("aria-expanded", "true");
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

/** 从提示打开清单（提示只停留 3.4s，必须紧接着点击）。 */
async function openRepairDialog(page: Page) {
  const toast = repairToast(page);
  await toast.getByRole("button", { name: "查看并修复链接" }).click();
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

  // 用户直接关掉提示（点提示本体，不点动作）。
  await repairToast(page).click();
  await expect(repairToast(page)).toHaveCount(0);

  expect(await persisted(page, `${ROOT}/notes/a.md`)).toBe(originalA);
  await expect(page.locator("[data-link-update-dialog]")).toHaveCount(0);

  // 文件树仍然可用（折叠/展开没有被拖拽尾巴吃掉点击）。
  // 松手后 250ms 内的 click 属于拖拽尾巴，会被产品主动吃掉：先等这个窗口过去。
  await page.waitForTimeout(300);
  await treeRow(page, `${ROOT}/notes`).click();
  await expect(treeItem(page, `${ROOT}/notes`)).toHaveAttribute("aria-expanded", "false");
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
  await page.getByRole("menuitem", { name: "重命名" }).click();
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

for (const colorScheme of ["light", "dark"] as const) {
  test(`removes pending link reminders without writes in ${colorScheme}`, async ({
    page,
  }, testInfo) => {
    const source = `${ROOT}/notes/a.md`;
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 960, height: 520 });
    await openWorkspace(page, workspaceFixture(), source);
    await expandFolder(page, `${ROOT}/notes`);
    await expandFolder(page, `${ROOT}/docs`);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("file.lockEditing"));
    await expect(page.locator(".cm-content")).toHaveAttribute("aria-readonly", "true");
    await dragTreeNode(page, `${ROOT}/notes/b.md`, `${ROOT}/docs`);
    await waitForRepairToast(page, "2 个文档的 3 处链接可修复");
    await applyRepair(page, await openRepairDialog(page));
    await page.setViewportSize({ width: 760, height: 520 });
    await expect(page.locator("[data-sidebar-surface]")).toHaveAttribute("aria-hidden", "true");
    await expect(page.locator("[data-sidebar-surface]")).toHaveAttribute(
      "data-panel-motion",
      "idle",
    );
    if (testInfo.repeatEachIndex > 0) await page.setViewportSize({ width: 1280, height: 720 });
    const more = page.getByRole("button", { name: "更多操作" });
    await more.click();
    await page.getByRole("menuitem", { name: "查看待重试的链接修复" }).click();
    const dialog = page.locator("[data-link-update-dialog]");
    const entry = dialog.getByRole("button", { name: "从重试列表移除…" });
    const checks = dialog.getByRole("checkbox");
    const remove = dialog.getByRole("button", { name: /^移除 \d+ 项$/u });
    const original = await snapshot(page);
    const disk = await persisted(page, source);
    await expect(checks).toHaveCount(2);
    await checks.first().click();
    await expect(checks.first()).not.toBeChecked();
    expect(await dialog.evaluate((panel) => panel.scrollWidth - panel.clientWidth)).toBe(0);
    await entry.click();
    await expect(checks.first()).toBeFocused();
    await expect(dialog.locator("input:checked")).toHaveCount(0);
    await expect(remove).toBeDisabled();
    await page.keyboard.press("Enter");
    await expect(checks).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(entry).toBeFocused();
    await expect(checks.first()).not.toBeChecked();
    await expect(checks.last()).toBeChecked();
    await page.keyboard.press("Enter");
    await expect(checks.first()).toBeFocused();
    await page.keyboard.press("Space");
    await expect(remove).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath(`retry-removal-${colorScheme}.png`) });
    await remove.dblclick();
    await expect(checks).toHaveCount(1);
    await expect(checks.first()).toBeFocused();
    await expect(checks.first()).not.toBeChecked();
    await page.screenshot({ path: testInfo.outputPath(`retry-removal-focus-${colorScheme}.png`) });
    await page.keyboard.press("Space");
    await expect(checks.first()).toBeChecked();
    await remove.click();
    await expect(dialog).toHaveCount(0);
    await expect(more).toBeFocused();
    expect(await snapshot(page)).toMatchObject({
      markdown: original.markdown,
      contentRevision: original.contentRevision,
      stateRevision: original.stateRevision,
    });
    expect(await persisted(page, source)).toBe(disk);
    await more.click();
    await expect(page.getByRole("menuitem", { name: "查看待重试的链接修复" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "撤销最近一次链接修复" })).toBeVisible();
  });
}
