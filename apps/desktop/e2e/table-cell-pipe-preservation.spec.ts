import { expect, test, type Locator, type Page } from "@playwright/test";
import { renderFragmentHtml } from "@md-editor/compiler";

/**
 * GFM 表格单元格竖线转义保真（Chromium + WebKit 真实键盘 + 桌面 E2E 文件桥）。
 *
 * 复现：首格末尾输入 `a|b`，Tab 到次格末尾输入 `变`，Cmd+S；
 * 以及已有源码首格为 `甲a\|b`、仅修改次格后保存。
 * 修复前两种路径都会在提交整行时对既有 `\|` 再次转义为 `\\|`，导致 GFM 把竖线当列分隔符，
 * 首格丢字、次格源码重复。此 spec 同时锁定：切源码复制、重开再改、同格再改、粘贴、撤销、
 * 普通对照、有无外侧竖线、短行/多列、连续反斜杠、行内代码与内联 `<br>`。
 */
const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";
const SAVE_KEY = `${MOD_KEY}+s`;
const COPY_KEY = `${MOD_KEY}+c`;
const UNDO_KEY = `${MOD_KEY}+z`;
const SELECT_ALL_KEY = `${MOD_KEY}+a`;
const PASTE_KEY = `${MOD_KEY}+v`;

function cellEditor(
  page: Page,
  rowKind: "header" | "body",
  rowIndex: number,
  colIndex: number,
): Locator {
  const tag = rowKind === "header" ? "th" : "td";
  return page.locator(
    `${tag}[data-row-kind="${rowKind}"][data-row-index="${rowIndex}"][data-col-index="${colIndex}"] .cm-md-table-widget__cell-editor`,
  );
}

async function readDoc(page: Page): Promise<string> {
  return page.evaluate(() => {
    const diag = window.__MD_EDITOR_E2E__!.getDiagnostics();
    return diag.renderer?.markdown ?? diag.snapshot.markdown ?? "";
  });
}

async function loadDocument(page: Page, markdown: string, path: string): Promise<void> {
  await page.evaluate(
    ([source, filePath]) => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.setWorkspaceFiles({ [filePath as string]: source as string });
      bridge.replaceDocument(source as string, filePath as string, "wysiwyg");
    },
    [markdown, path] as const,
  );
  await expect.poll(() => readDoc(page)).toBe(markdown);
  await expect(page.locator("table.cm-md-table-widget__grid")).toHaveCount(1);
}

async function caretToCellEnd(editor: Locator): Promise<void> {
  await editor.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    (element as HTMLElement).focus();
  });
}

async function appendCellText(page: Page, editor: Locator, text: string): Promise<void> {
  await editor.click();
  await caretToCellEnd(editor);
  await page.keyboard.type(text);
}

async function activeCellInfo(page: Page) {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    const cell = active?.closest?.(".cm-md-table-widget__cell") as HTMLElement | null;
    const selection = document.getSelection();
    let caretTextBefore = -1;
    if (active && selection && selection.rangeCount > 0 && selection.anchorNode) {
      const range = document.createRange();
      range.selectNodeContents(active);
      try {
        range.setEnd(selection.anchorNode, selection.anchorOffset);
        caretTextBefore = range.toString().length;
      } catch {
        caretTextBefore = -1;
      }
    }
    return {
      isCellEditor: Boolean(active?.matches?.(".cm-md-table-widget__cell-editor")),
      rowKind: cell?.dataset.rowKind ?? null,
      rowIndex: Number(cell?.dataset.rowIndex ?? -1),
      colIndex: Number(cell?.dataset.colIndex ?? -1),
      textContent: active?.textContent ?? null,
      collapsed: selection?.isCollapsed ?? false,
      caretTextBefore,
    };
  });
}

async function tableShape(page: Page) {
  return page.evaluate(() => ({
    headers: document.querySelectorAll(".cm-md-table-widget__grid thead th").length,
    rows: document.querySelectorAll(".cm-md-table-widget__grid tbody tr").length,
    bodyCells: document.querySelectorAll(".cm-md-table-widget__grid tbody td").length,
  }));
}

async function saveLogCount(page: Page): Promise<number> {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().platform.saveLog.length);
}

async function saveWithKeyboard(page: Page): Promise<void> {
  const before = await saveLogCount(page);
  await page.keyboard.press(SAVE_KEY);
  await expect.poll(() => saveLogCount(page)).toBeGreaterThan(before);
}

async function persisted(page: Page, path: string): Promise<string | null> {
  return page.evaluate((target) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(target), path);
}

function stripCellHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .trim();
}

/** 用生产编译器导出 HTML，按 GFM 外部渲染结果读表格每个单元格文本。 */
function gfmTableRows(markdown: string): string[][] {
  const html = renderFragmentHtml(markdown);
  const rows = [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)];
  return rows.map((row) =>
    [...row[1]!.matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)].map((cell) =>
      stripCellHtml(cell[1]!),
    ),
  );
}

function slashesBeforePipe(count: number, suffix: string): string {
  return `${"\\".repeat(count)}|${suffix}`;
}

function backslashes(count: number): string {
  return String.fromCharCode(92).repeat(count);
}

async function clearCellContent(page: Page, editor: Locator): Promise<void> {
  await editor.click();
  await editor.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    (element as HTMLElement).focus();
  });
  await page.keyboard.press("Backspace");
}

async function reopenDocument(page: Page, path: string, content: string): Promise<void> {
  await page.evaluate(
    async ([target, saved]) => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.setWorkspaceFiles({ [target as string]: saved as string });
      await bridge.openFixture(target as string);
    },
    [path, content] as const,
  );
  await expect.poll(() => readDoc(page)).toBe(content);
  await expect(page.locator("table.cm-md-table-widget__grid")).toHaveCount(1);
}

test.describe("表格单元格竖线转义保真", () => {
  test.beforeEach(async ({ context, page }) => {
    await page.goto("/");
    await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 120_000 });
    const origin = new URL(page.url()).origin;
    for (const permission of ["clipboard-read", "clipboard-write"] as const) {
      await context.grantPermissions([permission], { origin }).catch(() => undefined);
    }
  });

  test("复现一：已有转义首格，仅编辑次格并 Cmd+S 保留单层转义", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-existing.md";
    const markdown = "| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |";
    await loadDocument(page, markdown, path);

    const second = cellEditor(page, "body", 0, 1);
    await second.click();
    await caretToCellEnd(second);
    await page.keyboard.type("变");
    const caretBeforeSave = await activeCellInfo(page);
    expect(caretBeforeSave).toMatchObject({
      isCellEditor: true,
      rowKind: "body",
      rowIndex: 0,
      colIndex: 1,
      textContent: "乙变",
      collapsed: true,
      caretTextBefore: 2,
    });

    await saveWithKeyboard(page);
    const expected = "| A | B |\n| --- | --- |\n| 甲a\\|b | 乙变 |";
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B"],
      ["甲a|b", "乙变"],
    ]);
    // 保存后焦点与光标仍在原单元格末尾，未因提交被搬走。
    expect(await activeCellInfo(page)).toMatchObject({
      isCellEditor: true,
      rowKind: "body",
      rowIndex: 0,
      colIndex: 1,
      textContent: "乙变",
      collapsed: true,
      caretTextBefore: 2,
    });
  });

  test("复现二：首格键入竖线后 Tab 到次格编辑保存，两格均不重复或丢字", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-sequential.md";
    const markdown = "| A | B |\n| --- | --- |\n| 甲 | 乙 |";
    await loadDocument(page, markdown, path);

    const first = cellEditor(page, "body", 0, 0);
    const second = cellEditor(page, "body", 0, 1);
    await first.click();
    await caretToCellEnd(first);
    await page.keyboard.type("a|b");
    await page.keyboard.press("Tab");
    await expect(second).toBeFocused();
    const afterTabDoc = "| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |";
    await expect.poll(() => readDoc(page)).toBe(afterTabDoc);
    expect(await activeCellInfo(page)).toMatchObject({
      isCellEditor: true,
      rowKind: "body",
      rowIndex: 0,
      colIndex: 1,
    });

    await caretToCellEnd(second);
    await page.keyboard.type("变");
    await saveWithKeyboard(page);
    const expected = "| A | B |\n| --- | --- |\n| 甲a\\|b | 乙变 |";
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B"],
      ["甲a|b", "乙变"],
    ]);
  });

  test("Tab 不编辑、直接保存与重复 Cmd+S 均逐字节保留既有源码", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-untouched.md";
    const markdown = "| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |";
    await loadDocument(page, markdown, path);

    // 未进入单元格直接保存。
    await saveWithKeyboard(page);
    await expect.poll(() => persisted(page, path)).toBe(markdown);
    expect(await readDoc(page)).toBe(markdown);

    // 只 Tab 不修改次格，再重复保存两次。
    const first = cellEditor(page, "body", 0, 0);
    const second = cellEditor(page, "body", 0, 1);
    await first.click();
    await page.keyboard.press("Tab");
    await expect(second).toBeFocused();
    await saveWithKeyboard(page);
    await saveWithKeyboard(page);
    expect(await readDoc(page)).toBe(markdown);
    expect(await persisted(page, path)).toBe(markdown);
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B"],
      ["甲a|b", "乙"],
    ]);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
  });

  test("同格再改保持单层转义，保存前可撤销回原字节", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-same-cell.md";
    const markdown = "| A | B |\n| --- | --- |\n| 甲a\\|b变 | 乙 |";
    await loadDocument(page, markdown, path);

    const first = cellEditor(page, "body", 0, 0);
    const headerSecond = cellEditor(page, "header", 0, 1);
    await first.click();
    await caretToCellEnd(first);
    await page.keyboard.type("!");
    await headerSecond.click();
    const afterEdit = "| A | B |\n| --- | --- |\n| 甲a\\|b变! | 乙 |";
    await expect.poll(() => readDoc(page)).toBe(afterEdit);
    expect(gfmTableRows(afterEdit)).toEqual([
      ["A", "B"],
      ["甲a|b变!", "乙"],
    ]);
    await saveWithKeyboard(page);
    await expect.poll(() => persisted(page, path)).toBe(afterEdit);

    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe(markdown);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B"],
      ["甲a|b变", "乙"],
    ]);
  });

  test("粘贴含裸竖线与已转义竖线的文本：提交只补一次转义且可撤销", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-paste.md";
    const markdown = "| A | B |\n| --- | --- |\n| 甲 | 乙 |";
    await loadDocument(page, markdown, path);

    const first = cellEditor(page, "body", 0, 0);
    await first.click();
    await caretToCellEnd(first);
    await page.evaluate(() => navigator.clipboard.writeText("粘|贴\\|文"));
    await page.keyboard.press(PASTE_KEY);
    await expect.poll(async () => (await first.textContent()) ?? "").toContain("甲粘|贴\\|文");

    await page.keyboard.press("Tab");
    const expected = "| A | B |\n| --- | --- |\n| 甲粘\\|贴\\|文 | 乙 |";
    await expect.poll(() => readDoc(page)).toBe(expected);
    await saveWithKeyboard(page);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B"],
      ["甲粘|贴|文", "乙"],
    ]);

    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe(markdown);
  });

  test("无外侧竖线时编辑保存同样保留单层转义", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-no-outer.md";
    const markdown = "A | B\n--- | ---\n甲 | 乙";
    await loadDocument(page, markdown, path);

    const first = cellEditor(page, "body", 0, 0);
    await first.click();
    await caretToCellEnd(first);
    await page.keyboard.type("a|b");
    await page.keyboard.press("Tab");
    const second = cellEditor(page, "body", 0, 1);
    await expect(second).toBeFocused();
    await caretToCellEnd(second);
    await page.keyboard.type("变");
    await saveWithKeyboard(page);

    const expected = "A | B\n--- | ---\n甲a\\|b | 乙变";
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B"],
      ["甲a|b", "乙变"],
    ]);
  });

  test("短行补齐与多列超列字段：只改目标格，不丢既有转义与原始字段", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-short-multicol.md";
    const markdown =
      "| A | B | C |\n| --- | --- | --- |\n| 甲a\\|b |\n| x | y\\|z | w | extra\\|field |";
    await loadDocument(page, markdown, path);
    expect(await tableShape(page)).toEqual({ headers: 3, rows: 2, bodyCells: 6 });

    // 短行缺列补空格输入：只补到目标列，保留首格原始转义字节。
    const missingCell = cellEditor(page, "body", 0, 1);
    await missingCell.click();
    await caretToCellEnd(missingCell);
    await page.keyboard.type("乙|丙");
    const headerFirst = cellEditor(page, "header", 0, 0);
    await headerFirst.click();
    const afterShortRow =
      "| A | B | C |\n| --- | --- | --- |\n| 甲a\\|b | 乙\\|丙 |\n| x | y\\|z | w | extra\\|field |";
    await expect.poll(() => readDoc(page)).toBe(afterShortRow);

    // 多列行的行内转义与表头外字段原样保留。
    const multiCol = cellEditor(page, "body", 1, 0);
    await multiCol.click();
    await caretToCellEnd(multiCol);
    await page.keyboard.type("!");
    await headerFirst.click();
    const expected =
      "| A | B | C |\n| --- | --- | --- |\n| 甲a\\|b | 乙\\|丙 |\n| x! | y\\|z | w | extra\\|field |";
    await expect.poll(() => readDoc(page)).toBe(expected);
    await saveWithKeyboard(page);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(await tableShape(page)).toEqual({ headers: 3, rows: 2, bodyCells: 6 });
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B", "C"],
      ["甲a|b", "乙|丙", ""],
      ["x!", "y|z", "w"],
    ]);
  });

  test("行内代码、<br /> 与连续反斜杠保留原字节，新增竖线按上下文转义", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-inline-backslash.md";
    const markdown = "| A | B |\n| --- | --- |\n| `x\\|y`<br />z | 乙 |\n| a\\\\b\\|c | 丁 |";
    await loadDocument(page, markdown, path);

    const second = cellEditor(page, "body", 0, 1);
    await second.click();
    await caretToCellEnd(second);
    await page.keyboard.type("变");
    const firstRowFirst = cellEditor(page, "body", 0, 0);
    await firstRowFirst.click();
    const row0Expected = "| `x\\|y`<br />z | 乙变 |";
    await expect
      .poll(() => readDoc(page))
      .toBe(`| A | B |\n| --- | --- |\n${row0Expected}\n| a\\\\b\\|c | 丁 |`);

    // 改含反斜杠的单元格相邻文字：既有 `\\` 与 `\|` 原样保留。
    const backslashCell = cellEditor(page, "body", 1, 0);
    await backslashCell.click();
    await caretToCellEnd(backslashCell);
    await page.keyboard.type("!");
    const headerFirst = cellEditor(page, "header", 0, 0);
    await headerFirst.click();
    const expected = "| A | B |\n| --- | --- |\n| `x\\|y`<br />z | 乙变 |\n| a\\\\b\\|c! | 丁 |";
    await expect.poll(() => readDoc(page)).toBe(expected);
    await saveWithKeyboard(page);
    await expect.poll(() => persisted(page, path)).toBe(expected);

    // 外部 GFM 渲染：行内代码/内联 <br> 与反斜杠转义后的文本不吞字。
    const html = renderFragmentHtml(await readDoc(page));
    expect(html).toContain("<td><code>x|y</code><br />z</td>");
    expect(html).toContain("<td>a\\b|c!</td>");
    expect(html).toContain("<td>乙变</td>");
  });

  test("真实键盘键入连续反斜杠后的竖线：只补一个反斜杠并保持单格", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-typed-backslashes.md";
    const markdown = "| A | B |\n| --- | --- |\n| 甲 | 乙 |";
    await loadDocument(page, markdown, path);

    const first = cellEditor(page, "body", 0, 0);
    await first.click();
    await caretToCellEnd(first);
    await page.keyboard.type(`a${"\\".repeat(2)}|b`);
    await page.keyboard.press("Tab");
    const second = cellEditor(page, "body", 0, 1);
    await expect(second).toBeFocused();
    const afterFirst = `| A | B |\n| --- | --- |\n| 甲a${slashesBeforePipe(3, "b")} | 乙 |`;
    await expect.poll(() => readDoc(page)).toBe(afterFirst);

    await caretToCellEnd(second);
    await page.keyboard.type("变");
    await saveWithKeyboard(page);
    const expected = `| A | B |\n| --- | --- |\n| 甲a${slashesBeforePipe(3, "b")} | 乙变 |`;
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B"],
      [`甲a\\|b`, "乙变"],
    ]);
  });

  test("切源码复制保留单层转义，回所见即所得撤销恢复原文", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-source-copy.md";
    const markdown = "| A | B |\n| --- | --- |\n| 甲 | 乙 |";
    await loadDocument(page, markdown, path);

    const first = cellEditor(page, "body", 0, 0);
    await first.click();
    await caretToCellEnd(first);
    await page.keyboard.type("a|b");
    await page.keyboard.press("Tab");
    const edited = "| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |";
    await expect.poll(() => readDoc(page)).toBe(edited);

    await page.evaluate(async () => window.__MD_EDITOR_E2E__!.setMode("source"));
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "source");
    await expect.poll(() => page.locator(".cm-content").innerText()).toContain("| 甲a\\|b | 乙 |");

    await page.locator(".cm-content").press(SELECT_ALL_KEY);
    await page.locator(".cm-content").press(COPY_KEY);
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("| 甲a\\|b | 乙 |");

    await page.evaluate(async () => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "wysiwyg");
    await expect(page.locator("table.cm-md-table-widget__grid")).toHaveCount(1);
    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe(markdown);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B"],
      ["甲", "乙"],
    ]);
  });

  test("保存后经文件桥重开再改：已保存字节保留且后续编辑只改目标格", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-reopen.md";
    const markdown = "| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |";
    await loadDocument(page, markdown, path);

    const second = cellEditor(page, "body", 0, 1);
    await second.click();
    await caretToCellEnd(second);
    await page.keyboard.type("变");
    await saveWithKeyboard(page);
    const saved = "| A | B |\n| --- | --- |\n| 甲a\\|b | 乙变 |";
    await expect.poll(() => readDoc(page)).toBe(saved);
    await expect.poll(() => persisted(page, path)).toBe(saved);

    await page.evaluate(
      async ([target, content]) => {
        const bridge = window.__MD_EDITOR_E2E__!;
        bridge.setWorkspaceFiles({ [target as string]: content as string });
        await bridge.openFixture(target as string);
      },
      [path, saved] as const,
    );
    await expect.poll(() => readDoc(page)).toBe(saved);
    await expect(page.locator("table.cm-md-table-widget__grid")).toHaveCount(1);

    const first = cellEditor(page, "body", 0, 0);
    await first.click();
    await caretToCellEnd(first);
    await page.keyboard.type("!");
    await saveWithKeyboard(page);
    const expected = "| A | B |\n| --- | --- |\n| 甲a\\|b! | 乙变 |";
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B"],
      ["甲a|b!", "乙变"],
    ]);
  });

  test("普通对照：无竖线单元格编辑保存不引入额外转义或列变化", async ({ page }) => {
    const path = "/fixtures/table-cell-pipe-control.md";
    const markdown = "| A | B |\n| --- | --- |\n| 甲 | 乙 |";
    await loadDocument(page, markdown, path);

    const first = cellEditor(page, "body", 0, 0);
    await first.click();
    await caretToCellEnd(first);
    await page.keyboard.type("x");
    await page.keyboard.press("Tab");
    const second = cellEditor(page, "body", 0, 1);
    await expect(second).toBeFocused();
    await caretToCellEnd(second);
    await page.keyboard.type("y");
    await saveWithKeyboard(page);

    const expected = "| A | B |\n| --- | --- |\n| 甲x | 乙y |";
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(await readDoc(page))).toEqual([
      ["A", "B"],
      ["甲x", "乙y"],
    ]);
  });

  test("① 紧凑行末反斜杠紧贴分隔补安全空格，偶数反斜杠与已有空格对照", async ({ page }) => {
    const slash = backslashes(1);
    const compactPath = "/fixtures/table-pipe-r2-compact-backslash.md";
    const compactDoc = `A | B
--- | ---
甲|乙`;
    await loadDocument(page, compactDoc, compactPath);
    const compactFirst = cellEditor(page, "body", 0, 0);
    await appendCellText(page, compactFirst, slash);
    await saveWithKeyboard(page);
    const compactExpected = `A | B
--- | ---
甲${slash} |乙`;
    await expect.poll(() => readDoc(page)).toBe(compactExpected);
    await expect.poll(() => persisted(page, compactPath)).toBe(compactExpected);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(compactExpected)).toEqual([
      ["A", "B"],
      [`甲${slash}`, "乙"],
    ]);
    await reopenDocument(page, compactPath, compactExpected);
    expect(await cellEditor(page, "body", 0, 0).textContent()).toBe(`甲${slash}`);
    expect(await cellEditor(page, "body", 0, 1).textContent()).toBe("乙");

    const evenPath = "/fixtures/table-pipe-r2-even-backslash.md";
    await loadDocument(page, compactDoc, evenPath);
    await appendCellText(page, cellEditor(page, "body", 0, 0), backslashes(2));
    await saveWithKeyboard(page);
    const evenExpected = `A | B
--- | ---
甲${backslashes(2)}|乙`;
    await expect.poll(() => readDoc(page)).toBe(evenExpected);
    await expect.poll(() => persisted(page, evenPath)).toBe(evenExpected);
    expect(gfmTableRows(evenExpected)).toEqual([
      ["A", "B"],
      [`甲${slash}`, "乙"],
    ]);

    const spacedPath = "/fixtures/table-pipe-r2-spaced-backslash.md";
    await loadDocument(
      page,
      `A | B
--- | ---
甲 | 乙`,
      spacedPath,
    );
    await appendCellText(page, cellEditor(page, "body", 0, 0), slash);
    await saveWithKeyboard(page);
    const spacedExpected = `A | B
--- | ---
甲${slash} | 乙`;
    await expect.poll(() => readDoc(page)).toBe(spacedExpected);
    await expect.poll(() => persisted(page, spacedPath)).toBe(spacedExpected);
    expect(gfmTableRows(spacedExpected)).toEqual([
      ["A", "B"],
      [`甲${slash}`, "乙"],
    ]);
  });

  test("② 末格尾部已转义管道保留为内容，追加保存重开不误判行尾", async ({ page }) => {
    const slash = backslashes(1);
    const path = "/fixtures/table-pipe-r2-escaped-tail.md";
    const markdown = `A | B
--- | ---
甲 | 乙${slash}|`;
    await loadDocument(page, markdown, path);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    const second = cellEditor(page, "body", 0, 1);
    await appendCellText(page, second, "变");
    await saveWithKeyboard(page);
    const expected = `A | B
--- | ---
甲 | 乙${slash}|变`;
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(gfmTableRows(expected)).toEqual([
      ["A", "B"],
      ["甲", "乙|变"],
    ]);
    await reopenDocument(page, path, expected);
    expect(await cellEditor(page, "body", 0, 0).textContent()).toBe("甲");
    expect(await cellEditor(page, "body", 0, 1).textContent()).toContain("乙");
    expect(await cellEditor(page, "body", 0, 1).textContent()).toContain("变");
  });

  test("③ 短行以转义管道结尾时补第二格并重复保存不混入首格", async ({ page }) => {
    const slash = backslashes(1);
    const path = "/fixtures/table-pipe-r2-short-tail.md";
    const markdown = `A | B
--- | ---
甲${slash}|`;
    await loadDocument(page, markdown, path);
    const firstBefore = await cellEditor(page, "body", 0, 0).textContent();
    expect(firstBefore).toContain("甲");
    expect(firstBefore).toContain("|");
    expect(await cellEditor(page, "body", 0, 1).textContent()).toBe("");
    const second = cellEditor(page, "body", 0, 1);
    await appendCellText(page, second, "乙");
    await saveWithKeyboard(page);
    await saveWithKeyboard(page);
    const expected = `A | B
--- | ---
甲${slash}| | 乙`;
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(expected)).toEqual([
      ["A", "B"],
      ["甲|", "乙"],
    ]);
    await reopenDocument(page, path, expected);
    const firstAfter = await cellEditor(page, "body", 0, 0).textContent();
    expect(firstAfter).toContain("甲");
    expect(firstAfter).toContain("|");
    expect(await cellEditor(page, "body", 0, 1).textContent()).toBe("乙");
    const secondAgain = cellEditor(page, "body", 0, 1);
    await appendCellText(page, secondAgain, "丙");
    await saveWithKeyboard(page);
    const edited = `A | B
--- | ---
甲${slash}| | 乙丙`;
    await expect.poll(() => readDoc(page)).toBe(edited);
    await expect.poll(() => persisted(page, path)).toBe(edited);
    expect(gfmTableRows(edited)).toEqual([
      ["A", "B"],
      ["甲|", "乙丙"],
    ]);
  });

  test("④ 清空首格时按需补外管道，保留次格与已有转义字节", async ({ page }) => {
    const slash = backslashes(1);
    const path = "/fixtures/table-pipe-r2-clear-first.md";
    const markdown = `A | B
--- | ---
甲 | 乙`;
    await loadDocument(page, markdown, path);
    await clearCellContent(page, cellEditor(page, "body", 0, 0));
    await saveWithKeyboard(page);
    const expected = `A | B
--- | ---
| | 乙`;
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(expected)).toEqual([
      ["A", "B"],
      ["", "乙"],
    ]);
    await reopenDocument(page, path, expected);
    expect(await cellEditor(page, "body", 0, 0).textContent()).toBe("");
    expect(await cellEditor(page, "body", 0, 1).textContent()).toBe("乙");

    const compactPath = "/fixtures/table-pipe-r2-clear-first-compact.md";
    await loadDocument(
      page,
      `A | B
--- | ---
甲|乙`,
      compactPath,
    );
    await clearCellContent(page, cellEditor(page, "body", 0, 0));
    await saveWithKeyboard(page);
    const compactExpected = `A | B
--- | ---
||乙`;
    await expect.poll(() => readDoc(page)).toBe(compactExpected);
    await expect.poll(() => persisted(page, compactPath)).toBe(compactExpected);
    expect(gfmTableRows(compactExpected)).toEqual([
      ["A", "B"],
      ["", "乙"],
    ]);

    const escapedPath = "/fixtures/table-pipe-r2-clear-first-escaped.md";
    await loadDocument(
      page,
      `A | B
--- | ---
甲 | 乙${slash}|`,
      escapedPath,
    );
    await clearCellContent(page, cellEditor(page, "body", 0, 0));
    await saveWithKeyboard(page);
    const escapedExpected = `A | B
--- | ---
| | 乙${slash}|`;
    await expect.poll(() => readDoc(page)).toBe(escapedExpected);
    expect(gfmTableRows(escapedExpected)).toEqual([
      ["A", "B"],
      ["", "乙|"],
    ]);
  });

  test("④ 清空末格时按需补尾外管道，首格与外部 GFM 列不位移", async ({ page }) => {
    const path = "/fixtures/table-pipe-r2-clear-last.md";
    const markdown = `A | B
--- | ---
甲 | 乙`;
    await loadDocument(page, markdown, path);
    await clearCellContent(page, cellEditor(page, "body", 0, 1));
    await saveWithKeyboard(page);
    const expected = `A | B
--- | ---
甲 | |`;
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(expected)).toEqual([
      ["A", "B"],
      ["甲", ""],
    ]);
    await reopenDocument(page, path, expected);
    expect(await cellEditor(page, "body", 0, 0).textContent()).toBe("甲");
    expect(await cellEditor(page, "body", 0, 1).textContent()).toBe("");

    const compactPath = "/fixtures/table-pipe-r2-clear-last-compact.md";
    await loadDocument(
      page,
      `A | B
--- | ---
甲|乙`,
      compactPath,
    );
    await clearCellContent(page, cellEditor(page, "body", 0, 1));
    await saveWithKeyboard(page);
    const compactExpected = `A | B
--- | ---
甲||`;
    await expect.poll(() => readDoc(page)).toBe(compactExpected);
    await expect.poll(() => persisted(page, compactPath)).toBe(compactExpected);
    expect(gfmTableRows(compactExpected)).toEqual([
      ["A", "B"],
      ["甲", ""],
    ]);
  });

  test("⑤ 表头与正文外管道混用：按行解析并保留各行边界编辑保存", async ({ page }) => {
    const path = "/fixtures/table-pipe-r2-mixed-outer.md";
    const markdown = `A | B
--- | ---
|甲|乙|`;
    await loadDocument(page, markdown, path);
    expect(await cellEditor(page, "body", 0, 0).textContent()).toBe("甲");
    expect(await cellEditor(page, "body", 0, 1).textContent()).toBe("乙");
    await appendCellText(page, cellEditor(page, "body", 0, 0), "1");
    await saveWithKeyboard(page);
    const expected = `A | B
--- | ---
|甲1|乙|`;
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 1, bodyCells: 2 });
    expect(gfmTableRows(expected)).toEqual([
      ["A", "B"],
      ["甲1", "乙"],
    ]);
    await reopenDocument(page, path, expected);
    expect(await cellEditor(page, "body", 0, 0).textContent()).toBe("甲1");
    expect(await cellEditor(page, "body", 0, 1).textContent()).toBe("乙");

    const reversePath = "/fixtures/table-pipe-r2-reverse-mixed.md";
    const reverseMarkdown = `| A | B |
| --- | --- |
甲 | 乙`;
    await loadDocument(page, reverseMarkdown, reversePath);
    expect(await cellEditor(page, "body", 0, 0).textContent()).toBe("甲");
    expect(await cellEditor(page, "body", 0, 1).textContent()).toBe("乙");
    await appendCellText(page, cellEditor(page, "body", 0, 1), "2");
    await saveWithKeyboard(page);
    const reverseExpected = `| A | B |
| --- | --- |
甲 | 乙2`;
    await expect.poll(() => readDoc(page)).toBe(reverseExpected);
    await expect.poll(() => persisted(page, reversePath)).toBe(reverseExpected);
    expect(gfmTableRows(reverseExpected)).toEqual([
      ["A", "B"],
      ["甲", "乙2"],
    ]);

    const mixedPath = "/fixtures/table-pipe-r2-mixed-rows.md";
    const mixedMarkdown = `A | B
--- | ---
|甲|乙
丙|丁|
|戊|己|
庚|辛`;
    await loadDocument(page, mixedMarkdown, mixedPath);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 4, bodyCells: 8 });
    const initialCells = [
      ["甲", "乙"],
      ["丙", "丁"],
      ["戊", "己"],
      ["庚", "辛"],
    ];
    for (let row = 0; row < initialCells.length; row += 1) {
      for (let col = 0; col < 2; col += 1) {
        expect(await cellEditor(page, "body", row, col).textContent()).toBe(
          initialCells[row]![col],
        );
      }
    }
    await appendCellText(page, cellEditor(page, "body", 0, 0), "1");
    await appendCellText(page, cellEditor(page, "body", 1, 1), "改");
    await appendCellText(page, cellEditor(page, "body", 2, 0), "2");
    await appendCellText(page, cellEditor(page, "body", 3, 1), "3");
    await saveWithKeyboard(page);
    const mixedExpected = `A | B
--- | ---
|甲1|乙
丙|丁改|
|戊2|己|
庚|辛3`;
    await expect.poll(() => readDoc(page)).toBe(mixedExpected);
    await expect.poll(() => persisted(page, mixedPath)).toBe(mixedExpected);
    expect(await tableShape(page)).toEqual({ headers: 2, rows: 4, bodyCells: 8 });
    expect(gfmTableRows(mixedExpected)).toEqual([
      ["A", "B"],
      ["甲1", "乙"],
      ["丙", "丁改"],
      ["戊2", "己"],
      ["庚", "辛3"],
    ]);
  });
});
