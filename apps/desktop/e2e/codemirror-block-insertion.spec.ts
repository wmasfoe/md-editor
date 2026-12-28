import { expect, test, type Page } from "@playwright/test";
import { MOD_KEY, loadDoc, openFullApp, readDoc } from "./editor-e2e-helpers";

async function select(page: Page, start: number, end = start) {
  await page.evaluate(({ from, to }) => window.__MD_EDITOR_E2E__!.setSelection(from, to), {
    from: start,
    to: end,
  });
}

async function setReadOnly(page: Page, value: boolean) {
  const actual = await page.evaluate(
    async ({ modulePath, readOnly }) => {
      const fixture = await import(modulePath);
      return fixture.setReadOnly(readOnly);
    },
    { modulePath: "/e2e/fixtures/block-insertion-view.ts", readOnly: value },
  );
  expect(actual).toBe(value);
}

async function openInsertion(page: Page, command: string) {
  await page.evaluate((id) => window.__MD_EDITOR_E2E__!.dispatchCommand(id), command);
  return page.getByRole("dialog");
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`table confirms at the captured range and undoes once in ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 760, height: 520 });
    await openFullApp(page);
    const before = "left selection right";
    await loadDoc(page, before);
    await select(page, 5, 14);
    const dialog = await openInsertion(page, "table.insert");
    await expect(dialog.getByRole("heading", { name: "插入表格" })).toBeVisible();
    const panel = dialog.getByRole("heading", { name: "插入表格" }).locator("..");
    const bounds = await panel.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect((bounds?.x ?? 0) + (bounds?.width ?? Infinity)).toBeLessThanOrEqual(760);
    await select(page, 0);
    await dialog.getByRole("button", { name: "确定" }).click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(() => readDoc(page))
      .toBe(
        "left \n\n|     |     |     |\n| --- | --- | --- |\n|     |     |     |\n|     |     |     |\n|     |     |     |\n\n right",
      );
    await expect(page.locator(".cm-content")).toBeFocused();
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => readDoc(page)).toBe(before);
  });
}

test("stale confirmation leaves the dialog open and cancellation clears the target", async ({
  page,
}) => {
  await openFullApp(page);
  await loadDoc(page, "first");
  await select(page, 5);
  const dialog = await openInsertion(page, "table.insert");
  await expect(dialog.getByRole("heading", { name: "插入表格" })).toBeVisible();

  await loadDoc(page, "second");
  await dialog.getByRole("button", { name: "确定" }).click();
  expect(await readDoc(page)).toBe("second");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toBeHidden();

  await select(page, 6);
  await openInsertion(page, "table.insert");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect.poll(() => readDoc(page)).toMatch(/^second\n\n\|/u);
});

test("the MDX menu inserts its selected template through the captured range", async ({ page }) => {
  await openFullApp(page);
  await loadDoc(page, "before target after");
  await select(page, 7, 13);
  const dialog = await openInsertion(page, "mdx.openComponentMenu");
  const component = dialog.getByText("Callout", { exact: true });
  await expect(component).toBeVisible();
  await select(page, 0);
  await component.click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => readDoc(page)).toMatch(/^before \n\n<Callout[^]*<\/Callout>\n\n after$/u);
});

for (const command of ["table.insert", "mdx.openComponentMenu"]) {
  test(`${command} cannot write either file after switching to identical Markdown`, async ({
    page,
  }) => {
    await openFullApp(page);
    const openFixture = (path: string) =>
      page.evaluate((file) => window.__MD_EDITOR_E2E__!.openFixture(file), path);
    const diagnostics = () => page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics());
    await openFixture("/fixtures/same-a.md");
    await expect.poll(() => readDoc(page)).toBe("# Identical\n");
    const original = await diagnostics();
    await select(page, 3, 7);
    const dialog = await openInsertion(page, command);
    const confirm =
      command === "table.insert"
        ? dialog.getByRole("button", { name: "确定" })
        : dialog.getByText("Callout", { exact: true });
    await expect(confirm).toBeVisible();

    await openFixture("/fixtures/same-b.md");
    const switched = await diagnostics();
    expect(switched.snapshot.documentGeneration).toBeGreaterThan(
      original.snapshot.documentGeneration,
    );
    expect(switched.snapshot.markdown).toBe(original.snapshot.markdown);
    await setReadOnly(page, true);
    await confirm.click();
    await expect(page.locator('[role="alert"]')).toContainText(
      "文档已变化，请重新打开插入窗口后重试。",
    );
    await expect(dialog).toBeVisible();
    const after = await diagnostics();
    expect(after.snapshot).toEqual(switched.snapshot);
    expect(after.renderer).toMatchObject({ markdown: "# Identical\n", undoDepth: 0, redoDepth: 0 });

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await openFixture("/fixtures/same-a.md");
    const reopened = await diagnostics();
    expect(reopened.snapshot.markdown).toBe(original.snapshot.markdown);
    expect(reopened.renderer).toMatchObject({
      markdown: "# Identical\n",
      undoDepth: 0,
      redoDepth: 0,
    });
  });
}

function captureOpeningFields(page: Page, selector: string) {
  return page.evaluateHandle((query) => {
    const openings: { values: string[]; firstFocused: boolean }[] = [];
    let previous: HTMLInputElement | undefined;
    // Sample the first visible commit, before locator retries could hide a late focus change.
    new MutationObserver(() => {
      const inputs = [...document.querySelectorAll<HTMLInputElement>(query)];
      const first = inputs[0];
      if (first && first !== previous && first.getClientRects().length > 0) {
        openings.push({
          values: inputs.map((input) => input.value),
          firstFocused: document.activeElement === first,
        });
      }
      previous = first;
    }).observe(document.body, { childList: true, subtree: true });
    return openings;
  }, selector);
}

test("MDX accepts the first Enter after cancelling and reopening", async ({ page }) => {
  await openFullApp(page);
  const before = "replace me";
  await loadDoc(page, before);
  await select(page, 0, before.length);
  const diagnostics = () =>
    page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer);
  const original = await diagnostics();
  const opening = await captureOpeningFields(page, '[role="dialog"] input[placeholder*="MDX"]');
  const search = page.getByPlaceholder(/MDX/);

  await page.keyboard.press(`${MOD_KEY}+Shift+m`);
  await search.waitFor();
  await page.keyboard.type("no-matching-draft");
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden" });
  expect(await readDoc(page)).toBe(before);
  await expect(page.locator(".cm-content")).toBeFocused();
  const cancelled = await diagnostics();
  expect(cancelled?.selectionRanges).toEqual(original?.selectionRanges);
  expect(cancelled?.undoDepth).toBe(original?.undoDepth);

  await page.keyboard.press(`${MOD_KEY}+Shift+m`);
  await search.waitFor();
  await page.keyboard.press("Enter");
  await expect(search).toBeHidden();
  expect((await readDoc(page)).match(/<Callout /gu)).toHaveLength(1);
  expect(await opening.jsonValue()).toEqual([
    { values: [""], firstFocused: true },
    { values: [""], firstFocused: true },
  ]);
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.press(`${MOD_KEY}+z`);
  await expect.poll(() => readDoc(page)).toBe(before);
});

for (const [columns, rows] of [
  [2, 3],
  [1, 100],
]) {
  test(`table accepts immediate ${columns}×${rows} input and undoes once`, async ({ page }) => {
    await openFullApp(page);
    await loadDoc(page, "");
    await select(page, 0);
    const selector = '[role="dialog"] input[type="number"]';
    const opening = await captureOpeningFields(page, selector);
    const fields = page.locator(selector);

    await page.keyboard.press(`${MOD_KEY}+Alt+t`);
    await fields.first().waitFor();
    await page.keyboard.type(String(columns));
    await page.keyboard.press("Tab");
    await page.keyboard.press(`${MOD_KEY}+a`);
    await page.keyboard.type(String(rows));
    await page.keyboard.press("Enter");
    await expect(fields.first()).toBeHidden();
    const lines = (await readDoc(page)).split("\n").filter((line) => line.startsWith("|"));
    expect(lines).toHaveLength(rows + 1);
    expect(lines[0]).toBe("|" + "     |".repeat(columns));
    expect(await opening.jsonValue()).toEqual([{ values: ["3", "4"], firstFocused: true }]);
    await expect(page.locator(".cm-content")).toBeFocused();
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => readDoc(page)).toBe("");
  });
}

const readOnlyNotice = "文档处于只读状态，无法插入内容。";
for (const mode of ["source", "wysiwyg"] as const) {
  for (const insertion of [
    { id: "table.insert", name: "插入表格", hotkey: "Alt+t", confirm: "确定", inserted: /^\|/u },
    {
      id: "mdx.openComponentMenu",
      name: "插入 MDX 组件",
      hotkey: "Shift+m",
      confirm: "Callout",
      inserted: /^<Callout /u,
    },
  ]) {
    for (const entry of ["menu", "hotkey"] as const) {
      test(`${entry} blocks read-only ${insertion.name} in ${mode}`, async ({ page }) => {
        await openFullApp(page);
        await loadDoc(page, "draft");
        await page.evaluate((editorMode) => window.__MD_EDITOR_E2E__!.setMode(editorMode), mode);
        await select(page, 0);
        await setReadOnly(page, true);
        const dispatch = async () => {
          if (entry === "hotkey") {
            await page.keyboard.press(`${MOD_KEY}+${insertion.hotkey}`);
          } else {
            await page.keyboard.press(`${MOD_KEY}+k`);
            const palette = page.getByRole("dialog");
            await palette.getByRole("textbox", { name: "命令搜索" }).fill(insertion.name);
            await palette.locator(`button[data-command-id="${insertion.id}"]`).click();
          }
        };
        await dispatch();
        const dialog = page.getByRole("dialog");
        const toast = page.locator('[role="alert"]');
        await expect(toast).toContainText(readOnlyNotice);
        await expect(dialog).toBeHidden();
        expect(await readDoc(page)).toBe("draft");

        await setReadOnly(page, false);
        await select(page, 0, 5);
        await dispatch();
        await expect(
          dialog.getByRole("button", { name: new RegExp("^" + insertion.confirm + "(?: |$)") }),
        ).toBeVisible();
        await dialog
          .getByRole("button", { name: new RegExp("^" + insertion.confirm + "(?: |$)") })
          .click();
        await expect(dialog).toBeHidden();
        await expect.poll(() => readDoc(page)).toMatch(insertion.inserted);
        await expect(page.locator(".cm-content")).toBeFocused();
        await page.keyboard.press(`${MOD_KEY}+z`);
        await expect.poll(() => readDoc(page)).toBe("draft");
      });
    }

    test(`open ${insertion.name} checks for a switch to read-only in ${mode}`, async ({ page }) => {
      await openFullApp(page);
      await loadDoc(page, "draft");
      await page.evaluate((editorMode) => window.__MD_EDITOR_E2E__!.setMode(editorMode), mode);
      await select(page, 1, 4);
      const state = () =>
        page.evaluate(() => {
          const { markdown, undoDepth, redoDepth, selectionRanges } =
            window.__MD_EDITOR_E2E__!.getDiagnostics().renderer!;
          return { markdown, undoDepth, redoDepth, selectionRanges };
        });
      const before = await state();
      await page.keyboard.press(`${MOD_KEY}+${insertion.hotkey}`);
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await setReadOnly(page, true);
      if (mode === "source") {
        await page.keyboard.press("Enter");
      } else {
        await dialog
          .getByRole("button", { name: new RegExp("^" + insertion.confirm + "(?: |$)") })
          .click();
      }
      await expect(page.locator('[role="alert"]')).toContainText(readOnlyNotice);
      expect(await state()).toEqual(before);
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(page.locator(".cm-content")).toBeFocused();
      expect(await state()).toEqual(before);
    });
  }
}
