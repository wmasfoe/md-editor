// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI_SETTINGS } from "@md-editor/ai";
import { STYLE_DOCUMENT_VERSION } from "@md-editor/ai/style-contract";

vi.mock("../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings: {
      ai: {
        ...DEFAULT_AI_SETTINGS,
        styleLearning: { ...DEFAULT_AI_SETTINGS.styleLearning, enabled: true },
      },
    },
  }),
}));

const invoke = vi.hoisted(() =>
  vi.fn(async (command: string) =>
    command === "load_style_learning_document"
      ? { version: 1, workspaces: {} }
      : command === "save_style_learning_document"
        ? 1
        : null,
  ),
);
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import { FileTreeContextMenu } from "../../src/components/FileTreePanel/FileTreeContextMenu";
import { FILE_TREE_CONTEXT_MENU_ACTION } from "../../src/desktop/file-tree-context-menu";
import {
  excludeStylePath,
  isStylePathExcluded,
  restoreStylePath,
} from "../../src/app/ai/style-learning/style-exclusions";
import { useStyleLearningStore } from "../../src/app/ai/style-learning/style-learning-store";
import { useFileTreeStyleLearning } from "../../src/app/ai/style-learning/use-file-tree-style-learning";
import { useFileTreeStore } from "../../src/app/stores/file-tree-store";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const node = { kind: "markdown", name: "a.md", path: "/notes/diary/a.md" } as never;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  invoke.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("file tree style learning menu", () => {
  it("I-17: shows the exclude item only when style learning offers it, and runs it without a dialog", () => {
    const onRunAction = vi.fn();
    const menu = { x: 0, y: 0, node, canCreate: true, canRename: true, canDelete: true };
    act(() =>
      root.render(
        createElement(FileTreeContextMenu, {
          menu,
          onClose: vi.fn(),
          onRunAction,
        }),
      ),
    );
    const menuSurface = document.body.querySelector(".ink-glass-surface")!;
    expect(menuSurface.parentElement).toBe(document.body);
    expect(menuSurface.textContent).not.toContain("风格学习");

    act(() =>
      root.render(
        createElement(FileTreeContextMenu, {
          menu: { ...menu, styleLearning: "exclude" },
          onClose: vi.fn(),
          onRunAction,
        }),
      ),
    );
    const item = [...menuSurface.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("不参与风格学习"),
    )!;
    act(() => item.click());
    expect(onRunAction).toHaveBeenCalledWith(
      { ...menu, styleLearning: "exclude" },
      FILE_TREE_CONTEXT_MENU_ACTION.styleExclude,
    );
    expect(document.querySelector("[role=dialog]")).toBeNull();

    act(() =>
      root.render(
        createElement(FileTreeContextMenu, {
          menu: { ...menu, styleLearning: "restore" },
          onClose: vi.fn(),
          onRunAction,
        }),
      ),
    );
    expect(menuSurface.textContent).toContain("恢复参与风格学习");
  });

  it("stores exclusions in app data and matches directory prefixes", async () => {
    const excluded = await excludeStylePath("/notes", "diary");
    expect(invoke).toHaveBeenCalledWith("save_style_learning_document", {
      kind: "exclusions",
      document: { version: 1, workspaces: { "/notes": ["diary"] } },
      expectedRevision: 0,
    });
    expect(isStylePathExcluded(excluded, "/notes", "diary/a.md")).toBe(true);
    expect(isStylePathExcluded(excluded, "/notes", "diary-public.md")).toBe(false);
    expect(useStyleLearningStore.getState().exclusions).toEqual(excluded);

    // 磁盘上已是排除后的文档（revision 1），恢复基于它写入。
    invoke.mockImplementationOnce(async () => excluded);
    const restored = await restoreStylePath("/notes", "diary");
    expect(restored.workspaces["/notes"]).toEqual([]);
  });

  it("uses the document version and applies the engine's path matching in the menu", () => {
    expect(useStyleLearningStore.getInitialState().exclusions.version).toBe(STYLE_DOCUMENT_VERSION);
    const rootPath = "C:\\notes";
    const folder: MarkdownFileTreeNode = {
      kind: "directory",
      name: "notes",
      path: rootPath,
      children: [],
    };
    useFileTreeStore.setState({ folder: { rootPath, rootName: "notes", tree: folder } });
    const exclusions = {
      version: STYLE_DOCUMENT_VERSION,
      workspaces: { [rootPath]: ["diary//", "exact.md"] },
    } as const;
    useStyleLearningStore.getState().setExclusions(exclusions);

    const paths = [
      ["C:\\notes\\diary", "diary", "restore"],
      ["C:\\notes\\diary\\a.md", "diary/a.md", "restore"],
      ["C:\\notes\\diary-public.md", "diary-public.md", "exclude"],
      ["C:\\notes\\exact.md", "exact.md", "restore"],
      ["C:\\notes-old\\diary\\a.md", null, null],
    ] as const;
    const record = vi.fn();
    function Probe() {
      const { itemFor } = useFileTreeStyleLearning();
      record(paths.map(([path]) => itemFor({ ...folder, path })));
      return null;
    }
    act(() => root.render(createElement(Probe)));
    expect(record).toHaveBeenCalledWith(paths.map(([, , expected]) => expected));
    const engineMatches = paths.flatMap(([, relative]) =>
      relative ? [isStylePathExcluded(exclusions, rootPath, relative)] : [],
    );
    expect(engineMatches).toEqual([true, true, false, true]);
  });
});
