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
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { attachMainWindowWorkspaceSession } from "../../../src/app/main-window-workspace";
import type { DocumentState, SaveOutcome } from "@md-editor/core";
import type * as FolderWatcherEvents from "../../../src/desktop/folder-watcher-events";
import { t } from "@md-editor/i18n";
import type { RuntimeFileService } from "@md-editor/file-system";
import type * as AppUi from "@md-editor/app-ui";
import { createDefaultSettings } from "../../../src/app/settings/app-settings";

const settings = createDefaultSettings();

const mocks = vi.hoisted(() => ({
  document: null as unknown as DocumentState,
  /** 每次真正打开审阅的记录（顺序 = 弹窗次数） */
  reviews: [] as { readonly filePath: string; readonly reason: string }[],
  /** 当前磁盘内容（`null` 让读取失败，模拟权限被收回） */
  disk: null as string | null,
  outcome: null as SaveOutcome | null,
  showToast: vi.fn(),
  documentChangedListener: null as ((changedPath: string) => void) | null,
  /** 原生「打开文件」监听回调（快捷键/双击文件都投递到这里）。 */
  openFromSystem: null as ((filePath: string) => void) | null,
  /** 每次真实读盘的路径（顺序 = 读取次数）。 */
  readPaths: [] as string[],
  /** 每次真实请求保存的次数（另存为也要过一次）。 */
  saveRequests: 0,
  /** 为 `true` 时下一次读盘挂起，直到测试调用 `releaseDiskRead()`（模拟慢盘）。 */
  holdDiskReads: false,
  releaseDiskRead: null as (() => void) | null,
  disposeDocumentChanged: vi.fn(),
  jumpToMarkdownFragment: vi.fn(),
  /** 原生文档监听切换的真实调用顺序（`watch:<path>` / `unwatch`）。 */
  watcherCalls: [] as string[],
  /** 为 `true` 时下一次 `watchDocument` 挂起，直到测试调用 `releaseWatch()`。 */
  holdWatch: false,
  releaseWatch: null as (() => void) | null,
}));

/** 被测文档路径必须写成字面量：`vi.mock` 的工厂先于顶层 `const` 求值。 */
const FILE = "/notes/post.md";
const OTHER_FILE = "/notes/other.md";
const OPENED_TEXT = "value = 1\n";
const DRAFT_TEXT = "value = 3\n";
const EXTERNAL_TEXT = "value = 2\n";
const LATER_TEXT = "value = 3 (typed later)\n";
const REOPENED_TEXT = "value = 9\n";
const OTHER_TEXT = "other = 0\n";
const OPENED_VERSION = "sha256:opened";

vi.mock("../../../src/app/runtime/editor-runtime", async () => {
  const { createDocumentState } = await import("@md-editor/core");
  const { createDocumentEditLock } = await import("../../../src/app/runtime/document-edit-lock");
  const { windowOperations } = await import("../../../src/app/runtime/workspace-operations");
  mocks.document = createDocumentState({ markdown: "" });
  return {
    runtime: { document: mocks.document },
    documentEditLock: createDocumentEditLock(windowOperations),
  };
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
        mocks.readPaths.push(filePath);
        if (mocks.holdDiskReads) {
          mocks.holdDiskReads = false;
          await new Promise<void>((resolve) => {
            mocks.releaseDiskRead = resolve;
          });
        }
        if (mocks.disk === null) throw new Error("permission denied");
        return { filePath, markdown: mocks.disk, version: "sha256:external" };
      },
      isSaveInFlight: isDocumentSaveInFlight,
      openConflictReview: (review: { readonly filePath: string; readonly reason: string }) => {
        mocks.reviews.push(review);
        useExternalConflictStore.getState().openReview(review as never);
      },
      closeConflictReview: () => useExternalConflictStore.getState().closeReview(),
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
  // 测试通过假适配器控制监听 IPC 的完成顺序。
  watchDocument: (path: string) => {
    mocks.watcherCalls.push(`watch:${path}`);
    if (!mocks.holdWatch) return Promise.resolve();
    mocks.holdWatch = false;
    return new Promise<void>((resolve) => {
      mocks.releaseWatch = resolve;
    });
  },
  unwatchDocument: () => {
    mocks.watcherCalls.push("unwatch");
    return Promise.resolve();
  },
}));

vi.mock("../../../src/desktop/file-adapter", () => ({
  areDocumentPathsEquivalent: async () => false,
  watchFolder: async () => undefined,
  unwatchFolder: async () => undefined,
  readDocumentDiskSnapshot: async () => null,
}));

vi.mock("../../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings,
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
vi.mock("../../../src/desktop/folder-watcher-events", async (importOriginal) => ({
  ...(await importOriginal<typeof FolderWatcherEvents>()),
  listenToFolderChanged: vi.fn(),
  listenToFolderMissing: vi.fn(),
}));
vi.mock("../../../src/app/controller/use-editor-window-opens", () => ({
  useEditorWindowOpens: (load: (kind: string, path: string) => Promise<unknown>) => {
    mocks.openFromSystem = (path) => {
      void load("document", path);
    };
  },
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
vi.mock("../../../src/app/controller/use-workspace-search-window", () => ({
  useWorkspaceSearchWindow: () => ({ workspaceSearch: null, openWorkspaceSearch: vi.fn() }),
}));

import { useDesktopEditorController } from "../../../src/app/controller/useDesktopEditorController";
import { useDocumentActionsController } from "../../../src/app/controller/useDocumentActionsController";
import { useConfirmationStore } from "../../../src/app/stores/confirmation-store";
import { useExternalConflictStore } from "../../../src/app/stores/external-conflict-store";

let root: Root;
let mounted = true;
let controller: ReturnType<typeof useDesktopEditorController> | null = null;
let saveDocument: ((forceDialog?: boolean) => Promise<boolean>) | null = null;

const fileService = {
  enqueueSaveJob: async () => {
    mocks.saveRequests += 1;
    return mocks.outcome!;
  },
  openDocumentAtPath: async (filePath: string) => ({ filePath, markdown: OTHER_TEXT }),
  refreshFolder: async (rootPath: string) => ({
    rootPath,
    rootName: "notes",
    tree: { name: "notes", path: rootPath, kind: "directory" as const, children: [] },
  }),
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

/**
 * 原生「打开文件」加速键：真实监听回调 → 真实 `openRecentFile` → 真实文档替换。
 *
 * 草稿是脏的，所以中途会过未保存确认闸门；这里选「不保存」，与用户点「不保存并继续」等价。
 */
async function openViaSystemAccelerator(filePath: string): Promise<void> {
  await act(async () => {
    mocks.openFromSystem?.(filePath);
    await settle();
  });
  await act(async () => {
    useConfirmationStore.getState().resolveConfirmation("secondary");
    await settle();
    await settle();
  });
}

/** 当前展示中的审阅（窗口关了就是 `null`）。 */
function openReview(): { readonly filePath: string; readonly reason: string } | null {
  return useExternalConflictStore.getState().review;
}

beforeAll(attachMainWindowWorkspaceSession);

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.reviews = [];
  mocks.readPaths = [];
  mocks.saveRequests = 0;
  mocks.holdDiskReads = false;
  mocks.releaseDiskRead = null;
  mocks.watcherCalls = [];
  mocks.holdWatch = false;
  mocks.releaseWatch = null;
  mounted = true;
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
  if (mounted) act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe("external conflict review lifecycle", () => {
  it("binds the disk version to the checkpoint before enqueueing and omits it for Save As", async () => {
    const begin = vi.spyOn(mocks.document, "beginSave");
    mocks.outcome = {
      status: "cancelled",
      commit: "not-committed",
      phase: "dialog",
      reason: "dialog-cancelled",
    };
    try {
      await act(async () => {
        await saveDocument!(false);
      });
      await act(async () => {
        await saveDocument!(true);
      });
      expect(begin).toHaveBeenNthCalledWith(1, {
        kind: "current-path",
        path: FILE,
        expectedVersion: OPENED_VERSION,
      });
      expect(begin).toHaveBeenNthCalledWith(2, { kind: "prompt", suggestedPath: FILE });
    } finally {
      begin.mockRestore();
    }
  });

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

/**
 * 审阅窗口属于**发起它的那篇文档**（路径 + 代际）。
 *
 * 回归的真实事件序列：审阅还开着，用户用原生打开加速键换了文件（或重开同一路径的新会话），
 * 然后点到那个还没消失的旧弹窗。旧行为会把这个动作落到**当前**文档上：把另一篇文件的磁盘内容
 * 载进来，或者给另一篇文件开「另存为」。
 */
describe("external conflict review identity", () => {
  it("closes the review when the open accelerator switches to another file", async () => {
    await notifyExternalWrite();
    expect(openReview()).toMatchObject({ filePath: FILE, reason: "overlapping-edits" });

    await openViaSystemAccelerator(OTHER_FILE);

    expect(mocks.document.getSnapshot()).toMatchObject({
      filePath: OTHER_FILE,
      markdown: OTHER_TEXT,
    });
    // 文档边界一到就关窗：界面上不会留着一个「点了会改别的文件」的审阅。
    expect(openReview()).toBeNull();
  });

  it("never loads another file's disk version from a review left over from the previous file", async () => {
    await notifyExternalWrite();
    const readsBeforeDispatch = mocks.readPaths.length;

    await act(async () => {
      // 换文件与旧弹窗上的点击落在同一次任务里：关窗 effect 还没跑，旧审阅仍在 store 中。
      mocks.document.replaceDocument(
        { markdown: OTHER_TEXT, savedMarkdown: OTHER_TEXT, filePath: OTHER_FILE },
        { kind: "command", commandId: "file.open" },
      );
      await controller!.resolveExternalConflict("load-disk");
    });

    // 派发时独立校验，而不是指望 effect 已经关过窗：动作属于上一篇，整轮作废。
    expect(mocks.showToast).toHaveBeenCalledWith(t("toasts.externalChangeReviewExpired"));
    expect(mocks.document.getSnapshot()).toMatchObject({
      filePath: OTHER_FILE,
      markdown: OTHER_TEXT,
    });
    // 连读盘都没有发生：新文档的磁盘内容没有被这次旧动作拖进来。
    expect(mocks.readPaths).toHaveLength(readsBeforeDispatch);
    expect(mocks.readPaths).not.toContain(OTHER_FILE);
  });

  it("never starts a Save As for the new document from a stale review", async () => {
    await notifyExternalWrite();

    await act(async () => {
      mocks.document.replaceDocument(
        { markdown: OTHER_TEXT, savedMarkdown: OTHER_TEXT, filePath: OTHER_FILE },
        { kind: "command", commandId: "file.open" },
      );
      await controller!.resolveExternalConflict("save-as");
    });

    expect(mocks.saveRequests).toBe(0);
    expect(mocks.showToast).toHaveBeenCalledWith(t("toasts.externalChangeReviewExpired"));
    expect(mocks.document.getSnapshot()).toMatchObject({ filePath: OTHER_FILE });
  });

  it("never acts on a reopened session of the same path", async () => {
    await notifyExternalWrite();
    const readsBeforeDispatch = mocks.readPaths.length;

    await act(async () => {
      // 同一路径重新打开 = 新一次会话：路径字符串完全一样，只有代际能区分。
      mocks.document.replaceDocument(
        { markdown: REOPENED_TEXT, savedMarkdown: REOPENED_TEXT, filePath: FILE },
        { kind: "command", commandId: "file.open" },
      );
      await controller!.resolveExternalConflict("load-disk");
    });

    expect(mocks.showToast).toHaveBeenCalledWith(t("toasts.externalChangeReviewExpired"));
    expect(mocks.document.getSnapshot()).toMatchObject({
      filePath: FILE,
      markdown: REOPENED_TEXT,
    });
    expect(mocks.readPaths).toHaveLength(readsBeforeDispatch);
  });
});

/**
 * 「载入磁盘版本」是异步的：读盘期间用户可能又敲了字。
 *
 * 这次载入只对**用户点按钮那一刻**的草稿有效。旧行为用 await 之后的版本号做乐观令牌，
 * 于是状态机把「已经变过」的正文当成核对过的内容，静默丢弃了用户点完之后打的字。
 */
describe("loading the disk version across an awaited read", () => {
  /** 挂起读盘的「载入磁盘版本」，返回放行函数。 */
  async function startHeldLoad(): Promise<() => Promise<void>> {
    mocks.holdDiskReads = true;
    let pending: Promise<void> | null = null;
    await act(async () => {
      pending = controller!.resolveExternalConflict("load-disk");
    });
    expect(mocks.releaseDiskRead).not.toBeNull();
    return async () => {
      await act(async () => {
        mocks.releaseDiskRead?.();
        await pending;
      });
    };
  }

  it("keeps the edits typed after the choice and refuses to discard them", async () => {
    await notifyExternalWrite();
    expect(openReview()).not.toBeNull();

    const finish = await startHeldLoad();
    // 用户点完「载入磁盘版本」、磁盘还没读完时又敲了字。
    await act(async () => {
      mocks.document.applyEditorChange(LATER_TEXT, {
        kind: "renderer",
        clientId: "test-editor",
        sequence: 1,
      });
    });
    await finish();

    // 新打的字属于「没被这次确认覆盖」的草稿：一个字都不能丢，基线也不能前进。
    expect(mocks.document.getSnapshot()).toMatchObject({
      markdown: LATER_TEXT,
      savedMarkdown: OPENED_TEXT,
    });
    expect(documentDiskBaseline()).toMatchObject({ filePath: FILE, version: OPENED_VERSION });
    expect(mocks.showToast).toHaveBeenCalledWith(t("toasts.externalChangeLoadFailed"));
  });

  it("does load the disk version when nothing changed during the read (inverse proof)", async () => {
    await notifyExternalWrite();
    const finish = await startHeldLoad();
    await finish();

    expect(mocks.document.getSnapshot()).toMatchObject({
      markdown: EXTERNAL_TEXT,
      savedMarkdown: EXTERNAL_TEXT,
      isDirty: false,
    });
    expect(documentDiskBaseline()).toMatchObject({ filePath: FILE, version: "sha256:external" });
    expect(mocks.showToast).not.toHaveBeenCalledWith(t("toasts.externalChangeLoadFailed"));
    expect(mocks.showToast).not.toHaveBeenCalledWith(t("toasts.externalChangeReviewExpired"));
  });
});

/**
 * 读盘失败（权限 / 非 UTF-8）的旧行为是「死路」：编辑器停在旧内容上、用户零提示，
 * 只有下一次保存结算时那个标记才被取走。
 *
 * 现在宿主要如实提示一次，但**不能**：
 * - 把读失败包装成一份差异或「磁盘状态未知」的审阅（草稿并没有被证明和谁冲突）；
 * - 对同一篇文档的重复事件反复提示；
 * - 把读盘期间换掉的那篇文档的失败，提示到当前文档头上。
 */
describe("external change read failures", () => {
  it("notifies once per document when the disk content cannot be read", async () => {
    mocks.disk = null;
    await notifyExternalWrite();

    expect(mocks.showToast).toHaveBeenCalledWith(t("toasts.externalChangeUnreadable"));
    // 草稿、基线、窗口都没有被这次失败改动；也没有伪造出任何差异。
    expect(openReview()).toBeNull();
    expect(mocks.document.getSnapshot()).toMatchObject({ markdown: DRAFT_TEXT });
    expect(documentDiskBaseline()).toMatchObject({ version: OPENED_VERSION });

    mocks.showToast.mockClear();
    await notifyExternalWrite();
    await notifyExternalWrite();
    expect(mocks.showToast).not.toHaveBeenCalledWith(t("toasts.externalChangeUnreadable"));
  });

  it("notifies again for another document identity", async () => {
    mocks.disk = null;
    await notifyExternalWrite();
    mocks.showToast.mockClear();

    await act(async () => {
      mocks.document.replaceDocument(
        { markdown: OTHER_TEXT, savedMarkdown: OTHER_TEXT, filePath: OTHER_FILE },
        { kind: "command", commandId: "file.open" },
      );
    });
    adoptOpenedDocument({ filePath: OTHER_FILE, markdown: OTHER_TEXT, version: "sha256:other" });

    await act(async () => {
      mocks.documentChangedListener?.(OTHER_FILE);
      await settle();
    });

    expect(mocks.showToast).toHaveBeenCalledWith(t("toasts.externalChangeUnreadable"));
  });

  it("never reports a read failure that belongs to the document it replaced", async () => {
    mocks.holdDiskReads = true;
    mocks.disk = null;
    await act(async () => {
      mocks.documentChangedListener?.(FILE);
      await Promise.resolve();
    });
    expect(mocks.releaseDiskRead).not.toBeNull();

    // 读盘还挂着时换了文件：这次失败属于上一篇。
    await act(async () => {
      mocks.document.replaceDocument(
        { markdown: OTHER_TEXT, savedMarkdown: OTHER_TEXT, filePath: OTHER_FILE },
        { kind: "command", commandId: "file.open" },
      );
    });
    await act(async () => {
      mocks.releaseDiskRead?.();
      await settle();
    });

    expect(mocks.showToast).not.toHaveBeenCalledWith(t("toasts.externalChangeUnreadable"));
  });
});

/**
 * 原生 `DocumentWatcherState` 是进程级状态：切文档要换监听，关闭/卸载要摘掉监听，
 * 而 `watchDocument` / `unwatchDocument` 都是异步 IPC —— 晚到的 watch 不能盖掉后一次 unwatch。
 */
describe("active document watcher lifecycle", () => {
  it("watches the opened document and stops watching when it is closed", async () => {
    expect(mocks.watcherCalls).toEqual([`watch:${FILE}`]);

    await act(async () => {
      mocks.document.replaceDocument(
        { markdown: "", savedMarkdown: "", filePath: null },
        { kind: "command", commandId: "file.new" },
      );
      await settle();
    });

    expect(mocks.watcherCalls).toEqual([`watch:${FILE}`, "unwatch"]);
  });

  it("queues the unwatch behind an in-flight watch so a late watch cannot win", async () => {
    mocks.holdWatch = true;
    await act(async () => {
      mocks.document.replaceDocument(
        { markdown: OTHER_TEXT, savedMarkdown: OTHER_TEXT, filePath: OTHER_FILE },
        { kind: "command", commandId: "file.open" },
      );
      await settle();
    });
    expect(mocks.watcherCalls).toEqual([`watch:${FILE}`, `watch:${OTHER_FILE}`]);
    expect(mocks.releaseWatch).not.toBeNull();

    // watch(B) 还没落地就关闭文档：unwatch 必须排在它后面，而不是先发出去再被它盖掉。
    await act(async () => {
      mocks.document.replaceDocument(
        { markdown: "", savedMarkdown: "", filePath: null },
        { kind: "command", commandId: "file.new" },
      );
      await settle();
    });
    expect(mocks.watcherCalls).not.toContain("unwatch");

    await act(async () => {
      mocks.releaseWatch?.();
      await settle();
    });
    expect(mocks.watcherCalls).toEqual([`watch:${FILE}`, `watch:${OTHER_FILE}`, "unwatch"]);
  });

  it("removes the native watcher on unmount", async () => {
    await act(async () => {
      root.unmount();
      await settle();
    });
    mounted = false;

    expect(mocks.watcherCalls).toEqual([`watch:${FILE}`, "unwatch"]);
  });
});
