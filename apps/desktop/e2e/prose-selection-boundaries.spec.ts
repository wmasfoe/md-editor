import { expect, test, type Page } from "@playwright/test";
import { MOD_KEY, loadDoc, openFullApp, readDoc, setCaret } from "./editor-e2e-helpers";

/**
 * 正文隐藏分隔边界的选区导航（真实键盘 + 桌面 E2E 文件桥）。
 *
 * 回归的旧版缺陷：
 * 1. `甲乙\n\n丙丁` 第二段首 4 按 Shift+左 → 锚点4/头2；再 Shift+右，旧版停在头3
 *    （覆盖一个换行），输入戊得到 `甲乙\n戊丙丁`，破坏段落分隔；
 * 2. 反向及额外手写空行上同样在收缩端落入折叠行（头3）；
 * 3. 硬换行 `甲乙\` + LF + `丙丁` 从乙后右移第一步只越过隐藏反斜杠（头3，屏幕坐标不动）。
 *
 * 所有断言都走真实 `page.keyboard.press`，记录 selectionAnchor/Head 与可见光标矩形；
 * 文件打开 / 保存 / 重开走桌面 E2E 文件桥（`openFixture` / `save` / `readPersistedMarkdown`）。
 */

interface LineBox {
  readonly text: string;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly separator: string | null;
}

interface UiState {
  readonly markdown: string;
  readonly anchor: number;
  readonly head: number;
  readonly rangeCount: number;
  readonly empty: boolean;
  readonly caret: {
    readonly x: number;
    readonly top: number;
    readonly bottom: number;
    readonly height: number;
  } | null;
  readonly lines: readonly LineBox[];
}

const TARGET_PATH = "/fixtures/prose-selection-boundary.md";
const OTHER_PATH = "/fixtures/prose-selection-other.md";

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function uiState(page: Page): Promise<UiState> {
  await settle(page);
  return page.evaluate(() => {
    const renderer = window.__MD_EDITOR_E2E__?.getDiagnostics().renderer;
    const drawn = document.querySelector(".cm-cursor-primary, .cm-cursor");
    let rect: DOMRect | null = null;
    if (drawn instanceof HTMLElement) {
      const candidate = drawn.getBoundingClientRect();
      if (candidate.height > 0) {
        rect = candidate;
      }
    }
    if (!rect) {
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0).cloneRange();
        range.collapse(true);
        const candidate = range.getBoundingClientRect();
        if (candidate.height > 0) {
          rect = candidate;
        }
      }
    }
    const lines = Array.from(document.querySelectorAll(".cm-content > .cm-line")).map((element) => {
      const box = element.getBoundingClientRect();
      return {
        text: element.textContent ?? "",
        top: Math.round(box.top * 10) / 10,
        bottom: Math.round(box.bottom * 10) / 10,
        height: Math.round(box.height * 10) / 10,
        separator: element.getAttribute("data-md-prose-separator"),
      };
    });
    return {
      markdown: renderer?.markdown ?? "",
      anchor: renderer?.selectionAnchor ?? -1,
      head: renderer?.selectionHead ?? -1,
      rangeCount: renderer?.selectionRangeCount ?? -1,
      empty: renderer?.selectionRanges?.[0]?.anchor === renderer?.selectionRanges?.[0]?.head,
      caret: rect
        ? {
            x: Math.round(rect.left * 10) / 10,
            top: Math.round(rect.top * 10) / 10,
            bottom: Math.round(rect.bottom * 10) / 10,
            height: Math.round(rect.height * 10) / 10,
          }
        : null,
      lines,
    };
  });
}

function lineWith(state: UiState, prefix: string): LineBox {
  const found = state.lines.find((line) => line.text.startsWith(prefix));
  if (!found) {
    throw new Error(`missing line ${JSON.stringify(prefix)} in ${JSON.stringify(state.lines)}`);
  }
  return found;
}

/** 光标必须落在指定可见行的垂直范围内（不得停在折叠空行 / 隐藏字节上）。 */
function expectCaretOnLine(state: UiState, prefix: string): void {
  expect(state.caret, "caret rect must be visible").not.toBeNull();
  const line = lineWith(state, prefix);
  assertCaretInsideLine(state, line, prefix);
}

function assertCaretInsideLine(state: UiState, line: LineBox, label: string): void {
  const caret = state.caret!;
  const center = (caret.top + caret.bottom) / 2;
  expect(
    center >= line.top - 1 && center <= line.bottom + 1,
    `caret center ${center} should be inside ${JSON.stringify(label)} line [${line.top},${line.bottom}]`,
  ).toBe(true);
}

/** 光标落在用户手写的可停靠空行（非折叠分隔行）上。 */
function expectCaretOnHandwrittenBlank(state: UiState): void {
  expect(state.caret, "caret rect must be visible").not.toBeNull();
  const blank = state.lines.find((line) => line.text === "" && line.separator === null);
  expect(blank, "handwritten blank line must be visible").toBeDefined();
  assertCaretInsideLine(state, blank!, "handwritten blank line");
}

async function openWorkspaceFile(
  page: Page,
  files: Record<string, string>,
  target: string,
): Promise<void> {
  await openFullApp(page);
  await page.evaluate(
    async ({ documents, path }) => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.setWorkspaceFiles(documents);
      await bridge.openFolder();
      await bridge.openFixture(path);
    },
    { documents: files, path: target },
  );
  await expect.poll(() => readDoc(page)).toBe(files[target]!);
  await expect(page.locator(".cm-editor")).toHaveCount(1);
}

async function expectSelection(
  page: Page,
  expected: { anchor: number; head: number; empty?: boolean; markdown?: string },
): Promise<UiState> {
  let latest: UiState | null = null;
  await expect
    .poll(async () => {
      latest = await uiState(page);
      return {
        anchor: latest.anchor,
        head: latest.head,
        empty: latest.empty,
        markdown: latest.markdown,
      };
    })
    .toEqual({
      anchor: expected.anchor,
      head: expected.head,
      empty: expected.empty ?? expected.anchor === expected.head,
      markdown: expected.markdown ?? (await readDoc(page)),
    });
  return latest!;
}

test.describe("正文隐藏分隔边界的选区导航", () => {
  test.describe.configure({ timeout: 90_000 });

  test("两段文档：Shift+左/右回缩折叠，输入戊保持甲乙\\n\\n戊丙丁", async ({ page }) => {
    await openWorkspaceFile(page, { [TARGET_PATH]: "甲乙\n\n丙丁" }, TARGET_PATH);
    await setCaret(page, 4);
    const initial = await uiState(page);
    expect(initial.anchor).toBe(4);
    expect(initial.head).toBe(4);
    expectCaretOnLine(initial, "丙丁");

    await page.keyboard.press("Shift+ArrowLeft");
    const extended = await expectSelection(page, {
      anchor: 4,
      head: 2,
      markdown: "甲乙\n\n丙丁",
    });
    expectCaretOnLine(extended, "甲乙");

    await page.keyboard.press("Shift+ArrowRight");
    const collapsed = await expectSelection(page, {
      anchor: 4,
      head: 4,
      empty: true,
      markdown: "甲乙\n\n丙丁",
    });
    expectCaretOnLine(collapsed, "丙丁");

    await page.keyboard.type("戊");
    const typed = await expectSelection(page, {
      anchor: 5,
      head: 5,
      markdown: "甲乙\n\n戊丙丁",
    });
    expectCaretOnLine(typed, "戊丙丁");
  });

  test("在甲乙丙丁中间 Enter 新分段后重复同一序列并撤销", async ({ page }) => {
    await openWorkspaceFile(page, { [TARGET_PATH]: "甲乙丙丁" }, TARGET_PATH);
    await setCaret(page, 2);
    await page.keyboard.press("Enter");
    expect(await readDoc(page)).toBe("甲乙\n\n丙丁");
    await expectSelection(page, { anchor: 4, head: 4, markdown: "甲乙\n\n丙丁" });

    await page.keyboard.press("Shift+ArrowLeft");
    await expectSelection(page, { anchor: 4, head: 2, markdown: "甲乙\n\n丙丁" });
    await page.keyboard.press("Shift+ArrowRight");
    const collapsed = await expectSelection(page, {
      anchor: 4,
      head: 4,
      empty: true,
      markdown: "甲乙\n\n丙丁",
    });
    expectCaretOnLine(collapsed, "丙丁");

    await page.keyboard.type("戊");
    await expectSelection(page, { anchor: 5, head: 5, markdown: "甲乙\n\n戊丙丁" });
    await page.waitForTimeout(650);
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => readDoc(page)).toBe("甲乙\n\n丙丁");
    const undone = await uiState(page);
    expectCaretOnLine(undone, "丙丁");
  });

  test("反向：从第一段末 Shift+右扩选再 Shift+左回缩折叠", async ({ page }) => {
    await openWorkspaceFile(page, { [TARGET_PATH]: "甲乙\n\n丙丁" }, TARGET_PATH);
    await setCaret(page, 2);
    await page.keyboard.press("Shift+ArrowRight");
    const extended = await expectSelection(page, {
      anchor: 2,
      head: 4,
      markdown: "甲乙\n\n丙丁",
    });
    expectCaretOnLine(extended, "丙丁");

    await page.keyboard.press("Shift+ArrowLeft");
    const collapsed = await expectSelection(page, {
      anchor: 2,
      head: 2,
      empty: true,
      markdown: "甲乙\n\n丙丁",
    });
    expectCaretOnLine(collapsed, "甲乙");

    await page.keyboard.type("戊");
    const typed = await expectSelection(page, {
      anchor: 3,
      head: 3,
      markdown: "甲乙戊\n\n丙丁",
    });
    expectCaretOnLine(typed, "甲乙戊");
  });

  test("连续扩选再回缩：逐键记录 anchor/head，到锚点彻底折叠", async ({ page }) => {
    await openWorkspaceFile(page, { [TARGET_PATH]: "甲乙\n\n丙丁" }, TARGET_PATH);
    await setCaret(page, 4);

    await page.keyboard.press("Shift+ArrowLeft");
    await expectSelection(page, { anchor: 4, head: 2, markdown: "甲乙\n\n丙丁" });
    await page.keyboard.press("Shift+ArrowLeft");
    await expectSelection(page, { anchor: 4, head: 1, markdown: "甲乙\n\n丙丁" });
    await page.keyboard.press("Shift+ArrowRight");
    await expectSelection(page, { anchor: 4, head: 2, markdown: "甲乙\n\n丙丁" });
    await page.keyboard.press("Shift+ArrowRight");
    const collapsed = await expectSelection(page, {
      anchor: 4,
      head: 4,
      empty: true,
      markdown: "甲乙\n\n丙丁",
    });
    expectCaretOnLine(collapsed, "丙丁");

    // 彻底折叠后继续右扩，选中丙，再左收回锚点。
    await page.keyboard.press("Shift+ArrowRight");
    await expectSelection(page, { anchor: 4, head: 5, markdown: "甲乙\n\n丙丁" });
    await page.keyboard.press("Shift+ArrowLeft");
    await expectSelection(page, { anchor: 4, head: 4, empty: true, markdown: "甲乙\n\n丙丁" });

    await page.keyboard.type("戊");
    await expectSelection(page, { anchor: 5, head: 5, markdown: "甲乙\n\n戊丙丁" });
  });

  test("Shift+↑↓ 跨分隔：保留像素列、不落入折叠行、回缩到锚点折叠", async ({ page }) => {
    await openWorkspaceFile(page, { [TARGET_PATH]: "甲乙\n\n丙丁" }, TARGET_PATH);
    await setCaret(page, 4);
    await page.keyboard.press("Shift+ArrowUp");
    const extended = await expectSelection(page, {
      anchor: 4,
      head: 0,
      markdown: "甲乙\n\n丙丁",
    });
    expectCaretOnLine(extended, "甲乙");

    await page.keyboard.press("Shift+ArrowDown");
    const collapsed = await expectSelection(page, {
      anchor: 4,
      head: 4,
      empty: true,
      markdown: "甲乙\n\n丙丁",
    });
    expectCaretOnLine(collapsed, "丙丁");

    await page.keyboard.type("戊");
    await expectSelection(page, { anchor: 5, head: 5, markdown: "甲乙\n\n戊丙丁" });
  });

  test("Shift+→↓ 从第一段开头跨到第二段开头，Shift+↑ 回缩折叠", async ({ page }) => {
    await openWorkspaceFile(page, { [TARGET_PATH]: "甲乙\n\n丙丁" }, TARGET_PATH);
    await setCaret(page, 0);
    await page.keyboard.press("Shift+ArrowDown");
    const extended = await expectSelection(page, {
      anchor: 0,
      head: 4,
      markdown: "甲乙\n\n丙丁",
    });
    expectCaretOnLine(extended, "丙丁");

    await page.keyboard.press("Shift+ArrowUp");
    const collapsed = await expectSelection(page, {
      anchor: 0,
      head: 0,
      empty: true,
      markdown: "甲乙\n\n丙丁",
    });
    expectCaretOnLine(collapsed, "甲乙");
  });

  test("额外显式空段：手写空行保持可停靠且逐步回缩", async ({ page }) => {
    await openWorkspaceFile(page, { [TARGET_PATH]: "甲乙\n\n\n丙丁" }, TARGET_PATH);
    await setCaret(page, 5);
    await page.keyboard.press("Shift+ArrowLeft");
    const onHandwritten = await expectSelection(page, {
      anchor: 5,
      head: 4,
      markdown: "甲乙\n\n\n丙丁",
    });
    expectCaretOnHandwrittenBlank(onHandwritten);

    await page.keyboard.press("Shift+ArrowLeft");
    const acrossSeparator = await expectSelection(page, {
      anchor: 5,
      head: 2,
      markdown: "甲乙\n\n\n丙丁",
    });
    expectCaretOnLine(acrossSeparator, "甲乙");

    await page.keyboard.press("Shift+ArrowRight");
    const retractOne = await expectSelection(page, {
      anchor: 5,
      head: 4,
      markdown: "甲乙\n\n\n丙丁",
    });
    expectCaretOnHandwrittenBlank(retractOne);
    await page.keyboard.press("Shift+ArrowRight");
    await expectSelection(page, {
      anchor: 5,
      head: 5,
      empty: true,
      markdown: "甲乙\n\n\n丙丁",
    });

    await page.keyboard.type("戊");
    await expectSelection(page, { anchor: 6, head: 6, markdown: "甲乙\n\n\n戊丙丁" });
  });

  test("跨多段：普通箭头与 Shift 扩选/回缩不落入任意分隔行", async ({ page }) => {
    await openWorkspaceFile(page, { [TARGET_PATH]: "甲乙\n\n丙丁\n\n戊己" }, TARGET_PATH);
    await setCaret(page, 8);

    await page.keyboard.press("ArrowLeft");
    await expectSelection(page, { anchor: 6, head: 6, markdown: "甲乙\n\n丙丁\n\n戊己" });
    await page.keyboard.press("ArrowLeft");
    await expectSelection(page, { anchor: 5, head: 5, markdown: "甲乙\n\n丙丁\n\n戊己" });
    await page.keyboard.press("ArrowRight");
    await expectSelection(page, { anchor: 6, head: 6, markdown: "甲乙\n\n丙丁\n\n戊己" });
    await page.keyboard.press("ArrowRight");
    await expectSelection(page, { anchor: 8, head: 8, markdown: "甲乙\n\n丙丁\n\n戊己" });

    await page.keyboard.press("Shift+ArrowLeft");
    await expectSelection(page, { anchor: 8, head: 6, markdown: "甲乙\n\n丙丁\n\n戊己" });
    await page.keyboard.press("Shift+ArrowLeft");
    await expectSelection(page, { anchor: 8, head: 5, markdown: "甲乙\n\n丙丁\n\n戊己" });
    await page.keyboard.press("Shift+ArrowRight");
    await expectSelection(page, { anchor: 8, head: 6, markdown: "甲乙\n\n丙丁\n\n戊己" });
    await page.keyboard.press("Shift+ArrowRight");
    await expectSelection(page, {
      anchor: 8,
      head: 8,
      empty: true,
      markdown: "甲乙\n\n丙丁\n\n戊己",
    });
  });

  test("硬换行：左右一步到下一行首/上一行尾，不落入隐藏字节且不改文档", async ({ page }) => {
    const hardBreak = "甲乙\\\n丙丁";
    await openWorkspaceFile(page, { [TARGET_PATH]: hardBreak }, TARGET_PATH);
    const visible = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".cm-content > .cm-line")).map(
        (element) => element.textContent ?? "",
      ),
    );
    expect(visible).toEqual(["甲乙", "丙丁"]);

    await setCaret(page, 2);
    const atLineEnd = await uiState(page);
    expectCaretOnLine(atLineEnd, "甲乙");
    await page.keyboard.press("ArrowRight");
    const nextLine = await expectSelection(page, {
      anchor: 4,
      head: 4,
      markdown: hardBreak,
    });
    expectCaretOnLine(nextLine, "丙丁");

    await page.keyboard.press("ArrowLeft");
    const prevLine = await expectSelection(page, {
      anchor: 2,
      head: 2,
      markdown: hardBreak,
    });
    expectCaretOnLine(prevLine, "甲乙");

    await page.keyboard.press("Shift+ArrowRight");
    const extended = await expectSelection(page, { anchor: 2, head: 4, markdown: hardBreak });
    expectCaretOnLine(extended, "丙丁");
    await page.keyboard.press("Shift+ArrowLeft");
    const collapsed = await expectSelection(page, {
      anchor: 2,
      head: 2,
      empty: true,
      markdown: hardBreak,
    });
    expectCaretOnLine(collapsed, "甲乙");
  });

  test("手写字面反斜杠不被跳过", async ({ page }) => {
    await openWorkspaceFile(page, { [TARGET_PATH]: "甲乙\\丙丁" }, TARGET_PATH);
    await setCaret(page, 2);
    const before = await uiState(page);
    expectCaretOnLine(before, "甲乙\\丙丁");
    await page.keyboard.press("ArrowRight");
    const after = await expectSelection(page, {
      anchor: 3,
      head: 3,
      markdown: "甲乙\\丙丁",
    });
    expect(after.caret!.x).toBeGreaterThan(before.caret!.x);
    await page.keyboard.press("ArrowLeft");
    await expectSelection(page, { anchor: 2, head: 2, markdown: "甲乙\\丙丁" });

    // 行末字面反斜杠同样是可见字符：左右键必须正常停靠，不被当成硬换行标记。
    const trailing = "路径 D:\\";
    await loadDoc(page, trailing);
    await setCaret(page, trailing.length);
    await page.keyboard.press("ArrowLeft");
    await expectSelection(page, {
      anchor: trailing.length - 1,
      head: trailing.length - 1,
      markdown: trailing,
    });
    await page.keyboard.press("ArrowRight");
    await expectSelection(page, {
      anchor: trailing.length,
      head: trailing.length,
      markdown: trailing,
    });
  });

  test("源码模式、鼠标点选、折行与普通箭头不回归", async ({ page }) => {
    await openWorkspaceFile(page, { [TARGET_PATH]: "甲乙\n\n丙丁" }, TARGET_PATH);

    // 鼠标点击折叠行仍重定向到段边界。
    const separator = page.locator(".cm-content > .cm-line[data-md-prose-separator]").first();
    const rect = await separator.boundingBox();
    expect(rect).not.toBeNull();
    await page.mouse.click(rect!.x + 8, rect!.y + rect!.height - 2);
    await expectSelection(page, { anchor: 4, head: 4, markdown: "甲乙\n\n丙丁" });
    await page.mouse.click(rect!.x + 8, rect!.y + 2);
    await expectSelection(page, { anchor: 2, head: 2, markdown: "甲乙\n\n丙丁" });

    // 源码模式：分隔行不再不可停靠，Shift+左可以落在原生换行位置 3。
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
    await setCaret(page, 4);
    await page.keyboard.press("Shift+ArrowLeft");
    await expectSelection(page, { anchor: 4, head: 3, markdown: "甲乙\n\n丙丁" });
    await page.keyboard.press("ArrowRight");
    await expectSelection(page, { anchor: 4, head: 4, markdown: "甲乙\n\n丙丁" });

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
    await page.waitForTimeout(60);
    await setCaret(page, 4);
    await page.keyboard.press("ArrowUp");
    await expectSelection(page, { anchor: 0, head: 0, markdown: "甲乙\n\n丙丁" });
    await page.keyboard.press("ArrowDown");
    await expectSelection(page, { anchor: 4, head: 4, markdown: "甲乙\n\n丙丁" });
  });

  test("折行（软换行）内左右键与 Shift 扩选保持原生字符移动", async ({ page }) => {
    const longLine = "甲乙丙丁戊己庚辛壬癸".repeat(16);
    await openWorkspaceFile(page, { [TARGET_PATH]: longLine }, TARGET_PATH);
    await setCaret(page, 0);
    const start = await uiState(page);
    await setCaret(page, longLine.length);
    const end = await uiState(page);
    expect(end.caret!.top).toBeGreaterThan(start.caret!.top + 10);

    await page.keyboard.press("ArrowLeft");
    await expectSelection(page, {
      anchor: longLine.length - 1,
      head: longLine.length - 1,
      markdown: longLine,
    });
    await page.keyboard.press("Shift+ArrowLeft");
    await expectSelection(page, {
      anchor: longLine.length - 1,
      head: longLine.length - 2,
      markdown: longLine,
    });
    await page.keyboard.press("Shift+ArrowRight");
    await expectSelection(page, {
      anchor: longLine.length - 1,
      head: longLine.length - 1,
      empty: true,
      markdown: longLine,
    });
    await page.keyboard.press("ArrowRight");
    await expectSelection(page, {
      anchor: longLine.length,
      head: longLine.length,
      markdown: longLine,
    });
  });

  test("桌面 E2E 文件桥：保存、切走重开，成段字节与取消选区行为保持", async ({ page }) => {
    const files = {
      [TARGET_PATH]: "甲乙\n\n丙丁",
      [OTHER_PATH]: "其他\n",
    };
    await openWorkspaceFile(page, files, TARGET_PATH);
    await setCaret(page, 4);
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowRight");
    await expectSelection(page, { anchor: 4, head: 4, empty: true, markdown: "甲乙\n\n丙丁" });
    await page.keyboard.type("戊");
    await expectSelection(page, { anchor: 5, head: 5, markdown: "甲乙\n\n戊丙丁" });

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
    await expect
      .poll(() =>
        page.evaluate((path) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(path), TARGET_PATH),
      )
      .toBe("甲乙\n\n戊丙丁");
    const savedLog = await page.evaluate(
      () => window.__MD_EDITOR_E2E__!.getDiagnostics().platform.saveLog,
    );
    expect(savedLog.at(-1)?.filePath).toBe(TARGET_PATH);
    expect(savedLog.at(-1)?.markdownLf).toBe("甲乙\n\n戊丙丁");

    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), OTHER_PATH);
    await expect.poll(() => readDoc(page)).toBe("其他\n");
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), TARGET_PATH);
    await expect.poll(() => readDoc(page)).toBe("甲乙\n\n戊丙丁");
    await expectSelection(page, { anchor: 0, head: 0, markdown: "甲乙\n\n戊丙丁" });

    await setCaret(page, 4);
    await page.keyboard.press("Shift+ArrowLeft");
    await expectSelection(page, { anchor: 4, head: 2, markdown: "甲乙\n\n戊丙丁" });
    await page.keyboard.press("Shift+ArrowRight");
    const collapsed = await expectSelection(page, {
      anchor: 4,
      head: 4,
      empty: true,
      markdown: "甲乙\n\n戊丙丁",
    });
    expectCaretOnLine(collapsed, "戊丙丁");

    await page.keyboard.type("己");
    await expectSelection(page, { anchor: 5, head: 5, markdown: "甲乙\n\n己戊丙丁" });
    await page.waitForTimeout(650);
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => readDoc(page)).toBe("甲乙\n\n戊丙丁");
  });
});
