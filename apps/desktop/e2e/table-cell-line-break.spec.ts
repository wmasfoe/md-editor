import { expect, test, type Page, type Locator } from "@playwright/test";

/**
 * 表格单元格内换行（Shift+Enter → 内联 `<br>`）的桌面 E2E。
 *
 * 真实键盘 + 真实 DOM：每条断言都读**渲染结果**（视觉行盒 / `<br>` 元素 / 元素高度）
 * 与**源码字节**（一条物理行、原拼写是否被改写），而不是「看得见字面 `<br>`」。
 *
 * 覆盖：
 * 1. Shift+Enter 在表体/表头单元格里插 `<br>`，源码仍是一条物理行；
 * 2. 既有 `<br>` / `<br />` / `<br/>` / `<BR>` 拼写：只改相邻文字时逐字节保留；
 * 3. 真正键入 → 切换源码 → 回 WYSIWYG → 重载文档，换行始终可见；
 * 4. 末行普通 Enter 仍退出表格，Shift+Enter 不再退出；Tab 仍提交并跳格；
 * 5. 跨 `<br>` 选择删除 + 撤销；
 * 6. IME 组合期 Enter 不提交、不跳格；
 * 7. 字面标记（代码 span / 转义）不被当成换行；
 * 8. 对照：没有换行的普通表格渲染与编辑行为不变（无 reflow 影响）。
 *
 * 光标定位说明：单元格内的 `End` 只到**当前视觉行末**（有换行时停在换行前），
 * 点击落点也随字形宽度变化。因此「在末尾追加文字」用显式 DOM Range 落到内容末尾
 * （`caretToCellEnd`）—— 键入仍是真实键盘，只有落点是确定的。
 */
const UNDO_KEY = process.platform === "darwin" ? "Meta+z" : "Control+z";

const TABLE = "| A | B |\n| --- | --- |\n| 上 | 2 |";

function cellSelector(rowKind: "header" | "body", rowIndex: number, colIndex: number): string {
  const tag = rowKind === "header" ? "th" : "td";
  return `${tag}[data-row-kind="${rowKind}"][data-row-index="${rowIndex}"][data-col-index="${colIndex}"] .cm-md-table-widget__cell-editor`;
}

const cellEditor = (
  page: Page,
  rowKind: "header" | "body",
  rowIndex: number,
  colIndex: number,
): Locator => page.locator(cellSelector(rowKind, rowIndex, colIndex));

async function diagnostics(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics());
}

async function readDoc(page: Page): Promise<string> {
  const diag = await diagnostics(page);
  return diag.renderer?.markdown ?? diag.snapshot.markdown ?? "";
}

async function loadTable(page: Page, markdown: string): Promise<void> {
  await page.evaluate(
    (source) => window.__MD_EDITOR_E2E__!.replaceDocument(source, "/fixtures/table-line-break.md"),
    markdown,
  );
  await expect.poll(() => readDoc(page)).toBe(markdown);
  await expect(page.locator("table.cm-md-table-widget__grid")).toHaveCount(1);
}

/** 点进单元格并把光标确定地落到内容末尾（视觉行末 ≠ 内容末，见文件头注释）。 */
async function caretToCellEnd(page: Page, locator: Locator): Promise<void> {
  await locator.click();
  await locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    (element as HTMLElement).focus();
  });
}

/**
 * 单元格编辑区的渲染几何：`<br>` 数量 + 视觉行盒（浏览器给每条视觉行一个 rect）。
 *
 * 行盒 top 互不相同才是真的断行；`<br>` 若被当成字面文本，只会有一条行盒。
 */
async function cellGeometry(editor: Locator) {
  return editor.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const tops = [...range.getClientRects()].map((rect) => Math.round(rect.top));
    return {
      brCount: element.querySelectorAll("br").length,
      lineTops: [...new Set(tops)],
      text: element.textContent ?? "",
      height: Math.round(element.getBoundingClientRect().height),
    };
  });
}

/** 表格结构指纹：th / td / 表体行数（换行不得改变列数或行数）。 */
async function tableShape(page: Page) {
  return page.evaluate(() => ({
    th: document.querySelectorAll(".cm-md-table-widget__grid th").length,
    td: document.querySelectorAll(".cm-md-table-widget__grid td").length,
    rows: document.querySelectorAll(".cm-md-table-widget__grid tbody tr").length,
  }));
}

/** 断言单元格渲染成「一行文本 + 至少两条视觉行」。 */
async function expectRealLineBreak(editor: Locator, lines = 2): Promise<void> {
  await expect
    .poll(async () => {
      const geometry = await cellGeometry(editor);
      return {
        brCount: geometry.brCount,
        lines: geometry.lineTops.length,
        spread: Math.max(...geometry.lineTops) - Math.min(...geometry.lineTops),
      };
    })
    .toMatchObject({ brCount: 1, lines });
  await expect
    .poll(async () => {
      const geometry = await cellGeometry(editor);
      return Math.max(...geometry.lineTops) - Math.min(...geometry.lineTops);
    })
    .toBeGreaterThan(4);
}

test.describe("表格单元格内换行（Shift+Enter → 内联 <br>）", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#welcome-title")).toBeVisible();
  });

  test("Shift+Enter 在单元格里真实断行，源码保持一条物理行", async ({ page }) => {
    await loadTable(page, TABLE);
    const editor = cellEditor(page, "body", 0, 0);
    const before = await cellGeometry(editor);

    await caretToCellEnd(page, editor);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("下");
    // 用相邻单元格的点击提交（Tab 在末格会插入新行，属既有行为，此处不参与断言）。
    await cellEditor(page, "body", 0, 1).click();

    await expect.poll(() => readDoc(page)).toBe("| A | B |\n| --- | --- |\n| 上<br>下 | 2 |");
    // 源码仍是一条物理行（表头 + 分隔 + 1 行 = 3 行）。
    expect((await readDoc(page)).split("\n")).toHaveLength(3);

    await expectRealLineBreak(editor);
    const after = await cellGeometry(editor);
    expect(after.text).toBe("上下");
    expect(after.height).toBeGreaterThan(before.height);
    expect(await tableShape(page)).toEqual({ th: 2, td: 2, rows: 1 });
  });

  test("表头单元格同样支持 Shift+Enter，且 th/td 结构不变", async ({ page }) => {
    await loadTable(page, TABLE);
    const editor = cellEditor(page, "header", 0, 0);
    await caretToCellEnd(page, editor);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("乙");
    await cellEditor(page, "body", 0, 0).click();

    await expect.poll(() => readDoc(page)).toBe("| A<br>乙 | B |\n| --- | --- |\n| 上 | 2 |");
    await expectRealLineBreak(editor);
    expect((await cellGeometry(editor)).text).toBe("A乙");
    expect(await tableShape(page)).toEqual({ th: 2, td: 2, rows: 1 });
  });

  test("既有 <br /> / <br/> / <BR> 拼写：只改相邻文字时逐字节保留", async ({ page }) => {
    const markdown = "| 甲<br />乙 | B |\n| --- | --- |\n| 上<br/>下 | 2 |\n| 3<BR>4 | 5 |";
    await loadTable(page, markdown);

    // 表头：`<br />`（带空格的自闭合拼写）
    await caretToCellEnd(page, cellEditor(page, "header", 0, 0));
    await page.keyboard.type("尾");
    await cellEditor(page, "header", 0, 1).click();
    // 表体第 1 行：`<br/>`
    await caretToCellEnd(page, cellEditor(page, "body", 0, 0));
    await page.keyboard.type("尾");
    await cellEditor(page, "body", 0, 1).click();
    // 表体第 2 行：大写 `<BR>`
    await caretToCellEnd(page, cellEditor(page, "body", 1, 0));
    await page.keyboard.type("尾");
    await cellEditor(page, "body", 1, 1).click();

    // 三种拼写逐字节保留（不被改写、不降级成 `<br>`）。
    await expect
      .poll(() => readDoc(page))
      .toBe("| 甲<br />乙尾 | B |\n| --- | --- |\n| 上<br/>下尾 | 2 |\n| 3<BR>4尾 | 5 |");
    await expectRealLineBreak(cellEditor(page, "header", 0, 0));
    await expectRealLineBreak(cellEditor(page, "body", 0, 0));
    await expectRealLineBreak(cellEditor(page, "body", 1, 0));
  });

  test("键入 → 切换源码 → 回 WYSIWYG → 重载文档，换行保持", async ({ page }) => {
    await loadTable(page, TABLE);
    await caretToCellEnd(page, cellEditor(page, "body", 0, 0));
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("下");
    await cellEditor(page, "body", 0, 1).click();
    const edited = await readDoc(page);
    expect(edited).toBe("| A | B |\n| --- | --- |\n| 上<br>下 | 2 |");

    // 切到源码模式：文本视图里能看到原始 `<br>` 标记，且仍是一条物理行。
    await page.evaluate(() => window.__MD_EDITOR_E2E__?.setMode("source"));
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "source");
    await expect.poll(() => page.locator(".cm-content").innerText()).toContain("| 上<br>下 | 2 |");

    // 回到 WYSIWYG：标记重新渲染为真实换行（DOM 里是 <br> 元素，不是字面文本）。
    await page.evaluate(() => window.__MD_EDITOR_E2E__?.setMode("wysiwyg"));
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "wysiwyg");
    await expectRealLineBreak(cellEditor(page, "body", 0, 0));
    expect((await cellGeometry(cellEditor(page, "body", 0, 0))).text).toBe("上下");

    // 重新装载同一篇文档（重开）：字节不变，换行仍在。
    await loadTable(page, edited);
    await expectRealLineBreak(cellEditor(page, "body", 0, 0));
    expect(await readDoc(page)).toBe(edited);
  });

  test("最后一行：普通 Enter 仍退出表格续写段落，Shift+Enter 不退出", async ({ page }) => {
    await loadTable(page, TABLE);

    // Shift+Enter 在最后一行：留在单元格里，只在单元格内断行。
    await caretToCellEnd(page, cellEditor(page, "body", 0, 1));
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("续");
    await cellEditor(page, "body", 0, 0).click();
    await expect.poll(() => readDoc(page)).toBe("| A | B |\n| --- | --- |\n| 上 | 2<br>续 |");
    expect((await readDoc(page)).split("\n")).toHaveLength(3);
    expect(await page.locator("table.cm-md-table-widget__grid").count()).toBe(1);

    // 普通 Enter 在最后一行：退出表格并在下方新增段落（既有行为）。
    await caretToCellEnd(page, cellEditor(page, "body", 0, 1));
    await page.keyboard.press("Enter");
    await page.keyboard.type("表外正文");
    await expect.poll(() => readDoc(page)).toContain("表外正文");
    const doc = await readDoc(page);
    // 表格仍是 3 行、内容不变；新增正文落在表格**之外**（表格之后的新段落）。
    expect(doc.split("\n").slice(0, 3).join("\n")).toBe(
      "| A | B |\n| --- | --- |\n| 上 | 2<br>续 |",
    );
    expect(doc.split("\n").length).toBeGreaterThan(3);
    expect(await tableShape(page)).toEqual({ th: 2, td: 2, rows: 1 });
  });

  test("Tab 仍按既有行为提交并跳到下一格（不被换行改动影响）", async ({ page }) => {
    await loadTable(page, TABLE);
    await caretToCellEnd(page, cellEditor(page, "body", 0, 0));
    await page.keyboard.type("甲");
    await page.keyboard.press("Tab");
    expect(await readDoc(page)).toBe("| A | B |\n| --- | --- |\n| 上甲 | 2 |");
    await expect(cellEditor(page, "body", 0, 1)).toBeFocused();
    // 没有换行元素被顺手写进源码。
    expect(await readDoc(page)).not.toContain("<br");
  });

  test("跨 <br> 选择并删除，再撤销可完整恢复", async ({ page }) => {
    const markdown = "| A | B |\n| --- | --- |\n| 上<br>下 | 2 |";
    await loadTable(page, markdown);
    const editor = cellEditor(page, "body", 0, 0);
    await editor.click();

    // 用真实 DOM 选区选中整个单元格内容（横跨 <br>），再用真实 Backspace 删除。
    await editor.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await page.keyboard.press("Backspace");
    // 文本已被删除；浏览器在 plaintext-only 下会留一个**无标记**的 <br> 作为空行，
    // 它不参与源码回写（抽取按 filler br 处理），因此提交后单元格为空。
    await expect.poll(async () => (await cellGeometry(editor)).text).toBe("");

    await cellEditor(page, "body", 0, 1).click();
    await expect.poll(() => readDoc(page)).toBe("| A | B |\n| --- | --- |\n|  | 2 |");
    expect(await tableShape(page)).toEqual({ th: 2, td: 2, rows: 1 });

    // 撤销：提交走 CM6 历史，撤销键要落在编辑器（而不是单元格）上。
    await page.locator(".cm-content").press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe(markdown);
    await expectRealLineBreak(cellEditor(page, "body", 0, 0));
    expect((await cellGeometry(cellEditor(page, "body", 0, 0))).text).toBe("上下");
  });

  test("IME 组合期 Enter 不提交、不跳格、不写 <br>", async ({ page }) => {
    await loadTable(page, TABLE);
    const editor = cellEditor(page, "body", 0, 0);
    await caretToCellEnd(page, editor);

    await page.evaluate(() => window.__MD_EDITOR_E2E__?.setCompositionActive(true));
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe(TABLE);
    await expect(editor).toBeFocused();
    expect((await cellGeometry(editor)).brCount).toBe(0);
    await page.evaluate(() => window.__MD_EDITOR_E2E__?.setCompositionActive(false));

    // 组合结束后 Escape 取消本次输入：源码依旧零变更。
    await page.keyboard.press("Escape");
    await expect.poll(() => readDoc(page)).toBe(TABLE);
  });

  test("字面标记不被当成换行：代码 span 与转义在单元格里保持原文", async ({ page }) => {
    const markdown = "| A | B |\n| --- | --- |\n| `a<br>b` | c\\<br>d |";
    await loadTable(page, markdown);

    const codeCell = await cellGeometry(cellEditor(page, "body", 0, 0));
    expect(codeCell.brCount).toBe(0);
    // 非激活态显示行内格式（inline code 不显示反引号），且代码里的 `<br>` 仍是字面。
    expect(codeCell.text).toBe("a<br>b");
    await expect(cellEditor(page, "body", 0, 0).locator("code.cm-md-inline-code")).toHaveText(
      "a<br>b",
    );
    // 格式元素（inline code 的 padding/背景）在 WebKit 上可让行盒 top 相差 1px：
    // 无换行的真判据是行盒跨度仍在同一行内，而不是 top 数值绝对相等。
    expect(codeCell.lineTops.length).toBeGreaterThan(0);
    expect(Math.max(...codeCell.lineTops) - Math.min(...codeCell.lineTops)).toBeLessThan(4);

    const escapedCell = await cellGeometry(cellEditor(page, "body", 0, 1));
    expect(escapedCell.brCount).toBe(0);
    expect(escapedCell.text).toBe("c\\<br>d");

    // 编辑相邻文字后字面标记逐字节保留（不会被「修复」成换行）。
    await caretToCellEnd(page, cellEditor(page, "body", 0, 0));
    await page.keyboard.type("尾");
    await cellEditor(page, "body", 0, 1).click();
    await expect
      .poll(() => readDoc(page))
      .toBe("| A | B |\n| --- | --- |\n| `a<br>b`尾 | c\\<br>d |");
    expect((await cellGeometry(cellEditor(page, "body", 0, 0))).brCount).toBe(0);
  });

  test("对照：没有换行的普通表格渲染与编辑行为不变", async ({ page }) => {
    const plain = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |";
    await loadTable(page, plain);

    for (const [rowIndex, colIndex] of [
      [0, 0],
      [1, 1],
    ] as const) {
      const geometry = await cellGeometry(cellEditor(page, "body", rowIndex, colIndex));
      expect(geometry.brCount).toBe(0);
      expect(geometry.lineTops).toHaveLength(1);
    }

    // 普通编辑（追加文字 + Tab）不多出任何换行标记或空白。
    await caretToCellEnd(page, cellEditor(page, "body", 0, 0));
    await page.keyboard.type("x");
    await page.keyboard.press("Tab");
    await expect.poll(() => readDoc(page)).toBe("| A | B |\n| --- | --- |\n| 1x | 2 |\n| 3 | 4 |");
    expect(await tableShape(page)).toEqual({ th: 2, td: 4, rows: 2 });
  });
});
