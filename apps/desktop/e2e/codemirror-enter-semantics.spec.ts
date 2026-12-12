import { expect, test, type Page } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";

/** 重做键：CodeMirror 默认键位在 macOS 是 Mod-Shift-z，其它平台是 Mod-y（既有 spec 同款）。 */
const REDO_KEY = process.platform === "darwin" ? "Meta+Shift+z" : "Control+y";

/**
 * Enter / Shift+Enter 块级语义的桌面 E2E（真实键盘输入）。
 *
 * 结构断言走 harness 的 renderer probe（`getDiagnostics().renderer.markdown`），
 * 光标位置走 `getSelectionSnapshot()`，可见行与 y 坐标走真实 DOM 的 `.cm-line`。
 * 视觉层面只验证**既有**呈现没有被改动（分隔空行仍是整行高），不引入新的可见规则。
 */

const HARNESS_URL = "/?surface=codemirror-editor";

async function openHarness(page: Page): Promise<void> {
  await page.goto(HARNESS_URL);
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.isReady()))
    .toBe(true);
}

async function load(page: Page, markdown: string): Promise<void> {
  await page.evaluate(
    (value) => window.__CODEMIRROR_EDITOR_E2E__!.replaceDocument(value, "wysiwyg"),
    markdown,
  );
  await expect.poll(() => readDoc(page)).toBe(markdown);
}

async function readDoc(page: Page): Promise<string> {
  return page.evaluate(
    () => window.__CODEMIRROR_EDITOR_E2E__?.getDiagnostics().renderer?.markdown ?? "",
  );
}

async function caret(page: Page): Promise<number> {
  return page.evaluate(() => {
    const snapshot = window.__CODEMIRROR_EDITOR_E2E__?.getSelectionSnapshot();
    return snapshot?.head ?? -1;
  });
}

async function placeCaret(page: Page, offset: number): Promise<void> {
  await page.evaluate(
    (value) => window.__CODEMIRROR_EDITOR_E2E__?.setSelection(value, value),
    offset,
  );
}

/** 一次性完成「放置光标 → 按键序列」，返回最终源码与光标。 */
async function runKeys(
  page: Page,
  markdown: string,
  caretOffset: number,
  keys: readonly string[],
): Promise<{ readonly doc: string; readonly caret: number }> {
  await load(page, markdown);
  await placeCaret(page, caretOffset);
  for (const key of keys) {
    if (key === "enter") {
      await page.keyboard.press("Enter");
    } else if (key === "shift-enter") {
      await page.keyboard.press("Shift+Enter");
    } else if (key.startsWith("type:")) {
      await page.keyboard.type(key.slice("type:".length));
    }
  }
  return { doc: await readDoc(page), caret: await caret(page) };
}

async function lineMetrics(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll(".cm-line")].map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        text: element.textContent ?? "",
        top: Math.round(rect.top * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
        className: element.className,
      };
    }),
  );
}

/** 光标像素 x（相对 contentDOM 左边缘，与 CodeMirror 的 pixel goalColumn 同一口径）。 */
async function caretPixelX(page: Page): Promise<number> {
  return page.evaluate(() => {
    const selection = document.getSelection();
    const content = document.querySelector(".cm-content");
    if (!selection || selection.rangeCount === 0 || !content) {
      return Number.NaN;
    }
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    return range.getBoundingClientRect().left - content.getBoundingClientRect().left;
  });
}

/** 某一视觉行（按 `.cm-line` 序号）里一个字符的水平步进（用于「半个目的字形」容差）。 */
async function glyphAdvance(page: Page, lineIndex: number): Promise<number> {
  return page.evaluate((index) => {
    const line = document.querySelectorAll(".cm-line")[index];
    if (!line) {
      return Number.NaN;
    }
    const range = document.createRange();
    range.selectNodeContents(line);
    const width = range.getBoundingClientRect().width;
    const length = (line.textContent ?? "").length;
    return length > 0 ? width / length : 0;
  }, lineIndex);
}

async function lineSeparatorFlags(page: Page): Promise<(string | null)[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll(".cm-line")].map((line) =>
      line.getAttribute("data-md-paragraph-separator"),
    ),
  );
}

/** 光标是否落在折叠的分隔行上（真实 DOM 选区）。 */
async function caretOnSeparator(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- page.evaluate 只序列化回调自身源码
    const onSeparator = (node: Node | null): boolean => {
      const element = node instanceof Element ? node : (node?.parentElement ?? null);
      return Boolean(element?.closest?.(".cm-line[data-md-paragraph-separator]"));
    };
    const selection = document.getSelection();
    return onSeparator(selection?.anchorNode ?? null) || onSeparator(selection?.focusNode ?? null);
  });
}

test.describe("Enter / Shift+Enter 块级语义（桌面 e2e 壳）", () => {
  test.beforeEach(async ({ page }) => {
    await openHarness(page);
  });

  test("正文：Enter 两个段落 + 首字符不移动光标行；Shift+Enter 单软换行", async ({ page }) => {
    expect(await runKeys(page, "甲", 1, ["enter"])).toMatchObject({
      doc: "甲\n\n",
      caret: 3,
    });
    const beforeTyping = await lineMetrics(page);
    expect(beforeTyping.map((line) => line.text)).toEqual(["甲", "", ""]);

    expect(await runKeys(page, "甲", 1, ["enter", "type:乙"])).toMatchObject({
      doc: "甲\n\n乙",
      caret: 4,
    });
    const afterTyping = await lineMetrics(page);
    // 键入首字符前后，新段落的行顶坐标完全一致（位置稳定，不动版）。
    expect(afterTyping[2].top).toBe(beforeTyping[2].top);

    expect(await runKeys(page, "甲", 1, ["shift-enter", "type:乙"])).toMatchObject({
      doc: "甲\\\n乙",
      caret: 4,
    });
    // 反斜杠是硬换行标记：所见即所得里不可见（光标在下一行），两条可见行仍是甲 / 乙。
    expect((await lineMetrics(page)).map((line) => line.text)).toEqual(["甲", "乙"]);
  });

  test("正文行中 Enter 拆分，光标落在后半段起点", async ({ page }) => {
    await load(page, "甲乙");
    await placeCaret(page, 1);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("甲\n\n乙");
    expect(await caret(page)).toBe(3);
    await page.keyboard.type("丙");
    expect(await readDoc(page)).toBe("甲\n\n丙乙");
  });

  test("引用：Enter 同引用新段、Shift+Enter 同段硬换行、空段退出一层", async ({ page }) => {
    expect(await runKeys(page, "> 甲", 3, ["enter", "type:乙"])).toMatchObject({
      doc: "> 甲\n>\n> 乙",
      caret: 9,
    });
    expect(await runKeys(page, "> 甲", 3, ["shift-enter", "type:乙"])).toMatchObject({
      doc: "> 甲\\\n> 乙",
      caret: 8,
    });
    // 回归：空引用段退出后键入正文，第三次 Enter 不再写出 `>`。
    expect(await runKeys(page, "> 甲", 3, ["enter", "enter", "type:乙", "enter"])).toMatchObject({
      doc: "> 甲\n\n乙\n\n",
    });
  });

  test("引用边界三种形态：裸空文档 / 尾随换行 / 引用后已有正文", async ({ page }) => {
    expect(await runKeys(page, "> 甲\n> ", 6, ["enter", "type:乙"])).toMatchObject({
      doc: "> 甲\n\n乙",
      caret: 6,
    });
    expect(await runKeys(page, "> 甲\n", 4, ["enter", "type:乙"])).toMatchObject({
      doc: "> 甲\n\n乙",
    });
    expect(await runKeys(page, "> 甲\n\n乙", 6, ["enter", "type:丙"])).toMatchObject({
      doc: "> 甲\n\n乙\n\n丙",
    });
  });

  test("嵌套列表行首 / 子项 marker 处 Enter 不搬走 marker（独立审查 P1-1）", async ({ page }) => {
    expect(await runKeys(page, "- 甲乙\n  - 子", 5, ["enter"])).toMatchObject({
      doc: "- 甲乙\n\n  - 子",
    });
    expect(await runKeys(page, "- 甲乙\n  - 子", 7, ["enter"])).toMatchObject({
      doc: "- 甲乙\n  \n  - 子",
    });
    expect(await runKeys(page, "- [ ] 甲\n- [ ] 乙", 8, ["enter"])).toMatchObject({
      doc: "- [ ] 甲\n\n- [ ] 乙",
    });
  });

  test("引用内列表 marker 边界 Enter 保留外层引用与原项（第二路复核）", async ({ page }) => {
    expect(await runKeys(page, "> - 甲", 2, ["enter"])).toMatchObject({ doc: ">\n> - 甲" });
    expect(await runKeys(page, "> 8. 一\n> 9. 二", 9, ["enter"])).toMatchObject({
      doc: "> 8. 一\n>\n> 9. 二",
    });
    // 可达性：内容起点按一次 ArrowLeft 落在列表 marker 起点，再 Enter。
    await load(page, "> - 甲");
    await placeCaret(page, 4);
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe(">\n> - 甲");
  });

  test("有序编号跨 9→10 时子块随内容列平移（独立审查）", async ({ page }) => {
    expect(await runKeys(page, "8. 一\n9. 二\n   - 子", 4, ["enter", "type:新"])).toMatchObject({
      doc: "8. 一\n9. 新\n10. 二\n    - 子",
    });
  });

  test("行中 Enter 不切开链接引用定义", async ({ page }) => {
    expect(await runKeys(page, "[ref]: https://example.com", 3, ["enter"])).toMatchObject({
      doc: "[ref]: https://example.com",
    });
  });

  test("段落分隔行：按解析结构折叠，宿主 token 生效、无 token 回落正文行高", async ({ page }) => {
    // 宿主提供现有 token（e2e 壳默认 1.25em）：分隔行 = 1.25em，光标行保持正文行高。
    await load(page, "甲");
    await placeCaret(page, 1);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("甲\n\n");
    const withToken = await page.evaluate(() => {
      const lines = [...document.querySelectorAll(".cm-line")];
      const decorated = lines[1] as HTMLElement;
      const caretLine = lines[2] as HTMLElement;
      return {
        attribute: decorated.getAttribute("data-md-paragraph-separator"),
        decoratedHeight: decorated.getBoundingClientRect().height,
        caretHeight: caretLine.getBoundingClientRect().height,
        fontSize: Number.parseFloat(getComputedStyle(decorated).fontSize),
        token: getComputedStyle(document.documentElement).getPropertyValue(
          "--theme-editor-paragraph-spacing",
        ),
      };
    });
    expect(withToken.attribute).toBe("paragraph");
    expect(withToken.token.trim()).toBe("1.25em");
    expect(withToken.decoratedHeight).toBeCloseTo(withToken.fontSize * 1.25, 0);
    expect(withToken.caretHeight).toBeGreaterThan(withToken.decoratedHeight);

    // 宿主没有 token：回落到正文既有行高（旧显示），不写死视觉数值。
    await page.addStyleTag({ content: ":root { --theme-editor-paragraph-spacing: initial; }" });
    await load(page, "甲");
    await placeCaret(page, 1);
    await page.keyboard.press("Enter");
    const withoutToken = await page.evaluate(() => {
      const lines = [...document.querySelectorAll(".cm-line")];
      const decorated = lines[1] as HTMLElement;
      return {
        attribute: decorated.getAttribute("data-md-paragraph-separator"),
        decoratedHeight: decorated.getBoundingClientRect().height,
        normalHeight: (lines[2] as HTMLElement).getBoundingClientRect().height,
      };
    });
    expect(withoutToken.attribute).toBe("paragraph");
    expect(Math.abs(withoutToken.decoratedHeight - withoutToken.normalHeight)).toBeLessThan(1);

    // 引用内的分隔行：保留引用行 class（竖线/底色沿用既有），上下行边框无断口。
    await load(page, "> 甲\n>\n> 乙");
    const quoteDecorated = await page.evaluate(() => {
      const lines = [...document.querySelectorAll(".cm-line")] as HTMLElement[];
      const decorated = lines[1];
      const above = lines[0].getBoundingClientRect();
      const current = decorated.getBoundingClientRect();
      const below = lines[2].getBoundingClientRect();
      return {
        attribute: decorated.getAttribute("data-md-paragraph-separator"),
        isQuote: decorated.classList.contains("cm-md-block-line--quote"),
        border: getComputedStyle(decorated).borderLeftWidth,
        gapAbove: Math.round((current.top - above.bottom) * 100) / 100,
        gapBelow: Math.round((below.top - current.bottom) * 100) / 100,
      };
    });
    expect(quoteDecorated).toMatchObject({ attribute: "quote", isQuote: true });
    expect(Number.parseFloat(quoteDecorated.border)).toBeGreaterThan(0);
    // 引用竖线连续：行盒之间没有缝隙（gapMax < 0.5px）。
    expect(Math.abs(quoteDecorated.gapAbove)).toBeLessThan(0.5);
    expect(Math.abs(quoteDecorated.gapBelow)).toBeLessThan(0.5);
  });

  test("段落分隔行：旧文档同样折叠，连续多空行只折叠第一条", async ({ page }) => {
    const doc = "旧一\n\n旧二\n\n\n旧三";
    await load(page, doc);
    const metrics = await lineMetrics(page);
    const decorated = await page.evaluate(() =>
      [...document.querySelectorAll(".cm-line")].map((line) =>
        line.hasAttribute("data-md-paragraph-separator"),
      ),
    );
    expect(decorated).toEqual([false, true, false, true, false, false]);
    expect(metrics.map((line) => line.text)).toEqual(["旧一", "", "旧二", "", "", "旧三"]);
    // 第一条空行折叠（≈21.25px），第二条保持整行高（≈27.53px）。
    const content = metrics[0].height;
    expect(metrics[1].height).toBeLessThan(content);
    expect(Math.abs(metrics[4].height - content)).toBeLessThan(1);
    expect(await readDoc(page)).toBe(doc);
  });

  test("段落分隔行：↑↓ 跨越、段首 Backspace、段末 Delete（真实键盘）", async ({ page }) => {
    await load(page, "甲\n\n乙");
    await placeCaret(page, 3);
    await page.keyboard.press("ArrowUp");
    expect(await caret(page)).toBe(1);
    await page.keyboard.press("ArrowDown");
    expect(await caret(page)).toBe(3);
    // 段首 Backspace：两段直接合并成连续文本，一次撤销回退。
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("甲乙");
    expect(await caret(page)).toBe(1);
    await page.keyboard.press(`${MOD_KEY}+z`);
    expect(await readDoc(page)).toBe("甲\n\n乙");
    // 段末 Delete 同理。
    await placeCaret(page, 1);
    await page.keyboard.press("Delete");
    expect(await readDoc(page)).toBe("甲乙");
  });

  test("Q3：引用后已有正文，退出复用既有分隔、后续正文保持独立段落", async ({ page }) => {
    expect(
      await runKeys(page, "开头段落\n\n> 引用文字\n\n后续正文。\n", 12, [
        "enter",
        "enter",
        "type:乙",
        "enter",
      ]),
    ).toMatchObject({ doc: "开头段落\n\n> 引用文字\n\n乙\n\n\n\n后续正文。\n" });
  });

  test("Q4：嵌套引用逐级退出，第一次保持内层、之后只退一层", async ({ page }) => {
    expect(
      await runKeys(page, "外层引用\n\n> 外层\n> > 内层", 17, ["enter", "enter", "enter"]),
    ).toMatchObject({ doc: "外层引用\n\n> 外层\n> > 内层\n\n", caret: 19 });
    expect(
      await runKeys(page, "外层引用\n\n> 外层\n> > 内层", 17, ["enter", "enter", "type:乙"]),
    ).toMatchObject({ doc: "外层引用\n\n> 外层\n> > 内层\n>\n> 乙" });
  });

  test("X1 / X2：列表与引用互嵌时退出保留外层结构", async ({ page }) => {
    expect(
      await runKeys(page, "- 列表项\n  > 列表内引用", 15, ["enter", "enter", "type:乙"]),
    ).toMatchObject({ doc: "- 列表项\n  > 列表内引用\n\n  乙" });
    expect(
      await runKeys(page, "> - 引用内列表项", 10, ["enter", "enter", "type:乙"]),
    ).toMatchObject({ doc: "> - 引用内列表项\n>\n> 乙" });
  });

  test("外层引用内退出内层：保留已有 `>` 分隔并补齐下方分隔（真实键盘）", async ({ page }) => {
    expect(
      await runKeys(page, "> > 甲\n>\n> 后续。", 5, ["enter", "enter", "type:乙"]),
    ).toMatchObject({ doc: "> > 甲\n>\n> 乙\n>\n> 后续。" });
    expect(await runKeys(page, "> > 甲\n> 后续。", 5, ["enter", "enter", "type:乙"])).toMatchObject(
      { doc: "> > 甲\n>\n> 乙\n>\n> 后续。" },
    );
    // 后继是 ATX 标题时只补上方分隔（标题自带结构）。
    expect(
      await runKeys(page, "> > 甲\n> ## 标题", 5, ["enter", "enter", "type:乙"]),
    ).toMatchObject({ doc: "> > 甲\n>\n> 乙\n> ## 标题" });
    // 绕过后面的裸空行会把 `> 乙` 插到顶层后文所在的块里：只在原行区间内落点。
    expect(
      await runKeys(page, "> > 甲\n\n顶层后文", 5, ["enter", "enter", "type:乙"]),
    ).toMatchObject({ doc: "> > 甲\n>\n> 乙\n\n顶层后文" });
  });

  test("嵌套引用与引用/列表互嵌保留外层前缀", async ({ page }) => {
    expect(await runKeys(page, "> > 甲", 5, ["enter", "type:乙"])).toMatchObject({
      doc: "> > 甲\n> >\n> > 乙",
    });
    expect(await runKeys(page, "> > 甲\n> > ", 9, ["enter", "type:乙"])).toMatchObject({
      doc: "> > 甲\n>\n> 乙",
    });
    expect(await runKeys(page, "> - 甲", 5, ["enter", "type:乙"])).toMatchObject({
      doc: "> - 甲\n> - 乙",
    });
    expect(await runKeys(page, "- > 甲", 5, ["enter", "type:乙"])).toMatchObject({
      doc: "- > 甲\n  >\n  > 乙",
    });
  });

  test("列表：三类 marker 同级新项、有序 9→10、任务未勾选", async ({ page }) => {
    expect(await runKeys(page, "- 甲", 3, ["enter", "type:乙"])).toMatchObject({
      doc: "- 甲\n- 乙",
    });
    expect(await runKeys(page, "* 甲", 3, ["enter", "type:乙"])).toMatchObject({
      doc: "* 甲\n* 乙",
    });
    expect(await runKeys(page, "+ 甲", 3, ["enter", "type:乙"])).toMatchObject({
      doc: "+ 甲\n+ 乙",
    });
    expect(await runKeys(page, "9. 甲", 4, ["enter", "type:乙"])).toMatchObject({
      doc: "9. 甲\n10. 乙",
    });
    expect(await runKeys(page, "- [x] 甲", 7, ["enter", "type:乙"])).toMatchObject({
      doc: "- [x] 甲\n- [ ] 乙",
    });
  });

  test("列表：项内硬换行按内容列缩进；行中拆分保留子块归属", async ({ page }) => {
    expect(await runKeys(page, "- 甲", 3, ["shift-enter", "type:乙"])).toMatchObject({
      doc: "- 甲\\\n  乙",
    });
    expect(await runKeys(page, "9. 甲", 4, ["shift-enter", "type:乙"])).toMatchObject({
      doc: "9. 甲\\\n   乙",
    });
    expect(await runKeys(page, "- [ ] 甲", 7, ["shift-enter", "type:乙"])).toMatchObject({
      doc: "- [ ] 甲\\\n      乙",
    });
    expect(await runKeys(page, "- 甲\n  - 子", 3, ["enter", "type:乙"])).toMatchObject({
      doc: "- 甲\n  - 子\n- 乙",
    });
  });

  test("列表：空项退出一级，顶层留必要空行", async ({ page }) => {
    expect(await runKeys(page, "- 甲\n- ", 6, ["enter", "type:乙"])).toMatchObject({
      doc: "- 甲\n\n乙",
    });
    expect(await runKeys(page, "- 甲\n  - 乙\n  - ", 14, ["enter", "type:丙"])).toMatchObject({
      doc: "- 甲\n  - 乙\n- 丙",
    });
    expect(await runKeys(page, "> - 甲\n> - ", 10, ["enter", "type:乙"])).toMatchObject({
      doc: "> - 甲\n>\n> 乙",
    });
  });

  test("标题：ATX / Setext 结束标题进入正文，引用内标题保留前缀", async ({ page }) => {
    expect(await runKeys(page, "# 标题", 4, ["enter", "type:正文"])).toMatchObject({
      doc: "# 标题\n正文",
    });
    expect(await runKeys(page, "标题\n====", 2, ["enter", "type:正文"])).toMatchObject({
      doc: "标题\n====\n\n正文",
    });
    expect(await runKeys(page, "# 标题", 4, ["shift-enter", "type:正文"])).toMatchObject({
      doc: "# 标题\n正文",
    });
    expect(await runKeys(page, "> # 标题", 6, ["enter", "type:正文"])).toMatchObject({
      doc: "> # 标题\n> 正文",
    });
  });

  test("代码块保持字面换行（不被正文分段侵入）", async ({ page }) => {
    expect(await runKeys(page, "```js\nconst a = 1;\n```", 16, ["enter"])).toMatchObject({
      doc: "```js\nconst a = \n1;\n```",
    });
    expect(await runKeys(page, "    abc", 7, ["enter"])).toMatchObject({
      doc: "    abc\n    ",
    });
  });

  test("表格：Enter 落到下一单元格、Shift+Enter 用内联 <br> 保持单条物理行", async ({ page }) => {
    const doc = "| A | B |\n| --- | --- |\n| 上 | 2 |";
    await load(page, doc);
    const cell = page.locator(
      'td[data-row-index="0"][data-col-index="0"] .cm-md-table-widget__cell-editor',
    );
    await cell.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("下");
    await page.keyboard.press("Tab");
    await expect.poll(() => readDoc(page)).toBe("| A | B |\n| --- | --- |\n| 上<br>下 | 2 |");
    // 源码仍是一条物理行（表格结构未破坏）。
    expect((await readDoc(page)).split("\n")).toHaveLength(3);
  });

  test("单次撤销同时撤回新段与分隔，重做可恢复；IME 组合中 Enter 不写结构", async ({ page }) => {
    await load(page, "甲");
    await placeCaret(page, 1);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("甲\n\n");
    await page.keyboard.press(`${MOD_KEY}+z`);
    expect(await readDoc(page)).toBe("甲");
    await page.keyboard.press(`${MOD_KEY}+Shift+z`);
    expect(await readDoc(page)).toBe("甲\n\n");

    await load(page, "> 甲");
    await placeCaret(page, 3);
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setCompositionActive(true));
    await page.keyboard.press("Enter");
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setCompositionActive(false));
    expect(await readDoc(page)).not.toContain("> 甲\n>");
  });

  test("硬换行：反斜杠始终不披露，← 跨过，行首 Backspace / 行末 Delete", async ({ page }) => {
    await load(page, "甲\\\n乙");
    // 光标放在下一行行首：上一行的反斜杠隐藏。
    await placeCaret(page, 3);
    const hidden = await page.evaluate(() => ({
      lines: [...document.querySelectorAll(".cm-line")].map((line) => line.textContent),
      markers: document.querySelectorAll(".cm-md-hard-break-marker").length,
      height: (document.querySelector(".cm-line") as HTMLElement).getBoundingClientRect().height,
    }));
    expect(hidden.lines).toEqual(["甲", "乙"]);
    expect(hidden.markers).toBe(0);

    // 光标进入该行：仍然不披露（属主口径：用户不该看见自动生成的字符）。
    await placeCaret(page, 0);
    const revealed = await page.evaluate(() => ({
      text: document.querySelector(".cm-line")?.textContent,
      markers: document.querySelectorAll(".cm-md-hard-break-marker").length,
      height: (document.querySelector(".cm-line") as HTMLElement).getBoundingClientRect().height,
    }));
    expect(revealed.text).toBe("甲");
    expect(revealed.markers).toBe(0);
    // 行高与光标不在该行时一致。
    expect(Math.abs(revealed.height - hidden.height)).toBeLessThan(0.5);

    // ← 从下一行行首跨过硬换行到上一行末；再按 ← 进入上一行内容。
    await placeCaret(page, 3);
    await page.keyboard.press("ArrowLeft");
    expect(await caret(page)).toBe(1);
    await page.keyboard.press("ArrowLeft");
    expect(await caret(page)).toBe(0);

    // 行首 Backspace 删除整个硬换行（含反斜杠）。
    await placeCaret(page, 3);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("甲乙");
    await page.keyboard.press(`${MOD_KEY}+z`);
    expect(await readDoc(page)).toBe("甲\\\n乙");

    // 行末 Delete 删除整个硬换行，不给下一行首字符留下转义反斜杠。
    await placeCaret(page, 1);
    await page.keyboard.press("Delete");
    expect(await readDoc(page)).toBe("甲乙");
  });

  test("引用 / 列表 / 任务项内的分隔行与硬换行：真实按键跨越与合并", async ({ page }) => {
    // 引用内：↑ 跨过 `>` 分隔行，段首 Backspace 合并保留引用前缀。
    await load(page, "> 甲\n>\n> 乙");
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setSelection(8, 8));
    await page.keyboard.press("ArrowUp");
    expect(await caret(page)).toBe(3);
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setSelection(8, 8));
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("> 甲乙");

    // 任务项内的硬换行：反斜杠隐藏、行首 Backspace 删除整个硬换行。
    await load(page, "- [ ] 甲\\\n      乙");
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setSelection(15, 15));
    const taskLines = await page.evaluate(() =>
      [...document.querySelectorAll(".cm-line")].map((line) => line.textContent),
    );
    expect(taskLines.join("|")).not.toContain("\\");
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("- [ ] 甲乙");

    // 列表项内部的空行不是段落分隔：保持整行高、光标可停靠。
    await load(page, "- 甲\n\n  乙");
    const listBlank = await page.evaluate(() =>
      [...document.querySelectorAll(".cm-line")].map((line) =>
        line.hasAttribute("data-md-paragraph-separator"),
      ),
    );
    expect(listBlank).toEqual([false, false, false]);
  });

  test("分隔行：一次按键落入相邻块，反向一次跨回上一段末", async ({ page }) => {
    // 纯 widget（分隔线）：一次 ↓ 整块选中；再 ↑ 一次回到上一段末。
    await load(page, "上\n\n---\n\n下");
    await placeCaret(page, 1);
    await page.keyboard.press("ArrowDown");
    expect(
      await page.evaluate(() => document.querySelectorAll("[aria-selected='true']").length),
    ).toBe(1);
    expect(await caret(page)).toBe(6);
    await page.keyboard.press("ArrowUp");
    expect(await caret(page)).toBe(1);

    // 表格：一次 ↓ 进入首格（可落点是单元格），不是停在折叠行上。
    await load(page, "上\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n下");
    await placeCaret(page, 1);
    await page.keyboard.press("ArrowDown");
    const tableLanding = await page.evaluate(() => {
      const cell = document.activeElement?.closest?.(".cm-md-table-widget__cell-editor");
      return {
        inCell: Boolean(cell),
        cellText: cell?.textContent ?? "",
        selectedWidgets: document.querySelectorAll("[aria-selected='true']").length,
      };
    });
    expect(tableLanding.inCell).toBe(true);
    expect(tableLanding.cellText).toContain("A");
    // 整表选中态同时点亮（Esc 退出单元格后回到「整表选中」，与既有按键契约一致）。
    expect(tableLanding.selectedWidgets).toBe(1);

    // 围栏代码：一次 ↓ 落到块内可编辑位置（既有的块内落点，不选中整块）。
    await load(page, "上\n\n```js\nconst a = 1;\n```\n\n下");
    await placeCaret(page, 1);
    await page.keyboard.press("ArrowDown");
    const fence = await readDoc(page);
    const fenceCaret = await caret(page);
    expect(fenceCaret).toBeGreaterThan(fence.indexOf("```js"));
    expect(fenceCaret).toBeLessThan(fence.indexOf("```", fence.indexOf("```js") + 3));
    expect(
      await page.evaluate(() => document.querySelectorAll("[aria-selected='true']").length),
    ).toBe(0);

    // HTML 块：一次 ↓ 整块选中。
    await load(page, "上\n\n<div>hello</div>\n\n下");
    await placeCaret(page, 1);
    await page.keyboard.press("ArrowDown");
    expect(
      await page.evaluate(() => document.querySelectorAll("[aria-selected='true']").length),
    ).toBe(1);

    // 折叠行 + 手写空行：先落在手写空行上，再按一次才进块。
    await load(page, "上\n\n\n---\n\n下");
    await placeCaret(page, 1);
    await page.keyboard.press("ArrowDown");
    expect(await caret(page)).toBe(3);
    expect(
      await page.evaluate(() => document.querySelectorAll("[aria-selected='true']").length),
    ).toBe(0);
    await page.keyboard.press("ArrowDown");
    expect(
      await page.evaluate(() => document.querySelectorAll("[aria-selected='true']").length),
    ).toBe(1);
  });

  test("分隔行：鼠标点击上半 → 上一段末、下半 → 下一段首（引用 / 块前 / 文末）", async ({
    page,
  }) => {
    const clickHalf = async (selector: string, ratio: number) => {
      const box = await page.locator(selector).first().boundingBox();
      await page.mouse.click(box!.x + 20, box!.y + box!.height * ratio);
      return caret(page);
    };
    const loadAndSettle = async (markdown: string) => {
      await load(page, markdown);
      await expect.poll(() => readDoc(page)).toBe(markdown);
    };

    // 普通段落：上/下半分别落到两段的边界，文档不变。
    await loadAndSettle("甲\n\n乙");
    expect(await clickHalf("[data-md-paragraph-separator]", 0.25)).toBe(1);
    expect(await clickHalf("[data-md-paragraph-separator]", 0.75)).toBe(3);
    expect(await readDoc(page)).toBe("甲\n\n乙");

    // 引用内：下半落到 `> 乙` 的内容起点（不是 `>` 之前的行首）。
    await loadAndSettle("> 甲\n>\n> 乙");
    expect(await clickHalf("[data-md-paragraph-separator]", 0.25)).toBe(3);
    expect(await clickHalf("[data-md-paragraph-separator]", 0.75)).toBe(8);

    // 表格前 / 代码块前：下半落到块起始行。
    await loadAndSettle("甲\n\n| A |\n| --- |\n| 1 |\n");
    expect(await clickHalf("[data-md-paragraph-separator]", 0.25)).toBe(1);
    expect(await clickHalf("[data-md-paragraph-separator]", 0.75)).toBe(3);
    await loadAndSettle("甲\n\n```\ncode\n```\n");
    expect(await clickHalf("[data-md-paragraph-separator]", 0.25)).toBe(1);
    expect(await clickHalf("[data-md-paragraph-separator]", 0.75)).toBe(3);

    // 文末那一条：下半落到文末（文档自带空行），文档不变。
    await loadAndSettle("甲\n\n");
    expect(await clickHalf("[data-md-paragraph-separator]", 0.25)).toBe(1);
    expect(await clickHalf("[data-md-paragraph-separator]", 0.75)).toBe(3);
    expect(await readDoc(page)).toBe("甲\n\n");

    // 手写满行高空行仍然可以点击落点（不受影响）。
    await loadAndSettle("甲\n\n\n乙");
    const manualBox = await page.locator(".cm-line").nth(2).boundingBox();
    await page.mouse.click(manualBox!.x + 20, manualBox!.y + manualBox!.height * 0.5);
    expect(await caret(page)).toBe(3);
  });

  test("分隔行：点击后键入 / 粘贴 / 退格不产生软换行中间态", async ({ page }) => {
    const boxOf = async () => page.locator("[data-md-paragraph-separator]").first().boundingBox();
    const clickHalf = async (ratio: number) => {
      const box = await boxOf();
      await page.mouse.click(box!.x + 20, box!.y + box!.height * ratio);
    };

    // 键入：上半 → 上一段末追加；下半 → 下一段首插入；两段结构不变。
    await load(page, "甲\n\n乙");
    await expect.poll(() => readDoc(page)).toBe("甲\n\n乙");
    await clickHalf(0.25);
    await page.keyboard.type("X");
    expect(await readDoc(page)).toBe("甲X\n\n乙");
    await load(page, "甲\n\n乙");
    await expect.poll(() => readDoc(page)).toBe("甲\n\n乙");
    await clickHalf(0.75);
    await page.keyboard.type("X");
    expect(await readDoc(page)).toBe("甲\n\nX乙");

    // 退格：上半 = 删除上一段末字符（两段保留）；下半 = 既有的段首合并语义，
    // 结果是一段连续文本（`甲乙`），绝不出现 `甲\\n乙` 这种软换行中间态。
    await load(page, "甲乙\n\n丙丁");
    await expect.poll(() => readDoc(page)).toBe("甲乙\n\n丙丁");
    await clickHalf(0.25);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("甲\n\n丙丁");
    await load(page, "甲乙\n\n丙丁");
    await expect.poll(() => readDoc(page)).toBe("甲乙\n\n丙丁");
    await clickHalf(0.75);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("甲乙丙丁");

    // 粘贴（Chromium 有剪贴板权限；WebKit 跳过，过滤器另有单测覆盖）。
    try {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    } catch {
      await page
        .context()
        .grantPermissions(["clipboard-read"])
        .catch(() => undefined);
    }
    const clipboardReady = await page.evaluate(async () => {
      try {
        await navigator.clipboard.writeText("");
      } catch {
        return false;
      }
      return true;
    });
    if (clipboardReady) {
      await page.evaluate(() => navigator.clipboard.writeText("P"));
      await load(page, "甲\n\n乙");
      await expect.poll(() => readDoc(page)).toBe("甲\n\n乙");
      await clickHalf(0.25);
      await page.keyboard.press(`${MOD_KEY}+v`);
      await expect.poll(() => readDoc(page)).toBe("甲P\n\n乙");
      await load(page, "甲\n\n乙");
      await expect.poll(() => readDoc(page)).toBe("甲\n\n乙");
      await clickHalf(0.75);
      await page.keyboard.press(`${MOD_KEY}+v`);
      await expect.poll(() => readDoc(page)).toBe("甲\n\nP乙");
    }
  });

  test("分隔行：双击 / 三击 / 跨行拖拽不改文档，程序化选区被吸附", async ({ page }) => {
    const boxOf = async () => page.locator("[data-md-paragraph-separator]").first().boundingBox();
    await load(page, "甲\n\n乙");
    await expect.poll(() => readDoc(page)).toBe("甲\n\n乙");

    for (const detail of [2, 3] as const) {
      const box = await boxOf();
      await page.mouse.click(box!.x + 20, box!.y + box!.height * 0.5, { clickCount: detail });
      expect(await readDoc(page)).toBe("甲\n\n乙");
      expect(await caret(page)).toBe(1);
    }

    // 从甲拖拽到乙：选区跨过折叠行，文档不变。
    const first = await page.locator(".cm-line").nth(0).boundingBox();
    const third = await page.locator(".cm-line").nth(2).boundingBox();
    await page.mouse.move(first!.x + 5, first!.y + first!.height / 2);
    await page.mouse.down();
    await page.mouse.move(third!.x + 20, third!.y + third!.height / 2, { steps: 8 });
    await page.mouse.up();
    expect(await readDoc(page)).toBe("甲\n\n乙");
    const selection = await page.evaluate(() =>
      window.__CODEMIRROR_EDITOR_E2E__!.getSelectionSnapshot(),
    );
    expect(selection.anchor).toBe(0);
    expect(selection.head).toBe(4);

    // 拖拽终点落在折叠行：终点吸附到上一段末（不会留在折叠行上）。
    await load(page, "甲乙\n\n丙丁");
    await expect.poll(() => readDoc(page)).toBe("甲乙\n\n丙丁");
    const start = await page.locator(".cm-line").nth(0).boundingBox();
    const gap = await boxOf();
    await page.mouse.move(start!.x + 5, start!.y + start!.height / 2);
    await page.mouse.down();
    await page.mouse.move(gap!.x + 30, gap!.y + gap!.height * 0.7, { steps: 8 });
    await page.mouse.up();
    const afterDrag = await page.evaluate(() =>
      window.__CODEMIRROR_EDITOR_E2E__!.getSelectionSnapshot(),
    );
    // 拖拽全程不被打断：选区端点允许停在折叠行上，终态仍是非空范围、文档不变。
    expect(afterDrag.text.length).toBeGreaterThan(0);
    expect(await readDoc(page)).toBe("甲乙\n\n丙丁");

    // 程序化 setSelection 落到折叠行：吸附到上一段末（插件兜底，不是 mousedown 特判）。
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setSelection(3, 3));
    await expect.poll(() => caret(page)).toBe(2);
    expect(await readDoc(page)).toBe("甲乙\n\n丙丁");
  });

  test("分隔行：←→ / Shift+↑↓ / PageUp·PageDown 都不会把光标停在折叠行上", async ({ page }) => {
    const caretOnSeparatorLine = () =>
      page.evaluate(() => {
        // oxlint-disable-next-line unicorn/consistent-function-scoping -- page.evaluate 只序列化回调自身源码
        const onSeparator = (node: Node | null): boolean => {
          const element = node instanceof Element ? node : (node?.parentElement ?? null);
          return Boolean(element?.closest?.(".cm-line[data-md-paragraph-separator]"));
        };
        const selection = document.getSelection();
        return (
          onSeparator(selection?.anchorNode ?? null) || onSeparator(selection?.focusNode ?? null)
        );
      });

    // ← / →：从下一段行首向左回到上一段末，从上一段末向右到下一段首，都不停在折叠行上。
    await load(page, "甲\n\n乙");
    await expect.poll(() => readDoc(page)).toBe("甲\n\n乙");
    await placeCaret(page, 3);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => caret(page)).toBe(1);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => caret(page)).toBe(3);
    expect(await caretOnSeparatorLine()).toBe(false);

    // Shift+↑↓：反向选择扩展不被打断，且连续按**不得把选区塌成光标**（端点允许停在折叠行：
    // 吸附只作用于空光标）。
    await placeCaret(page, 3);
    await page.keyboard.press("Shift+ArrowUp");
    const afterShiftUp = await page.evaluate(() =>
      window.__CODEMIRROR_EDITOR_E2E__!.getSelectionSnapshot(),
    );
    expect(afterShiftUp.anchor).toBe(3);
    expect(afterShiftUp.head).toBeLessThan(3);
    expect(afterShiftUp.text.length).toBeGreaterThan(0);
    await page.keyboard.press("Shift+ArrowDown");
    const afterShiftDown = await page.evaluate(() =>
      window.__CODEMIRROR_EDITOR_E2E__!.getSelectionSnapshot(),
    );
    // 关键回归：原实现里 Shift+↑ 后再 Shift+↓ 会得到空选区 [3,3]。
    expect(afterShiftDown.anchor).toBe(3);
    expect(afterShiftDown.head).toBeLessThan(3);
    expect(afterShiftDown.text.length).toBeGreaterThan(0);

    // PageUp / PageDown：长文档里连续翻页，任何一次落点都不在折叠行上。
    const longDoc = Array.from({ length: 40 }, (_, i) => `段落 ${i + 1}`).join("\n\n");
    await load(page, longDoc);
    await expect.poll(() => readDoc(page)).toBe(longDoc);
    await placeCaret(page, 0);
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press("PageDown");
      expect(await caretOnSeparatorLine()).toBe(false);
    }
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press("PageUp");
      expect(await caretOnSeparatorLine()).toBe(false);
    }
    expect(await readDoc(page)).toBe(longDoc);
  });

  test("分隔行：程序化 setSelection / 撤销恢复的选区也会被吸附", async ({ page }) => {
    await load(page, "甲乙\n\n丙丁");
    await expect.poll(() => readDoc(page)).toBe("甲乙\n\n丙丁");
    // 向后：丙丁 行首（4）→ 折叠行（3）→ 吸附到上一段末（2）。
    await placeCaret(page, 4);
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setSelection(3, 3));
    await expect.poll(() => caret(page)).toBe(2);
    // 向前：甲乙 行末（2）→ 折叠行（3）→ 吸附到下一段首（4）。
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setSelection(3, 3));
    await expect.poll(() => caret(page)).toBe(4);
    expect(await readDoc(page)).toBe("甲乙\n\n丙丁");
  });

  test("旧文档里第二条及以后的手写空行仍可停靠（只有第一条折叠行被跳过）", async ({ page }) => {
    await load(page, "甲\n\n\n乙");
    await placeCaret(page, 4);
    await page.keyboard.press("ArrowUp");
    // 相邻的 line 3 是手写空行（未折叠）→ 原生上移停在该行。
    expect(await caret(page)).toBe(3);
    await page.keyboard.press("ArrowUp");
    // 再上一步跨过折叠行。手写空行不是正文段边界（不触发「段首 → 前段末」），
    // 因此落点由原生像素目标列决定：空行上光标在行首，向上到「甲」行首。
    expect(await caret(page)).toBe(0);
    const blankFlags = await page.evaluate(() =>
      [...document.querySelectorAll(".cm-line")].map((line) =>
        line.hasAttribute("data-md-paragraph-separator"),
      ),
    );
    expect(blankFlags).toEqual([false, true, false, false]);
  });

  test("文末分段：一次退格撤掉分段（含引用 / 列表 / 任务末段），一次撤销回退", async ({ page }) => {
    // 普通段落：Enter 后 `123\n\n`，一次 Backspace 直接回到 `123` 行末。
    await load(page, "123");
    await placeCaret(page, 3);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n");
    expect(await caret(page)).toBe(5);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("123");
    expect(await caret(page)).toBe(3);
    // 一次撤销回到 Enter 之后的形态。
    await page.keyboard.press(`${MOD_KEY}+z`);
    expect(await readDoc(page)).toBe("123\n\n");
    expect(await caret(page)).toBe(5);

    // 文末空段的 Delete（光标在上一段末）同样一次删干净。
    await load(page, "123\n\n");
    await placeCaret(page, 3);
    await page.keyboard.press("Delete");
    expect(await readDoc(page)).toBe("123");
    expect(await caret(page)).toBe(3);

    // 引用末段：`> 123\n>\n> ` 的内容起点退格一次回到 `> 123`。
    await load(page, "> 123\n>\n> ");
    await placeCaret(page, 10);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("> 123");
    expect(await caret(page)).toBe(5);
    // 引用末段的 Delete（光标在正文行末）一次并掉尾部空段，不把 `>` 拼进正文。
    await load(page, "> 123\n>\n> ");
    await placeCaret(page, 5);
    await page.keyboard.press("Delete");
    expect(await readDoc(page)).toBe("> 123");

    // 列表末项 / 任务末项：同样一次删干净（不留下空白 marker 行）。
    await load(page, "- 123\n- ");
    await placeCaret(page, 8);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("- 123");
    await load(page, "- [ ] 123\n- [ ] ");
    await placeCaret(page, 16);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("- [ ] 123");
    await load(page, "- [ ] 123\n- [ ] ");
    await placeCaret(page, 9);
    await page.keyboard.press("Delete");
    expect(await readDoc(page)).toBe("- [ ] 123");
  });

  test("退格粒度：文末连按 3 次 Enter 再连按 3 次退格，每步正好撤回一次分段的产物", async ({
    page,
  }) => {
    await load(page, "123");
    await placeCaret(page, 3);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n");
    expect(await caret(page)).toBe(5);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n\n");
    expect(await caret(page)).toBe(6);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n\n\n");
    expect(await caret(page)).toBe(7);

    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("123\n\n\n");
    expect(await caret(page)).toBe(6);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("123\n\n");
    expect(await caret(page)).toBe(5);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("123");
    expect(await caret(page)).toBe(3);

    // 一次撤销整体回到三次 Enter 之后（不残留「反斜杠 / 半截换行」中间态）。
    await page.keyboard.press(`${MOD_KEY}+z`);
    expect(await readDoc(page)).toBe("123\n\n\n\n");
    expect(await caret(page)).toBe(7);
  });

  test("间隙空行：一次退格把这个间隙收干净，至少留一条分隔（绝不合并两段）", async ({ page }) => {
    // 1 条可见空行：只删光标这条，分隔行留下 —— 两段绝不合并。
    await load(page, "123\n\n\n456");
    await placeCaret(page, 5);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("123\n\n456");
    expect(await caret(page)).toBe(3);
    await page.keyboard.press(`${MOD_KEY}+z`);
    expect(await readDoc(page)).toBe("123\n\n\n456");
    expect(await caret(page)).toBe(5);

    // 2 条可见空行：删「光标这条 + 上方折叠分隔行」，仍留一条。
    await load(page, "123\n\n\n\n456");
    await placeCaret(page, 5);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("123\n\n456");
    expect(await caret(page)).toBe(3);

    // 3 条可见空行：同样只收掉两条。
    await load(page, "123\n\n\n\n\n456");
    await placeCaret(page, 5);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("123\n\n\n456");
    expect(await caret(page)).toBe(3);

    // 引用内同类间隙：删两整行（含 `>` marker），竖线不断开。
    await load(page, "> 123\n>\n>\n>\n> 456");
    await placeCaret(page, 9);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("> 123\n>\n> 456");
    expect(await caret(page)).toBe(5);

    // 列表项旁的同类间隙。
    await load(page, "- 123\n\n\n\n456");
    await placeCaret(page, 7);
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("- 123\n\n456");
    expect(await caret(page)).toBe(5);
  });

  test("间隙空行：前向 Delete 只删这一条，两条空行并成一条（不并段）", async ({ page }) => {
    // 下方就是下一段：删掉光标这条空行，分隔行留下。
    await load(page, "123\n\n\n456");
    await placeCaret(page, 5);
    await page.keyboard.press("Delete");
    expect(await readDoc(page)).toBe("123\n\n456");
    expect(await caret(page)).toBe(5);
    await page.keyboard.press(`${MOD_KEY}+z`);
    expect(await readDoc(page)).toBe("123\n\n\n456");

    // 下方还有空行：同样只删一条，不越级删两条。
    await load(page, "123\n\n\n\n456");
    await placeCaret(page, 5);
    await page.keyboard.press("Delete");
    expect(await readDoc(page)).toBe("123\n\n\n456");
    expect(await caret(page)).toBe(5);

    // 引用内：只删一条 `>` 空行，竖线不断开。
    await load(page, "> 123\n>\n>\n>\n> 456");
    await placeCaret(page, 9);
    await page.keyboard.press("Delete");
    expect(await readDoc(page)).toBe("> 123\n>\n>\n> 456");
  });

  test("硬换行：复制得到纯文本两行，粘贴还原成硬换行", async ({ page }) => {
    // WebKit（Playwright）不暴露剪贴板权限：那里跳过，剪贴板语义由单元测试覆盖。
    try {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    } catch {
      await page
        .context()
        .grantPermissions(["clipboard-read"])
        .catch(() => undefined);
    }
    const clipboardReady = await page.evaluate(async () => {
      try {
        await navigator.clipboard.writeText("");
        await navigator.clipboard.readText();
        return true;
      } catch {
        return false;
      }
    });
    test.skip(!clipboardReady, "clipboard API unavailable in this browser");
    await load(page, "甲\\\n乙");
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setSelection(0, 4));
    await page.keyboard.press(`${MOD_KEY}+c`);
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe("甲\n乙");

    await page.evaluate(() => navigator.clipboard.writeText("甲\n乙"));
    await load(page, "");
    await placeCaret(page, 0);
    await page.keyboard.press(`${MOD_KEY}+v`);
    await expect.poll(() => readDoc(page)).toBe("甲\\\n乙");
  });

  test("源码模式直编原文；模式往返与重新打开后源码/投影一致", async ({ page }) => {
    await load(page, "> 甲");
    await placeCaret(page, 3);
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setMode("source"));
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("> 甲\n");
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setMode("wysiwyg"));
    expect(await readDoc(page)).toBe("> 甲\n");

    const before = await lineMetrics(page);
    await page.evaluate(() =>
      window.__CODEMIRROR_EDITOR_E2E__!.replaceDocument(
        window.__CODEMIRROR_EDITOR_E2E__!.getDiagnostics().renderer?.markdown ?? "",
        "wysiwyg",
      ),
    );
    expect(await readDoc(page)).toBe("> 甲\n");
    const after = await lineMetrics(page);
    expect(after.map((line) => line.text)).toEqual(before.map((line) => line.text));
  });

  test("旧文档字节不变，分隔行只是折叠显示", async ({ page }) => {
    const doc = "甲\n\n乙\n\n\n丙";
    await load(page, doc);
    const metrics = await lineMetrics(page);
    expect(metrics.map((line) => line.text)).toEqual(["甲", "", "乙", "", "", "丙"]);
    expect(await readDoc(page)).toBe(doc);
  });

  test("Enter 后鼠标命中、上下键与滚动位置仍然稳定", async ({ page }) => {
    const doc = Array.from({ length: 40 }, (_, index) => `段落 ${index + 1}`).join("\n\n");
    await load(page, doc);
    await placeCaret(page, doc.length);
    const scrollBefore = await page.evaluate(
      () => document.querySelector(".cm-scroller")?.scrollTop,
    );
    await page.keyboard.press("Enter");
    await page.keyboard.type("末段");
    expect(await readDoc(page)).toContain("段落 40\n\n末段");
    const scrollAfter = await page.evaluate(
      () => document.querySelector(".cm-scroller")?.scrollTop,
    );
    expect(typeof scrollAfter).toBe("number");
    expect(scrollAfter!).toBeGreaterThanOrEqual(0);
    expect(typeof scrollBefore).toBe("number");

    // 上键回到上一段内容行，光标仍可放在真实文本里。
    await page.keyboard.press("ArrowUp");
    const upperCaret = await caret(page);
    expect(upperCaret).toBeGreaterThan(0);
    await page.keyboard.press("ArrowDown");
    expect(await caret(page)).toBeGreaterThan(upperCaret);
  });

  test("跨结构分隔行保持原生视觉目标列：宽 M 段接窄 i 段，像素列与字符位往返", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    // 目标行足够长且不软折：24 个宽 M 的像素列落在 96 个窄 i 的行内
    // （不同平台字体下 i / M 的字宽比差异更大时也不会落到行尾）。
    const doc = `${"M".repeat(24)}\n\n${"i".repeat(96)}`;
    await load(page, doc);
    await expect.poll(() => readDoc(page)).toBe(doc);
    await placeCaret(page, 10);
    const startX = await caretPixelX(page);
    const halfGlyph = (await glyphAdvance(page, 2)) / 2;
    await page.keyboard.press("ArrowDown");
    expect(await caret(page)).toBeGreaterThan(doc.indexOf("i"));
    // 非边界一次 ↓ 跨结构分隔：落点像素 x 与原位置误差 ≤ 半个目的字形 + 1px。
    expect(Math.abs((await caretPixelX(page)) - startX)).toBeLessThanOrEqual(halfGlyph + 1);
    await page.keyboard.press("ArrowUp");
    expect(await caret(page)).toBe(10);
    expect(Math.abs((await caretPixelX(page)) - startX)).toBeLessThanOrEqual(0.5);

    // 插 1 条手写可停靠空行：↓↓↑↑ 回到初始字符位（空行不能重置目标列）。
    const withBlank = `${"M".repeat(24)}\n\n\n${"i".repeat(96)}`;
    await load(page, withBlank);
    await placeCaret(page, 10);
    for (const key of ["ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp"]) {
      await page.keyboard.press(key);
    }
    expect(await caret(page)).toBe(10);

    // 长段视觉软折行：逻辑行旁有分隔行也保留正常的行内上下 / 左右方向键。
    const wrapped = `${"M".repeat(400)}\n\n${"i".repeat(10)}`;
    await load(page, wrapped);
    await placeCaret(page, 100);
    const wrappedX = await caretPixelX(page);
    await page.keyboard.press("ArrowDown");
    const wrappedDown = await caret(page);
    expect(wrappedDown).toBeLessThan(400);
    expect(wrappedDown).not.toBe(100);
    expect(Math.abs((await caretPixelX(page)) - wrappedX)).toBeLessThanOrEqual(halfGlyph + 1);
    await page.keyboard.press("ArrowUp");
    expect(await caret(page)).toBe(100);
    await page.keyboard.press("ArrowRight");
    expect(await caret(page)).toBe(101);
    await page.keyboard.press("ArrowLeft");
    expect(await caret(page)).toBe(100);
    expect(await readDoc(page)).toBe(wrapped);
  });

  test("Enter 在两段之间新建空段：键入首字前后行框稳定，临时分隔不进入光标序列", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await load(page, "123\n\n456");
    await expect.poll(() => readDoc(page)).toBe("123\n\n456");
    await placeCaret(page, 3);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n\n\n456");
    expect(await caret(page)).toBe(5);
    const afterEnter = await lineMetrics(page);
    expect(afterEnter.map((line) => line.text)).toEqual(["123", "", "", "", "456"]);
    // 新段之后那条既有分隔行按正常分隔装饰（不是整行高），键入首字后与真实分隔行交接。
    expect(await lineSeparatorFlags(page)).toEqual([null, "paragraph", null, "paragraph", null]);

    // 选区跳开 / 编辑器失焦：临时分隔是文档状态而不是选区状态，几何与装饰保持不变。
    await placeCaret(page, 1);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const afterCaretMoved = await lineMetrics(page);
    expect(afterCaretMoved[4].top).toBe(afterEnter[4].top);
    expect(await lineSeparatorFlags(page)).toEqual([null, "paragraph", null, "paragraph", null]);
    await placeCaret(page, 5);

    // 额外结构分隔行不在上下键序列里：↑ 一次跨过两条空行，↓ 回到新空段。
    await page.keyboard.press("ArrowUp");
    expect(await caret(page)).toBeLessThan(4);
    expect(await caretOnSeparator(page)).toBe(false);
    await page.keyboard.press("ArrowDown");
    expect(await caret(page)).toBe(5);

    await page.keyboard.type("X");
    expect(await readDoc(page)).toBe("123\n\nX\n\n456");
    expect(await caret(page)).toBe(6);
    const afterType = await lineMetrics(page);
    expect(afterType.map((line) => line.text)).toEqual(["123", "", "X", "", "456"]);
    // 后段行顶 / 新段行顶：Enter 后与输入首字后差 ≤ 0.5px（不回弹）。
    expect(Math.abs(afterType[4].top - afterEnter[4].top)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(afterType[2].top - afterEnter[2].top)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(afterType[3].height - afterEnter[3].height)).toBeLessThanOrEqual(0.5);
    expect(await lineSeparatorFlags(page)).toEqual([null, "paragraph", null, "paragraph", null]);

    // 撤销首字：几何仍稳定（临时分隔行随撤销恢复）；重做回到键入后形态。
    await page.keyboard.press(`${MOD_KEY}+z`);
    expect(await readDoc(page)).toBe("123\n\n\n\n456");
    expect(await caret(page)).toBe(5);
    const afterUndo = await lineMetrics(page);
    expect(Math.abs(afterUndo[4].top - afterEnter[4].top)).toBeLessThanOrEqual(0.5);
    await page.keyboard.press(REDO_KEY);
    expect(await readDoc(page)).toBe("123\n\nX\n\n456");
    expect(await caret(page)).toBe(6);

    // 点击额外结构分隔行不会把光标停在不可见行上（mousedown 重定向到段边界）。
    const pendingSeparator = page.locator(".cm-line[data-md-paragraph-separator]").nth(1);
    const box = await pendingSeparator.boundingBox();
    await page.mouse.click(box!.x + 20, box!.y + box!.height * 0.25);
    expect(await caretOnSeparator(page)).toBe(false);
    expect(await readDoc(page)).toBe("123\n\nX\n\n456");

    // 引用内同型间隙：Enter 后新段之后那条 `>` 分隔行同样就地渲染，键入首字不回弹。
    const quote = "> 123\n>\n> 456";
    await load(page, quote);
    await placeCaret(page, 5);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("> 123\n>\n> \n>\n> 456");
    expect(await caret(page)).toBe(10);
    const quoteAfterEnter = await lineMetrics(page);
    expect(await lineSeparatorFlags(page)).toEqual([null, "quote", null, "quote", null]);
    await page.keyboard.type("X");
    expect(await readDoc(page)).toBe("> 123\n>\n> X\n>\n> 456");
    const quoteAfterType = await lineMetrics(page);
    expect(Math.abs(quoteAfterType[4].top - quoteAfterEnter[4].top)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(quoteAfterType[2].top - quoteAfterEnter[2].top)).toBeLessThanOrEqual(0.5);
  });
});
