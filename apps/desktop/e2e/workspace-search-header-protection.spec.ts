import { expect, test, type Page } from "@playwright/test";
import { installClipboardProbe, clipboardProbe } from "./search-button-clipboard-probe";

const ROOT = "/fixtures";
test.setTimeout(90_000);

async function setup(page: Page, control: "case" | "return" | "match-exact") {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(async (root) => {
    const app = window.__MD_EDITOR_E2E__!;
    app.setWorkspaceFiles({
      [`${root}/00-start.md`]: "# Start\n",
      [`${root}/name-a.md`]: "# Other\n",
    });
    await app.openFolder();
  }, ROOT);
  await installClipboardProbe(page);
  await expect(page.locator("aside")).toHaveAttribute("data-panel-motion", "idle");
  await page.getByRole("button", { name: "搜索文件", exact: true }).click();
  const query = page.getByRole("searchbox", { name: "搜索工作区" });
  await query.fill("Start");
  const match = page.locator('button[data-search-row][aria-current="location"]');
  await expect(match).toBeVisible();
  if (control === "return") {
    await match.click();
    await expect(page.getByRole("button", { name: /^返回原文/ })).toBeVisible();
  }
  const target =
    control === "case"
      ? page.getByRole("button", { name: "区分大小写" })
      : control === "return"
        ? page.getByRole("button", { name: /^返回原文/ })
        : match;
  return { target, query };
}

async function state(page: Page) {
  return page.evaluate(() => {
    const { snapshot, renderer } = window.__MD_EDITOR_E2E__!.getDiagnostics();
    const selection = document.getSelection()!;
    return {
      markdown: renderer?.markdown,
      revision: snapshot.contentRevision,
      dirty: snapshot.isDirty,
      undo: renderer?.undoDepth,
      redo: renderer?.redoDepth,
      selected: selection.toString(),
      anchor: renderer?.selectionAnchor,
      head: renderer?.selectionHead,
    };
  });
}

for (const control of ["case", "return", "match-exact"] as const) {
  for (const selected of [true, false]) {
    test(`${control} retains ${selected ? "selection" : "caret"} under editing keys`, async ({
      page,
    }, testInfo) => {
      const { target, query } = await setup(page, control);
      await page.locator(".cm-content").getByText("Start", { exact: false }).first().click();
      await page.keyboard.press("End");
      if (selected) await page.keyboard.press("Shift+ArrowLeft");
      await target.focus();
      await expect(target).toBeFocused();
      const before = await state(page);
      expect(before.selected).toBe(selected ? "t" : "");
      expect((await clipboardProbe(page)).clipboard).toEqual([]);
      const original = await target.elementHandle();
      if (!original) throw new Error("Missing original button");
      for (const key of ["Shift+Delete", "Shift+Backspace", "Delete", "Backspace", "x"]) {
        const shifted = key.startsWith("Shift+");
        const actual = shifted ? key.slice(6) : key;
        if (shifted) await page.keyboard.down("Shift");
        await page.keyboard.down(actual);
        await page.keyboard.down(actual);
        await page.keyboard.up(actual);
        if (shifted) await page.keyboard.up("Shift");
        const after = await state(page);
        const focus = await original.evaluate((node) => ({
          connected: node.isConnected,
          same: document.activeElement === node,
          active: document.activeElement?.tagName,
        }));
        const probe = await clipboardProbe(page);
        console.log(
          "HEADER_KEY_STATE",
          JSON.stringify({ control, selected, key, before, after, focus, probe }),
        );
        await testInfo.attach(`header-${key}`, {
          body: JSON.stringify({ control, selected, key, before, after, focus, probe }),
          contentType: "application/json",
        });
        expect(probe.clipboard).toEqual([]);
        const keydowns = probe.keys.filter((entry) => entry.key === actual).slice(-2);
        expect(keydowns).toMatchObject([
          { repeat: false, defaultPrevented: true },
          { repeat: true, defaultPrevented: true },
        ]);
        expect(after).toEqual(before);
        expect(focus).toMatchObject({ connected: true, same: true });
        await expect(query).toHaveValue("Start");
      }
    });
  }
}

for (const method of ["Enter", "Space"] as const) {
  test(`case button ${method} switches exactly once`, async ({ page }) => {
    const { target, query } = await setup(page, "case");
    await target.evaluate((button) => {
      const counters = window as unknown as { activationClicks: number };
      counters.activationClicks = 0;
      button.addEventListener("click", () => counters.activationClicks++);
    });
    await target.focus();
    await expect(target).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press(method);
    await expect(target).toHaveAttribute("aria-pressed", "true");
    expect(
      await page.evaluate(
        () => (window as unknown as { activationClicks: number }).activationClicks,
      ),
    ).toBe(1);
    await expect(query).toHaveValue("Start");
  });
  test(`return button ${method} returns once`, async ({ page }) => {
    const { target, query } = await setup(page, "return");
    await target.evaluate((button) => {
      const counters = window as unknown as { activationClicks: number };
      counters.activationClicks = 0;
      button.addEventListener("click", () => counters.activationClicks++);
    });
    await target.focus();
    await page.keyboard.press(method);
    await expect(target).toHaveCount(0);
    expect(
      await page.evaluate(
        () => (window as unknown as { activationClicks: number }).activationClicks,
      ),
    ).toBe(1);
    await expect(query).toHaveValue("Start");
  });
}
