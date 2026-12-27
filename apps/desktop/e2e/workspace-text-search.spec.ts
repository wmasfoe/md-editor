import { expect, test } from "@playwright/test";
import type { createDesktopWorkspaceSearch } from "../src/app/search/desktop-workspace-search";
import type { WorkspaceSearchGroup } from "../src/app/search/workspace-search-types";
import { openFullApp, setCaret } from "./editor-e2e-helpers";

test("searches the desktop tree and live editor buffer in the isolated desktop build", async ({
  page,
}, testInfo) => {
  await openFullApp(page);
  const liveFile = "/fixtures/live.md";
  const diskFile = "/fixtures/disk.mdx";
  const asset = "/fixtures/needle.png";
  await page.evaluate(
    async (files) => {
      window.__MD_EDITOR_E2E__!.setWorkspaceFiles(files);
      await window.__MD_EDITOR_E2E__!.openFolder();
      await window.__MD_EDITOR_E2E__!.setMode("source");
    },
    { [liveFile]: "# Draft", [diskFile]: "# Disk\r\n中😀 needle", [asset]: "needle" },
  );

  await page.locator(`[data-file-tree-node="${liveFile}"]`).click();
  await expect
    .poll(() => page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath))
    .toBe(liveFile);
  await setCaret(page, "# Draft".length);
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("中😀 needle");
  await expect(page.locator(".cm-content")).toContainText("中😀 needle");
  await expect
    .poll(() => page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.markdown))
    .toBe("# Draft\n中😀 needle");
  await expect(page.locator(`[data-file-tree-node="${asset}"]`)).toHaveCount(1);

  const { groups, resolution, result } = await page.evaluate(async (modulePath) => {
    const { createDesktopWorkspaceSearch: createSearch } = (await import(modulePath)) as {
      createDesktopWorkspaceSearch: typeof createDesktopWorkspaceSearch;
    };
    const search = createSearch();
    try {
      const collected: WorkspaceSearchGroup[] = [];
      const run = search.start({ query: "needle" }, (batch) => collected.push(...batch.groups));
      const summary = await run.done;
      const liveGroup = collected.find((group) => group.source.kind === "live");
      const verified = liveGroup ? await search.resolve(run.generation, liveGroup) : null;
      return { groups: collected, resolution: verified, result: summary };
    } finally {
      search.dispose();
    }
  }, "/src/app/search/desktop-workspace-search.ts");

  expect(result).toMatchObject({
    status: "complete",
    progress: { matchedFiles: 2, totalMatches: 2 },
  });
  expect(groups.find((group) => group.path === liveFile)).toMatchObject({
    source: { kind: "live" },
    matches: [{ from: 12, to: 18, line: 2 }],
  });
  expect(groups.find((group) => group.path === diskFile)).toMatchObject({
    source: { kind: "disk" },
    matches: [{ from: 11, to: 17, line: 2 }],
  });
  expect(resolution).toMatchObject({ kind: "live", path: liveFile });
  await page.screenshot({ path: testInfo.outputPath("workspace-search-host-fixture.png") });
});
