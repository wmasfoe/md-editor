import { expect, test } from "@playwright/test";

declare global {
  interface Window {
    mermaidHostViewer: {
      calls: { name: string; kind: string }[];
      replacePorts(kind: "non-enumerable" | "empty"): boolean;
    };
  }
}

test("Mermaid clicks call the current frozen host viewer once and tolerate its removal", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/e2e/fixtures/mermaid-host-viewer.html");
  const diagram = page.locator(".cm-md-mermaid-container");
  const button = page.locator(".cm-md-mermaid-toolbar__viewer");
  const calls = () => page.evaluate(() => window.mermaidHostViewer.calls);

  await expect(diagram.locator("svg")).toBeVisible();
  const initialNode = await diagram.elementHandle();
  await diagram.click();
  expect(await calls()).toEqual([{ name: "prototype", kind: "svg" }]);

  expect(await page.evaluate(() => window.mermaidHostViewer.replacePorts("non-enumerable"))).toBe(
    true,
  );
  expect(await diagram.evaluate((node, initial) => node === initial, initialNode)).toBe(true);
  await diagram.locator("svg").hover();
  await button.click();
  const opened = [
    { name: "prototype", kind: "svg" },
    { name: "non-enumerable", kind: "svg" },
  ];
  expect(await calls()).toEqual(opened);

  expect(await page.evaluate(() => window.mermaidHostViewer.replacePorts("empty"))).toBe(true);
  await diagram.click();
  expect(await calls()).toEqual(opened);
  expect(errors).toEqual([]);
});
