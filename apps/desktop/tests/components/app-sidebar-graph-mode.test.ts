// @vitest-environment jsdom
/**
 * @file app-sidebar-graph-mode.test.ts
 * @description 侧栏三态分段控件的可见契约：文件 / 大纲 / 关系。
 *
 * 锁住三件事：
 * 1. 三个 28 px 按钮各自暴露 `aria-pressed`，且同一时刻只有一个按下；
 * 2. 标题与 `aside` 的 aria-label 随模式切换（关系模式读 `sidebar.graphAria`）；
 * 3. 切换只改内存态，不改变侧栏宽度 —— 模式是导航，不是布局。
 *
 * 关系面板的数据接线不在本 lane：关系模式当前渲染 `role="status"` 的最小占位区，
 * lane C 接入 `reference-index-store` 后替换为 `<ReferenceGraphPanel status=... />`。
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
import { useSidebarStore } from "../../src/app/stores/sidebar-store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 文件树依赖工作区 IPC；这里只关心切换，给它一个可识别的替身。
vi.mock("../../src/components/FileTreePanel", () => ({
  FileTreePanel: () => createElement("div", { "data-testid": "file-tree-panel" }),
}));

const SIDEBAR_WIDTH = 272;

const asyncNoop = async () => {};
const noop = () => {};

function createActions(): DesktopEditorActions {
  return {
    dispatchCommand: asyncNoop,
    openDocumentFromTree: asyncNoop,
    openRecentFile: asyncNoop,
    openWysiwygLink: asyncNoop,
    runEditorUpdateAction: asyncNoop,
    insertMdxComponent: noop,
    insertTable: noop,
    applyCjkTypography: noop,
    refreshFolderForDocumentPath: asyncNoop,
    openAbout: asyncNoop,
    resolveExternalConflict: asyncNoop,
  };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  useSidebarStore.setState({ sidebarMode: "files", isSidebarVisible: true });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

async function renderSidebar(): Promise<HTMLDivElement> {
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
          { value: createActions() },
          createElement(AppSidebar, {
            fileService: null as unknown as RuntimeFileService,
            sidebarWidth: SIDEBAR_WIDTH,
            shouldShowOverlayTitleBar: false,
          }),
        ),
      ),
    ),
  );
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

    await act(async () => modeButton(t("sidebar.switchToGraph")).click());
    expect(useSidebarStore.getState().sidebarMode).toBe("graph");
    expect(modeButton(t("sidebar.switchToGraph")).getAttribute("aria-pressed")).toBe("true");
    expect(sidebarTitleText()).toBe(t("sidebar.graph"));
    expect(asideLabel()).toBe(t("sidebar.graphAria"));
    // lane C 接入前的显式占位：不伪造 ready/empty，只声明「仍在扫描」。
    expect(container!.querySelector('[role="status"]')?.textContent).toBe(t("graph.scanning"));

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
