// @vitest-environment jsdom
/** 侧栏顶行、纸色边界、三种模式与焦点交还的回归契约。 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Bars3BottomLeftIcon,
  FolderOpenIcon,
  MagnifyingGlassIcon,
} from "@heroicons/react/24/outline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";
import { EditorUiProvider } from "@md-editor/app-ui";
import type { RuntimeFileService } from "@md-editor/file-system";
import { AppSidebar } from "../../src/components/AppSidebar";
import { MAIN_EDITOR_TITLE_BAR_HEIGHT_CLASS } from "../../src/app/window-chrome-metrics";
import {
  DesktopEditorActionsContext,
  type DesktopEditorActions,
} from "../../src/app/context/DesktopEditorActionsContext";
import { useDocumentUiStore } from "../../src/app/stores/document-ui-store";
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
});

async function renderSidebar(options?: {
  readonly isPendingCollapse?: boolean;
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
          { value: actions },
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
    expect([...tools.children]).toEqual(buttons);
    expect(buttons).toHaveLength(3);
    expect(tools.className).toContain("gap-px");
    for (const button of buttons) {
      expect(button.className).toContain("h-7");
      expect(button.className).toContain("w-[26px]");
    }
    expect(dom.querySelector('button[aria-label="切换到关系"]')).toBeNull();

    const filesBtn = buttonByLabel(t("sidebar.files"));
    const outlineBtn = buttonByLabel(t("sidebar.outline"));
    const searchBtn = buttonByLabel(t("sidebar.searchFiles"));

    expect(filesBtn.className).not.toContain("ink-glass-orb");
    expect(filesBtn.className).toContain("border-0");
    expect(filesBtn.className).toContain("rounded-lg");
    expect(filesBtn.className).toContain("bg-transparent");
    expect(filesBtn.className).toContain("text-[var(--theme-title)]");
    expect(filesBtn.getAttribute("data-active")).toBe("true");
    expect(filesBtn.getAttribute("aria-pressed")).toBe("true");
    expect(getIconPaths(filesBtn.querySelector("svg"))).toEqual(
      renderExpectedIconPaths(FolderOpenIcon),
    );

    expect(outlineBtn.className).not.toContain("ink-glass-orb");
    expect(outlineBtn.className).toContain("border-0");
    expect(outlineBtn.className).toContain("rounded-lg");
    expect(outlineBtn.className).toContain("bg-transparent");
    expect(outlineBtn.getAttribute("data-active")).toBeNull();
    expect(outlineBtn.getAttribute("aria-pressed")).toBe("false");
    expect(getIconPaths(outlineBtn.querySelector("svg"))).toEqual(
      renderExpectedIconPaths(Bars3BottomLeftIcon),
    );

    expect(searchBtn.className).not.toContain("ink-glass-orb");
    expect(searchBtn.className).toContain("border-0");
    expect(searchBtn.className).toContain("rounded-lg");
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
    expect(outlineBtn.className).toContain("bg-transparent");
    expect(outlineBtn.className).toContain("text-[var(--theme-title)]");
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
    expect(filesBtn.className).toContain("bg-transparent");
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
  });

  it("让纸色贯通顶行、侧栏和底部渐隐，去掉常驻右缘分隔", async () => {
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);
    const topBar = dom.querySelector<HTMLElement>('[data-testid="sidebar-top-bar"]')!;

    expect(sidebar.querySelector('[data-testid="sidebar-hairline"]')).toBeNull();
    expect(sidebar.className).toContain("bg-[var(--sidebar-paper)]");
    expect(topBar.className).toContain("bg-[var(--sidebar-paper)]");
    const fade = [...sidebar.querySelectorAll("div")].find((el) =>
      el.className.includes("var(--sidebar-paper)_86%"),
    );
    expect(fade?.className).toContain("pointer-events-none");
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
