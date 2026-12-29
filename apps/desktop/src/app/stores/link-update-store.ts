/**
 * @file link-update-store.ts
 * @description 移动/改名后的链接修复状态外壳与按需运行时桥接。
 *
 * 主窗口同步登记索引，移动完成或显式请求修复时才加载运行时。
 */

import type { FileService } from "@md-editor/file-system";
import { create } from "zustand";
import type { EditorRendererPortsAccess } from "@md-editor/app-ui";
import { t } from "@md-editor/i18n";
import type { ReferenceIndexDocument } from "../references/reference-index";
import type { LinkUpdateApplyStats } from "../references/link-update-apply";
import type { LinkUpdateUndoResult } from "../references/link-update-journal";
import type { LinkUpdatePlan, PathMoveMapping } from "../references/link-update-plan";
import type { LinkUpdateDocumentPorts } from "../references/link-update-native-port";
import type { ReferenceIndexStatus } from "./reference-index-store";
import type { LinkRetryStatus } from "../references/link-retry-proof";
import { useToastStore } from "./toast-store";

/** 链接修复计划用到的索引 store 最小接口（真实 store 与测试 fake 都满足）。 */
export interface LinkUpdateIndexSnapshot {
  readonly status: ReferenceIndexStatus;
  readonly scanGeneration: number;
  /** 目录树修订号：每次树换新时单调递增（见 reference-index-store）。 */
  readonly treeRevision: number;
  /** 最近一轮扫描读到的树修订号。 */
  readonly scanTreeRevision: number;
  readonly workspaceRoot: string | null;
  readonly documents: readonly ReferenceIndexDocument[];
  readonly start: () => Promise<void>;
  readonly waitForReadyAfter: (
    afterGeneration: number,
    timeoutMs?: number,
    afterTreeRevision?: number,
  ) => Promise<boolean>;
}

export interface LinkUpdateIndexPort {
  readonly getState: () => LinkUpdateIndexSnapshot;
  readonly subscribe: (listener: (state: LinkUpdateIndexSnapshot) => void) => () => void;
}

/** 批量存在性端口签名（与 `desktop/file-adapter` 的 `checkWorkspacePathsExist` 同形）。 */
export type WorkspacePathsExistChecker = (
  rootPath: string,
  paths: readonly string[],
) => Promise<readonly boolean[]>;

/** `connectLinkUpdate` 的宿主依赖。 */
export interface LinkUpdateConnectInput {
  readonly indexStore: LinkUpdateIndexPort;
  readonly fileService: FileService;
  readonly getWorkspaceRoot: () => string | null;
  readonly checkWorkspacePathsExist?: WorkspacePathsExistChecker;
  readonly getRendererPorts?: () => EditorRendererPortsAccess;
  readonly readClosedDocument?: LinkUpdateDocumentPorts["readClosedDocument"];
  readonly writeClosedDocuments?: LinkUpdateDocumentPorts["writeClosedDocuments"];
  readonly markDocumentsChanged?: (paths: readonly string[]) => void;
}

export type LinkUpdateStatus = "idle" | "waiting" | "ready";

export interface LinkUpdateStoreState {
  readonly pendingPlans: readonly LinkUpdatePlan[];
  readonly mergedPlan: LinkUpdatePlan | null;
  readonly dialogOpen: boolean;
  readonly lockedPlan: LinkUpdatePlan | null;
  readonly retryStatuses: ReadonlyMap<string, LinkRetryStatus>;
  readonly frozenSourcePaths: ReadonlySet<string>;
  readonly reviewingLocked: boolean;
  readonly canUndo: boolean;
  readonly openLockedPlan: () => void;
  readonly status: LinkUpdateStatus;
  readonly openDialog: () => void;
  readonly closeDialog: () => void;
  readonly dismissDialog: () => void;
  readonly clear: () => void;
  readonly applyPlan: (selectedEditIds?: readonly string[]) => Promise<LinkUpdateApplyStats | null>;
  readonly undoLast: () => Promise<LinkUpdateUndoResult | null>;
  readonly retry: () => void;
}

export interface LinkUpdateRuntimeBridge {
  readonly clearToastTimer: () => void;
  readonly resetQueue: () => void;
  readonly notifyPendingRetryable: () => void;
  readonly retryDroppedUpdates: () => void;
  readonly applyPendingPlan: (
    selectedEditIds?: readonly string[],
  ) => Promise<LinkUpdateApplyStats | null>;
  readonly undoLastRepair: () => Promise<LinkUpdateUndoResult | null>;
  readonly publishLinkWorkspaceSession: (sameRoot: boolean) => void;
  readonly scheduleLinkUpdateAfterPathChange: (input: LinkUpdateSchedule) => void;
  readonly captureRetryRemoval: () => (
    selected: ReadonlyMap<string, LinkUpdatePlan["edits"][number]>,
  ) => { readonly removed: number; readonly rejected: string[] };
  readonly connectLinkUpdate: (input: LinkUpdateConnectInput) => void;
  readonly disconnectLinkUpdate: () => void;
}

interface LinkUpdatePathChange {
  readonly baselineScanGeneration: number;
  readonly mapping: PathMoveMapping;
  readonly workspaceRoot: string;
}

export interface LinkUpdateSchedule extends LinkUpdatePathChange {
  readonly baselineTreeRevision: number;
}

interface LinkUpdateHost {
  readonly input: LinkUpdateConnectInput;
  readonly pending: LinkUpdateSchedule[];
  requested?: boolean;
}

let activeRuntime: LinkUpdateRuntimeBridge | null = null;
let cachedRuntime: LinkUpdateRuntimeBridge | null = null;
let activation: Promise<LinkUpdateRuntimeBridge | null> | undefined;
let host: LinkUpdateHost | null = null;
let dialogRevision = 0;

const emptyQueue = {
  pendingPlans: [],
  mergedPlan: null,
  frozenSourcePaths: new Set<string>(),
  status: "idle" as const,
};

export const useLinkUpdateStore = create<LinkUpdateStoreState>()((set, get) => ({
  ...emptyQueue,
  dialogOpen: false,
  lockedPlan: null,
  retryStatuses: new Map(),
  reviewingLocked: false,
  canUndo: false,
  openLockedPlan: () => {
    if (get().lockedPlan) set({ reviewingLocked: true, dialogOpen: true });
  },
  openDialog: () => {
    activeRuntime?.clearToastTimer();
    set({ reviewingLocked: false, dialogOpen: true });
  },
  closeDialog: () => {
    const { reviewingLocked } = get();
    dialogRevision++;
    set({ dialogOpen: false, reviewingLocked: false });
    if (!reviewingLocked) clearQueue();
  },
  dismissDialog: () => {
    if (get().reviewingLocked) dialogRevision++;
    set({ dialogOpen: false });
    activeRuntime?.notifyPendingRetryable();
  },
  clear: clearQueue,
  retry: () => void withRuntime((runtime) => runtime.retryDroppedUpdates()),
  applyPlan: (selectedEditIds) => {
    const { reviewingLocked, lockedPlan, mergedPlan } = get();
    const plan = reviewingLocked ? lockedPlan : mergedPlan;
    const dialog = dialogRevision;
    return withRuntime((runtime) => {
      const current = get();
      // A cold apply must not use a checklist that changed while the chunk was loading.
      if (
        dialog !== dialogRevision ||
        reviewingLocked !== current.reviewingLocked ||
        plan !== (reviewingLocked ? current.lockedPlan : current.mergedPlan)
      )
        return null;
      return runtime.applyPendingPlan(selectedEditIds);
    });
  },
  undoLast: () => withRuntime((runtime) => runtime.undoLastRepair()),
}));

function clearQueue(): void {
  if (host) host.pending.length = 0;
  if (activeRuntime) activeRuntime.resetQueue();
  else useLinkUpdateStore.setState(emptyQueue);
}

export function publishLinkWorkspaceSession(sameRoot: boolean): void {
  // Cold actions keep the host identity so reopening the same root also expires them.
  if (host) host = { input: host.input, pending: [] };
  if (activeRuntime) activeRuntime.publishLinkWorkspaceSession(sameRoot);
  else {
    useLinkUpdateStore.setState(emptyQueue);
    resetLinkWorkspaceState(sameRoot);
  }
}

export function resetLinkWorkspaceState(sameRoot: boolean): void {
  useLinkUpdateStore.setState(({ lockedPlan }) => ({
    lockedPlan: sameRoot ? lockedPlan : null,
    canUndo: false,
    retryStatuses: new Map(),
    frozenSourcePaths: emptyQueue.frozenSourcePaths,
    dialogOpen: false,
    reviewingLocked: false,
  }));
}

export function captureScanGeneration(): number {
  return host?.input.indexStore.getState().scanGeneration ?? 0;
}

export function scheduleLinkUpdateAfterPathChange(input: LinkUpdatePathChange): void {
  const owner = host;
  if (!owner) return;
  const schedule = {
    ...input,
    baselineTreeRevision: owner.input.indexStore.getState().treeRevision,
  };
  if (activeRuntime) {
    activeRuntime.scheduleLinkUpdateAfterPathChange(schedule);
    return;
  }

  // 保留操作完成时的树修订号；期间切换工作区或重接宿主时丢弃旧回执。
  owner.pending.push(schedule);
  void activateRuntime(owner);
}

async function withRuntime<T>(
  run: (runtime: LinkUpdateRuntimeBridge) => T | Promise<T>,
): Promise<T | null> {
  if (activeRuntime) return run(activeRuntime);
  const owner = host;
  if (!owner) return null;
  const root = owner.input.getWorkspaceRoot();
  const runtime = await activateRuntime(owner);
  return runtime && host === owner && root === owner.input.getWorkspaceRoot() ? run(runtime) : null;
}

function activateRuntime(owner: LinkUpdateHost): Promise<LinkUpdateRuntimeBridge | null> {
  owner.requested = true;
  return (activation ??= activate());
}

async function activate(): Promise<LinkUpdateRuntimeBridge | null> {
  let runtime: LinkUpdateRuntimeBridge;
  try {
    runtime = await loadLinkUpdateRuntime();
  } catch (error) {
    const owner = host;
    if (owner?.requested) {
      // Keep pending moves so retry can replay their original scan baselines.
      useToastStore.getState().showToast(
        t("toasts.saveFailed", { error: String(error) }),
        owner.pending.length
          ? {
              label: t("linksRepair.retry"),
              run: () => {
                if (host === owner) useLinkUpdateStore.getState().retry();
              },
            }
          : undefined,
      );
    }
    return null;
  } finally {
    activation = undefined;
  }

  const owner = host;
  if (!owner?.requested) return null;
  runtime.connectLinkUpdate(owner.input);
  activeRuntime = runtime;
  // A clear or publication from a store subscriber can discard the remaining receipts.
  while (owner.pending.length) {
    runtime.scheduleLinkUpdateAfterPathChange(owner.pending.shift()!);
    if (host !== owner) break;
  }
  return runtime;
}

export async function loadLinkUpdateRuntime(): Promise<LinkUpdateRuntimeBridge> {
  const { linkUpdateRuntime } = await import("./link-update-runtime");
  return (cachedRuntime = linkUpdateRuntime);
}

export function captureRetryRemoval(): (
  selected: ReadonlyMap<string, LinkUpdatePlan["edits"][number]>,
) => { readonly removed: number; readonly rejected: string[] } {
  // A synchronous removal needs a live workspace receipt. Report every uncommitted selection.
  return activeRuntime
    ? activeRuntime.captureRetryRemoval()
    : (selected) => ({ removed: 0, rejected: [...selected.keys()] });
}

export function connectLinkUpdate(input: LinkUpdateConnectInput): void {
  disconnectLinkUpdate();
  host = { input, pending: [] };
  activeRuntime = cachedRuntime;
  activeRuntime?.connectLinkUpdate(input);
}

export function disconnectLinkUpdate(): void {
  if (host && !activeRuntime) publishLinkWorkspaceSession(false);
  host = null;
  activeRuntime?.disconnectLinkUpdate();
  activeRuntime = null;
}
