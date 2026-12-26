import { expect, test, type Page } from "@playwright/test";

type Entry = "react" | "bridge" | "renderer";
type Host = "empty" | "first" | "second";

declare global {
  interface Window {
    syntaxTranslation: {
      mount(id: string, entry: Entry, host: Host, top?: string): void;
      suggest(id: string): void;
      update(id: string, host: Host, top?: string): { sameState: boolean; sameDocument: boolean };
      reproject(id: string): void;
      snapshot(id: string): {
        markdown: string;
        selection: unknown;
        queue: unknown;
        sameView: boolean;
        samePorts: boolean;
        hasRawTranslator: boolean;
        hasViewer: boolean;
      };
    };
  }
}

const url = "/e2e/fixtures/syntax-plugin-translator.html";

async function expectLabels(page: Page, id: string, label: string) {
  const editor = page.locator(`#${id}`);
  await expect(editor.locator(".cm-md-ai-diff-deleted")).toHaveAccessibleName(label);
  await expect(editor.locator(".cm-md-mermaid-container")).toHaveAccessibleName(label);
  await expect(editor.locator("[data-plugin-label]").first()).toHaveAttribute(
    "data-plugin-label",
    label,
  );
}

for (const entry of ["react", "bridge", "renderer"] as const) {
  test(`${entry} shares top-level translation with SDK plugins without changing empty host ports`, async ({
    page,
  }) => {
    await page.goto(url);
    await page.evaluate((entryPoint) => {
      window.syntaxTranslation.mount("editor", entryPoint, "empty", "Top-level translation");
      window.syntaxTranslation.suggest("editor");
    }, entry);
    await expectLabels(page, "editor", "Top-level translation");
    expect(await page.evaluate(() => window.syntaxTranslation.snapshot("editor"))).toMatchObject({
      samePorts: true,
      hasRawTranslator: false,
      hasViewer: false,
    });
  });
}

test("React changes raw ports in place and reprojects the current translation for one editor", async ({
  page,
}) => {
  await page.goto(url);
  await page.evaluate(() => {
    window.syntaxTranslation.mount("first", "react", "first", "Shadowed translation");
    window.syntaxTranslation.mount("other", "react", "first");
    window.syntaxTranslation.suggest("other");
  });
  await page.locator("#first .cm-content").focus();
  await page.keyboard.type("!");
  await page.evaluate(() => window.syntaxTranslation.suggest("first"));
  await expectLabels(page, "first", "First host");
  await expectLabels(page, "other", "First host");
  const snapshot = (id: string) =>
    page.evaluate((editorId) => window.syntaxTranslation.snapshot(editorId), id);
  const before = await snapshot("first");
  const other = await snapshot("other");
  expect(before.markdown).toContain("old text!");

  const updated = await page.evaluate(() => window.syntaxTranslation.update("first", "second"));
  expect(updated).toEqual({ sameState: false, sameDocument: true });
  expect(await snapshot("first")).toEqual(before);
  await page.evaluate(() => {
    window.syntaxTranslation.reproject("first");
    window.syntaxTranslation.suggest("first");
  });
  await expectLabels(page, "first", "Second host");
  await expectLabels(page, "other", "First host");
  expect(await snapshot("other")).toEqual(other);
  expect(
    await page.evaluate(() => window.syntaxTranslation.update("first", "second", "Unused")),
  ).toEqual({ sameState: true, sameDocument: true });

  await page.evaluate(() => window.syntaxTranslation.update("first", "empty"));
  expect(await snapshot("first")).toEqual({ ...before, hasRawTranslator: false });
  await page.evaluate(() => {
    window.syntaxTranslation.reproject("first");
    window.syntaxTranslation.suggest("first");
  });
  const editor = page.locator("#first");
  await expect(editor.locator(".cm-md-ai-diff-deleted")).toHaveAccessibleName(
    "Original text suggested for replacement",
  );
  await expect(editor.locator(".cm-md-mermaid-container")).toHaveAccessibleName("Mermaid 图表");
  await expect(editor.locator("[data-plugin-label]").first()).toHaveAttribute(
    "data-plugin-label",
    "Plugin default",
  );

  await editor.locator(".cm-content").focus();
  await page.keyboard.press("Escape");
  const undo = process.platform === "darwin" ? "Meta+z" : "Control+z";
  await page.keyboard.press(undo);
  await expect
    .poll(async () => (await snapshot("first")).markdown)
    .toBe(before.markdown.replace("old text!", "old text"));
});
