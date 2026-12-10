import { ChevronRightIcon, PlusIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { cx } from "../../lib/cx";
import { FileKindIcon } from "./FileKindIcon";
import { InlineInput } from "./InlineInput";
import type { EditingState } from "./types";
import type { FileTreeDragState } from "./useFileTreeDrag";

/**
 * 行内布局常量（单一事实来源：像素值必须与下面用到的 Tailwind 类一一对应）。
 *
 * 文件行的图标必须与**同级文件夹行的图标**落在同一列，否则展开目录后同一层的
 * 文件/文件夹图标会错位。文件夹行在图标前多了一个折叠箭头槽，所以文件行的缩进
 * 要在「行缩进」基础上补上这个槽的宽度（箭头 + 间距），而不是用更小的步长近似。
 */
/** 行容器内凹：对应行外层 `px-1.5`（6px），避免行胶囊直贴侧栏边缘。 */
export const ROW_WRAPPER_INSET_PX = 6;
/** 树的起始左内边距（depth = 0 的行）。 */
export const BASE_PADDING_LEFT_PX = 8;
/** 每加深一层的缩进步长；必须大于箭头槽，子节点图标才会严格右移。 */
export const DEPTH_INDENT_PX = 16;
/** 折叠箭头所在槽宽：对应箭头容器 `w-4`（16px）。 */
export const CHEVRON_WIDTH_PX = 16;
/** 图标与文字、箭头与文件夹图标之间的行内间距：对应 `gap-1.5`（6px）。 */
export const ROW_GAP_PX = 6;
/** 文件行需要补上的箭头槽偏移：箭头宽 + 间距（22px）。 */
export const CHEVRON_SLOT_OFFSET_PX = CHEVRON_WIDTH_PX + ROW_GAP_PX;

export interface FileTreeNodeViewProps {
  readonly node: MarkdownFileTreeNode;
  readonly activeFilePath: string | null;
  /**
   * 当前**未保存**的 Markdown 文档路径（正文与保存基线不一致时才会非空）。
   *
   * 语义只来自文档快照：路径与活动文档不同的文件行不会因此被标记，
   * 图片 / 其他资产行也不会被冒充成未保存。
   */
  readonly unsavedFilePath: string | null;
  readonly collapsedPaths: ReadonlySet<string>;
  readonly depth?: number;
  readonly editing: EditingState | null;
  /** 当前拖拽会话；只用于渲染拖拽态与放置高亮，指针事件由面板容器统一接管。 */
  readonly dragState: FileTreeDragState | null;
  readonly onToggleCollapsed: (path: string) => void;
  readonly onOpenFile: (filePath: string) => void;
  readonly onOpenAsset: (node: MarkdownFileTreeNode) => void;
  readonly onOpenContextMenu: (event: React.MouseEvent, node: MarkdownFileTreeNode) => void;
  readonly onCommitEdit: (name: string) => void;
  readonly onCancelEdit: () => void;
  /** 仅工作区根目录行传入：在根目录右侧展示「新建文档」微按钮。 */
  readonly onCreateRootFile?: () => void;
}

/**
 * 现代 Apple HIG 风格文件树节点视图：
 * 1. 浮动胶囊排版 (Floating Pill Row)：内凹 6px 圆角，避免直贴侧栏边缘；
 * 2. 文件夹旋转折叠动效：单 Chevron 三角平滑 90° 旋转与开合文件夹图标切换；
 * 3. 悬停与选中状态：120ms 阻尼微高光过渡与深浅主题自适应；
 * 4. 树状层级引导线：在嵌套目录提供微弱半透引导线。
 */
export function FileTreeNodeView({
  node,
  activeFilePath,
  unsavedFilePath,
  collapsedPaths,
  depth = 0,
  editing,
  dragState,
  onToggleCollapsed,
  onOpenFile,
  onOpenAsset,
  onOpenContextMenu,
  onCommitEdit,
  onCancelEdit,
  onCreateRootFile,
}: FileTreeNodeViewProps) {
  const { t } = useTranslation();
  // 文件夹行：行缩进直接作为按钮的 paddingLeft，箭头从这一列开始。
  const rowPaddingLeft = BASE_PADDING_LEFT_PX + depth * DEPTH_INDENT_PX;
  // 文件行：没有箭头槽，用偏移补齐，使图标与同级文件夹图标严格同列。
  const filePaddingLeft = rowPaddingLeft + CHEVRON_SLOT_OFFSET_PX;
  const isRenaming = editing?.mode === "rename" && editing.node.path === node.path;
  // 拖拽源与放置目标用同一份属性渲染，e2e 靠 data-* 断言，不依赖 class 名。
  const isDragSource = dragState?.path === node.path;
  const dragPhase = isDragSource ? (dragState.active ? "dragging" : "pending") : undefined;
  const isDropTarget = dragState?.dropTargetPath === node.path;
  const dropTargetState = isDropTarget ? (dragState.rejection ? "invalid" : "active") : undefined;
  const dragAttributes = {
    "data-file-tree-node": node.path,
    "data-drag-state": dragPhase,
    "data-drop-target": dropTargetState,
  };

  if (node.kind === "markdown" || node.kind === "asset") {
    const isMarkdown = node.kind === "markdown";
    const isActive = node.path === activeFilePath;
    // 未保存只可能属于 Markdown 正文（快照里的 isDirty 就是「正文 vs 保存基线」），
    // 资产行不参与，选中态也不制造这个点。
    const isUnsaved = isMarkdown && unsavedFilePath !== null && node.path === unsavedFilePath;

    if (isRenaming) {
      // 与文件行图标起始列一致：外层补上同样的 6px 内凹。
      return (
        <div className="px-1.5 pb-0.5">
          <InlineInput
            defaultValue={node.name}
            paddingLeft={filePaddingLeft}
            onCommit={onCommitEdit}
            onCancel={onCancelEdit}
          />
        </div>
      );
    }

    return (
      <div className="relative px-1.5 pb-0.5">
        <button
          type="button"
          {...dragAttributes}
          className={cx(
            // `gap-1.5`（而非 gap-2）与文件夹行保持完全一致的图标↔文字间距。
            "group relative flex h-8 min-h-8 w-full min-w-0 select-none items-center gap-1.5 rounded-lg border-0 bg-transparent pr-2 text-left text-[13px] leading-[1.35] transition-colors duration-120 ease-out focus-visible:outline-none",
            isActive
              ? "bg-[var(--theme-primary-soft)] font-medium text-[var(--theme-primary)]"
              : "text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:bg-[var(--theme-control-hover)] focus-visible:text-[var(--theme-title)]",
            isDragSource && "opacity-45",
            isDropTarget &&
              (dropTargetState === "invalid"
                ? "ring-1 ring-[var(--theme-danger-text)]"
                : "ring-1 ring-[var(--theme-primary)]"),
          )}
          style={{ paddingLeft: filePaddingLeft }}
          title={isUnsaved ? `${node.path} · ${t("fileTree.unsaved")}` : node.path}
          onClick={() => (isMarkdown ? onOpenFile(node.path) : onOpenAsset(node))}
          onContextMenu={(event) => onOpenContextMenu(event, node)}
        >
          <FileKindIcon kind={node.kind} name={node.name} isActive={isActive} />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
          {isMarkdown ? <UnsavedMarker isUnsaved={isUnsaved} /> : null}
        </button>
      </div>
    );
  }

  const isCollapsed = collapsedPaths.has(node.path);
  const isCreatingInside = editing?.mode === "create" && editing.parentPath === node.path;

  if (isRenaming) {
    // 文件夹改名输入框与文件行图标起始列对齐（比箭头列右移一个箭头槽）。
    return (
      <div className="px-1.5 pb-0.5">
        <InlineInput
          defaultValue={node.name}
          paddingLeft={filePaddingLeft}
          onCommit={onCommitEdit}
          onCancel={onCancelEdit}
        />
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-1 px-1.5 pb-0.5">
        <button
          type="button"
          {...dragAttributes}
          className={cx(
            "group flex h-8 min-h-8 min-w-0 flex-1 select-none items-center gap-1.5 rounded-lg border-0 bg-transparent pr-2 text-left text-[13px] leading-[1.35] text-[var(--theme-control-subtle)] transition-colors duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] focus-visible:bg-[var(--theme-control-hover)] focus-visible:text-[var(--theme-title)] focus-visible:outline-none",
            isDragSource && "opacity-45",
            isDropTarget &&
              (dropTargetState === "invalid"
                ? "ring-1 ring-[var(--theme-danger-text)]"
                : "bg-[var(--theme-primary-soft)] ring-1 ring-[var(--theme-primary)]"),
          )}
          style={{ paddingLeft: rowPaddingLeft }}
          title={node.path}
          aria-expanded={!isCollapsed}
          onClick={() => onToggleCollapsed(node.path)}
          onContextMenu={(event) => onOpenContextMenu(event, node)}
        >
          <span
            className={cx(
              "file-tree-icon inline-flex h-4 w-4 flex-none items-center justify-center text-[var(--theme-control-subtle)] transition-transform duration-150 ease-out",
              !isCollapsed && "rotate-90 text-[var(--theme-control-text)]",
            )}
          >
            <ChevronRightIcon className="size-2.5 stroke-[2.5]" aria-hidden="true" />
          </span>

          <span className="file-tree-icon inline-flex h-4 w-4 flex-none items-center justify-center text-[var(--theme-control-subtle)] group-hover:text-[var(--theme-control-text)]">
            <FolderNodeIcon isCollapsed={isCollapsed} />
          </span>

          <span className="min-w-0 flex-1 truncate font-medium text-[var(--theme-control-text)] group-hover:text-[var(--theme-title)]">
            {node.name}
          </span>
        </button>
        {depth === 0 && onCreateRootFile ? (
          <button
            type="button"
            data-testid="file-tree-new-file"
            className="grid size-[22px] shrink-0 place-items-center rounded-md border-0 bg-transparent text-[var(--theme-control-subtle)] transition-[background-color,color,transform] duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
            aria-label={t("sidebar.newFile")}
            title={t("sidebar.newFile")}
            onClick={(event) => {
              event.stopPropagation();
              onCreateRootFile();
            }}
          >
            <PlusIcon className="size-[13px] stroke-[1.7]" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {!isCollapsed && (
        <div className="relative">
          {(node.children?.length ?? 0) > 0 || isCreatingInside ? (
            // 层级引导线：居中落在本文件夹的折叠箭头列（箭头中心），向下贯穿子节点区。
            <span
              aria-hidden="true"
              data-file-tree-guide=""
              className="pointer-events-none absolute top-0 bottom-1 w-px bg-[var(--theme-hairline)]"
              style={{ left: ROW_WRAPPER_INSET_PX + rowPaddingLeft + CHEVRON_WIDTH_PX / 2 }}
            />
          ) : null}
          {node.children?.map((child) => (
            <FileTreeNodeView
              key={child.path}
              node={child}
              activeFilePath={activeFilePath}
              unsavedFilePath={unsavedFilePath}
              collapsedPaths={collapsedPaths}
              depth={depth + 1}
              editing={editing}
              dragState={dragState}
              onToggleCollapsed={onToggleCollapsed}
              onOpenFile={onOpenFile}
              onOpenAsset={onOpenAsset}
              onOpenContextMenu={onOpenContextMenu}
              onCommitEdit={onCommitEdit}
              onCancelEdit={onCancelEdit}
            />
          ))}
          {isCreatingInside && (
            <div className="px-1.5 pb-0.5">
              <InlineInput
                defaultValue={editing.defaultName}
                paddingLeft={
                  BASE_PADDING_LEFT_PX + (depth + 1) * DEPTH_INDENT_PX + CHEVRON_SLOT_OFFSET_PX
                }
                onCommit={onCommitEdit}
                onCancel={onCancelEdit}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 文件行的未保存标记（6px 主题色圆点 + 恒定槽位）。
 *
 * 两条契约：
 * 1. 槽位**总是**渲染（即使干净）：行高与名称可用宽度不因保存状态变化而跳动；
 *   槽位位于按钮 `pr-2`（8px）内侧，因此圆点右缘到行右缘就是 8px。
 * 2. 只有 dirty 时才有圆点：选中态只是底色 + 强调色，不冒充未保存。
 *
 * 无障碍：圆点是 `role="img"` + 可访问名「未保存」，按钮的可访问名因此自然变成
 * 「文件名 未保存」；鼠标悬停提示（`title`）同样附带这三个字。
 */
export function UnsavedMarker({ isUnsaved }: { readonly isUnsaved: boolean }) {
  const { t } = useTranslation();
  return (
    <span
      data-testid="file-tree-unsaved-slot"
      className="flex size-1.5 shrink-0 items-center justify-center"
    >
      {isUnsaved ? (
        <span
          data-testid="file-tree-unsaved-dot"
          role="img"
          aria-label={t("fileTree.unsaved")}
          className="size-1.5 rounded-full bg-[var(--theme-primary)]"
        />
      ) : null}
    </span>
  );
}

/**
 * Apple macOS 质感文件夹图标（Finder 经典标签页外形）
 */
function FolderNodeIcon({ isCollapsed }: { isCollapsed: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" aria-hidden="true">
      <path
        d="M2 3.75A1.25 1.25 0 0 1 3.25 2.5h2.4a1.25 1.25 0 0 1 .88.37l1.1 1.13h5.12A1.25 1.25 0 0 1 14 5.25v7.5A1.25 1.25 0 0 1 12.75 14H3.25A1.25 1.25 0 0 1 2 12.75v-9Z"
        className="fill-[var(--theme-control-hover)] stroke-current stroke-[1.15]"
      />
      {!isCollapsed ? (
        <path
          d="M1.75 6.5h12.5l-1.2 6.2a1 1 0 0 1-.98.8H3.93a1 1 0 0 1-.98-.8L1.75 6.5Z"
          className="fill-[var(--theme-surface)] stroke-current stroke-[1.15]"
        />
      ) : (
        <path d="M2 5.5h12" className="stroke-current stroke-[1.15]" />
      )}
    </svg>
  );
}
