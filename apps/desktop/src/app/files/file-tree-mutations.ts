import type { FileTreeMutationResult, MarkdownFileTreeNode } from "@md-editor/file-system";
import { basename, isSameOrChildPath } from "@md-editor/file-system";
import type { OpenedAsset } from "../../types";

export type OpenDocumentMutation =
  | {
      readonly kind: "none";
    }
  | {
      readonly kind: "move";
      readonly filePath: string;
    }
  | {
      readonly kind: "close";
    };

/** 资源预览随文件树变更的结果：形状与 {@link OpenDocumentMutation} 对称。 */
export type OpenAssetMutation =
  | {
      readonly kind: "none";
    }
  | {
      readonly kind: "move";
      readonly asset: OpenedAsset;
    }
  | {
      readonly kind: "close";
    };

/**
 * 一次文件树变更对某个已打开路径的重定位结果。
 *
 * 文档与资源预览共用这一条路径规则：`none` = 与本次变更无关；
 * `removed` = 路径本身被删除；`relocated` = 跟随到新路径。
 */
type PathRelocation =
  | { readonly kind: "none" }
  | { readonly kind: "removed" }
  | { readonly kind: "relocated"; readonly path: string };

/** Look up the exact tree member, including descendants hidden by the UI. */
export function findFileTreeNode(
  root: MarkdownFileTreeNode,
  path: string,
): MarkdownFileTreeNode | null {
  if (root.path === path) return root;
  for (const child of root.children ?? []) {
    const node = findFileTreeNode(child, path);
    if (node) return node;
  }
  return null;
}

/** Use actual ancestry from the tree so exact lookup does not normalize a search result alias. */
export function findFileTreeAncestors(
  root: MarkdownFileTreeNode,
  path: string,
): readonly string[] | null {
  if (root.path === path) return [];
  for (const child of root.children ?? []) {
    const ancestors = findFileTreeAncestors(child, path);
    if (ancestors) return [root.path, ...ancestors];
  }
  return null;
}

function relocatePathAfterMutation(
  currentPath: string,
  result: FileTreeMutationResult,
  previousPath?: string,
): PathRelocation {
  if (!previousPath || !isSameOrChildPath(currentPath, previousPath)) {
    return { kind: "none" };
  }

  if (!result.affectedPath) {
    return { kind: "removed" };
  }

  // 改名/移动返回被变更项的新根路径。如果打开路径位于该根之下（例如父目录被改名），
  // 保留它相对根的原始后缀，与 `recentFilesStore.move` 的前缀替换规则一致。
  const path =
    currentPath === previousPath
      ? result.affectedPath
      : `${result.affectedPath}${currentPath.slice(previousPath.length)}`;

  return { kind: "relocated", path };
}

/** 按广度优先顺序枚举目录树中的 Markdown 文件路径，与首篇定位顺序一致。 */
export function* iterateMarkdownPaths(node: MarkdownFileTreeNode): Generator<string> {
  let currentLevel: readonly MarkdownFileTreeNode[] = [node];

  while (currentLevel.length > 0) {
    for (const candidate of currentLevel) {
      if (candidate.kind === "markdown") {
        yield candidate.path;
      }
    }

    currentLevel = currentLevel.flatMap((candidate) =>
      candidate.kind === "directory" ? (candidate.children ?? []) : [],
    );
  }
}

export function findFirstMarkdownPath(node: MarkdownFileTreeNode): string | null {
  return iterateMarkdownPaths(node).next().value ?? null;
}

export function resolveOpenDocumentMutation(
  currentFilePath: string | null,
  result: FileTreeMutationResult,
  previousPath?: string,
): OpenDocumentMutation {
  if (!currentFilePath) {
    return { kind: "none" };
  }

  const relocation = relocatePathAfterMutation(currentFilePath, result, previousPath);
  if (relocation.kind === "none") {
    return { kind: "none" };
  }

  return relocation.kind === "removed"
    ? { kind: "close" }
    : { kind: "move", filePath: relocation.path };
}

/**
 * 资源预览（图片）如何跟随一次文件树变更。
 *
 * 与打开文档同一套语义：命中改名/移动时按前缀替换跟到新路径并同步显示名，
 * 命中删除时关闭预览（旧路径已不存在，留着只会是坏图），未命中则完全不动。
 */
export function resolveOpenAssetMutation(
  currentAsset: OpenedAsset | null,
  result: FileTreeMutationResult,
  previousPath?: string,
): OpenAssetMutation {
  if (!currentAsset) {
    return { kind: "none" };
  }

  const relocation = relocatePathAfterMutation(currentAsset.path, result, previousPath);
  if (relocation.kind === "none") {
    return { kind: "none" };
  }

  if (relocation.kind === "removed") {
    return { kind: "close" };
  }

  // 显示名取新路径的文件名：被预览文件自己改名时标题随之更新，父目录改名时名字不变。
  return { kind: "move", asset: { path: relocation.path, name: basename(relocation.path) } };
}
