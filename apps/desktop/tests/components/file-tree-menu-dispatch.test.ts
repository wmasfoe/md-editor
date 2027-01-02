// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { FileTreeContextMenu } from "../../src/components/FileTreePanel/FileTreeContextMenu";
import {
  useFileTreeContextMenu,
  type FileTreeMenuRenameTarget,
} from "../../src/components/FileTreePanel/use-file-tree-context-menu";
import { useFileTreeStore } from "../../src/app/stores/file-tree-store";
import {
  listenToNativeFileTreeContextMenuActions,
  showNativeFileTreeContextMenu,
} from "../../src/desktop/file-tree-context-menu";
import nativeWire from "../fixtures/file-tree-native-menu.json";

const native = vi.hoisted(() => ({
  enabled: false,
  invoke: vi.fn(async (_command: string, _args: unknown) => undefined),
  listener: null as null | ((event: { payload: string }) => void),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke, isTauri: () => native.enabled }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (_name: string, callback: typeof native.listener) => {
      native.listener = callback;
      return () => {
        native.listener = null;
      };
    },
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sourcePath = "/docs/note.md";
const session = 19;
const folder = {
  rootName: "docs",
  rootPath: "/docs",
  tree: {
    kind: "directory" as const,
    name: "docs",
    path: "/docs",
    children: [{ kind: "markdown" as const, name: "note.md", path: sourcePath }],
  },
};

const renameItem = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "重命名",
  )!;

async function mount(nativeMenu = false) {
  native.enabled = nativeMenu;
  native.invoke.mockClear();
  useFileTreeStore.setState((state) => ({ ...state, folder, workspaceSession: session }));
  const area = document.body.appendChild(document.createElement("div"));
  const root = createRoot(area);
  const treeRename = vi.fn<(target: FileTreeMenuRenameTarget) => void>();
  const searchRename = vi.fn<(target: FileTreeMenuRenameTarget) => void>();
  const restoreSearchFocus = vi.fn(() => area.querySelector<HTMLElement>("#search")?.focus());
  let searchCurrent = true;
  let searchVersion = 0;
  let renderedController: ReturnType<typeof useFileTreeContextMenu>;

  function Host() {
    const controller = useFileTreeContextMenu();
    renderedController = controller;
    const trigger = (name: string, rename: typeof treeRename, isCurrent: () => boolean) =>
      createElement(
        "button",
        {
          key: name === "search" ? searchVersion : name,
          id: name,
          onContextMenu: (event) =>
            controller.openContextMenu(event, {
              workspaceSession: session,
              sourcePath,
              trigger: event.currentTarget,
              isCurrent,
              onRequestRename: rename,
              onRestoreFocus: name === "search" ? restoreSearchFocus : undefined,
            }),
        },
        name,
      );
    return createElement(
      "div",
      null,
      trigger("tree", treeRename, () => true),
      trigger("search", searchRename, () => searchCurrent),
      controller.contextMenu
        ? createElement(FileTreeContextMenu, {
            menu: controller.contextMenu,
            onClose: controller.dismissContextMenu,
            onRunAction: controller.runContextMenuAction,
            onBindElement: controller.bindContextMenuFocus,
            isCurrent: controller.isContextMenuCurrent,
          })
        : null,
    );
  }
  await act(async () => root.render(createElement(Host)));

  const open = (id: "tree" | "search") =>
    act(() => {
      area
        .querySelector(`#${id}`)!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
  return {
    area,
    open,
    renameItem,
    rememberDismiss: () => {
      const model = renderedController.contextMenu!;
      return () => renderedController.dismissContextMenu(model, true);
    },
    treeRename,
    searchRename,
    close: () => act(() => renderedController.closeContextMenu()),
    restoreSearchFocus,
    replaceSearchTrigger: () =>
      act(() => {
        searchVersion += 1;
        root.render(createElement(Host));
      }),
    invalidateSearch: () => {
      searchCurrent = false;
    },
    dispose: () => {
      act(() => root.unmount());
      area.remove();
    },
  };
}

describe("file tree menu command origin", () => {
  it("an obsolete dismiss callback cannot close a replacement menu", async () => {
    const host = await mount();
    try {
      host.open("tree");
      const dismiss = host.rememberDismiss();
      host.open("search");
      act(dismiss);
      act(() => host.renameItem().click());
      expect(host.treeRename).not.toHaveBeenCalled();
      expect(host.searchRename).toHaveBeenCalledTimes(1);
    } finally {
      host.dispose();
    }
  });

  it("dispatches once to the originating view and Escape returns to its actual trigger", async () => {
    const host = await mount();
    try {
      host.open("tree");
      const item = host.renameItem();
      act(() => {
        item.click();
        item.click();
      });
      expect(host.treeRename).toHaveBeenCalledTimes(1);
      expect(host.treeRename).toHaveBeenCalledWith({ workspaceSession: session, sourcePath });
      expect(host.searchRename).not.toHaveBeenCalled();

      host.open("search");
      const focused = document.activeElement!;
      act(() =>
        focused.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      );
      expect(document.activeElement).toBe(host.area.querySelector("#search"));

      host.open("search");
      act(() => host.renameItem().click());
      expect(host.searchRename).toHaveBeenCalledTimes(1);
      expect(host.searchRename).toHaveBeenCalledWith({ workspaceSession: session, sourcePath });
      expect(host.treeRename).toHaveBeenCalledTimes(1);
    } finally {
      host.dispose();
    }
  });

  it("rejects a replaced view or reopened workspace even if the original member path still exists", async () => {
    const host = await mount();
    try {
      host.open("search");
      host.invalidateSearch();
      act(() => host.renameItem().click());
      expect(host.searchRename).not.toHaveBeenCalled();

      host.open("tree");
      useFileTreeStore.setState((state) => ({ ...state, workspaceSession: session + 1 }));
      act(() => host.renameItem().click());
      expect(host.treeRename).not.toHaveBeenCalled();
    } finally {
      host.dispose();
    }
  });

  it("hands off focus once to a redrawn source, without dispatching the old command", async () => {
    const host = await mount();
    try {
      host.open("search");
      const previous = host.area.querySelector("#search");
      const obsoleteAction = host.renameItem();
      host.replaceSearchTrigger();
      expect(host.restoreSearchFocus).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(host.area.querySelector("#search"));
      expect(document.activeElement).not.toBe(previous);
      act(() => obsoleteAction.click());
      expect(host.searchRename).not.toHaveBeenCalled();

      host.open("search");
      host.invalidateSearch();
      host.replaceSearchTrigger();
      expect(host.restoreSearchFocus).toHaveBeenCalledTimes(1);
    } finally {
      host.dispose();
    }
  });

  it("does not restore focus after external navigation or a session change", async () => {
    const host = await mount();
    const external = document.body.appendChild(document.createElement("button"));
    try {
      host.open("search");
      act(() => external.focus());
      host.replaceSearchTrigger();
      expect(document.activeElement).toBe(external);
      expect(host.restoreSearchFocus).not.toHaveBeenCalled();

      host.open("search");
      useFileTreeStore.setState((state) => ({ ...state, workspaceSession: session + 1 }));
      host.replaceSearchTrigger();
      expect(host.restoreSearchFocus).not.toHaveBeenCalled();
      expect(document.querySelector("[role=menu]")).toBeNull();
    } finally {
      external.remove();
      host.dispose();
    }
  });

  it("correlates the native callback with the popup that was invoked", async () => {
    const host = await mount(true);
    try {
      host.open("tree");
      host.open("search");
      const instances = native.invoke.mock.calls.map(
        ([, value]) => (value as { request: { menuInstance: string } }).request.menuInstance,
      );
      const dispatch = (instance: string) =>
        act(() => native.listener?.({ payload: `md-editor:file-tree:${instance}:rename` }));
      dispatch(instances[0]!);
      expect(host.treeRename).not.toHaveBeenCalled();
      expect(host.searchRename).not.toHaveBeenCalled();
      dispatch(instances[1]!);
      dispatch(instances[1]!);
      expect(host.searchRename).toHaveBeenCalledTimes(1);
    } finally {
      host.dispose();
    }
  });

  it("exchanges the same request and action ID as the Rust menu", async () => {
    native.enabled = true;
    native.invoke.mockClear();
    const handler = vi.fn();
    const unlisten = listenToNativeFileTreeContextMenuActions(handler);
    try {
      await showNativeFileTreeContextMenu({
        ...nativeWire.arguments.request,
        styleLearning: "restore",
      });
      expect(native.invoke.mock.calls).toEqual([[nativeWire.command, nativeWire.arguments]]);
      for (const payload of [
        "md-editor:rename",
        "md-editor:file-tree:rename",
        `${nativeWire.renameEvent}:extra`,
        nativeWire.renameEvent.replace(/rename$/u, "unknown"),
      ]) {
        native.listener?.({ payload });
      }
      expect(handler).not.toHaveBeenCalled();
      native.listener?.({ payload: nativeWire.renameEvent });
      expect(handler.mock.calls).toEqual([[nativeWire.arguments.request.menuInstance, "rename"]]);
    } finally {
      unlisten?.();
      native.enabled = false;
    }
  });

  it("leaves focus at the native opener when dismissed and ignores its late action", async () => {
    const host = await mount(true);
    try {
      host.open("tree");
      const trigger = host.area.querySelector("#tree");
      const args = native.invoke.mock.lastCall?.[1] as typeof nativeWire.arguments;
      expect(document.activeElement).toBe(trigger);
      host.close();
      await act(async () => {
        native.listener?.({ payload: `md-editor:file-tree:${args.request.menuInstance}:rename` });
      });
      expect(host.treeRename).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(trigger);
    } finally {
      host.dispose();
    }
  });
});
