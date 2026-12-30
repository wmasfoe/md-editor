// @vitest-environment jsdom
/** 固定同级图标列和行内编辑对齐，实际排版交由浏览器测试。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { FileTreeNodeView } from "../../src/components/FileTreePanel/FileTreeNodeView";
import type { EditingState } from "../../src/components/FileTreePanel/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT_PATH = "/md";
const IMG_PATH = "/md/img";
const IMAGE_PATH = "/md/img/image.png";
const SUB_PATH = "/md/img/sub";
const NESTED_PATH = "/md/img/sub/nested.md";
const SIBLING_FILE_PATH = "/md/001test.md";

/**
 * 与缺陷现场一致的最小树：
 * ```
 * md/                      (depth 0)
 *   img/                   (depth 1)
 *     image.png            (depth 2)
 *     sub/                 (depth 2)
 *       nested.md          (depth 3)
 *   001test.md             (depth 1)
 * ```
 */
const tree: MarkdownFileTreeNode = {
  kind: "directory",
  name: "md",
  path: ROOT_PATH,
  children: [
    {
      kind: "directory",
      name: "img",
      path: IMG_PATH,
      children: [
        { kind: "asset", name: "image.png", path: IMAGE_PATH },
        {
          kind: "directory",
          name: "sub",
          path: SUB_PATH,
          children: [{ kind: "markdown", name: "nested.md", path: NESTED_PATH }],
        },
      ],
    },
    { kind: "markdown", name: "001test.md", path: SIBLING_FILE_PATH },
  ],
};

const INDENT = 16;
const SLOT = 21; // 15px 箭头 + 6px 间距
const FIRST_FOLDER_PADDING = 6;
const FIRST_ICON_PADDING = FIRST_FOLDER_PADDING + SLOT;
const SECOND_ICON_PADDING = FIRST_ICON_PADDING + INDENT;

let container: HTMLDivElement;
let root: Root;

function render(
  options: {
    readonly collapsedPaths?: ReadonlySet<string>;
    readonly editing?: EditingState | null;
  } = {},
): void {
  act(() =>
    root.render(
      createElement(FileTreeNodeView, {
        node: tree,
        activeFilePath: null,
        collapsedPaths: options.collapsedPaths ?? new Set<string>(),
        editing: options.editing ?? null,
        dragState: null,
        isWorkspaceRoot: true,
        onToggleCollapsed: vi.fn(),
        onOpenFile: vi.fn(),
        onOpenAsset: vi.fn(),
        onOpenContextMenu: vi.fn(),
        onCommitEdit: vi.fn(),
        onCancelEdit: vi.fn(),
        registerRow: vi.fn(),
        onRowFocus: vi.fn(),
        onRowKeyDown: vi.fn(),
      }),
    ),
  );
}

function row(path: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-file-tree-node="${path}"]`);
  if (!element) throw new Error(`missing row: ${path}`);
  return element;
}

function treeItem(path: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-file-tree-item="${path}"]`);
  if (!element) throw new Error(`missing treeitem: ${path}`);
  return element;
}

function padding(element: HTMLElement): number {
  return Number.parseFloat(element.style.paddingInlineStart);
}

function gaps(element: HTMLElement): readonly string[] {
  return element.className.split(/\s+/).filter((name) => name.startsWith("gap-"));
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

describe("file tree indentation columns", () => {
  it("puts a same-level file icon in the exact folder icon column", () => {
    render();

    const folderRow = row(IMG_PATH);
    const fileRow = row(SIBLING_FILE_PATH);

    const folderPaddingLeft = padding(folderRow);
    const filePaddingLeft = padding(fileRow);

    expect(folderPaddingLeft).toBe(FIRST_FOLDER_PADDING);
    // 文件夹图标列 = 行缩进 + 箭头槽；文件行没有箭头，靠缩进本身补齐。
    expect(filePaddingLeft).toBe(folderPaddingLeft + SLOT);
    expect(filePaddingLeft).toBe(FIRST_ICON_PADDING);
  });

  it("uses the same inline gap on file rows and folder rows", () => {
    render();

    // gap 不同会让图标↔文字距离不一致，同级文字左边缘无法对齐。
    expect(gaps(row(SIBLING_FILE_PATH))).toEqual(["gap-1.5"]);
    expect(gaps(row(IMG_PATH))).toEqual(["gap-1.5"]);
  });

  it("indents a child icon exactly 16px to the right of its parent folder icon", () => {
    render();

    const parentIconColumn = padding(row(IMG_PATH)) + SLOT;
    const childFilePadding = padding(row(IMAGE_PATH));

    expect(childFilePadding - parentIconColumn).toBe(INDENT);
    expect(childFilePadding).toBe(SECOND_ICON_PADDING);
  });

  it("puts a child folder icon in the same column as its sibling file icon", () => {
    render();

    // 子文件夹箭头列 = 子层行缩进；图标列再右移一个箭头槽。
    const subFolderIconColumn = padding(row(SUB_PATH)) + SLOT;
    expect(subFolderIconColumn).toBe(padding(row(IMAGE_PATH)));
    expect(padding(row(NESTED_PATH))).toBe(subFolderIconColumn + INDENT);
  });
});

describe("工作区标题行", () => {
  it("显示真实根名称及右侧箭头，子树展开时无引导线", () => {
    render();

    const header = row(ROOT_PATH);
    expect(header.hasAttribute("data-file-tree-root-row")).toBe(true);
    expect(header.firstElementChild?.textContent).toBe("md");
    expect(header.querySelectorAll("svg")).toHaveLength(1);
    expect(header.lastElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(padding(header)).toBe(8);
    expect(header.firstElementChild?.className).toContain("truncate");
    expect(treeItem(ROOT_PATH).getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("[data-file-tree-guide]")).toBeNull();
  });

  it("保留折叠目录行，卸载其子树", () => {
    render({ collapsedPaths: new Set([IMG_PATH]) });

    expect(treeItem(IMG_PATH).getAttribute("aria-expanded")).toBe("false");
    expect(treeItem(IMG_PATH).querySelector('[role="group"]')).toBeNull();
    expect(container.querySelector(`[data-file-tree-node="${IMAGE_PATH}"]`)).toBeNull();
  });
});

describe("file tree inline editors", () => {
  it("aligns a renamed file input with the file icon column", () => {
    render({
      editing: {
        mode: "rename",
        workspace: { rootPath: ROOT_PATH, workspaceSession: 0 },
        node: { kind: "markdown", name: "001test.md", path: SIBLING_FILE_PATH },
      },
    });

    const input = container.querySelector<HTMLElement>('input[type="text"]');
    expect(input).not.toBeNull();
    // InlineInput 自己的一层 div 承载 padding-inline-start，外层与普通树行共享 10px 内凹。
    const inlineInput = input!.parentElement!;
    expect(inlineInput.parentElement?.className).toContain("px-2.5");
    expect(padding(inlineInput)).toBe(FIRST_ICON_PADDING);
  });

  it("aligns a renamed folder input with the folder icon column", () => {
    render({
      editing: {
        mode: "rename",
        workspace: { rootPath: ROOT_PATH, workspaceSession: 0 },
        node: { kind: "directory", name: "img", path: IMG_PATH },
      },
    });

    const input = container.querySelector<HTMLElement>('input[type="text"]');
    expect(input).not.toBeNull();
    // 改名输入框代替整行内容，因此要从箭头列右移一个箭头槽补到图标列。
    expect(padding(input!.parentElement!)).toBe(FIRST_ICON_PADDING);
  });

  it("aligns the create-inside input with the child icon column", () => {
    render({
      editing: {
        mode: "create",
        workspace: { rootPath: ROOT_PATH, workspaceSession: 0 },
        parentPath: IMG_PATH,
        kind: "markdown",
        defaultName: "untitled",
      },
    });

    const inputs = container.querySelectorAll<HTMLElement>('input[type="text"]');
    expect(inputs).toHaveLength(1);
    const inlineInput = inputs[0]!.parentElement!;
    expect(inlineInput.parentElement?.className).toContain("px-2.5");
    expect(padding(inlineInput)).toBe(SECOND_ICON_PADDING);
  });
});
