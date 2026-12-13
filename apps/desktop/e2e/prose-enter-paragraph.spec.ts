import { expect, test, type Page } from "@playwright/test";
import { MOD_KEY, loadDoc, openFullApp as openApp, readDoc, setCaret } from "./editor-e2e-helpers";

/**
 * 顶层正文 Enter 的段落分段手感（事项 69，真实键盘 / 鼠标）。
 *
 * 缺陷本体（修复前）：顶层正文里 Enter 走 `defaultKeymap` 的 `insertNewlineAndIndent`，
 * 写出的只是一个**软换行** —— `123` + Enter 得到 `123\n`，CommonMark 仍把两行当同一段，
 * 于是「回车换段」在 WYSIWYG 里根本没有段落分隔，和 `Shift+Enter` 完全一样。
 *
 * 验收面（本 spec 用真实键盘与鼠标断言的切片；单元测试见
 * `packages/editor/tests/wysiwyg/prose-enter.test.ts`）：
 * 1. 一个 Enter 写出合法分隔（文末 / 段中 / 两段之间 / 第二段段首）；
 * 2. 新段行顶在「首字输入前后」不跳，已有后段的可视行顶偏移 ≤ 0.5px；
 * 3. 只有新段是新增可停靠空行，旧文档里手写的空行全部可见可停；
 * 4. ↑/↓ 跨结构分隔行并保留原生像素目标列（宽字形 → 窄字形）；
 * 5. 鼠标点在折叠行上落点重定向到段边界；
 * 6. 紧跟新分段的一次 Backspace 完整回到 Enter 之前，一次撤销只撤这一次；
 * 7. 粘贴 / 组合输入放行；源码模式与范围外块（引用 / 列表 / 标题 / Shift+Enter）不变。
 */

/** 单条可视行的几何与折叠标记（只取 `.cm-content` 的直接行，避免 widget 内部行）。 */
interface LineBox {
  readonly text: string;
  readonly top: number;
  readonly height: number;
  readonly separator: string | null;
}

/**
 * 等两帧：CodeMirror 的测量 / 渲染与选区光标层都在 `requestAnimationFrame` 之后落地，
 * 选区一变就读几何会拿到上一帧的旧坐标。
 */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

/** 按文本找一条可视行（几何断言用）。 */
function lineWith(boxes: readonly LineBox[], needle: string): LineBox {
  const found = boxes.find((line) => line.text.startsWith(needle));
  if (!found) {
    throw new Error(`找不到可视行 ${needle}`);
  }
  return found;
}

/** 一次往返同时取「源码 + 光标」，用于逐步快照断言。 */
async function docAndCaret(page: Page): Promise<{ doc: string; caret: number }> {
  return page.evaluate(() => {
    const renderer = window.__MD_EDITOR_E2E__?.getDiagnostics().renderer;
    return { doc: renderer?.markdown ?? "", caret: renderer?.selectionHead ?? -1 };
  });
}

async function lineBoxes(page: Page): Promise<readonly LineBox[]> {
  await settle(page);
  return page.evaluate(() =>
    Array.from(document.querySelectorAll(".cm-content > .cm-line")).map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        text: element.textContent ?? "",
        top: rect.top,
        height: rect.height,
        separator: element.getAttribute("data-md-prose-separator"),
      };
    }),
  );
}

/** 光标矩形：优先取渲染器自绘的光标层，退化到原生 DOM 选区。 */
async function caretRect(page: Page): Promise<{ x: number; top: number; height: number } | null> {
  await settle(page);
  return page.evaluate(() => {
    const drawn = document.querySelector(".cm-cursor-primary, .cm-cursor");
    if (drawn instanceof HTMLElement) {
      const rect = drawn.getBoundingClientRect();
      if (rect.height > 0) {
        return { x: rect.left, top: rect.top, height: rect.height };
      }
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      return null;
    }
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return { x: rect.left, top: rect.top, height: rect.height };
  });
}

async function selectionHead(page: Page): Promise<number> {
  return (
    (await page.evaluate(
      () => window.__MD_EDITOR_E2E__?.getDiagnostics().renderer?.selectionHead,
    )) ?? -1
  );
}

async function rendererMode(page: Page): Promise<string | undefined> {
  return page.evaluate(
    () => window.__MD_EDITOR_E2E__?.getDiagnostics().renderer?.mode as string | undefined,
  );
}

/** 折叠行（`data-md-prose-separator`）的可视行数。 */
async function foldedLineCount(page: Page): Promise<number> {
  return (await lineBoxes(page)).filter((line) => line.separator !== null).length;
}

test.describe("顶层正文 Enter 分段（真实键盘 / 鼠标）", () => {
  test.describe.configure({ timeout: 90_000 });

  test("文末：一个 Enter 写出合法段落分隔，新段行顶不跳", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123");
    await setCaret(page, 3);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n");
    expect(await selectionHead(page)).toBe(5);

    const before = await lineBoxes(page);
    const caretBefore = await caretRect(page);
    // 第一条空行折成段距（有折叠标记），光标所在的最后一行是新段（不折）。
    expect(before.filter((line) => line.separator !== null)).toHaveLength(1);
    expect(before.at(-1)!.separator).toBeNull();

    await page.keyboard.type("X");
    expect(await readDoc(page)).toBe("123\n\nX");
    const caretAfter = await caretRect(page);
    expect(caretAfter).not.toBeNull();
    // 同一类量（光标矩形 → 光标矩形）比较：新段行顶在首字输入前后不跳。
    expect(Math.abs(caretAfter!.top - caretBefore!.top)).toBeLessThanOrEqual(0.5);
  });

  test("文末且文档已以换行结尾：复用尾随换行，不多出可见空行", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123\n");
    await setCaret(page, 3);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n");
    expect(await selectionHead(page)).toBe(5);
    // 只有一条折叠行 + 光标所在的新段，没有多出来的空行。
    const boxes = await lineBoxes(page);
    expect(boxes.filter((line) => line.separator !== null)).toHaveLength(1);
    expect(boxes.at(-1)!.text).toBe("");
    await page.keyboard.type("X");
    expect(await readDoc(page)).toBe("123\n\nX");
  });

  test("段中：12|3 → 12\\n\\n3，光标在 3 之前", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123");
    await setCaret(page, 2);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("12\n\n3");
    expect(await selectionHead(page)).toBe(4);
    await page.keyboard.type("X");
    expect(await readDoc(page)).toBe("12\n\nX3");
  });

  test("已有两段的第一段末：两条结构分隔都稳定，只有新段是新增可停靠空行", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123\n\n456");
    await setCaret(page, 3);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n\n\n456");
    expect(await selectionHead(page)).toBe(5);

    const boxes = await lineBoxes(page);
    const before456 = boxes.find((line) => line.text.startsWith("456"))!;
    const caretBefore = await caretRect(page);
    // 上下两条都是折叠行（段距），中间那一条是新段本身。
    expect(boxes.filter((line) => line.separator !== null)).toHaveLength(2);

    await page.keyboard.type("X");
    expect(await readDoc(page)).toBe("123\n\nX\n\n456");
    const after = await lineBoxes(page);
    const moved456 = after.find((line) => line.text.startsWith("456"))!;
    const caretAfter = await caretRect(page);
    expect(Math.abs(moved456.top - before456.top)).toBeLessThanOrEqual(0.5);
    expect(caretAfter).not.toBeNull();
    expect(Math.abs(caretAfter!.top - caretBefore!.top)).toBeLessThanOrEqual(0.5);
    // 没有双重装饰：仍然是两条折叠行（各自间隙的第一条）。
    expect(after.filter((line) => line.separator !== null)).toHaveLength(2);
  });

  test("第二段段首插段：光标停在新空段，键入不粘进后段", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123\n\n456");
    await setCaret(page, 5);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n\n\n456");
    expect(await selectionHead(page)).toBe(5);
    await page.keyboard.type("X");
    expect(await readDoc(page)).toBe("123\n\nX\n\n456");
  });

  test("旧文档多空行：只折第一条，其余空行保持可停靠", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123\n\n\n456");
    // 只有间隙第一条空行折成段距。
    expect(await foldedLineCount(page)).toBe(1);
    const boxes = await lineBoxes(page);
    const folded = boxes.filter((line) => line.separator !== null)[0];
    const kept = boxes.filter((line) => line.separator === null && line.text.trim() === "")[0];
    expect(kept, "用户手写空行必须仍然存在").toBeDefined();
    expect(kept.top - folded.top).toBeGreaterThan(1);
    // 段距必须**大于**文字基线行距（Shift+Enter 的行距），否则回车分段与软换行无法区分。
    const textLine = boxes.find((line) => line.text.trim().length > 0)!;
    expect(folded.height).toBeGreaterThan(textLine.height);
    expect(folded.height / textLine.height).toBeGreaterThan(1.5);

    // 光标可以从第一段末正常停在手写空行上（不被吸附跳过）。
    await setCaret(page, 3);
    await page.keyboard.press("ArrowDown");
    const onBlank = await selectionHead(page);
    expect([4, 5]).toContain(onBlank);
  });

  test("↑/↓ 跨过结构分隔行并保留原生像素目标列", async ({ page }) => {
    await openApp(page);
    // 宽字形首段 + 足够长的窄字形后段：目标列以像素保存，窄字段落点不被夹到行尾。
    const source = "MMMM\n\niiiiiiiiiiiiiiiiiiii";
    await loadDoc(page, source);
    await setCaret(page, 4);
    const start = await caretRect(page);
    expect(start).not.toBeNull();

    // 向下：必须跳过折叠行，落在后段首行（不是段间空行）。
    await page.keyboard.press("ArrowDown");
    const head = await selectionHead(page);
    expect(head).toBeGreaterThanOrEqual(source.indexOf("iiiiii"));
    expect(head).toBeGreaterThan(6);
    const down = await caretRect(page);
    expect(down).not.toBeNull();
    // 宽字形（M）→ 窄字形（i）：目标列按像素保留，误差不超过一个最近字形宽。
    expect(Math.abs(down!.x - start!.x)).toBeLessThanOrEqual(12);

    // 反向：回到原位（同一字符位）。
    await page.keyboard.press("ArrowUp");
    expect(await selectionHead(page)).toBe(4);
  });

  test("鼠标点在折叠行上：落点重定向到段边界", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123\n\n456");
    // 段间的折叠行没有文本，用它的行框坐标点击（上半 → 上一段末，下半 → 下一段首）。
    const separator = page.locator(".cm-content > .cm-line[data-md-prose-separator]").first();
    const rect = await separator.boundingBox();
    expect(rect).not.toBeNull();
    await page.mouse.click(rect!.x + 8, rect!.y + rect!.height - 2);
    expect(await selectionHead(page)).toBe(5);
    await page.mouse.click(rect!.x + 8, rect!.y + 2);
    expect(await selectionHead(page)).toBe(3);
  });

  test("Backspace 互逆：文末 / 段中 / 两段之间 / 第二段段首", async ({ page }) => {
    const cases = [
      { doc: "123", caret: 3 },
      { doc: "123", caret: 2 },
      { doc: "123\n\n456", caret: 3 },
      { doc: "123\n\n456", caret: 5 },
    ] as const;
    await openApp(page);
    for (const item of cases) {
      await loadDoc(page, item.doc);
      await setCaret(page, item.caret);
      await page.keyboard.press("Enter");
      expect(await readDoc(page)).not.toBe(item.doc);
      await page.keyboard.press("Backspace");
      expect(await readDoc(page)).toBe(item.doc);
      expect(await selectionHead(page)).toBe(item.caret);
    }
  });

  test("撤销 / 重做：一次 Enter 只占一次撤销", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123\n\n456");
    await setCaret(page, 3);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n\n\n456");
    await page.keyboard.press(`${MOD_KEY}+z`);
    expect(await readDoc(page)).toBe("123\n\n456");
    await page.keyboard.press(`${MOD_KEY}+Shift+z`);
    expect(await readDoc(page)).toBe("123\n\n\n\n456");
    expect(await selectionHead(page)).toBe(5);
    // 重做之后身份仍然有效：一次 Backspace 回到 Enter 之前。
    await page.keyboard.press("Backspace");
    expect(await readDoc(page)).toBe("123\n\n456");
    expect(await selectionHead(page)).toBe(3);
  });

  test("粘贴与组合输入放行：不被分段语义吞键", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123");
    await setCaret(page, 3);
    await page.keyboard.press("Enter");
    // 粘贴走既有入口：内容原样落在新段里（含换行也照旧）。
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "粘贴内容");
      const content = document.querySelector(".cm-content") as HTMLElement;
      content.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    expect(await readDoc(page)).toBe("123\n\n粘贴内容");

    // 组合输入（仿真 composition 事件；真实输入法见 PR 说明）：分段语义不在组字中接管。
    await page.evaluate(() => {
      const content = document.querySelector(".cm-content") as HTMLElement;
      content.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    });
    expect(await readDoc(page)).toBe("123\n\n粘贴内容");
    await page.evaluate(() => {
      const content = document.querySelector(".cm-content") as HTMLElement;
      content.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "中文" }),
      );
    });
    // 组字结束后继续键入仍落在同一段里，没有被额外的空行或段落拆开。
    await page.keyboard.type("继续");
    expect(await readDoc(page)).toBe("123\n\n粘贴内容继续");
  });

  test("源码模式与范围外对照：Enter 保持各自既有行为", async ({ page }) => {
    await openApp(page);
    // 源码模式：单换行（不写段落分隔）。
    await loadDoc(page, "123");
    await page.keyboard.press(`${MOD_KEY}+/`);
    expect(await rendererMode(page)).toBe("source");
    await setCaret(page, 3);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n");
  });

  test("范围外块：引用 / 列表 / 标题的 Enter 不由本项接管", async ({ page }) => {
    await openApp(page);
    // 引用行末 Enter：续行（既有引用语义）。
    await loadDoc(page, "> 123");
    await setCaret(page, 5);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("> 123\n> ");
    // 列表行末 Enter：续新项（既有列表语义）。
    await loadDoc(page, "- 123");
    await setCaret(page, 5);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("- 123\n- ");
    // ATX 标题末 Enter：结束标题（既有标题语义），不写段落分隔。
    await loadDoc(page, "# 123");
    await setCaret(page, 5);
    await page.keyboard.press("Enter");
    // main 的既有标题语义：结束标题并落到下一行（不写段落分隔空行）。
    expect(await readDoc(page)).toBe("# 123\n");
  });

  test("缺陷 1：段首插段后，下方已有段与手写空行的几何都不跳（真实键盘）", async ({ page }) => {
    await openApp(page);
    const cases = [
      { doc: "123\n\n456", caret: 5, label: "两段之间" },
      { doc: "456", caret: 0, label: "文首" },
      { doc: "> 123\n\n456", caret: 7, label: "引用之后" },
    ] as const;
    for (const item of cases) {
      await loadDoc(page, item.doc);
      await setCaret(page, item.caret);
      await page.keyboard.press("Enter");
      const beforeTyping = await lineBoxes(page);
      const caretBefore = await caretRect(page);
      await page.keyboard.type("X");
      const afterTyping = await lineBoxes(page);
      const caretAfter = await caretRect(page);
      // 下方已有段的可视行顶：首字前后偏移 ≤ 0.5px。
      expect(
        Math.abs(lineWith(afterTyping, "456").top - lineWith(beforeTyping, "456").top),
        `${item.label}：下方段行顶不得跳动`,
      ).toBeLessThanOrEqual(0.5);
      // 新段行顶：首字前后 ≤ 0.5px。
      expect(
        Math.abs(caretAfter!.top - caretBefore!.top),
        `${item.label}：新段行顶不得跳动`,
      ).toBeLessThanOrEqual(0.5);
    }
  });

  test("缺陷 1：含手写空行时段首插段 —— 手写空行保持整行高且可停靠，只有本次结构分隔折叠", async ({
    page,
  }) => {
    await openApp(page);
    await loadDoc(page, "123\n\n\n456");
    await setCaret(page, 6);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("123\n\n\n\n\n456");
    expect(await selectionHead(page)).toBe(6);

    const boxes = await lineBoxes(page);
    const textLine = boxes.find((line) => line.text === "123")!;
    const folded = boxes.filter((line) => line.separator !== null);
    // 两条折叠行：结构分隔（第 2 行）与本次结构分隔（第 5 行）；第 3 行是用户手写的空行。
    expect(folded).toHaveLength(2);
    const blankLines = boxes.filter((line) => line.text.trim() === "");
    expect(blankLines).toHaveLength(4);
    const handwritten = blankLines[1];
    expect(Math.abs(handwritten.height - textLine.height)).toBeLessThanOrEqual(0.5);
    expect(handwritten.separator).toBeNull();
    // 本次结构分隔（第 5 行）才是折叠的那一条，手写空行在它之前。
    expect(blankLines[3].separator).not.toBeNull();
    expect(blankLines[0].separator).not.toBeNull();

    // 导航：↑ 先停在手写空行上（可停靠），再 ↑ 才跨过折叠行落到上一段行首
    // （像素目标列为 0，所以是行首而不是段末）。
    await page.keyboard.press("ArrowUp");
    expect(await selectionHead(page)).toBe(5);
    await page.keyboard.press("ArrowUp");
    expect(await selectionHead(page)).toBe(0);
  });

  test("缺陷 2：连续 Enter 与逐次 Backspace 互逆（文末 / 两段之间 / 手写空行）", async ({
    page,
  }) => {
    await openApp(page);
    const cases = [
      { doc: "123", caret: 3, enters: 2 },
      { doc: "123", caret: 3, enters: 3 },
      { doc: "123\n\n456", caret: 3, enters: 2 },
      { doc: "123\n\n\n456", caret: 3, enters: 2 },
      { doc: "123", caret: 0, enters: 2 },
      { doc: "123\n\n456", caret: 5, enters: 2 },
    ] as const;
    for (const item of cases) {
      await loadDoc(page, item.doc);
      await setCaret(page, item.caret);
      for (let index = 0; index < item.enters; index += 1) {
        await page.keyboard.press("Enter");
      }
      expect(await readDoc(page)).not.toBe(item.doc);
      for (let index = 0; index < item.enters; index += 1) {
        await page.keyboard.press("Backspace");
      }
      // 同次数退格必须逐字节回到原字节与光标。
      expect(await readDoc(page), `${JSON.stringify(item.doc)} ×${item.enters}`).toBe(item.doc);
      expect(await selectionHead(page)).toBe(item.caret);
    }
  });

  test("缺陷 2：键入首字后撤销，再退格仍完整回到 Enter 之前", async ({ page }) => {
    await openApp(page);
    for (const item of [
      { doc: "123", caret: 3 },
      { doc: "123\n\n456", caret: 5 },
    ] as const) {
      await loadDoc(page, item.doc);
      await setCaret(page, item.caret);
      await page.keyboard.press("Enter");
      await page.keyboard.type("X");
      await page.waitForTimeout(650);
      await page.keyboard.press(`${MOD_KEY}+z`);
      expect(await readDoc(page)).not.toBe(item.doc);
      await page.keyboard.press("Backspace");
      expect(await readDoc(page)).toBe(item.doc);
      expect(await selectionHead(page)).toBe(item.caret);
    }
  });

  test("连续 Enter ×9 与 ×12：文末 / 第一段末 / 第二段段首都能逐步回退", async ({ page }) => {
    await openApp(page);
    const scenarios = [
      { label: "文末", doc: "123", caret: 3 },
      { label: "第一段末", doc: "123\n\n456", caret: 3 },
      { label: "第二段段首", doc: "123\n\n456", caret: 5 },
    ] as const;
    for (const count of [9, 12] as const) {
      for (const item of scenarios) {
        await loadDoc(page, item.doc);
        await setCaret(page, item.caret);
        // 每按一次 Enter 记一份快照；退格必须逐步落回上一份快照（源码 + 光标）。
        const snapshots = [{ doc: item.doc, caret: item.caret }];
        for (let index = 0; index < count; index += 1) {
          await page.keyboard.press("Enter");
          snapshots.push(await docAndCaret(page));
        }
        expect(snapshots.at(-1)!.doc.length).toBeGreaterThan(item.doc.length);
        expect(snapshots.at(-1)!.caret).not.toBe(item.caret);
        for (let index = count; index > 0; index -= 1) {
          await page.keyboard.press("Backspace");
          const now = await docAndCaret(page);
          expect(now.doc, `${item.label} ×${count} 第 ${index} 次退格`).toBe(
            snapshots[index - 1].doc,
          );
          expect(now.caret, `${item.label} ×${count} 第 ${index} 次退格落点`).toBe(
            snapshots[index - 1].caret,
          );
        }
      }
    }
  });

  test("长链勘验：120 次连按后仅移动光标不改变链，回到 frontier 仍逐步退完", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123");
    await setCaret(page, 3);
    const snapshots = [{ doc: "123", caret: 3 }];
    for (let index = 0; index < 120; index += 1) {
      await page.keyboard.press("Enter");
      snapshots.push(await docAndCaret(page));
    }
    const frontier = snapshots.at(-1)!.caret;
    expect(frontier).toBe(124);
    // 只移动光标（选择事务，不改文档）：往返若干次，源码与链都不变。
    for (let round = 0; round < 5; round += 1) {
      await setCaret(page, 0);
      await setCaret(page, frontier);
    }
    expect(await readDoc(page)).toBe(snapshots.at(-1)!.doc);
    expect(await selectionHead(page)).toBe(frontier);
    // 回到 frontier 逐步退格：每一步仍落回上一份快照。
    for (let index = 120; index > 0; index -= 1) {
      await page.keyboard.press("Backspace");
      const now = await docAndCaret(page);
      expect(now.doc, `第 ${index} 次退格`).toBe(snapshots[index - 1].doc);
      expect(now.caret, `第 ${index} 次退格落点`).toBe(snapshots[index - 1].caret);
    }
  });

  test("缺陷 3：硬换行反斜杠前后的三种落点与一次退格（手写反斜杠字节不变）", async ({ page }) => {
    await openApp(page);
    const hardBreak = "A\\\nB";
    const cases = [
      { caret: 1, after: "A\n\\\nB", head: 2 },
      { caret: 2, after: "A\\\n\nB", head: 4 },
      { caret: 3, after: "A\\\n\nB", head: 4 },
    ] as const;
    for (const item of cases) {
      await loadDoc(page, hardBreak);
      await setCaret(page, item.caret);
      await page.keyboard.press("Enter");
      expect(await readDoc(page), `offset ${item.caret}`).toBe(item.after);
      // 关键回归：光标不得被不可停靠规则吸回上一行末尾。
      expect(await selectionHead(page), `offset ${item.caret} 落点`).toBe(item.head);
      await page.keyboard.press("Backspace");
      expect(await readDoc(page), `offset ${item.caret} 退格`).toBe(hardBreak);
      expect(await selectionHead(page)).toBe(item.caret);
    }
  });

  test("长文档：正文键入与滚动保持增量（不新增同步全文扫描）", async ({ page }) => {
    await openApp(page);
    const paragraphs = Array.from(
      { length: 1200 },
      (_, index) => `段落 ${index} 是长文档压测正文。`,
    );
    const source = `${paragraphs.join("\n\n")}\n`;
    await loadDoc(page, source);
    await setCaret(page, source.indexOf("段落 600 ") + "段落 600".length);

    // 装饰只算视口内的空行：折叠行数量必须与段落总数（1199）无关。
    const decorated = await page.evaluate(
      () => document.querySelectorAll("[data-md-prose-separator]").length,
    );
    expect(decorated).toBeGreaterThan(0);
    expect(decorated).toBeLessThan(120);

    const started = Date.now();
    await page.keyboard.type("abcdefghij");
    const elapsed = Date.now() - started;
    expect(await readDoc(page)).toContain("段落 600abcdefghij");
    // 10 次键入（含 Playwright 往返）在长文档里必须仍是增量级；任何「每次按键同步扫描
    // 全文 / 逐段遍历」的写法都会在这里以数量级超标暴露（本地实测约 24ms/键）。
    expect(elapsed).toBeLessThan(2500);
  });

  test("Shift+Enter 不在本项范围内（文字基线行距，不加段距）", async ({ page }) => {
    await openApp(page);
    await loadDoc(page, "123");
    await setCaret(page, 3);
    await page.keyboard.press("Shift+Enter");
    const doc = await readDoc(page);
    // main 的既有行为：软换行（同一段），且不产生折叠行。
    expect(doc.startsWith("123\n")).toBe(true);
    expect(await foldedLineCount(page)).toBe(0);
  });
});
