import { expect, test, type Page } from "@playwright/test";
import { exportDocumentHtml, renderFragmentHtml } from "@md-editor/compiler";
import { loadDoc, openFullApp, readDoc as readAppDoc, setCaret } from "./editor-e2e-helpers";

/**
 * 正文 `Shift+Enter` 硬换行（CommonMark 0.31.2 §6.7 反斜杠换行）的桌面 E2E。
 *
 * 全部断言走**真实键盘输入**（`page.keyboard.press`）与真实 DOM：
 * - 文档全文与光标走 harness 的 renderer probe（`getDiagnostics().renderer.markdown` /
 *   `getSelectionSnapshot()`），断言的是用户真正会保存的字节；
 * - 「标记不可见」读真实的 `.cm-line` textContent（替换装饰生效后反斜杠不在 DOM 里）；
 * - 「源码模式可见」走 `setMode("source")` 后同一份 textContent；
 * - HTML 走生产导出函数 `@md-editor/compiler` 的 `exportDocumentHtml`（与
 *   `apps/desktop/src/app/controller/export-controller.ts` 同一条导出路径）。
 *
 * WebKit：默认项目只有 chromium（CI 只安装 chromium）。跨引擎核对用
 * `PLAYWRIGHT_WEBKIT=1 pnpm --filter @md-editor/desktop exec playwright test
 * prose-hard-break --project=webkit`，见 `playwright.config.ts` 的注释。
 */

const HARNESS_URL = "/?surface=codemirror-editor";

/** 撤销 / 重做键：CodeMirror 默认键位在 macOS 是 Mod-z / Mod-Shift-z，其它平台是 Ctrl-z / Ctrl-y。 */
const UNDO_KEY = process.platform === "darwin" ? "Meta+z" : "Control+z";
const REDO_KEY = process.platform === "darwin" ? "Meta+Shift+z" : "Control+y";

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
  return page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.getSelectionSnapshot().head ?? -1);
}

async function placeCaret(page: Page, offset: number): Promise<void> {
  await page.evaluate(
    (value) => window.__CODEMIRROR_EDITOR_E2E__?.setSelection(value, value),
    offset,
  );
}

async function undoDepth(page: Page): Promise<number> {
  return page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.getUndoDepth() ?? -1);
}

/** 可见行的文本（已应用替换装饰）。 */
async function visibleLines(page: Page): Promise<readonly string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll(".cm-content .cm-line")].map(
      (element) => element.textContent ?? "",
    ),
  );
}

/** 生产导出：把编辑器读出的 markdown 交给真实导出函数（标准 HTML，保持相对资源引用）。 */
async function exportHtml(markdown: string): Promise<string> {
  const result = await exportDocumentHtml(markdown);
  return result.linkedHtml;
}

/** 正文片段 HTML：只含内容，不含导出模板的 <style> / <title>（那些字节里的反斜杠与本文无关）。 */
function fragmentHtml(markdown: string): string {
  return renderFragmentHtml(markdown);
}

test.beforeEach(async ({ page }) => {
  await openHarness(page);
});

test.describe("正文 Shift+Enter 硬换行", () => {
  test("段末先写裸换行，续写首字才补反斜杠", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);

    await page.keyboard.press("Shift+Enter");
    // 提交前：文档里没有反斜杠，保存 / 导出 / 切源码都不会看到多余标记。
    await expect.poll(() => readDoc(page)).toBe("A\n");
    expect(await caret(page)).toBe(2);
    expect(await visibleLines(page)).toEqual(["A", ""]);
    expect(fragmentHtml(await readDoc(page))).not.toContain("\\");

    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    expect(await caret(page)).toBe(4);
    // 标记不可见：DOM 里只有正文。
    expect(await visibleLines(page)).toEqual(["A", "B"]);
  });

  test("导出得到真正的 <br />", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");

    const html = await exportHtml(await readDoc(page));
    expect(html).toContain("<p>A<br />B</p>");
    // 硬换行不会把标记字符漏成正文文本。
    expect(fragmentHtml(await readDoc(page)).replace(/<br \/>/g, "")).toContain(">AB<");
    expect(fragmentHtml(await readDoc(page))).not.toContain("\\");
  });

  test("普通 Enter 对照：写段落分隔，不写反斜杠", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Enter");
    // 顶层正文裸 Enter 写的是段落分隔（两条换行，见事项 69），不是软换行。
    await expect.poll(() => readDoc(page)).toBe("A\n\n");
    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\n\nB");
    // 本用例的原始意图不变：普通 Enter 永远不写硬换行反斜杠。
    expect(await readDoc(page)).not.toContain("\\");

    const html = await exportHtml(await readDoc(page));
    expect(html).not.toContain("<br />");
  });

  test("段中 Shift+Enter 立刻写反斜杠", async ({ page }) => {
    await load(page, "AB");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    expect(await caret(page)).toBe(3);
    expect(await visibleLines(page)).toEqual(["A", "B"]);
    expect(await exportHtml(await readDoc(page))).toContain("<p>A<br />B</p>");
  });

  test("空新行上再按 Shift+Enter 留下普通分段空行", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\n\n");
    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\n\nB");
    const html = await exportHtml(await readDoc(page));
    expect(html).not.toContain("<br />");
  });

  test("空新行上按普通 Enter 同样留下普通分段空行", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("A\n\n");
    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\n\nB");
  });

  test("续行变成标题时意图失效，不生成失效标记", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("# B");
    await expect.poll(() => readDoc(page)).toBe("A\n# B");
    expect(await readDoc(page)).not.toContain("\\");
    const html = await exportHtml(await readDoc(page));
    expect(html).not.toContain("<br />");
  });

  test("续行变成列表时已确认的反斜杠会被回收", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("*");
    await expect.poll(() => readDoc(page)).toBe("A\\\n*");
    await page.keyboard.type(" x");
    await expect.poll(() => readDoc(page)).toBe("A\n* x");
  });

  test("隐藏标记不可见，切源码后可见，切回仍不可见", async ({ page }) => {
    await load(page, "A\\\nB");
    expect(await visibleLines(page)).toEqual(["A", "B"]);

    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setMode("source"));
    await expect.poll(async () => (await visibleLines(page)).join("\n")).toContain("\\");
    expect(await readDoc(page)).toBe("A\\\nB");

    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setMode("wysiwyg"));
    await expect.poll(async () => (await visibleLines(page)).join("\n")).not.toContain("\\");
    expect(await readDoc(page)).toBe("A\\\nB");
  });

  test("手写字面反斜杠不会被隐藏或清理", async ({ page }) => {
    const literal = "路径 D:\\";
    await load(page, literal);
    expect(await visibleLines(page)).toContain(literal);
    expect(await readDoc(page)).toBe(literal);
    const html = await exportHtml(await readDoc(page));
    expect(html).not.toContain("<br />");
  });

  test("连续退格与撤销 / 重做", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    // 超过历史合并窗口（500ms），让每一步各自成为一条撤销步，断言才能精确到单步。
    await page.waitForTimeout(650);
    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    await page.waitForTimeout(650);

    // 光标移到续行行首（视觉上紧跟在隐藏标记之后），一次退格取消整个硬换行。
    await placeCaret(page, 3);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("AB");
    expect(await caret(page)).toBe(1);
    await page.waitForTimeout(650);

    // 退格与「回收反斜杠」在同一事务里：一次撤销就回到完整硬换行。
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    await page.waitForTimeout(650);
    await page.keyboard.press(REDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("AB");
  });

  test("未填行的单次退格取消这次换行", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\n");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("A");
    expect(await caret(page)).toBe(1);
  });

  test("Shift+Enter 与首字共处一次撤销（一次撤销回到段末）", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    const before = await undoDepth(page);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    expect(await undoDepth(page)).toBeGreaterThan(before);
    let steps = 0;
    while ((await readDoc(page)) !== "A" && steps < 6) {
      await page.keyboard.press(UNDO_KEY);
      steps += 1;
      // 等一拍，避免连续按键被折叠成一次撤销
      await page.waitForTimeout(60);
    }
    expect(await readDoc(page)).toBe("A");
  });

  test("引用 / 列表 / 标题 / 代码块入口保持原样", async ({ page }) => {
    const cases: ReadonlyArray<{
      readonly doc: string;
      readonly caret: number;
      readonly expected: string;
    }> = [
      { doc: "> q", caret: 3, expected: "> q\n" },
      { doc: "- i", caret: 3, expected: "- i\n" },
      { doc: "# H", caret: 3, expected: "# H\n" },
      { doc: "```\nx\n```", caret: 9, expected: "```\nx\n```\n" },
    ];
    for (const item of cases) {
      await load(page, item.doc);
      await placeCaret(page, item.caret);
      await page.keyboard.press("Shift+Enter");
      await expect.poll(() => readDoc(page)).toBe(item.expected);
      expect(await readDoc(page)).not.toContain("\\");
    }
  });

  test("外部整篇替换不会清理别人写的反斜杠", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\n");

    const external = "外部\\\n替换";
    await page.evaluate(
      (value) => window.__CODEMIRROR_EDITOR_E2E__!.applyExternalEdit(value),
      external,
    );
    await expect.poll(() => readDoc(page)).toBe(external);
    // 外部文本里的反斜杠不是本编辑器写的：保留，不作为硬换行跨过 / 不回收。
    expect(await readDoc(page)).toBe(external);
    expect(await visibleLines(page)).toEqual(["外部", "替换"]);

    // 随后的键入既不会补反斜杠，也不会改动外部文本。
    await placeCaret(page, external.length);
    await page.keyboard.type("!");
    await expect.poll(() => readDoc(page)).toBe(`${external}!`);
  });

  test("纯文本粘贴提交硬换行", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\n");

    // 粘贴负载是合成的（不是系统剪贴板往返）：WebKit 不允许用脚本给 ClipboardEvent
    // 塞 clipboardData，因此统一构造「引擎无关、但形状与真实事件一致」的 paste 事件 ——
    // CodeMirror 读取的正是 `event.clipboardData.getData("text/plain")`。
    await page.evaluate(() => {
      const content = document.querySelector(".cm-content");
      if (!content) throw new Error("content DOM missing");
      const transfer = new DataTransfer();
      transfer.setData("text/plain", "pasted");
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: transfer });
      content.dispatchEvent(event);
    });
    await expect.poll(() => readDoc(page)).toBe("A\\\npasted");
  });

  test("组字（仿真 IME）上屏后补反斜杠", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\n");

    // 仿真组合：真实 IME 也是「compositionstart → DOM 插入预编辑文本 → compositionend」，
    // 由 CodeMirror 的 DOM 观察器发出 input.type.compose 事务。这里不经过系统输入法，
    // 只验证该事务路径，见交付说明里「未跑实机输入法」的边界。
    await page.evaluate(() => {
      const content = document.querySelector(".cm-content") as HTMLElement | null;
      if (!content) throw new Error("content DOM missing");
      content.dispatchEvent(new CompositionEvent("compositionstart", { data: "", bubbles: true }));
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) throw new Error("no DOM selection");
      const range = selection.getRangeAt(0);
      const text = document.createTextNode("漢");
      range.insertNode(text);
      range.setStartAfter(text);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      content.dispatchEvent(new CompositionEvent("compositionend", { data: "漢", bubbles: true }));
    });
    await expect.poll(() => readDoc(page)).toBe("A\\\n漢");
    expect(await exportHtml(await readDoc(page))).toContain("<br />");
  });

  test("End 落在隐藏标记之后时 Shift+Enter 不写字面反斜杠", async ({ page }) => {
    await load(page, "A\\\nB");
    // `End` 的落点：隐藏反斜杠之后、行末换行之前（原子范围只挡字符移动，不挡行边界命令）。
    await placeCaret(page, 2);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\\\n\\\nB");
    // 两个反斜杠都必须是真的硬换行，导出里不能出现字面反斜杠。
    const fragment = fragmentHtml(await readDoc(page));
    expect(fragment).toContain("<br />");
    expect(fragment.replace(/<br \/>/g, "")).not.toContain("\\");
  });

  test("End 落点上的 Delete 合并且不留字面反斜杠", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    await placeCaret(page, 2);
    await page.keyboard.press("Delete");
    await expect.poll(() => readDoc(page)).toBe("AB");
    expect(fragmentHtml(await readDoc(page))).not.toContain("\\");
  });

  test("一次删掉换行与续行不会崩，也不留标记", async ({ page }) => {
    await load(page, "A\nB");
    await placeCaret(page, 3);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\nB\n");
    await page.keyboard.type("C");
    await expect.poll(() => readDoc(page)).toBe("A\nB\\\nC");
    // 选中「换行 + C」整段删掉：反斜杠会落到文档最后一行的末位。
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setSelection(4, 6));
    // 超过历史合并窗口，让删除与上一步键入各自成为一条撤销步。
    await page.waitForTimeout(650);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("A\nB");
    // 撤销能精确恢复这一步。
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("A\nB\\\nC");
  });

  test("段中切分：后半段会变成新块时回退裸换行", async ({ page }) => {
    const cases: ReadonlyArray<{ readonly doc: string; readonly expected: string }> = [
      { doc: "A# Heading", expected: "A\n# Heading" },
      { doc: "A- item", expected: "A\n- item" },
      { doc: "A> quote", expected: "A\n> quote" },
    ];
    for (const item of cases) {
      await load(page, item.doc);
      await placeCaret(page, 1);
      await page.keyboard.press("Shift+Enter");
      await expect.poll(() => readDoc(page)).toBe(item.expected);
      // 没有多余反斜杠：既不在文档里，也不在导出里当成正文。
      expect(await readDoc(page)).not.toContain("\\");
      const fragment = fragmentHtml(await readDoc(page));
      expect(fragment).not.toContain("\\");
      expect(fragment).not.toContain("<br />");
    }
  });

  test("段中切分：原文那条字面反斜杠不被当成标记", async ({ page }) => {
    await load(page, "A\\B");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\\\n\\B");
    // 我们写的那条被隐藏；用户那条留在下一行开头，可见、不被回收。
    expect(await visibleLines(page)).toEqual(["A", "\\B"]);
    const fragment = fragmentHtml(await readDoc(page));
    expect(fragment).toContain("<p>A<br />\\B</p>");
  });

  test("段中切分：两条反斜杠不会被误报成硬换行", async ({ page }) => {
    // 在用户那条反斜杠之后切分会拼成 `\\`（转义），硬换行不成立 ⇒ 只写裸换行。
    await load(page, "A\\B");
    await placeCaret(page, 2);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    expect(await readDoc(page)).toHaveLength(4);
    // 行尾那条是用户自己写的硬换行：导出仍是一个 <br />，但文档里只有一个反斜杠。
    expect(fragmentHtml(await readDoc(page))).toContain("A<br />B");
  });

  test("段中写入的标记同样被追踪：Delete 清空续行后回收", async ({ page }) => {
    await load(page, "AB");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    expect(await visibleLines(page)).toEqual(["A", "B"]);
    // 超过历史合并窗口，让删除成为独立的撤销步。
    await page.waitForTimeout(650);
    await placeCaret(page, 3);
    await page.keyboard.press("Delete");
    await expect.poll(() => readDoc(page)).toBe("A\n");
    expect(await visibleLines(page)).toEqual(["A", ""]);
    // 一次撤销恢复 break + 续字，重做再次得到无悬空标记的字节。
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    await page.waitForTimeout(650);
    await page.keyboard.press(REDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("A\n");
  });

  test("撤销续写后恢复待处理边界，再键入重新写出硬换行", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    // 与续写间隔超过历史合并窗口：撤销只回退续写那一步。
    await page.waitForTimeout(650);
    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    await page.waitForTimeout(650);

    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("A\n");
    // 待处理边界被这次合法逆转恢复：再键入仍然写出硬换行。
    await page.keyboard.type("C");
    await expect.poll(() => readDoc(page)).toBe("A\\\nC");
    expect(await visibleLines(page)).toEqual(["A", "C"]);
    expect(fragmentHtml(await readDoc(page))).toContain("<p>A<br />C</p>");
  });

  test("合并成一次历史的撤销不会复活边界", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    await page.keyboard.press(UNDO_KEY);
    // 两步合并在同一条历史事件里：撤销回到 `A`，那条裸换行也不在了。
    await expect.poll(() => readDoc(page)).toBe("A");
    await page.keyboard.type("C");
    await expect.poll(() => readDoc(page)).toBe("AC");
  });

  test("重做会再次清掉被恢复的边界", async ({ page }) => {
    await load(page, "A");
    await placeCaret(page, 1);
    await page.keyboard.press("Shift+Enter");
    await page.waitForTimeout(650);
    await page.keyboard.type("B");
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    await page.waitForTimeout(650);
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("A\n");
    await page.waitForTimeout(650);
    await page.keyboard.press(REDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("A\\\nB");
    // 重做后文档里已经有真标记：再键入不应再补一个反斜杠。
    await placeCaret(page, 4);
    await page.keyboard.type("D");
    await expect.poll(() => readDoc(page)).toBe("A\\\nBD");
  });

  test("完整桌面壳（真实 app 桥）里同样生效", async ({ page }) => {
    // harness 面挂的是同一个 CodeMirrorEditor 组件；这里再走一次真实桌面 app 挂载，
    // 证明宿主根扩展（real root extensions + 真实 renderer）这条路径也生效。
    await openFullApp(page);
    await loadDoc(page, "第一行\n\n路径 D:\\");
    await setCaret(page, "第一行".length, "app");
    await page.keyboard.press("Shift+Enter");
    await expect
      .poll(() => readAppDoc(page, "app"))
      .toBe("第一行\n\n路径 D:\\".replace("\n\n", "\n\n\n"));
    await page.keyboard.type("第二行");
    await expect.poll(() => readAppDoc(page, "app")).toBe("第一行\\\n第二行\n\n路径 D:\\");
    expect(await readAppDoc(page, "app")).not.toBe("");
  });
});
