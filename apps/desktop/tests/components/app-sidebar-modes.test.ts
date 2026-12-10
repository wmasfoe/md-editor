// @vitest-environment jsdom
/**
 * @file app-sidebar-modes.test.ts
 * @description 侧栏单行 44px 顶栏（文件 / 大纲无边框图标按钮 + 搜索）与底部对称悬浮 dock 回归契约。
 *
 * 锁住六件事：
 * 1. 单行 44px 顶栏（无旧版双叠顶栏与居中 `<strong>` 标题）右侧稳定保留 3 个无边框原生图标按钮：
 *    文件（默认激活，`border-0 rounded-lg size-7` + `--theme-primary-soft` + `data-active="true"` + `aria-pressed="true"`）、
 *    大纲（未激活态透明无框）与搜索按钮；
 * 2. 点击「大纲」与「文件」图标钮可无缝切换模式，`data-active`、`aria-pressed`、`aside` 的
 *    `aria-label` 与主体面板同步更新并还原；
 * 3. 在大纲模式下点击搜索入口会切回文件模式并展开搜索输入栏；
 * 4. 侧栏底部渲染悬浮 dock（`DocumentBar`）：无活动文档仅保留右下角无边框偏好设置按钮，
 *    有活动文档时左下角同步显示无边框模式切换按钮；
 * 5. 侧栏外框不带硬实线 `border-r`，滚动画布底部具备 `pointer-events-none` 独立渐隐层；
 * 6. 右缘 1px 发丝分隔线由独立覆盖层（`[data-testid="sidebar-hairline"]`）实现，
 *    `absolute inset-y-0 right-0 z-[5] w-px` 贯穿整个侧栏高度（含 44px 顶栏与底部 dock 区），
 *    且 `aside` 不再使用 inset `box-shadow`（会绘制在子元素背景之下而被顶栏/渐隐层遮断）；
 * 7. 拖拽进入折叠预提示态（`isPendingCollapse`）时施加 `data-pending-collapse="true"` 与轻淡左移样式。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { FolderIcon, MagnifyingGlassIcon, QueueListIcon } from "@heroicons/react/24/outline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";
import { EditorUiProvider } from "@md-editor/app-ui";
import type { RuntimeFileService } from "@md-editor/file-system";
import { AppSidebar } from "../../src/components/AppSidebar";
import {
  DesktopEditorActionsContext,
  type DesktopEditorActions,
} from "../../src/app/context/DesktopEditorActionsContext";
import { useDocumentUiStore } from "../../src/app/stores/document-ui-store";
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
  useDocumentUiStore.setState({ hasActiveDocument: false });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

async function renderSidebar(options?: {
  readonly isPendingCollapse?: boolean;
  readonly shouldShowOverlayTitleBar?: boolean;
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
            shouldShowOverlayTitleBar: options?.shouldShowOverlayTitleBar ?? true,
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

function renderExpectedIconPaths(Icon: typeof FolderIcon): string[] {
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

describe("AppSidebar 单行 44px 顶栏与无边框原生图标", () => {
  it("单行顶栏右侧稳定保留文件、大纲与搜索 3 个无边框按钮，且无旧版居中标题与硬边框", async () => {
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);
    const topBar = dom.querySelector<HTMLElement>('[data-testid="sidebar-top-bar"]')!;
    const tools = getTopTools(dom);
    const buttons = [...tools.querySelectorAll("button")];

    expect(topBar.className).toContain("h-11");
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
      renderExpectedIconPaths(FolderIcon),
    );

    expect(outlineBtn.className).not.toContain("ink-glass-orb");
    expect(outlineBtn.className).toContain("border-0");
    expect(outlineBtn.className).toContain("rounded-lg");
    expect(outlineBtn.className).toContain("size-7");
    expect(outlineBtn.className).toContain("bg-transparent");
    expect(outlineBtn.getAttribute("data-active")).toBeNull();
    expect(outlineBtn.getAttribute("aria-pressed")).toBe("false");
    expect(getIconPaths(outlineBtn.querySelector("svg"))).toEqual(
      renderExpectedIconPaths(QueueListIcon),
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

  it("在大纲模式下点击搜索入口会切回文件模式并展开搜索条", async () => {
    const dom = await renderSidebar();
    const sidebar = getSidebarElement(dom);

    await act(async () => buttonByLabel(t("sidebar.outline")).click());
    expect(useSidebarStore.getState().sidebarMode).toBe("outline");
    expectOutlineBody(sidebar);

    await act(async () => buttonByLabel(t("sidebar.searchFiles")).click());
    expect(useSidebarStore.getState().sidebarMode).toBe("files");
    expect(buttonByLabel(t("sidebar.files")).getAttribute("data-active")).toBe("true");
    expect(sidebar.querySelector('[role="search"]')).not.toBeNull();
    expectFileTreeBody(sidebar);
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
    expect(modeBtn.getAttribute("aria-pressed")).toBe("false");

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

    // 覆盖层几何：绝对定位贯穿整个侧栏高度（含 44px 顶栏行与底部 52px 渐隐层），贴右缘 1px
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

  /**
   * macOS 交通灯对齐契约（几何数值由 `e2e/titlebar-update-overlap.spec.ts` 锁）：
   * 原生灯贴窗口顶边、灯心 ≈ 16px；这一整组（文件/大纲/分隔/搜索）从顶边起占 32px 并在组内居中，
   * 28px 按钮中心就落在 16px，而外层 44px 顶行与搜索条起点都不动。
   */
  it("macOS：顶行工具组顶边起 32px 高并组内居中，外层仍是 44px", async () => {
    const dom = await renderSidebar({ shouldShowOverlayTitleBar: true });
    const topBar = dom.querySelector<HTMLElement>('[data-testid="sidebar-top-bar"]')!;
    const tools = getTopTools(dom);

    // 外层 44px 行高不变，安全区仍是 76px
    expect(topBar.className).toContain("h-11");
    expect(topBar.className).toContain("pl-[76px]");
    // 组：顶边起算 32px + 保持组内垂直居中（按钮本身仍是 28px 命中区，不被裁切）
    expect(tools.className).toContain("h-8");
    expect(tools.className).toContain("self-start");
    expect(tools.className).toContain("items-center");
    expect(tools.className).not.toMatch(/\btranslate-y/u);
    for (const label of [t("sidebar.files"), t("sidebar.outline"), t("sidebar.searchFiles")]) {
      expect(buttonByLabel(label).className).toContain("size-7");
      expect(buttonByLabel(label).className).not.toMatch(/\btranslate-y/u);
    }
    // 分隔竖线留在同一组内居中，不单独移位
    const divider = tools.querySelector<HTMLElement>('span[aria-hidden="true"]');
    expect(divider?.className).toContain("h-[13px]");
    expect(divider?.className).not.toMatch(/\btranslate-y/u);
  });

  it("非 macOS：顶行工具组保持整行居中，安全区仍是 12px 内边距", async () => {
    const dom = await renderSidebar({ shouldShowOverlayTitleBar: false });
    const topBar = dom.querySelector<HTMLElement>('[data-testid="sidebar-top-bar"]')!;
    const tools = getTopTools(dom);

    expect(topBar.className).toContain("h-11");
    expect(topBar.className).toContain("pl-3");
    expect(topBar.className).not.toContain("pl-[76px]");
    expect(tools.className).not.toContain("h-8");
    expect(tools.className).not.toContain("self-start");
    expect(tools.className).toContain("items-center");
  });
});
