import { expect, test, type Page } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";

const ROOT = "/fixtures";
const ACTIVE = `${ROOT}/00-start.md`;
const NOTES = `${ROOT}/Notes.md`;
const SEARCH_SHORTCUT = `${MOD_KEY}+Shift+F`;

async function openWorkspace(page: Page) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(
    async ({ root, active, notes }) => {
      const app = window.__MD_EDITOR_E2E__!;
      app.setWorkspaceFiles({
        [active]: "# Start\n",
        [notes]: "xNotesx\n",
        [`${root}/literal.md`]: "x  Notes  x\n",
      });
      await app.openFolder();
      await app.openFixture(active);
    },
    { root: ROOT, active: ACTIVE, notes: NOTES },
  );
  await expect(page.locator("aside")).toHaveAttribute("data-panel-motion", "idle");
}

async function fileState(page: Page) {
  return page.evaluate(() => {
    const { snapshot, platform } = window.__MD_EDITOR_E2E__!.getDiagnostics();
    return { path: snapshot.filePath, mutations: platform.treeMutationCounts };
  });
}

test("workspace search keeps file tree create and rename drafts in their inputs", async ({
  page,
}) => {
  await openWorkspace(page);
  const input = page.locator("[data-file-tree-inline-input]");
  const search = page.getByRole("searchbox", { name: "搜索工作区" });
  const before = await fileState(page);
  for (const action of ["create", "rename"]) {
    if (action === "create") {
      await page.getByTestId("file-tree-new-file").click();
    } else {
      await page.locator(`[data-file-tree-node="${NOTES}"]`).click({ button: "right" });
      await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
    }
    await expect(input).toBeFocused();
    await input.fill("unfinished");
    await page.keyboard.press(SEARCH_SHORTCUT);
    // Opening the sidebar search would move focus on its next animation frame and commit on blur.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    await expect(search).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("unfinished");
    expect(await fileState(page)).toEqual(before);
    await page.keyboard.press("Escape");
    await expect(input).toHaveCount(0);
  }

  await page.locator(".cm-content").focus();
  await page.keyboard.press(SEARCH_SHORTCUT);
  await expect(search).toBeFocused();
  expect(await fileState(page)).toEqual(before);
});

test("result arrows leave an inline rename focused and Escape cancels it", async ({ page }) => {
  await openWorkspace(page);
  const search = page.getByRole("searchbox", { name: "搜索工作区" });
  await page.locator(".cm-content").focus();
  await page.keyboard.press(SEARCH_SHORTCUT);
  await search.fill("notes");
  const result = page.locator(`button[data-search-path="${NOTES}"]`);
  const fileHeader = page.getByRole("button", { name: "文件名 1", exact: true });
  await fileHeader.focus();
  await page.keyboard.press("ArrowDown");
  await expect(result).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(fileHeader).toBeFocused();

  await result.click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
  const input = page.getByRole("textbox", { name: "重命名 Notes.md" });
  await expect(input).toBeFocused();
  await input.fill("unfinished.md");
  const before = await fileState(page);
  for (const key of ["ArrowUp", "ArrowDown", SEARCH_SHORTCUT]) {
    await page.keyboard.press(key);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("unfinished.md");
  }
  await page.keyboard.press("Escape");
  await expect(result).toBeFocused();
  await expect(input).toHaveCount(0);
  expect(await fileState(page)).toEqual(before);
});

test("only filename results trim spaces, with or without case sensitivity", async ({ page }) => {
  await openWorkspace(page);
  await page.getByRole("button", { name: "搜索文件", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "搜索工作区" });
  const filename = page.locator(`button[data-search-path="${NOTES}"]`);
  const match = page.getByRole("button", { name: /xNotesx/ });
  const literalMatch = page.getByRole("button", { name: /x\s+Notes\s+x/u });
  await search.fill("Notes");
  await expect(match).toBeVisible();
  await search.fill("  notes  ");
  await expect(filename).toBeVisible();
  await expect(literalMatch).toBeVisible();
  await expect(match).toHaveCount(0);
  await page.getByRole("button", { name: "区分大小写" }).click();
  await expect(filename).toHaveCount(0);
  await search.fill("  Notes  ");
  await expect(filename).toBeVisible();
  await expect(search).toHaveValue("  Notes  ");
  await expect(literalMatch).toBeVisible();
  await expect(match).toHaveCount(0);
  await search.fill("   ");
  await expect(filename).toHaveCount(0);
});

test("the return label distinguishes duplicate filenames while the query changes", async ({
  page,
}) => {
  await openWorkspace(page);
  await page.evaluate(async (root) => {
    const app = window.__MD_EDITOR_E2E__!;
    const origin = `${root}/writing/shared.md`;
    app.setWorkspaceFiles({
      [origin]: "# Draft\n",
      [`${root}/archive/shared.md`]: "# Archived\n",
      [`${root}/target.md`]: "target needle\n",
    });
    await app.refreshFolder();
    await app.openFixture(origin);
  }, ROOT);
  await page.locator(".cm-content").focus();
  await page.keyboard.press(SEARCH_SHORTCUT);
  const search = page.getByRole("searchbox", { name: "搜索工作区" });
  await search.fill("needle");
  const back = page.getByRole("button", { name: /返回原文，writing\/shared\.md/u });
  await expect(back).toHaveCount(0);
  await page.getByRole("button", { name: /target needle/ }).click();
  await expect(back).toBeVisible();
  await search.fill("target");
  await expect(back).toBeVisible();
});
