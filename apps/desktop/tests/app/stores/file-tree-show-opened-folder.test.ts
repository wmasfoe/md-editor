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
import { describe, expect, it, beforeEach, vi } from "vitest";
import { useFileTreeStore } from "../../../src/app/stores/file-tree-store";
import { useSidebarChromeStore } from "../../../src/app/stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../../../src/app/stores/sidebar-motion-store";
import { useSidebarStore } from "../../../src/app/stores/sidebar-store";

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
