import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * GFM 表格单元格行内格式显示 + 非激活有序列表编号的跨引擎（Chromium / WebKit）验收。
 *
 * 覆盖：
 * 1. 非激活表格单元格直接显示粗体/斜体/删除线/行内代码/普通链接/无属性 <br>（不需先点击）；
 * 2. 点击进入单元格切回精确源码；编辑后失焦/保存恢复格式且显示文本不写回源码；
 * 3. 列数固定按表头（少列补空、多列不显示）；打开/保存/编辑别格保留超列源码字段；
 * 4. Shift+Enter 在单元格内插 `<br>` 的既有行为回归（格式态与源码态都能看出换行）；
 * 5. 非激活有序列表编号 = 父列表首项实际起点 + 项索引；支持 0 起点、连续 1.、
 *    非连续输入号、嵌套自有起点、不同 marker（. / )）与跨容器分段；
 *    激活处显示源码真实字节，Enter / 缩进 / 撤销不改写文件（源码字节核对）。
 */
const UNDO_KEY = process.platform === "darwin" ? "Meta+z" : "Control+z";

const FORMATTED_TABLE = [
  "| 名称 | 说明 |",
  "| :--- | ---: |",
  "| **粗体** 与 *斜体* | ~~删除~~ 与 `代码` |",
  "| [链接](<https://example.com/path>) | 上<br>下 |",
  "",
].join("\n");

const COLUMN_TABLE = [
  "| A | B |",
  "| --- | --- |",
  "| only |",
  "| x | y | extra | more |",
  "",
].join("\n");

const BREAK_TABLE = "| A | B |\n| --- | --- |\n| 上 | 下 |\n";

const LIST_DOC = [
  "0. zero",
  "1. one",
  "1. two",
  "",
  "Paragraph",
  "",
  "5. alpha",
  "9. beta",
  "9. gamma",
  "",
  "Middle",
  "",
  "3. outer",
  "   7. inner a",
  "   7. inner b",
  "",
  "- bullet",
  "",
  "1) paren a",
  "1) paren b",
  "",
].join("\n");

const LIST_LABELS = ["0.", "1.", "2.", "5.", "6.", "7.", "3.", "7.", "8.", "1)", "2)"];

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

function orderedMarkerLabels(page: Page): Promise<string[]> {
  return page.locator(".cm-md-block-marker--list-item-ordered").allTextContents();
}

async function diagnostics(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics());
}

async function readDoc(page: Page): Promise<string> {
  const diag = await diagnostics(page);
  return diag.renderer?.markdown ?? diag.snapshot.markdown ?? "";
}

async function loadDocument(page: Page, markdown: string, path: string): Promise<void> {
  await page.evaluate(
    ([source, filePath]) =>
      window.__MD_EDITOR_E2E__!.replaceDocument(source as string, filePath as string),
    [markdown, path] as const,
  );
  await expect.poll(() => readDoc(page)).toBe(markdown);
  await expect(page.locator(".cm-editor")).toHaveCount(1);
}

async function selectOffsets(page: Page, from: number, to = from): Promise<void> {
  await page.evaluate(
    ([start, end]) => window.__MD_EDITOR_E2E__!.setSelection(start as number, end as number),
    [from, to] as const,
  );
}

async function saveAs(page: Page, path: string): Promise<void> {
  await page.evaluate(async (target) => {
    const bridge = window.__MD_EDITOR_E2E__!;
    bridge.enqueueSaveBehavior({ status: "success", actualPath: target as string });
    await bridge.save(true);
  }, path);
}

async function persisted(page: Page, path: string): Promise<string | null> {
  return page.evaluate(
    (target) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(target as string),
    path,
  );
}

async function caretToEditorEnd(editor: Locator): Promise<void> {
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

/** 取格式 DOM 指定元素内第一个字符的落点（真实触屏坐标；可指定字形内水平比例）。 */
async function firstCharTapPoint(
  cell: Locator,
  selector: string,
  horizontalFraction = 0,
): Promise<{ x: number; y: number }> {
  return cell.evaluate(
    (element, target) => {
      const node = element.querySelector(target.selector)!;
      const text = node.firstChild!;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 1);
      const rect = range.getBoundingClientRect();
      return {
        x: rect.left + Math.max(1, rect.width * target.fraction),
        y: rect.top + rect.height / 2,
      };
    },
    { selector, fraction: horizontalFraction },
  );
}

test.describe("GFM 表格行内格式与有序列表编号", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#welcome-title")).toBeVisible();
  });

  test("非激活表格单元格直接显示行内格式 DOM（无需先点击）", async ({ page }) => {
    await loadDocument(page, FORMATTED_TABLE, "/fixtures/gfm-table-inline.md");
    const body00 = cellEditor(page, "body", 0, 0);
    const body01 = cellEditor(page, "body", 0, 1);
    const body10 = cellEditor(page, "body", 1, 0);
    const body11 = cellEditor(page, "body", 1, 1);

    await expect(body00).toHaveAttribute("data-cell-display", "formatted");
    await expect(body00.locator("strong.cm-md-bold")).toHaveText("粗体");
    await expect(body00.locator("em.cm-md-italic")).toHaveText("斜体");
    await expect(body00).not.toContainText("**");
    await expect(body00).not.toContainText("*斜体*");

    await expect(body01).toHaveAttribute("data-cell-display", "formatted");
    await expect(body01.locator("del.cm-md-strikethrough")).toHaveText("删除");
    await expect(body01.locator("code.cm-md-inline-code")).toHaveText("代码");

    await expect(body10).toHaveAttribute("data-cell-display", "formatted");
    const anchor = body10.locator("a.cm-md-link-label");
    await expect(anchor).toHaveText("链接");
    // 尖括号包裹的目的地按现有 Markdown 目的地解释去掉尖括号，再通过安全校验写入绝对 href。
    await expect(anchor).toHaveAttribute("href", "https://example.com/path");

    // 原有无属性 <br> 在格式态渲染为真实换行元素并保留源码拼写。
    await expect(body11).toHaveAttribute("data-cell-display", "formatted");
    await expect(body11.locator("br")).toHaveCount(1);
    await expect(body11.locator("br")).toHaveAttribute("data-md-cell-line-break-source", "<br>");
    expect(await body11.textContent()).toBe("上下");
    const lineTops = await body11.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return [...new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)))];
    });
    expect(lineTops.length).toBeGreaterThanOrEqual(2);

    // 显示态不改写源码。
    expect(await readDoc(page)).toBe(FORMATTED_TABLE);
  });

  test("点击切回精确源码编辑，失焦提交后恢复格式且保存源码字节正确", async ({ page }) => {
    const path = "/fixtures/gfm-table-inline-edit.md";
    await loadDocument(page, FORMATTED_TABLE, path);
    const cell = cellEditor(page, "body", 0, 0);

    // 普通链接格点击同样进入编辑而不是导航（链接在格式态不拦截指针）。
    const linkCell = cellEditor(page, "body", 1, 0);
    await linkCell.click();
    await expect(linkCell).toHaveAttribute("data-cell-display", "source");
    await expect(linkCell).toHaveText("[链接](<https://example.com/path>)");
    await cellEditor(page, "header", 0, 1).click();
    await expect(linkCell).toHaveAttribute("data-cell-display", "formatted");
    expect(await readDoc(page)).toBe(FORMATTED_TABLE);

    await cell.click();
    await expect(cell).toHaveAttribute("data-cell-display", "source");
    await expect(cell).toHaveText("**粗体** 与 *斜体*");
    await expect(cell.locator("strong")).toHaveCount(0);
    // 用显式 DOM Range 落到内容末尾（WebKit 的 End 键是系统滚动键，不移动 contenteditable 光标）。
    await caretToEditorEnd(cell);
    await page.keyboard.type("!");
    // 点击其它格触发提交与失焦恢复格式。
    await cellEditor(page, "header", 0, 1).click();

    const expected = FORMATTED_TABLE.replace("**粗体** 与 *斜体*", "**粗体** 与 *斜体*!");
    await expect.poll(() => readDoc(page)).toBe(expected);
    await expect(cell).toHaveAttribute("data-cell-display", "formatted");
    await expect(cell.locator("strong.cm-md-bold")).toHaveText("粗体");
    expect(await cell.textContent()).toBe("粗体 与 斜体!");
    await expect(cell).not.toContainText("**");

    await saveAs(page, "/fixtures/gfm-table-inline-saved.md");
    expect(await persisted(page, "/fixtures/gfm-table-inline-saved.md")).toBe(expected);
    expect(await persisted(page, "/fixtures/gfm-table-inline-saved.md")).toContain("**粗体**");
  });

  test("格式化单元格点击按屏幕落点映射精确源码偏移，单元格内拖选不回归", async ({ page }) => {
    const path = "/fixtures/gfm-table-pointer-map.md";
    await loadDocument(page, FORMATTED_TABLE, path);
    const cell = cellEditor(page, "body", 0, 0);

    // 点在格式 DOM 第一个字符「粗」的最左缘：映射回源码时位于 `**` 之后（偏移 2），
    // 而不是切换布局后浏览器按同坐标重新命中得到的位置。
    const clickPoint = await cell.evaluate((element) => {
      const strong = element.querySelector("strong")!;
      const text = strong.firstChild!;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 1);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + 1, y: rect.top + rect.height / 2 };
    });
    await page.mouse.click(clickPoint.x, clickPoint.y);
    await expect(cell).toHaveAttribute("data-cell-display", "source");
    await page.keyboard.type("X");
    await cellEditor(page, "header", 0, 1).click();
    await expect
      .poll(() => readDoc(page))
      .toBe(FORMATTED_TABLE.replace("**粗体** 与 *斜体*", "**X粗体** 与 *斜体*"));

    // 单元格内拖选：鼠标/笔走自定义 extend（pointerdown 阻止默认覆盖映射落点后仍能扩选）。
    await loadDocument(page, FORMATTED_TABLE, path);
    const dragCell = cellEditor(page, "body", 0, 0);
    const dragBox = await dragCell.evaluate((element) => {
      const strong = element.querySelector("strong")!;
      const em = element.querySelector("em")!;
      const firstRange = document.createRange();
      firstRange.selectNodeContents(strong);
      const lastRange = document.createRange();
      lastRange.selectNodeContents(em);
      const start = firstRange.getBoundingClientRect();
      const end = lastRange.getBoundingClientRect();
      return {
        startX: start.left + 1,
        startY: start.top + start.height / 2,
        endX: end.right - 2,
        endY: end.top + end.height / 2,
      };
    });
    await page.mouse.move(dragBox.startX, dragBox.startY);
    await page.mouse.down();
    await page.mouse.move(dragBox.endX, dragBox.endY, { steps: 8 });
    await page.mouse.up();
    await expect(dragCell).toHaveAttribute("data-cell-display", "source");
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(selected.length).toBeGreaterThan(0);
    expect(await readDoc(page)).toBe(FORMATTED_TABLE);
  });

  test("表头固定列数：少列补空、多列不显示，超列源码在打开/保存/编辑别格时保留", async ({
    page,
  }) => {
    const path = "/fixtures/gfm-table-columns.md";
    await loadDocument(page, COLUMN_TABLE, path);

    // 列结构跟随表头（2 列），而不是正文最大列数。
    await expect(page.locator("table.cm-md-table-widget__grid thead th")).toHaveCount(2);
    const rows = page.locator("table.cm-md-table-widget__grid tbody tr");
    await expect(rows).toHaveCount(2);
    for (let rowIndex = 0; rowIndex < 2; rowIndex += 1) {
      await expect(rows.nth(rowIndex).locator("td")).toHaveCount(2);
    }
    await expect(cellEditor(page, "body", 0, 0)).toHaveText("only");
    await expect(cellEditor(page, "body", 0, 1)).toHaveText("");
    await expect(cellEditor(page, "body", 1, 0)).toHaveText("x");
    await expect(cellEditor(page, "body", 1, 1)).toHaveText("y");
    await expect(page.locator("table.cm-md-table-widget__grid")).not.toContainText("extra");

    // 打开后直接保存：源码逐字节不变（超列字段仍在）。
    await saveAs(page, "/fixtures/gfm-table-columns-open-save.md");
    expect(await persisted(page, "/fixtures/gfm-table-columns-open-save.md")).toBe(COLUMN_TABLE);

    // 编辑含超列字段的行内可见格：只改该格，超列源字节原样保留。
    const row1col0 = cellEditor(page, "body", 1, 0);
    await row1col0.click();
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    await cellEditor(page, "header", 0, 0).click();
    await expect
      .poll(() => readDoc(page))
      .toBe(COLUMN_TABLE.replace("| x | y | extra | more |", "| x! | y | extra | more |"));
    await expect(rows.nth(1).locator("td")).toHaveCount(2);
    await expect(page.locator("table.cm-md-table-widget__grid")).not.toContainText("extra");

    // 在缺列补空的单元格里输入能提交并补全该格，同时保留另一行的超列字段。
    const row0col1 = cellEditor(page, "body", 0, 1);
    await row0col1.click();
    await page.keyboard.type("new");
    await cellEditor(page, "header", 0, 1).click();
    const expected = COLUMN_TABLE.replace("| only |", "| only | new |").replace(
      "| x | y | extra | more |",
      "| x! | y | extra | more |",
    );
    await expect.poll(() => readDoc(page)).toBe(expected);
    expect((await readDoc(page)).split("\n").slice(0, 5).join("\n")).toContain(
      "| x! | y | extra | more |",
    );

    await saveAs(page, "/fixtures/gfm-table-columns-edited.md");
    expect(await persisted(page, "/fixtures/gfm-table-columns-edited.md")).toBe(expected);
  });

  test("Shift+Enter 新增 <br> 回归：源码一条物理行，格式态/源码态都能看出换行", async ({
    page,
  }) => {
    await loadDocument(page, BREAK_TABLE, "/fixtures/gfm-table-break.md");
    const cell = cellEditor(page, "body", 0, 0);
    await cell.click();
    await caretToEditorEnd(cell);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("续");
    await cellEditor(page, "body", 0, 1).click();

    const expected = "| A | B |\n| --- | --- |\n| 上<br>续 | 下 |\n";
    await expect.poll(() => readDoc(page)).toBe(expected);
    expect((await readDoc(page)).split("\n")).toHaveLength(4);

    // 失焦后回到格式态：<br> 仍渲染为真实换行。
    await expect(cell).toHaveAttribute("data-cell-display", "formatted");
    await expect(cell.locator("br")).toHaveCount(1);
    expect(await cell.textContent()).toBe("上续");
    const lineTops = await cell.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return [...new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)))];
    });
    expect(lineTops.length).toBeGreaterThanOrEqual(2);

    // 再次点击切回源码态：真实换行元素保留 `<br>` 源码拼写（不是字面退化文本）。
    await cell.click();
    await expect(cell).toHaveAttribute("data-cell-display", "source");
    await expect(cell.locator("br")).toHaveCount(1);
    await expect(cell.locator("br")).toHaveAttribute("data-md-cell-line-break-source", "<br>");
    expect(await cell.textContent()).toBe("上续");
    expect(await readDoc(page)).toBe(expected);
  });

  test("有序列表编号：0 起点/重复 1./非连续号/嵌套/不同 marker/跨容器，并核对源码", async ({
    page,
  }) => {
    await loadDocument(page, LIST_DOC, "/fixtures/gfm-ordered-list.md");

    // 光标放在段落里：所有列表项都处于非激活态。
    await selectOffsets(page, LIST_DOC.indexOf("Paragraph") + 2);
    await expect.poll(() => orderedMarkerLabels(page)).toEqual(LIST_LABELS);
    expect(await readDoc(page)).toBe(LIST_DOC);

    // 激活第二段列表的第二项（源码 marker 为 `9.`）：激活处显示真实字节，
    // 其余项仍显示计算编号；源码文件零变动。
    await selectOffsets(page, LIST_DOC.indexOf("beta") + 1);
    await expect
      .poll(() => orderedMarkerLabels(page))
      .toEqual(["0.", "1.", "2.", "5.", "9.", "7.", "3.", "7.", "8.", "1)", "2)"]);
    expect(await readDoc(page)).toBe(LIST_DOC);

    // Enter 续行不改写既有 marker：新行出现，撤销后源码逐字节恢复。
    const alphaEnd = LIST_DOC.indexOf("alpha") + "alpha".length;
    await selectOffsets(page, alphaEnd);
    await page.locator(".cm-content").press("Enter");
    await expect.poll(() => readDoc(page)).not.toBe(LIST_DOC);
    expect((await readDoc(page)).split("\n").length).toBeGreaterThan(LIST_DOC.split("\n").length);
    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe(LIST_DOC);

    // 列表缩进同样不影响撤销：缩进后文档变更，撤销恢复原文件字节与编号。
    await selectOffsets(page, LIST_DOC.indexOf("outer") + 1);
    await page.locator(".cm-content").press("Tab");
    await expect.poll(() => readDoc(page)).not.toBe(LIST_DOC);
    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe(LIST_DOC);

    await selectOffsets(page, LIST_DOC.indexOf("Paragraph") + 2);
    await expect.poll(() => orderedMarkerLabels(page)).toEqual(LIST_LABELS);
  });
});

test.describe("触屏首次激活（hasTouch）", () => {
  test.use({ hasTouch: true });

  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#welcome-title")).toBeVisible();
  });

  test("触屏 tap 格式单元格首字后键入不被兼容鼠标覆盖，失焦并保存核对源码", async ({ page }) => {
    await loadDocument(page, FORMATTED_TABLE, "/fixtures/gfm-table-touch-activation.md");
    const cell = cellEditor(page, "body", 0, 0);
    const point = await firstCharTapPoint(cell, "strong");
    await page.touchscreen.tap(point.x, point.y);
    await expect(cell).toHaveAttribute("data-cell-display", "source");
    await page.keyboard.type("X");
    // 失焦提交（点击表头另一格）并保存核对 Markdown。
    await cellEditor(page, "header", 0, 1).click();
    const expected = FORMATTED_TABLE.replace("**粗体** 与 *斜体*", "**X粗体** 与 *斜体*");
    await expect.poll(() => readDoc(page)).toBe(expected);
    await saveAs(page, "/fixtures/gfm-table-touch-saved.md");
    expect(await persisted(page, "/fixtures/gfm-table-touch-saved.md")).toBe(expected);
  });

  test("触屏 tap 非首样式后重新激活，下一次鼠标主键映射不被误吃", async ({ page }) => {
    await loadDocument(page, FORMATTED_TABLE, "/fixtures/gfm-table-touch-reactivate.md");
    const cell = cellEditor(page, "body", 0, 0);

    // 非首位置 / 另一种样式：斜体首字（源码 `*斜体*` 的内容起点）。
    const italicPoint = await firstCharTapPoint(cell, "em", 0.5);
    await page.touchscreen.tap(italicPoint.x, italicPoint.y);
    await expect(cell).toHaveAttribute("data-cell-display", "source");
    await page.keyboard.type("Y");
    await cellEditor(page, "header", 0, 1).click();
    const afterTouch = FORMATTED_TABLE.replace("*斜体*", "*Y斜体*");
    await expect.poll(() => readDoc(page)).toBe(afterTouch);
    await expect(cell).toHaveAttribute("data-cell-display", "formatted");

    // 重新激活后改用鼠标主键点击粗体首字：映射落点必须仍然生效，且未被上一次触屏的
    // 兼容鼠标抑制逻辑误吃。
    const boldPoint = await firstCharTapPoint(cell, "strong");
    await page.mouse.click(boldPoint.x, boldPoint.y);
    await expect(cell).toHaveAttribute("data-cell-display", "source");
    await page.keyboard.type("Z");
    await cellEditor(page, "header", 0, 1).click();
    const expected = afterTouch.replace("**粗体**", "**Z粗体**");
    await expect.poll(() => readDoc(page)).toBe(expected);
    await saveAs(page, "/fixtures/gfm-table-touch-reactivate-saved.md");
    expect(await persisted(page, "/fixtures/gfm-table-touch-reactivate-saved.md")).toBe(expected);
  });
});
