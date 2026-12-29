import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import type { SearchResultNode } from "./types";

/** 缺失 children 表示子项未知，只有显式空数组才代表已知空目录。 */
export function canExpandFileTreeNode(node: MarkdownFileTreeNode): boolean {
  return node.kind === "directory" && node.children?.length !== 0;
}

export function normalizeSearchQuery(query: string): string {
  return query.trim().toLowerCase();
}

export function collectSearchResults(
  root: MarkdownFileTreeNode,
  normalizedQuery: string,
): readonly SearchResultNode[] {
  const results: SearchResultNode[] = [];

  const visit = (node: MarkdownFileTreeNode) => {
    if (isSearchResultNode(node)) {
      const haystack = `${node.name}\n${node.path}`.toLowerCase();
      if (haystack.includes(normalizedQuery)) {
        results.push(node);
      }
      return;
    }
    node.children?.forEach(visit);
  };

  visit(root);
  return results;
}

export function isSearchResultNode(node: MarkdownFileTreeNode): node is SearchResultNode {
  return node.kind === "markdown" || node.kind === "asset";
}
