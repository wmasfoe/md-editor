// @vitest-environment jsdom
/**
 * @file external-conflict-review-lifecycle.test.ts
 * @description 外部变更审阅的**去重生命周期**：窗口开着才抑制，窗口关掉就重新弹出。
 *
 * 覆盖的回归：`resolveExternalConflict` 会先关掉审阅窗口，再执行「载入磁盘版本」或「另存为」。
 * 这两种动作都可能**不推进磁盘基线**（读盘失败/文件已消失/保存抢先，或用户在原生对话框里取消），
 * 于是同一份外部版本仍然是冲突。若去重只记模块内部「上一次弹过」，下一次 Cmd+S 会被原生守卫
 * 拒绝、三向裁决又判成同一个冲突，却因为去重而不再弹窗 —— 用户看到的是「按了保存，什么都没发生」，
 * 而且会一直如此。
 *
 * 这里走真实链路：真实 `useDesktopEditorController.resolveExternalConflict`、
 * 真实 `useDocumentActionsController.saveDocument`、真实 `document-disk-sync` 模块、
 * 真实 `useExternalConflictStore`，只有原生磁盘读写与文件服务是假端口。
 */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentState, SaveOutcome } from "@md-editor/core";
import { t } from "@md-editor/i18n";
import type { RuntimeFileService } from "@md-editor/file-system";
import type * as AppUi from "@md-editor/app-ui";

const mocks = vi.hoisted(() => ({
  document: null as unknown as DocumentState,
  /** 每次真正打开审阅的记录（顺序 = 弹窗次数） */
  reviews: [] as { readonly filePath: string; readonly reason: string }[],
  /** 当前磁盘内容（`null` 让读取失败，模拟权限被收回） */
  disk: null as string | null,
  outcome: null as SaveOutcome | null,
  showToast: vi.fn(),
  documentChangedListener: null as ((changedPath: string) => void) | null,
  disposeDocumentChanged: vi.fn(),
  jumpToMarkdownFragment: vi.fn(),
}));

/** 被测文档路径必须写成字面量：`vi.mock` 的工厂先于顶层 `const` 求值。 */
const FILE = "/notes/post.md";
const OPENED_TEXT = "value = 1\n";
const DRAFT_TEXT = "value = 3\n";
const EXTERNAL_TEXT = "value = 2\n";
const OPENED_VERSION = "sha256:opened";

vi.mock("../../../src/app/runtime/editor-runtime", async () => {
  const { createDocumentState } = await import("@md-editor/core");
  mocks.document = createDocumentState({ markdown: "" });
  return { runtime: { document: mocks.document } };
});

// 端口与生产一致：磁盘读写可控，审阅窗口的开关落在**真实 store** 上。
vi.mock("../../../src/app/controller/desktop-disk-sync-ports", async () => {
  const { isDocumentSaveInFlight } = await import("../../../src/app/controller/document-disk-sync");
  const { useExternalConflictStore } =
    await import("../../../src/app/stores/external-conflict-store");
  return {
    desktopDiskSyncPorts: {
      get document() {
        return mocks.document;
      },
      readDisk: async (filePath: string) => {
        if (mocks.disk === null) throw new Error("permission denied");
        return { filePath, markdown: mocks.disk, version: "sha256:external" };
      },
      isSaveInFlight: isDocumentSaveInFlight,
      openConflictReview: (review: { readonly filePath: string; readonly reason: string }) => {
        mocks.reviews.push(review);
        useExternalConflictStore.getState().openReview(review as never);
      },
      currentConflictReview: () => useExternalConflictStore.getState().review,
    },
  };
});

// 监听回调由真控制器建立；测试只负责投递「磁盘被外部改写了」这件事。
vi.mock("../../../src/desktop/document-watcher-events", () => ({
  listenToDocumentChanged: (listener: (changedPath: string) => void) => {
    mocks.documentChangedListener = listener;
    return mocks.disposeDocumentChanged;
  },
}));

vi.mock("../../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings: { keymaps: {}, updateChannel: "stable" },
    updateStatus: { state: "idle" },
  }),
}));

vi.mock("@md-editor/app-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof AppUi>();
  return {
    ...actual,
    useEditorUiActions: () => ({
      getRendererPorts: () => ({ status: "unavailable" }) as never,
      jumpToMarkdownFragment: mocks.jumpToMarkdownFragment,
    }),
  };
});

vi.mock("../../../src/app/ai/desktop-ai-service", () => ({ desktopAiService: {} }));
vi.mock("../../../src/app/ai/style-learning/style-profile-request", () => ({
  ensureStyleCloudConsent: vi.fn(),
  getStyleProfileForRequest: vi.fn(),
}));
vi.mock("../../../src/app/controller/export-controller", () => ({
  copyDocumentAsHtml: vi.fn(),
  checkDocumentLinksAndLint: vi.fn(),
  exportDocumentAsHtml: vi.fn(),
  exportDocumentAsPdf: vi.fn(),
  resolveExportStyling: vi.fn(),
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
  listenToDesktopFileOpens: vi.fn(),
}));
vi.mock("../../../src/app/updates/update-bridge", () => ({ listenUpdateCommands: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: vi.fn() }));

import {
  adoptOpenedDocument,
  documentDiskBaseline,
  reconcileExternalDiskChange,
  resetDocumentDiskSyncState,
} from "../../../src/app/controller/document-disk-sync";
import { desktopDiskSyncPorts } from "../../../src/app/controller/desktop-disk-sync-ports";
import { useDesktopEditorController } from "../../../src/app/controller/useDesktopEditorController";
import { useDocumentActionsController } from "../../../src/app/controller/useDocumentActionsController";
import { useExternalConflictStore } from "../../../src/app/stores/external-conflict-store";

let root: Root;
let controller: ReturnType<typeof useDesktopEditorController> | null = null;
let saveDocument: ((forceDialog?: boolean) => Promise<boolean>) | null = null;

const fileService = {
  enqueueSaveJob: async () => mocks.outcome!,
} as unknown as RuntimeFileService;

const runFileAction = async (_label: unknown, action: () => Promise<void>) => {
  await action();
};

function Probe(): null {
  const docActions = useDocumentActionsController({
    fileService,
    getRendererPorts: () => ({ status: "unavailable" }) as never,
    refreshFolderForDocumentPath: async () => undefined,
    requestConfirmation: async () => "secondary",
    runFileAction,
    setHasActiveDocument: () => undefined,
    setOpenedAsset: () => undefined,
    showOpenedFolder: () => undefined,
    showToast: mocks.showToast,
  });
  saveDocument = docActions.saveDocument;
  controller = useDesktopEditorController({ fileService, showToast: mocks.showToast });
  return null;
}

/** 让监听回调里 fire-and-forget 的裁决真正跑完（读盘是异步的）。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function mount(): Promise<void> {
  await act(async () => root.render(createElement(Probe)));
}

/** 投递一次「当前文档被外部改写」的原生监听事件。 */
async function notifyExternalWrite(): Promise<void> {
  await act(async () => {
    mocks.documentChangedListener?.(FILE);
    await settle();
  });
}

/** 当前展示中的审阅（窗口关了就是 `null`）。 */
function openReview(): { readonly filePath: string; readonly reason: string } | null {
  return useExternalConflictStore.getState().review;
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.reviews = [];
  mocks.disk = EXTERNAL_TEXT;
  mocks.outcome = null;
  resetDocumentDiskSyncState();
  useExternalConflictStore.getState().closeReview();
  vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }));

  // 文档状态机是模块单例：每个用例都从「草稿与磁盘基线已经分叉」的同一初始状态开始。
  mocks.document.replaceDocument(
    { markdown: DRAFT_TEXT, savedMarkdown: OPENED_TEXT, filePath: FILE },
    { kind: "command", commandId: "test.open" },
  );
  adoptOpenedDocument({ filePath: FILE, markdown: OPENED_TEXT, version: OPENED_VERSION });

  root = createRoot(document.createElement("div"));
  await mount();
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe("external conflict review lifecycle", () => {
  it("suppresses repeated watcher events while the review is actually open", async () => {
    await notifyExternalWrite();
    expect(openReview()).toMatchObject({ filePath: FILE, reason: "overlapping-edits" });

    await notifyExternalWrite();
    await notifyExternalWrite();

    // 同一个外部版本反复到达是同一件事：窗口还开着，不重复弹。
    expect(mocks.reviews).toHaveLength(1);
  });

  it("reopens the same-version conflict after the disk failed to load", async () => {
    await notifyExternalWrite();
    expect(openReview()).not.toBeNull();

    // 用户点「载入磁盘版本」，但此刻原生读不出内容（权限/IO 失败）。
    mocks.disk = null;
    await act(async () => {
      await controller!.resolveExternalConflict("load-disk");
    });

    // 窗口关掉了，草稿一个字都没动，基线也没有前进。
    expect(openReview()).toBeNull();
    expect(mocks.document.getSnapshot().markdown).toBe(DRAFT_TEXT);
    expect(documentDiskBaseline()).toMatchObject({ version: OPENED_VERSION });
    expect(mocks.showToast).toHaveBeenCalledWith(t("toasts.externalChangeLoadFailed"));

    // 下一次显式保存又被原生守卫拒绝，且磁盘仍是同一个外部版本。
    mocks.disk = EXTERNAL_TEXT;
    mocks.outcome = {
      status: "conflict",
      commit: "not-committed",
      reason: "target-changed",
      filePath: FILE,
    };
    await act(async () => {
      await saveDocument!(false);
    });

    // 拒绝必须重新落在可操作的审阅上，而不是一次零反馈的空操作。
    expect(openReview()).toMatchObject({ filePath: FILE, reason: "overlapping-edits" });
    expect(mocks.reviews).toHaveLength(2);
    expect(mocks.document.getSnapshot().markdown).toBe(DRAFT_TEXT);
  });

  it("reopens the same-version conflict after the Save As dialog is cancelled", async () => {
    await notifyExternalWrite();
    expect(openReview()).not.toBeNull();

    // 用户点「另存为」又在原生对话框里取消：没有提交，基线保持原样。
    mocks.outcome = {
      status: "cancelled",
      commit: "not-committed",
      phase: "dialog",
      reason: "dialog-cancelled",
    };
    await act(async () => {
      await controller!.resolveExternalConflict("save-as");
    });

    expect(openReview()).toBeNull();
    expect(mocks.document.getSnapshot().markdown).toBe(DRAFT_TEXT);
    expect(documentDiskBaseline()).toMatchObject({ version: OPENED_VERSION });

    // 下一次显式保存仍然被同一个外部版本拦住：审阅必须重新弹出。
    mocks.outcome = {
      status: "conflict",
      commit: "not-committed",
      reason: "target-changed",
      filePath: FILE,
    };
    await act(async () => {
      await saveDocument!(false);
    });

    expect(openReview()).toMatchObject({ filePath: FILE, reason: "overlapping-edits" });
    expect(mocks.reviews).toHaveLength(2);
  });

  it("keeps one review while a rejected save repeats for the version that is already shown", async () => {
    mocks.outcome = {
      status: "conflict",
      commit: "not-committed",
      reason: "target-changed",
      filePath: FILE,
    };
    await act(async () => {
      await saveDocument!(false);
    });
    expect(openReview()).toMatchObject({ reason: "overlapping-edits" });

    // 窗口还开着时再按一次 Cmd+S：同一份外部版本，不再叠一个新窗口。
    await act(async () => {
      await saveDocument!(false);
    });

    expect(mocks.reviews).toHaveLength(1);
    expect(openReview()).not.toBeNull();
    // 三向裁决本身仍然照常跑（每次拒绝都要看一眼磁盘）。
    expect(await reconcileExternalDiskChange(desktopDiskSyncPorts)).toMatchObject({
      kind: "conflict",
    });
  });
});
