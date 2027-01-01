// @vitest-environment jsdom
/**
 * @file document-save-external-feedback.test.ts
 * @description 保存被原生守卫拒绝后的**用户可见结局**（真实 hook + 真实磁盘同步模块 + 假原生端口）。
 *
 * 两条承诺：
 * 1. 每一次被拒绝的写入都收在一个可操作的界面里：三向裁决读不到磁盘时补一次
 *    「磁盘状态未知」的审阅，绝不出现「按了 Cmd+S 却毫无反应」；
 * 2. 保存期间被让路丢弃的外部变更事件不会永久消失：结算后补判一次，编辑器不会停在旧内容上。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentState, SaveOutcome } from "@md-editor/core";
import { t } from "@md-editor/i18n";
import type { RuntimeFileService } from "@md-editor/file-system";

const mocks = vi.hoisted(() => ({
  document: null as unknown as DocumentState,
  reviews: [] as unknown[],
  disk: null as { filePath: string; markdown: string; version: string } | null,
  showToast: vi.fn(),
  pendingDraft: vi.fn(),
  openedSource: vi.fn(),
  /** 在「保存进行中」这一刻跑的副作用（模拟监听事件与保存抢跑）。 */
  duringSave: null as (() => Promise<void>) | null,
  outcome: null as SaveOutcome | null,
}));

/** 被测文档路径。必须写成字面量：`vi.mock` 的工厂会先于顶层 `const` 求值。 */
const FILE = "/notes/post.md";

vi.mock("../../../src/app/runtime/editor-runtime", async () => {
  const { createDocumentState: create } = await import("@md-editor/core");
  const { createDocumentEditLock } = await import("../../../src/app/runtime/document-edit-lock");
  const { windowOperations: ops } = await import("../../../src/app/runtime/workspace-operations");
  mocks.document = create({
    markdown: "draft\n",
    savedMarkdown: "disk\n",
    filePath: "/notes/post.md",
  });
  return {
    runtime: { document: mocks.document },
    documentEditLock: createDocumentEditLock(ops),
  };
});

// 端口全部注入：磁盘读取、保存进行中判定与审阅落地都在测试里观察。
vi.mock("../../../src/app/controller/desktop-disk-sync-ports", async () => {
  const { isDocumentSaveInFlight } = await import("../../../src/app/controller/document-disk-sync");
  const { useExternalConflictStore } =
    await import("../../../src/app/stores/external-conflict-store");
  return {
    desktopDiskSyncPorts: {
      get document() {
        return mocks.document;
      },
      readDisk: async () => {
        // 权限被收回：原生读不出内容，守卫因此判为「已变化」。
        if (mocks.disk === null) throw new Error("permission denied");
        return mocks.disk;
      },
      isSaveInFlight: isDocumentSaveInFlight,
      // 与生产端口一致：审阅窗口的开关落在真实 store 上（去重读的就是它）。
      openConflictReview: (review: unknown) => {
        mocks.reviews.push(review);
        useExternalConflictStore.getState().openReview(review as never);
      },
      closeConflictReview: () => useExternalConflictStore.getState().closeReview(),
      currentConflictReview: () => useExternalConflictStore.getState().review,
    },
  };
});

vi.mock("../../../src/app/controller/session-controller", () => ({
  sessionStore: { clearActiveSession: vi.fn() },
  checkPendingDraft: async () => null,
  recordDocumentHistory: vi.fn(),
}));
vi.mock("../../../src/app/controller/export-controller", () => ({
  checkDocumentLinksAndLint: vi.fn(),
}));
vi.mock("../../../src/app/controller/recent-files-store", () => ({
  recentFilesStore: { add: async () => undefined, list: () => [], remove: async () => undefined },
}));
vi.mock("../../../src/app/stores/document-ui-store", () => ({
  useDocumentUiStore: Object.assign((selector: (state: unknown) => unknown) => selector({}), {
    getState: () => ({ setPendingDraft: mocks.pendingDraft }),
  }),
}));

import {
  adoptOpenedDocument,
  reconcileExternalDiskChange,
  resetDocumentDiskSyncState,
} from "../../../src/app/controller/document-disk-sync";
import { desktopDiskSyncPorts } from "../../../src/app/controller/desktop-disk-sync-ports";
import { useExternalConflictStore } from "../../../src/app/stores/external-conflict-store";
import { windowOperations } from "../../../src/app/runtime/workspace-operations";
import { useDocumentActionsController } from "../../../src/app/controller/useDocumentActionsController";
import { recordDocumentHistory } from "../../../src/app/controller/session-controller";
import * as recovery from "../../../src/app/controller/document-recovery";

let root: Root;
let actions: ReturnType<typeof useDocumentActionsController> | null = null;

const fileService = {
  enqueueSaveJob: async () => {
    // 保存进行中：监听事件此刻会因 `save-in-flight` 让路。
    await mocks.duringSave?.();
    return mocks.outcome!;
  },
} as unknown as RuntimeFileService;

function Probe(): null {
  actions = useDocumentActionsController({
    fileService,
    getRendererPorts: () => ({ status: "unavailable" }) as never,
    refreshFolderForDocumentPath: async () => undefined,
    onOpenedSource: mocks.openedSource,
    requestConfirmation: async () => "secondary",
    runFileAction: (label, action) => Promise.resolve(action()).then(() => undefined),
    setHasActiveDocument: () => undefined,
    setOpenedAsset: () => undefined,
    showToast: mocks.showToast,
  });
  return null;
}

async function mount(): Promise<void> {
  await act(async () => root.render(createElement(Probe)));
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.reviews = [];
  mocks.disk = null;
  mocks.duringSave = null;
  mocks.outcome = null;
  resetDocumentDiskSyncState();
  useExternalConflictStore.getState().closeReview();
  // 文档状态机是模块单例：每个用例都从同一份初始文档开始。
  mocks.document.replaceDocument(
    { markdown: "draft\n", savedMarkdown: "disk\n", filePath: FILE },
    { kind: "command", commandId: "test.reset" },
  );
  root = createRoot(document.createElement("div"));
  await mount();
});

afterEach(() => {
  act(() => root.unmount());
});

describe("document save after a rejected write", () => {
  it.each([false, true])(
    "permits explicit save with recovery storage offline (Save As=%s)",
    async (saveAs) => {
      const unavailable = vi
        .spyOn(recovery, "checkpointDraft")
        .mockRejectedValue(new Error("no recovery space"));
      const target = saveAs ? "/notes/new-target.md" : FILE;
      mocks.outcome = {
        status: "succeeded",
        commit: "committed",
        filePath: target,
        version: "committed",
        warnings: [],
      };
      const enqueue = vi.spyOn(fileService, "enqueueSaveJob");
      try {
        await act(async () => {
          expect(await actions!.decideDiscard()).toEqual({ kind: "failed" });
        });
        expect(enqueue).not.toHaveBeenCalled();
        await act(async () => {
          expect(await actions!.saveDocument(saveAs)).toBe(true);
        });
        expect(enqueue).toHaveBeenCalledOnce();
        expect(mocks.document.getSnapshot()).toMatchObject({ filePath: target, isDirty: false });
      } finally {
        unavailable.mockRestore();
        enqueue.mockRestore();
      }
    },
  );

  it("refuses to leave the document when the previously published draft receipt is invalid", async () => {
    const missing = vi.spyOn(recovery, "verifyDraftReceipt").mockResolvedValueOnce(false);
    try {
      await act(async () => expect(await actions!.decideDiscard()).toEqual({ kind: "failed" }));
      expect(missing).toHaveBeenCalledWith(expect.anything(), "draft\n");
      expect(mocks.document.getSnapshot()).toMatchObject({ markdown: "draft\n", isDirty: true });
    } finally {
      missing.mockRestore();
    }
  });

  it("records the committed checkpoint while newer edits remain dirty", async () => {
    mocks.duringSave = async () => {
      mocks.document.applyEditorChange("draft\nnew input\n", {
        kind: "renderer",
        clientId: "save-race",
        sequence: 1,
      });
    };
    mocks.outcome = {
      status: "succeeded",
      commit: "committed",
      filePath: FILE,
      version: "sha256:committed",
      warnings: [],
    };
    await act(async () => {
      expect(await actions!.saveDocument(false)).toBe(false);
    });
    expect(recordDocumentHistory).toHaveBeenCalledOnce();
    expect(recordDocumentHistory).toHaveBeenCalledWith(FILE, "draft\n", "manual-save");
    expect(mocks.document.getSnapshot()).toMatchObject({
      markdown: "draft\nnew input\n",
      savedMarkdown: "draft\n",
      isDirty: true,
    });
  });

  it("does not publish side effects when replacing the document is refused", async () => {
    const before = mocks.document.getSnapshot();
    const reservation = mocks.document.reserveExternalEdit({
      operationId: "test:busy",
      expectedGeneration: before.documentGeneration,
      expectedContentRevision: before.contentRevision,
    });
    expect(reservation.status).toBe("reserved");
    if (reservation.status !== "reserved") throw new Error("Reservation failed");
    const result = actions!.replaceDocument({ filePath: "/notes/other.md", markdown: "other" });
    expect(result).toBeUndefined();
    expect(mocks.document.getSnapshot()).toBe(before);
    expect(mocks.showToast).not.toHaveBeenCalled();
    expect(mocks.pendingDraft).not.toHaveBeenCalled();
    expect(mocks.openedSource).not.toHaveBeenCalled();
    mocks.document.releaseExternalEdit(reservation.reservation, "cancelled");
  });

  it("records the requested tree path only after replacement is applied", () => {
    const result = actions!.replaceDocument(
      { filePath: "/notes/canonical.md", markdown: "other" },
      "/notes/alias.md",
    );
    expect(result?.status).toBe("applied");
    expect(mocks.openedSource).toHaveBeenCalledWith(
      "/notes/alias.md",
      "/notes/canonical.md",
      mocks.document.getSnapshot().documentGeneration,
    );
  });

  it("still ends a rejected save in an actionable review when the disk cannot be read", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: "disk\n", version: "sha256:open" });
    mocks.outcome = {
      status: "conflict",
      commit: "not-committed",
      reason: "target-changed",
      filePath: FILE,
    };

    await act(async () => {
      await actions!.saveDocument(false);
    });

    expect(mocks.reviews).toEqual([
      {
        filePath: FILE,
        reason: "disk-unknown",
        disk: null,
        draftMarkdown: "draft\n",
        documentGeneration: mocks.document.getSnapshot().documentGeneration,
      },
    ]);
  });

  it("opens the real conflict review instead of a fallback when the disk was readable", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: "value = 1\n", version: "sha256:open" });
    mocks.document.replaceDocument(
      { markdown: "value = 3\n", savedMarkdown: "value = 1\n", filePath: FILE },
      { kind: "command", commandId: "file.open" },
    );
    mocks.disk = { filePath: FILE, markdown: "value = 2\n", version: "sha256:disk" };
    mocks.outcome = {
      status: "conflict",
      commit: "not-committed",
      reason: "target-changed",
      filePath: FILE,
    };

    await act(async () => {
      await actions!.saveDocument(false);
    });

    expect(mocks.reviews).toEqual([
      expect.objectContaining({ filePath: FILE, reason: "overlapping-edits" }),
    ]);
  });

  it("re-checks the disk after the save settles so a dropped watcher event is not lost", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: "draft\n", version: "sha256:open" });
    mocks.outcome = {
      status: "succeeded",
      commit: "committed",
      filePath: FILE,
      version: "sha256:saved",
      warnings: [],
    };
    mocks.duringSave = async () => {
      // 监听事件在保存进行中到达：整回合让路，事件被记为待重判。
      await reconcileExternalDiskChange(desktopDiskSyncPorts);
      // 保存落地后磁盘又被外部改写，结算后的补判必须看到这一版。
      mocks.disk = { filePath: FILE, markdown: "draft (disk)\n", version: "sha256:external" };
    };

    await act(async () => {
      await actions!.saveDocument(false);
    });

    expect(mocks.showToast).toHaveBeenCalledWith(t("toasts.externalChangeRefreshed"));
    expect(mocks.document.getSnapshot().markdown).toBe("draft (disk)\n");
  });

  it("does not read the disk again when no watcher event was dropped", async () => {
    adoptOpenedDocument({ filePath: FILE, markdown: "draft\n", version: "sha256:open" });
    mocks.outcome = {
      status: "succeeded",
      commit: "committed",
      filePath: FILE,
      version: "sha256:saved",
      warnings: [],
    };
    mocks.disk = { filePath: FILE, markdown: "draft (disk)\n", version: "sha256:external" };

    await act(async () => {
      await actions!.saveDocument(false);
    });

    expect(mocks.showToast).not.toHaveBeenCalledWith(t("toasts.externalChangeRefreshed"));
    expect(mocks.document.getSnapshot().markdown).toBe("draft\n");
  });
});

it("rejects prompted saves during an unrelated native write and blocks native writes until a prompted save settles", async () => {
  const other = "/work/other.md";
  const release = windowOperations.tryAcquireWrite([other])!;
  mocks.outcome = {
    status: "cancelled",
    commit: "not-committed",
    phase: "dialog",
    reason: "dialog-cancelled",
  };
  mocks.duringSave = vi.fn(async () => {
    expect(windowOperations.tryAcquireWrite([other])).toBeNull();
  });
  try {
    await expect(actions!.saveDocument(true)).resolves.toBe(false);
    expect(mocks.duringSave).not.toHaveBeenCalled();
  } finally {
    release();
  }
  await expect(actions!.saveDocument(true)).resolves.toBe(false);
  expect(mocks.duringSave).toHaveBeenCalledOnce();
  const canWriteAgain = windowOperations.tryAcquireWrite([other]);
  expect(canWriteAgain).toBeTypeOf("function");
  canWriteAgain?.();
  expect(mocks.document.getSnapshot()).toMatchObject({ filePath: FILE, markdown: "draft\n" });
});
