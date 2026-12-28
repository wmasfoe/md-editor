import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "@md-editor/i18n";
import type { FileTreeContextMenuState } from "../../types";
import {
  FILE_TREE_CONTEXT_MENU_ACTION,
  type FileTreeContextMenuAction,
} from "../../desktop/file-tree-context-menu";
import { isComposingKeyboardEvent } from "../../lib/keyboard";
import { SIDEBAR_FOCUS_VACATES_ATTRS } from "../AppSidebar/sidebar-focus";
import { isUnmodifiedEditingDefault } from "./file-tree-keyboard";
import { ContextMenuItem } from "./ContextMenuItem";

const VIEWPORT_INSET_PX = 8;
const VIEWPORT_INSETS_PX = VIEWPORT_INSET_PX * 2;
const MENU_MAX_WIDTH = `calc(100vw - ${VIEWPORT_INSETS_PX}px)`;

/** 先向点击位置的另一侧翻转，仍放不下时移入可用视口。 */
function resolveMenuOffset(anchor: number, size: number, viewportSize: number): number {
  const lastOffset = viewportSize - VIEWPORT_INSET_PX - size;
  const flipped = anchor > lastOffset ? anchor - size : anchor;
  return Math.max(VIEWPORT_INSET_PX, Math.min(flipped, lastOffset));
}

export interface FileTreeContextMenuProps {
  readonly menu: FileTreeContextMenuState;
  readonly onClose: (menu: FileTreeContextMenuState, restoreTrigger?: boolean) => void;
  readonly onRunAction: (menu: FileTreeContextMenuState, action: FileTreeContextMenuAction) => void;
  readonly onBindElement?: (menu: FileTreeContextMenuState, element: HTMLElement | null) => void;
  readonly isCurrent?: (menu: FileTreeContextMenuState) => boolean;
}

/**
 * 苹果风格毛玻璃右键上下文菜单
 */
export function FileTreeContextMenu({
  menu,
  onClose,
  onRunAction,
  onBindElement,
  isCurrent,
}: FileTreeContextMenuProps) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const spaceTarget = useRef<{ menu: FileTreeContextMenuState; item: HTMLButtonElement } | null>(
    null,
  );
  const enabledItems = useCallback(
    () =>
      Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>(
          'button[role="menuitem"]:not(:disabled)',
        ) ?? [],
      ),
    [],
  );
  const focusItem = useCallback(
    (item: HTMLButtonElement | undefined) => {
      const menuElement = menuRef.current;
      if (!item || !menuElement || isCurrent?.(menu) === false) return;
      item.focus({ preventScroll: true });
      if (
        item.ownerDocument.activeElement !== item ||
        isCurrent?.(menu) === false ||
        menuElement.scrollHeight <= menuElement.clientHeight
      )
        return;

      // The scrollport and items share the pop-in transform, so measure in layout pixels.
      const menuRect = menuElement.getBoundingClientRect();
      const scale = menuRect.height / menuElement.offsetHeight;
      if (!scale) return;
      const top = menuRect.top + menuElement.clientTop * scale;
      const bottom = top + menuElement.clientHeight * scale;
      const itemRect = item.getBoundingClientRect();
      if (itemRect.top < top) {
        menuElement.scrollTop -= Math.ceil((top - itemRect.top) / scale);
      } else if (itemRect.bottom > bottom) {
        menuElement.scrollTop += Math.ceil((itemRect.bottom - bottom) / scale);
      }
    },
    [isCurrent, menu],
  );

  useEffect(() => {
    const dismissOutside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) onClose(menu);
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, [menu, onClose]);

  const run = useCallback(
    (action: FileTreeContextMenuAction) => {
      onRunAction(menu, action);
    },
    [menu, onRunAction],
  );

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element) return;

    const updatePosition = () => {
      // 首帧前读取布局尺寸，避免入场缩放影响翻转和视口边界。
      const { offsetWidth, offsetHeight } = element;
      const left = resolveMenuOffset(menu.x, offsetWidth, window.innerWidth);
      const top = resolveMenuOffset(menu.y, offsetHeight, window.innerHeight);
      const originX = Math.max(0, Math.min(menu.x - left, offsetWidth));
      const originY = Math.max(0, Math.min(menu.y - top, offsetHeight));
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
      element.style.transformOrigin = `${originX}px ${originY}px`;
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(updatePosition);
    observer?.observe(element);
    return () => {
      window.removeEventListener("resize", updatePosition);
      observer?.disconnect();
    };
  }, [menu.x, menu.y]);

  useLayoutEffect(() => {
    onBindElement?.(menu, menuRef.current);
    focusItem(enabledItems()[0]);
    return () => onBindElement?.(menu, null);
  }, [enabledItems, focusItem, menu, onBindElement]);

  const isMac =
    typeof navigator !== "undefined" &&
    (navigator.platform?.toLowerCase().includes("mac") ||
      navigator.userAgent?.toLowerCase().includes("mac"));

  if (typeof document === "undefined") {
    return null;
  }

  // 抽屉的裁切与层叠上下文不应约束页内菜单，主题变量定义在文档根节点上。
  return createPortal(
    <div
      ref={menuRef}
      {...SIDEBAR_FOCUS_VACATES_ATTRS}
      role="menu"
      aria-label={menu.node?.name ?? t("sidebar.fileTreeAria")}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          isCurrent?.(menu) === false ||
          isComposingKeyboardEvent(event.nativeEvent)
        )
          return;
        if (
          event.key !== "Tab" &&
          (event.ctrlKey || event.metaKey || event.altKey || event.getModifierState("AltGraph"))
        )
          return;
        const items = enabledItems();
        const active = document.activeElement;
        const index = items.findIndex((item) => item === active);
        if (index < 0) return;
        const item = items[index]!;
        switch (event.key) {
          case "Tab":
            // Let native sequential navigation start at the original trigger.
            onClose(menu, true);
            return;
          case "Escape":
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) onClose(menu, true);
            return;
          case "ArrowDown":
          case "ArrowUp":
          case "Home":
          case "End": {
            event.preventDefault();
            event.stopPropagation();
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : (index + items.length + (event.key === "ArrowDown" ? 1 : -1)) % items.length;
            focusItem(items[next]);
            return;
          }
          case "Enter":
          case " ":
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) {
              if (event.key === "Enter") item.click();
              else spaceTarget.current = { menu, item };
            }
            return;
          default:
            if (event.target === item && isUnmodifiedEditingDefault(event.nativeEvent))
              event.preventDefault();
        }
      }}
      onKeyUp={(event) => {
        if (event.key !== " " || !spaceTarget.current) return;
        const armed = spaceTarget.current;
        spaceTarget.current = null;
        if (armed.menu !== menu || isCurrent?.(menu) === false) return;
        event.preventDefault();
        event.stopPropagation();
        if (armed.item === document.activeElement && !isComposingKeyboardEvent(event.nativeEvent))
          armed.item.click();
      }}
      className="ink-glass-surface ink-pop-in fixed z-50 w-max overflow-x-hidden overflow-y-auto rounded-xl border-0 p-1.5"
      style={{
        minWidth: `min(11rem, ${MENU_MAX_WIDTH})`,
        maxWidth: MENU_MAX_WIDTH,
        maxHeight: `calc(100vh - ${VIEWPORT_INSETS_PX}px)`,
      }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <ContextMenuItem
        disabled={!menu.canCreate}
        onClick={() => run(FILE_TREE_CONTEXT_MENU_ACTION.newMarkdown)}
      >
        {t("fileTree.contextMenu.newFile")}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!menu.canCreate}
        onClick={() => run(FILE_TREE_CONTEXT_MENU_ACTION.newMdx)}
      >
        {t("fileTree.contextMenu.newMdxFile")}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!menu.canCreate}
        onClick={() => run(FILE_TREE_CONTEXT_MENU_ACTION.newFolder)}
      >
        {t("fileTree.contextMenu.newFolder")}
      </ContextMenuItem>
      {menu.node ? (
        <>
          <hr className="ink-hairline-divider my-1" />
          <ContextMenuItem onClick={() => run(FILE_TREE_CONTEXT_MENU_ACTION.copyRelativePath)}>
            {t("fileTree.contextMenu.copyRelativePath")}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => run(FILE_TREE_CONTEXT_MENU_ACTION.copyAbsolutePath)}>
            {t("fileTree.contextMenu.copyAbsolutePath")}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => run(FILE_TREE_CONTEXT_MENU_ACTION.revealInFinder)}>
            {isMac
              ? t("fileTree.contextMenu.revealInFinder")
              : t("fileTree.contextMenu.revealInExplorer")}
          </ContextMenuItem>
          <hr className="ink-hairline-divider my-1" />
          <ContextMenuItem
            disabled={!menu.canRename}
            onClick={() => run(FILE_TREE_CONTEXT_MENU_ACTION.rename)}
          >
            {menu.renameLabel ?? t("fileTree.contextMenu.rename")}
          </ContextMenuItem>
          <ContextMenuItem
            danger
            disabled={!menu.canDelete}
            onClick={() => run(FILE_TREE_CONTEXT_MENU_ACTION.delete)}
          >
            {t("fileTree.contextMenu.delete")}
          </ContextMenuItem>
          {menu.styleLearning ? (
            <>
              <hr className="ink-hairline-divider my-1" />
              <ContextMenuItem
                onClick={() =>
                  run(
                    menu.styleLearning === "exclude"
                      ? FILE_TREE_CONTEXT_MENU_ACTION.styleExclude
                      : FILE_TREE_CONTEXT_MENU_ACTION.styleRestore,
                  )
                }
              >
                {menu.styleLearning === "exclude"
                  ? t("styleLearning.contextExclude")
                  : t("styleLearning.contextRestore")}
              </ContextMenuItem>
            </>
          ) : null}
        </>
      ) : null}
    </div>,
    document.body,
  );
}
