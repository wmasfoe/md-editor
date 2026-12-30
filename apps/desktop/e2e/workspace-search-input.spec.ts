import { expect, test, type Locator, type Page } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";

const ROOT = "/fixtures";
const ACTIVE = `${ROOT}/00-start.md`;
const NOTES = `${ROOT}/Notes.md`;
const SEARCH_SHORTCUT = `${MOD_KEY}+Shift+F`;

async function openWorkspace(page: Page, initialMarkdown = "# Start\n") {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(
    async ({ root, active, notes, markdown }) => {
      const app = window.__MD_EDITOR_E2E__!;
      app.setWorkspaceFiles({
        [active]: markdown,
        [notes]: "xNotesx\n",
        [`${root}/literal.md`]: "x  Notes  x\n",
      });
      await app.openFolder();
      await app.openFixture(active);
    },
    { root: ROOT, active: ACTIVE, notes: NOTES, markdown: initialMarkdown },
  );
  await expect(page.locator("aside")).toHaveAttribute("data-panel-motion", "idle");
}

async function fileState(page: Page) {
  return page.evaluate(() => {
    const { snapshot, platform } = window.__MD_EDITOR_E2E__!.getDiagnostics();
    return { path: snapshot.filePath, mutations: platform.treeMutationCounts };
  });
}

async function documentState(page: Page) {
  return page.evaluate(() => {
    const { snapshot, renderer } = window.__MD_EDITOR_E2E__!.getDiagnostics();
    return {
      markdown: renderer!.markdown,
      revision: snapshot.contentRevision,
      undo: renderer!.undoDepth,
    };
  });
}

async function pressDuringComposition(page: Page, input: Locator) {
  // Use a real shortcut during the composition lifecycle, even though Playwright cannot start an OS IME.
  await input.dispatchEvent("compositionstart", { bubbles: true, composed: true });
  await page.keyboard.press(SEARCH_SHORTCUT);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  await expect(input).toBeFocused();
  await input.dispatchEvent("compositionend", { bubbles: true, composed: true });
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

test("the workspace search shortcut leaves a table cell draft committed exactly once", async ({
  page,
}) => {
  const markdown = "Before table.\n\n| A | B |\n| --- | --- |\n| one | two |\n";
  await openWorkspace(page, markdown);
  const cell = page.locator("tbody .cm-md-table-widget__cell-editor").first();
  const search = page.getByRole("searchbox", { name: "搜索工作区" });
  await cell.click();
  await expect(cell).toBeFocused();
  const before = await documentState(page);
  await pressDuringComposition(page, cell);
  await expect(search).toHaveCount(0);
  await page.keyboard.press("End");
  await page.keyboard.type(" draft");
  await expect(cell).toHaveText("one draft");
  expect(await documentState(page)).toEqual(before);
  await page.keyboard.press(SEARCH_SHORTCUT);
  await expect(search).toBeFocused();
  await expect
    .poll(() => documentState(page))
    .toEqual({
      markdown: markdown.replace("| one |", "| one draft |"),
      revision: before.revision + 1,
      undo: before.undo + 1,
    });
});

test("workspace search leaves a Mermaid inline node draft focused and uncommitted", async ({
  page,
}) => {
  await openWorkspace(page, "# Diagram\n\n```mermaid\ngraph LR\n  A[Start] --> B[End]\n```\n");
  const block = page.locator(".cm-md-mermaid-block");
  await expect(block.locator("svg")).toBeVisible();
  await block.hover();
  await block.locator(".cm-md-mermaid-toolbar__graphical-edit").click();
  const canvas = page.locator(".md-editor-graphical-code-editor .mw-canvas");
  const nodes = canvas.locator('[data-mw-entity^="node:"]');
  await expect(nodes).toHaveCount(2);
  await canvas.dblclick({ position: { x: 6, y: 6 } });
  const input = canvas.locator(".mw-new-node__input");
  await expect(input).toBeFocused();
  const before = await documentState(page);
  await page.keyboard.type("Draft node");
  await pressDuringComposition(page, input);
  await page.keyboard.press(SEARCH_SHORTCUT);
  await expect(input).toBeFocused();
  await expect(input).toHaveText("Draft node");
  await expect(nodes).toHaveCount(2);
  await expect(page.getByRole("searchbox", { name: "搜索工作区" })).toHaveCount(0);
  expect(await documentState(page)).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(nodes).toHaveCount(2);
});

for (const { key, selector } of [
  { key: "f", selector: ".cm-search-input:not(.cm-replace-input)" },
  { key: "h", selector: ".cm-replace-input" },
]) {
  test(`document ${key === "f" ? "find" : "replace"} hands focus to workspace search without editing`, async ({
    page,
  }) => {
    await openWorkspace(page);
    const before = await documentState(page);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(2, 7));
    await page.keyboard.press(`${MOD_KEY}+${key}`);
    const panel = page.locator(".cm-search-liquid-panel");
    const input = panel.locator(selector);
    await expect(input).toBeFocused();
    await input.fill("typed in document search");
    const search = page.getByRole("searchbox", { name: "搜索工作区" });
    await pressDuringComposition(page, input);
    await expect(search).toHaveCount(0);
    await page.keyboard.press(SEARCH_SHORTCUT);
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(input).toHaveValue("typed in document search");
    expect(await documentState(page)).toEqual(before);
  });
}

test("workspace search keeps composing across document changes and reselects the query afterward", async ({
  page,
}) => {
  await openWorkspace(page);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(2, 7));
  await page.keyboard.press(SEARCH_SHORTCUT);
  const search = page.getByRole("searchbox", { name: "搜索工作区" });
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("Start");
  await search.fill("  Notes  ");
  await search.evaluate((input) => {
    input.addEventListener("keydown", (event) => {
      if (event.code === "KeyF" && event.shiftKey) {
        input.setAttribute("data-test-ime-key", `${event.isComposing}/${event.defaultPrevented}`);
      }
    });
  });
  await search.dispatchEvent("compositionstart", { bubbles: true, composed: true });
  const before = await documentState(page);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.applyExternalEdit("# Updated\n"));
  await expect
    .poll(() => documentState(page))
    .toMatchObject({ markdown: "# Updated\n", revision: before.revision + 1 });
  await expect(search).toBeFocused();
  await page.keyboard.press(SEARCH_SHORTCUT);
  await expect(search).toHaveAttribute("data-test-ime-key", "false/false");
  await expect(search).toBeFocused();
  await expect(search).toHaveJSProperty("selectionStart", 9);
  await search.dispatchEvent("compositionend", { bubbles: true, composed: true });
  await page.keyboard.press(SEARCH_SHORTCUT);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("  Notes  ");
  await expect(search).toHaveJSProperty("selectionStart", 0);
  await expect(search).toHaveJSProperty("selectionEnd", 9);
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
