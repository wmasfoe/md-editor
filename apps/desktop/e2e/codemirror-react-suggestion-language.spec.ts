import { expect, test } from "@playwright/test";

declare global {
  interface Window {
    suggestionLanguage: {
      render(language: string, source: "plugin" | "editor" | "none"): void;
      setReadOnly(locked: boolean): void;
      showSuggestion(): void;
      snapshot(): {
        accepted: string[];
        connections: number;
        sameView: boolean;
        markdown: string;
        queue: unknown;
        selection: unknown;
      };
      undo(): boolean;
      redo(): boolean;
    };
  }
}

test("React translations refresh in place and keep suggestion keyboard and history behavior", async ({
  page,
}) => {
  await page.goto("/e2e/fixtures/react-suggestion-language.html");
  const content = page.locator(".cm-content");
  const original = content.locator('.cm-md-ai-diff-deleted[role="group"]');
  const snapshot = () => page.evaluate(() => window.suggestionLanguage.snapshot());
  await content.focus();
  await page.keyboard.type("!");
  await page.evaluate(() => window.suggestionLanguage.showSuggestion());
  await expect(original).toHaveAccessibleName("建议替换的原文");
  const before = await snapshot();
  expect(before).toMatchObject({
    markdown: "old text!",
    accepted: [],
    sameView: true,
    connections: 1,
  });

  await page.evaluate(() => {
    window.suggestionLanguage.setReadOnly(true);
    window.suggestionLanguage.render("ja", "plugin");
  });
  await expect(original).toHaveAccessibleName("置き換えが提案された原文");
  await page.keyboard.press("Tab");
  expect(await snapshot()).toEqual(before);
  await expect(content).toBeFocused();

  await page.evaluate(() => window.suggestionLanguage.render("zh-Hant", "editor"));
  await expect(original).toHaveAccessibleName("建議替換的原文");
  await page.evaluate(() => window.suggestionLanguage.render("en", "none"));
  await expect(original).toHaveAccessibleName("Original text suggested for replacement");
  await page.evaluate(() => window.suggestionLanguage.render("zh", "plugin"));
  await expect(original).toHaveAccessibleName("建议替换的原文");
  expect(await snapshot()).toEqual(before);

  await page.evaluate(() => window.suggestionLanguage.setReadOnly(false));
  await page.keyboard.press("Tab");
  await expect(original).toHaveText("text");
  await expect(original).toHaveAccessibleName("建议替换的原文");
  expect(await snapshot()).toMatchObject({ markdown: "new text!", accepted: ["first"] });
  await page.keyboard.press("Escape");
  await expect(original).toHaveCount(0);
  expect(await snapshot()).toMatchObject({
    markdown: "new text!",
    queue: null,
    accepted: ["first"],
  });

  expect(await page.evaluate(() => window.suggestionLanguage.undo())).toBe(true);
  expect((await snapshot()).markdown).toBe("old text!");
  expect(await page.evaluate(() => window.suggestionLanguage.undo())).toBe(true);
  expect((await snapshot()).markdown).toBe("old text");
  expect(await page.evaluate(() => window.suggestionLanguage.redo())).toBe(true);
  expect((await snapshot()).markdown).toBe("old text!");
});
