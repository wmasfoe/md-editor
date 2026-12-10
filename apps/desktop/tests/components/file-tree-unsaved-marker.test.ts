// @vitest-environment jsdom
/**
 * @file file-tree-unsaved-marker.test.ts
 * @description
 * 文件树 / 树搜索结果的「未保存」标记契约（DESIGN.md §5.3）。
 *
 * 锁住四件事：
 * 1. 只有**未保存的 Markdown 文档**才有 6px 主题色圆点：资产行不会被冒充，选中态也不制造这个点；
 * 2. 槽位恒定存在（防跳动），圆点右缘落在行的 8px 内边距上；
 * 3. 可访问名与悬停提示都能读到「未保存」，文件名本身的省略与类型图标不受影响；
 * 4. 树搜索结果用同一份事实、同一套路径身份判定。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { FileTreeNodeView } from "../../src/components/FileTreePanel/FileTreeNodeView";
import { SearchResultRow } from "../../src/components/FileTreePanel/SearchResultRow";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = "/ws";

const tree: MarkdownFileTreeNode = {
  kind: "directory",
  name: "ws",
  path: ROOT,
  children: [
    { kind: "markdown", name: "a.md", path: `${ROOT}/a.md` },
    { kind: "markdown", name: "b.md", path: `${ROOT}/b.md` },
    { kind: "asset", name: "img.png", path: `${ROOT}/img.png` },
    { kind: "directory", name: "notes", path: `${ROOT}/notes`, children: [] },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderTree(options: {
  readonly activeFilePath: string | null;
  readonly unsavedFilePath: string | null;
}): void {
  act(() =>
    root.render(
      createElement(FileTreeNodeView, {
        node: tree,
        activeFilePath: options.activeFilePath,
        unsavedFilePath: options.unsavedFilePath,
        collapsedPaths: new Set<string>(),
        editing: null,
        dragState: null,
        onToggleCollapsed: vi.fn(),
        onOpenFile: vi.fn(),
        onOpenAsset: vi.fn(),
        onOpenContextMenu: vi.fn(),
        onCommitEdit: vi.fn(),
        onCancelEdit: vi.fn(),
      }),
    ),
  );
}

function row(path: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-file-tree-node="${path}"]`);
  if (!element) throw new Error(`missing row: ${path}`);
  return element;
}

describe("文件树未保存标记", () => {
  it("未保存的 Markdown 行有主题色圆点，其它行只有空槽位", () => {
    renderTree({ activeFilePath: `${ROOT}/a.md`, unsavedFilePath: `${ROOT}/a.md` });

    const dirty = row(`${ROOT}/a.md`);
    const dot = dirty.querySelector<HTMLElement>('[data-testid="file-tree-unsaved-dot"]')!;
    expect(dot).toBeTruthy();
    expect(dot.className).toMatch(/size-1\.5/u);
    expect(dot.className).toContain("bg-[var(--theme-primary)]");
    // 可访问名：按钮名由「文件名 + 未保存」组合而来。
    expect(dirty.textContent).toContain("a.md");
    expect(dot.getAttribute("role")).toBe("img");
    expect(dot.getAttribute("aria-label")).toBe(t("fileTree.unsaved"));
    // 悬停提示同样能读到未保存。
    expect(dirty.getAttribute("title")).toBe(`${ROOT}/a.md · ${t("fileTree.unsaved")}`);

    // 同一棵树里的干净文件行：槽位在、圆点不在。
    const clean = row(`${ROOT}/b.md`);
    expect(clean.querySelector('[data-testid="file-tree-unsaved-slot"]')).toBeTruthy();
    expect(clean.querySelector('[data-testid="file-tree-unsaved-dot"]')).toBeNull();
    expect(clean.getAttribute("title")).toBe(`${ROOT}/b.md`);
  });

  it("资产行与文件夹行不承载未保存语义（图谱/资产里的脏状态不会标到别的项上）", () => {
    renderTree({ activeFilePath: `${ROOT}/img.png`, unsavedFilePath: `${ROOT}/img.png` });

    const asset = row(`${ROOT}/img.png`);
    expect(asset.querySelector('[data-testid="file-tree-unsaved-slot"]')).toBeNull();
    expect(asset.querySelector('[data-testid="file-tree-unsaved-dot"]')).toBeNull();
    expect(asset.getAttribute("title")).toBe(`${ROOT}/img.png`);

    const folder = row(`${ROOT}/notes`);
    expect(folder.querySelector('[data-testid="file-tree-unsaved-slot"]')).toBeNull();
  });

  it("选中态本身不冒充未保存：活动文件但内容已保存时没有圆点", () => {
    renderTree({ activeFilePath: `${ROOT}/a.md`, unsavedFilePath: null });

    const active = row(`${ROOT}/a.md`);
    expect(active.className).toContain("bg-[var(--theme-primary-soft)]");
    expect(active.querySelector('[data-testid="file-tree-unsaved-dot"]')).toBeNull();
    expect(active.querySelector('[data-testid="file-tree-unsaved-slot"]')).toBeTruthy();
  });

  it("圆点槽位是行末最后一个元素，右缘落在行的 8px 内边距上", () => {
    renderTree({ activeFilePath: `${ROOT}/a.md`, unsavedFilePath: `${ROOT}/a.md` });

    const dirty = row(`${ROOT}/a.md`);
    // 按钮 `pr-2`（8px）：槽位是最后一个子元素，因此圆点右缘到行右缘正好 8px。
    expect(dirty.className).toMatch(/\bpr-2\b/u);
    const children = [...dirty.children];
    const slot = dirty.querySelector('[data-testid="file-tree-unsaved-slot"]');
    expect(children.at(-1)).toBe(slot);
  });
});

describe("树搜索结果的未保存标记", () => {
  function renderSearch(unsavedFilePath: string | null): void {
    act(() =>
      root.render(
        createElement(SearchResultRow, {
          node: { kind: "markdown", name: "a.md", path: `${ROOT}/a.md` },
          rootPath: ROOT,
          activeFilePath: `${ROOT}/a.md`,
          unsavedFilePath,
          onOpenFile: vi.fn(),
          onOpenAsset: vi.fn(),
          onOpenContextMenu: vi.fn(),
        }),
      ),
    );
  }

  it("与文件树同一份事实：脏则有点，干净则只有槽位", () => {
    renderSearch(`${ROOT}/a.md`);
    expect(container.querySelector('[data-testid="file-tree-unsaved-dot"]')).toBeTruthy();

    renderSearch(null);
    expect(container.querySelector('[data-testid="file-tree-unsaved-dot"]')).toBeNull();
    expect(container.querySelector('[data-testid="file-tree-unsaved-slot"]')).toBeTruthy();
  });
});
