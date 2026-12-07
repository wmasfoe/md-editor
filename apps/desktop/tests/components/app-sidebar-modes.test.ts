// @vitest-environment jsdom
/**
 * @file app-sidebar-modes.test.ts
 * @description 侧栏只有文件与大纲两种模式：关系图谱已经移到主编辑区。
 *
 * 锁住三件事：
 * 1. 顶栏恰好两个模式按钮，不出现「关系」；
 * 2. 标题与 `aside` 的 aria-label 随模式切换；
 * 3. 搜索入口切回文件模式，而不是新增第三种模式。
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

function modeButton(label: string): HTMLButtonElement {
  const button = container!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!button) throw new Error(`missing sidebar mode button: ${label}`);
  return button;
}

describe("AppSidebar 模式", () => {
  it("只有文件与大纲两个模式，关系图谱不再占用侧栏", async () => {
    const dom = await renderSidebar();
    const modeButtons = [...dom.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].filter(
      (button) => /^(切换|Switch)/u.test(button.getAttribute("aria-label") ?? ""),
    );
    expect(modeButtons.map((button) => button.getAttribute("aria-label"))).toEqual([
      t("sidebar.switchToFiles"),
      t("sidebar.switchToOutline"),
    ]);
    // 关系图谱已移到主编辑区，侧栏不能再出现第三个模式按钮。
    expect(dom.querySelector('button[aria-label="切换到关系"]')).toBeNull();
  });

  it("切到大纲后标题与 aside 无障碍名称一起更新", async () => {
    const dom = await renderSidebar();
    expect(dom.querySelector("strong")?.textContent).toBe(t("sidebar.files"));
    expect(dom.querySelector("aside")?.getAttribute("aria-label")).toBe(t("sidebar.fileTreeAria"));

    await act(async () => modeButton(t("sidebar.switchToOutline")).click());
    expect(dom.querySelector("strong")?.textContent).toBe(t("sidebar.outline"));
    expect(dom.querySelector("aside")?.getAttribute("aria-label")).toBe(t("sidebar.outlineAria"));
    expect(modeButton(t("sidebar.switchToOutline")).getAttribute("aria-pressed")).toBe("true");
    expect(modeButton(t("sidebar.switchToFiles")).getAttribute("aria-pressed")).toBe("false");
  });

  it("搜索入口从大纲切回文件模式", async () => {
    await renderSidebar();
    await act(async () => modeButton(t("sidebar.switchToOutline")).click());
    await act(async () => modeButton(t("sidebar.searchFiles")).click());

    expect(useSidebarStore.getState().sidebarMode).toBe("files");
  });
});
