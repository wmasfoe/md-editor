/**
 * @file file-tree-keyboard.ts
 * @description
 * 文件树键盘交互的纯逻辑：可见行展平（折叠目录的子树不可见）、方向键移动、
 * 平台快捷键解析（macOS：Return / Cmd+↓；Windows/Linux：Enter / F2）以及
 * 焦点失效后的回退候选。DOM 焦点与滚动由 `useFileTreeFocus` 负责。
 */
import { dirname, isSameOrChildPath, type MarkdownFileTreeNode } from "@md-editor/file-system";
import { isComposingKeyboardEvent, type OperatingSystem } from "../../lib/keyboard";

/** WebKit can apply editing defaults to a retained editor selection behind a focused control. */
export function isUnmodifiedEditingDefault(event: KeyboardEvent): boolean {
  if (
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.getModifierState("AltGraph") ||
    isComposingKeyboardEvent(event)
  ) {
    return false;
  }
  return (
    /^.$/u.test(event.key) ||
    (!event.shiftKey && (event.key === "Backspace" || event.key === "Delete"))
  );
}

export interface VisibleFileTreeRow {
  readonly node: MarkdownFileTreeNode;
  readonly path: string;
  readonly parentPath: string | null;
  readonly depth: number;
  readonly isDirectory: boolean;
  readonly hasChildren: boolean;
  readonly isExpanded: boolean;
  readonly isRenamable: boolean;
}

/**
 * 按当前折叠集合展平树：只包含可见行，父目录折叠后子树整段不出现。
 *
 * 深度优先顺序与视觉行序一致；`parentPath` 用于方向键左右回退到父行，
 * `isRenamable` 由根路径决定（工作区根目录不可改名，其余沿用现有能力）。
 */
export function collectVisibleFileTreeRows(
  root: MarkdownFileTreeNode,
  collapsedPaths: ReadonlySet<string>,
  rootPath: string,
): VisibleFileTreeRow[] {
  const rows: VisibleFileTreeRow[] = [];

  const visit = (node: MarkdownFileTreeNode, parentPath: string | null, depth: number): void => {
    const isDirectory = node.kind === "directory";
    const children = node.children ?? [];
    const hasChildren = isDirectory && children.length > 0;
    const isExpanded = isDirectory && !collapsedPaths.has(node.path);

    rows.push({
      node,
      path: node.path,
      parentPath,
      depth,
      isDirectory,
      hasChildren,
      isExpanded,
      isRenamable: node.path !== rootPath,
    });

    if (!isDirectory || !isExpanded) {
      return;
    }

    for (const child of children) {
      visit(child, node.path, depth + 1);
    }
  };

  visit(root, null, 0);
  return rows;
}

export type FileTreeMoveDirection = "up" | "down" | "left" | "right" | "first" | "last";

export type FileTreeNavigationResult =
  | { readonly kind: "focus"; readonly path: string }
  | { readonly kind: "expand"; readonly path: string }
  | { readonly kind: "collapse"; readonly path: string }
  | null;

/**
 * 把方向键意图落到树操作上：
 * - ↑/↓ 只在可见行之间移动，首末行不循环；
 * - → 折叠目录先展开，已展开则进首个子项；叶子/无子项不动；
 * - ← 已展开目录先折叠，否则回父项；根行不动；
 * - Home/End 到首/末可见行。
 */
export function resolveFileTreeNavigation(
  rows: readonly VisibleFileTreeRow[],
  currentPath: string,
  direction: FileTreeMoveDirection,
): FileTreeNavigationResult {
  const index = rows.findIndex((row) => row.path === currentPath);
  if (index < 0) {
    return null;
  }

  if (direction === "first") {
    const first = rows[0];
    return first ? { kind: "focus", path: first.path } : null;
  }
  if (direction === "last") {
    const last = rows.at(-1);
    return last ? { kind: "focus", path: last.path } : null;
  }

  const row = rows[index]!;

  if (direction === "up") {
    const previous = rows[index - 1];
    return previous ? { kind: "focus", path: previous.path } : null;
  }

  if (direction === "down") {
    const next = rows[index + 1];
    return next ? { kind: "focus", path: next.path } : null;
  }

  if (direction === "right") {
    if (!row.isDirectory || !row.hasChildren) {
      return null;
    }
    if (!row.isExpanded) {
      return { kind: "expand", path: row.path };
    }
    const firstChild = rows[index + 1];
    return firstChild && firstChild.parentPath === row.path
      ? { kind: "focus", path: firstChild.path }
      : null;
  }

  // left
  if (row.isDirectory && row.hasChildren && row.isExpanded) {
    return { kind: "collapse", path: row.path };
  }
  return row.parentPath ? { kind: "focus", path: row.parentPath } : null;
}

export interface FileTreeRowKeyInput {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly platform: OperatingSystem;
  readonly isRenamable: boolean;
}

export type FileTreeRowKeyAction = "move" | "rename" | "activate" | "escape" | "none";

export interface FileTreeRowKeyResolution {
  readonly action: FileTreeRowKeyAction;
  readonly direction?: FileTreeMoveDirection;
  readonly preventDefault: boolean;
  /** 改名/激活等一次性动作：长按重复事件只吞掉默认行为，不再重复执行。 */
  readonly ignoreRepeat: boolean;
}

/**
 * 树行键盘约定（只在树行自身聚焦时调用；输入框/菜单/IME 由调用方先行避让）：
 * - 方向键 / Home / End：无修饰键才移动，避免抢占系统与读屏组合键；
 * - Space：无修饰键默认激活（打开文件或切换目录）；
 * - macOS：无修饰 Return 改名（不可改名行则默认激活），Cmd+↓ 打开；
 * - Windows/Linux：Enter 默认激活，F2 改名。
 *
 * 所有平台键位都精确匹配修饰键，不匹配字符键，避免把快捷键误送进正文。
 */
export function resolveFileTreeRowKey(input: FileTreeRowKeyInput): FileTreeRowKeyResolution | null {
  if (input.isComposing) {
    return null;
  }

  const noModifiers = !input.metaKey && !input.ctrlKey && !input.altKey && !input.shiftKey;

  if (noModifiers) {
    const direction = resolveMoveDirection(input.key);
    if (direction) {
      return { action: "move", direction, preventDefault: true, ignoreRepeat: false };
    }
    if (input.key === "Escape") {
      return { action: "escape", preventDefault: false, ignoreRepeat: false };
    }
    if (input.key === " ") {
      return { action: "activate", preventDefault: true, ignoreRepeat: true };
    }
  }

  if (input.platform === "mac") {
    if (noModifiers && input.key === "Enter") {
      return input.isRenamable
        ? { action: "rename", preventDefault: true, ignoreRepeat: true }
        : { action: "activate", preventDefault: true, ignoreRepeat: true };
    }
    if (
      input.key === "ArrowDown" &&
      input.metaKey &&
      !input.ctrlKey &&
      !input.altKey &&
      !input.shiftKey
    ) {
      return { action: "activate", preventDefault: true, ignoreRepeat: true };
    }
    return null;
  }

  if (noModifiers && input.key === "Enter") {
    return { action: "activate", preventDefault: true, ignoreRepeat: true };
  }
  if (noModifiers && input.key === "F2") {
    return input.isRenamable
      ? { action: "rename", preventDefault: true, ignoreRepeat: true }
      : { action: "none", preventDefault: true, ignoreRepeat: true };
  }
  return null;
}

function resolveMoveDirection(key: string): FileTreeMoveDirection | null {
  switch (key) {
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    case "Home":
      return "first";
    case "End":
      return "last";
    default:
      return null;
  }
}

/** 首次进入文件树：优先当前可见文件，否则根行（可见行首行）。 */
export function resolveInitialFileTreeTabPath(
  rows: readonly VisibleFileTreeRow[],
  activeFilePath: string | null,
): string | null {
  if (activeFilePath && rows.some((row) => row.path === activeFilePath)) {
    return activeFilePath;
  }
  return rows[0]?.path ?? null;
}

/** 在树中按路径查找节点（含已折叠分支）；找不到返回 null。 */
export function findFileTreeNode(
  root: MarkdownFileTreeNode,
  path: string,
): MarkdownFileTreeNode | null {
  if (root.path === path) {
    return root;
  }
  for (const child of root.children ?? []) {
    const found = findFileTreeNode(child, path);
    if (found) {
      return found;
    }
  }
  return null;
}

export interface FileTreeFocusFallbackInput {
  readonly rows: readonly VisibleFileTreeRow[];
  readonly previousRows: readonly VisibleFileTreeRow[];
  readonly lostPath: string | null;
  readonly activeFilePath: string | null;
  readonly preferredPaths?: readonly string[];
}

/**
 * 当前聚焦行不可见（折叠 / 刷新 / 删除 / 根目录切换）时的回退顺序：
 * 显式候选 → 最近可见父行 → 旧顺序里的下一可行行（跳过被删子树）→ 上一行 →
 * 当前可见文件 → 树首行。折叠场景因此总是回到最近可见父行。
 */
export function resolveFileTreeFocusFallback(input: FileTreeFocusFallbackInput): string | null {
  const visible = new Set(input.rows.map((row) => row.path));

  for (const path of input.preferredPaths ?? []) {
    if (visible.has(path)) {
      return path;
    }
  }

  let ancestorSource = input.lostPath;
  while (ancestorSource) {
    const parent = dirname(ancestorSource);
    if (!parent || parent === ancestorSource) {
      break;
    }
    if (visible.has(parent)) {
      return parent;
    }
    ancestorSource = parent;
  }

  if (input.lostPath) {
    const previousIndex = input.previousRows.findIndex((row) => row.path === input.lostPath);
    if (previousIndex >= 0) {
      for (let index = previousIndex + 1; index < input.previousRows.length; index += 1) {
        const path = input.previousRows[index]!.path;
        if (isSameOrChildPath(path, input.lostPath)) {
          continue;
        }
        if (visible.has(path)) {
          return path;
        }
      }
      for (let index = previousIndex - 1; index >= 0; index -= 1) {
        const path = input.previousRows[index]!.path;
        if (visible.has(path)) {
          return path;
        }
      }
    }
  }

  if (input.activeFilePath && visible.has(input.activeFilePath)) {
    return input.activeFilePath;
  }
  return input.rows[0]?.path ?? null;
}

/**
 * 删除节点后的焦点候选：优先旧顺序中该节点子树之后的下一可见行，
 * 其次上一行、父行，最后让通用回退接管。
 */
export function resolveFocusCandidatesAfterRemoval(
  previousRows: readonly VisibleFileTreeRow[],
  removedPath: string,
): readonly string[] {
  const index = previousRows.findIndex((row) => row.path === removedPath);
  if (index < 0) {
    return [];
  }

  const candidates: string[] = [];
  for (let next = index + 1; next < previousRows.length; next += 1) {
    const path = previousRows[next]!.path;
    if (!isSameOrChildPath(path, removedPath)) {
      candidates.push(path);
    }
  }
  for (let previous = index - 1; previous >= 0; previous -= 1) {
    candidates.push(previousRows[previous]!.path);
  }
  const parent = dirname(removedPath);
  if (parent && parent !== removedPath) {
    candidates.push(parent);
  }
  return candidates;
}
