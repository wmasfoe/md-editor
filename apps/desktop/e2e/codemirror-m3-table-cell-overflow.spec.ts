import { expect, test, type Page } from "@playwright/test";

/**
 * GFM 正文行超出表头列数（GFM §4.10 / 例 204）的真实浏览器验收。
 *
 * WYSIWYG 网格只呈现表头定义的列，但额外格是用户源码，载入/切换源码/保存/
 * 编辑可见格/结构列操作/撤销重做都必须逐字节保留（含前后空白、转义竖线与
 * 有无收尾竖线）。普通表格操作与单元格 Shift+Enter 保持既有行为。
 */

const FILE = "/fixtures/table-cell-overflow.md";

/** 表头/分隔行 2 列；第 1 正文行带 1 个额外格（转义竖线 + 尾部空白/收尾竖线）；第 2 正文行短行。 */
const SOURCE = [
  "| abc | def |",
  "| --- | --- |",
  "| two | three | overflow \\| x  |  ",
  "| only |",
  "",
  "Tail paragraph.",
  "",
].join("\n");

const HIDDEN_TAIL = " overflow \\| x  |  ";

const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";
const UNDO_KEY = `${MOD_KEY}+z`;
const LINE_END_KEY = process.platform === "darwin" ? "Meta+ArrowRight" : "End";
const REDO_KEY = `Shift+${MOD_KEY}+z`;

async function grantClipboard(page: Page): Promise<void> {
  const browserName = page.context().browser()?.browserType().name();
  const permissions =
    browserName === "chromium" ? ["clipboard-read", "clipboard-write"] : ["clipboard-read"];
  await page.context().grantPermissions(permissions, {
    origin: new URL(page.url()).origin,
  });
}

async function loadDoc(page: Page, markdown: string): Promise<void> {
  await page.evaluate(
    (source) => window.__MD_EDITOR_E2E__!.replaceDocument(source, "/fixtures/table.md"),
    markdown,
  );
  await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(markdown);
  await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);
}

async function diagnostics(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics());
}

async function currentMarkdown(page: Page): Promise<string> {
  return (await diagnostics(page)).renderer?.markdown ?? "";
}

function bodyCell(page: Page, rowIndex: number, colIndex: number) {
  return page.locator(
    `.cm-md-table-widget__cell[data-row-kind="body"][data-row-index="${rowIndex}"][data-col-index="${colIndex}"]`,
  );
}

function headerCell(page: Page, colIndex: number) {
  return page.locator(
    `.cm-md-table-widget__cell[data-row-kind="header"][data-col-index="${colIndex}"]`,
  );
}

async function activeCellInfo(page: Page) {
  return page.evaluate(() => {
    const active = document.activeElement;
    const cell = active?.closest?.(".cm-md-table-widget__cell");
    if (!cell) return null;
    return {
      rowKind: (cell as HTMLElement).dataset.rowKind,
      rowIndex: Number((cell as HTMLElement).dataset.rowIndex),
      colIndex: Number((cell as HTMLElement).dataset.colIndex),
      className: cell.className,
    };
  });
}

async function openWorkspaceFile(page: Page, path: string, markdown: string): Promise<void> {
  await page.evaluate(
    async ({ files, target }) => {
      const editor = window.__MD_EDITOR_E2E__!;
      editor.setWorkspaceFiles(files);
      await editor.openFolder();
      await editor.openFixture(target);
    },
    { files: { [path]: markdown }, target: path },
  );
  await expect.poll(async () => (await diagnostics(page)).snapshot.filePath).toBe(path);
}

test.describe("GFM 表格正文额外格（DOM 限制 + 源码逐字保留）", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 15_000 });
    await grantClipboard(page);
  });

  test("网格、短行空位、可见格编辑与 Tab/Shift+Tab 只在表头列数内", async ({ page }) => {
    await loadDoc(page, SOURCE);

    const table = page.locator(".cm-md-table-widget");
    await expect(table.locator("thead th")).toHaveCount(2);
    await expect(table.locator("tbody tr")).toHaveCount(2);
    for (const row of await table.locator("tbody tr").all()) {
      await expect(row.locator("td")).toHaveCount(2);
    }
    await expect(table).not.toContainText("overflow");
    await expect
      .poll(async () =>
        page
          .locator(".cm-md-table-widget tbody .cm-md-table-widget__cell-editor")
          .allTextContents(),
      )
      .toEqual(["two", "three", "only", ""]);

    // 真实编辑可见格：编码/提交只改该格，额外格尾部逐字保留。
    const first = bodyCell(page, 0, 0);
    await first.locator(".cm-md-table-widget__cell-editor").click();
    await page.keyboard.press(LINE_END_KEY);
    await page.keyboard.type("!");
    await page.keyboard.press("Tab");
    await expect
      .poll(async () => currentMarkdown(page))
      .toBe(SOURCE.replace("| two | three |", "| two! | three |"));
    expect(await currentMarkdown(page)).toContain(HIDDEN_TAIL);
    expect(await activeCellInfo(page)).toMatchObject({
      rowKind: "body",
      rowIndex: 0,
      colIndex: 1,
    });

    // 单元格 Shift+Enter 仍是格内视觉换行，不引入真实换行/额外列。
    await page.keyboard.press(LINE_END_KEY);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("line2");
    await page.keyboard.press("Tab");
    await expect
      .poll(async () => currentMarkdown(page))
      .toBe(SOURCE.replace("| two | three |", "| two! | three<br>line2 |"));
    expect(await currentMarkdown(page)).toContain(HIDDEN_TAIL);
    expect(await activeCellInfo(page)).toMatchObject({
      rowKind: "body",
      rowIndex: 1,
      colIndex: 0,
    });

    // Shift+Tab 回到上一可见格；表头末列 Tab 进入正文首列，不落到隐藏额外格。
    await page.keyboard.press("Shift+Tab");
    expect(await activeCellInfo(page)).toMatchObject({
      rowKind: "body",
      rowIndex: 0,
      colIndex: 1,
    });
    await headerCell(page, 1).locator(".cm-md-table-widget__cell-editor").click();
    await page.keyboard.press("Tab");
    expect(await activeCellInfo(page)).toMatchObject({
      rowKind: "body",
      rowIndex: 0,
      colIndex: 0,
    });
    await expect(table.locator("tbody tr").first().locator("td")).toHaveCount(2);
  });

  test("Tab 边界：末行末可见列新增行只含可见列，旧额外格保持隐藏且原字节不变", async ({ page }) => {
    await loadDoc(page, SOURCE);
    const table = page.locator(".cm-md-table-widget");

    await bodyCell(page, 1, 1).locator(".cm-md-table-widget__cell-editor").click();
    await page.keyboard.press("Tab");

    const expected = SOURCE.replace("| only |\n", "| only |\n|  |  |\n");
    await expect.poll(async () => currentMarkdown(page)).toBe(expected);
    expect(await currentMarkdown(page)).toContain(HIDDEN_TAIL);
    await expect(table.locator("tbody tr")).toHaveCount(3);
    await expect(table.locator("tbody tr").nth(2).locator("td")).toHaveCount(2);
    await expect
      .poll(async () => activeCellInfo(page))
      .toMatchObject({ rowKind: "body", rowIndex: 2, colIndex: 0 });
  });

  test("拖选与复制只覆盖可见列，复制 TSV 不含额外格且不改源码", async ({ page }) => {
    await loadDoc(page, SOURCE);
    const start = await headerCell(page, 0).boundingBox();
    const end = await bodyCell(page, 1, 1).boundingBox();
    expect(start).not.toBeNull();
    expect(end).not.toBeNull();
    await page.mouse.move(start!.x + start!.width / 2, start!.y + start!.height / 2);
    await page.mouse.down();
    await page.mouse.move(end!.x + end!.width / 2, end!.y + end!.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator(".cm-md-table-widget__cell--range-selected")).toHaveCount(6);
    await page.keyboard.press(`${MOD_KEY}+c`);
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("abc\tdef\ntwo\tthree\nonly\t");
    expect(await currentMarkdown(page)).toBe(SOURCE);
  });

  test("源码切换往返保留额外格原文；保存（含未失焦编辑与 Shift+Enter）后重开一致", async ({
    page,
  }) => {
    await openWorkspaceFile(page, FILE, SOURCE);

    // 载入后直接查看源码：额外格原字节（转义竖线/尾部空白）必须仍在。
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
    await expect
      .poll(async () => await page.locator(".cm-content").innerText())
      .toContain("| two | three | overflow \\| x  |  ");
    expect(await currentMarkdown(page)).toBe(SOURCE);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
    await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);
    await expect(page.locator(".cm-md-table-widget")).not.toContainText("overflow");
    expect(await currentMarkdown(page)).toBe(SOURCE);

    // 编辑可见格并 Shift+Enter 后保持单元格未失焦，直接保存：必须先 flush 再写盘。
    const editor = bodyCell(page, 0, 1).locator(".cm-md-table-widget__cell-editor");
    await editor.click();
    await page.keyboard.press(LINE_END_KEY);
    await page.keyboard.type("A");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("B");
    const expected = SOURCE.replace("| two | three |", "| two | threeA<br>B |");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
    await expect
      .poll(async () =>
        page.evaluate((path) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(path), FILE),
      )
      .toBe(expected);
    expect(expected).toContain(HIDDEN_TAIL);

    // 源码模式可见完整原行（含额外格），切回 WYSIWYG 后网格仍只有两列。
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
    await expect
      .poll(async () => await page.locator(".cm-content").innerText())
      .toContain("| two | threeA<br>B | overflow \\| x  |  ");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
    await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);
    await expect(page.locator(".cm-md-table-widget thead th")).toHaveCount(2);
    await expect(page.locator(".cm-md-table-widget")).not.toContainText("overflow");

    // 新建文档后重新打开磁盘文件：读回内容与 DOM 仍一致。
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.createNewDocument());
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), FILE);
    await expect.poll(async () => currentMarkdown(page)).toBe(expected);
    await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);
    await expect(page.locator(".cm-md-table-widget thead th")).toHaveCount(2);
    await expect(page.locator(".cm-md-table-widget tbody tr").first().locator("td")).toHaveCount(2);
    await expect(page.locator(".cm-md-table-widget tbody tr").first()).toContainText("threeA");
    await expect(page.locator(".cm-md-table-widget")).not.toContainText("overflow");
  });

  test("插列/删列/末列保护/撤销重做：只改可见列，额外格原字节始终隐藏保留", async ({ page }) => {
    await loadDoc(page, SOURCE);
    const table = page.locator(".cm-md-table-widget");

    // 在最后一列右侧插入列：新列成为可见第 3 列，原额外格仍在其后隐藏。
    await table.hover();
    await page.locator("[data-table-toggle='col']").nth(1).click();
    await page.locator("[data-table-action='insert-col-right']").click();
    const inserted = SOURCE.replace(
      "| abc | def |\n| --- | --- |\n| two | three |",
      "| abc | def |  |\n| --- | --- | --- |\n| two | three |  |",
    ).replace("| only |", "| only |  |  |");
    await expect.poll(async () => currentMarkdown(page)).toBe(inserted);
    expect(inserted).toContain(HIDDEN_TAIL);
    await expect(table.locator("thead th")).toHaveCount(3);
    await expect(table.locator("tbody tr").first().locator("td")).toHaveCount(3);
    await expect(table).not.toContainText("overflow");

    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(async () => currentMarkdown(page)).toBe(SOURCE);
    await expect(table.locator("thead th")).toHaveCount(2);
    await expect(table.locator("tbody tr").first().locator("td")).toHaveCount(2);
    await expect(table).not.toContainText("overflow");

    await page.locator(".cm-content").press(REDO_KEY);
    await expect.poll(async () => currentMarkdown(page)).toBe(inserted);

    // 重新载入原始文档，删除第一列：原额外格随行左移后仍在新的可见列之外。
    await loadDoc(page, SOURCE);
    await table.hover();
    await page.locator("[data-table-toggle='col']").first().click();
    await page.locator("[data-table-action='delete-col']").click();
    const deleted = [
      "| def |",
      "| --- |",
      "| three | overflow \\| x  |  ",
      "|  |",
      "",
      "Tail paragraph.",
      "",
    ].join("\n");
    await expect.poll(async () => currentMarkdown(page)).toBe(deleted);
    expect(deleted).toContain(HIDDEN_TAIL);
    await expect(table.locator("thead th")).toHaveCount(1);
    await expect(table.locator("tbody tr").first().locator("td")).toHaveCount(1);
    await expect(table).not.toContainText("overflow");

    // 只剩 1 个可见列：再次删除必须被拒绝且源码逐字不变。
    await table.hover();
    await page.locator("[data-table-toggle='col']").first().click();
    await page.locator("[data-table-action='delete-col']").click();
    await expect.poll(async () => currentMarkdown(page)).toBe(deleted);
    await expect(table.locator("thead th")).toHaveCount(1);

    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(async () => currentMarkdown(page)).toBe(SOURCE);
    expect(await currentMarkdown(page)).toContain(HIDDEN_TAIL);
  });

  test("行操作与对齐切换：插行保留额外格行原字节；删行整行删除可一次撤销；改对齐不动正文额外格", async ({
    page,
  }) => {
    await loadDoc(page, SOURCE);
    const table = page.locator(".cm-md-table-widget");

    // 在上面插入行：新行只有可见列；含额外格的既有行逐字不变。
    await table.hover();
    await page.locator("[data-table-toggle='row']").first().click();
    await page.locator("[data-table-action='insert-row-above']").click();
    const withRow = SOURCE.replace(
      "| --- | --- |\n| two | three |",
      "| --- | --- |\n|  |  |\n| two | three |",
    );
    await expect.poll(async () => currentMarkdown(page)).toBe(withRow);
    expect(withRow).toContain(HIDDEN_TAIL);
    await expect(table.locator("tbody tr")).toHaveCount(3);

    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(async () => currentMarkdown(page)).toBe(SOURCE);

    // 删除含额外格的正文行：按现有语义删整条源行（含额外格）。
    await table.hover();
    await page.locator("[data-table-toggle='row']").first().click();
    await page.locator("[data-table-action='delete-row']").click();
    const rowDeleted = SOURCE.replace("| two | three | overflow \\| x  |  \n", "");
    await expect.poll(async () => currentMarkdown(page)).toBe(rowDeleted);
    await expect(table.locator("tbody tr")).toHaveCount(1);
    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(async () => currentMarkdown(page)).toBe(SOURCE);
    await expect(table.locator("tbody tr")).toHaveCount(2);

    // 对齐切换只重写分隔行；正文额外格逐字不变且不显示。
    await table.hover();
    await page.locator("[data-table-toggle='col']").first().click();
    await page.locator("[data-table-action='align-center']").click();
    const aligned = SOURCE.replace("| --- | --- |", "| :---: | --- |");
    await expect.poll(async () => currentMarkdown(page)).toBe(aligned);
    expect(aligned).toContain(HIDDEN_TAIL);
    await expect(table).not.toContainText("overflow");
  });
});
