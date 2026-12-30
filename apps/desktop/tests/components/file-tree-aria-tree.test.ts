// @vitest-environment jsdom
/**
 * @file file-tree-aria-tree.test.ts
 * @description
 * A3 单选 ARIA tree 结构与事件边界：
 * - treeitem 只读本行名称、aria-level 层级、可展开项才带 aria-expanded；
 * - roving tabindex 全树仅一个可见行停靠；
 * - data-file-tree-node 落在实际行命中区，子行点击/右键/焦点不误触父项；
 * - 鼠标点击把焦点落到 treeitem（供“鼠标换行后 Tab”沿用）。
 */
import { Fragment, act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import {
  FileTreeNodeView,
  type FileTreeNodeViewProps,
} from "../../src/components/FileTreePanel/FileTreeNodeView";

import {
  collectVisibleFileTreeRows,
  indexVisibleFileTreeRows,
} from "../../src/components/FileTreePanel/file-tree-keyboard";
import {
  useFileTreeFocus,
  type FileTreeFocusMemory,
} from "../../src/components/FileTreePanel/use-file-tree-focus";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = "/docs";
const NOTES = "/docs/notes";
const NESTED = "/docs/notes/nested.md";
const EMPTY = "/docs/empty";
const UNKNOWN = "/docs/unknown";
const README = "/docs/readme.md";

const tree: MarkdownFileTreeNode = {
  kind: "directory",
  name: "docs-root-long-名称",
  path: ROOT,
  children: [
    { kind: "markdown", name: "readme.md", path: README },
    {
      kind: "directory",
      name: "notes",
      path: NOTES,
      children: [{ kind: "markdown", name: "nested.md", path: NESTED }],
    },
    { kind: "directory", name: "empty", path: EMPTY, children: [] },
    JSON.parse(
      '{"kind":"directory","name":"depth-limited","path":"/docs/unknown","children":null}',
    ) as MarkdownFileTreeNode,
  ],
};

let container: HTMLDivElement;
let root: Root;

interface HarnessProps {
  readonly activeFilePath?: string | null;
  readonly workspaceKey?: string;
  readonly revealPath?: string;
  readonly editing?: FileTreeNodeViewProps["editing"];
  readonly onOpenFile?: (path: string) => void;
  readonly onToggleCollapsed?: (path: string) => void;
  readonly onOpenContextMenu?: FileTreeNodeViewProps["onOpenContextMenu"];
  readonly onRowFocus?: (path: string) => void;
  readonly onRowKeyDown?: FileTreeNodeViewProps["onRowKeyDown"];
}

const collapsedPaths = new Set<string>();
const visibleRows = collectVisibleFileTreeRows(tree, collapsedPaths);
const indexByPath = indexVisibleFileTreeRows(visibleRows);

function TreeHarness(props: HarnessProps) {
  const memory = useRef<FileTreeFocusMemory | null>(null);
  const removalFocus = useRef(null);
  const editing = props.editing ?? null;
  const activeFilePath = props.activeFilePath ?? README;
  const focus = useFileTreeFocus({
    visibleRows,
    indexByPath,
    workspaceKey: props.workspaceKey ?? ROOT,
    activeFilePath,
    editingActive: editing !== null,
    editingPath: editing?.mode === "rename" ? editing.node.path : undefined,
    memory,
    removalFocus,
  });
  return createElement(
    Fragment,
    null,
    props.revealPath &&
      createElement("button", {
        id: "reveal",
        onClick: () =>
          focus.requestFocus({
            kind: "rows",
            candidates: [props.revealPath!],
            exact: true,
            showRevealFocus: true,
          }),
      }),
    createElement(
      "div",
      { role: "tree", ref: focus.containerRef },
      createElement(FileTreeNodeView, {
        node: tree,
        activeFilePath,
        collapsedPaths,
        editing,
        dragState: null,
        isWorkspaceRoot: true,
        onToggleCollapsed: props.onToggleCollapsed ?? vi.fn(),
        onOpenFile: props.onOpenFile ?? vi.fn(),
        onOpenAsset: vi.fn(),
        onOpenContextMenu: props.onOpenContextMenu ?? vi.fn(),
        onCommitEdit: vi.fn(),
        onCancelEdit: vi.fn(),
        registerRow: focus.registerRow,
        onRowFocus: (path) => {
          focus.registerFocus(path);
          props.onRowFocus?.(path);
        },
        onRowKeyDown: props.onRowKeyDown ?? vi.fn(),
      }),
    ),
  );
}

function renderHarness(props: HarnessProps = {}): void {
  act(() => root.render(createElement(TreeHarness, props)));
}

function treeItem(path: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-file-tree-item="${path}"]`);
  if (!element) throw new Error(`missing treeitem ${path}`);
  return element;
}

function row(path: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-file-tree-node="${path}"]`);
  if (!element) throw new Error(`missing row ${path}`);
  return element;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("single-select ARIA tree semantics", () => {
  it("only decorates the explicit reveal target while it owns focus in the same workspace", () => {
    const marker = "data-file-tree-reveal-focus";
    renderHarness({ revealPath: NESTED });
    const reveal = container.querySelector<HTMLButtonElement>("#reveal")!;
    act(() => {
      reveal.focus();
      reveal.click();
    });
    expect(document.activeElement).toBe(treeItem(NESTED));
    expect(treeItem(NESTED).hasAttribute(marker)).toBe(true);
    expect(treeItem(NESTED).getAttribute("aria-selected")).toBe("false");
    expect(treeItem(README).getAttribute("aria-selected")).toBe("true");
    expect(container.querySelectorAll(`[${marker}]`)).toHaveLength(1);

    act(() => treeItem(README).focus());
    expect(container.querySelectorAll(`[${marker}]`)).toHaveLength(0);
    act(() => row(NESTED).click());
    expect(container.querySelectorAll(`[${marker}]`)).toHaveLength(0);

    act(() => {
      reveal.focus();
      reveal.click();
    });
    expect(treeItem(NESTED).hasAttribute(marker)).toBe(true);
    renderHarness({ revealPath: NESTED, workspaceKey: "reopened" });
    expect(container.querySelectorAll(`[${marker}]`)).toHaveLength(0);
  });

  it("renders nested treeitems with groups, levels, own-name labels and expandable-only aria-expanded", () => {
    renderHarness();

    const rootItem = treeItem(ROOT);
    const notesItem = treeItem(NOTES);
    const nestedItem = treeItem(NESTED);
    const emptyItem = treeItem(EMPTY);
    const readmeItem = treeItem(README);

    expect(rootItem.getAttribute("role")).toBe("treeitem");
    expect(rootItem.getAttribute("aria-level")).toBe("1");
    expect(notesItem.getAttribute("aria-level")).toBe("2");
    expect(nestedItem.getAttribute("aria-level")).toBe("3");
    expect(emptyItem.getAttribute("aria-level")).toBe("2");

    // 名称只读本行名称，不把子节点文字拼进父项。
    expect(rootItem.getAttribute("aria-label")).toBe("docs-root-long-名称");
    expect(notesItem.getAttribute("aria-label")).toBe("notes");
    expect(nestedItem.getAttribute("aria-label")).toBe("nested.md");
    expect(nestedItem.textContent).not.toContain("nested.mdnotes");

    // 父 treeitem 包含子 group；叶子没有展开态；空目录不是可展开项。
    expect(rootItem.querySelector(':scope > [role="group"]')).not.toBeNull();
    expect(notesItem.querySelector(':scope > [role="group"]')).not.toBeNull();
    expect(rootItem.getAttribute("aria-expanded")).toBe("true");
    expect(notesItem.getAttribute("aria-expanded")).toBe("true");
    expect(nestedItem.getAttribute("aria-expanded")).toBeNull();
    expect(readmeItem.getAttribute("aria-expanded")).toBeNull();
    expect(emptyItem.getAttribute("aria-expanded")).toBeNull();

    // 单选树：当前文件 aria-selected=true，其余 false。
    expect(readmeItem.getAttribute("aria-selected")).toBe("true");
    expect(rootItem.getAttribute("aria-selected")).toBe("false");
  });

  it("uses a single roving tab stop, and removes the row from Tab order while renaming", () => {
    renderHarness({ activeFilePath: NESTED });

    expect(treeItem(NESTED).getAttribute("tabindex")).toBe("0");
    for (const path of [ROOT, README, NOTES, EMPTY]) {
      expect(treeItem(path).getAttribute("tabindex")).toBe("-1");
    }

    renderHarness({
      activeFilePath: NESTED,
      editing: {
        mode: "rename",
        workspace: { rootPath: ROOT, workspaceSession: 0 },
        node: { kind: "markdown", name: "nested.md", path: NESTED },
      },
    });
    const input = container.querySelector<HTMLInputElement>('input[type="text"]');
    expect(input).not.toBeNull();
    // 重命名输入框接管 Tab，外层 treeitem 不再是停靠点。
    expect(treeItem(NESTED).getAttribute("tabindex")).toBe("-1");
    expect(treeItem(README).getAttribute("tabindex")).toBe("-1");
  });

  it("reserves the chevron column without disclosure for an empty or depth-limited directory", () => {
    const onToggleCollapsed = vi.fn();
    renderHarness({ onToggleCollapsed });

    const emptySlot = row(EMPTY).firstElementChild!;
    const unknownSlot = row(UNKNOWN).firstElementChild!;
    expect(emptySlot.classList.contains("size-[15px]")).toBe(true);
    expect(emptySlot.querySelector("svg")).toBeNull();
    expect(unknownSlot.querySelector("svg")).toBeNull();
    expect(treeItem(EMPTY).getAttribute("aria-expanded")).toBeNull();
    expect(treeItem(UNKNOWN).getAttribute("aria-expanded")).toBeNull();
    expect(treeItem(UNKNOWN).querySelector('[role="group"]')).toBeNull();

    act(() => row(EMPTY).click());
    expect(document.activeElement).toBe(treeItem(EMPTY));
    expect(onToggleCollapsed).not.toHaveBeenCalled();
    act(() => row(UNKNOWN).click());
    expect(document.activeElement).toBe(treeItem(UNKNOWN));
    expect(onToggleCollapsed).not.toHaveBeenCalled();
  });

  it("keeps data-file-tree-node on the row hit area and does not nest interactive buttons", () => {
    renderHarness();
    expect(row(README).parentElement).toBe(treeItem(README));
    expect(container.querySelector('[role="treeitem"] button')).toBeNull();
  });
});

describe("event isolation between parent and child rows", () => {
  it("clicking a child row opens only the child and focuses its treeitem", () => {
    const onOpenFile = vi.fn();
    const onToggleCollapsed = vi.fn();
    renderHarness({ onOpenFile, onToggleCollapsed });

    act(() => {
      row(NESTED).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });

    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(onOpenFile).toHaveBeenCalledWith(NESTED);
    expect(onToggleCollapsed).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(treeItem(NESTED));
  });

  it("assistive-technology click on the treeitem itself activates exactly once", () => {
    const onToggleCollapsed = vi.fn();
    const onOpenFile = vi.fn();
    renderHarness({ onOpenFile, onToggleCollapsed });

    act(() => {
      treeItem(NOTES).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });

    expect(onToggleCollapsed).toHaveBeenCalledTimes(1);
    expect(onToggleCollapsed).toHaveBeenCalledWith(NOTES);
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("context menu on a child row targets only the child", () => {
    const onOpenContextMenu = vi.fn();
    renderHarness({ onOpenContextMenu });

    act(() => {
      row(NESTED).dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
    });

    expect(onOpenContextMenu).toHaveBeenCalledTimes(1);
    expect(onOpenContextMenu.mock.calls[0]?.[1]).toMatchObject({ path: NESTED });
  });

  it("focus and keydown bubbling from a child row do not notify parent rows", () => {
    const onRowFocus = vi.fn();
    const onRowKeyDown = vi.fn();
    renderHarness({ onRowFocus, onRowKeyDown });

    act(() => {
      treeItem(NESTED).focus();
    });
    expect(onRowFocus).toHaveBeenCalledTimes(1);
    expect(onRowFocus).toHaveBeenCalledWith(NESTED);

    act(() => {
      treeItem(NESTED).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
    });
    expect(onRowKeyDown).toHaveBeenCalledTimes(1);
    expect(onRowKeyDown.mock.calls[0]?.[1]).toMatchObject({ path: NESTED });
  });
});
