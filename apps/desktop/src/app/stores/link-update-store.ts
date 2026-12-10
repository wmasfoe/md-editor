/**
 * @file link-update-store.ts
 * @description 移动/改名后的链接修复计划队列（桌面端宿主编排）。
 *
 * 职责边界：
 * - 路径到新地址的推导归 `../references/link-update-plan.ts`（纯函数，不做 I/O）；
 * - 索引扫描与「这一轮是否刷完」归 `reference-index-store`；
 * - 这里只负责**时序**：文件操作先完成，等本轮扫描 ready，再算一次计划，然后提示用户。
 *
 * 三条硬约束（PRD §4.3）：
 * 1. **baseline 必须在发起移动之前取样**：文件树在 `set({folder})` 之后才会让索引订阅前进代次，
 *    事后再取样会把本次扫描算进基线，`scanGeneration > baseline` 永不成立；
 * 2. **不阻塞、不打断**：调度是 fire-and-forget；空计划与「等不到索引」只留 `console.debug`，
 *    但「索引整轮失败」这种真失败会提示一次（带重试），不能让用户以为什么都没发生；
 * 3. **队列不覆盖**：连续两次移动产生两份计划，Toast 计数取并集、对话框合并展示（last-plan-wins 去重）。
 *
 * 等索引超时/整轮失败**不是结论**：条目进 `retryable`，索引下一轮回到 ready（代次晚于它的基线）时
 * 自动重算，用户不需要手动做任何事；但自动重算有次数上限（{@link MAX_INDEX_WAIT_ATTEMPTS}），
 * 超限后改弹手动重试提示，避免「扫描总超时」的工作区形成空转循环。`retry()` 是手动入口，
 * 会把计数清零重新给机会。
 *
 * 忽略即放弃：关闭提示或关闭对话框都会清空整个队列，不写任何文件、不留常驻状态。
 *
 * 应用与撤销（PRD §4.4）：{@link applyPendingPlan} 把合并后的队列交给
 * `references/link-update-apply.ts`（先磁盘、后 buffer、一笔 journal），成功后**清空队列但不关闭对话框**；
 * 失败保留队列（磁盘已回滚到旧字节，用户可以直接重试）。{@link undoLastRepair} 走会话内 journal 栈。
 */

import { t } from "@md-editor/i18n";
import {
  collectReferenceTargetCandidatesSync,
  normalizePath,
  type FileService,
} from "@md-editor/file-system";
import { create } from "zustand";
import { createPausableTimer } from "./pausable-timer";
import { checkWorkspacePathsExist as nativeCheckWorkspacePathsExist } from "../../desktop/file-adapter";
import type { ReferenceIndexDocument } from "../references/reference-index";
import {
  applyLinkUpdatePlan,
  type LinkUpdateApplyPorts,
  type LinkUpdateApplyStats,
} from "../references/link-update-apply";
import {
  createLinkUpdateJournal,
  type LinkUpdateUndoResult,
} from "../references/link-update-journal";
import {
  buildLinkUpdatePlan,
  inverseMovedPath,
  mapMovedPath,
  mergeLinkUpdatePlans,
  type LinkUpdatePlan,
  type PathMoveMapping,
} from "../references/link-update-plan";
import {
  createDesktopLinkUpdatePorts,
  type DesktopLinkUpdatePorts,
  type LinkUpdateDocumentPorts,
} from "../references/link-update-native-port";
import type { EditorRendererPortsAccess } from "@md-editor/app-ui";
import type { ReferenceIndexStatus } from "./reference-index-store";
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
  /** 文件服务：连接持有宿主端口实例，后续应用/撤销阶段从这里取用。 */
  readonly fileService: FileService;
  /** 当前工作区根目录（未打开文件夹时为 `null`）。 */
  readonly getWorkspaceRoot: () => string | null;
  /** 批量存在性端口，默认走原生 `check_workspace_paths_exist`；e2e 由夹具注入。 */
  readonly checkWorkspacePathsExist?: WorkspacePathsExistChecker;
  /**
   * 编辑器渲染器端口访问（`useEditorUiActions().getRendererPorts`）。
   *
   * 打开文档的改写只能走 `applyExternalEdit` 的外部编辑预留协议；未提供时视为「编辑器不可用」，
   * 应用阶段会把打开文档整篇跳过并计数，而不是伪造一次本地编辑。
   */
  readonly getRendererPorts?: () => EditorRendererPortsAccess;
  /** 读取未打开文档（默认走 `readWorkspaceMarkdownFile`）；测试/e2e 可注入。 */
  readonly readClosedDocument?: LinkUpdateDocumentPorts["readClosedDocument"];
  /** 原生批量写（默认走 `apply_workspace_text_edits`）；测试/e2e 可注入。 */
  readonly writeClosedDocuments?: LinkUpdateDocumentPorts["writeClosedDocuments"];
  /** 引用索引失效端口；默认 no-op（只留诊断日志），App 接到 `handleDocumentsChanged`。 */
  readonly markDocumentsChanged?: (paths: readonly string[]) => void;
}

export type LinkUpdateStatus = "idle" | "waiting" | "ready";

export interface LinkUpdateStoreState {
  /** 队列里已经算好的计划（每次移动一份，不互相覆盖）。 */
  readonly pendingPlans: readonly LinkUpdatePlan[];
  /** 队列并集（last-plan-wins）；没有计划时为 `null`。 */
  readonly mergedPlan: LinkUpdatePlan | null;
  /** 清单对话框是否展开（G005 挂 UI，这里只是状态）。 */
  readonly dialogOpen: boolean;
  /** `waiting` 表示还有条目在等索引刷新。 */
  readonly status: LinkUpdateStatus;
  readonly openDialog: () => void;
  /** 关闭对话框 = 放弃当前队列（不写任何文件）。 */
  readonly closeDialog: () => void;
  /**
   * 只收起对话框，**不**丢弃队列。
   *
   * 应用成功后队列已经被 {@link LinkUpdateStoreState.applyPlan} 清空，此时再走 `closeDialog`
   * 等于对一个空队列再「放弃」一次（还会多留一条误导性的诊断日志），因此 UI 用这个入口收窗。
   * 收起清单也是「被吞掉的失败提示」重新弹出的时机（见 {@link notifyPendingRetryable}）。
   */
  readonly dismissDialog: () => void;
  /** 清空队列与对话框状态。 */
  readonly clear: () => void;
  /**
   * 应用当前合并计划（只写用户勾选的项）。
   *
   * 成功后清空队列但**不**关闭对话框（UI 自己决定何时关），返回统计供结果提示使用；
   * 磁盘失败时保留队列（磁盘已回滚到旧字节），返回带 `rolledBack` 的统计。
   */
  readonly applyPlan: (selectedEditIds?: readonly string[]) => Promise<LinkUpdateApplyStats | null>;
  /** 撤销最近一次应用；空 journal 或无连接时返回 `null`。 */
  readonly undoLast: () => Promise<LinkUpdateUndoResult | null>;
  /**
   * 重新尝试静默失败（超时 / 索引未就绪）的移动。
   *
   * 失败条目已经从待处理队列移除（不弹可能不完整的计数），但保留原始基线：
   * 那次移动发生在基线之后，因此索引一旦真的就绪就能立刻算出计划。
   */
  readonly retry: () => void;
}

export const useLinkUpdateStore = create<LinkUpdateStoreState>()((set) => ({
  pendingPlans: [],
  mergedPlan: null,
  dialogOpen: false,
  status: "idle",
  openDialog: () => {
    toastGiveUpTimer.clear();
    set({ dialogOpen: true });
  },
  closeDialog: () => {
    set({ dialogOpen: false });
    resetQueue("关闭清单");
  },
  dismissDialog: () => {
    set({ dialogOpen: false });
    // 清单打开期间被吞掉的失败提示，在收起清单后补弹。
    notifyPendingRetryable();
  },
  clear: () => resetQueue("清空队列"),
  retry: () => retryDroppedUpdates(),
  applyPlan: (selectedEditIds) => applyPendingPlan(selectedEditIds),
  undoLast: () => undoLastRepair(),
}));

/** 等索引就绪的自动重算次数上限：超过后不再自动重试，改弹手动重试提示。
 *
 * 没有上限时，「扫描总是超过 5s」的工作区会形成「入队 → 超时 → 下轮 ready 再入队」的空转循环，
 * 队列状态反复抖动却永远算不出计划。限次后把决定权交回用户（点一次重试再给一轮机会）。 */
const MAX_INDEX_WAIT_ATTEMPTS = 3;

/**
 * 队列中的一次移动：等索引刷新 → 算计划；`plan` 为空表示还在等。
 *
 * 重试会生成新的条目对象（而不是原地改字段），于是旧的在途异步结果靠对象身份直接作废。
 */
interface QueuedLinkUpdate {
  readonly mapping: PathMoveMapping;
  readonly baselineScanGeneration: number;
  /**
   * 移动完成后取样到的目录树修订号。
   *
   * 等待条件同时要求目标轮次读到的树不早于这一版（{@link LinkUpdateIndexSnapshot.scanTreeRevision}），
   * 否则「移动进行中启动、列的还是旧树」的那一轮扫描会被误当成移动后的索引。
   */
  readonly baselineTreeRevision: number;
  readonly workspaceRoot: string;
  /** 已经尝试计算的次数（含当前这次）；用于限制自动重算，见 {@link MAX_INDEX_WAIT_ATTEMPTS}。 */
  readonly attempts: number;
  plan: LinkUpdatePlan | null;
}

/**
 * 静默失败、等着重算的移动。
 *
 * `cause` 决定谁来重试：`index`（超时 / 整轮扫描失败）在索引回到 ready 时自动重算（限次），
 * `plan`（计划计算抛错）只允许手动 `retry()`——同一份索引下重算只会再错一次；
 * `exhausted` 是 `index` 自动重算达到上限后的终态，同样只走手动 `retry()`。
 */
interface RetryableLinkUpdate extends QueuedLinkUpdate {
  readonly cause: "index" | "plan" | "exhausted";
  /**
   * 是否已经给过用户「重试」入口。
   *
   * 提示只能在「屏幕上没有别的修复入口」时弹（见 {@link notifyPendingRetryable}）；被吞掉的条目
   * 保持 `false`，等队列排空 / 清单收起 / 应用结束后补弹一次，绝不静默消失。
   */
  notified: boolean;
}

interface LinkUpdateConnection {
  readonly indexStore: LinkUpdateIndexPort;
  readonly getWorkspaceRoot: () => string | null;
  readonly checkWorkspacePathsExist: WorkspacePathsExistChecker;
  /** 应用/撤销共用的宿主端口（读取、批量写、buffer 写入、索引失效）。 */
  readonly ports: LinkUpdateApplyPorts;
}

/** 会话内撤销栈：一次「应用」= 一笔，换工作区或断开连接时清空。 */
const journal = createLinkUpdateJournal();
/** 应用进行中：避免重复点击把同一份计划写两遍。 */
let applying = false;

let connection: LinkUpdateConnection | null = null;
let connectionDisposers: (() => void)[] = [];
let queue: QueuedLinkUpdate[] = [];
/** 静默失败的移动（保留原始基线，`retry()` 或索引就绪时重新入队）。 */
let retryable: RetryableLinkUpdate[] = [];
/** 当前展示的修复提示 id；用于把「提示消失」判定成用户放弃。 */
let shownToastId: number | null = null;
/** 我们这一条提示还在屏幕上吗（提示被替换/清空都算消失）。 */
let toastVisible = false;
/** 修复入口的存活时长：入口收起与队列放弃共用这一个数，不再出现第二套计时。 */
const REPAIR_TOAST_DURATION_MS = 12_000;

/**
 * 修复入口**唯一**的计时器：到期同时做两件事——收起入口、执行现有的队列放弃语义
 * （`resetQueue` → `publishQueue` → `hideRepairToast`）。呈现层不再自己排倒计时，
 * 因此不存在「入口已消失、队列还在」或反过来的漂移。
 *
 * 用可暂停的原语（`pausable-timer.ts`）而不是裸 `setTimeout`：入口被悬停 / 聚焦时要停表，
 * 离开后在剩余时间上继续，否则用户正盯着提示看、后台却已经把计划丢弃了。
 */
const toastGiveUpTimer = createPausableTimer();

/** 重新开始一段放弃计时（从 `delayMs` 起算；到期收起入口并放弃队列）。 */
function armToastTimer(delayMs: number): void {
  toastGiveUpTimer.arm(delayMs, () => {
    if (useLinkUpdateStore.getState().dialogOpen) return;
    if (useToastStore.getState().toast?.id !== shownToastId) return;
    resetQueue("提示超时");
  });
}

/** 同步「入口是否被悬停/聚焦暂停」：停表 / 在剩余时间上继续。 */
function syncToastTimerPause(paused: boolean): void {
  if (paused) {
    toastGiveUpTimer.pause();
    return;
  }
  toastGiveUpTimer.resume();
}

/**
 * 连接宿主（App 在拿到索引 store 与文件服务后调用一次）。
 *
 * 重复调用会先断开上一次连接：单例语义由模块级 `connection` 保证，
 * 因此文件树 store 可以直接导入调度函数，未连接时自动 no-op。
 */
export function connectLinkUpdate(input: LinkUpdateConnectInput): void {
  disconnectLinkUpdate();
  const hostPorts: DesktopLinkUpdatePorts = createDesktopLinkUpdatePorts({
    fileService: input.fileService,
    getWorkspaceRoot: input.getWorkspaceRoot,
    getRendererPorts: input.getRendererPorts ?? unavailableRendererPorts,
  });
  connection = {
    indexStore: input.indexStore,
    getWorkspaceRoot: input.getWorkspaceRoot,
    checkWorkspacePathsExist: input.checkWorkspacePathsExist ?? nativeCheckWorkspacePathsExist,
    ports: {
      ...hostPorts,
      ...(input.readClosedDocument ? { readClosedDocument: input.readClosedDocument } : {}),
      ...(input.writeClosedDocuments ? { writeClosedDocuments: input.writeClosedDocuments } : {}),
      markDocumentsChanged: input.markDocumentsChanged ?? logMissingIndexPort,
    },
  };

  // 根目录切换：队列里的计划都基于旧根，直接丢弃（不猜、不写文件）。
  // 同一处订阅还负责「索引回到 ready 后自动重算等过索引的移动」：慢工作区只是晚一点出提示。
  connectionDisposers.push(
    input.indexStore.subscribe((state) => {
      const root = state.workspaceRoot ? normalizePath(state.workspaceRoot) : null;
      dropEntriesOutsideRoot(root);
      retryDroppedWhenIndexReady(state);
      // 队列刚被排空（或根切换）时，之前被吞掉的失败提示在这里补弹。
      notifyPendingRetryable();
    }),
  );

  // 提示被替换 / 被显式关闭：视为用户放弃当前队列。
  // 超时这条路径也走同一处：计时器到期 → `resetQueue` → `hideRepairToast` 清空提示，订阅随即收尾。
  connectionDisposers.push(
    useToastStore.subscribe((state) => {
      if (state.toast?.id === shownToastId) {
        // 同一条提示的暂停态变化（悬停/焦点进入或离开）：放弃计时器跟着停/续。
        syncToastTimerPause(state.toast.paused === true);
        return;
      }
      if (!toastVisible) return;
      if (useLinkUpdateStore.getState().dialogOpen) return;
      // 应用进行中时 toast 可能被结果提示替换：失败要保留队列，不能被当成「用户放弃」。
      if (applying) return;
      resetQueue("提示被替换或关闭");
    }),
  );
}

/** 断开连接：清空队列、退订，之后的调度都是 no-op。 */
export function disconnectLinkUpdate(): void {
  resetQueue("断开连接");
  // 撤销栈只在同一工作区的会话内有效：断开连接后路径与索引事实都不再可信。
  journal.clear();
  for (const dispose of connectionDisposers) dispose();
  connectionDisposers = [];
  connection = null;
}

/**
 * 取样当前扫描代次（移动**之前**调用）。
 *
 * 未连接时返回 `0`：那种情况下 `scheduleLinkUpdateAfterPathChange` 本身也是 no-op。
 */
export function captureScanGeneration(): number {
  return connection ? connection.indexStore.getState().scanGeneration : 0;
}

/**
 * 文件树在重命名/移动成功后调用（fire-and-forget，不阻塞文件操作）。
 *
 * 入队后异步等待「代次超过基线」的 ready，再基于当前索引文档算一次计划；
 * 超时、扫描失败、根切换、空计划都静默丢弃该条目。
 */
export function scheduleLinkUpdateAfterPathChange(input: {
  readonly baselineScanGeneration: number;
  readonly mapping: PathMoveMapping;
  readonly workspaceRoot: string;
}): void {
  if (!connection) return;
  const workspaceRoot = normalizePath(input.workspaceRoot);
  if (workspaceRoot.length === 0) return;
  // 调用方是在文件操作**之前**读的根与基线：如果根在这一瞬间已经切换，这次移动属于旧工作区，
  // 新工作区的索引文档无法解释它，不猜。
  const currentRoot = connection.getWorkspaceRoot();
  if (!currentRoot || normalizePath(currentRoot) !== workspaceRoot) {
    console.debug("[link-update] 工作区根已切换，跳过这次移动的计划");
    return;
  }

  const entry: QueuedLinkUpdate = {
    mapping: input.mapping,
    baselineScanGeneration: input.baselineScanGeneration,
    // 树修订号在移动**之后**取样：`set({folder})` 的同步订阅已经把它推进到移动后的那一版，
    // 等待条件用它排除「移动进行中启动、读的还是旧树」的扫描。
    baselineTreeRevision: connection.indexStore.getState().treeRevision,
    workspaceRoot,
    attempts: 1,
    plan: null,
  };
  enqueue(entry);
}

/** 入队一份迁移并开始等待索引。 */
function enqueue(entry: QueuedLinkUpdate): void {
  queue = [...queue, entry];
  publishQueue();
  void computePlanForEntry(entry);
}

/** 队列并集 → store 状态（`status` 反映是否还有条目在等索引）。 */
function publishQueue(): void {
  const plans = queue.flatMap((entry) => (entry.plan ? [entry.plan] : []));
  const waiting = queue.some((entry) => entry.plan === null);
  useLinkUpdateStore.setState({
    pendingPlans: plans,
    mergedPlan: mergePlans(plans),
    status: waiting ? "waiting" : plans.length > 0 ? "ready" : "idle",
  });
  // 队列空了就不该再留一个指向空清单的入口。
  if (queue.length === 0) hideRepairToast();
}

function mergePlans(plans: readonly LinkUpdatePlan[]): LinkUpdatePlan | null {
  if (plans.length === 0) return null;
  if (plans.length === 1) return plans[0]!;
  return mergeLinkUpdatePlans(plans as [LinkUpdatePlan, ...LinkUpdatePlan[]]);
}

/** 清空队列（含提示与重试记录）。可重复调用：队列已空时不产生任何状态变化。 */
function resetQueue(reason: string): void {
  const dropped = queue.length + retryable.length;
  queue = [];
  retryable = [];
  publishQueue();
  if (dropped > 0) console.debug(`[link-update] ${reason}，丢弃 ${dropped} 条待处理计划`);
}

/** 我们自己发出的修复提示还在屏幕上时一并关掉，避免留下指向空队列的入口。 */
function hideRepairToast(): void {
  toastGiveUpTimer.clear();
  const ours = toastVisible && useToastStore.getState().toast?.id === shownToastId;
  shownToastId = null;
  toastVisible = false;
  if (ours) useToastStore.getState().showToast(null);
}

/**
 * 丢弃不属于当前工作区根的条目。
 *
 * `workspaceRoot === null` 表示工作区已关闭：队列里的计划全部失去基准，一起丢弃。
 */
function dropEntriesOutsideRoot(root: string | null): void {
  retryable = retryable.filter((entry) => root !== null && entry.workspaceRoot === root);
  const kept = queue.filter((entry) => root !== null && entry.workspaceRoot === root);
  if (kept.length === queue.length) return;
  const dropped = queue.length - kept.length;
  queue = kept;
  publishQueue();
  // 上一个工作区的撤销记录全部失效：恢复它们只会写到新工作区的同名路径上。
  if (dropped > 0) journal.clear();
  console.debug(`[link-update] 工作区根已切换，丢弃 ${dropped} 条待处理计划`);
}

/** 条目还属于当前队列吗（清空/重试后旧异步结果必须作废）。 */
function isLive(entry: QueuedLinkUpdate): boolean {
  return queue.includes(entry);
}

function dropEntry(
  entry: QueuedLinkUpdate,
  reason: string,
  retryCause: RetryableLinkUpdate["cause"] | null = null,
): void {
  if (!isLive(entry)) return;
  queue = queue.filter((queued) => queued !== entry);
  // 等不到索引（超时 / 扫描失败）不算结论：留一份重试记录，索引就绪时自动重算。
  // 自动重算有次数上限：超限后改成 `exhausted`，不再自动入队，改弹手动重试提示。
  const cause: RetryableLinkUpdate["cause"] | null =
    retryCause === "index" && entry.attempts >= MAX_INDEX_WAIT_ATTEMPTS ? "exhausted" : retryCause;
  if (cause !== null) retryable = [...retryable, { ...entry, plan: null, cause, notified: false }];
  publishQueue();
  console.debug(`[link-update] 丢弃一批计划：${reason}`);
  // 超时是「还没算完」，会自动重算，不该打扰用户；整轮扫描失败与自动重算用尽必须让用户知道。
  // 此刻队列里可能还有别的移动在等（提示会被吞），因此统一走补检而不是只针对这一条。
  notifyPendingRetryable();
}

/**
 * 补弹「还没给过用户重试入口」的失败提示。
 *
 * 只在屏幕上没有别的修复入口时提示：队列里还有计划（修复提示/清单在展示）、清单打开、应用进行中
 * 都不能顶掉现有提示——顶掉会被 `useToastStore` 的订阅当成「用户放弃队列」。因此每当这些条件
 * 可能解除（队列排空、清单收起、应用结束、索引状态变化）就重新扫一遍，一条只提示一次。
 *
 * 超时不提示（自动重算会把结果补回来）；自动重算次数用尽（`exhausted`）与整轮扫描失败必须提示。
 * 整轮失败优先于「太慢」：第 3 次尝试恰好撞上 `status === "error"`（权限 / 读目录错误）时，
 * 文案必须说「刷新失败」，否则用户会去等一个永远不会来的 ready。
 * `plan`（计划计算抛错）不提示：同一份索引下重算只会再错一次，只留手动重试。
 */
function notifyPendingRetryable(): void {
  if (!connection || queue.length > 0 || retryable.length === 0) return;
  if (applying || useLinkUpdateStore.getState().dialogOpen) return;
  const indexFailed = connection.indexStore.getState().status === "error";
  const due = retryable.filter(
    (entry) =>
      !entry.notified && entry.cause !== "plan" && (indexFailed || entry.cause === "exhausted"),
  );
  if (due.length === 0) return;
  for (const entry of due) entry.notified = true;
  // 声明上一条提示已不在屏幕上：替换它不该被 toast 订阅当成「用户放弃队列」。
  // 这条提示不接管 `shownToastId`/`toastVisible`：它是「告知 + 重试入口」而非修复清单入口，
  // 被别的提示顶掉时不能连带清空队列。
  toastGiveUpTimer.clear();
  shownToastId = null;
  toastVisible = false;
  useToastStore
    .getState()
    .showToast(t(indexFailed ? "linksRepair.indexUnavailable" : "linksRepair.indexTooSlow"), {
      label: t("linksRepair.retry"),
      run: () => useLinkUpdateStore.getState().retry(),
    });
}

/**
 * 索引回到 ready 时自动重算「等过索引」的移动。
 *
 * 等待超时与整轮失败都不是结论：条目留在 `retryable` 里，索引下一轮 ready（代次晚于它的基线）
 * 就重新入队，用户最终照常收到修复提示，而不是永远丢掉这一次修复。
 *
 * 自动重算有次数上限（{@link MAX_INDEX_WAIT_ATTEMPTS}）：每次重新入队都递增 `attempts`，
 * 超限的条目在 {@link dropEntry} 里被标成 `exhausted`，这里不会再自动捞起，避免空转循环。
 */
function retryDroppedWhenIndexReady(state: LinkUpdateIndexSnapshot): void {
  if (state.status !== "ready" || retryable.length === 0) return;
  const root = state.workspaceRoot ? normalizePath(state.workspaceRoot) : null;
  if (!root) return;
  const due = retryable.filter(
    (entry) =>
      entry.cause === "index" &&
      entry.attempts < MAX_INDEX_WAIT_ATTEMPTS &&
      entry.workspaceRoot === root &&
      entry.baselineScanGeneration < state.scanGeneration &&
      // 重新入队也要求「这一轮读到的是移动后的树」：否则旧树扫描会把一次尝试机会白白烧掉。
      state.scanTreeRevision >= entry.baselineTreeRevision,
  );
  if (due.length === 0) return;
  retryable = retryable.filter((entry) => !due.includes(entry));
  console.debug(`[link-update] 索引已就绪，重新计算 ${due.length} 条等过索引的移动`);
  for (const entry of due) {
    enqueue({
      mapping: entry.mapping,
      baselineScanGeneration: entry.baselineScanGeneration,
      baselineTreeRevision: entry.baselineTreeRevision,
      workspaceRoot: entry.workspaceRoot,
      attempts: entry.attempts + 1,
      plan: null,
    });
  }
}

async function computePlanForEntry(entry: QueuedLinkUpdate): Promise<void> {
  const active = connection;
  if (!active) return;
  try {
    // `start()` 幂等：冷启动（从未打开过关系视图）时由这里按需起第一轮扫描。
    const { start, waitForReadyAfter } = active.indexStore.getState();
    await start();
    // 同时要求「读到的树不早于移动后取样的修订号」：移动进行中由别的来源启动的那一轮扫描
    // 代次也更新，但列的还是旧树；只看代次会给被移动文件夹里的文档按旧路径建 edit。
    const ready = await waitForReadyAfter(
      entry.baselineScanGeneration,
      undefined,
      entry.baselineTreeRevision,
    );
    if (!isLive(entry)) return;
    if (!ready) {
      dropEntry(entry, "等待索引刷新超时", "index");
      return;
    }

    const state = active.indexStore.getState();
    if (state.status === "error") {
      dropEntry(entry, "索引扫描失败", "index");
      return;
    }
    const root = state.workspaceRoot ? normalizePath(state.workspaceRoot) : null;
    if (root !== entry.workspaceRoot) {
      dropEntry(entry, "工作区根已切换");
      return;
    }

    const documents = state.documents;
    const plan = await buildPlanForEntry(active, entry, documents);
    if (!isLive(entry)) return;
    if (plan.edits.length === 0) {
      dropEntry(entry, "没有可安全修复的链接");
      return;
    }

    entry.plan = plan;
    publishQueue();
    // 计数永远是整个队列的并集：连续移动提示里显示的是「还能修的链接总数」。
    showRepairToast(useLinkUpdateStore.getState().mergedPlan);
  } catch (error) {
    dropEntry(
      entry,
      `计划计算失败：${error instanceof Error ? error.message : String(error)}`,
      "plan",
    );
  }
}

/**
 * 用当前索引构建计划。
 *
 * 先按「移动前视角」收集所有候选路径（`documentPath` 必须是 `inverseMovedPath(当前路径)`，
 * 否则源文档自己也被移动时存在性集合会错基），再一次性批量查存在性，
 * 最后交给纯函数 `buildLinkUpdatePlan`——计划层零逐路径 I/O。
 */
async function buildPlanForEntry(
  active: LinkUpdateConnection,
  entry: QueuedLinkUpdate,
  documents: readonly ReferenceIndexDocument[],
): Promise<LinkUpdatePlan> {
  const candidatePaths = collectMappedCandidatePaths(documents, entry.mapping, entry.workspaceRoot);
  const existence =
    candidatePaths.length > 0
      ? await active.checkWorkspacePathsExist(entry.workspaceRoot, candidatePaths)
      : [];
  const existingMappedPaths = new Set(
    candidatePaths.filter((_, index) => existence[index] === true),
  );
  return buildLinkUpdatePlan({
    mapping: entry.mapping,
    workspaceRoot: entry.workspaceRoot,
    documents,
    existingMappedPaths,
  });
}

/** 所有引用的候选路径（去重、过滤工作区外）映射到移动后的位置。 */
function collectMappedCandidatePaths(
  documents: readonly ReferenceIndexDocument[],
  mapping: PathMoveMapping,
  workspaceRoot: string,
): string[] {
  const mapped = new Set<string>();
  for (const document of documents) {
    const oldSource = inverseMovedPath(document.path, mapping);
    for (const reference of document.references) {
      const candidates = collectReferenceTargetCandidatesSync({
        rawTarget: reference.rawTarget,
        documentPath: oldSource,
        workspaceRoot,
      });
      for (const candidate of candidates) {
        // 工作区外的候选没有基准，不猜（与解析器的 `outside-workspace` 判定同源）。
        if (candidate.kind === "outside-workspace") continue;
        mapped.add(mapMovedPath(candidate.absolutePath, mapping));
      }
    }
  }
  return [...mapped];
}

/** 计划非空时提示；计数永远是整个队列的并集。 */
function showRepairToast(merged: LinkUpdatePlan | null): void {
  if (!merged) return;
  // 展示前先声明「上一条已不在」：同一次同步段里的替换不该被当成用户放弃。
  shownToastId = null;
  toastVisible = false;
  useToastStore.getState().showToast(
    t("linksRepair.toast", {
      documents: merged.documentCount,
      edits: merged.edits.length,
    }),
    {
      label: t("linksRepair.action"),
      run: () => useLinkUpdateStore.getState().openDialog(),
    },
    REPAIR_TOAST_DURATION_MS,
    // 显式声明入口类型（不按翻译后的文案推断）：这条提示走编辑区底部的低对比浮层，
    // 并带上窄窗用的短版文案；长版仍是完整播报与悬停提示的依据。
    {
      kind: "link-repair",
      shortMessage: t("linksRepair.toastShort", { edits: merged.edits.length }),
    },
  );
  shownToastId = useToastStore.getState().toast?.id ?? null;
  toastVisible = shownToastId !== null;
  // 与提示同一段时长：到期就收起入口并放弃队列（`publishQueue`/`hideRepairToast` 收尾），
  // 不再让呈现层和 store 各排一套计时器。
  armToastTimer(REPAIR_TOAST_DURATION_MS);
}

/**
 * 应用合并后的计划。
 *
 * 成功后清空队列但保持 `dialogOpen`（对话框自己决定关闭时机），并给出「已修复 X 处 [撤销]」。
 * 磁盘失败时**保留队列**：原生已按旧字节回滚，用户可以直接再点一次。
 */
async function applyPendingPlan(
  selectedEditIds?: readonly string[],
): Promise<LinkUpdateApplyStats | null> {
  const active = connection;
  const merged = useLinkUpdateStore.getState().mergedPlan;
  if (!active || !merged || applying) return null;
  // 一项都没勾选就是「什么都不做」：保留队列，让用户重新选择。
  if (selectedEditIds && selectedEditIds.length === 0) return null;

  applying = true;
  try {
    const outcome = await applyLinkUpdatePlan({
      plan: merged,
      ...(selectedEditIds ? { selectedEditIds: new Set(selectedEditIds) } : {}),
      ports: active.ports,
      journal,
    });

    if (outcome.failure) {
      console.debug(`[link-update] 应用失败：${outcome.failure.path}（${outcome.failure.code}）`);
      useToastStore
        .getState()
        .showToast(
          t("toasts.saveFailed", { error: `${outcome.failure.path}: ${outcome.failure.code}` }),
        );
      return outcome.stats;
    }

    // 勾选集合与计划完全错配时会得到 0 fixed / 0 dropped：这不是成功，保留队列让用户重选。
    if (outcome.stats.fixed === 0 && outcome.stats.dropped === 0 && outcome.stats.stale === 0) {
      console.debug("[link-update] 没有匹配到任何勾选项，保留队列");
      return null;
    }
    resetAppliedQueue("应用完成后清空队列");
    showAppliedToast(outcome.stats);
    return outcome.stats;
  } finally {
    applying = false;
    // 应用期间被吞掉的失败提示在这里补弹（清单还开着时继续等 `dismissDialog`）。
    notifyPendingRetryable();
  }
}

/**
 * 应用成功后清空队列。
 *
 * 只清理**本次已应用**的队列项：从未向用户提示过的失败记录必须留下并补弹重试入口，否则连续移动时
 * 前一次移动的修复会在这里被静默清掉。已提示过的记录一并放弃——用户被告知过且选择了应用另一份
 * 计划，再留着只会在后续别的「重试」里连带重算过期条目。
 */
function resetAppliedQueue(reason: string): void {
  const dropped = queue.length;
  queue = [];
  retryable = retryable.filter((entry) => !entry.notified);
  publishQueue();
  if (dropped > 0) console.debug(`[link-update] ${reason}，丢弃 ${dropped} 条待处理计划`);
}

/** 结果提示：只在没有丢弃/跳过时才用简短文案，否则完整报告三档计数。 */
function showAppliedToast(stats: LinkUpdateApplyStats): void {
  const message =
    stats.dropped === 0 && stats.stale === 0
      ? t("linksRepair.applied", { fixed: stats.fixed })
      : t("linksRepair.result", {
          fixed: stats.fixed,
          dropped: stats.dropped,
          stale: stats.stale,
        });

  // 先声明「上一条已不在」：同一次同步段里的替换不该被当成用户放弃队列。
  shownToastId = null;
  toastVisible = false;
  useToastStore.getState().showToast(
    message,
    {
      label: t("linksRepair.undo"),
      run: () => void useLinkUpdateStore.getState().undoLast(),
    },
    8_000,
  );
  shownToastId = useToastStore.getState().toast?.id ?? null;
  toastVisible = shownToastId !== null;
}

/** 撤销最近一笔修复：冲突单独提示，其余情况只关掉提示。 */
async function undoLastRepair(): Promise<LinkUpdateUndoResult | null> {
  const active = connection;
  if (!active) return null;
  const result = await journal.undoLast(active.ports);
  if (!result) return null;

  if (result.conflicts.length > 0 || result.failed.length > 0) {
    useToastStore.getState().showToast(
      t("linksRepair.undoConflict", {
        conflicts: result.conflicts.length + result.failed.length,
      }),
    );
  } else {
    useToastStore.getState().showToast(null);
  }
  return result;
}

/** 未注入编辑器端口时的降级：打开文档一律视为不可写（apply 会跳过并计数）。 */
function unavailableRendererPorts(): EditorRendererPortsAccess {
  return { status: "unavailable", reason: "editor-not-mounted" };
}

/** 未注入索引失效端口时只留诊断日志：计划/apply 的语义不该被静默改变。 */
function logMissingIndexPort(paths: readonly string[]): void {
  console.debug(`[link-update] 未接入索引失效端口，跳过 ${paths.length} 个文档的重扫`);
}

/** 立即重试静默失败的移动（提示里的「重试」走这里）：沿用原始基线，索引已就绪就立即出结果。
 *
 * 手动重试是用户的显式决定，因此重置尝试计数（`attempts = 1`）：
 * 自动重算超限（`exhausted`）或计划计算抛错（`plan`）的条目也在这里重新获得机会。 */
function retryDroppedUpdates(): void {
  if (!connection) return;
  const pending = retryable;
  if (pending.length === 0) return;
  retryable = [];
  for (const entry of pending) {
    enqueue({
      mapping: entry.mapping,
      baselineScanGeneration: entry.baselineScanGeneration,
      baselineTreeRevision: entry.baselineTreeRevision,
      workspaceRoot: entry.workspaceRoot,
      attempts: 1,
      plan: null,
    });
  }
}
