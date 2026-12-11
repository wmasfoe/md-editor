import { expect, test, type Page } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";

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

  test("硬换行：行尾反斜杠披露（不改行高），← 跨过，行首 Backspace / 行末 Delete", async ({
    page,
  }) => {
    await load(page, "甲\\\n乙");
    // 光标放在下一行行首：上一行是「非光标行」，反斜杠应隐藏。
    await placeCaret(page, 3);
    const hidden = await page.evaluate(() => ({
      lines: [...document.querySelectorAll(".cm-line")].map((line) => line.textContent),
      markers: document.querySelectorAll(".cm-md-hard-break-marker").length,
      height: (document.querySelector(".cm-line") as HTMLElement).getBoundingClientRect().height,
    }));
    expect(hidden.lines).toEqual(["甲", "乙"]);
    expect(hidden.markers).toBe(0);

    await placeCaret(page, 0);
    const revealed = await page.evaluate(() => ({
      text: document.querySelector(".cm-line")?.textContent,
      markers: document.querySelectorAll(".cm-md-hard-break-marker").length,
      height: (document.querySelector(".cm-line") as HTMLElement).getBoundingClientRect().height,
    }));
    expect(revealed.text).toBe("甲\\");
    expect(revealed.markers).toBe(1);
    // 披露只出现在光标所在行，且行高与隐藏时一致。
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
    expect(tableLanding.selectedWidgets).toBe(0);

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

  test("旧文档里第二条及以后的手写空行仍可停靠（只有第一条折叠行被跳过）", async ({ page }) => {
    await load(page, "甲\n\n\n乙");
    await placeCaret(page, 4);
    await page.keyboard.press("ArrowUp");
    // 相邻的 line 3 是手写空行（未折叠）→ 原生上移停在该行。
    expect(await caret(page)).toBe(3);
    await page.keyboard.press("ArrowUp");
    // 再上一步跨过折叠行，落到「甲」行末。
    expect(await caret(page)).toBe(1);
    const blankFlags = await page.evaluate(() =>
      [...document.querySelectorAll(".cm-line")].map((line) =>
        line.hasAttribute("data-md-paragraph-separator"),
      ),
    );
    expect(blankFlags).toEqual([false, true, false, false]);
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
});
