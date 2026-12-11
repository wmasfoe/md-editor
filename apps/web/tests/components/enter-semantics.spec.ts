import { expect, test, type Page } from "@playwright/test";

/**
 * Enter / Shift+Enter 块级语义的 Web 壳回归（真实键盘输入）。
 *
 * Web 端没有 E2E 桥，读文档走 Web 壳自己的草稿持久化（`md-editor:web:draft`），
 * 这样断言的就是用户可保存的 Markdown 文本；源码模式用于验证「直编原文」。
 */

const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

async function openApp(page: Page, markdown: string): Promise<void> {
  await page.addInitScript(
    ({ seeded }) => {
      localStorage.setItem("md-editor:web:draft", seeded);
      localStorage.setItem(
        "md-editor:web:settings",
        JSON.stringify({ language: "zh", theme: "light", enableMarkdownLint: false }),
      );
    },
    { seeded: markdown },
  );
  await page.goto(".");
  await expect(page.locator(".cm-content").first()).toBeVisible({ timeout: 20_000 });
}

async function readDraft(page: Page): Promise<string> {
  return page.evaluate(() => localStorage.getItem("md-editor:web:draft") ?? "");
}

/** 点击某一行的可见文本，并把光标放到行末。 */
async function caretAtLineEnd(page: Page, text: string): Promise<void> {
  const line = page.locator(".cm-line", { hasText: text }).first();
  await line.click();
  await page.keyboard.press("End");
}

async function press(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
}

async function type(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text);
}

test.describe("Web 壳：Enter / Shift+Enter 统一块级语义", () => {
  test("正文 Enter 两段 / Shift+Enter 硬换行", async ({ page }) => {
    await openApp(page, "甲");
    await caretAtLineEnd(page, "甲");
    await press(page, "Enter");
    await type(page, "乙");
    await expect.poll(() => readDraft(page)).toBe("甲\n\n乙");

    await openApp(page, "甲");
    await caretAtLineEnd(page, "甲");
    await press(page, "Shift+Enter");
    await type(page, "乙");
    await expect.poll(() => readDraft(page)).toBe("甲\\\n乙");
  });

  test("引用：新段落 / 软换行 / 空段退出一层", async ({ page }) => {
    await openApp(page, "> 甲");
    await caretAtLineEnd(page, "甲");
    await press(page, "Enter");
    await type(page, "乙");
    await expect.poll(() => readDraft(page)).toBe("> 甲\n>\n> 乙");

    await openApp(page, "> 甲");
    await caretAtLineEnd(page, "甲");
    await press(page, "Enter");
    await press(page, "Enter");
    await type(page, "乙");
    await expect.poll(() => readDraft(page)).toBe("> 甲\n\n乙");
  });

  test("列表 / 任务项：同级新项与项内硬换行", async ({ page }) => {
    await openApp(page, "- 甲");
    await caretAtLineEnd(page, "甲");
    await press(page, "Enter");
    await type(page, "乙");
    await expect.poll(() => readDraft(page)).toBe("- 甲\n- 乙");

    await openApp(page, "9. 甲");
    await caretAtLineEnd(page, "甲");
    await press(page, "Shift+Enter");
    await type(page, "乙");
    await expect.poll(() => readDraft(page)).toBe("9. 甲\\\n   乙");

    await openApp(page, "- [x] 甲");
    await caretAtLineEnd(page, "甲");
    await press(page, "Enter");
    await type(page, "乙");
    await expect.poll(() => readDraft(page)).toBe("- [x] 甲\n- [ ] 乙");
  });

  test("标题：ATX 结束标题进入正文", async ({ page }) => {
    await openApp(page, "# 标题");
    await caretAtLineEnd(page, "标题");
    await press(page, "Enter");
    await type(page, "正文");
    await expect.poll(() => readDraft(page)).toBe("# 标题\n正文");
  });

  test("撤销：一次撤回新段与分隔", async ({ page }) => {
    await openApp(page, "甲");
    await caretAtLineEnd(page, "甲");
    await press(page, "Enter");
    await expect.poll(() => readDraft(page)).toBe("甲\n\n");
    await press(page, `${MOD_KEY}+z`);
    await expect.poll(() => readDraft(page)).toBe("甲");
    await press(page, `${MOD_KEY}+Shift+z`);
    await expect.poll(() => readDraft(page)).toBe("甲\n\n");
  });

  test("源码模式直编原文，切换后文本一致", async ({ page }) => {
    await openApp(page, "> 甲");
    await caretAtLineEnd(page, "甲");
    await press(page, "Enter");
    await expect.poll(() => readDraft(page)).toBe("> 甲\n>\n> ");
    await page.getByRole("button", { name: "源码", exact: true }).click();
    const sourceLines = await page.locator(".cm-content .cm-line").allInnerTexts();
    expect(sourceLines).toContain("> 甲");
    expect(sourceLines).toContain(">");
    expect(sourceLines.filter((line) => line.startsWith(">")).length).toBeGreaterThanOrEqual(3);
    expect(await readDraft(page)).toBe("> 甲\n>\n> ");
  });
});
