import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { useTranslation } from "@md-editor/i18n";
import { cx } from "../../lib/cx";
import { FileKindIcon } from "./FileKindIcon";
import { UnsavedMarker } from "./FileTreeNodeView";
import { relativePathFromRoot } from "@md-editor/file-system";
import type { SearchResultNode } from "./types";

export interface SearchResultRowProps {
  readonly node: SearchResultNode;
  readonly rootPath: string;
  readonly activeFilePath: string | null;
  /** 未保存的 Markdown 路径（与文件树同一份语义）；为空表示没有未保存文档。 */
  readonly unsavedFilePath?: string | null;
  readonly onOpenFile: (filePath: string) => void;
  readonly onOpenAsset: (node: MarkdownFileTreeNode) => void;
  readonly onOpenContextMenu: (event: React.MouseEvent, node: MarkdownFileTreeNode) => void;
}

export function SearchResultRow({
  node,
  rootPath,
  activeFilePath,
  unsavedFilePath = null,
  onOpenFile,
  onOpenAsset,
  onOpenContextMenu,
}: SearchResultRowProps) {
  const { t } = useTranslation();
  const isMarkdown = node.kind === "markdown";
  const relativePath = relativePathFromRoot(rootPath, node.path);
  const isActive = node.path === activeFilePath;
  // 与文件树同一套身份判定与同一份快照事实：只有活动 Markdown 文档脏了才标记。
  const isUnsaved = isMarkdown && unsavedFilePath !== null && node.path === unsavedFilePath;

  return (
    <div className="relative px-1.5 pb-0.5">
      <button
        type="button"
        className={cx(
          "group relative flex min-h-9 w-full min-w-0 select-none items-center gap-2 rounded-lg border-0 bg-transparent pl-2.5 pr-2 py-1.5 text-left text-[13px] leading-[1.3] transition-colors duration-120 ease-out focus-visible:outline-none",
          isActive
            ? "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]"
            : "text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:bg-[var(--theme-control-hover)] focus-visible:text-[var(--theme-title)]",
        )}
        title={isUnsaved ? `${node.path} · ${t("fileTree.unsaved")}` : node.path}
        onClick={() => (isMarkdown ? onOpenFile(node.path) : onOpenAsset(node))}
        onContextMenu={(event) => onOpenContextMenu(event, node)}
      >
        <FileKindIcon kind={node.kind} name={node.name} isActive={isActive} />
        <span className="min-w-0 flex-1">
          <span
            className={cx(
              "block truncate font-medium",
              isActive ? "text-[var(--theme-primary)]" : "text-[var(--theme-title)]",
            )}
          >
            {node.name}
          </span>
          <span className="block truncate text-[11px] font-normal text-[var(--theme-control-subtle)]">
            {relativePath}
          </span>
        </span>
        {isMarkdown ? <UnsavedMarker isUnsaved={isUnsaved} /> : null}
      </button>
    </div>
  );
}
