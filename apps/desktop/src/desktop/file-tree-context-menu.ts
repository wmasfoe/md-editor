import { invoke, isTauri } from "@tauri-apps/api/core";
import { listenToDesktopMenuActions } from "./menu-events";

export const FILE_TREE_CONTEXT_MENU_ACTION = {
  newMarkdown: "new-markdown",
  newMdx: "new-mdx",
  newFolder: "new-folder",
  copyRelativePath: "copy-relative-path",
  copyAbsolutePath: "copy-absolute-path",
  revealInFinder: "reveal-in-finder",
  rename: "rename",
  delete: "delete",
  styleExclude: "style-exclude",
  styleRestore: "style-restore",
} as const;

export type FileTreeContextMenuAction =
  (typeof FILE_TREE_CONTEXT_MENU_ACTION)[keyof typeof FILE_TREE_CONTEXT_MENU_ACTION];

const FILE_TREE_CONTEXT_MENU_ACTIONS = Object.values(FILE_TREE_CONTEXT_MENU_ACTION);

export const FILE_TREE_MENU_ACTION_PREFIX = "md-editor:file-tree:";

export function isDesktopNativeFileTreeContextMenuAvailable(): boolean {
  return isTauri();
}

export async function showNativeFileTreeContextMenu(input: {
  readonly menuInstance: string;
  readonly x: number;
  readonly y: number;
  readonly hasNode: boolean;
  readonly canCreate: boolean;
  readonly canRename: boolean;
  readonly canDelete: boolean;
  readonly renameLabel?: string;
  /** 风格学习开启且选中节点时显示对应的排除或恢复项 */
  readonly styleLearning?: "exclude" | "restore" | null;
}): Promise<void> {
  if (!isTauri()) {
    return;
  }

  const {
    menuInstance,
    x,
    y,
    hasNode,
    canCreate,
    canRename,
    canDelete,
    renameLabel,
    styleLearning,
  } = input;
  await invoke("show_file_tree_context_menu", {
    request: {
      menuInstance,
      x,
      y,
      hasNode,
      canCreate,
      canRename,
      canDelete,
      renameLabel,
      styleLearning,
    },
  });
}

async function writeTextToClipboard(text: string, isCurrent: () => boolean): Promise<void> {
  if (!isCurrent()) return;
  if (typeof window !== "undefined") {
    window.focus();
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 在 Windows 原生菜单关闭后，WebView2 短暂失去焦点可能导致 writeText 异常，降级回退
    }
  }

  if (typeof document !== "undefined" && isCurrent()) {
    const origin = document.activeElement;
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    try {
      document.execCommand("copy");
    } finally {
      const hadFocus = document.activeElement === textarea;
      document.body.removeChild(textarea);
      if (hadFocus && origin instanceof HTMLElement && origin.isConnected)
        origin.focus({ preventScroll: true });
    }
  }
}

export async function copyNativeFileTreePath(input: {
  readonly rootPath: string;
  readonly path: string;
  readonly relative: boolean;
  readonly isCurrent: () => boolean;
}): Promise<void> {
  if (!isTauri()) {
    return;
  }

  const text = await invoke<string>("copy_file_tree_path", {
    rootPath: input.rootPath,
    path: input.path,
    relative: input.relative,
  });
  await writeTextToClipboard(text, input.isCurrent);
}

export async function revealNativeFileTreeItemInFinder(input: {
  readonly rootPath: string;
  readonly path: string;
}): Promise<void> {
  if (!isTauri()) {
    return;
  }

  await invoke("reveal_file_tree_item_in_finder", {
    rootPath: input.rootPath,
    path: input.path,
  });
}

export function listenToNativeFileTreeContextMenuActions(
  handler: (menuInstance: string, action: FileTreeContextMenuAction) => void,
): (() => void) | undefined {
  return listenToDesktopMenuActions((action) => {
    if (!action.startsWith(FILE_TREE_MENU_ACTION_PREFIX)) {
      return;
    }

    const [menuInstance, menuAction, extra] = action
      .slice(FILE_TREE_MENU_ACTION_PREFIX.length)
      .split(":");
    if (
      menuInstance &&
      menuAction &&
      extra === undefined &&
      isFileTreeContextMenuAction(menuAction)
    ) {
      handler(menuInstance, menuAction);
    }
  });
}

function isFileTreeContextMenuAction(action: string): action is FileTreeContextMenuAction {
  return FILE_TREE_CONTEXT_MENU_ACTIONS.includes(action as FileTreeContextMenuAction);
}
