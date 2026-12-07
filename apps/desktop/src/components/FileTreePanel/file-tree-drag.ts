/**
 * @file file-tree-drag.ts
 * @module apps/desktop/components/FileTreePanel/file-tree-drag
 * @description
 * 文件树拖拽的纯逻辑：位移阈值、放置目标解析与拒绝原因。
 *
 * 这里不碰 DOM、计时器与 store：指针命中、悬停展开与原生移动分别在
 * `useFileTreeDrag` 与 `FileTreePanel`。拖拽只移动、不改名，
 * 因此「放到哪」唯一要回答的是目标父目录。
 */

import {
  dirname,
  isSameOrChildPath,
  isSamePath,
  type MarkdownFileTreeNode,
  type MarkdownFolder,
} from "@md-editor/file-system";

/** 指针位移超过该值才进入拖拽态，避免点击/双击被误判成拖动。 */
export const DRAG_START_THRESHOLD_PX = 4;

/** 拖动悬停在文件夹行上多久后自动展开它。 */
export const DRAG_HOVER_EXPAND_MS = 500;

/** 放置被拒绝的原因，界面据此给出内联提示。 */
export type FileTreeDropRejection =
  "self" | "subtree" | "not-folder" | "same-folder" | "name-conflict";

export type FileTreeDropResolution =
  | { readonly kind: "drop"; readonly parentPath: string }
  | { readonly kind: "reject"; readonly reason: FileTreeDropRejection };

export interface FileTreeDropInput {
  readonly folder: MarkdownFolder;
  readonly dragged: MarkdownFileTreeNode;
  /** 指针命中的行；`null` 表示命中工作区根/空白区，即「移到根」。 */
  readonly target: MarkdownFileTreeNode | null;
}

/**
 * 解析一次放置：返回目标父目录，或说明为什么这里不能放。
 *
 * 目标父目录只由命中的行决定：文件夹行 → 它自己；根/空白区 → 工作区根；
 * 文件行不是放置目标（拖到文件上语义含糊，宁可拒绝也不猜）。
 */
export function resolveFileTreeDrop(input: FileTreeDropInput): FileTreeDropResolution {
  const { target } = input;
  if (target && target.kind !== "directory") {
    return { kind: "reject", reason: "not-folder" };
  }

  const parentPath = target ? target.path : input.folder.rootPath;

  if (isSamePath(parentPath, input.dragged.path)) {
    return { kind: "reject", reason: "self" };
  }

  // 目标在自身子树内：继续放行会把文件夹拖进它自己。
  if (isSameOrChildPath(parentPath, input.dragged.path)) {
    return { kind: "reject", reason: "subtree" };
  }

  // 放回原目录不是移动，交给界面当作取消而不是错误。
  if (isSamePath(dirname(input.dragged.path), parentPath)) {
    return { kind: "reject", reason: "same-folder" };
  }

  // 只做精确同名预判；大小写不敏感平台上的同名别名冲突由原生层拒绝。
  const siblings = target ? (target.children ?? []) : (input.folder.tree.children ?? []);
  if (siblings.some((child) => child.name === input.dragged.name)) {
    return { kind: "reject", reason: "name-conflict" };
  }

  return { kind: "drop", parentPath };
}
