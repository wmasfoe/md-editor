import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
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

  test("引用 / 列表走容器续行，标题 / 代码块入口保持原样", async ({ page }) => {
    const cases: ReadonlyArray<{
      readonly doc: string;
      readonly caret: number;
      readonly expected: string;
    }> = [
      { doc: "> q", caret: 3, expected: "> q\n> " },
      { doc: "- i", caret: 3, expected: "- i\n  " },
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

// ─────────────────────────────────────────────────────────────────────────────
// 已有单个 LF 的续行 + 1280×780 长文光标可见性（真实桌面 app）
// ─────────────────────────────────────────────────────────────────────────────

const LONG_SOFT_DOC = Array.from({ length: 420 }, (_, index) => `第${index + 1}行短正文`).join(
  "\n",
);
const TEMP_CARET_DOC_PATH = "/fixtures/prose-hard-break-caret-beta-e2e.md";

interface CaretGeometry {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly scroller: { readonly top: number; readonly bottom: number; readonly height: number };
  readonly cursor: {
    readonly top: number;
    readonly bottom: number;
    readonly height: number;
  } | null;
  readonly selectionAnchor: number;
  readonly selectionHead: number;
  readonly focused: boolean;
  readonly markdown: string;
}

interface CaretFrame {
  readonly t: number;
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly scrollerTop: number | null;
  readonly scrollerBottom: number | null;
  readonly cursorTop: number | null;
  readonly cursorBottom: number | null;
  readonly selectionAnchor: number;
  readonly selectionHead: number;
  readonly markdownLength: number;
}

interface CaptureProbe {
  active: boolean;
  frames: CaretFrame[];
}

function lineEndOffset(doc: string, lineNumber: number): number {
  const lines = doc.split("\n");
  let offset = 0;
  for (let index = 0; index < lineNumber - 1; index += 1) {
    offset += (lines[index] ?? "").length + 1;
  }
  return offset + (lines[lineNumber - 1] ?? "").length;
}

async function settlePaint(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function openLongSoftDocument(page: Page): Promise<void> {
  await openFullApp(page);
  await page.evaluate(
    ({ doc, path }) => window.__MD_EDITOR_E2E__!.replaceDocument(doc, path, "wysiwyg"),
    { doc: LONG_SOFT_DOC, path: TEMP_CARET_DOC_PATH },
  );
  await expect.poll(() => readAppDoc(page, "app")).toBe(LONG_SOFT_DOC);
}

async function readCaretGeometry(page: Page): Promise<CaretGeometry> {
  return page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".cm-scroller");
    const cursor = document.querySelector<HTMLElement>(".cm-cursor, .cm-cursor-primary");
    if (!scroller || !cursor) {
      throw new Error("editor geometry is unavailable");
    }
    const scrollerRect = scroller.getBoundingClientRect();
    const cursorRect = cursor.getBoundingClientRect();
    const renderer = window.__MD_EDITOR_E2E__!.getDiagnostics().renderer;
    return {
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      scroller: {
        top: scrollerRect.top,
        bottom: scrollerRect.bottom,
        height: scrollerRect.height,
      },
      cursor: {
        top: cursorRect.top,
        bottom: cursorRect.bottom,
        height: cursorRect.height,
      },
      selectionAnchor: renderer?.selectionAnchor ?? -1,
      selectionHead: renderer?.selectionHead ?? -1,
      focused: renderer?.focused ?? false,
      markdown: renderer?.markdown ?? "",
    };
  });
}

async function startCaretFrameCapture(page: Page): Promise<void> {
  await page.evaluate(() => {
    const holder = window as unknown as { __proseCaretCapture?: CaptureProbe };
    const frames: CaretFrame[] = [];
    const probe: CaptureProbe = { active: true, frames };
    holder.__proseCaretCapture = probe;
    const started = performance.now();
    const tick = (): void => {
      if (!probe.active) {
        return;
      }
      const scroller = document.querySelector<HTMLElement>(".cm-scroller");
      const cursor = document.querySelector<HTMLElement>(".cm-cursor, .cm-cursor-primary");
      const scrollerRect = scroller?.getBoundingClientRect();
      const cursorRect = cursor?.getBoundingClientRect();
      const renderer = window.__MD_EDITOR_E2E__?.getDiagnostics().renderer;
      frames.push({
        t: performance.now() - started,
        scrollTop: scroller?.scrollTop ?? -1,
        scrollHeight: scroller?.scrollHeight ?? -1,
        clientHeight: scroller?.clientHeight ?? -1,
        scrollerTop: scrollerRect?.top ?? null,
        scrollerBottom: scrollerRect?.bottom ?? null,
        cursorTop: cursorRect?.top ?? null,
        cursorBottom: cursorRect?.bottom ?? null,
        selectionAnchor: renderer?.selectionAnchor ?? -1,
        selectionHead: renderer?.selectionHead ?? -1,
        markdownLength: renderer?.markdown.length ?? -1,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function stopCaretFrameCapture(page: Page): Promise<readonly CaretFrame[]> {
  return page.evaluate(() => {
    const holder = window as unknown as { __proseCaretCapture?: CaptureProbe };
    const probe = holder.__proseCaretCapture;
    if (!probe) {
      return [];
    }
    probe.active = false;
    return probe.frames;
  });
}

/** 把光标放到视口垂直中央附近（中段对照：离上下边都远，不得触发无关滚动）。 */
async function centerCaretInViewport(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const centered = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".cm-scroller");
      const cursor = document.querySelector<HTMLElement>(".cm-cursor, .cm-cursor-primary");
      if (!scroller || !cursor) {
        throw new Error("editor geometry is unavailable");
      }
      const scrollerRect = scroller.getBoundingClientRect();
      const cursorRect = cursor.getBoundingClientRect();
      const delta =
        cursorRect.top + cursorRect.height / 2 - (scrollerRect.top + scrollerRect.height / 2);
      if (Math.abs(delta) > 2) {
        scroller.scrollTop += delta;
      }
      return Math.abs(delta) <= 2;
    });
    await page.waitForTimeout(120);
    await settlePaint(page);
    if (centered) {
      return;
    }
  }
}

async function toggleViewMode(page: Page, commandId: string): Promise<void> {
  await page.evaluate(async (id) => {
    await window.__MD_EDITOR_E2E__!.dispatchCommand(id);
  }, commandId);
}

function writeEvidence(testInfo: TestInfo, name: string, value: unknown): void {
  const directory = process.env.PROSE_CARET_EVIDENCE_DIR;
  if (!directory) {
    return;
  }
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, `${testInfo.project.name}-${name}.json`),
    JSON.stringify(value, null, 2),
  );
}

test.describe("正文 Shift+Enter：软换行续写与长文光标可见性", () => {
  test.use({ viewport: { width: 1280, height: 780 } });

  test("真实桌面文件桥：单个 LF、中文输入、撤销与保存重开", async ({ page }, testInfo) => {
    const tempPath = "/fixtures/prose-hard-break-caret-beta-save.md";
    const otherPath = "/fixtures/prose-hard-break-caret-beta-other.md";
    await openFullApp(page);
    await page.evaluate(
      ({ target, other }) => {
        window.__MD_EDITOR_E2E__!.setWorkspaceFiles({
          [target]: "甲\n乙",
          [other]: "其他\n",
        });
      },
      { target: tempPath, other: otherPath },
    );
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), tempPath);
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n乙");

    const head = (): Promise<number> =>
      page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.selectionHead ?? -1);
    const persisted = (): Promise<string | null> =>
      page.evaluate((path) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(path), tempPath);
    const evidence: Record<string, unknown> = { tempPath, initial: await readAppDoc(page, "app") };

    await setCaret(page, 1, "app");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n\n乙");
    await expect.poll(head).toBe(2);
    evidence.afterShift = { markdown: await readAppDoc(page, "app"), selectionHead: await head() };

    // 未续写前保存：只保留裸换行，不落悬空反斜杠。
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
    await expect.poll(persisted).toBe("甲\n\n乙");
    evidence.persistedPending = await persisted();

    // 超过历史合并窗口：让首字成为独立一步，撤销可精确回到待续写状态。
    await page.waitForTimeout(650);
    await page.keyboard.insertText("新");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n新\n乙");
    await expect.poll(head).toBe(4);
    evidence.afterType = { markdown: await readAppDoc(page, "app"), selectionHead: await head() };

    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n\n乙");
    evidence.afterUndo = { markdown: await readAppDoc(page, "app"), selectionHead: await head() };
    await page.keyboard.press(REDO_KEY);
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n新\n乙");
    evidence.afterRedo = { markdown: await readAppDoc(page, "app"), selectionHead: await head() };

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
    await expect.poll(persisted).toBe("甲\\\n新\n乙");
    evidence.persistedFinal = await persisted();

    // 离开再重开：保存的字节原样恢复，原始 LF 与后文不丢。
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), otherPath);
    await expect.poll(() => readAppDoc(page, "app")).toBe("其他\n");
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), tempPath);
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n新\n乙");
    evidence.reopenedMarkdown = await readAppDoc(page, "app");

    await testInfo.attach(`prose-hard-break-caret-${testInfo.project.name}-bridge.json`, {
      body: JSON.stringify(evidence, null, 2),
      contentType: "application/json",
    });
    writeEvidence(testInfo, "bridge", evidence);
  });

  const scenarios = [
    { key: "end-default", position: "end", mode: "default" },
    { key: "end-focus", position: "end", mode: "focus" },
    { key: "end-typewriter", position: "end", mode: "typewriter" },
    { key: "middle-default", position: "middle", mode: "default" },
    { key: "middle-focus", position: "middle", mode: "focus" },
    { key: "middle-typewriter", position: "middle", mode: "typewriter" },
  ] as const;

  for (const scenario of scenarios) {
    test(`420 行单 LF 正文：${scenario.key}`, async ({ page }, testInfo) => {
      await openLongSoftDocument(page);
      if (scenario.mode === "focus") {
        await toggleViewMode(page, "view.toggleFocusMode");
        await expect(page.locator(".cm-md-focus-mode")).toHaveCount(1);
      } else if (scenario.mode === "typewriter") {
        await toggleViewMode(page, "view.toggleTypewriterMode");
        await expect
          .poll(() => page.evaluate(() => window.__MD_EDITOR_E2E__!.getModeMenuChecks().typewriter))
          .toBe(true);
      }

      const targetOffset =
        scenario.position === "end" ? LONG_SOFT_DOC.length : lineEndOffset(LONG_SOFT_DOC, 210);
      await setCaret(page, targetOffset, "app");
      await page.waitForTimeout(scenario.mode === "typewriter" ? 450 : 250);
      if (scenario.position === "middle") {
        if (scenario.mode === "typewriter") {
          await expect
            .poll(async () => {
              const geometry = await readCaretGeometry(page);
              if (!geometry.cursor) {
                return 999;
              }
              return Math.abs(
                geometry.cursor.top +
                  geometry.cursor.height / 2 -
                  (geometry.scroller.top + geometry.scroller.height / 2),
              );
            })
            .toBeLessThan(20);
        } else {
          await centerCaretInViewport(page);
        }
      }
      await settlePaint(page);
      const pre = await readCaretGeometry(page);
      expect(pre.focused, "既有焦点保持").toBe(true);
      expect(Math.abs(pre.scroller.bottom - 780), "1280×780 下 scroller 底边").toBeLessThanOrEqual(
        1,
      );
      if (scenario.position === "end") {
        expect(pre.cursor, "前置：光标存在").not.toBeNull();
        if (scenario.mode === "typewriter") {
          // 打字机模式在文末会自己把视口滚到末行居中位；前置只要求光标本来可见。
          expect(pre.cursor!.top).toBeGreaterThanOrEqual(pre.scroller.top);
          expect(pre.cursor!.bottom).toBeLessThanOrEqual(pre.scroller.bottom);
        } else {
          const bottomGap = pre.scroller.bottom - (pre.cursor?.bottom ?? 0);
          expect(bottomGap, "前置：光标距底约 5px").toBeGreaterThanOrEqual(0);
          expect(bottomGap, "前置：光标距底约 5px").toBeLessThanOrEqual(10);
        }
      }

      await startCaretFrameCapture(page);
      await page.keyboard.press("Shift+Enter");
      await page.waitForTimeout(750);
      const frames = await stopCaretFrameCapture(page);
      const post = await readCaretGeometry(page);

      const expectedAfterShift =
        scenario.position === "end"
          ? `${LONG_SOFT_DOC}\n`
          : `${LONG_SOFT_DOC.slice(0, targetOffset)}\n${LONG_SOFT_DOC.slice(targetOffset)}`;
      expect(post.markdown).toBe(expectedAfterShift);
      expect(post.selectionAnchor, "光标立即落在新行首").toBe(targetOffset + 1);
      expect(post.selectionHead, "光标立即落在新行首").toBe(targetOffset + 1);
      expect(post.focused, "不抢焦点").toBe(true);
      expect(post.cursor).not.toBeNull();
      expect(post.cursor!.top, "750ms 内无需首字输入即完整可见").toBeGreaterThanOrEqual(
        post.scroller.top,
      );
      expect(post.cursor!.bottom, "750ms 内无需首字输入即完整可见").toBeLessThanOrEqual(
        post.scroller.bottom,
      );

      if (scenario.position === "end") {
        expect(post.scrollTop, "换行事务本身滚动以露出新行").toBeGreaterThan(pre.scrollTop + 15);
        if (scenario.mode === "typewriter") {
          // 打字机模式保持光标行屏幕位置稳定（文档变长只把视口往前推一行高）。
          expect(
            Math.abs(post.cursor!.top - pre.cursor!.top),
            "打字机模式光标行不跳",
          ).toBeLessThanOrEqual(3);
        }
        const lastFrame = frames.at(-1);
        expect(lastFrame, "逐帧采样存在终帧").toBeDefined();
        expect(lastFrame!.scrollTop, "无需等首字输入就已滚动").toBe(post.scrollTop);
        expect(lastFrame!.cursorBottom ?? Infinity).toBeLessThanOrEqual(780);
      } else if (scenario.mode === "typewriter") {
        // 打字机模式在 docChanged 时主动把新光标行居中（与默认/专注的区别）。
        expect(post.scrollTop, "打字机重新居中会移动视口").toBeGreaterThan(pre.scrollTop + 10);
        const centerDelta = Math.abs(
          post.cursor!.top +
            post.cursor!.height / 2 -
            (post.scroller.top + post.scroller.height / 2),
        );
        expect(centerDelta, "打字机模式光标行居中").toBeLessThan(20);
      } else {
        expect(post.scrollTop, "视口中段不得无故滚动").toBe(pre.scrollTop);
        for (const frame of frames) {
          expect(frame.scrollTop, "逐帧视口中段保持不动").toBe(pre.scrollTop);
        }
      }

      // 首字确认：反斜杠补在插入的换行前，用户原有 LF 与后文保持不变。
      await page.keyboard.insertText("新");
      await page.waitForTimeout(150);
      const afterType = await readCaretGeometry(page);
      const expectedAfterType =
        scenario.position === "end"
          ? `${LONG_SOFT_DOC}\\\n新`
          : `${LONG_SOFT_DOC.slice(0, targetOffset)}\\\n新${LONG_SOFT_DOC.slice(targetOffset)}`;
      expect(afterType.markdown).toBe(expectedAfterType);
      expect(afterType.selectionAnchor).toBe(targetOffset + 3);
      expect(afterType.selectionHead).toBe(targetOffset + 3);
      expect(afterType.cursor!.top).toBeGreaterThanOrEqual(afterType.scroller.top);
      expect(afterType.cursor!.bottom).toBeLessThanOrEqual(afterType.scroller.bottom);

      const evidence = {
        project: testInfo.project.name,
        scenario: scenario.key,
        viewport: page.viewportSize(),
        sourceLength: LONG_SOFT_DOC.length,
        targetOffset,
        pre,
        post,
        afterType,
        frameCount: frames.length,
        firstFrame: frames[0] ?? null,
        lastFrame: frames.at(-1) ?? null,
        frames,
      };
      await testInfo.attach(`prose-caret-${scenario.key}-${testInfo.project.name}.json`, {
        body: JSON.stringify(evidence, null, 2),
        contentType: "application/json",
      });
      writeEvidence(testInfo, scenario.key, evidence);
    });
  }

  test("真实桌面文件桥：退格删空续行恢复待输入（单 LF 中文、撤销重做与保存重开）", async ({
    page,
  }, testInfo) => {
    const tempPath = "/fixtures/prose-hard-break-caret-beta-backspace.md";
    const otherPath = "/fixtures/prose-hard-break-caret-beta-backspace-other.md";
    const documents = { [tempPath]: "甲\n乙", [otherPath]: "其他\n" };
    await openFullApp(page);
    await page.evaluate((docs) => {
      window.__MD_EDITOR_E2E__!.setWorkspaceFiles(docs);
    }, documents);
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), tempPath);
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n乙");

    const head = (): Promise<number> =>
      page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.selectionHead ?? -1);
    const persisted = (): Promise<string | null> =>
      page.evaluate((path) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(path), tempPath);
    const evidence: Record<string, unknown> = { tempPath, initial: await readAppDoc(page, "app") };

    await setCaret(page, 1, "app");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n\n乙");
    await expect.poll(head).toBe(2);
    await page.waitForTimeout(120);
    await settlePaint(page);
    const afterShift = await readCaretGeometry(page);
    evidence.afterShift = {
      markdown: await readAppDoc(page, "app"),
      head: await head(),
      afterShift,
    };

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
    await expect.poll(persisted).toBe("甲\n\n乙");

    await page.keyboard.insertText("新");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n新\n乙");
    await expect.poll(head).toBe(4);
    await page.waitForTimeout(650);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n\n乙");
    await expect.poll(head).toBe(2);
    await settlePaint(page);
    const afterDelete = await readCaretGeometry(page);
    expect(
      Math.abs((afterDelete.cursor?.top ?? -1) - (afterShift.cursor?.top ?? -2)),
      "删空最后字后光标留在新行，不跳回上一行",
    ).toBeLessThanOrEqual(1);
    evidence.afterDelete = {
      markdown: await readAppDoc(page, "app"),
      head: await head(),
      afterDelete,
    };

    await page.keyboard.press(UNDO_KEY);
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n新\n乙");
    await expect.poll(head).toBe(4);
    evidence.afterUndo = { markdown: await readAppDoc(page, "app"), head: await head() };
    await page.keyboard.press(REDO_KEY);
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n\n乙");
    await expect.poll(head).toBe(2);
    evidence.afterRedo = { markdown: await readAppDoc(page, "app"), head: await head() };

    await page.keyboard.insertText("改");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n改\n乙");
    await expect.poll(head).toBe(4);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n\n乙");
    await expect.poll(head).toBe(2);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n乙");
    await expect.poll(head).toBe(1);
    evidence.afterCancel = { markdown: await readAppDoc(page, "app"), head: await head() };

    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n\n乙");
    await page.keyboard.insertText("改");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n改\n乙");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
    await expect.poll(persisted).toBe("甲\\\n改\n乙");
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), otherPath);
    await expect.poll(() => readAppDoc(page, "app")).toBe("其他\n");
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), tempPath);
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n改\n乙");
    evidence.persisted = await persisted();
    evidence.reopened = await readAppDoc(page, "app");
    writeEvidence(testInfo, "bridge-backspace-single-lf", evidence);
  });

  test("真实桌面文件桥：双 LF ASCII、无后文与跨行/字面反斜杠不误标", async ({ page }, testInfo) => {
    const doublePath = "/fixtures/prose-hard-break-caret-beta-double.md";
    const noTailPath = "/fixtures/prose-hard-break-caret-beta-no-tail.md";
    const literalPath = "/fixtures/prose-hard-break-caret-beta-literal.md";
    const crossPath = "/fixtures/prose-hard-break-caret-beta-cross.md";
    const tailPath = "/fixtures/prose-hard-break-caret-beta-tail.md";
    const documents = {
      [doublePath]: "AB\n\nCD",
      [noTailPath]: "Q",
      [literalPath]: "甲\\\n乙",
      [crossPath]: "甲\n乙",
      [tailPath]: "甲乙\n丙丁",
    };
    await openFullApp(page);
    await page.evaluate((docs) => {
      window.__MD_EDITOR_E2E__!.setWorkspaceFiles(docs);
    }, documents);
    const loadCase = async (path: string, markdown: string): Promise<void> => {
      await page.evaluate(
        ({ value, target }) => window.__MD_EDITOR_E2E__!.replaceDocument(value, target, "wysiwyg"),
        { value: markdown, target: path },
      );
      await expect.poll(() => readAppDoc(page, "app")).toBe(markdown);
    };
    const head = (): Promise<number> =>
      page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.selectionHead ?? -1);
    const evidence: Record<string, unknown> = {};

    await loadCase(doublePath, "AB\n\nCD");
    await setCaret(page, 2, "app");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readAppDoc(page, "app")).toBe("AB\n\n\nCD");
    await expect.poll(head).toBe(3);
    await page.keyboard.insertText("x");
    await expect.poll(() => readAppDoc(page, "app")).toBe("AB\\\nx\n\nCD");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("AB\n\n\nCD");
    await expect.poll(head).toBe(3);
    await page.keyboard.insertText("y");
    await expect.poll(() => readAppDoc(page, "app")).toBe("AB\\\ny\n\nCD");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("AB\n\n\nCD");
    await expect.poll(head).toBe(3);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("AB\n\nCD");
    await expect.poll(head).toBe(2);
    evidence.double = { markdown: await readAppDoc(page, "app"), head: await head() };

    await loadCase(noTailPath, "Q");
    await setCaret(page, 1, "app");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readAppDoc(page, "app")).toBe("Q\n");
    await expect.poll(head).toBe(2);
    await page.keyboard.insertText("新");
    await expect.poll(() => readAppDoc(page, "app")).toBe("Q\\\n新");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("Q\n");
    await expect.poll(head).toBe(2);
    await page.keyboard.insertText("改");
    await expect.poll(() => readAppDoc(page, "app")).toBe("Q\\\n改");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("Q\n");
    await expect.poll(head).toBe(2);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("Q");
    await expect.poll(head).toBe(1);
    evidence.noTail = { markdown: await readAppDoc(page, "app"), head: await head() };

    await loadCase(tailPath, "甲乙\n丙丁");
    await setCaret(page, 2, "app");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲乙\n\n丙丁");
    await expect.poll(head).toBe(3);
    await page.keyboard.insertText("x");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲乙\\\nx\n丙丁");
    await expect.poll(head).toBe(5);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲乙\n\n丙丁");
    await expect.poll(head).toBe(3);
    await page.keyboard.insertText("改");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲乙\\\n改\n丙丁");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲乙\n\n丙丁");
    await expect.poll(head).toBe(3);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲乙\n丙丁");
    await expect.poll(head).toBe(2);
    evidence.tail = { markdown: await readAppDoc(page, "app"), head: await head() };

    await loadCase(literalPath, "甲\\\n乙");
    await setCaret(page, 4, "app");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n");
    await expect.poll(head).toBe(3);
    await page.keyboard.insertText("改");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n改");
    evidence.literal = { markdown: await readAppDoc(page, "app"), head: await head() };

    await loadCase(crossPath, "甲\n乙");
    await setCaret(page, 1, "app");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n\n乙");
    await page.keyboard.insertText("新");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n新\n乙");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(2, 4));
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\\\n乙");
    await setCaret(page, 4, "app");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n");
    await expect.poll(head).toBe(2);
    await page.keyboard.insertText("改");
    await expect.poll(() => readAppDoc(page, "app")).toBe("甲\n改");
    evidence.crossLine = { markdown: await readAppDoc(page, "app"), head: await head() };
    writeEvidence(testInfo, "bridge-backspace-cases", evidence);
  });

  test("420 行单 LF：删空续行后恢复待输入目标与文末/中段可见性", async ({ page }, testInfo) => {
    const head = (): Promise<number> =>
      page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.selectionHead ?? -1);
    const evidence: Record<string, unknown> = {};

    await openLongSoftDocument(page);
    await setCaret(page, LONG_SOFT_DOC.length, "app");
    await page.waitForTimeout(250);
    await settlePaint(page);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readAppDoc(page, "app")).toBe(`${LONG_SOFT_DOC}\n`);
    await page.waitForTimeout(150);
    await settlePaint(page);
    const afterShiftEnd = await readCaretGeometry(page);
    await page.keyboard.insertText("新");
    await expect.poll(() => readAppDoc(page, "app")).toBe(`${LONG_SOFT_DOC}\\\n新`);
    await page.waitForTimeout(650);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe(`${LONG_SOFT_DOC}\n`);
    await expect.poll(head).toBe(LONG_SOFT_DOC.length + 1);
    await settlePaint(page);
    const afterDeleteEnd = await readCaretGeometry(page);
    expect(afterDeleteEnd.cursor!.top).toBeGreaterThanOrEqual(afterDeleteEnd.scroller.top);
    expect(afterDeleteEnd.cursor!.bottom).toBeLessThanOrEqual(afterDeleteEnd.scroller.bottom);
    expect(afterDeleteEnd.selectionHead).toBe(LONG_SOFT_DOC.length + 1);
    expect(
      Math.abs(afterDeleteEnd.cursor!.top - afterShiftEnd.cursor!.top),
      "文末删空后光标留在目标空行，不跳回上一行",
    ).toBeLessThanOrEqual(1);
    await page.keyboard.insertText("改");
    await expect.poll(() => readAppDoc(page, "app")).toBe(`${LONG_SOFT_DOC}\\\n改`);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe(`${LONG_SOFT_DOC}\n`);
    await expect.poll(head).toBe(LONG_SOFT_DOC.length + 1);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe(LONG_SOFT_DOC);
    await expect.poll(head).toBe(LONG_SOFT_DOC.length);
    await settlePaint(page);
    const afterCancelEnd = await readCaretGeometry(page);
    expect(afterCancelEnd.cursor!.top).toBeGreaterThanOrEqual(afterCancelEnd.scroller.top);
    expect(afterCancelEnd.cursor!.bottom).toBeLessThanOrEqual(afterCancelEnd.scroller.bottom);
    evidence.end = { afterShiftEnd, afterDeleteEnd, afterCancelEnd };

    await openLongSoftDocument(page);
    const targetOffset = lineEndOffset(LONG_SOFT_DOC, 210);
    await setCaret(page, targetOffset, "app");
    await page.waitForTimeout(250);
    await centerCaretInViewport(page);
    await settlePaint(page);
    const preMid = await readCaretGeometry(page);
    await page.keyboard.press("Shift+Enter");
    await expect
      .poll(() => readAppDoc(page, "app"))
      .toBe(`${LONG_SOFT_DOC.slice(0, targetOffset)}\n${LONG_SOFT_DOC.slice(targetOffset)}`);
    await page.keyboard.insertText("新");
    await expect
      .poll(() => readAppDoc(page, "app"))
      .toBe(`${LONG_SOFT_DOC.slice(0, targetOffset)}\\\n新${LONG_SOFT_DOC.slice(targetOffset)}`);
    await page.keyboard.press("Backspace");
    await expect
      .poll(() => readAppDoc(page, "app"))
      .toBe(`${LONG_SOFT_DOC.slice(0, targetOffset)}\n${LONG_SOFT_DOC.slice(targetOffset)}`);
    await expect.poll(head).toBe(targetOffset + 1);
    await settlePaint(page);
    const afterDeleteMid = await readCaretGeometry(page);
    expect(afterDeleteMid.scrollTop, "中段删空后视口不滚").toBe(preMid.scrollTop);
    expect(afterDeleteMid.cursor!.top).toBeGreaterThanOrEqual(afterDeleteMid.scroller.top);
    expect(afterDeleteMid.cursor!.bottom).toBeLessThanOrEqual(afterDeleteMid.scroller.bottom);
    await page.keyboard.insertText("改");
    await expect
      .poll(() => readAppDoc(page, "app"))
      .toBe(`${LONG_SOFT_DOC.slice(0, targetOffset)}\\\n改${LONG_SOFT_DOC.slice(targetOffset)}`);
    await page.keyboard.press("Backspace");
    await expect
      .poll(() => readAppDoc(page, "app"))
      .toBe(`${LONG_SOFT_DOC.slice(0, targetOffset)}\n${LONG_SOFT_DOC.slice(targetOffset)}`);
    await expect.poll(head).toBe(targetOffset + 1);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readAppDoc(page, "app")).toBe(LONG_SOFT_DOC);
    await expect.poll(head).toBe(targetOffset);
    evidence.middle = { preMid, afterDeleteMid };
    writeEvidence(testInfo, "backspace-420-lines", evidence);
  });
});
