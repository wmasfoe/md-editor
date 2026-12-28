import { useCallback } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { cx } from "../../lib/cx";
import { FileKindIcon } from "./FileKindIcon";
import { InlineInput, type InlineInputCommitSource } from "./InlineInput";
import type { EditingState } from "./types";
import type { FileTreeDragState } from "./useFileTreeDrag";
import { canExpandFileTreeNode } from "./utils";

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
  readonly collapsedPaths: ReadonlySet<string>;
  readonly depth?: number;
  readonly editing: EditingState | null;
  /** 当前拖拽会话；只用于渲染拖拽态与放置高亮，指针事件由面板容器统一接管。 */
  readonly dragState: FileTreeDragState | null;
  /** 根行右侧为「新建文件」＋按钮让出空间（＋本身在 DOM 中位于树集合之前）。 */
  readonly reserveRootActionSpace?: boolean;
  readonly onToggleCollapsed: (path: string) => void;
  readonly onOpenFile: (filePath: string) => void;
  readonly onOpenAsset: (node: MarkdownFileTreeNode) => void;
  readonly onOpenContextMenu: (
    event: ReactMouseEvent<HTMLDivElement>,
    node: MarkdownFileTreeNode,
  ) => void;
  readonly onCommitEdit: (
    editing: EditingState,
    name: string,
    source: InlineInputCommitSource,
  ) => void | Promise<void>;
  readonly onCancelEdit: (editing: EditingState) => void;
  readonly canFocusEdit?: (editing: EditingState) => boolean;
  readonly registerRow: (path: string, element: HTMLElement | null) => void;
  readonly onRowFocus: (path: string) => void;
  readonly onRowKeyDown: (
    event: ReactKeyboardEvent<HTMLDivElement>,
    node: MarkdownFileTreeNode,
  ) => void;
}

/**
 * 现代 Apple HIG 风格文件树节点视图（单选 ARIA tree / roving tabindex）：
 * 1. `role="treeitem"` 外层包含本行与子 `role="group"`，`aria-label` 只读本行名称；
 * 2. `data-file-tree-node` 落在实际行命中区，子行事件不会误触父级；
 * 3. 文件夹旋转折叠动效、当前文件柔底与键盘 2px 内环可同时存在；
 * 4. 树状层级引导线在嵌套目录提供微弱半透引导线。
 */
export function FileTreeNodeView({
  node,
  activeFilePath,
  collapsedPaths,
  depth = 0,
  editing,
  dragState,
  reserveRootActionSpace = false,
  onToggleCollapsed,
  onOpenFile,
  onOpenAsset,
  onOpenContextMenu,
  onCommitEdit,
  onCancelEdit,
  canFocusEdit,
  registerRow,
  onRowFocus,
  onRowKeyDown,
}: FileTreeNodeViewProps) {
  const treeItemRef = useCallback(
    (element: HTMLElement | null) => registerRow(node.path, element),
    [node.path, registerRow],
  );

  const handleTreeItemFocus = useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      // 子行/输入框的焦点冒泡不改变父级的 roving 游标。
      if (event.target !== event.currentTarget) return;
      onRowFocus(node.path);
    },
    [node.path, onRowFocus],
  );

  const handleTreeItemKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      // 只有树行自身聚焦时才走树键盘约定；输入框、子行或其它控件各自优先。
      if (
        event.target !== event.currentTarget ||
        event.currentTarget.ownerDocument.activeElement !== event.currentTarget
      )
        return;
      onRowKeyDown(event, node);
    },
    [node, onRowKeyDown],
  );

  const isCurrent = node.path === activeFilePath;
  const isExpandable = canExpandFileTreeNode(node);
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

  const handleRowClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const currentTarget = event.currentTarget;
      const target = event.target instanceof Element ? event.target : null;
      // 子行点击冒泡到父 treeitem 时不响应；辅助技术直接触发的 click（target 为 treeitem 本身）需要激活。
      const ownRowPath = target
        ?.closest("[data-file-tree-node]")
        ?.getAttribute("data-file-tree-node");
      if (target !== currentTarget && ownRowPath !== node.path) return;
      // 鼠标点击把焦点落到对应树行（行本身是 div，不依赖浏览器默认聚焦），
      // 这样「鼠标换行后 Tab」的 roving 记忆就是刚点的行。
      currentTarget.focus({ preventScroll: true });
      if (node.kind === "markdown") {
        onOpenFile(node.path);
      } else if (node.kind === "asset") {
        onOpenAsset(node);
      } else if (isExpandable) {
        // 已知空目录保留鼠标聚焦，但不切换展开态；未知目录仍可切换。
        onToggleCollapsed(node.path);
      }
    },
    [isExpandable, node, onOpenAsset, onOpenFile, onToggleCollapsed],
  );

  const handleRowContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const currentTarget = event.currentTarget;
      const target = event.target instanceof Element ? event.target : null;
      const ownRowPath = target
        ?.closest("[data-file-tree-node]")
        ?.getAttribute("data-file-tree-node");
      if (target !== currentTarget && ownRowPath !== node.path) return;
      currentTarget.focus({ preventScroll: true });
      onOpenContextMenu(event, node);
    },
    [node, onOpenContextMenu],
  );

  const treeItemCommonProps = {
    role: "treeitem" as const,
    "aria-level": depth + 1,
    "aria-label": node.name,
    "aria-selected": isCurrent,
    "data-file-tree-item": node.path,
    // The focus controller assigns the one tab stop without rerendering the tree.
    tabIndex: -1,
    className: "file-tree-treeitem",
    onFocus: handleTreeItemFocus,
    onKeyDown: handleTreeItemKeyDown,
    onClick: handleRowClick,
    onContextMenu: handleRowContextMenu,
  };

  if (isRenaming) {
    // 文件/文件夹/深层的改名输入框都与该层图标起始列对齐（外层补 6px 内凹）。
    return (
      <div {...treeItemCommonProps} ref={treeItemRef}>
        <div className="px-1.5 pb-0.5">
          <InlineInput
            defaultValue={node.name}
            canAutoFocus={() => canFocusEdit?.(editing) ?? true}
            paddingLeft={BASE_PADDING_LEFT_PX + depth * DEPTH_INDENT_PX + CHEVRON_SLOT_OFFSET_PX}
            onCommit={(name, source) => onCommitEdit(editing, name, source)}
            onCancel={() => onCancelEdit(editing)}
          />
        </div>
      </div>
    );
  }

  if (node.kind === "markdown" || node.kind === "asset") {
    return (
      <div {...treeItemCommonProps} ref={treeItemRef}>
        <div
          {...dragAttributes}
          className={cx(
            // `gap-1.5`（而非 gap-2）与文件夹行保持完全一致的图标↔文字间距。
            // 略淡的主题柔底给炭焙当前文件文字留出跨引擎对比度余量。
            // 键盘焦点通过 FileTreePanel.css 的 2px 内环独立显示。
            "group relative mx-1.5 mb-0.5 flex h-8 min-h-8 min-w-0 cursor-pointer select-none items-center gap-1.5 rounded-lg border-0 pr-2 text-left text-[13px] leading-[1.35] transition-colors duration-120 ease-out",
            isCurrent
              ? "bg-[color-mix(in_srgb,var(--theme-primary-soft)_85%,transparent)] font-medium text-[var(--theme-primary)]"
              : "bg-transparent text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)]",
            isDragSource && "opacity-45",
            isDropTarget &&
              (dropTargetState === "invalid"
                ? "ring-1 ring-[var(--theme-danger-text)]"
                : "ring-1 ring-[var(--theme-primary)]"),
          )}
          style={{
            paddingLeft: BASE_PADDING_LEFT_PX + depth * DEPTH_INDENT_PX + CHEVRON_SLOT_OFFSET_PX,
          }}
          title={node.path}
        >
          <FileKindIcon kind={node.kind} name={node.name} isActive={isCurrent} />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
        </div>
      </div>
    );
  }

  const isCollapsed = collapsedPaths.has(node.path);
  const hasChildren = (node.children?.length ?? 0) > 0;
  const isCreatingInside = editing?.mode === "create" && editing.parentPath === node.path;

  const rowPaddingLeft = BASE_PADDING_LEFT_PX + depth * DEPTH_INDENT_PX;

  const resolvedTreeItemProps = {
    ...treeItemCommonProps,
    "aria-expanded": isExpandable ? !isCollapsed : undefined,
  };

  return (
    <div {...resolvedTreeItemProps} ref={treeItemRef}>
      <div
        {...dragAttributes}
        className={cx(
          "group flex h-8 min-h-8 min-w-0 cursor-pointer select-none items-center gap-1.5 rounded-lg border-0 pr-2 text-left text-[13px] leading-[1.35] text-[var(--theme-control-subtle)] transition-colors duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)]",
          depth === 0 && reserveRootActionSpace ? "mb-0.5 ml-1.5 mr-[38px]" : "mx-1.5 mb-0.5",
          isDragSource && "opacity-45",
          // 拖放目标同样不能无条件 `bg-transparent`（同一根因），否则高亮底色永不生效。
          isDropTarget
            ? dropTargetState === "invalid"
              ? "bg-transparent ring-1 ring-[var(--theme-danger-text)]"
              : "bg-[var(--theme-primary-soft)] ring-1 ring-[var(--theme-primary)]"
            : "bg-transparent",
        )}
        style={{ paddingLeft: rowPaddingLeft }}
        title={node.path}
      >
        <span
          aria-hidden="true"
          className={cx(
            "file-tree-icon inline-flex h-4 w-4 flex-none items-center justify-center text-[var(--theme-control-subtle)] transition-transform duration-150 ease-out motion-reduce:transition-none",
            isExpandable && !isCollapsed && "rotate-90 text-[var(--theme-control-text)]",
          )}
        >
          {isExpandable ? (
            <ChevronRightIcon className="size-2.5 stroke-[2.5]" aria-hidden="true" />
          ) : null}
        </span>

        <span className="file-tree-icon inline-flex h-4 w-4 flex-none items-center justify-center text-[var(--theme-control-subtle)] group-hover:text-[var(--theme-control-text)]">
          <FolderNodeIcon isCollapsed={!isExpandable || isCollapsed} />
        </span>

        <span className="min-w-0 flex-1 truncate font-medium text-[var(--theme-control-text)] group-hover:text-[var(--theme-title)]">
          {node.name}
        </span>
      </div>

      {!isCollapsed && (isExpandable || isCreatingInside) && (
        <div role="group" className="relative">
          {hasChildren || isCreatingInside ? (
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
              collapsedPaths={collapsedPaths}
              depth={depth + 1}
              editing={editing}
              dragState={dragState}
              reserveRootActionSpace={reserveRootActionSpace}
              onToggleCollapsed={onToggleCollapsed}
              onOpenFile={onOpenFile}
              onOpenAsset={onOpenAsset}
              onOpenContextMenu={onOpenContextMenu}
              onCommitEdit={onCommitEdit}
              onCancelEdit={onCancelEdit}
              canFocusEdit={canFocusEdit}
              registerRow={registerRow}
              onRowFocus={onRowFocus}
              onRowKeyDown={onRowKeyDown}
            />
          ))}
          {isCreatingInside && (
            <div className="px-1.5 pb-0.5">
              <InlineInput
                defaultValue={editing.defaultName}
                paddingLeft={
                  BASE_PADDING_LEFT_PX + (depth + 1) * DEPTH_INDENT_PX + CHEVRON_SLOT_OFFSET_PX
                }
                action={editing.kind === "markdown" ? "newFile" : "newFolder"}
                canAutoFocus={() => canFocusEdit?.(editing) ?? true}
                onCommit={(name, source) => onCommitEdit(editing, name, source)}
                onCancel={() => onCancelEdit(editing)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 苹果 macOS 质感文件夹图标（Finder 经典标签页外形）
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
