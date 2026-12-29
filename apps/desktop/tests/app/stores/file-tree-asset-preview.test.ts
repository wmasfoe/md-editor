/**
 * @file file-tree-asset-preview.test.ts
 * @description
 * 资源预览跟随文件树变更的 store 接线：纯函数规则在 `tests/file-tree-mutations.test.ts`
 * 里锁住，这里证明 `applyFileTreeMutation` 真的把它接到 `openedAsset` 上，
 * 以及工作区根目录消失（`clearFolder`）时不会留下指向空文件的预览面板。
 */
import type {
  FileTreeMutationResult,
  MarkdownFolder,
  RuntimeFileService,
} from "@md-editor/file-system";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { attachMainWindowWorkspaceSession } from "../../../src/app/main-window-workspace";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import { useConfirmationStore } from "../../../src/app/stores/confirmation-store";
import { useDocumentUiStore } from "../../../src/app/stores/document-ui-store";
import { useFileTreeStore } from "../../../src/app/stores/file-tree-store";
import { useToastStore } from "../../../src/app/stores/toast-store";

// 改名会调度链接修复：那是事后提醒，与本文件的断言无关，替换掉以免拉起索引扫描。
const linkUpdate = vi.hoisted(() => ({
  captureScanGeneration: vi.fn(() => 0),
  scheduleLinkUpdateAfterPathChange: vi.fn(),
}));

vi.mock("../../../src/app/stores/link-update-store", () => ({
  captureScanGeneration: linkUpdate.captureScanGeneration,
  publishLinkWorkspaceSession: vi.fn(),
  scheduleLinkUpdateAfterPathChange: linkUpdate.scheduleLinkUpdateAfterPathChange,
}));

const PREVIEWED = { name: "img.png", path: "/docs/assets/img.png" };

const folder: MarkdownFolder = {
  rootPath: "/docs",
  rootName: "docs",
  tree: {
    kind: "directory",
    name: "docs",
    path: "/docs",
    children: [
      {
        kind: "directory",
        name: "assets",
        path: "/docs/assets",
        children: [
          { kind: "asset", name: "img.png", path: "/docs/assets/img.png" },
          { kind: "asset", name: "other.png", path: "/docs/assets/other.png" },
        ],
      },
      { kind: "markdown", name: "a.md", path: "/docs/a.md" },
    ],
  },
};

function treeNode(path: string) {
  const find = (node: MarkdownFolder["tree"]): MarkdownFolder["tree"] | null => {
    if (node.path === path) return node;
    for (const child of node.children ?? []) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };

  const found = find(folder.tree);
  if (!found) throw new Error(`missing fixture node: ${path}`);
  return found;
}

function fileServiceWith(overrides: Partial<RuntimeFileService>): RuntimeFileService {
  return overrides as unknown as RuntimeFileService;
}

beforeAll(attachMainWindowWorkspaceSession);

beforeEach(() => {
  linkUpdate.captureScanGeneration.mockReset();
  linkUpdate.captureScanGeneration.mockReturnValue(0);
  linkUpdate.scheduleLinkUpdateAfterPathChange.mockReset();
  useFileTreeStore.setState({ folder });
  useDocumentUiStore.setState({ openedAsset: PREVIEWED });
  useToastStore.getState().showToast(null);
  // 删除前有确认框：单测里直接答应，测的是确认之后的行为。
  useConfirmationStore.setState({ requestConfirmation: async () => "confirm" });
  runtime.document.replaceDocument(
    { markdown: "draft\n", savedMarkdown: "saved\n", filePath: null },
    { kind: "command", commandId: "test.reset" },
  );
});

describe("asset preview follows a tree rename", () => {
  it("relocates the preview and renames its title when the image is renamed", async () => {
    const rename = vi.fn(async (): Promise<FileTreeMutationResult> => ({
      folder,
      affectedPath: "/docs/assets/cover.png",
    }));

    await useFileTreeStore
      .getState()
      .renameTreeItem(
        fileServiceWith({ renameTreeItem: rename }),
        treeNode("/docs/assets/img.png"),
        "cover.png",
      );

    expect(useDocumentUiStore.getState().openedAsset).toEqual({
      path: "/docs/assets/cover.png",
      name: "cover.png",
    });
  });

  it("keeps the preview on its relative path when its folder is renamed", async () => {
    const rename = vi.fn(async (): Promise<FileTreeMutationResult> => ({
      folder,
      affectedPath: "/docs/media",
    }));

    await useFileTreeStore
      .getState()
      .renameTreeItem(
        fileServiceWith({ renameTreeItem: rename }),
        treeNode("/docs/assets"),
        "media",
      );

    expect(useDocumentUiStore.getState().openedAsset).toEqual({
      path: "/docs/media/img.png",
      name: "img.png",
    });
  });

  it("leaves the preview alone when another file is renamed", async () => {
    const rename = vi.fn(async (): Promise<FileTreeMutationResult> => ({
      folder,
      affectedPath: "/docs/assets/renamed.png",
    }));

    await useFileTreeStore
      .getState()
      .renameTreeItem(
        fileServiceWith({ renameTreeItem: rename }),
        treeNode("/docs/assets/other.png"),
        "renamed.png",
      );

    expect(useDocumentUiStore.getState().openedAsset).toEqual(PREVIEWED);
  });
});

describe("asset preview follows a tree delete", () => {
  it("closes the preview when the previewed image is deleted", async () => {
    const remove = vi.fn(async (): Promise<FileTreeMutationResult> => ({
      folder,
      affectedPath: null,
    }));

    await useFileTreeStore
      .getState()
      .deleteTreeItem(
        fileServiceWith({ deleteTreeItem: remove }),
        treeNode("/docs/assets/img.png"),
      );

    expect(useDocumentUiStore.getState().openedAsset).toBeNull();
  });

  it("keeps the preview when another file is deleted", async () => {
    const remove = vi.fn(async (): Promise<FileTreeMutationResult> => ({
      folder,
      affectedPath: null,
    }));

    await useFileTreeStore
      .getState()
      .deleteTreeItem(
        fileServiceWith({ deleteTreeItem: remove }),
        treeNode("/docs/assets/other.png"),
      );

    expect(useDocumentUiStore.getState().openedAsset).toEqual(PREVIEWED);
  });
});

describe("asset preview when the workspace root disappears", () => {
  it("closes the preview with the folder: the file it points at is gone too", () => {
    useFileTreeStore.getState().clearFolder();

    expect(useFileTreeStore.getState().folder).toBeNull();
    expect(useDocumentUiStore.getState().openedAsset).toBeNull();
  });
});
