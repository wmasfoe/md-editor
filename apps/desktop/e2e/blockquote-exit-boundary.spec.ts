import { expect, test, type Page } from "@playwright/test";
import { parser } from "@lezer/markdown";
import {
  MOD_KEY,
  loadDoc,
  openFullApp as openApp,
  readDoc,
  runCommand,
  setCaret,
} from "./editor-e2e-helpers";

/**
 * 引用行 Enter 的退出边界（真实键盘 · desktop app）。
 *
 * 缺陷本体（修复前实测）：源 `> 123\n\nAfter`，在 `123` 后 Enter、Enter、键入 `456`、再 Enter，
 * 源码变成 `> 123\n456\n> \n\nAfter` —— 空引用行的旧写法只把本行清成空行、光标留在紧跟
 * `> 123` 的下一行，于是键入的正文被 GFM/CommonMark 当成引用的惰性续行（lazy continuation）吞回引用。
 *
 * 验收点：跨引用层有明确分隔、光标落在新内容起点、后续正文与换行原样保留、继续输入与再次 Enter
 * 均不重建退出的引用、嵌套只退一层、单次撤销整体回退、源码模式按键不变。
 */

/** 用 CommonMark 解析断言引用归属：返回 needle 是否仍落在 Blockquote 里。 */
function quoteOwnership(source: string, needle: string): "quote" | "outside" {
  const at = source.indexOf(needle);
  expect(at, `源码中找不到 ${needle}`).toBeGreaterThanOrEqual(0);
  const ranges: { from: number; to: number }[] = [];
  parser.parse(source).iterate({
    enter(node) {
      if (node.name === "Blockquote") {
        ranges.push({ from: node.from, to: node.to });
      }
    },
  });
  return ranges.some((range) => at >= range.from && at < range.to) ? "quote" : "outside";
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

async function pressEnter(page: Page): Promise<void> {
  await page.keyboard.press("Enter");
}

test.describe("引用行 Enter 的退出边界（真实键盘）", () => {
  test("主复现：退出后键入的正文不再被惰性续行吞进引用", async ({ page }) => {
    await openApp(page);
    const source = "> 123\n\nAfter";
    await loadDoc(page, source);
    await setCaret(page, source.indexOf("123") + 3);

    // 非空引用行：沿用既有续行
    await pressEnter(page);
    expect(await readDoc(page)).toBe("> 123\n> \n\nAfter");

    // 空引用行：一次事务退出，光标落在上方分隔之后的新行起点
    await pressEnter(page);
    expect(await readDoc(page)).toBe("> 123\n\n\n\nAfter");
    expect(await selectionHead(page)).toBe(7);

    // 键入正文：落在引用之外，且下方既有空段原样保留
    await page.keyboard.type("456");
    const typed = await readDoc(page);
    expect(typed).toBe("> 123\n\n456\n\nAfter");
    expect(quoteOwnership(typed, "456")).toBe("outside");

    // 再次 Enter + 键入：不重建退出的引用。
    // 注：顶层正文的 Enter 现在写出段落分隔（`456\n\n789`，见 docs/agent/specs/
    // prose_paragraph_enter_and_separator_spec.md）；本用例守的是「不重建引用」，
    // 段落分隔不影响这一结论。
    await pressEnter(page);
    await page.keyboard.type("789");
    const continued = await readDoc(page);
    expect(continued).toBe("> 123\n\n456\n\n789\n\nAfter");
    expect(continued).not.toContain("\n> ");
    expect(quoteOwnership(continued, "789")).toBe("outside");
  });

  test("无后续正文：退到文末留一条分隔，可直接键入", async ({ page }) => {
    await openApp(page);
    const source = "> 123\n> ";
    await loadDoc(page, source);
    await setCaret(page, source.length);

    await pressEnter(page);
    expect(await readDoc(page)).toBe("> 123\n\n");
    expect(await selectionHead(page)).toBe(7);

    await page.keyboard.type("456");
    const typed = await readDoc(page);
    expect(typed).toBe("> 123\n\n456");
    expect(quoteOwnership(typed, "456")).toBe("outside");
  });

  test("文末已以换行结尾：复用下方空行作为光标行，不多写空行", async ({ page }) => {
    await openApp(page);
    const source = "> 123\n> \n";
    await loadDoc(page, source);
    await setCaret(page, source.indexOf("> \n") + 2);

    await pressEnter(page);
    expect(await readDoc(page)).toBe("> 123\n\n");
    expect(await selectionHead(page)).toBe(7);

    await page.keyboard.type("456");
    const typed = await readDoc(page);
    expect(typed).toBe("> 123\n\n456");
    expect(quoteOwnership(typed, "456")).toBe("outside");
  });

  test("嵌套 marker-only 行只退出一层，后续文字进入外层引用", async ({ page }) => {
    await openApp(page);
    const source = "> > 123\n> > ";
    await loadDoc(page, source);
    await setCaret(page, source.length);

    await pressEnter(page);
    expect(await readDoc(page)).toBe("> > 123\n>\n> ");
    expect(await selectionHead(page)).toBe(12);

    await page.keyboard.type("后续");
    const typed = await readDoc(page);
    expect(typed).toBe("> > 123\n>\n> 后续");
    // 内层引用仍只含 123；新文字属于外层引用
    expect(quoteOwnership(typed, "123")).toBe("quote");
    expect(quoteOwnership(typed, "后续")).toBe("quote");
    expect(typed.split("\n")[0]).toBe("> > 123");
  });

  test("已有前后正文：补分隔但保留正文行与既有空段，后续段落各自独立", async ({ page }) => {
    await openApp(page);
    const source = "开头段落\n\n> 引用文字\n\n后续正文。\n";
    await loadDoc(page, source);
    await setCaret(page, source.indexOf("引用文字") + 4);

    await pressEnter(page);
    await pressEnter(page);
    await page.keyboard.type("乙");
    const typed = await readDoc(page);
    expect(typed).toBe("开头段落\n\n> 引用文字\n\n乙\n\n后续正文。\n");
    expect(quoteOwnership(typed, "乙")).toBe("outside");
    expect(quoteOwnership(typed, "后续正文。")).toBe("outside");

    await pressEnter(page);
    await page.keyboard.type("丙");
    const continued = await readDoc(page);
    // 后续 Enter 落在顶层正文段里：按本项语义写出段落分隔（不是软换行）。
    expect(continued).toBe("开头段落\n\n> 引用文字\n\n乙\n\n丙\n\n后续正文。\n");
    expect(continued).not.toContain("\n> 乙");
    expect(quoteOwnership(continued, "丙")).toBe("outside");
  });

  test("一次撤销整体回退退出与光标，重做可再回", async ({ page }) => {
    await openApp(page);
    const source = "> 123\n> \n\nAfter";
    await loadDoc(page, source);
    await setCaret(page, source.indexOf("> \n") + 2);

    await pressEnter(page);
    expect(await readDoc(page)).toBe("> 123\n\n\n\nAfter");
    expect(await selectionHead(page)).toBe(7);

    await page.keyboard.press(`${MOD_KEY}+z`);
    expect(await readDoc(page)).toBe("> 123\n> \n\nAfter");
    expect(await selectionHead(page)).toBe(8);

    await page.keyboard.press(`${MOD_KEY}+Shift+z`);
    expect(await readDoc(page)).toBe("> 123\n\n\n\nAfter");
    expect(await selectionHead(page)).toBe(7);
  });

  test("源码模式保持原按键：整行清除，不补分隔", async ({ page }) => {
    await openApp(page);
    const source = "> 123\n> \n\nAfter";
    await loadDoc(page, source);
    await runCommand(page, "Toggle Source Mode");
    expect(await rendererMode(page)).toBe("source");
    await setCaret(page, source.indexOf("> \n") + 2);

    await pressEnter(page);
    expect(await readDoc(page)).toBe("> 123\n\n\nAfter");
    expect(await selectionHead(page)).toBe(6);
  });

  test("源码模式嵌套空行仍按旧流程续行（只剥首层，不清整行）", async ({ page }) => {
    await openApp(page);
    const source = "> > 123\n> > ";
    await loadDoc(page, source);
    await runCommand(page, "Toggle Source Mode");
    expect(await rendererMode(page)).toBe("source");
    await setCaret(page, source.length);

    // 基线行为：只剥首层 marker 判空（`> ` 后仍有 `>`），所以继续而不是清行。
    await pressEnter(page);
    expect(await readDoc(page)).toBe("> > 123\n> > \n> ");
    expect(await selectionHead(page)).toBe(15);
  });
});
