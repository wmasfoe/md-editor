// @vitest-environment jsdom
/**
 * @file app-sidebar-graph-mode.test.ts
 * @description 侧栏三态分段控件与「关系」分支接线：文件 / 大纲 / 关系。
 *
 * 锁住四件事：
 * 1. 三个 28 px 按钮各自暴露 `aria-pressed`，且同一时刻只有一个按下；
 * 2. 标题与 `aside` 的 aria-label 随模式切换（关系模式读 `sidebar.graphAria`）；
 * 3. 切换只改内存态，不改变侧栏宽度 —— 模式是导航，不是布局；
 * 4. 关系分支渲染真实的 `ReferenceGraphPanel`：索引状态映射、惰性扫描、重试与
 *    单击展开/切换中心的语义都由本文件固定。
 *
 * 引用索引 store 被替身接管：本文件只验证接线与状态映射，扫描行为由
 * `tests/app/stores/reference-index-store.test.ts` 覆盖。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";
import { EditorUiProvider } from "@md-editor/app-ui";
import type { RuntimeFileService } from "@md-editor/file-system";
import { AppSidebar } from "../../src/components/AppSidebar";
import {
  DesktopEditorActionsContext,
  type DesktopEditorActions,
} from "../../src/app/context/DesktopEditorActionsContext";
import { useFileTreeStore } from "../../src/app/stores/file-tree-store";
import { useReferenceGraphStore } from "../../src/app/stores/reference-graph-store";
import { useSidebarStore } from "../../src/app/stores/sidebar-store";

const indexStore = vi.hoisted(() => ({
  status: "empty" as "empty" | "scanning" | "ready" | "error",
  documents: [] as { path: string; references: readonly unknown[]; source: "disk" | "buffer" }[],
  forward: new Map<string, readonly { from: string; to: string; count: number; locations: [] }[]>(),
  reverse: new Map<string, readonly { from: string; to: string; count: number; locations: [] }[]>(),
  errors: [] as { path: string; message: string }[],
  start: vi.fn(async () => {}),
  retry: vi.fn(async () => {}),
  dispose: vi.fn(),
}));

vi.mock("../../src/app/stores/reference-index-store", () => ({
  createDesktopReferenceScannerPorts: vi.fn(),
  createReferenceIndexStore: () =>
    Object.assign((selector: (state: typeof indexStore) => unknown) => selector(indexStore), {
      getState: () => indexStore,
    }),
}));

// 文件树依赖工作区 IPC；这里只关心接线，给它一个可识别的替身。
vi.mock("../../src/components/FileTreePanel", () => ({
  FileTreePanel: () => createElement("div", { "data-testid": "file-tree-panel" }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SIDEBAR_WIDTH = 272;
const DOC_A = "/ws/a.md";
const DOC_B = "/ws/b.md";

const asyncNoop = async () => {};
const noop = () => {};

function createActions(overrides: Partial<DesktopEditorActions> = {}): DesktopEditorActions {
  return {
    dispatchCommand: asyncNoop,
    openDocumentFromTree: asyncNoop,
    openDocumentAtSourceLine: asyncNoop,
    openRecentFile: asyncNoop,
    openWysiwygLink: asyncNoop,
    runEditorUpdateAction: asyncNoop,
    insertMdxComponent: noop,
    insertTable: noop,
    applyCjkTypography: noop,
    refreshFolderForDocumentPath: asyncNoop,
    openAbout: asyncNoop,
    resolveExternalConflict: asyncNoop,
    ...overrides,
  };
}

/** 复位替身索引：A→B 一条边、两篇文档，status 可逐个用例覆盖。 */
function resetIndexStore(): void {
  indexStore.status = "empty";
  indexStore.documents = [
    { path: DOC_A, references: [], source: "disk" },
    { path: DOC_B, references: [], source: "disk" },
  ];
  indexStore.forward = new Map([
    [DOC_A, [{ from: DOC_A, to: DOC_B, count: 1, locations: [] as [] }]],
  ]);
  indexStore.reverse = new Map([
    [DOC_B, [{ from: DOC_A, to: DOC_B, count: 1, locations: [] as [] }]],
  ]);
  indexStore.errors = [];
  indexStore.start.mockClear();
  indexStore.retry.mockClear();
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  resetIndexStore();
  useSidebarStore.setState({ sidebarMode: "files", isSidebarVisible: true });
  useReferenceGraphStore.setState({ mode: "overview", centerPath: null, expandedPaths: [] });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  indexStore.documents = [];
});

async function renderSidebar(
  actions: DesktopEditorActions = createActions(),
): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(
        EditorUiProvider,
        { markdown: "", showToast: () => {} },
        createElement(
          DesktopEditorActionsContext.Provider,
          { value: actions },
          createElement(AppSidebar, {
            fileService: null as unknown as RuntimeFileService,
            sidebarWidth: SIDEBAR_WIDTH,
            shouldShowOverlayTitleBar: false,
          }),
        ),
      ),
    ),
  );
  // 惰性 start() 是个 promise：在 act 里把它跑完，避免后续断言落在未刷新的状态上。
  await act(async () => {});
  return container;
}

function modeButton(label: string): HTMLButtonElement {
  const button = container!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!button) throw new Error(`missing sidebar mode button: ${label}`);
  return button;
}

function sidebarTitleText(): string | null {
  return container!.querySelector("strong")?.textContent ?? null;
}

function asideLabel(): string | null {
  return container!.querySelector("aside")?.getAttribute("aria-label") ?? null;
}

async function setWorkspaceFolder(isOpen: boolean): Promise<void> {
  await act(async () => {
    useFileTreeStore.setState({
      folder: isOpen
        ? { rootPath: "/ws", rootName: "ws", tree: { name: "ws", path: "/ws", kind: "directory" } }
        : null,
    });
  });
}

async function switchToGraph(): Promise<void> {
  await act(async () => modeButton(t("sidebar.switchToGraph")).click());
}

function graphNode(path: string): SVGGElement {
  const element = container!.querySelector<SVGGElement>(`[data-graph-node="${path}"]`);
  if (!element) throw new Error(`missing graph node: ${path}`);
  return element;
}

describe("侧栏三态分段控件", () => {
  it("三个模式按钮默认只有「文件」处于按下状态，并展示文件树", async () => {
    await renderSidebar();

    expect(modeButton(t("sidebar.switchToFiles")).getAttribute("aria-pressed")).toBe("true");
    expect(modeButton(t("sidebar.switchToOutline")).getAttribute("aria-pressed")).toBe("false");
    expect(modeButton(t("sidebar.switchToGraph")).getAttribute("aria-pressed")).toBe("false");
    expect(sidebarTitleText()).toBe(t("sidebar.files"));
    expect(asideLabel()).toBe(t("sidebar.fileTreeAria"));
    expect(container!.querySelector('[data-testid="file-tree-panel"]')).not.toBeNull();
  });

  it("files → outline → graph → files 的顺序切换保持 aria-pressed 与标题/aria-label 一致", async () => {
    await renderSidebar();
    const widthBefore = container!
      .querySelector<HTMLElement>("aside")
      ?.style.getPropertyValue("--app-sidebar-width");
    expect(widthBefore).toBe(`${SIDEBAR_WIDTH}px`);

    await act(async () => modeButton(t("sidebar.switchToOutline")).click());
    expect(useSidebarStore.getState().sidebarMode).toBe("outline");
    expect(modeButton(t("sidebar.switchToOutline")).getAttribute("aria-pressed")).toBe("true");
    expect(modeButton(t("sidebar.switchToFiles")).getAttribute("aria-pressed")).toBe("false");
    expect(sidebarTitleText()).toBe(t("sidebar.outline"));
    expect(asideLabel()).toBe(t("sidebar.outlineAria"));
    expect(container!.querySelector('[data-testid="file-tree-panel"]')).toBeNull();

    await switchToGraph();
    expect(useSidebarStore.getState().sidebarMode).toBe("graph");
    expect(modeButton(t("sidebar.switchToGraph")).getAttribute("aria-pressed")).toBe("true");
    expect(sidebarTitleText()).toBe(t("sidebar.graph"));
    expect(asideLabel()).toBe(t("sidebar.graphAria"));
    // 关系分支已经是真实面板：没有工作区时给出「先打开文件夹」，而不是占位扫描文案。
    expect(container!.textContent).toContain(t("graph.noWorkspace"));

    await act(async () => modeButton(t("sidebar.switchToFiles")).click());
    expect(useSidebarStore.getState().sidebarMode).toBe("files");
    expect(modeButton(t("sidebar.switchToFiles")).getAttribute("aria-pressed")).toBe("true");
    expect(container!.querySelector('[data-testid="file-tree-panel"]')).not.toBeNull();

    const widthAfter = container!
      .querySelector<HTMLElement>("aside")
      ?.style.getPropertyValue("--app-sidebar-width");
    expect(widthAfter).toBe(widthBefore);
  });
});

describe("侧栏关系分支的索引状态映射", () => {
  it("进入关系模式前不启动扫描，切走后也不会自己再启动", async () => {
    await renderSidebar();
    expect(indexStore.start).not.toHaveBeenCalled();

    await act(async () => modeButton(t("sidebar.switchToOutline")).click());
    expect(indexStore.start).not.toHaveBeenCalled();

    await switchToGraph();
    expect(indexStore.start).toHaveBeenCalledTimes(1);

    // 回到文件树只影响渲染，不会再触发一轮启动。
    await act(async () => modeButton(t("sidebar.switchToFiles")).click());
    expect(indexStore.start).toHaveBeenCalledTimes(1);
  });

  it("无工作区优先于任何索引状态", async () => {
    indexStore.status = "scanning";
    await renderSidebar();
    await switchToGraph();

    expect(container!.textContent).toContain(t("graph.noWorkspace"));
  });

  it("扫描中显示扫描文案", async () => {
    await setWorkspaceFolder(true);
    indexStore.status = "scanning";
    await renderSidebar();
    await switchToGraph();

    expect(container!.querySelector('[role="status"]')?.textContent).toContain(t("graph.scanning"));

    await setWorkspaceFolder(false);
  });

  it("读取失败映射为错误状态并允许重试", async () => {
    await setWorkspaceFolder(true);
    indexStore.status = "ready";
    indexStore.errors = [{ path: "/ws/broken.md", message: "boom" }];
    await renderSidebar();
    await switchToGraph();

    expect(container!.querySelector('[role="alert"]')).not.toBeNull();
    expect(container!.textContent).toContain("broken.md");

    const retry = [...container!.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes(t("graph.retry")),
    );
    await act(async () => retry?.click());
    expect(indexStore.retry).toHaveBeenCalledTimes(1);

    await setWorkspaceFolder(false);
  });

  it("没有文档时是「暂无引用」，有文档时画布可绘制", async () => {
    await setWorkspaceFolder(true);
    indexStore.status = "ready";
    indexStore.documents = [];
    await renderSidebar();
    await switchToGraph();
    expect(container!.textContent).toContain(t("graph.empty"));

    await act(async () => root?.unmount());
    container?.remove();
    indexStore.documents = [
      { path: DOC_A, references: [], source: "disk" },
      { path: DOC_B, references: [], source: "disk" },
    ];
    await renderSidebar();
    await switchToGraph();
    expect(container!.querySelector('[role="list"]')).not.toBeNull();
    expect(container!.querySelectorAll("[data-graph-node]")).toHaveLength(2);

    await setWorkspaceFolder(false);
  });
});

describe("侧栏关系分支的交互语义", () => {
  beforeEach(async () => {
    await setWorkspaceFolder(true);
    indexStore.status = "ready";
  });

  afterEach(async () => {
    await setWorkspaceFolder(false);
  });

  it("总览单击以该文档为中心切到局部图，局部图单击展开它的关系", async () => {
    await renderSidebar();
    await switchToGraph();
    expect(useReferenceGraphStore.getState().mode).toBe("overview");

    await act(async () => {
      graphNode(DOC_A).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(useReferenceGraphStore.getState().mode).toBe("local");
    expect(useReferenceGraphStore.getState().centerPath).toBe(DOC_A);

    await act(async () => {
      graphNode(DOC_B).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(useReferenceGraphStore.getState().expandedPaths).toEqual([DOC_B]);
    expect(useReferenceGraphStore.getState().centerPath).toBe(DOC_A);
  });

  it("模式按钮在工作区总览与局部图之间切换，没有打开文档时回落到第一篇", async () => {
    await renderSidebar();
    await switchToGraph();

    const modeButtons = () => [
      ...container!.querySelectorAll<HTMLButtonElement>("[role='group'] > button"),
    ];
    const clickMode = async (label: string) => {
      const button = modeButtons().find((candidate) => candidate.textContent === label);
      await act(async () => button?.click());
    };

    await clickMode(t("graph.localGraph"));
    expect(useReferenceGraphStore.getState().mode).toBe("local");
    expect(useReferenceGraphStore.getState().centerPath).toBe(DOC_A);

    await clickMode(t("graph.overview"));
    expect(useReferenceGraphStore.getState().mode).toBe("overview");
    expect(useReferenceGraphStore.getState().centerPath).toBeNull();
  });

  it("打开正文复用已有的桌面动作（openDocumentFromTree）", async () => {
    const openDocumentFromTree = vi.fn(async () => {});
    await renderSidebar(createActions({ openDocumentFromTree }));
    await switchToGraph();

    await act(async () => {
      graphNode(DOC_B).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });

    expect(openDocumentFromTree).toHaveBeenCalledWith(DOC_B);
  });
});
