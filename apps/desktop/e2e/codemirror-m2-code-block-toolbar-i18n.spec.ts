/**
 * 只读体检 #4：代码块工具条的文案与状态反馈。
 *
 * 修前：工具条整段跳过 translator（中文界面里硬编码英文 `Select` / `Copy`），
 * 且 `Copied` 写入后没有任何清除逻辑 ⇒ 状态文本与 `role="status"` 的 live region
 * 永久停留在「已复制」。
 *
 * 断言口径：文案必须与 zh 语言包一致（不写死英文），状态必须在 ~1500ms 内自动清除，
 * 重复点击要重置计时器（不能提前消失）。
 */
import { expect, test, type Page } from "@playwright/test";

/** 状态自动清除延迟（与 `code-block-toolbar-widget.ts` 的 STATUS_CLEAR_DELAY_MS 一致）。 */
const STATUS_CLEAR_DELAY_MS = 1500;

const FIXTURE = ["Before", "", "```ts", "const answer = 42;", "```", "", "After", ""].join("\n");

async function openCodeBlock(page: Page): Promise<void> {
  await page.goto("/?surface=codemirror-editor");
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await page.evaluate((markdown) => {
    window.__CODEMIRROR_EDITOR_E2E__?.replaceDocument(markdown, "wysiwyg");
  }, FIXTURE);
  await expect(page.getByRole("toolbar", { name: "代码块操作" })).toHaveCount(1);
}

test.describe("#4 代码块工具条：文案走 i18n、状态自动清除", () => {
  test("中文界面下工具条文案与无障碍名都是中文", async ({ page }) => {
    await openCodeBlock(page);

    await expect(page.getByRole("combobox", { name: "代码语言" })).toHaveValue("typescript");
    const select = page.getByRole("button", { name: "选择代码块正文" });
    const copy = page.getByRole("button", { name: "复制代码块正文" });
    await expect(select).toHaveText("选择");
    await expect(copy).toHaveText("复制");
    // 反向锁：英文硬编码不得回流。
    await expect(page.getByRole("button", { name: "Select code block body" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Copy code block body" })).toHaveCount(0);
  });

  test("复制状态在约 1500ms 后自动清除（含 live region 文本），重复点击重置计时器", async ({
    page,
  }) => {
    await openCodeBlock(page);
    const status = page.locator(".cm-md-code-toolbar__status");
    const copy = page.locator(".cm-md-code-toolbar__copy");

    // 首次复制：`复制中` → `已复制`（状态文本必须出现，否则清除断言无意义）。
    await copy.click();
    await expect(status, "复制后必须给出可见反馈").not.toHaveText("");
    const settled = await status.textContent();
    expect(["复制中", "已复制", "复制失败"]).toContain(settled ?? "");

    // 重复点击重置计时器：第二次点击后 900ms（超过首次的剩余寿命）状态仍在。
    await page.waitForTimeout(400);
    await copy.click();
    await page.waitForTimeout(STATUS_CLEAR_DELAY_MS - 300);
    await expect(status, "重复点击必须重置清除计时器，不得提前消失").not.toHaveText("");

    // 计时器到点后必须清空（修前这里是「永不清除」）。
    await expect
      .poll(() => status.textContent(), { timeout: STATUS_CLEAR_DELAY_MS + 3000 })
      .toBe("");

    // 清除的是文本而不是节点：live region 仍然挂在那里等待下一条消息。
    await expect(page.getByRole("toolbar", { name: "代码块操作" }).getByRole("status")).toHaveCount(
      1,
    );
  });
});
