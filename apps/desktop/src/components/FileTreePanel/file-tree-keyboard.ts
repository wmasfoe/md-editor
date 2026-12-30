/**
 * @file file-tree-keyboard.ts
 * @description
 * 文件树键盘交互的纯逻辑：可见行展平（折叠目录的子树不可见）、方向键移动、
 * 平台快捷键解析（macOS：Return / Cmd+↓；Windows/Linux：Enter / F2）以及
 * 焦点失效后的回退候选。DOM 焦点与滚动由 `useFileTreeFocus` 负责。
 */
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import {
  desktopPathStyle,
  workspacePathContains,
  workspacePathIdentity,
  workspacePathParent,
  type WorkspacePathStyle,
} from "../../app/files/workspace-path";
import { isComposingKeyboardEvent, type OperatingSystem } from "../../lib/keyboard";
import { canExpandFileTreeNode } from "./utils";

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
  // Shift can participate in a native deletion or cut as well as a printable key.
  return /^.$/u.test(event.key) || event.key === "Backspace" || event.key === "Delete";
}

export interface VisibleFileTreeRow {
  readonly path: string;
  readonly parentPath: string | null;
  readonly isExpandable: boolean;
  readonly isExpanded: boolean;
}

/**
 * 按当前折叠集合展平树：只包含可见行，父目录折叠后子树整段不出现。
 *
 * 深度优先顺序与视觉行序一致，`parentPath` 用于方向键在父项和直属子项之间切换。
 */
export function collectVisibleFileTreeRows(
  root: MarkdownFileTreeNode,
  collapsedPaths: ReadonlySet<string>,
): VisibleFileTreeRow[] {
  const rows: VisibleFileTreeRow[] = [];

  const visit = (node: MarkdownFileTreeNode, parentPath: string | null): void => {
    const isExpandable = canExpandFileTreeNode(node);
    const isExpanded = isExpandable && !collapsedPaths.has(node.path);

    rows.push({
      path: node.path,
      parentPath,
      isExpandable,
      isExpanded,
    });

    if (!isExpanded) {
      return;
    }

    for (const child of node.children ?? []) {
      visit(child, node.path);
    }
  };

  visit(root, null);
  return rows;
}

export type FileTreeMoveDirection = "up" | "down" | "left" | "right" | "first" | "last";

export function indexVisibleFileTreeRows(
  rows: readonly VisibleFileTreeRow[],
): ReadonlyMap<string, number> {
  return new Map(rows.map((row, index) => [row.path, index]));
}

export type FileTreeNavigationResult =
  | { readonly kind: "focus"; readonly path: string }
  | { readonly kind: "expand"; readonly path: string }
  | { readonly kind: "collapse"; readonly path: string }
  | null;

/**
 * 把方向键意图落到树操作上：
 * - ↑/↓ 只在可见行之间移动，首末行不循环；
 * - → 可展开目录先展开，已展开则进首个子项（如存在）；叶子和已知空目录不动；
 * - ← 已展开目录先折叠，否则回父项；根行不动；
 * - Home/End 到首/末可见行。
 */
export function resolveFileTreeNavigation(
  rows: readonly VisibleFileTreeRow[],
  indexByPath: ReadonlyMap<string, number>,
  currentPath: string,
  direction: FileTreeMoveDirection,
): FileTreeNavigationResult {
  const index = indexByPath.get(currentPath);
  if (index === undefined) {
    return null;
  }

  if (direction === "first" || direction === "last") {
    const target = direction === "first" ? rows[0] : rows.at(-1);
    return target ? { kind: "focus", path: target.path } : null;
  }

  if (direction === "up" || direction === "down") {
    const target = rows[index + (direction === "up" ? -1 : 1)];
    return target ? { kind: "focus", path: target.path } : null;
  }

  const row = rows[index]!;
  if (direction === "right") {
    if (!row.isExpandable) {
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
  if (row.isExpanded) {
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
      return { action: "escape", preventDefault: false, ignoreRepeat: true };
    }
    if (input.key === " " || input.key === "Enter") {
      const rename = input.key === "Enter" && input.platform === "mac" && input.isRenamable;
      return { action: rename ? "rename" : "activate", preventDefault: true, ignoreRepeat: true };
    }
  }

  if (
    input.platform === "mac" &&
    input.key === "ArrowDown" &&
    input.metaKey &&
    !input.ctrlKey &&
    !input.altKey &&
    !input.shiftKey
  ) {
    return { action: "activate", preventDefault: true, ignoreRepeat: true };
  }
  if (input.platform !== "mac" && noModifiers && input.key === "F2") {
    return {
      action: input.isRenamable ? "rename" : "none",
      preventDefault: true,
      ignoreRepeat: true,
    };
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

export interface FileTreeFocusFallbackInput {
  readonly rows: readonly VisibleFileTreeRow[];
  readonly previousRows: readonly VisibleFileTreeRow[];
  readonly lostPath: string | null;
  readonly activeFilePath: string | null;
  readonly preferredPaths?: readonly string[];
  readonly pathStyle?: WorkspacePathStyle;
}

/** Focus can outlive a path spelling change. Preserve exact matches and reject case collisions. */
export function createFileTreeFocusLookup(paths: Iterable<string>, style: WorkspacePathStyle) {
  const exact = new Map<string, string>();
  for (const path of paths) exact.set(workspacePathIdentity(path, style), path);
  let folded: Map<string, string | null> | undefined;

  return (path: string): string | undefined => {
    const identity = workspacePathIdentity(path, style);
    const match = exact.get(identity);
    if (match !== undefined || style !== "windows") return match;

    if (!folded) {
      folded = new Map();
      for (const [key, actualPath] of exact) {
        const lower = key.toLowerCase();
        folded.set(lower, folded.has(lower) ? null : actualPath);
      }
    }
    return folded.get(identity.toLowerCase()) ?? undefined;
  };
}

export function findFileTreeAncestor(
  findPath: (path: string) => string | undefined,
  path: string | null,
  style: WorkspacePathStyle,
): string | null {
  for (let candidate = path; candidate;) {
    const match = findPath(candidate);
    if (match !== undefined) return match;
    const parent = workspacePathParent(candidate, style);
    if (parent === candidate) break;
    candidate = parent;
  }
  return null;
}

/**
 * 当前聚焦行不可见（折叠 / 刷新 / 删除 / 根目录切换）时的回退顺序：
 * 显式候选 → 同一行或最近可见父行 → 旧顺序里的下一可行行（跳过被删子树）→ 上一行 →
 * 当前可见文件 → 树首行。折叠场景因此总是回到最近可见父行。
 */
export function resolveFileTreeFocusFallback(input: FileTreeFocusFallbackInput): string | null {
  const style = input.pathStyle ?? desktopPathStyle();
  const findVisiblePath = createFileTreeFocusLookup(
    input.rows.map((row) => row.path),
    style,
  );

  for (const path of input.preferredPaths ?? []) {
    const match = findVisiblePath(path);
    if (match !== undefined) return match;
  }

  if (input.lostPath) {
    const ancestor = findFileTreeAncestor(findVisiblePath, input.lostPath, style);
    if (ancestor !== null) return ancestor;

    const findPreviousPath = createFileTreeFocusLookup(
      input.previousRows.map((row) => row.path),
      style,
    );
    const lostPath = findPreviousPath(input.lostPath);
    if (lostPath !== undefined) {
      const previousIndex = input.previousRows.findIndex((row) => row.path === lostPath);
      for (let index = previousIndex + 1; index < input.previousRows.length; index += 1) {
        const path = input.previousRows[index]!.path;
        if (workspacePathContains(path, lostPath, style)) continue;
        const match = findVisiblePath(path);
        if (match !== undefined) return match;
      }
      for (let index = previousIndex - 1; index >= 0; index -= 1) {
        const match = findVisiblePath(input.previousRows[index]!.path);
        if (match !== undefined) return match;
      }
    }
  }

  const active = input.activeFilePath ? findVisiblePath(input.activeFilePath) : undefined;
  return active ?? input.rows[0]?.path ?? null;
}

/**
 * 删除节点后的焦点候选：优先旧顺序中该节点子树之后的下一可见行，
 * 其次上一行、父行，最后让通用回退接管。
 */
export function resolveFocusCandidatesAfterRemoval(
  previousRows: readonly VisibleFileTreeRow[],
  removedPath: string,
  style = desktopPathStyle(),
): readonly string[] {
  const removed = workspacePathIdentity(removedPath, style);
  const index = previousRows.findIndex((row) => workspacePathIdentity(row.path, style) === removed);
  if (index < 0) {
    return [];
  }

  const candidates: string[] = [];
  const ancestors: string[] = [];
  for (let next = index + 1; next < previousRows.length; next += 1) {
    const path = previousRows[next]!.path;
    if (!workspacePathContains(path, removed, style)) {
      candidates.push(path);
    }
  }
  for (let previous = index - 1; previous >= 0; previous -= 1) {
    const path = previousRows[previous]!.path;
    if (workspacePathContains(removed, path, style)) ancestors.push(path);
    else candidates.push(path);
  }
  return [...candidates, ...ancestors];
}
