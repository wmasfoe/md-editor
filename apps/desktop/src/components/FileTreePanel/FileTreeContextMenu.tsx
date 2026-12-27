import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "@md-editor/i18n";
import type { FileTreeContextMenuState } from "../../types";
import {
  FILE_TREE_CONTEXT_MENU_ACTION,
  type FileTreeContextMenuAction,
} from "../../desktop/file-tree-context-menu";
import { isComposingKeyboardEvent } from "../../lib/keyboard";
import { isUnmodifiedEditingDefault } from "./file-tree-keyboard";
import { ContextMenuItem } from "./ContextMenuItem";

export interface FileTreeContextMenuProps {
  readonly menu: FileTreeContextMenuState;
  readonly onClose: (restoreTrigger?: boolean) => void;
  readonly onRunAction: (menu: FileTreeContextMenuState, action: FileTreeContextMenuAction) => void;
  readonly onFocusWithin?: (menu: FileTreeContextMenuState, element: HTMLElement) => void;
}

/**
 * 苹果风格毛玻璃右键上下文菜单
 */
export function FileTreeContextMenu({
  menu,
  onClose,
  onRunAction,
  onFocusWithin,
}: FileTreeContextMenuProps) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const spaceTarget = useRef<HTMLButtonElement | null>(null);
  const enabledItems = useCallback(
    () =>
      Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>(
          'button[role="menuitem"]:not(:disabled)',
        ) ?? [],
      ),
    [],
  );
  const focusItem = useCallback((item: HTMLButtonElement | undefined) => {
    const menuElement = menuRef.current;
    if (!item || !menuElement) return;
    item.focus({ preventScroll: true });
    if (menuElement.scrollHeight <= menuElement.clientHeight) return;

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
  }, []);

  useLayoutEffect(() => {
    focusItem(enabledItems()[0]);
  }, [enabledItems, focusItem, menu]);

  useEffect(() => {
    const dismissOutside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) onClose();
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, [onClose]);

  const run = useCallback(
    (action: FileTreeContextMenuAction) => {
      onRunAction(menu, action);
    },
    [menu, onRunAction],
  );

  const isMac =
    typeof navigator !== "undefined" &&
    (navigator.platform?.toLowerCase().includes("mac") ||
      navigator.userAgent?.toLowerCase().includes("mac"));

  return (
    <div
      ref={menuRef}
      role="menu"
      onFocus={(event) => onFocusWithin?.(menu, event.currentTarget)}
      aria-label={menu.node?.name ?? t("sidebar.fileTreeAria")}
      onKeyDown={(event) => {
        if (event.defaultPrevented || isComposingKeyboardEvent(event.nativeEvent)) return;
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
            onClose(true);
            return;
          case "Escape":
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) onClose(true);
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
              else spaceTarget.current = item;
            }
            return;
          default:
            if (event.target === item && isUnmodifiedEditingDefault(event.nativeEvent))
              event.preventDefault();
        }
      }}
      onKeyUp={(event) => {
        if (event.key !== " " || !spaceTarget.current) return;
        const item = spaceTarget.current;
        spaceTarget.current = null;
        event.preventDefault();
        event.stopPropagation();
        if (item === document.activeElement && !isComposingKeyboardEvent(event.nativeEvent))
          item.click();
      }}
      className="ink-glass-surface ink-pop-in fixed z-50 min-w-44 origin-top-left rounded-xl border-0 p-1.5"
      style={{ left: menu.x, top: menu.y }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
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
    </div>
  );
}
