import { expect, test, type Page } from "@playwright/test";
import { MOD_KEY, loadDoc, openFullApp as openApp, readDoc } from "./editor-e2e-helpers";

/**
 * 中文排版规范化：真实 desktop app 的正常路径（命令面板 → 预览 diff → 应用）。
 *
 * 这里验证的是「按钮后面的整条链」：命令注册 → 宿主 action → 编辑器端口计划（含受保护范围）
 * → 预览对话框 → 确认后的单事务落地 → 一次撤销可全回退。
 * 规则本身（Han/Latin 间距、标点半角/全角、受保护 range）由 editor 包的单测覆盖。
 */

const DOC = "中文English混排,测试\n\n`中文code`保持原样\n";

async function selectDocument(page: Page, length = DOC.length) {
  await page.evaluate((to) => window.__MD_EDITOR_E2E__!.setSelection(0, to), length);
}

/**
 * 命令面板执行（本地版本，不共用 `runCommand`）。
 *
 * 共用的 `runCommand` 以「没有 role=dialog」自证面板关闭；本功能的**正常路径**恰好会立刻
 * 打开预览对话框，那条断言会把新对话框当成面板没关。这里改为等搜索框消失。
 */
async function runPaletteCommand(page: Page, query: string): Promise<void> {
  await page.keyboard.press(`${MOD_KEY}+k`);
  const search = page.getByLabel(/命令搜索|Command search/);
  await expect(search).toBeVisible();
  await search.fill(query);
  await page.keyboard.press("Enter");
  await expect(search).toBeHidden();
}

test.describe("中文排版规范化（真实 desktop app · 命令面板路径）", () => {
  test("E01：命令面板可搜到命令，预览 diff 后一次应用完成全部调整", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, DOC);
    await selectDocument(page);

    // 正常 UI 入口：Cmd/Ctrl+K 命令面板，用中文关键词搜到命令（本地化标题来自 i18n）。
    await runPaletteCommand(page, "排版");

    const dialog = page.getByTestId("cjk-typography-dialog");
    await expect(dialog).toBeVisible();
    // 预览必须先给出 before/after 差异，而不是直接改文档。
    await expect(dialog.locator("[data-diff-kind=removed]")).toContainText("中文English混排,测试");
    await expect(dialog.locator("[data-diff-kind=added]")).toContainText("中文 English 混排，测试");
    expect(await readDoc(page), "确认前文档必须没变").toBe(DOC);

    await page.getByTestId("cjk-typography-apply").click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => readDoc(page)).toBe("中文 English 混排，测试\n\n`中文code`保持原样\n");

    // 单事务：一次撤销回到排版前的全文（含选区内的所有改动）。
    // 修饰键：macOS 走 Meta/⌘，Linux/Windows 走 Control，否则 Linux CI 上这个撤销不会发生。
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => readDoc(page)).toBe(DOC);
  });

  test("E02：预览期间文档变了，确认时拒绝落地（过期预览）", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, DOC);
    await selectDocument(page);
    await runPaletteCommand(page, "排版");
    await expect(page.getByTestId("cjk-typography-dialog")).toBeVisible();

    // 预览打开期间替换文档：旧偏移/旧原文不再可信。
    const changed = "已被替换的中文English文本\n";
    await loadDoc(page, changed);

    await page.getByTestId("cjk-typography-apply").click();
    await expect(page.getByTestId("cjk-typography-dialog")).toBeHidden();
    // 过期预览不落地：文档保持替换后的样子，并给出本地化提示。
    expect(await readDoc(page)).toBe(changed);
    await expect(page.getByRole("alert")).toContainText("文档或选区已改变");
  });

  test("E03：空选区给出提示而不是猜一个目标范围", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, DOC);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(2, 2));

    await runPaletteCommand(page, "排版");
    await expect(page.getByTestId("cjk-typography-dialog")).toBeHidden();
    await expect(page.getByRole("alert")).toContainText("请先选中要排版的文字");
  });
});
