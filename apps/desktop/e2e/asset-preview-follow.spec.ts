import { expect, test, type Locator, type Page } from "@playwright/test";
import { openFullApp } from "./editor-e2e-helpers";

/**
 * 资源预览跟随文件树变更（改名 / 移动 / 删除）的验收。
 *
 * 缺口（本次修复前）：预览状态是 `openedAsset = { name, path }` 的快照，文件树改名/移动/删除后
 * 只有**打开的 Markdown 文档**会跟随（`resolveOpenDocumentMutation`），预览仍指向旧路径——
 * 旧文件已经不存在，预览变成坏图；删除时更会留下一个指向空文件的空面板。
 *
 * 与 `link-update-navigation.spec.ts` 共用同一套 e2e 桥与内存夹具，但关注点不同：
 * 那边验的是「引用改写」，这边验的是「预览跟随」，两者互不依赖。
 *
 * 覆盖边界：这里只覆盖「文件自己被改名」与「文件自己被删除」两条。
 * 「父目录改名 / 拖拽移动后预览跟随」不在这里验：e2e 夹具的 `renameMarkdownTreeItem` /
 * `deleteMarkdownTreeItem` 只动自己那一条路径（只有 `moveMarkdownTreeItem` 递归子项），
 * 照着表格补一条父目录改名的 e2e 会直接通过、什么都没验。那两条由
 * `tests/file-tree-mutations.test.ts` 的纯函数单测守住（父目录改名 / 移动各一条）。
 */

const ROOT = "/fixtures";
const IMAGE_PATH = `${ROOT}/assets/img.png`;
const RENAMED_IMAGE_PATH = `${ROOT}/assets/cover.png`;

function workspaceFixture(): Record<string, string> {
  return {
    [`${ROOT}/notes/a.md`]: "# A\n\n![cover](../assets/img.png)\n",
    [`${ROOT}/notes/plain.md`]: "# Plain\n",
    [IMAGE_PATH]: "",
  };
}

/**
 * 浏览器态 e2e 没有真实文件系统：`toAssetUrl` 在非 Tauri 下原样返回路径，
 * 夹具图片对应的 URL 会落到 dev server 的 SPA 回退页上，`<img>` 必然解码失败。
 * 这里用一张真实的 1×1 PNG 顶替，让图片真的渲染出来——只有解码成功，
 * 断言 `src` 才证明「预览指向新路径的图片」，而不是只看到一个错误态。
 */
async function serveFixtureImages(page: Page): Promise<void> {
  const onePixelPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
    "base64",
  );
  await page.route("**/fixtures/assets/*.png", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: onePixelPng }),
  );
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
  await expect
    .poll(() => page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath))
    .toBe(openPath);
  await expect(treeRow(page, ROOT)).toBeVisible();
}

function treeRow(page: Page, path: string): Locator {
  return page.locator(`[data-file-tree-node="${path}"]`);
}

/** 无障碍展开态在 treeitem 外层（行命中区只放视觉与 data-file-tree-node）。 */
function treeItem(page: Page, path: string): Locator {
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

/** 资源预览面板（标题栏 + 图片）：整块作为断言范围，避免与文件树里的同名文本混淆。 */
function assetPreview(page: Page): Locator {
  return page.getByTestId("asset-preview");
}

/** 走产品唯一的改名入口：右键 → 重命名 → 行内输入框（预填完整文件名，只选中主干）。 */
async function renameTreeItem(page: Page, path: string, stem: string): Promise<void> {
  await treeRow(page, path).click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  const nameInput = page.locator('input[type="text"]');
  await expect(nameInput).toHaveValue(path.slice(path.lastIndexOf("/") + 1));
  await page.keyboard.type(stem);
  await page.keyboard.press("Enter");
}

test("E17 改名被预览的图片：预览跟到新路径，标题与图片都指向新文件名", async ({ page }) => {
  await serveFixtureImages(page);
  await openWorkspace(page, workspaceFixture(), `${ROOT}/notes/plain.md`);
  await expandFolder(page, `${ROOT}/assets`);

  await treeRow(page, IMAGE_PATH).click();
  const preview = assetPreview(page);
  await expect(preview).toBeVisible();
  await expect(preview.getByRole("img")).toHaveAttribute("src", IMAGE_PATH);
  await expect(preview.getByTitle(IMAGE_PATH)).toHaveText("img.png");

  await renameTreeItem(page, IMAGE_PATH, "cover");

  await expect(treeRow(page, RENAMED_IMAGE_PATH)).toBeVisible();
  await expect(treeRow(page, IMAGE_PATH)).toHaveCount(0);

  // 1) 标题同步为新文件名，地址属性是新路径。
  await expect(preview.getByTitle(RENAMED_IMAGE_PATH)).toHaveText("cover.png");
  await expect(preview.getByTitle(IMAGE_PATH)).toHaveCount(0);
  // 2) 图片按新路径重新取地址，并且真的解码成功（不是停留在加载失败态）。
  await expect(preview.getByRole("img")).toHaveAttribute("src", RENAMED_IMAGE_PATH);
  await expect
    .poll(() =>
      preview
        .getByRole("img")
        .evaluate((image: HTMLImageElement) => image.naturalWidth)
        .catch(() => 0),
    )
    .toBeGreaterThan(0);
  // 3) 旧路径不再被任何元素引用。
  await expect(page.locator(`img[src="${IMAGE_PATH}"]`)).toHaveCount(0);
});

test("E18 删除被预览的图片：预览关闭，回到文档而不是留下空面板", async ({ page }) => {
  await serveFixtureImages(page);
  await openWorkspace(page, workspaceFixture(), `${ROOT}/notes/plain.md`);
  await expandFolder(page, `${ROOT}/assets`);

  await treeRow(page, IMAGE_PATH).click();
  const preview = assetPreview(page);
  await expect(preview).toBeVisible();
  // 预览覆盖编辑器期间编辑器不可见（同一套「覆盖不卸载」语义）。
  await expect(page.locator(".cm-editor")).toBeHidden();

  await treeRow(page, IMAGE_PATH).click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除" }).click();
  // 确认弹窗的根节点是无尺寸的定位壳（可见的是里面的面板），断言标题而不是容器。
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toBeVisible();
  await dialog.getByRole("button", { name: "删除" }).click();

  await expect(treeRow(page, IMAGE_PATH)).toHaveCount(0);
  // 预览关闭：面板整体消失，编辑器重新可见。
  await expect(assetPreview(page)).toHaveCount(0);
  await expect(page.locator(".cm-editor")).toBeVisible();
});
