import { expect, test, type Page } from "@playwright/test";

import { MOD_KEY } from "./editor-e2e-helpers";

/**
 * 硬换行 / 无空格引用 / 表格单元格 / IME 组合收尾的跨引擎（Chromium + WebKit）回归。
 *
 * 约束：
 * - 本文件不调用 `context.grantPermissions(["clipboard-write"])`：Playwright WebKit
 *   不支持该权限，旧 `ux-fixes-verification.spec.ts` 的 beforeEach 会在 WebKit 直接失败。
 *   需要剪贴板的用例改用浏览器标准 `ClipboardEvent` + `DataTransfer` 合成夹具，
 *   需要组合输入的用例用 `setCompositionActive` 派发标准 `CompositionEvent`；
 *   这些是合成事件夹具（代码中逐处标注），真实系统剪贴板 Cmd+V 由 Chromium 专用的
 *   `wysiwyg-paste-protection.spec.ts` 覆盖。
 * - 其余输入全部走真实键盘事件（Enter / Shift+Enter / 撤销快捷键）。
 */

const BS = "\\";
const ROOT = "/fixtures";
const DOC_PATH = `${ROOT}/cross-engine.md`;
const OTHER_PATH = `${ROOT}/cross-engine-other.md`;

const TABLE_MARKDOWN = [
  "Before table.",
  "",
  "| Header A | Header B |",
  "| --- | --- |",
  "| 1 | 2 |",
  "| 3 | 4 |",
  "",
  "After table.",
  "",
].join("\n");

const TABLE_BLOCK = ["| Header A | Header B |", "| --- | --- |", "| 1 | 2 |", "| 3 | 4 |"].join(
  "\n",
);

async function openApp(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => window.__MD_EDITOR_E2E__?.createNewDocument());
  await expect(page.locator(".cm-editor")).toHaveCount(1, { timeout: 30_000 });
}

async function setMarkdown(
  page: Page,
  markdown: string,
  path = "/fixtures/cross-engine.md",
): Promise<void> {
  await page.evaluate(
    ({ source, documentPath }) => {
      window.__MD_EDITOR_E2E__?.replaceDocument(source, documentPath, "wysiwyg");
    },
    { source: markdown, documentPath: path },
  );
  await expect.poll(() => getMarkdown(page)).toBe(markdown);
}

async function getMarkdown(page: Page): Promise<string> {
  return page.evaluate(() => {
    const diagnostics = window.__MD_EDITOR_E2E__?.getDiagnostics();
    return diagnostics?.renderer?.markdown ?? diagnostics?.snapshot?.markdown ?? "";
  });
}

async function setSelection(page: Page, from: number, to = from): Promise<void> {
  await page.evaluate(
    ([start, end]) => {
      window.__MD_EDITOR_E2E__?.setSelection(start, end);
    },
    [from, to],
  );
}

async function getSelection(page: Page): Promise<{ anchor: number; head: number }> {
  return page.evaluate(() => {
    const renderer = window.__MD_EDITOR_E2E__?.getDiagnostics().renderer;
    return {
      anchor: renderer?.selectionAnchor ?? -1,
      head: renderer?.selectionHead ?? -1,
    };
  });
}

async function openWorkspaceDocument(page: Page, markdown: string, path: string): Promise<void> {
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 30_000 });
  await page.evaluate(
    async ({ source, documentPath, otherPath }) => {
      const editor = window.__MD_EDITOR_E2E__!;
      editor.setWorkspaceFiles({
        [documentPath]: source,
        [otherPath]: "# Other\n",
      });
      await editor.openFolder();
      await editor.openFixture(documentPath);
    },
    { source: markdown, documentPath: path, otherPath: OTHER_PATH },
  );
  await expect(page.locator(".cm-editor")).toHaveCount(1, { timeout: 30_000 });
  await expect
    .poll(() =>
      page.evaluate(() => window.__MD_EDITOR_E2E__?.getDiagnostics().snapshot.filePath ?? null),
    )
    .toBe(path);
  await expect.poll(() => getMarkdown(page)).toBe(markdown);
}

async function persistedMarkdown(page: Page, path: string): Promise<string | null> {
  return page.evaluate(
    (target) => window.__MD_EDITOR_E2E__?.readPersistedMarkdown(target) ?? null,
    path,
  );
}

/**
 * 合成剪贴板粘贴事件夹具：不依赖系统剪贴板与 clipboard-write 权限，Chromium / WebKit 通用。
 * `markdown` 可选写入应用内自有载荷（与真实复制格式一致）。
 */
async function dispatchSyntheticPaste(
  page: Page,
  selector: string,
  payload: { readonly plain: string; readonly markdown?: string; readonly linewise?: boolean },
): Promise<void> {
  await page.evaluate(
    ({ targetSelector, plain, markdown, linewise }) => {
      const target = document.querySelector<HTMLElement>(targetSelector) ?? document.activeElement;
      if (!(target instanceof HTMLElement)) {
        throw new Error(`Synthetic paste target not found: ${targetSelector}`);
      }
      const data = new DataTransfer();
      data.setData("text/plain", plain);
      if (markdown !== undefined) {
        data.setData(
          "application/x-inkpoint-markdown-selection",
          JSON.stringify({ v: 1, markdown, ...(linewise ? { linewise: true } : {}) }),
        );
      }
      target.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    {
      targetSelector: selector,
      plain: payload.plain,
      markdown: payload.markdown,
      linewise: payload.linewise ?? false,
    },
  );
}

test.describe("WYSIWYG cross-engine regressions", () => {
  test.describe.configure({ timeout: 90_000 });

  test("硬换行边界 Enter：行尾与续行起点都拆成空行分段并可一次撤销", async ({ page }) => {
    await openApp(page);
    const doc = `alpha${BS}\nbeta`;
    for (const head of [5, 7]) {
      await setMarkdown(page, doc);
      await setSelection(page, head);
      await expect.poll(() => getSelection(page)).toEqual({ anchor: head, head });

      await page.keyboard.press("Enter");
      await expect.poll(() => getMarkdown(page)).toBe("alpha\n\nbeta");
      await expect.poll(() => getSelection(page)).toEqual({ anchor: 7, head: 7 });

      await page.keyboard.press(`${MOD_KEY}+z`);
      await expect.poll(() => getMarkdown(page)).toBe(doc);
      await expect.poll(() => getSelection(page)).toEqual({ anchor: head, head });
    }
  });

  test("无空格引用：键入 >123 按 Enter 规范化并保存持久化字节", async ({ page }) => {
    await openWorkspaceDocument(page, "", DOC_PATH);
    await setSelection(page, 0);

    await page.keyboard.type(">123");
    await expect.poll(() => getMarkdown(page)).toBe(">123");
    // Enter 前保持待输入手感：首行仍按原始文本显示，不提前投影成引用。
    await expect(page.locator(".cm-content > .cm-line").first()).toHaveText(">123");

    await page.keyboard.press("Enter");
    await expect.poll(() => getMarkdown(page)).toBe("> 123\n>\n> ");
    await page.keyboard.type("续写");
    await expect.poll(() => getMarkdown(page)).toBe("> 123\n>\n> 续写");

    await page.evaluate(async () => {
      await window.__MD_EDITOR_E2E__!.save();
    });
    await expect.poll(() => persistedMarkdown(page, DOC_PATH)).toBe("> 123\n>\n> 续写");
  });

  test("既有 >123 无空格引用按引用投影，保存不改写原字节", async ({ page }) => {
    await openWorkspaceDocument(page, ">123", DOC_PATH);
    await expect(page.locator(".cm-md-block-line--quote").first()).toBeVisible();
    await expect(page.locator(".cm-content > .cm-line").first()).toHaveText("123");

    await page.evaluate(async () => {
      await window.__MD_EDITOR_E2E__!.save();
    });
    await expect.poll(() => getMarkdown(page)).toBe(">123");
    await expect.poll(() => persistedMarkdown(page, DOC_PATH)).toBe(">123");
  });

  test("表格单元格 Shift+Enter、统一撤销与提交后的 <br> 源码", async ({ page }) => {
    await openApp(page);
    await setMarkdown(page, TABLE_MARKDOWN);
    const cell = page.locator(
      '.cm-md-table-widget__cell[data-row-kind="body"][data-row-index="0"][data-col-index="0"]',
    );
    const editor = cell.locator(".cm-md-table-widget__cell-editor");
    await cell.click();
    await expect(cell).toHaveClass(/cm-md-table-widget__cell--editing/u);
    await page.keyboard.press("End");
    await page.keyboard.type("甲");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("乙");

    await expect.poll(() => editor.evaluate((element) => element.textContent)).toBe("1甲乙");
    expect(
      await editor.evaluate((element) => element.querySelectorAll("br").length),
    ).toBeGreaterThan(0);

    // 单元格统一历史：先撤刚输入的乙，再撤换行，最后撤甲。
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => editor.evaluate((element) => element.textContent)).toBe("1甲");
    expect(
      await editor.evaluate((element) => element.querySelectorAll("br").length),
    ).toBeGreaterThan(0);
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect
      .poll(() => editor.evaluate((element) => element.querySelectorAll("br").length))
      .toBe(0);
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => editor.evaluate((element) => element.textContent)).toBe("1");

    // 再走一次 Shift+Enter 并提交：源码保持一条物理行，视觉换行写为 <br>。
    await page.keyboard.type("甲");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("乙");
    await page.keyboard.press("Tab");
    await expect
      .poll(() => getMarkdown(page))
      .toBe(TABLE_MARKDOWN.replace("| 1 | 2 |", "| 1甲<br>乙 | 2 |"));
  });

  test("表格单元格矩形粘贴：合成 paste 事件跨格写入并可撤销", async ({ page }) => {
    await openApp(page);
    await setMarkdown(page, TABLE_MARKDOWN);
    const targetSelector =
      '.cm-md-table-widget__cell[data-row-kind="body"][data-row-index="0"][data-col-index="0"] .cm-md-table-widget__cell-editor';
    await dispatchSyntheticPaste(page, targetSelector, {
      // 合成 ClipboardEvent 夹具（多行 TSV）：WebKit 不申请 clipboard-write 权限。
      plain: "甲\t乙\n丙\t丁",
    });
    await expect
      .poll(() => getMarkdown(page))
      .toBe(
        TABLE_MARKDOWN.replace(
          TABLE_BLOCK,
          "| Header A | Header B |\n| --- | --- |\n| 甲 | 乙 |\n| 丙 | 丁 |",
        ),
      );

    // 将焦点移出单元格后撤销整次矩形写入（commitTableCellRange 单事务）。
    await page.locator(".cm-content").click({ position: { x: 12, y: 12 } });
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => getMarkdown(page)).toBe(TABLE_MARKDOWN);
  });

  test("组合收尾：compositionend 将待定 <br> 回写为反斜杠硬换行并保持一次撤销", async ({
    page,
  }) => {
    await openApp(page);
    await setMarkdown(page, "甲");
    await setSelection(page, 1);
    await page.keyboard.press("Shift+Enter");
    await expect.poll(() => getMarkdown(page)).toBe("甲<br>");

    // 合成 CompositionEvent 夹具（setCompositionActive 派发标准 compositionstart/compositionend），
    // 配合 Playwright 官方 keyboard.insertText 模拟 IME 上屏文本。
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setCompositionActive(true));
    await page.keyboard.insertText("乙");
    await expect.poll(() => getMarkdown(page)).toBe("甲<br>乙");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setCompositionActive(false));

    await expect.poll(() => getMarkdown(page)).toBe(`甲${BS}\n乙`);
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => getMarkdown(page)).toBe("甲<br>");
  });

  test("MDX 候选与代码区共存：自动/显式 MDX 只投影真实组件，不把代码样例当组件", async ({
    page,
  }) => {
    const codeSample = ["```tsx", "<Callout>sample</Callout>", "```", ""].join("\n");
    const mixed = [
      "```tsx",
      "<Callout>sample</Callout>",
      "```",
      "",
      '<Callout type="info" title="提示">',
      "body content",
      "</Callout>",
      "",
    ].join("\n");

    // `.md` 走 auto MDX：代码区只含 JSX 样例时不启用自动 MDX，也不渲染组件 widget。
    await openWorkspaceDocument(page, "", DOC_PATH);
    await setMarkdown(page, codeSample);
    await expect(page.locator(".cm-md-mdx-widget")).toHaveCount(0);

    // 代码样例与真实组件共存：仅真实组件投影，代码块仍按代码块渲染。
    await setMarkdown(page, mixed);
    const widget = page.locator(".cm-md-mdx-widget");
    await expect(widget).toHaveCount(1);
    await expect(widget.locator("strong")).toHaveText("Callout");
    await expect(page.locator(".cm-md-code-line")).not.toHaveCount(0);

    // 显式 `.mdx` 路径：代码区样例仍不产生组件 widget；真实组件正常投影。
    const explicitPath = "/fixtures/cross-engine.mdx";
    await openWorkspaceDocument(page, codeSample, explicitPath);
    await expect(page.locator(".cm-md-mdx-widget")).toHaveCount(0);
    await setMarkdown(page, mixed, explicitPath);
    await expect(page.locator(".cm-md-mdx-widget")).toHaveCount(1);
    await expect(page.locator(".cm-md-mdx-widget strong")).toHaveText("Callout");
  });
});
