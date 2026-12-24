// @vitest-environment jsdom
/**
 * @file host-command-freshness.test.ts
 * @description 宿主命令处理器必须看到**当下**的设置与文档，而不是渲染期捕获的那一份。
 *
 * 这条测试盯的是 `useDesktopEditorController` 里 `commandActions` 的 `useMemo` 依赖表：
 * 把 `settings` 或 `snapshot` 从依赖里删掉，下面两条断言就会红。它走真实控制器、真实
 * `runtime.commands.dispatch`、真实 app-ui 宿主命令特性，只有原生端口是假实现。
 */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeFileService } from "@md-editor/file-system";
import type * as AppUi from "@md-editor/app-ui";

const mocks = vi.hoisted(() => ({
  showToast: vi.fn(),
  /** 导出调用实际拿到的 markdown（每次 exportHtml 追加一条）。 */
  exportedMarkdown: [] as string[],
  /** 每次导出请求时的设置标记（用来判断设置是否陈旧）。 */
  exportedMarker: [] as string[],
  /** 可变的设置对象：模拟用户在设置窗口里改主题后应用。 */
  settings: null as unknown as Record<string, unknown>,
}));

vi.mock("../../../src/app/controller/export-controller", () => ({
  copyDocumentAsHtml: vi.fn(async () => true),
  checkDocumentLinksAndLint: vi.fn(),
  // 真实签名是 (documentPath, markdown, styling) —— 少一个参数就会把 markdown 读成 undefined。
  exportDocumentAsHtml: vi.fn(
    async (_path: string | null, markdown: string, styling: { marker?: string }) => {
      mocks.exportedMarkdown.push(markdown);
      mocks.exportedMarker.push(String(styling?.marker ?? ""));
      return { success: true, filePath: null, message: null };
    },
  ),
  exportDocumentAsPdf: vi.fn(),
  // 从设置里取一个可辨识的值，用来判断处理器拿到的是哪一版设置。
  resolveExportStyling: vi.fn((settings: { editor?: { proseFontFamily?: string } }) => ({
    marker: settings?.editor?.proseFontFamily ?? "",
  })),
}));
vi.mock("../../../src/app/controller/session-controller", () => ({
  sessionStore: { clearActiveSession: vi.fn() },
  checkPendingDraft: async () => null,
  recordDocumentHistory: vi.fn(),
}));
vi.mock("../../../src/app/controller/recent-files-store", () => ({
  recentFilesStore: { add: async () => undefined, list: () => [], remove: async () => undefined },
}));
vi.mock("../../../src/app/events/command-bindings", () => ({
  bindDesktopMenuCommands: vi.fn(),
  bindRuntimeKeyboardShortcuts: vi.fn(),
}));
vi.mock("../../../src/app/events/recent-file-events", () => ({
  bindRecentFileMenuEvents: vi.fn(),
}));
vi.mock("../../../src/app/events/window-guards", () => ({
  bindBrowserDirtyDocumentGuard: vi.fn(),
  bindTauriCloseGuard: vi.fn(),
}));
vi.mock("../../../src/desktop/folder-watcher-events", () => ({
  listenToFolderChanged: vi.fn(),
  listenToFolderMissing: vi.fn(),
}));
vi.mock("../../../src/desktop/file-open-events", () => ({
  listenToDesktopFileOpens: () => () => undefined,
}));
vi.mock("../../../src/app/updates/update-bridge", () => ({ listenUpdateCommands: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: vi.fn() }));
// 这两个函数必须是**稳定引用**：每次渲染都返回新对象会让 `commandActions` 的 useMemo
// 每轮都重算，那样这条用例就测不到「依赖表是否漏项」了。
const stableGetRendererPorts = () => ({ status: "unavailable" }) as never;
const stableJumpToMarkdownFragment = () => undefined;
vi.mock("@md-editor/app-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof AppUi>();
  return {
    ...actual,
    useEditorUiActions: () => ({
      getRendererPorts: stableGetRendererPorts,
      jumpToMarkdownFragment: stableJumpToMarkdownFragment,
    }),
  };
});
vi.mock("../../../src/app/ai/desktop-ai-service", () => ({ desktopAiService: {} }));
vi.mock("../../../src/app/ai/style-learning/style-profile-request", () => ({
  ensureStyleCloudConsent: vi.fn(),
  getStyleProfileForRequest: vi.fn(),
}));

// 设置来源换成可控的假 context：真实 AppSettingsProvider 会去读磁盘与 i18n，
// 与本用例要验证的「处理器是否读到新设置」无关。
vi.mock("../../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings: mocks.settings,
    hasLoadedSettings: true,
    updateStatus: { state: "idle" },
    isSettingsOpen: false,
    openSettings: vi.fn(),
    closeSettings: vi.fn(),
    checkForUpdate: vi.fn(),
    relaunchUpdate: vi.fn(),
    downloadUpdate: vi.fn(),
    applyDownloadedUpdate: vi.fn(),
    updateNotice: null,
    dismissUpdateNotice: vi.fn(),
    updateSettings: vi.fn(),
    language: "zh",
  }),
}));

import { createDefaultSettings } from "../../../src/app/settings/app-settings";
import { useDesktopEditorController } from "../../../src/app/controller/useDesktopEditorController";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import { useDocumentUiStore } from "../../../src/app/stores/document-ui-store";

let root: Root;
let controller: ReturnType<typeof useDesktopEditorController> | null = null;

const fileService = {
  enqueueSaveJob: async () => ({ kind: "saved", filePath: null }),
  openDocumentAtPath: async (filePath: string) => ({ filePath, markdown: "" }),
  refreshFolder: async (rootPath: string) => ({
    rootPath,
    rootName: "notes",
    tree: { name: "notes", path: rootPath, kind: "directory" as const, children: [] },
  }),
} as unknown as RuntimeFileService;

function Probe(): null {
  controller = useDesktopEditorController({ fileService, showToast: mocks.showToast });
  return null;
}

async function mount(): Promise<void> {
  await act(async () => root.render(createElement(Probe)));
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.exportedMarkdown = [];
  mocks.exportedMarker = [];
  mocks.settings = createDefaultSettings() as unknown as Record<string, unknown>;
  vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  root = createRoot(document.createElement("div"));
  await mount();
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("host command handler freshness", () => {
  it("设置变化后，宿主命令处理器读到新设置（不读渲染期捕获的旧值）", async () => {
    const before = (mocks.settings as { editor: { proseFontFamily: string } }).editor
      .proseFontFamily;
    await act(async () => {
      await controller?.dispatchCommand("file.exportHtml");
    });
    expect(mocks.exportedMarker.at(-1)).toBe(before);

    // 用户在设置里换字体 → 控制器用新的 settings 重建 commandActions
    const nextSettings = createDefaultSettings();
    nextSettings.editor = { ...nextSettings.editor, proseFontFamily: "serif" };
    mocks.settings = nextSettings as unknown as Record<string, unknown>;
    await act(async () => {
      await mount();
    });
    await act(async () => {
      await controller?.dispatchCommand("file.exportHtml");
    });

    expect(mocks.exportedMarker.at(-1)).toBe("serif");
    expect(mocks.exportedMarker).toHaveLength(2);
  });

  it("无渲染器端口时依赖端口的处理器明确返回 false（不假报成功）", async () => {
    const actions = controller?.getCommandContext().actions;
    expect(actions, "控制器应暴露真实命令上下文").toBeDefined();
    expect(actions?.executeFormatting?.("format.bold")).toBe(false);
    expect(actions?.openFind?.()).toBe(false);
    expect(actions?.openReplace?.()).toBe(false);
    expect(actions?.moveBlockUp?.()).toBe(false);
    expect(actions?.moveBlockDown?.()).toBe(false);
    expect(actions?.duplicateBlock?.()).toBe(false);
    expect(actions?.deleteBlock?.()).toBe(false);
    expect(await actions?.runMarkdownLint?.()).toBe(false);
    expect(await actions?.fixAllMarkdownLint?.()).toBe(false);
    expect(await actions?.clearMarkdownLint?.()).toBe(false);
    expect(actions?.insertMermaidFlowchart?.()).toBe(false);
    expect(actions?.insertMermaidSequence?.()).toBe(false);
    expect(actions?.toggleFocusMode?.()).toBe(false);
    expect(actions?.toggleTypewriterMode?.()).toBe(false);
    expect(await actions?.toggleSourceMode?.()).toBe(false);
    expect(await actions?.openCjkTypography?.()).toBe(false);
  });

  it("restores the dedicated MDX missing-template notice for empty snippets", async () => {
    useDocumentUiStore.getState().openBlockInsertion({
      kind: "markdown",
      target: {
        clientId: "test",
        documentGeneration: 1,
        contentRevision: 0,
        from: 0,
        to: 0,
        text: "",
        head: 0,
        anchor: 0,
      },
    });
    try {
      expect(controller?.insertBlock({ kind: "markdown", markdown: "   " })).toBe(false);
      expect(mocks.showToast).toHaveBeenCalledTimes(1);
      expect(mocks.showToast).toHaveBeenCalledWith("该 MDX 组件没有可插入模板。");
      expect(useDocumentUiStore.getState().pendingBlockInsertion?.kind).toBe("markdown");
    } finally {
      useDocumentUiStore.getState().closeBlockInsertion();
    }
  });

  it("文档变化后，宿主命令处理器读到新文档（不读渲染期捕获的旧快照）", async () => {
    await act(async () => {
      runtime.document.replaceDocument(
        { markdown: "first\n", savedMarkdown: "first\n", filePath: null },
        { kind: "command", commandId: "test.first" },
      );
    });
    await act(async () => {
      await controller?.dispatchCommand("file.exportHtml");
    });
    expect(mocks.exportedMarkdown.at(-1)).toBe("first\n");

    await act(async () => {
      runtime.document.replaceDocument(
        { markdown: "second\n", savedMarkdown: "second\n", filePath: null },
        { kind: "command", commandId: "test.second" },
      );
    });
    await act(async () => {
      await controller?.dispatchCommand("file.exportHtml");
    });
    expect(mocks.exportedMarkdown.at(-1)).toBe("second\n");
  });
});
