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
function folder(
  members: readonly string[],
  rootPath = "/docs",
  group = rootPath === "/docs" ? directory : `${rootPath}\\group`,
): MarkdownFolder {
  return {
    rootPath,
    rootName: "docs",
    tree: {
      kind: "directory",
      path: rootPath,
      name: "docs",
      children: [
        {
          kind: "directory",
          path: group,
          name: "group",
          children: members.map((path) => ({
            kind: "markdown",
            path,
            name: path.split(/[/\\]/u).at(-1)!,
          })),
        },
      ],
    },
  };
}

async function mount(members = paths, rootPath = "/docs") {
  const area = document.body.appendChild(document.createElement("div"));
  const root = createRoot(area);
  const originalStore = useFileTreeStore.getState();
  const deleteTreeItem = vi.fn<RuntimeFileService["deleteTreeItem"]>();
  const fileService = { deleteTreeItem } as RuntimeFileService;
  const workspaceSession = 27;
  const writeFolder = (next: readonly string[], group?: string) =>
    useFileTreeStore.setState({ folder: folder(next, rootPath, group) });
  useFileTreeStore.setState({ workspaceSession, folder: folder(members, rootPath) });
  localStorage.setItem(`md-editor:file-tree:collapsed:${encodeURIComponent(rootPath)}`, "[]");

  function Host() {
    const menu = useFileTreeContextMenu();
    const tree = useFileTreeStore((state) => state.folder?.tree);
    const memory = useRef(null);
    return (
      <EditorUiProvider markdown="" showToast={() => {}}>
        <div data-tree-root={tree?.path} />
        <button id="elsewhere">Elsewhere</button>
        <FileTreePanel
          fileService={fileService}
          focusMemory={memory}
          showContextMenu={menu.openContextMenu}
          contextMenuOpenRef={menu.contextMenuOpenRef}
          pendingTreeReveal={null}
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
      Array.from(area.querySelectorAll<HTMLElement>("[data-file-tree-item]")).find(
        (row) => row.dataset.fileTreeItem === path,
      ) ?? null,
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
  "restores tree focus after deletion (%s)",
  async (mode) => {
    const members = mode === "empty" ? paths.slice(0, 1) : paths;
    const removed = mode === "previous" ? members.at(-1)! : members[0]!;
    const host = await mount(members);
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
          ? host.row(directory)
          : mode === "left"
            ? host.select("#elsewhere")
            : host.row(paths[1]!);
      expect(document.activeElement).toBe(target);
    } finally {
      await host.dispose();
    }
  },
);

it.each(["focused row", "open menu"] as const)(
  "restores the nearest Windows parent when refresh removes the %s source",
  async (from) => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const rootPath = String.raw`C:\docs`;
    const group = String.raw`C:\docs\GROUP`;
    const member = String.raw`C:\docs\group\a-note.md`;
    const host = await mount([member], rootPath);
    try {
      const source = host.row(member);
      await act(async () => {
        if (from === "open menu") host.open(source);
        else source.focus();
      });
      await act(async () => host.writeFolder([], group));
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(host.row(group));
      expect(host.row(group).tabIndex).toBe(0);
    } finally {
      await host.dispose();
      platform.mockRestore();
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
