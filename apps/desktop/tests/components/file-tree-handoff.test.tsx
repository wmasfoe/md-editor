// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { EditorUiProvider } from "@md-editor/app-ui";
import type { MarkdownFolder, RuntimeFileService } from "@md-editor/file-system";
import { expect, it, vi } from "vitest";
import { FileTreePanel } from "../../src/components/FileTreePanel/FileTreePanel";
import { FileTreeContextMenu } from "../../src/components/FileTreePanel/FileTreeContextMenu";
import { useFileTreeContextMenu } from "../../src/components/FileTreePanel/use-file-tree-context-menu";
import { useFileTreeStore } from "../../src/app/stores/file-tree-store";
import { useConfirmationStore } from "../../src/app/stores/confirmation-store";

vi.mock("../../src/app/context/DesktopEditorActionsContext", () => ({
  useDesktopEditorActions: () => ({}),
}));
vi.mock("../../src/app/ai/style-learning/use-file-tree-style-learning", () => ({
  useFileTreeStyleLearning: () => ({ itemFor: () => null }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const directory = "/docs/group";
const paths = ["a", "b", "c"].map((name) => `${directory}/${name}-note.md`);
function folder(members: readonly string[]): MarkdownFolder {
  return {
    rootPath: "/docs",
    rootName: "docs",
    tree: {
      kind: "directory",
      path: "/docs",
      name: "docs",
      children: [
        {
          kind: "directory",
          path: directory,
          name: "group",
          children: members.map((path) => ({
            kind: "markdown",
            path,
            name: path.split("/").at(-1)!,
          })),
        },
      ],
    },
  };
}

async function mount(searchQuery = "", members = paths) {
  const area = document.body.appendChild(document.createElement("div"));
  const root = createRoot(area);
  const originalStore = useFileTreeStore.getState();
  const deleteTreeItem = vi.fn<RuntimeFileService["deleteTreeItem"]>();
  const fileService = { deleteTreeItem } as RuntimeFileService;
  const workspaceSession = 27;
  const writeFolder = (next: readonly string[]) =>
    useFileTreeStore.setState({ folder: folder(next) });
  useFileTreeStore.setState({ workspaceSession, folder: folder(members) });
  localStorage.setItem("md-editor:file-tree:collapsed:%2Fdocs", "[]");

  function Host() {
    const menu = useFileTreeContextMenu();
    const tree = useFileTreeStore((state) => state.folder?.tree);
    const query = useRef<HTMLInputElement>(null);
    const memory = useRef(null);
    return (
      <EditorUiProvider markdown="" showToast={() => {}}>
        <div data-tree-root={tree?.path} />
        <input id="query" ref={query} />
        <button id="elsewhere">Elsewhere</button>
        <FileTreePanel
          fileService={fileService}
          searchQuery={searchQuery}
          searchInputRef={query}
          focusMemory={memory}
          showContextMenu={menu.openContextMenu}
          contextMenuOpenRef={menu.contextMenuOpenRef}
          pendingTreeReveal={null}
          revealTreeMember={async () => "missing"}
        />
        {menu.contextMenu ? (
          <FileTreeContextMenu
            menu={menu.contextMenu}
            onClose={menu.dismissContextMenu}
            onRunAction={menu.runContextMenuAction}
            onBindElement={menu.bindContextMenuFocus}
            isCurrent={menu.isContextMenuCurrent}
          />
        ) : null}
      </EditorUiProvider>
    );
  }
  await act(async () => root.render(<Host />));

  return {
    select: (selector: string) => area.querySelector<HTMLElement>(selector)!,
    row: (path: string) =>
      area.querySelector<HTMLElement>(
        searchQuery ? `button[title="${path}"]` : `[data-file-tree-item="${path}"]`,
      )!,
    open: (element: HTMLElement) =>
      element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    menuItem: (text: string) =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
        (button) => button.textContent === text,
      )!,
    deleteTreeItem,
    writeFolder,
    async dispose() {
      useConfirmationStore.getState().resolveConfirmation("cancel");
      await act(async () => root.unmount());
      area.remove();
      useFileTreeStore.setState(originalStore);
      localStorage.clear();
    },
  };
}

it.each(["editor", "menu"] as const)(
  "stops invalid-menu focus handoff when %s takes focus synchronously",
  async (target) => {
    const host = await mount();
    try {
      await act(async () => host.open(host.row(paths[0]!)));
      host.row(directory).addEventListener(
        "focus",
        () => {
          if (target === "editor") host.select("#elsewhere").focus();
          else host.open(host.row(paths[1]!));
        },
        { once: true },
      );
      await act(async () => host.writeFolder(paths.slice(1)));
      const actual =
        target === "editor"
          ? document.activeElement
          : document.querySelector('[role="menu"]')?.getAttribute("aria-label");
      expect(actual).toBe(target === "editor" ? host.select("#elsewhere") : "b-note.md");
    } finally {
      await host.dispose();
    }
  },
);

it.each(["next", "previous", "empty", "left"] as const)(
  "restores filename search focus after deletion (%s)",
  async (mode) => {
    const members = mode === "empty" ? paths.slice(0, 1) : paths;
    const removed = mode === "previous" ? members.at(-1)! : members[0]!;
    const host = await mount("note", members);
    try {
      const receipt =
        Promise.withResolvers<Awaited<ReturnType<RuntimeFileService["deleteTreeItem"]>>>();
      host.deleteTreeItem.mockReturnValue(receipt.promise);
      await act(async () => host.open(host.row(removed)));
      await act(async () => host.menuItem("删除").click());
      expect(useConfirmationStore.getState().confirmation).not.toBeNull();
      await act(async () => useConfirmationStore.getState().resolveConfirmation("confirm"));
      if (mode === "left") host.select("#elsewhere").focus();
      await act(async () =>
        receipt.resolve({
          folder: folder(members.filter((path) => path !== removed)),
          affectedPath: removed,
        }),
      );
      expect(host.row(removed)).toBeNull();
      const target =
        mode === "empty"
          ? host.select("#query")
          : mode === "left"
            ? host.select("#elsewhere")
            : host.row(paths[1]!);
      expect(document.activeElement).toBe(target);
    } finally {
      await host.dispose();
    }
  },
);

it.each(["mouse", "keyboard", "blur", "round-trip", "replace"] as const)(
  "validates new-file ownership for %s activation",
  async (mode) => {
    const host = await mount();
    try {
      const opener = host.row(directory);
      await act(async () => host.open(opener));
      if (mode === "blur" || mode === "round-trip" || mode === "replace") {
        opener.addEventListener(
          "focus",
          () => {
            if (mode === "replace") host.open(opener);
            else {
              host.select("#elsewhere").focus();
              if (mode === "round-trip") opener.focus();
            }
          },
          { once: true },
        );
      }
      const action = host.menuItem("新建文件");
      await act(async () => {
        if (mode === "mouse") action.click();
        else
          action.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
          );
      });
      expect(Boolean(host.select("[data-file-tree-inline-input]"))).toBe(
        mode === "mouse" || mode === "keyboard",
      );
      expect(Boolean(document.querySelector('[role="menu"]'))).toBe(mode === "replace");
    } finally {
      await host.dispose();
    }
  },
);
