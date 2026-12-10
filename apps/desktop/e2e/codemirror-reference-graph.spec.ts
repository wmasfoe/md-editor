import { expect, test, type Page } from "@playwright/test";
import { openFullApp, setCaret } from "./editor-e2e-helpers";

/**
 * 主编辑区图谱的真实浏览器验收（对应 DESIGN.md「文档引用关系」）。
 *
 * 覆盖四件事：
 * 1. 从标题栏进入图谱、返回正文后阅读位置与选区不变；
 * 2. A→B、C→B、B→D 的多跳展开，E 只引用附件时仍是合法的孤立节点；
 * 3. 引用位置跳转：CRLF 磁盘文件、大文档插行后点击旧列表，都落到当前正文的真实位置；
 * 4. 未命名草稿首次「保存并继续」后仍能完成跳转；300 篇文档的首屏、缩放与键盘导航。
 */

const ROOT = "/fixtures";
const SOURCE_LINK = "[First reference](./B.md)";
const SECOND_LINK = "[Second reference](./B.md)";
/**
 * A 在引用之前后各留一段正文，并在末尾补足 > 64K 字符：
 * 扫描与覆盖层会走 Worker 抽取路径，但文档体量仍然正常（不会让渲染器处理 1 MB 的整篇替换）。
 */
const A_LF = [
  ...Array.from({ length: 40 }, (_, index) => `Paragraph ${index + 1}`),
  SOURCE_LINK,
  "",
  SECOND_LINK,
  "",
  ...Array.from({ length: 45 }, (_, index) => `Trailing paragraph ${index + 1}`),
  ...Array.from(
    { length: 1200 },
    (_, index) => `Padding paragraph ${index + 1} keeps this document large enough.`,
  ),
].join("\n");

async function openWorkspace(page: Page, documents: Readonly<Record<string, string>>) {
  await openFullApp(page);
  await page.evaluate(async (files) => {
    const editor = window.__MD_EDITOR_E2E__!;
    editor.setWorkspaceFiles(files);
    await editor.openFolder();
  }, documents);
}

function graphRegion(page: Page) {
  return page.getByRole("region", { name: "文档关系图谱" });
}

async function openGraph(page: Page) {
  // 「关系」已收进标题栏的「更多操作」菜单，避免常驻按钮挤占文件名空间。
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "关系", exact: true }).click();
  const graph = graphRegion(page);
  await expect(graph).toBeVisible();
  return graph;
}

async function returnToDocument(page: Page) {
  await page.getByRole("button", { name: "返回正文", exact: true }).click();
  await expect(graphRegion(page)).toHaveCount(0);
}

function graphNode(page: Page, file: string) {
  return page.locator(`[data-graph-node="${ROOT}/${file}"]`);
}

function selectionHead(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.selectionHead);
}

function scrollTop(page: Page) {
  return page.evaluate(() => document.querySelector<HTMLElement>(".cm-scroller")?.scrollTop ?? -1);
}

function filePath(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath);
}

function lineStart(markdown: string, line: number): number {
  return (
    markdown
      .split("\n")
      .slice(0, line - 1)
      .join("\n").length + (line > 1 ? 1 : 0)
  );
}

async function openLocations(page: Page, graph: ReturnType<typeof graphRegion>) {
  const edge = graph.getByRole("button", { name: /A\.md 引用 B\.md，共 2 处/ });
  await expect(edge).toHaveCount(1);
  await edge.press("Enter");
  return page.getByRole("dialog", { name: "引用位置" });
}

test("returns to the same reading position and jumps to live source lines", async ({ page }) => {
  await openWorkspace(page, {
    [`${ROOT}/A.md`]: A_LF.replaceAll("\n", "\r\n"),
    [`${ROOT}/B.md`]: "# B\n\n[Next](./D.md)\n",
    [`${ROOT}/C.md`]: "# C\n\n[Backlink](./B.md)\n",
    [`${ROOT}/D.md`]: "# D\n",
    [`${ROOT}/E.md`]: "![Cover](./cover.png)\n\n[PDF](./guide.pdf)\n",
  });
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFixture("/fixtures/A.md"));
  await expect.poll(() => filePath(page)).toBe(`${ROOT}/A.md`);
  // 打开文档会恢复上次的编辑模式；本用例要用源码行断言滚动，因此显式切到源码。
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
  await expect
    .poll(() => page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.mode))
    .toBe("source");

  // 把正文滚到中段：进入/退出图谱必须原样保留这个位置与光标。
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.scrollToLine(30));
  // `scrollToLine` 走的是 CM6 的 `scrollIntoView` effect：真正写 `scrollTop` 发生在下一次
  // measure 帧。紧接着读会读到 0（CI 慢机器实测过，页面截图里正文其实已经滚到位），
  // 所以这里必须等到滚动真的落地再取基线。
  await expect
    .poll(() => scrollTop(page), { message: "前置：长文档确实产生了滚动" })
    .toBeGreaterThan(0);
  const caretBefore = await selectionHead(page);
  const topBefore = await scrollTop(page);

  const graph = await openGraph(page);
  await expect(page.locator("text=文档关系").first()).toBeVisible();
  // 默认视图是当前文档（A）的局部图：A 与它引用的 B。
  await expect(graph.locator("[data-graph-node]")).toHaveCount(2);
  await graph.getByRole("button", { name: "工作区总览" }).click();
  await expect(graph.locator("[data-graph-node]")).toHaveCount(5);
  // 图谱必须盖住编辑器：CodeMirror 自带 z-index，宿主不隔离层叠上下文就会被正文压住。
  expect(
    await page.evaluate(() => {
      const region = document.querySelector('[aria-label="文档关系图谱"]');
      const topmost = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      return region !== null && topmost !== null && region.contains(topmost);
    }),
  ).toBe(true);
  await expect(graphNode(page, "E.md")).toHaveAccessibleName(/引用 0 篇，被引用 0 篇/);

  await returnToDocument(page);
  expect(await selectionHead(page)).toBe(caretBefore);
  expect(await scrollTop(page)).toBe(topBefore);

  // 总览单击 A 进入局部图；单击 B 展开它的入链（C）与出链（D）。
  const reopened = await openGraph(page);
  await graphNode(page, "A.md").click();
  await expect(reopened.locator("[data-graph-node]")).toHaveCount(2);
  await graphNode(page, "B.md").click();
  await expect(reopened.locator("[data-graph-node]")).toHaveCount(4);
  await expect(graphNode(page, "C.md")).toBeVisible();
  await expect(graphNode(page, "D.md")).toBeVisible();
  expect(await filePath(page)).toBe(`${ROOT}/A.md`);

  const locations = await openLocations(page, reopened);
  await locations.getByRole("button", { name: /第 41 行/ }).click();
  await expect(graphRegion(page)).toHaveCount(0);
  await expect.poll(() => selectionHead(page)).toBe(lineStart(A_LF, 41));
  await expect(page.locator(".cm-line").filter({ hasText: "First reference" })).toBeInViewport();

  // 旧列表 + 已编辑正文：索引偏移已经失效，跳转仍按当前正文里的同一处引用定位。
  const staleGraph = await openGraph(page);
  const staleLocations = await openLocations(page, staleGraph);
  await setCaret(page, 0);
  // 只在文首插入两行：索引里的第 43 行仍指向旧位置，当前正文里已经是第 45 行。
  const edited = `Inserted paragraph\n\n${A_LF}`;
  const applied = await staleLocations
    .getByRole("button", { name: /第 43 行/ })
    .evaluate((row, text) => {
      const result = window.__MD_EDITOR_E2E__!.applyExternalEdit(text);
      (row as HTMLButtonElement).click();
      return result.status;
    }, edited);
  expect(applied).toBe("applied");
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

  const graph = await openGraph(page);
  const locations = await openLocations(page, graph);
  await locations.getByRole("button", { name: /第 43 行/ }).click();
  await page.getByRole("button", { name: "保存并继续", exact: true }).click();

  await expect.poll(() => filePath(page)).toBe(`${ROOT}/A.md`);
  await expect(graphRegion(page)).toHaveCount(0);
  await expect.poll(() => selectionHead(page)).toBe(lineStart(A_LF, 43));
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

  const graph = await openGraph(page);
  // 打开工作区会自动打开第一篇文档，默认因此落在它的局部图；本用例要看总览。
  await graph.getByRole("button", { name: "工作区总览" }).click();
  const first = graphNode(page, "Note-000.md");
  await expect(graph.locator("[data-graph-node]")).toHaveCount(300);
  await expect(first).toBeInViewport({ ratio: 0.9 });
  await expect(first).toHaveAttribute("tabindex", "0");

  const zoom = page.getByRole("group", { name: "图谱缩放" });
  const canvas = graph.getByRole("list", { name: "文档关系列表" });
  await canvas.evaluate((element) => {
    element.scrollLeft += 520;
    element.scrollTop += 520;
  });
  await expect(first).not.toBeInViewport();
  await expect(zoom).toBeInViewport({ ratio: 1 });
  for (const [step, value] of [
    ["60%", 0.6],
    ["35%", 0.35],
    ["1×", 1],
  ] as const) {
    const button = zoom.getByRole("button", { name: step, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    // 预设缩放锚定视口中心：不把用户刚平移到的位置拽回入口节点。
    await expect
      .poll(async () => Number(await canvas.getAttribute("data-graph-zoom")))
      .toBeCloseTo(value, 2);
  }

  // Cmd/Ctrl+滚轮：macOS 触控板捏合会派发 ctrl+wheel，两条手势共用一条监听。
  await canvas.evaluate((element) => {
    element.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -240, ctrlKey: true, bubbles: true, cancelable: true }),
    );
  });
  await expect
    .poll(async () => Number(await canvas.getAttribute("data-graph-zoom")))
    .toBeGreaterThan(1);

  // 滚动条隐藏，但空白处拖拽必须能移动视口。
  const scrollbar = await canvas.evaluate((element) => ({
    scrollbarWidth: getComputedStyle(element).scrollbarWidth,
    sameWidth: element.clientWidth === element.offsetWidth,
  }));
  expect(scrollbar.scrollbarWidth === "none" || scrollbar.sameWidth).toBe(true);

  // 先滚到画布中部：首屏贴着左上角时向右下拖只会被滚动边界夹住。
  await canvas.evaluate((element) => {
    element.scrollLeft = element.scrollWidth / 2;
    element.scrollTop = element.scrollHeight / 2;
  });
  const dragFrom = await page.evaluate(() => {
    const list = document.querySelector('[aria-label="文档关系列表"]');
    if (!list) return null;
    const rect = list.getBoundingClientRect();
    for (let y = rect.top + 70; y < rect.bottom - 70; y += 36) {
      for (let x = rect.left + 70; x < rect.right - 70; x += 36) {
        const target = document.elementFromPoint(x, y);
        if (!target) continue;
        if (target.closest('[data-graph-node], button, [role="button"]')) continue;
        return { x, y };
      }
    }
    return null;
  });
  expect(dragFrom).not.toBeNull();
  const before = await canvas.evaluate((element) => ({
    left: element.scrollLeft,
    top: element.scrollTop,
  }));
  await page.mouse.move(dragFrom!.x, dragFrom!.y);
  await page.mouse.down();
  await page.mouse.move(dragFrom!.x + 120, dragFrom!.y + 80, { steps: 6 });
  await page.mouse.up();
  const after = await canvas.evaluate((element) => ({
    left: element.scrollLeft,
    top: element.scrollTop,
  }));
  expect(Math.abs(after.left - before.left) + Math.abs(after.top - before.top)).toBeGreaterThan(60);

  await first.press("ArrowRight");
  await expect(graphNode(page, "Note-001.md")).toBeFocused();
  await graphNode(page, "Note-001.md").press("Enter");
  await expect(graph.locator("[data-graph-node]")).toHaveCount(1);
  await expect(graph.getByRole("button", { name: "打开 Note-001.md" })).toBeVisible();
  await graph.getByRole("button", { name: "打开 Note-001.md" }).click();
  await expect(graphRegion(page)).toHaveCount(0);
  await expect.poll(() => filePath(page)).toBe(`${ROOT}/Note-001.md`);
});
