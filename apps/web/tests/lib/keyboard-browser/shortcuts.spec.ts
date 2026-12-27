import { expect, test } from "@playwright/test";

interface Probe {
  documentState: {
    getSnapshot(): { markdown: string; mode: string };
    replaceDocument(value: object, origin: object): unknown;
  };
  exports: number;
  select(word: string): void;
  setTable(entries: [string, string][]): void;
  set(overrides: Record<string, string | null>): void;
}

for (const platform of ["MacIntel", "Linux x86_64", "Win32"]) {
  test(`editor shortcuts and web export on ${platform}`, async ({ page }) => {
    await page.addInitScript(
      (value) => Object.defineProperty(navigator, "platform", { get: () => value }),
      platform,
    );
    await page.goto("/playground/tests/lib/keyboard-browser/fixture.html");
    await page.waitForFunction(() => "probe" in window);
    const mod = await page.evaluate(() => (/Mac/.test(navigator.platform) ? "Meta" : "Control"));
    const content = page.locator(".cm-content");
    await content.focus();
    await page.evaluate(() => {
      const contentElement = document.querySelector(".cm-content")!;
      const range = document.createRange();
      range.selectNodeContents(contentElement);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.press(`${mod}+Shift+s`);
    expect(
      await page.evaluate(
        () => (window as unknown as { probe: Probe }).probe.documentState.getSnapshot().markdown,
      ),
    ).toBe("~~alpha~~");
    expect(await page.evaluate(() => (window as unknown as { probe: Probe }).probe.exports)).toBe(
      0,
    );

    await page.evaluate(() => {
      const probe = (window as unknown as { probe: Probe }).probe;
      probe.set({ "view.toggleSource": null });
      probe.documentState.replaceDocument(
        { markdown: "beta", savedMarkdown: "beta", mode: "wysiwyg" },
        { kind: "command", commandId: "file.open" },
      );
    });
    await content.focus();
    await page.keyboard.press(`${mod}+/`);
    expect(
      await page.evaluate(
        () => (window as unknown as { probe: Probe }).probe.documentState.getSnapshot().mode,
      ),
    ).toBe("wysiwyg");
    expect(
      await page.evaluate(
        () => (window as unknown as { probe: Probe }).probe.documentState.getSnapshot().markdown,
      ),
    ).toBe("beta");
    await page.evaluate(() =>
      (window as unknown as { probe: Probe }).probe.set({
        "view.toggleSource": "Mod-G",
        "editor.find": "Mod-Shift-Y",
      }),
    );
    await page.keyboard.press(`${mod}+/`);
    expect(
      await page.evaluate(
        () => (window as unknown as { probe: Probe }).probe.documentState.getSnapshot().mode,
      ),
    ).toBe("wysiwyg");
    await page.keyboard.press(`${mod}+g`);
    expect(
      await page.evaluate(
        () => (window as unknown as { probe: Probe }).probe.documentState.getSnapshot().mode,
      ),
    ).toBe("source");
    await page.keyboard.press(`${mod}+f`);
    await expect(page.locator(".cm-search-liquid-panel")).toHaveCount(0);
    await page.keyboard.press(`${mod}+Shift+y`);
    await expect(page.locator(".cm-search-liquid-panel")).toHaveCount(1);
    await page.locator("#outside").focus();
    await page.keyboard.press(`${mod}+Shift+s`);
    expect(await page.evaluate(() => (window as unknown as { probe: Probe }).probe.exports)).toBe(
      1,
    );
  });
}

test("graphical editing follows the active fence and keymap through document replacement", async ({
  page,
}) => {
  await page.goto("/playground/tests/lib/keyboard-browser/fixture.html");
  await page.waitForFunction(() => "probe" in window);
  const mod = await page.evaluate(() => (/Mac/.test(navigator.platform) ? "Meta" : "Control"));
  const content = page.locator(".cm-content");
  const dialog = page.getByRole("dialog");
  const load = async (word: string, key?: string | null) => {
    await page.evaluate(
      (target) => {
        const probe = (window as unknown as { probe: Probe }).probe;
        if (target.key !== undefined) probe.set({ "editor.editGraphicalCodeBlock": target.key });
        const markdown = "~~~ALPHA beta\nfirst\n~~~\n\n~~~Beta alpha\nsecond\n~~~";
        probe.documentState.replaceDocument(
          { markdown, savedMarkdown: markdown, mode: "wysiwyg" },
          { kind: "command", commandId: "file.open" },
        );
        probe.select(target.word);
      },
      { word, key },
    );
    await content.focus();
  };
  await load("first");
  await page.keyboard.press(mod + "+Shift+Enter");
  await expect(dialog).toContainText("alpha first");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await load("second", "Mod-Shift-Y");
  await page.keyboard.press(mod + "+Shift+Enter");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press(mod + "+Shift+y");
  await expect(dialog).toContainText("beta second");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await load("first", null);
  await page.keyboard.press(mod + "+Shift+y");
  await page.keyboard.press(mod + "+Shift+Enter");
  await expect(dialog).toHaveCount(0);

  // Even a rebuild after a direct, partial or empty table cannot restore the default.
  for (const table of [[], [["editor.find", "Mod-f"]]] as [string, string][][]) {
    await page.evaluate(
      (entries) => (window as unknown as { probe: Probe }).probe.setTable(entries),
      table,
    );
    await load("second");
    await page.keyboard.press(mod + "+Shift+Enter");
    await expect(dialog).toHaveCount(0);
  }
});
