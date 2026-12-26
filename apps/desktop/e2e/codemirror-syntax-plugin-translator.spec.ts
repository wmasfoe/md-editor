import { expect, test, type Page } from "@playwright/test";

type Entry = "react" | "bridge" | "renderer";
type Host = "empty" | "first" | "second" | "live" | "sourceA" | "sourceB" | "graphA" | "graphB";

declare global {
  interface Window {
    syntaxTranslation: {
      mount(id: string, entry: Entry, host: Host, top?: string): void;
      suggest(id: string): void;
      update(
        id: string,
        host: Host,
        top?: string,
        language?: string,
      ): { sameState: boolean; sameDocument: boolean };
      setLanguage(id: string, language: string, label: string): string;
      transaction(id: string): void;
      readOnly(id: string, locked: boolean): void;
      calls(): [string, string][];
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

test("React updates existing projections and preserves state when replacing raw ports", async ({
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
  await expectLabels(page, "first", "Second host");
  await expectLabels(page, "other", "First host");
  expect(await snapshot("other")).toEqual(other);
  expect(
    await page.evaluate(() => window.syntaxTranslation.update("first", "second", "Unused")),
  ).toEqual({ sameState: true, sameDocument: true });

  await page.evaluate(() => window.syntaxTranslation.update("first", "empty", "French", "fr"));
  expect(await snapshot("first")).toEqual({ ...before, hasRawTranslator: false });
  await expectLabels(page, "first", "French");
  expect(await page.evaluate(() => window.syntaxTranslation.update("first", "empty"))).toEqual({
    sameState: true,
    sameDocument: true,
  });
  await expectLabels(page, "first", "French");
  await page.evaluate(() => window.syntaxTranslation.transaction("first"));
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

for (const entry of ["bridge", "renderer"] as const) {
  test(`${entry} refreshes existing projections with a stable translator on language change`, async ({
    page,
  }) => {
    await page.goto(url);
    await page.evaluate((entryPoint) => {
      window.syntaxTranslation.mount("editor", entryPoint, "live");
      window.syntaxTranslation.suggest("editor");
    }, entry);
    await expectLabels(page, "editor", "English");
    expect(
      await page.evaluate(() => window.syntaxTranslation.setLanguage("editor", "fr", "French")),
    ).toBe("applied");
    await expectLabels(page, "editor", "French");
  });
}

test("Mermaid controls use the current receiver and synchronize native keyboard and pointer actions", async ({
  page,
}) => {
  await page.goto(url);
  await page.evaluate(() => {
    window.syntaxTranslation.mount("editor", "react", "sourceA");
    window.syntaxTranslation.suggest("editor");
    window.syntaxTranslation.mount("pending", "react", "graphA");
    window.syntaxTranslation.update("pending", "empty");
  });
  const editor = page.locator("#editor");
  const pending = page.locator("#pending");
  const diagram = editor.locator(".cm-md-mermaid-container");
  const svg = diagram.locator("svg");
  const source = editor.locator(".cm-md-mermaid-toolbar__source-edit");
  const viewer = editor.locator(".cm-md-mermaid-toolbar__viewer");
  const graph = editor.locator(".cm-md-mermaid-toolbar__graphical-edit");
  const content = editor.locator(".cm-content");
  const calls = () => page.evaluate(() => window.syntaxTranslation.calls());
  const update = (host: Host) =>
    page.evaluate((next) => window.syntaxTranslation.update("editor", next), host);
  await expect(svg).toBeVisible();
  await expect(pending.locator(".cm-md-mermaid-container svg")).toBeVisible();
  await expect(pending.getByRole("button")).toHaveCount(0);
  const widget = await diagram.elementHandle();

  await svg.hover();
  await source.click();
  await diagram.click();
  await update("sourceB");
  await expect(source).toHaveAccessibleName("Source B");
  await source.focus();
  await page.keyboard.press("Enter");
  await viewer.focus();
  await page.keyboard.press("Space");
  await update("empty");
  await expect(content).toBeFocused();
  await expect(source).toBeHidden();
  await expect(viewer).toBeHidden();
  await expect(graph).toBeHidden();
  await diagram.click();
  const sourceCalls = [
    ["source", "Source A"],
    ["viewer", "Source A"],
    ["source", "Source B"],
    ["viewer", "Source B"],
  ];
  expect(await calls()).toEqual(sourceCalls);

  await page.evaluate(() => {
    // Remove the capability before a newly started graphical inspection can finish.
    window.syntaxTranslation.update("editor", "graphA");
    window.syntaxTranslation.update("editor", "empty");
  });
  await expect(graph).toBeHidden();
  await update("graphA");
  await expect(graph).toBeEnabled();
  await svg.hover();
  await graph.click();
  await graph.focus();
  await update("graphB");
  await expect(graph).toBeFocused();
  await expect(graph).toHaveAccessibleName("Graph B");
  await page.keyboard.press("Enter");
  await page.evaluate(() => window.syntaxTranslation.readOnly("editor", true));
  await expect(content).toBeFocused();
  await expect(graph).toBeHidden();
  await expect(source).toBeHidden();
  await expect(viewer).toBeEnabled();
  await page.keyboard.press("Enter");
  await update("empty");
  await expect(viewer).toBeHidden();
  await diagram.click();
  expect(await calls()).toEqual([...sourceCalls, ["graph", "Graph A"], ["graph", "Graph B"]]);

  await update("sourceB");
  await expect(viewer).toBeEnabled();
  await viewer.focus();
  await page.keyboard.press("Enter");
  const restoredViewer = [
    ...sourceCalls,
    ["graph", "Graph A"],
    ["graph", "Graph B"],
    ["viewer", "Source B"],
  ];
  expect(await calls()).toEqual(restoredViewer);
  await expect(source).toBeHidden();
  await page.evaluate(() => window.syntaxTranslation.readOnly("editor", false));
  await source.focus();
  await page.keyboard.press("Space");
  expect(await calls()).toEqual([...restoredViewer, ["source", "Source B"]]);
  expect(await diagram.evaluate((node, original) => node === original, widget)).toBe(true);
});
