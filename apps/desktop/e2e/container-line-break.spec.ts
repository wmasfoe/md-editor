import { expect, test, type Page } from "@playwright/test";
import { renderFragmentHtml } from "@md-editor/compiler";
import { GFM, parser } from "@lezer/markdown";
import { MOD_KEY, loadDoc, openFullApp as openApp, readDoc, setCaret } from "./editor-e2e-helpers";

const markdownParser = parser.configure(GFM);
const REDO_KEY = process.platform === "darwin" ? "Meta+Shift+z" : "Control+y";

/**
 * 引用 / 列表 / 任务项内的 Shift+Enter 硬换行与嵌套引用 Enter 深度。
 * 全部操作走真实键盘事件与真实 app 文件桥；Chromium / WebKit 配置见运行说明。
 */

interface HardBreakContext {
  readonly quoteDepth: number;
  readonly listItems: number;
  readonly task: boolean;
}

function hardBreakContexts(source: string): readonly HardBreakContext[] {
  const contexts: HardBreakContext[] = [];
  markdownParser.parse(source).iterate({
    enter(node) {
      if (node.name !== "HardBreak") return;
      let quoteDepth = 0;
      let listItems = 0;
      let task = false;
      for (let current = node.node.parent; current; current = current.parent) {
        if (current.name === "Blockquote") quoteDepth += 1;
        else if (current.name === "ListItem") listItems += 1;
        else if (current.name === "Task") task = true;
      }
      contexts.push({ quoteDepth, listItems, task });
    },
  });
  return contexts;
}

function containerTotals(source: string): { quote: number; listItems: number; task: number } {
  let quote = 0;
  let listItems = 0;
  let task = 0;
  markdownParser.parse(source).iterate({
    enter(node) {
      if (node.name === "Blockquote") quote += 1;
      else if (node.name === "ListItem") listItems += 1;
      else if (node.name === "Task") task += 1;
    },
  });
  return { quote, listItems, task };
}

function quoteDepthAt(source: string, needle: string): number {
  const at = source.indexOf(needle);
  expect(at, `源码中找不到 ${needle}`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let node = markdownParser.parse(source).resolveInner(at, 1); node; node = node.parent) {
    if (node.name === "Blockquote") depth += 1;
  }
  return depth;
}

async function selectionHead(page: Page): Promise<number> {
  return (
    (await page.evaluate(
      () => window.__MD_EDITOR_E2E__?.getDiagnostics().renderer?.selectionHead,
    )) ?? -1
  );
}

async function visibleLines(page: Page): Promise<readonly string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll(".cm-content .cm-line")].map(
      (element) => element.textContent ?? "",
    ),
  );
}

async function saveAs(page: Page, path: string): Promise<void> {
  await page.evaluate(async (target) => {
    const bridge = window.__MD_EDITOR_E2E__!;
    bridge.enqueueSaveBehavior({ status: "success", actualPath: target });
    await bridge.save(true);
  }, path);
}

async function persisted(page: Page, path: string): Promise<string | null> {
  return page.evaluate((target) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(target), path);
}

async function loadAndCaret(page: Page, markdown: string, caret: number): Promise<void> {
  await loadDoc(page, markdown);
  await setCaret(page, caret);
  await expect.poll(() => selectionHead(page)).toBe(caret);
}

test.describe("container hard breaks and nested quote Enter (real keyboard)", () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test("end-of-paragraph Shift+Enter stays inside quote / list / task and exports br", async ({
    page,
  }) => {
    const cases = [
      {
        source: "> 甲",
        afterShift: "> 甲\n> ",
        expected: "> 甲\\\n> 乙",
        context: { quoteDepth: 1, listItems: 0, task: false },
        totals: { quote: 1, listItems: 0, task: 0 },
      },
      {
        source: "- 甲",
        afterShift: "- 甲\n  ",
        expected: "- 甲\\\n  乙",
        context: { quoteDepth: 0, listItems: 1, task: false },
        totals: { quote: 0, listItems: 1, task: 0 },
      },
      {
        source: "10. 甲",
        afterShift: "10. 甲\n    ",
        expected: "10. 甲\\\n    乙",
        context: { quoteDepth: 0, listItems: 1, task: false },
        totals: { quote: 0, listItems: 1, task: 0 },
      },
      {
        source: "- [ ] 甲",
        afterShift: "- [ ] 甲\n      ",
        expected: "- [ ] 甲\\\n      乙",
        context: { quoteDepth: 0, listItems: 1, task: true },
        totals: { quote: 0, listItems: 1, task: 1 },
      },
      {
        source: "> - [ ] 甲",
        afterShift: "> - [ ] 甲\n>       ",
        expected: "> - [ ] 甲\\\n>       乙",
        context: { quoteDepth: 1, listItems: 1, task: true },
        totals: { quote: 1, listItems: 1, task: 1 },
      },
      {
        source: "- 外\n  - 甲",
        afterShift: "- 外\n  - 甲\n    ",
        expected: "- 外\n  - 甲\\\n    乙",
        context: { quoteDepth: 0, listItems: 2, task: false },
        totals: { quote: 0, listItems: 2, task: 0 },
      },
      {
        source: "10. 外\n    - 甲",
        afterShift: "10. 外\n    - 甲\n      ",
        expected: "10. 外\n    - 甲\\\n      乙",
        context: { quoteDepth: 0, listItems: 2, task: false },
        totals: { quote: 0, listItems: 2, task: 0 },
      },
    ];
    for (const item of cases) {
      await loadAndCaret(page, item.source, item.source.length);
      await page.keyboard.press("Shift+Enter");
      await expect.poll(() => readDoc(page)).toBe(item.afterShift);
      expect(await selectionHead(page)).toBe(item.afterShift.length);
      expect((await visibleLines(page)).join("\n")).not.toContain("\\");

      await page.keyboard.type("乙");
      await expect.poll(() => readDoc(page)).toBe(item.expected);
      expect(await selectionHead(page)).toBe(item.expected.length);
      expect((await visibleLines(page)).join("\n")).not.toContain("\\");
      expect(hardBreakContexts(item.expected)).toEqual([item.context]);
      expect(containerTotals(item.expected)).toEqual(item.totals);

      const html = renderFragmentHtml(item.expected);
      expect(html).toMatch(/<br\s*\/?>/);
      if (item.context.task) {
        expect(html.match(/type="checkbox"/g) ?? []).toHaveLength(1);
      }
    }
  });

  test("mid-paragraph Shift+Enter keeps tail, caret, undo and redo", async ({ page }) => {
    const source = "- 甲乙";
    await loadAndCaret(page, source, 3);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("- 甲\\\n  乙");
    await expect.poll(() => selectionHead(page)).toBe(7);
    expect((await visibleLines(page)).join("\n")).not.toContain("\\");
    expect(hardBreakContexts("- 甲\\\n  乙")).toEqual([
      { quoteDepth: 0, listItems: 1, task: false },
    ]);

    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => readDoc(page)).toBe(source);
    expect(await selectionHead(page)).toBe(3);
    await page.keyboard.press(REDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("- 甲\\\n  乙");

    await loadAndCaret(page, "> 甲乙", 3);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("> 甲\\\n> 乙");
    expect(await selectionHead(page)).toBe(7);

    await loadAndCaret(page, "- [ ] 甲乙", 7);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("- [ ] 甲\\\n      乙");
    expect(await selectionHead(page)).toBe(15);
    expect((await visibleLines(page)).join("\n")).not.toContain("\\");
  });

  test("nested quote Enter keeps full depth; empty markers exit one layer at a time", async ({
    page,
  }) => {
    await loadAndCaret(page, "> > 甲", 5);
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("> > 甲\n> > ");
    expect(await selectionHead(page)).toBe(10);
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("> > 甲\n>\n> ");
    expect(await selectionHead(page)).toBe(10);
    await page.keyboard.type("乙");
    await expect.poll(() => readDoc(page)).toBe("> > 甲\n>\n> 乙");
    expect(quoteDepthAt("> > 甲\n>\n> 乙", "甲")).toBe(2);
    expect(quoteDepthAt("> > 甲\n>\n> 乙", "乙")).toBe(1);

    await loadAndCaret(page, "> > > 甲", 7);
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("> > > 甲\n> > > ");
    expect(await selectionHead(page)).toBe(14);
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("> > > 甲\n> >\n> > ");
    expect(await selectionHead(page)).toBe(16);
    await page.keyboard.type("乙");
    await expect.poll(() => readDoc(page)).toBe("> > > 甲\n> >\n> > 乙");
    expect(quoteDepthAt("> > > 甲\n> >\n> > 乙", "甲")).toBe(3);
    expect(quoteDepthAt("> > > 甲\n> >\n> > 乙", "乙")).toBe(2);

    await loadAndCaret(page, "> > 123\n> > ", 12);
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("> > 123\n>\n> ");
    expect(await selectionHead(page)).toBe(12);
  });

  test("Shift+Enter then typing then Enter continues and exits nested quote cleanly", async ({
    page,
  }) => {
    await loadAndCaret(page, "> > 甲", 5);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("> > 甲\n> > ");
    await page.keyboard.type("乙");
    await expect.poll(() => readDoc(page)).toBe("> > 甲\\\n> > 乙");
    expect(hardBreakContexts("> > 甲\\\n> > 乙")).toEqual([
      { quoteDepth: 2, listItems: 0, task: false },
    ]);

    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("> > 甲\\\n> > 乙\n> > ");
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("> > 甲\\\n> > 乙\n>\n> ");
    await page.keyboard.type("丙");
    const finalDoc = "> > 甲\\\n> > 乙\n>\n> 丙";
    await expect.poll(() => readDoc(page)).toBe(finalDoc);
    expect(quoteDepthAt(finalDoc, "甲")).toBe(2);
    expect(quoteDepthAt(finalDoc, "乙")).toBe(2);
    expect(quoteDepthAt(finalDoc, "丙")).toBe(1);
    expect(containerTotals(finalDoc)).toEqual({ quote: 2, listItems: 0, task: 0 });
  });

  test("consecutive Backspace heals container backslashes without dangling markers", async ({
    page,
  }) => {
    const cases = [
      {
        source: "> 甲",
        broken: "> 甲\\\n> 乙",
        steps: ["> 甲\n> ", "> 甲"],
      },
      {
        source: "- 甲",
        broken: "- 甲\\\n  乙",
        steps: ["- 甲\n  ", "- 甲"],
      },
      {
        source: "- [ ] 甲",
        broken: "- [ ] 甲\\\n      乙",
        steps: ["- [ ] 甲\n      ", "- [ ] 甲"],
      },
    ];
    for (const item of cases) {
      await loadAndCaret(page, item.source, item.source.length);
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("乙");
      await expect.poll(() => readDoc(page)).toBe(item.broken);
      expect((await visibleLines(page)).join("\n")).not.toContain("\\");
      for (const expected of item.steps) {
        await page.keyboard.press("Backspace");
        await expect.poll(() => readDoc(page)).toBe(expected);
        expect((await visibleLines(page)).join("\n")).not.toContain("\\");
      }
      expect(await readDoc(page)).toBe(item.source);
      expect(containerTotals(item.source)).toEqual(
        item.source.includes("[ ]")
          ? { quote: 0, listItems: 1, task: 1 }
          : item.source.startsWith(">")
            ? { quote: 1, listItems: 0, task: 0 }
            : { quote: 0, listItems: 1, task: 0 },
      );
    }

    await loadAndCaret(page, "- 甲", 3);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("乙");
    await expect.poll(() => readDoc(page)).toBe("- 甲\\\n  乙");
    await setCaret(page, 7);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("- 甲乙");
    expect(await selectionHead(page)).toBe(3);
    expect((await visibleLines(page)).join("\n")).not.toContain("\\");
    const html = renderFragmentHtml("- 甲乙");
    expect(html).not.toMatch(/<br\s*\/?>/);
  });

  test("one Backspace atomically cancels auto continuation in mid, end, and existing-LF cases", async ({
    page,
  }) => {
    const midCases = [
      { source: "> 甲乙", cut: 3, shifted: "> 甲\\\n> 乙", shiftedCaret: 7 },
      { source: "- 甲乙", cut: 3, shifted: "- 甲\\\n  乙", shiftedCaret: 7 },
      { source: "10. 甲乙", cut: 5, shifted: "10. 甲\\\n    乙", shiftedCaret: 11 },
      { source: "- [ ] 甲乙", cut: 7, shifted: "- [ ] 甲\\\n      乙", shiftedCaret: 15 },
      {
        source: "- 外\n  - 甲乙",
        cut: 9,
        shifted: "- 外\n  - 甲\\\n    乙",
        shiftedCaret: 15,
      },
    ];
    for (const item of midCases) {
      await loadAndCaret(page, item.source, item.cut);
      await page.keyboard.press("Shift+Enter");
      await expect.poll(() => readDoc(page)).toBe(item.shifted);
      expect(await selectionHead(page)).toBe(item.shiftedCaret);
      await page.keyboard.press("Backspace");
      await expect.poll(() => readDoc(page)).toBe(item.source);
      expect(await selectionHead(page)).toBe(item.cut);
      expect((await visibleLines(page)).join("\n")).not.toContain("\\");
    }

    // 段中一次撤销/重做恢复切分与取消结果。
    await loadAndCaret(page, "> 甲乙", 3);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("> 甲\\\n> 乙");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("> 甲乙");
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => readDoc(page)).toBe("> 甲\\\n> 乙");
    expect(await selectionHead(page)).toBe(7);
    await page.keyboard.press(REDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("> 甲乙");
    expect(await selectionHead(page)).toBe(3);

    const endCases = [
      { source: "> 甲", suffix: "\n> " },
      { source: "- 甲", suffix: "\n  " },
      { source: "10. 甲", suffix: "\n    " },
      { source: "- [ ] 甲", suffix: "\n      " },
      { source: "- 外\n  - 甲", suffix: "\n    " },
    ];
    for (const item of endCases) {
      await loadAndCaret(page, item.source, item.source.length);
      await page.keyboard.press("Shift+Enter");
      const shifted = `${item.source}${item.suffix}`;
      await expect.poll(() => readDoc(page)).toBe(shifted);
      expect(await selectionHead(page)).toBe(shifted.length);
      await page.keyboard.press("Backspace");
      await expect.poll(() => readDoc(page)).toBe(item.source);
      expect(await selectionHead(page)).toBe(item.source.length);
      expect((await visibleLines(page)).join("\n")).not.toContain("\\");
    }

    for (const item of [
      { source: "> 甲\n> 尾", shifted: "> 甲\n> \n> 尾" },
      { source: "- 甲\n  尾", shifted: "- 甲\n  \n  尾" },
    ]) {
      await loadAndCaret(page, item.source, 3);
      await page.keyboard.press("Shift+Enter");
      await expect.poll(() => readDoc(page)).toBe(item.shifted);
      expect(await selectionHead(page)).toBe(6);
      await page.keyboard.press("Backspace");
      await expect.poll(() => readDoc(page)).toBe(item.source);
      expect(await selectionHead(page)).toBe(3);
    }

    // 已键入首字后再退格删空：第一次只回到 pending，第二次才取消自动换行；
    // 中间仍可改输新首字重建硬换行。
    await loadAndCaret(page, "> 甲", 3);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("乙");
    await expect.poll(() => readDoc(page)).toBe("> 甲\\\n> 乙");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("> 甲\n> ");
    expect(await selectionHead(page)).toBe(6);
    await page.keyboard.type("丙");
    await expect.poll(() => readDoc(page)).toBe("> 甲\\\n> 丙");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("> 甲\n> ");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("> 甲");
    expect(await selectionHead(page)).toBe(3);

    // 已有下一行：先删自定义续行后保留原 LF 与后文，再退一次才取消自动换行。
    await loadAndCaret(page, "> 甲\n> 尾", 3);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("乙");
    await expect.poll(() => readDoc(page)).toBe("> 甲\\\n> 乙\n> 尾");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("> 甲\n> \n> 尾");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("> 甲\n> 尾");
    expect(await selectionHead(page)).toBe(3);

    // 保存重开：原子取消后的字节必须是原始文档。
    const path = "/fixtures/container-line-break-atomic-saved.md";
    await loadAndCaret(page, "> 甲乙", 3);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("> 甲乙");
    await saveAs(page, path);
    await expect.poll(() => persisted(page, path)).toBe("> 甲乙");
    await loadDoc(page, "> 甲乙");
    expect(await readDoc(page)).toBe("> 甲乙");
  });

  test("hand-written, normal Enter, and source-mode Backspace keep generic paths", async ({
    page,
  }) => {
    await loadAndCaret(page, "> 甲\\\n> 乙", 7);
    await page.keyboard.press("Backspace");
    const literalAfter = await readDoc(page);
    expect(literalAfter).not.toBe("> 甲乙");
    expect(literalAfter).toContain("\\");

    await loadAndCaret(page, "> 甲\n> 乙", 6);
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("> 甲\n乙");

    await loadAndCaret(page, "> 甲", 3);
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("> 甲\n> ");
    await page.keyboard.press("Backspace");
    await expect.poll(() => readDoc(page)).toBe("> 甲\n");

    await loadDoc(page, "> 甲\\\n> 乙");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
    await expect
      .poll(() =>
        page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.mode ?? ""),
      )
      .toBe("source");
    await setCaret(page, 7);
    await page.keyboard.press("Backspace");
    const sourceAfter = await readDoc(page);
    expect(sourceAfter).not.toBe("> 甲乙");
    expect(sourceAfter).toContain("\\");
  });

  test("deferred end-of-paragraph break undo / redo through real keyboard", async ({ page }) => {
    await loadAndCaret(page, "> 甲", 3);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe("> 甲\n> ");
    await page.waitForTimeout(650);
    await page.keyboard.type("乙");
    await expect.poll(() => readDoc(page)).toBe("> 甲\\\n> 乙");
    await page.waitForTimeout(650);
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => readDoc(page)).toBe("> 甲\n> ");
    expect(await selectionHead(page)).toBe(6);
    await page.keyboard.type("丙");
    await expect.poll(() => readDoc(page)).toBe("> 甲\\\n> 丙");
    await page.waitForTimeout(650);
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => readDoc(page)).toBe("> 甲\n> ");
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => readDoc(page)).toBe("> 甲");
    await page.keyboard.press(REDO_KEY);
    await expect.poll(() => readDoc(page)).toBe("> 甲\n> ");
  });

  test("deleting auto-created continuation restores pending break; existing LF stays soft", async ({
    page,
  }) => {
    const cases = [
      {
        source: "> 甲\n> 后文",
        afterShift: "> 甲\n> \n> 后文",
        afterType: "> 甲\\\n> 乙\n> 后文",
        afterDelete: "> 甲\n> \n> 后文",
        afterRetype: "> 甲\\\n> 丙\n> 后文",
        path: "/fixtures/container-line-break-retype-quote.md",
      },
      {
        source: "- 甲\n  后文",
        afterShift: "- 甲\n  \n  后文",
        afterType: "- 甲\\\n  乙\n  后文",
        afterDelete: "- 甲\n  \n  后文",
        afterRetype: "- 甲\\\n  丙\n  后文",
        path: "/fixtures/container-line-break-retype-list.md",
      },
    ];
    for (const item of cases) {
      await loadAndCaret(page, item.source, 3);
      await page.keyboard.press("Shift+Enter");
      await expect.poll(() => readDoc(page)).toBe(item.afterShift);
      expect(await selectionHead(page)).toBe(6);
      await page.keyboard.type("乙");
      await expect.poll(() => readDoc(page)).toBe(item.afterType);
      await page.keyboard.press("Backspace");
      await expect.poll(() => readDoc(page)).toBe(item.afterDelete);
      await page.keyboard.type("丙");
      await expect.poll(() => readDoc(page)).toBe(item.afterRetype);
      expect(item.afterRetype.match(/\\/g) ?? []).toHaveLength(1);
      expect(item.afterRetype.endsWith("\n> 后文") || item.afterRetype.endsWith("\n  后文")).toBe(
        true,
      );
      const html = renderFragmentHtml(item.afterRetype);
      expect(html).toMatch(/<br\s*\/?>/);
      expect(html.match(/<br\s*\/?>/g) ?? []).toHaveLength(1);

      await saveAs(page, item.path);
      await expect.poll(() => persisted(page, item.path)).toBe(item.afterRetype);
      await loadDoc(page, item.afterRetype);
      expect(await readDoc(page)).toBe(item.afterRetype);
    }
  });

  test("source mode keeps the old first-layer quote Enter semantics", async ({ page }) => {
    await loadDoc(page, "> > 123");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
    await expect
      .poll(() =>
        page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.mode ?? ""),
      )
      .toBe("source");
    await setCaret(page, 7);
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("> > 123\n> ");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
    await expect
      .poll(() =>
        page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.mode ?? ""),
      )
      .toBe("wysiwyg");
    await loadAndCaret(page, "> > 123", 7);
    await page.keyboard.press("Enter");
    await expect.poll(() => readDoc(page)).toBe("> > 123\n> > ");
  });

  test("composition does not hijack Enter inside quote or list containers", async ({ page }) => {
    for (const source of ["> 甲", "- 甲"]) {
      await loadAndCaret(page, source, source.length);
      await page.evaluate(() => window.__MD_EDITOR_E2E__!.setCompositionActive(true));
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      // 交回浏览器默认路径（Chromium 普通换行 / WebKit 可能插入 1–2 个裸换行）：
      // 只允许追加裸 LF，不得出现引用续行 `> `、列表缩进/marker 或硬换行反斜杠。
      const current = await readDoc(page);
      expect(current.startsWith(source)).toBe(true);
      expect(current.slice(source.length).replace(/\n/g, "")).toBe("");
      expect(current).not.toContain("\\");
      expect(current.slice(source.length)).not.toContain("> ");
      expect(current.slice(source.length)).not.toContain("- ");
      await page.evaluate(() => window.__MD_EDITOR_E2E__!.setCompositionActive(false));
    }
  });

  test("end-of-document container breaks scroll the caret into view immediately", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 780 });
    const sentences = Array.from({ length: 418 }, (_, index) => `第${index + 1}句。`).join("\n\n");
    const cases = [
      { last: "> 甲", key: "Shift+Enter", suffix: "\n> ", typedSuffix: "\\\n> 乙" },
      { last: "- 甲", key: "Shift+Enter", suffix: "\n  ", typedSuffix: "\\\n  乙" },
      { last: "- [ ] 甲", key: "Shift+Enter", suffix: "\n      ", typedSuffix: "\\\n      乙" },
      { last: "> > 甲", key: "Enter", suffix: "\n> > ", typedSuffix: "\n> > 乙" },
    ];
    for (const item of cases) {
      const source = `${sentences}\n\n${item.last}`;
      await loadDoc(page, source);
      await setCaret(page, source.length);
      await expect.poll(() => selectionHead(page)).toBe(source.length);
      await page.waitForTimeout(150);
      await page.keyboard.press(item.key);
      await expect.poll(() => readDoc(page)).toBe(`${source}${item.suffix}`);
      await page.waitForTimeout(750);
      const after = await page.evaluate(() => {
        const cursors = [...document.querySelectorAll(".cm-cursor")];
        const cursor = cursors[0]?.getBoundingClientRect();
        const scroller = document.querySelector(".cm-scroller");
        const lastLine = [...document.querySelectorAll(".cm-content .cm-line")].at(-1);
        const lineRect = lastLine?.getBoundingClientRect();
        return {
          cursorCount: cursors.length,
          cursorTop: cursor?.top ?? Number.NaN,
          cursorBottom: cursor?.bottom ?? Number.NaN,
          lineTop: lineRect?.top ?? Number.NaN,
          lineBottom: lineRect?.bottom ?? Number.NaN,
          viewportBottom: window.innerHeight,
          scrollTop: scroller?.scrollTop ?? -1,
          scrollHeight: scroller?.scrollHeight ?? -1,
        };
      });
      expect(after.cursorTop, JSON.stringify(after)).toBeGreaterThanOrEqual(0);
      expect(after.cursorBottom, JSON.stringify(after)).toBeLessThanOrEqual(
        after.viewportBottom + 0.5,
      );
      const scrollBeforeType = after.scrollTop;
      await page.keyboard.type("乙");
      await expect.poll(() => readDoc(page)).toBe(`${source}${item.typedSuffix}`);
      await page.waitForTimeout(100);
      const scrollAfterType = await page.evaluate(
        () => document.querySelector(".cm-scroller")?.scrollTop ?? -1,
      );
      expect(Math.abs(scrollAfterType - scrollBeforeType)).toBeLessThanOrEqual(1);
    }

    // 中段容器换行：光标行本来就在视口内时，原生 scrollIntoView 不得产生滚动跳变。
    const midSource = `${sentences.slice(0, 200)}\n\n> 甲\n\n${sentences.slice(200)}`;
    await loadAndCaret(page, midSource, midSource.indexOf("> 甲") + 3);
    await page.evaluate(() => {
      const line = [...document.querySelectorAll(".cm-content .cm-line")].find(
        (element) => element.textContent?.trim() === "甲",
      );
      const scroller = document.querySelector<HTMLElement>(".cm-scroller");
      if (!line || !scroller) return;
      const lineRect = line.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      scroller.scrollTop += lineRect.top - (scrollerRect.top + scrollerRect.height / 2);
    });
    await page.waitForTimeout(150);
    const midBefore = await page.evaluate(
      () => document.querySelector(".cm-scroller")?.scrollTop ?? -1,
    );
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => readDoc(page)).toBe(midSource.replace("> 甲\n\n", "> 甲\n> \n\n"));
    await page.waitForTimeout(300);
    const midAfter = await page.evaluate(
      () => document.querySelector(".cm-scroller")?.scrollTop ?? -1,
    );
    expect(Math.abs(midAfter - midBefore)).toBeLessThanOrEqual(1);
  });

  test("save through the desktop file bridge and reopen keeps container breaks", async ({
    page,
  }) => {
    const source = "> - [ ] 甲";
    const expected = "> - [ ] 甲\\\n>       乙";
    const path = "/fixtures/container-line-break-saved.md";
    await loadAndCaret(page, source, source.length);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("乙");
    await expect.poll(() => readDoc(page)).toBe(expected);
    await saveAs(page, path);
    await expect.poll(() => persisted(page, path)).toBe(expected);
    expect(await persisted(page, path)).toContain("\\");

    await loadDoc(page, expected);
    expect(await readDoc(page)).toBe(expected);
    expect((await visibleLines(page)).join("\n")).not.toContain("\\");
    expect(hardBreakContexts(expected)).toEqual([{ quoteDepth: 1, listItems: 1, task: true }]);
    expect(containerTotals(expected)).toEqual({ quote: 1, listItems: 1, task: 1 });
    expect(renderFragmentHtml(expected).match(/type="checkbox"/g) ?? []).toHaveLength(1);
  });

  test("real keyboard: deleting container markup before committed break heals backslash, undo/redo, save/reopen", async ({
    page,
  }) => {
    const cases = [
      {
        name: "quote",
        source: "> 甲",
        afterType: "> 甲\\\n> 乙",
        markerLength: 2,
        healed: "甲\n> 乙",
        path: "/fixtures/container-marker-prefix-heal-quote.md",
      },
      {
        name: "list",
        source: "- 甲",
        afterType: "- 甲\\\n  乙",
        markerLength: 2,
        healed: "甲\n  乙",
        path: "/fixtures/container-marker-prefix-heal-list.md",
      },
    ];
    for (const item of cases) {
      await loadAndCaret(page, item.source, item.source.length);
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("乙");
      await expect.poll(() => readDoc(page)).toBe(item.afterType);
      await page.waitForTimeout(650);
      await setCaret(page, item.markerLength);
      await expect.poll(() => selectionHead(page)).toBe(item.markerLength);
      await page.keyboard.press("Backspace");
      await expect.poll(() => readDoc(page)).toBe(item.healed);
      expect((await visibleLines(page)).join("\n")).not.toContain("\\");

      await page.keyboard.press(`${MOD_KEY}+z`);
      await expect.poll(() => readDoc(page)).toBe(item.afterType);
      await page.keyboard.press(REDO_KEY);
      await expect.poll(() => readDoc(page)).toBe(item.healed);

      await saveAs(page, item.path);
      await expect.poll(() => persisted(page, item.path)).toBe(item.healed);
      await loadDoc(page, item.afterType);
      expect(await readDoc(page)).toBe(item.afterType);
      expect((await visibleLines(page)).join("\n")).not.toContain("\\");
      await loadDoc(page, item.healed);
      expect(await readDoc(page)).toBe(item.healed);
    }
  });
});
