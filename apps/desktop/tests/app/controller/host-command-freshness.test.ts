// @vitest-environment jsdom
/**
 * @file host-command-freshness.test.ts
 * @description 宿主命令处理器必须看到**当下**的设置与文档，而不是渲染期捕获的那一份。
 *
 * 走真实控制器、命令注册表和宿主命令特性。复用同一个命令上下文，验证命令执行时读取文档。
 */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Compartment, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createI18nScope, t } from "@md-editor/i18n";
import { inspectCodeMirrorEditorForTesting } from "@md-editor/editor/react/testing";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { createDocumentState, type EditorActionHandlers } from "@md-editor/core";
import { createCodeMirrorEditorBridge, type CodeMirrorEditorPorts } from "@md-editor/editor";
import type { InsertTableDialogProps } from "../../../src/components/InsertTableDialog";
import type { MdxComponentMenuProps } from "../../../src/components/MdxComponentMenu";
import { DesktopModals } from "../../../src/components/DesktopModals";
import { DesktopEditorActionsContext } from "../../../src/app/context/DesktopEditorActionsContext";
import { createRendererTestHarness } from "@md-editor/editor/testing";
import * as fileSystem from "@md-editor/file-system";
import type { RuntimeFileService } from "@md-editor/file-system";
import type * as ExportController from "../../../src/app/controller/export-controller";
import {
  copyDocumentAsHtml,
  exportDocumentAsHtml,
  exportDocumentAsPdf,
} from "../../../src/app/controller/export-controller";
import type * as AppUi from "@md-editor/app-ui";
import { getBlockInsertionReadOnlyNotice } from "../../../src/app/controller/block-insertion-feedback";

// Keep the callbacks from each render so we can replay a late confirmation after cancellation.
let tableDialog: InsertTableDialogProps;
let mdxMenu: MdxComponentMenuProps;
vi.mock("../../../src/components/InsertTableDialog", () => ({
  InsertTableDialog: (props: InsertTableDialogProps) => {
    tableDialog = props;
    return null;
  },
}));
vi.mock("../../../src/components/MdxComponentMenu", () => ({
  MdxComponentMenu: (props: MdxComponentMenuProps) => {
    mdxMenu = props;
    return null;
  },
}));
vi.mock("../../../src/components/CommandPalette", () => ({ CommandPalette: () => null }));
vi.mock("../../../src/components/updates/UpdateNoticeDialog", () => ({
  UpdateNoticeDialog: () => null,
}));

const mocks = vi.hoisted(() => ({
  showToast: vi.fn(),
  /** 每次导出请求时的设置标记（用来判断设置是否陈旧）。 */
  exportedMarker: [] as string[],
  /** 可变的设置对象：模拟用户在设置窗口里改主题后应用。 */
  settings: null as unknown as Record<string, unknown>,
}));

vi.mock("../../../src/app/controller/export-controller", async (importOriginal) => ({
  ...(await importOriginal<typeof ExportController>()),
  copyDocumentAsHtml: vi.fn(async () => true),
  // 真实签名是 (documentPath, markdown, styling) —— 少一个参数就会把 markdown 读成 undefined。
  exportDocumentAsHtml: vi.fn(
    async (_path: string | null, _markdown: string, styling: { marker?: string }) => {
      mocks.exportedMarker.push(String(styling?.marker ?? ""));
      return { success: true, filePath: null, message: null };
    },
  ),
  exportDocumentAsPdf: vi.fn(async () => ({ success: true, filePath: null, message: null })),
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
  watchFolder: vi.fn(),
  unwatchFolder: vi.fn(),
  setWorkspaceStyleScope: vi.fn(),
}));
vi.mock("../../../src/desktop/file-open-events", () => ({
  listenToDesktopFileOpens: () => () => undefined,
}));
vi.mock("../../../src/app/updates/update-bridge", () => ({ listenUpdateCommands: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn(() => false), invoke: vi.fn() }));
// 这两个函数必须是**稳定引用**：每次渲染都返回新对象会让 `commandActions` 的 useMemo
// 每轮都重算，那样这条用例就测不到「依赖表是否漏项」了。
const getViewModeState = () => ({ focus: false, typewriter: false });
let ports: Partial<
  Pick<
    CodeMirrorEditorPorts,
    | "runDocumentLint"
    | "getViewModeState"
    | "getDocumentMetrics"
    | "isComposing"
    | "settlePendingEdits"
  >
> | null = null;
const stableGetRendererPorts = () =>
  ports ? { status: "available", ports } : { status: "unavailable" };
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
import { EditorToast } from "../../../src/app/AppWindowChrome";
import { useToast } from "../../../src/app/controller/useToast";
import { useToastStore } from "../../../src/app/stores/toast-store";

let root: Root;
let container: HTMLDivElement;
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

function Probe({
  liveToasts = false,
  dialogs = false,
}: {
  liveToasts?: boolean;
  dialogs?: boolean;
}) {
  const { toast, showToast } = useToast();
  controller = useDesktopEditorController({
    fileService,
    showToast: liveToasts ? showToast : mocks.showToast,
  });
  if (liveToasts) return createElement(EditorToast, { toast });
  return dialogs
    ? createElement(
        DesktopEditorActionsContext.Provider,
        { value: controller },
        createElement(DesktopModals),
      )
    : null;
}

async function mount(liveToasts = false): Promise<void> {
  await act(async () => root.render(createElement(Probe, { liveToasts })));
}

// 宿主动作不属于 core 的 CommandContext 类型，走实际注册表取本次分发的处理器和结果。
function dispatchHostCommand(id: string) {
  return runtime.commands.dispatch(id, controller!.getCommandContext());
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  ports = null;
  mocks.exportedMarker = [];
  mocks.settings = createDefaultSettings() as unknown as Record<string, unknown>;
  vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  container = document.createElement("div");
  root = createRoot(container);
  await mount();
});

afterEach(async () => {
  await act(async () => root.unmount());
  useToastStore.getState().showToast(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    mocks.settings = {
      ...nextSettings,
      editor: { ...nextSettings.editor, proseFontFamily: "serif" },
    };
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
    const actions: (EditorActionHandlers & AppUi.HostCommandActionHandlers) | undefined =
      controller?.getCommandContext().actions;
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
    expect(await dispatchHostCommand("insert.mermaid.flowchart")).toBe(false);
    expect(await dispatchHostCommand("insert.mermaid.sequence")).toBe(false);
    expect(actions?.toggleFocusMode?.()).toBe(false);
    expect(actions?.toggleTypewriterMode?.()).toBe(false);
    expect(await actions?.toggleSourceMode?.()).toBe(false);
    expect(await dispatchHostCommand("edit.cjkTypography")).toBe(false);
  });

  it.each([
    ["file.exportHtml", exportDocumentAsHtml],
    ["file.exportPdf", exportDocumentAsPdf],
  ] as const)("取消 %s 后返回未处理，且不显示成功或失败提示", async (id, exportDocument) => {
    vi.mocked(exportDocument).mockResolvedValueOnce({ success: false, message: "已取消导出" });
    expect(await dispatchHostCommand(id)).toBe(false);
    expect(exportDocument).toHaveBeenCalledOnce();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("uses the current document for exports and copy with the same command context", async () => {
    await act(async () => {
      runtime.document.replaceDocument(
        { markdown: "first\n", savedMarkdown: "first\n", filePath: "/notes/first.md" },
        { kind: "command", commandId: "test.first" },
      );
    });
    const context = controller!.getCommandContext();
    const dispatchExports = async (path: string, markdown: string) => {
      await act(async () => {
        await runtime.commands.dispatch("file.exportHtml", context);
        await runtime.commands.dispatch("file.exportPdf", context);
        await runtime.commands.dispatch("edit.copyAsHtml", context);
      });
      expect(exportDocumentAsHtml).toHaveBeenLastCalledWith(path, markdown, expect.any(Object));
      expect(exportDocumentAsPdf).toHaveBeenLastCalledWith(path, markdown, expect.any(Object));
      expect(copyDocumentAsHtml).toHaveBeenLastCalledWith(markdown, expect.any(Object));
    };
    await dispatchExports("/notes/first.md", "first\n");
    await act(async () => {
      runtime.document.replaceDocument(
        { markdown: "second\n", savedMarkdown: "second\n", filePath: "/notes/second.md" },
        { kind: "command", commandId: "test.second" },
      );
    });
    await dispatchExports("/notes/second.md", "second\n");
  });
});

describe("block insertion dialogs", () => {
  let editor: CodeMirrorEditorPorts;
  let view: EditorView;
  const focus = vi.fn();
  const readonly = new Compartment();
  const history = () => {
    const { markdown, undoDepth, redoDepth } = inspectCodeMirrorEditorForTesting(editor);
    return { markdown, undoDepth, redoDepth };
  };
  const setReadOnly = (readOnly: boolean) => {
    view.dispatch({ effects: readonly.reconfigure(EditorState.readOnly.of(readOnly)) });
  };
  const open = async (id: "table.insert" | "mdx.openComponentMenu") => {
    await act(async () => {
      await controller!.dispatchCommand(id);
    });
  };

  beforeEach(async () => {
    // jsdom has no layout engine for CodeMirror measurement frames.
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const doc = createDocumentState({ markdown: "draft" });
    const parent = document.body.appendChild(document.createElement("div"));
    parent.dataset.desktopEditorRoot = "";
    const bridge = createCodeMirrorEditorBridge({
      parent,
      document: doc,
      onSyncError() {},
      onQueuedExternalEditResult() {},
    });
    editor = bridge.ports;
    view = EditorView.findFromDOM(parent)!;
    view.dispatch({
      effects: StateEffect.appendConfig.of(readonly.of(EditorState.readOnly.of(false))),
    });
    focus.mockReset();
    ports = {
      ...editor,
      focus: () => {
        focus();
        editor.focus();
      },
    } as CodeMirrorEditorPorts;
    await act(async () => {
      root.render(createElement(Probe, { dialogs: true }));
    });
    return () => {
      bridge.destroy();
      parent.remove();
      act(() => useDocumentUiStore.setState({ pendingBlockInsertion: null }));
    };
  });

  it.each(["table.insert", "mdx.openComponentMenu"] as const)(
    "discards confirmation and close from an outstanding request replaced by %s",
    async (id) => {
      const capture = () => {
        const table = tableDialog;
        const mdx = mdxMenu;
        const plugin = mdx.plugins.find((item) => item.component.name === "Callout")!;
        return id === "table.insert"
          ? {
              open: table.open,
              close: table.onClose,
              confirm: () => table.onConfirm(2, 2),
              markdown: "|     |     |\n| --- | --- |\n|     |     |",
            }
          : {
              open: mdx.open,
              close: mdx.onClose,
              confirm: () => mdx.onInsert(plugin),
              markdown: plugin.insert!.createSnippet(),
            };
      };
      await open(id);
      const old = capture();
      expect(old.open).toBe(true);
      const oldRequest = useDocumentUiStore.getState().pendingBlockInsertion;
      editor.setSelection(0, 5);
      await open(id);
      const current = capture();
      const request = useDocumentUiStore.getState().pendingBlockInsertion!;
      expect(request).not.toBe(oldRequest);
      expect(current.open).toBe(true);
      editor.setSelection(0, 0);
      setReadOnly(true);
      const before = { selection: editor.getSelectionSnapshot(), ...history() };
      mocks.showToast.mockClear();
      act(() => {
        expect(old.confirm()).toBe(false);
        old.close();
      });
      expect(useDocumentUiStore.getState().pendingBlockInsertion).toBe(request);
      expect(capture().open).toBe(true);
      expect({ selection: editor.getSelectionSnapshot(), ...history() }).toEqual(before);
      expect(mocks.showToast).not.toHaveBeenCalled();
      expect(focus).not.toHaveBeenCalled();
      setReadOnly(false);
      act(() => {
        expect(current.confirm()).toBe(true);
      });
      const end = current.markdown.length;
      expect(editor.getSelectionSnapshot().head).toBe(end);
      editor.setSelection(0, end);
      expect(editor.getSelectionSnapshot().text).toBe(current.markdown);
      expect(editor.undo()).toBe(true);
      editor.setSelection(0, 5);
      expect(editor.getSelectionSnapshot().text).toBe("draft");
      expect(editor.undo()).toBe(false);
    },
  );

  it.each([false, true])(
    "syncs a transaction-mapped selection only when the first returned focus is the editor (%s)",
    async (returnsToEditor) => {
      editor.setSelection(1, 4);
      await open("table.insert");
      view.dispatch({ changes: { from: 0, insert: "edit " } });
      const mapped = editor.getSelectionSnapshot();
      expect(mapped).toMatchObject({ anchor: 6, head: 9, text: "raf" });
      const before = history();
      await act(async () => tableDialog.onClose());

      const other = document.body.appendChild(document.createElement("button"));
      try {
        const firstFocus = returnsToEditor ? view.contentDOM : other;
        firstFocus.focus();
        expect(document.activeElement).toBe(firstFocus);
        expect(focus).toHaveBeenCalledTimes(returnsToEditor ? 1 : 0);
        view.contentDOM.focus();
        expect(document.activeElement).toBe(view.contentDOM);
        expect(focus).toHaveBeenCalledTimes(returnsToEditor ? 1 : 0);
        expect(editor.getSelectionSnapshot()).toEqual(mapped);
        expect(history()).toEqual(before);
      } finally {
        other.remove();
      }
    },
  );

  it.each([
    ["zh", "文档处于只读状态，无法插入内容。"],
    ["zh-Hant", "文件處於唯讀狀態，無法插入內容。"],
    ["en", "This document is read-only. Insertion is unavailable."],
    ["ja", "ドキュメントは読み取り専用のため、挿入できません。"],
  ] as const)("localizes the read-only notice in %s", (locale, message) => {
    const i18n = createI18nScope().ensureI18nInitialized(locale);
    expect(getBlockInsertionReadOnlyNotice(i18n, editor)).toBeNull();
    setReadOnly(true);
    expect(getBlockInsertionReadOnlyNotice(i18n, editor)).toBe(message);
  });

  it.each(["   ", 42])("keeps the MDX missing-template notice for %j", async (snippet) => {
    await open("mdx.openComponentMenu");
    const plugin = mdxMenu.plugins[0]!;
    expect(
      mdxMenu.onInsert({
        ...plugin,
        insert: { ...plugin.insert!, createSnippet: () => snippet as string },
      }),
    ).toBe(false);
    expect(mocks.showToast).toHaveBeenCalledTimes(1);
    expect(mocks.showToast).toHaveBeenCalledWith("该 MDX 组件没有可插入模板。");
    expect(mdxMenu.open).toBe(true);
    expect(editor.undo()).toBe(false);
  });

  it("refuses invalid dimensions and stale table targets", async () => {
    await open("table.insert");
    expect(tableDialog.open).toBe(true);
    expect(tableDialog.onConfirm(101, 2)).toBe(false);
    expect(editor.undo()).toBe(false);
    expect(editor.insertBlock("changed", editor.getSelectionSnapshot()).status).toBe("applied");
    expect(tableDialog.onConfirm(2, 2)).toBe(false);
    expect(mocks.showToast).toHaveBeenCalledWith(t("toasts.blockInsertionStale"));
    expect(tableDialog.open).toBe(true);
  });
});

describe("file.checkLinks", () => {
  const markdown = "[target](target.md)";
  const dispatchCheck = () =>
    runtime.commands.dispatch("file.checkLinks", controller!.getCommandContext());
  const messages: string[] = [];

  async function check() {
    let handled = false;
    await act(async () => {
      handled = await dispatchCheck();
    });
    return handled;
  }

  // 同时核对实际渲染文案和所有发出的提示，避免同一批渲染中假成功被后续消息盖掉。
  function expectToast(message: string | null) {
    expect(messages).toEqual(message === null ? [] : [message]);
    expect(container.querySelector('[role="alert"]')?.textContent ?? null).toBe(message);
  }

  function installRenderer() {
    const { renderer } = createRendererTestHarness({
      initialSnapshot: runtime.document.getSnapshot(),
      markdownlint: { lint: () => ({ content: [] }) },
      onEditorChange() {},
      onQueuedExternalEditReady() {},
      onQueuedExternalEditCancelled() {},
    });
    ports = renderer;
    return renderer;
  }

  beforeEach(async () => {
    await mount(true);
    await act(async () => {
      runtime.document.replaceDocument(
        { markdown, savedMarkdown: markdown, filePath: "/notes/test.md" },
        { kind: "command", commandId: "test.open" },
      );
    });
    messages.length = 0;
    return useToastStore.subscribe(({ toast }) => {
      if (toast) messages.push(toast.message);
    });
  });

  it.each([
    { result: "present", errors: 0, warnings: 0 },
    { result: "missing", errors: 1, warnings: 0 },
    { result: "unreadable", errors: 0, warnings: 1 },
  ])(
    "renders the actual link check outcome for a $result target",
    async ({ result, errors, warnings }) => {
      // 仅替代磁盘探针，保留真实链接提取、诊断投影、命令处理与提示渲染。
      const renderer = installRenderer();
      vi.mocked(isTauri).mockReturnValueOnce(true);
      if (result === "unreadable") vi.mocked(invoke).mockRejectedValueOnce(new Error("denied"));
      else
        vi.mocked(invoke).mockResolvedValueOnce({
          "/notes/target.md": { exists: result === "present", headingLines: null },
        });
      try {
        expect(await check()).toBe(true);
        expect(invoke).toHaveBeenCalledWith("inspect_markdown_link_targets", {
          targets: [{ path: "/notes/target.md", includeHeadings: false }],
          workspaceRoot: null,
        });
        expectToast(
          result === "present"
            ? t("toasts.checkLinksPassed")
            : t("toasts.checkLinksFound", { errors, warnings }),
        );
      } finally {
        renderer.destroy();
      }
    },
  );

  it("does not show a late clean probe after opening another document", async () => {
    const renderer = installRenderer();
    let complete!: () => void;
    vi.mocked(isTauri).mockReturnValueOnce(true);
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = () => resolve({ "/notes/target.md": { exists: true, headingLines: null } });
        }),
    );
    try {
      const pending = dispatchCheck();
      expect(invoke).toHaveBeenCalledOnce();
      await act(async () => {
        runtime.document.replaceDocument(
          { markdown, savedMarkdown: markdown, filePath: "/other/test.md" },
          { kind: "command", commandId: "test.switchDocument" },
        );
        complete();
        expect(await pending).toBe(false);
      });
      expectToast(null);
    } finally {
      renderer.destroy();
    }
  });

  it("skips an untitled document when markdown lint is also disabled", async () => {
    const settings = createDefaultSettings();
    mocks.settings = { ...settings, editor: { ...settings.editor, enableMarkdownLint: false } };
    await act(async () => {
      runtime.document.replaceDocument(
        { markdown: "note", savedMarkdown: "note", filePath: null },
        { kind: "command", commandId: "test.untitled" },
      );
    });
    const runDocumentLint = vi.fn().mockResolvedValue([]);
    ports = { getViewModeState, runDocumentLint };
    expect(await check()).toBe(false);
    expect(runDocumentLint).not.toHaveBeenCalled();
    expectToast(null);
  });

  it("does not start against a renderer that cannot represent the active document", async () => {
    const runDocumentLint = vi.fn().mockResolvedValue([]);
    ports = { getViewModeState, getDocumentMetrics: () => null, runDocumentLint };
    expect(await check()).toBe(false);
    expect(runDocumentLint).not.toHaveBeenCalled();
    expectToast(t("toasts.editorNotReady"));
  });

  it("does not report success when the renderer is unavailable", async () => {
    expect(await check()).toBe(false);
    expectToast(t("toasts.editorNotReady"));
  });

  it("reports validation failure through the real renderer and command dispatcher", async () => {
    const error = new Error("probe unavailable");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const validate = vi
      .spyOn(fileSystem, "validateMarkdownRelativeLinks")
      .mockRejectedValueOnce(error);
    const renderer = installRenderer();
    try {
      const handled = await check();
      expect(validate).toHaveBeenCalledOnce();
      expect(handled).toBe(false);
      expect(warning).toHaveBeenCalledWith(expect.any(String), error);
      expectToast(t("settings.updates.status.error"));
    } finally {
      renderer.destroy();
    }
  });

  it.each(["clean", "issues", "failure"])(
    "keeps save successful and quiet after a background check with %s",
    async (result) => {
      await act(async () => {
        runtime.document.applyEditorChange("edited", {
          kind: "renderer",
          clientId: "test",
          sequence: 1,
        });
      });
      vi.spyOn(fileService, "enqueueSaveJob").mockResolvedValueOnce({
        status: "succeeded",
        commit: "committed",
        filePath: "/notes/test.md",
        version: "sha256:saved",
        warnings: [],
      });
      const error = new Error("validator unavailable");
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
      const runDocumentLint = vi.fn<CodeMirrorEditorPorts["runDocumentLint"]>();
      if (result === "failure") runDocumentLint.mockRejectedValueOnce(error);
      else
        runDocumentLint.mockResolvedValueOnce(
          result === "issues" ? [{ from: 0, to: 1, severity: "error", message: "broken" }] : [],
        );

      ports = {
        getViewModeState,
        runDocumentLint,
        isComposing: () => false,
        settlePendingEdits: () => true,
      };
      await act(async () => {
        await controller!.dispatchCommand("file.save");
      });
      expect(useToastStore.getState().toast).toBeNull();
      expect(runDocumentLint).toHaveBeenCalledOnce();
      expect(warning).toHaveBeenCalledTimes(result === "failure" ? 1 : 0);
      expect(runtime.document.getSnapshot().persistenceStatus.kind).toBe("verified");
      expectToast(null);
    },
  );

  it("stays silent when the check is cancelled", async () => {
    ports = {
      getViewModeState,
      runDocumentLint: async () => {
        throw new DOMException("cancelled", "AbortError");
      },
    };
    expect(await check()).toBe(false);
    expectToast(null);
  });

  it.each(["replacement", "edit", "path", "ports", "unmount"])(
    "discards a delayed result after %s",
    async (reason) => {
      let finish!: () => void;
      ports = {
        getViewModeState,
        runDocumentLint: () =>
          new Promise((resolve) => {
            finish = () => resolve([]);
          }),
      };
      const pending = dispatchCheck();
      await act(async () => {
        if (reason === "replacement") {
          runtime.document.replaceDocument(
            { markdown, savedMarkdown: markdown, filePath: "/notes/test.md" },
            { kind: "command", commandId: "test.reopen" },
          );
        } else if (reason === "edit") {
          runtime.document.applyEditorChange("editing", {
            kind: "renderer",
            clientId: "test",
            sequence: 1,
          });
          runtime.document.applyEditorChange(markdown, {
            kind: "renderer",
            clientId: "test",
            sequence: 2,
          });
        } else if (reason === "path") {
          const snapshot = runtime.document.getSnapshot();
          runtime.document.setDocumentPath({
            expectedGeneration: snapshot.documentGeneration,
            expectedStateRevision: snapshot.stateRevision,
            filePath: "/elsewhere/test.md",
            origin: { kind: "command", commandId: "test.rename" },
          });
        } else if (reason === "ports") {
          ports = { getViewModeState, runDocumentLint: async () => [] };
        } else {
          root.render(null);
        }
      });
      await act(async () => {
        finish();
        expect(await pending).toBe(false);
      });
      expectToast(null);
    },
  );

  it.each(["success", "failure"])(
    "ignores an older %s after a newer request completes",
    async (result) => {
      let finish!: () => void;
      const run = vi
        .fn<CodeMirrorEditorPorts["runDocumentLint"]>()
        .mockResolvedValue([{ from: 0, to: 1, severity: "error", message: "newer issue" }]);
      run.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = () => (result === "success" ? resolve([]) : reject(new Error("stale")));
          }),
      );
      ports = { getViewModeState, runDocumentLint: run };
      const pending = dispatchCheck();
      expect(await check()).toBe(true);
      await act(async () => {
        finish();
        expect(await pending).toBe(false);
      });
      expectToast(t("toasts.checkLinksFound", { errors: 1, warnings: 0 }));
    },
  );
});
