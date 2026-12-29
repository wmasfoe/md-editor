// @vitest-environment jsdom
/**
 * @file file-tree-show-opened-folder.test.ts
 * @description 「打开文件夹 → 侧栏展开」必须走 `setSidebarVisible` 这个唯一入口。
 *
 * 这条契约不是风格问题：绕过入口直接写 `setIsSidebarVisible(true)` 就没有 t0 几何快照、
 * 没有 `cancelReveal`、没有 `markToggled`，于是从折叠态打开文件夹时侧栏会**瞬间跳开**，
 * 而不是走 260ms 的展开编排（`data-panel-motion` 永远停在 idle）。
 */
import type { MarkdownFolder, RuntimeFileService } from "@md-editor/file-system";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { attachMainWindowWorkspaceSession } from "../../../src/app/main-window-workspace";
import { applicationWorkspaceOperations } from "../../../src/app/runtime/workspace-operations";
import {
  beginWorkspaceNavigation,
  canCommitWorkspaceSearch,
  endWorkspaceNavigation,
  getWorkspaceUserNavigationVersion,
  useFileTreeStore,
} from "../../../src/app/stores/file-tree-store";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import { useSidebarChromeStore } from "../../../src/app/stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../../../src/app/stores/sidebar-motion-store";
import { useSidebarStore } from "../../../src/app/stores/sidebar-store";
import { prepareWorkspaceImageRefresh } from "../../../src/app/controller/use-workspace-folder-watch";
import { createWorkspaceSearchPorts } from "../../../src/app/search/workspace-search-scope";
import { createWorkspaceTextSearch } from "../../../src/app/search/workspace-search";

const folder: MarkdownFolder = {
  rootPath: "/docs",
  rootName: "docs",
  tree: {
    kind: "directory",
    name: "docs",
    path: "/docs",
    children: [{ kind: "markdown", name: "open.md", path: "/docs/open.md" }],
  },
};

beforeAll(attachMainWindowWorkspaceSession);

beforeEach(() => {
  useFileTreeStore.setState({ folder: null });
  useSidebarStore.setState({ isSidebarVisible: true, sidebarMode: "outline" });
  useSidebarChromeStore.setState({
    hold: null,
    announcementId: 0,
    focusVacatesOnToggle: false,
    revealFocusRequest: 0,
    handleFocusRequest: 0,
  });
  useSidebarMotionStore.setState({ request: null, active: false });
});

describe("showOpenedFolder 走侧栏显隐的唯一入口", () => {
  it("从折叠态打开文件夹：取消停留窗口 + 发出展开运动请求（动画来源），不抢焦点", () => {
    useSidebarStore.setState({ isSidebarVisible: false });
    // 折叠态下把手正在「提示停留」：打开文件夹必须立刻结束它
    useSidebarChromeStore.setState({ hold: { id: 1, from: 0, until: 60_000 } });

    useFileTreeStore.getState().showOpenedFolder(folder);

    expect(useFileTreeStore.getState().folder).toBe(folder);
    expect(useSidebarStore.getState().isSidebarVisible).toBe(true);
    expect(useSidebarStore.getState().sidebarMode).toBe("files");

    // 统一入口的可观测后果：停留窗口被取消、发出展开运动请求（aside 才有 260ms 展开）
    expect(useSidebarChromeStore.getState().hold).toBeNull();
    expect(useSidebarMotionStore.getState().request?.direction).toBe("expand");
    expect(useSidebarMotionStore.getState().active).toBe(true);

    // 打开文件夹既不是键盘把手展开，也不是收起：不抢焦点、不播报
    expect(useSidebarChromeStore.getState().revealFocusRequest).toBe(0);
    expect(useSidebarChromeStore.getState().announcementId).toBe(0);
  });

  it("侧栏本来就展开：同值 no-op，不重复起一次运动", () => {
    useSidebarStore.setState({ isSidebarVisible: true });

    useFileTreeStore.getState().showOpenedFolder(folder);

    expect(useFileTreeStore.getState().folder).toBe(folder);
    expect(useSidebarStore.getState().sidebarMode).toBe("files");
    expect(useSidebarMotionStore.getState().request).toBeNull();
  });
});

describe("file tree workspace sessions", () => {
  it("reconciles a saved path when the navigation confirmed by that save cancels", async () => {
    useFileTreeStore.getState().showOpenedFolder(folder);
    const intent = beginWorkspaceNavigation();
    runtime.document.replaceDocument(
      { filePath: "/saved/note.md", markdown: "persisted", savedMarkdown: "persisted" },
      { kind: "command", commandId: "fixture.saved" },
    );
    const savedFolder = {
      rootPath: "/saved",
      rootName: "saved",
      tree: { ...folder.tree, path: "/saved", children: [] },
    };
    const refreshFolder = vi.fn(async () => savedFolder);
    await useFileTreeStore
      .getState()
      .refreshFolderForDocumentPath(
        { refreshFolder } as unknown as RuntimeFileService,
        "/saved/note.md",
      );
    expect(refreshFolder).not.toHaveBeenCalled();
    endWorkspaceNavigation(intent);
    await vi.waitFor(() => expect(useFileTreeStore.getState().folder).toBe(savedFolder));
    expect(runtime.document.getSnapshot().markdown).toBe("persisted");
  });

  it("does not claim a navigation intent while refreshing the same root", async () => {
    useFileTreeStore.getState().showOpenedFolder(folder);
    runtime.document.replaceDocument(
      { filePath: "/docs/open.md", markdown: "saved", savedMarkdown: "saved" },
      { kind: "command", commandId: "fixture.saved" },
    );
    const session = useFileTreeStore.getState().workspaceSession;
    const version = getWorkspaceUserNavigationVersion();
    let finish!: (value: MarkdownFolder) => void;
    const refreshFolder = vi.fn(
      () =>
        new Promise<MarkdownFolder>((resolve) => {
          finish = resolve;
        }),
    );
    const pending = useFileTreeStore
      .getState()
      .refreshFolderForDocumentPath(
        { refreshFolder } as unknown as RuntimeFileService,
        "/docs/open.md",
      );
    expect(canCommitWorkspaceSearch(session, version)).toBe(true);
    finish({ ...folder });
    await pending;
    expect(canCommitWorkspaceSearch(session, version)).toBe(true);
  });

  it("does not publish a prepared root when the shared guard is busy", async () => {
    useFileTreeStore.getState().showOpenedFolder(folder);
    const session = useFileTreeStore.getState().workspaceSession;
    runtime.document.replaceDocument(
      { filePath: "/saved/note.md", markdown: "persisted", savedMarkdown: "persisted" },
      { kind: "command", commandId: "fixture.saved" },
    );
    const savedFolder = {
      rootPath: "/saved",
      rootName: "saved",
      tree: { ...folder.tree, path: "/saved", children: [] },
    };
    const refreshFolder = vi.fn(async () => savedFolder);
    const guard = vi
      .spyOn(applicationWorkspaceOperations, "commitNavigation")
      .mockReturnValueOnce(false);
    try {
      await useFileTreeStore
        .getState()
        .refreshFolderForDocumentPath(
          { refreshFolder } as unknown as RuntimeFileService,
          "/saved/note.md",
        );
      expect(guard).toHaveBeenCalledTimes(1);
      expect(useFileTreeStore.getState().folder).toBe(folder);
      expect(useFileTreeStore.getState().workspaceSession).toBe(session);
      expect(runtime.document.getSnapshot().markdown).toBe("persisted");
    } finally {
      guard.mockRestore();
    }
  });

  it("does not treat a thrown commit guard as a root read failure", async () => {
    useFileTreeStore.getState().showOpenedFolder(folder);
    runtime.document.replaceDocument(
      { filePath: "/saved/note.md", markdown: "persisted", savedMarkdown: "persisted" },
      { kind: "command", commandId: "fixture.saved" },
    );
    const savedFolder = {
      rootPath: "/saved",
      rootName: "saved",
      tree: { ...folder.tree, path: "/saved", children: [] },
    };
    const guard = vi
      .spyOn(applicationWorkspaceOperations, "commitNavigation")
      .mockImplementationOnce(() => {
        throw new Error("guard failure");
      });
    try {
      await expect(
        useFileTreeStore
          .getState()
          .refreshFolderForDocumentPath(
            { refreshFolder: async () => savedFolder } as unknown as RuntimeFileService,
            "/saved/note.md",
          ),
      ).rejects.toThrow("guard failure");
      expect(guard).toHaveBeenCalledTimes(1);
      expect(useFileTreeStore.getState().folder).toBe(folder);
    } finally {
      guard.mockRestore();
    }
  });
  it("keeps an origin through an ordinary refresh and invalidates it on a real session reopen", async () => {
    useFileTreeStore.getState().showOpenedFolder(folder);
    const path = "/docs/open.md";
    const version = "baseline-raw";
    const ports = createWorkspaceSearchPorts({
      getFolder: () => useFileTreeStore.getState().folder,
      getWorkspaceSession: () => useFileTreeStore.getState().workspaceSession,
      getDocument: () => ({
        filePath: path,
        markdown: "original",
        documentGeneration: 1,
        contentRevision: 1,
      }),
      expectedVersionFor: () => version,
      subscribeToFolder: useFileTreeStore.subscribe,
      subscribeToDocument: () => () => {},
      pathStyle: "posix",
      read: vi.fn(),
    });
    const search = createWorkspaceTextSearch(ports);
    const initial = ports.getScope();
    const origin = search.captureOrigin();
    if (!origin) throw new Error("No origin in the initial tree");
    const refreshed = { ...folder };
    const service = {
      refreshFolder: vi.fn(async () => refreshed),
    } as unknown as RuntimeFileService;
    await useFileTreeStore.getState().refreshOpenedFolder(service);
    expect(ports.getScope()?.session).toBe(initial?.session);
    await expect(search.resolveOrigin({ origin })).resolves.toMatchObject({ reason: "live" });

    useFileTreeStore.getState().showOpenedFolder(folder);
    await expect(search.resolveOrigin({ origin })).resolves.toMatchObject({
      reason: "invalid-origin",
    });
    search.dispose();
  });

  it("refreshes only the root and session that owned an image before it was saved", async () => {
    useFileTreeStore.getState().showOpenedFolder(folder);
    const refreshFolder = vi.fn(async () => ({ ...folder }));
    const service = { refreshFolder } as unknown as RuntimeFileService;
    expect(prepareWorkspaceImageRefresh(service, "/outside/elsewhere.md")).toBeUndefined();
    const late = prepareWorkspaceImageRefresh(service, "/docs/open.md");
    useFileTreeStore.getState().showOpenedFolder(folder);
    await late?.();
    expect(refreshFolder).not.toHaveBeenCalled();
    const current = prepareWorkspaceImageRefresh(service, "/docs/open.md");
    await current?.();
    expect(refreshFolder.mock.calls).toEqual([["/docs"]]);
  });
  it("keeps a document root switch pending across a refresh of the old tree", async () => {
    useFileTreeStore.getState().showOpenedFolder(folder);
    const session = useFileTreeStore.getState().workspaceSession;
    const next = {
      rootPath: "/next",
      rootName: "next",
      tree: { ...folder.tree, path: "/next", children: [] },
    };
    const refreshed = { ...folder, tree: { ...folder.tree, children: [] } };
    let finish!: (value: MarkdownFolder) => void;
    const navigation = new Promise<MarkdownFolder>((resolve) => {
      finish = resolve;
    });
    const refreshFolder = vi.fn((path: string) =>
      path === next.rootPath ? navigation : Promise.resolve(refreshed),
    );
    const service = { refreshFolder } as unknown as RuntimeFileService;
    runtime.document.replaceDocument(
      { filePath: "/next/open.md", markdown: "", savedMarkdown: "" },
      { kind: "command", commandId: "test.open" },
    );
    const switching = useFileTreeStore
      .getState()
      .refreshFolderForDocumentPath(service, "/next/open.md");
    await useFileTreeStore.getState().refreshOpenedFolder(service);
    expect(useFileTreeStore.getState().folder).toBe(refreshed);
    finish(next);
    await switching;
    expect(useFileTreeStore.getState()).toMatchObject({
      folder: next,
      workspaceSession: session + 1,
    });
  });

  it("ignores a refresh rejection from a closed workspace session", async () => {
    useFileTreeStore.getState().showOpenedFolder(folder);
    let reject!: (error: Error) => void;
    const pending = new Promise<MarkdownFolder>((_, fail) => {
      reject = fail;
    });
    const service = { refreshFolder: () => pending } as unknown as RuntimeFileService;
    const oldRefresh = useFileTreeStore.getState().refreshOpenedFolder(service);
    useFileTreeStore.getState().showOpenedFolder(folder);
    reject(new Error("obsolete watcher"));
    await expect(oldRefresh).resolves.toBeUndefined();
  });

  it("keeps a same-root refresh in the session and rotates on re-open or close", async () => {
    useFileTreeStore.getState().showOpenedFolder(folder);
    const session = useFileTreeStore.getState().workspaceSession;
    const refreshed = { ...folder, tree: { ...folder.tree, children: [] } };
    const refreshFolder = vi.fn().mockResolvedValue(refreshed);
    const service = { refreshFolder } as unknown as RuntimeFileService;
    await useFileTreeStore.getState().refreshOpenedFolder(service);
    expect(useFileTreeStore.getState()).toMatchObject({
      folder: refreshed,
      workspaceSession: session,
    });
    useFileTreeStore.getState().showOpenedFolder(folder);
    expect(useFileTreeStore.getState().workspaceSession).toBe(session + 1);
    useFileTreeStore.getState().clearFolder();
    expect(useFileTreeStore.getState()).toMatchObject({
      folder: null,
      workspaceSession: session + 2,
    });
  });

  it("drops an outstanding refresh after leaving and reopening the same root", async () => {
    useFileTreeStore.getState().showOpenedFolder(folder);
    let finish!: (value: MarkdownFolder) => void;
    const service = {
      refreshFolder: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    } as unknown as RuntimeFileService;
    const refresh = useFileTreeStore.getState().refreshOpenedFolder(service);
    const other = {
      rootPath: "/other",
      rootName: "other",
      tree: { ...folder.tree, path: "/other" },
    };
    useFileTreeStore.getState().showOpenedFolder(other);
    const reopened = { ...folder };
    useFileTreeStore.getState().showOpenedFolder(reopened);
    finish({ ...folder, tree: { ...folder.tree, children: [] } });
    await refresh;
    expect(useFileTreeStore.getState().folder).toBe(reopened);
  });
});
