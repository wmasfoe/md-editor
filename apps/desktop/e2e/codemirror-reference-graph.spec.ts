import { expect, test, type Page } from "@playwright/test";
import { openFullApp, setCaret } from "./editor-e2e-helpers";

const ROOT = "/fixtures";
const SOURCE_LINK = "[First reference](./B.md)";
const SECOND_LINK = "[Second reference](./B.md)";
const A_LF = [
  ...Array.from({ length: 40 }, (_, index) => `Paragraph ${index + 1}`),
  SOURCE_LINK,
  "",
  SECOND_LINK,
  "",
  ...Array.from({ length: 45 }, (_, index) => `Trailing paragraph ${index + 1}`),
].join("\n");

async function openWorkspace(page: Page, documents: Readonly<Record<string, string>>) {
  await openFullApp(page);
  await page.evaluate(async (files) => {
    const editor = window.__MD_EDITOR_E2E__!;
    editor.setWorkspaceFiles(files);
    await editor.openFolder();
    await editor.setMode("source");
  }, documents);
}

async function showGraph(page: Page) {
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("view.showGraph"));
  return page.getByRole("list", { name: "文档关系列表" });
}

function graphNode(page: Page, file: string) {
  return page.locator(`[data-graph-node="${ROOT}/${file}"]`);
}

function selectionHead(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.selectionHead);
}

function filePath(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath);
}

test("expands workspace references and jumps to live source positions", async ({ page }) => {
  await openWorkspace(page, {
    [`${ROOT}/A.md`]: A_LF.replaceAll("\n", "\r\n"),
    [`${ROOT}/B.md`]: "# B\n\n[Next](./D.md)\n",
    [`${ROOT}/C.md`]: "# C\n\n[Backlink](./B.md)\n",
    [`${ROOT}/D.md`]: "# D\n",
    [`${ROOT}/E.md`]: "![Cover](./cover.png)\n\n[PDF](./guide.pdf)\n",
  });
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFixture("/fixtures/B.md"));
  const graph = await showGraph(page);
  await expect(graph.locator("[data-graph-node]")).toHaveCount(5);
  await expect(graphNode(page, "E.md")).toHaveAccessibleName(/引用 0 篇，被引用 0 篇/);

  await graphNode(page, "A.md").click();
  await expect(graph.locator("[data-graph-node]")).toHaveCount(2);
  await graphNode(page, "B.md").click();
  await expect(graph.locator("[data-graph-node]")).toHaveCount(4);
  await expect(graphNode(page, "C.md")).toBeVisible();
  await expect(graphNode(page, "D.md")).toBeVisible();
  await expect(graphNode(page, "A.md")).toBeVisible();
  expect(await filePath(page)).toBe(`${ROOT}/B.md`);

  const edge = graph.getByRole("button", { name: /A(?:\.md)? 引用 B(?:\.md)?，共 2 处/ });
  await edge.press("Enter");
  const locations = page.getByRole("dialog", { name: "引用位置" });
  await locations.getByRole("button", { name: /第 41 行/ }).click();
  await expect.poll(() => filePath(page)).toBe(`${ROOT}/A.md`);
  await expect.poll(() => selectionHead(page)).toBe(A_LF.indexOf(SOURCE_LINK));
  await expect(page.locator(".cm-line").filter({ hasText: "First reference" })).toBeInViewport();

  await showGraph(page);
  await expect(edge).toHaveCount(1);
  await edge.press("Enter");
  await setCaret(page, 0);
  const edited = `Inserted paragraph\n\n${A_LF}\n\n${"附加正文\n\n".repeat(11_000)}`;
  // Click the existing row in the same browser task so its indexed position is still stale.
  const updated = await locations
    .getByRole("button", { name: /第 43 行/ })
    .evaluate((row, text) => {
      const result = window.__MD_EDITOR_E2E__!.applyExternalEdit(text);
      (row as HTMLButtonElement).click();
      return result.status;
    }, edited);
  expect(updated).toBe("applied");
  await expect.poll(() => selectionHead(page)).toBe(edited.indexOf(SECOND_LINK));
  await expect(page.locator(".cm-line").filter({ hasText: "Second reference" })).toBeInViewport();
});

test("opens the selected reference after the first save of an untitled draft", async ({ page }) => {
  await openWorkspace(page, {
    [`${ROOT}/A.md`]: A_LF,
    [`${ROOT}/B.md`]: "# B\n",
  });
  const draft = "# New draft\n\nSaved before navigating.\n";
  const savedPath = `${ROOT}/new-draft.md`;
  await page.evaluate(
    async ({ markdown, path }) => {
      const editor = window.__MD_EDITOR_E2E__!;
      await editor.createNewDocument();
      editor.applyExternalEdit(markdown);
      editor.enqueueSaveBehavior({ status: "success", actualPath: path });
    },
    { markdown: draft, path: savedPath },
  );
  expect(await filePath(page)).toBeNull();
  const graph = await showGraph(page);
  await graph.getByRole("button", { name: /A(?:\.md)? 引用 B(?:\.md)?，共 2 处/ }).press("Enter");
  await page
    .getByRole("dialog", { name: "引用位置" })
    .getByRole("button", { name: /第 43 行/ })
    .click();
  await page.getByRole("button", { name: "保存并继续", exact: true }).click();
  await expect.poll(() => filePath(page)).toBe(`${ROOT}/A.md`);
  await expect.poll(() => selectionHead(page)).toBe(A_LF.indexOf(SECOND_LINK));
  expect(
    await page.evaluate((path) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(path), savedPath),
  ).toBe(draft);
});

test("keeps an actionable first node and zoom controls in a 300-document overview", async ({
  page,
}) => {
  const documents = Object.fromEntries(
    Array.from({ length: 300 }, (_, index) => {
      const name = `Note-${String(index).padStart(3, "0")}`;
      return [`${ROOT}/${name}.md`, `# ${name}\n`];
    }),
  );
  await openWorkspace(page, documents);
  const graph = await showGraph(page);
  const first = graphNode(page, "Note-000.md");
  await expect(graph.locator("[data-graph-node]")).toHaveCount(300);
  await expect(first).toBeInViewport({ ratio: 0.9 });
  await expect(first).toHaveAttribute("tabindex", "0");

  const zoom = page.getByRole("group", { name: "图谱缩放" });
  await graph.evaluate((element) => {
    element.scrollLeft += 520;
    element.scrollTop += 520;
  });
  await expect(first).not.toBeInViewport();
  await expect(zoom).toBeInViewport({ ratio: 1 });
  for (const step of ["60%", "35%", "1×"]) {
    const button = zoom.getByRole("button", { name: step, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(first).toBeInViewport({ ratio: 0.9 });
  }

  await first.press("ArrowRight");
  await expect(graphNode(page, "Note-001.md")).toBeFocused();
  await graphNode(page, "Note-001.md").press("Enter");
  await expect(graph.locator("[data-graph-node]")).toHaveCount(1);
});
