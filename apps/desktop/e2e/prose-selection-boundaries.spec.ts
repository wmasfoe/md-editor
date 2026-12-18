import { expect, test, type Page } from "@playwright/test";
import { MOD_KEY, loadDoc, readDoc, setCaret } from "./editor-e2e-helpers";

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
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 120_000 });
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

  test("任务项硬换行：左右一步跨过隐藏反斜杠，Shift 往返折叠，保存重开", async ({ page }) => {
    const cases = [
      { name: "unchecked", source: "- [ ] 甲", afterType: "- [ ] 甲\\\n      乙" },
      { name: "checked", source: "- [x] 甲", afterType: "- [x] 甲\\\n      乙" },
      {
        name: "task inside quote",
        source: "> - [ ] 甲",
        afterType: "> - [ ] 甲\\\n>       乙",
      },
    ];
    for (const item of cases) {
      await openWorkspaceFile(
        page,
        { [TARGET_PATH]: item.source, [OTHER_PATH]: "其他\n" },
        TARGET_PATH,
      );
      await setCaret(page, item.source.length);
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("乙");
      await expect.poll(() => readDoc(page)).toBe(item.afterType);
      const slash = item.afterType.indexOf("\\");
      const nextLineStart = slash + 2;
      await setCaret(page, slash);
      await page.keyboard.press("ArrowRight");
      const next = await expectSelection(page, {
        anchor: nextLineStart,
        head: nextLineStart,
        markdown: item.afterType,
      });
      expect(next.caret).not.toBeNull();
      expect(next.lines.some((line) => line.text.includes("乙"))).toBe(true);
      await page.keyboard.press("ArrowLeft");
      const previous = await expectSelection(page, {
        anchor: slash,
        head: slash,
        markdown: item.afterType,
      });
      expect(previous.caret).not.toBeNull();
      await page.keyboard.press("Shift+ArrowRight");
      const extended = await expectSelection(page, {
        anchor: slash,
        head: nextLineStart,
        markdown: item.afterType,
      });
      expect(extended.head).toBe(nextLineStart);
      await page.keyboard.press("Shift+ArrowLeft");
      const collapsed = await expectSelection(page, {
        anchor: slash,
        head: slash,
        empty: true,
        markdown: item.afterType,
      });
      expect(collapsed.empty).toBe(true);
    }

    // 普通列表对照：与任务项一样一步跨过隐藏边界。
    const listDoc = "- 甲\\\n  乙";
    await openWorkspaceFile(page, { [TARGET_PATH]: listDoc }, TARGET_PATH);
    const listSlash = listDoc.indexOf("\\");
    await setCaret(page, listSlash);
    await page.keyboard.press("ArrowRight");
    await expectSelection(page, {
      anchor: listSlash + 2,
      head: listSlash + 2,
      markdown: listDoc,
    });
    await page.keyboard.press("ArrowLeft");
    await expectSelection(page, { anchor: listSlash, head: listSlash, markdown: listDoc });

    // 连续短行任务项：上下逐行停靠在隐藏反斜杠之前。
    const stacked = "- [ ] 上面一行长文本\\\n      中\\\n      短\\\n      下面一行长文本";
    await openWorkspaceFile(page, { [TARGET_PATH]: stacked }, TARGET_PATH);
    const slash1 = stacked.indexOf("\\");
    const slash2 = stacked.indexOf("\\", slash1 + 1);
    const slash3 = stacked.indexOf("\\", slash2 + 1);
    await setCaret(page, slash1);
    await page.keyboard.press("ArrowDown");
    await expectSelection(page, { anchor: slash2, head: slash2, markdown: stacked });
    await page.keyboard.press("ArrowDown");
    await expectSelection(page, { anchor: slash3, head: slash3, markdown: stacked });
    await page.keyboard.press("ArrowUp");
    await expectSelection(page, { anchor: slash2, head: slash2, markdown: stacked });
    await page.keyboard.press("ArrowUp");
    await expectSelection(page, { anchor: slash1, head: slash1, markdown: stacked });

    // 源码模式与手写字面反斜杠不跳过。
    await openWorkspaceFile(page, { [TARGET_PATH]: "- [ ] 甲\\丙" }, TARGET_PATH);
    await setCaret(page, 7);
    await page.keyboard.press("ArrowRight");
    await expectSelection(page, { anchor: 8, head: 8, markdown: "- [ ] 甲\\丙" });
    await page.keyboard.press("ArrowLeft");
    await expectSelection(page, { anchor: 7, head: 7, markdown: "- [ ] 甲\\丙" });

    const sourceDoc = "- [ ] 甲\\\n      乙";
    await openWorkspaceFile(page, { [TARGET_PATH]: sourceDoc }, TARGET_PATH);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
    await setCaret(page, 7);
    await page.keyboard.press("ArrowRight");
    await expectSelection(page, { anchor: 8, head: 8, markdown: sourceDoc });

    // 真实文件桥保存重开（未勾选任务）。
    const savedDoc = "- [ ] 甲\\\n      乙";
    await openWorkspaceFile(page, { [TARGET_PATH]: savedDoc, [OTHER_PATH]: "其他\n" }, TARGET_PATH);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.save());
    await expect
      .poll(() =>
        page.evaluate((path) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(path), TARGET_PATH),
      )
      .toBe(savedDoc);
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), OTHER_PATH);
    await expect.poll(() => readDoc(page)).toBe("其他\n");
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), TARGET_PATH);
    await expect.poll(() => readDoc(page)).toBe(savedDoc);
    await setCaret(page, 7);
    await page.keyboard.press("ArrowRight");
    await expectSelection(page, { anchor: 9, head: 9, markdown: savedDoc });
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

  test("纵向短行硬换行：↓/↑ 停在可见短行中后反斜杠前，不跳行且保留目标列", async ({ page }) => {
    const source = "上面一行长文本\n中\\\n下面一行长文本";
    await openWorkspaceFile(page, { [TARGET_PATH]: source }, TARGET_PATH);
    expect((await uiState(page)).lines.map((line) => line.text)).toEqual([
      "上面一行长文本",
      "中",
      "下面一行长文本",
    ]);

    await setCaret(page, 7);
    const start = await uiState(page);
    expect(start.anchor).toBe(7);
    expect(start.head).toBe(7);
    expectCaretOnLine(start, "上面一行长文本");

    await page.keyboard.press("ArrowDown");
    const down = await expectSelection(page, { anchor: 9, head: 9, markdown: source });
    expectCaretOnLine(down, "中");

    await page.keyboard.press("ArrowUp");
    const up = await expectSelection(page, { anchor: 7, head: 7, markdown: source });
    expectCaretOnLine(up, "上面一行长文本");
    expect(Math.abs(up.caret!.x - start.caret!.x)).toBeLessThanOrEqual(1);

    await setCaret(page, 18);
    const end = await uiState(page);
    expect(end.anchor).toBe(18);
    expect(end.head).toBe(18);
    expectCaretOnLine(end, "下面一行长文本");

    await page.keyboard.press("ArrowUp");
    const upFromEnd = await expectSelection(page, { anchor: 9, head: 9, markdown: source });
    expectCaretOnLine(upFromEnd, "中");

    await page.keyboard.press("ArrowDown");
    const downBack = await expectSelection(page, { anchor: 18, head: 18, markdown: source });
    expectCaretOnLine(downBack, "下面一行长文本");
    expect(Math.abs(downBack.caret!.x - end.caret!.x)).toBeLessThanOrEqual(1);
  });

  test("纵向短行硬换行：Shift 扩选与反向回缩保留锚点并回到锚点折叠", async ({ page }) => {
    const source = "上面一行长文本\n中\\\n下面一行长文本";
    await openWorkspaceFile(page, { [TARGET_PATH]: source }, TARGET_PATH);

    await setCaret(page, 7);
    await page.keyboard.press("Shift+ArrowDown");
    const extended = await expectSelection(page, { anchor: 7, head: 9, markdown: source });
    expectCaretOnLine(extended, "中");
    await page.keyboard.press("Shift+ArrowUp");
    const collapsed = await expectSelection(page, {
      anchor: 7,
      head: 7,
      empty: true,
      markdown: source,
    });
    expectCaretOnLine(collapsed, "上面一行长文本");

    await setCaret(page, 18);
    await page.keyboard.press("Shift+ArrowUp");
    const extendedUp = await expectSelection(page, { anchor: 18, head: 9, markdown: source });
    expectCaretOnLine(extendedUp, "中");
    await page.keyboard.press("Shift+ArrowDown");
    const collapsedDown = await expectSelection(page, {
      anchor: 18,
      head: 18,
      empty: true,
      markdown: source,
    });
    expectCaretOnLine(collapsedDown, "下面一行长文本");

    // 同一个方向连续两下：先到短行可见停靠点，再到下一行，不一次跨两行。
    await setCaret(page, 7);
    await page.keyboard.press("Shift+ArrowDown");
    await expectSelection(page, { anchor: 7, head: 9, markdown: source });
    await page.keyboard.press("Shift+ArrowDown");
    const second = await expectSelection(page, { anchor: 7, head: 18, markdown: source });
    expectCaretOnLine(second, "下面一行长文本");
    await page.keyboard.press("Shift+ArrowUp");
    await expectSelection(page, { anchor: 7, head: 9, markdown: source });
    await page.keyboard.press("Shift+ArrowUp");
    await expectSelection(page, { anchor: 7, head: 7, empty: true, markdown: source });
  });

  test("连续短行硬换行：每次纵向步进只跨一条硬换行，不连跳多行", async ({ page }) => {
    const source = "上面一行长文本\n中\\\n短\\\n下面一行长文本";
    await openWorkspaceFile(page, { [TARGET_PATH]: source }, TARGET_PATH);
    expect((await uiState(page)).lines.map((line) => line.text)).toEqual([
      "上面一行长文本",
      "中",
      "短",
      "下面一行长文本",
    ]);

    await setCaret(page, 7);
    const start = await uiState(page);
    await page.keyboard.press("ArrowDown");
    const downOne = await expectSelection(page, { anchor: 9, head: 9, markdown: source });
    expectCaretOnLine(downOne, "中");
    await page.keyboard.press("ArrowDown");
    const downTwo = await expectSelection(page, { anchor: 12, head: 12, markdown: source });
    expectCaretOnLine(downTwo, "短");
    await page.keyboard.press("ArrowDown");
    const downThree = await expectSelection(page, { anchor: 21, head: 21, markdown: source });
    expectCaretOnLine(downThree, "下面一行长文本");

    await setCaret(page, 21);
    await page.keyboard.press("ArrowUp");
    const upOne = await expectSelection(page, { anchor: 12, head: 12, markdown: source });
    expectCaretOnLine(upOne, "短");
    await page.keyboard.press("ArrowUp");
    const upTwo = await expectSelection(page, { anchor: 9, head: 9, markdown: source });
    expectCaretOnLine(upTwo, "中");
    await page.keyboard.press("ArrowUp");
    const upThree = await expectSelection(page, { anchor: 7, head: 7, markdown: source });
    expectCaretOnLine(upThree, "上面一行长文本");
    expect(Math.abs(upThree.caret!.x - start.caret!.x)).toBeLessThanOrEqual(1);

    await setCaret(page, 7);
    await page.keyboard.press("Shift+ArrowDown");
    const extendedOne = await expectSelection(page, { anchor: 7, head: 9, markdown: source });
    expectCaretOnLine(extendedOne, "中");
    await page.keyboard.press("Shift+ArrowDown");
    const extendedTwo = await expectSelection(page, { anchor: 7, head: 12, markdown: source });
    expectCaretOnLine(extendedTwo, "短");
    await page.keyboard.press("Shift+ArrowDown");
    const extendedBottom = await expectSelection(page, {
      anchor: 7,
      head: 21,
      markdown: source,
    });
    expectCaretOnLine(extendedBottom, "下面一行长文本");
    await page.keyboard.press("Shift+ArrowUp");
    const retractOne = await expectSelection(page, { anchor: 7, head: 12, markdown: source });
    expectCaretOnLine(retractOne, "短");
    await page.keyboard.press("Shift+ArrowUp");
    const retractTwo = await expectSelection(page, { anchor: 7, head: 9, markdown: source });
    expectCaretOnLine(retractTwo, "中");
    await page.keyboard.press("Shift+ArrowUp");
    await expectSelection(page, { anchor: 7, head: 7, empty: true, markdown: source });
  });

  test("折叠分隔后紧接短行：跳过折叠行后仍停在短行反斜杠之前", async ({ page }) => {
    const source = "甲乙\n\n中\\\n下面一行长文本";
    await openWorkspaceFile(page, { [TARGET_PATH]: source }, TARGET_PATH);
    expect((await uiState(page)).lines.map((line) => line.text)).toEqual([
      "甲乙",
      "",
      "中",
      "下面一行长文本",
    ]);

    await setCaret(page, 2);
    await page.keyboard.press("ArrowDown");
    const down = await expectSelection(page, { anchor: 5, head: 5, markdown: source });
    expectCaretOnLine(down, "中");

    await setCaret(page, 14);
    await page.keyboard.press("ArrowUp");
    const upOne = await expectSelection(page, { anchor: 5, head: 5, markdown: source });
    expectCaretOnLine(upOne, "中");
    await page.keyboard.press("ArrowUp");
    const upTwo = await expectSelection(page, { anchor: 2, head: 2, markdown: source });
    expectCaretOnLine(upTwo, "甲乙");

    await setCaret(page, 2);
    await page.keyboard.press("Shift+ArrowDown");
    const extended = await expectSelection(page, { anchor: 2, head: 5, markdown: source });
    expectCaretOnLine(extended, "中");
    await page.keyboard.press("Shift+ArrowUp");
    await expectSelection(page, { anchor: 2, head: 2, empty: true, markdown: source });
  });

  test("对照：单 LF 与行尾双空格软/硬换行的纵向导航保持既有行为", async ({ page }) => {
    const singleLf = "上面一行长文本\n中\n下面一行长文本";
    await openWorkspaceFile(page, { [TARGET_PATH]: singleLf }, TARGET_PATH);
    await setCaret(page, 7);
    const lfStart = await uiState(page);
    await page.keyboard.press("ArrowDown");
    const lfDown = await expectSelection(page, { anchor: 9, head: 9, markdown: singleLf });
    expectCaretOnLine(lfDown, "中");
    await page.keyboard.press("ArrowUp");
    const lfUp = await expectSelection(page, { anchor: 7, head: 7, markdown: singleLf });
    expectCaretOnLine(lfUp, "上面一行长文本");
    expect(Math.abs(lfUp.caret!.x - lfStart.caret!.x)).toBeLessThanOrEqual(1);

    await setCaret(page, 17);
    await page.keyboard.press("ArrowUp");
    const lfUpFromEnd = await expectSelection(page, { anchor: 9, head: 9, markdown: singleLf });
    expectCaretOnLine(lfUpFromEnd, "中");
    await page.keyboard.press("ArrowDown");
    await expectSelection(page, { anchor: 17, head: 17, markdown: singleLf });

    await setCaret(page, 7);
    await page.keyboard.press("Shift+ArrowDown");
    const lfExtended = await expectSelection(page, { anchor: 7, head: 9, markdown: singleLf });
    expectCaretOnLine(lfExtended, "中");
    await page.keyboard.press("Shift+ArrowUp");
    await expectSelection(page, { anchor: 7, head: 7, empty: true, markdown: singleLf });

    const doubleSpace = "上面一行长文本\n中  \n下面一行长文本";
    await openWorkspaceFile(page, { [TARGET_PATH]: doubleSpace }, TARGET_PATH);
    await setCaret(page, 7);
    const spaceStart = await uiState(page);
    await page.keyboard.press("ArrowDown");
    const spaceDown = await expectSelection(page, { anchor: 11, head: 11, markdown: doubleSpace });
    expectCaretOnLine(spaceDown, "中  ");
    await page.keyboard.press("ArrowUp");
    const spaceUp = await expectSelection(page, { anchor: 7, head: 7, markdown: doubleSpace });
    expectCaretOnLine(spaceUp, "上面一行长文本");
    expect(Math.abs(spaceUp.caret!.x - spaceStart.caret!.x)).toBeLessThanOrEqual(1);

    await setCaret(page, 19);
    await page.keyboard.press("ArrowUp");
    const spaceUpFromEnd = await expectSelection(page, {
      anchor: 11,
      head: 11,
      markdown: doubleSpace,
    });
    expectCaretOnLine(spaceUpFromEnd, "中  ");
    await page.keyboard.press("ArrowDown");
    await expectSelection(page, { anchor: 19, head: 19, markdown: doubleSpace });

    await setCaret(page, 7);
    await page.keyboard.press("Shift+ArrowDown");
    const spaceExtended = await expectSelection(page, {
      anchor: 7,
      head: 11,
      markdown: doubleSpace,
    });
    expectCaretOnLine(spaceExtended, "中  ");
    await page.keyboard.press("Shift+ArrowUp");
    await expectSelection(page, { anchor: 7, head: 7, empty: true, markdown: doubleSpace });
  });
});
