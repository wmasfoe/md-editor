import { useCallback } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { ChevronRightIcon, FolderIcon, FolderOpenIcon } from "@heroicons/react/24/outline";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { cx } from "../../lib/cx";
import { FileTreeItemIcon } from "./FileTreeItemIcon";
import { InlineInput, type InlineInputCommitSource } from "./InlineInput";
import type { EditingState } from "./types";
import type { FileTreeDragState } from "./useFileTreeDrag";
import { canExpandFileTreeNode } from "./utils";

const ROW_PADDING_PX = 6;
const ROOT_PADDING_PX = 8;
const DEPTH_INDENT_PX = 16;
const CHEVRON_SLOT_OFFSET_PX = 21; // 15px 调节箭头槽 + 6px 图标间距

const treeRowClassName =
  "group ms-2.5 flex h-8 min-h-8 min-w-0 cursor-pointer select-none items-center gap-1.5 rounded-lg pr-2 text-left text-xs leading-[1.35] transition-colors duration-120 ease-out motion-reduce:transition-none";
const inactiveRowClassName =
  "bg-transparent text-[var(--theme-muted)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)]";

function entryPadding(depth: number) {
  // 根节点只占标题行，首层条目从视觉深度 0 开始。
  return ROW_PADDING_PX + Math.max(depth - 1, 0) * DEPTH_INDENT_PX;
}

export interface FileTreeNodeViewProps {
  readonly node: MarkdownFileTreeNode;
  readonly activeFilePath: string | null;
  readonly collapsedPaths: ReadonlySet<string>;
  readonly depth?: number;
  readonly editing: EditingState | null;
  /** 当前拖拽会话；只用于渲染拖拽态与放置高亮，指针事件由面板容器统一接管。 */
  readonly dragState: FileTreeDragState | null;
  readonly isWorkspaceRoot?: boolean;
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
 * 3. 文件夹旋转折叠动效、当前文件柔底与键盘 2px 内环可同时存在。
 */
export function FileTreeNodeView({
  node,
  activeFilePath,
  collapsedPaths,
  depth = 0,
  editing,
  dragState,
  isWorkspaceRoot = false,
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

  const iconPadding = entryPadding(depth) + CHEVRON_SLOT_OFFSET_PX;
  const dropRing =
    dropTargetState === "active"
      ? "ring-1 ring-[var(--theme-primary)]"
      : dropTargetState === "invalid"
        ? "ring-1 ring-[var(--theme-danger-text)]"
        : undefined;

  if (isRenaming) {
    // 行内编辑与同层的文件和文件夹图标共用起始列。
    return (
      <div {...treeItemCommonProps} ref={treeItemRef}>
        <div className="px-2.5">
          <InlineInput
            defaultValue={node.name}
            canAutoFocus={() => canFocusEdit?.(editing) ?? true}
            paddingLeft={iconPadding}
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
            treeRowClassName,
            "me-2.5",
            isCurrent ? "file-tree-current font-semibold" : inactiveRowClassName,
            isDragSource && "opacity-45",
            dropRing,
          )}
          style={{ paddingInlineStart: iconPadding }}
          title={node.path}
        >
          <FileTreeItemIcon kind={node.kind} name={node.name} isActive={isCurrent} />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
        </div>
      </div>
    );
  }

  const isCollapsed = collapsedPaths.has(node.path);
  const isCreatingInside = editing?.mode === "create" && editing.parentPath === node.path;

  const resolvedTreeItemProps = {
    ...treeItemCommonProps,
    "aria-expanded": isExpandable ? !isCollapsed : undefined,
  };

  const chevron = (
    <span
      aria-hidden="true"
      className={cx(
        "file-tree-item-icon flex size-[15px] flex-none items-center justify-center",
        isWorkspaceRoot && "file-tree-root-chevron",
      )}
    >
      {isExpandable ? (
        <ChevronRightIcon
          className={cx(
            "transition-transform duration-150 ease-out motion-reduce:transition-none",
            !isCollapsed && "rotate-90",
          )}
        />
      ) : null}
    </span>
  );

  return (
    <div {...resolvedTreeItemProps} ref={treeItemRef}>
      <div
        {...dragAttributes}
        data-file-tree-root-row={isWorkspaceRoot ? "" : undefined}
        className={cx(
          treeRowClassName,
          // 「＋」是树外的独立 Tab 停靠点，这里固定预留它的点击区。
          isWorkspaceRoot ? "me-[42px] font-semibold" : "me-2.5",
          isDragSource && "opacity-45",
          isDropTarget && dropTargetState === "active"
            ? "bg-[var(--theme-primary-soft)] text-[var(--theme-title)]"
            : isWorkspaceRoot
              ? "bg-transparent text-[var(--theme-title)] hover:bg-[var(--theme-control-hover)]"
              : inactiveRowClassName,
          dropRing,
        )}
        style={{ paddingInlineStart: isWorkspaceRoot ? ROOT_PADDING_PX : entryPadding(depth) }}
        title={node.path}
      >
        {!isWorkspaceRoot && (
          <>
            {chevron}
            <span className="file-tree-item-icon flex size-[15px] flex-none">
              {isExpandable && !isCollapsed ? (
                <FolderOpenIcon aria-hidden="true" />
              ) : (
                <FolderIcon aria-hidden="true" />
              )}
            </span>
          </>
        )}
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        {isWorkspaceRoot && chevron}
      </div>

      {!isCollapsed && (isExpandable || isCreatingInside) && (
        <div role="group">
          {node.children?.map((child) => (
            <FileTreeNodeView
              key={child.path}
              node={child}
              activeFilePath={activeFilePath}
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
              canFocusEdit={canFocusEdit}
              registerRow={registerRow}
              onRowFocus={onRowFocus}
              onRowKeyDown={onRowKeyDown}
            />
          ))}
          {isCreatingInside && (
            <div className="px-2.5">
              <InlineInput
                defaultValue={editing.defaultName}
                paddingLeft={entryPadding(depth + 1) + CHEVRON_SLOT_OFFSET_PX}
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
