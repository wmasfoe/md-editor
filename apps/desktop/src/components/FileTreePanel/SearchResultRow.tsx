import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { cx } from "../../lib/cx";
import { FileKindIcon } from "./FileKindIcon";
import { relativePathFromRoot } from "@md-editor/file-system";
import type { SearchResultNode } from "./types";

export interface SearchResultRowProps {
  readonly node: SearchResultNode;
  readonly rootPath: string;
  readonly activeFilePath: string | null;
  readonly onOpenFile: (filePath: string) => void;
  readonly onOpenAsset: (node: MarkdownFileTreeNode) => void;
  readonly onOpenContextMenu: (
    event: React.MouseEvent<HTMLButtonElement>,
    node: MarkdownFileTreeNode,
  ) => void;
}

export function SearchResultRow({
  node,
  rootPath,
  activeFilePath,
  onOpenFile,
  onOpenAsset,
  onOpenContextMenu,
}: SearchResultRowProps) {
  const isMarkdown = node.kind === "markdown";
  const relativePath = relativePathFromRoot(rootPath, node.path);
  const isActive = node.path === activeFilePath;

  return (
    <div className="relative px-1.5 pb-0.5">
      <button
        type="button"
        className={cx(
          // 背景只由互斥的状态分支给出（base 不带 `bg-*`）：无条件 `bg-transparent` 会压过无伪类的
          // 条件背景，当前命中行就拿不到 `--theme-primary-soft` 底胶囊（只读体检 #2）。
          "group relative flex min-h-9 w-full min-w-0 select-none items-center gap-2 rounded-lg border-0 px-2.5 py-1.5 text-left text-[13px] leading-[1.3] transition-colors duration-120 ease-out focus-visible:outline-none",
          isActive
            ? "bg-[var(--theme-primary-soft)] text-[var(--sidebar-accent-ink,var(--theme-primary))] focus-visible:bg-[var(--theme-control-hover)] focus-visible:text-[var(--theme-title)]"
            : "bg-transparent text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:bg-[var(--theme-control-hover)] focus-visible:text-[var(--theme-title)]",
        )}
        title={node.path}
        onClick={() => (isMarkdown ? onOpenFile(node.path) : onOpenAsset(node))}
        onContextMenu={(event) => onOpenContextMenu(event, node)}
      >
        <FileKindIcon kind={node.kind} name={node.name} isActive={isActive} />
        <span className="min-w-0 flex-1">
          <span
            className={cx(
              "block truncate font-medium",
              isActive
                ? "text-[var(--sidebar-accent-ink,var(--theme-primary))]"
                : "text-[var(--theme-title)]",
            )}
          >
            {node.name}
          </span>
          <span className="block truncate text-[11px] font-normal text-[var(--theme-control-subtle)]">
            {relativePath}
          </span>
        </span>
      </button>
    </div>
  );
}
