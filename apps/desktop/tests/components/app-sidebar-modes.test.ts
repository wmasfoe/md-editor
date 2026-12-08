// @vitest-environment jsdom
/**
 * @file app-sidebar-modes.test.ts
 * @description 侧栏使用单图标按钮在「文件树」与「文档大纲」之间切换（关系图谱位于主编辑区）。
 *
 * 锁住五件事：
 * 1. 顶栏左侧仅有 1 个模式切换按钮，不出现双模式按钮或「关系」按钮，初始为文件模式；
 * 2. 点击单按钮可在大纲与文件模式间来回切换，按钮无障碍名称、图标、标题与 `aside` 的 aria-label 同步更新并还原；
 * 3. 模式切换按钮在两种模式下都不保留常驻选中底色（`aria-pressed` 为 null 且类名不含激活底色）；
 * 4. 侧栏主体区真实在文件树面板与大纲面板之间替换（大纲面板渲染空大纲提示），切回文件模式后文件树重新挂载；
 * 5. 同一次同步批处理内的连续两次点击会精确回到文件模式，锁住 `setSidebarMode` 的函数式更新（不依赖闭包旧值）。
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

/** 控件选中态使用的强调底色；模式切换按钮不应携带它。 */
const ACTIVE_CONTROL_BACKGROUND_CLASS = "bg-[var(--theme-control-active)]";

function getSidebarElement(dom: HTMLDivElement): HTMLElement {
  const sidebar = dom.querySelector("aside");
  if (!sidebar) throw new Error("missing sidebar aside");
  return sidebar;
}

/**
 * 模式切换按钮只表达「切到另一个模式」，不表示「当前正处于某个模式」，
 * 因此既不携带 aria-pressed，也不应渲染类似 segmented control 的选中底色。
 */
function expectNoPersistentActiveBackground(button: HTMLButtonElement): void {
  expect(button.getAttribute("aria-pressed")).toBeNull();
  expect(button.className).not.toContain(ACTIVE_CONTROL_BACKGROUND_CLASS);
}

/** 文件模式下侧栏主体应是文件树面板，且不残留大纲面板的空态提示。 */
function expectFileTreeBody(sidebar: HTMLElement): void {
  expect(sidebar.querySelector('[data-testid="file-tree-panel"]')).not.toBeNull();
  expect(sidebar.textContent).not.toContain(t("editor.outline.empty"));
}

/** 大纲模式下文件树面板被卸载，改为渲染大纲面板（空 markdown 下显示空大纲提示）。 */
function expectOutlineBody(sidebar: HTMLElement): void {
  expect(sidebar.querySelector('[data-testid="file-tree-panel"]')).toBeNull();
  expect(sidebar.textContent).toContain(t("editor.outline.empty"));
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
    // 单一模式按钮不表示「当前选中」：既无 aria-pressed，也不带常驻选中底色
    expectNoPersistentActiveBackground(toggleButton);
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

  it("点击单按钮可在大纲与文件模式间来回切换并同步更新图标、标题与主体面板", async () => {
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);
    const folderPaths = renderExpectedIconPaths(FolderIcon);
    const outlinePaths = renderExpectedIconPaths(QueueListIcon);
    expect(outlinePaths).not.toEqual(folderPaths);

    // 初始文件模式：切换按钮无常驻选中底色，主体区渲染文件树
    expectNoPersistentActiveBackground(buttonByLabel(t("sidebar.switchToOutline")));
    expectFileTreeBody(sidebar);

    // 切换到大纲模式
    await act(async () => buttonByLabel(t("sidebar.switchToOutline")).click());
    const toFilesButton = buttonByLabel(t("sidebar.switchToFiles"));
    expect(toFilesButton.getAttribute("title")).toBe(t("sidebar.switchToFiles"));
    // 大纲模式下同样不保留选中底色（按钮表达「切回文件」，不表示「当前在大纲」）
    expectNoPersistentActiveBackground(toFilesButton);
    expect(dom.querySelector(`button[aria-label="${t("sidebar.switchToOutline")}"]`)).toBeNull();
    expect(dom.querySelector("strong")?.textContent).toBe(t("sidebar.outline"));
    expect(sidebar.getAttribute("aria-label")).toBe(t("sidebar.outlineAria"));
    expect(getIconPaths(toFilesButton.querySelector("svg"))).toEqual(outlinePaths);
    // 主体区真实替换为大纲面板：文件树被卸载，改为渲染空大纲提示
    expectOutlineBody(sidebar);

    // 再次点击切回文件模式，状态与主体面板全部还原
    await act(async () => toFilesButton.click());
    const toOutlineButton = buttonByLabel(t("sidebar.switchToOutline"));
    expect(toOutlineButton.getAttribute("title")).toBe(t("sidebar.switchToOutline"));
    expectNoPersistentActiveBackground(toOutlineButton);
    expect(dom.querySelector(`button[aria-label="${t("sidebar.switchToFiles")}"]`)).toBeNull();
    expect(dom.querySelector("strong")?.textContent).toBe(t("sidebar.files"));
    expect(sidebar.getAttribute("aria-label")).toBe(t("sidebar.fileTreeAria"));
    expect(getIconPaths(toOutlineButton.querySelector("svg"))).toEqual(folderPaths);
    expectFileTreeBody(sidebar);
  });

  it("在大纲模式下点击搜索入口会切回文件模式并恢复切换按钮标签", async () => {
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);
    await act(async () => buttonByLabel(t("sidebar.switchToOutline")).click());
    expect(useSidebarStore.getState().sidebarMode).toBe("outline");
    expectOutlineBody(sidebar);

    await act(async () => buttonByLabel(t("sidebar.searchFiles")).click());

    expect(useSidebarStore.getState().sidebarMode).toBe("files");
    expect(buttonByLabel(t("sidebar.switchToOutline"))).toBeTruthy();
    expectNoPersistentActiveBackground(buttonByLabel(t("sidebar.switchToOutline")));
    expect(dom.querySelector(`button[aria-label="${t("sidebar.switchToFiles")}"]`)).toBeNull();
    expect(dom.querySelector("strong")?.textContent).toBe(t("sidebar.files"));
    // 搜索入口切回文件模式后，文件树面板重新挂载
    expectFileTreeBody(sidebar);
  });

  it("同一次同步批处理中连续点击两次会回到文件模式（函数式更新）", async () => {
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);

    // 同一个 act 内连续两次 click：React 尚未重渲染，第二次点击仍复用首次渲染的
    // onClick 闭包。只有 setSidebarMode 的函数式更新能读到最新状态，两次切换精确
    // 回到 files；若依赖闭包里的 sidebarMode 旧值，两次点击都会落到 outline。
    await act(async () => {
      const toggleButton = buttonByLabel(t("sidebar.switchToOutline"));
      toggleButton.click();
      toggleButton.click();
    });

    expect(useSidebarStore.getState().sidebarMode).toBe("files");
    expect(buttonByLabel(t("sidebar.switchToOutline"))).toBeTruthy();
    expect(dom.querySelector(`button[aria-label="${t("sidebar.switchToFiles")}"]`)).toBeNull();
    expect(dom.querySelector("strong")?.textContent).toBe(t("sidebar.files"));
    expectFileTreeBody(sidebar);
  });
});
