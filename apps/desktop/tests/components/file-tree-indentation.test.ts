// @vitest-environment jsdom
/**
 * @file file-tree-indentation.test.ts
 * @description
 * 文件树层级缩进的几何契约（回归：展开目录后子文件图标反而比父文件夹图标靠左）。
 *
 * 锁住的行为：
 * 1. 同级文件夹图标与同级文件图标落在同一列（文件行 = 文件夹行缩进 + 22px 箭头槽）；
 * 2. 子层文件图标相对父文件夹图标严格右移 16px，且与同层文件夹图标同列；
 * 3. 展开目录渲染 1px 引导线，`left` 精确等于父文件夹折叠箭头中线；折叠目录不渲染；
 * 4. 改名（文件/文件夹）与目录内新建的 `InlineInput` 落在对应列上。
 *
 * jsdom 没有排版引擎，因此这里断言的是「样式契约」：`paddingLeft` 像素值 + `gap-1.5`
 * 类名。真实 Chromium 的 `getBoundingClientRect()` 实测覆盖排版实现（见 PR 描述）。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import {
  BASE_PADDING_LEFT_PX,
  CHEVRON_SLOT_OFFSET_PX,
  CHEVRON_WIDTH_PX,
  DEPTH_INDENT_PX,
  ROW_GAP_PX,
  ROW_WRAPPER_INSET_PX,
  FileTreeNodeView,
} from "../../src/components/FileTreePanel/FileTreeNodeView";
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

/** 期望的像素布局（独立于实现的算术推导，见文件头注释）。 */
const INSET = 6;
const BASE = 8;
const INDENT = 16;
const CHEVRON = 16;
const GAP = 6;
const SLOT = 22;

const IMG_DEPTH = 1;
const IMG_ROW_PADDING = BASE + IMG_DEPTH * INDENT; // 24
const IMG_ICON_COLUMN = IMG_ROW_PADDING + SLOT; // 46
const SIBLING_FILE_PADDING = BASE + IMG_DEPTH * INDENT + SLOT; // 46
const CHILD_FILE_PADDING = BASE + 2 * INDENT + SLOT; // 62
const IMG_CHEVRON_CENTER = INSET + IMG_ROW_PADDING + CHEVRON / 2; // 38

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

/** 节点的 treeitem 外层：`<div role="treeitem">[实际行][子 group]</div>`。 */
function nodeRoot(element: HTMLElement): HTMLElement {
  const rootElement = element.parentElement;
  if (!rootElement || rootElement.getAttribute("role") !== "treeitem") {
    throw new Error("node root is missing");
  }
  return rootElement;
}

function childrenContainer(element: HTMLElement): HTMLElement | null {
  const candidate = Array.from(nodeRoot(element).children).find(
    (child) => child.getAttribute("role") === "group",
  );
  return candidate instanceof HTMLElement ? candidate : null;
}

/** 该文件夹自己渲染的引导线（不含更深层文件夹的引导线）。 */
function guideOf(element: HTMLElement): HTMLElement | null {
  const container_ = childrenContainer(element);
  if (!container_) return null;
  const guide = Array.from(container_.children).find((child) =>
    child.hasAttribute("data-file-tree-guide"),
  );
  return guide instanceof HTMLElement ? guide : null;
}

/** 读出 React 写在 style 上的像素值（`paddingLeft` / `left`）。 */
function px(element: HTMLElement, property: "paddingLeft" | "left"): number {
  const raw = element.style[property];
  const value = Number.parseFloat(raw);
  if (Number.isNaN(value)) throw new Error(`missing ${property} on element: "${raw}"`);
  return value;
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

describe("file tree indentation constants", () => {
  it("keeps the exported layout constants in sync with the Tailwind classes", () => {
    // 任一项漂移都会让「同级同列」重新错位，因此常量本身就是契约。
    expect(ROW_WRAPPER_INSET_PX).toBe(INSET);
    expect(BASE_PADDING_LEFT_PX).toBe(BASE);
    expect(DEPTH_INDENT_PX).toBe(INDENT);
    expect(CHEVRON_WIDTH_PX).toBe(CHEVRON);
    expect(ROW_GAP_PX).toBe(GAP);
    expect(CHEVRON_SLOT_OFFSET_PX).toBe(SLOT);
  });
});

describe("file tree indentation columns", () => {
  it("puts a same-level file icon in the exact folder icon column", () => {
    render();

    const folderRow = row(IMG_PATH);
    const fileRow = row(SIBLING_FILE_PATH);

    const folderPaddingLeft = px(folderRow, "paddingLeft");
    const filePaddingLeft = px(fileRow, "paddingLeft");

    expect(folderPaddingLeft).toBe(IMG_ROW_PADDING);
    // 文件夹图标列 = 行缩进 + 箭头槽；文件行没有箭头，靠缩进本身补齐。
    expect(filePaddingLeft).toBe(folderPaddingLeft + SLOT);
    expect(filePaddingLeft).toBe(SIBLING_FILE_PADDING);
  });

  it("uses the same inline gap on file rows and folder rows", () => {
    render();

    // gap 不同会让图标↔文字距离不一致，同级文字左边缘无法对齐。
    expect(gaps(row(SIBLING_FILE_PATH))).toEqual(["gap-1.5"]);
    expect(gaps(row(IMG_PATH))).toEqual(["gap-1.5"]);
  });

  it("indents a child icon exactly 16px to the right of its parent folder icon", () => {
    render();

    const parentIconColumn = px(row(IMG_PATH), "paddingLeft") + SLOT;
    const childFilePadding = px(row(IMAGE_PATH), "paddingLeft");

    expect(childFilePadding - parentIconColumn).toBe(INDENT);
    expect(childFilePadding).toBe(CHILD_FILE_PADDING);
  });

  it("puts a child folder icon in the same column as its sibling file icon", () => {
    render();

    // 子文件夹箭头列 = 子层行缩进；图标列再右移一个箭头槽。
    const subFolderIconColumn = px(row(SUB_PATH), "paddingLeft") + SLOT;
    expect(subFolderIconColumn).toBe(px(row(IMAGE_PATH), "paddingLeft"));
    expect(px(row(NESTED_PATH), "paddingLeft")).toBe(subFolderIconColumn + INDENT);
  });
});

describe("file tree indent guides", () => {
  it("renders a guide centered on the parent chevron when the folder is expanded", () => {
    render();

    const guide = guideOf(row(IMG_PATH));
    expect(guide).not.toBeNull();
    expect(guide!.hasAttribute("data-file-tree-guide")).toBe(true);
    // `left` 相对子节点容器（= 行包装左缘），6px 行内凹 + 箭头列 + 箭头半宽。
    expect(px(guide!, "left")).toBe(IMG_CHEVRON_CENTER);
    expect(px(guide!, "left")).toBe(INSET + IMG_ROW_PADDING + CHEVRON / 2);
  });

  it("renders one guide per expanded folder, each at its own depth", () => {
    render();

    const rootGuide = guideOf(row(ROOT_PATH));
    expect(rootGuide).not.toBeNull();
    expect(px(rootGuide!, "left")).toBe(INSET + BASE + CHEVRON / 2);
    // 深层文件夹的引导线不能覆盖浅层：两者各在自己的子节点容器里。
    expect(px(guideOf(row(SUB_PATH))!, "left")).toBe(INSET + BASE + 2 * INDENT + CHEVRON / 2);
  });

  it("does not render a guide inside a collapsed folder", () => {
    render({ collapsedPaths: new Set([IMG_PATH]) });

    expect(treeItem(IMG_PATH).getAttribute("aria-expanded")).toBe("false");
    expect(childrenContainer(row(IMG_PATH))).toBeNull();
    expect(guideOf(row(IMG_PATH))).toBeNull();
    expect(container.querySelector(`[data-file-tree-node="${IMAGE_PATH}"]`)).toBeNull();
  });

  it("renders a guide for an expanded empty folder that is being created into", () => {
    render({
      editing: {
        mode: "create",
        workspace: { rootPath: ROOT_PATH, workspaceSession: 0 },
        parentPath: SUB_PATH,
        kind: "markdown",
        defaultName: "untitled",
      },
    });

    // 空目录默认没有子节点，但新建行本身就在子节点容器里，需要引导线承载层级。
    expect(guideOf(row(SUB_PATH))).not.toBeNull();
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
    // InlineInput 自己的一层 div 承载 paddingLeft，外面再包 6px 内凹的 px-1.5。
    const inlineInput = input!.parentElement!;
    expect(inlineInput.parentElement?.className).toContain("px-1.5");
    expect(px(inlineInput, "paddingLeft")).toBe(SIBLING_FILE_PADDING);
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
    expect(px(input!.parentElement!, "paddingLeft")).toBe(IMG_ICON_COLUMN);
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
    expect(inlineInput.parentElement?.className).toContain("px-1.5");
    expect(px(inlineInput, "paddingLeft")).toBe(CHILD_FILE_PADDING);
  });
});
