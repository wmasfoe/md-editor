// @vitest-environment jsdom
/**
 * @file app-sidebar-modes.test.ts
 * @description 侧栏使用单图标按钮在「文件树」与「文档大纲」之间切换（关系图谱位于主编辑区）。
 *
 * 锁住三件事：
 * 1. 顶栏左侧仅有 1 个模式切换按钮，不出现双模式按钮或「关系」按钮，初始为文件模式；
 * 2. 点击单按钮可在大纲与文件模式间来回切换，按钮无障碍名称、图标、标题与 `aside` 的 aria-label 同步更新并还原；
 * 3. 在大纲模式下点击搜索入口仍会切回文件模式，并恢复模式切换按钮的无障碍名称。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { FolderIcon, QueueListIcon } from "@heroicons/react/24/outline";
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

vi.mock("../../src/components/FileTreePanel", () => ({
  FileTreePanel: () => createElement("div", { "data-testid": "file-tree-panel" }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asyncNoop = async () => {};
const noop = () => {};

const actions: DesktopEditorActions = {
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
};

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
          { value: actions },
          createElement(AppSidebar, {
            fileService: null as unknown as RuntimeFileService,
            sidebarWidth: 272,
            shouldShowOverlayTitleBar: false,
          }),
        ),
      ),
    ),
  );
  return container;
}

function getHeaderElement(dom: HTMLDivElement): HTMLElement {
  const title = dom.querySelector("aside strong");
  if (!title?.parentElement) throw new Error("missing sidebar header bar");
  return title.parentElement;
}

function buttonByLabel(label: string): HTMLButtonElement {
  const button = container!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!button) throw new Error(`missing sidebar button: ${label}`);
  return button;
}

function getIconPaths(svg: SVGSVGElement | null): string[] {
  if (!svg) return [];
  return [...svg.querySelectorAll("path")].map((path) => path.getAttribute("d") ?? "");
}

function renderExpectedIconPaths(Icon: typeof FolderIcon): string[] {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(Icon, { "aria-hidden": "true" }));
  return getIconPaths(host.querySelector("svg"));
}

describe("AppSidebar 模式", () => {
  it("顶栏左侧仅渲染单个模式切换按钮，初始为文件模式", async () => {
    const dom = await renderSidebar();
    const header = getHeaderElement(dom);
    const title = header.querySelector("strong");
    const children = [...header.children];
    const leftSlot = children.slice(0, children.indexOf(title!));

    // 顶栏左侧只有 1 个模式切换按钮（不出现双模式按钮，也不出现「关系」按钮）
    expect(leftSlot).toHaveLength(1);
    expect(leftSlot[0]?.tagName).toBe("BUTTON");
    const toggleButton = leftSlot[0] as HTMLButtonElement;
    expect(toggleButton.getAttribute("aria-label")).toBe(t("sidebar.switchToOutline"));
    expect(toggleButton.getAttribute("title")).toBe(t("sidebar.switchToOutline"));
    expect(toggleButton.getAttribute("aria-pressed")).toBeNull();
    expect(getIconPaths(toggleButton.querySelector("svg"))).toEqual(
      renderExpectedIconPaths(FolderIcon),
    );

    // 确认顶栏中不存在第二个模式按钮或关系图谱按钮
    expect(dom.querySelector(`button[aria-label="${t("sidebar.switchToFiles")}"]`)).toBeNull();
    expect(dom.querySelector('button[aria-label="切换到关系"]')).toBeNull();
    expect(header.querySelectorAll("button")).toHaveLength(2);

    // 初始标题与 aside 无障碍名称对应文件模式
    expect(title?.textContent).toBe(t("sidebar.files"));
    expect(dom.querySelector("aside")?.getAttribute("aria-label")).toBe(t("sidebar.fileTreeAria"));
  });

  it("点击单按钮可在大纲与文件模式间来回切换并同步更新图标与标题", async () => {
    const dom = await renderSidebar();
    const folderPaths = renderExpectedIconPaths(FolderIcon);
    const outlinePaths = renderExpectedIconPaths(QueueListIcon);
    expect(outlinePaths).not.toEqual(folderPaths);

    // 切换到大纲模式
    await act(async () => buttonByLabel(t("sidebar.switchToOutline")).click());
    const toFilesButton = buttonByLabel(t("sidebar.switchToFiles"));
    expect(toFilesButton.getAttribute("title")).toBe(t("sidebar.switchToFiles"));
    expect(toFilesButton.getAttribute("aria-pressed")).toBeNull();
    expect(dom.querySelector(`button[aria-label="${t("sidebar.switchToOutline")}"]`)).toBeNull();
    expect(dom.querySelector("strong")?.textContent).toBe(t("sidebar.outline"));
    expect(dom.querySelector("aside")?.getAttribute("aria-label")).toBe(t("sidebar.outlineAria"));
    expect(getIconPaths(toFilesButton.querySelector("svg"))).toEqual(outlinePaths);

    // 再次点击切回文件模式，状态全部还原
    await act(async () => toFilesButton.click());
    const toOutlineButton = buttonByLabel(t("sidebar.switchToOutline"));
    expect(toOutlineButton.getAttribute("title")).toBe(t("sidebar.switchToOutline"));
    expect(dom.querySelector(`button[aria-label="${t("sidebar.switchToFiles")}"]`)).toBeNull();
    expect(dom.querySelector("strong")?.textContent).toBe(t("sidebar.files"));
    expect(dom.querySelector("aside")?.getAttribute("aria-label")).toBe(t("sidebar.fileTreeAria"));
    expect(getIconPaths(toOutlineButton.querySelector("svg"))).toEqual(folderPaths);
  });

  it("在大纲模式下点击搜索入口会切回文件模式并恢复切换按钮标签", async () => {
    const dom = await renderSidebar();
    await act(async () => buttonByLabel(t("sidebar.switchToOutline")).click());
    expect(useSidebarStore.getState().sidebarMode).toBe("outline");

    await act(async () => buttonByLabel(t("sidebar.searchFiles")).click());

    expect(useSidebarStore.getState().sidebarMode).toBe("files");
    expect(buttonByLabel(t("sidebar.switchToOutline"))).toBeTruthy();
    expect(dom.querySelector(`button[aria-label="${t("sidebar.switchToFiles")}"]`)).toBeNull();
    expect(dom.querySelector("strong")?.textContent).toBe(t("sidebar.files"));
  });
});
