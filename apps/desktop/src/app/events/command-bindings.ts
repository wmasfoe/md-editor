import { EditorView } from "@codemirror/view";
import { resolveDesktopShortcuts } from "../settings/shortcuts/effective";
import { FILE_TREE_MENU_ACTION_PREFIX } from "../../desktop/file-tree-context-menu";
import { listenToDesktopMenuActions } from "../../desktop/menu-events";
import { matchesRuntimeKeymap } from "../../lib/keyboard";
import type { KeyboardShortcut } from "../../types";
import type { AppSettings } from "../settings/app-settings";
import { runtime } from "../runtime/editor-runtime";

export type DesktopCommandDispatcher = (id: string) => Promise<void>;

const BLOCK_EDIT_COMMANDS = new Set([
  "block.moveUp",
  "block.moveDown",
  "block.duplicate",
  "block.delete",
]);

const MENU_COMMANDS: Record<string, string> = {
  "md-editor:new": "file.new",
  "md-editor:open": "file.open",
  "md-editor:open-recent": "file.openRecent",
  "md-editor:open-folder": "file.openFolder",
  "md-editor:save": "file.save",
  "md-editor:save-as": "file.saveAs",
  "md-editor:settings": "settings.open",
  "md-editor:toggle-source": "view.toggleSource",
  "md-editor:toggle-sidebar-primary": "view.toggleSidebarPrimary",
  "md-editor:toggle-focus-mode": "view.toggleFocusMode",
  "md-editor:toggle-typewriter-mode": "view.toggleTypewriterMode",
  "md-editor:insert-table": "table.insert",
  "md-editor:cjk-typography": "edit.cjkTypography",
};

/** Only these editor actions also have an explicit command outside CodeMirror. */
function hasWindowFallback(id: string): boolean {
  return (
    id.startsWith("format.") ||
    id === "view.toggleSource" ||
    id === "editor.find" ||
    id === "editor.replace"
  );
}

export function createRuntimeKeyboardShortcuts(
  dispatchCommand: DesktopCommandDispatcher,
  settings: AppSettings,
) {
  const { occupied } = resolveDesktopShortcuts(settings.shortcuts, runtime.keymaps.list());
  const shortcuts: KeyboardShortcut[] = [];
  for (const { key, commandId, owner, reservedOnly } of occupied) {
    if (reservedOnly) continue;
    if (owner === "editor" && !hasWindowFallback(commandId)) continue;
    shortcuts.push({
      commandId,
      matches: (event) => matchesRuntimeKeymap(event, key),
      run: () => {
        void dispatchCommand(commandId);
      },
    });
  }
  return shortcuts;
}

export function bindRuntimeKeyboardShortcuts(
  dispatchCommand: DesktopCommandDispatcher,
  settings: AppSettings,
) {
  // keymap 来自 core，菜单、命令和快捷键共享同一组 command id，避免各自漂移。
  // 外部插件会在运行中注册或注销快捷键，所以匹配表不能只在绑定时建一次；
  // 但也不必每次按键都重建，按注册表版本号缓存，只在注册内容变化后重建。
  let cachedVersion = -1;
  let shortcuts: KeyboardShortcut[] = [];
  const currentShortcuts = () => {
    if (runtime.keymaps.version !== cachedVersion) {
      shortcuts = createRuntimeKeyboardShortcuts(dispatchCommand, settings);
      cachedVersion = runtime.keymaps.version;
    }
    return shortcuts;
  };
  let compositionTarget: EventTarget | null = null;
  const onCompositionStart = (event: Event) => {
    compositionTarget = event.target;
  };
  const clearComposition = (event: Event) => {
    if (compositionTarget === event.target) compositionTarget = null;
  };
  const listener = (event: KeyboardEvent) => {
    if (isSettingsShortcutCaptureTarget(event.target)) {
      return;
    }

    const shortcut = currentShortcuts().find((candidate) => candidate.matches(event));
    if (!shortcut) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (shortcut.commandId === "workspace.search") {
      // Some inputs compose outside CodeMirror, and a keydown can omit its IME flag.
      const editor = target?.closest?.<HTMLElement>("[data-desktop-editor-root] .cm-editor");
      if (target === compositionTarget || (editor && EditorView.findFromDOM(editor)?.composing))
        return;

      // Only the document's table cells and the two search surfaces may give up text focus.
      const input = target?.closest?.("input, textarea, select");
      const editable = target?.closest?.<HTMLElement>("[contenteditable]");
      if (
        input
          ? !input.matches(
              "[data-workspace-search-input], .cm-search-liquid-panel input.cm-search-input",
            )
          : editable?.isContentEditable &&
            !editable.matches(
              ".cm-content, .cm-content .cm-md-table-widget .cm-md-table-widget__cell-editor",
            )
      )
        return;
    }

    // 编辑器正文中的编辑命令由 CodeMirror 执行，宿主只处理正文以外的源码切换。
    // A retained editor selection does not mean the editor still owns keyboard focus.
    if (shortcut.commandId && BLOCK_EDIT_COMMANDS.has(shortcut.commandId)) {
      const content = getBlockShortcutContent(target);
      if (
        !content ||
        getBlockShortcutContent(content.ownerDocument.activeElement) !== content ||
        event.getModifierState("AltGraph")
      ) {
        return;
      }
    }

    if (
      target?.closest?.(".cm-content") &&
      shortcut.commandId &&
      hasWindowFallback(shortcut.commandId)
    ) {
      return;
    }

    // Source switching must not capture keystrokes in unrelated text inputs.
    if (
      shortcut.commandId === "view.toggleSource" &&
      isFormattingShortcutBlockedTarget(event.target)
    ) {
      return;
    }

    // Search is scoped to the editor and its own search panel, not other input fields.
    if (
      (shortcut.commandId === "editor.find" || shortcut.commandId === "editor.replace") &&
      isFormattingShortcutBlockedTarget(event.target) &&
      !target?.closest?.(".cm-search-liquid-panel")
    ) {
      return;
    }

    // 格式化快捷键只作用于编辑器正文。设置字段、搜索框、重命名框即使落在
    // `.cm-editor` 内部（搜索面板）也不能被 capture 监听 preventDefault。
    if (shortcut.commandId?.startsWith("format.")) {
      if (isFormattingShortcutBlockedTarget(event.target)) {
        return;
      }
      const isInsideEditor = Boolean(target?.closest?.(".cm-editor"));
      const isEditorActive = Boolean(
        typeof document !== "undefined" && document.activeElement?.closest?.(".cm-editor"),
      );
      if (!isInsideEditor && !isEditorActive) {
        return;
      }
    }

    event.preventDefault();
    shortcut.run(event);
  };

  window.addEventListener("compositionstart", onCompositionStart, true);
  window.addEventListener("compositionend", clearComposition, true);
  window.addEventListener("focusout", clearComposition, true);
  window.addEventListener("keydown", listener, true);
  return () => {
    window.removeEventListener("compositionstart", onCompositionStart, true);
    window.removeEventListener("compositionend", clearComposition, true);
    window.removeEventListener("focusout", clearComposition, true);
    window.removeEventListener("keydown", listener, true);
  };
}

interface ShortcutEventTarget {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

function getBlockShortcutContent(target: Element | null): Element | null {
  // Native form controls keep their own editing behavior, including inside the editor.
  if (!target?.closest || target.closest("input, textarea, select")) return null;
  return target.closest("[data-desktop-editor-root] .cm-content");
}

/**
 * 文本入口（input / textarea / select，以及编辑器以外的 contenteditable）
 * 不接收 format.*。`.cm-content` 是编辑器正文，仍然接收。
 * 不能用 `isContentEditable === false` 判断：那会把所有非可编辑节点都当成输入框。
 */
function isFormattingShortcutBlockedTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const element = target as ShortcutEventTarget;
  if (element.closest?.(".cm-content")) {
    return false;
  }
  const tag = element.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (element.isContentEditable === true && !element.closest?.(".cm-editor")) {
    return true;
  }
  return false;
}

function isSettingsShortcutCaptureTarget(target: EventTarget | null): boolean {
  if (typeof Element !== "undefined" && target instanceof Element) {
    return Boolean(target.closest('[data-settings-shortcut-input="true"]'));
  }
  if (
    target &&
    "closest" in target &&
    typeof (target as { closest?: unknown }).closest === "function"
  ) {
    return Boolean(
      (target as unknown as { closest: (s: string) => unknown }).closest(
        '[data-settings-shortcut-input="true"]',
      ),
    );
  }
  return false;
}

export function bindDesktopMenuCommands(dispatchCommand: DesktopCommandDispatcher) {
  return listenToDesktopMenuActions((action) => {
    if (action.startsWith(FILE_TREE_MENU_ACTION_PREFIX)) {
      return;
    }

    // 处理动态生成的最近文件菜单项。
    if (action.startsWith("md-editor:open-recent:")) {
      const index = parseInt(action.split(":")[2], 10);

      // 转成 controller 可以监听的浏览器事件。
      window.dispatchEvent(
        new CustomEvent("open-recent-file-by-index", {
          detail: { index },
        }),
      );
      return;
    }

    // 处理清空最近文件菜单项。
    if (action === "md-editor:clear-recent") {
      window.dispatchEvent(new CustomEvent("clear-recent-files"));
      return;
    }

    // “没有最近文件”只是占位项，不触发命令。
    if (action === "md-editor:no-recent") {
      return;
    }

    const commandId = MENU_COMMANDS[action];
    if (commandId) {
      void dispatchCommand(commandId);
    } else {
      console.warn("[Menu Event] No command mapped for action:", action);
    }
  });
}
