import { expect, test, type Page } from "@playwright/test";

import { MOD_KEY } from "./editor-e2e-helpers";

/**
 * 硬换行剪贴板事务的真实 Cmd+V 边界回归（Chromium-only：使用系统剪贴板权限）。
 *
 * WebKit 不支持 Playwright 的 `clipboard-write` 权限，等价跨引擎行为由
 * `wysiwyg-cross-engine.spec.ts` 用合成 ClipboardEvent 夹具覆盖；本文件专门验证
 * 真实 Cmd+C / Cmd+V 经过系统剪贴板后的普通粘贴、行级粘贴、受保护边界、跨容器与撤销。
 */

const BS = "\\";

async function openApp(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => window.__MD_EDITOR_E2E__?.createNewDocument());
  await expect(page.locator(".cm-editor")).toHaveCount(1, { timeout: 30_000 });
}

async function setMarkdown(page: Page, markdown: string): Promise<void> {
  await page.evaluate((source) => {
    window.__MD_EDITOR_E2E__?.replaceDocument(source, "/fixtures/paste-protection.md", "wysiwyg");
  }, markdown);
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

async function clipboardText(page: Page): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
}

async function rejectionCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      window.__MD_EDITOR_E2E__?.getDiagnostics().renderer?.wysiwyg.protectedChangeRejectionCount ??
      -1,
  );
}

async function copyFrom(page: Page, doc: string, from: number, to = from): Promise<void> {
  await setMarkdown(page, doc);
  await setSelection(page, from, to);
  await page.keyboard.press(`${MOD_KEY}+c`);
}

test.describe("WYSIWYG real Cmd+V paste boundaries", () => {
  test.beforeEach(async ({ context, page }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: "http://127.0.0.1:4173",
    });
    await openApp(page);
  });

  test("合法普通硬换行粘贴写入并一次撤销", async ({ page }) => {
    await copyFrom(page, `甲${BS}\n乙`, 0, 4);
    await expect.poll(() => clipboardText(page)).toBe("甲\n乙");

    await setMarkdown(page, "头尾");
    await setSelection(page, 1);
    await page.keyboard.press(`${MOD_KEY}+v`);
    await expect.poll(() => getMarkdown(page)).toBe(`头甲${BS}\n乙尾`);

    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => getMarkdown(page)).toBe("头尾");
  });

  test("合法行级硬换行粘贴写入并一次撤销", async ({ page }) => {
    await copyFrom(page, `甲${BS}\n乙`, 1);
    await expect.poll(() => clipboardText(page)).toBe("甲");

    await setMarkdown(page, "头\n尾");
    await setSelection(page, 2);
    await page.keyboard.press(`${MOD_KEY}+v`);
    await expect.poll(() => getMarkdown(page)).toBe("头\n甲\n尾");

    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => getMarkdown(page)).toBe("头\n尾");
  });

  test("跨容器硬换行粘贴按目标容器适配并一次撤销", async ({ page }) => {
    await copyFrom(page, `> 甲${BS}\n> 乙`, 2, 8);
    await expect.poll(() => clipboardText(page)).toBe("甲\n乙");

    await setMarkdown(page, "- 替换");
    await setSelection(page, 2, 4);
    await page.keyboard.press(`${MOD_KEY}+v`);
    await expect.poll(() => getMarkdown(page)).toBe(`- 甲${BS}\n  乙`);

    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => getMarkdown(page)).toBe("- 替换");
  });

  test("受保护 marker 的精确选区：真实 Cmd+V 不写入、不绕过保护并发出标准拒绝提示", async ({
    page,
  }) => {
    await copyFrom(page, `甲${BS}\n乙`, 1);
    await expect.poll(() => clipboardText(page)).toBe("甲");

    await setMarkdown(page, "- alpha");
    await setSelection(page, 0, 2);
    const before = await rejectionCount(page);
    await page.keyboard.press(`${MOD_KEY}+v`);

    await expect.poll(() => getMarkdown(page)).toBe("- alpha");
    await expect.poll(() => rejectionCount(page)).toBe(before + 1);
    await expect(page.locator(".cm-announced")).toContainText(
      "This Markdown syntax can only be edited in source mode.",
    );
  });

  test("受保护 footnote atom 的精确选区：真实 Cmd+V 同样不写入、不绕过保护", async ({ page }) => {
    await copyFrom(page, `甲${BS}\n乙`, 1);

    const doc = "Before [^n] after\n\n[^n]: note\n";
    await setMarkdown(page, doc);
    await setSelection(page, 7, 11);
    const before = await rejectionCount(page);
    await page.keyboard.press(`${MOD_KEY}+v`);

    await expect.poll(() => getMarkdown(page)).toBe(doc);
    await expect.poll(() => rejectionCount(page)).toBe(before + 1);
  });

  test("更宽选区覆盖受保护 marker 时按既有策略放行并一次撤销", async ({ page }) => {
    await copyFrom(page, `甲${BS}\n乙`, 1);

    await setMarkdown(page, "- alpha");
    await setSelection(page, 0, 3);
    await page.keyboard.press(`${MOD_KEY}+v`);
    await expect.poll(() => getMarkdown(page)).toBe("甲lpha");

    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => getMarkdown(page)).toBe("- alpha");
  });
});
