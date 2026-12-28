import { expect, test } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";

const PATH = "/fixtures/frontmatter-properties.md";
const LONG_KEY = "long-draft-property-".repeat(8);
const MARKDOWN = `---\ntitle: 'draft'  # keep\ncount: 2 # count\n${LONG_KEY}: ${"value".repeat(32)}\ntags: [one, two]\n---\n\nBody\n`;

function luminance(value: string): number {
  const [r, g, b] = value
    .match(/[\d.]+/gu)!
    .slice(0, 3)
    .map((channel) => {
      const normalized = Number(channel) / 255;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(color: string, background: string): number {
  const first = luminance(color);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

for (const [colorScheme, theme] of [
  ["light", "paper-light"],
  ["dark", "charcoal-dark"],
] as const) {
  test(`properties stay readable and editable in ${theme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/");
    await expect(page.locator("#welcome-title")).toBeVisible();
    await page.evaluate(
      ({ markdown, path }) => {
        window.__MD_EDITOR_E2E__!.replaceDocument(markdown, path, "wysiwyg");
      },
      { markdown: MARKDOWN, path: PATH },
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme-builtin", theme);
    const panel = page.locator(".cm-md-frontmatter-properties");
    const summary = panel.locator("summary");
    await expect(panel).not.toHaveAttribute("open", "");
    await page.locator(".cm-content").press("Alt+Enter");
    await expect(summary).toBeFocused();
    await summary.press("Enter");
    const trigger = panel.getByRole("button", { name: "title: draft" });
    await expect(trigger).toBeVisible();
    await summary.press("Tab");
    await expect(trigger).toBeFocused();
    await expect(panel.locator('[data-property-key="tags"]')).toHaveCount(0);
    await expect(
      page.locator(".cm-md-frontmatter-line--body", { hasText: "tags: [one, two]" }),
    ).toBeVisible();

    await page.evaluate(() => {
      document.querySelector("aside")?.style.setProperty("--app-sidebar-width", "220px");
    });
    await trigger.press("Enter");
    const input = panel.getByRole("textbox", { name: "title" });
    await expect(input).toBeFocused();
    for (const viewport of [
      { width: 1280, height: 720 },
      { width: 760, height: 520 },
    ]) {
      await page.setViewportSize(viewport);
      // Sampling after the responsive sidebar stops covering the editor also checks hit testing.
      await summary.click({ trial: true });
      const measurements = await panel.evaluate((element) => {
        const scroller = element.closest(".cm-scroller")!;
        const canvas = getComputedStyle(document.body).backgroundColor;
        const label = getComputedStyle(element.querySelector(".cm-md-property__key")!);
        const field = getComputedStyle(element.querySelector("input")!);
        return {
          panelOverflow: element.scrollWidth - element.clientWidth,
          editorOverflow: scroller.scrollWidth - scroller.clientWidth,
          canvas,
          labelColor: label.color,
          inputColor: field.color,
          inputBackground: field.backgroundColor,
          focusOutline: field.outlineStyle,
        };
      });
      expect(measurements.panelOverflow).toBeLessThanOrEqual(1);
      expect(measurements.editorOverflow).toBeLessThanOrEqual(1);
      expect(contrast(measurements.labelColor, measurements.canvas)).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(measurements.inputColor, measurements.inputBackground),
      ).toBeGreaterThanOrEqual(4.5);
      expect(measurements.focusOutline).toBe("solid");
      await panel.screenshot({
        path: info.outputPath(`${theme}-properties-${viewport.width}.png`),
      });
    }

    await input.fill("discarded");
    await input.press("Escape");
    await expect(trigger).toBeFocused();
    const end = MARKDOWN.indexOf("Body") + 4;
    await page.evaluate(
      (anchor) => window.__MD_EDITOR_E2E__!.setSelection(anchor, anchor - 4),
      end,
    );
    await trigger.press("Enter");
    await input.fill("L'encre # 紙");
    await input.press("Enter");
    const state = () => page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer);
    const edited = MARKDOWN.replace("'draft'", "'L''encre # 紙'");
    const editedTrigger = panel.getByRole("button", { name: "title: L'encre # 紙" });
    await expect(editedTrigger).toBeFocused();
    const delta = edited.length - MARKDOWN.length;
    const editedSelection = { selectionAnchor: end + delta, selectionHead: end - 4 + delta };
    await expect.poll(state).toMatchObject({ markdown: edited, undoDepth: 1, ...editedSelection });
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(state).toMatchObject({
      markdown: MARKDOWN,
      undoDepth: 0,
      selectionAnchor: end,
      selectionHead: end - 4,
    });
    await expect(trigger).toBeFocused();
    const redo = MOD_KEY === "Meta" ? "Meta+Shift+z" : "Control+y";
    await page.keyboard.press(redo);
    await expect.poll(state).toMatchObject({ markdown: edited, undoDepth: 1, ...editedSelection });

    await editedTrigger.press("Enter");
    // On macOS, native End scrolls instead of collapsing a preselected <input> (always in WebKit,
    // and in Chromium whenever an ancestor is scrollable, verified on a bare HTML <input>).
    // ArrowRight collapses the selection to its end across engines and platforms.
    await input.press("ArrowRight");
    await input.pressSequentially("x");
    await expect(input).toHaveValue("L'encre # 紙x");
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect(input).toHaveValue("L'encre # 紙");
    await expect.poll(state).toMatchObject({ markdown: edited, undoDepth: 1 });
    await input.press("Escape");
    const setReadOnly = (value: boolean) =>
      page.evaluate(
        async ({ modulePath, readOnly }) => {
          const fixture = await import(modulePath);
          return fixture.setReadOnly(readOnly);
        },
        { modulePath: "/e2e/fixtures/block-insertion-view.ts", readOnly: value },
      );
    expect(await setReadOnly(true)).toBe(true);
    await expect(summary).toBeFocused();
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(state).toMatchObject({ markdown: edited, undoDepth: 1 });
    expect(await setReadOnly(false)).toBe(false);
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(state).toMatchObject({ markdown: MARKDOWN, undoDepth: 0 });

    await panel.getByRole("button", { name: "count: 2" }).press("Enter");
    const count = panel.getByRole("textbox", { name: "count" });
    await count.fill("2.5");
    await count.press("Enter");
    await expect(count).toHaveAttribute("aria-invalid", "true");
    expect((await state())?.markdown).toBe(MARKDOWN);
    await count.fill("3");
    await panel.locator('[data-property-key="count"] .cm-md-property__edit button').first().click();
    await expect
      .poll(async () => (await state())?.markdown)
      .toBe(MARKDOWN.replace("count: 2", "count: 3"));
    await expect(panel.getByRole("button", { name: "count: 3" })).toBeFocused();
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(async () => (await state())?.markdown).toBe(MARKDOWN);

    const outdentedFlow = "---\ntitle: draft\nother: [foo,\nbar]\n---\n\nBody\n";
    await page.evaluate((source) => {
      window.__MD_EDITOR_E2E__!.replaceDocument(source, "/fixtures/outdented-properties.md");
    }, outdentedFlow);
    await page.locator(".cm-content").press("Alt+Enter");
    await expect(summary).toBeFocused();
    await summary.press("Enter");
    await expect(panel.locator(".cm-md-frontmatter-properties__source")).toBeVisible();
    await expect(panel.locator("[data-property-key]")).toHaveCount(0);
    expect((await state())?.markdown).toBe(outdentedFlow);

    const invalidYaml = "---\ntitle: draft\nother: a\u0000b\n---\n\nBody\n";
    await page.evaluate((source) => {
      window.__MD_EDITOR_E2E__!.replaceDocument(source, "/fixtures/malformed-properties.md");
    }, invalidYaml);
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole("status", { name: "YAML error" })).toBeVisible();
    await expect(
      page.locator(".cm-md-frontmatter-line--body", { hasText: "title:" }),
    ).toBeVisible();
    expect((await state())?.markdown).toBe(invalidYaml);
  });
}
