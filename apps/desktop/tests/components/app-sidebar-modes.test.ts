// @vitest-environment jsdom
/**
 * @file app-sidebar-modes.test.ts
 * @description 侧栏单行 40px 顶栏（文件 / 大纲无边框图标按钮 + 搜索）与底部对称悬浮 dock 回归契约。
 *
 * 锁住六件事：
 * 1. 单行 40px 顶栏（无旧版双叠顶栏与居中 `<strong>` 标题）右侧稳定保留 3 个无边框原生图标按钮：
 *    文件（默认激活，`border-0 rounded-lg size-7` + `--theme-primary-soft` + `data-active="true"` + `aria-pressed="true"`）、
 *    大纲（未激活态透明无框）与搜索按钮；
 * 2. 点击「大纲」与「文件」图标钮可无缝切换模式，`data-active`、`aria-pressed`、`aside` 的
 *    `aria-label` 与主体面板同步更新并还原；
 * 3. 在大纲模式下点击搜索入口会切回文件模式并展开搜索输入栏；
 * 4. 侧栏底部渲染悬浮 dock（`DocumentBar`）：无活动文档仅保留右下角无边框偏好设置按钮，
 *    有活动文档时左下角同步显示无边框模式切换按钮；
 * 5. 侧栏外框不带硬实线 `border-r`，滚动画布底部具备 `pointer-events-none` 独立渐隐层；
 * 6. 右缘 1px 发丝分隔线由独立覆盖层（`[data-testid="sidebar-hairline"]`）实现，
 *    `absolute inset-y-0 right-0 z-[5] w-px` 贯穿整个侧栏高度（含 40px 顶栏与底部 dock 区），
 *    且 `aside` 不再使用 inset `box-shadow`（会绘制在子元素背景之下而被顶栏/渐隐层遮断）；
 * 7. 拖拽进入折叠预提示态（`isPendingCollapse`）时施加 `data-pending-collapse="true"` 与轻淡左移样式；
 * 8. 窄窗抽屉遮罩带统一的「切换后卸载」焦点标记，点击关闭后焦点有去处（不留在 body）；
 * 9. 展开时焦点请求（`revealFocusRequest`）交给侧栏顶行「文件」按钮 —— 收起 / 展开都不留焦点黑洞。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import {
  FolderOpenIcon,
  MagnifyingGlassIcon,
  Bars3BottomLeftIcon,
} from "@heroicons/react/24/outline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";
import { EditorUiProvider } from "@md-editor/app-ui";
import type { MarkdownFileTreeNode, RuntimeFileService } from "@md-editor/file-system";
import { AppSidebar } from "../../src/components/AppSidebar";
import { MAIN_EDITOR_TITLE_BAR_HEIGHT_CLASS } from "../../src/app/window-chrome-metrics";
import {
  DesktopEditorActionsContext,
  type DesktopEditorActions,
} from "../../src/app/context/DesktopEditorActionsContext";
import { useDocumentUiStore } from "../../src/app/stores/document-ui-store";
import { useFileTreeStore } from "../../src/app/stores/file-tree-store";
import { useSidebarChromeStore } from "../../src/app/stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../../src/app/stores/sidebar-motion-store";
import { useSidebarStore } from "../../src/app/stores/sidebar-store";
import { setSidebarVisible } from "../../src/app/controller/sidebar-visibility";

vi.mock("../../src/components/FileTreePanel", () => ({
  FileTreePanel: () => createElement("div", { "data-testid": "file-tree-panel" }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asyncNoop = async () => {};
const noop = () => {};

const actions: DesktopEditorActions = {
  workspaceSearch: null,
  workspaceNavigation: {
    origin: null,
    clear: noop,
    navigate: async () => false,
    openFile: async () => false,
    returnToOrigin: async () => false,
    bindRevealTreeMember: () => noop,
  },
  getOpenedSource: () => null,
  decideDiscard: async () => ({ kind: "cancelled" }),
  replaceDocument: () => undefined,
  dispatchCommand: asyncNoop,
  saveForImageInsertion: async () => ({ status: "did-not-save" }),
  getCommandContext: () => ({ document: undefined as never, actions: {} }),
  openDocumentFromTree: asyncNoop,
  openDocumentAtSourceLine: asyncNoop,
  openRecentFile: asyncNoop,
  openWysiwygLink: asyncNoop,
  runEditorUpdateAction: asyncNoop,
  insertBlock: () => false,
  applyCjkTypography: noop,
  prepareWorkspaceImageRefresh: () => undefined,
  openAbout: asyncNoop,
  resolveExternalConflict: asyncNoop,
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  useSidebarStore.setState({ sidebarMode: "files", isSidebarVisible: true });
  useDocumentUiStore.setState({ hasActiveDocument: false });
  useSidebarChromeStore.setState({
    hold: null,
    announcementId: 0,
    focusVacatesOnToggle: false,
    revealFocusRequest: 0,
    handleFocusRequest: 0,
  });
  useSidebarMotionStore.setState({ request: null, active: false });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  useFileTreeStore.setState({ folder: null });
});

async function renderSidebar(options?: {
  readonly isPendingCollapse?: boolean;
  readonly workspaceNavigation?: DesktopEditorActions["workspaceNavigation"];
}): Promise<HTMLDivElement> {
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
          {
            value: {
              ...actions,
              workspaceNavigation: options?.workspaceNavigation ?? actions.workspaceNavigation,
            },
          },
          createElement(AppSidebar, {
            fileService: null as unknown as RuntimeFileService,
            sidebarWidth: 272,
            shouldShowOverlayTitleBar: true,
            isPendingCollapse: options?.isPendingCollapse,
          }),
        ),
      ),
    ),
  );
  return container;
}

function getTopTools(dom: HTMLDivElement): HTMLElement {
  const tools = dom.querySelector<HTMLElement>('[data-testid="sidebar-top-tools"]');
  if (!tools) throw new Error("missing sidebar top tools");
  return tools;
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

function renderExpectedIconPaths(Icon: typeof FolderOpenIcon): string[] {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(Icon, { "aria-hidden": "true" }));
  return getIconPaths(host.querySelector("svg"));
}

function getSidebarElement(dom: HTMLDivElement): HTMLElement {
  const sidebar = dom.querySelector("aside");
  if (!sidebar) throw new Error("missing sidebar aside");
  return sidebar;
}

function getHairlineElement(sidebar: HTMLElement): HTMLElement {
  const hairline = sidebar.querySelector<HTMLElement>('[data-testid="sidebar-hairline"]');
  if (!hairline) throw new Error("missing sidebar hairline overlay");
  return hairline;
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

describe("AppSidebar 单行 40px 顶栏与无边框原生图标", () => {
  it("单行顶栏右侧稳定保留文件、大纲与搜索 3 个无边框按钮，且无旧版居中标题与硬边框", async () => {
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);
    const topBar = dom.querySelector<HTMLElement>('[data-testid="sidebar-top-bar"]')!;
    const tools = getTopTools(dom);
    const buttons = [...tools.querySelectorAll("button")];

    expect(topBar.className).toContain(MAIN_EDITOR_TITLE_BAR_HEIGHT_CLASS);
    expect(topBar.className).not.toContain("h-11");
    expect(topBar.className).not.toContain("border-b");
    expect(sidebar.className).not.toContain("border-r");
    expect(sidebar.querySelector("strong")).toBeNull();

    // 右侧固定 3 颗按钮：文件、大纲、搜索（且不存在关系按钮）
    expect(buttons).toHaveLength(3);
    expect(dom.querySelector('button[aria-label="切换到关系"]')).toBeNull();

    const filesBtn = buttonByLabel(t("sidebar.files"));
    const outlineBtn = buttonByLabel(t("sidebar.outline"));
    const searchBtn = buttonByLabel(t("sidebar.searchFiles"));

    expect(filesBtn.className).not.toContain("ink-glass-orb");
    expect(filesBtn.className).toContain("border-0");
    expect(filesBtn.className).toContain("rounded-lg");
    expect(filesBtn.className).toContain("size-7");
    expect(filesBtn.className).toContain("bg-[var(--theme-primary-soft)]");
    expect(filesBtn.className).toContain("text-[var(--theme-primary)]");
    expect(filesBtn.getAttribute("data-active")).toBe("true");
    expect(filesBtn.getAttribute("aria-pressed")).toBe("true");
    expect(getIconPaths(filesBtn.querySelector("svg"))).toEqual(
      renderExpectedIconPaths(FolderOpenIcon),
    );

    expect(outlineBtn.className).not.toContain("ink-glass-orb");
    expect(outlineBtn.className).toContain("border-0");
    expect(outlineBtn.className).toContain("rounded-lg");
    expect(outlineBtn.className).toContain("size-7");
    expect(outlineBtn.className).toContain("bg-transparent");
    expect(outlineBtn.getAttribute("data-active")).toBeNull();
    expect(outlineBtn.getAttribute("aria-pressed")).toBe("false");
    expect(getIconPaths(outlineBtn.querySelector("svg"))).toEqual(
      renderExpectedIconPaths(Bars3BottomLeftIcon),
    );

    expect(searchBtn.className).not.toContain("ink-glass-orb");
    expect(searchBtn.className).toContain("border-0");
    expect(searchBtn.className).toContain("rounded-lg");
    expect(searchBtn.className).toContain("size-7");
    expect(searchBtn.getAttribute("aria-pressed")).toBe("false");
    expect(getIconPaths(searchBtn.querySelector("svg"))).toEqual(
      renderExpectedIconPaths(MagnifyingGlassIcon),
    );

    expect(sidebar.getAttribute("aria-label")).toBe(t("sidebar.fileTreeAria"));
    expectFileTreeBody(sidebar);
  });

  it("点击大纲与文件无边框按钮可无缝切换模式与主体面板", async () => {
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);
    const filesBtn = buttonByLabel(t("sidebar.files"));
    const outlineBtn = buttonByLabel(t("sidebar.outline"));

    await act(async () => outlineBtn.click());
    expect(useSidebarStore.getState().sidebarMode).toBe("outline");
    expect(outlineBtn.className).not.toContain("ink-glass-orb");
    expect(outlineBtn.className).toContain("bg-[var(--theme-primary-soft)]");
    expect(outlineBtn.className).toContain("text-[var(--theme-primary)]");
    expect(outlineBtn.getAttribute("data-active")).toBe("true");
    expect(outlineBtn.getAttribute("aria-pressed")).toBe("true");
    expect(filesBtn.className).not.toContain("ink-glass-orb");
    expect(filesBtn.className).toContain("bg-transparent");
    expect(filesBtn.getAttribute("data-active")).toBeNull();
    expect(filesBtn.getAttribute("aria-pressed")).toBe("false");
    expect(sidebar.getAttribute("aria-label")).toBe(t("sidebar.outlineAria"));
    expectOutlineBody(sidebar);

    await act(async () => filesBtn.click());
    expect(useSidebarStore.getState().sidebarMode).toBe("files");
    expect(filesBtn.className).not.toContain("ink-glass-orb");
    expect(filesBtn.className).toContain("bg-[var(--theme-primary-soft)]");
    expect(filesBtn.getAttribute("data-active")).toBe("true");
    expect(filesBtn.getAttribute("aria-pressed")).toBe("true");
    expect(outlineBtn.className).not.toContain("ink-glass-orb");
    expect(outlineBtn.className).toContain("bg-transparent");
    expect(outlineBtn.getAttribute("aria-pressed")).toBe("false");
    expect(sidebar.getAttribute("aria-label")).toBe(t("sidebar.fileTreeAria"));
    expectFileTreeBody(sidebar);
  });

  it("在大纲模式下点击搜索入口会切回文件模式并提示打开文件夹", async () => {
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);

    await act(async () => buttonByLabel(t("sidebar.outline")).click());
    expect(useSidebarStore.getState().sidebarMode).toBe("outline");
    expectOutlineBody(sidebar);

    await act(async () => buttonByLabel(t("sidebar.searchFiles")).click());
    expect(useSidebarStore.getState().sidebarMode).toBe("files");
    expect(buttonByLabel(t("sidebar.files")).getAttribute("data-active")).toBe("true");
    expect(sidebar.textContent).toContain(t("sidebar.workspaceNoFolder"));
    expect(
      [...sidebar.querySelectorAll("button")].some(
        (button) => button.textContent === t("sidebar.workspaceOpenFolder"),
      ),
    ).toBe(true);
  });

  it("only walks the tree for a return label when an origin path needs one", async () => {
    const rootPath = "/notes";
    const filePath = `${rootPath}/drafts/note.md`;
    const archivedPath = `${rootPath}/archive/note.md`;
    const treeFiles = (draftName: string, archiveName: string): readonly MarkdownFileTreeNode[] =>
      Object.entries({ drafts: draftName, archive: archiveName }).map(([name, filename]) => {
        const path = `${rootPath}/${name}`;
        return {
          kind: "directory",
          path,
          name,
          children: [{ kind: "markdown", path: `${path}/${filename}`, name: filename }],
        };
      });
    const readChildren = vi.fn(() => treeFiles("note.md", "note.md"));
    const makeFolder = () => ({
      rootPath,
      rootName: "notes",
      tree: {
        kind: "directory" as const,
        path: rootPath,
        name: "notes",
        get children() {
          return readChildren();
        },
      },
    });
    const folder = makeFolder();
    useFileTreeStore.setState({ folder });
    const workspaceNavigation = { ...actions.workspaceNavigation };
    await renderSidebar({ workspaceNavigation });
    expect(readChildren).not.toHaveBeenCalled();

    await act(async () => {
      workspaceNavigation.origin = {
        filePath,
        sourcePath: null,
        session: 1,
        generation: 1,
        revision: 1,
        viewport: null,
        token: null,
      };
      useDocumentUiStore.setState({ hasActiveDocument: true });
    });
    expect(readChildren).toHaveBeenCalledTimes(1);

    // A replacement folder object and unrelated renders keep the same tree and origin path.
    await act(async () => useFileTreeStore.setState({ folder: { ...folder } }));
    await act(async () => useDocumentUiStore.setState({ hasActiveDocument: false }));
    await act(async () => buttonByLabel(t("sidebar.searchFiles")).click());
    expect(
      buttonByLabel(t("sidebar.workspaceReturnFile", { name: "drafts/note.md" })),
    ).toBeDefined();
    expect(readChildren).toHaveBeenCalledTimes(1);

    const origin = workspaceNavigation.origin!;
    await act(async () => {
      workspaceNavigation.origin = { ...origin, sourcePath: archivedPath };
      useDocumentUiStore.setState({ hasActiveDocument: true });
    });
    expect(
      buttonByLabel(t("sidebar.workspaceReturnFile", { name: "archive/note.md" })),
    ).toBeDefined();
    expect(readChildren).toHaveBeenCalledTimes(2);

    await act(async () => {
      // Renaming the other note makes the archive label unique with the same origin path.
      readChildren.mockReturnValue(treeFiles("renamed.md", "note.md"));
      useFileTreeStore.setState({ folder: makeFolder() });
    });
    expect(buttonByLabel(t("sidebar.workspaceReturnFile", { name: "note.md" }))).toBeDefined();
    expect(readChildren).toHaveBeenCalledTimes(3);

    await act(async () => {
      workspaceNavigation.origin = { ...origin, sourcePath: `${rootPath}/archive/renamed.md` };
      readChildren.mockReturnValue(treeFiles("renamed.md", "renamed.md"));
      useFileTreeStore.setState({ folder: makeFolder() });
    });
    expect(
      buttonByLabel(t("sidebar.workspaceReturnFile", { name: "archive/renamed.md" })),
    ).toBeDefined();
    expect(readChildren).toHaveBeenCalledTimes(4);
  });

  it("底部悬浮 dock 渲染对称无边框原生图标（无 ink-glass-orb 与 border-t 横条）", async () => {
    useDocumentUiStore.setState({ hasActiveDocument: true });
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);

    const dock = sidebar.querySelector<HTMLElement>(
      `[aria-label="${t("editor.documentBar.viewControlsAria")}"]`,
    );
    expect(dock).not.toBeNull();
    expect(dock!.className).toContain("pointer-events-none");
    expect(dock!.className).not.toContain("border-t");

    const modeBtn = buttonByLabel(t("editor.documentBar.switchToSource"));
    const settingsBtn = buttonByLabel(t("editor.documentBar.openSettings"));
    expect(modeBtn.className).not.toContain("ink-glass-orb");
    expect(modeBtn.className).toContain("border-0");
    expect(modeBtn.className).toContain("rounded-lg");
    expect(modeBtn.className).toContain("size-7");
    // 只读体检 #7：动作名按钮不带 `aria-pressed`（侧栏「文件 / 大纲」这类固定名按钮才用 pressed）。
    expect(modeBtn.hasAttribute("aria-pressed")).toBe(false);

    expect(settingsBtn.className).not.toContain("ink-glass-orb");
    expect(settingsBtn.className).toContain("border-0");
    expect(settingsBtn.className).toContain("rounded-lg");
    expect(settingsBtn.className).toContain("size-7");
  });

  it("isPendingCollapse 为 true 时对侧栏施加折叠预提示样式而不改宽度", async () => {
    const dom = await renderSidebar({ isPendingCollapse: true });
    const sidebar = getSidebarElement(dom);

    expect(sidebar.getAttribute("data-pending-collapse")).toBe("true");
    expect(sidebar.className).toContain("opacity-45");
    expect(sidebar.className).toContain("-translate-x-1.5");
    expect(sidebar.className).not.toContain("opacity-100");
    expect(sidebar.style.getPropertyValue("--app-sidebar-width")).toBe("272px");

    // 预提示态只是平移/淡出，发丝线覆盖层仍在，不被拖拽预提示逻辑移除
    const hairline = getHairlineElement(sidebar);
    expect(hairline.className).toContain("inset-y-0");
    expect(hairline.className).toContain("right-0");
  });

  it("右缘发丝线由贯穿整高的独立覆盖层实现，aside 不再用会被子层遮断的 inset box-shadow", async () => {
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);
    const hairline = getHairlineElement(sidebar);

    // aside 本身不能再携带 inset 发丝阴影（它绘制在顶栏/渐隐层背景之下而断开）
    expect(sidebar.className).not.toContain("inset_-1px");
    expect(sidebar.className).not.toContain("shadow-[inset_");

    // 覆盖层几何：绝对定位贯穿整个侧栏高度（含 40px 顶栏行与底部 52px 渐隐层），贴右缘 1px
    expect(hairline.tagName).toBe("SPAN");
    expect(hairline.getAttribute("aria-hidden")).toBe("true");
    expect(hairline.className).toContain("absolute");
    expect(hairline.className).toContain("inset-y-0");
    expect(hairline.className).toContain("right-0");
    expect(hairline.className).toContain("w-px");

    // 层级：高于底部渐隐层 z-[4] 与顶栏，低于 SidebarResizer 的 z-20 拖拽预览线
    expect(hairline.className).toContain("z-[5]");
    const fadeLayer = [...sidebar.querySelectorAll<HTMLElement>("div")].find(
      (el) => el.className.includes("z-[4]") && el.className.includes("pointer-events-none"),
    );
    expect(fadeLayer).toBeDefined();

    // 不拦截拖拽与点击
    expect(hairline.className).toContain("pointer-events-none");

    // 背景色沿用主题发丝线令牌（与顶栏内竖分隔线同一 token 表达式，不新增/不改名令牌）
    const hairlineBgClass = hairline.className
      .split(/\s+/)
      .find((token) => token.startsWith("bg-[var("));
    expect(hairlineBgClass).toBeDefined();
    const dividerSpan = sidebar.querySelector<HTMLElement>(
      '[data-testid="sidebar-top-tools"] > span[aria-hidden="true"]',
    );
    expect(dividerSpan?.className).toContain(hairlineBgClass!);

    // 覆盖层是 aside 的直接子元素，因此随 aside 的宽度过渡与折叠淡出一起移动
    expect(hairline.parentElement).toBe(sidebar);
  });
});

/** 等一个条件成立（焦点落点由 rAF + 动画结束后的 effect 决定，不能同步断言） */
async function waitFor(check: () => boolean, timeoutMs = 800): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  }
  expect(check()).toBe(true);
}

describe("侧栏切换的焦点去向（§9）", () => {
  it("窄窗抽屉遮罩：带统一标记，点击关闭后焦点进入交还流程（不留在 body）", async () => {
    const dom = await renderSidebar();
    const overlay = dom.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("sidebar.closeSidebar")}"]`,
    );
    expect(overlay).not.toBeNull();
    // 判定只看这个标记：遮罩随抽屉一起消失，它自己不能是把焦点带走的那一个
    expect(overlay!.hasAttribute("data-sidebar-focus-vacates")).toBe(true);

    await act(async () => overlay!.focus());
    expect(document.activeElement).toBe(overlay);

    await act(async () => overlay!.click());

    expect(useSidebarStore.getState().isSidebarVisible).toBe(false);
    // 焦点去向由播报区接管：标记命中 → 记录「切换会让焦点失所」→ 交给编辑器 / 回落把手
    expect(useSidebarChromeStore.getState().focusVacatesOnToggle).toBe(true);
  });

  it("展开时的焦点请求落在侧栏顶行「文件」按钮（⌘⇧B / 菜单展开也走同一条）", async () => {
    useSidebarStore.setState({ isSidebarVisible: false });
    const dom = await renderSidebar();
    expect(dom).toBeDefined();

    // 折叠态下焦点在把手上（真把手在 `CollapsedSidebarReveal` 里，这里用一个带同一标记的替身：
    // 判定只认标记，见 sidebar-visibility.test.ts 的三入口用例）
    const handle = document.createElement("button");
    handle.setAttribute("data-sidebar-focus-vacates", "");
    document.body.append(handle);
    await act(async () => handle.focus());

    await act(async () => setSidebarVisible(true, "shortcut"));
    // 展开动画结束时 aside 才解除 inert，焦点在那一帧之后落地
    await act(async () => useSidebarMotionStore.getState().settle());

    const filesButton = buttonByLabel(t("sidebar.files"));
    await waitFor(() => document.activeElement === filesButton);
    expect(document.activeElement).toBe(filesButton);
  });
});
