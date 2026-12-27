import { expect, test, type Page } from "@playwright/test";
import { installClipboardProbe, clipboardProbe } from "./search-button-clipboard-probe";

const ROOT = "/fixtures";

test.setTimeout(90_000);

async function openWorkspace(page: Page) {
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
  await expect(page.locator("aside")).toHaveAttribute("data-panel-motion", "idle");
  await installClipboardProbe(page);
}

async function documentState(page: Page) {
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
      selectionInEditor: Boolean(
        selection.anchorNode &&
        document.querySelector(".cm-content")?.contains(selection.anchorNode),
      ),
    };
  });
}

for (const control of ["filename", "match", "toggle", "toast"] as const) {
  test(`focused ${control} protects the retained editor selection`, async ({ page }, testInfo) => {
    await openWorkspace(page);
    let target = page.getByRole("button", { name: "搜索文件", exact: true });
    if (control === "filename" || control === "match") {
      await target.click();
      const query = page.getByRole("searchbox", { name: "搜索工作区" });
      await query.fill(control === "filename" ? "name-a" : "Star");
      target =
        control === "filename"
          ? page.locator(`[data-search-path="${ROOT}/name-a.md"]`)
          : page.locator('button[data-search-row][aria-current="location"]');
    } else if (control === "toast") {
      await page.evaluate(async (modulePath) => {
        const { useToastStore } = await import(modulePath);
        useToastStore
          .getState()
          .showToast("测试撤销", { label: "撤销测试", run: () => {} }, 60_000);
      }, "/src/app/stores/toast-store.ts");
      target = page.getByRole("button", { name: "撤销测试" });
    }
    await expect(target).toBeVisible();
    await page.locator(".cm-content").getByText("Start", { exact: false }).first().click();
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+ArrowLeft");
    expect(await documentState(page)).toMatchObject({ selected: "t", selectionInEditor: true });
    await target.focus();
    await expect(target).toBeFocused();
    const handle = await target.elementHandle();
    if (!handle) throw new Error("Button missing");
    const before = await documentState(page);
    expect(before.selected).toBe("t");
    expect((await clipboardProbe(page)).clipboard).toEqual([]);
    const evidence: unknown[] = [];
    for (const key of ["Shift+Delete", "Shift+Backspace", "Delete", "Backspace", "x"]) {
      const shifted = key.startsWith("Shift+");
      const actualKey = shifted ? key.slice("Shift+".length) : key;
      if (shifted) await page.keyboard.down("Shift");
      await page.keyboard.down(actualKey);
      await page.keyboard.down(actualKey);
      await page.keyboard.up(actualKey);
      if (shifted) await page.keyboard.up("Shift");
      const after = await documentState(page);
      const focus = await handle.evaluate((element) => ({
        connected: element.isConnected,
        same: element === document.activeElement,
        active: document.activeElement?.outerHTML,
      }));
      const probe = await clipboardProbe(page);
      evidence.push({ key, before, after, focus, probe });
      console.log(
        "BUTTON_KEY_STATE",
        JSON.stringify({ control, key, before, after, focus, probe }),
      );
      expect(probe.clipboard).toEqual([]);
      expect(probe.keys.filter((entry) => entry.key === actualKey).slice(-2)).toMatchObject([
        { repeat: false, defaultPrevented: true },
        { repeat: true, defaultPrevented: true },
      ]);
      await testInfo.attach(`state-${key}`, {
        body: JSON.stringify(evidence),
        contentType: "application/json",
      });
      expect(after).toEqual(before);
      expect(focus.connected && focus.same).toBe(true);
    }
  });
}

test("ordinary toast action activates exactly once by click and keyboard", async ({ page }) => {
  await openWorkspace(page);
  for (const method of ["click", "Enter", "Space"] as const) {
    await page.evaluate(async (modulePath) => {
      const { useToastStore } = await import(modulePath);
      const testWindow = window as unknown as { toastActions?: number };
      useToastStore.getState().showToast(
        "测试撤销",
        {
          label: "撤销测试",
          run: () => {
            testWindow.toastActions = (testWindow.toastActions ?? 0) + 1;
          },
        },
        60_000,
      );
    }, "/src/app/stores/toast-store.ts");
    const button = page.getByRole("button", { name: "撤销测试" });
    await expect(button).toBeVisible();
    const before = await page.evaluate(
      () => (window as unknown as { toastActions?: number }).toastActions ?? 0,
    );
    if (method === "click") await button.click();
    else {
      await button.focus();
      await page.keyboard.press(method);
    }
    await expect(button).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as { toastActions?: number }).toastActions),
    ).toBe(before + 1);
  }
});

test("search input still accepts deletion, text, and space", async ({ page }) => {
  await openWorkspace(page);
  await page.getByRole("button", { name: "搜索文件", exact: true }).click();
  const query = page.getByRole("searchbox", { name: "搜索工作区" });
  await expect(query).toBeFocused();
  await query.fill("ab");
  await query.press("Backspace");
  await page.keyboard.type(" c");
  await expect(query).toHaveValue("a c");
});
