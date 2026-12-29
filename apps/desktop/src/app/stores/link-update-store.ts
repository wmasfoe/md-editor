/**
 * @file link-update-store.ts
 * @description 移动/改名后的链接修复状态外壳与按需运行时桥接。
 *
 * 主窗口同步登记索引，首次移动或重命名后才加载链接计算、批写、撤销及重试逻辑。
 */

import type { FileService } from "@md-editor/file-system";
import { create } from "zustand";
import type { EditorRendererPortsAccess } from "@md-editor/app-ui";
import type { ReferenceIndexDocument } from "../references/reference-index";
import type { LinkUpdateApplyStats } from "../references/link-update-apply";
import type { LinkUpdateUndoResult } from "../references/link-update-journal";
import type { LinkUpdatePlan, PathMoveMapping } from "../references/link-update-plan";
import type { LinkUpdateDocumentPorts } from "../references/link-update-native-port";
import type { ReferenceIndexStatus } from "./reference-index-store";
import type { LinkRetryStatus } from "../references/link-retry-proof";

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
  readonly resetQueue: (reason: string) => void;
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
  loading: boolean;
}

let activeRuntime: LinkUpdateRuntimeBridge | null = null;
let cachedRuntime: LinkUpdateRuntimeBridge | null = null;
let host: LinkUpdateHost | null = null;

export const useLinkUpdateStore = create<LinkUpdateStoreState>()((set) => ({
  pendingPlans: [],
  mergedPlan: null,
  dialogOpen: false,
  lockedPlan: null,
  retryStatuses: new Map(),
  frozenSourcePaths: new Set(),
  reviewingLocked: false,
  canUndo: false,
  openLockedPlan: () => {
    if (useLinkUpdateStore.getState().lockedPlan) set({ reviewingLocked: true, dialogOpen: true });
  },
  status: "idle",
  openDialog: () => {
    activeRuntime?.clearToastTimer();
    set({ reviewingLocked: false, dialogOpen: true });
  },
  closeDialog: () => {
    const { reviewingLocked } = useLinkUpdateStore.getState();
    set({ dialogOpen: false, reviewingLocked: false });
    if (!reviewingLocked) activeRuntime?.resetQueue("关闭清单");
  },
  dismissDialog: () => {
    set({ dialogOpen: false });
    activeRuntime?.notifyPendingRetryable();
  },
  clear: () => activeRuntime?.resetQueue("清空队列"),
  retry: () => activeRuntime?.retryDroppedUpdates(),
  applyPlan: (selectedEditIds) =>
    activeRuntime ? activeRuntime.applyPendingPlan(selectedEditIds) : Promise.resolve(null),
  undoLast: () => (activeRuntime ? activeRuntime.undoLastRepair() : Promise.resolve(null)),
}));

export function publishLinkWorkspaceSession(sameRoot: boolean): void {
  if (host) host.pending.length = 0;
  activeRuntime?.publishLinkWorkspaceSession(sameRoot);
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
  if (owner.loading) return;
  owner.loading = true;
  void loadLinkUpdateRuntime().then(
    (runtime) => {
      if (host !== owner) return;
      runtime.connectLinkUpdate(owner.input);
      activeRuntime = runtime;
      for (const entry of owner.pending.splice(0)) runtime.scheduleLinkUpdateAfterPathChange(entry);
    },
    (error: unknown) => {
      owner.loading = false;
      owner.pending.length = 0;
      console.error("[link-update] 无法加载链接修复运行时", error);
    },
  );
}

export async function loadLinkUpdateRuntime(): Promise<LinkUpdateRuntimeBridge> {
  const { linkUpdateRuntime } = await import("./link-update-runtime");
  cachedRuntime = linkUpdateRuntime;
  return linkUpdateRuntime;
}

export function captureRetryRemoval(): (
  selected: ReadonlyMap<string, LinkUpdatePlan["edits"][number]>,
) => { readonly removed: number; readonly rejected: string[] } {
  return activeRuntime
    ? activeRuntime.captureRetryRemoval()
    : (selected) => ({ removed: 0, rejected: [...selected.keys()] });
}

export function connectLinkUpdate(input: LinkUpdateConnectInput): void {
  disconnectLinkUpdate();
  host = { input, pending: [], loading: false };
  if (cachedRuntime) {
    cachedRuntime.connectLinkUpdate(input);
    activeRuntime = cachedRuntime;
  }
}

export function disconnectLinkUpdate(): void {
  host = null;
  activeRuntime?.disconnectLinkUpdate();
  activeRuntime = null;
}
