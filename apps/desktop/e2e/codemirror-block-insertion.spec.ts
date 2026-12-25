import { expect, test, type Page } from "@playwright/test";
import { MOD_KEY, loadDoc, openFullApp, readDoc } from "./editor-e2e-helpers";

async function select(page: Page, start: number, end = start) {
  await page.evaluate(({ from, to }) => window.__MD_EDITOR_E2E__!.setSelection(from, to), {
    from: start,
    to: end,
  });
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
    await confirm.click();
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
